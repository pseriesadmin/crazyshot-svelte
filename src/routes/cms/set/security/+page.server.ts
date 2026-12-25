// /cms/set/security — 보안 관제 대시보드 (Migration #807, 2026-11-10)
// 열람: 설정 메뉴(manager 이상). 수동 차단·해제·설정 변경: 마스터(superadmin)만 — requireTrueSuperadmin.
// 데이터는 서버 전용 표·함수(service_role)로만 읽고 쓴다(브라우저 직접 조회 없음).
import { fail, redirect } from '@sveltejs/kit'
import { getGuardAdmin, guard, guardAlerter } from '$lib/server/guard/instance'
import { blockIp, fetchChipRecords, fetchChipScores, fetchChipSwitches, setChipAuto, setChipStatus, fetchActiveBlocks, fetchActiveControls, fetchEmergencyUntil, fetchSettings, isPrivateIp, normalizeIp, parseIpList, releaseIpControl, rollbackLearning, setEmergency, setIpControl, unblockIp, type AlertSettings, type AlertStatus, type BlockedEntry, type ChipCondition, type GuardSettings, type IpControl } from '$lib/server/guard'
import { insertCmsAdminAuditLog } from '$lib/server/cmsAdminAuditLog'
import { getCmsRoleForAction } from '$lib/server/getCmsRoleForAction'
import { requireTrueSuperadmin } from '$lib/server/requireTrueSuperadmin'
import { approveFinding, dismissFinding } from '$lib/server/securityBot/actions'
import { parseAction, type BotAction, type BotArea } from '$lib/server/securityBot/checks'
import { fetchBotSettings, runSecurityBot } from '$lib/server/securityBot/run'
import { probeSelf } from '$lib/server/securityBot/probeTargets'
import { ROLE_LEVEL, getRoleLevel, hasSettingsAccess } from '$lib/utils/cmsPermissions'
import type { DetectionRow, IpProfile } from '$lib/utils/securityIpProfile'
import { learningStatus, type LearnModelRow, type LearningStatus } from '$lib/utils/securityConsole'
import type { Actions, PageServerLoad } from './$types'
import { sumVisitTraffic, type TrafficTotals } from '$lib/server/guard/learner/features'

export interface TopIpRow { ip: string; events: number; score: number; last_at: string; categories: string[]; blocked: boolean }

/** 쪽 단위 목록 — 누적되는 자료를 잘라 버리지 않고 이어 본다 */
export interface PagedRows<T> { rows: T[]; total: number; page: number; totalPages: number }

export type { TrafficPart, TrafficTotals } from '$lib/server/guard/learner/features'

export interface SecuritySummary {
  total: number
  unique_ips: number
  high_severity: number
  /** 위험도 2(주의) 탐지 건수 — DB 요약은 3 이상만 세므로 앱이 따로 센다. 못 읽으면 0 */
  warn_severity: number
  /** 차단된 접속지에서 나온 위험도 2(주의)·3(위험) 탐지 건수 — 위 두 값에 포함돼 있다. '위험 등급' 카드가 이 몫을 '차단' 구간으로 따로 보인다. 못 읽으면 0 */
  blocked_warn: number
  blocked_high: number
  active_blocks: number
  auto_blocks: number
  by_category: Array<{ category: string; events: number; ips: number }>
  top_signatures: Array<{ signature: string; category: string; events: number }>
  top_ips: TopIpRow[]
  timeline: Array<{ bucket: string; events: number; high: number }>
  /** 조회 기간의 전체 트래픽(방문 요약 합계) — 탐지와 무관한 정상 방문 포함. 못 읽으면 null */
  traffic: TrafficTotals | null
}

export interface RecentEvent extends DetectionRow { ip_address: string }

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

export interface BotFindingRow {
  id: number
  area: BotArea
  severity: number
  title: string
  detail: string
  action: BotAction | null
  status: 'open' | 'executing' | 'executed' | 'dismissed' | 'resolved'
  last_seen_at: string
  /** 사라진 시각 — 열려 있는데 값이 있으면 지나간 사건 */
  cleared_at: string | null
  decided_at: string | null
  error: string | null
}
export interface BotPanel {
  enabled: boolean
  alertEnabled: boolean
  openCount: number
  findings: BotFindingRow[]
  /** 마지막으로 끝난 점검 */
  lastRun: { at: string; status: 'ok' | 'partial' | 'failed' } | null
  /** 정기 점검이 켜져 있는데 3시간 넘게 돌지 않음 */
  stale: boolean
  /** 문 두드리기 스위치 — DB 에 칸이 없으면(Migration #939 전) null: 화면에 내지 않는다 */
  probeEnabled: boolean | null
}

const BOT_COLUMNS = 'id,area,severity,title,detail,action,status,last_seen_at,cleared_at,decided_at,error'
const BOT_STALE_MS = 3 * 3600_000

/**
 * 열람 권한(매니저 이상)이면 결과 전부를 보낸다 — 승인·무시·설정은 마스터만(actions 의 gate).
 * 보안봇 구역 — 경보 구역과 같이 분리 조회(마이그레이션 #907 이 없으면 null → 구역만 숨는다)
 */
