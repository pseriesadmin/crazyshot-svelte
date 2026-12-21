<script lang="ts">
  import { slide } from 'svelte/transition'
  import { prefersReducedMotion } from 'svelte/motion'
  import LinkifiedText from './LinkifiedText.svelte'
  import { isChatMessageDeletable } from '$lib/utils/chatMessageDelete'
  import { isChatSmsEligible } from '$lib/utils/chatSmsEligible'
  // PRD.1.7 — MessageBubble: 텍스트·이미지·파일·액션카드 버블
  // Figma: user(left, white) / admin·ai(right, lilac)

  import ActionCard from './ActionCard.svelte'
  import ImageGroupCard, { type ImageGroupItem } from '$lib/components/common/ImageGroupCard.svelte'
  import { supabase } from '$lib/services/supabase'
  import type { ChatMessage, ActionPayload, CtaModalRequest } from '$lib/types/chat'

  interface Props {
    message: ChatMessage
    /** 연달아 올린 이미지 묶음(2장 이상) — 있으면 message 는 묶음의 마지막 사진이고, 카드 하나에 썸네일 묶음으로 보인다 */
    groupMessages?: ChatMessage[]
    isOwn?: boolean
    isAdmin?: boolean
    onaction?: (payload: ActionPayload) => void
    ondelete?: (messageId: string) => void
    /** 전송 실패한 내 메시지(send_failed) 다시 보내기 */
    onresend?: (messageId: string) => void
    onbookmark?: (messageId: string) => void
    /** 관리자 화면 전용: 대화카드 삭제(관리자 발송 취소) — 상태줄 우측 끝 삭제 아이콘(삭제 가능한 메시지에만) */
    onadmindelete?: (messageId: string) => void
    /** 이미지 묶음 카드 삭제 — 묶음에 든 사진 id 전체. 1차 클릭 무장 키는 첫 사진 id */
    onadmindeletegroup?: (messageIds: string[]) => void
    /** 1차 클릭으로 무장된 상태(삭제 안전 토스트) — 아이콘이 경고색 유지 */
    adminDeleteArmed?: boolean
    adminDeleteBusy?: boolean
    /** 관리자 화면 전용: 이 답변을 문자로 보내기(1차 클릭 번호 확인 → 2차 클릭 발송) */
    onsms?: (messageId: string) => void
    smsSent?: boolean
    smsArmed?: boolean
    smsBusy?: boolean
    smsPhoneInput?: string | null
    onsmsphone?: (value: string) => void
    onsmssubmit?: (messageId: string) => void
    onsmscancel?: () => void
    /** COUPON_GIFT_CARD 승인·거절 콜백 — AdminChatPanel에서 주입 */
    oncouponapprove?: (messageId: string, reject: boolean) => void
    /** 관리자 CTA 레이어 모달 오픈 요청 — AdminChatPanel 최상위에서 렌더링하기 위해 위로 전달 */
    onctamodal?: (info: CtaModalRequest) => void
  }

  let { message, groupMessages, isOwn = false, isAdmin = false, onaction, ondelete, onresend, onbookmark, onadmindelete, onadmindeletegroup, adminDeleteArmed = false, adminDeleteBusy = false, onsms, smsSent = false, smsArmed = false, smsBusy = false, smsPhoneInput = null, onsmsphone, onsmssubmit, onsmscancel, oncouponapprove, onctamodal }: Props = $props()

  // 관리자 발송 취소(대화카드 삭제) 가능 여부 — 서버·DB도 같은 규칙으로 다시 검증한다(고객 발신·결제/계약/쿠폰 카드는 불가)
  let isGroup = $derived((groupMessages?.length ?? 0) >= 2)
  let canAdminDelete = $derived(
    isGroup
      ? isAdmin && !!onadmindeletegroup && (groupMessages ?? []).every((m) => isChatMessageDeletable(m))
      : isAdmin && !!onadmindelete && isChatMessageDeletable(message)
  )

  // 문자 보내기 대상 여부 — 서버도 같은 규칙으로 다시 검증한다
  // 번호 레이어가 '문자 보내기' 버튼을 덮으므로, 바깥을 누르면 닫는다
  function closeOnOutsidePress(node: HTMLElement) {
    const onDown = (e: PointerEvent) => { if (!node.contains(e.target as Node)) onsmscancel?.() }
    document.addEventListener('pointerdown', onDown, true)
    return { destroy: () => document.removeEventListener('pointerdown', onDown, true) }
  }

  let canSms = $derived(isAdmin && !!onsms && !message.send_failed && isChatSmsEligible(message))

  // GSD-12: 북마크 로컬 상태 — {#each messages as message (message.id)} 키로 인스턴스가 1:1 고정되므로
  // $state(prop) 초기화가 안전함 (재마운트 문제 없음 — MessageList.svelte keyed each 검증 완료)
  let bookmarked = $state(message.is_bookmarked ?? false)

  // 묶음 카드: 사진 전체를 한꺼번에 북마크/해제 — 일부만 북마크된 상태면 '해제'가 아니라 '전부 북마크'로 맞춘다
  let groupBookmarked = $derived((groupMessages ?? []).length > 0 && (groupMessages ?? []).every((m) => m.is_bookmarked ?? false))
  let bookmarkedNow = $derived(isGroup ? groupBookmarked : bookmarked)

  function handleBookmark(): void {
    if (isGroup) {
      const target = !groupBookmarked
      for (const m of groupMessages ?? []) {
        if ((m.is_bookmarked ?? false) !== target) onbookmark?.(m.id)
      }
      return
    }
    bookmarked = !bookmarked
    onbookmark?.(message.id)
  }

  // 자동답변 배지: 관리자 뷰에서만 표시 (고객 뷰 노출 금지)
  let isAutoBadge = $derived(
    isAdmin && (message.action_payload as { type?: string } | null)?.type === 'auto_canned_reply'
  )

  // 크레이지챗 배지: 크레이지챗(조회·접수·AI)이 보낸 텍스트 답변 — 관리자 뷰에서만 표시(고객 뷰 노출 금지)
  let isCrazychatBadge = $derived(
    isAdmin && (message.action_payload as { type?: string } | null)?.type === 'crazychat_reply'
  )

  // 시간 포맷 HH:MM
  let timeLabel = $derived(
    new Date(message.created_at).toLocaleTimeString('ko-KR', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
  )

  let isActionCard = $derived(message.message_type === 'action_card' && !!message.action_payload)
  let isSystemMsg  = $derived(message.message_type === 'system')
  let isImage      = $derived(message.message_type === 'image')

  interface AttachmentInfo { name: string; url: string; isImg: boolean }

  // 스토리지 URL 패턴 — Supabase Storage public/signed URL
  const STORAGE_URL_RE = /https?:\/\/[^\s]+supabase[^\s]+(storage|object)[^\s]+/i

  let attachment = $derived.by<AttachmentInfo | null>(() => {
    if (!message.content) return null
    const c = message.content

    // 이미지 타입 첨부
    if (isImage) {
      const parts = c.split('\n')
      return { name: parts[0] ?? '', url: parts[1] ?? parts[0], isImg: true }
    }
    // 구형 [이미지] 포맷 호환
    if (c.startsWith('[이미지] ')) {
      const parts = c.replace('[이미지] ', '').split('\n')
      return { name: parts[0], url: parts[1] ?? parts[0], isImg: true }
    }
    // 파일 첨부: "파일명\nURL" 형식 (message_type = 'text' + 스토리지 URL 포함)
    if (c.includes('\n') && STORAGE_URL_RE.test(c)) {
      const idx = c.indexOf('\n')
      const name = c.slice(0, idx).trim()
      const url = c.slice(idx + 1).trim()
      const isImg = /\.(jpe?g|png|gif|webp|bmp|svg)(\?|$)/i.test(url)
      if (name && url) return { name, url, isImg }
    }
    return null
  })

  // Private 버킷 → Signed URL (이미지·파일 공통, 1시간 유효)
  let signedUrl = $state<string | null>(null)

  function extractStoragePath(rawUrl: string): string | null {
    // 이미 signed URL이면 그대로
    if (rawUrl.includes('/storage/v1/object/sign/')) return null
    let urlPath: string
    try {
      urlPath = new URL(rawUrl).pathname
    } catch {
      urlPath = rawUrl.split('?')[0]
    }
    const match = urlPath.match(/\/chat-attachments\/(.+)$/)
    if (!match) return null
    return decodeURIComponent(match[1])
  }

  $effect(() => {
    if (!attachment) { signedUrl = null; return }
    const rawUrl = attachment.url
    // 이미 signed URL이면 그대로 사용
    if (rawUrl.includes('/storage/v1/object/sign/')) {
      signedUrl = rawUrl
      return
    }
    const storagePath = extractStoragePath(rawUrl)
    if (!storagePath) return
    supabase.storage
      .from('chat-attachments')
      .createSignedUrl(storagePath, 3600)
      .then(({ data }) => {
        if (data?.signedUrl) signedUrl = data.signedUrl
      })
  })

  // ── 이미지 묶음(2장 이상) 썸네일 ──
  interface GroupImage { id: string; name: string; url: string }
  let groupImages = $derived<GroupImage[]>(
    isGroup
      ? (groupMessages ?? []).map((m) => {
          const parts = (m.content ?? '').split('\n')
          return { id: m.id, name: parts[0] ?? '', url: parts[1] ?? parts[0] ?? '' }
        })
      : []
  )
  // 원본 주소 → 서명된 주소 (비공개 버킷, 1시간) — 단일 이미지와 같은 방식으로 사진마다 발급
  let groupSigned = $state<Record<string, string>>({})
  $effect(() => {
    for (const img of groupImages) {
      const raw = img.url
      if (!raw || groupSigned[raw]) continue
      if (raw.includes('/storage/v1/object/sign/')) { groupSigned[raw] = raw; continue }
      const storagePath = extractStoragePath(raw)
      if (!storagePath) continue
      supabase.storage
        .from('chat-attachments')
        .createSignedUrl(storagePath, 3600)
        .then(({ data }) => { if (data?.signedUrl) groupSigned[raw] = data.signedUrl })
    }
  })
  // 공용 이미지 묶음 카드에 넘기는 항목(서명 전이면 url null → 로딩 칸)
  let groupCardImages = $derived<ImageGroupItem[]>(
    groupImages.map((g) => ({ key: g.id, name: g.name, url: groupSigned[g.url] ?? null }))
  )

  // 파일뷰어 오버레이
  let viewerOpen = $state(false)

  function openViewer() { viewerOpen = true }
  function closeViewer() { viewerOpen = false }

  function handleViewerKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') closeViewer()
  }

  // 파일 확장자 라벨
  function fileExt(name: string): string {
    return name.split('.').pop()?.toUpperCase() ?? 'FILE'
  }

  // 삭제 확인
  function handleDelete() {
    if (isGroup) {
      if (confirm(`이 사진 ${groupImages.length}장을 모두 삭제하시겠습니까?`)) {
        for (const g of groupImages) ondelete?.(g.id)
      }
      return
    }
    if (confirm('이 메시지를 삭제하시겠습니까?')) {
      ondelete?.(message.id)
    }
  }
