// guard/chips.ts — 필터 칩 판독기: DB 에 저장된 작은 규칙(칩)을 읽어 요청과 대조한다 (순수 계산만 — 호스트 의존 없음, 모듈 키트 코어)
//  · 칩 = 정해진 재료(주소 모양 · 기기 정보 낱말 · 요청 방식 · 브라우저 표식 · 같은 접속지의 횟수)의 조합. 정규식·임의 코드는 없다 —
//    칩은 배포 없이 DB 에서 들어오므로, 느린 식으로 서버를 멈추게 하거나 모든 요청에 걸리는 칩이 실리지 않게 형식을 여기서 다시 검증한다.
//  · 상태: shadow(시험 — 걸린 횟수만 센다) · active(적용 — 가산점 또는 속도 제한) · off(꺼짐). 칩만으로는 차단되지 않는다(가산점은 다른 징후로 차단 판단이 열릴 때 가장 높은 칩 하나 몫만 한 번 더해진다 — guard.ts).
//  · 형식 규칙은 DB 함수 security_chip_create 와 같은 뜻이어야 한다(이중 구현 — 함께 바꾼다). 여기가 더 엄격해도 된다(틀린 칩은 건너뛸 뿐).
import { GUARD_CATEGORIES, type GuardCategory } from './types'

export type ChipStatus = 'shadow' | 'active'
export type ChipAction = 'score' | 'throttle'

export interface ChipCondition {
  /** 주소가 정확히 이 값(끝의 / 는 무시) */
  pathExact?: string
  /** 주소가 이 값으로 시작(구간 경계에서만 — /admin 은 /admin/x 에 맞고 /administrator 에는 안 맞는다) */
  pathPrefix?: string
  /** 주소 구간 가운데 하나가 이 낱말과 같다 */
  pathSegment?: string
  /** 기기 정보(User-Agent)에 이 낱말이 들어 있다 */
  uaIncludes?: string
  method?: string
  /** 브라우저가 스스로 붙이는 표식(Sec-Fetch-Site·Referer)이 있는가 */
  browserMarks?: 'present' | 'absent'
  /** 같은 접속지가 windowSec 초 안에 count 번을 넘겼을 때만 걸린다 */
  rate?: { count: number; windowSec: number }
}

export interface FilterChip {
  id: string
  status: ChipStatus
  action: ChipAction
  /** action 이 score 일 때의 가산점(0 ~ CHIP_LIMITS.scoreMax) — 기록 점수가 아니다 */
  score: number
  category: GuardCategory
  cond: ChipCondition
  /** 스스로 만든 칩(source = auto)인가 — 사람이 만든 칩에는 없다 */
  auto?: true
}

/** 칩과 대조할 요청 — 주소는 쿼리를 뺀 경로 */
export interface ChipRequest {
  path: string
  userAgent: string
  method: string
  browserMarks: boolean
}

export interface ChipStatRow {
  chip_id: string
  /** UTC 날짜(YYYY-MM-DD) */
  day: string
  hits: number
  /** 보호 대상(직원 접속지·결제·서명·인증 주소 등)의 요청이 걸린 횟수 + 스스로 만든 주소 칩이 보는 주소에서 정상 화면이 나간 횟수 — 이 값이 있는 칩은 적용하면 안 된다 */
  guarded_hits: number
  /** 걸린 방문자(접속지 해시) — 상한까지만 */
  visitors: string[]
}

