/**
 * 장비별로 상태가 바뀌어도 고객 안내는 예약(주문) 1건당 한 번 (2026-12-04).
 *
 * 장바구니에 함께 담아 신청한 장비는 고객에게 한 예약이다. QR 스캔·두발히어로처럼 장비 하나씩 전이하는
 * 경로는 이 함수를 거쳐, 같은 예약의 다른 장비가 이미 그 단계에 있으면 다시 안내하지 않는다.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { sendReservationLifecyclePush } from '$lib/server/push'
import { listOrderReservationIds } from '$lib/server/dheroOrderUnits'
import { applyParentFieldsToRowProducts } from '$lib/server/products/resolveParentProductFields'

/** 이 상태에 있는 장비는 해당 단계 안내를 이미 받은 것으로 본다 */
const REACHED: Record<string, readonly string[]> = {
  shipped: ['shipped', 'in_use', 'return_requested', 'returned', 'completed'],
  in_use: ['in_use', 'return_requested', 'returned', 'completed'],
  return_requested: ['return_requested', 'returned', 'completed'],
}

const DEAD = new Set(['cancelled', 'expired'])

type OrderUnitRow = { id: number; status: string; pickup_method: string | null; return_method: string | null }

/** 방문 수령 장비는 출고중을 거쳐도 반출 안내 없이, 방문 반납 장비는 반납 안내 없이 다음 단계로 간다 — 그런 장비는 '이미 안내됨'이 아니다 */
function wasNotified(u: OrderUnitRow, stage: string): boolean {
  if (!(REACHED[stage] ?? []).includes(u.status)) return false
  if (stage === 'shipped') return u.pickup_method !== 'visit'
  if (u.status === stage) return true
  if (stage === 'return_requested') return u.return_method !== 'visit'
  return true
}

/** 방문 수령은 출고중이 돼도 '발송됐어요 · 운송장' 안내를 보내지 않는다(출고검수 카드가 대신 간다, 2026-12-23). 확인할 수 없으면 보내는 쪽 */
export async function skipsShipmentNotice(admin: SupabaseClient, reservationId: number, newStatus: string): Promise<boolean> {
  if (newStatus !== 'shipped') return false
  try {
    return (await listUnits(admin, [reservationId]))[0]?.pickup_method === 'visit'
  } catch (err) {
    console.error('[order-notice] 수령 방식 확인 실패:', err)
    return false
  }
}

export function orderUnitLabel(name: string, unitCount: number): string | undefined {
  return unitCount > 1 ? `${name} 외 ${unitCount - 1}개 상품` : undefined
}

async function listUnits(admin: SupabaseClient, ids: number[]): Promise<OrderUnitRow[]> {
  const { data, error } = await admin.from('rental_reservations').select('id, status, pickup_method, return_method').in('id', ids)
  if (error) throw error
  return (data ?? []) as OrderUnitRow[]
}

export async function orderProductLabel(admin: SupabaseClient, reservationId: number, unitCount: number): Promise<string | undefined> {
  if (unitCount <= 1) return undefined
  const { data } = await admin
    .from('rental_reservations')
    .select('id, products!rental_reservations_product_id_fkey(name, parent_product_id)')
    .eq('id', reservationId)
    .maybeSingle()
  const row = data as unknown as { products: { name?: string } | { name?: string }[] | null } | null
  if (!row) return undefined
  await applyParentFieldsToRowProducts([row], ['name'], admin)
  const product = Array.isArray(row.products) ? row.products[0] : row.products
  return orderUnitLabel(product?.name ?? '상품', unitCount)
}

/**
 * 방금 newStatus 로 바뀐 장비에 대해 안내를 보낼지, 어떤 상품 표기를 쓸지.
 * justChangedIds: 같은 조작에서 함께 바꾼 장비(버튼 하나로 일괄 처리) — '이미 안내됨' 판정에서 뺀다.
 */
