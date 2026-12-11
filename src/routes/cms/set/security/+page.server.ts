// /cms/set/security — 보안 관제 대시보드 (Migration #807, 2026-11-10)
// 열람: 설정 메뉴(manager 이상). 수동 차단·해제·설정 변경: 마스터(superadmin)만 — requireTrueSuperadmin.
// 데이터는 서버 전용 표·함수(service_role)로만 읽고 쓴다(브라우저 직접 조회 없음).
import { fail, redirect } from '@sveltejs/kit'
import { getGuardAdmin, guard, guardAlerter } from '$lib/server/guard/instance'
import { blockIp, fetchActiveBlocks, fetchSettings, isPrivateIp, normalizeIp, parseIpList, unblockIp, type AlertSettings, type AlertStatus, type BlockedEntry, type GuardSettings } from '$lib/server/guard'
import { insertCmsAdminAuditLog } from '$lib/server/cmsAdminAuditLog'
import { requireTrueSuperadmin } from '$lib/server/requireTrueSuperadmin'
import { ROLE_LEVEL, getRoleLevel, hasSettingsAccess } from '$lib/utils/cmsPermissions'
import type { Actions, PageServerLoad } from './$types'

export interface SecuritySummary {
  total: number
  unique_ips: number
  high_severity: number
  active_blocks: number
  auto_blocks: number
  by_category: Array<{ category: string; events: number; ips: number }>
  top_signatures: Array<{ signature: string; category: string; events: number }>
  top_ips: Array<{ ip: string; events: number; score: number; last_at: string; categories: string[]; blocked: boolean }>
  timeline: Array<{ bucket: string; events: number; high: number }>
}

export interface RecentEvent {
  id: number
  created_at: string
  ip_address: string
  category: string
  signature: string
  severity: number
  score: number
  path: string | null
  action: string
}

export interface AlertLogRow {
  id: number
  created_at: string
  kind: 'attack' | 'summary' | 'test'
  reason: string
  category: string | null
  ip_masked: string | null
  recipient_count: number
  push_sent: number
  sms_sent: number
  failed: number
}

export interface AlertPanel {
  settings: AlertSettings
  status: AlertStatus | null
  logs: AlertLogRow[]
}

/**
 * 경보 구역 데이터 — 핵심 조회와 분리(경보 마이그레이션 #808 이 아직 없는 환경에서는 null → 경보 구역만 숨고 나머지 화면은 그대로).
 */
async function loadAlertPanel(admin: NonNullable<ReturnType<typeof getGuardAdmin>>): Promise<AlertPanel | null> {
  try {
    const [settingsRes, logsRes, status] = await Promise.all([
      admin.from('security_guard_settings').select('alert_enabled,alert_push,alert_sms,alert_cooldown_minutes').eq('id', 1).maybeSingle(),
      admin.from('security_alert_logs').select('id,created_at,kind,reason,category,ip_masked,recipient_count,security_alert_deliveries(channel,status)').order('created_at', { ascending: false }).limit(20),
      guardAlerter.getStatus(),
    ])
    if (settingsRes.error || !settingsRes.data || logsRes.error) return null
    const s = settingsRes.data as { alert_enabled: boolean; alert_push: boolean; alert_sms: boolean; alert_cooldown_minutes: number }
    type Raw = Omit<AlertLogRow, 'push_sent' | 'sms_sent' | 'failed'> & { security_alert_deliveries: Array<{ channel: string; status: string }> | null }
    const logs = ((logsRes.data ?? []) as Raw[]).map(({ security_alert_deliveries, ...row }) => {
      const d = security_alert_deliveries ?? []
      return {
        ...row,
        push_sent: d.filter((x) => x.channel === 'push' && x.status === 'sent').length,
        sms_sent: d.filter((x) => x.channel === 'sms' && x.status === 'sent').length,
        failed: d.filter((x) => x.status === 'failed').length,
      }
    })
    return { settings: { enabled: s.alert_enabled, push: s.alert_push, sms: s.alert_sms, cooldownMinutes: s.alert_cooldown_minutes }, status, logs }
  } catch {
    return null
  }
}

