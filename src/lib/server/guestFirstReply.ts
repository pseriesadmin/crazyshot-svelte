// guestFirstReply.ts — 비회원 우선 자동응답 (2026-12-07, Migration #895·#898). 서버 전용(service_role 클라이언트).
// CMS 빠른답변의 '우선 자동 발송' 지정 2종 중 한 번에 하나만 보낸다.
//  · 영업시간 외(22:00~09:00 KST)이고 '비회원 영업시간 외 응답' 지정이 있으면 그 답변만(하룻밤 1회). 첫 문의 답변은 보내지 않는다.
//  · 그 외에는 '비회원 첫 문의' 지정 답변(대화당 1회).
// 보내지 않는 경우: 회원 · 빠른답변 자동응답 스위치 꺼짐 · 지정 없음 · 이미 휴대폰 번호를 남김 · 이미 보냄
//  · 관리자 응대 — 첫 문의는 담당자가 있는 대화면, 영업 외는 관리자가 10분 안에 답한 대화면 보내지 않는다.
// 모든 실패는 안내만 생략한다(fail-soft) — 고객 메시지 접수·기존 자동응답 흐름을 막지 않는다.

import type { SupabaseClient } from '@supabase/supabase-js'
import { extractPhoneDigits } from './managedChatMatch'
import { buildCannedCtaPayload } from './cannedCtaPayload'
import { wrapAutoReply } from './cardMessage'
import { sendPushToUser } from './push'
import { evaluateAdminEngaged } from './crazychat/engagement'
import { OFFICE_OPEN_HOUR, OFFICE_CLOSE_HOUR } from './offHoursTime'
import { kstMinutesOfDay } from '$lib/utils/consultHours'
import { clipAnswerVar } from '$lib/utils/notifyTemplate'
import type { ChatMessage } from '$lib/types/chat'

export interface GuestFirstReplyInput {
  sessionId: string
  userId: string
  isAnonymous: boolean
  adminId: string | null | undefined
  now?: Date
}

/** 지금이 영업시간 외면 이번 '밤'이 시작된 시각(직전 22:00 KST), 영업 중이면 null */
function offHoursStart(now: Date): Date | null {
  const minutes = kstMinutesOfDay(now)
  const open = OFFICE_OPEN_HOUR * 60
  const close = OFFICE_CLOSE_HOUR * 60
  if (minutes >= open && minutes < close) return null
  const start = new Date(now.getTime() - ((minutes - close + 1440) % 1440) * 60_000)
  start.setUTCSeconds(0, 0)
  return start
}

/** 이번 밤에 이 대화로 영업 외 답변을 보냈는지 — 보냈으면 '상담 응대시간' 안내를 겹쳐 보내지 않는다 */
export async function hasGuestOffHoursReply(admin: SupabaseClient, sessionId: string, now: Date = new Date()): Promise<boolean> {
  const since = offHoursStart(now)
  if (!since) return false
  const { data } = await admin.from('chat_sessions').select('guest_off_hours_reply_sent_at').eq('id', sessionId).maybeSingle()
  const sentAt = (data as { guest_off_hours_reply_sent_at?: string | null } | null)?.guest_off_hours_reply_sent_at
  return !!sentAt && new Date(sentAt).getTime() >= since.getTime()
}

async function findDesignated(admin: SupabaseClient, flag: 'guest_first_reply' | 'guest_off_hours_reply'): Promise<GuestCanned | null> {
  const { data, error } = await admin
    .from('canned_responses')
    .select('id, content, image_url, cta_label, cta_url, content_blocks')
    .eq(flag, true)
    .eq('pending_review', false)
    .limit(1)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data as GuestCanned | null
}

interface GuestCanned {
  id: string
  content: string
  image_url: string | null
  cta_label: string | null
  cta_url: string | null
  content_blocks: unknown
}

