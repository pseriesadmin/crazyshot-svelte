/**
 * TDD: 발급된 미사용 쿠폰 회수 (Migration #892) — Stage DB 라이브 통합테스트. fixture 는 이 파일이 만들고 정리한다.
 * 정책(Stephen 확정 2026-12-07): 행을 지우지 않고 회수 표시. 사용분·살아 있는 주문에 담긴 쿠폰은 회수 불가,
 * 취소·만료 주문에만 담겼던 쿠폰은 가능. 회수분은 사용·주문 담기 불가, 자동 재발급 없음. 서버 전용.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { createClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY } from '$env/static/public'

const IS_STAGE = PUBLIC_SUPABASE_URL.includes('ezyvffjvuwmtuhpxdjrw')
const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })
const anon = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false } })

let productId = ''
const cleanups: Array<() => Promise<unknown>> = []

const revoke = (ucId: string, userId: string) =>
  admin.rpc('cms_revoke_user_coupon', { p_user_coupon_id: ucId, p_user_id: userId, p_admin_id: null })

async function createUser(): Promise<string> {
  const email = `tdd-revoke-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`
  const { data, error } = await admin.auth.admin.createUser({ email, password: `T!${Math.random().toString(36).slice(2)}aA1`, email_confirm: true })
  if (error || !data.user) throw new Error(`user 생성 실패: ${error?.message}`)
  const uid = data.user.id
  cleanups.push(async () => admin.auth.admin.deleteUser(uid))
  return uid
}

async function createUserCoupon(userId: string): Promise<{ ucId: string; couponId: string }> {
  const { data: coupon, error } = await admin.from('coupons').insert({
    code: `TDD_REVOKE_${Date.now()}_${Math.random().toString(36).slice(2, 7).toUpperCase()}`,
    type: 'all', validity_type: 'fixed_period', discount_type: 'fixed', discount_value: 1000,
    allow_stacking: true, allow_with_points: true, is_active: true, min_purchase_amount: 0, min_rental_amount: 0, min_rental_days: 0,
    is_first_rental_only: false, is_student_only: false, is_subscription_only: false, is_walk_in_only: false,
    usage_limit: 0, usage_count: 0, total_usage_limit: null,
  }).select('id').single()
  if (error || !coupon) throw new Error(`쿠폰 생성 실패: ${error?.message}`)
  const couponId = (coupon as { id: string }).id
  cleanups.push(async () => admin.from('coupons').delete().eq('id', couponId))
  const { data: uc, error: ucErr } = await admin.from('user_coupons').insert({ user_id: userId, coupon_id: couponId }).select('id').single()
  if (ucErr || !uc) throw new Error(`user_coupon 생성 실패: ${ucErr?.message}`)
  const ucId = (uc as { id: string }).id
  cleanups.push(async () => admin.from('user_coupons').delete().eq('id', ucId))
  return { ucId, couponId }
}

let slot = Date.now() % 1000
async function createHold(userId: string): Promise<number> {
  slot += 1
  const start = new Date(Date.UTC(2058, 0, 1) + slot * 5 * 86400000)
  const fmt = (d: Date) => d.toISOString().slice(0, 10)
  // eslint-disable-next-line no-restricted-syntax -- 시험 전용 예약 fixture(Stage), 끝나면 삭제
  const { data, error } = await admin.from('rental_reservations').insert({
    user_id: userId, product_id: productId, start_date: fmt(start), end_date: fmt(new Date(start.getTime() + 2 * 86400000)),
    status: 'hold', pickup_method: 'visit', return_method: 'visit',
  }).select('id').single()
  if (error || !data) throw new Error(`reservation 생성 실패: ${error?.message}`)
  const id = (data as { id: number }).id
  cleanups.push(async () => admin.from('rental_reservations').delete().eq('id', id))
  return id
}

async function createOrder(userId: string, rid: number, ucId: string) {
  const res = await admin.rpc('create_reservation_order', { p_user_id: userId, p_reservation_ids: [rid], p_selected_points: 0, p_selected_coupon_ids: [ucId] })
  if (!res.error) {
    const orderId = Number((Array.isArray(res.data) ? res.data[0] : res.data)?.order_id)
    cleanups.push(async () => {
      await admin.from('order_coupons').delete().eq('order_id', orderId)
      await admin.from('order_items').delete().eq('order_id', orderId)
      await admin.from('orders').delete().eq('id', orderId)
    })
  }
  return res
}

async function row(ucId: string) {
  const { data, error } = await admin.from('user_coupons').select('revoked_at, used_at').eq('id', ucId).maybeSingle()
  if (error) throw new Error(error.message)
  return data as { revoked_at: string | null; used_at: string | null } | null
}

describe.runIf(IS_STAGE)('발급 쿠폰 회수 (Stage)', () => {
  beforeAll(async () => {
    const { data, error } = await admin.from('products').insert({ name: `[TDD-REVOKE] ${Date.now()}`, category: 'other', is_active: true }).select('id').single()
    if (error || !data) throw new Error(`상품 생성 실패: ${error?.message}`)
    productId = (data as { id: string }).id
    const { error: prErr } = await admin.from('price_rules').insert({ product_id: productId, duration_type: '24h', price: 25000, is_active: true })
    if (prErr) throw new Error(prErr.message)
  }, 60000)

  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()?.().then(undefined, () => undefined)
  }, 60000)

  afterAll(async () => {
    await admin.from('price_rules').delete().eq('product_id', productId)
    await admin.from('products').delete().eq('id', productId)
  })

  it('미사용 쿠폰을 회수하면 행은 남고 회수 시각이 기록되며, 다시 회수할 수 없다', async () => {
    const uid = await createUser()
    const { ucId } = await createUserCoupon(uid)
    expect((await revoke(ucId, uid)).data).toMatchObject({ ok: true })
    expect((await row(ucId))?.revoked_at).not.toBeNull()
    expect((await revoke(ucId, uid)).data).toMatchObject({ ok: false, error: 'ALREADY_REVOKED' })
  }, 60000)

  it('다른 고객 id 로는 회수할 수 없다', async () => {
    const uid = await createUser()
    const other = await createUser()
    const { ucId } = await createUserCoupon(uid)
    expect((await revoke(ucId, other)).data).toMatchObject({ ok: false, error: 'NOT_FOUND' })
    expect((await row(ucId))?.revoked_at).toBeNull()
  }, 60000)

  it('비로그인 키로는 실행할 수 없다', async () => {
    const uid = await createUser()
    const { ucId } = await createUserCoupon(uid)
    const res = await anon.rpc('cms_revoke_user_coupon', { p_user_coupon_id: ucId, p_user_id: uid, p_admin_id: null })
    expect(res.error?.code).toBe('42501')
    expect((await row(ucId))?.revoked_at).toBeNull()
  }, 60000)

  it('사용한 쿠폰은 회수할 수 없다', async () => {
    const uid = await createUser()
    const { ucId } = await createUserCoupon(uid)
    await admin.from('user_coupons').update({ used_at: new Date().toISOString(), used_count: 1 }).eq('id', ucId)
    expect((await revoke(ucId, uid)).data).toMatchObject({ ok: false, error: 'ALREADY_USED' })
  }, 60000)

  it('살아 있는 주문에 담긴 쿠폰은 거절, 그 주문이 취소되면 회수할 수 있다', async () => {
    const uid = await createUser()
    const { ucId } = await createUserCoupon(uid)
    const rid = await createHold(uid)
    expect((await createOrder(uid, rid, ucId)).error).toBeNull()
    expect((await revoke(ucId, uid)).data).toMatchObject({ ok: false, error: 'IN_ORDER' })
    expect((await row(ucId))?.revoked_at).toBeNull()
    const cancelled = await admin.rpc('update_reservation_status', { p_reservation_id: rid, p_new_status: 'cancelled' })
    expect(cancelled.error).toBeNull()
    expect((await revoke(ucId, uid)).data).toMatchObject({ ok: true })
  }, 90000)

  it('회수한 쿠폰은 새 주문에 담을 수 없고 사용 처리도 거절된다', async () => {
    const uid = await createUser()
    const { ucId } = await createUserCoupon(uid)
    await revoke(ucId, uid)
    const rid = await createHold(uid)
    const order = await createOrder(uid, rid, ucId)
    expect(order.error?.message ?? '').toContain('COUPON_REVOKED')
    const used = await admin.rpc('use_coupons', { p_user_id: uid, p_order_id: null, p_user_coupon_ids: [ucId] })
    expect(JSON.stringify(used.error?.message ?? used.data)).toContain('COUPON_REVOKED')
    expect((await row(ucId))?.used_at).toBeNull()
  }, 90000)

  it('회수한 쿠폰은 다시 지급해도 새로 생기지 않는다', async () => {
    const uid = await createUser()
    const { ucId, couponId } = await createUserCoupon(uid)
    await revoke(ucId, uid)
    await admin.from('user_coupons').upsert({ user_id: uid, coupon_id: couponId }, { onConflict: 'user_id,coupon_id', ignoreDuplicates: true })
    const { data } = await admin.from('user_coupons').select('id, revoked_at').eq('user_id', uid).eq('coupon_id', couponId)
    expect(data).toHaveLength(1)
    expect((data as Array<{ revoked_at: string | null }>)[0].revoked_at).not.toBeNull()
  }, 60000)
})
