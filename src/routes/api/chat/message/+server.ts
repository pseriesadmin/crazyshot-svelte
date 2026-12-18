// POST /api/chat/message — 메시지 전송 + Claude AI 의도 분류
// PRD.1.7.4 | H-05: ANTHROPIC_API_KEY → $env/static/private 전용
//
// ⛔ 2026-09-02 Stephen 지시로 Anthropic 연결만 임시 차단(disconnect) — 코드 삭제 아님.
// 프로덕션 Anthropic API 계정 크레딧 잔액 소진으로 /api/chat/message가 반복 500 에러를
// 내던 것이 계기. 아래 ANTHROPIC_ENABLED 상수 하나로만 켜고 끈다 — SYSTEM_PROMPT·
// Anthropic 클라이언트·history 로드·호출 로직은 전부 그대로 보존돼 있다.
// 재활성화: Anthropic 콘솔에서 크레딧 잔액 확인 후 ANTHROPIC_ENABLED를 true로 변경.

import { clipAnswerVar } from '$lib/utils/notifyTemplate'
import { wrapAutoReply } from '$lib/server/cardMessage'
import { json } from '@sveltejs/kit'
import Anthropic from '@anthropic-ai/sdk'
import { env } from '$env/dynamic/private'
import { ANTHROPIC_API_KEY } from '$env/static/private'
import { createClient } from '@supabase/supabase-js'
import { getSupabaseUrl } from '$lib/env/supabasePublic'
import type { RequestHandler } from './$types'
import type { ChatMessage, ChatIntent, ActionPayload } from '$lib/types/chat'
import type { CannedResponseForMatch } from '$lib/server/matchCannedResponse'
import { getNlsearchParamsCached } from '$lib/server/searchEngine/adapters/nlsearchParams'
import { getSemanticModel } from '$lib/server/searchEngine/adapters/semanticModelCache'
import { semanticCannedFeatures, type SemanticCannedFeatures } from '$lib/server/cannedSemanticFeature'
import { withTimeout, SHADOW_MAX_WAIT_MS } from '$lib/server/searchEngine/adapters/semanticShadow'
import { decideAutoReply, buildObservationRow, recordObservation, WAIT_REPLY, isWaitNoticeRecent } from '$lib/server/cannedAutoReply'
import { loadSynonymGroups } from '$lib/server/synonymLearning'
import { loadSensitiveCategoryKeys } from '$lib/server/cannedCategories'
import { enrichActionCard } from '$lib/server/chatActionEnrich'
import type { EnrichContext } from '$lib/server/chatActionEnrich'
import { registerCrossLingualCandidates } from '$lib/server/crossLingualSynonymScan'
import { sendPushToUser, sendReservationLifecyclePush, sendUrgentChatAdminPush, sendCustomerMessageAdminPush } from '$lib/server/push'
import { buildCannedCtaPayload } from '$lib/server/cannedCtaPayload'
import { runCrazychatAgent } from '$lib/server/crazychat/agent'
import { isAdminEngaged, evaluateAdminEngaged } from '$lib/server/crazychat/engagement'
import { getConsultHours } from '$lib/server/consultHours'
import { guard } from '$lib/server/guard/instance'
import { takeRate, takeRates } from '$lib/server/guard/rateLimit'
import { scorePromptInjection, PROMPT_INJECTION_RECORD_SCORE, PROMPT_INJECTION_BLOCK_AI_SCORE } from '$lib/server/guard/promptInjection'
import { activeConsultNotice } from '$lib/utils/consultHours'
import { sendGuestFirstReply, hasGuestOffHoursReply } from '$lib/server/guestFirstReply'

const ANTHROPIC_ENABLED = false
const anthropic = new Anthropic({ apiKey: ANTHROPIC_API_KEY })

// 캔드매칭이 AI 의도분류를 건너뛰므로 chat_intent_logs가 비어 긴급배지(is_urgent)가 뜨지
// 않던 결함 보완 — 파손/CS컴플레인 카테고리 캔드응답이 발송되면 그 자동응답과 별개로
// CS_ESCALATE 인텐트 로그를 남겨, 관리자 확인 없이 방치되지 않도록 한다.
// 기본(파손·CS)은 코드 기준 + 관리자가 설정에서 민감으로 표시한 분류(canned_response_categories.human_only)를 더한다(60초 캐시, 실패 시 기본값)

