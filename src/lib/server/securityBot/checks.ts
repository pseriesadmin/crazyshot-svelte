// securityBot/checks.ts — 보안봇 점검 판정(순수 함수): 점검 자료(security_bot_snapshot) → 결과와 조치 제안.
// 봇은 제안만 한다 — 여기서 만든 action 은 마스터가 화면에서 승인해야 actions.ts 가 실행한다.
// 판정은 정해진 규칙으로만 한다(AI 호출 없음). 접속지·이름 등 외부에서 온 글자는 자료로만 쓰고 형식이 맞지 않으면 버린다.
import { createHash } from 'node:crypto'
import { isPrivateIp, normalizeIp } from '$lib/server/guard/ip'
import type { ProbeOpen } from './probe'

/** DB 에서 자료를 읽어 오는 영역 */
export const BOT_AREAS = ['db', 'traffic', 'service', 'guard'] as const
/** 문 두드리기 — DB 자료가 아니라 서버가 자기 화면·기능을 직접 두드려 얻는다(하루 1회) */
export const PROBE_AREA = 'probe'
export type BotArea = (typeof BOT_AREAS)[number] | typeof PROBE_AREA

const SETTING_KEYS = ['enabled', 'auto_block', 'rate_limit_enabled', 'alert_enabled'] as const
const BASELINE_KEYS = ['definer_public', 'public_buckets', 'public_views', 'customer_rules', 'cron_jobs'] as const
export type SettingKey = (typeof SETTING_KEYS)[number]
export type BaselineKey = (typeof BASELINE_KEYS)[number]
export type BotBaseline = Partial<Record<BaselineKey, string[]>>

export type BotAction =
  | { type: 'block_ip'; ip: string; minutes: number }
  | { type: 'unblock_ip'; ip: string }
  | { type: 'setting_on'; key: SettingKey }
  | { type: 'block_threshold'; value: number }
  /** 확인한 항목을 정상 기준에 더한다(cron_jobs 는 없어진 작업을 기준에서 뺀다) */
  | { type: 'accept_baseline'; key: BaselineKey; values: string[] }
  /** 행동 판별(학습) 대응을 '자동 차단' 단계로 올린다 — 유일하게 사람 승인이 필요한 단계 */
  | { type: 'learned_block_on' }

export interface BotFinding {
  /** state = 사라지면 자동 해결 · event = 지나가도 사람이 확인할 때까지 남는다 */
  kind: 'state' | 'event'
  /** 규모(건수·점수) — 무시한 뒤 2배 넘게 커지면 다시 올라온다. 비교할 숫자가 없으면 0 */
  magnitude: number
  fingerprint: string
  area: BotArea
  severity: 1 | 2 | 3
  title: string
  detail: string
  action: BotAction | null
}

interface TableStat { r: number; w: number; q: number; n: number }
export interface BotSnapshots {
  db: {
    rls_off: string[]; anon_write: string[]; open_write_policies: string[]; secret_exposed: string[]
    role_column_writable: boolean; role_trigger_on: boolean; definer_public: string[]; definer_no_path: string[]; public_buckets: string[]; public_views: string[]
    customer_open: string[]; customer_rules: string[]
  } | null
  traffic: { tables: Record<string, TableStat> } | null
  service: (Record<string, number | Array<{ id: string; name: string; n: number }>> & { pii_staff: Array<{ id: string; name: string; n: number }> }) | null
  guard: {
    settings: { enabled: boolean; auto_block: boolean; rate_limit: boolean; alert: boolean; threshold: number; window: number } | null
    recipients: number; events_1h: number; severe_ips_1h: number; oldest_event_days: number
    slow_attackers: Array<{ ip: string; score: number; events: number; paths: number; rules: string[] }>
    repeat_blocked: Array<{ ip: string; times: number }>
    active_blocks: string[]; cron_jobs: string[]; cron_failed: Record<string, number>
  } | null
  /** 문 두드리기 결과 — 이번에 두드리지 않았으면 없음(판정하지 않는다). 끝내지 못한 점검도 그때까지 확인된 열린 곳은 싣는다(닫는 판단은 실행 쪽이 '읽지 못한 영역'으로 미룬다) */
  probe?: { open: ProbeOpen[] } | null
}

