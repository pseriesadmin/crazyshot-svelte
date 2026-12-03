/**
 * 신청을 마친 예약의 조건 고정 + 신청·저장 동시 실행 보호 (Migration 864).
 *  - 신청 후(order_items 있음)·진행 중 예약은 고객이 수령·반납 방식·시각·기간 유형을 바꿀 수 없다.
 *  - 채팅의 반납 방법 변경은 서버 전용 함수(change_reservation_return_method)로 반납 방법만 바꾼다.
 *  - 신청(create_reservation_order)과 옵션 저장·시각 변경이 동시에 와도 청구되지 않는 금액이 생기지 않는다.
 *
 * Stage DB(ezyvffjvuwmtuhpxdjrw) 라이브 테스트. fixture는 이 파일이 생성·정리한다.
 */
import { describe, it, expect, afterAll, vi } from 'vitest'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY } from '$env/static/public'
import { approveTestCustomer } from '../helpers/approveTestCustomer'
import { ensure24hPriceRule } from '../helpers/ensure24hPriceRule'
import { linkOptionsToReservation } from '../helpers/linkOptionsToReservation'

vi.setConfig({ testTimeout: 300000, hookTimeout: 200000 })

if (PUBLIC_SUPABASE_URL.includes('vnbpmvxruyciuuaermyh')) {
  throw new Error('Production DB 에 연결된 환경입니다 — 이 시험은 Stage 전용이라 실행하지 않습니다.')
}

