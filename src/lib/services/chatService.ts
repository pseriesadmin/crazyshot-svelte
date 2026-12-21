// PRD.1.7 — 채팅 서비스 레이어
// Supabase Realtime + API 라우트 래퍼

import { supabase } from '$lib/services/supabase'
import type {
  ChatSession,
  ChatMessage,
  CreateSessionRequest,
  SendMessageRequest,
  SendMessageResponse,
  ActionPayload,
} from '$lib/types/chat'

// ──────────────────────────────────────────────
// 세션 관리
// ──────────────────────────────────────────────

export async function createChatSession(
  req: CreateSessionRequest = {}
): Promise<{ session: ChatSession | null; error: string | null }> {
  const res = await fetch('/api/chat/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  })
  if (!res.ok) {
    const { error } = await res.json().catch(() => ({ error: 'Network error' }))
    return { session: null, error }
  }
  const { session } = await res.json()
  return { session, error: null }
}

export async function loadSession(
  sessionId: string
): Promise<{ session: ChatSession | null; error: string | null }> {
  const { data, error } = await supabase
    .from('chat_sessions')
    .select('*')
    .eq('id', sessionId)
    .single()

  if (error) return { session: null, error: error.message }
  return { session: data as ChatSession, error: null }
}

export async function loadUserSession(
  contextType?: string,
  contextId?: string,
  contextReservationId?: number
): Promise<{ session: ChatSession | null; error: string | null }> {
  // 관리자 RLS bypass(admin_select_all_sessions) 방어:
  // user_id를 명시적으로 필터링해야 타 사용자 세션이 반환되지 않음
  // 로컬 세션(getSession)의 user.id를 쓴다 — getUser()는 호출마다 /auth/v1/user 왕복을 만든다. 같은 토큰의 id라 필터 의미는 동일하고,
  // 타 사용자 세션 차단의 최종 방어선은 서버 RLS다.
  const { data: { session: authSession } } = await supabase.auth.getSession()
  const user = authSession?.user ?? null
  if (!user) return { session: null, error: null }

  // open/pending 우선, 없으면 closed도 포함 (재활성화 흐름)
  let query = supabase
    .from('chat_sessions')
    .select('*')
    .eq('user_id', user.id)
    .in('status', ['open', 'pending', 'closed'])
    .order('updated_at', { ascending: false })
    .limit(1)

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  if (contextType) query = query.eq('context_type', contextType)
  if (contextId && UUID_RE.test(contextId)) query = query.eq('context_id', contextId)
  if (Number.isInteger(contextReservationId)) query = query.eq('context_reservation_id', contextReservationId as number)

  const { data, error } = await query.maybeSingle()
  if (error) return { session: null, error: error.message }
  return { session: data as ChatSession | null, error: null }
}

/** 고객 화면에서 내 채팅 대화목록을 모두 숨긴다(세션·메시지는 보존, 관리자 상담 히스토리 유지). 처리된 세션 수 반환 */
export async function clearMyChatHistory(): Promise<{ count: number; error: string | null }> {
  const { data, error } = await supabase.rpc('clear_my_chat_history')
  if (error) return { count: 0, error: error.message }
  return { count: (data as number) ?? 0, error: null }
}

export async function closeChatSession(
  sessionId: string
): Promise<{ error: string | null }> {
  const res = await fetch('/api/chat/close', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ session_id: sessionId }),
  })
  if (!res.ok) {
    const { error } = await res.json().catch(() => ({ error: 'Network error' }))
    return { error }
  }
  return { error: null }
}

// ──────────────────────────────────────────────
// 메시지 조회 (페이지네이션 — 최근 N개 우선 로드, 위로 스크롤 시 이전 메시지 추가 로드)
// Stephen 확정(2026-08-15): 최초 로딩 20개 / 이전 대화는 위로 스크롤 시 자동 추가로딩
// ──────────────────────────────────────────────

