/**
 * 옵션 저장 보호(Migration #863) — 신청 후 변경 차단 · 같은 옵션 줄 합산 · 해제 옵션 수량 상한 · 재신청 시 옵션 이동.
 *
 * Stage DB(ezyvffjvuwmtuhpxdjrw) 라이브 테스트. fixture는 이 파일이 생성·정리한다.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY } from '$env/static/public'
import { approveTestCustomer } from '../helpers/approveTestCustomer'

const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

type Cleanup = () => Promise<void>
const sessionCleanups: Cleanup[] = []
const productCleanups: Cleanup[] = []
// 예약이 상품을 참조하므로 예약(사용자)을 먼저 지우고 상품을 지운다
afterEach(async () => {
  for (const list of [sessionCleanups, productCleanups]) {
    while (list.length) {
      const fn = list.pop()
      if (fn) await fn()
    }
  }
}, 60000)

const PRICE = 30000
const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`

async function createSession(): Promise<SupabaseClient> {
  const email = `tdd-optguard-${tag()}@example.com`
  const password = 'Test1234!'
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true })
  if (error || !data.user) throw new Error(`임시 사용자 생성 실패: ${error?.message}`)
  const userId = data.user.id
  await approveTestCustomer(admin, userId)
  const asUser = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY)
  const { error: signInErr } = await asUser.auth.signInWithPassword({ email, password })
  if (signInErr) throw new Error(`임시 사용자 로그인 실패: ${signInErr.message}`)
  sessionCleanups.push(async () => {
    await admin.from('rental_reservations').delete().eq('user_id', userId)
    await admin.auth.admin.deleteUser(userId)
  })
  return asUser
}

async function makeProduct(label: string, price: number | null): Promise<{ parentId: string; childId: string }> {
  const { data: parent, error } = await admin
    .from('products')
    .insert({ name: `[TDD-OSG] ${label} ${tag()}`, category: 'other', is_active: true })
    .select('id')
    .single()
  if (error || !parent) throw new Error(`부모상품 생성 실패: ${error?.message}`)
  const parentId = (parent as { id: string }).id
  productCleanups.push(async () => {
    await admin.from('reservation_options').delete().eq('option_product_id', parentId)
    await admin.from('product_option_links').delete().or(`product_id.eq.${parentId},option_product_id.eq.${parentId}`)
    await admin.from('products').delete().eq('parent_product_id', parentId)
    const { error: removeError } = await admin.from('products').delete().eq('id', parentId)
    if (removeError) throw new Error(`시험 상품 삭제 실패: ${removeError.message}`)
  })
  const { data: child, error: childError } = await admin
    .from('products')
    .insert({ name: `[TDD-OSG] ${label} 자식`, category: 'other', is_active: true, parent_product_id: parentId })
    .select('id')
    .single()
  if (childError || !child) throw new Error(`자식상품 생성 실패: ${childError?.message}`)
  if (price !== null) {
    const { error: priceError } = await admin
      .from('price_rules')
      .insert({ product_id: parentId, duration_type: '24h', price, is_active: true })
    if (priceError) throw new Error(`요금 생성 실패: ${priceError.message}`)
  }
  return { parentId, childId: (child as { id: string }).id }
}

/** 본상품 draft 예약 + (연결 여부를 고를 수 있는) 정가 PRICE 옵션 */
async function fixture(linked: boolean) {
  const client = await createSession()
  const main = await makeProduct('본상품', 50000)
  const option = await makeProduct('옵션', PRICE)
  if (linked) {
    const { error } = await admin
      .from('product_option_links')
      .insert({ product_id: main.parentId, option_product_id: option.parentId, display_order: 0 })
    if (error) throw new Error(`옵션 연결 실패: ${error.message}`)
  }
  const { data, error } = await client.rpc('create_draft_reservation', { p_product_id: main.parentId })
  const row = (data as Array<{ success: boolean; reservation_id: number | null; error_message: string | null }> | null)?.[0]
  if (error || !row?.success || row.reservation_id == null) {
    throw new Error(`draft 생성 실패: ${error?.message ?? row?.error_message}`)
  }
  return { client, main, option, reservationId: row.reservation_id }
}

/** 옵션 재고(자식)를 count 개 더 만든다 */
async function addUnits(parentId: string, count: number): Promise<void> {
  const rows = Array.from({ length: count }, (_, i) => ({
    name: `[TDD-OSG] 재고 ${i}`, category: 'other', is_active: true, parent_product_id: parentId,
  }))
  const { error } = await admin.from('products').insert(rows)
  if (error) throw new Error(`재고 생성 실패: ${error.message}`)
}

async function markSubmitted(client: SupabaseClient, reservationId: number, productId: string): Promise<void> {
  const userId = (await client.auth.getUser()).data.user!.id
  const { data, error } = await admin
    .from('orders')
    .insert({ order_key: `tdd-osg-${tag()}`, user_id: userId, total_amount: 0, final_amount: 0 })
    .select('id')
    .single()
  if (error || !data) throw new Error(`주문 생성 실패: ${error?.message}`)
  const orderId = (data as { id: number }).id
  // 예약보다 먼저 지워야 하므로 sessionCleanups 뒤에 넣는다(뒤에 넣은 것이 먼저 실행)
  sessionCleanups.push(async () => {
    await admin.from('order_items').delete().eq('order_id', orderId)
    await admin.from('orders').delete().eq('id', orderId)
  })
  const { error: itemError } = await admin
    .from('order_items')
    .insert({ order_id: orderId, reservation_id: reservationId, product_id: productId, quantity: 1, unit_price: 0, line_total: 0 })
  if (itemError) throw new Error(`주문 항목 생성 실패: ${itemError.message}`)
}

