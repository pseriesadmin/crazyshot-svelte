// chatSms.ts — 상담 답변 문자 보내기 (2026-12-07, Migration #896·#899). 서버 전용(service_role 클라이언트).
// 본문은 화면이 보낸 값이 아니라 DB의 메시지 원문을 쓴다. 회원은 등록 번호로만 보내며 화면에서 확인한 번호와 다르면 거절한다.
// 비회원은 관리자가 번호 칸에 넣은 휴대폰 번호로 보낸다(대화에 남긴 번호를 미리 채움). 메시지당 1회는 chat_sms_logs 고유 제약이 보장한다.
// 발송 결과는 고객과 공유하는 chat_messages 에 넣지 않는다(service-operations §17).

import { createHmac } from 'node:crypto'
import { dev } from '$app/environment'
import { env } from '$env/dynamic/private'
import type { SupabaseClient } from '@supabase/supabase-js'
import { sendSms } from './sms'
import { extractPhoneDigits } from './managedChatMatch'
import { maskKrMobile } from './guestContact'
import { applyNotifyTemplate, classifySms, clipAnswerVar, smsByteLength, withSmsPrefix, type NotifyVars } from '$lib/utils/notifyTemplate'
import { getNotifyMessageOverride } from './notifyMessages'
import { isChatSmsEligible } from '$lib/utils/chatSmsEligible'
import { CHAT_OPEN_URL } from '$lib/utils/chatOpenLink'

// 하루(최근 24시간) 발송 한도 — 상담 권한 계정이 도용돼도 임의 번호로 무한 발송되지 않게(2026-12-07 Stephen 확정)
const DAILY_LIMIT_PER_ADMIN = 50
const DAILY_LIMIT_PER_CUSTOMER = 5
// 받는 번호별·전체 한도(2026-12-07 보강) — 대화나 직원 계정을 바꿔가며 보내는 것을 막는다
const DAILY_LIMIT_PER_NUMBER = 5
const DAILY_LIMIT_TOTAL = 200

export type ChatSmsError = { ok: false; status: number; error: string }
/** editable=비회원 — 관리자가 받는 번호를 직접 넣는다. phone 은 대화에서 찾은 번호(없으면 '') */
export type ChatSmsTarget =
  | { ok: true; phone: string; editable: boolean; registeredGuest: boolean; content: string; sessionId: string; userId: string; customerName: string }
  | ChatSmsError

const fail = (status: number, error: string): ChatSmsError => ({ ok: false, status, error })

/** 푸시알림 설정 '상담 답장 알림'의 안내문장이 비어 있을 때 쓰는 고정 안내 문구 — 접두어 '[크레이지샷] '는 withSmsPrefix 가 붙인다 */
export const CHAT_SMS_NOTICE = '채팅을 확인해주세요.'

/**
 * 이 상담에서 '문자 보내기' 버튼을 보여도 되는지(2026-12-18, Stephen 지시):
 * 회원은 항상, 비회원은 답변 알림 카드로 번호를 등록한 경우에만. 확인하지 못하면 보이지 않게 닫는다(false).
 */
export async function canShowChatSmsButton(admin: SupabaseClient, sessionId: string): Promise<boolean> {
  const { data: session, error: sessionErr } = await admin.from('chat_sessions').select('user_id').eq('id', sessionId).maybeSingle()
  const userId = (session as { user_id: string | null } | null)?.user_id
  if (sessionErr || !userId) return false
  const { data: authData, error: authErr } = await admin.auth.admin.getUserById(userId)
  if (authErr || !authData?.user) return false
  if (!authData.user.is_anonymous) return true
  const { data: reg, error: regErr } = await admin.from('chat_guest_contacts').select('session_id').eq('session_id', sessionId).maybeSingle()
  return !regErr && !!reg
}

