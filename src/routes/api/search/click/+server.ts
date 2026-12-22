// POST /api/search/click — 검색 결과에서 누른 상품 기록(검색 학습의 입구) (Migration #929·#930, 2026-12-22)
// 예전에는 브라우저가 DB 함수(record_search_click)를 직접 불렀다 — 서버 경유로 바꾸고 접속지별 횟수를 제한한다.
// 같은 검색+상품 1회·24시간 경과 무시·검색당 20개 같은 검증은 DB 함수(#780)가 그대로 맡는다.
// 실패는 화면에 영향을 주지 않는다 — 형식 오류·한도 초과·저장 실패 모두 내용 없는 204.
import { getGuardAdmin } from '$lib/server/guard/instance'
import { ipRateKey, takeRates } from '$lib/server/guard/rateLimit'
import { parseSearchClickBody } from '$lib/server/trackInput'
import type { RequestHandler } from './$types'

const done = (): Response => new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } })

export const POST: RequestHandler = async ({ request, getClientAddress }) => {
  const text = await request.text().catch(() => '')
  if (text.length === 0 || text.length > 512) return done()
  let body: unknown
  try { body = JSON.parse(text) } catch { return done() }
  const input = parseSearchClickBody(body)
  if (!input) return done()

  const admin = getGuardAdmin()
  if (!admin) return done()

  let rawIp = ''
  try { rawIp = getClientAddress() } catch { /* dev·프리렌더 — 공용 키로 제한 */ }
  const ip = ipRateKey(rawIp)
  const allowed = await takeRates(admin, [
    { bucket: 'search_click_ip_min', key: ip, windowSeconds: 60, max: 60 },
    { bucket: 'search_click_ip_hour', key: ip, windowSeconds: 3600, max: 600 },
  ])
  if (!allowed) return done()

  const { error } = await admin.rpc('record_search_click', { p_search_log_id: input.searchLogId, p_product_id: input.productId })
  if (error) console.error('[api/search/click] 저장 실패:', error.message)
  return done()
}