const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
const userIds: string[] = []
const productIds: string[] = []
const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`

interface Session { client: SupabaseClient; userId: string }

async function createUser(): Promise<Session> {
  const email = `tdd-srl-${tag()}@example.com`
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

async function createProduct(label: string, children = 1): Promise<string> {
  const { data, error } = await admin
    .from('products')
    .insert({ name: `[TDD-SRL] ${label} ${tag()}`, category: 'other', is_active: true })
    .select('id')
    .single()
  if (error || !data) throw new Error(`부모상품 생성 실패: ${error?.message}`)
  const parentId = (data as { id: string }).id
  productIds.push(parentId)
  await ensure24hPriceRule(admin, parentId)
  for (let i = 0; i < children; i++) {
    const { data: child, error: childError } = await admin
      .from('products')
      .insert({ name: `[TDD-SRL] ${label} 자식${i}`, category: 'other', is_active: true, parent_product_id: parentId })
      .select('id')
      .single()
    if (childError || !child) throw new Error(`자식상품 생성 실패: ${childError?.message}`)
    await ensure24hPriceRule(admin, (child as { id: string }).id)
  }
  return parentId
}

let slot = 0
const slotBase = Date.now() % 500
function nextRange(): { start: string; end: string } {
  slot += 1
  const start = new Date(Date.UTC(2045, 0, 2) + (slotBase * 50 + slot) * 7 * 86400000)
  const f = (d: Date) => d.toISOString().slice(0, 10)
  return { start: f(start), end: f(new Date(start.getTime() + 86400000)) }
}

/** 방문 10:00 → 10:00 (1일) 신청 전 hold */
async function createHold(s: Session, productId: string): Promise<number> {
  const r = nextRange()
  const { data, error } = await s.client.rpc('create_hold_reservation', {
    p_product_id: productId, p_start_date: r.start, p_end_date: r.end, p_pickup_method: 'visit', p_return_method: 'visit',
  })
  const row = (data as Array<{ success: boolean; reservation_id: number | null; error_message: string | null }> | null)?.[0]
  if (error || !row?.success || row.reservation_id == null) throw new Error(`hold 생성 실패: ${error?.message ?? row?.error_message}`)
  const { error: timeError } = await admin
    .from('rental_reservations')
    .update({ pickup_time: '10:00', return_time: '10:00', duration_type: '24h' })
    .eq('id', row.reservation_id)
  if (timeError) throw new Error(`시각 설정 실패: ${timeError.message}`)
  return row.reservation_id
}

async function submit(s: Session, reservationId: number) {
  return admin.rpc('create_reservation_order', { p_user_id: s.userId, p_reservation_ids: [reservationId] })
}

async function submitted(s: Session, productId: string): Promise<number> {
  const id = await createHold(s, productId)
  const { error } = await submit(s, id)
  if (error) throw new Error(`주문 연결 실패: ${error.message}`)
  return id
}

interface Row {
  status: string; pickup_method: string | null; return_method: string | null; pickup_time: string | null
  return_time: string | null; duration_type: string | null; pickup_point_id: string | null
}
async function rowOf(id: number): Promise<Row> {
  const { data, error } = await admin
    .from('rental_reservations')
    .select('status, pickup_method, return_method, pickup_time, return_time, duration_type, pickup_point_id')
    .eq('id', id)
    .single()
  if (error || !data) throw new Error(`예약 조회 실패: ${error?.message}`)
  return data as Row
}

async function amounts(id: number): Promise<{ billed: number; shouldBe: number; optionsFee: number }> {
  const { data: item } = await admin.from('order_items').select('line_total').eq('reservation_id', id).maybeSingle()
  const { data } = await admin.rpc('compute_reservation_line_amount', { p_reservation_id: id })
  const line = (data as Array<{ rental_fee: number; options_fee: number }> | null)?.[0]
  return {
    billed: Number((item as { line_total: number } | null)?.line_total ?? 0),
    shouldBe: Number(line?.rental_fee) + Number(line?.options_fee),
    optionsFee: Number(line?.options_fee),
  }
}

function changeShipment(s: Session, id: number, returnTime = '23:00', method = 'visit') {
  return s.client.rpc('set_reservation_shipment_method', {
    p_reservation_id: id, p_pickup_method: method, p_return_method: method, p_pickup_time: '10:00', p_return_time: returnTime,
  })
}

function changeReturn(userId: string, id: number, method: string) {
  return admin.rpc('change_reservation_return_method', { p_user_id: userId, p_reservation_id: id, p_return_method: method })
}

afterAll(async () => {
  for (const userId of userIds) {
    const { data } = await admin.from('rental_reservations').select('id').eq('user_id', userId)
    const ids = ((data ?? []) as Array<{ id: number }>).map((r) => r.id)
    if (ids.length > 0) {
      const { data: items } = await admin.from('order_items').select('order_id').in('reservation_id', ids)
      const orderIds = [...new Set(((items ?? []) as Array<{ order_id: number }>).map((o) => o.order_id))]
      await admin.from('reservation_options').delete().in('reservation_id', ids)
      await admin.from('order_items').delete().in('reservation_id', ids)
      if (orderIds.length > 0) await admin.from('orders').delete().in('id', orderIds)
      const { error } = await admin.from('rental_reservations').delete().in('id', ids)
      if (error) throw new Error(`시험 예약 삭제 실패: ${error.message}`)
    }
    await admin.auth.admin.deleteUser(userId)
  }
  for (const id of productIds) {
    await admin.from('product_option_links').delete().or(`product_id.eq.${id},option_product_id.eq.${id}`)
    await admin.from('products').delete().eq('parent_product_id', id)
    const { error } = await admin.from('products').delete().eq('id', id)
    if (error) throw new Error(`시험 상품 삭제 실패: ${error.message}`)
  }
})

describe('[TDD] 신청 후 수령·반납 조건 고정', () => {
  let s: Session
  let productId: string

  it('SRL-1: 신청 전 hold 는 지금처럼 방식·시각·기간 유형을 바꿀 수 있다', async () => {
    s = await createUser()
    productId = await createProduct('본상품', 3)
    const id = await createHold(s, productId)
    expect((await changeShipment(s, id, '21:00')).error).toBeNull()
    expect((await s.client.rpc('set_reservation_duration', { p_reservation_id: id, p_duration_type: '12h' })).error).toBeNull()
    const row = await rowOf(id)
    expect(row.return_time).toBe('21:00')
    expect(row.duration_type).toBe('12h')
  })

  it('SRL-2: 신청을 마친 예약은 시각·방식 변경을 거절하고 값이 그대로다', async () => {
    const id = await submitted(s, productId)
    const { error } = await changeShipment(s, id, '23:00', 'crazydelivery')
    expect(error?.message).toContain('ORDER_ALREADY_SUBMITTED')
    const row = await rowOf(id)
    expect(row.return_time).toBe('10:00')
    expect(row.return_method).toBe('visit')
  })

  it('SRL-3: 신청을 마친 예약은 대여기간 유형 변경을 거절한다', async () => {
    const id = await submitted(s, productId)
    const { error } = await s.client.rpc('set_reservation_duration', { p_reservation_id: id, p_duration_type: '12h' })
    expect(error?.message).toContain('ORDER_ALREADY_SUBMITTED')
    expect((await rowOf(id)).duration_type).toBe('24h')
  })

  it('SRL-4: 승인·대여중·완료·취소 상태에서는 고객이 바꿀 수 없다', async () => {
    const id = await createHold(s, productId)
    for (const status of ['confirmed', 'in_use', 'completed', 'cancelled']) {
      const { error: statusError } = await admin.from('rental_reservations').update({ status }).eq('id', id)
      expect(statusError).toBeNull()
      const { error } = await changeShipment(s, id)
      expect(error?.message, status).toContain('ORDER_ALREADY_SUBMITTED')
      expect((await rowOf(id)).return_time, status).toBe('10:00')
    }
  })

  it('SRL-5: 반납 방법 전용 함수는 고객이 직접 부를 수 없다', async () => {
    const id = await submitted(s, productId)
    const { error } = await s.client.rpc('change_reservation_return_method', {
      p_user_id: s.userId, p_reservation_id: id, p_return_method: 'visit',
    })
    expect(error?.code).toBe('42501')
  })

  it('SRL-6: 서버는 신청 후에도 반납 방법만 바꾸고 시각·수령 지점은 유지한다', async () => {
    const { data: point } = await admin.from('pickup_points').select('id').limit(1).single()
    const pointId = (point as { id: string }).id
    const id = await createHold(s, productId)
    await admin.from('rental_reservations').update({ pickup_point_id: pointId }).eq('id', id)
    expect((await submit(s, id)).error).toBeNull()

    const { data: method } = await admin
      .from('rental_method_options')
      .select('method_key')
      .eq('is_delivery_type', false)
      .eq('is_active', true)
      .is('deleted_at', null)
      .neq('method_key', 'visit')
      .limit(1)
      .maybeSingle()
    const nextMethod = (method as { method_key: string } | null)?.method_key ?? 'visit'

    const { error } = await changeReturn(s.userId, id, nextMethod)
    expect(error).toBeNull()
    const row = await rowOf(id)
    expect(row.return_method).toBe(nextMethod)
    expect(row.pickup_method).toBe('visit')
    expect(row.pickup_time).toBe('10:00')
    expect(row.return_time).toBe('10:00')
    expect(row.pickup_point_id).toBe(pointId)
  })

  it('SRL-7: 대여가 시작됐거나 끝난 예약, 남의 예약은 반납 방법도 바꾸지 않는다', async () => {
    const id = await submitted(s, productId)
    const other = await createUser()
    expect((await changeReturn(other.userId, id, 'visit')).error?.message).toContain('RESERVATION_NOT_FOUND')
    for (const status of ['in_use', 'return_requested', 'completed', 'cancelled']) {
      await admin.from('rental_reservations').update({ status }).eq('id', id)
      expect((await changeReturn(s.userId, id, 'visit')).error?.message, status).toContain('RETURN_METHOD_LOCKED')
    }
  })
})

describe('[TDD] 신청과 저장의 동시 실행', () => {
  /** 두 요청을 몇십 ms 간격으로 겹쳐 보내고, 둘의 결과와 무관하게 청구 누락이 없는지 센다 */
  async function race(
    productId: string,
    rounds: number,
    prepare: (id: number, round: number) => Promise<void>,
    competing: (s: Session, id: number) => PromiseLike<unknown>,
  ): Promise<number[]> {
    const unbilled: number[] = []
    let s = await createUser()
    for (let i = 0; i < rounds; i++) {
      if (i > 0 && i % 8 === 0) s = await createUser()
      const id = await createHold(s, productId)
      await prepare(id, i)
      const delay = (i % 8) * 15 - 45
      const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, ms)))
      const [order] = await Promise.all([
        wait(-delay).then(() => submit(s, id)),
        wait(delay).then(() => competing(s, id)),
      ])
      expect(order.error, order.error?.message).toBeNull()
      const a = await amounts(id)
      if (a.billed < a.shouldBe) unbilled.push(i)
    }
    return unbilled
  }

  it('SRL-8: 옵션 저장이 신청과 겹쳐도 청구되지 않는 옵션이 남지 않는다', async () => {
    const option = await createProduct('옵션', 30)
    const main = await createProduct('본상품-옵션경합', 30)
    const unbilled = await race(
      main,
      24,
      async (id, i) => {
        if (i === 0) await linkOptionsToReservation(admin, id, [option])
      },
      (s, id) =>
        s.client.rpc('set_reservation_options', {
          p_reservation_id: id,
          p_options: [{ option_product_id: option, option_name: '옵션', qty: 1, unit_price: 0 }],
        }),
    )
    expect(unbilled).toEqual([])
  })

  it('SRL-9: 시각 변경이 신청과 겹쳐도 청구 금액과 저장된 시각이 어긋나지 않는다', async () => {
    const main = await createProduct('본상품-시각경합', 30)
    const unbilled = await race(main, 24, async () => {}, (s, id) => changeShipment(s, id))
    expect(unbilled).toEqual([])
  })
})

describe('[TDD] 판매전용 직접결제 재시도 (Migration 867)', () => {
  async function saleProduct(label: string): Promise<string> {
    const id = await createProduct(label, 3)
    const { error } = await admin.from('products').update({ sale_only: true, sale_price: 10000 }).or(`id.eq.${id},parent_product_id.eq.${id}`)
    if (error) throw new Error(`판매전용 설정 실패: ${error.message}`)
    return id
  }
  async function saleHold(s: Session, productId: string): Promise<number> {
    const id = await createHold(s, productId)
    const { error } = await admin.from('rental_reservations').update({ duration_type: 'purchase' }).eq('id', id)
    if (error) throw new Error(`구매 유형 설정 실패: ${error.message}`)
    return id
  }

  it('SRL-10: 결제 전 판매전용 단독 주문은 수령 방법을 다시 저장할 수 있다', async () => {
    const s = await createUser()
    const id = await saleHold(s, await saleProduct('판매-재시도'))
    expect((await submit(s, id)).error).toBeNull()
    const { error } = await changeShipment(s, id, '10:00')
    expect(error).toBeNull()
  })

  it('SRL-11: 대여가 섞인 주문의 구매 줄, 결제가 확인된 구매 줄은 계속 잠긴다', async () => {
    const s = await createUser()
    const sale = await saleProduct('판매-혼합')
    const saleId = await saleHold(s, sale)
    const rentId = await createHold(s, await createProduct('대여-혼합', 2))
    expect((await admin.rpc('create_reservation_order', { p_user_id: s.userId, p_reservation_ids: [saleId, rentId] })).error).toBeNull()
    expect((await changeShipment(s, saleId)).error?.message).toContain('ORDER_ALREADY_SUBMITTED')

    const paidId = await saleHold(s, sale)
    expect((await submit(s, paidId)).error).toBeNull()
    await admin.from('rental_reservations').update({ payment_confirmed_at: new Date().toISOString() }).eq('id', paidId)
    expect((await changeShipment(s, paidId)).error?.message).toContain('ORDER_ALREADY_SUBMITTED')
  })
})

describe('[TDD] 재신청 옵션 이동과 신청의 동시 실행 (Migration 867)', () => {
  /** 옵션이 담긴 옛 hold → 새 hold 로 옮기는 동안 한쪽을 신청한다. 청구액과 실제 구성이 어긋난 회차를 모은다 */
  async function moveRace(target: 'old' | 'new'): Promise<number[]> {
    const option = await createProduct(`이동옵션-${target}`, 30)
    const main = await createProduct(`이동본상품-${target}`, 60)
    const mismatched: number[] = []
    let s = await createUser()
    for (let i = 0; i < 24; i++) {
      if (i > 0 && i % 4 === 0) s = await createUser()
      const oldId = await createHold(s, main)
      await linkOptionsToReservation(admin, oldId, [option])
      const saved = await s.client.rpc('set_reservation_options', {
        p_reservation_id: oldId,
        p_options: [{ option_product_id: option, option_name: '옵션', qty: 1, unit_price: 0 }],
      })
      expect(saved.error).toBeNull()
      const newId = await createHold(s, main)
      const submitId = target === 'old' ? oldId : newId
      const delay = (i % 8) * 15 - 45
      const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, ms)))
      const [order] = await Promise.all([
        wait(-delay).then(() => submit(s, submitId)),
        wait(delay).then(() => admin.rpc('move_reservation_options', { p_user_id: s.userId, p_old_reservation_id: oldId, p_new_reservation_id: newId })),
      ])
      expect(order.error, order.error?.message).toBeNull()
      const a = await amounts(submitId)
      if (a.billed !== a.shouldBe) mismatched.push(i)
    }
    return mismatched
  }

  it('SRL-12: 옛 예약 신청과 겹쳐도 청구한 옵션이 빠져나가지 않는다', async () => {
    expect(await moveRace('old')).toEqual([])
  })

  it('SRL-13: 새 예약 신청과 겹쳐도 청구되지 않는 옵션이 붙지 않는다', async () => {
    expect(await moveRace('new')).toEqual([])
  })
})
