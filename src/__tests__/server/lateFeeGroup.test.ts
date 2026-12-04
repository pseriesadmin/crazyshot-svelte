/**
 * 연체료는 예약(주문) 1건 단위로 안내·결제한다 (2026-12-04, Stephen "네, 묶어서 결제")
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('$lib/server/orderUnitNotice', () => ({
  orderProductLabel: vi.fn(async (_a: unknown, _id: number, n: number) => (n > 1 ? `A7 외 ${n - 1}개 상품` : undefined)),
}))

import { loadLateFeeGroup, groupClaimedLateFees, unpaidTotal } from '$lib/server/lateFeeGroup'

type Fee = { id: string; reservation_id: number; fee_amount: number; hours_late: number; is_paid: boolean; paid_at: string | null }
const fee = (id: string, rsv: number, amount: number, paid = false): Fee => ({ id, reservation_id: rsv, fee_amount: amount, hours_late: 24, is_paid: paid, paid_at: null })

/** orders: 예약 id → 주문 id */
function makeAdmin(orders: Record<number, number>, fees: Fee[], opts: { feeError?: boolean } = {}) {
  return {
    from: (table: string) => {
      const f: { eq?: [string, number]; ids?: number[] } = {}
      const result = () => {
        if (table === 'order_items') {
          if (f.eq?.[0] === 'reservation_id') return { data: orders[f.eq[1]] ? { order_id: orders[f.eq[1]] } : null, error: null }
          return { data: Object.entries(orders).filter(([, o]) => o === f.eq?.[1]).map(([r]) => ({ reservation_id: Number(r) })), error: null }
        }
        if (opts.feeError) return { data: null, error: { message: 'down' } }
        return { data: fees.filter((x) => f.ids?.includes(x.reservation_id)), error: null }
      }
      const q: Record<string, unknown> = {
        select: () => q,
        eq: (c: string, v: number) => { f.eq = [c, v]; return q },
        in: (_c: string, v: number[]) => { f.ids = v; return q },
        maybeSingle: async () => result(),
        then: (ok: (v: unknown) => unknown) => Promise.resolve(result()).then(ok),
      }
      return q
    },
  } as never
}

describe('loadLateFeeGroup', () => {
  it('같은 주문의 모든 장비 연체료를 모은다(다른 주문은 제외)', async () => {
    const admin = makeAdmin({ 1: 10, 2: 10, 3: 11 }, [fee('a', 1, 1000), fee('b', 2, 2000, true), fee('c', 3, 9000)])
    const items = await loadLateFeeGroup(admin, 2)
    expect(items.map((i) => i.id)).toEqual(['a', 'b'])
    expect(unpaidTotal(items)).toBe(1000)
  })
  it('조회 실패는 오류로 알린다(빈 목록으로 속이지 않는다)', async () => {
    await expect(loadLateFeeGroup(makeAdmin({ 1: 10 }, [], { feeError: true }), 1)).rejects.toBeTruthy()
  })
})

describe('groupClaimedLateFees — 크론이 선점한 연체료를 예약별 안내 1건으로', () => {
  it('같은 주문 2건은 합계 금액의 안내 1건', async () => {
    const admin = makeAdmin({ 1: 10, 2: 10 }, [fee('a', 1, 1000), fee('b', 2, 2000)])
    const groups = await groupClaimedLateFees(admin, [
      { late_fee_id: 'b', rsv_id: 2, amount: 2000 },
      { late_fee_id: 'a', rsv_id: 1, amount: 1000 },
    ])
    expect(groups).toEqual([{ lateFeeId: 'a', reservationId: 1, feeAmount: 3000, productLabel: 'A7 외 1개 상품', claimedIds: ['b', 'a'] }])
  })
  it('앞서 안내했지만 아직 미납인 장비 몫도 합계에 넣는다', async () => {
    const admin = makeAdmin({ 1: 10, 2: 10 }, [fee('a', 1, 1000), fee('b', 2, 2000)])
    const [g] = await groupClaimedLateFees(admin, [{ late_fee_id: 'b', rsv_id: 2, amount: 2000 }])
    expect(g.feeAmount).toBe(3000)
    expect(g.claimedIds).toEqual(['b'])
  })
  it('다른 예약은 따로 안내한다', async () => {
    const admin = makeAdmin({ 1: 10, 3: 11 }, [fee('a', 1, 1000), fee('c', 3, 9000)])
    const groups = await groupClaimedLateFees(admin, [
      { late_fee_id: 'a', rsv_id: 1, amount: 1000 },
      { late_fee_id: 'c', rsv_id: 3, amount: 9000 },
    ])
    expect(groups.map((g) => g.feeAmount)).toEqual([1000, 9000])
  })
  it('조회에 실패하면 선점한 금액으로라도 안내한다', async () => {
    const admin = makeAdmin({}, [], { feeError: true })
    const groups = await groupClaimedLateFees(admin, [{ late_fee_id: 'a', rsv_id: 1, amount: 1000 }])
    expect(groups).toEqual([{ lateFeeId: 'a', reservationId: 1, feeAmount: 1000, claimedIds: ['a'] }])
  })
})
