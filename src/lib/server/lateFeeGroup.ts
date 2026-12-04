/**
 * 연체료는 예약(주문) 1건 단위로 안내·결제한다 (2026-12-04).
 * 기록(late_fees)은 장비별 1건 그대로이고, 같은 주문의 미납분을 묶어 한 번에 청구·결제한다.
 * 일괄 결제 자체는 DB 함수(pay_late_fee_mock·admin_confirm_late_fee_paid, Migration #881)가 원자적으로 처리한다.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { listOrderReservationIds } from '$lib/server/dheroOrderUnits'
import { orderProductLabel } from '$lib/server/orderUnitNotice'

export interface LateFeeGroupItem {
  id: string
  reservation_id: number
  fee_amount: number
  hours_late: number
  is_paid: boolean
  paid_at: string | null
}

/** 같은 주문에 속한 장비들의 연체료 전부(예약 id 순). 조회 실패는 오류로 던진다 */
export async function loadLateFeeGroup(admin: SupabaseClient, reservationId: number): Promise<LateFeeGroupItem[]> {
  const ids = await listOrderReservationIds(admin, reservationId)
  const { data, error } = await admin
    .from('late_fees')
    .select('id, reservation_id, fee_amount, hours_late, is_paid, paid_at')
    .in('reservation_id', ids)
  if (error) throw error
  return ((data ?? []) as LateFeeGroupItem[]).slice().sort((a, b) => a.reservation_id - b.reservation_id)
}

export function unpaidTotal(items: LateFeeGroupItem[]): number {
  return items.filter((i) => !i.is_paid).reduce((sum, i) => sum + Number(i.fee_amount), 0)
}

export interface ClaimedLateFeeRow {
  late_fee_id: string
  rsv_id: number
  amount: number | string
}

export interface LateFeeNoticeGroup {
  lateFeeId: string
  reservationId: number
  feeAmount: number
  productLabel?: string
  /** 이번에 선점한 연체료 — 발송 실패 시 이 id 들을 되돌린다 */
  claimedIds: string[]
}

/** 크론이 선점한 연체료를 예약(주문)별 안내 1건으로 묶는다. 금액은 그 예약의 미납 합계 */
export async function groupClaimedLateFees(admin: SupabaseClient, claimed: ClaimedLateFeeRow[]): Promise<LateFeeNoticeGroup[]> {
  const groups: { ids: number[]; rows: ClaimedLateFeeRow[] }[] = []
  for (const row of claimed) {
    const found = groups.find((g) => g.ids.includes(row.rsv_id))
    if (found) found.rows.push(row)
    else groups.push({ ids: await listOrderReservationIds(admin, row.rsv_id), rows: [row] })
  }

  const result: LateFeeNoticeGroup[] = []
  for (const { rows } of groups) {
    const first = rows[0]
    const notice: LateFeeNoticeGroup = {
      lateFeeId: first.late_fee_id,
      reservationId: first.rsv_id,
      feeAmount: rows.reduce((sum, r) => sum + Number(r.amount), 0),
      claimedIds: rows.map((r) => r.late_fee_id),
    }
    try {
      const unpaid = (await loadLateFeeGroup(admin, first.rsv_id)).filter((i) => !i.is_paid)
      if (unpaid.length > 0) {
        notice.lateFeeId = unpaid[0].id
        notice.reservationId = unpaid[0].reservation_id
        notice.feeAmount = unpaid.reduce((sum, i) => sum + Number(i.fee_amount), 0)
        const label = await orderProductLabel(admin, notice.reservationId, unpaid.length)
        if (label) notice.productLabel = label
      }
    } catch (err) {
      console.error('[late-fee/group] 예약 합계 확인 실패:', err)
    }
    result.push(notice)
  }
  return result
}
