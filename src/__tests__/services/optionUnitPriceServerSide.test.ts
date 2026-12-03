/**
 * set_reservation_options — 옵션 단가는 서버가 정한다.
 * 화면(브라우저)이 보낸 unit_price 가 저장·청구 금액에 그대로 들어가면 안 된다.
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
  const email = `tdd-optprice-${tag()}@example.com`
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
    .insert({ name: `[TDD-OUP] ${label} ${tag()}`, category: 'other', is_active: true })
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
    .insert({ name: `[TDD-OUP] ${label} 자식`, category: 'other', is_active: true, parent_product_id: parentId })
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

function save(client: SupabaseClient, reservationId: number, optionId: string | null, unitPrice: number) {
  return client.rpc('set_reservation_options', {
    p_reservation_id: reservationId,
    p_options: [{ option_product_id: optionId, option_name: '옵션', qty: 1, unit_price: unitPrice }],
  })
}

async function storedPrices(reservationId: number): Promise<number[]> {
  const { data } = await admin.from('reservation_options').select('unit_price').eq('reservation_id', reservationId)
  return ((data ?? []) as Array<{ unit_price: number }>).map((r) => Number(r.unit_price))
}

describe('[TDD] set_reservation_options — 옵션 단가는 서버 산출', () => {
  it('OUP-1: 연결된 유료 옵션에 낮은 단가를 보내도 상품의 24시간 요금으로 저장된다', async () => {
    const f = await fixture(true)
    const { error } = await save(f.client, f.reservationId, f.option.parentId, 100)
    expect(error).toBeNull()
    expect(await storedPrices(f.reservationId)).toEqual([PRICE])
  })

  it('OUP-2: 음수 단가를 보내도 저장되지 않는다', async () => {
    const f = await fixture(true)
    await save(f.client, f.reservationId, f.option.parentId, -100000)
    expect(await storedPrices(f.reservationId)).toEqual([PRICE])
  })

  it('OUP-3: 본상품에 연결되지 않은 상품을 새로 옵션으로 넣을 수 없다', async () => {
    const f = await fixture(false)
    await save(f.client, f.reservationId, f.option.parentId, 100)
    expect(await storedPrices(f.reservationId)).toEqual([])
  })

  it('OUP-4: 상품 id 없는 옵션 행(임의 금액)은 저장되지 않는다', async () => {
    const f = await fixture(true)
    await save(f.client, f.reservationId, null, -100000)
    expect(await storedPrices(f.reservationId)).toEqual([])
  })

  it('OUP-5: 다시 저장하면 그 시점의 현재 요금이 적용된다', async () => {
    const f = await fixture(true)
    await save(f.client, f.reservationId, f.option.parentId, PRICE)
    const { error } = await admin
      .from('price_rules')
      .update({ price: 45000 })
      .eq('product_id', f.option.parentId)
      .eq('duration_type', '24h')
    expect(error).toBeNull()
    await save(f.client, f.reservationId, f.option.parentId, PRICE)
    expect(await storedPrices(f.reservationId)).toEqual([45000])
  })

  it('OUP-6: 연결이 해제돼도 이미 담긴 옵션은 기존 단가로 유지된다', async () => {
    const f = await fixture(true)
    await save(f.client, f.reservationId, f.option.parentId, PRICE)
    await admin.from('product_option_links').delete().eq('option_product_id', f.option.parentId)
    const { error } = await save(f.client, f.reservationId, f.option.parentId, 1)
    expect(error).toBeNull()
    expect(await storedPrices(f.reservationId)).toEqual([PRICE])
  })

  it('OUP-8: 연결된 옵션에 24시간 요금이 없으면 0원으로 저장된다', async () => {
    const f = await fixture(true)
    await admin.from('price_rules').delete().eq('product_id', f.option.parentId)
    await save(f.client, f.reservationId, f.option.parentId, PRICE)
    expect(await storedPrices(f.reservationId)).toEqual([0])
  })

  it('OUP-9: 연결이 보관 처리(deleted_at)돼도 이미 담긴 옵션은 기존 단가로 유지된다', async () => {
    const f = await fixture(true)
    await save(f.client, f.reservationId, f.option.parentId, PRICE)
    const { error } = await admin
      .from('product_option_links')
      .update({ deleted_at: new Date().toISOString() })
      .eq('option_product_id', f.option.parentId)
    expect(error).toBeNull()
    await save(f.client, f.reservationId, f.option.parentId, 1)
    expect(await storedPrices(f.reservationId)).toEqual([PRICE])
  })

  it('OUP-7: 합산 금액에도 서버 단가가 쓰인다', async () => {
    const f = await fixture(true)
    await save(f.client, f.reservationId, f.option.parentId, 0)
    // 요금 계산에는 일정이 필요하다
    await admin
      .from('rental_reservations')
      .update({ start_date: '2039-03-01', end_date: '2039-03-02', duration_type: '24h', pickup_time: '10:00', return_time: '10:00' })
      .eq('id', f.reservationId)
    const { data, error } = await admin.rpc('compute_reservation_line_amount', { p_reservation_id: f.reservationId })
    expect(error).toBeNull()
    const row = (data as Array<{ options_fee: number }> | null)?.[0]
    expect(Number(row?.options_fee)).toBe(PRICE)
  })
})
