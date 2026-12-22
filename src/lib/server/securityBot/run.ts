// securityBot/run.ts — 보안봇 점검 1회: 자료 수집 → 판정 → 결과 저장 → (켜져 있으면) 새 위험 결과 긴급 알림.
// 영역 하나를 읽지 못해도 나머지는 계속한다. 읽지 못한 영역의 기존 결과는 '해결'로 바꾸지 않는다.
import type { SupabaseClient } from '@supabase/supabase-js'
import { normalizeIp } from '$lib/server/guard/ip'
import { fetchSettings } from '$lib/server/guard/store'
import { fetchLatestReadiness, fetchLearningSettings } from '$lib/server/guard/learner/store'
import type { AlertNotice, AlertOutcome } from '$lib/server/guard/alert'
import { BOT_AREAS, evaluate, type BotArea, type BotBaseline, type BotHistoryEntry, type BotSnapshots } from './checks'

export interface BotSettings { enabled: boolean; alertEnabled: boolean; baseline: BotBaseline; updatedAt: number }
export type RunOutcome =
  | { status: 'done'; open: number; created: number; failedAreas: BotArea[] }
  | { status: 'disabled' | 'busy' }

const HISTORY_SIZE = 24

/** 최근 7일 안에 관리자 화면에 로그인한 접속지 — 차단 제안·실행에서 뺀다 */
export async function fetchStaffIps(admin: SupabaseClient): Promise<string[]> {
  const since = new Date(Date.now() - 7 * 86400_000).toISOString()
  const { data, error } = await admin.from('cms_login_logs').select('ip_address').gte('logged_in_at', since).order('logged_in_at', { ascending: false }).limit(1000)
  if (error) throw new Error(error.message)
  return [...new Set(((data ?? []) as Array<{ ip_address: string | null }>).map((r) => normalizeIp(r.ip_address)).filter(Boolean))]
}

/** 차단 단계 승인 조건이 지금도 맞는가 — 가장 최근 매일 판단(2일 이내)이 승인 요청을 유지하고 있을 때만 true */
export async function learnedBlockReady(admin: SupabaseClient, now = Date.now()): Promise<boolean> {
  const r = await fetchLatestReadiness(admin)
  return r !== null && r.requestBlock && now - Date.parse(`${r.day}T00:00:00.000Z`) <= 3 * 86_400_000
}

export async function fetchBotSettings(admin: SupabaseClient): Promise<BotSettings> {
  const { data, error } = await admin.from('security_bot_settings').select('enabled,alert_enabled,baseline,updated_at').eq('id', 1).single()
  if (error) throw new Error(error.message)
  const row = data as { enabled: boolean; alert_enabled: boolean; baseline: BotBaseline | null; updated_at: string }
  return { enabled: row.enabled, alertEnabled: row.alert_enabled, baseline: row.baseline ?? {}, updatedAt: new Date(row.updated_at).getTime() }
}

async function fetchHistory(admin: SupabaseClient): Promise<BotHistoryEntry[]> {
  const { data, error } = await admin.from('security_bot_runs').select('started_at,metrics').eq('trigger', 'cron').in('status', ['ok', 'partial']).order('started_at', { ascending: false }).limit(HISTORY_SIZE)
  if (error) throw new Error(error.message)
  return ((data ?? []) as Array<{ started_at: string; metrics: Partial<Pick<BotHistoryEntry, 'service' | 'tables'>> }>)
    .map((r) => ({ at: new Date(r.started_at).getTime(), service: r.metrics.service ?? {}, tables: r.metrics.tables ?? {} }))
}

/** 아직 알리지 않은 위험 결과를 한 번에 알린다. 한 명이라도 실제로 받았을 때만 '알림'으로 기록해, 막히거나 아무도 못 받거나 다른 경보 요약으로 바뀌면 다음 점검이 다시 보낸다. 실패해도 점검 결과는 유지한다 */
async function alertSevere(admin: SupabaseClient, severe: Array<{ id: number; title: string }>, runId: number, notify: (n: AlertNotice) => Promise<AlertOutcome>): Promise<void> {
  try {
    // 받는 사람에 매니저도 있어 내용은 넣지 않는다(무엇인지는 마스터만 화면에서 본다)
    const outcome = await notify({
      subject: `run:${runId}`, reason: 'security_bot', pushTitle: '보안봇 위험 감지', pushBody: `위험 ${severe.length}건 — CMS 보안관제 확인`,
      smsText: '[크레이지샷] 보안봇: 위험 감지. CMS 보안관제 확인',
    })
    if (!outcome.sent || !outcome.delivered || outcome.summary) {
      console.warn('[securityBot] 긴급 알림이 전달되지 않음:', outcome.reason ?? (outcome.summary ? 'summary' : 'nobody_received'))
      return
    }
    const { error } = await admin.from('security_bot_findings').update({ alerted_at: new Date().toISOString() }).in('id', severe.map((x) => x.id))
    if (error) console.error('[securityBot] 알림 기록 실패:', error.message)
  } catch (err) {
    console.error('[securityBot] 긴급 알림 실패:', err instanceof Error ? err.message : 'unknown')
  }
}

