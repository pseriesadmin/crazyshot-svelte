import { hasSettingsAccess } from '$lib/utils/cmsPermissions'

/**
 * 크레이지로그 본문에 "원본 HTML 그대로"(이미지·배치·글자 스타일)를 싣고 보여줄 수 있는 작성자인지 — CMS 관리자(manager 이상)만 (2026-12-01, Stephen 확정).
 * 판정 위치가 둘이다:
 *   · 편집기(크레이지로그 쓰기·수정): 원본 HTML 붙여넣기 허용 여부 — 화면 편의일 뿐 보안 경계가 아니다.
 *   · 상세 화면 서버 로더(view/[slug]): 글을 보여줄 때 작성자의 "현재" 역할로 정화 강도를 정한다 — 이쪽이 실제 보안 경계다(작성자 강등 시 즉시 엄격 정화로 돌아감).
 * 역할 기준을 바꿀 때는 이 함수만 고친다(양쪽이 모두 이 함수를 쓴다).
 */
export function canPublishRichCrazylogHtml(role: string | null | undefined): boolean {
  return hasSettingsAccess(role ?? '')
}
