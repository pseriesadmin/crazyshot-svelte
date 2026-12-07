/**
 * 쿠폰 "1인당 사용 횟수" 판정 — 사용자 보유 쿠폰(user_coupons 1행) 기준.
 *
 * 정책(Stephen 확정, 2026-10-02):
 *  - 한 사용자는 같은 쿠폰을 1장만 보유한다(user_coupons UNIQUE(user_id, coupon_id)). "사용 횟수"는 그 1행의 used_count다.
 *  - coupons.per_user_limit: 0 = 무제한(몇 번을 써도 장바구니에 계속 노출), N = N번 사용하면 장바구니 목록에서 제외.
 *  - 한도 미설정(NULL)은 과거 기본값 1회로 취급한다.
 * 서버 정본: private._validate_and_consume_coupon(Migration 623) — 같은 규칙. 장바구니·계약서·마이페이지·CMS 고객 화면이 이 함수를 공유한다.
 */

/**
 * CMS 폼 입력값 → 1인당 사용 횟수. 0은 "무제한"이라 사용자가 명시적으로 입력했을 때만 허용한다.
 * 빈 값·숫자가 아닌 값은 기본값 1(1회)로 처리하고, 음수·소수는 0 이상 정수로 정규화한다.
 */
export function parsePerUserLimit(raw: unknown): number {
  const text = String(raw ?? '').trim()
  if (text === '') return 1
  const n = Number(text)
  if (!Number.isFinite(n)) return 1
  return Math.max(0, Math.floor(n))
}

/** 사용 횟수 — used_at은 있는데 used_count가 0/NULL인 과거 데이터는 1회로 본다 */
export function userCouponUsedCount(
  usedAt: string | null | undefined,
  usedCount: number | null | undefined,
): number {
  if (!usedAt) return 0
  return Math.max(usedCount ?? 0, 1)
}

/** 1인당 사용 횟수를 모두 써서 더 쓸 수 없는 상태인가 */
export function isUserCouponExhausted(
  usedAt: string | null | undefined,
  usedCount: number | null | undefined,
  perUserLimit: number | null | undefined,
): boolean {
  const used = userCouponUsedCount(usedAt, usedCount)
  if (used === 0) return false
  const limit = perUserLimit ?? 1
  if (limit <= 0) return false
  return used >= limit
}

/** 유효기간이 지났는가 — '첫 확인일로부터 N일'은 first_viewed_at 기준(확인 전이면 미만료), 그 밖은 valid_until 기준(장바구니와 동일) */
export function isCouponPeriodExpired(
  coupon: { validity_type?: string | null; valid_days?: number | null; valid_until?: string | null },
  firstViewedAt: string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (coupon.validity_type === 'relative_days') {
    if (!firstViewedAt || !coupon.valid_days) return false
    return new Date(firstViewedAt).getTime() + coupon.valid_days * 86400_000 < nowMs
  }
  return !!coupon.valid_until && new Date(coupon.valid_until).getTime() < nowMs
}

export interface CouponListState {
  status: 'usable' | 'used'
  statusLabel: '사용가능' | '사용완료' | '기간만료'
}

/**
 * 내 쿠폰 '보유 / 사용' 탭 분류(Stephen 확정, 2026-12-07). null = 어느 탭에도 안 보임.
 *  - 횟수를 다 쓴 쿠폰 → 사용(사용완료), 기간과 무관
 *  - 기간이 지났지만 한 번이라도 쓴 쿠폰 → 사용(기간만료)
 *  - 한 번도 안 쓰고 기간이 지난 쿠폰 → 안 보임
 *  - 그 밖 → 보유
 */
export function userCouponListState(
  row: { used_at: string | null; used_count: number | null; first_viewed_at: string | null },
  coupon: { per_user_limit?: number | null; validity_type?: string | null; valid_days?: number | null; valid_until?: string | null },
  nowMs: number = Date.now(),
): CouponListState | null {
  if (isUserCouponExhausted(row.used_at, row.used_count, coupon.per_user_limit)) return { status: 'used', statusLabel: '사용완료' }
  if (!isCouponPeriodExpired(coupon, row.first_viewed_at, nowMs)) return { status: 'usable', statusLabel: '사용가능' }
  return userCouponUsedCount(row.used_at, row.used_count) > 0 ? { status: 'used', statusLabel: '기간만료' } : null
}