const SYSTEM_PROMPT = `당신은 크레이지샷(crazyshot.kr) 촬영장비 렌탈 플랫폼의 AI 어시스턴트입니다.
고객의 메시지를 분석하여 의도를 분류하고 적절한 응답을 생성하세요.

응답은 반드시 아래 JSON 형식만 반환하세요 (마크다운 코드블록 없이):
{
  "intent": "RESERVATION_INQUIRY" | "PAYMENT_REQUEST" | "RETURN_GUIDE" | "PRODUCT_RECOMMEND" | "CS_ESCALATE" | "GENERAL",
  "confidence": 0.0 ~ 1.0,
  "reply": "고객에게 보낼 응답 메시지",
  "action_card": null 또는 { "type": "PRODUCT_CARD" | "RESERVATION_STATUS_CARD" | "PAYMENT_REQUEST_CARD" | "RETURN_REGISTRATION_CARD" | "SHIPMENT_TRACKING_CARD" | "COUPON_GIFT_CARD" }
}

의도 분류 기준:
- RESERVATION_INQUIRY: 예약 가능 일정, 장비 대여 기간, 예약 현황 문의
- PAYMENT_REQUEST: 결제 방법, 금액, 청구 관련 문의
- RETURN_GUIDE: 반납 방법, 반납 기한, 연체 관련 문의
- PRODUCT_RECOMMEND: 장비 추천, 스펙 비교, 촬영 용도별 추천
- CS_ESCALATE: 불만, 분쟁, 파손, 분실, 복잡한 이슈 (관리자 연결 필요)
- GENERAL: 위 카테고리에 해당하지 않는 일반 문의

confidence가 0.6 미만이면 CS_ESCALATE로 처리됩니다.`

interface AIClassifierResponse {
  intent: ChatIntent
  confidence: number
  reply: string
  action_card: { type: string } | null
}

