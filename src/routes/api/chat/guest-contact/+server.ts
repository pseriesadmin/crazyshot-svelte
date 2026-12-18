// /api/chat/guest-contact — 비회원 답변 알림용 번호 등록·조회·삭제 (2026-12-18, Migration #922)
// 번호는 채팅 메시지가 아닌 chat_guest_contacts 에만 저장한다(서버 전용). 응답에는 가린 번호만 돌려준다.
// 본인(익명 계정)의 상담에서만 가능하고, 등록은 동의(consent)가 있어야 한다.
import { json } from '@sveltejs/kit'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { getSupabaseUrl } from '$lib/env/supabasePublic'
import { takeRate, ipRateKey } from '$lib/server/guard/rateLimit'
import { normalizeKrMobile, maskKrMobile } from '$lib/server/guestContact'
import type { RequestHandler } from './$types'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Admin = SupabaseClient

/** 카드 메시지 → 그 상담이 이 로그인 계정(익명)의 것인지 확인하고 session_id 를 돌려준다 */
async function resolveOwnSession(
  admin: Admin,
  userId: string,
  isAnonymous: boolean,
  messageId: unknown,
): Promise<{ sessionId: string } | { error: string; status: number }> {
  if (!isAnonymous) return { error: '비회원 상담에서만 사용할 수 있어요.', status: 403 }
  if (typeof messageId !== 'string' || !UUID_RE.test(messageId)) return { error: '잘못된 요청입니다.', status: 400 }
  const { data, error } = await admin
    .from('chat_messages')
    .select('session_id, chat_sessions!inner(user_id, status)')
    .eq('id', messageId)
    .maybeSingle()
  if (error) return { error: '확인하지 못했어요. 잠시 후 다시 시도해 주세요.', status: 500 }
  const row = data as { session_id: string; chat_sessions: { user_id: string | null; status: string } | { user_id: string | null; status: string }[] } | null
  const cs = Array.isArray(row?.chat_sessions) ? row?.chat_sessions[0] : row?.chat_sessions
  if (!row || !cs || cs.user_id !== userId) return { error: '권한이 없습니다.', status: 403 }
  if (cs.status === 'closed') return { error: '종료된 상담이에요.', status: 409 }
  return { sessionId: row.session_id }
}

export const GET: RequestHandler = async ({ url, locals }) => {
  const { session, user } = await locals.safeGetSession()
  if (!session || !user) return json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const admin = createClient(getSupabaseUrl(), SUPABASE_SERVICE_ROLE_KEY)
  const own = await resolveOwnSession(admin, user.id, !!user.is_anonymous, url.searchParams.get('message_id'))
  if ('error' in own) return json({ error: own.error }, { status: own.status })
  const { data, error } = await admin.from('chat_guest_contacts').select('phone').eq('session_id', own.sessionId).maybeSingle()
  if (error) return json({ error: '확인하지 못했어요.' }, { status: 500 })
  const phone = (data as { phone: string } | null)?.phone
  return json({ registered: !!phone, masked: phone ? maskKrMobile(phone) : null })
}

export const POST: RequestHandler = async ({ request, locals, getClientAddress }) => {
  const { session, user } = await locals.safeGetSession()
  if (!session || !user) return json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const body = (await request.json().catch(() => null)) as { message_id?: unknown; phone?: unknown; consent?: unknown } | null
  if (body?.consent !== true) return json({ error: '동의가 필요합니다.' }, { status: 400 })
  const phone = normalizeKrMobile(body.phone)
  if (!phone) return json({ error: '휴대폰 번호를 정확히 입력해 주세요.' }, { status: 400 })

  const admin = createClient(getSupabaseUrl(), SUPABASE_SERVICE_ROLE_KEY)
  const allowed = await takeRate(admin, { bucket: 'guest_contact_user', key: user.id, windowSeconds: 3600, max: 10 })
  const allowedIp = await takeRate(admin, { bucket: 'guest_contact_ip', key: ipRateKey(getClientAddress()), windowSeconds: 3600, max: 30 })
  if (!allowed || !allowedIp) return json({ error: '잠시 후 다시 시도해 주세요.' }, { status: 429 })

  const own = await resolveOwnSession(admin, user.id, !!user.is_anonymous, body.message_id)
  if ('error' in own) return json({ error: own.error }, { status: own.status })

  // 같은 번호는 하루 3회까지만 등록 — 본인 확인 없이 남의 번호를 여러 상담에 등록해 문자 한도를 소진시키는 것을 막는다(2026-12-18 sp5)
  if (!(await takeRate(admin, { bucket: 'guest_contact_phone', key: phone, windowSeconds: 86400, max: 3 }))) {
    return json({ error: '이 번호로는 오늘 더 등록할 수 없어요.' }, { status: 429 })
  }

  const now = new Date().toISOString()
  const { error } = await admin
    .from('chat_guest_contacts')
    .upsert({ session_id: own.sessionId, phone, consented_at: now, updated_at: now }, { onConflict: 'session_id' })
  if (error) return json({ error: '등록하지 못했어요. 잠시 후 다시 시도해 주세요.' }, { status: 500 })
  // 관리자 상담 화면에만 보이는 알림 기록(admin_only) — 번호는 가린 값만. 실패해도 등록은 성공으로 둔다.
  const { error: noteErr } = await admin.from('chat_messages').insert({
    session_id: own.sessionId,
    sender_type: 'admin',
    message_type: 'system',
    admin_only: true,
    content: `고객이 답변 알림 문자를 신청했어요. (${maskKrMobile(phone)})`,
    action_payload: { type: 'guest_contact_registered' },
  })
  if (noteErr) console.error('[guest-contact] 관리자 알림 기록 실패:', noteErr.message)
  return json({ registered: true, masked: maskKrMobile(phone) })
}

export const DELETE: RequestHandler = async ({ request, locals }) => {
  const { session, user } = await locals.safeGetSession()
  if (!session || !user) return json({ error: '로그인이 필요합니다.' }, { status: 401 })
  const body = (await request.json().catch(() => null)) as { message_id?: unknown } | null
  const admin = createClient(getSupabaseUrl(), SUPABASE_SERVICE_ROLE_KEY)
  const own = await resolveOwnSession(admin, user.id, !!user.is_anonymous, body?.message_id)
  if ('error' in own) return json({ error: own.error }, { status: own.status })
  const { error } = await admin.from('chat_guest_contacts').delete().eq('session_id', own.sessionId)
  if (error) return json({ error: '삭제하지 못했어요. 잠시 후 다시 시도해 주세요.' }, { status: 500 })
  return json({ registered: false, masked: null })
}
