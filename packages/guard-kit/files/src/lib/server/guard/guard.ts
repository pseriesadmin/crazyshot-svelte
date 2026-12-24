// guard/guard.ts — 요청 검사·기록·자동 차단 조립 (호스트는 getAdmin 등 의존만 주입한다 — 모듈 키트 코어)
//
// 흐름(hooks 한 곳에서 호출):  check(요청) →
//   ① 설정이 꺼져 있거나 사설 주소면 통과  ② 예외 IP 면 통과  ③ 차단 목록에 있으면 차단(403)
//   ④ 아니면 징후 탐지(경로·UA·공격 문자열·폭주) → 이벤트 기록 → 점수 합이 임계값 이상이면 자동 차단(다음 요청부터)
//   ④-2 행동 판별(학습)로 '의심'이 된 접속지는 대응 단계에 따라: 관찰만 → 기록 / 속도 제한 → 짧은 시간에 몰린 요청만 429 / 자동 차단(승인 뒤) → 규칙 징후가 함께 있을 때만 차단
//   ④-3 관리자 조치(#928): 속도 제한을 건 접속지는 읽기 요청만 429 · 정상으로 표시한 접속지는 학습 대응에서 뺀다 · 비상 방어 중에는 자동 차단 기준 절반 + 징후가 잡힌 접속지 속도 제한
//   ④-4 필터 칩(#935): DB 에 저장된 작은 규칙. 시험 칩은 걸린 횟수만 모으고, 적용 칩은 가산점을 주거나 속도 제한을 건다 — 칩만으로는 차단되지 않는다(가산점은 다른 징후로 차단 판단이 열릴 때 한 번, 가장 높은 칩 하나 몫만 더해진다)
//   ⑤ 위험 등급(3) 징후·자동 차단 발동은 호스트의 긴급 경보(onAlert)로 넘긴다 — 중복 억제·수신자·발송은 호스트(alert.ts) 몫
// 안전장치: 모든 DB 오류는 통과(fail-open) · 사설 주소·예외 IP·현재 CMS 직원 접속지는 자동 차단하지 않는다.
import type { SupabaseClient } from '@supabase/supabase-js'
import { createBurstDetector, type BurstRule } from './burst'
import { CHIP_LIMITS, createChipEvaluator, type ChipStatRow } from './chips'
import { autoOffChip, fetchLiveChipRows } from './chipStore'
import { createProbeCollector, type ProbeRow } from './probes'
import { fetchActiveControls, fetchEmergencyUntil, type IpControlKind } from './controls'
import { cleanDecoyPaths, detectDecoy } from './decoy'
import { isPrivateIp, normalizeIp, parseIpList } from './ip'
import { detectRequest, isExemptPath, isExemptPrefix, queryForRecord } from './signatures'
import { blockIp, fetchActiveBlocks, fetchSettings, insertEvents, recentScore, type BlockedEntry } from './store'
import { createVisitCollector, type VisitRow } from './learner/features'
import { fetchLatestBehavior, fetchLearningSettings, setResponseMode } from './learner/store'
import { DEFAULT_GUARD_SETTINGS, DEFAULT_LEARNING_SETTINGS, type Detection, type GuardAlert, type GuardEvent, type GuardSettings, type LearningSettings, type RequestInfo } from './types'

export interface GuardDeps {
  /** service_role 클라이언트 — 없으면(환경변수 없음) 검사를 하지 않는다 */
  getAdmin: () => SupabaseClient | null
  /** 자동 차단에서 제외할 접속지(예: 최근 로그인한 관리자 직원) — 선택 */
  getProtectedIps?: (admin: SupabaseClient) => Promise<string[]>
  /** 환경변수 등으로 고정한 예외 IP */
  envAllowIps?: string
  burstRules?: BurstRule[]
  now?: () => number
  /** 상태 캐시 시간(기본 30초) */
  stateTtlMs?: number
  /** 점수 높은 이벤트 기록을 기다리는 최대 시간(기본 1.5초) */
  recordWaitMs?: number
  /** 상태 조회를 기다리는 최대 시간(기본 1.5초) */
  stateWaitMs?: number
  /** 인스턴스당 분당 DB 기록 상한(기본 120) */
  maxPersistPerMin?: number
  /** 긴급 경보 처리(푸시·문자 등) — 위험 등급(3) 징후 기록·자동 차단 발동 시 호출. 실패·지연은 요청에 영향을 주지 않는다 */
  onAlert?: (alert: GuardAlert) => Promise<void>
  /** 경보 처리를 기다리는 최대 시간(기본 2초) */
  alertWaitMs?: number
  /**
   * 관제 작동 이상 알림 — 상태(설정·차단 목록) 조회 실패가 계속 이어져 검사가 통과 처리만 하고 있을 때 호출한다.
   * 인스턴스마다 따로 센다(여러 인스턴스의 중복 억제는 호스트 몫). 실패·지연은 요청에 영향을 주지 않는다.
   */
  onHealthAlert?: (info: GuardHealthInfo) => Promise<void>
  /** 실패가 이만큼 이어지면 알린다(기본 3분) */
  healthAlertAfterMs?: number
  /** 같은 인스턴스가 다시 알리기까지의 간격(기본 1시간) */
  healthAlertRepeatMs?: number
  /** 함정 주소 목록(기본 DEFAULT_DECOY_PATHS) — 빈 배열이면 함정을 쓰지 않는다. robots.txt 의 접근 금지 목록과 같아야 한다 */
  decoyPaths?: string[]
  /** 학습 재료 수집용 접속지 해시(키가 있는 단방향) — 없으면 수집하지 않는다 */
  visitHash?: (ip: string) => string
  /**
   * 행동 판별의 수집·대응에서 빼는 주소 앞머리(기본 '/cms', '/api/cms') — 관리자 화면·기능, 결제·계약 서명·인증처럼 속도 제한이 걸리면 안 되는 흐름을 넣는다.
   * 이 주소들은 평소 행동으로 배우지도 않고, 의심 접속지여도 속도 제한·학습 차단을 걸지 않는다(규칙 탐지·기존 차단은 그대로).
   */
  learnedExemptPrefixes?: string[]
  /** 직원만 여는 주소(기본 ['/cms', '/api/cms']) — 여기가 실제로 열린 접속지는 방문 집계에서 직원으로 표시한다 */
  staffPathPrefixes?: string[]
  /** 위 주소 가운데 로그인 없이 열리는 곳(기본 ['/cms/login']) — 직원 표시를 만들지 않는다 */
  staffPublicPrefixes?: string[]
  /** 모인 방문 요약을 저장소로 넘긴다(응답 뒤 실행은 호스트 몫) — 없으면 수집하지 않는다 */
  onVisitFlush?: (rows: VisitRow[]) => void
  /** 모인 칩 성적(걸린 횟수)을 저장소로 넘긴다(응답 뒤 실행은 호스트 몫) — 없으면 성적을 저장하지 않는다(칩 판정은 그대로 한다) */
  onChipFlush?: (rows: ChipStatRow[]) => void
  /** 없는 주소를 두드린 기록의 저장(1분마다, 응답 뒤) — 연결하지 않으면 모으지 않는다(칩 자동 생성 재료) */
  onProbeFlush?: (rows: ProbeRow[]) => void
}

