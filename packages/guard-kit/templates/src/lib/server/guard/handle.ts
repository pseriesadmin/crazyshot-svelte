// guard/handle.ts — SvelteKit hooks 연결(guard-kit 템플릿). 호스트는 이 핸들을 hooks.server.ts 의 맨 앞에 둔다.
//
//   // src/hooks.server.ts
//   import { sequence } from '@sveltejs/kit/hooks'
//   import { guardHandle } from '$lib/server/guard/handle'
//   export const handle = sequence(guardHandle, appHandle)   // appHandle = 기존 handle
//
// 동작: 차단된 접속지는 여기서 바로 403, 그 밖에는 공격·자동화 징후를 기록하고 통과시킨다.
// 원칙: 검사가 어떤 이유로든 실패해도 요청은 그대로 진행한다(fail-open). 이 블록이 서비스를 멈추게 해서는 안 된다.
// 응답이 만들어진 뒤에는 방문 요약(숫자만)에 한 건을 더한다 — 수집 스위치가 꺼져 있으면 아무 일도 하지 않고, 실패해도 응답은 그대로 나간다.
import type { Handle, RequestEvent } from '@sveltejs/kit'
import { guard } from './instance'
import { readOrigin } from './origin'
import type { RequestInfo } from './types'

/** 차단 응답 문구 — 호스트 문구로 바꿔도 된다(공격자에게 이유·점수를 알려 주지 않는 짧은 문장으로) */
export const GUARD_BLOCK_MESSAGE = '접근이 제한되었습니다. 문제가 계속되면 고객센터로 문의해주세요.'
export const GUARD_THROTTLE_MESSAGE = '요청이 많아 잠시 후 다시 시도해주세요.'

/** 접속지 — 프리렌더·일부 개발 환경에서는 getClientAddress 가 throw 하므로 빈 문자열로 돌려준다(빈 접속지는 검사하지 않고 통과) */
export function clientIp(event: Pick<RequestEvent, 'getClientAddress'>): string {
  try {
    return event.getClientAddress()
  } catch {
    return ''
  }
}

export const guardHandle: Handle = async ({ event, resolve }) => {
  // 서버가 화면을 만들며 스스로 부르는 내부 호출(isSubRequest)은 건너뛴다 — 바깥 요청이 이미 검사를 받았고,
  // 내부 호출에는 브라우저 정보가 없어 '빈 접속정보'로 잘못 기록된다.
  let seen: { info: RequestInfo; flagged: boolean } | null = null
  if (!event.isSubRequest) {
    try {
      const info: RequestInfo = {
        ip: clientIp(event),
        method: event.request.method,
        path: event.url.pathname,
        search: event.url.search,
        userAgent: event.request.headers.get('user-agent') ?? '',
        secFetchSite: event.request.headers.get('sec-fetch-site') ?? '',
        hasReferer: event.request.headers.has('referer'),
        // 접속지 출처(나라·통신망) — Vercel 이 붙여 주는 값. 다른 호스팅이면 readOrigin 이 읽는 머리말 이름을 호스팅사 것으로 바꾼다
        origin: readOrigin((n) => event.request.headers.get(n)),
        // 화면 데이터 요청은 주소에서 '/__data.json' 이 떼어져 온다 — 로그인 전에도 200 이 나가므로 직원 표시에 쓰지 않게 알려 준다
        dataRequest: event.isDataRequest,
      }
      const verdict = await guard.check(info)
      // 속도 제한(학습 대응)에 걸린 요청 — 차단이 아니라 잠시 뒤 다시 되는 429
      if (verdict.throttled && !verdict.blocked) {
        return new Response(GUARD_THROTTLE_MESSAGE, {
          status: 429,
          headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'retry-after': String(verdict.throttled.retryAfterSec) },
        })
      }
      if (verdict.blocked) {
        return new Response(GUARD_BLOCK_MESSAGE, {
          status: 403,
          headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
        })
      }
      seen = { info, flagged: verdict.detections.some((d) => d.score > 0) }
    } catch (err) {
      console.error('[guard] hooks 검사 오류(통과 처리):', err instanceof Error ? err.message : 'unknown')
    }
  }
  const response = await resolve(event)
  try {
    if (seen) guard.observe(seen.info, response.status, seen.flagged)
  } catch {
    // 수집 실패는 응답에 영향을 주지 않는다
  }
  return response
}
