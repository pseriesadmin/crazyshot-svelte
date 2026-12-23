// guard/learner/features.ts — 학습 재료 수집: 방문자별 5분 묶음을 "숫자 요약"으로만 모은다 (호스트 의존 없음, 모듈 키트 코어)
//  · 주소·검색어·기기 정보 원문은 남기지 않는다. 접속지는 내보낼 때 키가 있는 해시로 바꾼다(되돌릴 수 없음).
//  · 요청마다 지나는 길이라 기다림 없이 메모리에만 더하고, 일정 간격으로 "늘어난 만큼"만 내보낸다(여러 서버의 값은 DB 가 더한다).
//  · 서버가 내려가면 아직 내보내지 않은 몇 분치는 사라진다 — 학습용 통계라 감수한다.
import { SUSPECT_SCORE, behaviorScore, type BehaviorModel, type BehaviorVerdict } from './behavior'

export type RouteKind = 'page' | 'data' | 'api'

/** 화면(page) · 화면 이동 때 데이터만 받는 요청(data) · 기능 호출(api) */
export function classifyRoute(path: string): RouteKind {
  const p = path.toLowerCase()
  if (p.endsWith('/__data.json')) return 'data'
  if (p.startsWith('/api/')) return 'api'
  return 'page'
}

/**
 * 자동 프로그램(검색 로봇·미리보기 수집·AI 수집·자동화 도구·스크립트)의 기기 정보인가 — 관제 화면에서 "손님 방문"과 가려 보는 데만 쓴다.
 * 차단·점수에는 쓰지 않는다. 기기 정보는 스스로 적어 보내는 값이라, 사람인 척하는 프로그램은 여기서 걸러지지 않는다.
 */
const AUTOMATED_UA =
  /(?<!cu)bot\b|(?<!cu)bot[/;_-]|crawl|spider|slurp|yeti\/|daumoa|daum\/|kakaotalk-scrap|facebookexternalhit|meta-external|whatsapp\/|embedly|bingpreview|google-inspectiontool|googleother|google-extended|mediapartners|feedfetcher|lighthouse|pagespeed|gtmetrix|pingdom|uptime|statuscake|zgrab|masscan|\bnmap\b|sqlmap|nuclei|censys|httrack|guzzle|java-http-client|ia_archiver|google-read-aloud|apis-google|google favicon|iframely|headlesschrome|phantomjs|playwright|puppeteer|selenium|webdriver|scrapy|python-|aiohttp|httpx|curl\/|wget\/|go-http-client|okhttp|java\/|apache-httpclient|node-fetch|axios\/|undici|libwww|postmanruntime|insomnia|chatgpt-user|claude-user|claude-web|anthropic-ai|perplexity|diffbot|cohere-ai|gemini-deep-research/i
export function isAutomatedUa(userAgent: string): boolean {
  const ua = (userAgent ?? '').slice(0, 400).trim()
  return ua === '' || AUTOMATED_UA.test(ua)
}

export interface VisitNote {
  path: string
  search: string
  userAgent: string
  status: number
  /** 이 요청에서 공격·자동화 징후가 잡혔는가 — 잡힌 묶음은 "정상 행동" 학습에서 뺀다 */
  flagged: boolean
}

export interface VisitRow {
  /** 접속지 해시(32자) */
  visitor: string
  /** 묶음 시작 시각(ISO) */
  bucket: string
  requests: number
  pages: number
  data_reqs: number
  api_reqs: number
  not_found: number
  errors: number
  searches: number
  search_variety: number
  seq_hits: number
  ua_changes: number
  gap_count: number
  gap_sum_ms: number
  gap_sq_sum: number
  /** 화면 종류 이동 횟수 — 'page>api' 같은 열쇠 */
  transitions: Record<string, number>
  flagged: boolean
  /** 이 묶음에 자동 프로그램의 요청이 섞였는가 — 관제 화면의 '자동 프로그램 제외' 집계용(학습·차단에는 쓰지 않는다) */
  automated: boolean
  /** 이 묶음 동안 직원(관리 화면을 실제로 연 접속지)으로 표시됐는가 — 관제 화면에서 그 접속지를 손님 집계에서 빼는 데만 쓴다 */
  staff: boolean
}

type Counters = Omit<VisitRow, 'visitor' | 'bucket'>

