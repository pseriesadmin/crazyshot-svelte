/**
 * POST /api/reservations/create-order — 화면이 보낸 배송비를 쓰지 않고, 서버 거절 사유를 400 으로 돌려준다.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const state = { error: null as { message: string } | null }
const adminRpc = vi.fn(async (fn: string) => {
  if (fn === 'create_checkout_reservation_order') {
    return { data: state.error ? null : [{ order_id: 1, order_key: 'ORD-1', final_amount: 10000, delivery_fee: 5000 }], error: state.error }
  }
  return { data: null, error: null }
})

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    rpc: adminRpc,
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }),
  }),
}))
vi.mock('$lib/server/push', () => ({ sendPushToAdmins: vi.fn(), sendPushToManagers: vi.fn() }))

import { POST } from '../../routes/api/reservations/create-order/+server'

function call(body: Record<string, unknown>) {
  return POST({
    locals: { safeGetSession: async () => ({ session: { user: { id: 'user-1' } } }) },
    request: new Request('http://localhost/api/reservations/create-order', { method: 'POST', body: JSON.stringify(body) }),
  } as unknown as Parameters<typeof POST>[0])
}

beforeEach(() => {
  state.error = null
  adminRpc.mockClear()
})

describe('[TDD] create-order 서버 배송비', () => {
  it('COS-1: 화면이 보낸 배송비를 어떤 서버 함수에도 넘기지 않는다', async () => {
    const res = await call({ reservationIds: [10], deliveryFee: 1, points: 0 })
    expect(res.status).toBe(200)
    const names = adminRpc.mock.calls.map((c) => c[0])
    expect(names).toContain('create_checkout_reservation_order')
    expect(names).not.toContain('create_reservation_order')
    expect(JSON.stringify(adminRpc.mock.calls)).not.toContain('p_delivery_fee')
  })

  it.each(['INVALID_TIME', 'ZERO_RENTAL_FEE', 'ORDER_ALREADY_SUBMITTED', 'DELIVERY_FEE_FAILED'])(
    'COS-2: %s 은 400 과 같은 코드로 돌려준다',
    async (code) => {
      state.error = { message: `${code}: 거절` }
      const res = await call({ reservationIds: [10] })
      expect(res.status).toBe(400)
      const body = (await res.json()) as { code?: string; error?: string }
      expect(body.code).toBe(code)
      expect(body.error).toBeTruthy()
    },
  )
})