const DEFAULT_MESSAGE_PAGE_SIZE = 20

export async function loadMessages(
  sessionId: string,
  opts?: { limit?: number; beforeCreatedAt?: string; clearedAt?: string | null }
): Promise<{ messages: ChatMessage[]; error: string | null; hasMore: boolean }> {
  const limit = opts?.limit ?? DEFAULT_MESSAGE_PAGE_SIZE

  let query = supabase
    .from('chat_messages')
    .select('*')
    .eq('session_id', sessionId)
    .order('created_at', { ascending: false }) // 최신순으로 최근 N개를 먼저 확보
    .limit(limit + 1) // +1건으로 "더 있음" 여부만 판별(별도 count 쿼리 없이)

  if (opts?.beforeCreatedAt) {
    query = query.lt('created_at', opts.beforeCreatedAt)
  }
  // 고객이 대화목록을 삭제했다면 그 시각 이후 메시지만(관리자 화면은 clearedAt을 넘기지 않음)
  if (opts?.clearedAt) {
    query = query.gt('created_at', opts.clearedAt)
  }

  const { data, error } = await query
  if (error) return { messages: [], error: error.message, hasMore: false }

  const rows = (data as ChatMessage[]) ?? []
  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  // 화면 표시는 항상 오래된→최신 순 — DESC로 가져온 페이지를 뒤집어 복원
  return { messages: page.reverse(), error: null, hasMore }
}

// ──────────────────────────────────────────────
// 메시지 전송 (+ Claude AI 의도 분류)
// PRD.1.7.4 — /api/chat/message POST 경유
// ──────────────────────────────────────────────

export async function sendMessage(
  req: SendMessageRequest
): Promise<{ response: SendMessageResponse | null; error: string | null; retryable: boolean }> {
  let res: Response
  try {
    res = await fetch('/api/chat/message', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    })
  } catch {
    // 오프라인·서버 불가 등으로 fetch 자체가 reject되는 경우 — 호출부가 입력 잠금 해제·재시도를 할 수 있게 오류 결과로 변환(일시적 장애이므로 재시도 가능)
    return { response: null, error: '네트워크 연결을 확인해 주세요.', retryable: true }
  }
  if (!res.ok) {
    const { error } = await res.json().catch(() => ({ error: 'Network error' }))
    // 5xx(서버 일시 오류)만 재시도 대상 — 400(내용 오류)·401(로그인)·403(권한)은 다시 보내도 같은 결과
    return { response: null, error, retryable: res.status >= 500 }
  }
  const response = await res.json()
  return { response, error: null, retryable: false }
}

// 재시도 전 중복 방지 확인 — 서버가 내 메시지를 저장한 뒤(AI 답변 저장 단계 등) 오류를 돌려준 경우 같은 내용을 또 보내지 않는다.
// since 이후 이 세션에 같은 내용으로 저장된 내 메시지가 있으면 돌려준다(RLS: 본인 세션 메시지만 조회 가능).
export async function findSavedUserMessage(
  sessionId: string,
  content: string,
  sinceISO: string
): Promise<ChatMessage | null> {
  const { data, error } = await supabase
    .from('chat_messages')
    .select('*')
    .eq('session_id', sessionId)
    .eq('sender_type', 'user')
    .eq('content', content.trim())
    .gte('created_at', sinceISO)
    .order('created_at', { ascending: false })
    .limit(1)
  if (error || !data || data.length === 0) return null
  return data[0] as unknown as ChatMessage
}

// ──────────────────────────────────────────────
// 첨부파일 메시지 전송
// ──────────────────────────────────────────────

export async function sendAttachment(params: {
  session_id: string
  file_name: string
  file_url: string
  is_image: boolean
}): Promise<{ message: import('$lib/types/chat').ChatMessage | null; error: string | null }> {
  const res = await fetch('/api/chat/attachment', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  })
  if (!res.ok) {
    const { error } = await res.json().catch(() => ({ error: 'Network error' }))
    return { message: null, error }
  }
  const { message } = await res.json()
  return { message, error: null }
}

