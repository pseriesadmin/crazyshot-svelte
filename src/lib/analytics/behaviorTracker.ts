/**
 * behaviorTracker.ts — 클라이언트 행동 이벤트 수집 유틸
 * Phase 2 CDP Input Layer
 *
 * 사용법:
 *   import { trackEvent } from '$lib/analytics/behaviorTracker'
 *   trackEvent('pageview', { title: '상품 목록' })
 *
 * 저장은 서버 주소(POST /api/track/event)로만 한다 — 브라우저가 DB 기능을 직접 부르지 않는다(Migration #929·#930, 2026-12-22).
 * 회원 번호는 서버가 로그인 정보에서 확인하고, 접속지별 횟수 제한도 서버가 건다.
 */

import { browser } from '$app/environment'

export type BehaviorEventType =
  | 'pageview'
  | 'click'
  | 'search'
  | 'wishlist'
  | 'cart_add'
  | 'purchase'
  | 'coupon_use'
  | 'review'

export interface TrackEventPayload {
  event_type: BehaviorEventType
  event_data?: Record<string, unknown>
  page_path?: string
}

function getSessionId(): string {
  if (!browser) return ''
  const key = 'cs_session_id'
  let id = sessionStorage.getItem(key)
  if (!id) {
    id = crypto.randomUUID()
    sessionStorage.setItem(key, id)
  }
  return id
}

function getDeviceType(): 'pc' | 'mobile' {
  if (!browser) return 'pc'
  return window.innerWidth < 768 ? 'mobile' : 'pc'
}

export async function trackEvent(
  eventType: BehaviorEventType,
  eventData?: Record<string, unknown>
): Promise<void> {
  if (!browser) return

  // 분석 이벤트는 어떤 경우에도 사용자 흐름에 영향을 주면 안 된다 — 전체를 try/catch로 감싸고 실패는 경고 로그만 남긴다.
  try {
    // keepalive — 페이지를 떠나는 순간의 기록도 전송이 끊기지 않게 한다. 응답 내용은 쓰지 않는다(서버는 항상 204).
    await fetch('/api/track/event', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      keepalive: true,
      body: JSON.stringify({
        session_id: getSessionId(),
        event_type: eventType,
        event_data: eventData ?? null,
        page_path: window.location.pathname,
        device_type: getDeviceType(),
        referrer: document.referrer || null,
      }),
    })
  } catch (e) {
    console.warn('[behaviorTracker] trackEvent 예외:', e instanceof Error ? e.message : e)
  }
}

export function trackPageView(extraData?: Record<string, unknown>): void {
  trackEvent('pageview', {
    title: browser ? document.title : '',
    ...extraData,
  })
}

export function trackSearch(query: string): void {
  trackEvent('search', { query })
}

export function trackProductView(productId: string, productName?: string): void {
  trackEvent('click', { product_id: productId, product_name: productName, action: 'product_view' })
}

export function trackCartAdd(productId: string, rentalDays?: number): void {
  trackEvent('cart_add', { product_id: productId, rental_days: rentalDays })
}

export function trackWishlist(productId: string): void {
  trackEvent('wishlist', { product_id: productId })
}
