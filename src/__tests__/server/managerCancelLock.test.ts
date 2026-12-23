/**
 * 관리자 예약취소의 서버 잠금(2026-12-23) — 전액 환불 전에 주문 전체의 현재 단계를 다시 확인한다.
 *  · 수령 방식과 무관하게 출고중(대여중 전)까지 취소할 수 있다.
 *  · 대여중 이후 상품이 하나라도 있으면(옛 화면에서 눌러도) 환불하지 않는다. 단계를 못 읽어도 환불하지 않는다.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('$lib/server/requireMenuAccess', () => ({ requireMenuAccessApi: vi.fn(async () => null), requireAnyMenuAccessApi: vi.fn(async () => null), requireMenuAccessAction: vi.fn(async () => null) }))
vi.mock('@sveltejs/kit', async (orig) => ({ ...(await orig<Record<string, unknown>>()), fail: (status: number, data?: Record<string, unknown>) => ({ status, data }) }))
vi.mock('$env/static/private', () => ({ SUPABASE_SERVICE_ROLE_KEY: 'k' }))
vi.mock('$env/static/public', () => ({ PUBLIC_SUPABASE_URL: 'https://test.supabase.co' }))
vi.mock('$env/dynamic/private', () => ({ env: { SUPABASE_SERVICE_ROLE_KEY: 'k', TOSS_SECRET_KEY: 'k' } }))
vi.mock('$lib/server/getCmsRoleForAction', () => ({ getCmsRoleForAction: async () => 'manager' }))
vi.mock('$lib/server/getReservationForDhero', () => ({ getReservationForDhero: vi.fn(async () => null) }))
vi.mock('$lib/server/isDheroIntegrationMethod', () => ({ isDheroIntegrationMethod: vi.fn(async () => false) }))
vi.mock('$lib/server/push', () => ({ sendReservationLifecyclePush: vi.fn(async () => undefined) }))
const h = vi.hoisted(() => ({
  units: [] as { id: number; status: string; pickup_method: string | null }[],
  failTable: null as string | null,
  rpc: vi.fn(),
  toss: vi.fn(async () => ({ ok: true, pgCancelledAt: undefined })),
}))
vi.mock('$lib/server/tossPaymentCancel', () => ({ tossPaymentCancel: h.toss }))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    rpc: h.rpc,
    from: (table: string) => {
      let byOrder = false
      const rows = (): unknown[] => {
        if (table === 'order_items') return h.units.length < 2 ? [] : byOrder ? h.units.map((u) => ({ reservation_id: u.id })) : [{ order_id: 5 }]
        if (table === 'rental_reservations') return h.units
        if (table === 'payment_transactions') return [{ payment_key: 'pay-1', status: 'done' }]
        return []
      }
      const out = (one: boolean) => h.failTable === table ? { data: null, error: { message: 'boom' } } : { data: one ? (rows()[0] ?? null) : rows(), error: null }
      const c: Record<string, unknown> = {}
      for (const m of ['select', 'eq', 'in', 'is', 'order', 'limit', 'neq', 'not', 'update', 'insert']) {
        c[m] = (col?: unknown) => { if ((m === 'eq' || m === 'in') && col === 'order_id') byOrder = true; return c }
      }
      c.maybeSingle = async () => out(true)
      c.single = async () => out(true)
      c.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(out(false)).then(res, rej)
      return c
    },
  }),
}))

vi.mock('$lib/server/orderUnitNotice', async (orig) => ({ ...(await orig<Record<string, unknown>>()), sendOrderChangeNotice: vi.fn(async () => undefined) }))

const locals = { safeGetSession: async () => ({ session: { user: { id: 'admin' } } }), supabase: { rpc: vi.fn() } }

async function cancel() {
  const { actions } = await import('../../routes/cms/reservation/+page.server')
  const f = new FormData(); f.append('reservation_id', '10'); f.append('status', 'cancelled')
  return (await (actions as unknown as Record<string, (e: unknown) => Promise<unknown>>).updateStatus({ request: { formData: async () => f }, locals })) as { status?: number; ok?: boolean; data?: { message?: string } }
}
async function change() {
  const { actions } = await import('../../routes/cms/reservation/+page.server')
  const f = new FormData(); f.append('reservation_id', '10')
  return (await (actions as unknown as Record<string, (e: unknown) => Promise<unknown>>).changeReservation({ request: { formData: async () => f }, locals })) as { status?: number; ok?: boolean }
}
async function refundApi() {
  const { PUT } = await import('../../routes/api/cms/reservations/[id]/payment/+server')
  const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
  try {
    const res = await (PUT as unknown as (e: unknown) => Promise<Response>)({ params: { id: '10' }, locals, request: { json: async () => ({}) } })
    return { status: res.status, tossCalls: fetchMock.mock.calls.length }
  } finally { vi.unstubAllGlobals() }
}
const refunded = () => h.toss.mock.calls.length > 0 || h.rpc.mock.calls.some(([n]) => n === 'cancel_reservation_payment')

beforeEach(() => {
  h.failTable = null
  h.toss.mockClear()
  h.rpc.mockReset()
  h.rpc.mockResolvedValue({ data: { success: true, cancelled_reservation_ids: [10] }, error: null })
})

describe('관리자 예약취소 서버 잠금', () => {
  it.each([
    ...['visit', 'delivery', 'crazydelivery', 'quick', 'locker', null].map((m) => [`${m} 출고중`, [{ id: 10, status: 'shipped', pickup_method: m }]]),
    ['방문·배송이 섞인 출고중', [{ id: 10, status: 'shipped', pickup_method: 'visit' }, { id: 11, status: 'shipped', pickup_method: 'crazydelivery' }]],
  ] as [string, typeof h.units][])('%s 은 환불까지 진행한다', async (_n, units) => {
    h.units = units
    expect((await cancel()).status).toBeUndefined()
    expect(h.toss).toHaveBeenCalledTimes(1)
    expect(refunded()).toBe(true)
  })
  it.each([
    ['그 사이 [수령완료]된 방문 예약', [{ id: 10, status: 'in_use', pickup_method: 'visit' }]],
    ['배송완료돼 대여중인 예약', [{ id: 10, status: 'in_use', pickup_method: 'delivery' }]],
    ['같은 주문의 다른 상품이 배송완료로 대여중', [{ id: 10, status: 'shipped', pickup_method: 'visit' }, { id: 11, status: 'in_use', pickup_method: 'crazydelivery' }]],
    ['같은 주문의 다른 상품을 이미 수령', [{ id: 10, status: 'confirmed', pickup_method: 'visit' }, { id: 11, status: 'in_use', pickup_method: 'visit' }]],
    ['같은 주문의 다른 상품이 대여 완료', [{ id: 10, status: 'confirmed', pickup_method: 'visit' }, { id: 11, status: 'completed', pickup_method: 'visit' }]],
    ['같은 주문의 다른 상품이 파손신고', [{ id: 10, status: 'shipped', pickup_method: 'visit' }, { id: 11, status: 'damage_claimed', pickup_method: 'visit' }]],
  ])('%s 이면 환불하지 않고 거절한다', async (_n, units) => {
    h.units = units
    expect((await cancel()).status).toBe(409)
    expect(refunded()).toBe(false)
  })
  it.each(['order_items', 'rental_reservations'])('%s 를 못 읽으면 환불하지 않는다', async (table) => {
    h.units = [{ id: 10, status: 'shipped', pickup_method: 'visit' }]
    h.failTable = table
    expect((await cancel()).status).toBe(500)
    expect(refunded()).toBe(false)
  })
  it('이미 취소된 형제가 있어도 남은 계약완료 상품은 취소된다', async () => {
    h.units = [{ id: 10, status: 'confirmed', pickup_method: 'visit' }, { id: 11, status: 'cancelled', pickup_method: 'visit' }]
    expect((await cancel()).status).toBeUndefined()
    expect(refunded()).toBe(true)
  })
  it('계약완료 예약은 기존처럼 취소된다', async () => {
    h.units = [{ id: 10, status: 'confirmed', pickup_method: 'delivery' }]
    expect((await cancel()).status).toBeUndefined()
    expect(refunded()).toBe(true)
  })
})

const LOCKED_FOR_BOTH: [string, typeof h.units][] = [
  ['대여중', [{ id: 10, status: 'in_use', pickup_method: 'visit' }]],
  ['같은 주문의 다른 상품이 대여 완료', [{ id: 10, status: 'confirmed', pickup_method: 'visit' }, { id: 11, status: 'completed', pickup_method: 'visit' }]],
]

describe('관리자 예약변경 서버 잠금', () => {
  beforeEach(() => { h.rpc.mockResolvedValue({ data: { ok: true }, error: null }) })
  it('계약완료 예약은 기존처럼 환불하고 신청대기로 되돌린다', async () => {
    h.units = [{ id: 10, status: 'confirmed', pickup_method: 'visit' }]
    expect(await change()).toEqual({ ok: true })
    expect(h.toss).toHaveBeenCalledTimes(1)
  })
  it.each([
    ['계약완료 상품 2개', 'confirmed'],
    ['계약완료 + 이미 취소된 상품', 'cancelled'],
  ])('%s 인 주문도 기존처럼 예약변경된다', async (_n, status) => {
    h.units = [{ id: 10, status: 'confirmed', pickup_method: 'visit' }, { id: 11, status, pickup_method: 'delivery' }]
    expect(await change()).toEqual({ ok: true })
    expect(h.toss).toHaveBeenCalledTimes(1)
  })
  it.each([...LOCKED_FOR_BOTH, ['방문 출고중(취소와 달리 변경은 잠금)', [{ id: 10, status: 'shipped', pickup_method: 'visit' }]], ['배송 출고중(취소와 달리 변경은 잠금)', [{ id: 10, status: 'shipped', pickup_method: 'delivery' }]] as [string, typeof h.units]])('%s 이면 환불하지 않고 거절한다', async (_n, units) => {
    h.units = units
    expect((await change()).status).toBe(409)
    expect(h.toss).not.toHaveBeenCalled()
    expect(h.rpc).not.toHaveBeenCalled()
  })
  it('단계를 못 읽으면 환불하지 않는다', async () => {
    h.units = [{ id: 10, status: 'confirmed', pickup_method: 'visit' }]
    h.failTable = 'rental_reservations'
    expect((await change()).status).toBe(500)
    expect(h.toss).not.toHaveBeenCalled()
  })
})

describe('환불 API 서버 잠금', () => {
  it.each(LOCKED_FOR_BOTH)('%s 이면 환불하지 않고 거절한다', async (_n, units) => {
    h.units = units
    expect(await refundApi()).toEqual({ status: 409, tossCalls: 0 })
    expect(h.rpc).not.toHaveBeenCalledWith('cancel_reservation_payment', expect.anything())
  })
  it.each([['confirmed', 'visit'], ['shipped', 'delivery']])('%s(%s) 예약은 환불한다', async (status, pickup_method) => {
    h.units = [{ id: 10, status, pickup_method }]
    expect(await refundApi()).toEqual({ status: 200, tossCalls: 1 })
  })
})
