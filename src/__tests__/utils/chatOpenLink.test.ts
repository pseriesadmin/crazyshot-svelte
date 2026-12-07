import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { CHAT_OPEN_URL, wantsChatOpen, withoutChatOpenParam } from '$lib/utils/chatOpenLink'

describe('문자 링크로 채팅창 열기 (2026-12-07)', () => {
  it('문자에 넣는 주소는 크레이지샷 홈 + 채팅 열기 표시이며 대화 식별값을 담지 않는다', () => {
    expect(CHAT_OPEN_URL).toBe('https://crazyshot.kr/?chat=open')
  })
  it('chat=open 일 때만 연다', () => {
    expect(wantsChatOpen(new URL(CHAT_OPEN_URL))).toBe(true)
    expect(wantsChatOpen(new URL('https://crazyshot.kr/'))).toBe(false)
    expect(wantsChatOpen(new URL('https://crazyshot.kr/?chat=1'))).toBe(false)
  })
  it('연 뒤에는 표시만 지우고 나머지 주소는 유지한다(새로고침 때 다시 열리지 않게)', () => {
    expect(withoutChatOpenParam(new URL('https://crazyshot.kr/?chat=open&utm=a#top'))).toBe('/?utm=a#top')
    expect(withoutChatOpenParam(new URL(CHAT_OPEN_URL))).toBe('/')
  })
  it('공통 플로팅 바는 로그인 확인이 끝난 뒤에 연다(회원이 게스트로 열리지 않게)', () => {
    const src = readFileSync('src/lib/components/common/FloatingBar.svelte', 'utf8')
    expect(src).toMatch(/\$authState\.loading[\s\S]{0,120}wantsChatOpen\(page\.url\)/)
  })
})
