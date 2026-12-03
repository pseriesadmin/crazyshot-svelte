/**
 * 쿠폰·포인트가 대가 없이 반영되지 않게 한다.
 *  - #871: 선택 쿠폰이 하나도 남지 않으면 이전 쿠폰 기록·할인을 지운다.
 *  - #872: 0원 판매 확정은 쿠폰·포인트 소진이 함께 성공할 때만 된다.
 *
 * Stage DB(ezyvffjvuwmtuhpxdjrw) 라이브 테스트.
 */
import { describe, it, expect, afterAll, vi } from 'vitest'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY } from '$env/static/public'
import { approveTestCustomer } from '../helpers/approveTestCustomer'

vi.setConfig({ testTimeout: 200000, hookTimeout: 200000 })

if (PUBLIC_SUPABASE_URL.includes('vnbpmvxruyciuuaermyh')) {
  throw new Error('Production DB 에 연결된 환경입니다 — 이 시험은 Stage 전용이라 실행하지 않습니다.')
}

const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
const userIds: string[] = []
const productIds: string[] = []
const couponIds: string[] = []
const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
const PRICE = 30000

interface Session { client: SupabaseClient; userId: string }

async function createUser(points = 0): Promise<Session> {
  const email = `tdd-crf-${tag()}@example.com`
  const password = 'Test1234!'
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true })
  if (error || !data.user) throw new Error(`시험 사용자 생성 실패: ${error?.message}`)
  userIds.push(data.user.id)
  await approveTestCustomer(admin, data.user.id)
  if (points > 0) await admin.from('user_profiles').update({ points }).eq('id', data.user.id)
  const client = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY)
  const { error: signInError } = await client.auth.signInWithPassword({ email, password })
  if (signInError) throw new Error(`시험 사용자 로그인 실패: ${signInError.message}`)
  return { client, userId: data.user.id }
}

let slot = 0
const slotBase = Date.now() % 500
async function createSaleHold(s: Session): Promise<number> {
  const base = { category: 'other', is_active: true, sale_only: true, sale_price: PRICE }
  const { data: parent, error } = await admin.from('products').insert({ ...base, name: `[TDD-CRF] ${tag()}` }).select('id').single()
  if (error || !parent) throw new Error(`부모상품 생성 실패: ${error?.message}`)
  const parentId = (parent as { id: string }).id
  productIds.push(parentId)
  const { error: childError } = await admin.from('products').insert({ ...base, name: `[TDD-CRF] 자식 ${tag()}`, parent_product_id: parentId })
  if (childError) throw new Error(`자식상품 생성 실패: ${childError.message}`)
  slot += 1
  const day = new Date(Date.UTC(2048, 0, 2) + (slotBase * 50 + slot) * 3 * 86400000).toISOString().slice(0, 10)
  const { data, error: holdError } = await s.client.rpc('create_hold_reservation', {
    p_product_id: parentId, p_start_date: day, p_end_date: day, p_pickup_method: 'visit', p_return_method: 'visit',
  })
  const row = (data as Array<{ success: boolean; reservation_id: number | null; error_message: string | null }> | null)?.[0]
  if (holdError || !row?.success || row.reservation_id == null) throw new Error(`hold 생성 실패: ${holdError?.message ?? row?.error_message}`)
  const { error: updateError } = await admin.from('rental_reservations').update({ duration_type: 'purchase' }).eq('id', row.reservation_id)
  if (updateError) throw new Error(`예약 조건 설정 실패: ${updateError.message}`)
  return row.reservation_id
}