export interface GuardHealthInfo {
  /** 연속 실패 횟수 */
  failures: number
  /** 첫 실패부터 지금까지(ms) */
  failingForMs: number
}

export interface GuardVerdict {
  blocked: boolean
  /** 속도 제한에 걸린 요청 — 호스트는 429 와 Retry-After 로 답한다(차단 아님, 잠시 뒤 다시 된다) */
  throttled?: { retryAfterSec: number }
  /** 이번 요청에서 새로 탐지된 징후 */
  detections: Detection[]
}

const PASS: GuardVerdict = { blocked: false, detections: [] }

/** 주소 뒤쪽(쿼리)까지 기록할 만큼 뚜렷한 공격 징후인가 */
const showsAttack = (d: Detection): boolean => ['injection', 'probe', 'scanner'].includes(d.category) && d.severity >= 2

export function createGuard(deps: GuardDeps) {
  const now = deps.now ?? Date.now
  const ttl = deps.stateTtlMs ?? 30_000
  const recordWait = deps.recordWaitMs ?? 1500
  const stateWait = deps.stateWaitMs ?? 1500
  /** 인스턴스당 분당 DB 기록 상한 — 주소를 계속 바꾸는 폭주가 DB 쓰기를 키우지 못하게 한다(초과분은 기록 생략) */
  const maxPersistPerMin = deps.maxPersistPerMin ?? 120
  const alertWait = deps.alertWaitMs ?? 2000
  /** 같은 접속지의 경보 처리는 인스턴스에서 1분에 한 번만 부른다(최종 중복 억제는 호스트가 DB 로 한다) */
  const alertedAt = new Map<string, number>()
  const ALERT_LOCAL_MS = 60_000
  const MAP_CAP = 5000
  /** 기록 예산은 등급별로 따로 센다 — [0] 가벼운 징후(등급 1 이하) · [1] 주의 이상(등급 2~3). 가벼운 신호를 쏟아부어 위험 징후의 기록·차단·경보를 막는 것을 방지 */
  const budgets = [{ start: 0, used: 0 }, { start: 0, used: 0 }]
  const burst = createBurstDetector(deps.burstRules, now)
  const envAllow = parseIpList(deps.envAllowIps)

  let settings: GuardSettings = { ...DEFAULT_GUARD_SETTINGS }
  let blocked = new Map<string, number | null>() // ip → 만료 ms(null=해제 전까지)
  let loadedAt = 0
  let loading: Promise<void> | null = null
  let protectedIps = new Set<string>()
  let protectedAt = 0
  const dedupe = new Map<string, number>()
  const DEDUPE_MS = 60_000
  const healthAfter = deps.healthAlertAfterMs ?? 3 * 60_000
  const healthRepeat = deps.healthAlertRepeatMs ?? 60 * 60_000
  const HEALTH_MIN_FAILURES = 3
  /** 상태 조회 연속 실패 — failSince 0 = 정상 */
  let failSince = 0
  let failCount = 0
  let healthAlertedAt = 0
  const decoyPaths = cleanDecoyPaths(deps.decoyPaths)
  let learning: LearningSettings = { ...DEFAULT_LEARNING_SETTINGS }
  const collector = deps.visitHash && deps.onVisitFlush ? createVisitCollector({ hash: deps.visitHash, now }) : null
  /** 행동 판별 범위를 다시 읽는 간격 · 이보다 오래된 범위는 쓰지 않는다 */
  const BEHAVIOR_TTL_MS = 10 * 60_000
  const BEHAVIOR_MAX_AGE_MS = 4 * 86_400_000
  let behaviorAt = 0
  /** 지금 실린 범위를 배운 날짜(ms) — 다시 읽지 못해도 오래되면 내려놓는다 */
  let behaviorDay = 0
  const learnedExempt = (deps.learnedExemptPrefixes ?? ['/cms', '/api/cms']).map((p) => p.toLowerCase().replace(/\/+$/, '')).filter((p) => p.startsWith('/') && p.length > 1)
  /** 행동 판별이 보지 않는 요청 — 정한 주소, 정적 파일류, 다른 사이트가 불러온 요청(남이 유도할 수 있어 손님 행동으로 치지 않는다) */
  /**
   * 직원 접속인가 — 관리 화면·관리 기능이 실제로 열린(2xx) 요청. 로그인 전에는 돌려보내거나(3xx) 거절(401·403)하므로 열렸다는 것은 로그인한 직원이라는 뜻이다.
   * 로그인 화면과, 로그인 전에도 200 으로 '돌려보냄' 내용이 오는 화면 데이터 요청은 뺀다 — 호스트가 알려 준 표시(dataRequest)로 가린다(실제 서버에서는 주소에서 '/__data.json' 이 떼어져 와 주소만으로는 알 수 없다). 방문 집계에서 직원을 가려내는 데만 쓴다 — 표시돼도 세기·행동 채점·대응은 손님과 똑같다.
   */
  const staffPrefixes = (deps.staffPathPrefixes ?? ['/cms', '/api/cms']).map((p) => p.toLowerCase().replace(/\/+$/, '')).filter((p) => p.startsWith('/') && p.length > 1)
  const staffPublic = (deps.staffPublicPrefixes ?? ['/cms/login']).map((p) => p.toLowerCase().replace(/\/+$/, '')).filter((p) => p.startsWith('/') && p.length > 1)
  const under = (list: string[], lowerPath: string): boolean => list.some((p) => lowerPath === p || lowerPath.startsWith(`${p}/`))
  /** 화면·기능을 실제로 여는 요청 방식 — 그 밖(허용 방식 문의 OPTIONS 등)은 로그인 확인을 거치지 않고도 정상 응답이 나갈 수 있어 직원 표시에 쓰지 않는다 */
  const STAFF_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'])
  const isStaffHit = (lowerPath: string, status: number, dataRequest: boolean, method: string): boolean =>
    status >= 200 && status < 300 && STAFF_METHODS.has(method) && !dataRequest && !lowerPath.endsWith('/__data.json') && under(staffPrefixes, lowerPath) && !under(staffPublic, lowerPath)
  const learnedSkips = (info: RequestInfo, lowerPath: string): boolean =>
    info.secFetchSite === 'cross-site' || isExemptPath(lowerPath) || learnedExempt.some((p) => lowerPath === p || lowerPath.startsWith(`${p}/`))
  /** 속도 제한 — 의심 접속지도 10초에 이만큼은 그대로 통과한다(사람이 화면을 넘기는 속도는 걸리지 않는다) */
  const THROTTLE_WINDOW_MS = 10_000
  const THROTTLE_MAX = 20
  /** 비상 방어로 낮춘 기준에만 걸린 자동 차단의 최대 시간(분) */
  const EMERGENCY_BLOCK_MAX_MINUTES = 60
  const throttle = new Map<string, { start: number; used: number }>()
  /** 칩 가산점이 차단 기준에서 차지할 수 있는 몫 */
  const CHIP_BONUS_SHARE = 0.3
  /** 칩 목록을 이만큼 다시 읽지 못하면 내려놓는다 */
  const CHIP_MAX_AGE_MS = 10 * 60_000
  /** 안전 차단기 — 이 인스턴스에서 10분 안에 이만큼 서로 다른 접속지가 학습 대응에 걸리면 학습이 틀렸다고 보고 '관찰만'으로 내린다 */
  const BREAKER_WINDOW_MS = 10 * 60_000
  const BREAKER_IPS = 15
  const acted = new Map<string, number>()
  let breakerUntil = 0
  /** 관리자가 접속지에 건 조치(ip → 종류·끝나는 ms) — 속도만 제한 · 정상으로 표시 */
  let controls = new Map<string, { kind: IpControlKind; exp: number }>()
  /** 비상 방어가 꺼지는 시각(ms) — 0 = 꺼짐. 켜져 있는 동안 자동 차단 기준이 절반이 되고, 징후가 잡힌 접속지는 속도 제한을 받는다 */
  let emergencyUntil = 0
  /** 비상 방어 중 징후가 잡힌 접속지(ip → 풀리는 ms) */
  const watched = new Map<string, number>()
  const emergencyOn = (): boolean => now() < emergencyUntil
  /** 지금 유효한 조치 — 기간이 지났으면 없는 것으로 본다 */
  function controlOf(ip: string): IpControlKind | null {
    const c = controls.get(ip)
    if (!c) return null
    if (c.exp <= now()) {
      controls.delete(ip)
      return null
    }
    return c.kind
  }
  /** 필터 칩 — 칩 목록은 설정과 같은 주기로 다시 읽는다. 속도 제한 창과 안전 차단기는 학습 대응과 따로 센다(한 요청을 두 번 세지 않게) */
  const chipEval = createChipEvaluator({ now })
  const chipThrottle = new Map<string, { start: number; used: number }>()
  /** 칩별로 속도 제한에 걸린 접속지(칩 → 접속지 → 시각) — 한 칩에 너무 많은 접속지가 걸리면 그 칩만 끈다 */
  const chipActed = new Map<string, Map<string, number>>()
  /** 안전 차단기가 끈 칩(칩 → 다시 볼 ms) — DB 에서도 끄지만, 그 저장이 실패해도 이 인스턴스는 1시간 동안 그 칩에 대응하지 않는다 */
  const chipTripped = new Map<string, number>()
  /** 없는 주소를 두드린 기록 — 칩 자동 생성의 재료(숫자 요약만) */
  const probes = deps.onProbeFlush ? createProbeCollector({ now }) : null
  /** 접속지별 칩 가산점(걸린 적용 칩 가운데 가장 높은 점수 하나, 차단 판단 창 동안만) — 기록 점수가 아니라 여기에만 둔다: 칩끼리 쌓여 차단 기준에 닿지 않게 */
  const chipPoints = new Map<string, { pts: number; exp: number }>()
  let chipLoadedAt = 0
  let chipListKey = ''
  /** 칩 목록을 오래 다시 읽지 못했으면 내려놓는다 — 꺼 둔 칩이 읽기 오류 때문에 계속 돌지 않게(설정까지 못 읽는 장애 중에도 확인한다) */
  function dropStaleChips(): void {
    if (chipEval.size() === 0 || now() - chipLoadedAt <= CHIP_MAX_AGE_MS) return
    chipEval.setChips([])
    chipPoints.clear()
    chipListKey = ''
    console.warn('[guard] 필터 칩 목록을 오래 읽지 못해 내려놓음')
  }
  function chipBonus(ip: string): number {
    const b = chipPoints.get(ip)
    if (!b) return 0
    if (now() >= b.exp) {
      chipPoints.delete(ip)
      return 0
    }
    return b.pts
  }
  /** 속도 제한 창에 한 번 센다 — 이번 요청이 한도를 넘었으면 true */
  function overLimit(ip: string, t: number, windows: Map<string, { start: number; used: number }> = throttle): boolean {
    let w = windows.get(ip)
    if (!w || t - w.start >= THROTTLE_WINDOW_MS) {
      if (windows.size >= MAP_CAP) windows.clear()
      w = { start: t, used: 0 }
      windows.set(ip, w)
    }
    w.used++
    return w.used > THROTTLE_MAX
  }

  /** 상태 조회 결과를 센다 — 한 번이라도 성공하면 처음부터. 실패가 이어지면 호스트에 알린다(기다리지 않는다) */
  function noteState(ok: boolean): void {
    if (ok) {
      failSince = 0
      failCount = 0
      return
    }
    const t = now()
    if (failSince === 0) failSince = t
    failCount++
    const onHealthAlert = deps.onHealthAlert
    if (!onHealthAlert || failCount < HEALTH_MIN_FAILURES || t - failSince < healthAfter) return
    if (healthAlertedAt !== 0 && t - healthAlertedAt < healthRepeat) return
    healthAlertedAt = t
    const info: GuardHealthInfo = { failures: failCount, failingForMs: t - failSince }
    void Promise.resolve()
      .then(() => onHealthAlert(info))
      .catch((err: unknown) => console.error('[guard] 작동 이상 알림 실패(무시):', err instanceof Error ? err.message : 'unknown'))
  }

  async function refresh(): Promise<void> {
    const admin = deps.getAdmin()
    if (!admin) return
    try {
      // 고도화 스위치는 따로 읽는다 — 표가 아직 없거나 읽지 못해도 기존 관제(설정·차단 목록)는 그대로 돌아야 한다
      // 관리자 조치·비상 방어도 따로 읽는다(#928 전 DB 에서는 못 읽는다 — 그때는 직전 값 유지, 처음이면 조치 없음)
      // 필터 칩도 따로 읽는다(#935 전 DB 에서는 못 읽는다 — 그때는 직전 목록 유지, 처음이면 칩 없음)
      const [s, list, l, c, e, chipRows] = await Promise.all([
        fetchSettings(admin), fetchActiveBlocks(admin), fetchLearningSettings(admin).catch(() => null),
        (async () => fetchActiveControls(admin, now()))().catch(() => null), (async () => fetchEmergencyUntil(admin, now()))().catch(() => null),
        (async () => fetchLiveChipRows(admin))().catch(() => null),
      ])
      settings = s
      // 읽기에 실패하면 직전 값을 그대로 둔다 — 꺼 둔 스위치가 일시 오류로 다시 켜지지 않게(한 번도 못 읽었으면 기본값)
      if (l) learning = l
      if (c) controls = new Map(c.map((x) => [x.ip, { kind: x.kind, exp: Date.parse(x.expiresAt) }]))
      if (e !== null) emergencyUntil = e
      if (chipRows) {
        // 칩 목록이 바뀌면(끄기·전체 스위치 포함) 그때까지의 가산점도 비운다 — 끈 칩의 몫이 남지 않게
        const key = JSON.stringify(chipRows)
        if (key !== chipListKey) chipPoints.clear()
        chipListKey = key
        chipEval.setChips(chipRows)
        chipLoadedAt = now()
      } else dropStaleChips()
      // 직원 접속지는 차단 판단 때만이 아니라 평소에도 맞춰 둔다 — 수집·속도 제한에서 빼기 위해(5분 캐시, 기다리지 않는다)
      void loadProtected(admin)
      void loadBehavior(admin)
      blocked = new Map(list.map((b: BlockedEntry) => [b.ip, b.expiresAt ? new Date(b.expiresAt).getTime() : null]))
      noteState(true)
    } catch (err) {
      console.error('[guard] 상태 조회 실패(통과 처리):', err instanceof Error ? err.message : 'unknown')
      noteState(false)
      dropStaleChips()
    } finally {
      // 실패해도 같은 시간 동안은 다시 조회하지 않는다 — 장애 중 요청마다 DB 를 두드리지 않게
      loadedAt = now()
    }
  }

  /** 배운 평소 범위를 수집기에 싣는다 — 못 읽으면 직전 값 유지, 너무 오래됐거나 학습이 꺼져 있으면 채점하지 않는다 */
  async function loadBehavior(admin: SupabaseClient): Promise<void> {
    if (!collector || now() - behaviorAt < BEHAVIOR_TTL_MS) return
    behaviorAt = now()
    try {
      if (!learning.learn) return collector.setModel(null)
      const b = await fetchLatestBehavior(admin)
      behaviorDay = b ? Date.parse(`${b.day}T00:00:00.000Z`) : 0
      collector.setModel(b !== null && now() - behaviorDay <= BEHAVIOR_MAX_AGE_MS ? b.model : null)
    } catch {
      // 조회 실패(표·칸이 아직 없음 포함) — 이전 값을 쓰되, 그 값이 너무 오래됐으면 내려놓는다
      if (now() - behaviorDay > BEHAVIOR_MAX_AGE_MS) collector.setModel(null)
    }
  }

  /** 학습 대응에 걸린 접속지를 센다 — 한꺼번에 너무 많으면 차단기를 내린다(true = 방금 내려감) */
  function noteActed(ip: string): boolean {
    const t = now()
    acted.set(ip, t)
    if (acted.size > BREAKER_IPS) for (const [k, v] of acted) if (t - v >= BREAKER_WINDOW_MS) acted.delete(k)
    if (acted.size <= BREAKER_IPS) return false
    acted.clear()
    breakerUntil = t + 3600_000
    console.warn('[guard] 학습 대응 안전 차단기 작동 — 관찰만으로 전환')
    const admin = deps.getAdmin()
    // 다른 인스턴스도 함께 내려가게 저장된 단계를 바꾼다(실패해도 이 인스턴스는 1시간 관찰만)
    if (admin) void setResponseMode(admin, { mode: 'observe', reason: 'breaker' }).then(() => { loadedAt = 0 }).catch((err: unknown) => console.error('[guard] 대응 단계 내리기 실패(무시):', err instanceof Error ? err.message : 'unknown'))
    return true
  }

  /**
   * 행동 판별이 '의심'으로 본 접속지에 대한 대응 — 대응 단계에 따라 기록만·속도 제한·차단 근거를 돌려준다.
   * 학습 점수만으로는 차단하지 않는다: 차단은 승인된 '자동 차단' 단계에서, 이번 요청에 공격 징후(탐색·공격 문자열·공격 도구, 주의 이상)가 함께 잡혔고 남이 유도한 요청이 아닐 때만.
   * 요청량 징후(폭주)는 근거로 치지 않는다 — 학습 점수와 같은 종류의 신호라 겹쳐 세게 된다.
   * 속도 제한은 읽기 요청(GET·HEAD)에만 건다 — 결제·서명·저장처럼 한 번에 끝나야 하는 요청은 막지 않는다.
   */
  function learnedResponse(ip: string, info: RequestInfo, found: Detection[]): { detection: Detection; retryAfterSec?: number } | null {
    if (!collector || !learning.learn || learnedSkips(info, info.path.split('?')[0].toLowerCase())) return null
    const v = collector.suspect(ip)
    if (!v || protectedIps.has(ip)) return null
    const t = now()
    const stored = !learning.respond || t < breakerUntil ? 'observe' : learning.mode
    // 비상 방어 중에는 '관찰만'이어도 속도 제한까지는 건다 — 학습 자동 대응을 꺼 두었거나 안전 차단기가 내려가 있으면 그대로 관찰만
    const mode = stored === 'observe' && learning.respond && emergencyOn() && t >= breakerUntil ? 'soft' : stored
    const detail = { learned_score: v.score, reasons: v.reasons }
    if (mode === 'observe') return { detection: { category: 'abuse', signature: 'learned_suspect', severity: 1, score: 0, detail } }
    // 브라우저가 스스로 보낸 요청(같은 사이트·주소창 입력)이거나, 브라우저 표식이 전혀 없는 도구의 요청만 근거로 본다 — 다른 페이지가 끼워 넣은 요청은 근거가 아니다
    const own = info.secFetchSite === 'same-origin' || info.secFetchSite === 'none' || (!info.secFetchSite && info.hasReferer !== true)
    const evidence = own && found.some((d) => showsAttack(d) && d.score > 0)
    // 공격 징후가 함께 잡힌 차단은 안전 차단기에 세지 않는다 — 분산 공격이 들어오는 바로 그때 대응이 꺼지지 않게
    if (mode === 'block' && evidence && settings.autoBlock) return { detection: { category: 'abuse', signature: 'learned_block', severity: 3, score: 100, detail, instantBlock: true } }
    const suspectOnly = { detection: { category: 'abuse' as const, signature: 'learned_suspect', severity: 1 as const, score: 0, detail } }
    if (info.method !== 'GET' && info.method !== 'HEAD') return suspectOnly
    if (!overLimit(ip, t)) return suspectOnly
    // 차단기 작동은 위험 등급으로 남겨 긴급 경보 경로로 알린다(관리자가 모르는 채 대응이 꺼져 있지 않게)
    if (noteActed(ip)) return { detection: { category: 'abuse', signature: 'learned_breaker', severity: 3, score: 0, detail } }
    // 다시 시도할 시각은 늘 같은 값으로 알린다(남은 창 길이를 알려 주지 않는다)
    return { detection: { category: 'abuse', signature: 'learned_throttle', severity: 1, score: 0, detail }, retryAfterSec: THROTTLE_WINDOW_MS / 1000 }
  }

  /**
   * 관리자가 정한 속도 제한 — 속도 제한을 건 접속지, 비상 방어 중 징후가 잡힌 접속지.
   * 학습 대응과 같은 한도(10초에 20번)·같은 예외(쓰기 요청, 관리자·결제·서명·인증 주소, 직원 접속지)를 쓴다. 사람이 정한 것이라 안전 차단기에는 세지 않는다.
   */
  function forcedThrottle(ip: string, info: RequestInfo): { detection: Detection; retryAfterSec?: number } | null {
    if ((info.method !== 'GET' && info.method !== 'HEAD') || protectedIps.has(ip) || learnedSkips(info, info.path.split('?')[0].toLowerCase())) return null
    if (!overLimit(ip, now())) return null
    return { detection: { category: 'abuse', signature: 'manual_throttle', severity: 1, score: 0 }, retryAfterSec: THROTTLE_WINDOW_MS / 1000 }
  }

  /**
   * 필터 칩 대응 — 걸린 칩 가운데 '적용' 칩만 반영한다. 점수 칩은 가벼운 징후로 기록하되 기록 점수는 0 이다 — 칩만으로는 차단 판단이 열리지도, 점수가 쌓이지도 않는다.
   * 칩 점수는 접속지별 가산점(가장 높은 칩 하나, 최대 30)으로만 기억해 두었다가, 칩이 아닌 징후로 차단 판단이 열릴 때 합계에 한 번 더한다.
   * 속도 제한 칩은 읽기 요청이 10초 20번을 넘는 몫만 429. '시험' 칩은 성적(걸린 횟수)만 모은다.
   * 보호 대상 — 직원 접속지 · 관리자가 정상으로 표시한 접속지 · 관리자·결제·서명·인증 주소 · 사이트 자체 파일 구역 — 에는 대응하지 않고 성적에 따로 센다. 다른 사이트가 불러온 요청과 파일 확장자로 끝나는 주소에는 대응도 집계도 하지 않는다.
   * 짧은 시간에 너무 많은 접속지가 한 칩의 속도 제한에 걸리면(그 칩이 틀렸다는 뜻) 그 칩만 끄고(DB 에서도 끈다) 위험 등급으로 남긴다. 다른 칩은 계속 일한다.
   */
  function chipResponse(ip: string, info: RequestInfo, basePath: string, markedNormal: boolean): { detections: Detection[]; retryAfterSec?: number } | null {
    if (chipEval.size() === 0) return null
    // 보호 대상은 서버가 아는 사실(접속지·주소)로만 정한다. '다른 사이트가 불러온 요청' 표시는 보내는 쪽이 꾸밀 수 있어 따로 둔다 —
    // 대응하지 않되 성적에도 넣지 않는다(꾸민 요청 하나로 칩이 '보호 대상이 걸린 칩'이 되어 꺼지거나 적용이 막히지 않게).
    // 주소 끝의 파일 확장자(.js·.png …)도 보내는 쪽이 마음대로 붙일 수 있으므로 같은 취급이다.
    const lowerPath = basePath.toLowerCase()
    const guarded = markedNormal || protectedIps.has(ip) || isExemptPrefix(lowerPath) || learnedExempt.some((p) => lowerPath === p || lowerPath.startsWith(`${p}/`))
    const quiet = !guarded && (info.secFetchSite === 'cross-site' || isExemptPath(lowerPath))
    const hits = chipEval.evaluate(ip, { path: basePath, userAgent: info.userAgent ?? '', method: info.method, browserMarks: Boolean(info.secFetchSite) || info.hasReferer === true }, { visitor: () => deps.visitHash?.(ip) ?? '', guarded, quiet })
    const due = chipEval.takeDue()
    if (due) deps.onChipFlush?.(due)
    const t = now()
    if (hits.length === 0) return null
    const detections: Detection[] = []
    let slow: string | null = null
    for (const c of hits) {
      if (c.status !== 'active') continue
      const paused = chipTripped.get(c.id)
      if (paused !== undefined) {
        if (t < paused) continue
        chipTripped.delete(c.id)
      }
      if (c.action === 'throttle') slow ??= c.id
      else {
        detections.push({ category: c.category, signature: `chip_${c.id}`, severity: 1, score: 0, detail: { chip: c.id, points: c.score } })
        if (c.score > 0) {
          const held = chipPoints.get(ip)
          const live = held && t < held.exp ? held : null
          if (!held && chipPoints.size >= MAP_CAP) chipPoints.clear()
          // 더 낮은 칩에 다시 걸려도 높은 가산점의 기한은 늘리지 않는다
          if (!live || c.score >= live.pts) chipPoints.set(ip, { pts: c.score, exp: t + settings.windowMinutes * 60_000 })
        }
      }
    }
    if (slow === null || (info.method !== 'GET' && info.method !== 'HEAD') || !overLimit(ip, t, chipThrottle)) return detections.length > 0 ? { detections } : null
    let seen = chipActed.get(slow)
    if (!seen) {
      if (chipActed.size >= CHIP_LIMITS.maxChips) chipActed.clear()
      chipActed.set(slow, (seen = new Map()))
    }
    seen.set(ip, t)
    if (seen.size > BREAKER_IPS) for (const [k, v] of seen) if (t - v >= BREAKER_WINDOW_MS) seen.delete(k)
    if (seen.size > BREAKER_IPS) {
      // 그 칩만 끈다 — DB 에서 꺼 다른 서버도 함께 내려놓게 하고(실패해도 이 인스턴스는 1시간 대응하지 않는다), 위험 등급으로 남겨 알린다
      const tripped = slow
      chipActed.delete(tripped)
      chipPoints.clear()
      if (chipTripped.size >= CHIP_LIMITS.maxChips) chipTripped.clear()
      chipTripped.set(tripped, t + 3600_000)
      console.warn('[guard] 필터 칩 안전 차단기 작동 — 그 칩을 끔')
      const admin = deps.getAdmin()
      if (admin) void autoOffChip(admin, tripped, 'breaker').then(() => { loadedAt = 0 }).catch((err: unknown) => console.error('[guard] 칩 끄기 실패(무시):', err instanceof Error ? err.message : 'unknown'))
      return { detections: [...detections, { category: 'abuse', signature: 'chip_breaker', severity: 3, score: 0, detail: { chip: tripped } }] }
    }
    return { detections: [...detections, { category: 'abuse', signature: 'chip_throttle', severity: 1, score: 0, detail: { chip: slow } }], retryAfterSec: THROTTLE_WINDOW_MS / 1000 }
  }

  /** 비상 방어 중 징후가 잡힌 접속지인가 — 비상 방어가 끝나면 함께 풀린다 */
  function isWatched(ip: string): boolean {
    if (!emergencyOn()) {
      if (watched.size > 0) watched.clear()
      return false
    }
    return watched.has(ip)
  }

  /** 상태 조회가 느려도 요청을 오래 붙잡지 않는다 — 지연되면 마지막 캐시(없으면 기본값)로 계속 진행하고 조회는 뒤에서 마무리(stale-while-revalidate) */
  async function ensureState(): Promise<void> {
    if (now() - loadedAt < ttl) return
    if (!loading) loading = refresh().finally(() => { loading = null })
    await withTimeout(loading, stateWait)
  }

  function isAllowed(ip: string): boolean {
    return isPrivateIp(ip) || envAllow.includes(ip) || settings.allowIps.includes(ip)
  }

  function isCurrentlyBlocked(ip: string): boolean {
    if (!blocked.has(ip)) return false
    const exp = blocked.get(ip) ?? null
    if (exp !== null && exp <= now()) {
      blocked.delete(ip)
      return false
    }
    return true
  }

  function sweepDedupe(t: number): void {
    if (dedupe.size > 3000) for (const [k, v] of dedupe) if (t - v >= DEDUPE_MS) dedupe.delete(k)
    if (dedupe.size > MAP_CAP) dedupe.clear() // 하드 상한 — 신선한 키만 쌓이는 공격에도 메모리가 커지지 않게
    if (alertedAt.size > MAP_CAP) alertedAt.clear()
  }

  /** 분당 기록 예산(등급별) — 초과하면 이번 이벤트는 DB 에 쓰지 않는다 */
  function takeBudget(severe: boolean): boolean {
    const b = budgets[severe ? 1 : 0]
    const t = now()
    if (t - b.start >= 60_000) {
      b.start = t
      b.used = 0
    }
    if (b.used >= maxPersistPerMin) return false
    b.used++
    return true
  }

  async function loadProtected(admin: SupabaseClient): Promise<void> {
    if (!deps.getProtectedIps || now() - protectedAt < 5 * 60_000) return
    protectedAt = now()
    try {
      protectedIps = new Set((await deps.getProtectedIps(admin)).map(normalizeIp).filter(Boolean))
    } catch {
      /* 조회 실패 — 이전 값 유지 */
    }
  }

  /** 자동 차단했으면 그때의 점수 합, 아니면 null */
  async function maybeAutoBlock(admin: SupabaseClient, ip: string): Promise<number | null> {
    if (!settings.autoBlock || isCurrentlyBlocked(ip) || isAllowed(ip)) return null
    await loadProtected(admin)
    if (protectedIps.has(ip)) return null
    // 기록할 때마다 합계를 본다 — 간격을 두면 몇 초 만에 끝나는 공격을 놓친다. 조회 수는 기록 횟수 제한(같은 징후 1분 1회·분당 예산)이 함께 막는다
    // 칩 가산점은 여기서만 더한다 — 이 판단은 칩이 아닌 주의 등급 이상 징후가 기록됐을 때만 열린다
    const urgent = emergencyOn()
    const threshold = urgent ? Math.ceil(settings.blockThreshold / 2) : settings.blockThreshold
    // 가산점은 그때의 차단 기준의 30% 까지만 — 기준을 낮게 잡았거나 비상 방어 중일 때 칩의 비중이 커지지 않게
    const bonus = Math.min(chipBonus(ip), Math.floor(threshold * CHIP_BONUS_SHARE))
    const total = (await recentScore(admin, ip, settings.windowMinutes)) + bonus
    if (total < threshold || isCurrentlyBlocked(ip)) return null // 동시에 온 요청이 먼저 차단했으면 끝
    // 비상 방어로 낮춘 기준에만 걸린 차단은 짧게 건다 — 비상 방어가 끝난 뒤 오래 남지 않게(평소 기준을 넘겼으면 평소 시간 그대로)
    const lowered = urgent && total < settings.blockThreshold
    const minutes = lowered ? Math.min(settings.blockMinutes, EMERGENCY_BLOCK_MAX_MINUTES) : settings.blockMinutes
    await blockIp(admin, {
      ip,
      reason: `자동 차단 — 최근 ${settings.windowMinutes}분 위험 점수 ${total}${bonus > 0 ? ` (필터 칩 가산 ${bonus} 포함)` : ''}${lowered ? ' (비상 방어 중 — 기준 절반)' : ''}`,
      source: 'auto',
      score: total,
      minutes,
    })
    blocked.set(ip, now() + minutes * 60_000)
    console.warn('[guard] 접속지 자동 차단', { ip, score: total, minutes })
    return total
  }

  /** 함정 접촉 — 점수 합계를 기다리지 않고 바로 차단한다. 차단했으면 그때의 점수, 아니면 null(스위치 꺼짐·예외·직원 접속지·이미 차단) */
  async function instantBlock(admin: SupabaseClient, e: GuardEvent): Promise<number | null> {
    if (!settings.autoBlock || isCurrentlyBlocked(e.ip) || isAllowed(e.ip)) return null
    await loadProtected(admin)
    if (protectedIps.has(e.ip) || isCurrentlyBlocked(e.ip)) return null
    await blockIp(admin, { ip: e.ip, reason: e.signature === 'learned_block' ? '자동 차단 — 자동화 행동 의심 + 공격 징후' : '자동 차단 — 함정 주소 접촉(정상 방문자는 올 수 없는 곳)', source: 'auto', score: e.score, minutes: settings.blockMinutes })
    blocked.set(e.ip, now() + settings.blockMinutes * 60_000)
    console.warn('[guard] 함정 접촉 즉시 차단', { ip: e.ip, minutes: settings.blockMinutes })
    return e.score
  }

  /** 경보 넘기기 — 접속지당 1건(자동 차단이 위험 징후보다 우선), 인스턴스 1분 중복 제거, 실패·지연은 삼킨다 */
  async function raiseAlerts(alerts: GuardAlert[]): Promise<void> {
    const onAlert = deps.onAlert
    if (!onAlert || alerts.length === 0) return
    const t = now()
    const fresh = alerts.filter((a) => {
      const last = alertedAt.get(a.ip)
      if (last !== undefined && t - last < ALERT_LOCAL_MS) return false
      alertedAt.set(a.ip, t)
      return true
    })
    if (fresh.length === 0) return
    const work = Promise.all(
      fresh.map((a) =>
        Promise.resolve()
          .then(() => onAlert(a))
          .catch((err: unknown) => console.error('[guard] 경보 처리 실패(무시):', err instanceof Error ? err.message : 'unknown')),
      ),
    ).then(() => undefined)
    await withTimeout(work, alertWait)
  }

  /** 이벤트 기록 + (심각도 2 이상이면) 자동 차단 판단. 모든 오류는 삼킨다 */
  async function persist(events: GuardEvent[]): Promise<void> {
    const admin = deps.getAdmin()
    if (!admin || events.length === 0) return
    if (!takeBudget(events.some((e) => e.severity >= 2))) return
    try {
      await insertEvents(admin, events)
      const alerts = new Map<string, GuardAlert>()
      for (const e of events) {
        if (e.severity >= 3 && !alerts.has(e.ip)) alerts.set(e.ip, { ip: e.ip, reason: 'severe_event', category: e.category, signature: e.signature })
      }
      const ips = new Set(events.filter((e) => e.severity >= 2 && e.score > 0).map((e) => e.ip))
      for (const ip of ips) {
        try {
          const trap = events.find((e) => e.ip === ip && e.instantBlock)
          const total = (trap ? await instantBlock(admin, trap) : null) ?? (await maybeAutoBlock(admin, ip))
          if (total !== null) {
            const top = events.filter((e) => e.ip === ip).sort((a, b) => b.severity - a.severity)[0]
            alerts.set(ip, { ip, reason: 'auto_block', category: top.category, signature: top.signature, score: total })
          }
        } catch (err) {
          console.error('[guard] 자동 차단 판단 실패(무시):', err instanceof Error ? err.message : 'unknown')
        }
      }
      await raiseAlerts([...alerts.values()])
    } catch (err) {
      console.error('[guard] 이벤트 기록 실패(무시):', err instanceof Error ? err.message : 'unknown')
    }
  }

  /** 기록(+경보)을 기다리는 상한 — 경보가 연결돼 있고 위험 등급이 섞여 있으면 경보 대기 시간만큼 더 기다린다 */
  function waitCap(events: GuardEvent[]): number {
    return recordWait + (deps.onAlert && events.some((e) => e.severity >= 2) ? alertWait : 0)
  }

  function withTimeout(p: Promise<void>, ms: number): Promise<void> {
    return Promise.race([p, new Promise<void>((resolve) => setTimeout(resolve, ms))])
  }

  /** 같은 (IP, 시그니처)를 1분에 한 번만 기록(DB 폭주 방지) */
  function dedupeEvents(events: GuardEvent[]): GuardEvent[] {
    const t = now()
    const kept: GuardEvent[] = []
    for (const e of events) {
      const key = `${e.ip}|${e.signature}`
      const last = dedupe.get(key) ?? 0
      if (t - last < DEDUPE_MS) continue
      dedupe.set(key, t)
      kept.push(e)
    }
    sweepDedupe(t)
    return kept
  }

  async function dispatch(events: GuardEvent[]): Promise<void> {
    const kept = dedupeEvents(events)
    if (kept.length === 0) return
    const work = persist(kept)
    // 심각한 징후는 서버리스 응답 후 작업이 끊기지 않게 짧게 기다리고, 가벼운 관찰은 기다리지 않는다
    if (kept.some((e) => e.severity >= 2)) await withTimeout(work, waitCap(kept))
    else void work
  }

  return {
    /** hooks 에서 요청마다 호출 — 차단 여부를 돌려준다 */
    async check(info: RequestInfo): Promise<GuardVerdict> {
      try {
        const ip = normalizeIp(info.ip)
        if (!ip || !deps.getAdmin()) return PASS
        // 결제 웹훅·크론은 서버 간 호출이라 차단·탐지 모두 건너뛴다(PG 재시도 폭주·정산 누락 방지)
        const lowerPath = info.path.toLowerCase()
        if (lowerPath.startsWith('/api/webhooks') || lowerPath.startsWith('/api/cron/')) return PASS
        await ensureState()
        if (!settings.enabled || isAllowed(ip)) return PASS

        if (isCurrentlyBlocked(ip)) {
          // 같은 접속지를 쓰는 일반 손님의 평범한 요청 내용은 남기지 않는다
          const suspicious = info.search !== '' && detectRequest({ ...info, ip }).some(showsAttack)
          await dispatch([{ ip, category: 'blocked', signature: 'blocked_ip_retry', severity: 0, score: 0, method: info.method, path: info.path, userAgent: info.userAgent, action: 'blocked', ...(suspicious || info.origin ? { detail: { ...(suspicious ? { query: queryForRecord(info.search) } : {}), ...(info.origin ? { origin: info.origin } : {}) } } : {}) }])
          return { blocked: true, detections: [] }
        }

        const basePath = info.path.split('?')[0]
        const trap = learning.decoy ? detectDecoy(basePath, decoyPaths, { userAgent: info.userAgent, secFetchSite: info.secFetchSite, hasReferer: info.hasReferer }) : null
        const found = [...(trap ? [trap] : []), ...detectRequest({ ...info, ip }), ...(isExemptPath(basePath) ? [] : burst.check(ip, basePath))]
        // 관리자 조치가 먼저다 — 정상으로 표시한 접속지는 학습 대응을 받지 않고, 속도 제한을 건 접속지·비상 방어 중 징후가 잡힌 접속지는 정해진 속도 제한을 받는다
        const control = controlOf(ip)
        const learned = control === 'normal' ? null : control === 'throttle' || isWatched(ip) ? forcedThrottle(ip, info) : learnedResponse(ip, info, found)
        if (emergencyOn() && control !== 'normal' && !protectedIps.has(ip) && found.some((d) => d.score > 0)) {
          if (watched.size >= MAP_CAP) watched.clear()
          watched.set(ip, emergencyUntil)
        }
        const chip = chipResponse(ip, info, basePath, control === 'normal')
        const detections = learned || chip ? [...found, ...(learned ? [learned.detection] : []), ...(chip?.detections ?? [])] : found
        if (detections.length === 0) return PASS
        const events: GuardEvent[] = detections.map((d) => ({
          // 학습 대응·칩 기록은 공격 징후가 없는 요청에도 남는다 — 주소는 첫 구간만 남긴다(뒤쪽에 일회용 값이 든 주소가 있다)
          ...d, ip, method: info.method, path: d.signature.startsWith('learned_') || d.signature.startsWith('chip_') || d.signature === 'manual_throttle' ? `/${basePath.split('/')[1] ?? ''}/*` : basePath, userAgent: info.userAgent,
          // 공격 문자열은 주소 뒤쪽에 실려 오는 일이 많아 경로만으로는 무엇을 했는지 알 수 없다
          ...(info.search && showsAttack(d) ? { detail: { ...d.detail, query: queryForRecord(info.search) } } : {}),
          // 접속지 출처(나라·통신망)는 참고용으로만 남긴다 — 판단에는 쓰지 않는다
        })).map((e) => (info.origin ? { ...e, detail: { ...e.detail, origin: info.origin } } : e))
        await dispatch(events)
        const nowBlocked = isCurrentlyBlocked(ip)
        const retryAfterSec = learned?.retryAfterSec ?? chip?.retryAfterSec
        return { blocked: nowBlocked, detections, ...(!nowBlocked && retryAfterSec ? { throttled: { retryAfterSec } } : {}) }
      } catch (err) {
        console.error('[guard] 검사 오류(통과 처리):', err instanceof Error ? err.message : 'unknown')
        return PASS
      }
    },

    /** 라우트(로그인·채팅 등)가 직접 보고하는 이벤트 */
    async report(event: GuardEvent): Promise<void> {
      try {
        const ip = normalizeIp(event.ip)
        if (!ip || !deps.getAdmin()) return
        await ensureState()
        if (!settings.enabled || isAllowed(ip)) return
        const kept = dedupeEvents([{ ...event, ip }])
        if (kept.length > 0) await withTimeout(persist(kept), waitCap(kept)) // 라우트 보고는 응답 후 작업이 끊기지 않게 항상 짧게 기다린다
      } catch (err) {
        console.error('[guard] 이벤트 보고 오류(무시):', err instanceof Error ? err.message : 'unknown')
      }
    },

    /**
     * 학습 재료 수집 — hooks 가 응답을 만든 뒤 호출한다(차단된 요청은 부르지 않는다). 숫자만 메모리에 더하고 기다리지 않는다.
     * 관리자 화면·기능과 호스트가 정한 주소(결제·서명·인증 등)·서버 간 호출·정적 파일·다른 사이트가 불러온 요청·예외 접속지·보호 접속지(getProtectedIps 가 돌려준 직원 접속지)는 세지 않는다(손님이 스스로 한 평소 행동만 배운다).
     * 그 밖에 관리 화면을 실제로 연 접속지는 세되 '직원' 표시만 붙인다(isStaffHit — 관제 화면이 집계에서 뺀다).
     */
    observe(info: RequestInfo, status: number, flagged: boolean): void {
      try {
        // 스스로 만든 주소 칩이 보는 주소에서 정상 화면(읽기 요청·2xx)이 나갔다면 그 주소는 실제로 있는 주소다 — 칩 성적에 남겨 적용을 막고 끄게 한다.
        // 누가 요청했는지·기록 수집 스위치와 무관하게 센다(주소에 대한 사실이다). 이동 응답(3xx)은 세지 않는다.
        // 없는 구역에서는 정상 응답이 나가지 않으므로 보내는 쪽이 이 기록을 만들어 낼 수 없다. 다만 실제로 있는 구역 아래의 주소는 화면 데이터 요청이 정상 응답으로 나갈 수 있다 —
        // 그 구역 아래를 보는 칩만 꺼질 수 있고(대응이 사라질 뿐 손님 피해는 없다), 그쪽으로 기우는 것을 받아들인다.
        if (settings.enabled && info.method === 'GET' && status >= 200 && status < 300) {
          chipEval.noteServed({ path: info.path.split('?')[0], userAgent: info.userAgent ?? '', method: info.method, browserMarks: Boolean(info.secFetchSite) || info.hasReferer === true })
        }
        // 성적 저장 시점은 여기서도 본다 — 한산한 때에는 다음 검사 요청이 오기 전에 서버가 내려가 기록이 사라질 수 있다
        if (settings.enabled && chipEval.size() > 0) {
          const chipDue = chipEval.takeDue()
          if (chipDue) deps.onChipFlush?.(chipDue)
        }
        if (!collector || !learning.collect || !settings.enabled) return
        const ip = normalizeIp(info.ip)
        if (!ip || isAllowed(ip) || protectedIps.has(ip)) return
        const path = info.path.split('?')[0]
        const lower = path.toLowerCase()
        if (isStaffHit(lower, status, info.dataRequest === true, info.method)) collector.markStaff(ip)
        if (learnedSkips(info, lower)) return
        if (probes) {
          probes.note(path, status, () => deps.visitHash?.(ip) ?? '')
          const due = probes.takeDue()
          if (due) deps.onProbeFlush?.(due)
        }
        collector.note(ip, { path, search: info.search, userAgent: info.userAgent, status, flagged })
        const rows = collector.takeDue()
        if (rows) deps.onVisitFlush?.(rows)
      } catch (err) {
        console.error('[guard] 방문 요약 수집 오류(무시):', err instanceof Error ? err.message : 'unknown')
      }
    },

    /** 대시보드 조작 직후 캐시를 즉시 맞춘다 */
    markBlocked(ip: string, expiresAtMs: number | null): void {
      blocked.set(ip, expiresAtMs)
    },
    markUnblocked(ip: string): void {
      blocked.delete(ip)
    },
    invalidateState(): void {
      loadedAt = 0
    },
    /** 접속지 조치를 건 직후(kind) · 해제한 직후(null) 캐시를 맞춘다 */
    markControl(ip: string, kind: IpControlKind | null, expiresAtMs = 0): void {
      if (kind === null) controls.delete(ip)
      else controls.set(ip, { kind, exp: expiresAtMs })
      throttle.delete(ip)
    },
    /** 비상 방어를 켠 직후(꺼지는 ms) · 끈 직후(0) 캐시를 맞춘다 */
    setEmergencyUntil(untilMs: number): void {
      emergencyUntil = untilMs
      if (untilMs <= now()) watched.clear()
    },
    getEmergencyUntil(): number {
      return emergencyOn() ? emergencyUntil : 0
    },
    getSettingsSnapshot(): GuardSettings {
      return settings
    },
    getLearningSnapshot(): LearningSettings {
      return learning
    },
    /** 테스트·진단용 */
    _isBlocked: isCurrentlyBlocked,
  }
}

export type Guard = ReturnType<typeof createGuard>
