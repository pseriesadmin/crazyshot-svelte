import { describe, expect, it } from 'vitest'
import { classifyRoute, createVisitCollector, isAutomatedUa, sumVisitTraffic } from '$lib/server/guard/learner/features'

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
  it('직원으로 표시된 접속지도 자동화 행동은 의심으로 본다(표시가 감시를 끄지 않는다)', () => {
    const { c, crawl } = setup()
    c.setModel(MODEL)
    c.markStaff('1.1.1.1')
    crawl('1.1.1.1', 200)
    expect(c.suspect('1.1.1.1')?.score).toBeGreaterThanOrEqual(70)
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

describe('자동 프로그램 구분', () => {
  const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
  it('검색 로봇·수집 프로그램·자동화 도구·빈 값은 자동 프로그램이다', () => {
    for (const ua of [
      'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      'Mozilla/5.0 (compatible; Yeti/1.1; +https://naver.me/spd)',
      'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
      'Mozilla/5.0 (compatible; Daum/4.1; +http://cs.daum.net/faq/15/4118.html)',
      'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
      'kakaotalk-scrap/1.0; +https://devtalk.kakao.com/t/scrap/33984',
      'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)',
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/120.0.0.0 Safari/537.36',
      'Mozilla/5.0 zgrab/0.x', 'Mozilla/5.0 (compatible; Nmap Scripting Engine; https://nmap.org/book/nse.html)', 'sqlmap/1.8#stable (https://sqlmap.org)', 'Java-http-client/17.0.9', 'GuzzleHttp/7',
      'python-requests/2.31.0', 'curl/8.4.0', 'Go-http-client/1.1', 'Scrapy/2.11', 'axios/1.6.2', '', '   ',
    ]) expect(isAutomatedUa(ua), ua).toBe(true)
  })
  it('사람이 쓰는 브라우저·앱 안 브라우저는 자동 프로그램이 아니다', () => {
    for (const ua of [
      CHROME,
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
      'Mozilla/5.0 (Linux; Android 14; SM-S918N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 KAKAOTALK 11.2.0',
      'Mozilla/5.0 (Linux; Android 14; SM-S918N) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 DaumApps/7.9.1',
      'Mozilla/5.0 (Linux; Android 13; CUBOT NOTE 21) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
      'Mozilla/5.0 (Linux; Android 12; CUBOT_X30) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
      'Mozilla/5.0 (Linux; Android 12; Cubot-P40 Build/SP1A) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 NAVER(inapp; search; 2000; 12.9.4; 15PRO)',
    ]) expect(isAutomatedUa(ua), ua).toBe(false)
  })
  it('자동 프로그램이 한 번이라도 섞인 묶음은 automated 로 내보낸다', () => {
    const { c, tick } = make()
    c.note('1.1.1.1', note({ userAgent: CHROME }))
    c.note('2.2.2.2', note({ userAgent: CHROME }))
    c.note('2.2.2.2', note({ userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1)' }))
    tick(60_000)
    const rows = c.takeDue() ?? []
    expect(rows.find((r) => r.visitor === 'h:1.1.1.1')?.automated).toBe(false)
    expect(rows.find((r) => r.visitor === 'h:2.2.2.2')?.automated).toBe(true)
  })
  it('나눠 내보내도 같은 묶음의 automated 는 이어진다', () => {
    const { c, tick } = make()
    c.note('3.3.3.3', note({ userAgent: 'curl/8.4.0' }))
    tick(60_000)
    expect(c.takeDue()?.[0]?.automated).toBe(true)
    // 그 뒤 사람 브라우저 요청만 온 증가분은 false 로 나간다 — 같은 묶음의 표시는 DB 가 OR 로 이어 준다(#932, securityLearningDb 시험)
    c.note('3.3.3.3', note({ userAgent: CHROME }))
    tick(60_000)
    expect(c.takeDue()?.[0]?.automated).toBe(false)
  })
  it('묶음이 넘어가면 자동 프로그램 표시는 묶음마다 따로 나간다', () => {
    const { c, tick } = make()
    c.note('4.4.4.4', note({ userAgent: 'curl/8.4.0' }))
    tick(300_000) // 다음 묶음으로 넘어가 앞 묶음이 닫힌다
    c.note('4.4.4.4', note({ userAgent: CHROME }))
    tick(60_000)
    const rows = (c.takeDue() ?? []).filter((r) => r.visitor === 'h:4.4.4.4').sort((a, b) => a.bucket.localeCompare(b.bucket))
    expect(rows.map((r) => r.automated)).toEqual([true, false])
  })
})

describe('전체 트래픽 합계', () => {
  const row = (o: Record<string, unknown>) => ({ visitor_hash: 'a', requests: 0, pages: 0, data_reqs: 0, api_reqs: 0, flagged: false, automated: false, ...o })
  const opts = { pageSize: 1000, maxPages: 10 }
  it('자동 프로그램 묶음과 징후 묶음은 사람 합계에서 빠진다', async () => {
    const t = await sumVisitTraffic(async () => [
      row({ visitor_hash: 'a', requests: 10, pages: 4, data_reqs: 1, api_reqs: 5 }),
      row({ visitor_hash: 'b', requests: 7, pages: 7, automated: true }),
      row({ visitor_hash: 'c', requests: 3, pages: 1, api_reqs: 2, flagged: true }),
    ], opts)
    expect(t).toMatchObject({ requests: 20, pages: 12, data: 1, api: 7, visitors: 3, capped: false })
    expect(t?.human).toEqual({ requests: 10, pages: 4, data: 1, api: 5, visitors: 1 })
  })
  it('한 번이라도 잡힌 접속지는 방문자 수에서 빠지고, 깨끗한 묶음의 요청 수는 남는다', async () => {
    const t = await sumVisitTraffic(async () => [row({ visitor_hash: 'a', requests: 5 }), row({ visitor_hash: 'a', requests: 2, automated: true }), row({ visitor_hash: 'b', requests: 1 })], opts)
    expect(t?.human).toMatchObject({ requests: 6, visitors: 1 })
  })
  it('표시 칸을 못 읽으면 칸 없이 한 번만 다시 읽고 사람 합계는 비운다', async () => {
    const calls: Array<[string, number]> = []
    const t = await sumVisitTraffic(async (cols, page) => {
      calls.push([cols, page])
      return cols === 'base' ? [row({ requests: 4 })] : null
    }, opts)
    expect(calls).toEqual([['staff', 0], ['automated', 0], ['base', 0]])
    expect(t).toMatchObject({ requests: 4, visitors: 1, human: null, automatedPart: null, customers: null })
  })
  it('다시 읽어도 못 읽거나 읽다가 던지면 null', async () => {
    let n = 0
    expect(await sumVisitTraffic(async () => { n++; return null }, opts)).toBeNull()
    expect(n).toBe(3)
    expect(await sumVisitTraffic(async () => { throw new Error('x') }, opts)).toBeNull()
  })
  it('쪽을 이어 읽고, 상한에 닿으면 capped', async () => {
    const pages: number[] = []
    const t = await sumVisitTraffic(async (_w, page) => { pages.push(page); return [row({ visitor_hash: `v${page}`, requests: 1 }), row({ visitor_hash: `w${page}`, requests: 1 })] }, { pageSize: 2, maxPages: 3 })
    expect(pages).toEqual([0, 1, 2])
    expect(t).toMatchObject({ requests: 6, visitors: 6, capped: true })
    const short = await sumVisitTraffic(async (_w, page) => (page === 0 ? [row({ requests: 1 }), row({ requests: 1 })] : [row({ requests: 1 })]), { pageSize: 2, maxPages: 3 })
    expect(short).toMatchObject({ requests: 3, capped: false })
  })
  it('둘째 쪽에서 못 읽으면 다시 읽지 않고 null', async () => {
    const calls: Array<[string, number]> = []
    const t = await sumVisitTraffic(async (w, page) => { calls.push([w, page]); return page === 0 ? [row({ requests: 1 }), row({ requests: 1 })] : null }, { pageSize: 2, maxPages: 3 })
    expect(t).toBeNull()
    expect(calls).toEqual([['staff', 0], ['staff', 1]])
  })
})

describe('직원 접속 표시', () => {
  it('직원으로 표시한 접속지의 묶음에는 표시가 붙고, 요청은 그대로 센다', () => {
    const { c, tick } = make()
    c.note('1.1.1.1', note())
    c.markStaff('1.1.1.1')
    c.note('1.1.1.1', note({ path: '/api/chat/sessions' }))
    c.note('2.2.2.2', note())
    tick(60_000)
    const rows = c.takeDue() ?? []
    expect(rows.find((r) => r.visitor === 'h:1.1.1.1')).toMatchObject({ requests: 2, pages: 1, api_reqs: 1, staff: true })
    expect(rows.find((r) => r.visitor === 'h:2.2.2.2')).toMatchObject({ requests: 1, staff: false })
  })
  it('요청이 한 건도 없어도 직원 표시는 나간다', () => {
    const { c, tick } = make()
    c.markStaff('5.5.5.5')
    tick(60_000)
    expect(c.takeDue()).toEqual([expect.objectContaining({ visitor: 'h:5.5.5.5', requests: 0, staff: true })])
    tick(60_000)
    expect(c.takeDue()).toBeNull() // 그 뒤 움직임이 없으면 더 내보내지 않는다
  })
  it('다음 묶음에서도 표시가 이어지고, 12시간이 지나면 표시가 사라진다', () => {
    const { c, tick } = make()
    c.markStaff('6.6.6.6')
    tick(300_000)
    c.note('6.6.6.6', note())
    tick(60_000)
    const later = (c.takeDue() ?? []).filter((r) => r.visitor === 'h:6.6.6.6').sort((a, b) => a.bucket.localeCompare(b.bucket))
    expect(later.map((r) => [r.requests, r.staff])).toEqual([[0, true], [1, true]])
    tick(12 * 3600_000)
    c.note('6.6.6.6', note())
    tick(60_000)
    expect(c.takeDue()).toEqual([expect.objectContaining({ visitor: 'h:6.6.6.6', requests: 1, staff: false })])
  })
  it('직원 표시를 사이사이에 해도 같은 요청의 줄은 staff 칸만 다르고 나머지 숫자가 같다', () => {
    const run = (mark: boolean) => {
      const { c, tick } = make()
      if (mark) c.markStaff('9.9.9.9')
      tick(2_000)
      c.note('9.9.9.9', note({ path: '/api/chat/sessions' }))
      tick(20_000)
      if (mark) c.markStaff('9.9.9.9')
      tick(1_000)
      c.note('9.9.9.9', note({ path: '/api/chat/sessions' }))
      tick(60_000)
      return c.takeDue() ?? []
    }
    const marked = run(true)
    const plain = run(false)
    expect(marked).toHaveLength(1)
    expect(marked[0]).toMatchObject({ gap_count: 1, gap_sum_ms: 21_000, ua_changes: 0, staff: true })
    expect(marked.map(({ staff: _s, ...rest }) => rest)).toEqual(plain.map(({ staff: _s, ...rest }) => rest))
  })
  it('직원 표시가 없는 접속지의 줄은 staff 가 false 다', () => {
    const { c, tick } = make()
    c.note('7.7.7.7', note())
    tick(60_000)
    expect(c.takeDue()?.[0]?.staff).toBe(false)
  })
})

describe('실제 고객 수', () => {
  const row = (o: Record<string, unknown>) => ({ visitor_hash: 'a', requests: 0, pages: 0, data_reqs: 0, api_reqs: 0, flagged: false, automated: false, staff: false, ...o })
  const opts = { pageSize: 1000, maxPages: 10 }
  it('화면을 열고 그 화면이 동작한 접속지만 고객으로 센다', async () => {
    const t = await sumVisitTraffic(async () => [
      row({ visitor_hash: 'cust', requests: 3, pages: 1, api_reqs: 2 }),
      row({ visitor_hash: 'nav', requests: 2, pages: 1, data_reqs: 1 }),
      row({ visitor_hash: 'pageonly', requests: 5, pages: 5 }),
      row({ visitor_hash: 'apionly', requests: 9, api_reqs: 9 }),
    ], opts)
    expect(t?.customers).toBe(2)
  })
  it('여러 묶음에 나뉜 화면 열람과 기능 호출은 접속지 단위로 합쳐서 본다', async () => {
    const t = await sumVisitTraffic(async () => [row({ visitor_hash: 'a', requests: 1, pages: 1 }), row({ visitor_hash: 'a', requests: 1, api_reqs: 1 })], opts)
    expect(t?.customers).toBe(1)
  })
  it('자동 프로그램·징후가 한 번이라도 잡힌 접속지는 고객이 아니다', async () => {
    const t = await sumVisitTraffic(async () => [
      row({ visitor_hash: 'a', requests: 3, pages: 1, api_reqs: 2 }),
      row({ visitor_hash: 'a', requests: 1, pages: 1, automated: true }),
      row({ visitor_hash: 'b', requests: 3, pages: 1, api_reqs: 2 }),
      row({ visitor_hash: 'b', requests: 1, flagged: true }),
    ], opts)
    expect(t?.customers).toBe(0)
    expect(t?.automatedPart).toMatchObject({ requests: 2, visitors: 2 })
  })
  it('직원 표시가 한 묶음에라도 있으면 그 접속지의 모든 요청이 사람 합계·고객에서 빠진다', async () => {
    const t = await sumVisitTraffic(async () => [
      row({ visitor_hash: 'staff', requests: 40, pages: 2, api_reqs: 38 }),
      row({ visitor_hash: 'staff', requests: 0, staff: true }),
      row({ visitor_hash: 'cust', requests: 4, pages: 2, api_reqs: 2 }),
    ], opts)
    expect(t).toMatchObject({ requests: 44, visitors: 2, customers: 1 })
    expect(t?.human).toEqual({ requests: 4, pages: 2, data: 0, api: 2, visitors: 1 })
    expect(t?.staff).toMatchObject({ requests: 40, visitors: 1 })
  })
  it('직원 칸만 못 읽으면 자동 프로그램 구분과 고객 수는 그대로 내고 직원 합계만 비운다', async () => {
    const t = await sumVisitTraffic(async (cols) => (cols === 'staff' ? null : [row({ visitor_hash: 'a', requests: 3, pages: 1, api_reqs: 2 }), row({ visitor_hash: 'b', requests: 2, pages: 2, automated: true })]), opts)
    expect(t).toMatchObject({ requests: 5, customers: 1, staff: null })
    expect(t?.human).toMatchObject({ requests: 3, visitors: 1 })
    expect(t?.automatedPart).toMatchObject({ requests: 2 })
  })
})
