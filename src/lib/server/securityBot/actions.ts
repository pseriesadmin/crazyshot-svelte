// securityBot/actions.ts — 마스터가 승인한 조치 1건 실행. 봇(정기 점검)은 이 파일을 부르지 않는다.
// 순서: 선점(동시에 눌러도 한 번) → 조치 형식 재검사 → 지금 시점 안전 조건 재확인 → 실행 → 결과 기록 → 감사 기록.
import type { SupabaseClient } from '@supabase/supabase-js'
import { insertCmsAdminAuditLog } from '$lib/server/cmsAdminAuditLog'
import { blockIp, fetchSettings, isPrivateIp, unblockIp } from '$lib/server/guard'
import { setResponseMode } from '$lib/server/guard/learner/store'
import { parseAction, type BotAction } from './checks'
import { fetchStaffIps, learnedBlockReady } from './run'

export interface ActionHooks {
  markBlocked(ip: string, expiresAtMs: number | null): void
  markUnblocked(ip: string): void
  /** 방어·경보 설정 캐시 비우기 */
  invalidate(): void
}
export type DecisionResult = { ok: true; title: string; severity: number } | { ok: false; error: string }

/** 화면에 그대로 보여줄 수 있는 거절 사유 */
class Refused extends Error {}
/** 이보다 오래된 제안은 근거가 달라졌을 수 있어 실행하지 않는다 */
const STALE_MS = 3 * 3600_000

async function updateGuardSettings(admin: SupabaseClient, row: Record<string, unknown>, by: string): Promise<void> {
  const { data, error } = await admin.from('security_guard_settings').update({ ...row, updated_at: new Date().toISOString(), updated_by: by }).eq('id', 1).select('id')
  if (error) throw new Error(error.message)
  if ((data ?? []).length === 0) throw new Error('settings row missing')
}

async function execute(admin: SupabaseClient, action: BotAction, title: string, by: string, myIp: string, hooks: ActionHooks): Promise<void> {
  switch (action.type) {
    case 'block_ip': {
      const [settings, staffIps] = await Promise.all([fetchSettings(admin), fetchStaffIps(admin)])
      if (isPrivateIp(action.ip)) throw new Refused('내부·로컬 주소는 차단할 수 없습니다.')
      if (action.ip === myIp) throw new Refused('지금 접속 중인 내 IP는 차단할 수 없습니다.')
      if (settings.allowIps.includes(action.ip)) throw new Refused('예외 IP로 등록된 주소는 차단할 수 없습니다.')
      if (staffIps.includes(action.ip)) throw new Refused('최근 관리자가 로그인한 접속지는 차단할 수 없습니다.')
      await blockIp(admin, { ip: action.ip, reason: `보안봇 제안 승인 — ${title}`.slice(0, 200), source: 'manual', score: 0, minutes: action.minutes, by })
      hooks.markBlocked(action.ip, Date.now() + action.minutes * 60_000)
      return
    }
    case 'unblock_ip': {
      // 제안 뒤에 사람이 직접(또는 무기한으로) 막았을 수 있다 — 지금도 자동 차단이고 직원 접속지일 때만 푼다
      const [staffIps, { data, error }] = await Promise.all([
        fetchStaffIps(admin),
        admin.from('security_blocked_ips').select('source,expires_at').eq('ip_address', action.ip).is('released_at', null),
      ])
      if (error) throw new Error(error.message)
      const rows = (data ?? []) as Array<{ source: string; expires_at: string | null }>
      if (rows.some((b) => b.source !== 'auto' || b.expires_at === null)) throw new Refused('관리자가 직접 차단한 접속지입니다. 차단 목록에서 해제해 주세요.')
      if (!staffIps.includes(action.ip)) throw new Refused('최근 관리자 로그인 기록이 없는 접속지입니다.')
      await unblockIp(admin, action.ip, by)
      hooks.markUnblocked(action.ip)
      return
    }
    case 'setting_on':
      // 경보는 보낼 수단이 하나는 켜져 있어야 실제로 나간다 — 푸시를 함께 켠다(문자 설정은 그대로)
      await updateGuardSettings(admin, action.key === 'alert_enabled' ? { alert_enabled: true, alert_push: true } : { [action.key]: true }, by)
      hooks.invalidate()
      return
    case 'block_threshold': {
      const settings = await fetchSettings(admin)
      if (settings.blockThreshold > action.value) await updateGuardSettings(admin, { block_threshold: action.value }, by) // 더 엄격한 값을 느슨하게 만들지 않는다
      hooks.invalidate()
      return
    }
    case 'learned_block_on': {
      // 조건(속도 제한 단계 + 승인 요청 표시)은 DB 함수가 지금 시점으로 다시 확인한다 — 그 사이 스스로 내려갔으면 올리지 않는다
      if (!(await learnedBlockReady(admin))) throw new Refused('지금은 올릴 수 없습니다. 가장 최근 점검에서 조건이 맞지 않았습니다.')
      try {
        await setResponseMode(admin, { mode: 'block', reason: 'approved', by })
      } catch (err) {
        if (err instanceof Error && /NOT_READY|APPROVAL_REQUIRED/.test(err.message)) throw new Refused('지금은 올릴 수 없습니다. 조건이 달라져 관찰 단계로 돌아갔을 수 있습니다.')
        throw err
      }
      hooks.invalidate()
      return
    }
    case 'accept_baseline': {
      const { error } = await admin.rpc('security_bot_baseline', { p_key: action.key, p_values: action.values, p_remove: action.key === 'cron_jobs', p_by: by })
      if (error) throw new Error(error.message)
      return
    }
  }
}

