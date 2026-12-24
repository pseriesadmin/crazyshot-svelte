import { createServerClient } from '@supabase/ssr'
import type { Handle } from '@sveltejs/kit'
import { stringify } from 'devalue'
import { requireSupabasePublicEnv } from '$lib/env/supabasePublic'
import { getCmsRoleForAction } from '$lib/server/getCmsRoleForAction'
import { REMEMBER_COOKIE, adjustAuthCookieOptions } from '$lib/utils/authCookies'
import { guard } from '$lib/server/guard/instance'
import { readOrigin } from '$lib/server/guard/origin'
import { applySecurityHeaders } from '$lib/server/securityHeaders'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** 라우팅과 동일하게 디코딩·슬래시 병합·소문자화 — 우회 경로 정규화 (디코딩 실패 시 null) */
function normalizePath(pathname: string): string | null {
  try {
    return decodeURIComponent(pathname).replace(/\/{2,}/g, '/').toLowerCase()
  } catch {
    return null
  }
}

/** /cms/** 변경 요청 중 로그인 전 접근이 필요한 /cms/login 을 제외한 대상인지 판정 */
function isCmsMutationGated(method: string, pathname: string): boolean {
  if (SAFE_METHODS.has(method.toUpperCase())) return false
  const path = normalizePath(pathname)
  if (path === null) return true // 판독 불가 경로는 안전측으로 게이트
  if (!(path === '/cms' || path.startsWith('/cms/'))) return false
  return !(path === '/cms/login' || path.startsWith('/cms/login/'))
}

