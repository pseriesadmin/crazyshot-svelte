// POST /api/pwa/a2hs-dismiss — '홈 화면에 추가' 안내를 닫았다는 표시를 서버 쿠키로 남긴다.
// Safari 는 화면 스크립트가 저장한 값을 7일간 방문이 없으면 지우므로, 서버가 심은 쿠키를 함께 둔다.
// 로그인·입력값 없음. 할 수 있는 일은 그 브라우저에서 안내를 숨기는 것뿐이다.
import type { RequestHandler } from './$types'
import { A2HS_DISMISSED_COOKIE } from '$lib/utils/iosPwa'

export const POST: RequestHandler = ({ cookies }) => {
	cookies.set(A2HS_DISMISSED_COOKIE, '1', {
		path: '/',
		maxAge: 60 * 60 * 24 * 365,
		sameSite: 'lax',
		httpOnly: false, // 노출 여부를 화면에서 판정한다
	})
	return new Response(null, { status: 204 })
}