/** 앞 정기 점검이 남긴 숫자 — 최근 것부터('지금 점검'은 간격이 들쭉날쭉해 넣지 않는다) */
export interface BotHistoryEntry { at: number; service: Record<string, number>; tables: Record<string, { r: number; w: number }> }
export interface BotContext {
  now: number; history: BotHistoryEntry[]; baseline: BotBaseline; allowIps: string[]; staffIps: string[]
  /** 학습 대응 단계 — 읽지 못했으면 생략(판정하지 않는다) */
  learning?: { mode: 'observe' | 'soft' | 'block'; blockRequestedAt: string | null; ready: boolean } | null
}
export interface BotEvaluation { findings: BotFinding[]; baseline: BotBaseline | null }

/** 개인정보·계약서가 든 저장소 — 공개되면 기준 승인 대상이 아니라 바로 위험 */
const PRIVATE_BUCKETS = new Set(['chat-attachments', 'contract-archives', 'return-evidence', 'user-documents', 'nlsearch-models'])
/** 직원 개인이 드러나는 결과 — 마스터에게만 보인다 */
export const PII_PREFIX = 'service:pii:'
const MIN_HISTORY = 6
const SPIKE_RATIO = 5
const READS_PER_HOUR = 5_000_000
const WRITES_PER_HOUR = 5_000
const LOW_THRESHOLD = 50
const ATTACK_IPS = 10
/** 이보다 짧은 간격은 시간당으로 환산하지 않는다(몇 분치가 부풀려진다) */
const MIN_GAP_HOURS = 0.5
const MAX_BLOCK_PROPOSALS = 50

/** 최근 1시간 건수의 최소 기준 — 평소의 5배를 넘고 이 값도 넘어야 급증으로 본다 */
const SERVICE_RULES: Array<{ key: string; floor: number; severity: 2 | 3; title: string; hint: string }> = [
  { key: 'anon_signups', floor: 100, severity: 2, title: '임시 계정이 급격히 늘었습니다', hint: '자동화 접속이 임시 계정을 대량으로 만들고 있을 수 있습니다.' },
  { key: 'signups', floor: 30, severity: 2, title: '회원가입이 급격히 늘었습니다', hint: '자동화 가입일 수 있습니다. 고객목록에서 새 가입자를 확인해 주세요.' },
  { key: 'otp_sent', floor: 30, severity: 3, title: '인증번호 문자 발송이 급격히 늘었습니다', hint: '문자 요금을 노린 반복 발송일 수 있습니다.' },
  { key: 'holds', floor: 40, severity: 2, title: '예약신청 생성이 급격히 늘었습니다', hint: '재고를 묶어 두려는 자동화 신청일 수 있습니다.' },
  { key: 'chat_messages', floor: 200, severity: 2, title: '고객 채팅이 급격히 늘었습니다', hint: 'AI 채팅을 반복 호출하고 있을 수 있습니다.' },
  { key: 'payments_failed', floor: 3, severity: 3, title: '환불·취소 처리 실패가 늘었습니다', hint: '결제사 장애이거나 환불 뒤 기록이 실패한 것일 수 있습니다.' },
]

const RULE_LABEL: Record<string, string> = { probe: '숨은 경로 탐색', scanner: '공격 도구 접속', ai_agent: 'AI·자동화 접속', injection: '공격 문자열', login_attack: '로그인 공격', prompt_injection: 'AI 채팅 조작', abuse: '짧은 시간 반복 요청' }
const SHARED_IP_NOTE = '회사·학교·통신사 공용 접속지면 다른 고객도 함께 막힙니다.'

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const oneOf = <T extends string>(list: readonly T[], v: unknown): T | null => list.find((x) => x === v) ?? null
const isIp = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f.:]{3,45}$/i.test(v) && normalizeIp(v) === v

