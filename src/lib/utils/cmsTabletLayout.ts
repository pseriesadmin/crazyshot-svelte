// PC CMS 는 1280 폭 고정이 원칙이고, 상담 채팅 화면만 태블릿 폭(744~1279)에 맞춰 배치를 바꾼다(2026-12-24 Stephen 지시).
// 현장앱(/cms/mobile)과는 별개. 폭 값은 cms/+layout.svelte·AdminChatPanel.svelte 의 media query 와 같아야 한다.
export const CMS_TABLET_MIN_PX = 744
export const CMS_DESKTOP_MIN_PX = 1280

/** 짧은 변이 이보다 작으면 가로로 눕힌 휴대폰이다 */
export const CMS_TABLET_MIN_SHORT_SIDE_PX = 600

export function isTabletFluidPath(pathname: string): boolean {
  return pathname === '/cms/chat'
}

/** 화면 기준 폭을 1280 으로 축소하지 않고 기기 폭을 그대로 쓸지 */
export function usesDeviceWidth(pathname: string, screenWidth: number, shortSide: number): boolean {
  return isTabletFluidPath(pathname) && shortSide >= CMS_TABLET_MIN_SHORT_SIDE_PX && screenWidth >= CMS_TABLET_MIN_PX && screenWidth < CMS_DESKTOP_MIN_PX
}
