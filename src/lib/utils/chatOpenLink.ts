// chatOpenLink.ts — 문자 속 링크를 누르면 홈과 함께 채팅창이 열리게 하는 주소 약속 (2026-12-07, Stephen 지시)
// 주소에는 대화 식별값·로그인 정보를 담지 않는다 — 링크를 받은 사람의 브라우저에 있는 본인 대화만 열린다.

export const CHAT_OPEN_URL = 'https://crazyshot.kr/?chat=open'

export function wantsChatOpen(url: URL): boolean {
  return url.searchParams.get('chat') === 'open'
}

/** 채팅 열기 표시만 지운 내부 주소 — 새로고침·뒤로가기 때 다시 열리지 않게 한다 */
export function withoutChatOpenParam(url: URL): string {
  const next = new URL(url)
  next.searchParams.delete('chat')
  return `${next.pathname}${next.search}${next.hash}`
}
