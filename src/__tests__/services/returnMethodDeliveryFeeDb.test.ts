/**
 * 신청 후 반납 방법 변경과 배송비 (Migration 870).
 *  - 배송 반납은 수령도 배송일 때만 고를 수 있다(기존 return_delivery_restricted) — 그래서 수령 배송 예약으로 시험한다.
 *  - 결제·계약 전: 배송 반납으로 바꾸면 배송비를 총액에 더하고, 되돌리면 뺀다.
 *  - 계약 작성·발송, 결제 뒤: 배송 반납으로 바꿀 수 없다(상담채팅 안내).
 *
 * Stage DB(ezyvffjvuwmtuhpxdjrw) 라이브 테스트. fixture는 이 파일이 생성·정리한다.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_URL } from '$env/static/public'
import { approveTestCustomer } from '../helpers/approveTestCustomer'
import { ensure24hPriceRule } from '../helpers/ensure24hPriceRule'

vi.setConfig({ testTimeout: 300000, hookTimeout: 200000 })

if (PUBLIC_SUPABASE_URL.includes('vnbpmvxruyciuuaermyh')) {
  throw new Error('Production DB 에 연결된 환경입니다 — 이 시험은 Stage 전용이라 실행하지 않습니다.')
}

const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
let userId = ''
let productId = ''
let slot = 0
const couponIds: string[] = []

function nextRange(): { start: string; end: string } {
  slot += 1
  const start = new Date(Date.UTC(2047, 0, 2) + ((Date.now() % 400) * 40 + slot) * 7 * 86400000)
  const f = (d: Date) => d.toISOString().slice(0, 10)
  return { start: f(start), end: f(new Date(start.getTime() + 86400000)) }
}

beforeAll(async () => {
  const { data, error } = await admin.auth.admin.createUser({
    email: `tdd-rdf-${tag()}@example.com`, password: `Rdf-${tag()}!`, email_confirm: true,
  })
  if (error || !data.user) throw new Error(`시험 사용자 생성 실패: ${error?.message}`)
  userId = data.user.id
  await approveTestCustomer(admin, userId)

  const { data: parent, error: pe } = await admin
    .from('products').insert({ name: `[TDD-RDF] 본상품 ${tag()}`, category: 'other', is_active: true }).select('id').single()
  if (pe || !parent) throw new Error(`상품 생성 실패: ${pe?.message}`)
  productId = (parent as { id: string }).id
  await ensure24hPriceRule(admin, productId)
  for (let i = 0; i < 8; i++) {
    const { data: child, error: ce } = await admin
      .from('products').insert({ name: `[TDD-RDF] 자식${i}`, category: 'other', is_active: true, parent_product_id: productId }).select('id').single()
    if (ce || !child) throw new Error(`자식 생성 실패: ${ce?.message}`)
    await ensure24hPriceRule(admin, (child as { id: string }).id)
  }
})

async function createHold(): Promise<number> {
  const r = nextRange()
  const { data: child } = await admin.from('products').select('id').eq('parent_product_id', productId).limit(1).single()
  // eslint-disable-next-line no-restricted-syntax -- 시험 fixture: 시각·방식을 지정한 hold 를 바로 만든다
  const { data, error } = await admin
    .from('rental_reservations')
    .insert({
      user_id: userId, product_id: (child as { id: string }).id, status: 'hold', start_date: r.start, end_date: r.end,
      pickup_method: 'crazydelivery', return_method: 'visit', pickup_time: '10:00', return_time: '11:00', duration_type: '24h',
    })
    .select('id').single()
  if (error || !data) throw new Error(`hold 생성 실패: ${error?.message}`)
  return (data as { id: number }).id
}

async function submitted(couponId?: string): Promise<number> {
  const id = await createHold()
  const { error } = await admin.rpc('create_checkout_reservation_order', {
    p_user_id: userId, p_reservation_ids: [id], p_selected_coupon_ids: couponId ? [couponId] : null,
  })
  if (error) throw new Error(`신청 실패: ${error.message}`)
  return id
}

interface State { returnMethod: string | null; deliveryFee: number; finalAmount: number }
async function stateOf(id: number): Promise<State> {
  const { data: r } = await admin.from('rental_reservations').select('return_method').eq('id', id).single()
  const { data: item } = await admin.from('order_items').select('order_id').eq('reservation_id', id).single()
  const { data: o, error } = await admin
    .from('orders').select('delivery_fee, final_amount').eq('id', (item as { order_id: number }).order_id).single()
  if (error || !o) throw new Error(`주문 조회 실패: ${error?.message}`)
  const order = o as { delivery_fee: number | string | null; final_amount: number | string }
  return {
    returnMethod: (r as { return_method: string | null }).return_method,
    deliveryFee: Number(order.delivery_fee ?? 0),
    finalAmount: Number(order.final_amount),
  }
}

async function createUserCoupon(discountType: 'fixed' | 'free_shipping', value: number): Promise<string> {
  const { data: coupon, error } = await admin.from('coupons').insert({
    code: `TDD-RDF-${tag()}`, type: 'all', validity_type: 'fixed_period', discount_type: discountType, discount_value: value,
    allow_stacking: true, allow_with_points: true, is_active: true, min_purchase_amount: 0, min_rental_amount: 0,
    min_rental_days: 0, is_first_rental_only: false, is_student_only: false, is_subscription_only: false,
    is_walk_in_only: false, usage_limit: 1, usage_count: 0, total_usage_limit: null,
  }).select('id').single()
  if (error || !coupon) throw new Error(`쿠폰 생성 실패: ${error?.message}`)
  const couponId = (coupon as { id: string }).id
  couponIds.push(couponId)
  const { data: uc, error: ue } = await admin
    .from('user_coupons').insert({ user_id: userId, coupon_id: couponId, used_count: 0 }).select('id').single()
  if (ue || !uc) throw new Error(`user_coupon 생성 실패: ${ue?.message}`)
  return (uc as { id: string }).id
}

const quote = async (id: number): Promise<number> => {
  const { data, error } = await admin.rpc('quote_checkout_delivery_fee', { p_user_id: userId, p_reservation_ids: [id] })
  if (error) throw new Error(`배송비 조회 실패: ${error.message}`)
  return Number(data)
}

const change = (id: number, method: string) =>
  admin.rpc('change_reservation_return_method', { p_user_id: userId, p_reservation_id: id, p_return_method: method })

async function createContract(reservationId: number, opts: { issued?: boolean; sent?: boolean }): Promise<void> {
  const { data, error } = await admin
    .from('contracts')
    .insert({
      reservation_id: reservationId, user_id: userId, contract_type: 'rental', status: 'active',
      content_blocks: opts.issued ? [{ type: 'text', html: '<p>계약</p>' }] : [],
    })
    .select('id').single()
  if (error || !data) throw new Error(`계약 생성 실패: ${error?.message}`)
  if (opts.sent) {
    const { error: se } = await admin.from('contract_signings').insert({
      contract_id: (data as { id: string }).id, user_id: userId, token: crypto.randomUUID(), sent_at: new Date().toISOString(),
    })
    if (se) throw new Error(`발송 기록 생성 실패: ${se.message}`)
  }
}

async function expectDeliveryRejected(id: number): Promise<void> {
  const before = await stateOf(id)
  const { error } = await change(id, 'crazydelivery')
  expect(error?.message).toContain('RETURN_DELIVERY_LOCKED')
  expect(await stateOf(id)).toEqual(before)
}

afterAll(async () => {
  const { data } = await admin.from('rental_reservations').select('id').eq('user_id', userId)
  const ids = ((data ?? []) as Array<{ id: number }>).map((r) => r.id)
  if (ids.length > 0) {
    const { data: cs } = await admin.from('contracts').select('id').in('reservation_id', ids)
    const contractIds = ((cs ?? []) as Array<{ id: string }>).map((c) => c.id)
    if (contractIds.length > 0) {
      await admin.from('contract_signings').delete().in('contract_id', contractIds)
      await admin.from('contracts').delete().in('id', contractIds)
    }
    const { data: items } = await admin.from('order_items').select('order_id').in('reservation_id', ids)
    const orderIds = [...new Set(((items ?? []) as Array<{ order_id: number }>).map((o) => o.order_id))]
    await admin.from('order_items').delete().in('reservation_id', ids)
    if (orderIds.length > 0) await admin.from('orders').delete().in('id', orderIds)
    const { error } = await admin.from('rental_reservations').delete().in('id', ids)
    if (error) throw new Error(`시험 예약 삭제 실패: ${error.message}`)
  }
  if (couponIds.length > 0) {
    await admin.from('user_coupons').delete().in('coupon_id', couponIds)
    await admin.from('coupons').delete().in('id', couponIds)
  }
  await admin.auth.admin.deleteUser(userId)
  await admin.from('products').delete().eq('parent_product_id', productId)
  const { error } = await admin.from('products').delete().eq('id', productId)
  if (error) throw new Error(`시험 상품 삭제 실패: ${error.message}`)
})

describe('[TDD] 신청 후 반납 방법 변경 — 배송비', () => {
  it('RDF-1·2: 결제·계약 전에는 배송 반납이면 왕복 배송비로 바꾸고, 방문으로 되돌리면 원래대로다', async () => {
    const id = await submitted()
    const before = await stateOf(id)
    expect(before.deliveryFee).toBe(await quote(id))

    expect((await change(id, 'crazydelivery')).error).toBeNull()
    const fee = await quote(id)
    expect(fee).toBeGreaterThan(before.deliveryFee)
    expect(await stateOf(id)).toEqual({
      returnMethod: 'crazydelivery', deliveryFee: fee, finalAmount: before.finalAmount - before.deliveryFee + fee,
    })

    expect((await change(id, 'visit')).error).toBeNull()
    expect(await stateOf(id)).toEqual(before)
  })

  it('RDF-8: 정액 쿠폰을 쓴 주문은 할인을 유지한 채 배송비 차액만 늘어난다', async () => {
    const id = await submitted(await createUserCoupon('fixed', 1000))
    const before = await stateOf(id)
    expect((await change(id, 'crazydelivery')).error).toBeNull()
    const after = await stateOf(id)
    expect(after.finalAmount - before.finalAmount).toBe(after.deliveryFee - before.deliveryFee)
    expect(after.deliveryFee).toBeGreaterThan(before.deliveryFee)
  })

  it('RDF-9: 배송비 쿠폰은 늘어난 배송비까지 다시 적용된다', async () => {
    const id = await submitted(await createUserCoupon('free_shipping', 1000000))
    const before = await stateOf(id)
    expect((await change(id, 'crazydelivery')).error).toBeNull()
    const after = await stateOf(id)
    expect(after.deliveryFee).toBeGreaterThan(before.deliveryFee)
    expect(after.finalAmount).toBe(before.finalAmount)
  })

  it('RDF-3: 계약서를 보낸 뒤에는 배송 반납으로 바꿀 수 없다', async () => {
    const id = await submitted()
    await createContract(id, { issued: true, sent: true })
    await expectDeliveryRejected(id)
  })

  it('RDF-4: 작성만 하고 아직 보내지 않은 계약서가 있어도 바꿀 수 없다', async () => {
    const id = await submitted()
    await createContract(id, { issued: true })
    await expectDeliveryRejected(id)
  })

  it('RDF-5: 결제한 뒤에는 배송 반납으로 바꿀 수 없다', async () => {
    const id = await submitted()
    await admin.from('rental_reservations')
      .update({ status: 'confirmed', payment_confirmed_at: new Date().toISOString() }).eq('id', id)
    await expectDeliveryRejected(id)
  })

  it('RDF-6: 잠긴 주문도 방문 반납으로 바꾸는 것은 되고 총액은 그대로다', async () => {
    const id = await submitted()
    expect((await change(id, 'crazydelivery')).error).toBeNull()
    await createContract(id, { issued: true, sent: true })
    const before = await stateOf(id)
    expect((await change(id, 'visit')).error).toBeNull()
    expect(await stateOf(id)).toEqual({ ...before, returnMethod: 'visit' })
  })

  it('RDF-7: 신청 전 예약은 금액 없이 방법만 바뀐다', async () => {
    const id = await createHold()
    expect((await change(id, 'crazydelivery')).error).toBeNull()
    const { data } = await admin.from('rental_reservations').select('return_method').eq('id', id).single()
    expect((data as { return_method: string }).return_method).toBe('crazydelivery')
  })

  it('RDF-10: 신청과 반납 변경이 동시에 와도 배송 반납인데 배송비가 빠진 주문은 생기지 않는다', async () => {
    const results: Array<{ returnMethod: string | null; stored: number; expected: number }> = []
    for (const delayMs of [0, 20, 40, 60, 90, 120]) {
      const id = await createHold()
      const submit = admin
        .rpc('create_checkout_reservation_order', { p_user_id: userId, p_reservation_ids: [id] })
        .then((res) => res)
      const switched = new Promise((resolve) => setTimeout(resolve, delayMs)).then(() => change(id, 'crazydelivery'))
      const [submitRes] = await Promise.all([submit, switched])
      expect(submitRes.error).toBeNull()
      const state = await stateOf(id)
      results.push({ returnMethod: state.returnMethod, stored: state.deliveryFee, expected: await quote(id) })
    }
    expect(results.filter((r) => r.stored !== r.expected)).toEqual([])
  })
})
