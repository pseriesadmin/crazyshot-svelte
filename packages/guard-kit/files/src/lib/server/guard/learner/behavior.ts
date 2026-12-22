// guard/learner/behavior.ts — 행동 판별(평소량 모델): 손님의 평소 5분 행동 범위를 배우고, 그 범위를 크게 벗어난 방문에 0~100점을 준다 (호스트 의존 없음, 모듈 키트 코어)
//  · 재료는 방문 요약의 숫자뿐이다(주소·검색어·기기 정보 원문 없음). 징후가 잡힌 묶음은 "평소 행동"에서 뺀다(학습 오염 방지).
//  · 점수는 "평소 범위의 꼭대기(상위 1%)를 얼마나 넘었는가"로만 정한다 — 평소 범위 안이면 0점. 요청이 적은 묶음은 근거가 부족해 0점.
//  · 하루에 바뀔 수 있는 폭을 제한하고, 자료가 모자라면 배우지 않는다. 이 점수의 쓰임(기록만·속도 제한·차단)은 guard.ts 가 대응 단계에 따라 정한다.

/** 묶음 하나의 숫자(방문 요약 한 줄 또는 메모리의 현재 묶음) */
export interface BehaviorCounters {
  requests: number
  pages: number
  data_reqs: number
  api_reqs: number
  not_found: number
  searches: number
  search_variety: number
  seq_hits: number
  ua_changes: number
  gap_count: number
  gap_sum_ms: number
  gap_sq_sum: number
  flagged?: boolean
}

export const BEHAVIOR_FEATURES = ['requests', 'no_page_ratio', 'not_found_ratio', 'seq_ratio', 'search_variety', 'ua_changes', 'steadiness'] as const
export type BehaviorFeature = (typeof BEHAVIOR_FEATURES)[number]

/** 평소 범위 — 가운데(p50)와 꼭대기(p99) */
export interface FeatureRange { p50: number; p99: number }
export interface BehaviorModel {
  v: 1
  /** 배운 묶음 수 · 방문자 수 · 날짜 수 */
  buckets: number
  visitors: number
  days: number
  ranges: Record<BehaviorFeature, FeatureRange>
}

/** 점수를 매기려면 한 묶음에 이만큼은 요청이 있어야 한다 — 몇 번 눌러 본 손님을 숫자 몇 개로 판단하지 않는다 */
export const MIN_REQUESTS_TO_SCORE = 20
/** 이 점수부터 '의심'으로 본다 */
export const SUSPECT_SCORE = 70

/** 양(量)만 보는 특징 — 여러 손님이 한 접속지를 함께 쓰면(사무실·학교·통신사 공용 주소) 사람만으로도 커진다. 이것만으로는 '의심'에 닿지 못하게 한다 */
const VOLUME_ONLY: ReadonlySet<BehaviorFeature> = new Set<BehaviorFeature>(['requests', 'ua_changes', 'search_variety'])
/**
 * 양 특징으로 얻을 수 있는 점수 상한. 행동 계열 특징(순번 조회·없는 주소·기계 같은 간격·화면 없이 기능만)은 자기 점수의 절반만큼만 이 상한을 올린다 —
 * 약한 행동 징후 하나가 섞였다고 양 점수가 통째로 풀리지 않는다(공용 접속지에 고장 난 앱 한 대가 섞인 경우)
 */
export const VOLUME_ONLY_CAP = 60

/** 특징별 비중과 "꼭대기를 넘어도 이만큼까지는 봐준다"는 최소 폭(값이 작게 모여 있는 특징에서 사소한 차이로 점수가 튀지 않게) */
const WEIGHT: Record<BehaviorFeature, { w: number; floor: number; reason: string }> = {
  requests: { w: 0.55, floor: 40, reason: '5분 동안 평소 손님보다 훨씬 많은 요청을 보냈습니다.' },
  no_page_ratio: { w: 0.5, floor: 0.2, reason: '화면을 거의 열지 않고 기능·자료만 불렀습니다.' },
  not_found_ratio: { w: 0.5, floor: 0.15, reason: '없는 주소를 여러 번 찾았습니다.' },
  seq_ratio: { w: 0.6, floor: 0.15, reason: '번호를 1씩 올려 가며 차례로 조회했습니다.' },
  search_variety: { w: 0.4, floor: 10, reason: '짧은 시간에 서로 다른 검색을 아주 많이 했습니다.' },
  ua_changes: { w: 0.5, floor: 3, reason: '접속 기기 정보를 여러 번 바꿔 가며 요청했습니다.' },
  steadiness: { w: 0.45, floor: 0.25, reason: '요청 간격이 기계처럼 일정했습니다.' },
}

