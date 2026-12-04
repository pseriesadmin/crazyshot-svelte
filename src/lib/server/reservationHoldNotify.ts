/**
 * 예약접수안내(채팅카드 + 푸시) — 예약(주문) 1건당 한 번.
 *
 * 장비는 예약행이 1대당 1건이지만 고객에게는 한 예약이다. 주문 생성이 번호를 하나로 합친 **뒤에만** 부른다
 * (그 전에 보내면 카드가 장비 수만큼 나가고, 합쳐지면 사라지는 번호가 적힌다). 문자는 보내지 않는 알림이다.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { sendReservationLifecyclePush } from '$lib/server/push'
import { applyParentFieldsToRowProducts } from '$lib/server/products/resolveParentProductFields'

type NoticeRow = {
  id: number
  duration_type: string | null
  products: { name?: string } | { name?: string }[] | null
}

/** 아직 주문에 올라가지 않은 예약(이번에 새로 접수되는 것) — 주문 생성 **전에** 불러야 한다 */
export async function findUnsubmittedReservationIds(admin: SupabaseClient, reservationIds: number[]): Promise<number[]> {
  try {
    const { data, error } = await admin.from('order_items').select('reservation_id').in('reservation_id', reservationIds)
    if (error) throw error
    const linked = new Set(((data ?? []) as { reservation_id: number | null }[]).map((r) => Number(r.reservation_id)))
    return reservationIds.filter((id) => !linked.has(id))
  } catch (err) {
    console.error('[hold-notice] 접수 여부 확인 실패:', err)
    return reservationIds
  }
}

/** 새로 접수된 예약 묶음의 접수안내 1회. 실패해도 예약 신청 결과에 영향 없음 */
export async function sendOrderHoldNotice(admin: SupabaseClient, userId: string, reservationIds: number[]): Promise<void> {
  if (reservationIds.length === 0) return
  try {
    const { data, error } = await admin
      .from('rental_reservations')
      .select('id, duration_type, products!rental_reservations_product_id_fkey(name, parent_product_id)')
      .in('id', reservationIds)
      .eq('user_id', userId)
      .eq('status', 'hold')
    if (error) throw error
    // 대표는 대여 장비 우선(카드의 반납기한·일시가 대표 줄 값이다), 그 안에서는 먼저 만든 예약
    const rank = (r: NoticeRow): number => (r.duration_type === 'purchase' ? 1 : 0)
    const rows = ((data ?? []) as unknown as NoticeRow[]).slice().sort((a, b) => rank(a) - rank(b) || a.id - b.id)
    // 판매전용 단독 신청은 곧바로 결제로 가므로 접수안내 대신 결제 후 승인 알림만 보낸다
    if (rows.length === 0 || rows.every((r) => r.duration_type === 'purchase')) return

    await applyParentFieldsToRowProducts(rows, ['name'], admin)
    const first = rows[0]
    const product = Array.isArray(first.products) ? first.products[0] : first.products
    const label = rows.length > 1 ? `${product?.name ?? '상품'} 외 ${rows.length - 1}개 상품` : undefined

    const { error: chatError } = await admin.rpc('send_rental_chat_notification', {
      p_reservation_id: first.id,
      p_notify_type: 'reservation_hold',
      ...(label ? { p_product_label: label } : {}),
    })
    if (chatError) console.error('[hold-notice] 대화카드 발송 실패:', chatError)

    await sendReservationLifecyclePush(admin, first.id, 'reservation_hold', label ? { productNameOverride: label } : undefined)
  } catch (err) {
    console.error('[hold-notice] 접수안내 발송 실패:', err)
  }
}