export async function sendGuestFirstReply(
  admin: SupabaseClient,
  input: GuestFirstReplyInput,
): Promise<{ cannedId: string; message: ChatMessage; kind: 'first' | 'off_hours' } | null> {
  if (!input.isAnonymous) return null
  const now = input.now ?? new Date()
  try {
    const { data: settings } = await admin.from('auto_reply_settings').select('enabled').limit(1).maybeSingle()
    if (!(settings as { enabled?: boolean } | null)?.enabled) return null

    const since = offHoursStart(now)
    const offCanned = since ? await findDesignated(admin, 'guest_off_hours_reply') : null
    const kind = offCanned ? 'off_hours' : 'first'
    if (kind === 'first' && input.adminId) return null
    const canned = offCanned ?? (await findDesignated(admin, 'guest_first_reply'))
    if (!canned) return null

    if (kind === 'off_hours' && input.adminId) {
      const { data: lastAdmin, error: lastAdminErr } = await admin
        .from('chat_messages')
        .select('created_at')
        .eq('session_id', input.sessionId)
        .eq('sender_type', 'admin')
        .eq('admin_only', false) // 관리자 전용 기록(번호 등록 알림 등)은 응대로 보지 않는다
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      // 확인하지 못하면 끼어들지 않는다
      if (lastAdminErr) throw new Error(lastAdminErr.message)
      if (evaluateAdminEngaged(input.adminId, (lastAdmin as { created_at?: string } | null)?.created_at ?? null, now, 10)) return null
    }

    const { data: msgs, error: msgErr } = await admin
      .from('chat_messages')
      .select('content')
      .eq('session_id', input.sessionId)
      .eq('sender_type', 'user')
      .order('created_at', { ascending: false })
      .limit(50)
    if (msgErr) throw new Error(msgErr.message)
    const texts = ((msgs ?? []) as { content: string | null }[]).map((m) => m.content ?? '')
    if (extractPhoneDigits(texts.join('\n')).length > 0) return null

    // 첫 문의는 대화당 1회, 영업 외는 하룻밤 1회 — 조건에 맞을 때만 갱신에 성공한다(동시에 들어온 메시지 중 한 건만 통과)
    const sentColumn = kind === 'off_hours' ? 'guest_off_hours_reply_sent_at' : 'guest_first_reply_sent_at'
    const claim = admin.from('chat_sessions').update({ [sentColumn]: now.toISOString() }).eq('id', input.sessionId)
    const { data: claimed, error: claimErr } = await (kind === 'off_hours' && since
      ? claim.or(`${sentColumn}.is.null,${sentColumn}.lt.${since.toISOString()}`)
      : claim.is(sentColumn, null)
    ).select('id')
    if (claimErr) throw new Error(claimErr.message)
    if (!claimed || claimed.length === 0) return null

    // 비회원 우선 자동답변 카드에는 항상 휴대폰 연락처 입력칸을 붙인다(2026-12-18) — 카드 요소가 없는 텍스트 답변도 카드로 보낸다
    const base = buildCannedCtaPayload(canned)
    const payload = { ...(base ?? { type: 'canned_cta' as const, button_label: '', action_url: null, product_image: null, canned_response_id: canned.id }), collect_phone: true }
    const { data: inserted, error: insertErr } = await admin
      .from('chat_messages')
      .insert({
        session_id: input.sessionId,
        sender_type: 'admin',
        content: await wrapAutoReply(admin, 'canned_auto_reply', canned.content, input.userId),
        message_type: 'action_card',
        action_payload: payload,
      })
      .select()
      .single()
    if (insertErr || !inserted) {
      await admin.from('chat_sessions').update({ [sentColumn]: null }).eq('id', input.sessionId)
      throw new Error(insertErr?.message ?? '메시지 저장 실패')
    }

    await admin.rpc('increment_canned_response_usage', { p_id: canned.id })
    const preview = canned.content.length > 60 ? `${canned.content.slice(0, 60)}…` : canned.content
    await sendPushToUser(input.userId, 'canned_auto_reply', { title: '답변이 도착했어요', body: preview, link: '/' }, { vars: { 답변내용: clipAnswerVar(canned.content) } })

    return { cannedId: canned.id, message: inserted as ChatMessage, kind }
  } catch (err) {
    console.error('[guest-first-reply] 실패(fail-soft, 안내만 생략):', err instanceof Error ? err.message : err)
    return null
  }
}