interface VisitorState {
  bucketAt: number
  c: Counters
  /** 이 묶음에서 이미 내보낸 숫자 — 내보낸 뒤에도 묶음 전체를 채점할 수 있게 따로 둔다 */
  sent: Counters | null
  /** 행동 판별이 '의심'으로 본 결과와 그 유효 시각 */
  verdict: BehaviorVerdict | null
  suspectUntil: number
  lastAt: number
  lastKind: RouteKind | null
  lastUa: number
  lastNum: number | null
  searchSeen: Set<number>
}

export interface VisitCollectorOptions {
  /** 접속지 → 해시(키가 있는 단방향) */
  hash: (ip: string) => string
  now?: () => number
  /** 묶음 길이(기본 5분) */
  bucketMs?: number
  /** 내보내는 간격(기본 60초) */
  flushMs?: number
  /** 한 서버가 동시에 기억하는 방문자 수 상한(기본 5000) — 넘으면 새 방문자는 세지 않는다 */
  maxVisitors?: number
  /** 한 번에 내보내는 줄 수 상한(기본 500) */
  maxRowsPerFlush?: number
  /** 의심 판정을 유지하는 시간(기본 5분) */
  suspectMs?: number
  /** 직원 표시를 유지하는 시간(기본 12시간) — 관리 화면을 다시 열면 그때부터 다시 12시간 */
  staffMs?: number
}

const emptyCounters = (): Counters => ({
  requests: 0, pages: 0, data_reqs: 0, api_reqs: 0, not_found: 0, errors: 0, searches: 0, search_variety: 0,
  seq_hits: 0, ua_changes: 0, gap_count: 0, gap_sum_ms: 0, gap_sq_sum: 0, transitions: {}, flagged: false, automated: false, staff: false,
})

/** 원문을 남기지 않고 "같은 값인지"만 가리는 짧은 지문 */
function fingerprint(v: string): number {
  let h = 5381
  for (let i = 0; i < v.length && i < 300; i++) h = ((h << 5) + h + v.charCodeAt(i)) | 0
  return h
}

const SEARCH_PARAM = /[?&](?:q|query|keyword|search|term)=([^&]{1,200})/i
const NUM_PARAM = /[?&](?:id|no|page|seq|idx)=(\d{1,12})(?:&|$)/i
const NUM_SEGMENT = /\/(\d{1,12})(?:\/|$)/

/** 주소에 실린 번호 하나(경로의 숫자 구간 또는 id·page 같은 값) — 번호를 차례로 훑는지 보는 데만 쓴다 */
function numberIn(path: string, search: string): number | null {
  const m = NUM_SEGMENT.exec(path) ?? NUM_PARAM.exec(search)
  return m ? Number(m[1]) : null
}

function mergeCounters(a: Counters, b: Counters): Counters {
  const transitions = { ...a.transitions }
  for (const [k, v] of Object.entries(b.transitions)) transitions[k] = (transitions[k] ?? 0) + v
  return {
    requests: a.requests + b.requests, pages: a.pages + b.pages, data_reqs: a.data_reqs + b.data_reqs, api_reqs: a.api_reqs + b.api_reqs,
    not_found: a.not_found + b.not_found, errors: a.errors + b.errors, searches: a.searches + b.searches, search_variety: a.search_variety + b.search_variety,
    seq_hits: a.seq_hits + b.seq_hits, ua_changes: a.ua_changes + b.ua_changes, gap_count: a.gap_count + b.gap_count,
    gap_sum_ms: a.gap_sum_ms + b.gap_sum_ms, gap_sq_sum: a.gap_sq_sum + b.gap_sq_sum, transitions, flagged: a.flagged || b.flagged, automated: a.automated || b.automated, staff: a.staff || b.staff,
  }
}