async function loadBotPanel(admin: NonNullable<ReturnType<typeof getGuardAdmin>>): Promise<BotPanel | null> {
  try {
    const findings = (columns: string, count?: 'exact') =>
      admin.from('security_bot_findings').select(columns, count ? { count } : undefined)
    const [settings, openRes, closedRes, runRes, cronRes] = await Promise.all([
      fetchBotSettings(admin),
      findings(BOT_COLUMNS, 'exact').in('status', ['open', 'executing']).order('severity', { ascending: false }).order('last_seen_at', { ascending: false }).order('id', { ascending: false }).limit(200),
      findings(BOT_COLUMNS).in('status', ['executed', 'dismissed', 'resolved']).order('decided_at', { ascending: false }).limit(100),
      admin.from('security_bot_runs').select('finished_at,status').neq('status', 'running').order('started_at', { ascending: false }).limit(1).maybeSingle(),
      admin.from('security_bot_runs').select('finished_at').eq('trigger', 'cron').in('status', ['ok', 'partial']).order('started_at', { ascending: false }).limit(1).maybeSingle(),
    ])
    if (openRes.error || closedRes.error || runRes.error || cronRes.error) return null
    const rows = [...(openRes.data ?? []), ...(closedRes.data ?? [])] as unknown[] as Array<Omit<BotFindingRow, 'action'> & { action: unknown }>
    const run = runRes.data as { finished_at: string; status: 'ok' | 'partial' | 'failed' } | null
    const cronAt = (cronRes.data as { finished_at: string } | null)?.finished_at
    // 방금 설치했거나 다시 켠 직후에는 첫 정기 점검을 기다린다
    const since = Math.max(cronAt ? new Date(cronAt).getTime() : 0, settings.updatedAt)
    return {
      enabled: settings.enabled,
      alertEnabled: settings.alertEnabled,
      openCount: openRes.count ?? 0,
      findings: rows.map((f) => ({ ...f, action: parseAction(f.action) })),
      lastRun: run ? { at: run.finished_at, status: run.status } : null,
      stale: settings.enabled && Date.now() - since > BOT_STALE_MS,
      probeEnabled: settings.probe ? settings.probe.enabled : null,
    }
  } catch {
    return null
  }
}

/** 한 쪽에 보여줄 줄 수(한 화면에 두 목록이 함께 있어 짧게 둔다) */
const PAGE_SIZE = 10
type GuardAdmin = NonNullable<ReturnType<typeof getGuardAdmin>>

/** 콘솔 구역(평소와 비교·학습 현황) 자료 — 읽기 전용. 학습 표가 아직 없는 환경이면 learning 만 null */
export interface ConsolePanel {
  /** 최근 14일의 시간 단위 탐지 건수 */
  timeline: Array<{ bucket: string; events: number }>
  learning: LearningStatus | null
  /** 지금 유효한 접속지 조치 — 조치 기능을 쓸 수 없는 DB(#928 전)면 null */
  controls: IpControl[] | null
  /** 비상 방어가 꺼지는 시각 — 꺼져 있으면 null */
  emergencyUntil: string | null
}

const CONTROL_THROTTLE_MINUTES = 60
const CONTROL_NORMAL_MINUTES = 30 * 24 * 60
const EMERGENCY_MINUTES = 30
/** 핵심 조회와 분리 — 실패하면 null → 콘솔의 그래프·학습 현황만 숨고 나머지 화면은 그대로 */
async function loadConsolePanel(admin: NonNullable<ReturnType<typeof getGuardAdmin>>): Promise<ConsolePanel | null> {
  try {
    const models = (cols: string) => admin.from('security_learn_models').select(cols).order('day', { ascending: false }).limit(14)
    const [summaryRes, settingsRes, modelsFull, controls, emergency] = await Promise.all([
      admin.rpc('cms_security_summary', { p_hours: 336 }),
      admin.from('security_learning_settings').select('respond_enabled,response_mode').eq('id', 1).maybeSingle(),
      models('day,status,behavior_status,behavior,readiness,retired_at'),
      // 조치 표·비상 방어 칸이 아직 없는 DB(#928 전)에서는 null — 화면의 새 버튼이 숨는다
      (async () => fetchActiveControls(admin))().catch(() => null),
      (async () => fetchEmergencyUntil(admin))().catch(() => null),
    ])
    const modelsRes = modelsFull.error ? await models('day,status,behavior_status,behavior,readiness') : modelsFull
    if (summaryRes.error) return null
    const raw = (summaryRes.data as { timeline?: unknown } | null)?.timeline
    const timeline = Array.isArray(raw) ? raw.map((t: { bucket?: unknown; events?: unknown }) => ({ bucket: String(t?.bucket ?? ''), events: Number(t?.events ?? 0) })) : []
    const learning = settingsRes.error || modelsRes.error
      ? null
      : learningStatus(settingsRes.data as { respond_enabled?: unknown; response_mode?: unknown } | null, (modelsRes.data ?? []) as unknown[] as LearnModelRow[], Date.now())
    const ready = controls !== null && emergency !== null && !modelsFull.error
    return { timeline, learning, controls: ready ? controls : null, emergencyUntil: ready && emergency ? new Date(emergency).toISOString() : null }
  } catch {
    return null
  }
}

const IP_SORT_KEYS = ['score', 'events', 'last_at', 'ip'] as const
const EVENT_SORT_KEYS = ['created_at', 'ip_address', 'category', 'signature', 'severity', 'path'] as const
export type IpSortKey = (typeof IP_SORT_KEYS)[number]
export type EventSortKey = (typeof EVENT_SORT_KEYS)[number]
export interface ListSort<K extends string> { key: K; desc: boolean }

/** 주소의 정렬 값('기준-asc' | '기준-desc') — 허용 목록 밖이면 첫 기준 내림차순 */
/** 필터 칩 한 줄 — 조건은 읽기 쉬운 말로 풀어 보낸다. 걸린 방문자는 수만 보낸다(해시는 보내지 않는다) */
export interface ChipPanelRow { id: string; status: 'shadow' | 'active' | 'off'; action: 'score' | 'throttle'; score: number; source: 'manual' | 'auto'; label: string; note: string | null; createdAt: string; hits: number; visitors: number; guarded: number }
export interface ChipPanel { auto: boolean; rows: ChipPanelRow[] }