const TEST_ALERT_ERROR: Record<string, string> = {
  not_recipient: '경보 수신 대상(매니저 이상) 계정이 아닙니다.',
  disabled: '경보 기능이 아직 준비되지 않았습니다.',
  no_admin: '서버 설정 오류입니다.',
}

const EMPTY_SUMMARY: SecuritySummary = { total: 0, unique_ips: 0, high_severity: 0, active_blocks: 0, auto_blocks: 0, by_category: [], top_signatures: [], top_ips: [], timeline: [] }
/** 집계 기간(시간) — 최대는 탐지 기록 보관 기간(14일)과 같다 */
const PERIODS: Record<string, number> = { '24': 24, '168': 168, '336': 336 }
/** 수동 차단 기간(분) — 0 = 해제할 때까지 */
const BLOCK_MINUTES_CHOICES = new Set([60, 1440, 10080, 0])

export const load: PageServerLoad = async ({ parent, url }) => {
  const { cmsRole } = await parent()
  if (!cmsRole) throw redirect(303, '/cms/login')
  if (!hasSettingsAccess(cmsRole)) throw redirect(303, '/cms?notice=access_denied')

  const hours = PERIODS[url.searchParams.get('hours') ?? '24'] ?? 24
  const canManage = getRoleLevel(cmsRole) === ROLE_LEVEL.superadmin
  const empty = { hours, canManage, summary: EMPTY_SUMMARY, blocks: [] as BlockedEntry[], events: [] as RecentEvent[], settings: null as GuardSettings | null, rateLimitEnabled: true, alert: null as AlertPanel | null, loadError: null as string | null }

  const admin = getGuardAdmin()
  if (!admin) return { ...empty, loadError: '서버 설정 오류입니다.' }
  try {
    const alertPromise = loadAlertPanel(admin)
    const [summaryRes, blocks, settings, eventsRes, rateRes] = await Promise.all([
      admin.rpc('cms_security_summary', { p_hours: hours }),
      fetchActiveBlocks(admin),
      fetchSettings(admin),
      admin.from('security_events').select('id,created_at,ip_address,category,signature,severity,score,path,action').order('created_at', { ascending: false }).limit(50),
      // 횟수 제한 스위치(Migration #901) — 관제 코어(이식 키트)의 설정 조회와 분리해 읽는다. 못 읽으면 켜진 것으로 표시한다.
      admin.from('security_guard_settings').select('rate_limit_enabled').eq('id', 1).maybeSingle(),
    ])
    if (summaryRes.error) throw new Error(summaryRes.error.message)
    if (eventsRes.error) throw new Error(eventsRes.error.message)
    return {
      ...empty,
      summary: { ...EMPTY_SUMMARY, ...(summaryRes.data as Partial<SecuritySummary>) },
      blocks,
      settings,
      rateLimitEnabled: (rateRes.data as { rate_limit_enabled: boolean } | null)?.rate_limit_enabled ?? true,
      events: (eventsRes.data ?? []) as RecentEvent[],
      alert: await alertPromise,
    }
  } catch (err) {
    console.error('[cms/set/security] 조회 실패:', err instanceof Error ? err.message : 'unknown')
    return { ...empty, loadError: '보안 현황을 불러오지 못했습니다.' }
  }
}

async function gate(locals: App.Locals): Promise<{ admin: NonNullable<ReturnType<typeof getGuardAdmin>>; actorId: string } | { error: string }> {
  const admin = getGuardAdmin()
  if (!admin) return { error: '서버 설정 오류입니다.' }
  const denied = await requireTrueSuperadmin(locals, admin)
  if (denied) return { error: denied }
  const { session } = await locals.safeGetSession()
  if (!session) return { error: '인증이 필요합니다.' }
  return { admin, actorId: session.user.id }
}