const safeNum = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)

/** 묶음의 숫자 → 특징 값. 모든 특징은 "클수록 사람답지 않다" 방향으로 맞춘다 */
export function behaviorFeatures(c: BehaviorCounters): Record<BehaviorFeature, number> {
  const n = Math.max(1, safeNum(c.requests))
  const gaps = safeNum(c.gap_count)
  let steadiness = 0
  // 간격이 충분히 모였을 때만 본다 — 평균에 비해 들쭉날쭉함(변동계수)이 작을수록 기계에 가깝다
  if (gaps >= 10) {
    const mean = safeNum(c.gap_sum_ms) / gaps
    const variance = Math.max(0, safeNum(c.gap_sq_sum) / gaps - mean * mean)
    const cv = mean > 0 ? Math.sqrt(variance) / mean : 0
    steadiness = Math.max(0, 1 - Math.min(1, cv))
  }
  return {
    requests: safeNum(c.requests),
    no_page_ratio: Math.min(1, (safeNum(c.data_reqs) + safeNum(c.api_reqs)) / n) * (safeNum(c.pages) === 0 ? 1 : 0.5),
    not_found_ratio: Math.min(1, safeNum(c.not_found) / n),
    seq_ratio: Math.min(1, safeNum(c.seq_hits) / n),
    search_variety: safeNum(c.search_variety),
    ua_changes: safeNum(c.ua_changes),
    steadiness,
  }
}

export interface BehaviorVerdict {
  score: number
  /** 점수를 올린 이유(쉬운 문장, 많이 올린 순서로 최대 3개) */
  reasons: string[]
}

const NO_SCORE: BehaviorVerdict = { score: 0, reasons: [] }

/** 평소 범위를 얼마나 벗어났는가(0~100). 모델이 없거나 요청이 적으면 0 */
export function behaviorScore(model: BehaviorModel | null, c: BehaviorCounters): BehaviorVerdict {
  if (!model || safeNum(c.requests) < MIN_REQUESTS_TO_SCORE) return NO_SCORE
  const f = behaviorFeatures(c)
  let miss = 1
  let behaviorMiss = 1
  const hits: Array<[number, string]> = []
  for (const name of BEHAVIOR_FEATURES) {
    const range = model.ranges[name]
    const { w, floor, reason } = WEIGHT[name]
    if (!range) continue
    const over = f[name] - range.p99
    if (over <= 0) continue
    // 꼭대기를 "평소 폭의 두 배"만큼 넘으면 그 특징은 가득 찬 것으로 본다
    const span = Math.max(range.p99 - range.p50, floor) * 2
    const strength = Math.min(1, over / span)
    if (strength < 0.15) continue
    miss *= 1 - w * strength
    hits.push([w * strength, reason])
    if (!VOLUME_ONLY.has(name)) behaviorMiss *= 1 - w * strength
  }
  if (hits.length === 0) return NO_SCORE
  hits.sort((a, b) => b[0] - a[0])
  const raw = Math.round((1 - miss) * 100)
  // 행동 징후만의 점수 — 양이 평소 범위 안이면 raw 와 같아 깎이지 않는다
  const behaviorOnly = (1 - behaviorMiss) * 100
  return { score: Math.min(raw, Math.round(VOLUME_ONLY_CAP + behaviorOnly / 2)), reasons: hits.slice(0, 3).map((h) => h[1]) }
}

