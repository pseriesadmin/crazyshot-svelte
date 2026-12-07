// chatSmsEligible.ts — 상담 답변을 문자로 보낼 수 있는 메시지인지 판정(화면·서버 공용, 2026-12-07)
// 관리자 발신의 '글'만 대상: 일반 텍스트와 빠른답변 카드. 첨부·이미지·예약/계약/쿠폰 카드·삭제·고객/AI 발신은 제외.
import { isDeletedChatMessage } from './chatMessageDelete'

interface SmsCheckInput {
  sender_type: string
  message_type?: string | null
  content?: string | null
  action_payload?: { type?: string } | null
  deleted_at?: string | null
}

const ATTACHMENT_URL_RE = /\n\s*https?:\/\/\S*supabase\S*(storage|object)\S*/i

export function isChatSmsEligible(m: SmsCheckInput): boolean {
  if (m.sender_type !== 'admin' || isDeletedChatMessage(m)) return false
  const content = m.content?.trim()
  if (!content || content.startsWith('[이미지] ') || ATTACHMENT_URL_RE.test(content)) return false
  const type = m.action_payload?.type
  if (m.message_type === 'text') return !type || type === 'auto_canned_reply' || type === 'crazychat_reply'
  return m.message_type === 'action_card' && type === 'canned_cta'
}
