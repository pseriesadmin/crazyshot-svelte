// GET /api/chat/sessions — 관리자 전체 세션 목록
import { requireMenuAccessApi } from '$lib/server/requireMenuAccess'
import { json } from '@sveltejs/kit'
import { env } from '$env/dynamic/private'
import { getSupabaseUrl } from '$lib/env/supabasePublic'
import { createClient } from '@supabase/supabase-js'
import type { RequestHandler } from './$types'
import { sendPushToUser } from '$lib/server/push'
import { postUnansweredChatNotice } from '$lib/server/unansweredNotice'

export const GET: RequestHandler = async ({ url, locals }) => {
  const denied = await requireMenuAccessApi(locals, 'consulting.chat')
  if (denied) return denied
  const { session } = await locals.safeGetSession()
  if (!session) return json({ error: '로그인이 필요합니다.' }, { status: 401 })

  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY
  if (!serviceRoleKey) return json({ error: '서버 설정 오류입니다.' }, { status: 500 })

  const admin = createClient(getSupabaseUrl(), serviceRoleKey)

  // cms_role 확인 (service role — user_profiles RLS bypass)
  const { data: profile } = await admin
    .from('user_profiles')
    .select('cms_role')
    .eq('id', session.user.id)
    .single()

  const p = profile as { cms_role: string | null } | null
  if (!p?.cms_role) return json({ error: '관리자 권한이 필요합니다.' }, { status: 403 })

  // 1시간 이상 비활성 open 세션 → pending 자동 전환 (호출 시마다 실행)
  await admin.rpc('auto_pending_inactive_sessions')

  // CS-A3: 30분 이상 관리자 미응답 세션 → 고객 FCM 푸시
  // get_and_mark_unanswered_sessions()가 동시에 unanswered_notified_at을 갱신해 중복 발송 방지
  // 2026-11-10 수정: 이 RPC는 RETURNS TABLE(user_id uuid)라 [{ user_id }] 행 배열을 돌려주는데, 예전 코드는 행 객체를 그대로 사용자 ID로 넘겨
  // 푸시가 한 번도 발송·기록되지 않았다(실서비스에서 대상 표시 5건, 발송 기록 0). 표시된 세션은 다시 대상이 되지 않으므로 응답 직후 서버리스가 멈춰도 발송이 시작되도록 최대 1.5초만 기다린다(끝까지 기다리지는 않음).
  // 실패는 목록 응답에 영향 없음(아래 catch).
  const unansweredTask = (async () => {
    try {
      const markedSince = new Date().toISOString() // 이 시각 이후 표시된 세션에만 대화창 안내를 남긴다
      const { data: userIds, error: unansweredErr } = await admin.rpc('get_and_mark_unanswered_sessions') as { data: { user_id: string }[] | null; error: { message?: string } | null }
      if (unansweredErr) {
        console.error('[chat/sessions] get_and_mark_unanswered_sessions 실패(fail-soft):', unansweredErr.message)
      }
      if (userIds && userIds.length > 0) {
        // 한 고객에게 표시된 세션이 여러 개면 같은 user_id가 여러 번 오므로 고객당 1회만 발송한다(안내 중복 방지)
        await Promise.allSettled(
          [...new Set(userIds.map((row) => row.user_id))].map((userId) =>
            Promise.allSettled([
              sendPushToUser(userId, 'chat_unanswered', {
                title: '아직 답변을 기다리고 있어요',
                body: '문의하신 내용에 아직 답변이 없어요. 잠시 후 다시 확인해 주세요.',
                link: '/',
              }),
              // 푸시와 같은 안내문장을 대화창에도 자동응답 메시지로 남긴다(2026-11-16)
              postUnansweredChatNotice(admin, userId, markedSince),
            ])
          )
        )
      }
    } catch {
      // 발송 실패는 세션 목록 응답에 영향 주지 않음
    }
  })()
  // 끝까지 기다리지 않는다 — 최대 1.5초만 기다리고 목록 응답을 보낸다(대상이 없으면 조회만 끝나는 즉시 진행). 남은 발송은 백그라운드로 이어진다.
  await Promise.race([unansweredTask, new Promise<void>((resolve) => setTimeout(resolve, 1500))])

  const status = url.searchParams.get('status')
  const page  = Math.max(1, parseInt(url.searchParams.get('page')  ?? '1',   10))
  const limit = Math.max(1, parseInt(url.searchParams.get('limit') ?? '100', 10))
  const offset = (page - 1) * limit

  let query = admin
    .from('chat_sessions')
    .select('*')
    .order('updated_at', { ascending: false })
    .range(offset, offset + limit - 1)

  if (status) query = query.eq('status', status)

  const { data, error } = await query

  if (error) return json({ error: error.message }, { status: 500 })

  const rows = data ?? []

  // 딥링크(?session=)의 상담이 최근 목록 밖이면 함께 내려준다 — 없으면 상담 화면에서 선택되지 않는다
  const include = url.searchParams.get('include')
  if (include && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(include) && !rows.some((s) => s.id === include)) {
    const { data: target } = await admin.from('chat_sessions').select('*').eq('id', include).maybeSingle()
    if (target) rows.push(target)
  }

  // 세션별 마지막 메시지 조회 — 전용 DB 함수(Migration #856)로 세션마다 '고객에게 보이는 마지막 메시지' 1건만 가져온다.
  // (예전에는 모든 메시지를 한 번에 가져와 JS에서 세션별 첫 건을 골랐는데, 한 번에 가져오는 행 수가 1,000건으로 제한돼
  //  메시지가 많으면 오래된 세션의 마지막 메시지가 오지 않아 카드 미리보기가 비었다 — 2026-11-27.)
  // admin_only 경고·검토요청 카드는 관리자 전용 내부 메시지라 건너뛰고 그 다음 최신 메시지를 채택한다(2026-09-28,
  // service-operations.md §17 — chat_messages는 고객 세션과 공유되므로 admin_only가 고객이 보낸 것처럼 노출되면 안 됨).
  const sessionIds = rows.map((s: Record<string, unknown>) => s.id as string)
  const lastMsgMap: Record<string, { content: string | null; sender_type: string }> = {}

  if (sessionIds.length > 0) {
    const { data: lastRows, error: lastErr } = await admin.rpc('get_chat_session_last_messages', { p_session_ids: sessionIds })
    if (!lastErr && Array.isArray(lastRows)) {
      for (const m of lastRows as Array<{ session_id: string; content: string | null; sender_type: string }>) {
        lastMsgMap[m.session_id] = { content: m.content, sender_type: m.sender_type }
      }
    } else {
      // 대체 경로(함수 미적용·일시 오류): 기존 방식 — 코드가 DB 보다 먼저 배포돼도 목록이 비지 않게 한다
      const { data: allMsgs } = await admin
        .from('chat_messages')
        .select('session_id, content, sender_type, created_at, admin_only')
        .in('session_id', sessionIds)
        .order('created_at', { ascending: false })

      type MsgRow = { session_id: string; content: string | null; sender_type: string; created_at: string; admin_only: boolean | null }
      const seenSessions = new Set<string>()
      for (const m of (allMsgs as MsgRow[] ?? [])) {
        if (m.admin_only === true) continue
        if (!seenSessions.has(m.session_id)) {
          seenSessions.add(m.session_id)
          lastMsgMap[m.session_id] = { content: m.content, sender_type: m.sender_type }
        }
      }
    }
  }

  // 긴급 배지 판정 — 관리자 응답이 아직 없는 상태에서 마지막 고객 메시지가
  // CS_ESCALATE로 분류된 세션만 긴급으로 표시 (관리자가 이미 답변했으면 해제)
  //
  // 마지막 메시지 sender_type='admin'만으로 "이미 답변됨"을 판정하면 안 됨 — 캔드매칭
  // 자동응답도 sender_type='admin'으로 저장되므로(message/+server.ts), 실제 사람이 한 번도
  // 배정된 적 없는(admin_id NULL) 세션은 마지막 메시지가 admin이어도 여전히 긴급판정 대상에
  // 포함시킨다. admin_id는 실제 관리자가 응답할 때(admin-reply/admin-attachment)만 채워짐.
  const adminIdBySession: Record<string, string | null> = {}
  for (const s of rows) adminIdBySession[s.id as string] = (s.admin_id as string | null) ?? null

  const urgentIds = new Set<string>()
  const needsUrgentCheck = sessionIds.filter((id) => {
    const last = lastMsgMap[id]
    if (!last || last.sender_type !== 'admin') return true
    return !adminIdBySession[id]
  })

  if (needsUrgentCheck.length > 0) {
    const lastUserMsgResults = await Promise.all(
      needsUrgentCheck.map((id) =>
        admin
          .from('chat_messages')
          .select('id, session_id')
          .eq('session_id', id)
          .eq('sender_type', 'user')
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle()
      )
    )

    const lastUserMsgIdBySession: Record<string, string> = {}
    const lastUserMsgIds: string[] = []
    for (const { data } of lastUserMsgResults) {
      const m = data as { id: string; session_id: string } | null
      if (m) {
        lastUserMsgIdBySession[m.session_id] = m.id
        lastUserMsgIds.push(m.id)
      }
    }

    if (lastUserMsgIds.length > 0) {
      const { data: intentLogs } = await admin
        .from('chat_intent_logs')
        .select('message_id, intent')
        .in('message_id', lastUserMsgIds)
        .eq('intent', 'CS_ESCALATE')

      const escalatedMsgIds = new Set(
        (intentLogs as { message_id: string; intent: string }[] ?? []).map((l) => l.message_id)
      )

      for (const [sid, msgId] of Object.entries(lastUserMsgIdBySession)) {
        if (escalatedMsgIds.has(msgId)) urgentIds.add(sid)
      }
    }
  }

  // 세션 유저 정보 조회 — user_profiles 우선, 없으면 auth.users email fallback
  const uniqueUserIds = [...new Set(rows.map((s: Record<string, unknown>) => s.user_id as string))]
  const userInfoMap: Record<string, { name: string; handle: string; blacklisted?: boolean }> = {}

  if (uniqueUserIds.length > 0) {
    // user_profiles에서 full_name 조회
    const { data: profiles } = await admin
      .from('user_profiles')
      .select('id, full_name, email, blacklisted')
      .in('id', uniqueUserIds)

    type ProfileRow = { id: string; full_name: string | null; email: string | null; blacklisted?: boolean | null }
    for (const p of (profiles as ProfileRow[] ?? [])) {
      if (p.full_name || p.email) {
        userInfoMap[p.id] = {
          name: p.full_name ?? '',
          handle: p.email ? `@${p.email.split('@')[0]}` : '',
          blacklisted: p.blacklisted === true,
        }
      }
    }

    // user_profiles에 없는 유저 → auth.users email 조회
    const missingIds = uniqueUserIds.filter((id) => !userInfoMap[id])
    if (missingIds.length > 0) {
      const authResults = await Promise.all(
        missingIds.map((id) => admin.auth.admin.getUserById(id))
      )
      for (const { data: authUser } of authResults) {
        if (authUser?.user) {
          const u = authUser.user
          const email = u.email ?? u.user_metadata?.email as string | undefined
          userInfoMap[u.id] = {
            name: (u.user_metadata?.full_name as string | undefined) ?? (u.user_metadata?.name as string | undefined) ?? '',
            handle: email ? `@${email.split('@')[0]}` : `@${u.id.slice(0, 8)}`,
          }
        }
      }
    }
  }

  const sessions = rows.map((s: Record<string, unknown>) => {
    const info = userInfoMap[s.user_id as string]
    const lastMsg = lastMsgMap[s.id as string]
    return {
      ...s,
      user_name: info?.name ?? '',
      user_handle: info?.handle ?? `@${(s.user_id as string).slice(0, 8)}`,
      last_message_content: lastMsg?.content ?? '',
      last_message_sender: lastMsg?.sender_type ?? '',
      is_urgent: urgentIds.has(s.id as string),
      user_blacklisted: info?.blacklisted === true,
    }
  })

  return json({ sessions })
}