/** 학습 재료 한 줄 — 방문 요약에 방문자·묶음 시각이 붙은 것 */
export interface BehaviorRow extends BehaviorCounters { visitor: string; bucket: string }

export interface BehaviorTrainOptions {
  /** 배우기 위한 최소 묶음 수(기본 2000) · 방문자 수(기본 200) · 날짜 수(기본 7) */
  minBuckets?: number
  minVisitors?: number
  minDays?: number
  /** 한 방문자가 낼 수 있는 묶음 수 상한(기본 50, 실제로는 전체의 0.2% 와 견줘 작은 쪽) — 한 접속지가 평소 범위를 끌고 가지 못하게 */
  maxPerVisitor?: number
  /** 하루에 꼭대기가 움직일 수 있는 비율(기본 0.25) */
  maxStep?: number
}

export interface BehaviorTrainResult {
  status: 'trained' | 'skipped'
  reason?: 'too_few_buckets' | 'too_few_visitors' | 'too_few_days'
  model: BehaviorModel | null
  stats: { buckets: number; visitors: number; days: number; clamped: number; excluded: number }
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
}

/** 징후가 없고 요청이 어느 정도 있는 묶음만 "평소 행동"으로 쓴다 */
const usable = (r: BehaviorRow): boolean => !r.flagged && safeNum(r.requests) >= 3 && /^[0-9a-f]{32}$/.test(r.visitor) && /^\d{4}-\d{2}-\d{2}/.test(r.bucket)

export function trainBehaviorModel(rows: BehaviorRow[], prev: BehaviorModel | null, opts: BehaviorTrainOptions = {}): BehaviorTrainResult {
  const minBuckets = opts.minBuckets ?? 2000
  const minVisitors = opts.minVisitors ?? 200
  const minDays = opts.minDays ?? 7
  const maxPerVisitor = opts.maxPerVisitor ?? 50
  const maxStep = opts.maxStep ?? 0.25

  const perVisitor = new Map<string, number>()
  const days = new Set<string>()
  const kept: BehaviorRow[] = []
  let excluded = 0
  // 직전 범위로 이미 '의심'인 묶음은 평소 행동으로 배우지 않는다(학습 오염 방지)
  const pool = rows.filter((r) => {
    if (!usable(r)) return false
    if (prev && behaviorScore(prev, r).score >= SUSPECT_SCORE) { excluded++; return false }
    return true
  })
  // 한 방문자의 몫은 전체의 0.2% 를 넘지 못한다(최소 3) — 접속지 몇 곳이 꼭대기(상위 1%)를 끌어올리지 못하게
  const perCap = Math.min(maxPerVisitor, Math.max(3, Math.floor(pool.length * 0.002)))
  for (const r of pool) {
    const n = perVisitor.get(r.visitor) ?? 0
    if (n >= perCap) continue
    perVisitor.set(r.visitor, n + 1)
    days.add(r.bucket.slice(0, 10))
    kept.push(r)
  }
  const stats = { buckets: kept.length, visitors: perVisitor.size, days: days.size, clamped: 0, excluded }
  const skip = (reason: BehaviorTrainResult['reason']): BehaviorTrainResult => ({ status: 'skipped', reason, model: null, stats })
  if (kept.length < minBuckets) return skip('too_few_buckets')
  if (perVisitor.size < minVisitors) return skip('too_few_visitors')
  if (days.size < minDays) return skip('too_few_days')

  const feats = kept.map(behaviorFeatures)
  const ranges = {} as Record<BehaviorFeature, FeatureRange>
  for (const name of BEHAVIOR_FEATURES) {
    const sorted = feats.map((f) => f[name]).sort((a, b) => a - b)
    let p99 = quantile(sorted, 0.99)
    const p50 = quantile(sorted, 0.5)
    const before = prev?.ranges?.[name]
    // 꼭대기가 하루에 크게 움직이지 못하게 한다 — 공격자가 며칠 동안 평소 범위를 넓혀 놓는 것을 늦춘다
    if (before && before.p99 > 0) {
      const lo = before.p99 * (1 - maxStep)
      const hi = before.p99 * (1 + maxStep)
      if (p99 < lo || p99 > hi) {
        p99 = Math.min(hi, Math.max(lo, p99))
        stats.clamped++
      }
    }
    ranges[name] = { p50: Number(Math.min(p50, p99).toFixed(4)), p99: Number(p99.toFixed(4)) }
  }
  return { status: 'trained', model: { v: 1, buckets: kept.length, visitors: perVisitor.size, days: days.size, ranges }, stats }
}