export const POST: RequestHandler = async ({ request, locals, getClientAddress }) => {
  const { session } = await locals.safeGetSession()
  if (!session) {
    return json({ error: '로그인이 필요합니다.' }, { status: 401 })
  }

  const body: { session_id: string; content: string } = await request.json()

  if (!body.session_id || !body.content?.trim()) {
    return json({ error: 'session_id, content 필수입니다.' }, { status: 400 })
  }

  if (body.content.length > 1000) {
    return json({ error: '메시지는 1000자 이내로 입력해주세요.' }, { status: 400 })
  }

  // 보안 관제(Migration #807) — AI 조작(프롬프트 인젝션) 시도 탐지. 메시지 원문은 저장하지 않고 일치한 규칙 이름·점수만 남긴다.
  // 고객 메시지 자체는 정상 접수·관리자에게 전달하고, 점수가 높으면 크레이지챗 AI 에이전트만 건너뛴다(사람 상담으로 연결).
  const injection = scorePromptInjection(body.content)
  const injectionSuspected = injection.score >= PROMPT_INJECTION_BLOCK_AI_SCORE
  if (injection.score >= PROMPT_INJECTION_RECORD_SCORE) {
    let clientIp = ''
    try { clientIp = getClientAddress() } catch { /* dev */ }
    await guard.report({
      ip: clientIp,
      category: 'prompt_injection',
      signature: injection.matched[0] ?? 'prompt_injection',
      severity: injectionSuspected ? 3 : 2,
      score: injectionSuspected ? 25 : 12,
      method: 'POST',
      path: '/api/chat/message',
      userAgent: request.headers.get('user-agent') ?? '',
      userId: session.user.id,
      detail: { matched: injection.matched, injectionScore: injection.score },
    })
  }

  // 세션 소유자 확인 (chat 테이블은 database.ts 미등록 — untyped 처리)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = locals.supabase as any

  // service_role 클라이언트 (chat_sessions 상태 전환 + 자동답변 매칭 + intent_logs RLS bypass 공통 사용)
  // chat_sessions UPDATE RLS는 admin_update_session(is_cms_user()) 하나뿐 — 일반 고객(비 CMS
  // 직원) 세션의 status 전환은 db(고객 세션 클라이언트)로는 항상 조용히 무시됨(0행 UPDATE, 에러
  // 없음). updated_at은 trg_chat_message_update_session 트리거가 별도로 채워주지만 status는
  // 그렇지 않으므로 상태 전환은 반드시 admin으로 수행해야 함.
  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY
  const admin = serviceRoleKey ? createClient(getSupabaseUrl(), serviceRoleKey) : null

  // 사용자별 전송 속도 제한(보안 관제 2차 B7, 2026-11-10) — 자동화된 대량 전송이 상담 목록·관리자 푸시·AI 호출을 폭주시키지 못하게 한다. 분당 20건·시간당 200건.
  if (admin) {
    const allowed = await takeRates(admin, [
      { bucket: 'chat_msg_user_min', key: session.user.id, windowSeconds: 60, max: 20 },
      { bucket: 'chat_msg_user_hour', key: session.user.id, windowSeconds: 3600, max: 200 },
    ])
    if (!allowed) return json({ error: '메시지를 너무 빠르게 보내고 있어요. 잠시 후 다시 시도해 주세요.' }, { status: 429 })
  }

  const { data: chatSession } = await db
    .from('chat_sessions')
    .select('user_id, status, context_type, context_id, manual_mode, admin_id')
    .eq('id', body.session_id)
    .single()

  if (!chatSession || chatSession.user_id !== session.user.id) {
    return json({ error: '권한이 없습니다.' }, { status: 403 })
  }

  // closed 세션: 반환 대신 자동 재활성화 (race condition 대비 — admin이 닫는 동안 사용자 전송)
  // §F FIX-6: 로컬 변수 갱신 — 아래 "상태 전환(공통)" 블록의 중복 업데이트 쿼리를 방지
  if (chatSession.status === 'closed' && admin) {
    await admin
      .from('chat_sessions')
      .update({ status: 'open', updated_at: new Date().toISOString() })
      .eq('id', body.session_id)
    chatSession.status = 'open' // 로컬 변수 갱신: 이 블록이 실행된 후 아래 조건이 false가 됨
  }

  // 1. 사용자 메시지 INSERT
  const { data: userMessage, error: insertError } = await db
    .from('chat_messages')
    .insert({
      session_id: body.session_id,
      sender_type: 'user',
      content: body.content.trim(),
      message_type: 'text',
    })
    .select()
    .single()

  if (insertError || !userMessage) {
    return json({ error: insertError?.message ?? '메시지 저장 실패' }, { status: 500 })
  }

  // 관리자 푸시 — 최근 10분 내 대화가 없던 세션에 고객이 새로 문의를 보낸 경우(2026-10-05, 요청: 문의 알림이 묻혀 놓침)
  if (admin) {
    await sendCustomerMessageAdminPush(admin, body.session_id, session.user.id, (userMessage as { id: string }).id, body.content)
  }

  // §C-3: 고객 메시지 이중언어 병기 패턴 학습 훅 (fire-and-forget)
  registerCrossLingualCandidates(body.content.trim()).catch(() => {})

  // 세션 상태 전환(어느 경로든 공통) — 새 메시지 도착 자체로 무조건 진행중 복귀
  if (chatSession.status !== 'open' && admin) {
    await admin
      .from('chat_sessions')
      .update({ status: 'open' })
      .eq('id', body.session_id)
  }

  // GSD-9: manual_mode=true 세션은 자동응답(캔드매칭+AI폴백) 전부 스킵 — 사용자 메시지 저장만 수행
  const isManualMode = (chatSession as { manual_mode?: boolean }).manual_mode === true
  if (isManualMode) {
    if (admin) {
      await admin
        .from('chat_sessions')
        .update({ updated_at: new Date().toISOString() })
        .eq('id', body.session_id)
    }
    return json(
      { user_message: userMessage as ChatMessage, ai_message: null, intent_log: null },
      { status: 201 },
    )
  }

  // 비회원 우선 자동응답(2026-12-07, Migration #895·#898) — 첫 문의(대화당 1회) 또는 영업시간 외 응답(하룻밤 1회) 중 하나를 다른 자동응답보다 먼저 보낸다.
  // 키워드가 맞는 빠른답변·AI 답변은 이어서 동작하고, 같은 메시지에 '담당자 확인' 대기 안내만 겹쳐 보내지 않는다.
  const guestFirst = admin
    ? await sendGuestFirstReply(admin, {
        sessionId: body.session_id,
        userId: session.user.id,
        isAnonymous: session.user.is_anonymous === true,
        adminId: (chatSession as { admin_id?: string | null }).admin_id,
      })
    : null

  // 상담 응대시간 자동응답(2026-11-10, Stephen 지시) — CMS '상담 응대시간' 노출 시간대(KST) 안에 고객이 보낸 메시지에는 설정한 문구를 자동응답으로 먼저 보낸다.
  // 빠른답변·AI 답변은 응대시간대 안팎과 무관하게 각 기능 설정(ON)대로 이어서 동작한다(긴급·파손 감지와 관리자 긴급 푸시도 평소대로).
  // 안내를 보내지 않는 경우: ① 관리자가 10분 안에 응대한 세션 ② 같은 문구를 10분 안에 이미 보낸 세션 ③ 같은 대화에 동시에 들어온 다른 메시지가 이미 선점한 경우(세션 갱신 시각 선점 — 중복 대신 생략 쪽으로 기운다).
  // 조회·저장 실패는 안내만 생략하고 평소 흐름으로 진행한다(fail-soft). 안내 메시지는 실시간 구독으로 화면에 들어온다.
  if (admin) {
    try {
      // 비회원에게 이번 밤 '영업시간 외 응답'을 보낸 대화에는 응대시간 안내를 겹쳐 보내지 않는다
      const offHoursReplied = session.user.is_anonymous === true && (await hasGuestOffHoursReply(admin, body.session_id))
      const notice = offHoursReplied ? null : activeConsultNotice(await getConsultHours(admin))
      if (notice) {
        const sessionAdminId = (chatSession as { admin_id?: string | null }).admin_id
        let engaged = false
        if (sessionAdminId) {
          const { data: lastAdminMsg } = await admin
            .from('chat_messages')
            .select('created_at')
            .eq('session_id', body.session_id)
            .eq('sender_type', 'admin')
            .eq('admin_only', false) // 관리자 전용 기록(번호 등록 알림 등)은 응대로 보지 않는다
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle()
          engaged = evaluateAdminEngaged(sessionAdminId, (lastAdminMsg as { created_at?: string } | null)?.created_at ?? null, new Date(), 10)
        }
        if (!engaged) {
          const { data: lastReply } = await admin
            .from('chat_messages')
            .select('content, created_at')
            .eq('session_id', body.session_id)
            .neq('sender_type', 'user')
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle()
          const last = lastReply as { content: string | null; created_at: string } | null
          const alreadySent = !!last && last.content === notice && Date.now() - new Date(last.created_at).getTime() < 10 * 60 * 1000
          if (!alreadySent) {
            // 동시 선점: 읽어 둔 세션 갱신 시각이 그대로일 때만 갱신에 성공한다 — 먼저 성공한 한 건만 안내를 보낸다
            const { data: sessRow } = await admin.from('chat_sessions').select('updated_at').eq('id', body.session_id).maybeSingle()
            const seenAt = (sessRow as { updated_at?: string } | null)?.updated_at
            const { data: claimed } = seenAt
              ? await admin.from('chat_sessions').update({ updated_at: new Date().toISOString() }).eq('id', body.session_id).eq('updated_at', seenAt).select('id')
              : { data: null }
            if (claimed && claimed.length > 0) {
              const { error: noticeErr } = await admin
                .from('chat_messages')
                .insert({ session_id: body.session_id, sender_type: 'ai', content: notice, message_type: 'text' })
              if (noticeErr) throw new Error(noticeErr.message)
            }
          }
        }
      }
    } catch (err) {
      console.error('[chat/message] 상담 응대시간 자동응답 실패(fail-soft, 안내만 생략):', err instanceof Error ? err.message : err)
    }
  }

  // 1-a. 하이브리드 자동답변 1단계 — 키워드 매칭을 AI보다 먼저 시도
  //   Claude 호출·API 키 상태와 완전히 무관하게 동작(장애 시에도 매칭되는 빠른답변은 계속 나감).
  //   매칭 성공 시 Claude를 아예 호출하지 않고 즉시 응답 — 이 메시지는 intent 분류를 거치지
  //   않았으므로 chat_intent_logs에는 기록하지 않음(분류한 적이 없으므로).
  if (admin) {
    try {
      const { data: arSettings, error: arSettingsError } = await admin
        .from('auto_reply_settings')
        .select('enabled, observe_mode')
        .limit(1)
        .maybeSingle()
      // 컬럼 누락(마이그레이션 656 미적용) 등으로 조회가 실패하면 자동답변이 조용히 꺼진 것처럼 보이므로 원인을 남긴다
      if (arSettingsError) console.error('[chat/message] auto_reply_settings 조회 실패(자동답변 꺼짐으로 처리):', arSettingsError.message)
      const arEnabled = (arSettings as { enabled: boolean; observe_mode?: boolean } | null)?.enabled ?? false
      // 관찰 모드(2026-10-06, Migration 656): 꺼져 있어도 판정을 평가·기록만 하고 고객에게는 발송하지 않는다
      const arObserve = (arSettings as { enabled: boolean; observe_mode?: boolean } | null)?.observe_mode ?? false

      if (arEnabled || arObserve) {
        // GSD-20: canned_responses에 image_url/cta_label/cta_url 컬럼 추가로 조회 확장
        // Migration #617: pending_review=true(CSV 일괄등록 등 관리자 미검토) 항목은 제외 —
        // shortcut/match_keywords가 비어 있어도 title/content가 매칭 대상에 포함되므로
        // 이 필터 없이는 미검토 원문이 자동매칭·자동발송될 수 있다.
      const { data: candidates, error: candidatesError } = await admin
          .from('canned_responses')
          .select('id, title, content, category, shortcut, match_keywords, usage_count, image_url, cta_label, cta_url, content_blocks')
          .eq('pending_review', false)
        // 조회 실패(예: 칼럼 누락)가 조용히 '매칭 없음'으로 보이지 않도록 로그를 남긴다
        if (candidatesError) console.error('[chat/message] canned_responses 조회 실패:', candidatesError.message)
        // §E SYN-9: 확정된 동의어 그룹을 로드해 키워드 매칭 범위를 확장
        const synonymGroups = await loadSynonymGroups()
        // 2026-10-06: 규칙 판정 + 확률 모델(학습 가중치). 판정 불가·낮은 확률이면 match=null → 아래 "대기 안내" 경로로 이어진다
        // 방금 우선 자동응답으로 보낸 답변은 같은 메시지에 두 번 나가지 않게 후보에서 뺀다
        const matchable = (candidates as CannedResponseForMatch[] ?? []).filter((c) => c.id !== guestFirst?.cannedId)
        const decision = decideAutoReply(body.content.trim(), matchable, synonymGroups)
        // C-1: 의미 유사도는 관찰 기록에만 숫자로 덧붙인다(설정 semantic.shadow 켜짐 + 모델 있음일 때만, 판정·응답에는 영향 없음)
        let semanticExtra: SemanticCannedFeatures | null = null
        semanticExtra = await withTimeout(
          (async (): Promise<SemanticCannedFeatures | null> => {
            if (!(await getNlsearchParamsCached()).semantic.shadow) return null
            return semanticCannedFeatures(await getSemanticModel(), body.content.trim(), decision.evaluation.best)
          })(),
          SHADOW_MAX_WAIT_MS,
          null,
        )
        await recordObservation(admin, buildObservationRow((userMessage as { id: string }).id, arEnabled ? 'on' : 'observe', decision, undefined, semanticExtra))
        const match = arEnabled ? decision.answer : null

        if (match) {
          // GSD-20: 이미지/CTA(이미지·버튼 텍스트·링크 중 하나라도)가 있으면 action_card, 없으면 텍스트.
          // 관리자 수동 전송(admin-reply)과 같은 공용 함수 — 두 경로가 어긋나지 않게 한다(2026-10-02).
          // text 타입은 action_payload null — message_type='text'에 non-null payload를 허용하지 않는 DB 제약 방어
          const cannedActionPayload = buildCannedCtaPayload(match)
          const hasCta = cannedActionPayload !== null

          // sender_type='admin' INSERT는 RLS(participant_insert_message)가 실제 cms_role
          // 보유 계정에게만 허용 — 이 메시지는 관리자가 아니라 시스템 자동응답이므로
          // service_role(admin) 클라이언트로 삽입해야 함. db(고객 세션 클라이언트)로 삽입하면
          // 비회원(user_profiles 행 자체가 없음)은 항상 RLS에 막혀 자동답변이 나가지 않았음.
          const { data: matchedMessage, error: matchInsertErr } = await admin
            .from('chat_messages')
            .insert({
              session_id: body.session_id,
              sender_type: 'admin',
              // 푸시알림 설정의 '빠른답변 자동응답' 안내문장(머리말·꼬리말)이 있으면 대화창에도 같은 문장으로(푸시와 일치, 2026-11-16)
              content: await wrapAutoReply(admin, 'canned_auto_reply', match.content, session.user.id),
              message_type: hasCta ? 'action_card' : 'text',
              action_payload: cannedActionPayload,
            })
            .select()
            .single()

          if (matchInsertErr) console.error('[chat/message] 빠른답변 자동응답 저장 실패:', matchInsertErr.message)
          if (!matchInsertErr && matchedMessage) {
            await admin.rpc('increment_canned_response_usage', { p_id: match.id })
            await admin
              .from('chat_sessions')
              .update({ updated_at: new Date().toISOString() })
              .eq('id', body.session_id)

            // 민감 카테고리는 자동응답을 보내면서도 긴급판정용 인텐트 로그를 별도로 남김
            // (sessions/+server.ts의 is_urgent 판정이 이 로그를 근거로 함)
            if (match.category && (await loadSensitiveCategoryKeys(admin)).has(match.category)) {
              await admin
                .from('chat_intent_logs')
                .insert({
                  message_id: userMessage.id,
                  intent: 'CS_ESCALATE',
                  confidence: 1,
                  raw_response: {
                    source: 'canned_match',
                    canned_response_id: match.id,
                    category: match.category,
                  },
                })
              // 3-1: 긴급상담 관리자 푸시 — 실제 관리자가 아직 응답하지 않은 세션에만 발송
              // (admin_id IS NULL = 자동응답만 있고 인간 관리자가 한 번도 답장하지 않은 세션)
              // 같은 세션의 긴급 푸시는 10분에 1회만(반복 요청으로 관리자 푸시가 폭주하지 않게, 2026-11-10)
              if ((chatSession as { admin_id?: string | null }).admin_id === null &&
                  await takeRate(admin, { bucket: 'chat_urgent_push', key: body.session_id, windowSeconds: 600, max: 1 })) {
                await sendUrgentChatAdminPush(admin, body.session_id, session.user.id)
              }
            }

            // 2026-09-08(Stephen 지시): '파손' 캔드응답이 매칭되면 자동응답 텍스트와 별개로
            // "파손신고접수" 액션카드를 이어서 발송한다 — 고객은 이 카드 아래로 파손 내용을
            // 일반 채팅처럼 계속 입력하면 되고(별도 메모창 없음), 예약의 실제 status를
            // damage_claimed로 전환하는 것은 관리자가 이 대화를 확인한 뒤 CMS에서 직접
            // 처리한다(자동전환 아님 — 키워드 매칭만으로 예약을 종료상태로 보내는 위험 방지).
            // 카드가 붙을 예약은 hold를 제외한 활성 대여(확정~반납접수) 중 가장 최근 건 —
            // 아직 실물을 받지 않은 hold 단계는 파손이 성립할 수 없어 제외한다.
            if (match.category === 'damage') {
              try {
                const { data: activeReservation } = await admin
                  .from('rental_reservations')
                  .select('id')
                  .eq('user_id', session.user.id)
                  .in('status', ['confirmed', 'shipped', 'in_use', 'return_requested'])
                  .order('created_at', { ascending: false })
                  .limit(1)
                  .maybeSingle()

                if (activeReservation) {
                  const damageReservationId = (activeReservation as { id: number }).id
                  await admin.rpc('send_rental_chat_notification', {
                    p_reservation_id: damageReservationId,
                    p_notify_type: 'damage_claimed',
                  })
                  // 카드와 함께 고객 푸시도 발송(2026-11-02, Stephen 지시 — CMS 푸시알림 설정 '파손 신고 접수' 스위치·안내문장 적용). 문자는 이 유형에 없음.
                  await sendReservationLifecyclePush(admin, damageReservationId, 'damage_claimed')
                }
              } catch (err) {
                // fail-soft: 카드 발송 실패가 이미 저장된 캔드 자동응답 반환을 막으면 안 됨
                console.error('[chat/message] 파손신고접수 카드 발송 실패(fail-soft):', err)
              }
            }

            // 고객 브라우저 푸시 — 캔드매칭 자동응답도 관리자 수동답장과 동일하게 발송
            // (2026-08-19 전역감사로 발견된 공백 보완, service-operations.md §15)
            const cannedPreview = match.content.length > 60 ? `${match.content.slice(0, 60)}…` : match.content
            await sendPushToUser(session.user.id, 'canned_auto_reply', {
              title: '답변이 도착했어요',
              body: cannedPreview,
              link: '/',
            }, { vars: { 답변내용: clipAnswerVar(match.content) } })

            return json(
              {
                user_message: userMessage as ChatMessage,
                ai_message: matchedMessage as ChatMessage,
                intent_log: null,
              },
              { status: 201 },
            )
          }
        }
      }
    } catch (err) {
      // 자동답변 매칭 실패 시 2단계(AI 파이프라인)로 폴백 — 단, 원인 진단을 위해 로그는 남긴다
      console.error('[chat/message] 하이브리드 자동답변 1단계 실패:', err)
    }
  }

  // 1-b. 크레이지챗(2026-10-07, S2 조회형 + S3 접수형): 빠른답변이 처리하지 않은 "내 예약·서류·결제 상태" 질문은 본인 데이터로 답하고,
  //   "시간 변경·연장·상담원 호출·서류 재제출" 요청은 접수/안내한다(예약·결제·계약은 에이전트가 바꾸지 않는다).
  //   기능 스위치(crazychat_settings)가 꺼져 있으면(기본값) 아무것도 읽지 않고 곧바로 아래 기존 흐름으로 이어진다. 로직·권한은 crazychat/agent.ts.
  if (admin && !injectionSuspected) {
    const crazy = await runCrazychatAgent(admin, {
      userId: session.user.id,
      sessionId: body.session_id,
      messageId: (userMessage as { id: string }).id,
      content: body.content.trim(),
      // "관리자 응대 중" = 배정 이력이 있고 마지막 관리자 답변이 30분 이내(2026-10-08 — 예전엔 admin_id가 있으면 영구 응대 중으로 봐 크레이지챗이 끼어들지 못했다)
      adminEngaged: await isAdminEngaged(admin, body.session_id, (chatSession as { admin_id?: string | null }).admin_id),
    })
    if (crazy.handled) {
      return json(
        { user_message: userMessage as ChatMessage, ai_message: crazy.aiMessage, intent_log: null },
        { status: 201 },
      )
    }
  }

  // 2. 매칭 실패(또는 자동답변 꺼짐) — 2단계: 기존 AI 파이프라인. 최근 10턴 히스토리 로드
  const { data: history } = await db
    .from('chat_messages')
    .select('sender_type, content')
    .eq('session_id', body.session_id)
    .eq('message_type', 'text')
    .order('created_at', { ascending: false })
    .limit(10)

  type HistoryRow = { sender_type: string; content: string | null }
  const historyMessages: Anthropic.MessageParam[] = (history as HistoryRow[] ?? [])
    .reverse()
    .filter((m) => m.content)
    .map((m) => ({
      role: (m.sender_type === 'user' ? 'user' : 'assistant') as 'user' | 'assistant',
      content: m.content as string,
    }))

  // 히스토리 마지막 메시지가 현재 메시지와 중복이면 제거
  if (
    historyMessages.length > 0 &&
    historyMessages[historyMessages.length - 1].role === 'user' &&
    historyMessages[historyMessages.length - 1].content === body.content.trim()
  ) {
    historyMessages.pop()
  }

  // user/assistant 교대 보장 (Claude API 요건)
  const validHistory: Anthropic.MessageParam[] = []
  let lastRole: string | null = null
  for (const msg of historyMessages) {
    if (msg.role !== lastRole) {
      validHistory.push(msg)
      lastRole = msg.role
    }
  }

  // 현재 메시지 추가
  validHistory.push({ role: 'user', content: body.content.trim() })

  // 3. Claude Haiku AI 분류 호출
  let classified: AIClassifierResponse = {
    intent: 'CS_ESCALATE',
    confidence: 0,
    reply: WAIT_REPLY,
    action_card: null,
  }

  try {
    // ⛔ Anthropic 연결 임시 차단(파일 상단 안내) — ANTHROPIC_ENABLED=false인 동안은
    // 실제 네트워크 호출 없이 즉시 catch로 떨어져 위 기본값(CS_ESCALATE 폴백)을 그대로 쓴다.
    if (!ANTHROPIC_ENABLED) {
      throw new Error('Anthropic 연결 임시 차단 상태입니다 (ANTHROPIC_ENABLED=false).')
    }

    const response = await anthropic.messages.create({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 512,
      system: SYSTEM_PROMPT,
      messages: validHistory,
    })

    const rawText =
      response.content[0].type === 'text' ? response.content[0].text.trim() : ''

    const parsed = JSON.parse(rawText) as AIClassifierResponse
    classified = parsed
  } catch (err) {
    // 파싱 실패 시 CS_ESCALATE 유지 — 원인 진단을 위해 로그는 남긴다
    console.error('[chat/message] Claude 호출/파싱 실패:', err)
  }

  // 4. confidence < 0.6 → CS_ESCALATE 강제
  if (classified.confidence < 0.6) {
    classified.intent = 'CS_ESCALATE'
    classified.reply = classified.reply || WAIT_REPLY
  }

  // 5. 응답 메시지 INSERT (Claude 자유응답 — 1단계에서 매칭 실패했을 때만 여기 도달)
  // AC-2: action_card가 있으면 enrichActionCard로 실데이터(상품명·예약번호 등)를 채운 후 INSERT
  let enrichedPayload: ActionPayload | null = classified.action_card
    ? { type: classified.action_card.type as ActionPayload['type'], is_expired: false }
    : null

  if (classified.action_card && admin) {
    const sessionCtx: EnrichContext = {
      context_type: (chatSession.context_type as string | null) ?? 'general',
      context_id: (chatSession.context_id as string | null) ?? null,
    }
    enrichedPayload = await enrichActionCard(
      classified.action_card.type,
      session.user.id,
      sessionCtx,
      admin,
    )
  }

  // 기본 자동응답(대기 안내)은 빠른답변에 해당하지 않는 고객 메시지마다 매번 보낸다(2026-10-20, Stephen 지시 — 이전의 "5분 안 반복 억제"(2026-10-06)는 폐지).
  // 연속으로 이어지는 고객 대화에도 매번 반응한다. 두 가지 완화만 둔다(Stephen 확정):
  //  ① 관리자가 응대 중인 세션(마지막 관리자 답변 10분 이내 — 크레이지챗의 30분보다 짧게)에는 대기 안내를 보내지 않는다(사람이 응대하는데 "담당자가 확인할게요"가 반복되지 않게).
  //  ② 채팅 기록에는 매번 남기되, 직전 대기 안내가 60초 이내면 고객 푸시만 생략한다(푸시 스팸 방지).
  // 인텐트 로그·관리자 긴급 푸시는 그대로 매번 남는다.
  /** 대기 안내 생략 판정에 쓰는 "관리자 응대 중" 기준(분) — 고객이 이어서 보내는 대화에 더 빨리 반응하도록 크레이지챗(30분)보다 짧다 */
  const WAIT_NOTICE_ENGAGED_MINUTES = 10
  let skipWaitNotice = guestFirst !== null && classified.reply === WAIT_REPLY
  let skipWaitPush = false
  if (!skipWaitNotice && classified.reply === WAIT_REPLY && admin) {
    try {
      // isAdminEngaged는 조회 실패 시 "응대 중"으로 간주하지만(크레이지챗이 끼어들지 않게), 대기 안내는 실패 시 평소대로 보내야 하므로 여기서는 직접 조회·판정한다
      const sessionAdminId = (chatSession as { admin_id?: string | null }).admin_id
      let engaged = false
      if (sessionAdminId) {
        const { data: lastAdminMsg, error: engagedErr } = await admin
          .from('chat_messages')
          .select('created_at')
          .eq('session_id', body.session_id)
          .eq('sender_type', 'admin')
          .eq('admin_only', false) // 관리자 전용 기록(번호 등록 알림 등)은 응대로 보지 않는다
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle()
        if (engagedErr) throw new Error(engagedErr.message)
        engaged = evaluateAdminEngaged(sessionAdminId, (lastAdminMsg as { created_at?: string } | null)?.created_at ?? null, new Date(), WAIT_NOTICE_ENGAGED_MINUTES)
      }
      if (engaged) {
        skipWaitNotice = true
      } else {
        const { data: lastReply } = await admin
          .from('chat_messages')
          .select('sender_type, content, created_at')
          .eq('session_id', body.session_id)
          .neq('sender_type', 'user')
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle()
        skipWaitPush = isWaitNoticeRecent(lastReply as { sender_type: string; content: string | null; created_at: string } | null)
      }
    } catch (err) {
      // 조회 실패 시에는 평소대로 안내와 푸시를 보낸다(응답 누락보다 중복 안내가 낫다)
      console.error('[chat/message] 대기 안내 판정 조회 실패(fail-soft):', err instanceof Error ? err.message : err)
    }
  }

  // sender_type='ai' INSERT: service_role(admin) 클라이언트로 삽입해야 RLS를 우회할 수 있음.
  // db(고객 세션 클라이언트)로 삽입하면 RLS(participant_insert_message)가 비-'user' sender_type을
  // 차단해 캔드매칭 실패 후 AI 폴백 응답도 DB에 저장되지 않는 무반응 상태가 됨.
  let aiMessage: ChatMessage | null = skipWaitNotice ? (guestFirst?.message ?? null) : null
  if (!skipWaitNotice) {
    const insertClient = admin ?? db
    const { data: insertedAi, error: aiInsertError } = await insertClient
      .from('chat_messages')
      .insert({
        session_id: body.session_id,
        sender_type: 'ai',
        // 푸시알림 설정의 'AI 자동응답' 안내문장(머리말·꼬리말)이 있으면 대화창에도 같은 문장으로(푸시와 일치, 2026-11-16)
        content: admin ? await wrapAutoReply(admin, 'ai_auto_reply', classified.reply, session.user.id) : classified.reply,
        message_type: enrichedPayload ? 'action_card' : 'text',
        action_payload: enrichedPayload,
      })
      .select()
      .single()

    if (aiInsertError) {
      return json({ error: aiInsertError.message }, { status: 500 })
    }
    aiMessage = insertedAi as ChatMessage
  }

  // 6. chat_intent_logs INSERT
  //    RLS가 service_role 전용(모든 authenticated 요청 차단)이라 locals.supabase로는
  //    항상 조용히 실패했음(0건 적재) — service_role 클라이언트로 교체
  const { data: intentLog } = admin
    ? await admin
        .from('chat_intent_logs')
        .insert({
          message_id: userMessage.id,
          intent: classified.intent,
          confidence: classified.confidence,
          raw_response: classified,
        })
        .select()
        .single()
    : { data: null }

  // 7. chat_sessions updated_at 갱신
  if (admin) {
    await admin
      .from('chat_sessions')
      .update({ updated_at: new Date().toISOString() })
      .eq('id', body.session_id)
  }

  // 3-1: 긴급상담 관리자 푸시 — AI 의도분류 결과가 CS_ESCALATE이고 아직 실제 관리자가
  // 응답하지 않은 세션(admin_id IS NULL)에서만 발송 (fail-soft, sendUrgentChatAdminPush
  // 내부 try/catch로 예외 흡수 — 이 푸시 실패가 채팅 응답 자체에 영향 없음)
  if (classified.intent === 'CS_ESCALATE' && admin &&
      (chatSession as { admin_id?: string | null }).admin_id === null &&
      await takeRate(admin, { bucket: 'chat_urgent_push', key: body.session_id, windowSeconds: 600, max: 1 })) {
    await sendUrgentChatAdminPush(admin, body.session_id, session.user.id)
  }

  // 고객 브라우저 푸시 — AI 자유응답도 캔드매칭·관리자 수동답장과 동일하게 발송
  // (2026-08-19 전역감사로 발견된 공백 보완, service-operations.md §15)
  if (!skipWaitNotice && !skipWaitPush) {
    const aiReplyPreview = classified.reply.length > 60 ? `${classified.reply.slice(0, 60)}…` : classified.reply
    await sendPushToUser(session.user.id, 'ai_auto_reply', {
      title: '답변이 도착했어요',
      body: aiReplyPreview,
      link: '/',
    }, { vars: { 답변내용: clipAnswerVar(classified.reply) } })
  }

  return json(
    {
      user_message: userMessage as ChatMessage,
      ai_message: aiMessage,
      intent_log: intentLog,
    },
    { status: 201 },
  )
}
