import { describe, it, expect } from 'vitest'
import { groupImageMessages, IMAGE_GROUP_GAP_MS } from '$lib/utils/chatImageGroup'
import type { ChatMessage } from '$lib/types/chat'

let n = 0
function msg(over: Partial<ChatMessage> & { at?: string }): ChatMessage {
  n += 1
  const { at, ...rest } = over
  return {
    id: `m${n}`,
    session_id: 's1',
    sender_type: 'admin',
    message_type: 'image',
    content: `a.png\nhttps://x.supabase.co/storage/v1/object/public/chat-attachments/s1/${n}.png`,
    created_at: at ?? '2026-12-18T01:00:00.000Z',
    ...rest,
  } as ChatMessage
}
const t = (sec: number) => new Date(Date.parse('2026-12-18T01:00:00.000Z') + sec * 1000).toISOString()

describe('groupImageMessages — 연속 이미지를 한 카드로 묶기', () => {
  it('같은 발신자가 60초 이내에 올린 이미지 3장은 한 묶음', () => {
    const r = groupImageMessages([msg({ at: t(0) }), msg({ at: t(5) }), msg({ at: t(9) })])
    expect(r).toHaveLength(1)
    expect(r[0].kind).toBe('images')
    expect(r[0].kind === 'images' && r[0].messages).toHaveLength(3)
  })
  it('이미지 1장은 그대로 단일 카드', () => {
    const r = groupImageMessages([msg({ at: t(0) })])
    expect(r.map((x) => x.kind)).toEqual(['single'])
  })
  it('사이에 글이 끼면 묶지 않는다', () => {
    const r = groupImageMessages([msg({ at: t(0) }), msg({ at: t(2), message_type: 'text', content: '안녕' }), msg({ at: t(4) })])
    expect(r.map((x) => x.kind)).toEqual(['single', 'single', 'single'])
  })
  it('발신자가 바뀌면 묶지 않는다', () => {
    const r = groupImageMessages([msg({ at: t(0) }), msg({ at: t(2), sender_type: 'user' })])
    expect(r.map((x) => x.kind)).toEqual(['single', 'single'])
  })
  it('앞 사진과 60초를 넘게 벌어지면 새 묶음, 정확히 60초는 같은 묶음', () => {
    const gap = IMAGE_GROUP_GAP_MS / 1000
    const r = groupImageMessages([msg({ at: t(0) }), msg({ at: t(gap) }), msg({ at: t(gap + gap + 1) })])
    expect(r.map((x) => x.kind)).toEqual(['images', 'single'])
  })
  it('삭제됐거나 전송 실패한 이미지는 묶지 않는다', () => {
    const r = groupImageMessages([msg({ at: t(0) }), msg({ at: t(1), deleted_at: t(2) }), msg({ at: t(3), send_failed: true })])
    expect(r.every((x) => x.kind === 'single')).toBe(true)
  })
  it('묶음의 key 는 첫 사진 id, 메시지 순서는 보존한다', () => {
    const a = msg({ at: t(0) }); const b = msg({ at: t(3) })
    const r = groupImageMessages([a, b])
    expect(r[0].key).toBe(a.id)
    expect(r[0].kind === 'images' && r[0].messages.map((m) => m.id)).toEqual([a.id, b.id])
  })
  it('날짜가 바뀌면(자정 넘김) 묶지 않는다', () => {
    // 실행 환경 시간대와 무관하게 '로컬 기준' 23:59:50 → 다음 날 00:00:10
    const r = groupImageMessages([
      msg({ at: new Date(2026, 11, 18, 23, 59, 50).toISOString() }),
      msg({ at: new Date(2026, 11, 19, 0, 0, 10).toISOString() }),
    ])
    expect(r.map((x) => x.kind)).toEqual(['single', 'single'])
  })
})