export function createVisitCollector(opts: VisitCollectorOptions) {
  const now = opts.now ?? Date.now
  const bucketMs = opts.bucketMs ?? 5 * 60_000
  const flushMs = opts.flushMs ?? 60_000
  const maxVisitors = opts.maxVisitors ?? 5000
  const maxRows = opts.maxRowsPerFlush ?? 500
  const visitors = new Map<string, VisitorState>()
  /** 묶음이 넘어가 닫힌 줄(아직 내보내지 않음) — [접속지, 묶음 시작, 숫자] */
  let closed: Array<[string, number, Counters]> = []
  let lastFlush = now()
  const suspectMs = opts.suspectMs ?? 5 * 60_000
  let model: BehaviorModel | null = null
  /** 자리가 없어 세지 못한 새 방문자·버린 묶음 수(읽어 가면 0으로 돌린다) */
  let dropped = 0
  const staffMs = opts.staffMs ?? 12 * 3600_000
  /** 직원으로 표시한 접속지 → 표시가 끝나는 시각 */
  const staffUntil = new Map<string, number>()
  const isStaff = (ip: string, t: number): boolean => {
    const until = staffUntil.get(ip)
    if (until === undefined) return false
    if (t < until) return true
    staffUntil.delete(ip)
    return false
  }
  /** 이 접속지의 지금 묶음 — 묶음이 넘어갔으면 앞 묶음을 닫는다. 자리가 없으면 null */
  const stateFor = (ip: string, t: number): VisitorState | null => {
    const bucketAt = Math.floor(t / bucketMs) * bucketMs
    let s = visitors.get(ip)
    if (!s) {
      if (visitors.size >= maxVisitors) { dropped++; return null }
      s = { bucketAt, c: emptyCounters(), sent: null, verdict: null, suspectUntil: 0, lastAt: 0, lastKind: null, lastUa: 0, lastNum: null, searchSeen: new Set() }
      visitors.set(ip, s)
    } else if (s.bucketAt !== bucketAt) {
      if (s.c.requests > 0 || s.c.staff) {
        if (closed.length < maxVisitors) closed.push([ip, s.bucketAt, s.c])
        else dropped++
      }
      s.bucketAt = bucketAt
      s.c = emptyCounters()
      s.sent = null
      s.searchSeen = new Set()
    }
    return s
  }

  return {
    /**
     * 직원 접속지로 표시한다 — 그 뒤 staffMs 동안 이 접속지가 움직인 묶음마다 '직원' 표시를 함께 내보낸다.
     * 요청은 손님과 똑같이 세고 행동 채점도 그대로 한다(표시는 감시·대응을 바꾸지 않는다). 직원 몫은 관제 화면이 접속지 단위로 뺀다(sumVisitTraffic).
     */
    markStaff(ip: string): void {
      try {
        const t = now()
        if (!staffUntil.has(ip) && staffUntil.size >= maxVisitors) {
          for (const [k, until] of staffUntil) if (t >= until) staffUntil.delete(k)
          if (staffUntil.size >= maxVisitors) return
        }
        staffUntil.set(ip, t + staffMs)
        const s = stateFor(ip, t)
        // 표시만 한다 — 마지막 요청 시각 같은 채점 재료는 건드리지 않는다(요청 간격·기기 정보 바뀜 숫자가 달라지지 않게)
        if (s) s.c.staff = true
      } catch {
        /* 수집은 서비스에 영향을 주지 않는다 */
      }
    },

    /** 요청 한 건을 더한다 — 기다림 없음, 실패해도 던지지 않는다 */
    note(ip: string, n: VisitNote): void {
      try {
        const t = now()
        const s = stateFor(ip, t)
        if (!s) return
        const c = s.c
        // 직원으로 표시된 접속지 — 이 묶음에 표시를 남긴다. 세기·행동 채점은 손님과 똑같이 계속한다(표시가 감시를 끄지 않게)
        if (isStaff(ip, t)) c.staff = true
        const kind = classifyRoute(n.path)
        c.requests++
        if (kind === 'page') c.pages++
        else if (kind === 'data') c.data_reqs++
        else c.api_reqs++
        if (n.status === 404) c.not_found++
        else if (n.status >= 400) c.errors++
        if (n.flagged) c.flagged = true
        if (isAutomatedUa(n.userAgent)) c.automated = true

        if (s.lastAt > 0) {
          const gap = Math.min(Math.max(0, t - s.lastAt), bucketMs)
          c.gap_count++
          c.gap_sum_ms += gap
          c.gap_sq_sum += gap * gap
        }
        if (s.lastKind) {
          const key = `${s.lastKind}>${kind}`
          c.transitions[key] = (c.transitions[key] ?? 0) + 1
        }
        const ua = fingerprint(n.userAgent)
        if (s.lastAt > 0 && ua !== s.lastUa) c.ua_changes++

        const q = SEARCH_PARAM.exec(n.search)
        if (q || /\/search(?:\/|$)/i.test(n.path)) {
          c.searches++
          const f = fingerprint(q ? q[1].toLowerCase() : '')
          if (!s.searchSeen.has(f) && s.searchSeen.size < 50) {
            s.searchSeen.add(f)
            c.search_variety++
          }
        }
        const num = numberIn(n.path, n.search)
        if (num !== null && s.lastNum !== null && num === s.lastNum + 1) c.seq_hits++
        if (num !== null) s.lastNum = num

        s.lastAt = t
        s.lastKind = kind
        s.lastUa = ua
        // 행동 판별 — 배운 범위가 있을 때만, 요청 5건마다 이 묶음 전체를 채점한다(매 요청 계산을 피한다)
        if (model && c.requests % 5 === 0) {
          const v = behaviorScore(model, s.sent ? mergeCounters(s.sent, c) : c)
          if (v.score >= SUSPECT_SCORE) {
            s.verdict = v
            s.suspectUntil = t + suspectMs
          }
        }
      } catch {
        /* 수집은 서비스에 영향을 주지 않는다 */
      }
    },

    /** 내보낼 때가 됐으면 "지난번 이후 늘어난 만큼"을 돌려준다(아니면 null). 같은 (방문자, 묶음)은 한 줄로 합친다 */
    takeDue(): VisitRow[] | null {
      const t = now()
      if (t - lastFlush < flushMs) return null
      lastFlush = t
      const merged = new Map<string, { ip: string; bucketAt: number; c: Counters }>()
      const add = (ip: string, bucketAt: number, c: Counters): void => {
        const key = `${ip}|${bucketAt}`
        const prev = merged.get(key)
        merged.set(key, { ip, bucketAt, c: prev ? mergeCounters(prev.c, c) : c })
      }
      const keep: typeof closed = []
      for (const row of closed) {
        if (merged.size < maxRows) add(...row)
        else keep.push(row)
      }
      closed = keep
      for (const [ip, s] of visitors) {
        if ((s.c.requests > 0 || s.c.staff) && (merged.size < maxRows || merged.has(`${ip}|${s.bucketAt}`))) {
          add(ip, s.bucketAt, s.c)
          s.sent = s.sent ? mergeCounters(s.sent, s.c) : s.c
          s.c = emptyCounters()
        }
        // 두 묶음 넘게 조용한 방문자는 잊는다(아직 못 내보낸 숫자가 있으면 다음 차례까지 둔다)
        if (s.c.requests === 0 && !s.c.staff && t - s.lastAt > bucketMs * 2 && t >= s.suspectUntil) visitors.delete(ip)
      }
      if (merged.size === 0) return null
      return [...merged.values()].map(({ ip, bucketAt, c }) => ({ visitor: opts.hash(ip), bucket: new Date(bucketAt).toISOString(), ...c }))
    },

    /** 배운 평소 범위를 바꾼다(null = 채점하지 않음) */
    setModel(m: BehaviorModel | null): void {
      model = m
    },
    /** 지금 '의심' 상태인 방문자면 그 판정, 아니면 null */
    suspect(ip: string): BehaviorVerdict | null {
      const s = visitors.get(ip)
      return s && s.verdict && now() < s.suspectUntil ? s.verdict : null
    },
    /** 자리가 없어 세지 못한 새 방문자 수를 돌려주고 0으로 돌린다 */
    takeDropped(): number {
      const n = dropped
      dropped = 0
      return n
    },
    /** 테스트·진단용 */
    _size: (): number => visitors.size,
  }
}

