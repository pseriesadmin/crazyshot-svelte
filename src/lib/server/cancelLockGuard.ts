import type { SupabaseClient } from '@supabase/supabase-js'
import { isAdminCancelLocked, isAdminChangeLocked } from '$lib/utils/canCancelReservation'

export type CancelLockResult = { ok: true } | { ok: false; status: 409 | 500; message: string }

const READ_FAILED: CancelLockResult = { ok: false, status: 500, message: '예약 단계를 확인하지 못해 처리하지 않았습니다(환불되지 않음). 잠시 후 다시 시도해 주세요.' }

type UnitRow = { id: number; status: string }

/** 관리자 예약취소·환불 직전 확인 — 출고중까지 통과하고 대여중부터 막는다. */
export function checkOrderCancelLock(admin: SupabaseClient, reservationId: number): Promise<CancelLockResult> {
  return checkOrderLock(admin, reservationId, (u) => isAdminCancelLocked(u.status),
    '이미 고객이 수령한 상품이 있어 취소할 수 없습니다. 화면을 새로고침해 현재 단계를 확인해 주세요.')
}

/** 관리자 예약변경(환불 후 신청대기) 직전 확인 — 출고중부터 수령 방식과 무관하게 막는다. */
export function checkOrderChangeLock(admin: SupabaseClient, reservationId: number): Promise<CancelLockResult> {
  return checkOrderLock(admin, reservationId, (u) => isAdminChangeLocked(u.status),
    '이미 출고된 상품이 있어 예약변경을 할 수 없습니다. 화면을 새로고침해 현재 단계를 확인해 주세요.')
}

/**
 * 주문 전체 전액 환불 직전의 단계 재확인 — 화면 잠금만으로는 옛 화면에서 누른 요청을 막지 못한다.
 * 주문 안에 잠긴 상품이 하나라도 있거나 단계를 읽지 못하면 환불하지 않는다(fail-closed).
 */
async function checkOrderLock(
  admin: SupabaseClient, reservationId: number, isLocked: (u: UnitRow) => boolean, lockedMessage: string,
): Promise<CancelLockResult> {
  const rows = await readOrderUnits(admin, reservationId)
  if (!rows) return READ_FAILED
  return rows.some(isLocked) ? { ok: false, status: 409, message: lockedMessage } : { ok: true }
}

/** 같은 주문의 상품(예약)별 현재 단계. 하나라도 읽지 못하면 null — 되돌릴 수 없는 처리 전에는 null 이면 멈출 것 */
export async function readOrderUnits(admin: SupabaseClient, reservationId: number): Promise<UnitRow[] | null> {
  const own = await admin.from('order_items').select('order_id').eq('reservation_id', reservationId)
  if (own.error) return null
  const orderIds = [...new Set(((own.data ?? []) as { order_id: number | null }[]).map((r) => r.order_id).filter((v): v is number => v != null))]

  const ids = new Set<number>([reservationId])
  if (orderIds.length > 0) {
    const items = await admin.from('order_items').select('reservation_id').in('order_id', orderIds)
    if (items.error) return null
    for (const r of (items.data ?? []) as { reservation_id: number | null }[]) if (r.reservation_id != null) ids.add(r.reservation_id)
  }

  const units = await admin.from('rental_reservations').select('id, status').in('id', [...ids])
  const rows = (units.data ?? []) as UnitRow[]
  return units.error || rows.length === 0 ? null : rows
}
