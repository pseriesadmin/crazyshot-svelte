// chatImageGroup.ts — 같은 사람이 연달아 올린 이미지 메시지를 대화카드 하나(썸네일 묶음)로 묶는 규칙 (2026-12-18)
// 저장은 그대로(사진 1장 = 메시지 1건)이고 화면에서만 묶는다 — 이미 쌓인 대화도 같은 모양으로 보이고, 서버·DB 변경이 없다.

import type { ChatMessage } from '$lib/types/chat'

/** 앞 사진과 이 시간(ms) 이내에 올라온 사진만 같은 묶음 — 한 번에 여러 장을 올린 경우를 잡는다 */
export const IMAGE_GROUP_GAP_MS = 60_000

export type ChatRenderItem =
  | { kind: 'single'; key: string; message: ChatMessage }
  | { kind: 'images'; key: string; messages: ChatMessage[] }

function isGroupableImage(m: ChatMessage): boolean {
  return m.message_type === 'image' && !m.deleted_at && !m.send_failed && !!m.content
}

function isSameLocalDay(isoA: string, isoB: string): boolean {
  const a = new Date(isoA)
  const b = new Date(isoB)
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

/** 연속된 이미지 메시지(같은 발신자·같은 날·60초 이내)를 묶는다. 2장 미만이면 그대로 단일 카드. */
export function groupImageMessages(messages: ChatMessage[]): ChatRenderItem[] {
  const out: ChatRenderItem[] = []
  let run: ChatMessage[] = []

  const flush = (): void => {
    if (run.length >= 2) out.push({ kind: 'images', key: run[0].id, messages: run })
    else if (run.length === 1) out.push({ kind: 'single', key: run[0].id, message: run[0] })
    run = []
  }

  for (const m of messages) {
    if (!isGroupableImage(m)) {
      flush()
      out.push({ kind: 'single', key: m.id, message: m })
      continue
    }
    const prev = run[run.length - 1]
    const continues =
      prev &&
      prev.sender_type === m.sender_type &&
      isSameLocalDay(prev.created_at, m.created_at) &&
      Date.parse(m.created_at) - Date.parse(prev.created_at) <= IMAGE_GROUP_GAP_MS
    if (prev && !continues) flush()
    run.push(m)
  }
  flush()
  return out
}
