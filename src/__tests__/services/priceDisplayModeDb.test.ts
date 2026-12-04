/**
 * 요금 대체 표기 3종 + 옵션 설정 2종의 서버 집행 (Migration 874·875).
 *  - 입고예정·가격문의 상품은 신청이 거절된다.
 *  - 옵션상품담기 상품은 본상품 요금 없이, 담은 옵션 요금(12시간 포함)만으로 접수된다. 유료 옵션이 없으면 거절.
 *  - 표기 없는 빈 요금은 기존처럼 거절.
 *  - 단일 선택 옵션은 1종, 본상품 수량 제한 옵션은 본상품 수량 이하.
 *
 * Stage DB(ezyvffjvuwmtuhpxdjrw) 라이브 테스트. 만든 것만 지운다.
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
const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`

type Mode = 'coming_soon' | 'inquiry' | 'options_only' | null
interface Session { client: SupabaseClient; userId: string }

async function createUser(): Promise<Session> {
  const email = `tdd-pdm-${tag()}@example.com`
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

/** 부모 요금은 DB 트리거가 재고상품에 복사할 수 있어, 이미 있으면 넣지 않는다 */
async function addRule(productId: string, duration: '12h' | '24h', price: number): Promise<void> {
  const { data } = await admin
    .from('price_rules').select('id')
    .eq('product_id', productId).eq('duration_type', duration).eq('is_active', true).is('deleted_at', null).limit(1)
  if (data && data.length > 0) return
  const { error } = await admin.from('price_rules').insert({ product_id: productId, duration_type: duration, price, is_active: true })
  if (error) throw new Error(`요금 생성 실패: ${error.message}`)
}

/** 부모 + 재고상품 stock 개. 요금은 주어진 것만 만든다 */
async function createProduct(label: string, opts: { mode?: Mode; price24h?: number; price12h?: number; stock?: number } = {}): Promise<string> {
  const { data, error } = await admin
    .from('products')
    .insert({ name: `[TDD-PDM] ${label} ${tag()}`, category: 'other', is_active: true, price_display_mode: opts.mode ?? null })
    .select('id')
    .single()
  if (error || !data) throw new Error(`부모상품 생성 실패: ${error?.message}`)
  const parentId = (data as { id: string }).id
  productIds.push(parentId)
  const ids = [parentId]
  for (let i = 0; i < (opts.stock ?? 1); i++) {
    const { data: child, error: childError } = await admin
      .from('products')
      .insert({ name: `[TDD-PDM] ${label} 재고${i} ${tag()}`, category: 'other', is_active: true, parent_product_id: parentId })
      .select('id')
      .single()
    if (childError || !child) throw new Error(`재고상품 생성 실패: ${childError?.message}`)
    ids.push((child as { id: string }).id)
  }
  for (const id of ids) {
    if (opts.price24h !== undefined) await addRule(id, '24h', opts.price24h)
    if (opts.price12h !== undefined) await addRule(id, '12h', opts.price12h)
  }
  return parentId
}

interface LinkFlags { is_required?: boolean; qty_follows_main?: boolean; limit_to_main_qty?: boolean; single_select?: boolean }
async function link(mainId: string, options: Array<{ id: string } & LinkFlags>): Promise<void> {
  const { error } = await admin.rpc('upsert_product_option_links', {
    p_product_id: mainId,
    p_option_links: options.map(({ id, ...flags }, i) => ({ option_product_id: id, display_order: i, ...flags })),
  })
  if (error) throw new Error(`옵션 연결 실패: ${error.message}`)
}

let slot = 0
const slotBase = Date.now() % 500
function nextDay(): string {
  slot += 1
  return new Date(Date.UTC(2048, 0, 2) + (slotBase * 50 + slot) * 7 * 86400000).toISOString().slice(0, 10)
}
const plusDay = (d: string) => new Date(new Date(d).getTime() + 86400000).toISOString().slice(0, 10)