/** 저장된 값을 모델로 읽는다 — 모양이 맞지 않으면 null(점수를 매기지 않는다) */
export function parseBehaviorModel(raw: unknown): BehaviorModel | null {
  if (!raw || typeof raw !== 'object') return null
  const m = raw as { v?: unknown; buckets?: unknown; visitors?: unknown; days?: unknown; ranges?: unknown }
  if (m.v !== 1 || !m.ranges || typeof m.ranges !== 'object') return null
  const src = m.ranges as Record<string, { p50?: unknown; p99?: unknown } | undefined>
  const ranges = {} as Record<BehaviorFeature, FeatureRange>
  for (const name of BEHAVIOR_FEATURES) {
    const r = Object.prototype.hasOwnProperty.call(src, name) ? src[name] : undefined
    if (!r || typeof r.p50 !== 'number' || typeof r.p99 !== 'number' || !Number.isFinite(r.p50) || !Number.isFinite(r.p99) || r.p50 < 0 || r.p99 < r.p50) return null
    ranges[name] = { p50: r.p50, p99: r.p99 }
  }
  return { v: 1, buckets: safeNum(m.buckets), visitors: safeNum(m.visitors), days: safeNum(m.days), ranges }
}

export interface BehaviorEvaluation {
  /** 점수를 매길 만큼 요청이 있었던 평소(징후가 한 번도 안 잡힌) 방문자 수와, 그중 한 번이라도 의심 점수 이상으로 본 방문자 수 */
  normalScored: number
  normalSuspect: number
  /** 징후가 잡힌 적 있는 방문자 수와, 그중 의심으로 본 수(참고) */
  flaggedScored: number
  flaggedSuspect: number
  /** 평소 방문자를 의심으로 잘못 본 비율(0~1) — 재료가 없으면 null */
  falseRate: number | null
}

/**
 * 배운 모델로 최근 묶음을 다시 채점해 "평소 손님을 얼마나 잘못 의심하는가"를 잰다 — 대응 단계를 올리거나 내리는 근거.
 * 묶음이 아니라 방문자 수로 센다: 접속지 한 곳이 묶음을 쌓아 비율을 끌어올리거나(승급 방해) 묻어 버리지(승급 앞당김) 못하게.
 * 규칙에 안 잡힌 실제 자동화도 '잘못 봄'으로 세는 보수적인 숫자다(올리는 쪽이 아니라 머무는 쪽으로 틀린다).
 */
export function evaluateBehavior(model: BehaviorModel | null, rows: BehaviorRow[]): BehaviorEvaluation {
  const e: BehaviorEvaluation = { normalScored: 0, normalSuspect: 0, flaggedScored: 0, flaggedSuspect: 0, falseRate: null }
  if (!model) return e
  const seen = new Map<string, { flagged: boolean; suspect: boolean; scored: boolean }>()
  for (const r of rows) {
    const v = seen.get(r.visitor) ?? { flagged: false, suspect: false, scored: false }
    if (r.flagged) v.flagged = true
    if (safeNum(r.requests) >= MIN_REQUESTS_TO_SCORE) {
      v.scored = true
      if (!v.suspect && behaviorScore(model, r).score >= SUSPECT_SCORE) v.suspect = true
    }
    seen.set(r.visitor, v)
  }
  for (const v of seen.values()) {
    if (!v.scored) continue
    if (v.flagged) {
      e.flaggedScored++
      if (v.suspect) e.flaggedSuspect++
    } else {
      e.normalScored++
      if (v.suspect) e.normalSuspect++
    }
  }
  e.falseRate = e.normalScored > 0 ? e.normalSuspect / e.normalScored : null
  return e
}