const CHIP_ORDER = { active: 0, shadow: 1, off: 2 } as const
function chipLabel(c: ChipCondition): string {
  const parts: string[] = []
  if (c.pathExact) parts.push(`주소 ${c.pathExact}`)
  if (c.pathPrefix) parts.push(`${c.pathPrefix} 로 시작하는 주소`)
  if (c.pathSegment) parts.push(`주소에 ${c.pathSegment} 구간`)
  if (c.uaIncludes) parts.push(`기기 정보에 ${c.uaIncludes}`)
  if (c.method) parts.push(c.method)
  if (c.browserMarks) parts.push(c.browserMarks === 'absent' ? '브라우저 표식 없음' : '브라우저 표식 있음')
  if (c.rate) parts.push(`${c.rate.windowSec}초에 ${c.rate.count}회 이상`)
  return parts.join(' · ')
}

/** 필터 칩 현황(Migration #935·#938) — 살아 있는 칩 + 최근 30일 안에 꺼진 칩, 성적은 최근 14일. 못 읽으면(#938 전 DB 포함) null → 화면에서 그 구역만 숨는다 */
async function loadChipPanel(admin: GuardAdmin): Promise<ChipPanel | null> {
  try {
    const now = Date.now()
    const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10)
    const [switches, chips, scores] = await Promise.all([
      fetchChipSwitches(admin),
      fetchChipRecords(admin, new Date(now - 30 * 86_400_000).toISOString()),
      fetchChipScores(admin, day(now - 13 * 86_400_000), day(now - 86_400_000)),
    ])
    if (!switches.enabled) return null
    const rows = chips.map((c): ChipPanelRow => {
      const s = scores.get(c.id)
      return { id: c.id, status: c.status, action: c.action, score: c.score, source: c.source, label: chipLabel(c.cond), note: c.note, createdAt: c.createdAt, hits: s?.hits ?? 0, visitors: s?.visitorCount ?? 0, guarded: s?.guarded ?? 0 }
    })
    rows.sort((a, b) => CHIP_ORDER[a.status] - CHIP_ORDER[b.status] || b.hits - a.hits || b.createdAt.localeCompare(a.createdAt))
    return { auto: switches.auto, rows }
  } catch {
    return null
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/** 칩 상태를 바꾸지 못한 까닭을 화면 말로 */
function chipErrorMessage(message: string): string {
  if (message.includes('GUARDED_HITS')) return '최근 7일 안에 직원·결제·서명 같은 보호 대상 요청이 이 칩에 걸려 적용할 수 없습니다.'
  if (message.includes('CHIP_TOO_BROAD')) return '방문자의 30% 넘게 걸리는 칩이라 적용할 수 없습니다.'
  if (message.includes('ACTIVE_LIMIT')) return '적용 중인 칩이 50개라 더 적용할 수 없습니다. 쓰지 않는 칩을 먼저 꺼 주세요.'
  if (message.includes('CHIP_LIMIT')) return '시험·적용 중인 칩이 100개라 다시 켤 수 없습니다.'
  if (message.includes('CHIP_NOT_FOUND')) return '칩을 찾지 못했습니다.'
  return '칩 상태를 바꾸지 못했습니다.'
}

function parseSort<K extends string>(raw: string | null, keys: readonly K[]): ListSort<K> {
  const [name, dir] = (raw ?? '').split('-')
  const key = keys.find((k) => k === name)
  return key ? { key, desc: dir !== 'asc' } : { key: keys[0], desc: true }
}

function parsePage(raw: string | null): number {
  return raw && /^\d{1,6}$/.test(raw) ? Math.max(1, Number(raw)) : 1
}
function toPaged<T>(rows: T[], total: number, page: number): PagedRows<T> {
  return { rows, total, page, totalPages: Math.max(1, Math.ceil(total / PAGE_SIZE)) }
}

/** 위험 접속지 한 쪽(Migration #906). 함수가 아직 없는 환경에서는 null → 집계 함수의 상위 15곳만 보여준다. */
async function loadTopIps(admin: GuardAdmin, hours: number, page: number, sort: ListSort<IpSortKey>): Promise<PagedRows<TopIpRow> | null> {
  const { data, error } = await admin.rpc('cms_security_top_ips', { p_hours: hours, p_page: page, p_size: PAGE_SIZE, p_sort: sort.key, p_desc: sort.desc })
  if (error) {
    console.error('[cms/set/security] 접속지 목록 조회 실패:', error.message)
    return null
  }
  const d = data as { total: number; page: number; rows: TopIpRow[] }
  return toPaged(d.rows, d.total, d.page)
}

/** 탐지 기록 한 쪽 — 개수를 먼저 세어 없는 쪽 요청은 마지막 쪽으로 맞춘다 */
async function loadEvents(admin: GuardAdmin, requested: number, sort: ListSort<EventSortKey>): Promise<PagedRows<RecentEvent>> {
  const { count, error: countError } = await admin.from('security_events').select('id', { count: 'exact', head: true })
  if (countError) throw new Error(countError.message || '탐지 기록 개수 조회 실패')
  const total = count ?? 0
  const page = Math.min(requested, Math.max(1, Math.ceil(total / PAGE_SIZE)))
  const { data, error } = await admin
    .from('security_events')
    .select('id,created_at,ip_address,category,signature,severity,score,method,path,user_agent,detail,action')
    .order(sort.key, { ascending: !sort.desc, nullsFirst: false })
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1)
  if (error) throw new Error(error.message)
  return toPaged((data ?? []) as RecentEvent[], total, page)
}

/** 차단 목록 한 줄 — 접속지마다 하나. endedAt 이 있으면 기간이 끝났거나 해제된 차단 */
export interface BlockRow extends BlockedEntry { endedAt: string | null; released: boolean }