/** 같은 일정의 hold 를 qty 개 만든다. returnTime 22:00 = 1일 + 12시간 */
async function createHolds(s: Session, productId: string, qty = 1, returnTime = '10:00'): Promise<number[]> {
  const start = nextDay()
  const ids: number[] = []
  for (let i = 0; i < qty; i++) {
    const { data, error } = await s.client.rpc('create_hold_reservation', {
      p_product_id: productId, p_start_date: start, p_end_date: plusDay(start), p_pickup_method: 'visit', p_return_method: 'visit',
    })
    const row = (data as Array<{ success: boolean; reservation_id: number | null; error_message: string | null }> | null)?.[0]
    if (error || !row?.success || row.reservation_id == null) throw new Error(`hold 생성 실패: ${error?.message ?? row?.error_message}`)
    ids.push(row.reservation_id)
  }
  const { error: updateError } = await admin
    .from('rental_reservations')
    .update({ pickup_method: 'visit', return_method: 'visit', pickup_time: '10:00', return_time: returnTime, duration_type: '24h' })
    .in('id', ids)
  if (updateError) throw new Error(`예약 조건 설정 실패: ${updateError.message}`)
  return ids
}

async function setOptions(s: Session, reservationId: number, options: Array<{ id: string; qty: number }>): Promise<void> {
  const { error } = await s.client.rpc('set_reservation_options', {
    p_reservation_id: reservationId,
    p_options: options.map((o) => ({ option_product_id: o.id, option_name: '옵션', qty: o.qty })),
  })
  if (error) throw new Error(`옵션 저장 실패: ${error.message}`)
}

async function setMode(productId: string, mode: Mode): Promise<void> {
  const { error } = await admin.from('products').update({ price_display_mode: mode }).eq('id', productId)
  if (error) throw new Error(`표기 설정 실패: ${error.message}`)
}

interface RpcResultRow { success: boolean; error_message: string | null }

async function holdCount(userId: string): Promise<number> {
  const { count } = await admin.from('rental_reservations').select('id', { count: 'exact', head: true }).eq('user_id', userId).eq('status', 'hold')
  return count ?? 0
}

interface OrderRow { order_id: number; final_amount: number }
async function checkout(userId: string, ids: number[]) {
  const { data, error } = await admin.rpc('create_checkout_reservation_order', { p_user_id: userId, p_reservation_ids: ids })
  return { order: (data as OrderRow[] | null)?.[0] ?? null, error }
}

async function itemCount(ids: number[]): Promise<number> {
  const { count } = await admin.from('order_items').select('id', { count: 'exact', head: true }).in('reservation_id', ids)
  return count ?? 0
}

afterAll(async () => {
  for (const userId of userIds) {
    const { data } = await admin.from('rental_reservations').select('id').eq('user_id', userId)
    const ids = ((data ?? []) as Array<{ id: number }>).map((r) => r.id)
    if (ids.length > 0) {
      await admin.from('reservation_options').delete().in('reservation_id', ids)
      const { data: items } = await admin.from('order_items').select('order_id').in('reservation_id', ids)
      await admin.from('order_items').delete().in('reservation_id', ids)
      const orderIds = [...new Set(((items ?? []) as Array<{ order_id: number }>).map((i) => i.order_id))]
      if (orderIds.length > 0) await admin.from('orders').delete().in('id', orderIds)
      await admin.from('rental_reservations').delete().in('id', ids)
    }
    await admin.auth.admin.deleteUser(userId)
  }
  for (const id of productIds) {
    await admin.from('product_option_links').delete().or(`product_id.eq.${id},option_product_id.eq.${id}`)
    const { data: children } = await admin.from('products').select('id').eq('parent_product_id', id)
    const all = [id, ...((children ?? []) as Array<{ id: string }>).map((c) => c.id)]
    await admin.from('price_rules').delete().in('product_id', all)
    await admin.from('products').delete().eq('parent_product_id', id)
    await admin.from('products').delete().eq('id', id)
  }
})

