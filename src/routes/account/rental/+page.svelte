<script lang="ts">
  import { onMount } from 'svelte'
  import SubGnb from '$lib/components/common/SubGnb.svelte'
  import RentalJourneyStepper from '$lib/components/common/RentalJourneyStepper.svelte'
  import { returnDayState } from '$lib/utils/returnNoticeTime'
  import ChatIcon from '$lib/components/common/ChatIcon.svelte'
  import CardPaymentButtons from '$lib/components/account/CardPaymentButtons.svelte'
  import FloatingButton from '$lib/components/chat/FloatingButton.svelte'
  import ReturnSubmitModal from '$lib/components/account/ReturnSubmitModal.svelte'
  import { openChatWithContext } from '$lib/stores/chat.svelte'
  import { authState } from '$lib/stores/auth'
  import { afterNavigate, goto, invalidateAll, replaceState } from '$app/navigation'
  import { csToast } from '$lib/utils/toast'
  import type { PageData } from './$types'
  import type { MyRental } from './+page.server'

  interface Props { data: PageData }
  let { data }: Props = $props()

  // 공통 플로팅 채팅 모달(FloatingButton)이 이 화면(/account)에는 전역 레이아웃에서
  // 마운트되지 않으므로 이 페이지에서 직접 마운트 — 루트 +layout.svelte와 동일한 파생 패턴
  let chatUserId = $derived($authState.user?.id ?? 'test-user')
  let chatUserName = $derived(
    ($authState.user?.user_metadata?.full_name as string | undefined) ??
    $authState.user?.email?.split('@')[0] ??
    '테스트유저'
  )
  let chatUserHandle = $derived(
    ($authState.user?.user_metadata?.username as string | undefined) ??
    $authState.user?.email?.split('@')[0] ??
    'test'
  )

  // 내정보 "최근 예약" 카드에서 넘어온 경우(?focus=예약ID) 해당 대여카드로 바로 이동한다(2026-10-30, Stephen 지시).
  // 같은 주문 묶음 카드에 속한 예약이면 그 묶음 카드로 간다. 일치하는 카드가 없으면(목록 50건 밖 등) 맨 위에 그대로 둔다.
  // 진입 시 "지금 진행 중인" 대여카드 1장이 살짝 통통 튄다(2026-10-30, Stephen 지시): ?focus 로 넘어온 카드가 우선, 없으면 목록(최신순) 맨 앞의 진행 중 카드.
  // 진행 중 = 예약신청·계약완료·반출중·대여중·반납중(종료·취소 제외), 취소중 카드는 제외. 마운트 후에 정해서 서버 렌더와 어긋나지 않게 한다.
  const IN_PROGRESS = new Set(['hold', 'confirmed', 'shipped', 'in_use', 'return_requested'])
  let bounceId = $state<string | null>(null)
  // 예약정보 수정 진입 실패로 돌아온 경우(?editError=) — 안내 토스트 1회 후 주소에서 파라미터 제거.
  // onMount 에서 replaceState 를 부르면 주소창 입력·새로고침(전체 로드)에서 라우터가 아직 준비되지 않아 오류가 나고 토스트·주소 정리가 멈췄다(Stage 점검 2026-11-12) —
  // 라우터 준비 뒤 항상 호출되는 afterNavigate 에서 처리한다(첫 진입·앱 안 이동 모두).
  let editErrorShown = false
  afterNavigate(() => {
    if (editErrorShown || !data.editErrorMessage) return
    editErrorShown = true
    csToast.warning(data.editErrorMessage)
    const clean = new URL(window.location.href)
    clean.searchParams.delete('editError')
    replaceState(clean, {})
  })
  onMount(() => {
    const focus = new URLSearchParams(window.location.search).get('focus')
    const target = focus ? data.rentals.find(r => String(r.id) === focus || (r.items ?? []).some(i => String(i.id) === focus)) : undefined
    if (target) requestAnimationFrame(() => document.getElementById(`rental-card-${target.id}`)?.scrollIntoView({ block: 'start' }))
    const bounce = target ?? data.rentals.find(r => IN_PROGRESS.has(r.status) && !r.cancelling)
    if (bounce && IN_PROGRESS.has(bounce.status)) bounceId = String(bounce.id)
  })

  function openReservationChat(rentalId: string): void {
    openChatWithContext({ context_type: 'reservation', context_reservation_id: Number(rentalId) })
  }

  // 서명 완료된 전자계약서를 새 창(탭)으로 열람 — ActionCard.svelte의 팝업차단 우회
  // 패턴(사용자 클릭 이벤트 핸들러 내부에서 동기적으로 window.open 호출)과 동일
  // 반납정보 등록은 모바일 전용 화면 — PC(≥768px)에서는 모바일 해상도(390px) 모달로, 모바일에서는 화면 이동으로 연다
  let returnModalSrc = $state<string | null>(null)
  function openReturnSubmit(rentalId: string): void {
    const path = `/account/rental/${rentalId}/return-submit`
    if (window.matchMedia('(min-width: 768px)').matches) returnModalSrc = path
    else goto(path)
  }
  async function closeReturnSubmit(): Promise<void> {
    returnModalSrc = null
    await invalidateAll() // 제출했다면 카드 버튼이 '등록 완료'로 바뀌게 목록을 다시 읽는다
  }
  async function gotoFromReturnSubmit(href: string): Promise<void> {
    returnModalSrc = null
    await goto(href)
  }

  function openContractViewer(rentalId: string): void {
    window.open(`/account/rental/${rentalId}/contract`, '_blank', 'noopener,noreferrer')
  }

  // 서명 대기 중인 전자계약서 — 채팅 액션카드와 동일한 토큰 기반 서명화면(/contract/[token])을
  // 새 창으로 연다(같은 팝업차단 우회 패턴)
  function openContractSigning(token: string): void {
    window.open(`/contract/${token}`, '_blank', 'noopener,noreferrer')
  }

  const STATUS_LABEL: Record<string, string> = {
    hold:             '신청대기',
    confirmed:        '계약완료',
    shipped:          '출고중',
    in_use:           '대여중',
    return_requested: '반납중',
    returned:         '반납완료',
    completed:        '완료',
    damage_claimed:   '파손신고',
    cancelled:        '취소중',  // 고객 취소 후 관리자 확인 전(취소확인되면 /account/cancel로 이동)
  }

  const STATUS_STYLE: Record<string, { bg: string; color: string }> = {
    hold:             { bg: 'rgba(102,102,102,0.10)', color: '#666' },
    confirmed:        { bg: 'rgba(16,185,129,0.12)',  color: '#047857' },
    shipped:          { bg: 'rgba(14,165,233,0.12)',  color: '#0369A1' },
    in_use:           { bg: 'rgba(59,47,138,0.12)',   color: '#3B2F8A' },
    return_requested: { bg: 'rgba(255,69,0,0.12)',    color: '#FF4500' },
    returned:         { bg: 'rgba(102,102,102,0.10)', color: '#666' },
    completed:        { bg: 'rgba(102,102,102,0.10)', color: '#666' },
    damage_claimed:   { bg: 'rgba(255,53,53,0.10)',   color: '#CF0000' },
    cancelled:        { bg: 'rgba(255,53,53,0.10)',   color: '#CF0000' },
  }

  function formatDate(dt: string | null): string {
    if (!dt) return '-'
    return dt.slice(0, 10)
  }

  // 예약신청 취소 모달
  // modalType A: 취소 가능 → 확인 모달
  // modalType B: 취소 불가 → 채팅 문의 안내
  let cancelPendingId  = $state<string | null>(null)
  let cancelModalType  = $state<'A' | 'B' | 'R' | 'I' | null>(null)
  let cancelLoading    = $state(false)
  let cancelErrorMsg   = $state<string | null>(null)

  function openCancelModal(rental: MyRental): void {
    cancelPendingId  = rental.id
    cancelErrorMsg   = null
    cancelModalType  = rental.canCancel ? 'A' : 'B'
  }

  function dismissCancel(): void {
    if (cancelLoading) return
    cancelPendingId  = null
    cancelModalType  = null
    cancelErrorMsg   = null
  }

  // 마감 후 취소 요청(②구간) — 고객 채팅 세션에 '취소 요청' 카드를 남겨 관리자가 수동 처리한다
  function openCancelRequestModal(rental: MyRental): void {
    cancelPendingId  = rental.id
    cancelErrorMsg   = null
    cancelModalType  = 'R'
  }

  async function confirmCancelRequest(): Promise<void> {
    if (!cancelPendingId) return
    const targetId = cancelPendingId
    cancelLoading  = true
    cancelErrorMsg = null
    try {
      const res = await fetch('/api/checkout/cancel-request', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ reservationId: Number(targetId) }),
      })
      const json = await res.json() as { ok: boolean; error?: string; code?: string }
      if (!res.ok || !json.ok) {
        if (json.code === 'use_cancel') {
          // 그 사이 즉시 취소 구간으로 바뀐 경우(예: 관리자 조치) — 목록을 새로고침해 버튼을 바로잡는다
          cancelPendingId = null
          cancelModalType = null
          await invalidateAll()
          return
        }
        cancelModalType = 'B'
        cancelErrorMsg  = json.error ?? '취소 요청이 불가합니다.'
        return
      }
      cancelPendingId = null
      cancelModalType = null
      await invalidateAll()
      // 방금 남긴 취소 요청 카드를 바로 확인할 수 있도록 이 예약의 채팅을 연다
      openReservationChat(targetId)
    } catch {
      cancelModalType = 'B'
      cancelErrorMsg  = '일시적인 오류가 발생했습니다. 채팅으로 문의해주세요.'
    } finally {
      cancelLoading = false
    }
  }

  // 배송형 배송 당일 09시 이후·방문 출고중 취소문의 — 고객 채팅 세션에 '취소 문의' 카드를 남겨 담당자에게 전달한다(2026-10-26)
  let inquiryIsVisit = $state(false)
  function openCancelInquiryModal(rental: MyRental): void {
    cancelPendingId  = rental.id
    cancelErrorMsg   = null
    cancelModalType  = 'I'
    inquiryIsVisit = rental.pickup_method === 'visit'
  }

  async function confirmCancelInquiry(): Promise<void> {
    if (!cancelPendingId) return
    const targetId = cancelPendingId
    cancelLoading  = true
    cancelErrorMsg = null
    try {
      const res = await fetch('/api/checkout/cancel-inquiry', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ reservationId: Number(targetId) }),
      })
      const json = await res.json() as { ok: boolean; error?: string; code?: string }
      if (!res.ok || !json.ok) {
        if (json.code === 'use_cancel') {
          // 그 사이 [취소신청] 구간으로 바뀐 경우 — 목록을 새로고침해 버튼을 바로잡는다
          cancelPendingId = null
          cancelModalType = null
          await invalidateAll()
          return
        }
        cancelModalType = 'B'
        cancelErrorMsg  = json.error ?? '취소문의가 불가합니다.'
        return
      }
      cancelPendingId = null
      cancelModalType = null
      await invalidateAll()
      // 방금 남긴 취소 문의 카드를 바로 확인할 수 있도록 이 예약의 채팅을 연다
      openReservationChat(targetId)
    } catch {
      cancelModalType = 'B'
      cancelErrorMsg  = '일시적인 오류가 발생했습니다. 채팅으로 문의해주세요.'
    } finally {
      cancelLoading = false
    }
  }

  async function confirmCancel(): Promise<void> {
    if (!cancelPendingId) return
    const targetIdForRequest = cancelPendingId
    cancelLoading  = true
    cancelErrorMsg = null
    try {
      const res = await fetch('/api/checkout/cancel-reservation', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ reservationId: Number(cancelPendingId) }),
      })
      const json = await res.json() as { ok: boolean; error?: string; requested?: boolean }
      if (!res.ok || !json.ok) {
        // 서버 재검증 결과 취소 불가 → Modal B로 전환
        cancelModalType = 'B'
        cancelErrorMsg  = json.error ?? '예약신청취소가 불가합니다.'
        return
      }
      cancelPendingId = null
      cancelModalType = null
      await invalidateAll()
      // 서명+결제 후 취소는 즉시 환불이 아닌 "취소 요청" 접수 — 방금 남긴 요청 카드를 바로 볼 수 있게 채팅을 연다
      if (json.requested) openReservationChat(targetIdForRequest)
    } catch {
      cancelModalType = 'B'
      cancelErrorMsg  = '일시적인 오류가 발생했습니다. 채팅으로 문의해주세요.'
    } finally {
      cancelLoading = false
    }
  }

  function goToCancelChat(): void {
    if (cancelPendingId) openReservationChat(cancelPendingId)
    dismissCancel()
  }