/** DB 에 저장된 조치를 실행 전에 다시 검사한다 — 허용 목록 밖이면 null */
export function parseAction(raw: unknown): BotAction | null {
  if (!isRecord(raw)) return null
  switch (raw.type) {
    case 'block_ip':
      return isIp(raw.ip) && (raw.minutes === 1440 || raw.minutes === 10080) ? { type: 'block_ip', ip: raw.ip, minutes: raw.minutes } : null
    case 'unblock_ip':
      return isIp(raw.ip) ? { type: 'unblock_ip', ip: raw.ip } : null
    case 'setting_on': {
      const key = oneOf(SETTING_KEYS, raw.key)
      return key ? { type: 'setting_on', key } : null
    }
    case 'block_threshold':
      return raw.value === LOW_THRESHOLD ? { type: 'block_threshold', value: LOW_THRESHOLD } : null
    case 'accept_baseline': {
      const key = oneOf(BASELINE_KEYS, raw.key)
      const values = Array.isArray(raw.values) ? raw.values.filter((v): v is string => typeof v === 'string' && v.length <= 1000) : []
      return key && values.length > 0 && values.length === (raw.values as unknown[]).length ? { type: 'accept_baseline', key, values } : null
    }
    case 'learned_block_on':
      return { type: 'learned_block_on' }
    default:
      return null
  }
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length === 0 ? 0 : s[Math.floor((s.length - 1) / 2)]
}
const names = (xs: string[]): string => (xs.length > 12 ? `${xs.slice(0, 12).join(', ')} 외 ${xs.length - 12}개` : xs.join(', '))
/** 목록이 달라지면 다른 결과가 되도록 하는 짧은 지문 */
const digest = (xs: string[]): string => createHash('sha256').update([...xs].sort().join('\n')).digest('hex').slice(0, 12)
const state = (f: Omit<BotFinding, 'kind' | 'magnitude'>, magnitude = 0): BotFinding => ({ ...f, kind: 'state', magnitude })
const event = (f: Omit<BotFinding, 'kind' | 'magnitude'>, magnitude: number): BotFinding => ({ ...f, kind: 'event', magnitude })
const num = (n: number): string => Math.round(n).toLocaleString('ko-KR')

function checkDb(d: NonNullable<BotSnapshots['db']>, ctx: BotContext): BotFinding[] {
  const out: BotFinding[] = []
  const critical = (key: string, title: string, list: string[]): void => {
    if (list.length > 0) out.push(state({ fingerprint: `db:${key}:${digest(list)}`, area: 'db', severity: 3, title, detail: names(list), action: null }))
  }
  critical('customer_open', '고객·대여주문 정보를 본인이 아닌 사람도 볼 수 있습니다', d.customer_open)
  critical('rls_off', '고객 자료 보호가 꺼진 표가 있습니다', d.rls_off)
  critical('secret', '서버만 읽어야 하는 표가 밖으로 열려 있습니다', d.secret_exposed)
  critical('open_write', '누구나 고칠 수 있는 표가 있습니다', [...new Set([...d.anon_write, ...d.open_write_policies])])
  if (d.role_column_writable) out.push(state({ fingerprint: 'db:role_writable', area: 'db', severity: 3, title: '회원이 자신의 관리자 등급을 바꿀 수 있는 상태입니다', detail: '', action: null }))
  if (!d.role_trigger_on) out.push(state({ fingerprint: 'db:role_trigger', area: 'db', severity: 3, title: '관리자 등급 보호 장치가 꺼져 있습니다', detail: '', action: null }))

  const leaked = d.public_buckets.filter((b) => PRIVATE_BUCKETS.has(b))
  critical('private_bucket', '개인정보 파일 저장소가 공개돼 있습니다', leaked)

  const unknown = (key: 'definer_public' | 'public_buckets' | 'public_views' | 'customer_rules', title: string, list: string[]): void => {
    const known = new Set(ctx.baseline[key] ?? [])
    const fresh = list.filter((x) => !known.has(x))
    if (fresh.length === 0) return
    // 기준이 한 번도 없었으면 기존 항목의 첫 확인(낮음), 기준이 있는데 늘었으면 새로 열린 것(주의)
    out.push(state({ fingerprint: `db:${key}:${digest(fresh)}`, area: 'db', severity: ctx.baseline[key] ? 2 : 1, title: `${title} ${fresh.length}개`, detail: names(fresh), action: { type: 'accept_baseline', key, values: fresh } }))
  }
  unknown('customer_rules', '고객·대여주문 정보를 읽는 규칙·기능이 추가되거나 바뀌었습니다', d.customer_rules)
  unknown('definer_public', '확인되지 않은 로그인 없이 호출되는 서버 기능', d.definer_public)
  unknown('public_buckets', '확인되지 않은 공개 파일 저장소', d.public_buckets.filter((b) => !PRIVATE_BUCKETS.has(b)))
  unknown('public_views', '확인되지 않은 공개 조회 화면(표 보호를 거치지 않음)', d.public_views)
  if (d.definer_no_path.length > 0) {
    out.push(state({ fingerprint: `db:no_path:${digest(d.definer_no_path)}`, area: 'db', severity: 1, title: `실행 위치가 고정되지 않은 서버 기능 ${d.definer_no_path.length}개`, detail: names(d.definer_no_path), action: null }))
  }
  return out
}