// ──────────────────────────────────────────────
// 메시지 삭제 (사용자 첨부 메시지)
// ──────────────────────────────────────────────

export async function deleteMessage(messageId: string): Promise<{ error: string | null }> {
  const res = await fetch(`/api/chat/message/${messageId}`, { method: 'DELETE' })
  if (!res.ok) {
    const { error } = await res.json().catch(() => ({ error: 'Network error' }))
    return { error }
  }
  return { error: null }
}

// ──────────────────────────────────────────────
// 읽음 처리
// ──────────────────────────────────────────────

// senderTypes: 읽음 처리할 발신자 타입 (기본: 상대방 메시지만)
// 사용자 측 → ['admin', 'ai'] / 관리자 측 → ['user']
export async function markMessagesRead(
  sessionId: string,
  senderTypes: ('user' | 'admin' | 'ai')[] = ['admin', 'ai']
): Promise<{ error: string | null }> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabase as any)
    .from('chat_messages')
    .update({ is_read: true })
    .eq('session_id', sessionId)
    .eq('is_read', false)
    .in('sender_type', senderTypes)

  return { error: (error as { message?: string } | null)?.message ?? null }
}

// 고객 재진입/로그인 시 미읽음 배지 복원용 — markMessagesRead와 동일한 기본 발신자
// 집합(상대방 메시지만)을 count 쿼리로 뒤집어 조회한다(2026-09-08 결함 수정: 페이지
// 새로고침·재로그인 시 unreadCount가 0으로 초기화된 채 실제 도착 메시지를 기다려야만
// 배지가 뜨던 문제 — 마운트 시 이 함수로 기존 미읽음 건수를 즉시 복원한다).
export async function getUnreadCount(
  sessionId: string,
  senderTypes: ('user' | 'admin' | 'ai')[] = ['admin', 'ai'],
  clearedAt?: string | null
): Promise<number> {
  let q = supabase
    .from('chat_messages')
    .select('*', { count: 'exact', head: true })
    .eq('session_id', sessionId)
    .eq('is_read', false)
    .in('sender_type', senderTypes)
  if (clearedAt) q = q.gt('created_at', clearedAt)
  const { count, error } = await q

  if (error) return 0
  return count ?? 0
}

// ──────────────────────────────────────────────
// Realtime 구독 — PRD.1.7.6
// ──────────────────────────────────────────────

// 채널명 충돌 방지: 매 호출마다 고유 ID를 부여
// Supabase JS는 동일한 채널명이 이미 subscribed 상태이면 그 객체를 반환,
// 이후 .on() 호출 시 "cannot add callbacks after subscribe()" 에러 발생
let _channelSeq = 0

export function subscribeToChatMessages(
  sessionId: string,
  onMessage: (message: ChatMessage) => void,
  onRead?: (messageId: string) => void,
  /** 관리자가 대화를 삭제해 행이 '대화가 삭제되었습니다.'로 바뀐 경우(Migration #733) — 양쪽 창 즉시 반영용 */
  onDeleted?: (message: ChatMessage) => void
): () => void {
  const uid = ++_channelSeq
  const channel = supabase
    .channel(`chat:${sessionId}:${uid}`)
    .on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'chat_messages',
        filter: `session_id=eq.${sessionId}`,
      },
      (payload) => {
        onMessage(payload.new as ChatMessage)
      }
    )
    .on(
      'postgres_changes',
      {
        event: 'UPDATE',
        schema: 'public',
        table: 'chat_messages',
        filter: `session_id=eq.${sessionId}`,
      },
      (payload) => {
        // 상대가 읽어서 is_read가 false → true 로 변경된 경우만
        if (payload.new.is_read === true && payload.old?.is_read === false) {
          onRead?.(payload.new.id as string)
        }
        // 관리자 삭제: deleted_at이 새로 채워진 경우(이미 삭제 표시였던 행의 단순 갱신은 무시)
        if (payload.new.deleted_at && !payload.old?.deleted_at) {
          onDeleted?.(payload.new as ChatMessage)
        }
      }
    )
    .subscribe()

  return () => {
    supabase.removeChannel(channel)
  }
}

