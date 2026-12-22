import { describe, expect, it } from 'vitest'
import { MIN_REQUESTS_TO_SCORE, SUSPECT_SCORE, VOLUME_ONLY_CAP, behaviorFeatures, behaviorScore, evaluateBehavior, parseBehaviorModel, trainBehaviorModel, type BehaviorCounters, type BehaviorModel, type BehaviorRow } from '$lib/server/guard/learner/behavior'

const counters = (o: Partial<BehaviorCounters> = {}): BehaviorCounters => ({ requests: 30, pages: 10, data_reqs: 15, api_reqs: 5, not_found: 0, searches: 1, search_variety: 1, seq_hits: 0, ua_changes: 0, gap_count: 29, gap_sum_ms: 29 * 8000, gap_sq_sum: 29 * 8000 * 8000 * 2, ...o })
const visitor = (i: number): string => i.toString(16).padStart(32, '0')
/** 평범한 손님 묶음 — 요청 수만 조금씩 다르다 */
const normalRows = (n: number, days = 8): BehaviorRow[] => Array.from({ length: n }, (_, i) => ({
  ...counters({ requests: 5 + (i % 40), pages: 2 + (i % 10), data_reqs: 2 + (i % 20), api_reqs: i % 8 }),
  visitor: visitor(i % 400), bucket: `2026-12-${String(10 + (i % days)).padStart(2, '0')}T0${i % 10}:00:00.000Z`,
}))
const MODEL: BehaviorModel = { v: 1, buckets: 3000, visitors: 400, days: 14, ranges: {
  requests: { p50: 20, p99: 60 }, no_page_ratio: { p50: 0.3, p99: 0.5 }, not_found_ratio: { p50: 0, p99: 0.05 }, seq_ratio: { p50: 0, p99: 0.05 },
  search_variety: { p50: 1, p99: 6 }, ua_changes: { p50: 0, p99: 1 }, steadiness: { p50: 0, p99: 0.4 },
} }
const BOT = counters({ requests: 600, pages: 0, data_reqs: 0, api_reqs: 600, seq_hits: 500, gap_count: 599, gap_sum_ms: 599 * 500, gap_sq_sum: 599 * 500 * 500 })

describe('행동 판별 — 특징', () => {
  it('화면 없이 기능만 부르면 비율이 높고, 간격이 일정하면 기계에 가깝다', () => {
    const f = behaviorFeatures(BOT)
    expect(f.no_page_ratio).toBe(1)
    expect(f.seq_ratio).toBeCloseTo(0.833, 2)
    expect(f.steadiness).toBe(1)
    expect(behaviorFeatures(counters()).steadiness).toBe(0)
  })
  it('음수·숫자가 아닌 값은 0으로 본다', () => {
    const f = behaviorFeatures(counters({ requests: Number.NaN, not_found: -5, gap_count: Number.POSITIVE_INFINITY }))
    expect(Object.values(f).every((v) => Number.isFinite(v) && v >= 0)).toBe(true)
  })
})

