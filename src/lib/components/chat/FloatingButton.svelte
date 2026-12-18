<script lang="ts">
  import { browser } from '$app/environment'
  // PRD.1.7 — FloatingChatButton: fab-bar 내 채팅 fab-btn
  // 구조: dev/cart fab-bar 패턴 동일 적용
  // 아이콘: 커스텀 SVG (35×35 viewBox, 52px 표시)

  import { tick } from 'svelte'
  import ChatBottomSheet from './ChatBottomSheet.svelte'
  import ChatIcon from '$lib/components/common/ChatIcon.svelte'
  import { chatStore, toggleChat, openChat, resetUnreadCount, setUnreadCount, pushMessage, setActiveSession, applyMessageUpdate } from '$lib/stores/chat.svelte'
  import { subscribeToChatMessages, loadUserSession, getUnreadCount } from '$lib/services/chatService'
  import { supabase } from '$lib/services/supabase'
  import type { ChatMessage } from '$lib/types/chat'

  interface Props {
    userId: string
    userName: string
    userHandle?: string
    contextType?: string
    contextId?: string
    /** true면 원형 FAB 버튼은 숨기고 ChatBottomSheet(공통 모달)만 마운트 —
        다른 화면(예: /account/rental)의 자체 버튼이 openChatWithContext()로만 열 때 사용 */
    hideFab?: boolean
    /** true면 이 컴포넌트가 ChatBottomSheet를 직접 렌더링하지 않음 — FloatingBar.svelte처럼
        모바일 peek/expand transform이 걸린 조상(.fab-bar) 안에 이 컴포넌트가 중첩될 때 사용.
        position:fixed 모달이 transform 조상의 containing block에 갇혀 화면 전체가 아니라
        FAB 근처의 좁은 박스 안에 찌그러져 렌더링되는 버그 방지(core-rules.md "CSS transform +
        position:fixed 충돌" 참고, 2026-08-19 발견·수정) — 이 경우 호출부가 ChatBottomSheet를
        transform 영향이 없는 위치에 별도로 렌더링해야 함 */
    hideSheet?: boolean
    /** FAB 탭 직전 호출 — FloatingBar peek 1-touch 실행 등 */
    onBeforeToggle?: () => void
  }

  let {
    userId,
    userName,
    userHandle = '',
    contextType,
    contextId,
    hideFab = false,
    hideSheet = false,
    onBeforeToggle
  }: Props = $props()

  let isOpen = $derived(chatStore.isOpen)
  let unreadCount = $derived(chatStore.unreadCount)
  let badgeLabel = $derived(unreadCount > 99 ? '99+' : String(unreadCount))

  // ── 수신 알림 모션: 미읽음이 늘어난 순간(화면 이용 중 새 메시지 도착 / 최초 진입 시 기존 미읽음 복원) 1회 '바운스 & 틸트' ──
  // 줄어들거나 그대로면(읽음 처리·채팅 열림) 재생하지 않는다. 연속 도착 시에는 처음부터 다시 1회 재생.
  let bouncing = $state(false)
  let prevUnread = 0
  $effect(() => {
    const count = unreadCount
    const open = isOpen
    const increased = count > prevUnread
    prevUnread = count
    if (!increased || open) return
    bouncing = false
    tick().then(() => requestAnimationFrame(() => requestAnimationFrame(() => { bouncing = true }))) // 클래스를 뗀 뒤 스타일 반영(두 프레임)을 기다려야 재생 중 연속 도착에서도 처음부터 다시 재생된다
  })

  // ── 답변 수신 토스트(2026-12-18): 채팅이 닫혀 있는 동안 상담원·자동 답변이 실시간으로 도착하면 아이콘에서 좌측으로 펼쳐지는 안내를 띄운다.
  // 같은 사이트 안(어느 화면이든)에서만 동작한다 — 사이트를 떠나거나 탭을 닫으면 실시간 연결이 끊겨 문자·푸시로만 알릴 수 있다.
  // 채팅창을 강제로 열지 않고, 누를 때만 연다. 페이지 재진입 시 복원된 기존 미읽음은 내용을 모르므로 토스트 없이 배지·바운스만 쓴다.
  // 2026-12-18 개정: 시간으로 사라지지 않고, 사용자가 읽을 때(채팅을 열 때)까지 계속 보인다. 새로고침 후에도 이어지도록 마지막 답변 문구를 sessionStorage 에 보관하고,
  // 미읽음이 남아 있는 동안만 노출한다(읽어서 미읽음이 0이 되면 자동으로 거둔다).
  const TOAST_STORE_KEY = 'cs_reply_toast'
  let toastText = $state<string | null>(browser ? sessionStorage.getItem(TOAST_STORE_KEY) : null)
  let toastKey = $state(0)

  function previewOf(msg: ChatMessage): string {
    const text = (msg.content ?? '').replace(/\s+/g, ' ').trim()
    return text || '답변을 확인해 주세요'
  }
  function hideToast(): void {
    toastText = null
    if (browser) sessionStorage.removeItem(TOAST_STORE_KEY)
  }
  function showToastFor(msg: ChatMessage): void {
    if (msg.sender_type === 'user' || msg.admin_only === true || msg.message_type === 'system' || msg.deleted_at) return
    if (chatStore.isOpen) return
    toastText = previewOf(msg)
    toastKey += 1 // 연속 도착 시 모션을 처음부터 다시 재생
    if (browser) sessionStorage.setItem(TOAST_STORE_KEY, toastText)
  }
  function handleToastClick(e: MouseEvent): void {
    e.stopPropagation()
    hideToast()
    onBeforeToggle?.()
    openChat()
    resetUnreadCount()
  }
  // 채팅이 열리면(어떤 경로로든) 읽은 것으로 보고 토스트를 거둔다.
  $effect(() => { if (isOpen) hideToast() })
  // 미읽음이 0이면(다른 경로로 읽음 처리됐거나 새로고침 직후 미읽음 조회 전) 보이지 않는다. 문구는 보관돼 있어 미읽음이 복원되면 다시 보인다.
  const toastVisible = $derived(toastText !== null && unreadCount > 0 && !isOpen)

  function handleToggle(e: MouseEvent) {
    e.stopPropagation()
    onBeforeToggle?.()
    toggleChat()
    if (chatStore.isOpen) resetUnreadCount()
  }

  function handleClose() {
    if (chatStore.isOpen) toggleChat()
  }

  // ── 페이지 로드 시 세션 자동 복구 ──
  // 새로고침 후 chatStore.activeSessionId는 null로 초기화됨.
  // Supabase 익명 auth는 localStorage에 유지되므로 재로그인 없이
  // 기존 채팅 세션을 찾아 activeSessionId를 복구한다.
  // $effect 내부에서 비동기 콜백(.then) 안의 읽기는 추적되지 않아
  // 이 effect는 마운트 시 단 한 번만 실행된다.
  //
  // 2026-09-08 결함 수정: 세션 복구 시 activeSessionId만 채우고 unreadCount는 항상 0으로
  // 시작해, 재진입·로그인 직후엔 이미 도착해 있던 미읽음 메시지가 있어도 배지(레드닷·ripple)
  // 가 뜨지 않고 "새로 도착하는 메시지"만 기다리는 상태였다(chatStore.unreadCount는
  // pushMessage()의 실시간 += 1로만 증가). 세션을 찾은 즉시 실제 미읽음 건수를 조회해
  // 복원 — 그 이후 도착하는 메시지는 그대로 pushMessage()가 계속 누적한다.
  $effect(() => {
    supabase.auth.getSession().then(({ data: { session: authSession } }) => {
      if (!authSession) return          // 미인증 → 복구 불가
      if (chatStore.activeSessionId) return  // 이미 설정됨 (채팅이 열린 상태)

      // props는 .then() 내부에서 접근하므로 추적 대상 아님
      const ct = contextType
      const ci = contextId
      loadUserSession(ct, ci).then(({ session }) => {
        // closed 포함 모든 상태의 세션에 구독
        // 관리자가 closed 세션에 메시지를 보내면 서버가 자동으로 open으로 복구하고
        // Realtime INSERT가 발생 → 이미 구독 중이면 알림 수신 가능
        if (session && !chatStore.activeSessionId) {
          setActiveSession(session.id)
          getUnreadCount(session.id, undefined, session.customer_cleared_at).then(setUnreadCount)
        }
      })
    })
  })

  // ── 백그라운드 구독: 채팅 닫혀 있어도 관리자 메시지 수신 ──
  // activeSessionId가 설정되는 즉시 (채팅 열기 또는 위 복구 로직) 구독 시작.
  // ChatWindow가 열린 상태에서는 두 구독이 동시에 동작하지만
  // pushMessage 내부 dedup + isOpen=true 조건으로 카운트 중복 없음.
  $effect(() => {
    const sessionId = chatStore.activeSessionId
    if (!sessionId) return

    const unsub = subscribeToChatMessages(sessionId, (msg) => {
      const isNew = !chatStore.messages.some((m) => m.id === msg.id)
      pushMessage(msg)
      if (isNew) showToastFor(msg)
    }, undefined, (deleted) => applyMessageUpdate(deleted))
    return unsub
  })