export const CHIP_LIMITS = {
  /** 한 번에 싣는 칩 수 */
  maxChips: 100,
  /** 칩 하나가 더하는 점수 상한 — 한 번으로는 자동 차단 기준에 닿지 않는다 */
  scoreMax: 30,
  pathMax: 200,
  uaMax: 100,
  rateCountMin: 2,
  rateCountMax: 10_000,
  rateWindowMin: 1,
  rateWindowMax: 3600,
  /** 요청에서 살펴보는 길이 */
  scanPath: 2000,
  scanUa: 1000,
  /** 한 번 저장할 때 칩 하나에 싣는 방문자 수 */
  visitorsPerFlush: 200,
  /** 횟수 문턱을 세는 (칩, 접속지) 쌍의 상한 */
  rateKeys: 5000,
} as const

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']
const COND_KEYS = ['pathExact', 'pathPrefix', 'pathSegment', 'uaIncludes', 'method', 'browserMarks', 'rate']
/** 거의 모든 브라우저의 기기 정보에 들어 있는 낱말 — 이것만으로 된 조건은 손님 대부분에 걸린다 */
const COMMON_UA = [
  'mozilla', 'chrome', 'safari', 'applewebkit', 'webkit', 'gecko', 'khtml', 'firefox', 'edge', 'opera', 'iphone', 'ipad', 'android', 'windows',
  'macintosh', 'mac os', 'linux', 'mobile', 'like', 'version', 'win64', 'intel', 'samsung', 'naver', 'kakaotalk', 'whale',
  'compatible', 'build', 'http', 'https', 'like gecko', 'like mac os x', 'mac os x', 'cpu iphone os', 'windows nt', 'mobile safari', 'samsungbrowser',
  'crios', 'fxios', 'edga', 'edgios', 'inapp', 'daumapps', 'instagram', 'fb_iab', 'fban', 'fbav', 'line', 'trident', 'whatsapp', 'pixel', 'sm-',
]
/** 흔한 기기 정보 낱말인가 — 자동 생성기도 같은 목록으로 거른다 */
export const isCommonUaWord = (word: string): boolean => COMMON_UA.includes(word.trim().toLowerCase())
/** 칩이 붙을 수 있는 분류 — 'blocked'(차단된 접속지의 재시도)는 관제가 스스로 쓰는 분류라 칩에 쓰지 않는다 */
const CHIP_CATEGORIES: readonly GuardCategory[] = GUARD_CATEGORIES.filter((c) => c !== 'blocked')

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max
const printable = (v: string): boolean => /^[\x21-\x7e]+$/.test(v)

/** 주소 조건 다듬기 — 소문자·끝의 / 제거. 못 쓰는 값이면 null */
function cleanPath(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const p = v.trim().toLowerCase().replace(/\/+$/, '')
  // '/' 한 글자나 한 글자짜리 구간은 너무 넓다
  return p.startsWith('/') && p.length >= 3 && p.length <= CHIP_LIMITS.pathMax && printable(p) && !p.includes('//') ? p : null
}

function cleanCond(raw: unknown): ChipCondition | null {
  if (!isRecord(raw) || Object.keys(raw).some((k) => !COND_KEYS.includes(k))) return null
  const out: ChipCondition = {}
  if (raw.pathExact !== undefined) {
    const p = cleanPath(raw.pathExact)
    if (!p) return null
    out.pathExact = p
  }
  if (raw.pathPrefix !== undefined) {
    const p = cleanPath(raw.pathPrefix)
    if (!p) return null
    out.pathPrefix = p
  }
  if (raw.pathSegment !== undefined) {
    const s = typeof raw.pathSegment === 'string' ? raw.pathSegment.trim().toLowerCase() : ''
    if (s.length < 3 || s.length > CHIP_LIMITS.pathMax || s.includes('/') || !printable(s)) return null
    out.pathSegment = s
  }
  if (raw.uaIncludes !== undefined) {
    const u = typeof raw.uaIncludes === 'string' ? raw.uaIncludes.trim().toLowerCase() : ''
    if (u.length < 4 || u.length > CHIP_LIMITS.uaMax || !/^[\x20-\x7e]+$/.test(u) || COMMON_UA.includes(u)) return null
    out.uaIncludes = u
  }
  if (raw.method !== undefined) {
    const m = typeof raw.method === 'string' ? raw.method.trim().toUpperCase() : ''
    if (!METHODS.includes(m)) return null
    out.method = m
  }
  if (raw.browserMarks !== undefined) {
    if (raw.browserMarks !== 'present' && raw.browserMarks !== 'absent') return null
    out.browserMarks = raw.browserMarks
  }
  if (raw.rate !== undefined) {
    const r = raw.rate
    if (!isRecord(r) || Object.keys(r).some((k) => k !== 'count' && k !== 'windowSec')) return null
    if (!isInt(r.count, CHIP_LIMITS.rateCountMin, CHIP_LIMITS.rateCountMax) || !isInt(r.windowSec, CHIP_LIMITS.rateWindowMin, CHIP_LIMITS.rateWindowMax)) return null
    out.rate = { count: r.count, windowSec: r.windowSec }
  }
  // 주소나 기기 정보 조건이 하나는 있어야 한다 — 요청 방식·표식·횟수만으로는 모든 요청에 걸린다
  if (!out.pathExact && !out.pathPrefix && !out.pathSegment && !out.uaIncludes) return null
  return out
}

