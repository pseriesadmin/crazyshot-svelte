// GET /api/cms/chat/sessions/[id]/sms — 이 상담에서 문자로 보낸 메시지 id 목록 + 문자 보내기 버튼 노출 여부(관리자 화면 표시용, 2026-12-07·12-18)
import { requireMenuAccessApi } from '$lib/server/requireMenuAccess'
import { json } from '@sveltejs/kit'
import { createClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_URL } from '$env/static/public'
import { getCmsRoleForAction } from '$lib/server/getCmsRoleForAction'
import { canShowChatSmsButton } from '$lib/server/chatSms'
import type { RequestHandler } from './$types'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const GET: RequestHandler = async ({ params, locals }) => {
  const denied = await requireMenuAccessApi(locals, 'consulting.chat')
  if (denied) return denied
  if (!(await getCmsRoleForAction(locals))) return json({ error: '관리자 권한이 필요합니다.' }, { status: 403 })
  if (!UUID_RE.test(params.id)) return json({ error: '유효하지 않은 상담입니다.' }, { status: 400 })

  const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
  // 기록의 session_id 가 아니라 메시지가 지금 속한 대화로 찾는다 — 비회원 대화가 회원 대화로 통합되면 메시지만 옮겨진다
  const { data, error } = await admin
    .from('chat_sms_logs')
    .select('message_id, chat_messages!inner(session_id)')
    .eq('chat_messages.session_id', params.id)
    .eq('status', 'sent')
  if (error) return json({ error: '문자 발송 기록을 불러오지 못했습니다.' }, { status: 500 })
  const canSms = await canShowChatSmsButton(admin, params.id)
  return json({ sent: ((data ?? []) as { message_id: string }[]).map((r) => r.message_id), canSms })
}
