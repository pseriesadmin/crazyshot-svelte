/**
 * TDD: productSearchIndexPaging.test.ts — 상품 검색 색인은 상품을 끝까지 읽는다 (2026-12-23)
 *
 * 배경: 색인을 만들 때 상품을 한 번에 읽어, 한 번에 읽히는 양(1,000줄)을 넘는 상품이 색인에서 조용히 빠졌다.
 *       빠진 상품은 "브랜드 + 다른 단어"처럼 보조 검색으로 넘어가는 검색에서 나오지 않았다(Stage 실측: 노출 상품 8,010개).
 * 확인: ① 1,000줄씩 순서를 고정해 끝까지 읽는다 ② 마지막 쪽의 상품도 검색된다 ③ 읽다가 실패하면 일부만 담지 않고 빈 색인
 *       ④ 고객용·관리자용 모두 같은 방식 ⑤ 쪽 수 상한에서 멈춘다
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

type RangeCall = { from: number; to: number; ordered: string[]; optionOnlyFilter: boolean; filters: string[] }
const rangeCalls: RangeCall[] = []
let total = 0
let failAtPage: number | null = null
/** 읽는 도중 앞쪽에 상품이 끼어든 상황 — 다음 쪽 첫 줄에 앞 쪽 마지막 상품이 한 번 더 온다 */
let shiftOnPage: number | null = null

const row = (i: number): Record<string, unknown> => ({ id: `p${String(i).padStart(6, '0')}`, name: i === total - 1 ? 'Lastone Zebracam' : `Item ${i}`, brand: 'B', category: 'camera', slug: `s${i}` })

function productsChain(): unknown {
  const ordered: string[] = []
  let optionOnlyFilter = false
  const filters: string[] = []
  let range: { from: number; to: number } | null = null
  const handler: ProxyHandler<object> = {
    get(_t, prop) {
      if (prop === 'then') {
        return (resolve: (v: unknown) => void) => {
          // range 없이 기다리면 실제 서버처럼 앞 1,000줄만 준다
          const from = range?.from ?? 0
          const to = range?.to ?? 999
          rangeCalls.push({ from, to, ordered: [...ordered], optionOnlyFilter, filters: [...filters] })
          if (failAtPage !== null && from / 1000 === failAtPage) return resolve({ data: null, error: { message: 'boom' } })
          const rows: Record<string, unknown>[] = []
          const shift = shiftOnPage !== null && from / 1000 >= shiftOnPage ? 1 : 0
          for (let i = from - shift; i <= Math.min(to, from + 999) - shift && i < total; i++) rows.push(row(i))
          resolve({ data: rows, error: null })
        }
      }
      if (prop === 'order') return (col: string) => { ordered.push(col); return proxy }
      if (prop === 'range') return (from: number, to: number) => { range = { from, to }; return proxy }
      if (prop === 'eq') return (col: string, v: unknown) => { filters.push(`eq:${col}:${String(v)}`); if (col === 'option_only' && v === false) optionOnlyFilter = true; return proxy }
      if (prop === 'is') return (col: string, v: unknown) => { filters.push(`is:${col}:${String(v)}`); return proxy }
      return () => proxy
    },
  }
  const proxy: unknown = new Proxy({}, handler)
  return proxy
}
function emptyChain(): unknown {
  const proxy: unknown = new Proxy({}, { get: (_t, prop) => (prop === 'then' ? (resolve: (v: unknown) => void) => resolve({ data: [], error: null }) : () => proxy) })
  return proxy
}

vi.mock('$lib/services/supabase', () => ({
  supabase: { from: (table: string) => (table === 'products' ? productsChain() : emptyChain()), rpc: () => emptyChain() },
}))
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: () => emptyChain(), rpc: () => emptyChain() }) }))
vi.mock('$env/static/public', () => ({ PUBLIC_SUPABASE_URL: 'http://localhost', PUBLIC_SUPABASE_ANON_KEY: 'k' }))
vi.mock('$env/static/private', () => ({ SUPABASE_SERVICE_ROLE_KEY: 'k' }))
vi.mock('$lib/server/searchEngine/adapters/nlsearchParams', async () => {
  const schema = await import('$lib/server/searchEngine/adapters/nlsearchParamsSchema')
  return { loadNlsearchParams: async () => schema.DEFAULT_NLSEARCH_PARAMS }
})