/** 차단 중인 접속지 전부 + 끝난 차단(최근 500건, 접속지별 마지막 것). 끝난 차단도 행위 기록을 볼 수 있게 남긴다 */
async function loadBlocks(admin: GuardAdmin): Promise<BlockRow[]> {
  const [active, res] = await Promise.all([
    fetchActiveBlocks(admin),
    admin.from('security_blocked_ips').select('ip_address,reason,source,score,blocked_at,expires_at,released_at').order('blocked_at', { ascending: false }).limit(500),
  ])
  if (res.error) throw new Error(res.error.message)
  const rows = new Map<string, BlockRow>(active.map((b) => [b.ip, { ...b, endedAt: null, released: false }]))
  type Raw = { ip_address: string; reason: string | null; source: 'auto' | 'manual'; score: number; blocked_at: string; expires_at: string | null; released_at: string | null }
  for (const r of (res.data ?? []) as Raw[]) {
    if (rows.has(r.ip_address)) continue
    // 만료된 뒤 다시 차단할 때 정리하며 찍힌 해제 시각은 실제 해제가 아니다 — 먼저 온 쪽이 끝난 시각
    const released = r.released_at !== null && (r.expires_at === null || Date.parse(r.released_at) < Date.parse(r.expires_at))
    const endedAt = released ? r.released_at : r.expires_at
    rows.set(r.ip_address, { ip: r.ip_address, reason: r.reason, source: r.source, score: r.score, blockedAt: r.blocked_at, expiresAt: r.expires_at, endedAt, released })
  }
  return [...rows.values()]
}

const TEST_ALERT_ERROR: Record<string, string> = {
  not_recipient: '경보 수신 대상(매니저 이상) 계정이 아닙니다.',
  disabled: '경보 기능이 아직 준비되지 않았습니다.',
  no_admin: '서버 설정 오류입니다.',
}

const EMPTY_SUMMARY: SecuritySummary = { total: 0, unique_ips: 0, high_severity: 0, warn_severity: 0, blocked_warn: 0, blocked_high: 0, active_blocks: 0, auto_blocks: 0, by_category: [], top_signatures: [], top_ips: [], timeline: [], traffic: null }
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
  const ipSort = parseSort(url.searchParams.get('ipSort'), IP_SORT_KEYS)
  const evSort = parseSort(url.searchParams.get('evSort'), EVENT_SORT_KEYS)
  const empty = { hours, canManage, ipSort, evSort, summary: EMPTY_SUMMARY, blocks: [] as BlockRow[], topIps: toPaged<TopIpRow>([], 0, 1), events: toPaged<RecentEvent>([], 0, 1), settings: null as GuardSettings | null, rateLimitEnabled: true, respondEnabled: null as boolean | null, alert: null as AlertPanel | null, console: null as ConsolePanel | null, bot: null as BotPanel | null, chips: null as ChipPanel | null, loadError: null as string | null }

  const admin = getGuardAdmin()
  if (!admin) return { ...empty, loadError: '서버 설정 오류입니다.' }
  try {
    const alertPromise = loadAlertPanel(admin)
    const botPromise = loadBotPanel(admin)
    const consolePromise = loadConsolePanel(admin)
    const chipPromise = loadChipPanel(admin)
    const [summaryRes, blocks, settings, events, rateRes, topIps, respondRes] = await Promise.all([
      admin.rpc('cms_security_summary', { p_hours: hours }),
      loadBlocks(admin),
      fetchSettings(admin),
      loadEvents(admin, parsePage(url.searchParams.get('evPage')), evSort),
      // 횟수 제한 스위치(Migration #901) — 관제 코어(이식 키트)의 설정 조회와 분리해 읽는다. 못 읽으면 켜진 것으로 표시한다.
      admin.from('security_guard_settings').select('rate_limit_enabled').eq('id', 1).maybeSingle(),
      loadTopIps(admin, hours, parsePage(url.searchParams.get('ipPage')), ipSort),
      // 학습 자동 대응 스위치(Migration #927) — 칸이 없거나 못 읽으면 null → 화면에서 그 칸만 숨는다
      admin.from('security_learning_settings').select('respond_enabled').eq('id', 1).maybeSingle(),
    ])
    const respondRaw = respondRes.error ? null : (respondRes.data as { respond_enabled?: unknown } | null)?.respond_enabled
    if (summaryRes.error) throw new Error(summaryRes.error.message)
    const summary: SecuritySummary = { ...EMPTY_SUMMARY, ...(summaryRes.data as Partial<SecuritySummary>) }
    await applyAppCounts(admin, summary, hours)
    return {
      ...empty,
      summary,
      topIps: topIps ?? { rows: summary.top_ips, total: summary.top_ips.length, page: 1, totalPages: 1 },
      blocks,
      settings,
      rateLimitEnabled: (rateRes.data as { rate_limit_enabled: boolean } | null)?.rate_limit_enabled ?? true,
      respondEnabled: typeof respondRaw === 'boolean' ? respondRaw : null,
      events,
      alert: await alertPromise,
      bot: await botPromise,
      console: await consolePromise,
      chips: await chipPromise,
    }
  } catch (err) {
    console.error('[cms/set/security] 조회 실패:', err instanceof Error ? err.message : 'unknown')
    return { ...empty, loadError: '보안 현황을 불러오지 못했습니다.' }
  }
}

/** 자동 갱신 대상 블록 — 화면의 독립 집계·목록 단위. 설정 입력 폼은 입력 중인 값을 지키려고 제외한다 */
export const _LIVE_BLOCKS = ['summary', 'ips', 'blocks', 'events', 'bot', 'alert'] as const
export type LiveBlock = (typeof _LIVE_BLOCKS)[number]
export type LivePayload =
  | { block: 'summary'; summary: SecuritySummary }
  | { block: 'ips'; topIps: PagedRows<TopIpRow> }
  | { block: 'blocks'; blocks: BlockRow[] }
  | { block: 'events'; events: PagedRows<RecentEvent> }
  | { block: 'bot'; bot: BotPanel }
  | { block: 'alert'; alert: AlertPanel }