/** DB 에서 읽은 줄 → 칩. 형식이 틀리거나 꺼진 칩이면 null(건너뛴다) */
export function parseChip(raw: unknown): FilterChip | null {
  if (!isRecord(raw)) return null
  const { id, status, action, score, category } = raw
  if (typeof id !== 'string' || !UUID.test(id)) return null
  if (status !== 'shadow' && status !== 'active') return null
  if (action !== 'score' && action !== 'throttle') return null
  if (!isInt(score, 0, CHIP_LIMITS.scoreMax)) return null
  const cat = CHIP_CATEGORIES.find((c) => c === category)
  if (!cat) return null
  const cond = cleanCond(raw.cond)
  if (!cond) return null
  return { id, status, action, score, category: cat, cond, ...(raw.source === 'auto' ? { auto: true as const } : {}) }
}

interface Scanned { path: string; segments: string[] | null; ua: string; method: string; marks: boolean }

function scan(req: ChipRequest): Scanned {
  // 끝의 '/' 는 뒤에서부터 센다(정규식은 '/' 가 길게 이어진 주소에서 느려진다)
  let end = Math.min(req.path.length, CHIP_LIMITS.scanPath)
  while (end > 0 && req.path.charCodeAt(end - 1) === 47) end--
  const path = req.path.slice(0, end).toLowerCase() || '/'
  return { path, segments: null, ua: req.userAgent.slice(0, CHIP_LIMITS.scanUa).toLowerCase(), method: req.method.toUpperCase(), marks: req.browserMarks }
}

function matches(c: ChipCondition, s: Scanned): boolean {
  if (c.method && c.method !== s.method) return false
  if (c.browserMarks && (c.browserMarks === 'present') !== s.marks) return false
  if (c.pathExact && c.pathExact !== s.path) return false
  if (c.pathPrefix && s.path !== c.pathPrefix && !s.path.startsWith(`${c.pathPrefix}/`)) return false
  if (c.uaIncludes && !s.ua.includes(c.uaIncludes)) return false
  if (c.pathSegment) {
    s.segments ??= s.path.split('/')
    if (!s.segments.includes(c.pathSegment)) return false
  }
  return true
}

/** 횟수 문턱을 뺀 조건이 요청과 맞는가 */
export function matchChip(chip: FilterChip, req: ChipRequest): boolean {
  return matches(chip.cond, scan(req))
}

export interface ChipEvaluator {
  /** DB 에서 읽은 줄을 싣는다 — 틀린 칩·꺼진 칩은 빼고 상한까지만. 모으던 성적은 그대로 둔다 */
  setChips(rows: unknown[]): void
  size(): number
  /**
   * 요청과 맞는 칩을 돌려준다(성적도 함께 센다).
   * guarded = 보호 대상 요청 — 성적의 guarded_hits 에만 세고 걸린 칩으로 돌려주지 않는다(대응하지 않는다).
   * quiet = 대응도 성적 집계도 하지 않는 요청(보내는 쪽이 꾸밀 수 있는 표시로만 가려낸 요청 — 성적에 넣으면 꾸민 요청 하나로 칩 성적을 흔들 수 있다).
   */
  evaluate(ip: string, req: ChipRequest, ctx: { visitor: string | (() => string); guarded: boolean; quiet?: boolean }): FilterChip[]
  /**
   * 정상 화면이 나간 요청을 알린다 — 스스로 만든 주소 칩이 보는 주소라면 '실제로 있는 주소'다(없는 주소 탐색을 보고 만든 칩이 손님이 쓰는 주소를 덮은 것).
   * 성적의 guarded_hits 에 남긴다 — 이 값이 있는 칩은 적용되지 않고 다음 주기에 꺼진다. 사람이 만든 칩·기기 정보만 보는 칩은 세지 않는다.
   */
  noteServed(req: ChipRequest): void
  /** 저장할 때가 된 성적(1분마다) — 없으면 null */
  takeDue(): ChipStatRow[] | null
}