export type VisitCollector = ReturnType<typeof createVisitCollector>

export interface TrafficPart { requests: number; pages: number; data: number; api: number; visitors: number }
export interface TrafficTotals extends TrafficPart {
  /** 읽는 줄 수 상한에 닿아 최근 기록 일부만 더했는가 */
  capped: boolean
  /** 손님 몫 — 자동 프로그램 표시(automated)·탐지 징후(flagged) 묶음과 직원 접속지의 요청을 뺀 값. 표시 칸을 못 읽으면 null */
  human: TrafficPart | null
  /** 자동 프로그램 표시 또는 탐지 징후가 있는 묶음의 합계 — 표시 칸을 못 읽으면 null */
  automatedPart: TrafficPart | null
  /** 직원 접속지(한 묶음이라도 직원 표시가 있는 접속지)의 나머지 요청 합계 — 직원 칸을 못 읽으면 null */
  staff: TrafficPart | null
  /** 실제 고객 수 — 자동 프로그램·징후·직원 표시가 한 번도 없고, 화면을 열었으며(1건 이상) 그 화면이 동작해 뒤따르는 요청(화면 데이터·기능 호출)이 1건 이상 있는 접속지. 표시 칸을 못 읽으면 null */
  customers: number | null
}
/** 읽을 칸의 범위 — 'staff': 직원·자동 프로그램 칸까지 / 'automated': 자동 프로그램 칸까지 / 'base': 표시 칸 없이 */
export type TrafficColumns = 'staff' | 'automated' | 'base'
/** 방문 요약 한 쪽을 읽는다 — 못 읽으면 null */
export type TrafficPageReader = (cols: TrafficColumns, page: number) => Promise<unknown[] | null>

