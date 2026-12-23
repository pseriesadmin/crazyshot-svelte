import { describe, it, expect, vi, beforeEach } from 'vitest'

const rpc = vi.fn()
// 방문·출고중 예약과 그 주문에 묶인 예약
let visitShipped: number[] = []
let orderItems: { order_id: number; reservation_id: number }[] = []
function table(name: string) {
  const f: [string, unknown][] = []
  const b: Record<string, unknown> = {}
  b.select = () => b
  b.eq = (k: string, v: unknown) => { f.push([k, v]); return b }
  b.in = (k: string, v: unknown) => { f.push([k, v]); return b }
  b.then = (ok: (v: unknown) => unknown) => {
    if (name === 'rental_reservations') return Promise.resolve({ data: visitShipped.map((id) => ({ id })), error: null }).then(ok)
    const [k, v] = f[0] as ['order_id' | 'reservation_id', number[]]
    return Promise.resolve({ data: orderItems.filter((o) => v.includes(o[k])), error: null }).then(ok)
  }
  return b
}
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ rpc, from: (t: string) => table(t) }) }))
vi.mock('$env/static/private', () => ({ SUPABASE_SERVICE_ROLE_KEY: 'test' }))
vi.mock('$env/static/public', () => ({ PUBLIC_SUPABASE_URL: 'http://test.local' }))
vi.mock('$lib/server/rentalDaysLabel', () => ({ attachRentalDaysLabel: vi.fn() }))
vi.mock('$lib/server/requireMenuAccess', () => ({ requireMenuAccessAction: vi.fn() }))
vi.mock('$lib/server/getCmsRoleForAction', () => ({ getCmsRoleForAction: vi.fn() }))
vi.mock('$lib/server/clearIssuedContractHelper', () => ({ clearIssuedContractContent: vi.fn() }))

import { load } from '../../routes/cms/mobile/rentals/+page.server'

type Result = { rentals: Array<{ reservation_id: number }>; selectedId: number | null; totalCount: number; view: string | null; limit: number; hasMore: boolean }
const run = async (query: string): Promise<Result> =>
  (await load({
    parent: async () => ({ cmsRole: 'manager' }),
    url: new URL(`http://test.local/cms/mobile/rentals${query}`),
  } as unknown as Parameters<typeof load>[0])) as unknown as Result

const listRow = { reservation_id: 1, total_count: 1 }
const linked = { reservation_id: 9, total_count: 1 }

describe('모바일 대여목록 — 알림 링크(?selected=)로 연 예약', () => {
  beforeEach(() => {
    rpc.mockReset()
    rpc.mockImplementation(async (_fn: string, args: Record<string, unknown>) =>
      ({ data: args.p_reservation_id ? [linked] : [listRow], error: null }))
  })

  it('목록에 없는 예약(신청대기 포함)은 따로 가져와 맨 위에 붙인다', async () => {
    const r = await run('?selected=9')
    expect(r.rentals.map((x) => x.reservation_id)).toEqual([9, 1])
    expect(r.selectedId).toBe(9)
    expect(r.totalCount).toBe(1)
    const extra = rpc.mock.calls.find(([, a]) => a.p_reservation_id === 9)?.[1]
    expect(extra?.p_include_statuses).toBeUndefined()
  })

  it('이미 목록에 있으면 다시 가져오지 않는다', async () => {
    const r = await run('?selected=1')
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(r.selectedId).toBe(1)
  })

  it('값이 없거나 숫자가 아니면 평소 목록이다', async () => {
    expect((await run('')).selectedId).toBeNull()
    expect((await run('?selected=abc')).selectedId).toBeNull()
    expect(rpc).toHaveBeenCalledTimes(2)
  })
})

