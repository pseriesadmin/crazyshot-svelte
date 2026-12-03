// src/lib/utils/iosPwa.ts
// iOS Safari "홈 화면에 추가" 안내 배너 판정 헬퍼 — 순수 브라우저 감지 로직만 담당
// (iOS 16.4+ Safari는 standalone(홈 화면 설치) 웹앱에서만 Web Push를 허용하는 플랫폼 제약이
// 있어, 배너를 통해 설치를 유도한다 — service-operations.md §15 참고)

export const IOS_A2HS_DISMISSED_KEY = 'cs-ios-a2hs-dismissed'

export function isIOSDevice(): boolean {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent
  // Mac 의 안드로이드 모의 화면은 platform 이 MacIntel 로 남아 아래 iPadOS 판정에 걸린다
  if (/Android/.test(ua)) return false
  const isClassicIOS = /iPad|iPhone|iPod/.test(ua) && !('MSStream' in window)
  // iPadOS 13+는 UA에서 데스크탑 Safari로 위장하므로 터치 포인트로 별도 판별
  const isIPadOS13Up = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1
  return isClassicIOS || isIPadOS13Up
}

export function isStandaloneDisplayMode(): boolean {
  if (typeof window === 'undefined') return false
  const nav = navigator as Navigator & { standalone?: boolean }
  return window.matchMedia('(display-mode: standalone)').matches || nav.standalone === true
}

// 닫음 표시 쿠키 — 서버(/api/pwa/a2hs-dismiss)가 심는다. Safari 가 localStorage 를 지워도 남는다
export const A2HS_DISMISSED_COOKIE = 'cs-a2hs-dismissed'

function hasDismissedCookie(): boolean {
  if (typeof document === 'undefined') return false
  return document.cookie.split(';').some((c) => c.trim() === `${A2HS_DISMISSED_COOKIE}=1`)
}

function rememberOnServer(): void {
  // 실패해도 localStorage·메모리 값으로 숨김은 유지된다
  void fetch('/api/pwa/a2hs-dismiss', { method: 'POST', keepalive: true }).catch(() => {})
}

export function shouldShowIosAddToHomeScreenBanner(): boolean {
  if (typeof window === 'undefined') return false
  if (!isIOSDevice() || isStandaloneDisplayMode()) return false
  return !isA2hsDismissed()
}

// 닫은 적이 있는지 — iOS·안드로이드 배너가 함께 쓴다
export function isA2hsDismissed(): boolean {
  if (dismissedInMemory || hasDismissedCookie()) return true
  try {
    if (window.localStorage.getItem(IOS_A2HS_DISMISSED_KEY) !== 'true') return false
    rememberOnServer() // 쿠키 도입 전에 닫은 사용자
    return true
  } catch {
    // 저장소 접근 불가(사생활 보호 모드 등) — 영구 기록은 못 하므로 이번 방문 동안의 메모리 값만 따른다
    return false
  }
}

// 저장소 쓰기가 막힌 환경에서도 닫은 뒤 같은 방문 중에는 다시 뜨지 않게 하는 보조 값
let dismissedInMemory = false

export function dismissIosAddToHomeScreenBanner(): void {
  if (typeof window === 'undefined') return
  dismissedInMemory = true
  try {
    window.localStorage.setItem(IOS_A2HS_DISMISSED_KEY, 'true')
  } catch {
    // 저장 실패는 무시 — 메모리 값으로 이번 방문만 차단
  }
  rememberOnServer()
}