/**
 * 관제 화면 '전체 트래픽' 합계 — 방문 요약 줄을 쪽 단위로 읽어 더한다(호스트 의존 없음, 읽기 전용).
 *  · 첫 쪽을 못 읽으면 칸을 줄여(직원 칸 → 자동 프로그램 칸 → 표시 칸 없이) 한 번씩 다시 읽는다(칸이 아직 없는 DB). 못 읽은 칸에 기대는 값은 null.
 *  · 자동 프로그램·징후는 묶음 단위로 요청을 떼고, 직원은 접속지 단위로 뗀다(한 묶음이라도 직원 표시가 있으면 그 접속지의 나머지 요청 전부).
 *  · 손님 방문자·실제 고객은 접속지 단위 — 한 번이라도 자동 프로그램·징후·직원으로 잡힌 접속지는 뺀다.
 */
export async function sumVisitTraffic(read: TrafficPageReader, opts: { pageSize: number; maxPages: number }): Promise<TrafficTotals | null> {
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
  const zero = (): TrafficPart => ({ requests: 0, pages: 0, data: 0, api: 0, visitors: 0 })
  const plus = (to: TrafficPart, p: Omit<TrafficPart, 'visitors'>): void => { to.requests += p.requests; to.pages += p.pages; to.data += p.data; to.api += p.api }
  const all = zero()
  const auto = zero()
  /** 접속지별 — 깨끗한(자동 프로그램·징후 표시가 없는) 묶음의 합계와 표시 여부 */
  const byVisitor = new Map<string, { clean: TrafficPart; auto: boolean; staff: boolean }>()
  const nameless = zero()
  const LEVELS: TrafficColumns[] = ['staff', 'automated', 'base']
  let level = 0
  let capped = false
  try {
    for (let page = 0; page < opts.maxPages; page += 1) {
      let rows = await read(LEVELS[level], page)
      while (rows === null && page === 0 && level < LEVELS.length - 1) {
        level += 1
        rows = await read(LEVELS[level], 0)
      }
      if (rows === null) return null
      for (const raw of rows) {
        if (typeof raw !== 'object' || raw === null) continue
        const r = raw as Record<string, unknown>
        const part = { requests: num(r.requests), pages: num(r.pages), data: num(r.data_reqs), api: num(r.api_reqs) }
        const visitor = typeof r.visitor_hash === 'string' ? r.visitor_hash : null
        plus(all, part)
        const isAuto = r.automated === true || r.flagged === true
        if (isAuto) plus(auto, part)
        if (!visitor) {
          if (!isAuto) plus(nameless, part)
          continue
        }
        let v = byVisitor.get(visitor)
        if (!v) { v = { clean: zero(), auto: false, staff: false }; byVisitor.set(visitor, v) }
        if (r.staff === true) v.staff = true
        if (isAuto) v.auto = true
        else plus(v.clean, part)
      }
      if (rows.length < opts.pageSize) break
      if (page === opts.maxPages - 1) capped = true
    }
  } catch {
    return null
  }
  const human = zero()
  const staff = zero()
  plus(human, nameless)
  let customers = 0
  for (const v of byVisitor.values()) {
    if (v.auto) auto.visitors += 1
    if (v.staff) {
      plus(staff, v.clean)
      staff.visitors += 1
      continue
    }
    plus(human, v.clean)
    if (v.auto || v.clean.requests === 0) continue
    human.visitors += 1
    if (v.clean.pages >= 1 && v.clean.data + v.clean.api >= 1) customers += 1
  }
  all.visitors = byVisitor.size
  const hasAuto = level <= 1
  return { ...all, capped, human: hasAuto ? human : null, automatedPart: hasAuto ? auto : null, staff: level === 0 ? staff : null, customers: hasAuto ? customers : null }
}