describe('[TDD] 요금 대체 표기', () => {
  it.each(['coming_soon', 'inquiry'] as const)('PDM-1: %s 상품은 요금이 있어도 PRICE_BLOCKED', async (mode) => {
    const s = await createUser()
    const main = await createProduct(mode, { price24h: 20000 })
    const ids = await createHolds(s, main)
    // 담아 둔 뒤에 표기가 켜진 경우
    await setMode(main, mode)
    const res = await checkout(s.userId, ids)
    expect(res.error?.message).toContain('PRICE_BLOCKED')
    expect(await itemCount(ids)).toBe(0)
  })

  it('PDM-2: 옵션상품담기 — 옵션을 담지 않으면 OPTION_REQUIRED', async () => {
    const s = await createUser()
    const main = await createProduct('옵션담기', { mode: 'options_only' })
    const ids = await createHolds(s, main)
    const res = await checkout(s.userId, ids)
    expect(res.error?.message).toContain('OPTION_REQUIRED')
    expect(await itemCount(ids)).toBe(0)
  })

  it('PDM-3: 옵션상품담기 — 옵션 요금만으로 접수되고 12시간은 옵션의 12시간 요금', async () => {
    const s = await createUser()
    const main = await createProduct('옵션담기', { mode: 'options_only' })
    const opt = await createProduct('옵션', { price24h: 10000, price12h: 6000, stock: 2 })
    await link(main, [{ id: opt }])
    const ids = await createHolds(s, main, 1, '22:00')
    await setOptions(s, ids[0], [{ id: opt, qty: 1 }])
    const res = await checkout(s.userId, ids)
    expect(res.error).toBeNull()
    expect(res.order?.final_amount).toBe(16000)
  })

  it('PDM-9: 옵션상품담기 — 재고상품에 예전 요금이 남아 있어도 본상품 요금은 청구하지 않는다', async () => {
    const s = await createUser()
    const main = await createProduct('옵션담기', { mode: 'options_only' })
    const { data: child } = await admin.from('products').select('id').eq('parent_product_id', main).limit(1).single()
    await addRule((child as { id: string }).id, '24h', 50000)
    const opt = await createProduct('옵션', { price24h: 10000, price12h: 6000, stock: 2 })
    await link(main, [{ id: opt }])
    const ids = await createHolds(s, main, 1, '22:00')
    await setOptions(s, ids[0], [{ id: opt, qty: 1 }])
    const res = await checkout(s.userId, ids)
    expect(res.error).toBeNull()
    expect(res.order?.final_amount).toBe(16000)
  })

  it('PDM-4: 표기 없는 빈 요금은 기존처럼 PRICE_UNSET', async () => {
    const s = await createUser()
    const main = await createProduct('요금없음')
    const ids = await createHolds(s, main)
    const res = await checkout(s.userId, ids)
    expect(res.error?.message).toContain('PRICE_UNSET')
    expect(await itemCount(ids)).toBe(0)
  })
})

