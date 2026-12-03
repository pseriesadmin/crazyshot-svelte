/**
 * 예약 신청 시 서버가 요금·배송비를 확정한다 (Migration 868).
 *  - 대여요금이 0원이 되는 시각(반납이 수령보다 빠름·형식 오류)은 신청이 거절된다.
 *  - 배송비는 화면이 보낸 값이 아니라 저장된 방식·설정으로 계산한다(판매 상품 포함).
 *  - 결제·승인·계약 발송이 시작된 주문은 다시 신청해 덮어쓸 수 없다.
 *
 * Stage DB(ezyvffjvuwmtuhpxdjrw) 라이브 테스트. 전역 배송 설정은 읽기만 한다.
 */
import { describe, it, expect, afterAll, beforeAll, vi } from 'vitest'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY } from '$env/static/public'
import { approveTestCustomer } from '../helpers/approveTestCustomer'
import { ensure24hPriceRule } from '../helpers/ensure24hPriceRule'
import { loadDirectPayOrder } from '$lib/server/checkout/directPay'
import { calcShippingFee, type ShippingSettings, type ShippingFeeItem } from '$lib/utils/cartShippingFee'

vi.setConfig({ testTimeout: 200000, hookTimeout: 200000 })

if (PUBLIC_SUPABASE_URL.includes('vnbpmvxruyciuuaermyh')) {
  throw new Error('Production DB 에 연결된 환경입니다 — 이 시험은 Stage 전용이라 실행하지 않습니다.')
}