// ⛔ CMS-GATE-ENVELOPE-1(2026-09-28 발견·수정): 이 게이트는 SvelteKit의 form action
// 파이프라인을 거치지 않고 handle()에서 곧바로 Response를 반환하므로, 이전에는 단순
// `{ error }` + 실제 401/403 HTTP 상태로 응답했다. 그런데 클라이언트(ProductDetailPanel.svelte
// 등)는 모든 CMS 저장 요청을 SvelteKit의 ActionResult 규약(`{type,status,data}`, HTTP 상태는
// 항상 200이고 진짜 상태값은 body의 status 필드에 담김 — `fail()`이 실제로 이렇게 동작함)으로
// 가정하고 처리한다. 형식이 다르면:
//   - use:enhance 기반 탭(기본정보·가격정책·대여정책 등)은 `deserialize()`가 `type` 없는
//     객체를 반환해 `applyAction()`의 사양 밖 분기(else)를 타면서 페이지 상태가 깨짐
//   - 커스텀 fetch 기반 탭(옵션상품)은 res.ok만 보고 사유 없이 "저장에 실패했습니다"만 표시
// 세션 만료 등으로 이 게이트가 실제 CMS 요청을 차단할 때마다 두 결함이 함께 발생했다.
// 해결: SvelteKit의 `fail(status, data)`가 실제로 만드는 것과 동일한 봉투
// (`$app/forms`의 deserialize()가 기대하는 devalue 인코딩 + 항상 HTTP 200)로 응답한다 —
// 이러면 기존 `handleSectionSave`/`saveBundles`의 "type==='failure'" 처리 로직이 그대로
// 정상 동작해 실제 차단 사유(인증 필요/권한 없음)가 화면에 정확히 표시된다.
function jsonReject(status: number, message: string): Response {
  const envelope = {
    type: 'failure' as const,
    status,
    data: stringify({ error: message }),
  }
  return new Response(JSON.stringify(envelope), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

export const handle: Handle = async ({ event, resolve }) => {
  try {
    // 보안 관제(Migration #807) — 차단된 접속지는 여기서 바로 403, 그 외에는 공격·자동화 징후를 기록한다.
    // 모든 오류는 통과(fail-open)라 이 검사가 실패해도 서비스는 영향받지 않는다. 세부: src/lib/server/guard/guard.ts
    // 검사 자체가 어떤 이유로든 실패해도 서비스는 그대로 진행(fail-open)
    // 서버가 화면을 만들며 스스로 부르는 내부 호출(isSubRequest)은 건너뛴다 — 바깥 요청이 이미 검사를 받았고, 내부 호출에는 브라우저 정보가 없어 '빈 접속정보'로 잘못 기록된다(2026-12-11)
    // 학습 재료 수집(Migration #926)에 넘길 값 — 검사가 끝난 요청만 응답 뒤에 센다
    let guardSeen: { info: Parameters<typeof guard.check>[0]; flagged: boolean } | null = null
    if (!event.isSubRequest) try {
      let guardIp = ''
      try { guardIp = event.getClientAddress() } catch { /* 프리렌더·dev — 접속지 없음 */ }
      const guardInfo = {
        ip: guardIp,
        method: event.request.method,
        path: event.url.pathname,
        search: event.url.search,
        userAgent: event.request.headers.get('user-agent') ?? '',
        secFetchSite: event.request.headers.get('sec-fetch-site') ?? '',
        hasReferer: event.request.headers.has('referer'),
        origin: readOrigin((n) => event.request.headers.get(n)),
        // 화면 데이터 요청은 주소에서 '/__data.json' 이 떼어져 온다 — 로그인 전에도 200 이 나가므로 직원 표시에 쓰지 않게 알려 준다
        dataRequest: event.isDataRequest,
      }
      const guardVerdict = await guard.check(guardInfo)
      // 속도 제한(학습 대응)에 걸린 요청은 잠시 뒤 다시 되는 429 로 답한다 — 차단이 아니다
      if (guardVerdict.throttled && !guardVerdict.blocked) {
        return new Response('요청이 많아 잠시 후 다시 시도해주세요.', {
          status: 429,
          headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'retry-after': String(guardVerdict.throttled.retryAfterSec) },
        })
      }
      guardSeen = { info: guardInfo, flagged: guardVerdict.detections.some((d) => d.score > 0) }
      if (guardVerdict.blocked) {
        return new Response('접근이 제한되었습니다. 문제가 계속되면 고객센터로 문의해주세요.', {
          status: 403,
          headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
        })
      }
    } catch (guardErr) {
      console.error('[CRAZYSHOT GUARD ERROR]', guardErr instanceof Error ? guardErr.message : 'unknown')
    }

    const { url, anonKey } = requireSupabasePublicEnv()
    event.locals.supabase = createServerClient(
      url,
      anonKey,
      {
        cookies: {
          getAll: () => event.cookies.getAll(),
          setAll: (cookiesToSet) => {
            // 로그인 유지 선택('0'=유지 안 함)이면 인증 쿠키를 세션 쿠키로 쓴다 — 표식 없음·'1'은 기존대로 장기 유지
            const remember = event.cookies.get(REMEMBER_COOKIE)
            cookiesToSet.forEach(({ name, value, options }) => {
              try {
                event.cookies.set(name, value, { ...adjustAuthCookieOptions(options, remember), path: '/' })
              } catch {
                // 응답 생성 후 auth refresh 쿠키 — SSR 안전 무시
              }
            })
          },
        },
      },
    )

    // 요청당 1회만 실제 검증 — Supabase Auth 리전(도쿄)과의 네트워크 왕복이 걸리는
    // getUser() 호출이 한 요청 안에서 여러 +layout.server.ts/+page.server.ts/+server.ts를
    // 거치며 캐싱 없이 중복 호출되어(최대 10회 안팎) 메뉴 이동마다 심각한 지연을 유발하던
    // 문제를 해소 — Promise 자체를 캐싱해 동시 호출도 하나의 네트워크 왕복만 발생시킨다.
    // (실서버 CMS·사용자 화면 전역 심각한 로딩 지연 원인 규명 결과, 2026-09-02)
    const getSessionAndUser = async () => {
      try {
        const { data: { session }, error } = await event.locals.supabase.auth.getSession()
        if (error || !session) return { session: null, user: null }
        // JWT 재검증으로 조작된 토큰 차단
        const { data: { user }, error: userError } = await event.locals.supabase.auth.getUser()
        if (userError || !user) return { session: null, user: null }
        // 돌려주는 session.user 를 getUser() 가 확인한 값으로 교체한다(2026-11-12, Stephen 승인) — getSession() 이 준 session.user 는
        // 쿠키 유래 값이라 라이브러리가 감시용 포장을 씌워 속성을 읽을 때마다 'could be insecure' 경고를 낸다. 확인된 값으로 바꾸면 경고가 사라지고
        // session.user.id 를 읽는 서버 코드가 '검증된 값'을 쓰게 된다(인증 서버 호출은 늘지 않는다 — 이미 getUser() 를 호출함).
        return { session: { ...session, user }, user }
      } catch (sessionErr) {
        // getSession()/getUser()가 {data,error} 형태가 아니라 예외를 던지는 경우
        // (리프레시 토큰 완전 무효화, Auth 서버 네트워크 타임아웃 등) — 예외가 그대로
        // 전파되면 앱 전역(/cart, CMS 전체 등)이 500 에러로 막힌다. 로그인이 풀린
        // 상태와 동일하게 안전 처리한다(CMS 전역 전수검증 2026-09-09).
        console.error('[CRAZYSHOT SESSION CHECK ERROR]', sessionErr)
        return { session: null, user: null }
      }
    }
    let sessionPromise: ReturnType<typeof getSessionAndUser> | null = null
    event.locals.safeGetSession = () => {
      if (!sessionPromise) sessionPromise = getSessionAndUser()
      return sessionPromise
    }

    // CMS 중앙 게이트 — 폼 액션은 +layout.server.ts 가드를 거치지 않으므로
    // /cms/** 변경 요청은 여기서 CMS 직원(어떤 cms_role이든)만 통과시킨다.
    // 세부 등급(manager 이상 등)은 각 액션의 기존 게이트가 담당.
    if (isCmsMutationGated(event.request.method, event.url.pathname)) {
      try {
        const { session } = await event.locals.safeGetSession()
        if (!session) return jsonReject(401, '인증 필요')
        const cmsRole = await getCmsRoleForAction(event.locals)
        if (!cmsRole) return jsonReject(403, '권한 없음')
      } catch (gateErr) {
        console.error('[CRAZYSHOT CMS GATE ERROR]', gateErr)
        return jsonReject(403, '권한 없음')
      }
    }

    const response = await resolve(event, {
      filterSerializedResponseHeaders(name) {
        return name === 'content-range' || name === 'x-supabase-api-version'
      },
    })
    // 보안 헤더(보안 관제 2차 B5, 2026-11-10) — 실패해도 응답은 그대로 내보낸다. 세부: src/lib/server/securityHeaders.ts
    try { applySecurityHeaders(response.headers) } catch { /* 일부 응답은 헤더가 잠겨 있다 — 그대로 통과 */ }
    // 방문 요약 수집 — 숫자만 메모리에 더한다(기다리지 않음). 실패해도 응답은 그대로 내보낸다. 세부: src/lib/server/guard/learner/features.ts
    try { if (guardSeen) guard.observe(guardSeen.info, response.status, guardSeen.flagged) } catch { /* 수집 실패 — 무시 */ }
    return response
  } catch (err) {
    console.error('[CRAZYSHOT SSR ERROR]', err)
    throw err
  }
}