export const actions: Actions = {
  /** 수동 차단 — 사설 주소·예외 IP·내 접속지는 거절(스스로 막히는 사고 방지) */
  block: async ({ request, locals, getClientAddress }) => {
    const g = await gate(locals)
    if ('error' in g) return fail(403, { error: g.error })
    const form = await request.formData()
    const ip = normalizeIp(String(form.get('ip') ?? ''))
    const minutesRaw = String(form.get('minutes') ?? '').trim()
    const minutes = minutesRaw === '' ? Number.NaN : Number(minutesRaw)
    const reason = String(form.get('reason') ?? '').replace(/\p{Cc}/gu, ' ').trim().slice(0, 200) || '관리자 수동 차단'
    if (!ip) return fail(400, { error: 'IP 주소 형식이 올바르지 않습니다.' })
    if (!BLOCK_MINUTES_CHOICES.has(minutes)) return fail(400, { error: '차단 기간이 올바르지 않습니다.' })
    if (isPrivateIp(ip)) return fail(400, { error: '내부·로컬 주소는 차단할 수 없습니다.' })
    let myIp = ''
    try { myIp = normalizeIp(getClientAddress()) } catch { /* dev */ }
    if (ip === myIp) return fail(400, { error: '지금 접속 중인 내 IP는 차단할 수 없습니다.' })
    const settings = await fetchSettings(g.admin).catch(() => null)
    if (settings?.allowIps.includes(ip)) return fail(400, { error: '예외 IP로 등록된 주소는 차단할 수 없습니다. 먼저 예외에서 빼주세요.' })
    try {
      await blockIp(g.admin, { ip, reason, source: 'manual', score: 0, minutes: minutes === 0 ? null : minutes, by: g.actorId })
    } catch (err) {
      console.error('[cms/set/security] 차단 실패:', err instanceof Error ? err.message : 'unknown')
      return fail(500, { error: '차단하지 못했습니다.' })
    }
    guard.markBlocked(ip, minutes === 0 ? null : Date.now() + minutes * 60_000)
    await insertCmsAdminAuditLog(g.admin, { actorId: g.actorId, actionType: 'security_guard_change', targetUserId: null, afterValue: { action: 'block', ip, minutes, reason } })
    return { ok: true, message: `${ip} 접속지를 차단했습니다.` }
  },

  unblock: async ({ request, locals }) => {
    const g = await gate(locals)
    if ('error' in g) return fail(403, { error: g.error })
    const form = await request.formData()
    const ip = normalizeIp(String(form.get('ip') ?? ''))
    if (!ip) return fail(400, { error: 'IP 주소 형식이 올바르지 않습니다.' })
    try {
      await unblockIp(g.admin, ip, g.actorId)
    } catch (err) {
      console.error('[cms/set/security] 해제 실패:', err instanceof Error ? err.message : 'unknown')
      return fail(500, { error: '해제하지 못했습니다.' })
    }
    guard.markUnblocked(ip)
    await insertCmsAdminAuditLog(g.admin, { actorId: g.actorId, actionType: 'security_guard_change', targetUserId: null, afterValue: { action: 'unblock', ip } })
    return { ok: true, message: `${ip} 차단을 해제했습니다.` }
  },

  saveSettings: async ({ request, locals }) => {
    const g = await gate(locals)
    if ('error' in g) return fail(403, { error: g.error })
    const form = await request.formData()
    const intIn = (key: string, min: number, max: number): number | null => {
      const n = Number(form.get(key))
      return Number.isInteger(n) && n >= min && n <= max ? n : null
    }
    const threshold = intIn('block_threshold', 20, 1000)
    const windowMinutes = intIn('window_minutes', 1, 120)
    const blockMinutes = intIn('block_minutes', 1, 10080)
    if (threshold === null || windowMinutes === null || blockMinutes === null) return fail(400, { error: '입력한 숫자 범위가 올바르지 않습니다.' })
    const allowRaw = String(form.get('allow_ips') ?? '')
    const allowIps = [...new Set(parseIpList(allowRaw))]
    if (allowIps.length > 100) return fail(400, { error: '예외 IP는 100개까지 등록할 수 있습니다.' })
    const row = {
      enabled: form.get('enabled') === 'on',
      auto_block: form.get('auto_block') === 'on',
      ...(form.has('rate_limit_field') ? { rate_limit_enabled: form.get('rate_limit_enabled') === 'on' } : {}),
      block_threshold: threshold,
      window_minutes: windowMinutes,
      block_minutes: blockMinutes,
      allow_ips: allowIps,
      updated_at: new Date().toISOString(),
      updated_by: g.actorId,
    }
    const before = await fetchSettings(g.admin).catch(() => null)
    const { error } = await g.admin.from('security_guard_settings').update(row).eq('id', 1)
    if (error) {
      console.error('[cms/set/security] 설정 저장 실패:', error.message)
      return fail(500, { error: '설정을 저장하지 못했습니다.' })
    }
    guard.invalidateState()
    await insertCmsAdminAuditLog(g.admin, { actorId: g.actorId, actionType: 'security_guard_change', targetUserId: null, beforeValue: before as unknown as Record<string, unknown> | null, afterValue: { action: 'settings', ...row } })
    return { ok: true, message: '보안 설정을 저장했습니다. 최대 30초 안에 반영됩니다.' }
  },

  /** 경보 설정(사용·푸시·문자·같은 접속지 재경보 간격) — 방어 설정과 분리 저장(경보 컬럼만 바꾼다) */
  saveAlertSettings: async ({ request, locals }) => {
    const g = await gate(locals)
    if ('error' in g) return fail(403, { error: g.error })
    const form = await request.formData()
    const raw = String(form.get('alert_cooldown_minutes') ?? '').trim()
    const cooldown = /^\d{1,4}$/.test(raw) ? Number(raw) : Number.NaN
    if (!Number.isInteger(cooldown) || cooldown < 10 || cooldown > 1440) return fail(400, { error: '재경보 간격은 10~1440분 사이로 입력해 주세요.' })
    const row = {
      alert_enabled: form.get('alert_enabled') === 'on',
      alert_push: form.get('alert_push') === 'on',
      alert_sms: form.get('alert_sms') === 'on',
      alert_cooldown_minutes: cooldown,
    }
    const { error } = await g.admin.from('security_guard_settings').update({ ...row, updated_at: new Date().toISOString(), updated_by: g.actorId }).eq('id', 1)
    if (error) {
      console.error('[cms/set/security] 경보 설정 저장 실패:', error.message)
      return fail(500, { error: '경보 설정을 저장하지 못했습니다.' })
    }
    guardAlerter.invalidateSettings()
    await insertCmsAdminAuditLog(g.admin, { actorId: g.actorId, actionType: 'security_guard_change', targetUserId: null, afterValue: { action: 'alert_settings', ...row } })
    return { ok: true, message: '경보 설정을 저장했습니다. 최대 30초 안에 반영됩니다.' }
  },

  /** 경보 시험 발송 — 누른 본인에게만 푸시·문자 1회(폼 값으로 대상을 바꿀 수 없다) */
  testAlert: async ({ locals }) => {
    const g = await gate(locals)
    if ('error' in g) return fail(403, { error: g.error })
    const outcome = await guardAlerter.sendTest(g.actorId)
    if (!outcome.sent) return fail(outcome.reason === 'error' ? 500 : 400, { error: TEST_ALERT_ERROR[outcome.reason ?? ''] ?? '시험 발송에 실패했습니다.' })
    await insertCmsAdminAuditLog(g.admin, { actorId: g.actorId, actionType: 'security_guard_change', targetUserId: null, afterValue: { action: 'alert_test', alert_id: outcome.alertId ?? null } })
    return { ok: true, message: '내 계정으로 시험 경보를 보냈습니다. 아래 이력에서 전달 결과를 확인해 주세요.' }
  },
}