/**
 * 문자 본문(2026-12-18, Stephen 지시): 푸시알림 설정 '상담 답장 알림'(admin_chat_reply)의 안내문장 + 채팅창 랜딩 링크.
 *  · 변수 {{고객이름}} · {{답변내용}} · {{링크}} 치환. 문장에 {{링크}}가 없으면 끝 줄에 링크를 붙인다(문자는 단방향이라 답장은 링크로 받는다).
 *  · 안내문장을 등록하지 않았으면 고정 안내(CHAT_SMS_NOTICE)만 보낸다 — 푸시 기본값은 답변 원문이지만, 문자는 잠금화면에 그대로 보이므로 원문은 관리자가 {{답변내용}}을 직접 넣었을 때만 싣는다.
 */
export async function buildChatSmsText(
  admin: SupabaseClient,
  input: { content: string; customerName: string },
): Promise<string> {
  const override = await getNotifyMessageOverride(admin, 'admin_chat_reply')
  const vars: NotifyVars = {
    ...(input.customerName ? { 고객이름: input.customerName } : {}),
    답변내용: clipAnswerVar(input.content),
    링크: CHAT_OPEN_URL,
  }
  const rendered = override ? applyNotifyTemplate(override, vars) : ''
  const body = rendered || CHAT_SMS_NOTICE
  const withPrefix = withSmsPrefix(body)
  return override && /\{\{\s*링크\s*\}\}/.test(override) && rendered ? withPrefix : `${withPrefix}\n${CHAT_OPEN_URL}`
}

const maskPhone = (digits: string): string => '*'.repeat(Math.max(digits.length - 4, 0)) + digits.slice(-4)
const maskDigits = (text: string): string => text.replace(/\d{7,}/g, (m) => maskPhone(m)).slice(0, 500)

// 번호 원문 대신 남기는 식별값(받는 번호별 한도·발송 이력 확인용). 휴대폰 번호는 후보가 적어 서버 비밀키를 섞는다.
// 키를 교체하면 번호별 한도가 최대 24시간 새로 시작되고, 이전 기록은 번호로 대조할 수 없다.
const hashPhone = (digits: string, key: string): string => createHmac('sha256', key).update(`chat-sms:${digits}`).digest('hex')

interface MessageRow {
  session_id: string
  sender_type: string
  message_type: string | null
  content: string | null
  action_payload: { type?: string } | null
  deleted_at: string | null
  chat_sessions: { user_id: string | null } | { user_id: string | null }[] | null
}

export async function getChatSmsTarget(admin: SupabaseClient, messageId: string): Promise<ChatSmsTarget> {
  const { data, error } = await admin
    .from('chat_messages')
    .select('session_id, sender_type, message_type, content, action_payload, deleted_at, chat_sessions!inner(user_id)')
    .eq('id', messageId)
    .maybeSingle()
  if (error) return fail(500, '대화를 확인하지 못했습니다.')
  const msg = data as MessageRow | null
  if (!msg) return fail(404, '대화를 찾을 수 없습니다.')
  if (!isChatSmsEligible(msg)) return fail(409, '문자로 보낼 수 없는 대화입니다.')
  const joined = Array.isArray(msg.chat_sessions) ? msg.chat_sessions[0] : msg.chat_sessions
  const userId = joined?.user_id
  if (!userId) return fail(404, '대화를 찾을 수 없습니다.')

  const { data: profileRow, error: profileErr } = await admin
    .from('user_profiles')
    .select('phone, withdrawal_status, full_name')
    .eq('id', userId)
    .maybeSingle()
  if (profileErr) return fail(500, '고객 정보를 확인하지 못했습니다.')
  const profile = profileRow as { phone: string | null; withdrawal_status?: string | null; full_name?: string | null } | null
  const customerName = typeof profile?.full_name === 'string' ? profile.full_name : ''
  if (profile?.withdrawal_status === 'requested' || profile?.withdrawal_status === 'purged') {
    return fail(422, '탈퇴 신청한 회원에게는 보낼 수 없습니다.')
  }

  // 비회원 여부는 프로필 유무가 아니라 익명 계정인지로 판정한다(비회원에게도 빈 프로필이 생길 수 있다)
  const { data: authData, error: authErr } = await admin.auth.admin.getUserById(userId)
  if (authErr || !authData?.user) return fail(500, '고객 정보를 확인하지 못했습니다.')

  const editable = !!authData.user.is_anonymous
  let phone: string | undefined
  if (!editable) {
    phone = extractPhoneDigits(profile?.phone ?? '')[0]
    if (!phone) return fail(422, '보낼 휴대폰 번호가 없습니다.')
  } else {
    // 비회원: 답변 알림 카드로 등록한 번호가 있으면 그것을 쓴다(상담원에게는 가린 번호만 보인다, Migration #922)
    const { data: regRow, error: regErr } = await admin
      .from('chat_guest_contacts')
      .select('phone')
      .eq('session_id', msg.session_id)
      .maybeSingle()
    if (regErr) return fail(500, '고객 정보를 확인하지 못했습니다.')
    const registered = (regRow as { phone: string } | null)?.phone
    if (registered) {
      return { ok: true, phone: registered, editable: false, registeredGuest: true, content: msg.content as string, sessionId: msg.session_id, userId, customerName }
    }
    // 등록 번호가 없으면 이 대화에서 가장 최근에 적은 번호
    const { data: msgs, error: msgsErr } = await admin
      .from('chat_messages')
      .select('content')
      .eq('session_id', msg.session_id)
      .eq('sender_type', 'user')
      .order('created_at', { ascending: false })
      .limit(100)
    if (msgsErr) return fail(500, '대화를 확인하지 못했습니다.')
    for (const m of (msgs ?? []) as { content: string | null }[]) {
      phone = extractPhoneDigits(m.content ?? '').at(-1)
      if (phone) break
    }
  }

  return { ok: true, phone: phone ?? '', editable, registeredGuest: false, content: msg.content as string, sessionId: msg.session_id, userId, customerName }
}

