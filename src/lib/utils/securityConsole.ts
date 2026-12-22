// 보안 관제 콘솔 — 사건 묶기 · 상황 판정 · 평소와 비교 · 학습 현황 (순수 계산, 화면·서버 공용)
// 이미 읽은 집계값만 쓴다(새 판정·차단 없음). 문장은 관리자가 바로 이해할 쉬운 말로 쓴다.

export interface ConsoleIpRow { ip: string; events: number; score: number; last_at: string; categories: string[]; blocked: boolean }

export interface Incident {
  ip: string
  level: 'high' | 'warn'
  events: number
  score: number
  lastAt: string
  /** 무슨 일이 있었는가 */
  what: string
  /** 왜 위험한가 */
  why: string
  recommend: 'block' | 'watch'
  recommendLabel: string
}

/** 분류별 설명 — 앞에 있을수록 무겁다(사건 문장의 기준이 된다) */
const CATEGORY_TEXT: Array<{ key: string; high: boolean; what: string; why: string }> = [
  { key: 'injection', high: true, what: '공격 문자열을 넣어 보냈습니다', why: 'DB나 화면을 조작하려는 직접적인 공격 시도입니다.' },
  { key: 'login_attack', high: true, what: '로그인을 반복해서 시도했습니다', why: '계정 비밀번호를 맞혀 보려는 시도일 수 있습니다.' },
  { key: 'prompt_injection', high: true, what: 'AI 채팅을 조작하려는 문장을 보냈습니다', why: 'AI 상담이 내부 정보를 말하거나 규칙을 어기게 하려는 시도입니다.' },
  { key: 'scanner', high: false, what: '공격 도구로 접속했습니다', why: '약점을 자동으로 찾는 도구가 쓰인 흔적입니다.' },
  { key: 'abuse', high: false, what: '짧은 시간에 요청을 몰아 보냈습니다', why: '정보를 통째로 긁어 가거나 서비스를 느리게 만들 수 있습니다.' },
  { key: 'blocked', high: false, what: '차단된 뒤에도 다시 접속을 시도했습니다', why: '막힌 뒤에도 계속 시도하는 자동화 접속으로 보입니다.' },
  { key: 'probe', high: false, what: '없는 주소·숨은 경로를 찾았습니다', why: '취약한 관리 화면이나 설정 파일을 찾는 탐색일 수 있습니다.' },
  { key: 'ai_agent', high: false, what: 'AI·자동화 프로그램으로 접속했습니다', why: '사람이 아닌 프로그램의 접속이라 지켜볼 필요가 있습니다.' },
]
const UNKNOWN_TEXT = { what: '의심스러운 접속이 탐지됐습니다', why: '평소와 다른 접속이라 확인이 필요합니다.' }

/** skipIps — 관리자가 이미 조치(속도 제한·정상으로 표시)한 접속지. 할 일에서 뺀다 */
export function buildIncidents(rows: ConsoleIpRow[], blockThreshold: number, skipIps: ReadonlySet<string> = new Set()): Incident[] {
  const half = Number.isFinite(blockThreshold) && blockThreshold > 0 ? blockThreshold / 2 : Number.POSITIVE_INFINITY
  const out: Incident[] = []
  for (const r of rows) {
    if (r.blocked || skipIps.has(r.ip)) continue
    const main = CATEGORY_TEXT.find((c) => r.categories.includes(c.key))
    const high = (main?.high ?? false) || r.score >= half
    const text = main ?? UNKNOWN_TEXT
    out.push({
      ip: r.ip,
      level: high ? 'high' : 'warn',
      events: r.events,
      score: r.score,
      lastAt: r.last_at,
      what: `${text.what}. 기록 ${r.events.toLocaleString('ko-KR')}건.`,
      why: text.why,
      recommend: high ? 'block' : 'watch',
      recommendLabel: high ? '차단' : '지켜보기 (반복되면 자동 차단됩니다)',
    })
  }
  return out.sort((a, b) => Number(b.level === 'high') - Number(a.level === 'high') || b.score - a.score)
}

export type ConsoleLevel = 'safe' | 'warn' | 'danger'

export function consoleLevel(incidents: Array<Pick<Incident, 'level'>>): ConsoleLevel {
  if (incidents.some((i) => i.level === 'high')) return 'danger'
  return incidents.length > 0 ? 'warn' : 'safe'
}

export interface BaselineChart {
  /** 평소 범위를 그릴 만큼 지난 자료가 있는가(3일 이상) */
  ready: boolean
  /** 오늘 0시(KST)부터 지금 시각까지의 시간대별 탐지 건수 */
  today: number[]
  /** 시간대(0~23시, KST)별 평소 범위 아래·위 */
  low: number[]
  high: number[]
  /** 평소 위쪽을 가장 크게 넘은 시각 — times 는 평소 위쪽 대비 배수(평소 0건이면 null) */
  spike: { hour: number; value: number; times: number | null } | null
  /** 그래프 세로축 최댓값(1 이상) */
  max: number
}