/** 이웃한 점검 사이의 시간당 증가량. 통계가 초기화돼 줄었거나 간격이 너무 짧으면 버린다 */
function hourlyRate(newer: { at: number; v: number | undefined }, older: { at: number; v: number | undefined }): number | null {
  const hours = (newer.at - older.at) / 3600_000
  if (newer.v === undefined || older.v === undefined || hours < MIN_GAP_HOURS || newer.v < older.v) return null
  return (newer.v - older.v) / hours
}

function checkTraffic(t: NonNullable<BotSnapshots['traffic']>, ctx: BotContext): BotFinding[] {
  const out: BotFinding[] = []
  // 트래픽을 읽지 못한 회차는 건너뛰고, 너무 가까운 회차 대신 그 앞 회차와 비교한다
  const past = ctx.history.filter((h) => Object.keys(h.tables).length > 0)
  const prev = past.find((h) => ctx.now - h.at >= MIN_GAP_HOURS * 3600_000)
  if (!prev || past.length < MIN_HISTORY) return out
  for (const [table, cur] of Object.entries(t.tables)) {
    for (const [kind, label, floor] of [['r', '읽기', READS_PER_HOUR], ['w', '쓰기', WRITES_PER_HOUR]] as const) {
      const rate = hourlyRate({ at: ctx.now, v: cur[kind] }, { at: prev.at, v: prev.tables[table]?.[kind] })
      if (rate === null || rate < floor) continue
      const usual = past.slice(0, -1)
        .map((h, i) => hourlyRate({ at: h.at, v: h.tables[table]?.[kind] }, { at: past[i + 1].at, v: past[i + 1].tables[table]?.[kind] }))
        .filter((x): x is number => x !== null)
      if (usual.length < MIN_HISTORY - 1 || rate <= median(usual) * SPIKE_RATIO) continue
      out.push(event({ fingerprint: `traffic:${kind === 'r' ? 'read' : 'write'}:${table}`, area: 'traffic', severity: 2, title: `데이터 ${label}가 급격히 늘었습니다 — ${table}`, detail: `시간당 ${num(rate)}줄 (평소 ${num(median(usual))}줄)`, action: null }, rate))
    }
  }
  return out
}

function checkService(s: NonNullable<BotSnapshots['service']>, ctx: BotContext): BotFinding[] {
  const out: BotFinding[] = []
  for (const rule of SERVICE_RULES) {
    const raw = s[rule.key]
    const cur = typeof raw === 'number' ? raw : 0
    const past = ctx.history.map((h) => h.service[rule.key]).filter((x): x is number => typeof x === 'number')
    const usual = past.length >= MIN_HISTORY ? median(past) : null
    const limit = usual === null ? rule.floor * 3 : Math.max(rule.floor, usual * SPIKE_RATIO)
    if (cur < limit) continue
    out.push(event({ fingerprint: `service:spike:${rule.key}`, area: 'service', severity: rule.severity, title: rule.title, detail: `최근 1시간 ${num(cur)}건${usual === null ? '' : ` (평소 ${num(usual)}건)`}. ${rule.hint}`, action: null }, cur))
  }
  for (const p of s.pii_staff) {
    out.push(event({ fingerprint: `${PII_PREFIX}${digest([p.id])}`, area: 'service', severity: 3, title: '직원 한 명이 고객정보를 대량으로 열람했습니다', detail: `${p.name.slice(0, 40)} — 1시간에 고객 ${num(p.n)}명`, action: null }, p.n))
  }
  const stuck = typeof s.webhooks_stuck === 'number' ? s.webhooks_stuck : 0
  if (stuck >= 5) {
    out.push(state({ fingerprint: 'service:webhook', area: 'service', severity: 2, title: '처리되지 않은 결제 통지가 쌓여 있습니다', detail: `1시간 넘게 밀린 통지 ${num(stuck)}건`, action: null }, stuck))
  }
  return out
}