/** 판매가 전액을 덮는 정액 쿠폰을 사용자에게 발급한다 */
async function giveCoupon(userId: string, used = false): Promise<string> {
  const { data, error } = await admin.from('coupons').insert({
    code: `TDD_CRF_${tag()}`, type: 'all', validity_type: 'fixed_period', discount_type: 'fixed', discount_value: PRICE,
    allow_stacking: true, allow_with_points: true, is_active: true, usage_limit: 1,
  }).select('id').single()
  if (error || !data) throw new Error(`쿠폰 생성 실패: ${error?.message}`)
  const couponId = (data as { id: string }).id
  couponIds.push(couponId)
  const { data: uc, error: ucError } = await admin.from('user_coupons')
    .insert({ user_id: userId, coupon_id: couponId, used_count: used ? 1 : 0, used_at: used ? new Date().toISOString() : null })
    .select('id').single()
  if (ucError || !uc) throw new Error(`쿠폰 발급 실패: ${ucError?.message}`)
  return (uc as { id: string }).id
}

async function checkout(userId: string, id: number, opts: { coupons?: string[] | null; points?: number } = {}) {
  const { data, error } = await admin.rpc('create_checkout_reservation_order', {
    p_user_id: userId, p_reservation_ids: [id], p_selected_points: opts.points ?? 0,
    p_selected_coupon_ids: opts.coupons ?? null,
  })
  if (error) throw new Error(`주문 생성 실패: ${error.message}`)
  return (data as Array<{ order_id: number; final_amount: number }>)[0]
}

async function orderState(orderId: number) {
  const { data } = await admin.from('orders').select('final_amount, coupon_discount_amount').eq('id', orderId).single()
  const { count } = await admin.from('order_coupons').select('order_id', { count: 'exact', head: true }).eq('order_id', orderId)
  const o = data as { final_amount: number; coupon_discount_amount: number | null }
  return { final: Number(o.final_amount), couponDiscount: Number(o.coupon_discount_amount ?? 0), couponRows: count ?? 0 }
}

async function confirmFree(userId: string, orderId: number, id: number) {
  return admin.rpc('confirm_free_sale_order', { p_user_id: userId, p_order_id: orderId, p_reservation_ids: [id] })
}

async function reservation(id: number) {
  const { data } = await admin.from('rental_reservations').select('status, payment_confirmed_at').eq('id', id).single()
  return data as { status: string; payment_confirmed_at: string | null }
}

async function balance(userId: string): Promise<number> {
  const { data } = await admin.from('user_profiles').select('points').eq('id', userId).single()
  return Number((data as { points: number }).points)
}

afterAll(async () => {
  for (const userId of userIds) {
    const { data } = await admin.from('rental_reservations').select('id').eq('user_id', userId)
    const ids = ((data ?? []) as Array<{ id: number }>).map((r) => r.id)
    if (ids.length > 0) {
      const { data: items } = await admin.from('order_items').select('order_id').in('reservation_id', ids)
      await admin.from('order_items').delete().in('reservation_id', ids)
      const orderIds = [...new Set(((items ?? []) as Array<{ order_id: number }>).map((i) => i.order_id))]
      if (orderIds.length > 0) {
        await admin.from('order_coupons').delete().in('order_id', orderIds)
        await admin.from('orders').delete().in('id', orderIds)
      }
      await admin.from('rental_reservations').delete().in('id', ids)
    }
    await admin.from('user_coupons').delete().eq('user_id', userId)
    await admin.from('point_transactions').delete().eq('user_id', userId)
    await admin.auth.admin.deleteUser(userId)
  }
  if (couponIds.length > 0) await admin.from('coupons').delete().in('id', couponIds)
  for (const id of productIds) {
    await admin.from('products').delete().eq('parent_product_id', id)
    await admin.from('products').delete().eq('id', id)
  }
})