/** 조회 기간 안에 걸린 차단 건수(자동+수동). 화면의 '자동 차단' 숫자가 수동 차단도 포함하도록 RPC 값 대신 쓴다. 못 읽으면 null → RPC 값 유지 */
async function countBlocksSince(admin: GuardAdmin, hours: number): Promise<number | null> {
  const since = new Date(Date.now() - hours * 3600_000).toISOString()
  const { count, error } = await admin.from('security_blocked_ips').select('id', { count: 'exact', head: true }).gte('blocked_at', since)
  return error ? null : (count ?? 0)
}

/** 조회 기간 안의 위험도 2(주의) 탐지 건수. '위험 등급' 카드가 주의·위험 두 구간을 함께 보이도록 쓴다(DB 요약의 high_severity 는 3 이상). 못 읽으면 null */
async function countWarnSince(admin: GuardAdmin, hours: number): Promise<number | null> {
  const since = new Date(Date.now() - hours * 3600_000).toISOString()
  const { count, error } = await admin.from('security_events').select('id', { count: 'exact', head: true }).eq('severity', 2).gte('created_at', since)
  return error ? null : (count ?? 0)
}

/** 조회 기간 안에 차단된 접속지에서 나온 위험도 2·3 탐지 건수. 차단 접속지가 없으면 0, 못 읽으면 null */
async function countBlockedEventsSince(admin: GuardAdmin, hours: number): Promise<{ warn: number; high: number } | null> {
  const since = new Date(Date.now() - hours * 3600_000).toISOString()
  const { data, error } = await admin.from('security_blocked_ips').select('ip_address').gte('blocked_at', since).limit(200)
  if (error) return null
  const ips = [...new Set((data ?? []).map((r: { ip_address?: unknown }) => String(r.ip_address ?? '')).filter(Boolean))]
  if (ips.length === 0) return { warn: 0, high: 0 }
  const base = () => admin.from('security_events').select('id', { count: 'exact', head: true }).in('ip_address', ips).gte('created_at', since)
  const [w, h] = await Promise.all([base().eq('severity', 2), base().gte('severity', 3)])
  if (w.error || h.error) return null
  return { warn: w.count ?? 0, high: h.count ?? 0 }
}

const TRAFFIC_PAGE = 1000
const TRAFFIC_MAX_PAGES = 10
/** 읽는 칸 — 직원(#933)·자동 프로그램(#932) 칸이 아직 없는 DB 에서는 칸을 줄여 다시 읽는다 */
const TRAFFIC_SELECT = {
  staff: 'visitor_hash,requests,pages,data_reqs,api_reqs,flagged,automated,staff',
  automated: 'visitor_hash,requests,pages,data_reqs,api_reqs,flagged,automated',
  base: 'visitor_hash,requests,pages,data_reqs,api_reqs,flagged',
} as const

/** 조회 기간의 전체 트래픽 — 방문 요약(security_visit_summaries, 14일 보관)의 요청 수 합계와 서로 다른 방문자 수. 읽기 전용, 못 읽으면 null. 합산 규칙은 sumVisitTraffic */
async function sumTrafficSince(admin: GuardAdmin, hours: number): Promise<TrafficTotals | null> {
  const since = new Date(Date.now() - hours * 3600_000).toISOString()
  return sumVisitTraffic(async (cols, page) => {
    const { data, error } = await admin
      .from('security_visit_summaries')
      .select(TRAFFIC_SELECT[cols])
      .gte('bucket_start', since)
      .order('bucket_start', { ascending: false })
      .order('visitor_hash', { ascending: true })
      .range(page * TRAFFIC_PAGE, (page + 1) * TRAFFIC_PAGE - 1)
    return error ? null : ((data ?? []) as unknown[])
  }, { pageSize: TRAFFIC_PAGE, maxPages: TRAFFIC_MAX_PAGES })
}

/** DB 요약에 앱이 따로 센 값(전체 차단 수·주의 탐지 수·차단 접속지의 탐지 수·전체 트래픽)을 얹는다. 모두 읽기 전용이고, 못 읽으면 요약 값을 그대로 둔다 */
async function applyAppCounts(admin: GuardAdmin, summary: SecuritySummary, hours: number): Promise<void> {
  const [blocks, warn, blocked, traffic] = await Promise.all([countBlocksSince(admin, hours), countWarnSince(admin, hours), countBlockedEventsSince(admin, hours), sumTrafficSince(admin, hours)])
  summary.traffic = traffic
  if (blocks !== null) summary.auto_blocks = blocks
  if (warn !== null) summary.warn_severity = warn
  if (blocked !== null) { summary.blocked_warn = blocked.warn; summary.blocked_high = blocked.high }
}

