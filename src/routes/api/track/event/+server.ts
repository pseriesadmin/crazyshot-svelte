// POST /api/track/event — 방문자 행동 기록(페이지 열람·상품 조회·검색 등) 저장 (Migration #929·#930, 2026-12-22)
// 예전에는 브라우저가 DB 함수(track_behavior_event)를 직접 불렀다 — 로그인 없이 누구나 무제한으로 가짜 조회 기록을 남겨
// 인기 검색어·많이 본 순을 부풀릴 수 있어, 서버 경유로 바꾸고 접속지별 횟수를 DB 에서 원자적으로 제한한다.
// 원칙: 분석 기록은 화면 흐름에 영향을 주면 안 된다 — 형식 오류·한도 초과·저장 실패 모두 내용 없는 204 로 답한다.
import { getGuardAdmin } from '$lib/server/guard/instance'
import { ipRateKey, takeRates } from '$lib/server/guard/rateLimit'
import { parseTrackEventBody, withVisitorKey } from '$lib/server/trackInput'
import { countableUserId, visitorKey } from '$lib/server/visitorKey'
import type { RequestHandler } from './$types'

const MAX_BODY_CHARS = 8192
const done = (): Response => new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } })

export const POST: RequestHandler = async ({ request, locals, getClientAddress }) => {
  const text = await request.text().catch(() => '')
  if (text.length === 0 || text.length > MAX_BODY_CHARS) return done()
  let body: unknown
  try { body = JSON.parse(text) } catch { return done() }
  const input = parseTrackEventBody(body)
  if (!input) return done()

  const admin = getGuardAdmin()
  if (!admin) return done()

  let rawIp = ''
  try { rawIp = getClientAddress() } catch { /* dev·프리렌더 — 공용 키로 제한 */ }
  const ip = ipRateKey(rawIp)
  // 접속지: 분당 120건·시간당 1,500건. 정상 사용은 접속당 하루 최대 44건(2026-12-18 실측) — 사무실·학교처럼 여럿이 함께 쓰는 접속지를 넉넉히 허용
  const allowed = await takeRates(admin, [
    { bucket: 'track_event_ip_min', key: ip, windowSeconds: 60, max: 120 },
    { bucket: 'track_event_ip_hour', key: ip, windowSeconds: 3600, max: 1500 },
  ])
  if (!allowed) return done()

  let userId: string | null = null
  try {
    const { session } = await locals.safeGetSession()
    userId = countableUserId(session?.user)
  } catch { /* 세션 확인 실패 — 비로그인 기록으로 저장 */ }

  // 방문자 키를 붙일 수 없는(너무 큰) 부가정보는 저장하지 않는다
  const eventData = withVisitorKey(input.eventData, visitorKey(userId, rawIp))
  if (!eventData) return done()

  const { error } = await admin.rpc('track_behavior_event', {
    p_user_id: userId,
    p_session_id: input.sessionId,
    p_event_type: input.eventType,
    p_event_data: eventData,
    p_page_path: input.pagePath,
    p_device_type: input.deviceType,
    p_referrer: input.referrer,
  })
  if (error) console.error('[api/track/event] 저장 실패:', error.message)
  return done()
}