import { getLastIndexBuildStats, getProductSearchIndex, getProductSearchIndexForCms, invalidateProductSearchCache } from '$lib/server/searchEngine/adapters/productSearchIndex'

describe('상품 검색 색인 — 상품을 끝까지 읽는다', () => {
  beforeEach(() => {
    invalidateProductSearchCache()
    rangeCalls.length = 0
    total = 0
    failAtPage = null
    shiftOnPage = null
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })

  it('1,000개를 넘어도 전부 담고, 마지막 쪽의 상품이 검색된다', async () => {
    total = 2005
    const index = await getProductSearchIndex()
    expect(index.docs.length).toBe(2005)
    expect(rangeCalls.map((c) => [c.from, c.to])).toEqual([[0, 999], [1000, 1999], [2000, 2999]])
    expect(index.search('zebracam', { limit: 5 }).map((r) => r.document.id)).toContain('p002004')
    expect(getLastIndexBuildStats()).toMatchObject({ indexedProducts: 2005, status: 'ok' })
  })

  it('쪽마다 같은 순서로 읽는다(순서가 없으면 쪽 사이에서 상품이 빠지거나 겹친다)', async () => {
    total = 1500
    await getProductSearchIndex()
    expect(rangeCalls.length).toBe(2)
    for (const c of rangeCalls) expect(c.ordered).toEqual(['id'])
  })

  it('딱 1,000개면 한 번 더 읽어 끝을 확인하고, 1,000개 미만이면 한 번만 읽는다', async () => {
    total = 1000
    expect((await getProductSearchIndex()).docs.length).toBe(1000)
    expect(rangeCalls.length).toBe(2)
    invalidateProductSearchCache()
    rangeCalls.length = 0
    total = 7
    expect((await getProductSearchIndex()).docs.length).toBe(7)
    expect(rangeCalls.length).toBe(1)
  })

  it('읽다가 실패하면 일부만 담지 않고 빈 색인(기존 실패 처리와 같다)', async () => {
    total = 2500
    failAtPage = 1
    const index = await getProductSearchIndex()
    expect(index.docs.length).toBe(0)
    expect(getLastIndexBuildStats()).toMatchObject({ indexedProducts: 0, status: 'error' })
  })

  it('관리자용 색인도 끝까지 읽고, 고객용만 옵션 전용 상품을 뺀다', async () => {
    total = 1200
    expect((await getProductSearchIndexForCms()).docs.length).toBe(1200)
    expect(rangeCalls.every((c) => !c.optionOnlyFilter)).toBe(true)
    rangeCalls.length = 0
    expect((await getProductSearchIndex()).docs.length).toBe(1200)
    expect(rangeCalls.every((c) => c.optionOnlyFilter)).toBe(true)
  })

  it('쪽 수 상한(50쪽 = 5만 개)에서 멈추고, 넘쳤다는 기록을 남긴다', async () => {
    total = 60_000
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const index = await getProductSearchIndex()
    expect(rangeCalls.length).toBe(50)
    expect(index.docs.length).toBe(50_000)
    expect(errSpy.mock.calls.some((c) => String(c[0]).includes('상한'))).toBe(true)
  })

  it('읽는 도중 상품이 끼어들어 같은 상품이 두 번 와도 한 번만 담는다(색인 만들기가 실패하지 않는다)', async () => {
    total = 1500
    shiftOnPage = 1
    const index = await getProductSearchIndex()
    expect(getLastIndexBuildStats()).toMatchObject({ status: 'ok' })
    const ids = index.docs.map((d) => d.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toContain('p000999')
    expect(index.docs.length).toBe(1500) // 첫 쪽 0~999, 둘째 쪽 999(중복)~1499
  })

  it('노출 중인 대표상품만 읽는다 — 재고 단위·미노출·삭제 상품은 색인에 넣지 않는다', async () => {
    total = 3
    await getProductSearchIndex()
    expect(rangeCalls[0].filters).toEqual(expect.arrayContaining(['is:parent_product_id:null', 'eq:is_active:true', 'is:deleted_at:null', 'eq:option_only:false']))
  })
})