function checkGuard(g: NonNullable<BotSnapshots['guard']>, ctx: BotContext): BotFinding[] {
  const out: BotFinding[] = []
  const add = (f: Omit<BotFinding, 'area' | 'kind' | 'magnitude'>, magnitude = 0): void => { out.push(state({ ...f, area: 'guard' }, magnitude)) }
  const s = g.settings
  if (s) {
    const off: Array<[boolean, SettingKey, 2 | 3, string]> = [
      [s.enabled, 'enabled', 3, '보안 관제가 꺼져 있습니다'],
      [s.auto_block, 'auto_block', 2, '위험 접속지 자동 차단이 꺼져 있습니다'],
      [s.rate_limit, 'rate_limit_enabled', 2, '요청 횟수 제한이 꺼져 있습니다'],
      [s.alert, 'alert_enabled', 2, '긴급 경보가 꺼져 있습니다'],
    ]
    for (const [on, key, severity, title] of off) if (!on) add({ fingerprint: `guard:off:${key}`, severity, title, detail: key === 'alert_enabled' ? '켜면 푸시를 보내고, 문자 발송이 켜져 있으면 문자도 나갑니다.' : '', action: { type: 'setting_on', key } })
  }
  if (g.recipients === 0) add({ fingerprint: 'guard:no_recipient', severity: 2, title: '긴급 경보를 받을 매니저 이상 계정이 없습니다', detail: '', action: null })
  if (g.oldest_event_days > 16) add({ fingerprint: 'guard:cleanup', severity: 2, title: '탐지 기록 자동 정리가 멈춰 있습니다', detail: `가장 오래된 기록 ${g.oldest_event_days}일 전 (보관 기간 14일)`, action: null })

  // 승인 요청이 서 있어도 가장 최근 매일 판단이 '지금도 조건 충족'일 때만 제안한다
  if (ctx.learning?.mode === 'soft' && ctx.learning.blockRequestedAt && ctx.learning.ready) {
    add({
      fingerprint: 'guard:learned_block_ready', severity: 2, title: '행동 판별을 자동 차단 단계로 올릴 준비가 됐습니다',
      detail: '속도 제한 단계에서 정해 둔 기간 동안 평소 손님을 잘못 의심한 비율이 기준 안이었습니다. 승인하면 자동화 행동으로 의심되는 접속지에서 공격 징후가 함께 잡힐 때 자동 차단합니다(학습 점수만으로는 차단하지 않습니다). 기준을 벗어나면 스스로 관찰 단계로 내려가고, 다시 올리려면 승인이 또 필요합니다.',
      action: { type: 'learned_block_on' },
    })
  }

  const threshold = s?.threshold ?? 100
  if (g.severe_ips_1h >= ATTACK_IPS) {
    const strict = threshold <= LOW_THRESHOLD
    out.push(event({
      fingerprint: 'guard:mass_attack', area: 'guard', severity: 3, title: '여러 접속지에서 동시에 공격이 들어왔습니다',
      detail: `1시간에 위험 등급 접속지 ${num(g.severe_ips_1h)}곳.${strict ? '' : ` 차단 기준을 ${num(threshold)}점에서 ${LOW_THRESHOLD}점으로 낮추면 더 빨리 막고, 직접 되돌릴 때까지 유지됩니다.`}`,
      action: strict ? null : { type: 'block_threshold', value: LOW_THRESHOLD },
    }, g.severe_ips_1h))
  }

  const protectedIps = new Set([...ctx.allowIps, ...ctx.staffIps])
  const blockable = (ip: string): boolean => isIp(ip) && !isPrivateIp(ip) && !protectedIps.has(ip)
  const repeated = new Set<string>()
  for (const r of g.repeat_blocked) {
    if (!blockable(r.ip)) continue
    repeated.add(r.ip)
    add({ fingerprint: `guard:repeat:${r.ip}`, severity: 2, title: `차단이 되풀이되는 접속지 ${r.ip}`, detail: `14일 동안 자동 차단 ${num(r.times)}회. ${SHARED_IP_NOTE}`, action: { type: 'block_ip', ip: r.ip, minutes: 10080 } }, r.times)
  }
  for (const a of g.slow_attackers.filter((x) => x.score >= threshold && !repeated.has(x.ip) && blockable(x.ip)).slice(0, MAX_BLOCK_PROPOSALS)) {
    const why = a.rules.map((r) => RULE_LABEL[r] ?? '기타').join('·')
    add({ fingerprint: `guard:slow:${a.ip}`, severity: 2, title: `차단되지 않은 공격 의심 접속지 ${a.ip}`, detail: `${why} — 24시간 ${num(a.events)}건, 주소 ${num(a.paths)}곳, 합산 ${num(a.score)}점 (차단 기준 ${num(threshold)}점). ${SHARED_IP_NOTE}`, action: { type: 'block_ip', ip: a.ip, minutes: 1440 } }, a.score)
  }
  const staff = new Set(ctx.staffIps)
  for (const ip of g.active_blocks) {
    if (isIp(ip) && staff.has(ip)) add({ fingerprint: `guard:staff_blocked:${ip}`, severity: 2, title: `직원이 쓰는 접속지가 자동 차단돼 있습니다 ${ip}`, detail: '최근 7일 안에 관리자 로그인 기록이 있습니다. 계정이 도용된 접속일 수도 있으니 본인 접속이 맞는지 확인한 뒤 해제해 주세요.', action: { type: 'unblock_ip', ip } })
  }

  const active = new Set(g.cron_jobs)
  for (const job of ctx.baseline.cron_jobs ?? []) {
    if (!active.has(job)) add({ fingerprint: `guard:cron_missing:${job}`, severity: 2, title: '자동 작업이 멈췄습니다', detail: job, action: { type: 'accept_baseline', key: 'cron_jobs', values: [job] } })
  }
  for (const [job, n] of Object.entries(g.cron_failed)) {
    if (n >= 3) add({ fingerprint: `guard:cron_failed:${job}`, severity: 2, title: '자동 작업이 되풀이 실패하고 있습니다', detail: `${job} — 24시간 ${num(n)}회`, action: null })
  }
  return out
}

