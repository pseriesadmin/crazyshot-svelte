// 안드로이드 크롬 계열의 설치창 연결 — 브라우저가 주는 beforeinstallprompt 를 붙잡아 두었다가
// 배너를 눌렀을 때 띄운다. 닫음 기록은 iOS 배너와 같은 값을 쓴다.
import { dismissIosAddToHomeScreenBanner, isA2hsDismissed, isStandaloneDisplayMode } from './iosPwa'

interface InstallPromptEvent extends Event {
  prompt(): Promise<unknown>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

let deferred: InstallPromptEvent | null = null
// 설치창을 한 번 띄웠으면(취소 포함) 이번 방문에는 신호가 다시 와도 배너를 내보내지 않는다
let promptedThisVisit = false
const listeners = new Set<() => void>()

function setDeferred(event: InstallPromptEvent | null): void {
  deferred = event
  for (const listener of listeners) listener()
}

// 이벤트는 한 번만 오므로 화면이 그려지기를 기다리지 않고 모듈을 읽을 때 바로 듣는다
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('beforeinstallprompt', (event) => {
    // PC 크롬과 CMS(현장앱) 화면은 브라우저 기본 안내를 그대로 둔다
    if (!/Android/.test(navigator.userAgent) || window.location.pathname.startsWith('/cms')) return
    event.preventDefault()
    setDeferred(event as InstallPromptEvent)
  })
  window.addEventListener('appinstalled', () => {
    if (!deferred) return
    dismissIosAddToHomeScreenBanner()
    setDeferred(null)
  })
}

export function onAndroidInstallChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function canOfferAndroidInstall(): boolean {
  return deferred !== null && !promptedThisVisit && !isStandaloneDisplayMode() && !isA2hsDismissed()
}

export async function promptAndroidInstall(): Promise<void> {
  const event = deferred
  if (!event) return
  deferred = null // 설치창은 이벤트당 한 번만 띄울 수 있다
  promptedThisVisit = true
  try {
    await event.prompt()
    const { outcome } = await event.userChoice
    if (outcome === 'accepted') dismissIosAddToHomeScreenBanner()
  } finally {
    setDeferred(null)
  }
}
