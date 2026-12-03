/**
 * 계약서 0원 결제 확정과 접수한 예약 빼기의 서버 방어 (2026-12-03)
 *  - #873: 0원 확정은 서명 뒤에만, 쿠폰·포인트 소진이 함께 성공할 때만 된다.
 *  - remove-item: 이미 접수한(주문에 연결된) 예약은 장바구니에서 취소할 수 없다.
 *
 * Stage DB(ezyvffjvuwmtuhpxdjrw) 라이브 테스트. fixture는 이 파일이 만들고 정리한다.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY } from '$env/static/public'
import { POST as signContract } from '../../routes/api/contracts/[token]/sign/+server'
import { POST as payMock } from '../../routes/api/contracts/[token]/pay-mock/+server'
import { POST as removeItem } from '../../routes/api/checkout/remove-item/+server'
import { ensure24hPriceRule } from '../helpers/ensure24hPriceRule'

vi.setConfig({ testTimeout: 200000, hookTimeout: 200000 })

if (PUBLIC_SUPABASE_URL.includes('vnbpmvxruyciuuaermyh')) {
  throw new Error('Production DB 에 연결된 환경입니다 — 이 시험은 Stage 전용이라 실행하지 않습니다.')
}

const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
const userIds: string[] = []
const couponIds: string[] = []
let productId = ''
const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`

beforeAll(async () => {
  const { data, error } = await admin.from('products').insert({
    category: 'other', name: `[TDD-CFG] ${tag()}`, is_active: true,
  }).select('id').single()
  if (error || !data) throw new Error(`시험 상품 생성 실패: ${error?.message}`)
  productId = (data as { id: string }).id
  await ensure24hPriceRule(admin, productId)
})

async function createUser(): Promise<string> {
  const { data, error } = await admin.auth.admin.createUser({
    email: `tdd-cfg-${tag()}@example.com`, password: 'Test1234!', email_confirm: true,
  })
  if (error || !data.user) throw new Error(`시험 사용자 생성 실패: ${error?.message}`)
  userIds.push(data.user.id)
  return data.user.id
}

let slot = 0
const slotBase = Date.now() % 500
async function createHold(userId: string): Promise<number> {
  slot += 1
  const start = new Date(Date.UTC(2051, 0, 1) + (slotBase * 50 + slot) * 5 * 86400000)
  const end = new Date(start.getTime() + 86400000)
  const { data, error } = await admin.from('rental_reservations').insert({
    user_id: userId, product_id: productId, status: 'hold', pickup_method: 'visit', return_method: 'visit',
    start_date: start.toISOString().slice(0, 10), end_date: end.toISOString().slice(0, 10),
  }).select('id').single()
  if (error || !data) throw new Error(`예약 생성 실패: ${error?.message}`)
  return (data as { id: number }).id
}

/** 1회용 정액 쿠폰 — 기본값은 결제금액 전체를 덮는다 */
async function giveCoupon(userId: string, value = 10000000): Promise<string> {
  const { data, error } = await admin.from('coupons').insert({
    code: `TDD_CFG_${tag()}`, type: 'all', validity_type: 'fixed_period', discount_type: 'fixed', discount_value: value,
    allow_stacking: true, allow_with_points: true, is_active: true, usage_limit: 1,
  }).select('id').single()
  if (error || !data) throw new Error(`쿠폰 생성 실패: ${error?.message}`)
  const couponId = (data as { id: string }).id
  couponIds.push(couponId)
  const { data: uc, error: ucError } = await admin.from('user_coupons')
    .insert({ user_id: userId, coupon_id: couponId, used_count: 0 }).select('id').single()
  if (ucError || !uc) throw new Error(`쿠폰 발급 실패: ${ucError?.message}`)
  return (uc as { id: string }).id
}

async function createOrder(userId: string, reservationId: number, userCouponId?: string): Promise<{ orderId: number; final: number }> {
  const { error } = await admin.rpc('create_reservation_order', {
    p_user_id: userId, p_reservation_ids: [reservationId],
    p_selected_coupon_ids: userCouponId ? [userCouponId] : null,
  })
  if (error) throw new Error(`주문 생성 실패: ${error.message}`)
  const { data: item } = await admin.from('order_items').select('order_id').eq('reservation_id', reservationId).single()
  const orderId = (item as { order_id: number }).order_id
  const { data: order } = await admin.from('orders').select('final_amount').eq('id', orderId).single()
  return { orderId, final: Number((order as { final_amount: number | string }).final_amount) }
}

