import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

// 이미지 묶음 썸네일 카드 배선 점검 — 목록이 묶고, 말풍선이 격자·뷰어·묶음 동작을 처리하고, 관리자 패널이 묶음 삭제를 받는다
describe('채팅 이미지 묶음 카드 배선', () => {
  const list = readFileSync('src/lib/components/chat/MessageList.svelte', 'utf8')
  const bubble = readFileSync('src/lib/components/chat/MessageBubble.svelte', 'utf8')
  const admin = readFileSync('src/lib/components/chat/AdminChatPanel.svelte', 'utf8')

  it('MessageList 는 연속 이미지를 묶어 렌더하고 묶음 안 모든 사진 id 의 이동 앵커를 둔다', () => {
    expect(list).toContain('groupImageMessages(messages)')
    expect(list).toContain('groupMessages={item.kind === \'images\' ? item.messages : undefined}')
    expect(list).toContain('id="msg-{extra.id}"')
  })

  it('MessageBubble 묶음: 격자 썸네일 + 공통 뷰어(고객 사진만 내려받기) + 전체 삭제·북마크', () => {
    expect(bubble).toContain('<ImageGroupCard')
    expect(bubble).toContain('downloadable={!isOwn}')
    expect(bubble).toContain('for (const g of groupImages) ondelete?.(g.id)')
    expect(bubble).toContain('onadmindeletegroup?.(groupImages.map((g) => g.id))')
    expect(bubble).toContain('if ((m.is_bookmarked ?? false) !== target) onbookmark?.(m.id)')
  })

  it('AdminChatPanel 은 묶음 삭제를 첫 사진 id 키의 2단계 안전 토스트로 처리한다', () => {
    expect(admin).toContain('onadmindeletegroup={handleAdminDeleteGroup}')
    expect(admin).toContain('msgDelete.handleAction(`msg:${messageIds[0]}`')
  })
})
