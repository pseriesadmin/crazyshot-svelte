// 주문서 인쇄용 품목 묶음 — 묶음·순서·표기는 계약서(buildLineItems)와 같은 곳에서 만들고, 상품코드만 함께 싣는다.
import { buildLineItemsWithCodes, type ReservationForLineItems } from '$lib/utils/contractLineItems'

export interface OrderSheetRow {
  kind: '' | '결합' | '옵션' | '구성'
  name: string
  codes: string[]
  qty: number
  price: string
  components: string
}

/** 상품 1종(같은 옵션·결합 구성) — 첫 줄이 본상품, 나머지가 결합·옵션·패키지 구성품 */
export interface OrderSheetGroup {
  no: number
  rows: OrderSheetRow[]
}

export function buildOrderSheetItems(reservations: ReservationForLineItems[]): OrderSheetGroup[] {
  const groups: OrderSheetGroup[] = []
  for (const { item, codes } of buildLineItemsWithCodes(reservations)) {
    const kind = (/┖\[(결합|옵션|구성)\]/.exec(item.상품명)?.[1] ?? '') as OrderSheetRow['kind']
    if (kind === '') groups.push({ no: groups.length + 1, rows: [] })
    groups[groups.length - 1].rows.push({
      kind,
      name: item.상품명.replace(/^\s*┖\[(결합|옵션|구성)\]\s*/, ''),
      codes,
      qty: Number(item.수량) || 0,
      price: item.금액,
      components: item.비고 ?? '-',
    })
  }
  return groups
}