// 직접 넣은 값은 휴대폰 번호 하나만 허용한다(앞뒤에 다른 글자·숫자가 섞이면 거절)
function parseEnteredPhone(raw: string): string | null {
  if (raw.length > 20 || !/^\+?[\d\s.-]+$/.test(raw)) return null
  const found = extractPhoneDigits(raw)
  const digits = raw.replace(/\D/g, '').replace(/^82/, '0')
  return found.length === 1 && found[0] === digits.replace(/^00/, '0') ? found[0] : null
}

// 기록을 먼저 남긴 뒤 센다 — 동시에 여러 건을 눌러도 한도를 넘겨 나가지 않는다(방금 넣은 행 포함)
async function checkDailyLimit(
  admin: SupabaseClient,
  by: { adminId: string; userId: string; phoneHash: string },
): Promise<ChatSmsError | null> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
  const count = (match?: [column: 'admin_id' | 'user_id' | 'phone_hash', value: string]) => {
    const query = admin.from('chat_sms_logs').select('id', { count: 'exact', head: true })
    return (match ? query.eq(match[0], match[1]) : query).in('status', ['pending', 'sent']).gte('created_at', since)
  }
  const results = await Promise.all([
    count(['user_id', by.userId]),
    count(['phone_hash', by.phoneHash]),
    count(['admin_id', by.adminId]),
    count(),
  ])
  if (results.some((r) => r.error || r.count === null)) return fail(500, '발송 한도를 확인하지 못해 보내지 않았습니다.')
  const [byCustomer, byNumber, byAdmin, total] = results.map((r) => r.count as number)
  if (byCustomer > DAILY_LIMIT_PER_CUSTOMER) return fail(429, `이 고객에게는 하루 ${DAILY_LIMIT_PER_CUSTOMER}건까지 보낼 수 있습니다.`)
  if (byNumber > DAILY_LIMIT_PER_NUMBER) return fail(429, `이 번호에는 하루 ${DAILY_LIMIT_PER_NUMBER}건까지 보낼 수 있습니다.`)
  if (byAdmin > DAILY_LIMIT_PER_ADMIN) return fail(429, `문자는 하루 ${DAILY_LIMIT_PER_ADMIN}건까지 보낼 수 있습니다.`)
  if (total > DAILY_LIMIT_TOTAL) return fail(429, `상담 문자는 전체 하루 ${DAILY_LIMIT_TOTAL}건까지 보낼 수 있습니다.`)
  return null
}