</script>

<svelte:head>
  <title>대여 내역 — CRAZYSHOT</title>
</svelte:head>

<div class="page-wrap">

  <!-- PC·모바일 공통 단일 SubGnb(front-uiux §13). 이 화면은 GNB가 없어(layout 제외) noGnbOffset.
       채팅 카드에서 새 탭으로 열리면 이전 기록이 없고 /account와 서로 되돌아가는 순환이 생기므로
       뒤로가기는 history.back이 아니라 기록을 교체(replace)하며 /account로 이동한다. -->
  <SubGnb title="대여" noGnbOffset backHref="/account" backReplace />

  <div class="content">

    {#if data.rentals.length === 0}
      <div class="empty-state">
        <p class="empty-msg">대여 내역이 없습니다.</p>
        <p class="empty-sub">아직 진행 중인 대여가 없어요.</p>
      </div>
    {:else}
      <div class="list-header">
        <p class="list-title">전체 대여 목록</p>
        <span class="list-count">{data.rentals.length}건</span>
      </div>
      <div class="list-wrap">
        {#each data.rentals as rental (rental.id)}
          {@const st = STATUS_STYLE[rental.status] ?? STATUS_STYLE['hold']}
          <div class="rental-card" id="rental-card-{rental.id}" class:rental-card--cancelling={rental.cancelling} class:rental-card--bounce={bounceId === String(rental.id)}>
            <div class="card-head">
              <div class="card-head-left">
                <span class="code">{rental.reservation_code}</span>
                <CardPaymentButtons reservationId={rental.id} payment={rental.payment} mode="rental" cancelling={rental.cancelling} />
              </div>
              <div class="card-head-right">
                <span class="status-chip" style="background:{st.bg};color:{st.color}">
                  {STATUS_LABEL[rental.status] ?? rental.status}
                </span>
                <button
                  type="button"
                  class="chat-btn"
                  onclick={() => openReservationChat(rental.id)}
                  aria-label="이 대여 건으로 채팅 문의하기"
                  title="채팅 문의"
                >
                  <ChatIcon size={28} />
                </button>
              </div>
            </div>

            {#each rental.items as item (item.id)}
              {#if item.name}
                <div class="product-row">
                  <span class="product-name">{item.name}</span>
                  {#if item.category}
                    <span class="product-cat">{item.category}</span>
                  {/if}
                </div>
              {/if}
            {/each}

            <div class="card-dates">
              <span class="date-label">대여기간</span>
              <span class="date-value">{formatDate(rental.start_date)} ~ {formatDate(rental.end_date)}</span>
            </div>

            <div class="stepper-wrap">
              <RentalJourneyStepper plain slim fluid status={rental.status} returnDay={returnDayState(rental.status, rental.end_date, rental.return_method, rental.return_time, undefined, data.returnNoticeBefore)} details={rental.journeyDetails} dheroStage={rental.dheroStage} >
                {#if rental.lockerInfo}
                  <div class="locker-info">
                    <p class="locker-info-lead">무인보관함 정보</p>
                    <p>무인함 번호: <span class="locker-info-value">{rental.lockerInfo.number}</span></p>
                    <p>비밀번호: <span class="locker-info-value">{rental.lockerInfo.password}</span></p>
                  </div>
                {/if}
              </RentalJourneyStepper>
            </div>

            {#if rental.cancelling}

              <!-- 고객이 취소했고 관리자 취소확인 전 — 카드 전체 비활성(흐림), 버튼은 "취소중" 표시 -->

              <div class="card-actions">

                <button type="button" class="card-actions-btn danger" disabled>취소중</button>

              </div>

            {:else if rental.returnSubmittable}
              <div class="card-actions">
                <button
                  type="button"
                  class="card-actions-btn primary"
                  disabled={rental.returnSubmitted || !rental.returnOpen}
                  onclick={() => openReturnSubmit(rental.returnTargetId)}
                >
                  {rental.returnSubmitted ? '반납정보 등록 완료' : '반납정보 등록하기'}
                </button>
              </div>
            {:else if rental.status === 'hold' || rental.status === 'confirmed' || rental.status === 'shipped'}
              <div class="card-actions">
                {#if rental.status === 'hold'}
                  <button
                    type="button"
                    class="card-actions-btn primary"
                    onclick={() => goto(`/account/rental/${rental.id}`)}
                  >
                    예약신청 확인
                  </button>
                {/if}
                {#if rental.canCancel}
                  <button
                    type="button"
                    class="card-actions-btn danger"
                    onclick={() => openCancelModal(rental)}
                  >
                    {rental.status === 'hold' ? '예약신청 취소' : '취소신청'}
                  </button>
                {:else if rental.cancelKind === 'inquiry'}
                  <!-- 배송 당일 09시 이후(배송형): [취소문의] → 담당자에게 문의 카드 전달 -->
                  <button
                    type="button"
                    class="card-actions-btn danger"
                    onclick={() => openCancelInquiryModal(rental)}
                  >
                    취소문의
                  </button>
                {:else if rental.status === 'confirmed' && rental.cancelKind === 'after_deadline'}
                  <!-- 마감 후 ~ 대여 시작 전: [취소 요청] → 관리자 승인 후 취소·취소 수수료 적용 -->
                  {#if rental.cancelRequested}
                    <button type="button" class="card-actions-btn primary" disabled>취소 요청 접수됨</button>
                  {:else}
                    <button
                      type="button"
                      class="card-actions-btn danger"
                      onclick={() => openCancelRequestModal(rental)}
                    >
                      취소 요청
                    </button>
                  {/if}
                {:else}
                  <!-- 대여 시작 후 등: 취소 버튼 없이 문의하기만 노출 -->
                  <button
                    type="button"
                    class="card-actions-btn primary"
                    title="대여가 시작된 예약은 바로 취소할 수 없습니다. 채팅으로 문의해주세요."
                    onclick={() => openReservationChat(rental.id)}
                  >
                    문의하기
                  </button>
                {/if}
              </div>
            {/if}

            {#if rental.cancelling}
{:else if rental.has_signed_contract}
              <button
                type="button"
                class="contract-btn"
                onclick={() => openContractViewer(rental.id)}
              >
                전자계약 확인
              </button>
            {:else if rental.pending_contract_token}
              <button
                type="button"
                class="contract-btn"
                onclick={() => openContractSigning(rental.pending_contract_token ?? '')}
              >
                전자계약 서명하기
              </button>
            {/if}
          </div>
        {/each}
      </div>
    {/if}

  </div>

  <!-- 이 화면(/account)은 루트 레이아웃에서 FloatingBar가 제외되어 있어, 카드별 채팅
       버튼이 여는 공통 플로팅 채팅 모달(바텀시트)을 이 페이지에서 직접 마운트한다. -->
  <FloatingButton userId={chatUserId} userName={chatUserName} userHandle={chatUserHandle} hideFab />

  {#if returnModalSrc}
    <ReturnSubmitModal src={returnModalSrc} onclose={closeReturnSubmit} ongoto={gotoFromReturnSubmit} />
  {/if}

  {#if cancelModalType}
    <!-- position:fixed 모달 — FloatingButton의 transform 서브트리 밖 형제로 배치돼 뷰포트 기준으로 정확히 렌더링됨 (ui-mobile.md §transform+fixed 충돌 규칙) -->
    <button type="button" class="cancel-modal-backdrop" onclick={dismissCancel} aria-label="닫기"></button>

    {#if cancelModalType === 'A'}
      <!-- Modal A: 취소 가능 — 확인 모달 -->
      <div class="cancel-modal" role="alertdialog" aria-modal="true" aria-label="예약신청취소 확인">
        <div class="cancel-modal-top">
          <div class="cancel-modal-icon" aria-hidden="true">⚠️</div>
          <p class="cancel-modal-title">예약신청을 취소하시겠어요?</p>
          <p class="cancel-modal-sub">취소하면 되돌릴 수 없어요.<br>결제한 경우 관리자 확인 후 전액 환불됩니다.</p>
        </div>
        <div class="cancel-modal-bottom">
          {#if cancelErrorMsg}
            <p class="cancel-modal-error">{cancelErrorMsg}</p>
          {/if}
          <div class="cancel-modal-actions">
            <button
              type="button"
              class="cancel-modal-btn outline"
              onclick={dismissCancel}
              disabled={cancelLoading}
            >
              아니요
            </button>
            <button
              type="button"
              class="cancel-modal-btn red"
              onclick={confirmCancel}
              disabled={cancelLoading}
            >
              {cancelLoading ? '처리 중...' : '네, 취소할게요'}
            </button>
          </div>
        </div>
      </div>
    {:else if cancelModalType === 'R'}
      <!-- Modal R: 마감 후 취소 요청 확인 -->
      <div class="cancel-modal" role="alertdialog" aria-modal="true" aria-label="예약 취소 요청 확인">
        <div class="cancel-modal-top">
          <div class="cancel-modal-icon" aria-hidden="true">⚠️</div>
          <p class="cancel-modal-title">취소를 요청하시겠어요?</p>
          <p class="cancel-modal-sub">수령 신청 마감이 지나 바로 취소할 수 없어요.<br>관리자 승인 후 취소되며 취소 수수료가 적용됩니다.</p>
        </div>
        <div class="cancel-modal-bottom">
          {#if cancelErrorMsg}
            <p class="cancel-modal-error">{cancelErrorMsg}</p>
          {/if}
          <div class="cancel-modal-actions">
            <button type="button" class="cancel-modal-btn outline" onclick={dismissCancel} disabled={cancelLoading}>아니요</button>
            <button type="button" class="cancel-modal-btn red" onclick={confirmCancelRequest} disabled={cancelLoading}>
              {cancelLoading ? '처리 중...' : '네, 요청할게요'}
            </button>
          </div>
        </div>
      </div>
    {:else if cancelModalType === 'I'}
      <!-- Modal R: 마감 후 취소 요청 확인 -->
      <div class="cancel-modal" role="alertdialog" aria-modal="true" aria-label="예약 취소 문의 확인">
        <div class="cancel-modal-top">
          <div class="cancel-modal-icon" aria-hidden="true">⚠️</div>
          <p class="cancel-modal-title">취소를 문의하시겠어요?</p>
          <p class="cancel-modal-sub">{inquiryIsVisit ? '지금은' : '배송 당일 오전 9시가 지나'} 바로 취소할 수 없어요.<br>담당자에게 취소 문의가 전달되고, 채팅으로 안내드려요.</p>
        </div>
        <div class="cancel-modal-bottom">
          {#if cancelErrorMsg}
            <p class="cancel-modal-error">{cancelErrorMsg}</p>
          {/if}
          <div class="cancel-modal-actions">
            <button type="button" class="cancel-modal-btn outline" onclick={dismissCancel} disabled={cancelLoading}>아니요</button>
            <button type="button" class="cancel-modal-btn red" onclick={confirmCancelInquiry} disabled={cancelLoading}>
              {cancelLoading ? '처리 중...' : '네, 문의할게요'}
            </button>
          </div>
        </div>
      </div>
    {:else}
      <!-- Modal B: 취소 불가 — 채팅 문의 안내 -->
      <div class="cancel-modal" role="alertdialog" aria-modal="true" aria-label="예약신청취소 불가 안내">
        <div class="cancel-modal-closerow">
          <button type="button" class="cancel-modal-close" onclick={dismissCancel} aria-label="닫기">✕</button>
        </div>
        <div class="cancel-modal-top cancel-modal-top--info">
          <p class="cancel-modal-title">예약신청 취소가 어렵습니다</p>
          <p class="cancel-modal-sub">
            {cancelErrorMsg ?? '수령 신청 마감이 지났거나 대여가 시작된 예약은 바로 취소할 수 없습니다.'}
            <br>채팅으로 문의해주세요.
          </p>
        </div>
        <div class="cancel-modal-bottom cancel-modal-bottom--info">
          <button type="button" class="cancel-modal-chatbtn" onclick={goToCancelChat}>채팅 문의하기</button>
        </div>
      </div>
    {/if}
  {/if}
</div>

<style>
  .page-wrap {
    min-height: 100dvh; /* 100vh 툴바 재계산 잔떨림 방지 — 되돌리지 말 것(front-uiux §19) */
    background: var(--cs-lilac);
    display: flex;
    flex-direction: column;
  }

  .content {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 12px;
    /* 모바일: top 여백 50% 축소(70px → 35px) */
    padding: 35px 20px 100px;
    max-width: 600px;
    margin: 0 auto;
    width: 100%;
    box-sizing: border-box;
  }

  /* 빈 상태 */
  .empty-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 60px 20px;
    background: var(--cs-white);
    border-radius: var(--radius-2xl);
  }
  .empty-msg {
    font-family: 'Noto Sans KR', sans-serif;
    font-size: 16px;
    font-weight: 700;
    color: var(--cs-text);
    margin: 0;
  }
  .empty-sub {
    font-family: 'Noto Sans KR', sans-serif;
    font-size: 13px;
    color: var(--cs-text-mid);
    margin: 0;
  }

  /* 목록 타이틀 + 수량 — 모바일 전용(뒤로가기 바로 아래).
     좌측 타이틀 / 우측 수량 배치로 복원(중앙정렬 시도는 되돌림) +
     카드 목록과의 간격: 25px(2026-09-17 확정) */
  .list-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    margin-bottom: 25px;
  }
  .list-title {
    font: var(--text-m-body-16B);
    color: var(--cs-text);
    margin: 0;
  }
  .list-count {
    font-family: var(--font-kr);
    font-size: 16px;
    font-weight: 500;
    color: var(--cs-text-mid);
  }

  /* 카드 — 모바일: 카드 간 여백 30px(2026-09-17, sp3-qa-agent GATE E M-2: 주석 수치가
     실제 적용값과 달랐던 것을 정정 — 27px→40.5px는 스테일 서술, 실제 확정값은 30px) */
  .list-wrap { display: flex; flex-direction: column; gap: 30px; }

  .rental-card {
    scroll-margin-top: 80px;  /* 고정 헤더(SubGnb)에 가려지지 않게 — ?focus 로 이동 시 */
    background: var(--cs-white);
    border-radius: var(--radius-2xl);   /* PC: 50px */
    padding: 20px 20px 30px;  /* 하단 20px → 30px(+50%, 2026-10-30 Stephen 지시) */
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  /* front-uiux.md §4 카드 반경 대/중 2단 체계 — 대(large) Mobile 30px(하드코딩, 전용 변수 없음) */
  @media (max-width: 640px) {
    .rental-card { border-radius: 30px; }
  }

  .card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .code {
    font-family: 'Noto Sans KR', sans-serif;
    font-size: 15px;
    font-weight: 700;
    color: var(--cs-text-light);  /* 예약코드 옅은 그레이(grey-30, 2026-10-30 Stephen 지시 — 처음 grey-70 에서 한 단계 옅게) */
    letter-spacing: -0.3px;
  }
  .status-chip {
    display: inline-flex;
    align-items: center;
    padding: 3px 12px;
    border-radius: var(--radius-xl);
    font-family: 'Noto Sans KR', sans-serif;
    font-size: 12px;
    font-weight: 700;
    white-space: nowrap;
  }

  .card-head-left {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px 10px;
    min-width: 0;
  }

  .card-head-right {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  /* 대여 건별 채팅 문의 버튼 — 공통 플로팅 채팅 아이콘(ChatIcon) 재사용, 44×44 터치 타겟 */
  .chat-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    height: 44px;
    flex-shrink: 0;
    background: none;
    border: none;
    padding: 0;
    cursor: pointer;
    transition: transform 0.15s;
  }
  .chat-btn:hover  { transform: scale(1.07); }
  .chat-btn:active { transform: scale(0.95); }

  .product-row {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .product-name {
    font-family: 'Noto Sans KR', sans-serif;
    font-size: 15px;
    font-weight: 700;
    color: var(--cs-text);
    line-height: 1.4;
  }
  .product-cat {
    font-family: 'Noto Sans KR', sans-serif;
    font-size: 12px;
    color: var(--cs-text-mid);
  }

  .card-dates {
    display: flex;
    align-items: center;
    justify-content: center;  /* 수평 중앙 정렬(2026-10-30 Stephen 지시) */
    gap: 8px;
    margin-top: 6px;  /* 상품명 ↔ 대여기간 간격 12px → 18px(+50%, 2026-10-30 Stephen 지시) */
    /* 매우 옅은 그레이 면(--cs-bg-row-hover #fafafa, 2026-10-30 Stephen 지시) — 안쪽 여백·반경은 스텝퍼 설명 말풍선(.step-info)과 같은 12px 14px / 15px */
    padding: 12px 14px;
    background: var(--cs-bg-row-hover);
    border-radius: var(--radius-md);
  }
  .date-label {
    font-family: 'Noto Sans KR', sans-serif;
    font-size: 12px;
    font-weight: 700;
    line-height: 1;  /* 라벨·날짜 두 요소의 글자 중심선을 맞추기 위해 줄 높이를 글자 크기로 통일(2026-10-30 Stephen 지시) */
    color: var(--cs-text-mid);
  }
  .date-value {
    font-family: var(--font-en-d-din);  /* 숫자 폰트(D-DIN Exp, 2026-10-30 Stephen 지시) — 대여/반납 날짜 숫자와 동일 토큰 */
    font-size: 14px;  /* 13px → 14px(+1pt, 2026-10-30 Stephen 지시) */
    line-height: 1;
    color: var(--cs-text);
  }

  .stepper-wrap { margin-top: 12px; }  /* 대여기간 ↔ 배지 줄 간격 16px → 24px(+50%, 2026-10-30 Stephen 지시): 카드 gap 12px + 12px */

  /* 전자계약 확인 버튼 — 보조 액션(외곽선 스타일), 서명 완료된 예약에만 노출 */
  .contract-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 44px;
    min-height: 44px;
    border-radius: var(--radius-xl);
    background: var(--cs-white);
    border: 1.5px solid var(--cs-purple);
    color: var(--cs-purple);
    font-family: 'Noto Sans KR', sans-serif;
    font-size: 14px;
    font-weight: 700;
    cursor: pointer;
    transition: background 0.15s;
  }
  .contract-btn:hover  { background: var(--cs-lilac); }
  .contract-btn:active { background: var(--cs-purple-pale); }

  /* 예약신청 확인/취소 버튼 (hold 상태 전용) */
  .card-actions {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  /* 무인보관함 정보 — 스텝퍼 박스(.stepper-wrap) 안, 단계 말풍선(.step-info, RentalJourneyStepper.svelte)과 같은 스타일을 그대로 차용(2026-11-13 Stephen 지시):
     흰 면·반경 15px·패딩 12px 14px·13px/1.5·--cs-text-mid·같은 미세 그림자, 꼬리(::before)만 제외. 컴포넌트 스코프 CSS 라 값만 복사 */
  .locker-info {
    padding: 12px 14px;
    border-radius: 15px;
    background: var(--cs-white);
    font-family: var(--font-kr);
    font-size: 13px;
    line-height: 1.5;
    color: var(--cs-text-mid);
    word-break: keep-all;
    filter: drop-shadow(0 1px 4px rgba(16, 11, 50, 0.08));
  }
  .locker-info p { margin: 0; }
  .locker-info p + p { margin-top: 2px; }
  .locker-info-lead { font-weight: 700; color: var(--cs-text); }
  /* 값 — 운송장 번호(.tracking-copy)와 같은 숫자 폰트·14px·700·퍼플(버튼 아님) */
  .locker-info-value {
    font-family: var(--font-en-d-din);
    font-size: 14px;
    font-weight: 700;
    color: var(--cs-purple);
  }
  .stepper-wrap + .card-actions { margin-top: 15px; }  /* 스텝퍼(말풍선) ↔ 버튼 간격 12px → 18px → 27px(각 +50%, 2026-10-30 Stephen 지시) */
  .card-actions-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 44px;
    min-height: 44px;
    border-radius: var(--radius-xl);
    font-family: 'Noto Sans KR', sans-serif;
    font-size: 14px;
    font-weight: 700;
    cursor: pointer;
    transition: background 0.15s, border-color 0.15s;
    border: 1.5px solid transparent;
  }
  .card-actions-btn.primary {
    background: var(--cs-purple);
    border-color: var(--cs-purple);
    color: #fff;
  }
  .card-actions-btn.primary:hover  { background: #2d2470; border-color: #2d2470; }
  .card-actions-btn.primary:active { background: #1f1a55; border-color: #1f1a55; }
  /* 취소 계열 버튼 — 면 채움(USER CTA 레드 규격, front-uiux §5): 평소 red-badge · 호버·눌림 red(더 짙게), 글자 흰색(2026-10-30 Stephen 지시) */
  .card-actions-btn.danger {
    background: var(--cs-red-badge);
    border-color: var(--cs-red-badge);
    color: var(--cs-white);
  }
  .card-actions-btn.danger:hover  { background: var(--cs-red); border-color: var(--cs-red); }
  .card-actions-btn.danger:active { background: var(--cs-red); border-color: var(--cs-red); }
  /* 진입 시 진행 중 카드 좌우 기울임(2026-10-30, Stephen 지시 — 좌우 기울임 빠른 모션 + 잔향): 첫 기울임은 빠르게(약 0.06초에 최대 2.5° — 처음 5°에서 50% 축소, 2026-10-30),
     이후 진폭이 직전의 약 75%씩 줄어드는 작은 떨림이 길게 이어지며 가라앉는다(감쇠 진동, 1회) */
  .rental-card--bounce { animation: card-tilt 0.85s ease-out 0.2s 1 backwards; transform-origin: 50% 50%; } /* backwards: 끝난 뒤 transform 을 남기지 않는다(fixed 자손 containing block 방지) */
  @keyframes card-tilt {
    0%, 100% { transform: rotate(0deg); }
    7%       { transform: rotate(-2.5deg); }
    19%      { transform: rotate(2.1deg); }
    31%      { transform: rotate(-1.6deg); }
    43%      { transform: rotate(1.2deg); }
    55%      { transform: rotate(-0.85deg); }
    67%      { transform: rotate(0.55deg); }
    79%      { transform: rotate(-0.3deg); }
    90%      { transform: rotate(0.15deg); }
  }
  @media (prefers-reduced-motion: reduce) {
    .rental-card--bounce { animation: none; }
  }
  .rental-card--cancelling {
    opacity: 0.6;            /* 취소중 카드 — 40% 흐리게(비활성) */
    pointer-events: none;
  }
  .rental-card--cancelling .card-actions-btn:disabled { opacity: 1; }  /* 카드 자체가 흐려지므로 버튼은 이중 감쇠 방지 */
  .card-actions-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
    background: var(--cs-white);
    border-color: #ddd;
    color: #999;
  }
  .card-actions-btn.danger:disabled:hover,
  .card-actions-btn.danger:disabled:active { background: var(--cs-white); }

  /* 예약신청취소 모달 (Figma 기준: --cs-purple-dark top + --cs-dark bottom + --radius-2xl) */
  .cancel-modal-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.55);
    z-index: 300;
    border: none;
    padding: 0;
    cursor: default;
  }
  .cancel-modal {
    position: fixed;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    width: clamp(340px, calc(100% - 40px), 605px);
    /* Figma "popup-modal_basic"(node 594:3103) 기준 — 바깥 셸에 10px 패딩을 둬 하단 섹션이
       그 안에서 별도로 라운드 처리되며 살짝 인셋된 "프레임" 형태로 보이도록 함 */
    background: var(--cs-purple-dark, #1d183e);
    padding: 10px;
    border-radius: var(--radius-2xl);
    overflow: hidden;
    z-index: 301;
    display: flex;
    flex-direction: column;
  }
  .cancel-modal-closerow {
    display: flex;
    justify-content: flex-end;
    padding: 2px 10px 0;
  }
  .cancel-modal-top {
    background: var(--cs-purple-dark, #1d183e);
    padding: 32px 28px 28px;
    border-radius: 40px 40px 0 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
  }
  .cancel-modal-icon {
    font-size: 36px;
    line-height: 1;
  }
  .cancel-modal-title {
    font: var(--text-m-title-21);
    color: #fff;
    margin: 0;
    text-align: center;
    word-break: keep-all;
  }
  .cancel-modal-sub {
    font-family: 'Noto Sans KR', sans-serif;
    font-size: 14px;
    color: rgba(255, 255, 255, 0.72);
    margin: 0;
    text-align: center;
    line-height: 1.6;
    word-break: keep-all;
  }
  .cancel-modal-bottom {
    background: var(--cs-dark, #100B32);
    padding: 20px 28px 28px;
    border-radius: 0 0 40px 40px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .cancel-modal-error {
    font-family: 'Noto Sans KR', sans-serif;
    font-size: 13px;
    color: var(--cs-red-badge, #FF3535);
    text-align: center;
    margin: 0;
  }
  .cancel-modal-actions {
    display: flex;
    gap: 10px;
  }
  .cancel-modal-btn {
    flex: 1;
    height: 50px;
    min-height: 44px;
    border-radius: var(--radius-xl);
    font-family: 'Noto Sans KR', sans-serif;
    font-size: 15px;
    font-weight: 700;
    cursor: pointer;
    border: none;
    transition: opacity 0.15s, background 0.15s;
  }
  .cancel-modal-btn:disabled { opacity: 0.5; cursor: not-allowed; }
  .cancel-modal-btn.outline {
    background: rgba(255, 255, 255, 0.10);
    color: rgba(255, 255, 255, 0.80);
    border: 1.5px solid rgba(255, 255, 255, 0.20);
  }
  .cancel-modal-btn.outline:hover:not(:disabled) { background: rgba(255, 255, 255, 0.16); }
  .cancel-modal-btn.red {
    background: var(--cs-red-badge, #FF3535);
    color: #fff;
  }
  .cancel-modal-btn.red:hover:not(:disabled) { background: var(--cs-red, #CF0000); }
  /* Figma "popup-modal_basic"(node 594:3103) 기준 — X는 안내문 섹션 위 별도 행에 배치되는
     44px 터치타겟의 투명 아이콘버튼(원형 hover bg 없음). absolute 오버랩 대신 실제 레이아웃
     흐름에 놓아 라운드 코너 클리핑·겹침 문제 없이 배치 */
  .cancel-modal-close {
    width: 44px;
    height: 44px;
    min-width: 44px;
    min-height: 44px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    border: none;
    color: rgba(255, 255, 255, 0.72);
    font-size: 16px;
    line-height: 1;
    cursor: pointer;
    transition: color 0.15s;
  }
  .cancel-modal-close:hover { color: #fff; }
  /* Figma 기준 안내문/하단 섹션 상하 여백(40px/20px, 40px/15px) */
  /* 모바일 실사용 너비(약 340px 하한)에 맞춘 비율 축소 — PC(605px 기준 40px)와 동일 비율(약 6.6%)로 환산 */
  .cancel-modal-top--info { padding: 20px 24px; }
  .cancel-modal-bottom--info { padding: 15px 24px; }
  .cancel-modal-chatbtn {
    align-self: center;
    padding: 4px;
    border: none;
    background: none;
    color: rgba(255, 255, 255, 0.80);
    font: var(--text-m-body-16B);
    cursor: pointer;
    transition: color 0.15s;
  }
  .cancel-modal-chatbtn:hover { color: #fff; }

  @media (min-width: 768px) {
    .content {
      /* PC SubGnb(sticky)가 상단을 차지하므로 상단 여백은 카드 간격 수준으로만 둔다 */
      padding: 20px 40px 60px;
      max-width: 720px;
    }
    /* 이번 요청은 모바일 반응형 한정 — PC는 기존 그대로 유지 */
    .list-header {
      display: none;
    }
    .list-wrap {
      gap: 27px;
    }
  }
</style>