describe('[TDD] 남은 쿠폰이 없으면 이전 할인도 지운다 (#871)', () => {
  it.each([
    ['CR-1: 쿠폰 목록을 보내지 않고 다시 신청(서버가 전부 제외한 경우)', null],
    ['CR-2: 빈 목록으로 다시 신청', [] as string[]],
  ])('%s', async (_name, again) => {
    const s = await createUser()
    const id = await createSaleHold(s)
    const used = await giveCoupon(s.userId, true)
    const first = await checkout(s.userId, id, { coupons: [used] })
    const before = await orderState(first.order_id)
    expect(before.couponRows).toBe(1)

    await checkout(s.userId, id, { coupons: again })
    const after = await orderState(first.order_id)
    expect(after).toEqual({ final: PRICE, couponDiscount: 0, couponRows: 0 })

    // 이후의 재계산(반납 방법 변경 등)에서도 되살아나지 않는다
    await admin.rpc('sync_order_after_composition_change', { p_order_id: first.order_id })
    expect(await orderState(first.order_id)).toEqual(after)
  })
})

describe('[TDD] 0원 확정은 쿠폰·포인트 소진과 함께 (#872)', () => {
  it('FC-1: 같은 쿠폰으로 두 번째 0원 주문은 확정되지 않는다', async () => {
    const s = await createUser()
    const coupon = await giveCoupon(s.userId)
    const a = await createSaleHold(s)
    const b = await createSaleHold(s)
    const orderA = await checkout(s.userId, a, { coupons: [coupon] })
    const orderB = await checkout(s.userId, b, { coupons: [coupon] })
    expect([Number(orderA.final_amount), Number(orderB.final_amount)]).toEqual([0, 0])

    const first = await confirmFree(s.userId, orderA.order_id, a)
    expect(first.error).toBeNull()
    const second = await confirmFree(s.userId, orderB.order_id, b)
    expect(second.error?.message).toContain('COUPON_STACK_REJECTED')
    expect(await reservation(b)).toEqual({ status: 'hold', payment_confirmed_at: null })
    expect((await reservation(a)).status).toBe('confirmed')
  })

  it('FC-2: 같은 포인트로 두 번째 0원 주문은 확정되지 않는다', async () => {
    const s = await createUser(PRICE)
    const a = await createSaleHold(s)
    const b = await createSaleHold(s)
    const orderA = await checkout(s.userId, a, { points: PRICE })
    const orderB = await checkout(s.userId, b, { points: PRICE })
    expect([Number(orderA.final_amount), Number(orderB.final_amount)]).toEqual([0, 0])

    const first = await confirmFree(s.userId, orderA.order_id, a)
    expect(first.error).toBeNull()
    expect(await balance(s.userId)).toBe(0)
    const second = await confirmFree(s.userId, orderB.order_id, b)
    expect(second.error?.message).toContain('POINTS_REJECTED')
    expect(await reservation(b)).toEqual({ status: 'hold', payment_confirmed_at: null })
  })

  it('FC-3: 확정하면 같은 호출에서 쿠폰이 소진되고, 호출부가 다시 소진하지 않게 빈 값을 돌려준다', async () => {
    const s = await createUser()
    const coupon = await giveCoupon(s.userId)
    const id = await createSaleHold(s)
    const order = await checkout(s.userId, id, { coupons: [coupon] })
    const { data, error } = await confirmFree(s.userId, order.order_id, id)
    expect(error).toBeNull()
    expect(data).toEqual([{ selected_points: 0, user_coupon_ids: [] }])
    const { data: uc } = await admin.from('user_coupons').select('used_at, order_id').eq('id', coupon).single()
    expect((uc as { order_id: number }).order_id).toBe(order.order_id)
    expect((await orderState(order.order_id)).final).toBe(0)
  })

  it('FC-4: 이미 사용한 쿠폰만으로 만든 0원 주문은 확정되지 않는다', async () => {
    const s = await createUser()
    const used = await giveCoupon(s.userId, true)
    const id = await createSaleHold(s)
    const order = await checkout(s.userId, id, { coupons: [used] })
    expect(Number(order.final_amount)).toBe(0)
    const res = await confirmFree(s.userId, order.order_id, id)
    expect(res.error?.message).toContain('COUPON_STACK_REJECTED')
    expect(await reservation(id)).toEqual({ status: 'hold', payment_confirmed_at: null })
  })
})