const HOUR_MS = 3_600_000
const KST_MS = 9 * HOUR_MS
const HISTORY_DAYS = 13
const MIN_HISTORY_DAYS = 3

const pick = (sorted: number[], q: number): number => (sorted.length === 0 ? 0 : sorted[Math.round(q * (sorted.length - 1))])

/** 시간 단위 탐지 건수(최대 14일)에서 '평소 범위'와 '오늘'을 만든다. 날짜는 모두 KST 기준 */
export function buildBaseline(timeline: Array<{ bucket: string; events: number }>, nowMs: number): BaselineChart {
  const nowHour = Math.floor((nowMs + KST_MS) / HOUR_MS)
  const todayIdx = Math.floor(nowHour / 24)
  const today = new Array<number>((nowHour % 24) + 1).fill(0)
  // 지난 날짜별 시간대 건수
  const past = new Map<number, number[]>()
  let earliest = todayIdx
  for (const t of timeline) {
    const ms = Date.parse(t.bucket)
    const n = Number(t.events)
    if (!Number.isFinite(ms) || !Number.isFinite(n) || n <= 0) continue
    const hour = Math.floor((ms + KST_MS) / HOUR_MS)
    const day = Math.floor(hour / 24)
    const h = hour % 24
    if (day === todayIdx) {
      if (h < today.length) today[h] += n
    } else if (day < todayIdx && todayIdx - day <= HISTORY_DAYS) {
      const list = past.get(day) ?? new Array<number>(24).fill(0)
      list[h] += n
      past.set(day, list)
      if (day < earliest) earliest = day
    }
  }
  const days = Math.min(HISTORY_DAYS, todayIdx - earliest)
  const ready = days >= MIN_HISTORY_DAYS
  const low = new Array<number>(24).fill(0)
  const high = new Array<number>(24).fill(0)
  if (ready) {
    for (let h = 0; h < 24; h += 1) {
      const values: number[] = []
      for (let d = 1; d <= days; d += 1) values.push(past.get(todayIdx - d)?.[h] ?? 0)
      values.sort((a, b) => a - b)
      low[h] = pick(values, 0.1)
      high[h] = pick(values, 0.9)
    }
  }
  let spike: BaselineChart['spike'] = null
  if (ready) {
    let best = 0
    today.forEach((v, h) => {
      const over = v - high[h]
      if (v >= 3 && v > high[h] * 2 && over > best) {
        best = over
        spike = { hour: h, value: v, times: high[h] > 0 ? Math.round(v / high[h]) : null }
      }
    })
  }
  return { ready, today, low, high, spike, max: Math.max(1, ...today, ...high) }
}

export interface LearningStatus {
  /** 지금 대응 단계 — 자동 대응을 끄면 관찰만 */
  mode: 'observe' | 'soft' | 'block'
  /** 평소 행동을 배운 날짜 수 */
  days: number
  /** 평소 방문자를 의심으로 잘못 본 비율(0~1) — 재료가 없으면 null */
  falseRate: number | null
  /** 최근 7일 동안 새로 배운 횟수(징후 학습 + 행동 학습) */
  learnedThisWeek: number
  /** 이전 학습으로 되돌릴 수 있는가 — 쓰고 있는 학습 결과가 2건 이상일 때 */
  canRollback: boolean
}

export interface LearnModelRow { day: string; status: unknown; behavior_status: unknown; behavior: unknown; readiness: unknown; retired_at?: unknown }

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

/** 학습 설정 줄과 최근 학습 결과 줄(최신 순)에서 화면에 보일 값만 뽑는다 */
export function learningStatus(settings: { respond_enabled?: unknown; response_mode?: unknown } | null, models: LearnModelRow[], nowMs: number): LearningStatus {
  const stored = settings?.response_mode
  const mode = settings?.respond_enabled === true && (stored === 'soft' || stored === 'block') ? stored : 'observe'
  const weekAgo = new Date(nowMs - 7 * 86_400_000).toISOString().slice(0, 10)
  let days = 0
  let daysFound = false
  let falseRate: number | null = null
  let rateFound = false
  let learnedThisWeek = 0
  let usable = 0
  for (const m of models) {
    // 되돌린(내려놓은) 결과는 세지 않는다
    if (m.retired_at) continue
    if (m.status === 'trained' || m.behavior_status === 'trained') usable += 1
    if (m.day > weekAgo) learnedThisWeek += Number(m.status === 'trained') + Number(m.behavior_status === 'trained')
    if (!daysFound && m.behavior_status === 'trained') {
      daysFound = true
      const d = isRecord(m.behavior) ? m.behavior.days : null
      days = typeof d === 'number' && Number.isFinite(d) && d > 0 ? Math.floor(d) : 0
    }
    if (!rateFound && isRecord(m.readiness) && isRecord(m.readiness.evaluation)) {
      rateFound = true
      const r = m.readiness.evaluation.falseRate
      falseRate = typeof r === 'number' && r >= 0 && r <= 1 ? r : null
    }
  }
  return { mode, days, falseRate, learnedThisWeek, canRollback: usable >= 2 }
}