export async function sendChatReplySms(
  admin: SupabaseClient,
  input: { messageId: string; adminId: string; confirmPhone: string },
): Promise<{ ok: true } | ChatSmsError> {
  const target = await getChatSmsTarget(admin, input.messageId)
  if (!target.ok) return target
  let to = target.phone
  if (target.editable) {
    const entered = parseEnteredPhone(input.confirmPhone.trim())
    if (!entered) return fail(400, '휴대폰 번호를 확인해 주세요.')
    to = entered
  } else if (target.registeredGuest) {
    // 화면에는 가린 번호만 나가므로, 확인값도 가린 번호와 같아야 한다
    if (maskKrMobile(target.phone) !== input.confirmPhone) return fail(409, '받는 번호가 바뀌었습니다. 다시 확인해 주세요.')
  } else if (target.phone !== input.confirmPhone) {
    return fail(409, '받는 번호가 바뀌었습니다. 다시 확인해 주세요.')
  }

  // 문자 본문 = 푸시알림 설정 '상담 답장 알림' 안내문장 + 채팅창 링크(buildChatSmsText)
  const text = await buildChatSmsText(admin, { content: target.content, customerName: target.customerName })
  if (classifySms(smsByteLength(text)) === 'OVER') return fail(400, '문자로 보내기에는 글이 너무 깁니다.')
  if (dev) return fail(503, '개발 환경에서는 실제 문자를 보내지 않습니다.')
  // sendSms 는 설정이 없으면 조용히 건너뛰므로, '보냄'으로 기록되지 않게 먼저 확인한다
  if (!env.SOLAPI_API_KEY || !env.SOLAPI_API_SECRET || !env.SMS_SENDER_PHONE) return fail(503, '문자 발송 설정이 없습니다.')

  const hashKey = env.SUPABASE_SERVICE_ROLE_KEY
  if (!hashKey) return fail(503, '문자 발송 설정이 없습니다.')
  const phoneHash = hashPhone(to, hashKey)
  const { data: logRow, error: logErr } = await admin
    .from('chat_sms_logs')
    .insert({
      message_id: input.messageId,
      session_id: target.sessionId,
      user_id: target.userId,
      admin_id: input.adminId,
      phone_masked: maskPhone(to),
      phone_hash: phoneHash,
      body: text,
      status: 'pending',
    })
    .select('id')
    .single()
  if (logErr?.code === '23505') return fail(409, '이미 문자로 보낸 대화입니다.')
  if (logErr || !logRow) return fail(500, '발송 기록을 남기지 못해 보내지 않았습니다.')
  const logId = (logRow as { id: number }).id

  const limited = await checkDailyLimit(admin, { adminId: input.adminId, userId: target.userId, phoneHash })
  if (limited) {
    // failed 로 돌려야 한도에 세지 않고, 나중에 다시 보낼 수 있다
    const { error } = await admin.from('chat_sms_logs').update({ status: 'failed', error_message: limited.error }).eq('id', logId)
    if (error) console.error('[chat-sms] 한도 거절 기록 갱신 실패:', maskDigits(error.message))
    return limited
  }

  try {
    await sendSms(to, text)
  } catch (err) {
    const { error } = await admin
      .from('chat_sms_logs')
      .update({ status: 'failed', error_message: maskDigits(err instanceof Error ? err.message : String(err)) })
      .eq('id', logId)
    if (error) console.error('[chat-sms] 실패 기록 갱신 실패:', maskDigits(error.message))
    return fail(502, '문자 발송에 실패했습니다.')
  }

  const { error: sentErr } = await admin.from('chat_sms_logs').update({ status: 'sent' }).eq('id', logId)
  // 갱신에 실패해도 문자는 이미 나갔다 — pending 행이 남아 중복 발송은 막힌다
  if (sentErr) console.error('[chat-sms] 발송 기록 갱신 실패:', maskDigits(sentErr.message))
  return { ok: true }
}