const MAX_PROBE_FINDINGS = 40

function checkProbe(p: NonNullable<BotSnapshots['probe']>): BotFinding[] {
  const shown = p.open.slice(0, MAX_PROBE_FINDINGS).map((o) => {
    const fp = `probe:${o.kind}:${o.path}`
    return state({
      fingerprint: fp.length <= 160 ? fp : `probe:${o.kind}:${digest([o.path])}`, area: PROBE_AREA, severity: 3,
      title: o.kind === 'page' ? '로그인 없이 내용이 나가는 관리 화면이 있습니다' : '로그인 없이 응답하는 관리 기능이 있습니다',
      detail: `${o.path.slice(0, 300)} — 로그인하지 않은 요청에 ${o.kind === 'page' ? '화면 내용' : '정상 응답'}이 나갔습니다. 코드에서 권한 확인을 넣어야 닫힙니다.`,
      action: null,
    })
  })
  // 한도를 넘은 나머지는 수만 알린다 — 보이는 목록이 전부인 것처럼 읽히지 않게.
  // 규모 값은 두지 않는다 — 끝내지 못한 회차에서 나머지 수가 줄었다 늘면 '규모가 커짐'으로 같은 경보가 다시 울린다
  const rest = p.open.length - shown.length
  if (rest > 0) shown.push(state({ fingerprint: 'probe:more', area: PROBE_AREA, severity: 3, title: '로그인 없이 열린 곳이 더 있습니다', detail: `목록에 싣지 못한 곳이 ${rest}곳 더 있습니다. 위 항목을 닫은 뒤 다시 점검하면 이어서 나옵니다.`, action: null }))
  return shown
}

/** 점검 자료 → 결과. 읽지 못한 영역(null)은 판정하지 않는다 */
export function evaluate(s: BotSnapshots, ctx: BotContext): BotEvaluation {
  const findings = [
    ...(s.db ? checkDb(s.db, ctx) : []),
    ...(s.traffic ? checkTraffic(s.traffic, ctx) : []),
    ...(s.service ? checkService(s.service, ctx) : []),
    ...(s.guard ? checkGuard(s.guard, ctx) : []),
    ...(s.probe ? checkProbe(s.probe) : []),
  ]
  // 지금 도는 작업만 넘긴다 — 기존 기준과 합치는 일은 DB 가 한 번에 한다
  return { findings, baseline: s.guard ? { cron_jobs: s.guard.cron_jobs } : null }
}