</script>

{#if !hideFab}
  <!-- fab-btn — dev/cart 패턴 동일 (배경 없음, drop-shadow, scale hover) -->
  <div class="chat-fab-wrap">
    <!-- 답변 토스트는 아이콘 모션(바운스·틸트) 바깥에 둔다 — 안에 있으면 토스트까지 아래위로 흔들린다 -->
    {#if toastVisible && toastText !== null}
      {#key toastKey}
        <div role="status" aria-live="polite" style="display: contents">
          <button type="button" class="reply-toast" onclick={handleToastClick} aria-label={`새 답변이 도착했어요. ${toastText}`}>
            <span class="reply-toast-text">{toastText}</span>
          </button>
        </div>
      {/key}
    {/if}

    <div class="fab-motion" class:bounce-tilt={bouncing} onanimationend={(e) => { if (e.animationName.endsWith('chat-bounce-tilt')) bouncing = false }}>
    <!-- 전파 확산 링: 미읽음 메시지 도착 시 표시 -->
    {#if unreadCount > 0 && !isOpen}
      <span class="ripple ripple-1" aria-hidden="true"></span>
      <span class="ripple ripple-2" aria-hidden="true"></span>
    {/if}


    <button
      class="fab-btn"
      class:has-unread={unreadCount > 0 && !isOpen}
      onclick={handleToggle}
      aria-label={isOpen
        ? '채팅 닫기'
        : `채팅 열기${unreadCount > 0 ? ` (새 메시지 ${unreadCount}개)` : ''}`}
      aria-expanded={isOpen}
      aria-haspopup="dialog"
    >
      <!-- 커스텀 채팅 아이콘 (Stephen 확정 디자인) — 공통 컴포넌트(common/ChatIcon.svelte) 사용 -->
      <ChatIcon size={70} />

      <!-- 미읽음 수량 배지 — 우측 상단 겹침 레이어(2026-09-08: 빈 점(red-dot) → 실제
           건수 숫자 배지로 교체, badgeLabel은 이전부터 계산돼 있었으나 렌더링되지 않던
           죽은 값이었음) -->
      {#if unreadCount > 0 && !isOpen}
        <span class="unread-badge" aria-hidden="true">{badgeLabel}</span>
      {/if}
    </button>
    </div>
  </div>
{/if}

{#if !hideSheet}
  <!-- 채팅 바텀시트 — 글로벌 오버레이 -->
  <ChatBottomSheet
    {isOpen}
    {userId}
    {userName}
    {userHandle}
    {contextType}
    {contextId}
    onclose={handleClose}
  />
{/if}

<style>
  /* fab-btn 래퍼 — 원점·링 위치 기준점 */
  .chat-fab-wrap {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  /* 수신 알림 모션 — 바운스 & 틸트(1회, 0.9s). 래퍼에 적용해 아이콘·배지·링이 함께 움직인다.
     FAB는 화면 우측 끝에 붙어 있으므로 모션이 우측 밖으로 넘치지 않게 좌측 방향으로만 확장한다:
     transform-origin을 우측 하단으로 두어 확대는 좌측으로 자라고, 기울기는 좌측(반시계)으로만 간다.
     크기·위치(70px/40px)는 변경하지 않는다. */
  .fab-motion { position: relative; display: flex; align-items: center; justify-content: center; }
  .fab-motion.bounce-tilt {
    transform-origin: 100% 85%;
    animation: chat-bounce-tilt 0.9s cubic-bezier(0.28, 0.84, 0.42, 1) 1;
  }

  @keyframes chat-bounce-tilt {
    0%   { transform: translate(0, 0)       rotate(0deg)   scale(1, 1); }
    14%  { transform: translate(-6px, -16px) rotate(-16deg) scale(0.96, 1.06); }
    28%  { transform: translate(0, 0)       rotate(-4deg)  scale(1.06, 0.94); }
    44%  { transform: translate(-4px, -9px)  rotate(-10deg) scale(0.98, 1.03); }
    58%  { transform: translate(0, 0)       rotate(-2deg)  scale(1.03, 0.97); }
    74%  { transform: translate(-1px, -3px)  rotate(-4deg)  scale(1, 1); }
    100% { transform: translate(0, 0)       rotate(0deg)   scale(1, 1); }
  }

  /* 모션 감소 설정 사용자는 재생하지 않음 */
  @media (prefers-reduced-motion: reduce) {
    .fab-motion.bounce-tilt { animation: none; }
  }


  /* 답변 수신 토스트 — 아이콘 왼쪽에 붙어 우→좌로 펼쳐진다(clip-path 로 글자 왜곡 없이 열림). 면 색만 사용, 보더·그림자 없음 */
  .reply-toast {
    position: absolute;
    right: 0;
    top: 50%;
    transform: translateY(-50%);
    z-index: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
    /* 모바일 바 전체가 scale(0.7)이라, 화면 폭 90%로 보이게 하려면 1/0.7 만큼 보정한다 */
    width: calc(70vw / 0.7);
    transform-origin: right center;
    box-sizing: border-box;
    padding: 14px 100px 14px 36px; /* 오른쪽은 아이콘(70px)+여백만큼 비워 글자가 아이콘 밑으로 들어가지 않게 */
    overflow: hidden;
    border: none;
    border-radius: 60px;
    /* 투명 블러: 배경이 비치도록 면 색을 60% 불투명으로 두고 뒤 화면을 흐리게 한다(보더·그림자 없음) */
    background: color-mix(in srgb, var(--cs-dark, #100B32) 60%, transparent);
    -webkit-backdrop-filter: blur(12px);
    backdrop-filter: blur(12px);
    color: var(--cs-white, #fff);
    text-align: left;
    cursor: pointer;
    animation:
      reply-toast-grow 0.53s cubic-bezier(0.25, 0.1, 0.25, 1) both,
      reply-toast-float 2.6s ease-in-out 0.6s infinite; /* 펼침이 끝난 뒤 대기 동안 미세하게 둥둥 */
  }
  .reply-toast:hover { background: color-mix(in srgb, var(--cs-purple, #3B2F8A) 60%, transparent); }
  .reply-toast-text {
    font: var(--text-m-title-18L); /* 모바일: 기존 title-21(볼드)에서 한 사이즈 아래 + 볼드 없는 L 등급 */
    line-height: 1.45;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* 대기 중 둥둥: 위아래 약 7px(바 축소 0.7 적용 후 약 5px) + 눈에 보이는 부풀림. 시작·끝이 펼침 종료 자세(translateY(-50%), scale 1)와 같아 이음새가 없다.
     (2026-12-18: 기존 ±3px·1.2%는 바 축소 후 2px 안팎이라 움직임이 거의 보이지 않아 키움) */
  @keyframes reply-toast-float {
    0%, 100% { transform: translateY(-50%) scale(1); }
    50%      { transform: translateY(calc(-50% - 7px)) scale(1.035); }
  }
  /* 모바일: 아이콘 자리(70px)에서 화면 폭 70%까지 좌측으로 가로 확장하며 목표를 크게 지나쳤다가 감쇠하며 되돌아온다(튕김).
     확장 시점에 말풍선이 부풀었다 가라앉는 버블(scale)을 살짝 더한다 — 오른쪽(아이콘) 끝을 기준으로 커져 좌측으로만 자란다. 아래위 이동 없음.
     바 전체가 scale(0.7)이라 폭은 1/0.7 로 보정. 기존 0.8s → 0.53s(50% 빠르게). */
  @keyframes reply-toast-grow {
    0%   { width: 70px; opacity: 0; transform: translateY(-50%) scale(0.9); }
    12%  { opacity: 1; }
    40%  { width: calc(83vw / 0.7); transform: translateY(-50%) scale(1.08); }
    56%  { width: calc(62vw / 0.7); transform: translateY(-50%) scale(0.97); }
    72%  { width: calc(74vw / 0.7); transform: translateY(-50%) scale(1.03); }
    86%  { width: calc(68vw / 0.7); transform: translateY(-50%) scale(0.995); }
    100% { width: calc(70vw / 0.7); opacity: 1; transform: translateY(-50%) scale(1); }
  }
  /* 우측(아이콘)에서 좌측으로 미끄러져 나오며 열리고, 목표 지점을 지나쳤다가 감쇠하며 제자리로 돌아온다(튕김).
     글자 왜곡을 피하려고 scale 대신 이동(translateX)+열림(clip-path)만 쓴다. 진폭은 직전의 약 45~50%씩 줄인다. */
  @keyframes reply-toast-open {
    0%   { transform: translate(55%, -50%);  clip-path: inset(0 0 0 100% round 60px); opacity: 0; }
    10%  { opacity: 1; }
    45%  { transform: translate(-9%, -50%);  clip-path: inset(0 0 0 0 round 60px); opacity: 1; }
    62%  { transform: translate(4%, -50%);   clip-path: inset(0 0 0 0 round 60px); }
    77%  { transform: translate(-2%, -50%);  clip-path: inset(0 0 0 0 round 60px); }
    90%  { transform: translate(0.8%, -50%); clip-path: inset(0 0 0 0 round 60px); }
    100% { transform: translate(0, -50%);    clip-path: inset(0 0 0 0 round 60px); opacity: 1; }
  }
  @media (min-width: 640px) {
    .reply-toast { width: 260px; right: calc(100% - 14px); padding: 10px 22px 10px 18px; border-radius: var(--radius-xl, 30px); animation: reply-toast-open 0.28s cubic-bezier(0.25, 0.1, 0.25, 1) both, reply-toast-float 2.6s ease-in-out 0.4s infinite; gap: 2px; overflow: visible; }
    .reply-toast-text { font-size: 13px; font-weight: 700; line-height: 1.4; } /* PC 는 기존 값 유지 */
  }
  @media (prefers-reduced-motion: reduce) {
    .reply-toast { animation: none; }
  }

  /* dev/cart fab-btn 패턴 동일 */
  .fab-btn {
    background: none;
    border: none;
    outline: none;
    cursor: pointer;
    padding: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: transform 0.15s;
    filter: drop-shadow(0 4px 10px rgba(16, 11, 50, 0.22));
    position: relative;
    z-index: 1;
  }

  .fab-btn:hover  { transform: scale(1.07); }
  .fab-btn:active { transform: scale(0.95); }

  /* PC 반응형: 아이콘 40px — ChatIcon은 자식 컴포넌트라 :global()로 스코프 경계를 넘어야 함 */
  @media (min-width: 640px) {
    .fab-btn :global(svg) { width: 40px; height: 40px; }
  }

  /* ── 미읽음 수량 배지 — 우측 상단 겹침 레이어 ── */
  .unread-badge {
    position: absolute;
    top: -3px;
    right: -3px;
    min-width: 22px;
    height: 22px;
    padding: 0 5px;
    border-radius: var(--radius-full, 999px);
    background: var(--cs-red-badge, #FF3535);
    color: var(--cs-white, #fff);
    border: 2px solid var(--cs-white, #fff);
    font-size: 11px;
    font-weight: 700;
    line-height: 18px;
    text-align: center;
    pointer-events: none;
    z-index: 1;
  }

  @media (min-width: 640px) {
    /* PC: 아이콘 40px 기준 위치·크기 축소 */
    .unread-badge {
      top: -5px;
      right: -5px;
      min-width: 18px;
      height: 18px;
      padding: 0 4px;
      border-width: 1.5px;
      font-size: 10px;
      line-height: 15px;
    }
  }

  /* ── 전파 확산 링 ── */
  .ripple {
    position: absolute;
    inset: 0;
    border-radius: 50%;
    border: 2.5px solid rgba(255, 53, 53, 0.8);
    border: 2.5px solid color-mix(in srgb, var(--cs-red-badge, #FF3535) 80%, transparent);
    opacity: 0;
    pointer-events: none;
    animation: ripple-wave 2.4s ease-out infinite;
  }

  .ripple-2 {
    animation-delay: 0.8s;
  }

  @keyframes ripple-wave {
    0% {
      transform: scale(1);
      opacity: 0.7;
    }
    100% {
      transform: scale(1.65);
      opacity: 0;
    }
  }
</style>