export async function planOrderStageNotice(
  admin: SupabaseClient,
  reservationId: number,
  newStatus: string,
  justChangedIds: number[] = [],
): Promise<{ send: boolean; label?: string }> {
  try {
    const ids = await listOrderReservationIds(admin, reservationId)
    if (ids.length <= 1) return { send: !(await skipsShipmentNotice(admin, reservationId, newStatus)) }
    const units = await listUnits(admin, ids)
    const current = new Set([reservationId, ...justChangedIds])
    if (newStatus === 'shipped' && units.filter((u) => current.has(u.id)).every((u) => u.pickup_method === 'visit')) return { send: false }
    if (units.some((u) => !current.has(u.id) && wasNotified(u, newStatus))) return { send: false }
    const label = await orderProductLabel(admin, reservationId, units.filter((u) => !DEAD.has(u.status)).length)
    return label ? { send: true, label } : { send: true }
  } catch (err) {
    // 확인할 수 없으면 안내를 놓치는 쪽보다 보내는 쪽
    console.error('[order-notice] 같은 예약 확인 실패:', err)
    return { send: true }
  }
}

/** 단계 안내(대화카드 + 푸시) — 예약당 1회, 실패해도 상태 전이에 영향 없음 */
export async function sendOrderStageNotice(
  admin: SupabaseClient,
  reservationId: number,
  newStatus: string,
  notifyType: string,
  justChangedIds: number[] = [],
): Promise<void> {
  const plan = await planOrderStageNotice(admin, reservationId, newStatus, justChangedIds)
  if (!plan.send) return
  try {
    const { error } = await admin.rpc('send_rental_chat_notification', {
      p_reservation_id: reservationId,
      p_notify_type: notifyType,
      ...(plan.label ? { p_product_label: plan.label } : {}),
    })
    if (error) console.error('[order-notice] 대화카드 발송 실패:', error)
  } catch (err) {
    console.error('[order-notice] 대화카드 발송 실패:', err)
  }
  try {
    if (plan.label) await sendReservationLifecyclePush(admin, reservationId, notifyType, { productNameOverride: plan.label })
    else await sendReservationLifecyclePush(admin, reservationId, notifyType)
  } catch (err) {
    console.error('[order-notice] 푸시 발송 실패:', err)
  }
}

/** 예약변경(결제 취소 후 재발행) 안내 — 카드 1건 + 푸시 1건. 이미 취소돼 있던 장비는 뺀다 */
export async function sendOrderChangeNotice(
  admin: SupabaseClient,
  reservationId: number,
  orderReservationIds: number[],
): Promise<void> {
  let ids = orderReservationIds
  let label: string | undefined
  let rep = reservationId
  try {
    const live = (await listUnits(admin, orderReservationIds)).filter((u) => !DEAD.has(u.status)).map((u) => u.id)
    if (live.length > 0) ids = [...live].sort((a, b) => a - b)
    rep = Math.min(...ids) // 묶음 카드와 같은 대표
    label = await orderProductLabel(admin, rep, ids.length)
  } catch (err) {
    console.error('[order-notice] 예약변경 대상 확인 실패:', err)
  }
  try {
    const { error } = await admin.rpc('send_rental_chat_notification_batch', {
      p_reservation_ids: ids,
      p_notify_type: 'payment_cancelled_reissue',
    })
    if (error) console.error('[order-notice] 예약변경 대화카드 발송 실패:', error)
  } catch (err) {
    console.error('[order-notice] 예약변경 대화카드 발송 실패:', err)
  }
  try {
    if (label) await sendReservationLifecyclePush(admin, rep, 'payment_cancelled_reissue', { productNameOverride: label })
    else await sendReservationLifecyclePush(admin, rep, 'payment_cancelled_reissue')
  } catch (err) {
    console.error('[order-notice] 예약변경 푸시 발송 실패:', err)
  }
}