/** 블록 하나만 읽는다(읽기 전용). 권한 확인은 부르는 쪽(live/+server.ts)이 한다. 못 읽으면 null → 화면은 보던 값을 그대로 둔다 */
export async function _loadLiveBlock(block: LiveBlock, url: URL): Promise<LivePayload | null> {
  const admin = getGuardAdmin()
  if (!admin) return null
  const hours = PERIODS[url.searchParams.get('hours') ?? '24'] ?? 24
  try {
    switch (block) {
      case 'summary': {
        const { data, error } = await admin.rpc('cms_security_summary', { p_hours: hours })
        if (error) throw new Error(error.message)
        const summary: SecuritySummary = { ...EMPTY_SUMMARY, ...(data as Partial<SecuritySummary>) }
        await applyAppCounts(admin, summary, hours)
        return { block, summary }
      }
      case 'ips': {
        const topIps = await loadTopIps(admin, hours, parsePage(url.searchParams.get('ipPage')), parseSort(url.searchParams.get('ipSort'), IP_SORT_KEYS))
        return topIps ? { block, topIps } : null
      }
      case 'blocks':
        return { block, blocks: await loadBlocks(admin) }
      case 'events':
        return { block, events: await loadEvents(admin, parsePage(url.searchParams.get('evPage')), parseSort(url.searchParams.get('evSort'), EVENT_SORT_KEYS)) }
      case 'bot': {
        const bot = await loadBotPanel(admin)
        return bot ? { block, bot } : null
      }
      case 'alert': {
        const alert = await loadAlertPanel(admin)
        return alert ? { block, alert } : null
      }
    }
  } catch (err) {
    console.error('[cms/set/security] 자동 갱신 조회 실패:', block, err instanceof Error ? err.message : 'unknown')
    return null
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

function parseFindingId(form: FormData): number | null {
  const raw = String(form.get('id') ?? '')
  return /^\d{1,15}$/.test(raw) ? Number(raw) : null
}

export const actions: Actions = {
  /** 접속지의 행위 기록(#913, 차단 목록·최근 탐지 기록 공용) — 읽기 전용이라 화면 열람 권한(매니저 이상)과 같다 */
  ipDetail: async ({ request, locals }) => {
    if (!hasSettingsAccess((await getCmsRoleForAction(locals)) ?? '')) return fail(403, { error: '권한이 없습니다.' })
    const admin = getGuardAdmin()
    const ip = normalizeIp(String((await request.formData()).get('ip') ?? ''))
    if (!ip) return fail(400, { error: 'IP 주소 형식이 올바르지 않습니다.' })
    if (!admin) return fail(500, { error: '서버 설정 오류입니다.' })
    const { data, error } = await admin.rpc('cms_security_ip_profile', { p_ip: ip })
    if (error) {
      console.error('[cms/set/security] 접속지 기록 조회 실패:', error.message)
      return fail(500, { error: '행위 기록을 불러오지 못했습니다.' })
    }
    return { ok: true, profile: data as IpProfile }
  },

  /** 보안봇 지금 점검 — 화면을 보고 있으므로 긴급 알림은 보내지 않는다 */
  botRun: async ({ locals, fetch }) => {
    const g = await gate(locals)
    if ('error' in g) return fail(403, { error: g.error })
    try {
      const r = await runSecurityBot(g.admin, { trigger: 'manual', by: g.actorId, probe: probeSelf(fetch) })
      if (r.status !== 'done') return fail(409, { error: '이미 점검이 진행 중입니다. 잠시 뒤 다시 눌러 주세요.' })
      if (r.failedAreas.length > 0) return fail(500, { error: '일부 항목을 점검하지 못했습니다.' })
      return { ok: true, message: `점검을 마쳤습니다. 확인 필요 ${r.open}건` }
    } catch (err) {
      console.error('[cms/set/security] 보안봇 점검 실패:', err instanceof Error ? err.message : 'unknown')
      return fail(500, { error: '점검하지 못했습니다.' })
    }
  },

  /** 보안봇 제안 승인 → 실행. 봇은 스스로 실행하지 않는다 */
  botApprove: async ({ request, locals, getClientAddress }) => {
    const g = await gate(locals)
    if ('error' in g) return fail(403, { error: g.error })
    const id = parseFindingId(await request.formData())
    if (id === null) return fail(400, { error: '항목을 찾을 수 없습니다.' })
    let myIp = ''
    try { myIp = normalizeIp(getClientAddress()) } catch { /* dev */ }
    try {
      const r = await approveFinding(g.admin, { id, by: g.actorId, myIp }, {
        markBlocked: (ip, until) => guard.markBlocked(ip, until),
        markUnblocked: (ip) => guard.markUnblocked(ip),
        invalidate: () => { guard.invalidateState(); guardAlerter.invalidateSettings() },
      })
      return r.ok ? { ok: true, message: '제안한 조치를 실행했습니다.' } : fail(400, { error: r.error })
    } catch (err) {
      console.error('[cms/set/security] 보안봇 승인 실패:', err instanceof Error ? err.message : 'unknown')
      return fail(500, { error: '조치를 실행하지 못했습니다.' })
    }
  },

  botDismiss: async ({ request, locals }) => {
    const g = await gate(locals)
    if ('error' in g) return fail(403, { error: g.error })
    const id = parseFindingId(await request.formData())
    if (id === null) return fail(400, { error: '항목을 찾을 수 없습니다.' })
    try {
      const r = await dismissFinding(g.admin, { id, by: g.actorId })
      return r.ok ? { ok: true, message: r.severity >= 3 ? '하루 동안 알리지 않습니다. 다시 생기거나 커지면 바로 알립니다.' : '7일 동안 알리지 않습니다. 다시 생기거나 커지면 바로 알립니다.' } : fail(400, { error: r.error })
    } catch (err) {
      console.error('[cms/set/security] 보안봇 무시 실패:', err instanceof Error ? err.message : 'unknown')
      return fail(500, { error: '처리하지 못했습니다.' })
    }
  },

  saveBotSettings: async ({ request, locals }) => {
    const g = await gate(locals)
    if ('error' in g) return fail(403, { error: g.error })
    const form = await request.formData()
    // 문 두드리기 스위치는 화면이 그 칸을 보냈을 때만 저장한다(칸이 없는 DB 에서 저장이 통째로 실패하지 않게)
    const row = { enabled: form.get('bot_enabled') === 'on', alert_enabled: form.get('bot_alert') === 'on', ...(form.get('bot_probe_field') === '1' ? { probe_enabled: form.get('bot_probe') === 'on' } : {}) }
    const { error } = await g.admin.from('security_bot_settings').update({ ...row, updated_at: new Date().toISOString(), updated_by: g.actorId }).eq('id', 1)
    if (error) {
      console.error('[cms/set/security] 보안봇 설정 저장 실패:', error.message)
      return fail(500, { error: '보안봇 설정을 저장하지 못했습니다.' })
    }
    await insertCmsAdminAuditLog(g.admin, { actorId: g.actorId, actionType: 'security_guard_change', targetUserId: null, afterValue: { action: 'bot_settings', ...row } })
    return { ok: true, message: '보안봇 설정을 저장했습니다.' }
  },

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

  /** 차단 중인 접속지의 기간을 지금부터 다시 정한다. 차단 함수는 연장만 하므로(짧게 못 줄임) 한 문장으로 직접 바꾼다 — 바꾸는 동안 차단이 풀리지 않는다 */
  changeBlock: async ({ request, locals }) => {
    const g = await gate(locals)
    if ('error' in g) return fail(403, { error: g.error })
    const form = await request.formData()
    const ip = normalizeIp(String(form.get('ip') ?? ''))
    const minutesRaw = String(form.get('minutes') ?? '').trim()
    const minutes = minutesRaw === '' ? Number.NaN : Number(minutesRaw)
    if (!ip) return fail(400, { error: 'IP 주소 형식이 올바르지 않습니다.' })
    if (!BLOCK_MINUTES_CHOICES.has(minutes)) return fail(400, { error: '차단 기간이 올바르지 않습니다.' })
    const now = Date.now()
    const until = minutes === 0 ? null : now + minutes * 60_000
    const { data, error } = await g.admin
      .from('security_blocked_ips')
      .update({ expires_at: until === null ? null : new Date(until).toISOString(), source: 'manual', blocked_by: g.actorId })
      .eq('ip_address', ip)
      .is('released_at', null)
      .or(`expires_at.is.null,expires_at.gt.${new Date(now).toISOString()}`)
      .select('ip_address')
    if (error) {
      console.error('[cms/set/security] 차단 기간 변경 실패:', error.message)
      return fail(500, { error: '차단 기간을 바꾸지 못했습니다.' })
    }
    if (!data || data.length === 0) return fail(409, { error: '이미 끝난 차단입니다.' })
    guard.markBlocked(ip, until)
    await insertCmsAdminAuditLog(g.admin, { actorId: g.actorId, actionType: 'security_guard_change', targetUserId: null, afterValue: { action: 'change_block', ip, minutes } })
    return { ok: true, message: `${ip} 차단 기간을 바꿨습니다.` }
  },

  /** 접속지 조치(#928) — throttle: 1시간 동안 속도만 제한 · normal: 30일 동안 정상으로 표시(학습 대응에서 빼고 매일 학습에 반영) */
  ipControl: async ({ request, locals, getClientAddress }) => {
    const g = await gate(locals)
    if ('error' in g) return fail(403, { error: g.error })
    const form = await request.formData()
    const ip = normalizeIp(String(form.get('ip') ?? ''))
    const kind = String(form.get('kind') ?? '')
    if (!ip) return fail(400, { error: 'IP 주소 형식이 올바르지 않습니다.' })
    if (kind !== 'throttle' && kind !== 'normal') return fail(400, { error: '조치 종류가 올바르지 않습니다.' })
    if (isPrivateIp(ip)) return fail(400, { error: '내부·로컬 주소에는 조치를 걸 수 없습니다.' })
    if (kind === 'throttle') {
      let myIp = ''
      try { myIp = normalizeIp(getClientAddress()) } catch { /* dev */ }
      if (ip === myIp) return fail(400, { error: '지금 접속 중인 내 IP에는 속도 제한을 걸 수 없습니다.' })
    }
    const minutes = kind === 'throttle' ? CONTROL_THROTTLE_MINUTES : CONTROL_NORMAL_MINUTES
    let until: number
    try {
      until = await setIpControl(g.admin, { ip, kind, minutes, reason: kind === 'throttle' ? '사건 카드에서 속도 제한' : '사건 카드에서 정상으로 표시', by: g.actorId })
    } catch (err) {
      console.error('[cms/set/security] 접속지 조치 실패:', err instanceof Error ? err.message : 'unknown')
      return fail(500, { error: '처리하지 못했습니다.' })
    }
    guard.markControl(ip, kind, until)
    await insertCmsAdminAuditLog(g.admin, { actorId: g.actorId, actionType: 'security_guard_change', targetUserId: null, afterValue: { action: 'ip_control', ip, kind, minutes } })
    return { ok: true, message: kind === 'throttle' ? `${ip} 접속지의 속도를 1시간 동안 제한합니다.` : `${ip} 접속지를 정상으로 표시했습니다.` }
  },

  ipControlRelease: async ({ request, locals }) => {
    const g = await gate(locals)
    if ('error' in g) return fail(403, { error: g.error })
    const form = await request.formData()
    const ip = normalizeIp(String(form.get('ip') ?? ''))
    if (!ip) return fail(400, { error: 'IP 주소 형식이 올바르지 않습니다.' })
    try {
      await releaseIpControl(g.admin, ip, g.actorId)
    } catch (err) {
      console.error('[cms/set/security] 접속지 조치 해제 실패:', err instanceof Error ? err.message : 'unknown')
      return fail(500, { error: '되돌리지 못했습니다.' })
    }
    guard.markControl(ip, null)
    await insertCmsAdminAuditLog(g.admin, { actorId: g.actorId, actionType: 'security_guard_change', targetUserId: null, afterValue: { action: 'ip_control_release', ip } })
    return { ok: true, message: `${ip} 접속지의 조치를 되돌렸습니다.` }
  },

  /** 비상 방어(#928) — 30분 동안 자동 차단 기준을 절반으로 낮추고 징후가 잡힌 접속지의 속도를 제한한다. 시간이 지나면 저절로 꺼진다 */
  emergency: async ({ request, locals }) => {
    const g = await gate(locals)
    if ('error' in g) return fail(403, { error: g.error })
    const on = String((await request.formData()).get('on') ?? '') === '1'
    let until: number
    try {
      until = await setEmergency(g.admin, on ? EMERGENCY_MINUTES : 0, g.actorId)
    } catch (err) {
      console.error('[cms/set/security] 비상 방어 전환 실패:', err instanceof Error ? err.message : 'unknown')
      return fail(500, { error: on ? '비상 방어를 켜지 못했습니다.' : '비상 방어를 끄지 못했습니다.' })
    }
    guard.setEmergencyUntil(until)
    guard.invalidateState()
    await insertCmsAdminAuditLog(g.admin, { actorId: g.actorId, actionType: 'security_guard_change', targetUserId: null, afterValue: { action: 'emergency', on, minutes: on ? EMERGENCY_MINUTES : 0 } })
    return { ok: true, message: on ? `비상 방어를 ${EMERGENCY_MINUTES}분 동안 켰습니다.` : '비상 방어를 껐습니다.' }
  },

  /** 이전 학습으로 되돌리기(#928) — 가장 최근 학습 결과를 내려놓고 대응 단계를 '관찰만'으로 내린다 */
  learnRollback: async ({ locals }) => {
    const g = await gate(locals)
    if ('error' in g) return fail(403, { error: g.error })
    let result: Awaited<ReturnType<typeof rollbackLearning>>
    try {
      result = await rollbackLearning(g.admin, g.actorId)
    } catch (err) {
      console.error('[cms/set/security] 학습 되돌리기 실패:', err instanceof Error ? err.message : 'unknown')
      return fail(500, { error: '되돌리지 못했습니다.' })
    }
    if ('error' in result) return fail(409, { error: '되돌릴 이전 학습 결과가 없습니다.' })
    guard.invalidateState()
    await insertCmsAdminAuditLog(g.admin, { actorId: g.actorId, actionType: 'security_guard_change', targetUserId: null, afterValue: { action: 'learn_rollback', day: result.day } })
    return { ok: true, message: '이전 학습 결과로 되돌렸습니다. 대응 단계는 관찰만으로 내려갑니다.' }
  },

  // 필터 칩 상태 바꾸기 — 시험 ↔ 적용 ↔ 끔. 적용 조건(보호 대상 0회·너무 넓지 않음·동시 50개)은 DB 가 확인한다.
  chipStatus: async ({ request, locals }) => {
    const g = await gate(locals)
    if ('error' in g) return fail(403, { error: g.error })
    const form = await request.formData()
    const id = String(form.get('id') ?? '')
    const status = String(form.get('status') ?? '')
    if (!UUID_RE.test(id) || (status !== 'shadow' && status !== 'active' && status !== 'off')) return fail(400, { error: '요청이 올바르지 않습니다.' })
    try {
      await setChipStatus(g.admin, id, status, g.actorId)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'unknown'
      console.error('[cms/set/security] 칩 상태 변경 실패:', message)
      return fail(message.includes('CHIP_NOT_FOUND') ? 404 : 409, { error: chipErrorMessage(message) })
    }
    await insertCmsAdminAuditLog(g.admin, { actorId: g.actorId, actionType: 'security_guard_change', targetUserId: null, afterValue: { action: 'chip_status', chip: id, status } })
    return { ok: true, message: status === 'active' ? '칩을 적용했습니다. 30초 안에 반영됩니다.' : status === 'off' ? '칩을 껐습니다. 30초 안에 반영됩니다.' : '칩을 시험 상태로 되돌렸습니다.' }
  },

  // 칩 자동 적용 스위치 — 꺼도 시험 칩을 만드는 일과 나쁜 칩을 끄는 일은 계속된다.
  chipAuto: async ({ request, locals }) => {
    const g = await gate(locals)
    if ('error' in g) return fail(403, { error: g.error })
    const on = String((await request.formData()).get('on') ?? '') === '1'
    try {
      await setChipAuto(g.admin, on)
    } catch (err) {
      console.error('[cms/set/security] 칩 자동 스위치 변경 실패:', err instanceof Error ? err.message : 'unknown')
      return fail(500, { error: '바꾸지 못했습니다.' })
    }
    await insertCmsAdminAuditLog(g.admin, { actorId: g.actorId, actionType: 'security_guard_change', targetUserId: null, afterValue: { action: 'chip_auto', on } })
    return { ok: true, message: on ? '칩 자동 적용을 켰습니다.' : '칩 자동 적용을 껐습니다. 시험 칩 만들기와 나쁜 칩 끄기는 계속됩니다.' }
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
    // 학습 자동 대응 스위치 — 끄면 저장된 단계와 무관하게 '관찰만'(속도 제한·승인된 차단 모두 멈춘다). 단계 자체는 매일 학습이 내린다
    const respond = form.has('respond_field') ? { respond_enabled: form.get('respond_enabled') === 'on' } : null
    const [before, respondBefore] = await Promise.all([
      fetchSettings(g.admin).catch(() => null),
      respond ? g.admin.from('security_learning_settings').select('respond_enabled').eq('id', 1).maybeSingle() : null,
    ])
    const respondWas = respondBefore && !respondBefore.error ? (respondBefore.data as { respond_enabled?: unknown } | null)?.respond_enabled : undefined
    const { error } = await g.admin.from('security_guard_settings').update(row).eq('id', 1)
    if (error) {
      console.error('[cms/set/security] 설정 저장 실패:', error.message)
      return fail(500, { error: '설정을 저장하지 못했습니다.' })
    }
    const respondRes = respond ? await g.admin.from('security_learning_settings').update({ ...respond, updated_at: row.updated_at, updated_by: g.actorId }).eq('id', 1) : null
    const respondFailed = Boolean(respondRes?.error)
    guard.invalidateState()
    // 방어 설정은 이미 바뀌었으므로 스위치 저장이 실패해도 변경 기록은 남긴다
    await insertCmsAdminAuditLog(g.admin, {
      actorId: g.actorId, actionType: 'security_guard_change', targetUserId: null,
      beforeValue: before ? { ...before, ...(typeof respondWas === 'boolean' ? { respond_enabled: respondWas } : {}) } : null,
      afterValue: { action: 'settings', ...row, ...(respond ? (respondFailed ? { respond_saved: false } : respond) : {}) },
    })
    if (respondFailed) {
      console.error('[cms/set/security] 학습 자동 대응 스위치 저장 실패:', respondRes?.error?.message)
      return fail(500, { error: '학습 자동 대응 설정을 저장하지 못했습니다. 다른 설정은 저장됐습니다.' })
    }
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
