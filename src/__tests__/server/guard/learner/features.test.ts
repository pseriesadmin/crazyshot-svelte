import { describe, expect, it } from 'vitest'
import { classifyRoute, createVisitCollector } from '$lib/server/guard/learner/features'

const T0 = Date.UTC(2026, 11, 21, 3, 0, 0)
const note = (o: Partial<{ path: string; search: string; userAgent: string; status: number; flagged: boolean }> = {}) => ({ path: '/products', search: '', userAgent: 'UA-1', status: 200, flagged: false, ...o })

function make(opts: Record<string, number> = {}) {
  let t = T0
  const c = createVisitCollector({ hash: (ip) => `h:${ip}`, now: () => t, ...opts })
  return { c, tick: (ms: number) => { t += ms } }
}

describe('방문 요약 수집', () => {
  it('화면 종류를 가른다', () => {
    expect(classifyRoute('/products/abc')).toBe('page')
    expect(classifyRoute('/products/abc/__data.json')).toBe('data')
    expect(classifyRoute('/API/chat/message')).toBe('api')
  })
  it('내보낼 때가 되기 전에는 null, 되면 늘어난 만큼만', () => {
    const { c, tick } = make()
    c.note('1.1.1.1', note())
    expect(c.takeDue()).toBeNull()
    tick(60_000)
    const first = c.takeDue()
    expect(first).toHaveLength(1)
    expect(first?.[0]).toMatchObject({ visitor: 'h:1.1.1.1', bucket: new Date(T0).toISOString(), requests: 1, pages: 1 })
    tick(60_000)
    expect(c.takeDue()).toBeNull() // 그 사이 요청이 없으면 보낼 것이 없다
    c.note('1.1.1.1', note())
    tick(60_000)
    expect(c.takeDue()?.[0].requests).toBe(1) // 누적이 아니라 증가분
  })
  it('간격·이동 순서·오류·기기 변경을 숫자로만 센다', () => {
    const { c, tick } = make()
    c.note('1.1.1.1', note({ path: '/products' }))
    tick(2000)
    c.note('1.1.1.1', note({ path: '/products/__data.json' }))
    tick(4000)
    c.note('1.1.1.1', note({ path: '/api/x', status: 404, userAgent: 'UA-2' }))
    tick(1000)
    c.note('1.1.1.1', note({ path: '/api/y', status: 500, flagged: true }))
    tick(60_000)
    const r = c.takeDue()?.[0]
    expect(r).toMatchObject({ requests: 4, pages: 1, data_reqs: 1, api_reqs: 2, not_found: 1, errors: 1, ua_changes: 2, gap_count: 3, gap_sum_ms: 7000, gap_sq_sum: 4_000_000 + 16_000_000 + 1_000_000, flagged: true })
    expect(r?.transitions).toEqual({ 'page>data': 1, 'data>api': 1, 'api>api': 1 })
    expect(JSON.stringify(r)).not.toMatch(/products|\/api|UA-/) // 주소·기기 정보 원문은 내보내지 않는다
  })
  it('검색 횟수와 서로 다른 검색어 수', () => {
    const { c, tick } = make()
    c.note('1.1.1.1', note({ path: '/products/search', search: '?q=sony' }))
    c.note('1.1.1.1', note({ path: '/products/search', search: '?q=SONY' }))
    c.note('1.1.1.1', note({ path: '/products/search', search: '?q=canon' }))
    c.note('1.1.1.1', note({ path: '/products', search: '?category=camera' }))
    tick(60_000)
    expect(c.takeDue()?.[0]).toMatchObject({ searches: 3, search_variety: 2 })
  })
  it('번호를 차례로 훑으면 센다', () => {
    const { c, tick } = make()
    for (const n of [101, 102, 103, 200, 201]) c.note('1.1.1.1', note({ path: `/crazylog/${n}` }))
    c.note('1.1.1.1', note({ path: '/api/items', search: '?id=202' }))
    tick(60_000)
    expect(c.takeDue()?.[0].seq_hits).toBe(4)
  })
  it('묶음이 넘어가면 줄이 나뉜다', () => {
    const { c, tick } = make()
    c.note('1.1.1.1', note())
    tick(5 * 60_000)
    c.note('1.1.1.1', note())
    c.note('2.2.2.2', note())
    tick(60_000)
    const rows = c.takeDue() ?? []
    expect(rows.map((r) => `${r.visitor}@${r.bucket.slice(14, 16)}`).sort()).toEqual(['h:1.1.1.1@00', 'h:1.1.1.1@05', 'h:2.2.2.2@05'])
    expect(new Set(rows.map((r) => `${r.visitor}|${r.bucket}`)).size).toBe(rows.length) // 같은 (방문자, 묶음)은 한 줄
  })
  it('방문자 수 상한을 넘으면 새 방문자는 세지 않고, 조용한 방문자는 잊는다', () => {
    const { c, tick } = make({ maxVisitors: 2 })
    c.note('1.1.1.1', note())
    c.note('2.2.2.2', note())
    c.note('3.3.3.3', note())
    expect(c._size()).toBe(2)
    tick(60_000)
    expect(c.takeDue()).toHaveLength(2)
    tick(11 * 60_000)
    expect(c.takeDue()).toBeNull()
    expect(c._size()).toBe(0)
  })
  it('한 번에 내보내는 줄 수를 넘는 몫은 다음 차례에 나간다(잃지 않는다)', () => {
    const { c, tick } = make({ maxRowsPerFlush: 2 })
    for (const ip of ['1.1.1.1', '2.2.2.2', '3.3.3.3']) c.note(ip, note())
    tick(60_000)
    expect(c.takeDue()).toHaveLength(2)
    tick(60_000)
    expect(c.takeDue()).toHaveLength(1)
  })
  it('요청 1만 건을 더하는 데 걸리는 시간이 요청당 5ms 목표보다 훨씬 작다', () => {
    const { c } = make()
    const start = performance.now()
    for (let i = 0; i < 10_000; i++) c.note(`9.9.${(i >> 8) & 255}.${i & 255}`, note({ path: `/products/${i}`, search: '?q=abc' }))
    expect((performance.now() - start) / 10_000).toBeLessThan(0.5)
  })
})