async function createSentContract(userId: string, reservationId: number): Promise<string> {
  const { data: contract, error } = await admin.from('contracts')
    .insert({ reservation_id: reservationId, user_id: userId, contract_type: 'rental', status: 'active' })
    .select('id').single()
  if (error || !contract) throw new Error(`계약 생성 실패: ${error?.message}`)
  const { data: signing, error: sErr } = await admin.from('contract_signings')
    .insert({ contract_id: (contract as { id: string }).id, user_id: userId, sent_at: new Date().toISOString() })
    .select('token').single()
  if (sErr || !signing) throw new Error(`서명 요청 생성 실패: ${sErr?.message}`)
  return (signing as { token: string }).token
}

async function sign(token: string): Promise<void> {
  const request = new Request(`http://localhost/api/contracts/${token}/sign`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      signature_data: 'data:image/png;base64,AAAA', stroke_count: 3,
      consents: [{ key: 'contract', checked: true }, { key: 'privacy', checked: true }, { key: 'terms_copy', checked: true }],
    }),
  })
  const res = await signContract({ params: { token }, request, getClientAddress: () => '127.0.0.1' } as unknown as Parameters<typeof signContract>[0])
  if (res.status >= 400) throw new Error(`서명 실패: ${res.status}`)
}

async function pay(token: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const request = new Request(`http://localhost/api/contracts/${token}/pay-mock`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  })
  const res = await payMock({ params: { token }, request } as unknown as Parameters<typeof payMock>[0])
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

async function remove(userId: string, reservationId: number): Promise<{ status: number; body: Record<string, unknown> }> {
  const request = new Request('http://localhost/api/checkout/remove-item', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reservationId }),
  })
  const locals = { safeGetSession: async () => ({ session: { user: { id: userId } } }) }
  const res = await removeItem({ request, locals } as unknown as Parameters<typeof removeItem>[0])
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

async function reservation(id: number) {
  const { data } = await admin.from('rental_reservations').select('status, payment_confirmed_at').eq('id', id).single()
  return data as { status: string; payment_confirmed_at: string | null }
}

async function coupon(id: string) {
  const { data } = await admin.from('user_coupons').select('used_at, order_id').eq('id', id).single()
  return data as { used_at: string | null; order_id: number | null }
}

afterAll(async () => {
  for (const userId of userIds) {
    const { data } = await admin.from('rental_reservations').select('id').eq('user_id', userId)
    const ids = ((data ?? []) as Array<{ id: number }>).map((r) => r.id)
    await admin.from('contract_signings').delete().eq('user_id', userId)
    await admin.from('contracts').delete().eq('user_id', userId)
    if (ids.length > 0) {
      const { data: items } = await admin.from('order_items').select('order_id').in('reservation_id', ids)
      await admin.from('order_items').delete().in('reservation_id', ids)
      const orderIds = [...new Set(((items ?? []) as Array<{ order_id: number }>).map((i) => i.order_id))]
      await admin.from('user_coupons').delete().eq('user_id', userId)
      if (orderIds.length > 0) {
        await admin.from('order_coupons').delete().in('order_id', orderIds)
        await admin.from('orders').delete().in('id', orderIds)
      }
      await admin.from('rental_reservations').delete().in('id', ids)
    }
    await admin.from('point_transactions').delete().eq('user_id', userId)
    await admin.from('user_coupons').delete().eq('user_id', userId)
    await admin.auth.admin.deleteUser(userId)
  }
  if (couponIds.length > 0) await admin.from('coupons').delete().in('id', couponIds)
  if (productId) {
    await admin.from('price_rules').delete().eq('product_id', productId)
    await admin.from('products').delete().eq('id', productId)
  }
})

