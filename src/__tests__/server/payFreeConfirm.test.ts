/**
 * POST /api/checkout/pay-free — 확인한 줄 목록으로 잠금 확정 함수를 부르고, 거절 사유를 그대로 돌려준다 (Migration 869).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const { state, adminRpc, finalize } = vi.hoisted(() => {
  const state = { error: null as { message: string } | null }
  return {
    state,
    adminRpc: vi.fn(async (_fn: string, _args: Record<string, unknown>) => ({
      data: state.error ? null : [{ selected_points: 700, user_coupon_ids: ['uc-new'] }],
      error: state.error,
    })),
    finalize: vi.fn(async (_admin: unknown, _params: unknown) => ({ couponError: null })),
  }
})

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ rpc: adminRpc }) }))
vi.mock('$lib/server/checkout/directPay', () => ({
  loadDirectPayOrder: async () => ({
    ok: true,
    order: { orderId: 5, finalAmount: 0, selectedPoints: 0, couponDiscount: 0, expiresAt: null, reservationIds: [10, 11], primaryReservationId: 10, userCouponIds: ['uc-old'], productNames: [] },
  }),
  finalizeDirectPayment: finalize,
  buildPaidSuccessQuery: async () => 'paid=1',
}))

import { POST } from '../../routes/api/checkout/pay-free/+server'

function call() {
  return POST({
    locals: { safeGetSession: async () => ({ session: { user: { id: 'user-1' } } }) },
    request: new Request('http://localhost/api/checkout/pay-free', { method: 'POST', body: JSON.stringify({ orderId: 5 }) }),
  } as unknown as Parameters<typeof POST>[0])
}

beforeEach(() => {
  state.error = null
  adminRpc.mockClear()
  finalize.mockClear()
})

describe('[TDD] pay-free 잠금 확정', () => {
  it('PF-1: 확인한 줄 목록을 넘기고, 후처리는 확정 시점의 쿠폰·포인트를 쓴다', async () => {
    const res = await call()
    expect(res.status).toBe(200)
    expect(adminRpc.mock.calls).toEqual([['confirm_free_sale_order', { p_user_id: 'user-1', p_order_id: 5, p_reservation_ids: [10, 11] }]])
    expect(finalize.mock.calls[0]).toMatchObject([expect.anything(), { order: { selectedPoints: 700, userCouponIds: ['uc-new'] }, paidAmount: 0 }])
  })

  it.each([['ORDER_CHANGED', 409], ['NOT_FREE', 400], ['NOT_DIRECT_PAY', 400], ['FEE_CHANGED', 400]])('PF-2: %s 는 %i 로 돌려주고 후처리하지 않는다', async (code, status) => {
    state.error = { message: `${code}: 설명` }
    const res = await call()
    expect(res.status).toBe(status)
    expect((await res.json()).code).toBe(code)
    expect(finalize).not.toHaveBeenCalled()
  })

  it.each([
    ['COUPON_STACK_REJECTED:uc-1:ALREADY_USED', 'COUPON_REJECTED', '쿠폰'],
    ['POINTS_REJECTED: INSUFFICIENT_POINTS', 'POINTS_REJECTED', '포인트'],
  ])('PF-4: 소진 실패 %s 는 400 %s 로 알리고 후처리하지 않는다', async (message, code, word) => {
    state.error = { message }
    const res = await call()
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.code).toBe(code)
    expect(body.error).toContain(word)
    expect(finalize).not.toHaveBeenCalled()
  })

  it('PF-3: 이미 확정된 주문은 중복 후처리 없이 성공으로 답한다', async () => {
    state.error = { message: 'ALREADY_PAID' }
    const res = await call()
    expect(await res.json()).toEqual({ ok: true, alreadyProcessed: true })
    expect(finalize).not.toHaveBeenCalled()
  })
})
