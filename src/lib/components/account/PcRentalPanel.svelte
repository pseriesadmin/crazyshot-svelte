<script lang="ts">
  import RentalJourneyStepper from '$lib/components/common/RentalJourneyStepper.svelte'
  import ChatIcon from '$lib/components/common/ChatIcon.svelte'
  import CardPaymentButtons from '$lib/components/account/CardPaymentButtons.svelte'
  import { openChatWithContext } from '$lib/stores/chat.svelte'
  import { goto, invalidateAll } from '$app/navigation'
  import { returnDayState } from '$lib/utils/returnNoticeTime'
  import type { ReturnNoticeBeforeTimer } from '$lib/utils/returnNoticeBeforeTimer'
  import type { DheroStageInfo } from '$lib/utils/dheroJourneyStage'

  interface RentalItem {
    id: string
    status: string
    pickup_method?: string | null
    reservation_code: string
    start_date: string | null
    end_date: string | null
    return_method?: string | null
    return_time?: string | null
    created_at: string
    product_name?: string | null
    product_category?: string | null
    // 같은 주문의 상품 목록(서버에서 묶음) — 카드 1장에 모두 표시
    items?: Array<{ id: string; name: string | null; category: string | null }>
    // 카드 영수증·취소내역 버튼 정보(서버가 결제 행이 있는 카드에만 채움)
    payment?: { receiptUrl: string | null; cancelled: boolean; partial: boolean; cancelDetail: boolean } | null
    // 단계 배지를 눌렀을 때 배지 아래에 보여줄 설명(서버가 상태 안내문 + 실제 정보로 만듦)
    journeyDetails?: Record<string, string[] | undefined>
    has_signed_contract?: boolean
    pending_contract_token?: string | null
    canCancel?: boolean
    cancelKind?: 'free' | 'after_deadline' | 'inquiry' | 'after_start' | 'unavailable'
    cancelRequested?: boolean
    cancelling?: boolean
    tracking_number?: string | null
    /** 두발히어로 배송 5단계 진행 정보 — RentalJourneyStepper dheroStage prop에 전달 */
    dheroStage?: DheroStageInfo | null
  }

  interface Props {
    rentals: RentalItem[]
    returnNoticeBefore?: ReturnNoticeBeforeTimer
    onback: () => void
  }

  let { rentals, onback, returnNoticeBefore }: Props = $props()

  // 대여 건별 채팅 문의 — 공통 플로팅 채팅 모달을 여는 트리거(모달 자체는 상위 /account
  // 페이지가 FloatingButton hideFab으로 마운트해둠, account/rental/+page.svelte와 동일 패턴)
  function openReservationChat(rentalId: string): void {
    openChatWithContext({ context_type: 'reservation', context_reservation_id: Number(rentalId) })
  }

  // 서명 완료된 전자계약서를 새 창(탭)으로 열람 — account/rental/+page.svelte와 동일 패턴
  function openContractViewer(rentalId: string): void {
    window.open(`/account/rental/${rentalId}/contract`, '_blank', 'noopener,noreferrer')
  }

  // 서명 대기 중인 전자계약서 — 토큰 기반 서명화면(/contract/[token])을 새 창으로 연다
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
    cancelled:        '취소중',  // 고객 취소 후 관리자 확인 전(취소확인되면 취소 목록으로 이동)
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

  function openCancelModal(rental: RentalItem): void {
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
  function openCancelRequestModal(rental: RentalItem): void {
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
  function openCancelInquiryModal(rental: RentalItem): void {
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

<div class="panel">
  <div class="panel-head">
    <span class="panel-title">대여</span>
  </div>

  {#if rentals.length === 0}
    <div class="empty-state">
      <p class="empty-msg">대여 내역이 없습니다.</p>
      <p class="empty-sub">아직 진행 중인 대여가 없어요.</p>
    </div>
  {:else}
    <div class="list-wrap">
      {#each rentals as rental (rental.id)}
        {@const st = STATUS_STYLE[rental.status] ?? STATUS_STYLE['hold']}
        <div class="rental-card" class:rental-card--cancelling={rental.cancelling}>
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

          {#each rental.items ?? [{ id: rental.id, name: rental.product_name ?? null, category: rental.product_category ?? null }] as item (item.id)}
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
            <RentalJourneyStepper slim fluid status={rental.status} returnDay={returnDayState(rental.status, rental.end_date, rental.return_method, rental.return_time, undefined, returnNoticeBefore)} details={rental.journeyDetails} dheroStage={rental.dheroStage} />
          </div>

          {#if rental.cancelling}

            <!-- 고객이 취소했고 관리자 취소확인 전 — 카드 전체 비활성(흐림), 버튼은 "취소중" 표시 -->

            <div class="card-actions">

              <button type="button" class="card-actions-btn danger" disabled>취소중</button>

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

  {#if cancelModalType}
    <button type="button" class="cancel-modal-backdrop" onclick={dismissCancel} aria-label="닫기"></button>

    {#if cancelModalType === 'A'}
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
            <button type="button" class="cancel-modal-btn outline" onclick={dismissCancel} disabled={cancelLoading}>
              아니요
            </button>
            <button type="button" class="cancel-modal-btn red" onclick={confirmCancel} disabled={cancelLoading}>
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
  .panel { display: flex; flex-direction: column; gap: 16px; }

  /* 좌우 끝 들여쓰기 느낌(2026-09-17, 약간의 여백 추가) */
  .panel-head {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 4px;
    padding: 0 6px;
  }
  .panel-title {
    font-family: 'Noto Sans KR', sans-serif;
    font-size: 18px;
    font-weight: 700;
    color: var(--cs-text);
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

  /* 카드 — 카드 간 여백 100% 추가(2026-09-17, 기존 12px → 24px) */
  .list-wrap { display: flex; flex-direction: column; gap: 24px; }

  .rental-card {
    background: var(--cs-white);
    /* front-uiux.md §4 카드 반경 대/중 2단 체계 — 730px 폭 좁은 패널 안 리스트 카드라
       "중(medium)" 등급(PC 30px)으로 축소, "대(large)"(50px)는 최상위 컨테이너 전용 */
    border-radius: var(--radius-xl);
    padding: 20px 24px;
    display: flex;
    flex-direction: column;
    gap: 12px;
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
    color: var(--cs-text);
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

  /* 대여 건별 채팅 문의 버튼 — account/rental/+page.svelte(모바일)와 동일 스펙 */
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
    gap: 8px;
  }
  .date-label {
    font-family: 'Noto Sans KR', sans-serif;
    font-size: 12px;
    font-weight: 700;
    color: var(--cs-text-mid);
  }
  .date-value {
    font-family: 'Noto Sans KR', sans-serif;
    font-size: 13px;
    color: var(--cs-text);
  }
  .stepper-wrap { margin-top: 4px; }

  /* 예약신청 확인/취소 버튼 (hold 상태 전용) — account/rental/+page.svelte(모바일)와 동일 스펙 */
  .card-actions {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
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
  .card-actions-btn.danger {
    background: var(--cs-white);
    border-color: var(--cs-red-badge, #FF3535);
    color: var(--cs-red-badge, #FF3535);
  }
  .card-actions-btn.danger:hover  { background: rgba(255,53,53,0.06); }
  .card-actions-btn.danger:active { background: rgba(255,53,53,0.12); }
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
  .cancel-modal-icon { font-size: 36px; line-height: 1; }
  .cancel-modal-title {
    font: var(--text-pc-menu-kr-20);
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
  .cancel-modal-actions { display: flex; gap: 10px; }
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
  .cancel-modal-top--info { padding: 20px 40px; }
  .cancel-modal-bottom--info { padding: 15px 40px; }
  .cancel-modal-chatbtn {
    align-self: center;
    padding: 4px;
    border: none;
    background: none;
    color: rgba(255, 255, 255, 0.80);
    font: var(--text-pc-title-16);
    cursor: pointer;
    transition: color 0.15s;
  }
  .cancel-modal-chatbtn:hover { color: #fff; }

  /* 전자계약 확인/서명하기 버튼 — account/rental/+page.svelte(모바일)와 동일 스펙 */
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
</style>
