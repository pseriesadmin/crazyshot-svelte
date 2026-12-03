/**
 * POST /api/checkout/reissue-reservation — 신청 완료 예약 차단 · 옵션 이동 실패 시 옛 예약 보존.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const state = {
  orderItems: [] as Array<{ id: number }>,
  orderItemsError: null as { message: string } | null,
  moveError: null as { message: string } | null,
}
const adminRpc = vi.fn(async (fn: string) => ({ data: null, error: fn === 'move_reservation_options' ? state.moveError : null }))

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    rpc: adminRpc,
    from: (table: string) => {
      const result = () => {
        if (table === 'order_items') return { data: state.orderItems, error: state.orderItemsError }
        if (table === 'rental_reservations') return { data: { id: 10, status: 'hold', product_id: 'child' }, error: null }
        return { data: { parent_product_id: 'parent' }, error: null }
      }
      const builder: Record<string, unknown> = {}
      for (const m of ['select', 'eq', 'limit']) builder[m] = () => builder
      builder.maybeSingle = async () => result()
      builder.then = (resolve: (v: unknown) => unknown) => resolve(result())
      return builder
    },
  }),
}))

import { POST } from '../../routes/api/checkout/reissue-reservation/+server'

const userRpc = vi.fn(async () => ({ data: [{ success: true, reservation_id: 11, error_message: null }], error: null }))

function call() {
  return POST({
    locals: { safeGetSession: async () => ({ session: { user: { id: 'user-1' } } }), supabase: { rpc: userRpc } },
    request: new Request('http://localhost/api/checkout/reissue-reservation', {
      method: 'POST',
      body: JSON.stringify({ reservationId: 10, startDate: '2041-01-01', endDate: '2041-01-02', pickupMethod: 'visit' }),
    }),
  } as unknown as Parameters<typeof POST>[0])
}

const cancelled = () =>
  adminRpc.mock.calls
    .filter((c) => c[0] === 'update_reservation_status')
    .map((c) => (c as unknown as [string, { p_reservation_id: number }])[1].p_reservation_id)

beforeEach(() => {
  state.orderItems = []
  state.orderItemsError = null
  state.moveError = null
  adminRpc.mockClear()
  userRpc.mockClear()
})

describe('[TDD] 재신청 API 보호', () => {
  it('RIS-1: 신청 완료(주문에 올라간) 예약은 409 로 거절하고 새 예약을 만들지 않는다', async () => {
    state.orderItems = [{ id: 1 }]
    const res = await call()
    expect(res.status).toBe(409)
    expect(userRpc).not.toHaveBeenCalled()
    expect(cancelled()).toEqual([])
  })

  it('RIS-2: 신청 여부를 확인하지 못하면 진행하지 않는다', async () => {
    state.orderItemsError = { message: 'boom' }
    const res = await call()
    expect(res.status).toBe(500)
    expect(userRpc).not.toHaveBeenCalled()
  })

  it('RIS-3: 정상 재신청은 옵션을 새 예약으로 옮기고 옛 예약을 취소한다', async () => {
    const res = await call()
    expect(await res.json()).toEqual({ ok: true, newReservationId: 11 })
    expect(adminRpc).toHaveBeenCalledWith('move_reservation_options', { p_user_id: 'user-1', p_old_reservation_id: 10, p_new_reservation_id: 11 })
    expect(cancelled()).toEqual([10])
  })

  it('RIS-4: 옵션을 옮기지 못하면 새 예약을 취소하고 옛 예약은 남긴다', async () => {
    state.moveError = { message: 'OPTION_STOCK_EXCEEDED:x' }
    const res = await call()
    expect(res.status).toBe(409)
    expect(cancelled()).toEqual([11])
  })
})
