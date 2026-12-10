// 휴대폰에 '홈 화면에 추가'로 설치한 앱은 PC 관리자 화면(최소 폭 1280px)에 머물지 않는다 —
// 로그인 직후·권한 안내·링크 이동으로 /cms 화면에 들어오면 같은 업무의 현장앱(/cms/mobile) 화면으로 보낸다.

const MOBILE_COUNTERPARTS: ReadonlyArray<readonly [string, string]> = [
  ['/cms/chat', '/cms/mobile/chat'],
  ['/cms/products', '/cms/mobile/products'],
  ['/cms/rentals', '/cms/mobile/rentals'],
  ['/cms/reservation', '/cms/mobile/rentals'],
]

const within = (pathname: string, base: string): boolean => pathname === base || pathname.startsWith(`${base}/`)

// 알림 링크가 가리키는 대상 — 현장앱 화면이 알아듣는 값만 넘긴다(PC 목록의 status·검색 조건은 버린다)
const CARRIED_PARAMS: Readonly<Record<string, { key: string; valid: RegExp }>> = {
  '/cms/mobile/chat': { key: 'session', valid: /^[\w-]+$/ },
  '/cms/mobile/rentals': { key: 'selected', valid: /^[1-9]\d*$/ },
}

/** 옮겨 갈 필요가 없으면 null (현장앱·로그인·관리자 밖 화면) */
export function mobileAppRedirectPath(pathname: string, search = ''): string | null {
  if (!within(pathname, '/cms') || within(pathname, '/cms/mobile') || within(pathname, '/cms/login')) return null
  const target = MOBILE_COUNTERPARTS.find(([desktop]) => within(pathname, desktop))?.[1] ?? '/cms/mobile'
  const carried = CARRIED_PARAMS[target]
  const value = carried ? new URLSearchParams(search).get(carried.key) : null
  return value && carried.valid.test(value) ? `${target}?${carried.key}=${value}` : target
}

/** 휴대폰 크기 화면 — 태블릿·PC는 PC 관리자 화면을 그대로 쓴다 */
export function isPhoneScreen(): boolean {
  return typeof window !== 'undefined' && Math.min(window.screen.width, window.screen.height) < 768
}