const FLUSH_MS = 60_000
const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

export function createChipEvaluator(opts: { now?: () => number } = {}): ChipEvaluator {
  const now = opts.now ?? Date.now
  let chips: FilterChip[] = []
  /** 스스로 만든 주소 칩 — 정상 화면이 나간 요청과 대조할 것만 */
  let autoPaths: FilterChip[] = []
  /** `${칩}|${접속지}` → 창 시작·횟수 */
  const rates = new Map<string, { start: number; used: number }>()
  /** `${칩}|${날짜}` → 모으는 중인 성적 */
  const stats = new Map<string, { chip: string; day: string; hits: number; guarded: number; visitors: Set<string> }>()
  let flushedAt = now()

  /** 횟수 문턱 — 이번 요청으로 문턱을 넘었는가 */
  function overRate(chip: FilterChip, ip: string, t: number): boolean {
    const r = chip.cond.rate
    if (!r) return true
    const key = `${chip.id}|${ip}`
    let w = rates.get(key)
    if (!w || t - w.start >= r.windowSec * 1000) {
      if (rates.size >= CHIP_LIMITS.rateKeys) rates.clear()
      w = { start: t, used: 0 }
      rates.set(key, w)
    }
    w.used++
    return w.used > r.count
  }

  function note(chip: FilterChip, t: number, visitor: string, guarded: boolean): void {
    const day = dayOf(t)
    const key = `${chip.id}|${day}`
    let s = stats.get(key)
    if (!s) {
      // 칩 수 × 날짜(최대 2일) 를 넘지 않는다 — 넘으면 가장 오래된 것부터 버린다
      if (stats.size >= CHIP_LIMITS.maxChips * 4) stats.delete(stats.keys().next().value as string)
      s = { chip: chip.id, day, hits: 0, guarded: 0, visitors: new Set() }
      stats.set(key, s)
    }
    s.hits++
    if (guarded) s.guarded++
    if (visitor && s.visitors.size < CHIP_LIMITS.visitorsPerFlush) s.visitors.add(visitor)
  }

  return {
    setChips(rows) {
      const next: FilterChip[] = []
      for (const r of rows) {
        if (next.length >= CHIP_LIMITS.maxChips) break
        const c = parseChip(r)
        if (c) next.push(c)
      }
      chips = next
      autoPaths = next.filter((c) => c.auto === true && Boolean(c.cond.pathPrefix || c.cond.pathExact))
      if (next.length === 0) rates.clear()
    },
    size: () => chips.length,
    evaluate(ip, req, ctx) {
      if (chips.length === 0 || ctx.quiet) return []
      const s = scan(req)
      const t = now()
      const out: FilterChip[] = []
      // 접속지 해시는 걸린 칩이 있을 때만 한 번 만든다(요청마다 계산하지 않는다)
      let visitor: string | null = null
      const who = (): string => (visitor ??= typeof ctx.visitor === 'function' ? ctx.visitor() : ctx.visitor)
      for (const c of chips) {
        if (!matches(c.cond, s)) continue
        // 보호 대상 요청은 횟수 문턱을 세지 않고 조건이 맞은 것만 성적에 남긴다
        if (ctx.guarded) {
          note(c, t, who(), true)
          continue
        }
        if (!overRate(c, ip, t)) continue
        note(c, t, who(), false)
        out.push(c)
      }
      return out
    },
    noteServed(req) {
      if (autoPaths.length === 0) return
      const s = scan(req)
      const t = now()
      for (const c of autoPaths) if (matches(c.cond, s)) note(c, t, '', true)
    },
    takeDue() {
      const t = now()
      if (t - flushedAt < FLUSH_MS) return null
      flushedAt = t
      if (stats.size === 0) return null
      const rows: ChipStatRow[] = [...stats.values()].map((s) => ({ chip_id: s.chip, day: s.day, hits: s.hits, guarded_hits: s.guarded, visitors: [...s.visitors] }))
      stats.clear()
      return rows
    },
  }
}