describe('[TDD] 옵션 설정 2종', () => {
  it('PDM-5: 저장·조회 왕복, 연동·필수가 켜지면 제한·단일은 꺼진다', async () => {
    const main = await createProduct('본', { price24h: 20000 })
    const a = await createProduct('옵션A', { price24h: 1000 })
    const b = await createProduct('옵션B', { price24h: 1000 })
    await link(main, [
      { id: a, limit_to_main_qty: true, single_select: true },
      { id: b, is_required: true, qty_follows_main: true, limit_to_main_qty: true, single_select: true },
    ])
    const { data, error } = await admin.rpc('get_product_option_links', { p_product_id: main })
    expect(error).toBeNull()
    const rows = data as Array<{ option_product_id: string; limit_to_main_qty: boolean; single_select: boolean }>
    expect(rows.find((r) => r.option_product_id === a)).toMatchObject({ limit_to_main_qty: true, single_select: true })
    expect(rows.find((r) => r.option_product_id === b)).toMatchObject({ limit_to_main_qty: false, single_select: false })
  })

  it('PDM-6: 단일 선택 옵션 2종을 담으면 거절, 1종은 수량이 2여도 접수', async () => {
    const s = await createUser()
    const main = await createProduct('본', { price24h: 20000, stock: 3 })
    const a = await createProduct('옵션A', { price24h: 1000, stock: 3 })
    const b = await createProduct('옵션B', { price24h: 1000, stock: 3 })
    await link(main, [{ id: a, single_select: true }, { id: b, single_select: true }])

    const two = await createHolds(s, main)
    await setOptions(s, two[0], [{ id: a, qty: 1 }, { id: b, qty: 1 }])
    expect((await checkout(s.userId, two)).error?.message).toContain('OPTION_SINGLE_SELECT')

    await setOptions(s, two[0], [{ id: a, qty: 2 }])
    expect((await checkout(s.userId, two)).error).toBeNull()
  })

  it('PDM-7: 본 상품 수량 제한 — 초과는 거절, 본상품 2대면 2개까지 접수', async () => {
    const s = await createUser()
    const main = await createProduct('본', { price24h: 20000, stock: 4 })
    const a = await createProduct('옵션A', { price24h: 1000, stock: 4 })
    await link(main, [{ id: a, limit_to_main_qty: true }])

    const one = await createHolds(s, main, 1)
    await setOptions(s, one[0], [{ id: a, qty: 2 }])
    expect((await checkout(s.userId, one)).error?.message).toContain('OPTION_QTY_LIMIT')

    const pair = await createHolds(s, main, 2)
    await setOptions(s, pair[0], [{ id: a, qty: 2 }])
    const res = await checkout(s.userId, pair)
    expect(res.error).toBeNull()
    expect(res.order?.final_amount).toBe(42000)
  })
})

describe('[TDD] 신청 후 수정에도 같은 규칙', () => {
  it('PDM-8: 옵션상품담기 예약에서 옵션을 모두 빼는 수정은 거절되고 원래 주문이 남는다', async () => {
    const s = await createUser()
    const main = await createProduct('옵션담기', { mode: 'options_only', stock: 2 })
    const opt = await createProduct('옵션', { price24h: 10000, stock: 2 })
    await link(main, [{ id: opt }])
    const ids = await createHolds(s, main)
    await setOptions(s, ids[0], [{ id: opt, qty: 1 }])
    const first = await checkout(s.userId, ids)
    expect(first.error).toBeNull()

    const start = nextDay()
    const { data, error } = await admin.rpc('edit_submitted_reservation_order_for_user', {
      p_user_id: s.userId,
      p_reservation_id: ids[0],
      p_expected_reservation_ids: ids,
      p_lines: [{ product_id: main, start_date: start, end_date: plusDay(start), pickup_method: 'visit', return_method: 'visit', pickup_time: '10:00', return_time: '10:00', duration_type: '24h', options: [] }],
    })
    expect(error).toBeNull()
    expect(data).toMatchObject({ success: false, reason: 'OPTION_REQUIRED' })
    expect(await itemCount(ids)).toBe(1)
  })
})