describe('행동 판별 — 점수', () => {
  it('평소 범위 안의 방문은 0점, 이유도 없다', () => {
    expect(behaviorScore(MODEL, counters())).toEqual({ score: 0, reasons: [] })
  })
  it('배운 범위가 없거나 요청이 적으면 채점하지 않는다', () => {
    expect(behaviorScore(null, BOT).score).toBe(0)
    expect(behaviorScore(MODEL, { ...BOT, requests: MIN_REQUESTS_TO_SCORE - 1 }).score).toBe(0)
  })
  it('자동화 행동은 의심 점수 이상이고, 쉬운 문장 이유를 최대 3개 붙인다', () => {
    const v = behaviorScore(MODEL, BOT)
    expect(v.score).toBeGreaterThanOrEqual(SUSPECT_SCORE)
    expect(v.reasons.length).toBeGreaterThan(0)
    expect(v.reasons.length).toBeLessThanOrEqual(3)
    expect(v.reasons.join(' ')).not.toMatch(/[a-z_]{4,}/)
  })
  it('요청만 많은 방문(특징 하나)은 의심 점수에 닿지 않는다 — 열심히 둘러보는 손님을 의심하지 않는다', () => {
    const v = behaviorScore(MODEL, counters({ requests: 400, pages: 150, data_reqs: 200, api_reqs: 50 }))
    expect(v.score).toBeGreaterThan(0)
    expect(v.score).toBeLessThan(SUSPECT_SCORE)
  })
  it('꼭대기를 살짝 넘은 정도로는 점수를 주지 않는다', () => {
    expect(behaviorScore(MODEL, counters({ requests: 65, pages: 30, data_reqs: 30, api_reqs: 5 })).score).toBe(0)
  })
  it('요청 많음·기기 정보 바뀜·검색어 많음만으로는 의심에 닿지 않는다 — 여러 손님이 한 접속지를 함께 쓰는 경우', () => {
    // 사무실·학교·통신사 공용 주소: 5분에 200건, 기기 정보 8회 교대, 화면 60건, 불규칙 간격
    const shared = counters({ requests: 200, pages: 60, data_reqs: 100, api_reqs: 40, ua_changes: 8, search_variety: 20, searches: 20, gap_count: 199, gap_sum_ms: 199 * 1500, gap_sq_sum: 199 * 1500 * 1500 * 4 })
    const r = behaviorScore(MODEL, shared)
    expect(r.score).toBeLessThanOrEqual(VOLUME_ONLY_CAP)
    expect(r.score).toBeLessThan(SUSPECT_SCORE)
    // 같은 양이라도 행동 징후(번호 순서 조회)가 함께 있으면 의심이 된다
    expect(behaviorScore(MODEL, { ...shared, seq_hits: 150 }).score).toBeGreaterThanOrEqual(SUSPECT_SCORE)
  })
  it('공용 접속지에 약한 행동 징후가 조금 섞여도 의심에 닿지 않는다 — 양으로 얻은 점수는 상한 안에 머문다', () => {
    // 5분에 400건·기기 정보 40회 교대·검색 30종(여러 손님) + 고장 난 앱 한 대가 낸 없는 주소 10% 또는 번호 차례 조회 10%
    const shared = counters({ requests: 400, pages: 120, data_reqs: 200, api_reqs: 80, ua_changes: 40, search_variety: 30, searches: 30, gap_count: 399, gap_sum_ms: 399 * 750, gap_sq_sum: 399 * 750 * 750 * 4 })
    expect(behaviorScore(MODEL, shared).score).toBe(VOLUME_ONLY_CAP)
    for (const mixed of [{ ...shared, not_found: 40 }, { ...shared, seq_hits: 40 }, { ...shared, not_found: 40, seq_hits: 40 }]) {
      const r = behaviorScore(MODEL, mixed)
      expect(r.score).toBeGreaterThanOrEqual(VOLUME_ONLY_CAP)
      expect(r.score).toBeLessThan(SUSPECT_SCORE)
    }
    // 행동 징후가 뚜렷하면(번호 차례 조회 30%) 같은 접속지도 의심이 된다
    expect(behaviorScore(MODEL, { ...shared, seq_hits: 120 }).score).toBeGreaterThanOrEqual(SUSPECT_SCORE)
  })
  it('양이 평소 범위 안이면 행동 징후의 점수는 그대로다 — 상한이 행동 점수를 깎지 않는다', () => {
    const quiet = counters({ requests: 40, pages: 0, data_reqs: 0, api_reqs: 40, seq_hits: 36, gap_count: 39, gap_sum_ms: 39 * 500, gap_sq_sum: 39 * 500 * 500 })
    expect(behaviorScore(MODEL, quiet).score).toBeGreaterThanOrEqual(SUSPECT_SCORE)
  })
})

describe('행동 판별 — 학습', () => {
  const opts = { minBuckets: 500, minVisitors: 100, minDays: 7 }
  it('자료가 모자라면 배우지 않는다(묶음·방문자·날짜)', () => {
    expect(trainBehaviorModel(normalRows(100), null, opts)).toMatchObject({ status: 'skipped', reason: 'too_few_buckets', model: null })
    expect(trainBehaviorModel(normalRows(1000).map((r, i) => ({ ...r, visitor: visitor(i % 50) })), null, opts)).toMatchObject({ status: 'skipped' })
    expect(trainBehaviorModel(normalRows(1000, 3), null, opts)).toMatchObject({ status: 'skipped', reason: 'too_few_days' })
  })
  it('충분하면 가운데·꼭대기를 배운다', () => {
    const r = trainBehaviorModel(normalRows(2000), null, opts)
    expect(r.status).toBe('trained')
    expect(r.model?.ranges.requests.p99).toBeGreaterThan(r.model?.ranges.requests.p50 ?? 0)
    expect(r.model).toMatchObject({ v: 1, days: 8 })
  })
  it('징후가 잡힌 묶음·형식이 틀린 줄은 평소 행동으로 배우지 않는다', () => {
    const dirty: BehaviorRow[] = Array.from({ length: 500 }, (_, i) => ({ ...BOT, flagged: true, visitor: visitor(1000 + i), bucket: '2026-12-12T00:00:00.000Z' }))
    const bad: BehaviorRow[] = [{ ...BOT, visitor: 'not-a-hash', bucket: '2026-12-12T00:00:00.000Z' }, { ...BOT, visitor: visitor(1), bucket: 'x' }]
    const clean = trainBehaviorModel(normalRows(2000), null, opts)
    const mixed = trainBehaviorModel([...normalRows(2000), ...dirty, ...bad], null, opts)
    expect(mixed.model?.ranges).toEqual(clean.model?.ranges)
  })
  it('한 방문자가 묶음을 쏟아부어도 정해진 수만 반영된다', () => {
    const flood: BehaviorRow[] = Array.from({ length: 5000 }, (_, i) => ({ ...BOT, visitor: visitor(9999), bucket: `2026-12-1${i % 8}T00:00:00.000Z` }))
    const r = trainBehaviorModel([...normalRows(2000), ...flood], null, opts)
    expect(r.stats.buckets).toBeLessThanOrEqual(2000 + 14)
    expect(r.model?.ranges.requests.p99).toBeLessThan(600)
  })
  it('직전 범위로 이미 의심인 묶음은 배우지 않고, 꼭대기는 하루에 정해진 폭만 움직인다', () => {
    const base = trainBehaviorModel(normalRows(2000), null, opts).model
    const shifted = normalRows(2000).map((r) => ({ ...r, requests: r.requests * 4, pages: r.pages * 4, data_reqs: r.data_reqs * 4, api_reqs: r.api_reqs * 4 }))
    const bots: BehaviorRow[] = Array.from({ length: 300 }, (_, i) => ({ ...BOT, visitor: visitor(5000 + i), bucket: '2026-12-12T00:00:00.000Z' }))
    const r = trainBehaviorModel([...shifted, ...bots], base, opts)
    expect(r.stats.excluded).toBeGreaterThanOrEqual(300)
    expect(r.stats.clamped).toBeGreaterThan(0)
    expect(r.model?.ranges.requests.p99).toBeLessThanOrEqual((base?.ranges.requests.p99 ?? 0) * 1.25 + 0.001)
  })
})