export async function runSecurityBot(
  admin: SupabaseClient,
  opts: { trigger: 'cron' | 'manual'; by: string | null; notify?: (n: AlertNotice) => Promise<AlertOutcome> },
): Promise<RunOutcome> {
  // 끊긴 실행 복구·보관 기간 정리는 점검이 꺼져 있어도 한다
  const { error: maintainError } = await admin.rpc('security_bot_maintain')
  if (maintainError) console.error('[securityBot] 기록 정리 실패:', maintainError.message)
  const settings = await fetchBotSettings(admin)
  if (opts.trigger === 'cron' && !settings.enabled) return { status: 'disabled' }

  const { data: runId, error: startError } = await admin.rpc('security_bot_start_run', { p_trigger: opts.trigger, p_by: opts.by })
  if (startError) throw new Error(startError.message)
  if (runId === null) return { status: 'busy' }

  try {
    const now = Date.now()
    const snapshots: BotSnapshots = { db: null, traffic: null, service: null, guard: null }
    const [results, customer, history, staffIps, guardSettings, learning] = await Promise.all([
      Promise.all(BOT_AREAS.map((area) => admin.rpc('security_bot_snapshot', { p_area: area }))),
      admin.rpc('security_bot_customer_guard'),
      fetchHistory(admin),
      fetchStaffIps(admin),
      fetchSettings(admin),
      // 학습 대응 단계 — 읽지 못해도 점검은 계속한다
      Promise.all([fetchLearningSettings(admin), learnedBlockReady(admin)]).then(([s, ready]) => ({ mode: s.mode, blockRequestedAt: s.blockRequestedAt, ready })).catch(() => null),
    ])
    const failed: BotArea[] = []
    BOT_AREAS.forEach((area, i) => {
      // 고객정보 접근 규칙은 DB 점검의 일부 — 하나라도 못 읽으면 그 영역을 '읽지 못함'으로 둔다
      const { data, error } = area === 'db' && (customer.error || !customer.data) ? customer : results[i]
      if (error || !data) {
        failed.push(area)
        console.error(`[securityBot] ${area} 자료를 읽지 못함:`, error?.message ?? 'empty')
      } else {
        Object.assign(snapshots, { [area]: area === 'db' ? { ...data, ...customer.data } : data })
      }
    })

    const { findings, baseline } = evaluate(snapshots, { now, history, baseline: settings.baseline, allowIps: guardSettings.allowIps, staffIps, learning })
    const tables = Object.fromEntries(Object.entries(snapshots.traffic?.tables ?? {}).map(([k, t]) => [k, { r: t.r, w: t.w }]))
    // 이력에는 비교에 쓰는 숫자만 남긴다(직원 이름은 남기지 않는다)
    const service = Object.fromEntries(Object.entries(snapshots.service ?? {}).filter(([, v]) => typeof v === 'number'))
    const { data, error } = await admin.rpc('security_bot_finish_run', {
      p_run: runId, p_findings: findings, p_metrics: { service, tables }, p_failed: failed, p_baseline: baseline,
    })
    if (error) throw new Error(error.message)
    const r = data as { open: number; new: number; severe: Array<{ id: number; title: string }> }

    if (settings.alertEnabled && opts.notify && r.severe.length > 0) await alertSevere(admin, r.severe, runId as number, opts.notify)
    return { status: 'done', open: r.open, created: r.new, failedAreas: failed }
  } catch (err) {
    // 끝내지 못한 점검이 다음 점검을 막지 않게 바로 실패로 닫는다
    const { error } = await admin.from('security_bot_runs').update({ status: 'failed', finished_at: new Date().toISOString() }).eq('id', runId).eq('status', 'running')
    if (error) console.error('[securityBot] 실패 기록 불가:', error.message)
    throw err
  }
}