function saveRows(client: SupabaseClient, reservationId: number, optionId: string, quantities: number[]) {
  return client.rpc('set_reservation_options', {
    p_reservation_id: reservationId,
    p_options: quantities.map((qty) => ({ option_product_id: optionId, option_name: '옵션', qty, unit_price: 0 })),
  })
}

async function storedRows(reservationId: number): Promise<Array<{ qty: number; unit_price: number }>> {
  const { data } = await admin.from('reservation_options').select('qty, unit_price').eq('reservation_id', reservationId)
  return ((data ?? []) as Array<{ qty: number; unit_price: number }>).map((r) => ({ qty: Number(r.qty), unit_price: Number(r.unit_price) }))
}

async function markHold(reservationId: number): Promise<void> {
  const day = new Date(Date.UTC(2041, 0, 1) + Math.floor(Math.random() * 3000) * 86400000).toISOString().slice(0, 10)
  const { error } = await admin
    .from('rental_reservations')
    .update({ status: 'hold', start_date: day, end_date: day, duration_type: '24h' })
    .eq('id', reservationId)
  if (error) throw new Error(`hold 전환 실패: ${error.message}`)
}

describe('[TDD] 옵션 저장 보호', () => {
  it('OSG-1: 주문에 올라간(신청 완료) 예약은 옵션을 바꿀 수 없다', async () => {
    const f = await fixture(true)
    await saveRows(f.client, f.reservationId, f.option.parentId, [1])
    await markSubmitted(f.client, f.reservationId, f.main.parentId)
    const { error } = await saveRows(f.client, f.reservationId, f.option.parentId, [0])
    expect(error?.message ?? '').toContain('ORDER_ALREADY_SUBMITTED')
    expect(await storedRows(f.reservationId)).toEqual([{ qty: 1, unit_price: PRICE }])
  })

  it('OSG-2: 같은 옵션을 여러 줄로 보내면 합산해 재고를 검사한다', async () => {
    const f = await fixture(true)
    const { error } = await saveRows(f.client, f.reservationId, f.option.parentId, [1, 1])
    expect(error?.message ?? '').toContain('OPTION_STOCK_EXCEEDED')
    expect(await storedRows(f.reservationId)).toEqual([])
  })

  it('OSG-3: 재고 안이면 여러 줄은 한 줄로 합쳐 저장된다', async () => {
    const f = await fixture(true)
    await addUnits(f.option.parentId, 2)
    const { error } = await saveRows(f.client, f.reservationId, f.option.parentId, [1, 2])
    expect(error).toBeNull()
    expect(await storedRows(f.reservationId)).toEqual([{ qty: 3, unit_price: PRICE }])
  })

  it('OSG-4: 연결이 해제된 기존 옵션은 수량을 늘릴 수 없고 줄일 수는 있다', async () => {
    const f = await fixture(true)
    await addUnits(f.option.parentId, 4)
    await saveRows(f.client, f.reservationId, f.option.parentId, [2])
    await admin.from('product_option_links').delete().eq('option_product_id', f.option.parentId)
    await saveRows(f.client, f.reservationId, f.option.parentId, [5])
    expect(await storedRows(f.reservationId)).toEqual([{ qty: 2, unit_price: PRICE }])
    await saveRows(f.client, f.reservationId, f.option.parentId, [1])
    expect(await storedRows(f.reservationId)).toEqual([{ qty: 1, unit_price: PRICE }])
  })

  it('OSG-5: 재신청 이동은 해제된 옵션도 수량·단가 그대로 새 예약으로 옮긴다', async () => {
    const f = await fixture(true)
    await saveRows(f.client, f.reservationId, f.option.parentId, [1])
    await markHold(f.reservationId)
    await admin.from('product_option_links').delete().eq('option_product_id', f.option.parentId)
    const { data } = await f.client.rpc('create_draft_reservation', { p_product_id: f.main.parentId })
    const newId = (data as Array<{ reservation_id: number }>)[0].reservation_id
    await markHold(newId)
    const userId = (await f.client.auth.getUser()).data.user!.id

    const { error } = await admin.rpc('move_reservation_options', { p_user_id: userId, p_old_reservation_id: f.reservationId, p_new_reservation_id: newId })

    expect(error).toBeNull()
    expect(await storedRows(newId)).toEqual([{ qty: 1, unit_price: PRICE }])
    expect(await storedRows(f.reservationId)).toEqual([])
  })

  it('OSG-6: 이동 함수는 고객이 직접 부를 수 없고, 남의 예약이나 신청된 예약은 옮기지 않는다', async () => {
    const f = await fixture(true)
    await saveRows(f.client, f.reservationId, f.option.parentId, [1])
    await markHold(f.reservationId)
    const userId = (await f.client.auth.getUser()).data.user!.id
    const { data } = await f.client.rpc('create_draft_reservation', { p_product_id: f.main.parentId })
    const newId = (data as Array<{ reservation_id: number }>)[0].reservation_id
    await markHold(newId)
    const args = { p_user_id: userId, p_old_reservation_id: f.reservationId, p_new_reservation_id: newId }

    const direct = await f.client.rpc('move_reservation_options', args)
    expect(direct.error?.code).toBe('42501')

    const other = await admin.rpc('move_reservation_options', { ...args, p_user_id: '00000000-0000-0000-0000-000000000000' })
    expect(other.error?.message ?? '').toContain('RESERVATION_NOT_MOVABLE')

    await markSubmitted(f.client, f.reservationId, f.main.parentId)
    const submitted = await admin.rpc('move_reservation_options', args)
    expect(submitted.error?.message ?? '').toContain('RESERVATION_NOT_MOVABLE')
    expect(await storedRows(f.reservationId)).toHaveLength(1)
  })
})
