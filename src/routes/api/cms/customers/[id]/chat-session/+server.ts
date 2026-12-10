// POST /api/cms/customers/[id]/chat-session — 고객의 일반 상담 세션을 찾아(없으면 생성) id 를 돌려준다.
// 대여 상세 카드의 채팅 버튼용(2026-12-10). 세션 조회는 공용 함수만 쓴다(service-operations.md §11) — 대기·종료 세션은 진행중으로 바뀐다.
import { json } from '@sveltejs/kit'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_URL } from '$env/static/public'
import { requireMenuAccessApi } from '$lib/server/requireMenuAccess'
import { getCmsRoleForAction } from '$lib/server/getCmsRoleForAction'
import { hasCmsStaffAccess } from '$lib/utils/cmsPermissions'
import type { RequestHandler } from './$types'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// 종료·대기 상담을 관리자가 열면 진행중으로 바뀌어, 마지막 말이 고객(·자동답변)인 상담은 '30분 미답변' 알림 대상이 된다.
// 고객은 아무것도 하지 않았으므로 다시 열기 전에 알림 표시를 해 둔다(관리자가 답장하면 admin-reply 가 표시를 지운다).
// 다시 여는 함수보다 먼저 표시해야 그 사이에 목록 API 가 알림을 보내지 않는다. 확인에 실패하면 false — 상담을 열지 않는다.
async function silenceReopenAlert(admin: SupabaseClient, userId: string): Promise<boolean> {
  const { data: session, error } = await admin
    .from('chat_sessions')
    .select('id, status')
    .eq('user_id', userId)
    .eq('context_type', 'general')
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) return false
  if (!session || session.status === 'open') return true

  const { data: last, error: lastError } = await admin
    .from('chat_messages')
    .select('sender_type')
    .eq('session_id', session.id)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (lastError) return false
  if (last?.sender_type !== 'user' && last?.sender_type !== 'ai') return true

  const { error: markError } = await admin
    .from('chat_sessions')
    .update({ unanswered_notified_at: new Date().toISOString() })
    .eq('id', session.id)
  return !markError
}

export const POST: RequestHandler = async ({ params, locals }) => {
  const denied = await requireMenuAccessApi(locals, 'consulting.chat')
  if (denied) return denied
  const role = await getCmsRoleForAction(locals)
  if (!role || !hasCmsStaffAccess(role)) return json({ error: '권한 없음' }, { status: 403 })
  if (!UUID.test(params.id)) return json({ error: '고객 정보가 올바르지 않습니다.' }, { status: 400 })

  const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
  if (!(await silenceReopenAlert(admin, params.id))) {
    console.error('[cms/chat-session] 알림 제외 처리 실패')
    return json({ error: '상담 채팅을 열지 못했습니다.' }, { status: 500 })
  }
  const { data: sessionId, error } = await admin.rpc('find_or_create_general_chat_session', {
    p_user_id: params.id,
    p_reservation_id: null,
  })
  if (error || !sessionId) {
    console.error('[cms/chat-session] 상담 세션 확인 실패:', error?.message ?? 'no session')
    return json({ error: '상담 채팅을 열지 못했습니다.' }, { status: 500 })
  }
  return json({ sessionId })
}