describe('행동 판별 — 저장된 값 읽기·다시 채점', () => {
  it('모양이 틀리면 없는 것으로 본다', () => {
    expect(parseBehaviorModel(JSON.parse(JSON.stringify(MODEL)))).toEqual(MODEL)
    expect(parseBehaviorModel(null)).toBeNull()
    expect(parseBehaviorModel({ ...MODEL, v: 2 })).toBeNull()
    expect(parseBehaviorModel({ ...MODEL, ranges: { ...MODEL.ranges, requests: { p50: 9, p99: 1 } } })).toBeNull()
    expect(parseBehaviorModel({ ...MODEL, ranges: { requests: MODEL.ranges.requests } })).toBeNull()
  })
  it('평소 방문자를 잘못 의심한 비율을 잰다 — 요청이 적은 묶음은 세지 않는다', () => {
    const rows: BehaviorRow[] = [
      ...Array.from({ length: 99 }, (_, i) => ({ ...counters(), visitor: visitor(i), bucket: '2026-12-12T00:00:00.000Z' })),
      { ...BOT, visitor: visitor(500), bucket: '2026-12-12T00:00:00.000Z' },
      { ...BOT, flagged: true, visitor: visitor(501), bucket: '2026-12-12T00:00:00.000Z' },
      { ...counters({ requests: 3 }), visitor: visitor(502), bucket: '2026-12-12T00:00:00.000Z' },
    ]
    expect(evaluateBehavior(MODEL, rows)).toEqual({ normalScored: 100, normalSuspect: 1, flaggedScored: 1, flaggedSuspect: 1, falseRate: 0.01 })
    expect(evaluateBehavior(null, rows).falseRate).toBeNull()
  })
  it('묶음이 아니라 방문자 수로 센다 — 한 곳이 묶음을 쌓아 비율을 올리거나 묻지 못한다', () => {
    const base: BehaviorRow[] = Array.from({ length: 100 }, (_, i) => ({ ...counters(), visitor: visitor(i), bucket: '2026-12-12T00:00:00.000Z' }))
    const bucket = (k: number): string => `2026-12-12T${String(Math.floor(k / 12) % 24).padStart(2, '0')}:${String((k % 12) * 5).padStart(2, '0')}:00.000Z`
    // 한 곳이 자동화 묶음 200개를 쌓아도 잘못 본 방문자는 1곳
    const noisy = Array.from({ length: 200 }, (_, k) => ({ ...BOT, visitor: visitor(900), bucket: bucket(k) }))
    expect(evaluateBehavior(MODEL, [...base, ...noisy])).toMatchObject({ normalScored: 101, normalSuspect: 1 })
    // 한 곳이 무해한 묶음 5000개를 쌓아도 분모는 1곳만 는다
    const padding = Array.from({ length: 5000 }, (_, k) => ({ ...counters(), visitor: visitor(901), bucket: bucket(k) }))
    expect(evaluateBehavior(MODEL, [...base, ...padding]).normalScored).toBe(101)
    // 한 번이라도 징후가 잡힌 방문자는 평소 손님으로 세지 않는다
    const mixed = [{ ...BOT, visitor: visitor(902), bucket: bucket(1) }, { ...counters(), flagged: true, visitor: visitor(902), bucket: bucket(2) }]
    expect(evaluateBehavior(MODEL, [...base, ...mixed])).toMatchObject({ normalScored: 100, normalSuspect: 0, flaggedScored: 1, flaggedSuspect: 1 })
  })
})