</script>

{#if isSystemMsg}
  <div class="system-msg" role="status">
    <span>{message.content}</span>
  </div>

{:else if attachment}
  <!-- 첨부파일 버블 -->
  <div class="bubble-row" class:bubble-row--own={isOwn}>
    <div class="bubble bubble--attach" class:bubble--own={isOwn} class:bubble--other={!isOwn}>

      <!-- 이미지 썸네일 -->
      {#if isGroup}
        <!-- 연달아 올린 이미지 묶음 — 썸네일 격자, 누르면 공통 뷰어에서 묶음 전체를 넘겨 본다 -->
        <ImageGroupCard images={groupCardImages} downloadable={!isOwn} />
      {:else if attachment.isImg}
        <button class="thumb-btn" onclick={openViewer} aria-label="{attachment.name} 크게 보기">
          {#if signedUrl}
            <img src={signedUrl} alt={attachment.name} class="thumb-img" loading="lazy" />
          {:else}
            <div class="thumb-placeholder" aria-label="이미지 로딩 중...">
              <span class="thumb-loading">⏳</span>
            </div>
          {/if}
        </button>
      {:else}
        <!-- 파일 아이콘 -->
        <button class="file-btn" onclick={openViewer} aria-label="{attachment.name} 보기">
          <div class="file-icon">
            <span class="file-ext">{fileExt(attachment.name)}</span>
          </div>
          <span class="file-name">{attachment.name}</span>
        </button>
      {/if}

      <div class="bubble-status">
        <span class="bubble-time">{timeLabel}</span>
        <svg class="done-double" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-label={message.is_read ? '읽음' : '전송됨'}>
          <path d="M1 8.5l2.8 2.8L8 5" stroke={message.is_read ? 'var(--cs-purple)' : 'var(--cs-text-light,#aaa)'} stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
          <path d="M5 8.5l2.8 2.8L13 5" stroke={message.is_read ? 'var(--cs-purple)' : 'var(--cs-text-light,#aaa)'} stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        {#if isOwn && ondelete}
          <button class="del-btn" onclick={handleDelete} aria-label={isGroup ? '이미지 묶음 삭제' : '메시지 삭제'}>✕</button>
        {/if}
        {#if isAdmin}
          <button
            class="bookmark-btn"
            class:bookmarked={bookmarkedNow}
            onclick={handleBookmark}
            aria-label={bookmarkedNow ? '북마크 해제' : '북마크 추가'}
            aria-pressed={bookmarkedNow}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill={bookmarkedNow ? 'var(--cs-purple)' : 'none'} stroke={bookmarkedNow ? 'var(--cs-purple)' : 'var(--cs-text-light,#aaa)'} stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>
            </svg>
          </button>
        {/if}
        {#if canAdminDelete}
          <button
            type="button"
            class="act-btn act-del msg-del-btn"
            class:act-del--confirming={adminDeleteArmed}
            disabled={adminDeleteBusy}
            onclick={() => (isGroup ? onadmindeletegroup?.(groupImages.map((g) => g.id)) : onadmindelete?.(message.id))}
            aria-label="대화 삭제"
            title={adminDeleteArmed ? '한 번 더 누르면 삭제됩니다' : '대화 삭제'}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M2 3h8M4.5 3V2a.5.5 0 0 1 .5-.5h2a.5.5 0 0 1 .5.5v1M3 3l.5 7a1 1 0 0 0 1 .9h3a1 1 0 0 0 1-.9L9 3" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </button>
        {/if}
      </div>
    </div>
  </div>

  <!-- 파일뷰어 오버레이 -->
  {#if viewerOpen && !isGroup}
    <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
    <div
      class="viewer-backdrop"
      onclick={closeViewer}
      onkeydown={handleViewerKeydown}
      role="dialog"
      aria-modal="true"
      aria-label="파일 보기"
      tabindex="-1"
    >
      <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
      <div class="viewer-box" onclick={(e) => e.stopPropagation()}>
        <div class="viewer-header">
          <span class="viewer-title">{attachment.name}</span>
          <div class="viewer-actions">
            {#if !isOwn}
              <!-- 관리자: 다운로드 -->
              <a
                href={signedUrl || attachment.url}
                download={attachment.name}
                class="viewer-btn viewer-btn--dl"
                aria-label="다운로드"
              >↓ 다운로드</a>
            {/if}
            <button class="viewer-btn viewer-btn--close" onclick={closeViewer} aria-label="닫기">✕</button>
          </div>
        </div>

        {#if attachment.isImg}
          <div class="viewer-img-wrap">
            <img src={signedUrl || attachment.url} alt={attachment.name} class="viewer-img" />
          </div>
        {:else}
          <div class="viewer-file-wrap">
            <div class="viewer-file-icon">{fileExt(attachment.name)}</div>
            <p class="viewer-file-name">{attachment.name}</p>
            <a href={signedUrl || attachment.url} target="_blank" rel="noopener noreferrer" class="viewer-open-btn">
              새 탭에서 열기
            </a>
          </div>
        {/if}
      </div>
    </div>
  {/if}

{:else}
  <!-- 일반 텍스트·액션카드 버블 -->
  <div class="bubble-row" class:bubble-row--own={isOwn}>
    <div class="bubble" class:bubble--own={isOwn} class:bubble--other={!isOwn}>
      {#if isActionCard && message.action_payload}
        <ActionCard payload={message.action_payload} {onaction} messageId={message.id} {isAdmin} {oncouponapprove} {onctamodal} script={message.content} />
      {/if}
      {#if isCrazychatBadge}
        <img class="cc-badge" src="/crazychat-badge.svg" alt="크레이지챗이 보낸 답변" width="24" height="24" />
      {/if}
      {#if isAutoBadge}
        <span class="auto-badge" aria-label="자동답변">자동답변</span>
      {/if}
      {#if message.content && !(isActionCard && message.action_payload)}
        <p class="bubble-text"><LinkifiedText text={message.content} /></p>
      {/if}
      <div class="bubble-status">
        {#if canSms}
          {#if smsSent}
            <span class="sms-sent">문자 발송됨</span>
          {:else}
            <button type="button" class="sms-btn" class:sms-btn--armed={smsArmed} disabled={smsBusy} onclick={() => onsms?.(message.id)}>
              {smsBusy ? '발송 중...' : smsArmed && smsPhoneInput === null ? '한 번 더 누르면 발송' : '문자 보내기'}
            </button>
            {#if smsPhoneInput !== null}
              <div class="sms-phone-row" use:closeOnOutsidePress in:slide={{ axis: 'x', duration: prefersReducedMotion.current ? 0 : 220 }}>
                <input
                  class="sms-phone-input"
                  type="tel"
                  inputmode="tel"
                  maxlength="20"
                  aria-label="받는 휴대폰 번호"
                  placeholder="휴대폰 번호"
                  value={smsPhoneInput}
                  oninput={(e) => onsmsphone?.(e.currentTarget.value)}
                  onkeydown={(e) => {
                    if (e.isComposing) return
                    if (e.key === 'Enter') { e.preventDefault(); onsmssubmit?.(message.id) }
                    else if (e.key === 'Escape') onsmscancel?.()
                  }}
                />
                <button type="button" class="sms-btn sms-btn--send" disabled={smsBusy || !smsPhoneInput.trim()} onclick={() => onsmssubmit?.(message.id)}>보내기</button>
              </div>
            {/if}
          {/if}
        {/if}
        {#if message.send_failed}
          <span class="send-failed-text">전송되지 않았어요</span>
          <button type="button" class="resend-btn" onclick={() => onresend?.(message.id)}>다시 보내기</button>
        {:else}
        <span class="bubble-time">{timeLabel}</span>
        <svg class="done-double" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-label={message.is_read ? '읽음' : '전송됨'}>
          <path d="M1 8.5l2.8 2.8L8 5" stroke={message.is_read ? 'var(--cs-purple)' : 'var(--cs-text-light,#aaa)'} stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
          <path d="M5 8.5l2.8 2.8L13 5" stroke={message.is_read ? 'var(--cs-purple)' : 'var(--cs-text-light,#aaa)'} stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        {/if}
        {#if isAdmin}
          <button
            class="bookmark-btn"
            class:bookmarked
            onclick={handleBookmark}
            aria-label={bookmarked ? '북마크 해제' : '북마크 추가'}
            aria-pressed={bookmarked}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill={bookmarked ? 'var(--cs-purple)' : 'none'} stroke={bookmarked ? 'var(--cs-purple)' : 'var(--cs-text-light,#aaa)'} stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>
            </svg>
          </button>
        {/if}
        {#if canAdminDelete}
          <button
            type="button"
            class="act-btn act-del msg-del-btn"
            class:act-del--confirming={adminDeleteArmed}
            disabled={adminDeleteBusy}
            onclick={() => onadmindelete?.(message.id)}
            aria-label="대화 삭제"
            title={adminDeleteArmed ? '한 번 더 누르면 삭제됩니다' : '대화 삭제'}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M2 3h8M4.5 3V2a.5.5 0 0 1 .5-.5h2a.5.5 0 0 1 .5.5v1M3 3l.5 7a1 1 0 0 0 1 .9h3a1 1 0 0 0 1-.9L9 3" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </button>
        {/if}
      </div>
    </div>
  </div>
{/if}

<style>
  /* ── 공통 버블 행 ── */
  .bubble-row {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    padding-right: 50px;
    width: 100%;
    flex-shrink: 0;
  }
  .bubble-row--own {
    align-items: flex-end;
    padding-right: 0;
    padding-left: 50px;
  }

  /* ── 버블 본체 ── */
  .bubble {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 15px 20px;
    border-radius: var(--radius-md);
    max-width: 100%;
  }
  /* 상대방(좌측 정렬) 말풍선 — Figma 시안(node 3372:7501, 2026-10-09 Stephen 지시)의 생각풍선형 꼬리를 좌우 반전해 하단 우측에 둔다
     (대화 중심을 향하는 기존 배치 유지: 상대방=우하단, 내 말풍선=좌하단 — 후속 지시 "방향을 좌우로 바꿀 것"). 우하단 모서리를 반지름 11.5px 원으로 도려내고
     그 안에 큰 원(r 6.5)·바깥에 작은 원(r 3). 시안 좌표(좌우 반전): 본체 우하단 기준 도려낸 원 중심 (오른쪽에서 1.5px, 하단에서 3.5px),
     큰 원은 같은 중심, 작은 원 중심은 본체 오른쪽 -8px·아래 +4px. 색은 기존 버블 배경(--cs-lilac) 그대로(시안의 흰색은 시안 배경용).
     배경 그라데이션으로 도려내므로 실제 투명 — 어떤 배경 위에서도 매끄럽다(관리자/고객 화면 공용 컴포넌트) */
  .bubble--other {
    border-radius: var(--radius-md) var(--radius-md) 0 var(--radius-md);
    background:
      radial-gradient(circle at calc(100% - 1.5px) calc(100% - 3.5px), transparent 11.4px, var(--cs-lilac) 11.5px);
  }
  .bubble--other::before {
    content: '';
    position: absolute;
    right: -5px;
    bottom: -3px;
    width: 13px;
    height: 13px;
    border-radius: 50%;
    background: var(--cs-lilac);
  }
  .bubble--other::after {
    content: '';
    position: absolute;
    right: -11px;
    bottom: -7px;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--cs-lilac);
  }
  /* 내(우측 정렬) 말풍선 — 같은 Figma 시안(node 3372:7501) 도형을 시안 원래 방향(꼬리 좌하단)으로 적용(2026-10-09 Stephen 지시, 상대방 말풍선과 좌우 대칭).
     좌하단 모서리를 반지름 11.5px 원으로 도려내고(중심: 왼쪽에서 1.5px·하단에서 3.5px) 큰 원(r 6.5)·작은 원(r 3, 본체 왼쪽 -8px·아래 +4px). 색은 기존 --cs-surface-gray 유지 */
  .bubble--own {
    gap: 20px;
    border-radius: var(--radius-md) var(--radius-md) var(--radius-md) 0;
    background:
      radial-gradient(circle at 1.5px calc(100% - 3.5px), transparent 11.4px, var(--cs-surface-gray) 11.5px);
  }
  .bubble--own::before {
    content: '';
    position: absolute;
    left: -5px;
    bottom: -3px;
    width: 13px;
    height: 13px;
    border-radius: 50%;
    background: var(--cs-surface-gray);
  }
  .bubble--own::after {
    content: '';
    position: absolute;
    left: -11px;
    bottom: -7px;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--cs-surface-gray);
  }

  /* 첨부 버블: padding 줄임 */
  .bubble--attach { padding: 10px; gap: 6px; }

  /* ── 이미지 썸네일 ── */
  .thumb-btn {
    background: none;
    border: none;
    padding: 0;
    cursor: pointer;
    border-radius: var(--radius-sm);
    overflow: hidden;
    display: block;
    max-width: 200px;
  }
  .thumb-img {
    width: 100%;
    max-width: 200px;
    max-height: 160px;
    object-fit: cover;
    display: block;
    border-radius: var(--radius-sm);
    transition: opacity 0.15s;
  }
  .thumb-btn:hover .thumb-img { opacity: 0.85; }
  .thumb-placeholder {
    width: 200px;
    height: 120px;
    background: var(--cs-lilac);
    border-radius: var(--radius-sm);
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .thumb-loading { font-size: 24px; }

  /* ── 파일 아이콘 버튼 ── */
  .file-btn {
    background: rgba(59,47,138,0.08);
    border: none;
    border-radius: var(--radius-sm);
    padding: 12px 16px;
    cursor: pointer;
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 44px;
    transition: background 0.15s;
  }
  .file-btn:hover { background: rgba(59,47,138,0.15); }
  .file-icon {
    width: 36px;
    height: 36px;
    background: var(--cs-purple);
    border-radius: var(--radius-sm);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .file-ext {
    font: 700 9px/1 'Noto Sans KR', sans-serif;
    color: var(--cs-white);
    letter-spacing: 0;
  }
  .file-name {
    font: 700 12px/1.4 'Noto Sans KR', sans-serif;
    color: var(--cs-dark);
    word-break: break-all;
    text-align: left;
  }

  /* ── 버블 상태 행 ── */
  .bubble-status {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
    width: 100%;
  }
  /* 문자 보내기 — cms-uiux.md §0-10-C 초소형 라운드 버튼형 */
  .sms-btn {
    margin-right: auto;
    flex-shrink: 0;
    padding: 5px 10px;
    border: none;
    border-radius: var(--radius-full);
    background: var(--cs-purple-op10);
    color: var(--cs-text-mid);
    font-size: 11px;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    transition: background 0.15s, color 0.15s;
  }
  @media (hover: hover) {
    .sms-btn:hover:not(:disabled) { background: var(--cs-text-mid); color: var(--cs-white); }
  }
  .sms-btn:active:not(:disabled), .sms-btn--armed { background: var(--cs-text-mid); color: var(--cs-white); }
  .sms-btn:disabled { cursor: default; opacity: 0.6; }
  /* 비회원 받는 번호 칸 — '문자 보내기' 버튼을 덮는 레이어. 버튼 자리에서 오른쪽으로 펼치고 사라질 때는 즉시. 바깥을 누르거나 Esc 로 닫는다 */
  .sms-phone-row {
    position: absolute;
    top: 50%;
    left: 0;
    transform: translateY(-50%);
    z-index: 5;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px;
    border-radius: var(--radius-md);
    background: var(--cs-white);
    box-shadow: 0 4px 16px rgba(16, 11, 50, 0.16);
    white-space: nowrap;
  }
  .sms-phone-input {
    width: 120px;
    flex-shrink: 0;
    padding: 6px 10px;
    border: none;
    border-radius: var(--radius-sm);
    background: var(--cs-surface-gray);
    color: var(--cs-text);
    font: var(--text-pc-script-12);
  }
  .sms-phone-input:focus { outline: 2px solid var(--cs-focus-ring); outline-offset: -2px; }
  /* 터치 기기(현장앱): 입력 글자가 16px 미만이면 iOS가 화면을 확대한다 */
  @media (pointer: coarse) {
    .sms-phone-input { width: 150px; font-size: 16px; }
  }
  .sms-sent {
    margin-right: auto;
    font: 600 11px/16px 'Noto Sans KR', sans-serif;
    color: var(--cs-text-mid);
    white-space: nowrap;
  }
  .bubble-time {
    font: 400 12px/16px 'Noto Sans KR', sans-serif;
    color: var(--cs-text-mid, #777777);
    white-space: nowrap;
  }
  .done-double {
    flex-shrink: 0;
  }
  /* 전송 실패 표시 — 오류 문구 대신 말풍선 안에서 조용히 안내(아웃라인·그림자 없음, 호버는 배경색만) */
  .send-failed-text {
    font: 400 12px/16px 'Noto Sans KR', sans-serif;
    color: var(--cs-red-badge, #FF3535);
    white-space: nowrap;
  }
  .resend-btn {
    min-height: 44px;
    padding: 0 8px;
    margin: -14px -4px -14px 0;
    border: none;
    border-radius: var(--radius-md, 15px);
    background: transparent;
    color: var(--cs-purple, #3B2F8A);
    font: 700 12px/16px 'Noto Sans KR', sans-serif;
    cursor: pointer;
    white-space: nowrap;
  }
  .resend-btn:hover { background: rgba(59, 47, 138, 0.08); }
  .del-btn {
    background: none;
    border: none;
    color: var(--cs-text-light, #aaaaaa);
    font-size: 11px;
    cursor: pointer;
    padding: 2px 4px;
    min-height: 20px;
    min-width: 20px;
    border-radius: var(--radius-sm);
    line-height: 1;
    transition: color 0.15s;
  }
  .del-btn:hover { color: var(--cs-red-badge, #FF3535); }

  /* GSD-12: 북마크 버튼 */
  .bookmark-btn {
    background: none;
    border: none;
    cursor: pointer;
    padding: 2px;
    min-height: 20px;
    min-width: 20px;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: var(--radius-sm);
    transition: opacity 0.15s;
    flex-shrink: 0;
  }
  .bookmark-btn:hover { opacity: 0.7; }
  .bookmark-btn.bookmarked svg { transition: fill 0.15s; }


  /* 관리자 발송 취소 — 표준 삭제 아이콘(act-del): 투명 배경, 호버·무장 시 연한 레드 면 + 레드 아이콘(배경색만 변경) */
  .act-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    cursor: pointer;
    transition: background 0.1s, color 0.1s;
    color: var(--cs-text-light);
    flex-shrink: 0;
  }
  .act-btn:disabled { opacity: 0.4; cursor: not-allowed; }
  .msg-del-btn { width: 20px; height: 20px; padding: 0; }
  .act-del:hover:not(:disabled) { background: rgba(255, 53, 53, 0.08); color: var(--cs-red-badge); }
  .act-del--confirming { background: rgba(255, 53, 53, 0.08); color: var(--cs-red-badge); }

  /* ── 자동답변 배지 ── */
  .auto-badge {
    display: inline-block;
    height: 18px;
    padding: 0 7px;
    background: var(--cs-purple-op10);
    border-radius: var(--radius-full, 99px);
    font: 700 10px/18px 'Noto Sans KR', sans-serif;
    color: var(--cs-purple);
    letter-spacing: 0.2px;
    white-space: nowrap;
    align-self: flex-start;
  }

  /* ── 크레이지챗 배지(로고) ── */
  .cc-badge {
    display: block;
    width: 24px;
    height: 24px;
    align-self: flex-start;
    flex-shrink: 0;
  }

  /* ── 텍스트 버블 ── */
  .bubble-text {
    font: 700 14px/1.5 'Noto Sans KR', sans-serif;
    color: var(--cs-dark);
    letter-spacing: -0.5px;
    margin: 0;
    word-break: break-word;
    white-space: pre-wrap;
  }

  /* ── 시스템 메시지 ── */
  .system-msg {
    display: flex;
    justify-content: center;
    width: 100%;
    padding: 4px 16px;
  }
  .system-msg span {
    font: 400 12px/1.5 'Noto Sans KR', sans-serif;
    color: var(--cs-text-mid, #777777);
    background: rgba(193,187,236,0.4);
    padding: 4px 12px;
    border-radius: var(--radius-full, 9999px);
  }

  /* ── 파일뷰어 오버레이 ── */
  .viewer-backdrop {
    position: fixed;
    inset: 0;
    z-index: 300;
    background: rgba(16,11,50,0.85);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
  }

  .viewer-box {
    background: var(--cs-white);
    border-radius: var(--radius-xl);
    overflow: hidden;
    max-width: 90vw;
    max-height: 90vh;
    width: 100%;
    display: flex;
    flex-direction: column;
  }

  .viewer-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 16px 20px;
    border-bottom: 1px solid var(--cs-lilac);
    gap: 12px;
    flex-shrink: 0;
  }
  .viewer-title {
    font: 700 14px/1.4 'Noto Sans KR', sans-serif;
    color: var(--cs-dark);
    word-break: break-all;
    flex: 1;
  }
  .viewer-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }
  .viewer-btn {
    height: 36px;
    padding: 0 14px;
    border-radius: var(--radius-sm);
    font: 700 12px/1 'Noto Sans KR', sans-serif;
    cursor: pointer;
    border: none;
    min-width: 44px;
    min-height: 44px;
    display: flex;
    align-items: center;
    justify-content: center;
    text-decoration: none;
  }
  .viewer-btn--dl {
    background: var(--cs-purple);
    color: var(--cs-white);
    transition: background 0.15s;
  }
  .viewer-btn--dl:hover { background: var(--cs-purple-hover); }
  .viewer-btn--close {
    background: var(--cs-lilac);
    color: var(--cs-text-mid);
    transition: background 0.15s;
  }
  .viewer-btn--close:hover { background: var(--cs-points); }

  /* 이미지 뷰어 */
  .viewer-img-wrap {
    overflow: auto;
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
    background: #f0f0f0;
  }
  .viewer-img {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
    border-radius: var(--radius-sm);
  }

  /* 파일 뷰어 */
  .viewer-file-wrap {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 16px;
    padding: 40px 20px;
  }
  .viewer-file-icon {
    width: 80px;
    height: 80px;
    background: var(--cs-purple);
    border-radius: var(--radius-md);
    display: flex;
    align-items: center;
    justify-content: center;
    font: 700 16px/1 'Noto Sans KR', sans-serif;
    color: var(--cs-white);
  }
  .viewer-file-name {
    font: 700 14px/1.5 'Noto Sans KR', sans-serif;
    color: var(--cs-dark);
    text-align: center;
    word-break: break-all;
    margin: 0;
  }
  .viewer-open-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 44px;
    padding: 0 24px;
    background: var(--cs-purple);
    color: var(--cs-white);
    border-radius: var(--radius-xl);
    font: 700 14px/1 'Noto Sans KR', sans-serif;
    text-decoration: none;
    transition: background 0.15s;
  }
  .viewer-open-btn:hover { background: var(--cs-purple-hover); }
</style>