describe('방문 요약 수집 — 실시간 행동 판별', () => {
  const r = (p50: number, p99: number) => ({ p50, p99 })
  const MODEL = { v: 1 as const, buckets: 3000, visitors: 400, days: 14, ranges: { requests: r(20, 60), no_page_ratio: r(0.3, 0.5), not_found_ratio: r(0, 0.05), seq_ratio: r(0, 0.05), search_variety: r(1, 6), ua_changes: r(0, 1), steadiness: r(0, 0.4) } }
  const setup = (opts: Parameters<typeof createVisitCollector>[0] | Record<string, never> = {}) => {
    let t = Date.UTC(2026, 11, 21, 3, 0, 0)
    const c = createVisitCollector({ hash: (ip) => `h:${ip}`, now: () => t, ...opts })
    const crawl = (ip: string, n: number): void => { for (let i = 0; i < n; i++) { t += 200; c.note(ip, { path: `/api/products/${100 + i}`, search: '', userAgent: 'x', status: 200, flagged: false }) } }
    return { c, crawl, tick: (ms: number) => { t += ms } }
  }
  it('배운 범위가 없으면 누구도 의심하지 않는다', () => {
    const { c, crawl } = setup()
    crawl('1.1.1.1', 300)
    expect(c.suspect('1.1.1.1')).toBeNull()
  })
  it('자동화 행동은 의심으로 보고, 정한 시간이 지나면 풀린다', () => {
    const { c, crawl, tick } = setup()
    c.setModel(MODEL)
    crawl('1.1.1.1', 200)
    expect(c.suspect('1.1.1.1')?.score).toBeGreaterThanOrEqual(70)
    expect(c.suspect('2.2.2.2')).toBeNull()
    tick(5 * 60_000 + 1)
    expect(c.suspect('1.1.1.1')).toBeNull()
  })
  it('중간에 요약을 내보낸 뒤에도 그 묶음 전체로 채점한다', () => {
    const { c, crawl, tick } = setup()
    c.setModel(MODEL)
    // 내보내기 전 12건 + 뒤 12건 — 어느 한쪽만으로는 채점 최소 건수(20)에 못 미친다. 합쳐야만 의심이 된다
    crawl('1.1.1.1', 12)
    tick(61_000)
    expect(c.takeDue()?.length).toBe(1)
    crawl('1.1.1.1', 13)
    expect(c.suspect('1.1.1.1')).not.toBeNull()
    crawl('2.2.2.2', 13)
    expect(c.suspect('2.2.2.2')).toBeNull()
  })
  it('자리가 없어 세지 못한 방문자 수를 알려 준다', () => {
    const { c, crawl } = setup({ maxVisitors: 2 } as Parameters<typeof createVisitCollector>[0])
    crawl('1.1.1.1', 1); crawl('2.2.2.2', 1); crawl('3.3.3.3', 1); crawl('4.4.4.4', 1)
    expect(c.takeDropped()).toBe(2)
    expect(c.takeDropped()).toBe(0)
  })
})