describe('[TDD] 계약서 0원 결제 확정 (#873)', () => {
  it('CF-1: 서명 전에는 결제 요청이 거절되고 아무것도 기록되지 않는다', async () => {
    const userId = await createUser()
    const id = await createHold(userId)
    const uc = await giveCoupon(userId)
    const order = await createOrder(userId, id, uc)
    expect(order.final).toBe(0)
    const token = await createSentContract(userId, id)

    const res = await pay(token)
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('NOT_SIGNED')
    expect(await reservation(id)).toEqual({ status: 'hold', payment_confirmed_at: null })
    expect((await coupon(uc)).used_at).toBeNull()
  })

  it('CF-2: 서명 뒤 결제하면 확정과 함께 쿠폰이 사용 처리된다', async () => {
    const userId = await createUser()
    const id = await createHold(userId)
    const uc = await giveCoupon(userId)
    const order = await createOrder(userId, id, uc)
    const token = await createSentContract(userId, id)
    await sign(token)

    const res = await pay(token)
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ confirmed: true, couponUsed: true })
    expect((await reservation(id)).status).toBe('confirmed')
    expect(await coupon(uc)).toMatchObject({ order_id: order.orderId })
    expect((await coupon(uc)).used_at).not.toBeNull()
  })

  it('CF-3: 같은 쿠폰으로 만든 두 번째 0원 주문은 확정되지 않는다', async () => {
    const userId = await createUser()
    const a = await createHold(userId)
    const b = await createHold(userId)
    const uc = await giveCoupon(userId)
    expect((await createOrder(userId, a, uc)).final).toBe(0)
    expect((await createOrder(userId, b, uc)).final).toBe(0)
    const tokenA = await createSentContract(userId, a)
    const tokenB = await createSentContract(userId, b)
    await sign(tokenA)
    await sign(tokenB)

    expect((await pay(tokenA)).status).toBe(200)
    const second = await pay(tokenB)
    expect(second.status).toBe(409)
    expect(second.body.code).toBe('COUPON_REJECTED')
    expect(await reservation(b)).toEqual({ status: 'hold', payment_confirmed_at: null })
  })

  it('CF-5: 쿠폰과 함께 쓴 포인트가 신청 뒤 부족해지면 주문 금액을 다시 맞추고 확정하지 않는다', async () => {
    const userId = await createUser()
    const id = await createHold(userId)
    const uc = await giveCoupon(userId, 1000)
    await admin.from('user_profiles').update({ points: 10000000 }).eq('id', userId)
    const { error } = await admin.rpc('create_reservation_order', {
      p_user_id: userId, p_reservation_ids: [id], p_selected_coupon_ids: [uc], p_selected_points: 10000000,
    })
    expect(error).toBeNull()
    const { data: item } = await admin.from('order_items').select('order_id').eq('reservation_id', id).single()
    const orderId = (item as { order_id: number }).order_id
    const before = await admin.from('orders').select('final_amount, selected_points').eq('id', orderId).single()
    expect(Number((before.data as { final_amount: number }).final_amount)).toBe(0)
    expect(Number((before.data as { selected_points: number }).selected_points)).toBeGreaterThan(0)
    const token = await createSentContract(userId, id)
    await sign(token)
    await admin.from('user_profiles').update({ points: 0 }).eq('id', userId)

    const res = await pay(token)
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('POINTS_ADJUSTED')
    const after = await admin.from('orders').select('final_amount').eq('id', orderId).single()
    expect(Number((after.data as { final_amount: number }).final_amount)).toBeGreaterThan(0)
    expect(await reservation(id)).toEqual({ status: 'hold', payment_confirmed_at: null })
    expect((await coupon(uc)).used_at).toBeNull()
  })

  it('CF-4: 확정 함수는 고객 권한으로 직접 부를 수 없다', async () => {
    const anon = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY)
    const { error } = await anon.rpc('confirm_free_contract_order', { p_reservation_id: 1, p_fallback_coupon_ids: [] })
    expect(error?.code).toBe('42501')
  })
})

describe('[TDD] 접수한 예약은 장바구니에서 뺄 수 없다', () => {
  it('RI-1: 주문에 연결된 예약은 거절되고 상태와 주문 금액이 그대로다', async () => {
    const userId = await createUser()
    const id = await createHold(userId)
    const order = await createOrder(userId, id)

    const res = await remove(userId, id)
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('ALREADY_SUBMITTED')
    expect((await reservation(id)).status).toBe('hold')
    const { data } = await admin.from('orders').select('final_amount').eq('id', order.orderId).single()
    expect(Number((data as { final_amount: number | string }).final_amount)).toBe(order.final)
  })

  it('RI-2: 접수 전 예약은 지금처럼 뺄 수 있다', async () => {
    const userId = await createUser()
    const id = await createHold(userId)
    const res = await remove(userId, id)
    expect(res.status).toBe(200)
    expect((await reservation(id)).status).toBe('cancelled')
  })
})
