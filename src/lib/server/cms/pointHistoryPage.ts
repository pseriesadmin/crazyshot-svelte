// CMS 고객 '포인트·쿠폰' 이력 — 포인트 거래와 쿠폰 발급·사용을 최신순으로 합쳐 한 쪽씩 내려준다.
// 출처마다 따로 offset 을 세므로, 같은 시각에 일괄 발급된 쿠폰이 몰려 있어도 빠지거나 겹치지 않는다.

export type HistoryTab = 'earn' | 'spend'
export const HISTORY_PAGE_SIZE = 50

interface PointLike {
  id: string
  created_at: string
}
interface CouponLike {
  id: string
  created_at: string
  used_at: string | null
}

export type HistoryPageItem<P, C> = { kind: 'point'; row: P } | { kind: 'coupon'; row: C }

/** pointRows·couponRows 는 각 offset 부터 최신순으로 (pageSize + 1)줄까지 읽은 것 */
export function mergeHistoryPage<P extends PointLike, C extends CouponLike>(
  pointRows: P[],
  couponRows: C[],
  tab: HistoryTab,
  pageSize: number = HISTORY_PAGE_SIZE,
): { items: HistoryPageItem<P, C>[]; usedPoints: number; usedCoupons: number; hasMore: boolean } {
  // 적립 탭의 쿠폰 시각은 발급, 소진 탭은 사용
  const couponTime = (c: C): number => Date.parse(tab === 'spend' ? (c.used_at ?? c.created_at) : c.created_at)
  const items: HistoryPageItem<P, C>[] = []
  let p = 0
  let c = 0
  while (items.length < pageSize && (p < pointRows.length || c < couponRows.length)) {
    const takePoint =
      c >= couponRows.length || (p < pointRows.length && Date.parse(pointRows[p].created_at) >= couponTime(couponRows[c]))
    if (takePoint) items.push({ kind: 'point', row: pointRows[p++] })
    else items.push({ kind: 'coupon', row: couponRows[c++] })
  }
  return { items, usedPoints: p, usedCoupons: c, hasMore: p < pointRows.length || c < couponRows.length }
}
