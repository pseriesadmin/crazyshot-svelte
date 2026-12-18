// /api/cms/chat/messages/[id]/sms — 상담 답변 문자 보내기 (2026-12-07)
// GET: 받는 번호 확인(비회원은 editable — 화면에서 직접 넣거나 고친다) / POST { phone }: 그 번호로 발송. 번호는 URL에 싣지 않는다.
import { requireMenuAccessApi } from '$lib/server/requireMenuAccess'
import { json } from '@sveltejs/kit'
import { createClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_URL } from '$env/static/public'
import { getCmsRoleForAction } from '$lib/server/getCmsRoleForAction'
import { getChatSmsTarget, sendChatReplySms } from '$lib/server/chatSms'
import { maskKrMobile } from '$lib/server/guestContact'
import type { RequestHandler } from './$types'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const GET: RequestHandler = async ({ params, locals }) => {
  const denied = await requireMenuAccessApi(locals, 'consulting.chat')
  if (denied) return denied
  if (!(await getCmsRoleForAction(locals))) return json({ error: '관리자 권한이 필요합니다.' }, { status: 403 })
  if (!UUID_RE.test(params.id)) return json({ error: '유효하지 않은 메시지입니다.' }, { status: 400 })

  const target = await getChatSmsTarget(createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY), params.id)
  if (!target.ok) return json({ error: target.error }, { status: target.status })
  // 비회원이 답변 알림 카드로 등록한 번호는 상담원에게 가려서 보여준다
  return json({ phone: target.registeredGuest ? maskKrMobile(target.phone) : target.phone, editable: target.editable })
}

export const POST: RequestHandler = async ({ params, locals, request }) => {
  const denied = await requireMenuAccessApi(locals, 'consulting.chat')
  if (denied) return denied
  const { session } = await locals.safeGetSession()
  if (!session || !(await getCmsRoleForAction(locals))) return json({ error: '관리자 권한이 필요합니다.' }, { status: 403 })
  if (!UUID_RE.test(params.id)) return json({ error: '유효하지 않은 메시지입니다.' }, { status: 400 })

  const body = (await request.json().catch(() => null)) as { phone?: unknown } | null
  if (typeof body?.phone !== 'string' || !body.phone) return json({ error: '받는 번호를 먼저 확인해 주세요.' }, { status: 400 })

  const result = await sendChatReplySms(createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY), {
    messageId: params.id,
    adminId: session.user.id,
    confirmPhone: body.phone,
  })
  if (!result.ok) return json({ error: result.error }, { status: result.status })
  return json({ ok: true })
}