describe('모바일 대여목록 — 수령·반납 정렬 버튼(?view=)', () => {
  beforeEach(() => {
    visitShipped = []
    orderItems = []
    rpc.mockReset()
    rpc.mockResolvedValue({ data: [listRow], error: null })
  })

  it.each([
    ['pickup', ['confirmed'], 'pickup_asc'],
    ['return', ['in_use', 'return_requested'], 'delay_return_asc'],
  ])('%s → 해당 상태만, 예정일시 순', async (view, statuses, sort) => {
    const r = await run(`?view=${view}`)
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_include_statuses: statuses, p_sort: sort })
    expect(r.view).toBe(view)
  })

  it('수령 — 출고검수를 마치고 고객을 기다리는 방문 예약도 예정일시 순으로 섞어 보여준다', async () => {
    const row = (id: number, day: string, time: string | null, total: number) => ({ reservation_id: id, rental_start: day, pickup_time: time, total_count: total })
    // 3 = 방문 단건 / 4 = 배송이 대표이고 방문(5)이 섞인 주문 / 6 = 배송만
    visitShipped = [3, 5]
    orderItems = [{ order_id: 9, reservation_id: 4 }, { order_id: 9, reservation_id: 5 }]
    rpc.mockImplementation(async (_f: string, a: Record<string, unknown>) => ({
      data: (a.p_include_statuses as string[])[0] === 'shipped'
        ? [row(3, '2026-12-24', '09:00', 3), row(4, '2026-12-24', '11:00', 3), row(6, '2026-12-24', '12:00', 3)]
        : [row(1, '2026-12-23', '10:00', 2), row(2, '2026-12-25', '10:00', 2)],
      error: null,
    }))
    const r = await run('?view=pickup')
    expect(r.rentals.map((x) => x.reservation_id)).toEqual([1, 3, 4, 2])
    expect(r.totalCount).toBe(4)
  })

  it('반납 보기는 한 번만 조회한다', async () => {
    await run('?view=return')
    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it('버튼을 안 고르면 기존 목록 그대로다(정렬 인자 없음)', async () => {
    const r = await run('?view=abc')
    expect(rpc.mock.calls[0][1]).not.toHaveProperty('p_sort')
    expect(rpc.mock.calls[0][1].p_include_statuses).toHaveLength(7)
    expect(r.view).toBeNull()
  })
})

describe('모바일 대여목록 — 스크롤 추가 불러오기(?count=)', () => {
  beforeEach(() => {
    rpc.mockReset()
    rpc.mockResolvedValue({ data: [{ reservation_id: 1, total_count: 75 }], error: null })
  })

  it.each([
    ['', 30, true],
    ['?count=60', 60, true],
    ['?count=90', 90, false],
    ['?count=abc', 30, true],
    ['?count=5', 30, true],
    ['?count=100000', 600, false],
  ])('%s → %d건 요청, 더 있음 %s', async (query, limit, hasMore) => {
    const r = await run(query)
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_page: 1, p_per_page: limit })
    expect([r.limit, r.hasMore]).toEqual([limit, hasMore])
  })
})

describe('모바일 대여목록 — 조회 실패는 "건 없음"과 구분한다', () => {
  beforeEach(() => { rpc.mockReset() })

  it('목록 조회 오류면 loadError 를 알린다', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'boom' } })
    const r = await run('?count=60') as unknown as { loadError: boolean; rentals: unknown[] }
    expect(r.loadError).toBe(true)
    expect(r.rentals).toEqual([])
  })

  it('정상 조회(0건 포함)는 loadError 가 아니다', async () => {
    rpc.mockResolvedValue({ data: [], error: null })
    expect((await run('') as unknown as { loadError: boolean }).loadError).toBe(false)
  })
})

describe('모바일 대여목록 — 주문 1건 = 카드 1장', () => {
  beforeEach(() => { rpc.mockReset() })

  it('목록과 링크 조회 모두 주문 단위로 묶어 받는다', async () => {
    rpc.mockImplementation(async (_fn: string, args: Record<string, unknown>) =>
      ({ data: args.p_reservation_id ? [linked] : [listRow], error: null }))
    await run('?selected=9')
    expect(rpc.mock.calls.map(([, a]) => a.p_group_by_order)).toEqual([true, true])
  })

  it('링크가 같은 주문의 다른 상품을 가리키면 대표 카드를 펼치고 두 번 넣지 않는다', async () => {
    rpc.mockResolvedValue({ data: [listRow], error: null }) // 형제 id 5 로 조회해도 대표 행 1 이 온다
    const r = await run('?selected=5')
    expect(r.rentals.map((x) => x.reservation_id)).toEqual([1])
    expect(r.selectedId).toBe(1)
  })
})
