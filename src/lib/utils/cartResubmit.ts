/**
 * 장바구니 재신청 판정 — 신청이 접수된 예약은 재발행·승격을 다시 할 수 없고(Migration 865), 주문에서 줄을 빼지도 않는다.
 * 접수 뒤 같은 화면에서 다시 누를 때는 처음 신청한 구성 그대로만 받는다(선택 해제·수량 변경·추가는 'composition').
 * 판매 직접결제는 결제 전 수령 정보 변경이 허용되므로(Migration 867) 접수한 줄을 다시 저장한다(resave).
 * memo: 예약 id → 접수 당시 일정·방식 서명.
 */
interface Line {
  reservationIds: string[]
}

export interface ResubmitPlan<T> {
  /** 처음 접수하는 줄 — 재발행·승격·저장 대상 */
  fresh: T[]
  /** 접수한 줄 중 수령 정보만 다시 저장할 대상(판매 직접결제) */
  resave: T[]
  blocked: 'composition' | 'changed' | null
}

export function rememberSubmitted<T extends Line>(memo: Map<string, string>, items: T[], signature: (item: T) => string): void {
  for (const item of items) {
    const value = signature(item)
    for (const id of item.reservationIds) memo.set(id, value)
  }
}

export function splitResubmit<T extends Line>(
  memo: ReadonlyMap<string, string>,
  items: T[],
  signature: (item: T) => string,
  directPay: boolean,
): ResubmitPlan<T> {
  if (memo.size === 0) return { fresh: items, resave: [], blocked: null }

  const ids = items.flatMap((item) => item.reservationIds)
  if (ids.length !== memo.size || !ids.every((id) => memo.has(id))) return { fresh: [], resave: [], blocked: 'composition' }
  if (directPay) return { fresh: [], resave: items, blocked: null }

  const changed = items.some((item) => {
    const value = signature(item)
    return item.reservationIds.some((id) => memo.get(id) !== value)
  })
  return { fresh: [], resave: [], blocked: changed ? 'changed' : null }
}
