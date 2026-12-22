// trackInput.ts — 행동 기록·검색 클릭 서버 주소의 입력 검사 (Migration #929·#930, 2026-12-22)
// 규칙은 DB 함수 track_behavior_event(#921)와 같다 — 한쪽을 바꾸면 함께 바꾼다. 형식이 틀리면 null(저장하지 않음).

const EVENT_TYPES = new Set(['pageview', 'click', 'search', 'wishlist', 'cart_add', 'purchase', 'coupon_use', 'review'])
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_EVENT_DATA_BYTES = 2048

export interface TrackEventInput {
  sessionId: string
  eventType: string
  eventData: Record<string, unknown> | null
  pagePath: string | null
  deviceType: 'pc' | 'mobile' | null
  referrer: string | null
}

export interface SearchClickInput {
  searchLogId: string
  productId: string
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function optionalText(v: unknown, max: number): string | null {
  return typeof v === 'string' && v.length > 0 ? v.slice(0, max) : null
}

export function parseTrackEventBody(body: unknown): TrackEventInput | null {
  if (!isRecord(body)) return null
  const sessionId = body.session_id
  const eventType = body.event_type
  if (typeof sessionId !== 'string' || sessionId.length < 1 || sessionId.length > 64) return null
  if (typeof eventType !== 'string' || !EVENT_TYPES.has(eventType)) return null

  const device = body.device_type
  if (device !== undefined && device !== null && device !== 'pc' && device !== 'mobile') return null

  const data = body.event_data
  let eventData: Record<string, unknown> | null = null
  if (data !== undefined && data !== null) {
    if (!isRecord(data)) return null
    if (new TextEncoder().encode(JSON.stringify(data)).length > MAX_EVENT_DATA_BYTES) return null
    eventData = data
  }

  return {
    sessionId,
    eventType,
    eventData,
    pagePath: optionalText(body.page_path, 500),
    deviceType: device === 'pc' || device === 'mobile' ? device : null,
    referrer: optionalText(body.referrer, 2000),
  }
}

/**
 * 서버가 확인한 방문자 키(vk)를 부가정보에 붙인다 — 인기 검색어가 "서로 다른 방문자 수"를 셀 때 브라우저가 정한 접속 번호 대신 이 값을 쓴다.
 * 브라우저가 보낸 vk 는 항상 버린다. 붙였을 때 2048바이트를 넘으면 null — 호출부는 저장하지 않는다
 * (방문자 키 없이 저장하면 부가정보를 일부러 크게 채워 "여러 방문자인 척"하는 길이 된다. 정상 기록은 수백 바이트).
 */
export function withVisitorKey(eventData: Record<string, unknown> | null, vk: string): Record<string, unknown> | null {
  const rest: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(eventData ?? {})) if (k !== 'vk') rest[k] = v
  const stamped = { ...rest, vk }
  return new TextEncoder().encode(JSON.stringify(stamped)).length <= MAX_EVENT_DATA_BYTES ? stamped : null
}

export function parseSearchClickBody(body: unknown): SearchClickInput | null {
  if (!isRecord(body)) return null
  const searchLogId = body.search_log_id
  const productId = body.product_id
  if (typeof searchLogId !== 'string' || typeof productId !== 'string') return null
  if (!UUID_RE.test(searchLogId) || !UUID_RE.test(productId)) return null
  return { searchLogId, productId }
}