const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
const userIds: string[] = []
const productIds: string[] = []
const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`

interface Session { client: SupabaseClient; userId: string }

let settings: ShippingSettings
let deliveryKey = ''

beforeAll(async () => {
  const { data } = await admin
    .from('rental_shipping_settings')
    .select('enable_round_trip, round_trip_fee, enable_delivery, delivery_fee, enable_return, return_fee')
    .limit(1)
    .single()
  settings = data as ShippingSettings
  const { data: methods } = await admin
    .from('rental_method_options')
    .select('method_key')
    .eq('is_active', true)
    .eq('is_delivery_type', true)
    .is('deleted_at', null)
  deliveryKey = ((methods ?? []) as Array<{ method_key: string }>).map((m) => m.method_key).find((k) => k !== 'quick') ?? ''
  expect(deliveryKey, '배송형 방식이 있어야 시험할 수 있습니다').not.toBe('')
})

async function createUser(): Promise<Session> {
  const email = `tdd-csf-${tag()}@example.com`
  const password = 'Test1234!'
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true })
  if (error || !data.user) throw new Error(`시험 사용자 생성 실패: ${error?.message}`)
  userIds.push(data.user.id)
  await approveTestCustomer(admin, data.user.id)
  const client = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY)
  const { error: signInError } = await client.auth.signInWithPassword({ email, password })
  if (signInError) throw new Error(`시험 사용자 로그인 실패: ${signInError.message}`)
  return { client, userId: data.user.id }
}

async function createProduct(saleOnly = false): Promise<string> {
  const base = { category: 'other', is_active: true, sale_only: saleOnly, sale_price: saleOnly ? 30000 : null }
  const { data, error } = await admin.from('products').insert({ ...base, name: `[TDD-CSF] ${tag()}` }).select('id').single()
  if (error || !data) throw new Error(`부모상품 생성 실패: ${error?.message}`)
  const parentId = (data as { id: string }).id
  productIds.push(parentId)
  const { data: child, error: childError } = await admin
    .from('products')
    .insert({ ...base, name: `[TDD-CSF] 자식 ${tag()}`, parent_product_id: parentId })
    .select('id')
    .single()
  if (childError || !child) throw new Error(`자식상품 생성 실패: ${childError?.message}`)
  if (!saleOnly) {
    await ensure24hPriceRule(admin, parentId)
    await ensure24hPriceRule(admin, (child as { id: string }).id)
  }
  return parentId
}

let slot = 0
const slotBase = Date.now() % 500
function nextDay(): string {
  slot += 1
  return new Date(Date.UTC(2047, 0, 2) + (slotBase * 50 + slot) * 7 * 86400000).toISOString().slice(0, 10)
}

interface HoldOpts {
  saleOnly?: boolean
  sameDay?: boolean
  pickupTime?: string | null
  returnTime?: string | null
  pickup?: string
  ret?: string
}

async function createHold(s: Session, o: HoldOpts = {}): Promise<number> {
  const productId = await createProduct(o.saleOnly)
  const start = nextDay()
  const end = o.sameDay || o.saleOnly ? start : new Date(new Date(start).getTime() + 86400000).toISOString().slice(0, 10)
  const { data, error } = await s.client.rpc('create_hold_reservation', {
    p_product_id: productId, p_start_date: start, p_end_date: end, p_pickup_method: 'visit', p_return_method: 'visit',
  })
  const row = (data as Array<{ success: boolean; reservation_id: number | null; error_message: string | null }> | null)?.[0]
  if (error || !row?.success || row.reservation_id == null) throw new Error(`hold 생성 실패: ${error?.message ?? row?.error_message}`)
  const pickup = o.pickup ?? 'visit'
  const { error: updateError } = await admin
    .from('rental_reservations')
    .update({
      pickup_method: pickup,
      return_method: o.ret ?? pickup,
      pickup_time: o.pickupTime === undefined ? '10:00' : o.pickupTime,
      return_time: o.returnTime === undefined ? (o.sameDay ? '20:00' : '10:00') : o.returnTime,
      duration_type: o.saleOnly ? 'purchase' : '24h',
    })
    .eq('id', row.reservation_id)
  if (updateError) throw new Error(`예약 조건 설정 실패: ${updateError.message}`)
  return row.reservation_id
}

interface OrderRow { order_id: number; final_amount: number; delivery_fee: number }

async function checkout(userId: string, ids: number[]) {
  const { data, error } = await admin.rpc('create_checkout_reservation_order', {
    p_user_id: userId, p_reservation_ids: ids,
  })
  return { order: (data as OrderRow[] | null)?.[0] ?? null, error }
}

async function itemCount(id: number): Promise<number> {
  const { count } = await admin.from('order_items').select('id', { count: 'exact', head: true }).eq('reservation_id', id)
  return count ?? 0
}

const item = (over: Partial<ShippingFeeItem> = {}): ShippingFeeItem => ({ pickupIsDelivery: true, returnIsDelivery: true, ...over })

afterAll(async () => {
  for (const userId of userIds) {
    const { data } = await admin.from('rental_reservations').select('id').eq('user_id', userId)
    const ids = ((data ?? []) as Array<{ id: number }>).map((r) => r.id)
    if (ids.length > 0) {
      const { data: items } = await admin.from('order_items').select('order_id').in('reservation_id', ids)
      await admin.from('order_items').delete().in('reservation_id', ids)
      const orderIds = [...new Set(((items ?? []) as Array<{ order_id: number }>).map((i) => i.order_id))]
      if (orderIds.length > 0) await admin.from('orders').delete().in('id', orderIds)
      await admin.from('rental_reservations').delete().in('id', ids)
    }
    await admin.auth.admin.deleteUser(userId)
  }
  for (const id of productIds) {
    await admin.from('products').delete().eq('parent_product_id', id)
    await admin.from('products').delete().eq('id', id)
  }
})

describe('[TDD] 0원 대여요금 신청 거절', () => {
  it.each([
    ['CSF-1: 같은 날 반납이 수령보다 빠름', { sameDay: true, pickupTime: '23:00', returnTime: '00:00' }],
    ['CSF-2: 같은 날인데 시각이 없음', { sameDay: true, pickupTime: null, returnTime: null }],
    ['CSF-3: 시각 형식이 아님', { pickupTime: '10:00', returnTime: '아무때나' }],
    ['CSF-4: 같은 날 수령·반납 시각이 같음', { sameDay: true, pickupTime: '10:00', returnTime: '10:00' }],
  ])('%s → INVALID_TIME, 주문이 만들어지지 않는다', async (_name, opts) => {
    const s = await createUser()
    const id = await createHold(s, opts as HoldOpts)
    const res = await checkout(s.userId, [id])
    expect(res.error?.message).toContain('INVALID_TIME')
    expect(await itemCount(id)).toBe(0)
  })

  it('CSF-5: 정상 방문 신청은 접수되고 배송비 0원', async () => {
    const s = await createUser()
    const id = await createHold(s)
    const res = await checkout(s.userId, [id])
    expect(res.error).toBeNull()
    expect(res.order?.delivery_fee).toBe(0)
    expect(Number(res.order?.final_amount)).toBeGreaterThan(0)
  })
})

describe('[TDD] 배송비 서버 계산', () => {
  it('CSF-6: 수령·반납 배송이면 설정된 왕복요금이 저장된다', async () => {
    const s = await createUser()
    const id = await createHold(s, { pickup: deliveryKey })
    const res = await checkout(s.userId, [id])
    expect(res.error).toBeNull()
    const expected = calcShippingFee(settings, [item()])
    // 우대·구독 할인은 새 시험 계정·소액이라 대상이 아니다
    expect(res.order?.delivery_fee).toBeLessThanOrEqual(expected)
    const { data } = await admin.rpc('quote_checkout_delivery_fee', { p_user_id: s.userId, p_reservation_ids: [id] })
    expect(res.order?.delivery_fee).toBe(data)
    expect(data).toBeGreaterThan(0)
  })

  it('CSF-7: 판매 상품 배송은 편도 요금, 방문으로 바꿔 다시 신청하면 0원', async () => {
    const s = await createUser()
    const id = await createHold(s, { saleOnly: true, pickup: deliveryKey })
    const first = await checkout(s.userId, [id])
    expect(first.error).toBeNull()
    expect(first.order?.delivery_fee).toBeGreaterThan(0)
    expect(first.order?.delivery_fee).toBeLessThanOrEqual(calcShippingFee(settings, [item({ isPurchase: true })]))
    await admin.from('orders').update({ direct_pay_expires_at: new Date(Date.now() + 1800000).toISOString() }).eq('id', first.order!.order_id)
    await admin.from('rental_reservations').update({ pickup_method: 'visit', return_method: 'visit' }).eq('id', id)
    const again = await checkout(s.userId, [id])
    expect(again.error).toBeNull()
    expect(again.order?.order_id).toBe(first.order?.order_id)
    expect(again.order?.delivery_fee).toBe(0)
  })

  it('CSF-8: 판매 주문의 수령 방법만 바꾸면 결제 단계에서 FEE_CHANGED 로 막힌다', async () => {
    const s = await createUser()
    const id = await createHold(s, { saleOnly: true })
    const first = await checkout(s.userId, [id])
    expect(first.error).toBeNull()
    expect((await loadDirectPayOrder(admin, first.order!.order_id, s.userId)).ok).toBe(true)
    await admin.from('rental_reservations').update({ pickup_method: deliveryKey, return_method: deliveryKey }).eq('id', id)
    expect(await loadDirectPayOrder(admin, first.order!.order_id, s.userId)).toEqual({ ok: false, code: 'FEE_CHANGED' })
  })
})

describe('[TDD] 다시 신청 보호', () => {
  it('CSF-9: 승인·계약 전 대여 신청은 다시 계산할 수 있다(쿠폰 제외 후 재신청)', async () => {
    const s = await createUser()
    const id = await createHold(s)
    const first = await checkout(s.userId, [id])
    const again = await checkout(s.userId, [id])
    expect(again.error).toBeNull()
    expect(again.order?.order_id).toBe(first.order?.order_id)
  })

  it.each([
    ['CSF-10: 승인된 예약', { approved_at: new Date().toISOString() }],
    ['CSF-11: 결제가 확인된 예약', { payment_confirmed_at: new Date().toISOString() }],
  ])('%s은 다시 신청할 수 없고 금액이 그대로다', async (_name, patch) => {
    const s = await createUser()
    const id = await createHold(s)
    const first = await checkout(s.userId, [id])
    expect(first.error).toBeNull()
    await admin.from('rental_reservations').update(patch).eq('id', id)
    const again = await checkout(s.userId, [id])
    expect(again.error?.message).toContain('ORDER_ALREADY_SUBMITTED')
  })

  it('CSF-14: 결제 중인 구매 주문에 대여 줄을 덧붙일 수 없다', async () => {
    const s = await createUser()
    const sale = await createHold(s, { saleOnly: true })
    const first = await checkout(s.userId, [sale])
    expect(first.error).toBeNull()
    await admin.from('orders').update({ direct_pay_expires_at: new Date(Date.now() + 1800000).toISOString() }).eq('id', first.order!.order_id)
    const rental = await createHold(s)
    const mixed = await checkout(s.userId, [sale, rental])
    expect(mixed.error?.message).toContain('ORDER_ALREADY_SUBMITTED')
    expect(await itemCount(rental)).toBe(0)
  })

  it('CSF-12: 남의 예약은 신청할 수 없다', async () => {
    const owner = await createUser()
    const other = await createUser()
    const id = await createHold(owner)
    const res = await checkout(other.userId, [id])
    expect(res.error).not.toBeNull()
    expect(await itemCount(id)).toBe(0)
  })

  it('CSF-13: 고객은 새 함수들을 직접 부를 수 없다', async () => {
    const s = await createUser()
    const a = await s.client.rpc('create_checkout_reservation_order', { p_user_id: s.userId, p_reservation_ids: [1] })
    const b = await s.client.rpc('quote_checkout_delivery_fee', { p_user_id: s.userId, p_reservation_ids: [1] })
    expect(a.error?.code).toBe('42501')
    expect(b.error?.code).toBe('42501')
  })
})

/** 0원 판매 주문 확정(Migration 869) — 확인한 줄만, 줄을 잠근 채 처리한다 */
async function createFreeSaleOrder(s: Session): Promise<{ orderId: number; id: number }> {
  const id = await createHold(s, { saleOnly: true })
  const first = await checkout(s.userId, [id])
  if (first.error || !first.order) throw new Error(`주문 생성 실패: ${first.error?.message}`)
  await admin.from('orders').update({ final_amount: 0 }).eq('id', first.order.order_id)
  return { orderId: first.order.order_id, id }
}

const confirmFree = (userId: string, orderId: number, ids: number[]) =>
  admin.rpc('confirm_free_sale_order', { p_user_id: userId, p_order_id: orderId, p_reservation_ids: ids })

async function stateOf(id: number): Promise<{ status: string; payment_confirmed_at: string | null }> {
  const { data } = await admin.from('rental_reservations').select('status, payment_confirmed_at').eq('id', id).single()
  return data as { status: string; payment_confirmed_at: string | null }
}

async function attachLine(orderId: number, reservationId: number): Promise<void> {
  const { data } = await admin.from('rental_reservations').select('product_id').eq('id', reservationId).single()
  const { error } = await admin.from('order_items').insert({
    order_id: orderId, reservation_id: reservationId, product_id: (data as { product_id: string }).product_id,
    quantity: 1, unit_price: 0, line_total: 0,
  })
  if (error) throw new Error(`줄 추가 실패: ${error.message}`)
}

describe('[TDD] 0원 판매 주문 확정', () => {
  it('FC-1: 0원 판매 단독 주문은 확정되고, 다시 부르면 ALREADY_PAID', async () => {
    const s = await createUser()
    const { orderId, id } = await createFreeSaleOrder(s)
    const res = await confirmFree(s.userId, orderId, [id])
    expect(res.error).toBeNull()
    expect((await stateOf(id)).status).toBe('confirmed')
    expect((await confirmFree(s.userId, orderId, [id])).error?.message).toContain('ALREADY_PAID')
  })

  it('FC-2: 결제금액이 0원이 아니면 NOT_FREE', async () => {
    const s = await createUser()
    const { orderId, id } = await createFreeSaleOrder(s)
    await admin.from('orders').update({ final_amount: 100 }).eq('id', orderId)
    expect((await confirmFree(s.userId, orderId, [id])).error?.message).toContain('NOT_FREE')
    expect((await stateOf(id)).payment_confirmed_at).toBeNull()
  })

  it('FC-3: 확인한 뒤 줄이 늘었으면 ORDER_CHANGED, 어떤 줄도 확정되지 않는다', async () => {
    const s = await createUser()
    const { orderId, id } = await createFreeSaleOrder(s)
    const extra = await createHold(s, { saleOnly: true })
    await attachLine(orderId, extra)
    expect((await confirmFree(s.userId, orderId, [id])).error?.message).toContain('ORDER_CHANGED')
    expect((await stateOf(id)).payment_confirmed_at).toBeNull()
    expect((await stateOf(extra)).payment_confirmed_at).toBeNull()
  })

  it('FC-4: 대여 줄이 섞이면 구매라고 표시돼 있어도 NOT_DIRECT_PAY', async () => {
    const s = await createUser()
    const { orderId, id } = await createFreeSaleOrder(s)
    const rental = await createHold(s)
    await admin.from('rental_reservations').update({ duration_type: 'purchase' }).eq('id', rental)
    await attachLine(orderId, rental)
    expect((await confirmFree(s.userId, orderId, [id, rental])).error?.message).toContain('NOT_DIRECT_PAY')
    expect((await stateOf(rental)).payment_confirmed_at).toBeNull()
  })

  it('FC-5: 남의 주문은 ORDER_NOT_FOUND, 고객 계정은 함수를 실행할 수 없다', async () => {
    const owner = await createUser()
    const other = await createUser()
    const { orderId, id } = await createFreeSaleOrder(owner)
    expect((await confirmFree(other.userId, orderId, [id])).error?.message).toContain('ORDER_NOT_FOUND')
    const direct = await owner.client.rpc('confirm_free_sale_order', { p_user_id: owner.userId, p_order_id: orderId, p_reservation_ids: [id] })
    expect(direct.error?.code).toBe('42501')
    expect((await stateOf(id)).payment_confirmed_at).toBeNull()
  })

  it('FC-7: 신청 뒤 수령 방법이 바뀌어 배송비가 달라졌으면 FEE_CHANGED', async () => {
    const s = await createUser()
    const { orderId, id } = await createFreeSaleOrder(s)
    await admin.from('rental_reservations').update({ pickup_method: deliveryKey, return_method: deliveryKey }).eq('id', id)
    expect((await confirmFree(s.userId, orderId, [id])).error?.message).toContain('FEE_CHANGED')
    expect((await stateOf(id)).payment_confirmed_at).toBeNull()
  })

  it('FC-6: 확정과 줄 추가를 동시에 보내도 확인하지 않은 줄은 확정되지 않는다', async () => {
    for (let round = 0; round < 3; round += 1) {
      const s = await createUser()
      const { orderId, id } = await createFreeSaleOrder(s)
      const extra = await createHold(s, { saleOnly: true })
      await Promise.all([confirmFree(s.userId, orderId, [id]), checkout(s.userId, [id, extra])])
      expect((await stateOf(extra)).payment_confirmed_at).toBeNull()
    }
  })
})
