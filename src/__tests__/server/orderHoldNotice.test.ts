/**
 * 예약접수안내는 예약(주문) 1건당 한 번 — 장비가 여러 개여도 대화카드·푸시는 각각 1회.
 * 실서비스 사례(2026-12-04): 장비 2대 한 예약에 카드 2장, 한 장은 합쳐지기 전 예약번호.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'

type Resv = { id: number; user_id: string; status: string; duration_type: string; products: { name: string; parent_product_id: null } }

const state = {
  linked: [] as number[],
  rows: [] as Resv[],
  error: null as { message: string } | null,
  events: [] as string[],
  retryFails: false,
}

const adminRpc = vi.fn(async (fn: string, _args?: Record<string, unknown>) => {
  state.events.push(fn)
  if (fn === 'validate_order_coupons') {
    return { data: { results: [{ user_coupon_id: 'bad', ok: false, error: 'MIN_AMOUNT' }] }, error: null }
  }
  if (fn === 'create_checkout_reservation_order' && state.retryFails && state.events.filter((e) => e === fn).length > 1) {
    return { data: null, error: { message: 'boom' } }
  }
  if (fn === 'create_checkout_reservation_order') {
    return { data: state.error ? null : [{ order_id: 1, order_key: 'ORD-1', final_amount: 10000, delivery_fee: 0 }], error: state.error }
  }
  return { data: { ok: true }, error: null }
})

function table(name: string) {
  const filters: Record<string, unknown> = {}
  const result = () => {
    if (name === 'order_items') {
      return { data: state.linked.map((id) => ({ reservation_id: id })), error: null }
    }
    if (name === 'rental_reservations') {
      const ids = (filters['in:id'] as number[] | undefined) ?? []
      return {
        data: state.rows.filter(
          (r) => ids.includes(r.id) && r.user_id === filters['eq:user_id'] && r.status === filters['eq:status'],
        ),
        error: null,
      }
    }
    return { data: null, error: null }
  }
  const chain = {
    select: () => chain,
    eq: (col: string, value: unknown) => ((filters[`eq:${col}`] = value), chain),
    in: (col: string, value: unknown) => ((filters[`in:${col}`] = value), chain),
    maybeSingle: async () => ({ data: null, error: null }),
    then: (resolve: (v: unknown) => unknown) => Promise.resolve(result()).then(resolve),
  }
  return chain
}

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ rpc: adminRpc, from: table }) }))
const lifecyclePush = vi.fn()
vi.mock('$lib/server/push', () => ({
  sendPushToAdmins: vi.fn(),
  sendPushToManagers: vi.fn(),
  sendReservationLifecyclePush: (...args: unknown[]) => lifecyclePush(...args),
}))
vi.mock('$lib/server/products/resolveParentProductFields', () => ({ applyParentFieldsToRowProducts: vi.fn() }))

import { POST } from '../../routes/api/reservations/create-order/+server'

const row = (id: number, name: string, extra: Partial<Resv> = {}): Resv => ({
  id,
  user_id: 'user-1',
  status: 'hold',
  duration_type: '24h',
  products: { name, parent_product_id: null },
  ...extra,
})

function call(reservationIds: number[], extra: Record<string, unknown> = {}) {
  return POST({
    locals: { safeGetSession: async () => ({ session: { user: { id: 'user-1' } } }) },
    request: new Request('http://localhost/api/reservations/create-order', {
      method: 'POST',
      body: JSON.stringify({ reservationIds, ...extra }),
    }),
  } as unknown as Parameters<typeof POST>[0])
}

const cards = () => adminRpc.mock.calls.filter((c) => c[0] === 'send_rental_chat_notification').map((c) => c[1])

beforeEach(() => {
  state.linked = []
  state.rows = [row(524, 'DJI MIC 3'), row(526, 'Ulanzi U200')]
  state.error = null
  state.events = []
  state.retryFails = false
  adminRpc.mockClear()
  lifecyclePush.mockClear()
})

describe('[TDD] 예약접수안내 — 예약 1건당 1회', () => {
  it('OHN-1: 장비 2대를 한 번에 신청하면 주문을 만든 뒤 카드·푸시를 한 번씩만 보낸다', async () => {
    const res = await call([526, 524])
    expect(res.status).toBe(200)
    expect(cards()).toEqual([
      { p_reservation_id: 524, p_notify_type: 'reservation_hold', p_product_label: 'DJI MIC 3 외 1개 상품' },
    ])
    expect(lifecyclePush).toHaveBeenCalledTimes(1)
    expect(lifecyclePush.mock.calls[0].slice(1)).toEqual([524, 'reservation_hold', { productNameOverride: 'DJI MIC 3 외 1개 상품' }])
    expect(state.events.indexOf('create_checkout_reservation_order')).toBeLessThan(state.events.indexOf('send_rental_chat_notification'))
  })

  it('OHN-2: 장비 1대면 상품명 표기를 덧붙이지 않는다', async () => {
    await call([524])
    expect(cards()).toEqual([{ p_reservation_id: 524, p_notify_type: 'reservation_hold' }])
  })

  it('OHN-3: 이미 접수한 예약만 다시 보내면(재신청) 안내하지 않는다', async () => {
    state.linked = [524, 526]
    await call([524, 526])
    expect(cards()).toEqual([])
    expect(lifecyclePush).not.toHaveBeenCalled()
  })

  it('OHN-4: 접수한 예약에 새 장비가 더해지면 새 장비만 안내한다', async () => {
    state.linked = [524]
    await call([524, 526])
    expect(cards()).toEqual([{ p_reservation_id: 526, p_notify_type: 'reservation_hold' }])
  })

  it('OHN-5: 판매전용 단독(결제로 바로 가는) 신청은 접수안내를 보내지 않는다', async () => {
    state.rows = [row(524, 'A', { duration_type: 'purchase' })]
    await call([524])
    expect(cards()).toEqual([])
  })

  it('OHN-6: 신청이 거절되면(400) 접수안내를 보내지 않는다', async () => {
    state.error = { message: 'INVALID_TIME: 거절' }
    const res = await call([524, 526])
    expect(res.status).toBe(400)
    expect(cards()).toEqual([])
  })

  it('OHN-7: 주문 묶기에 실패하면(500) 번호가 합쳐지지 않았으므로 어떤 접수안내도 보내지 않는다', async () => {
    state.error = { message: 'boom' }
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await call([524, 526])
    expect(res.status).toBe(500)
    expect(cards()).toEqual([])
    expect(lifecyclePush).not.toHaveBeenCalled()
  })

  it('OHN-8: 남의 예약이나 신청대기가 아닌 예약은 안내 대상이 아니다', async () => {
    state.rows = [row(524, 'A', { user_id: 'other' }), row(526, 'B', { status: 'draft' })]
    await call([524, 526])
    expect(cards()).toEqual([])
  })

  it('OHN-9: 장바구니 화면은 장비별 접수안내를 직접 부르지 않는다', () => {
    const source = readFileSync('src/routes/cart/+page.svelte', 'utf8')
    expect(source).not.toContain('/api/checkout/notify-hold')
  })

  it('OHN-10: 장비별 접수안내 통로(notify-hold)는 남아 있지 않다', () => {
    expect(existsSync('src/routes/api/checkout/notify-hold/+server.ts')).toBe(false)
    expect(readFileSync('src/routes/products/[id]/+page.svelte', 'utf8')).not.toContain('/api/checkout/notify-hold')
  })

  it('OHN-11: 주문 묶기에 실패하면 장바구니는 신청완료로 넘어가지 않는다', () => {
    const source = readFileSync('src/routes/cart/+page.svelte', 'utf8')
    const guard = source.indexOf('if (!createOrderRes.ok) {')
    expect(guard).toBeGreaterThan(-1)
    expect(guard).toBeLessThan(source.indexOf('await goto(`/payment/success/dev?${params.toString()}`)'))
  })

  it('OHN-12: 쿠폰 제외 재계산이 실패해도 접수는 끝났으므로 실패로 답하지 않고, 다시 확인하게 한다', async () => {
    state.retryFails = true
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await call([524, 526], { couponIds: ['bad'] })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { droppedCoupons: unknown[] }).droppedCoupons).toHaveLength(1)
    expect(cards()).toHaveLength(1)
  })

  it('OHN-13: 대여와 판매가 섞이면 대여 장비를 대표로 안내한다', async () => {
    state.rows = [row(524, '메모리카드', { duration_type: 'purchase' }), row(526, '카메라')]
    await call([524, 526])
    expect(cards()).toEqual([{ p_reservation_id: 526, p_notify_type: 'reservation_hold', p_product_label: '카메라 외 1개 상품' }])
  })

  it('OHN-14: 접수 전에 중단된 신청은 화면을 서버 상태로 다시 읽어 같은 화면에서 다시 신청할 수 있다', () => {
    const source = readFileSync('src/routes/cart/+page.svelte', 'utf8')
    expect(source).toContain('if (reloadOnAbort) await invalidateAll()')
  })
})