interface Claimed { title: string; action: unknown; severity: number; last_seen_at: string }

async function claim(admin: SupabaseClient, id: number, decision: 'approve' | 'dismiss', by: string): Promise<Claimed | null> {
  const { data, error } = await admin.rpc('security_bot_claim', { p_id: id, p_decision: decision, p_by: by })
  if (error) throw new Error(error.message)
  return data as Claimed | null
}

const GONE: DecisionResult = { ok: false, error: '이미 처리됐거나 실행할 수 없는 항목입니다.' }

export async function approveFinding(admin: SupabaseClient, args: { id: number; by: string; myIp: string }, hooks: ActionHooks): Promise<DecisionResult> {
  const claimed = await claim(admin, args.id, 'approve', args.by)
  if (!claimed) return GONE
  const action = parseAction(claimed.action)
  let failure: string | null = null
  try {
    if (!action) throw new Refused('실행할 수 없는 조치입니다.')
    if (Date.now() - new Date(claimed.last_seen_at).getTime() > STALE_MS) throw new Refused('오래된 제안입니다. [지금 점검] 뒤 다시 확인해 주세요.')
    await execute(admin, action, claimed.title, args.by, args.myIp, hooks)
  } catch (err) {
    failure = err instanceof Refused ? err.message : '조치를 실행하지 못했습니다.'
    if (!(err instanceof Refused)) console.error('[securityBot] 조치 실행 실패:', err instanceof Error ? err.message : 'unknown')
  }
  const { error } = await admin.rpc('security_bot_settle', { p_id: args.id, p_ok: failure === null, p_error: failure })
  if (error) console.error('[securityBot] 결과 기록 실패:', error.message)
  await insertCmsAdminAuditLog(admin, {
    actorId: args.by, actionType: 'security_guard_change', targetUserId: null,
    afterValue: { action: 'bot_approve', finding_id: args.id, title: claimed.title, proposal: action, result: failure ?? 'executed' },
  })
  return failure === null ? { ok: true, title: claimed.title, severity: claimed.severity } : { ok: false, error: failure }
}

export async function dismissFinding(admin: SupabaseClient, args: { id: number; by: string }): Promise<DecisionResult> {
  const claimed = await claim(admin, args.id, 'dismiss', args.by)
  if (!claimed) return GONE
  await insertCmsAdminAuditLog(admin, { actorId: args.by, actionType: 'security_guard_change', targetUserId: null, afterValue: { action: 'bot_dismiss', finding_id: args.id, title: claimed.title } })
  return { ok: true, title: claimed.title, severity: claimed.severity }
}