describe('[TDD] 화면을 거치지 않는 경로 차단 (Migration 877)', () => {
  it.each(['coming_soon', 'inquiry'] as const)('PDM-10: %s 상품은 신청대기(hold) 자체가 만들어지지 않는다', async (mode) => {
    const s = await createUser()
    const main = await createProduct(mode, { mode, price24h: 20000 })
    const start = nextDay()
    const { data } = await s.client.rpc('create_hold_reservation', {
      p_product_id: main, p_start_date: start, p_end_date: plusDay(start), p_pickup_method: 'visit', p_return_method: 'visit',
    })
    const row = (data as RpcResultRow[] | null)?.[0]
    expect(row?.success).toBe(false)
    expect(row?.error_message).toContain('PRICE_BLOCKED')
    expect(await holdCount(s.userId)).toBe(0)
  })

  it('PDM-11: 담아 둔 임시예약도 표기가 켜지면 신청대기로 올라가지 않는다', async () => {
    const s = await createUser()
    const main = await createProduct('임시', { price24h: 20000 })
    const { data: draft, error: draftError } = await s.client.rpc('create_draft_reservation', { p_product_id: main })
    const draftId = (draft as Array<{ reservation_id: number | null }> | null)?.[0]?.reservation_id
    if (draftError || draftId == null) throw new Error(`임시예약 생성 실패: ${draftError?.message}`)
    await setMode(main, 'coming_soon')
    const start = nextDay()
    const { data } = await s.client.rpc('promote_draft_reservation', {
      p_reservation_id: draftId, p_start_date: start, p_end_date: plusDay(start), p_pickup_method: 'visit', p_return_method: 'visit',
    })
    const row = (data as RpcResultRow[] | null)?.[0]
    expect(row?.success).toBe(false)
    expect(row?.error_message).toContain('PRICE_BLOCKED')
    expect(await holdCount(s.userId)).toBe(0)
  })

  it('PDM-12: 이미 신청한 주문에 덧붙여도 단일 선택 옵션은 1종', async () => {
    const s = await createUser()
    const main = await createProduct('본', { price24h: 20000, stock: 3 })
    const a = await createProduct('옵션A', { price24h: 1000, stock: 3 })
    const b = await createProduct('옵션B', { price24h: 1000, stock: 3 })
    await link(main, [{ id: a, single_select: true }, { id: b, single_select: true }])

    const first = await createHolds(s, main)
    await setOptions(s, first[0], [{ id: a, qty: 1 }])
    expect((await checkout(s.userId, first)).error).toBeNull()

    const second = await createHolds(s, main)
    await setOptions(s, second[0], [{ id: b, qty: 1 }])
    const res = await checkout(s.userId, [...first, ...second])
    expect(res.error?.message).toContain('OPTION_SINGLE_SELECT')
    expect(await itemCount(second)).toBe(0)

    // 같은 옵션이면 덧붙일 수 있다
    await setOptions(s, second[0], [{ id: a, qty: 1 }])
    expect((await checkout(s.userId, [...first, ...second])).error).toBeNull()
  })

  it('PDM-13: 이미 접수된 예약을 신청대기로 되돌리는 것(관리자 예약변경)은 막지 않는다', async () => {
    const s = await createUser()
    const main = await createProduct('되돌림', { price24h: 20000 })
    const ids = await createHolds(s, main)
    expect((await admin.from('rental_reservations').update({ status: 'confirmed' }).eq('id', ids[0])).error).toBeNull()
    await setMode(main, 'coming_soon')
    expect((await admin.from('rental_reservations').update({ status: 'hold' }).eq('id', ids[0])).error).toBeNull()
  })

  it('PDM-14: 취소된 줄의 옵션은 단일 선택 판정에서 뺀다', async () => {
    const s = await createUser()
    const main = await createProduct('본', { price24h: 20000, stock: 4 })
    const a = await createProduct('옵션A', { price24h: 1000, stock: 4 })
    const b = await createProduct('옵션B', { price24h: 1000, stock: 4 })
    await link(main, [{ id: a, single_select: true }, { id: b, single_select: true }])

    const first = await createHolds(s, main, 2)
    await setOptions(s, first[0], [{ id: a, qty: 1 }])
    expect((await checkout(s.userId, first)).error).toBeNull()
    expect((await admin.from('rental_reservations').update({ status: 'cancelled' }).eq('id', first[0])).error).toBeNull()

    const added = await createHolds(s, main)
    await setOptions(s, added[0], [{ id: b, qty: 1 }])
    expect((await checkout(s.userId, [first[1], ...added])).error).toBeNull()
  })
})
