/**
 * /cms/rentals — 출고검수 등록확인 뒤 옮겨간 목록에 그 예약이 반드시 있어야 한다(없으면 열어 둔 패널이 닫힌다, 2026-12-23)
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('$lib/server/rentalDaysLabel', () => ({ attachRentalDaysLabel: async () => undefined }))
vi.mock('$lib/server/push', () => ({ sendReservationLifecyclePush: vi.fn() }))

const h = vi.hoisted(() => ({ row: {} as Record<string, unknown>, matches: true, calls: [] as Record<string, unknown>[] }))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      const b: Record<string, unknown> = {}
      for (const k of ['select', 'eq', 'not', 'is', 'order', 'limit', 'in', 'neq', 'gt', 'gte', 'lte', 'or']) b[k] = () => b
      b.maybeSingle = async () => ({ data: null, error: null })
      b.then = (ok: (v: unknown) => void) => ok({ data: [], error: null })
      return b
    },
    rpc: async (_fn: string, args: Record<string, unknown>) => {
      h.calls.push(args)
      if (args.p_reservation_id != null) return { data: h.matches ? [{ ...h.row, total_count: 1 }] : [], error: null }
      return { data: [{ reservation_id: 1, status: 'in_use', total_count: 45 }], error: null }
    },
  }),
}))

async function load(query: string): Promise<{ rentals: { reservation_id: number }[]; totalCount: number }> {
  const mod = await import('../../routes/cms/rentals/+page.server')
  return await (mod.load as unknown as (a: unknown) => Promise<{ rentals: { reservation_id: number }[]; totalCount: number }>)({
    parent: async () => ({ cmsRole: 'manager', session: { user: { id: 'a' } } }),
    url: new URL(`http://x/cms/rentals?${query}`),
  })
}

beforeEach(() => { h.row = { reservation_id: 77, status: 'in_use', own_status: 'in_use' }; h.matches = true; h.calls.length = 0 })

describe('출고 직후 목록', () => {
  it('일부 상품만 출고된 주문은 주문 상태(계약완료) 칩으로 보낸다', async () => {
    h.row = { reservation_id: 77, status: 'confirmed', own_status: 'shipped' }
    await expect(load('selected=77')).rejects.toMatchObject({ location: '/cms/rentals?status=confirmed&selected=77' })
  })
  it('전부 출고된 배송 주문은 출고중 칩으로 보낸다', async () => {
    h.row = { reservation_id: 77, status: 'shipped', own_status: 'shipped' }
    await expect(load('selected=77')).rejects.toMatchObject({ location: '/cms/rentals?status=shipped&selected=77' })
  })
  it('1페이지에 없는 예약은 같은 조건으로 가져와 맨 위에 붙이고 총 건수는 그대로 둔다', async () => {
    const r = await load('status=in_use&selected=77')
    expect(r.rentals.map((x) => x.reservation_id)).toEqual([77, 1])
    expect(r.totalCount).toBe(45)
    expect(h.calls).toContainEqual(expect.objectContaining({ p_status: 'in_use', p_inspection_scope: 'in_use_pending', p_reservation_id: 77 }))
  })
  it('그 칩에 속하지 않는 예약·2페이지에서는 붙이지 않는다', async () => {
    h.matches = false
    expect((await load('status=in_use&selected=77')).rentals).toHaveLength(1)
    h.matches = true
    expect((await load('status=in_use&selected=77&page=2')).rentals).toHaveLength(1)
  })
})