// 관리자: 전체 메시지 Realtime 구독 (세션 필터 없음 — 목록의 마지막 메시지 미리보기·정렬 갱신용)
export function subscribeToAllMessages(
  onMessage: (message: ChatMessage) => void,
  /** 관리자가 대화를 삭제해 행이 '대화가 삭제되었습니다.'로 바뀐 경우(Migration #733) — 카드 미리보기를 서버 기준으로 다시 맞추기 위함 */
  onDeleted?: (message: ChatMessage) => void,
  /** 연결 상태 변화(SUBSCRIBED·CHANNEL_ERROR·TIMED_OUT·CLOSED) — 끊김을 감지해 다시 연결하기 위함 */
  onStatus?: (status: string) => void
): () => void {
  const uid = ++_channelSeq
  let builder = supabase
    .channel(`chat:all-messages:${uid}`)
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'chat_messages' },
      (payload) => onMessage(payload.new as ChatMessage)
    )
  if (onDeleted) {
    builder = builder.on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'chat_messages' },
      (payload) => {
        if (payload.new?.deleted_at && !payload.old?.deleted_at) onDeleted(payload.new as ChatMessage)
      }
    )
  }
  const channel = builder.subscribe((status) => onStatus?.(status))

  return () => {
    supabase.removeChannel(channel)
  }
}

// 관리자: 전체 세션 목록 Realtime 구독
// DELETE 이벤트는 payload.new가 빈 객체 → INSERT/UPDATE만 처리
// 채널명 충돌 방지: CmsDashboardConsultCards·AdminChatPanel 등 여러 화면이 동시에 호출하므로
// subscribeToChatMessages/subscribeToAllMessages와 동일하게 매 호출마다 고유 ID 부여 필수 —
// 고정 채널명이면 두 번째 구독의 .on() 콜백이 조용히 붙지 않아(또는 에러) 실시간 갱신이 끊김
let _sessionsChannelSeq = 0

export function subscribeToSessions(
  onUpdate: (session: ChatSession) => void,
  /** 연결 상태 변화 — 끊김을 감지해 다시 연결하기 위함 */
  onStatus?: (status: string) => void
): () => void {
  const handlePayload = (payload: { new: unknown }) => {
    const s = payload.new as ChatSession
    if (s?.id) onUpdate(s)
  }

  const uid = ++_sessionsChannelSeq
  const channel = supabase
    .channel(`chat:sessions:${uid}`)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_sessions' }, handlePayload)
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'chat_sessions' }, handlePayload)
    .subscribe((status) => onStatus?.(status))

  return () => {
    supabase.removeChannel(channel)
  }
}

// ──────────────────────────────────────────────
// 관리자: 세션 목록 조회
// ──────────────────────────────────────────────

export async function loadAdminSessions(
  status?: string
): Promise<{ sessions: ChatSession[]; error: string | null }> {
  const url = status ? `/api/chat/sessions?status=${status}` : '/api/chat/sessions'
  try {
    const res = await fetch(url)
    if (!res.ok) {
      const { error } = await res.json().catch(() => ({ error: 'Network error' }))
      return { sessions: [], error }
    }
    const { sessions } = await res.json()
    return { sessions: sessions ?? [], error: null }
  } catch {
    // 네트워크가 끊긴 순간(탭 복귀·절전 복귀 직후 등)의 요청 실패 — 호출한 쪽은 error 가 있으면 보던 목록을 그대로 두고 다음 주기에 다시 시도한다
    return { sessions: [], error: 'Network error' }
  }
}
