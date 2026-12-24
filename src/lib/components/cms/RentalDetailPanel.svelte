<script lang="ts">
  import BundleComponentToggle from '$lib/components/products/BundleComponentToggle.svelte'
  import type { BundleComponentView } from '$lib/types/bundleComponent'
  import { untrack, tick } from 'svelte'
  import { enhance } from '$app/forms'
  import type { SubmitFunction } from '@sveltejs/kit'
  import { goto } from '$app/navigation'
  import { page } from '$app/state'
  import { csToast } from '$lib/utils/toast'
  import CustomerChatButton from '$lib/components/cms/CustomerChatButton.svelte'
  import RentalOrderItems from '$lib/components/cms/RentalOrderItems.svelte'
  import { RETURN_CHECKLIST_ITEMS } from '$lib/utils/returnNotice'
  import { sanitizeLockerInput, legsFromSelection, selectionFromLegs } from '$lib/utils/lockerFields'
  import RentalContractViewer from '$lib/components/cms/RentalContractViewer.svelte'
  import CustomerDocRows from '$lib/components/cms/CustomerDocRows.svelte'
  import LateFeeSection from '$lib/components/cms/LateFeeSection.svelte'
  import { isReturnDue } from '$lib/utils/returnDue'
  import RentalJourneyStepper from '$lib/components/common/RentalJourneyStepper.svelte'
  import QrScannerOverlay from '$lib/components/common/QrScannerOverlay.svelte'
  import MediaViewer from '$lib/components/common/MediaViewer.svelte'
  import ImageGroupCard, { type ImageGroupItem } from '$lib/components/common/ImageGroupCard.svelte'
  import CheckIcon from '$lib/components/common/CheckIcon.svelte'
  import { supabase } from '$lib/services/supabase'
  import {
    INSPECTION_ISSUE_TYPES,
    BILLING_ISSUE_KEY,
    CLAIM_KINDS,
    CLAIM_AMOUNT_MAX,
    claimKindLabel,
    INSPECTION_STATUS_LABEL,
    INSPECTION_ISSUE_TITLE_MAX,
    INSPECTION_NOTE_MAX,
    INSPECTION_MEDIA_MAX,
    priorKindLabel,
    issueTypeLabel,
    normalizeInspectionStatus,
  } from '$lib/utils/inspection'
  import type { MediaViewerItem } from '$lib/types/media-viewer'
  import { nextStatus, nextLabel, needsReleasePhoto, releaseConfirmMessage } from '$lib/utils/rentalTransition'
  import { revertTarget, revertLabel } from '$lib/utils/rentalRevert'
  import { summarizeOrderTransition } from '$lib/utils/orderStatusTransition'
  import { extractProductId, isProductMatch } from '$lib/utils/qrProductId'
  import { hasSettingsAccess, hasCmsStaffAccess } from '$lib/utils/cmsPermissions'

  // 메뉴 권한 게이트(403)가 내려준 안내문은 그대로 보여주고, 그 외 실패는 일반 문구 유지
  function actionErrorMessage(result: { type: string; status?: number; data?: Record<string, unknown> }): string {
    const msg = result.type === 'failure' && result.status === 403 ? result.data?.error : null
    return typeof msg === 'string' && msg ? msg : '처리 중 오류가 발생했습니다.'
  }
  import { DHERO_STATUS_LABEL, isDheroCanceled } from '$lib/utils/dheroLabels'
  import { dheroJourneyStage } from '$lib/utils/dheroJourneyStage'
  import ReservationProductFinderModal from '$lib/components/cms/ReservationProductFinderModal.svelte'
  import type { FinderSelectedProduct } from '$lib/components/cms/ReservationProductFinderModal.svelte'
  import ReleaseConfirmModal from '$lib/components/cms/ReleaseConfirmModal.svelte'
  import CancelReasonModal from '$lib/components/cms/CancelReasonModal.svelte'
  import SuggestPicker from '$lib/components/common/SuggestPicker.svelte'
  import { CANCEL_REASON_OPTIONS, CANCEL_REASON_NOTE_MAX } from '$lib/utils/cancelReason'
  import ChevronIcon from '$lib/components/common/ChevronIcon.svelte'
  import { renderQrToCanvas, downloadQrWithLabel } from '$lib/utils/qrIssue'
  import { pickLowestUnit } from '$lib/utils/availableUnitOrder'
  import { isAdminCancelLocked, isAdminChangeLocked } from '$lib/utils/canCancelReservation'
  import { RESERVATION_COMPOSITION_EDIT_ENABLED } from '$lib/utils/reservationCompositionPolicy'

  interface RentalListRow {
    /** 반납 진행 단계(반납 안내 발송·등록) — /cms/rentals 로더가 부착 */
    return_stage?:     'notice_due' | 'notice_sent' | 'registered'
    /** 고객 취소 후 관리자 취소확인 대기 — /cms/rentals 로더가 부착(헤더 [예약취소]=취소확인) */
    cancel_pending?:   boolean
    /** CS 사전 이슈 접수 건(3단계) — /cms/rentals 로더가 부착 */
    prior_issue?:      boolean
    reservation_id:    number
    reservation_code:  string | null
    status:            string
    rental_start:      string
    rental_end:        string
    rental_days:       number | null
    /** "대여일수" 표시 라벨(예: "12시간"·"1일"·"1일 12시간") — 서버(attachRentalDaysLabel)가
        rental-fee-policy.md §3 12시간 블록 산식으로 계산. rental_days(GENERATED, 단순 캘린더
        일수차)는 방문 당일 12시간 이내 대여를 "0일"로 잘못 표시해 이 필드로 대체함(2026-09-07). */
    rental_days_label?: string
    pickup_method:     string | null
    return_method:     string | null
    pickup_time:       string | null
    return_time:       string | null
    user_id:           string
    customer_name:     string
    customer_email:    string
    customer_phone:    string
    membership_grade:  string
    credit_score:      number
    product_id:        string
    product_name:      string
    product_code:      string | null
    product_category:  string
    product_image_url: string | null
    order_id:          number | null
    order_key:         string | null
    order_amount:      number | null
    discount_amount:   number | null
    /** 쿠폰 할인액(Migration #471) — discount_amount(등급할인)와 별도, "주문 정보" 섹션 "쿠폰 할인" 행 전용 */
    coupon_discount_amount: number | null
    /** 할인 전 원가(Migration #472) — orders.total_amount. "정산내역" 섹션 "기본 대여요금" 전용 */
    total_amount:      number | null
    /** 결제 시 차감된 포인트(Migration #472) — orders.selected_points. "정산내역" 섹션 "포인트 사용" 전용 */
    selected_points:   number | null
    /** orders.delivery_fee(Migration #473) — final_amount 산식에 실제로 반영된 배송비(결제 전
        예약도 값이 채워짐). "정산내역" 섹션 "배송비" 전용 */
    order_delivery_fee: number | null
    tax_amount:        number | null
    payment_status:    string | null
    contract_id:       string | null
    contract_status:   string | null
    contract_pdf_url:  string | null
    auto_signed_at:    string | null
    customer_signed_at: string | null
    signing_sent_at:   string | null
    signing_token:     string | null
    created_at:        string
    payment_confirmed_at?: string | null
    total_count:       number
    // Migration 344: 두발히어로 배송 상태 (nullable)
    dhero_status?:         string | null
    dhero_status_code?:    number | null
    dhero_return_book_id?: string | null
    dhero_synced_at?:      string | null
    tracking_number?:      string | null
    /** 방문 지점명(Migration #480) — "수령방식"/"반납방식" 표시 시 "방식명 (지점명)"으로 조합 */
    pickup_point_name?:    string | null
    return_point_name?:    string | null
    /** Migration 618 — 이 행(대표 예약) 자신의 실제 상태. 묶음 목록의 status는 "주문 상태"(형제 중 가장 덜 진행된 단계) */
    own_status?:           string
    /** Migration 618 — 같은 주문에 묶인 예약(상품) 수 */
    order_item_count?:     number
    /** Migration 618 — 활성 형제의 진행 단계가 서로 다른가("일부 진행") */
    status_mixed?:         boolean
  }

  interface PaymentDetail {
    toss_order_id:          string | null
    payment_key:            string | null
    payment_method:         string | null
    total_amount:           number | null
    paid_amount:            number | null
    point_amount:           number | null
    coupon_discount:        number | null
    confirmed_at:           string | null
    pg_cancelled_at:        string | null   // PG 실제 취소 처리 시각 (Migration #493)
    cancelled_at:           string | null   // 환불(취소) 처리 시각 — cancel_reservation_payment RPC가 기록
    cancel_reason:          string | null   // 환불(취소) 사유
    toss_response:          Record<string, unknown> | null
    status:                 string | null   // 'done' | 'cancelled' | null
    refund_failed_at:       string | null   // RSV-B-C1: Toss취소 성공 후 RPC 실패 시 기록
    refund_failure_reason:  string | null
  }

  interface Props {
    row:          RentalListRow
    onclose:      () => void
    onrefresh:    () => void
    stepFilter?:  string[]
    /** 목록 칩이 '반납중'·'검수'일 때 true — 예약변경·예약취소 버튼 숨김(/cms/rentals가 지정) */
    hideChangeCancelButtons?: boolean
    isRentalView?: boolean   // true = /cms/rentals 컨텍스트 (예약 단계 UI 숨김)
    enableQrVerify?: boolean // true일 때만 "상품 정보"에 QR 확인 아이콘 노출 (모바일 대여목록 전용)
    cmsRole?:     string | null // 무인보관함 비밀번호 입력 UI manager 이상 게이팅용(2026-08-20)
    /** 모바일 대여현황용(2026-11-06) — cmsRole 을 넘기지 않고(매니저 전용 변경 기능은 계속 숨김) 이 역할이 매니저 이상이면
     *  '무인보관함 배정정보'를 PC 와 같은 모양의 보기 전용으로 보여 준다(입력·시범 발송·배정 확정 없음). */
    lockerViewRole?: string | null
    /** 모바일 대여현황용(2026-11-27) — cmsRole 을 넘기지 않아도(다른 매니저 전용 변경 기능은 계속 숨김) 이 역할이 CMS 직원(partner 이상)이면 '무인보관함 배정정보'를 PC 와 같이 입력·저장·시범 발송할 수 있다. 서버(locker-password API)가 같은 기준으로 한 번 더 막는다 */
    lockerEditRole?: string | null
    /** 모바일 대여현황용(2026-11-25) — cmsRole 을 넘기지 않아도(다른 매니저 전용 변경 기능은 계속 숨김) 이 역할이 매니저 이상이면 '검수' 탭의 CS 접수 수동 등록·검수 처리를 PC와 같이 보인다. 서버(API)가 같은 기준으로 한 번 더 막는다 */
    inspectionRole?: string | null
    /** 모바일 대여현황 전용(2026-11-06) — 숨길 탭 id 목록. 탭 버튼을 그리지 않고, 그 탭이 선택돼 있으면 대여정보 탭으로 돌려보낸다(접근 불가). */
    hiddenTabs?: ReadonlyArray<'rental' | 'customer' | 'payment' | 'contract' | 'inspection' | 'sms'>
    /** 모바일 대여현황 전용 — 탭 글자를 한 사이즈 크게(14px) + 볼드로 보여 준다 */
    largeTabs?: boolean
    /** 모바일 대여현황 전용 — 고객정보 탭의 '고객 상세 보기' 링크(PC 고객관리 화면으로 이동)를 숨긴다 */
    hideCustomerLink?: boolean
    /** 최초 마운트 시 활성화할 탭 — 미지정 시 기존과 동일하게 'rental'(대여정보).
        컴포넌트가 마운트된 이후 row가 갱신(onrefresh)돼도 재적용되지 않음(마운트 시 1회만) —
        관리자가 이미 다른 탭으로 전환한 상태를 되돌리지 않기 위함 */
    initialTab?:  'rental' | 'customer' | 'payment' | 'contract' | 'inspection' | 'sms'
    /** 예약 단계 상태 변경(승인·거부·취소) 완료 시 호출 — /cms/reservation에서 closePanel에 연결.
        /cms/rentals에서는 미사용(isRentalView=true일 때 undefined가 기본값). */
    onstatuschange?: () => void
    /** 이 예약이 취소(환불)로 확정된 직후 호출 — 대여현황이 '취소·환불' 목록으로 전환하는 용도(미지정 시 동작 없음) */
    oncancelled?: (reservationId: number) => void | Promise<void>
    /** 검수 승인/이슈 등록 직후 — 예약이 옮겨간 칩('completed' | 'inspection')으로 목록을 전환해 같은 패널을 다시 연다(/cms/rentals) */
    oninspectionchange?: (reservationId: number, to: 'inspection' | 'completed') => void | Promise<void>
    /** 출고검수 등록확인으로 출고 처리가 끝난 직후 — 예약이 옮겨간 칩(출고중/대여중)으로 목록을 전환해 같은 패널을 다시 연다(/cms/rentals). 미지정 시 새로고침만 */
    onreleased?: (reservationId: number) => void | Promise<void>
    /** 예약취소 실행 시작(true)·실패로 끝남(false) — 부모가 취소 중 패널을 닫지 않게 한다 */
    oncancelstate?: (pending: boolean) => void
    /** 예약승인으로 전자계약이 자동 발행·발송된 직후 호출 — 예약현황이 '계약대기' 칩 목록으로 전환해 같은 예약의 패널을 다시 연다(미지정 시 현재 목록 유지) */
    oncontractsent?: (reservationId: number) => void | Promise<void>
    /** rental.change_cancel 메뉴권한 허용 여부(per-account 오버레이 반영).
     *  미지정(undefined) = 기본 허용(true)으로 동작 — 기존 동작 무회귀 보장. */
    canChangeOrCancelReservation?: boolean
    /** 헤더 [반납 검수 승인] 숨김 — '검수' 칩 목록(이슈 검수중)에서는 [완료 처리(추가청구)]가 완료까지 처리하므로 승인 버튼을 두지 않는다(2026-11-12) */
    hideInspectionApprove?: boolean
    /** 헤더에 대여 고객 상담 채팅 바로가기를 보인다 — 홈 간트·대여 목록 상세(2026-12-10) */
    showChatButton?: boolean
    /** 모바일 대여현황 전용 — '대여정보' 왼쪽에 상품 대여 항목만 보여 주는 '주문정보' 탭을 둔다 */
    showOrderTab?: boolean
  }
  let { row, onclose, onrefresh, stepFilter, isRentalView = false, hideChangeCancelButtons = false, enableQrVerify = false, cmsRole = null, lockerViewRole = null, lockerEditRole = null, inspectionRole = null, hiddenTabs = [], largeTabs = false, hideCustomerLink = false, initialTab, onstatuschange, canChangeOrCancelReservation = true, hideInspectionApprove = false, oncancelled, oninspectionchange, onreleased, oncancelstate, oncontractsent, showChatButton = false, showOrderTab = false }: Props = $props()


  // RSV-B-B3: 이 derived는 "환불 처리" + "보관함 비밀번호" 두 기능 모두의 권한 게이트이므로
  // canManagePaymentAndLocker 대신 실제 역할을 반영한 이름으로 변경.
  let canManagePaymentAndLocker = $derived(hasSettingsAccess(cmsRole ?? ''))

  // 정책 결정 2026-11-11(Stephen): 파트너는 '결제정보'·'계약서' 탭에 접근할 수 없다(대여정보·고객정보·검수·알림발송은 가능).
  // cmsRole prop 이 없는 화면(상담 채팅·간트 등)도 CMS 레이아웃이 내려주는 역할로 판정한다 — 서버(API)도 같은 기준으로 막는다.
  const PARTNER_HIDDEN_TABS = ['payment', 'contract'] as const
  let panelRole = $derived(cmsRole ?? (page.data as { cmsRole?: string | null } | undefined)?.cmsRole ?? null)
  let effectiveHiddenTabs = $derived<readonly string[]>(panelRole === 'partner' ? [...hiddenTabs, ...PARTNER_HIDDEN_TABS] : hiddenTabs)

  // Stage 4 확장 기능 권한 게이트:
  // canEditProducts — hold 상태이고 결제 미완료(payment_confirmed_at IS NULL)인 경우만 상품 추가/삭제 허용
  // ⛔ 2026-10-06 정책: 예약 구성(상품·재고·옵션) 관리자 직접 편집은 막는다 — 고객이 확인한 금액·계약과 달라지기 때문
  //    (reservationCompositionPolicy.ts). 이 값이 false면 + 추가·+ 재고 추가·✕·옵션 수량/삭제 UI가 전부 숨겨진다.
  let canEditProducts = $derived(
    RESERVATION_COMPOSITION_EDIT_ENABLED && !isRentalView && row.status === 'hold' && !row.payment_confirmed_at
  )
  // canReassignProductCode — hold 또는 계약완료(confirmed) 상태일 때 상품코드 재배정 허용
  // (2026-09-08 확장: 운송장 등록 여부와 무관 — confirmed는 실물이 아직 반출 전이라 QR 불일치 위험 없음, Stephen 확정)
  // ⛔ 2026-09-08 후속 수정(RSV-REASSIGN-1): !isRentalView 게이트가 남아있어 이 확장이 실질적으로
  // 도달 불가능한 상태였다 — confirmed 상태 예약은 /cms/reservation 목록에서 애초에 제외되고
  // (RENTAL_VIEW_STATUSES), 유일하게 confirmed 예약을 열람·관리하는 화면인 /cms/rentals는
  // isRentalView=true로 고정돼 있어 canReassignProductCode가 항상 false였다. hold는 /cms/rentals
  // 목록에 노출되지 않으므로(RENTAL_STATUSES 필터) 이 조건 제거가 hold 쪽 동작에는 영향 없음.
  let canReassignProductCode = $derived(
    row.status === 'hold' || row.status === 'confirmed'
  )
  // 수령 또는 반납 방식이 방문(visit)·퀵서비스(quick)이면 시간대·예약 단계와 무관하게 항상 노출(사용하지 않아도 노출).
  // 취소·만료 예약은 비밀번호가 폐기되고 저장도 거부되므로(Migration #673) 입력·저장만 비활성화한다.
  const LOCKER_FIELD_METHODS = ['visit', 'quick']
  // 2026-11-27(Stephen 확대): 무인보관함 배정정보는 CMS 직원 전원(partner 이상)에게 열린다 — 편집 권한(cmsRole)이 있으면 입력·저장·시범 발송,
  // 모바일처럼 보기 전용 역할(lockerViewRole)만 있으면 보기만. 서버(locker-password API)도 같은 기준(hasCmsStaffAccess).
  let canManageLocker = $derived(hasCmsStaffAccess(cmsRole ?? '') || hasCmsStaffAccess(lockerEditRole ?? ''))
  let canViewLocker = $derived(canManageLocker || hasCmsStaffAccess(lockerViewRole ?? ''))
  // 보기 전용 = 편집 권한(cmsRole)이 없는 경우 — 입력칸은 저장된 값을 비활성으로 보여 주고 시범 발송·배정 확정 버튼은 숨긴다
  let lockerReadOnly = $derived(!canManageLocker)
  let showLockerPasswordField = $derived(
    canViewLocker &&
    (LOCKER_FIELD_METHODS.includes(row.pickup_method ?? '') ||
     LOCKER_FIELD_METHODS.includes(row.return_method ?? ''))
  )
  // 완료 예약도 닫는다(2026-11-29, Migration #861) — 완료 시 번호·비밀번호가 지워지고(#833) 서버도 다시 저장을 거절한다
  let lockerPwClosed = $derived(row.status === 'cancelled' || row.status === 'expired' || row.status === 'completed')

  let qrOverlayOpen = $state(false)

  // Stage 4 — 상품 편집 상태 (canEditProducts / canReassignProductCode)
  let deletePendingKeys     = $state<Set<string>>(new Set())  // 2-step delete: 1차 클릭 후 키 보존
  let modifiedKeys          = $state<Set<string>>(new Set())  // 클라이언트 "수정" 배지 (현재 사용 예약)
  let showFinderModal       = $state(false)
  let finderModalPurpose    = $state<'product' | 'option'>('product')
  let reassignTargetId      = $state<number | null>(null)     // 재배정 중인 예약 ID
  let availableUnits        = $state<{ id: string; product_code: string | null }[]>([])
  let availableUnitsLoading = $state(false)
  let availableUnitsError   = $state<string | null>(null)
  let availableUnitsFetchedForId = $state<number | null>(null)
  let reassigning           = $state(false)
  let addingProduct         = $state(false)
  let addingOption          = $state(false)
  let deletingKey           = $state<string | null>(null)
  // deleteTimers는 비반응형 Map — $state로 감싸면 Set 변이가 반응성 오류를 유발
  const deleteTimers = new Map<string, ReturnType<typeof setTimeout>>()

  // QR 일치 시: '계약완료'는 반출로, '반납중'은 반납으로 확인 탭 없이 즉시 자동 기록.
  // 그 외 상태는 기존처럼 /cms/mobile/qr/[id] 수동 처리 화면으로 이동 —
  // 이 패널의 상태전이 버튼(대여 탭 하단)은 그대로 유지되는 하이브리드 관리.
  const QR_AUTO_STATUSES = new Set(['confirmed', 'return_requested'])

  function handleProductQrDetected(raw: string): boolean {
    const scannedId = extractProductId(raw)
    if (!scannedId) return false
    processProductQrMatch(scannedId)
    return true
  }

  async function processProductQrMatch(scannedId: string): Promise<void> {
    // 주문 1건 = 목록 1행(Migration 618) — 스캔한 상품이 대표 상품이 아니라 같은 주문의 다른 상품일 수 있어
    // 주문에 속한 상품(유닛) 전체에서 일치하는 예약을 찾아 그 예약 기준으로 처리한다.
    const unit = lifecycleUnits.find(u =>
      isProductMatch(scannedId, {
        product_id:   u.reservationId === row.reservation_id ? row.product_id : '',
        product_code: u.code,
      })
    )
    if (!unit) {
      csToast.error('스캔한 상품이 예약 상품과 일치하지 않습니다')
      return
    }

    const target = unit.next
    if (!QR_AUTO_STATUSES.has(unit.status) || !target) {
      goto(`/cms/mobile/qr/${encodeURIComponent(scannedId)}`)
      return
    }

    // 스캔 자동 출고도 버튼과 같은 확인창을 거친다(출고가 아닌 반납 자동 처리는 null → 확인창 없음)
    const releaseMessage = releaseConfirmMessage({
      status: unit.status,
      pickupMethod: unit.pickupMethod,
      startDate: row.rental_start,
      reservationCode: row.reservation_code,
      notifiesCustomer: unit.pickupMethod !== 'visit',
    })
    if (releaseMessage && !window.confirm(releaseMessage)) return

    try {
      const res = await fetch('/api/cms/rental-qr-transition', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reservationId: unit.reservationId, newStatus: target, productId: scannedId }),
      })
      const body = await res.json()
      if (body.ok) {
        csToast.success(unit.status === 'confirmed' ? '출고로 자동 기록되었습니다' : '반납으로 자동 기록되었습니다')
        onrefresh()
      } else {
        csToast.error(body.message ?? '처리에 실패했습니다')
      }
    } catch {
      csToast.error('처리 중 오류가 발생했습니다')
    }
  }

  // 최초 마운트 시 활성 탭 — 숨긴 탭(hiddenTabs)이 initialTab 으로 지정돼도 첫 렌더부터 대여정보로 시작한다(sp3 MINOR-1)
  function startTab(): 'order' | 'rental' | 'customer' | 'payment' | 'contract' | 'inspection' | 'sms' {
    if (initialTab && !effectiveHiddenTabs.includes(initialTab)) return initialTab
    // '주문정보' 탭이 있는 화면(모바일 대여현황)은 그 탭으로 연다
    return showOrderTab ? 'order' : 'rental'
  }
  let activeTab   = $state<'order' | 'rental' | 'customer' | 'payment' | 'contract' | 'inspection' | 'sms'>(startTab())
  // 숨긴 탭(hiddenTabs, 모바일 대여현황)은 어떤 경로로도 열리지 않는다 — 초기 탭이나 코드가 숨긴 탭을 가리키면 대여정보로 돌린다
  $effect(() => {
    if (effectiveHiddenTabs.includes(activeTab)) activeTab = 'rental'
  })
  let isSubmitting = $state(false)

  // 헤더 버튼 이중확인 — ProductDetailPanel.svelte handleDeleteProduct 패턴
  // 1차 클릭: cancel()로 제출 차단 + 토스트 경고(무장) / 2차 클릭: 실제 폼 제출
  let changePending = $state(false)
  let isChanging    = $state(false)

  // ── 예약취소 = 취소사유 등록 창(2026-12-23, Stephen 지시) — [예약취소]는 창만 열고, 사유를 골라 [등록완료]를 눌러야 실행된다 ──
  // 두 번 눌러 확인하던 방식을 이 창이 대신한다.
  let cancelModalForId = $state<number | null>(null)   // 창을 연 예약 — 다른 예약으로 바뀌면 창이 닫힌다
  let isCancelling     = $state(false)
  let cancelFormEl     = $state<HTMLFormElement | null>(null)
  let cancelReasonInput: { id: number; code: string; note: string } | null = null

  // 고객이 취소한 예약("취소중") 관리자 취소확인 — 예약 상태·결제는 바꾸지 않는다.
  let isConfirmingCancel   = $state(false)
  // 처리 완료 직후 목록이 갱신되기 전까지 버튼을 다시 누르지 못하게 막는다(연타로 같은 확인을 반복 요청하던 문제)
  let confirmCancelDone    = $state(false)

  function openCancelModal(): void {
    if (cancelModalForId === row.reservation_id) return
    cancelModalForId = row.reservation_id
    if (row.status === 'cancelled') {
      csToast.warning('고객이 취소한 예약입니다. 등록완료를 누르면 취소를 확인 처리합니다.')
    } else if (row.status !== 'hold' || row.payment_confirmed_at) {
      csToast.warning('등록완료를 누르면 예약이 취소되고 결제금액이 전액 환불됩니다.')
    }
  }

  function submitCancelReason(code: string, note: string): void {
    if (isCancelling || isConfirmingCancel) return
    cancelReasonInput = { id: row.reservation_id, code, note }
    // 창을 열어 둔 사이 고객이 먼저 취소했을 수 있어, 실행하는 시점의 상태로 나눈다
    if (row.status === 'cancelled') { void confirmCustomerCancel(cancelReasonInput); return }
    if (row.status !== 'hold' && cancelLocked) {
      csToast.error('고객 수령 이후 상태에서는 예약취소가 불가합니다')
      cancelModalForId = null
      return
    }
    cancelFormEl?.requestSubmit()
  }

  async function putCancelReason(input: { id: number; code: string; note: string }): Promise<boolean> {
    try {
      const res = await fetch(`/api/cms/reservations/${input.id}/cancel-reason`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: input.code, note: input.note }),
      })
      if (!res.ok) return false
      // 이미 '취소' 화면의 입력칸이 열려 있으면 저장한 값을 바로 보여 준다
      if (cancelReasonLoadedFor === input.id) {
        cancelReasonId = input.code
        cancelReasonNote = input.note
        cancelReasonSaved = true
      }
      return true
    } catch { return false }
  }

  // 취소는 되돌릴 수 없으므로 사유 저장이 실패하면 한 번 더 시도하고, 그래도 안 되면 '취소' 목록의 입력칸에서 다시 등록하게 안내한다
  async function saveReasonAfterCancel(input: { id: number; code: string; note: string }): Promise<void> {
    if (await putCancelReason(input) || await putCancelReason(input)) return
    csToast.error('예약은 취소됐지만 사유를 저장하지 못했습니다. 취소사유등록 칸에서 다시 입력하세요.')
  }

  const cancelEnhance: SubmitFunction = ({ cancel }) => {
    const input = cancelReasonInput
    if (!input) { cancel(); return }
    isCancelling = true
    isSubmitting = true
    oncancelstate?.(true)
    return async ({ result, update }) => {
      try {
        if (result.type !== 'success') {
          csToast.error(actionErrorMessage(result))
          oncancelstate?.(false)   // update()는 부르지 않는다 — 통신 오류면 오류 화면으로 바뀌어 창과 입력이 사라진다
          return
        }
        csToast.success('예약이 취소되었습니다.')
        if ((result.data as Record<string, unknown> | undefined)?.dhero_cancel_failed) {
          csToast.warning('배송사 측 취소에 실패했습니다. 실물 배송을 별도로 확인하세요.')
        }
        await saveReasonAfterCancel(input)
        if (oncancelled) {
          // 취소 칩 목록으로 먼저 전환(패널 유지) — 기존 목록을 먼저 새로고침하면 그 목록에 없는 행이라 패널이 닫혀 버린다
          await oncancelled(input.id)
        } else {
          await update()
          onrefresh()
          onstatuschange?.()
        }
        cancelModalForId = null   // 목록 이동이 끝난 뒤 닫는다 — 이동 중 다른 예약을 눌러 화면이 엇갈리지 않게
      } finally {
        isCancelling = false
        isSubmitting = false
      }
    }
  }

  // 고객이 이미 취소한 예약 — 사유를 먼저 저장해야 취소 확인이 진행된다
  async function confirmCustomerCancel(input: { id: number; code: string; note: string }): Promise<void> {
    isConfirmingCancel = true
    try {
      if (!(await putCancelReason(input))) {
        csToast.error('취소 사유를 저장하지 못했습니다. 다시 시도하세요.')
        return
      }
      const res = await fetch(`/api/cms/reservations/${input.id}/confirm-cancel`, { method: 'POST' })
      const body = await res.json().catch(() => ({})) as { ok?: boolean; error?: string }
      if (!res.ok || !body.ok) {
        csToast.error(body.error ?? '취소확인 처리 중 오류가 발생했습니다.')
        return
      }
      confirmCancelDone = true
      csToast.success('취소를 확인했습니다. 고객 화면에 "취소"로 반영됩니다.')
      // 목록을 새로고침하면 이 예약은 "취소중" 대상에서 빠지고 패널이 닫힌다(/cms/rentals 로더 참고)
      if (oncancelled) {
        await oncancelled(input.id)
      } else {
        onrefresh?.()
        onstatuschange?.()
      }
      cancelModalForId = null
    } catch {
      csToast.error('네트워크 오류로 처리하지 못했습니다.')
    } finally {
      isConfirmingCancel = false
    }
  }

  let fetchedForId    = $state<number | null>(null)
  let paymentDetail   = $state<PaymentDetail | null>(null)
  let paymentLoading  = $state(false)
  let paymentError    = $state<string | null>(null)

  // ── 취소·환불 사유(2026-10-14) — 취소된 예약의 사유 선택(SuggestPicker) + 추가 입력(200자), 자동 저장(저장 버튼 없음) ──
  // 저장은 사용자 조작(선택·입력·포커스 이탈)에서만 일어난다 — 조회 결과를 채우는 동안에는 저장하지 않는다(로드→저장 루프 방지).
  let cancelReasonId        = $state<string | null>(null)
  let cancelReasonNote      = $state('')
  let cancelReasonLoadedFor = $state<number | null>(null)
  let cancelReasonStatus    = $state<'idle' | 'saving' | 'saved' | 'error'>('idle')
  // 저장 완료(또는 저장된 값을 불러온) 상태 — 입력칸 BG를 비활성 토큰으로, 다시 선택(포커스)·수정하면 활성 토큰으로 되돌린다(cms-uiux.md §0-10-H)
  let cancelReasonSaved     = $state(false)
  let cancelReasonTimer: ReturnType<typeof setTimeout> | null = null

  $effect(() => {
    if (row.status !== 'cancelled') { cancelReasonLoadedFor = null; return }
    if (cancelReasonLoadedFor === row.reservation_id) return
    const id = row.reservation_id
    cancelReasonLoadedFor = id
    cancelReasonId = null
    cancelReasonNote = ''
    cancelReasonStatus = 'idle'
    cancelReasonSaved = false
    fetch(`/api/cms/reservations/${id}/cancel-reason`)
      .then((r) => r.json())
      .then((d) => {
        if (cancelReasonLoadedFor !== id || cancelReasonSaved) return
        cancelReasonId = d.code ?? null
        cancelReasonNote = d.note ?? ''
        cancelReasonSaved = !!(d.code || d.note)
      })
      .catch(() => { if (cancelReasonLoadedFor === id) cancelReasonStatus = 'error' })
  })

  // 예약·값을 호출 시점에 붙잡아 저장한다 — 디바운스 중 다른 예약으로 넘어가도 입력한 내용이 원래 예약에 저장된다
  function persistCancelReason(id: number, code: string | null, note: string): void {
    cancelReasonStatus = 'saving'
    cancelReasonSaved = false
    fetch(`/api/cms/reservations/${id}/cancel-reason`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, note }),
    })
      .then(async (r) => {
        if (cancelReasonLoadedFor !== id) return
        if (r.ok) { cancelReasonStatus = 'saved'; cancelReasonSaved = !!(code || note.trim()); return }
        const b = await r.json().catch(() => ({}))
        cancelReasonStatus = 'error'
        csToast.error(b.error ?? '취소 사유를 저장하지 못했습니다.')
      })
      .catch(() => { if (cancelReasonLoadedFor === id) { cancelReasonStatus = 'error'; csToast.error('네트워크 오류로 취소 사유를 저장하지 못했습니다.') } })
  }

  function saveCancelReasonNow(code: string | null = cancelReasonId): void {
    if (cancelReasonTimer) { clearTimeout(cancelReasonTimer); cancelReasonTimer = null }
    persistCancelReason(row.reservation_id, code, cancelReasonNote)
  }

  function scheduleCancelReasonSave(): void {
    if (cancelReasonTimer) clearTimeout(cancelReasonTimer)
    const id = row.reservation_id, code = cancelReasonId, note = cancelReasonNote
    cancelReasonStatus = 'saving'
    cancelReasonSaved = false
    cancelReasonTimer = setTimeout(() => { cancelReasonTimer = null; persistCancelReason(id, code, note) }, 700)
  }

  // ── 알림발송 탭 — SMS 발송 내역 + 솔라피 단말 도착 결과(2026-10-14) ──
  interface SmsDeliveryCardItem {
    log_id: number
    label: string
    sent_at: string
    kind: string | null
    state: 'delivered' | 'pending' | 'undelivered' | 'failed' | 'unknown'
    state_label: string
    status_code: string | null
    reason: string | null
  }
  let smsFetchedFor  = $state<number | null>(null)
  let smsLoading     = $state(false)
  let smsError       = $state<string | null>(null)
  let smsCards       = $state<SmsDeliveryCardItem[]>([])
  let smsPhoneMasked = $state<string | null>(null)
  let smsNotice      = $state<string | null>(null)

  $effect(() => {
    if (activeTab !== 'sms') { smsFetchedFor = null; return } // 탭을 벗어나면 다음 진입 때 다시 조회(도착 결과는 시간이 지나며 바뀐다)
    if (smsLoading) return
    if (smsFetchedFor === row.reservation_id) return

    const id = row.reservation_id
    smsFetchedFor = id
    smsLoading = true
    smsError = null
    smsNotice = null
    fetch(`/api/cms/reservations/${id}/sms-delivery`)
      .then(async (r) => ({ ok: r.ok, body: await r.json() }))
      .then(({ ok, body }) => {
        if (smsFetchedFor !== id) return
        if (!ok) { smsError = body.error ?? '조회에 실패했습니다.'; smsCards = []; return }
        smsCards = body.cards ?? []
        smsPhoneMasked = body.phone_masked ?? null
        smsNotice = body.solapi_error ?? null
      })
      .catch(() => { if (smsFetchedFor === id) smsError = '네트워크 오류로 조회하지 못했습니다.' })
      .finally(() => { smsLoading = false })
  })

  function smsDateLabel(iso: string): string {
    const d = new Date(iso)
    const kst = new Date(d.getTime() + 9 * 3600 * 1000).toISOString()
    return `${kst.slice(5, 10).replace('-', '.')} ${kst.slice(11, 16)}`
  }

  // ── 검수 탭(2026-10-17, Migration #722, 1단계 읽기 전용) ─────────────────────────────
  // 반납요청이 발행된 뒤(반납중·반납완료·완료)에만 노출한다. 고객이 반납 안내 CTA에서 등록한 체크리스트·사진(항목별 정렬)·무인함 정보를 보여준다.
  // 사진·영상은 비공개 버킷이라 조회 API가 서명 URL을 내려준다(만료 10분 — 탭을 다시 열면 새로 받는다).
  // 검수 탭은 예약 상태와 무관하게 항상 노출한다(2026-10-22, Stephen 확정) — 이슈 등록은 언제든 가능, 승인(완료)은 반납요청·반납완료에서만
  const showInspectionTab = $derived(true)
  interface EvidenceGroup { item_key: string; label: string; items: { id: number; kind: 'photo' | 'video'; url: string | null }[] }
  interface EvidenceSubmission {
    method: string
    submitted_at: string
    checklist: { key: string; label: string; checked: boolean }[]
    locker_number: string | null
    locker_password: string | null
    locker_password_hidden?: boolean
    customer_feedback?: string | null
    customer_rating?: number | null
  }
  const EVIDENCE_METHOD_LABEL: Record<string, string> = { courier: '택배 반납', quick: '퀵서비스 반납', locker: '무인함 반납', visit: '방문 반납(무인함 정보)' }
  let evFetchedFor  = $state<number | null>(null)
  let evLoading     = $state(false)
  let evError       = $state<string | null>(null)
  let evSubmission  = $state<EvidenceSubmission | null>(null)
  // 고객이 반납 제출 화면에서 입력한 무인함 번호·비밀번호가 있는지 — 대여정보 탭 '무인보관함 배정정보'에 날짜시간과 함께 보여 준다(2026-11-06)
  const submittedLockerInfo = $derived(
    evSubmission !== null && (!!evSubmission.locker_number || !!evSubmission.locker_password || !!evSubmission.locker_password_hidden),
  )
  let evGroups      = $state<EvidenceGroup[]>([])
  // 같은 주문의 다른 상품(예약)의 고객 제출 — 제출은 예약 1건마다 따로 저장되고 목록은 주문 1건 = 1행(대표 예약)이라 따로 받아 보여 준다(2026-11-11)
  interface EvidenceSiblingSub { reservation_id: number; product_name: string | null; product_code?: string | null; submission: EvidenceSubmission; groups: EvidenceGroup[] }
  let evSiblingSubs = $state<EvidenceSiblingSub[]>([])
  // '고객 반납정보 등록' 목록 — 상품(예약) 1건 = 아코디언 카드 1개(2026-11-12, Stephen 지시): 헤더에 상품 이름 + 품번, 펼치면 체크리스트·무인함·이용 평가·사진.
  // 상품이 1개뿐이면 처음부터 펼쳐 두고, 2개 이상이면 접어서 목록으로 보여 준다. 대표 예약(목록 행) 제출은 이 화면의 row 이름·품번을 쓴다.
  interface EvSubItem { rid: number; name: string; code: string | null; submission: EvidenceSubmission; groups: EvidenceGroup[]; isOwn: boolean }
  let evSubOpen = $state<Record<number, boolean>>({})
  const evSubItems = $derived.by((): EvSubItem[] => {
    const list: EvSubItem[] = []
    if (evSubmission) list.push({ rid: row.reservation_id, name: row.product_name ?? `예약 ${row.reservation_id}`, code: row.product_code ?? null, submission: evSubmission, groups: evGroups, isOwn: true })
    for (const sib of evSiblingSubs) list.push({ rid: sib.reservation_id, name: sib.product_name ?? `예약 ${sib.reservation_id}`, code: sib.product_code ?? null, submission: sib.submission, groups: sib.groups, isOwn: false })
    return list.sort((a, b) => a.rid - b.rid)
  })
  let evViewerIndex = $state<number | null>(null)
  interface EvidenceInspection {
    reservation_status: string
    status: string | null
    inspected_at: string | null
    has_prior_issue: boolean
    prior_reports?: { id: number; status: string; types: string[]; detail: string | null; submitted_at: string | null; expires_at: string; media: { kind: 'photo' | 'video'; url: string | null }[] }[]
    issues: { id: number; assignee_name?: string | null; types: string[]; detail: string | null; created_at: string; resolved_at: string | null; resolution_note: string | null; claim_kinds?: string[] | null; claim_amount?: number | null; claim_items?: { kind: string; amount: number }[] | null; media: { kind: 'photo' | 'video'; url: string | null }[] }[]
  }
  let evInspection = $state<EvidenceInspection | null>(null)

  // ── 반납정보 관리자 직접 등록(Migration #737, 2026-10-22) — 관리자 계정이 사진·체크리스트·메모를 직접 등록(방문·택배·퀵·무인함 등 모든 반납 방식) ──
  interface AdminReturnEntry {
    id: number; reservation_id: number; registered_by_name: string | null; memo: string | null; checklist: string[]; created_at: string
    media: { kind: 'photo' | 'video'; url: string | null }[]
  }
  let evAdminEntries = $state<AdminReturnEntry[]>([])
  // 관리자 직접 등록 칩 — CMS '검수 항목 등록'의 활성 항목(응답 전·조회 실패 시 기본 4종)
  let evChecklistItems = $state<{ key: string; label: string }[]>(RETURN_CHECKLIST_ITEMS)
  // 반납검수 묶음(사진+체크리스트+메모)은 출고검수처럼 제목 오른쪽 [＋]로 늘려 상품별로 입력하고, 카드의 [등록확인]이 한 번에 저장한다(2026-12-23, Stephen 지시)
  interface RetMedia { path: string; kind: 'photo' | 'video'; previewUrl: string; file: File }
  interface RetSet { key: number; unit: number | null; memo: string; checks: string[]; media: RetMedia[] }
  let retKey = 0
  const newRetSet = (unit: number | null = null): RetSet => ({ key: retKey++, unit, memo: '', checks: [], media: [] })
  let retSets      = $state<RetSet[]>([newRetSet()])
  let retForId     = $state<number | null>(null) // 입력이 어느 예약의 것인지 — 같은 패널이 다른 예약으로 바뀌면 비운다
  let retBusy      = $state(false)
  let retUploading = $state(0)
  let adminEntryOpen = $state<Record<number, boolean>>({})
  // 상품별 반납 기록 현황(2026-11-12, Stephen 지시) — 같은 주문의 모든 상품이 고객 제출 또는 관리자 대리 등록을 가져야 검수 승인
  interface EvidenceOrderUnit { reservation_id: number; product_name: string | null; status: string; has_record: boolean; exempt: boolean }
  let evOrderUnits = $state<EvidenceOrderUnit[]>([])
  const missingUnits = $derived(evOrderUnits.filter((u) => !u.has_record))
  // 등록 가능한 상태(대여중·반납요청·반납완료) — 반납 방식과 무관. 그 전에는 같은 카드를 잠근 채 보여 준다
  const canRegisterAdminReturn = $derived(['in_use', 'return_requested', 'returned'].includes(row.status))

  $effect(() => {
    // 검수 탭이거나, 헤더 [반납 검수 승인] 활성 판정이 필요한 반납요청·반납완료 단계면 조회한다(탭을 벗어나면 다음 진입 때 다시 조회 — 서명 URL 만료 대비)
    // 대여정보 탭('무인보관함 배정정보')에 고객 제출 무인함 정보를 보여 주기 위해 대여정보 탭에서도 조회한다(2026-11-06)
    const rentalTabNeedsSubmission = activeTab === 'rental' && ['in_use', 'return_requested', 'returned', 'completed'].includes(row.status)
    const inspectionBadgeStage = ['confirmed', 'shipped', 'in_use', 'return_requested', 'returned'].includes(row.status) // 검수 탭 수량 배지 계산용 — 탭을 열지 않아도 조회
    if (activeTab !== 'inspection' && !rentalTabNeedsSubmission && !inspectionBadgeStage && !hideChangeCancelButtons) { evFetchedFor = null; return }
    if (evLoading) return
    if (evFetchedFor === row.reservation_id) return

    const id = row.reservation_id
    evFetchedFor = id
    evLoading = true
    evError = null
    fetch(`/api/cms/reservations/${id}/return-evidence`)
      .then(async (r) => ({ ok: r.ok, body: await r.json() }))
      .then(({ ok, body }) => {
        if (evFetchedFor !== id) return
        if (!ok) { evError = body.error ?? '조회에 실패했습니다.'; evSubmission = null; evInspection = null; evGroups = []; evSiblingSubs = []; evAdminEntries = []; evOrderUnits = []; return }
        applyEvidenceBody(body)
      })
      .catch(() => { if (evFetchedFor === id) evError = '네트워크 오류로 조회하지 못했습니다.' })
      .finally(() => { evLoading = false })
  })

  function applyEvidenceBody(body: Record<string, unknown>): void {
    evSubmission = (body.submission as EvidenceSubmission | null | undefined) ?? null
    evInspection = (body.inspection as typeof evInspection | undefined) ?? null
    evGroups = (body.groups as EvidenceGroup[] | undefined) ?? []
    evSiblingSubs = (body.sibling_submissions as EvidenceSiblingSub[] | undefined) ?? []
    evAdminEntries = (body.admin_entries as typeof evAdminEntries | undefined) ?? []
    evOrderUnits = (body.order_units as EvidenceOrderUnit[] | undefined) ?? []
    if (retForId !== row.reservation_id) { clearRetSets(retSets); retSets = [newRetSet()]; retForId = row.reservation_id }
    // 상품은 처음 불러올 때 한 번만 정한다 — 입력하는 동안 고객이 제출해도 고른 상품이 바뀌지 않게
    if (evOrderUnits.length > 0) for (const s of retSets) s.unit ??= s.media.length > 0 || s.checks.length > 0 || s.memo.trim() ? row.reservation_id : nextRetUnit()
    if (Array.isArray(body.inspection_items) && body.inspection_items.length > 0) evChecklistItems = body.inspection_items as typeof evChecklistItems
  }

  // 고객이 모바일(채팅 안내 → 반납정보 등록)에서 제출을 마치면 열려 있는 패널에도 반영한다(2026-11-11) —
  // 검수 탭이 열려 있고 대여중·반납요청 단계인 동안 15초마다(화면이 보일 때만) 깜빡임 없이 다시 읽는다. 목록의 단계 칩은 따로 새로 읽지 않는다(칩이 바뀌어 열린 패널이 닫히는 것을 막기 위해).
  $effect(() => {
    if (activeTab !== 'inspection' || !['in_use', 'return_requested'].includes(row.status)) return
    const id = row.reservation_id
    const timer = setInterval(async () => {
      if (document.visibilityState !== 'visible' || evLoading || evFetchedFor !== id) return
      try {
        const r = await fetch(`/api/cms/reservations/${id}/return-evidence`)
        if (!r.ok || row.reservation_id !== id) return
        const body = (await r.json()) as Record<string, unknown>
        applyEvidenceBody(body)
      } catch {
        // 주기 갱신 실패는 조용히 넘긴다 — 다음 주기에 다시 시도
      }
    }, 15000)
    return () => clearInterval(timer)
  })

  // 뷰어에는 사진만 넘긴다(영상은 카드 안에서 바로 재생). 화면의 사진 순서 = 뷰어 순서.
  const evViewerItems = $derived<MediaViewerItem[]>(
    evGroups.flatMap((g) =>
      g.items
        .filter((m) => m.kind === 'photo' && m.url)
        .map((m, i) => ({ url: m.url as string, name: `${g.label} ${i + 1}`, editable: false })),
    ),
  )
  function evPhotoIndex(groupKey: string, itemId: number): number {
    let n = 0
    for (const g of evGroups) {
      for (const m of g.items) {
        if (m.kind !== 'photo' || !m.url) continue
        if (g.item_key === groupKey && m.id === itemId) return n
        n++
      }
    }
    return 0
  }

  // ── 검수 처리(2단계, Migration #724): 반납 검수 승인 · 이슈 등록 · 이슈 해소 — manager 이상 ──
  const inspStatus = $derived(normalizeInspectionStatus(evInspection?.status))
  const canInspect = $derived((canManagePaymentAndLocker || hasSettingsAccess(inspectionRole ?? '')) && evInspection !== null)
  const canApproveStage = $derived(row.status === 'returned' || row.status === 'return_requested') // 검수 승인(완료 처리) 가능 단계
  // 헤더 [반납 검수 승인] 활성 조건: 반납요청·반납완료 단계 + 고객 반납 제출 정보 또는 CS 접수 정보가 등록돼 있고 이슈 검수중이 아닐 때
  const hasInspectionInfo = $derived(evSubmission !== null || evSiblingSubs.length > 0 || evAdminEntries.length > 0 || (evInspection?.prior_reports?.length ?? 0) > 0 || (evInspection?.issues.length ?? 0) > 0)
  // '검수' 탭 수량 배지(2026-11-12, Stephen 지시) — 승인·해소 전에 등록된 반납 검수 항목 합계: 고객 반납 제출(대표+같은 주문 다른 상품) + 관리자 직접 등록 + 고객 사전접수 증빙(제출 완료분) + 미해소 검수 이슈.
  // 종료 단계(완료·취소·만료·파손신고)·임시예약은 0(배지 숨김). 열람 여부는 저장하지 않으므로 '미확인'은 마감(승인·해소) 전 등록 건을 뜻한다. 고객 입력 대기(미제출) 증빙은 세지 않는다.
  const inspectionBadgeCount = $derived.by((): number => {
    if (['completed', 'cancelled', 'expired', 'damage_claimed', 'draft'].includes(row.status)) return 0
    if (evFetchedFor !== row.reservation_id) return 0
    return (evSubmission !== null ? 1 : 0) + evSiblingSubs.length + evAdminEntries.length + csItems.filter((c) => !c.done && !c.pending).length
  })
  // 상품별 [검수확인](2026-11-13, Stephen 확정) — 고객 제출 카드가 있는 상품이 아직 반납요청이면 검수확인 전. 모두 확인돼야 [반납 검수 승인] 활성(서버 approveInspection 도 같은 규칙으로 막는다).
  // 관리자 대리 등록만 있는 상품은 카드·버튼이 없어 대기 대상에서 뺀다(기존처럼 승인할 때 함께 반납완료로 전환). CS 접수 미처리(이슈 검수중)면 모두 확인돼도 승인 비활성 — 기존 유지.
  function evUnitStatus(rid: number): string {
    return evOrderUnits.find((u) => u.reservation_id === rid)?.status ?? (rid === row.reservation_id ? row.status : '')
  }
  const unconfirmedCards = $derived(evSubItems.filter((it) => evUnitStatus(it.rid) === 'return_requested'))
  const approveHeaderReady = $derived(canInspect && canApproveStage && hasInspectionInfo && inspStatus !== 'issue' && unconfirmedCards.length === 0)
  let confirmingUnit = $state<number | null>(null)
  async function confirmUnit(rid: number): Promise<void> {
    if (confirmingUnit !== null || inspBusy) return
    confirmingUnit = rid
    try {
      const res = await fetch(`/api/cms/reservations/${rid}/inspection`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'confirm_unit' }),
      })
      const body = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) { csToast.error(body.error ?? '검수확인에 실패했습니다.'); return }
      csToast.success('검수확인했습니다. 이 상품은 다시 예약할 수 있어요.')
      evFetchedFor = null // 탭 effect 가 새 상태(상품별 반납완료)를 다시 조회한다
      onrefresh?.()
    } catch {
      csToast.error('검수확인 중 오류가 발생했습니다.')
    } finally {
      confirmingUnit = null
    }
  }
  // 대여중·반납중·검수 단계(대여중·반납요청·반납완료·이슈 검수중)에서는 예약변경·예약취소 버튼을 노출하지 않는다
  // 헤더 여정 현재 단계(2026-10-22, Stephen 확정 A안): 반납 일시가 지났거나 반납 안내가 발송된 대여중은 목록 '반납중' 칩과 맞춰 '반납중' 단계로 강조한다(표시용 — 실제 상태는 대여중 그대로)
  // 계약발송 단계(2026-10-22, Stephen 지시): 예약현황 패널(stepFilter 에 hold 포함)은 예약신청과 계약완료 사이에 '계약발송' 단계를 항상 둔다(발송된 건은 현재/지난 단계, 발송 전은 미도달 단계)
  const hasContractSent = $derived(!!row.signing_sent_at && !!stepFilter?.includes('hold'))
  // 아직 발송 전이어도 단계 자체는 보여준다(미도달 단계 표시) — 예약현황 패널은 항상 예약신청 → 계약발송 → 계약완료
  const journeySteps = $derived(stepFilter?.includes('hold') ? ['hold', 'contract_sent', ...stepFilter.filter((s) => s !== 'hold')] : stepFilter)
  const journeyStatus = $derived(
    row.status === 'in_use' && (isReturnDue(row.rental_end, row.return_time) || row.return_stage === 'notice_sent' || row.return_stage === 'registered')
      ? 'return_requested'
      // '반납완료' 단계는 검수 이슈 등록 이력이 없거나 이슈가 해결된 뒤에만 강조한다(2026-11-12, Stephen 지시) — 이슈 검수중(returned + issue)은 '반납중'에 둔다
      : row.status === 'returned' && inspStatus === 'issue'
        ? 'return_requested'
        : (row.status === 'hold' && hasContractSent ? 'contract_sent' : row.status))
  // 헤더 여정(슬림 스텝퍼) 노출 — 임시예약(draft)·취소 건 제외
  const showHeaderJourney = $derived(row.status !== 'cancelled' && row.status !== 'expired' && row.status !== 'draft' && row.status !== 'damage_claimed')
  const hideChangeCancel = $derived(
    hideChangeCancelButtons || row.status === 'in_use' || row.status === 'returned' || row.status === 'return_requested' || inspStatus === 'issue')

  // CS 목록 카드 — 고객 제출(prior_reports)과 관리자 등록(issues)을 한 목록으로 합친다. 제목 = 유형 칩 + 내용(한 줄 말줄임), 카드를 눌러 상세 펼침
  let csOpen = $state<Record<string, boolean>>({})
  interface CsItem {
    key: string; who: 'customer' | 'admin'; title: string; at: string | null; detail: string | null
    pending: boolean; done: boolean; assignee: string | null; resolvedAt: string | null; note: string | null
    claim: string | null // 청구 사유·금액 요약(항목 '청구'일 때)
    media: { kind: 'photo' | 'video'; url: string | null }[]
  }
  const csItems = $derived.by((): CsItem[] => {
    if (!evInspection) return []
    const list: CsItem[] = []
    for (const pr of evInspection.prior_reports ?? []) {
      const types = pr.types.map(priorKindLabel).join(' · ')
      const detail = (pr.detail ?? '').trim()
      list.push({
        key: `p${pr.id}`, who: 'customer',
        title: pr.status === 'submitted' ? (detail ? `${types} — ${detail}` : types) : '고객 입력 대기',
        at: pr.submitted_at, detail: detail || null, pending: pr.status !== 'submitted', done: false,
        assignee: null, resolvedAt: null, note: null, claim: null, media: pr.media,
      })
    }
    for (const is of evInspection.issues) {
      const types = is.types.map(issueTypeLabel).join(' · ')
      const detail = (is.detail ?? '').trim()
      list.push({
        key: `i${is.id}`, who: 'admin', title: detail ? `${types} — ${detail}` : types,
        at: is.created_at, detail: detail || null, pending: false, done: !!is.resolved_at,
        assignee: is.assignee_name ?? null, resolvedAt: is.resolved_at, note: is.resolution_note,
        claim: claimSummary(is.claim_items, is.claim_kinds, is.claim_amount),
        media: is.media,
      })
    }
    // 입력 대기(날짜 없음)가 맨 위, 이후 최신순
    return list.sort((x, y) => (x.at === null ? 1 : 0) === (y.at === null ? 1 : 0) ? (y.at ?? '').localeCompare(x.at ?? '') : (x.at === null ? -1 : 1))
  })
  let inspBusy       = $state(false)
  let issueTypesSel  = $state<string[]>([])
  let issueDetail    = $state('')
  // '청구' 항목(2026-11-14, Stephen 확정) — 청구 사유(복수)·금액(원, 천단위 콤마 표시). 지금은 기록만, PG 결제 연동은 이후
  let issueClaimKinds = $state<string[]>([])
  let issueClaimAmounts = $state<Record<string, string>>({}) // 사유별 청구 금액(천단위 콤마 표시 문자열)
  let issueMedia     = $state<{ path: string; kind: 'photo' | 'video'; previewUrl: string; name: string }[]>([])
  let issueUploading = $state(0)
  let resolveNote    = $state('')

  // ── CS 사전 이슈 접수(3단계, Migration #728) — 반납 전(계약완료~반납요청) 예약에서 manager 이상 ──
  const PRIOR_ISSUE_STATUSES = ['confirmed', 'shipped', 'in_use', 'return_requested']
  let priorOverride = $state<boolean | null>(null)
  let priorBusy     = $state(false)
  let priorForId    = $state<number | null>(null)
  $effect(() => {
    if (priorForId !== row.reservation_id) { priorForId = row.reservation_id; priorOverride = null } // 다른 예약으로 바뀌면 낙관 표시 초기화
  })
  const priorOn = $derived(priorOverride ?? !!row.prior_issue)
  const canPriorIssue = $derived(canManagePaymentAndLocker && PRIOR_ISSUE_STATUSES.includes(row.status))

  // 단계 되돌리기(Migration #799, 2026-11-08) — 사유를 받아 폼에 실어 보낸다. 서버·DB 가 허용표·차단 조건을 최종 집행한다.
  /** 하단 액션 타일 글자 — 공백이 있으면 글자 수 기준 가운데에 가장 가까운 공백에서 두 행으로 나눈다(공백이 없으면 한 행) */
  function tileLines(label: string): string[] {
    const t = label.trim()
    const mid = t.length / 2
    let cut = -1
    for (let i = 0; i < t.length; i++) {
      if (t[i] === ' ' && (cut < 0 || Math.abs(i - mid) < Math.abs(cut - mid))) cut = i
    }
    return cut < 0 ? [t] : [t.slice(0, cut), t.slice(cut + 1)]
  }
  let revertReason = $state('')
  let revertFormEl = $state<HTMLFormElement | null>(null)
  async function askRevert(): Promise<void> {
    const label = revertLabel(row.status, row.pickup_method)
    const reason = window.prompt(`${label}\n\n되돌리는 사유를 입력해 주세요. (필수, 2자 이상)\n고객에게 알림은 가지 않습니다.`)
    if (reason == null) return
    if (reason.trim().length < 2) { csToast.warning('되돌리는 사유를 2자 이상 입력해 주세요.'); return }
    if (isMultiOrder && !window.confirm('같은 주문에서 같은 단계인 상품이 모두 함께 되돌아갑니다. 진행할까요?')) return
    revertReason = reason.trim()
    await tick() // 숨은 입력칸에 사유가 반영된 뒤 제출
    revertFormEl?.requestSubmit()
  }

  async function runPriorIssue(action: 'register' | 'cancel'): Promise<void> {
    if (priorBusy) return
    if (action === 'register' && priorOn && !window.confirm('이미 사전 접수된 건입니다. 고객에게 증빙 요청을 다시 보낼까요?')) return
    priorBusy = true
    try {
      const res = await fetch(`/api/cms/reservations/${row.reservation_id}/prior-issue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      })
      const body = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) { csToast.error(body.error ?? '처리에 실패했습니다.'); return }
      priorOverride = action === 'register'
      csToast.success(action === 'register' ? '사전 접수했습니다. 고객에게 증빙 등록 링크를 보냈어요.' : '사전 접수를 해제했습니다.')
      evFetchedFor = null
      // 사전 접수 후에는 검수 탭으로 이동해 접수 내용(고객 증빙 대기·이슈 기록)을 바로 이어서 확인·등록한다(2026-10-22, Stephen 지시)
      if (action === 'register') activeTab = 'inspection'
      onrefresh?.()
    } catch {
      csToast.error('처리 중 오류가 발생했습니다.')
    } finally {
      priorBusy = false
    }
  }

  function toggleIssueType(key: string): void {
    issueTypesSel = issueTypesSel.includes(key) ? issueTypesSel.filter((k) => k !== key) : [...issueTypesSel, key]
    if (key === BILLING_ISSUE_KEY && !issueTypesSel.includes(BILLING_ISSUE_KEY)) { issueClaimKinds = []; issueClaimAmounts = {} }
  }
  function toggleClaimKind(key: string): void {
    if (issueClaimKinds.includes(key)) {
      issueClaimKinds = issueClaimKinds.filter((k) => k !== key)
      const { [key]: _removed, ...rest } = issueClaimAmounts
      issueClaimAmounts = rest
    } else {
      // 화면에는 항상 사유 정의 순서(파손·분실·연체·반품배송요금)로 보인다
      issueClaimKinds = CLAIM_KINDS.map((k) => k.key).filter((k) => k === key || issueClaimKinds.includes(k))
    }
  }
  // 금액 입력 표준(uiux-index '금액 입력폼 표준'): 숫자만 받아 천단위 콤마로 표시, 서버에는 숫자만 보낸다. 한글 조합 중에는 값을 바꾸지 않는다
  function handleClaimAmountInput(kind: string, raw: string, isComposing = false): void {
    if (isComposing) return
    const digits = raw.replace(/[^0-9]/g, '')
    issueClaimAmounts = { ...issueClaimAmounts, [kind]: digits ? parseInt(digits, 10).toLocaleString('ko-KR') : '' }
  }
  const claimAmountOf = (kind: string): number => Number((issueClaimAmounts[kind] ?? '').replace(/[^0-9]/g, ''))
  const claimItemsPayload = $derived(issueClaimKinds.map((k) => ({ kind: k, amount: claimAmountOf(k) })))
  const claimTotal = $derived(claimItemsPayload.reduce((sum, it) => sum + it.amount, 0))
  const issueBillingReady = $derived(
    !issueTypesSel.includes(BILLING_ISSUE_KEY) ||
      (claimItemsPayload.length > 0 && claimItemsPayload.every((it) => it.amount >= 1 && it.amount <= CLAIM_AMOUNT_MAX) && claimTotal <= CLAIM_AMOUNT_MAX),
  )
  /** CS 카드의 청구 요약 — '파손 150,000원 · 연체 30,000원 (합계 180,000원)'. 옛 형식(사유 목록 + 합계 금액만 있는 기록)도 보여 준다 */
  function claimSummary(items: { kind: string; amount: number }[] | null | undefined, kinds: string[] | null | undefined, total: number | null | undefined): string | null {
    if (items && items.length > 0) {
      const line = items.map((it) => `${claimKindLabel(it.kind)} ${it.amount.toLocaleString('ko-KR')}원`).join(' · ')
      return items.length > 1 ? `${line} (합계 ${items.reduce((s, it) => s + it.amount, 0).toLocaleString('ko-KR')}원)` : line
    }
    return kinds && kinds.length > 0 && total ? `${kinds.map(claimKindLabel).join(' · ')} — ${total.toLocaleString('ko-KR')}원` : null
  }

  async function pickIssueFiles(event: Event): Promise<void> {
    const input = event.currentTarget as HTMLInputElement
    const files = Array.from(input.files ?? [])
    input.value = ''
    for (const file of files) {
      if (issueMedia.length >= INSPECTION_MEDIA_MAX) { csToast.warning(`증빙은 최대 ${INSPECTION_MEDIA_MAX}개까지 첨부할 수 있어요.`); break }
      issueUploading++
      try {
        const signRes = await fetch(`/api/cms/reservations/${row.reservation_id}/inspection/sign`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content_type: file.type, size: file.size }),
        })
        const sign = (await signRes.json().catch(() => ({}))) as { path?: string; token?: string; kind?: 'photo' | 'video'; error?: string }
        if (!signRes.ok || !sign.path || !sign.token) { csToast.error(sign.error ?? '업로드 준비에 실패했습니다.'); continue }
        const { error: upErr } = await supabase.storage.from('return-evidence').uploadToSignedUrl(sign.path, sign.token, file, { contentType: file.type })
        if (upErr) { csToast.error('파일을 올리지 못했습니다.'); continue }
        issueMedia = [...issueMedia, { path: sign.path, kind: sign.kind ?? 'photo', previewUrl: URL.createObjectURL(file), name: file.name }]
      } catch {
        csToast.error('파일을 올리는 중 오류가 발생했습니다.')
      } finally {
        issueUploading--
      }
    }
  }

  function removeIssueMedia(index: number): void {
    const t = issueMedia[index]
    if (t) URL.revokeObjectURL(t.previewUrl)
    issueMedia = issueMedia.filter((_, i) => i !== index)
  }

  // ── 출고검수 카드(Migration #923, 2026-12-18) — 수령 전 관리자가 상품 사진을 무제한 등록 → '등록확인' 체크 시 고객 채팅으로 '대여상품 출고검수' 카드 전달.
  // 반납검수의 '등록확인'(return)과 같은 표에 짝으로 기록한다.
  // 검수 묶음(사진+체크리스트 한 칸)은 제목 오른쪽 [＋]로 늘려 상품별로 등록하고, 등록확인은 묶음 전체에 한 번만 한다(2026-12-23, Stephen 지시).
  interface ReleaseMedia { path: string; name: string; url: string | null; block: number; uploaded_at?: string | null }
  let relMedia     = $state<ReleaseMedia[]>([])
  let relConfirmed = $state<string | null>(null)
  let relBlocks    = $state<number[]>([])                 // 화면에 연 묶음 번호 — 비어 있으면 첫 묶음 하나
  let relUnitPick  = $state<Record<number, number>>({})   // 묶음별로 고른 상품(예약 id)
  let relChecks    = $state<Record<number, string[]>>({}) // 등록확인 전 묶음별로 체크한 항목 키(대여관리 '검수 체크리스트')
  let relChecklist = $state<Record<number, string[]>>({}) // 저장된 묶음별 체크 항목 문구
  let relReturnConfirmed = $state<string | null>(null)
  let relLoadedFor = $state<number | null>(null)
  let relReady     = $state(false) // 저장된 사진을 불러오기 전에 올리면 기존 사진을 지우게 되므로 그동안 추가를 잠근다
  let relSaved: { path: string; block: number; reservation_id: number }[] = [] // 마지막으로 불러오거나 저장한 목록 — 다른 화면이 먼저 바꿨는지 서버가 비교한다
  let relUploading = $state(0)
  let relBusy      = $state(false)
  // 전달한 뒤에는 사진이 있는 묶음만 보인다
  const relShown = $derived(relConfirmed ? [...new Set(relMedia.map((m) => m.block))] : relBlocks.length > 0 ? relBlocks : [0])
  const relUnits = $derived.by(() => lifecycleUnits.filter((u) => u.status !== 'cancelled' && u.status !== 'expired'))
  const relImagesOf = (block: number): ImageGroupItem[] => relMedia.filter((m) => m.block === block).map((m) => ({ key: m.path, name: m.name, url: m.url }))
  const relUnitOf = (block: number): number =>
    relUnitPick[block] ?? relUnits.find((u) => u.reservationId === row.reservation_id)?.reservationId ?? relUnits[0]?.reservationId ?? row.reservation_id
  // 같은 상품 여러 대는 이름이 같으므로 품번을 붙인다
  function relUnitName(id: number): string {
    const u = lifecycleUnits.find((x) => x.reservationId === id)
    if (!u) return `예약 ${id}`
    return relUnits.filter((x) => x.name === u.name).length > 1 && u.code ? `${u.name} ${u.code}` : u.name
  }

  async function addRelBlock(): Promise<void> {
    const block = Math.max(...relShown) + 1
    const used = relShown.map(relUnitOf)
    const next = relUnits.find((u) => !used.includes(u.reservationId))
    if (next) relUnitPick[block] = next.reservationId
    relBlocks = [...relShown, block]
    await tick()
    relCardEl?.lastElementChild?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }

  async function pickRelUnit(block: number, id: number): Promise<void> {
    const prev = relUnitOf(block)
    if (prev === id || relUploading > 0 || relBusy) return
    relUnitPick[block] = id
    if (!relMedia.some((m) => m.block === block)) return
    const rid = row.reservation_id
    if (!(await saveRelease(relMedia))) { relUnitPick[block] = prev; await loadRelease(rid) }
  }

  // 출고검수 등록확인 = 출고(2026-12-23, Stephen 지시): 하단 출고 버튼은 이 카드로 보내기만 하고, 등록확인이 확인창 → 고객 채팅 전달 → 단계 전환을 한 번에 한다.
  // 전달은 됐는데 전환만 실패했거나 단계를 되돌린 건은 등록확인을 다시 누를 수 있어야 한다(서버가 카드를 두 번 보내지 않는다).
  const relDone = $derived(!!relConfirmed && row.status !== 'confirmed')
  let relFocus      = $state(false)
  let relCardEl     = $state<HTMLElement | null>(null)
  let retCardEl     = $state<HTMLElement | null>(null)
  let lifecycleForm = $state<HTMLFormElement | null>(null)

  async function openReleaseInspection(): Promise<void> {
    activeTab = 'inspection'
    relFocus = true
    await tick()
    relCardEl?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }
  $effect(() => {
    if (activeTab !== 'inspection' || relDone) relFocus = false
  })

  function toggleRelCheck(block: number, key: string): void {
    const cur = relChecks[block] ?? []
    relChecks[block] = cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key]
  }

  function handleReleaseConfirm(): void {
    if (!relConfirmed && relShown.some((b) => (relChecks[b] ?? []).length > 0 && !relMedia.some((m) => m.block === b))) {
      csToast.error('사진이 없는 출고검수가 있습니다. 사진을 먼저 등록해 주세요.')
      return
    }
    // 함께 담긴 상품을 못 읽은 채로는 상품 칩도, 빠진 상품 이름도 보여줄 수 없다
    if (!relConfirmed && isMultiOrder && rentalSiblingsError !== null) {
      csToast.warning('함께 담긴 상품 정보를 다시 불러옵니다. 상품별 사진을 확인한 뒤 다시 눌러 주세요.')
      rentalSiblingsFetchedForId = null
      return
    }
    const missing = relConfirmed ? [] : relUnits.filter((u) => needsReleasePhoto(u.status) && !relMedia.some((m) => relUnitOf(m.block) === u.reservationId))
    if (missing.length > 0) {
      csToast.error(`출고검수 사진이 없는 상품이 있습니다: ${missing.map((u) => relUnitName(u.reservationId)).join(', ')}`)
      return
    }
    // 처음 전달할 때는 보낼 사진을 먼저 보여준다(2026-12-24, 시험 사진 오발송 재발 방지). 이미 전달한 건의 재시도는 카드가 다시 나가지 않는다.
    if (!relConfirmed && relMedia.length > 0) { relConfirmFor = row.reservation_id; return }
    proceedRelease()
  }

  let relConfirmFor = $state<number | null>(null)
  let relApproved = false // 확인창에서 승인한 제출 — 하단 폼이 같은 질문을 한 번 더 하지 않게
  function relConfirmText(): string {
    return releaseConfirmMessage({
    status: row.status,
    pickupMethod: row.pickup_method,
    startDate: row.rental_start,
    reservationCode: row.reservation_code,
    itemCount: isMultiOrder ? row.order_item_count : 1,
    }) ?? '출고검수 사진을 고객 채팅으로 전달할까요?'
  }
  function proceedRelease(): void {
    if (row.status === 'confirmed' && lifecycleForm) lifecycleForm.requestSubmit()
    else void confirmRelease('release', true)
  }
  function approveRelease(): void {
    relConfirmFor = null
    relApproved = true
    proceedRelease()
    relApproved = false // requestSubmit 의 처리 함수는 첫 대기 전에 값을 읽는다
  }

  async function loadRelease(id: number): Promise<void> {
    relUploading++ // 읽는 동안 추가·등록확인을 잠근다 — 옛 화면 목록에 새 사진을 붙여 저장하지 않게
    try {
      const res = await fetch(`/api/cms/reservations/${id}/release-inspection`)
      if (relLoadedFor !== id) return
      if (!res.ok) throw new Error('load')
      const b = (await res.json()) as { media: (ReleaseMedia & { reservation_id: number })[]; checklist?: { block: number; labels: string[] }[]; confirmed_at: string | null; return_confirmed_at: string | null }
      relBlocks = [...new Set([...relBlocks, ...b.media.map((m) => m.block)])].sort((x, y) => x - y)
      for (const m of b.media) relUnitPick[m.block] = m.reservation_id
      relChecklist = Object.fromEntries((b.checklist ?? []).map((c) => [c.block, c.labels]))
      relSaved = b.media.map(({ path, block, reservation_id }) => ({ path, block, reservation_id })); relReady = true
      relMedia = b.media; relConfirmed = b.confirmed_at; relReturnConfirmed = b.return_confirmed_at
    } catch {
      if (relLoadedFor !== id) return
      relReady = false; relLoadedFor = null // 검수 탭을 다시 열면 다시 불러온다
      csToast.error('출고검수 정보를 불러오지 못했습니다. 검수 탭을 다시 열어 주세요.')
    } finally {
      relUploading--
    }
  }
  $effect(() => {
    if (activeTab !== 'inspection') return
    const id = row.reservation_id
    if (untrack(() => relLoadedFor) === id) return
    relLoadedFor = id
    relReady = false; relSaved = []
    relMedia = []; relBlocks = []; relUnitPick = {}; relChecks = {}; relChecklist = {}; relConfirmed = null; relReturnConfirmed = null
    untrack(() => void loadRelease(id))
  })

  const relEntries = (list: ReleaseMedia[]) => list.map((m) => ({ path: m.path, block: m.block, reservation_id: relUnitOf(m.block) }))

  async function saveRelease(next: ReleaseMedia[]): Promise<boolean> {
    relUploading++ // 저장이 끝나기 전에 등록확인을 누르면 바뀌기 전 내용이 고객에게 나간다
    const media = relEntries(next)
    try {
      const res = await fetch(`/api/cms/reservations/${row.reservation_id}/release-inspection`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ media, base: relSaved }),
      })
      const b = (await res.json().catch(() => ({}))) as { error?: string; stale?: boolean }
      if (!res.ok) {
        if (b.stale) relChecks = {}
        csToast.error(b.error ?? '저장하지 못했습니다.')
        return false
      }
      relSaved = media
      return true
    } catch {
      csToast.error('저장하지 못했습니다.')
      return false
    } finally {
      relUploading--
    }
  }

  async function pickReleaseFiles(event: Event, block: number): Promise<void> {
    const input = event.currentTarget as HTMLInputElement
    const files = Array.from(input.files ?? [])
    input.value = ''
    const id = row.reservation_id
    let next = relMedia
    for (const file of files) {
      relUploading++
      try {
        const signRes = await fetch(`/api/cms/reservations/${id}/release-inspection/sign`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content_type: file.type, size: file.size }),
        })
        const sign = (await signRes.json().catch(() => ({}))) as { path?: string; token?: string; error?: string }
        if (!signRes.ok || !sign.path || !sign.token) { csToast.error(sign.error ?? '업로드 준비에 실패했습니다.'); continue }
        const { error: upErr } = await supabase.storage.from('return-evidence').uploadToSignedUrl(sign.path, sign.token, file, { contentType: file.type })
        if (upErr) { csToast.error('파일을 올리지 못했습니다.'); continue }
        next = [...next, { path: sign.path, name: `출고검수_${next.length + 1}`, url: URL.createObjectURL(file), block, uploaded_at: new Date().toISOString() }]
        relMedia = next
      } catch {
        csToast.error('파일을 올리는 중 오류가 발생했습니다.')
      } finally {
        relUploading--
      }
    }
    if (relUploading === 0 && relMedia.length > 0 && !(await saveRelease(relMedia))) await loadRelease(id)
  }

  async function removeReleaseMedia(path: string): Promise<void> {
    if (relUploading > 0 || relBusy) return
    const id = row.reservation_id
    const next = relMedia.filter((m) => m.path !== path)
    const prev = relMedia
    relMedia = next
    if (!(await saveRelease(next))) { relMedia = prev; await loadRelease(id) }
  }

  async function confirmRelease(kind: 'release' | 'return', checked: boolean, id: number = row.reservation_id): Promise<boolean> {
    if (relBusy || relUploading > 0) return false
    relBusy = true
    try {
      const res = await fetch(`/api/cms/reservations/${id}/release-inspection/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(kind === 'release' ? { kind, checked, media: relEntries(relMedia), checklist: relShown.filter((block) => relChecks[block]?.length).map((block) => ({ block, items: relChecks[block] })) } : { kind, checked }),
      })
      const b = (await res.json().catch(() => ({}))) as { error?: string; confirmed_at?: string; return_confirmed_at?: string | null; duplicate?: boolean; stale?: boolean }
      if (!res.ok) {
        csToast.error(b.error ?? '등록확인에 실패했습니다.')
        if (b.stale) { relChecks = {}; await loadRelease(row.reservation_id) }
        return false
      }
      if (kind === 'release') {
        relConfirmed = b.confirmed_at ?? new Date().toISOString()
        if (!b.duplicate) {
          relChecklist = Object.fromEntries(Object.entries(relChecks).map(([block, keys]) => [block, evChecklistItems.filter((c) => keys.includes(c.key)).map((c) => c.label)]))
          csToast.success('출고검수를 고객 채팅으로 전달했습니다.')
        }
      } else if (row?.reservation_id === id) { // 저장하는 동안 닫혔거나 다른 예약으로 바뀌었으면 화면 표시는 건드리지 않는다
        relReturnConfirmed = checked ? (b.return_confirmed_at ?? new Date().toISOString()) : null
      }
      return true
    } catch {
      csToast.error('등록확인 중 오류가 발생했습니다.')
      return false
    } finally {
      relBusy = false
    }
  }

  const retLocked = $derived(!canRegisterAdminReturn || evLoading || evError !== null)
  const retUnitIds = $derived(evOrderUnits.length > 0 ? evOrderUnits.map((u) => u.reservation_id) : relUnits.map((u) => u.reservationId))
  const retUnitOf = (s: RetSet): number => s.unit ?? row.reservation_id
  const retHasRecord = $derived(evSubmission !== null || evSiblingSubs.length > 0 || evAdminEntries.length > 0)
  const retDraft = $derived(retSets.some((s) => s.media.length > 0 || s.checks.length > 0 || !!s.memo.trim()))
  const retDone = $derived(!!relReturnConfirmed && !retDraft)

  function retUnitName(id: number): string {
    return lifecycleUnits.some((u) => u.reservationId === id) ? relUnitName(id) : (evOrderUnits.find((u) => u.reservation_id === id)?.product_name ?? `예약 ${id}`)
  }
  /** 새 묶음의 상품 — 반납 기록이 없고 아직 고르지 않은 상품부터 */
  function nextRetUnit(): number {
    const used = retSets.map((s) => s.unit)
    const free = evOrderUnits.filter((u) => !used.includes(u.reservation_id))
    return (free.find((u) => !u.has_record) ?? free[0])?.reservation_id ?? row.reservation_id
  }
  function clearRetSets(sets: RetSet[]): void {
    for (const s of sets) for (const m of s.media) URL.revokeObjectURL(m.previewUrl)
  }

  async function addRetSet(): Promise<void> {
    retSets = [...retSets, newRetSet(nextRetUnit())]
    await tick()
    retCardEl?.lastElementChild?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }

  function toggleRetCheck(s: RetSet, key: string): void {
    s.checks = s.checks.includes(key) ? s.checks.filter((k) => k !== key) : [...s.checks, key]
  }

  /** 파일 1개를 그 상품(예약) 폴더에 올린다 — 실패하면 안내하고 null */
  async function uploadRetFile(rid: number, file: File): Promise<Pick<RetMedia, 'path' | 'kind'> | null> {
    try {
      const signRes = await fetch(`/api/cms/reservations/${rid}/return-entries/sign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content_type: file.type, size: file.size }),
      })
      const sign = (await signRes.json().catch(() => ({}))) as { path?: string; token?: string; kind?: 'photo' | 'video'; error?: string }
      if (!signRes.ok || !sign.path || !sign.token) { csToast.error(sign.error ?? '업로드 준비에 실패했습니다.'); return null }
      const { error: upErr } = await supabase.storage.from('return-evidence').uploadToSignedUrl(sign.path, sign.token, file, { contentType: file.type })
      if (upErr) { csToast.error('파일을 올리지 못했습니다.'); return null }
      return { path: sign.path, kind: sign.kind ?? 'photo' }
    } catch {
      csToast.error('파일을 올리는 중 오류가 발생했습니다.')
      return null
    }
  }

  async function pickRetFiles(event: Event, s: RetSet): Promise<void> {
    const input = event.currentTarget as HTMLInputElement
    const files = Array.from(input.files ?? [])
    input.value = ''
    if (retUploading > 0 || retBusy) return
    s.unit = retUnitOf(s) // 올리는 동안 상품이 바뀌지 않게 고정
    retUploading++
    for (const file of files) {
      if (s.media.length >= INSPECTION_MEDIA_MAX) { csToast.warning(`사진·영상은 최대 ${INSPECTION_MEDIA_MAX}개까지 올릴 수 있어요.`); break }
      const up = await uploadRetFile(retUnitOf(s), file)
      if (up) s.media = [...s.media, { ...up, previewUrl: URL.createObjectURL(file), file }]
    }
    retUploading--
  }

  // 사진은 상품(예약)별 폴더에 저장되므로, 올린 뒤 상품을 바꾸면 그 상품으로 다시 올린다(하나라도 실패하면 원래 상품 그대로)
  async function pickRetUnit(s: RetSet, id: number): Promise<void> {
    if (retUploading > 0 || retBusy) return
    if (retUnitOf(s) === id) { s.unit = id; return }
    retUploading++
    const moved: RetMedia[] = []
    for (const m of s.media) {
      const up = await uploadRetFile(id, m.file)
      if (!up) break
      moved.push({ ...m, ...up })
    }
    if (moved.length === s.media.length) { s.unit = id; s.media = moved }
    retUploading--
  }

  function removeRetMedia(s: RetSet, path: string): void {
    if (retUploading > 0 || retBusy) return
    clearRetSets([{ ...s, media: s.media.filter((m) => m.path === path) }])
    s.media = s.media.filter((m) => m.path !== path)
  }

  // 반납검수 [등록확인] — 입력한 묶음을 상품마다 저장(관리자 직접 등록)하고 확인 표시. 입력이 없으면 고객 제출 건의 확인 표시만 켜고 끈다.
  async function handleReturnConfirm(): Promise<void> {
    if (retBusy || retUploading > 0) return
    const filled = retSets.filter((s) => s.media.length > 0 || !!s.memo.trim())
    if (retSets.some((s) => s.checks.length > 0 && !filled.includes(s))) {
      csToast.error('사진이나 메모가 없는 반납검수가 있습니다. 먼저 입력해 주세요.')
      return
    }
    if (filled.length === 0) { await confirmRelease('return', !relReturnConfirmed); return }
    retBusy = true
    // 저장하는 동안 목록이 새로 고쳐져 패널이 닫힐 수 있다 — 화면 값은 시작할 때 모두 잡아 둔다
    const id = row.reservation_id
    const mark = !relReturnConfirmed
    const refresh = onrefresh
    const jobs = filled.map((s) => ({ key: s.key, rid: retUnitOf(s), name: retUnitName(retUnitOf(s)), body: JSON.stringify({ memo: s.memo, checklist: s.checks, media: s.media.map((m) => ({ path: m.path, kind: m.kind })) }) }))
    let saved = 0
    try {
      // 차례로 저장한다 — 같은 주문의 두발히어로 반품 접수를 서버가 한 번만 하도록(먼저 접수된 번호를 다음 상품이 이어받는다)
      for (const job of jobs) {
        const res = await fetch(`/api/cms/reservations/${job.rid}/return-entries`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: job.body })
        const body = (await res.json().catch(() => ({}))) as { error?: string; dhero_return_failed?: string }
        if (!res.ok) { csToast.error(`${job.name}: ${body.error ?? '등록에 실패했습니다.'}`); break }
        saved++
        clearRetSets(retSets.filter((s) => s.key === job.key))
        retSets = retSets.filter((s) => s.key !== job.key)
        // 두발히어로 반품 접수가 실패해도 등록 자체는 성공이다 — 실패 사유를 관리자에게 알린다(알려진 이슈 #10).
        // 실제로는 접수됐을 수 있어 다음 상품을 이어서 저장하지 않는다(이어받을 번호가 없어 수거가 중복 접수될 수 있다)
        if (typeof body.dhero_return_failed === 'string') {
          csToast.warning(saved < jobs.length ? `${body.dhero_return_failed} 남은 상품은 아직 등록하지 않았어요. 배송 상태를 확인한 뒤 등록확인을 다시 눌러 주세요.` : body.dhero_return_failed)
          break
        }
      }
    } catch {
      csToast.error('등록 중 오류가 발생했습니다.')
    }
    const all = saved === jobs.length
    if (all) {
      retSets = [newRetSet()]
      csToast.success('반납정보를 등록했습니다.')
      if (mark) await confirmRelease('return', true, id)
    }
    if (saved > 0) evFetchedFor = null // 탭 effect 가 새 목록을 다시 조회한다
    // 대여중 → 반납중 전환이 목록·헤더에 반영되도록 새로 고친다. 일부만 저장됐으면 부르지 않는다 — 채팅 화면은 패널을 다시 만들어 남은 입력이 사라진다
    if (all) refresh?.()
    retBusy = false
  }

  async function runInspection(action: 'approve' | 'issue' | 'resolve'): Promise<void> {
    if (inspBusy) return
    inspBusy = true
    try {
      const payload: Record<string, unknown> = { action }
      if (action === 'issue') {
        payload.types = issueTypesSel
        payload.detail = issueDetail
        if (issueTypesSel.includes(BILLING_ISSUE_KEY)) payload.claim_items = claimItemsPayload
        payload.media = issueMedia.map((m) => ({ path: m.path, kind: m.kind }))
      }
      if (action === 'resolve') payload.note = resolveNote
      const res = await fetch(`/api/cms/reservations/${row.reservation_id}/inspection`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const body = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) { csToast.error(body.error ?? '처리에 실패했습니다.'); return }
      csToast.success(action === 'approve' ? '반납 검수를 승인했습니다. 고객에게 대여 완료가 안내됩니다.' : action === 'issue' ? (canApproveStage ? '검수 이슈를 등록했습니다. 고객에게 안내됩니다.' : '검수 이슈를 등록했습니다.') : '이슈를 처리 완료했습니다.')
      issueTypesSel = []; issueDetail = ''; resolveNote = ''; issueClaimKinds = []; issueClaimAmounts = {}
      for (const m of issueMedia) URL.revokeObjectURL(m.previewUrl)
      issueMedia = []
      evFetchedFor = null // 탭 effect 가 새 상태를 다시 조회한다
      // 반납요청·반납완료 건만 검수/완료 칩으로 옮겨진다. 반납 전·종료 건의 이슈 등록은 칩 이동 없이 이 패널을 새로 고친다.
      if (action === 'issue' && !canApproveStage) onrefresh?.()
      else if (oninspectionchange) await oninspectionchange(row.reservation_id, action === 'issue' ? 'inspection' : 'completed')
      else onrefresh?.()
    } catch {
      csToast.error('처리 중 오류가 발생했습니다.')
    } finally {
      inspBusy = false
    }
  }

  $effect(() => {
    if (activeTab !== 'payment') return
    if (paymentLoading) return
    if (fetchedForId === row.reservation_id) return

    const id = row.reservation_id
    fetchedForId   = id
    paymentDetail  = null
    paymentError   = null
    paymentLoading = true

    fetch(`/api/cms/reservations/${id}/payment`)
      .then(r => r.json())
      .then(d => {
        if (fetchedForId === id) {
          if (d.payment) {
            paymentDetail = { ...d.payment, toss_order_id: d.payment.order_id ?? null }
          } else {
            paymentDetail = null
          }
          paymentLoading = false
        }
      })
      .catch(() => {
        if (fetchedForId === id) { paymentError = '결제 정보를 불러오지 못했습니다.'; paymentLoading = false }
      })
  })

  // 고객정보 탭 — 본인증명·외국인증명 등록·승인 상태(2026-10-15). 탭을 열 때 한 번 조회하고, 예약이 바뀌면 다시 조회한다.
  type CustomerDocState = 'none' | 'incomplete' | 'pending' | 'approved'
  interface CustomerDocInfo { state: CustomerDocState; count: number; verifiedAt: string | null; approvedAt?: string | null; types?: string[] | null; stayType?: string | null }
  let customerDocs = $state<{ userId?: string; isForeign?: boolean; identity: CustomerDocInfo; foreign: CustomerDocInfo; autoIssueEnabled?: boolean; gate?: 'none' | 'pending' | 'approved'; requestedRecently?: boolean; approveRequested?: boolean; approved?: boolean; approvalTracking?: boolean } | null>(null)
  let customerDocsLoading = $state(false)
  let customerDocsFetchedForId = $state<number | null>(null)
  let customerDocsFetchedKey: string | null = null

  $effect(() => {
    if (activeTab !== 'customer' && !(row.status === 'hold' && !isRentalView)) return
    const id = row.reservation_id
    // 다시 조회하는 조건 = 예약이 바뀌었거나, 목록 새로고침으로 예약 상태·계약서 발송 여부가 바뀐 경우(서류 승인·자동발행 뒤 '승인대기' 표식이 바뀐 것을 따라가도록).
    // ⛔ 로딩 플래그는 untrack으로 읽는다 — 이 effect가 로딩 플래그를 읽고 쓰면 조회가 끝날 때마다 effect가 다시 돌아 무한 재조회가 된다(QA B-1).
    const key = `${id}:${row.status}:${row.signing_sent_at ?? ''}`
    if (untrack(() => customerDocsLoading)) return
    if (customerDocsFetchedKey === key) return
    if (customerDocsFetchedForId !== id) customerDocs = null
    customerDocsFetchedKey = key
    customerDocsFetchedForId = id
    customerDocsLoading = true
    fetch(`/api/cms/reservations/${id}/customer-docs`)
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (customerDocsFetchedForId === id) customerDocs = d })
      .catch(() => { if (customerDocsFetchedForId === id) customerDocs = null })
      .finally(() => { customerDocsLoading = false })
  })

  // 서류 승인·재등록·승인취소 뒤 — 서류 행을 다시 조회하고 목록을 새로고침한다('승인대기'→'승인완료'·'계약대기' 이동 반영, 승인 직후 자동 발행은 서버가 처리).
  function refreshCustomerDocs(): void {
    customerDocsFetchedKey = null
    customerDocsFetchedForId = null
    customerDocs = null
    onrefresh?.()
  }

  // PG 취소 실행 상태(Toss 결제 조회 실시간 연동) — 결제정보 탭 "PG 결제 정보" 하단에 표시
  interface PgStatusResp {
    ok:               boolean
    reason?:          string
    label?:           string
    cancelledAmount?: number
    lastCancelledAt?: string | null
  }
  let pgStatus         = $state<PgStatusResp | null>(null)
  let pgStatusLoading  = $state(false)
  let pgFetchedKey     = $state<string | null>(null)

  const PG_STATUS_REASON: Record<string, string> = {
    no_payment:      '결제 정보 없음',
    not_found_in_pg: '조회 불가 (모의결제이거나 PG에 없는 결제)',
    not_configured:  '조회 불가 (PG 설정 없음)',
    pg_unreachable:  '조회 불가 (PG 응답 없음)',
    pg_error:        '조회 불가 (PG 오류)',
    db_error:        '조회 불가',
  }

  $effect(() => {
    const key = paymentDetail?.payment_key ?? null
    if (activeTab !== 'payment') return
    if (!key) { pgStatus = null; pgFetchedKey = null; return }
    if (pgFetchedKey === key) return
    pgFetchedKey    = key
    pgStatus        = null
    pgStatusLoading = true
    const id = row.reservation_id
    fetch(`/api/cms/reservations/${id}/payment/pg-status`)
      .then(r => r.json())
      .then((d: PgStatusResp) => { if (pgFetchedKey === key) pgStatus = d })
      .catch(() => { if (pgFetchedKey === key) pgStatus = { ok: false, reason: 'pg_unreachable' } })
      .finally(() => { if (pgFetchedKey === key) pgStatusLoading = false })
  })

  interface ReservationOption {
    id:           number
    option_name:  string
    qty:          number
    unit_price:   number
    product_code: string | null
    bundle_components?: BundleComponentView[]
  }

  // 예약 시점에 배정된 결합상품 실물(reservation_bundle_assets, 결합상품 Phase 2) — 상품 정보 박스에서 조회·재배정
  interface ReservationBundleAsset {
    id:                number
    bundle_product_id: string
    bundle_name:       string
    product_code:      string | null
  }

  // 옵션상품 실물 배정(reservation_option_assets, Migration 654) — 옵션 1행 × qty = 실물 qty건
  interface ReservationOptionAsset {
    id:                    number
    reservation_option_id: number
    option_product_id:     string
    product_code:          string | null
  }

  interface OrderSibling {
    reservationId:   number
    reservationCode: string | null
    status:          string
    productName:     string
  }

  let orderSiblingsFetchedForId = $state<number | null>(null)
  let orderSiblings              = $state<OrderSibling[]>([])
  let orderSiblingsLoading       = $state(false)
  let orderSiblingsError         = $state<string | null>(null)

  // 같은 주문(orders/order_items, Migration 251)에 묶인 다른 상품 — 결제정보 탭 "주문 정보"
  // 섹션 하단에 노출(결제정보/옵션상품과 동일한 lazy-fetch 패턴). 단일 상품 예약이면 빈 배열.
  // rental 탭에서도 함께 조회 — "승인하기" 버튼이 rental 탭에 있어, 다중상품 주문 배치알림
  // 정책(service-operations.md §4)을 관리자가 미리 인지할 수 있도록 안내 문구에 사용.
  $effect(() => {
    if (activeTab !== 'payment' && activeTab !== 'rental') return
    if (orderSiblingsLoading) return
    if (orderSiblingsFetchedForId === row.reservation_id) return

    const id = row.reservation_id
    orderSiblingsFetchedForId = id
    orderSiblings        = []
    orderSiblingsError    = null
    orderSiblingsLoading  = true

    fetch(`/api/cms/reservations/${id}/order-siblings`)
      .then(r => r.json())
      .then(d => {
        if (orderSiblingsFetchedForId === id) {
          orderSiblings = Array.isArray(d.siblings) ? d.siblings : []
          orderSiblingsLoading = false
        }
      })
      .catch(() => {
        if (orderSiblingsFetchedForId === id) { orderSiblingsError = '주문 상품 정보를 불러오지 못했습니다.'; orderSiblingsLoading = false }
      })
  })

  // 결제정보 탭 "할인쿠폰 적용" 아코디언(2026-10-02) — 주문에 적용된 쿠폰별 할인율·금액과 "직전 금액 → 할인액 → 할인 후 요금" 단계.
  // 서버가 정본(sync_order_after_composition_change)과 같은 산식으로 계산해 내려주며(/api/cms/reservations/[id]/order-coupons)
  // 화면은 표시만 한다. 결제금액의 정본은 항상 row.order_amount(orders.final_amount)다.
  interface OrderCouponStep {
    couponId:          string
    name:              string
    discountType:      string
    rateLabel:         string
    rate:              number | null
    scope:             'order' | 'first_day'
    baseAmount:        number
    basisLabel:        string
    discountAmount:    number
    balanceAfter:      number
    capped:            boolean
    maxDiscountAmount: number | null
  }
  interface OrderCouponData {
    totalAmount:    number
    storedDiscount: number
    totalDiscount:  number
    finalBalance:   number
    consistent:     boolean
    steps:          OrderCouponStep[]
  }
  // 조회 키 = 예약 id + 기본 대여요금 + 주문 결제금액 + 쿠폰 할인액 — 상품 추가·제거·옵션 변경 등으로 금액이 바뀌면(onrefresh → 행 갱신) 다시 조회한다(검수 MEDIUM-1)
  let orderCouponsFetchedKey   = $state<string | null>(null)
  let couponAccRid             = $state<number | null>(null)
  let orderCoupons              = $state<OrderCouponData | null>(null)
  let orderCouponsLoading       = $state(false)
  let orderCouponsError         = $state<string | null>(null)
  let couponAccOpen             = $state(false)

  $effect(() => {
    if (activeTab !== 'payment') return
    if ((row.coupon_discount_amount ?? 0) <= 0 || row.order_id == null) return
    if (orderCouponsLoading) return
    const key = `${row.reservation_id}:${row.total_amount ?? ''}:${row.order_amount ?? ''}:${row.coupon_discount_amount ?? ''}`
    if (orderCouponsFetchedKey === key) return

    const id = row.reservation_id
    orderCouponsFetchedKey = key
    orderCoupons        = null
    orderCouponsError   = null
    orderCouponsLoading = true

    fetch(`/api/cms/reservations/${id}/order-coupons`)
      .then(r => r.ok ? r.json() : Promise.reject(new Error('조회 실패')))
      .then(d => {
        if (orderCouponsFetchedKey === key) {
          orderCoupons = d as OrderCouponData
          orderCouponsLoading = false
        }
      })
      .catch(() => {
        if (orderCouponsFetchedKey === key) { orderCouponsError = '쿠폰 내역을 불러오지 못했습니다.'; orderCouponsLoading = false }
      })
  })

  // 다른 예약(행)으로 전환되면 아코디언을 접는다(같은 행의 갱신에서는 열린 상태 유지, 검수 LOW-1)
  $effect(() => {
    const rid = row.reservation_id
    if (couponAccRid !== null && couponAccRid !== rid) couponAccOpen = false
    couponAccRid = rid
  })

  // 쿠폰 1건의 계산식 문구 — 어떤 기준 금액에서 할인액이 나왔는지(정액 차감 / 정률은 기준 금액 × 율 / 배송비 차감)
  function couponCalcText(st: OrderCouponStep): string {
    const base = formatAmount(st.baseAmount)
    const disc = formatAmount(st.discountAmount)
    if (st.discountType === 'fixed') {
      return st.discountAmount > st.baseAmount
        ? `${base} − ${disc} → 0원 (남은 금액까지만 차감)`
        : `${base} − ${disc} = ${formatAmount(st.balanceAfter)}`
    }
    if (st.discountType === 'percentage') {
      const capNote = st.capped && st.maxDiscountAmount != null ? ` (최대 한도 ${formatAmount(st.maxDiscountAmount)} 적용)` : ''
      return `${st.basisLabel} ${base} × ${st.rate}% = ${disc}${capNote}`
    }
    if (st.discountType === 'free_shipping') {
      return `배송비 ${base} − ${disc} = ${formatAmount(st.balanceAfter)}`
    }
    return '할인 없음'
  }

  let optionsFetchedForId = $state<number | null>(null)
  let options              = $state<ReservationOption[]>([])
  let optionsLoading       = $state(false)
  let optionsError         = $state<string | null>(null)

  // 대여정보 탭의 "상품 정보"에 옵션상품(reservation_options)을 함께 노출 — 대여는 예약 정보를
  // 그대로 가져와 진행을 관리하는 영역이라(예약상품 정보 = 대여상품 정보), 메인상품 1건뿐 아니라
  // 예약 시 함께 담긴 옵션상품도 여기서 같이 보여야 함. 결제정보 탭과 동일한 lazy-fetch 패턴.
  $effect(() => {
    if (activeTab !== 'rental') return
    if (optionsLoading) return
    if (optionsFetchedForId === row.reservation_id) return

    const id = row.reservation_id
    optionsFetchedForId = id
    options        = []
    optionsError    = null
    optionsLoading  = true

    fetch(`/api/cms/reservations/${id}/options`)
      .then(r => r.json())
      .then(d => {
        if (optionsFetchedForId === id) {
          options = Array.isArray(d.options) ? d.options : []
          optionsLoading = false
        }
      })
      .catch(() => {
        if (optionsFetchedForId === id) { optionsError = '옵션상품 정보를 불러오지 못했습니다.'; optionsLoading = false }
      })
  })

  // 고객 요청사항(2026-10-27, Stephen 지시) — 장바구니 "요청 사항"(공동현관 출입번호 등)은 수령용·반납용으로 예약에 저장되지만 관리자 화면에 표시되지 않던 것을
  // 대여정보 탭에 읽기 전용으로 노출한다. 결제정보 탭과 같은 lazy-fetch 패턴.
  interface RequestNotes { notes: string | null; pickup_request_note: string | null; return_request_note: string | null; pickup_frontdoor_password: string | null; pickup_address: string | null; return_address: string | null }
  let requestNotesFetchedForId = $state<number | null>(null)
  let requestNotes             = $state<RequestNotes | null>(null)
  let requestNotesLoading      = $state(false)
  let requestNotesError        = $state<string | null>(null)

  $effect(() => {
    if (activeTab !== 'rental') return
    if (requestNotesLoading) return
    if (requestNotesFetchedForId === row.reservation_id) return

    const id = row.reservation_id
    requestNotesFetchedForId = id
    requestNotes             = null
    requestNotesError        = null
    requestNotesLoading      = true

    fetch(`/api/cms/reservations/${id}/request-notes`)
      .then(async (r) => {
        const d = await r.json().catch(() => ({})) as Partial<RequestNotes> & { error?: string }
        if (requestNotesFetchedForId !== id) return
        if (!r.ok) requestNotesError = d.error ?? '요청사항을 불러오지 못했습니다.'
        else requestNotes = { notes: d.notes ?? null, pickup_request_note: d.pickup_request_note ?? null, return_request_note: d.return_request_note ?? null, pickup_frontdoor_password: d.pickup_frontdoor_password ?? null, pickup_address: d.pickup_address ?? null, return_address: d.return_address ?? null }
        requestNotesLoading = false
      })
      .catch(() => {
        if (requestNotesFetchedForId === id) { requestNotesError = '요청사항을 불러오지 못했습니다.'; requestNotesLoading = false }
      })
  })

  // 결합상품 배정 실물 — 상품 정보 박스의 각 상품(유닛=예약) 아래에 표시. 예약별로 lazy-fetch,
  // 0개(레거시·일반 상품)면 행 미표시. 재배정 직후에는 해당 예약만 다시 조회한다.
  let bundleAssetsByRes = $state<Record<number, ReservationBundleAsset[]>>({})
  const bundleFetchedIds = new Set<number>()   // 비반응형 — 효과가 자기 쓰기로 재실행되지 않게
  let bundleAnchorId: number | null = null

  async function loadBundleAssets(id: number): Promise<void> {
    try {
      const r = await fetch(`/api/cms/reservations/${id}/bundles`)
      const d = await r.json() as { bundles?: ReservationBundleAsset[] }
      if (bundleFetchedIds.has(id)) {
        bundleAssetsByRes = { ...bundleAssetsByRes, [id]: Array.isArray(d.bundles) ? d.bundles : [] }
      }
    } catch {
      if (bundleFetchedIds.has(id)) bundleAssetsByRes = { ...bundleAssetsByRes, [id]: [] }
    }
  }

  $effect(() => {
    if (activeTab !== 'rental') return
    if (bundleAnchorId !== row.reservation_id) {
      // 다른 예약을 열면 이전 예약의 캐시를 버린다(낡은 배정 표시 방지)
      bundleAnchorId = row.reservation_id
      bundleFetchedIds.clear()
      bundleAssetsByRes = {}
      bundleReassignKey = null   // 열려 있던 재배정 줄도 닫는다(다른 예약으로 갔다 돌아와도 열린 채로 남지 않게)
    }
    for (const item of productInfoItems) {
      if (bundleFetchedIds.has(item.reservationId)) continue
      bundleFetchedIds.add(item.reservationId)
      void loadBundleAssets(item.reservationId)
    }
  })

  // 옵션상품 실물 배정 — 이 예약(row)의 옵션 카드 아래에 표시. 예약이 바뀌면 다시 조회한다.
  let optionAssets = $state<ReservationOptionAsset[]>([])
  let optionAssetsAnchorId: number | null = null   // 비반응형 — 효과가 자기 쓰기로 재실행되지 않게

  async function loadOptionAssets(id: number): Promise<void> {
    try {
      const r = await fetch(`/api/cms/reservations/${id}/options/assets`)
      const d = await r.json() as { assets?: ReservationOptionAsset[] }
      if (optionAssetsAnchorId === id) optionAssets = Array.isArray(d.assets) ? d.assets : []
    } catch {
      if (optionAssetsAnchorId === id) optionAssets = []
    }
  }

  $effect(() => {
    if (activeTab !== 'rental') return
    if (optionAssetsAnchorId === row.reservation_id) return
    optionAssetsAnchorId = row.reservation_id
    optionAssets = []
    optionAssetReassignId = null   // 다른 예약으로 갔다 돌아와도 열린 재배정 줄이 남지 않게
    void loadOptionAssets(row.reservation_id)
  })

  // 옵션 행 id → 그 옵션의 실물 배정 목록
  let optionAssetsByOption = $derived.by(() => {
    const map: Record<number, ReservationOptionAsset[]> = {}
    for (const a of optionAssets) (map[a.reservation_option_id] ??= []).push(a)
    return map
  })

  interface RentalSibling {
    reservationId:   number
    reservationCode: string | null
    status:          string
    rentalStart:     string | null
    rentalEnd:       string | null
    pickupMethod:    string | null
    returnMethod:    string | null
    paymentConfirmedAt: string | null  // 2026-09-03: 유닛별 편집가능 판정용
    trackingNumber:     string | null  // 2026-09-03 도입, Migration 465(2026-09-08)로 재배정가능
    // 판정에서 더 이상 쓰이지 않게 됨(confirmed는 운송장 등록 여부 무관 허용) — 표시용 필드로만 유지
    dheroSyncedAt:   string | null
    dheroStatus:     string | null
    dheroStatusCode: number | null
    productName:     string
    productCode:     string | null
    productCategory: string | null
    productImageUrl: string | null
    parentProductId: string | null  // Stage 4: 상품 그룹화 UI용
  }

  let rentalSiblingsFetchedForId = $state<number | null>(null)
  let rentalSiblings              = $state<RentalSibling[]>([])
  let rentalSiblingsLoading       = $state(false)
  let rentalSiblingsError         = $state<string | null>(null)
  let mainParentProductId         = $state<string | null>(null)  // Stage 4: 메인 예약 상품 그룹 ID

  // 같은 주문(orders/order_items, Migration 280)에 묶인 다른 상품 — 대여정보 탭 "상품 정보"
  // 섹션에 장바구니에 함께 담긴 상품 전부를 반복 표시하기 위함(옵션상품/결제정보 탭과 동일한
  // lazy-fetch 패턴). 단일 상품 예약이면 빈 배열.
  // 주문 1건 = 목록 1행(Migration 618): 다중 상품 주문은 상품별 반출·반납 버튼(lifecycleUnits)이 형제 정보에 의존하므로
  // 어느 탭으로 열어도(initialTab 등) 조회한다.
  $effect(() => {
    if (activeTab !== 'rental' && !isMultiOrder) return
    if (rentalSiblingsLoading) return
    if (rentalSiblingsFetchedForId === row.reservation_id) return

    const id = row.reservation_id
    rentalSiblingsFetchedForId = id
    rentalSiblings        = []
    mainParentProductId   = null
    rentalSiblingsError    = null
    rentalSiblingsLoading  = true

    fetch(`/api/cms/reservations/${id}/rental-siblings`)
      .then(r => r.json())
      .then(d => {
        if (!Array.isArray(d.siblings)) throw new Error('rental-siblings') // 오류 응답을 '함께 담긴 상품 없음'으로 보지 않는다
        if (rentalSiblingsFetchedForId === id) {
          rentalSiblings = d.siblings
          mainParentProductId = (d.mainParentProductId as string | null | undefined) ?? null
        }
      })
      .catch(() => {
        if (rentalSiblingsFetchedForId === id) rentalSiblingsError = '함께 담긴 상품 정보를 불러오지 못했습니다.'
      })
      // 읽는 도중 다시 읽기를 요청했어도 풀어야 위 effect 가 새로 읽는다(안 풀면 출고중 버튼이 잠긴 채 남는다)
      .finally(() => { rentalSiblingsLoading = false })
  })

  interface ProductInfoItem {
    key:             string
    isSibling:       boolean
    imageUrl:        string | null
    name:            string
    code:            string | null
    category:        string | null
    status?:         string
    reservationId:   number          // Stage 4: 삭제/재배정 API 호출용
    parentProductId: string | null   // Stage 4: 동일 그룹 여부 판단용
    paymentConfirmedAt: string | null  // 2026-09-03: 유닛별 편집가능 판정용
    trackingNumber:     string | null  // 2026-09-03 도입, Migration 465(2026-09-08)로 재배정가능
    // 판정에서 더 이상 쓰이지 않게 됨(confirmed는 운송장 등록 여부 무관 허용) — 표시용 필드로만 유지
  }

  // "상품 정보" 섹션 반복 렌더링용 — 현재 선택된 상품(row) + 같은 주문의 형제 상품(rentalSiblings)을
  // 하나의 배열로 정규화. 1개든 N개든 동일한 info-row 마크업을 그대로 재사용해 반복 표시한다.
  let productInfoItems = $derived<ProductInfoItem[]>([
    {
      key: `main-${row.reservation_id}`, isSibling: false,
      imageUrl: row.product_image_url, name: row.product_name,
      code: row.product_code, category: row.product_category,
      reservationId: row.reservation_id,
      parentProductId: mainParentProductId,
      paymentConfirmedAt: row.payment_confirmed_at ?? null,
      trackingNumber: row.tracking_number ?? null,
    },
    ...rentalSiblings.map(s => ({
      key: `sib-${s.reservationId}`, isSibling: true,
      imageUrl: s.productImageUrl, name: s.productName,
      code: s.productCode, category: s.productCategory, status: s.status,
      reservationId: s.reservationId,
      parentProductId: s.parentProductId,
      paymentConfirmedAt: s.paymentConfirmedAt,
      trackingNumber: s.trackingNumber,
    })),
  ])

  // 주문 1건 = 목록 1행(Migration 618, Stephen Q1 B안) — 목록·상태 표시는 주문 단위지만 반출·반납은
  // 상품(예약)별로 따로 처리한다. 대표 행(row) 자신 + 같은 주문 형제 상품을 각자의 상태·수령/반납 방식 기준의
  // 다음 단계와 함께 하나의 배열로 정규화(상태 버튼 목록·QR 스캔 매칭 공용). row.status는 "주문 상태"이므로
  // 대표 자신의 상태는 own_status를 쓴다.
  interface LifecycleUnit {
    reservationId: number
    name:          string
    code:          string | null
    status:        string
    pickupMethod:  string | null
    returnMethod:  string | null
    next:          string | null
  }
  let isMultiOrder = $derived((row.order_item_count ?? 1) > 1)
  let lifecycleUnits = $derived<LifecycleUnit[]>(
    [
      {
        reservationId: row.reservation_id, name: row.product_name, code: row.product_code,
        status: row.own_status ?? row.status, pickupMethod: row.pickup_method, returnMethod: row.return_method,
      },
      ...rentalSiblings.map(s => ({
        reservationId: s.reservationId, name: s.productName, code: s.productCode,
        status: s.status, pickupMethod: s.pickupMethod, returnMethod: s.returnMethod,
      })),
    ].map(u => ({ ...u, next: nextStatus(u.status, u.pickupMethod, u.returnMethod) }))
  )

  // 2026-09-03 버그 수정: 형제 유닛이 앵커(row)와 무관하게 개별적으로 이미 결제확인됐거나
  // 만료·취소 등으로 상태가 벗어나 있을 수 있어, canEditProducts/canReassignProductCode
  // (앵커 기준)만으로 버튼을 노출하면 "눌러야만 서버가 거부하는" 눈속임 버튼이 된다.
  // 유닛 자신의 상태까지 함께 확인해 애초에 성공 못 할 버튼은 렌더링하지 않는다.
  function canEditUnit(unit: ProductInfoItem): boolean {
    if (!canEditProducts) return false
    if (!unit.isSibling) return true  // 메인 유닛은 canEditProducts에 이미 자신의 상태가 반영됨
    return unit.status === 'hold' && !unit.paymentConfirmedAt
  }
  function canReassignUnit(unit: ProductInfoItem): boolean {
    if (!canReassignProductCode) return false
    if (!unit.isSibling) return true
    return unit.status === 'hold' || unit.status === 'confirmed'
  }

  interface ProductGroupView {
    key:            string             // parentProductId, 없으면 `single-${item.key}` 폴백
    representative: ProductInfoItem    // 상품명·이미지·카테고리 표시용(그룹당 1회만 표시)
    units:          ProductInfoItem[]  // 실물 유닛(=상품 코드 행) 목록 — 이게 "수량"
  }

  // Stage 4(UX 재수정, 2026-09-03): 동일 부모상품(parentProductId) 기준으로 그룹당 카드 1장만
  // 렌더링 — 이전 버전은 "수량 스텝퍼"만 첫 유닛에 붙이고 나머지 유닛은 여전히 각자 별도
  // info-section 카드로 중복 렌더링해, 수량을 늘릴 때마다 똑같이 생긴 카드가 반복 노출되고
  // 그 새 카드에는 수량 조작 UI 자체가 없는 UX 불일치가 있었음(Stephen 스크린샷으로 발견).
  // 이제 그룹 하나 = 카드 하나, 상품명/이미지/카테고리는 대표 유닛 기준 1회만, "상품 코드"
  // 행만 유닛 수만큼 반복 — "수량"이 곧 그 카드 안의 상품코드 행 개수로 시각적으로 일치한다.
  // parentProductId가 없는 항목(레거시/미확인 데이터)은 각자 단독 그룹으로 폴백(그룹화 안 됨).
  let productGroups = $derived.by(() => {
    const order: string[] = []
    const map = new Map<string, ProductGroupView>()
    for (const item of productInfoItems) {
      const key = item.parentProductId ?? `single-${item.key}`
      let g = map.get(key)
      if (!g) {
        g = { key, representative: item, units: [] }
        map.set(key, g)
        order.push(key)
      }
      g.units.push(item)
    }
    return order.map((k) => map.get(k)!)
  })

  // ─────────────────────────────────────────────────────────────────────────────
  // Stage 4: 상품 편집 핸들러 (canEditProducts / canReassignProductCode)
  // ─────────────────────────────────────────────────────────────────────────────

  function openProductFinder(): void {
    finderModalPurpose = 'product'
    showFinderModal = true
  }

  function openOptionFinder(): void {
    finderModalPurpose = 'option'
    showFinderModal = true
  }

  async function handleFinderSelect(product: FinderSelectedProduct): Promise<void> {
    showFinderModal = false
    if (finderModalPurpose === 'option') {
      const existing = options.find(o => o.option_name === product.name)
      if (existing) {
        await handleOptionQtyChange(existing.id, existing.qty + 1)
      } else {
        await handleAddOption(product)
      }
    } else {
      await handleAddProduct(product)
    }
  }

  async function handleAddProduct(product: FinderSelectedProduct): Promise<void> {
    addingProduct = true
    try {
      const res = await fetch(`/api/cms/reservations/${row.reservation_id}/products`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ product_id: product.id }),
      })
      const d = await res.json() as { success?: boolean; error?: string }
      if (!res.ok || !d.success) {
        csToast.error(d.error ?? '상품 추가에 실패했습니다.')
      } else {
        csToast.success(`${product.name}이(가) 추가됐습니다.`)
        modifiedKeys = new Set([...modifiedKeys, `prod-${product.id}`])
        rentalSiblingsFetchedForId = null  // 형제 목록 강제 재조회
        onrefresh()
      }
    } catch {
      csToast.error('네트워크 오류가 발생했습니다.')
    } finally {
      addingProduct = false
    }
  }

  // 그룹(부모상품 기준)에 재고 유닛 1개 추가 — 상품찾기 모달 재오픈 없이 즉시 상품코드 행 하나를
  // 더 추가한다("수량 증가" = 이 그룹 카드에 상품 코드 행이 하나 더 생기는 것으로 표현).
  function handleGroupQtyIncrease(item: ProductInfoItem): void {
    if (!item.parentProductId) return
    void handleAddProduct({
      id: item.parentProductId,
      name: item.name,
      product_code: null,
      image_url: null,
      price_24h: null,
    })
  }
  // "수량 감소"는 더 이상 그룹 단위 스텝퍼로 존재하지 않는다 — 각 "상품 코드" 행 자체에 붙는
  // 삭제(휴지통) 버튼이 정확히 그 유닛(=그 행)을 대상으로 handleDeleteProduct를 호출한다
  // (아래 템플릿 참고, 어느 유닛을 지울지 관리자가 직접 행 단위로 선택 — 자동으로 "마지막
  // 유닛" 등을 임의로 고르지 않음).

  async function handleAddOption(product: FinderSelectedProduct): Promise<void> {
    addingOption = true
    try {
      const res = await fetch(`/api/cms/reservations/${row.reservation_id}/options`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          option_product_id: product.id,
          option_name: product.name,
          qty: 1,
          unit_price: product.price_24h ?? 0,
        }),
      })
      const d = await res.json() as { success?: boolean; option_id?: number; error?: string }
      if (!res.ok || !d.success) {
        csToast.error(d.error ?? '옵션 추가에 실패했습니다.')
      } else {
        csToast.success(`옵션 ${product.name}이(가) 추가됐습니다.`)
        if (d.option_id != null) modifiedKeys = new Set([...modifiedKeys, `opt-${d.option_id}`])
        optionsFetchedForId = null  // 옵션 목록 강제 재조회
      }
    } catch {
      csToast.error('네트워크 오류가 발생했습니다.')
    } finally {
      addingOption = false
    }
  }

  function handleDeleteProduct(item: ProductInfoItem): void {
    const key = `prod-${item.reservationId}`
    if (deletePendingKeys.has(key)) {
      // 2차 클릭 — 실제 삭제 실행
      clearTimeout(deleteTimers.get(key))
      deleteTimers.delete(key)
      deletePendingKeys = new Set([...deletePendingKeys].filter(k => k !== key))
      doDeleteProduct(item)
    } else {
      // 1차 클릭 — 대기 상태 진입 (4초 후 자동 해제)
      csToast.warning('한 번 더 클릭하면 삭제됩니다.')
      deletePendingKeys = new Set([...deletePendingKeys, key])
      const timer = setTimeout(() => {
        deletePendingKeys = new Set([...deletePendingKeys].filter(k => k !== key))
        deleteTimers.delete(key)
      }, 4000)
      deleteTimers.set(key, timer)
    }
  }

  async function doDeleteProduct(item: ProductInfoItem): Promise<void> {
    const key = `prod-${item.reservationId}`
    deletingKey = key
    try {
      const res = await fetch(`/api/cms/reservations/${row.reservation_id}/products`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target_reservation_id: item.reservationId }),
      })
      const d = await res.json() as { success?: boolean; error?: string }
      if (!res.ok || !d.success) {
        csToast.error(d.error ?? '상품 삭제에 실패했습니다.')
      } else {
        csToast.success(`${item.name}이(가) 삭제됐습니다.`)
        rentalSiblingsFetchedForId = null
        onrefresh()
      }
    } catch {
      csToast.error('네트워크 오류가 발생했습니다.')
    } finally {
      deletingKey = null
    }
  }

  function handleDeleteOption(opt: ReservationOption): void {
    const key = `opt-${opt.id}`
    if (deletePendingKeys.has(key)) {
      clearTimeout(deleteTimers.get(key))
      deleteTimers.delete(key)
      deletePendingKeys = new Set([...deletePendingKeys].filter(k => k !== key))
      doDeleteOption(opt)
    } else {
      csToast.warning('한 번 더 클릭하면 삭제됩니다.')
      deletePendingKeys = new Set([...deletePendingKeys, key])
      const timer = setTimeout(() => {
        deletePendingKeys = new Set([...deletePendingKeys].filter(k => k !== key))
        deleteTimers.delete(key)
      }, 4000)
      deleteTimers.set(key, timer)
    }
  }

  async function doDeleteOption(opt: ReservationOption): Promise<void> {
    const key = `opt-${opt.id}`
    deletingKey = key
    try {
      const res = await fetch(`/api/cms/reservations/${row.reservation_id}/options`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ option_id: opt.id }),
      })
      const d = await res.json() as { success?: boolean; error?: string }
      if (!res.ok || !d.success) {
        csToast.error(d.error ?? '옵션 삭제에 실패했습니다.')
      } else {
        csToast.success(`옵션 ${opt.option_name}이(가) 삭제됐습니다.`)
        optionsFetchedForId = null
      }
    } catch {
      csToast.error('네트워크 오류가 발생했습니다.')
    } finally {
      deletingKey = null
    }
  }

  async function handleOptionQtyChange(optId: number, newQty: number): Promise<void> {
    if (newQty < 1) return
    try {
      const res = await fetch(`/api/cms/reservations/${row.reservation_id}/options`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ option_id: optId, qty: newQty }),
      })
      const d = await res.json() as { success?: boolean; error?: string }
      if (!res.ok || !d.success) {
        csToast.error(d.error ?? '수량 변경에 실패했습니다.')
      } else {
        modifiedKeys = new Set([...modifiedKeys, `opt-${optId}`])
        optionsFetchedForId = null  // 서버 반영 값으로 재조회
      }
    } catch {
      csToast.error('네트워크 오류가 발생했습니다.')
    }
  }

  // 자동 선택 2단계 확인 — 1차 클릭은 대상 코드를 안내하며 무장, 2차 클릭에서 실제 재배정
  let autoPickArmedId = $state<number | null>(null)

  function handleAutoPick(targetReservationId: number): void {
    if (!pickLowestUnit(availableUnits)) return
    if (autoPickArmedId !== targetReservationId) {
      autoPickArmedId = targetReservationId
      return
    }
    const lowest = pickLowestUnit(availableUnits)
    autoPickArmedId = null
    if (lowest) void handleReassign(targetReservationId, lowest.id)
  }

  async function openReassign(targetReservationId: number): Promise<void> {
    autoPickArmedId = null
    if (reassignTargetId === targetReservationId) {
      // 이미 열린 경우 토글 닫기 — 캐시 키도 비워 다시 열 때 가용 재고를 재조회한다
      // (그 사이 다른 예약이 가져간 코드가 낡은 목록에 남지 않게)
      reassignTargetId = null
      availableUnitsFetchedForId = null
      return
    }
    reassignTargetId = targetReservationId
    if (availableUnitsFetchedForId === targetReservationId) return  // 이미 로드된 경우 재사용
    availableUnits = []
    availableUnitsError = null
    availableUnitsLoading = true
    availableUnitsFetchedForId = targetReservationId
    try {
      const res = await fetch(`/api/cms/reservations/${targetReservationId}/available-units`)
      const d = await res.json() as { units?: { id: string; product_code: string | null }[]; error?: string }
      if (availableUnitsFetchedForId === targetReservationId) {
        if (!res.ok) {
          availableUnitsError = d.error ?? '가용 재고를 불러오지 못했습니다.'
        } else {
          availableUnits = d.units ?? []
        }
      }
    } catch {
      if (availableUnitsFetchedForId === targetReservationId) {
        availableUnitsError = '네트워크 오류가 발생했습니다.'
      }
    } finally {
      if (availableUnitsFetchedForId === targetReservationId) availableUnitsLoading = false
    }
  }

  async function handleReassign(targetReservationId: number, newUnitId: string): Promise<void> {
    reassigning = true
    try {
      const res = await fetch(`/api/cms/reservations/${targetReservationId}/products`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ new_unit_id: newUnitId }),
      })
      const d = await res.json() as { success?: boolean; error?: string }
      if (!res.ok || !d.success) {
        csToast.error(d.error ?? '상품코드 재배정에 실패했습니다.')
      } else {
        // 결합 패키지는 서버가 결합상품별 가용 재고도 함께 자동 재배정한다(Migration 653) — 새 배정을 다시 불러온다
        const hadBundles = (bundleAssetsByRes[targetReservationId] ?? []).length > 0
        csToast.success(hadBundles ? '상품코드가 재배정됐습니다. 결합상품 재고도 함께 자동 재배정됐습니다.' : '상품코드가 재배정됐습니다.')
        if (hadBundles) { bundleFetchedIds.add(targetReservationId); void loadBundleAssets(targetReservationId) }
        reassignTargetId = null
        availableUnitsFetchedForId = null
        rentalSiblingsFetchedForId = null
        onrefresh()
      }
    } catch {
      csToast.error('네트워크 오류가 발생했습니다.')
    } finally {
      reassigning = false
    }
  }

  // ── 결합상품 실물 재배정 (Migration 652) — 메인 상품 재배정(openReassign/handleReassign)과 같은 흐름 ──
  let bundleReassignKey      = $state<string | null>(null)   // `${reservationId}:${bundleProductId}`
  let bundleCandidates       = $state<{ id: string; product_code: string | null }[]>([])
  let bundleCandidatesLoading = $state(false)
  let bundleCandidatesError  = $state<string | null>(null)
  let bundleReassigning      = $state(false)
  let bundleAutoPickArmedKey = $state<string | null>(null)

  const bundleKey = (reservationId: number, bundleProductId: string): string => `${reservationId}:${bundleProductId}`

  async function openBundleReassign(reservationId: number, bundleProductId: string): Promise<void> {
    bundleAutoPickArmedKey = null
    const key = bundleKey(reservationId, bundleProductId)
    if (bundleReassignKey === key) { bundleReassignKey = null; return }   // 토글 닫기 — 다시 열 때 재조회
    bundleReassignKey = key
    bundleCandidates = []
    bundleCandidatesError = null
    bundleCandidatesLoading = true
    try {
      const res = await fetch(`/api/cms/reservations/${reservationId}/bundles/available?bundle_product_id=${encodeURIComponent(bundleProductId)}`)
      const d = await res.json() as { units?: { id: string; product_code: string | null }[]; error?: string }
      if (bundleReassignKey === key) {
        if (!res.ok) bundleCandidatesError = d.error ?? '가용 재고를 불러오지 못했습니다.'
        else bundleCandidates = d.units ?? []
      }
    } catch {
      if (bundleReassignKey === key) bundleCandidatesError = '네트워크 오류가 발생했습니다.'
    } finally {
      if (bundleReassignKey === key) bundleCandidatesLoading = false
    }
  }

  async function handleBundleReassign(reservationId: number, bundleProductId: string, newAssetId: string): Promise<void> {
    bundleReassigning = true
    try {
      const res = await fetch(`/api/cms/reservations/${reservationId}/bundles`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bundle_product_id: bundleProductId, new_asset_id: newAssetId }),
      })
      const d = await res.json() as { success?: boolean; error?: string }
      if (!res.ok || !d.success) {
        csToast.error(d.error ?? '결합상품 재배정에 실패했습니다.')
      } else {
        csToast.success('결합상품 재고가 재배정됐습니다.')
        bundleReassignKey = null
        await loadBundleAssets(reservationId)
      }
    } catch {
      csToast.error('네트워크 오류가 발생했습니다.')
    } finally {
      bundleReassigning = false
    }
  }

  // 자동 선택 2단계 확인 — 메인 상품과 동일(1차 클릭 무장, 2차 클릭 실제 재배정)
  function handleBundleAutoPick(reservationId: number, bundleProductId: string): void {
    const lowest = pickLowestUnit(bundleCandidates)
    if (!lowest) return
    const key = bundleKey(reservationId, bundleProductId)
    if (bundleAutoPickArmedKey !== key) { bundleAutoPickArmedKey = key; return }
    bundleAutoPickArmedKey = null
    void handleBundleReassign(reservationId, bundleProductId, lowest.id)
  }

  // ── 옵션상품 실물 재배정 (Migration 654) — 결합상품·메인 재배정과 같은 흐름 ──
  let optionAssetReassignId      = $state<number | null>(null)   // 재배정 줄이 열린 배정 행 id
  let optionCandidates           = $state<{ id: string; product_code: string | null }[]>([])
  let optionCandidatesLoading    = $state(false)
  let optionCandidatesError      = $state<string | null>(null)
  let optionReassigning          = $state(false)
  let optionAutoPickArmedId      = $state<number | null>(null)

  async function openOptionAssetReassign(assetRowId: number): Promise<void> {
    optionAutoPickArmedId = null
    if (optionAssetReassignId === assetRowId) { optionAssetReassignId = null; return }   // 토글 닫기 — 다시 열 때 재조회
    optionAssetReassignId = assetRowId
    optionCandidates = []
    optionCandidatesError = null
    optionCandidatesLoading = true
    try {
      const res = await fetch(`/api/cms/reservations/${row.reservation_id}/options/assets/available?option_asset_id=${assetRowId}`)
      const d = await res.json() as { units?: { id: string; product_code: string | null }[]; error?: string }
      if (optionAssetReassignId === assetRowId) {
        if (!res.ok) optionCandidatesError = d.error ?? '가용 재고를 불러오지 못했습니다.'
        else optionCandidates = d.units ?? []
      }
    } catch {
      if (optionAssetReassignId === assetRowId) optionCandidatesError = '네트워크 오류가 발생했습니다.'
    } finally {
      if (optionAssetReassignId === assetRowId) optionCandidatesLoading = false
    }
  }

  async function handleOptionAssetReassign(assetRowId: number, newAssetId: string): Promise<void> {
    optionReassigning = true
    try {
      const res = await fetch(`/api/cms/reservations/${row.reservation_id}/options/assets`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ option_asset_id: assetRowId, new_asset_id: newAssetId }),
      })
      const d = await res.json() as { success?: boolean; error?: string }
      if (!res.ok || !d.success) {
        csToast.error(d.error ?? '옵션상품 재배정에 실패했습니다.')
      } else {
        csToast.success('옵션상품 재고가 재배정됐습니다.')
        optionAssetReassignId = null
        await loadOptionAssets(row.reservation_id)
      }
    } catch {
      csToast.error('네트워크 오류가 발생했습니다.')
    } finally {
      optionReassigning = false
    }
  }

  // 자동 선택 2단계 확인 — 메인·결합상품과 동일(1차 클릭 무장, 2차 클릭 실제 재배정)
  function handleOptionAutoPick(assetRowId: number): void {
    const lowest = pickLowestUnit(optionCandidates)
    if (!lowest) return
    if (optionAutoPickArmedId !== assetRowId) { optionAutoPickArmedId = assetRowId; return }
    optionAutoPickArmedId = null
    void handleOptionAssetReassign(assetRowId, lowest.id)
  }

  const STATUS_LABEL: Record<string, string> = {
    pending: '접수', draft: '임시', hold: '신청대기', confirmed: '계약완료',
    shipped: '출고중', in_use: '대여중', return_requested: '반납요청',
    returned: '반납완료', completed: '완료', cancelled: '취소', damage_claimed: '파손신고',
    // expired(HOLD 30분 자동만료) — 2026-09-10 추가. /cms/reservation '취소' 탭이
    // status IN ('cancelled','expired')를 함께 보여주는데(2026-09-09), 목록 화면
    // (+page.svelte STATUS_LABEL)에는 이미 있었으나 이 패널 자체 맵에는 누락돼 있어
    // 상세 패널에서만 원문 'expired'가 그대로 노출되던 결함.
    expired: '만료됨',
  }

  // 취소·환불(2026-10-14): 결제까지 끝난 뒤 취소돼 PG 환불이 완료된 예약만 '취소·환불', 결제 전에 취소된 예약은 그대로 '취소'
  // (row.payment_status = 주문의 최근 결제 상태 — 환불 완료 시 'cancelled', 환불 실패·미환불은 'done'이라 '취소'로 남는다)
  let rowStatusLabel = $derived(
    row.status === 'cancelled' && row.payment_status === 'cancelled' ? '취소·환불' : (STATUS_LABEL[row.status] ?? row.status),
  )

  // 배송지 주소를 받는 방식(택배류·퀵) — 대여 방법 영역에 수령·반납 주소 행을 둔다(값이 없으면 '-').
  // ⛔ 방문·무인보관함은 행을 두지 않는다: 장바구니가 이 방식에서도 '고객 주소 정보'(계약서 {{주소}} 정본)를 받아 pickup_address_* 에 저장하지만 이는 고객 본인 주소이지 수령·반납 주소가 아니다(2026-11-10 오표시 수정)
  const ADDRESS_METHODS = new Set(['delivery', 'crazydelivery', 'epost', 'quick'])

  const PICKUP_LABELS: Record<string, string> = {
    crazydelivery: '크레이지샷 배송',
    quick:         '당일퀵 배송',
    locker:        '무인 보관함',
    visit:         '본점 방문수령',
    epost:         '택배',
    airport:       '공항 수령',
  }

  // 주문정보 탭의 수령·반납 배지 — 대여정보 탭과 같은 이름·배송형 기준을 쓴다
  function methodInfo(method: string | null | undefined, point: string | null | undefined): { label: string; needsAddress: boolean } | null {
    if (!method) return null
    return { label: `${PICKUP_LABELS[method] ?? method}${point ? ` (${point})` : ''}`, needsAddress: ADDRESS_METHODS.has(method) }
  }

  const PAYMENT_METHOD_LABELS: Record<string, string> = {
    card:              '신용카드',
    virtualAccount:    '가상계좌',
    transfer:          '계좌이체',
    mobilePhone:       '휴대폰 결제',
    giftCertificate:   '상품권',
    easyPay:           '간편결제',
  }

  // 2026-08-31: row.payment_status(Migration 387부터 payment_transactions.status 그대로
  // 노출)를 영문 원문 대신 한글로 표시 — 다른 라벨맵과 동일 원칙.
  const PAYMENT_STATUS_LABELS: Record<string, string> = {
    pending:           '결제 대기',
    done:              '결제완료',
    cancelled:         '환불완료',
    partial_cancelled: '부분환불',
    failed:            '결제실패',
  }

  // expired(HOLD 30분 자동만료) 추가(2026-09-10) — 누락 시 이미 죽은(재고 해제된)
  // 예약에 "예약 취소" 버튼이 그대로 노출되고, 클릭하면 update_reservation_status RPC가
  // (자체 종료상태 체크에도 expired가 빠져 있어) expired→cancelled 전환을 실제로
  // 허용해버리는 결함으로 이어졌다 — RPC 쪽도 Migration #485로 동일하게 보강.
  const TERMINAL = new Set(['completed', 'cancelled', 'damage_claimed', 'expired'])

  // §9 게이팅 완료 후 승인이력 표시 대상 상태 (rental-lifecycle.md 전체 상태 머신 기준)
  const APPROVAL_HISTORY_STATUSES = new Set([
    'confirmed', 'shipped', 'in_use', 'return_requested', 'returned', 'completed', 'damage_claimed',
  ])

  // 승인 이력 3단계 파생값 (Q3 확정 — "전자계약 서명 완료 → 결제 확인 → 승인확정" 고정 순서)
  // 각 단계는 완료 시각이 있을 때만 표시 — 서명/결제 완료 순서와 무관하게 화면 표시 순서는 고정
  let approvalSignedAt   = $derived(row.customer_signed_at ?? row.auto_signed_at ?? null)
  let approvalPaymentAt  = $derived(row.payment_confirmed_at ?? null)
  let approvalConfirmedAt = $derived.by((): string | null => {
    if (!APPROVAL_HISTORY_STATUSES.has(row.status)) return null
    // try_confirm_reservation이 BOTH 서명+결제를 만족했을 때만 실행됨 — 두 값 중 더 늦은 시각
    const candidates = ([approvalSignedAt, approvalPaymentAt] as (string | null)[])
      .filter((v): v is string => v != null)
    // RSV-C-C1: 서명·결제 둘 다 완료(candidates.length === 2)일 때만 승인확정 시각 표시.
    // 하나만 있을 때는 아직 승인 완료 조건 미충족 — null 반환으로 "승인확정" 행 미노출.
    if (candidates.length !== 2) return null
    return [...candidates].sort().at(-1) ?? null
  })
  let hasApprovalHistory = $derived(
    approvalSignedAt !== null || approvalPaymentAt !== null || approvalConfirmedAt !== null,
  )

  function isTerminal(s: string): boolean { return TERMINAL.has(s) }

  function formatDate(dt: string | null): string {
    if (!dt) return '-'
    return dt.slice(0, 10)
  }

  function formatDateTime(dt: string | null): string {
    if (!dt) return '-'
    return new Date(dt).toLocaleString('ko-KR', {
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit',
    })
  }

  function formatAmount(n: number | null): string {
    if (n == null) return '-'
    return n.toLocaleString('ko-KR') + '원'
  }

  // contract-data/+server.ts formatVatAmount()와 동일한 "포함가 역산" 공식 재사용 —
  // 이미 부가세가 포함된 가격에서 안내용으로만 얼마가 포함돼 있었는지 역산(합계에 더하지 않음).
  function calcVatIncluded(netBeforeVat: number): number {
    return Math.round(netBeforeVat - netBeforeVat / 1.1)
  }

  function gradeLabel(g: string): string { return g?.toUpperCase() ?? '-' }

  // 카드 승인번호 — Toss 응답의 card.approveNo (카드 결제가 아니면 없음)
  function cardApprovalNumber(detail: PaymentDetail | null): string {
    const card = detail?.toss_response?.card as Record<string, unknown> | undefined
    const approveNo = card?.approveNo
    return typeof approveNo === 'string' && approveNo ? approveNo : '-'
  }

  function reservationCode(): string {
    // 임시예약(draft)은 예약코드가 없다 — 예약신청 제출 시 주문 단위 통합 코드가 한 번만 발행된다(QR도 만들지 않음)
    if (row.status === 'draft') return ''
    return row.reservation_code ?? `CZ-${String(row.reservation_id).padStart(5, '0')}`
  }

  // 예약 QR — ProductDetailPanel.svelte renderQR/downloadQR과 동일 패턴(qrcode 패키지,
  // 콘텐츠는 예약코드 원문 텍스트 그대로 — products.md §2-4와 동일 철학, 링크 아님)
  let reservationQrCanvasEl = $state<HTMLCanvasElement | null>(null)

  $effect(() => {
    const canvas = reservationQrCanvasEl
    const code = reservationCode()
    if (!canvas || !code) return
    renderQrToCanvas(canvas, code)
  })

  function downloadReservationQR() {
    if (!reservationQrCanvasEl) return
    const code = reservationCode()
    downloadQrWithLabel(reservationQrCanvasEl, null, `qr-${code}.png`)
  }

  // 수동 채팅 알림 버튼 — 대여 단계 전체에 걸쳐 모두 노출하고, 해당 단계에서만 활성화한다(2026-10-16, Stephen 확정).
  // 서버(rentals/+page.server.ts sendChatNotify)가 같은 단계 규칙(NOTIFY_ALLOWED_STATUSES)을 다시 검사한다.
  // return_remind = 반납 요청(사진 등록 링크 카드) / return_registration = 반납 방법 선택 카드(대여중 이후엔 고객 쪽 만료 표시).
  const NOTIFY_BUTTONS: ReadonlyArray<{ type: string; label: string; statuses: readonly string[]; stageHint: string }> = [
    { type: 'shipment_notify',     label: '배송알림 발송',  statuses: ['confirmed'],                      stageHint: '계약완료 단계에서 사용할 수 있어요' },
    { type: 'return_remind',       label: '반납 요청',       statuses: ['in_use', 'return_requested'],     stageHint: '대여중·반납접수 단계에서 사용할 수 있어요' },
    { type: 'return_registration', label: '반납 정보 요청',  statuses: ['return_requested'],               stageHint: '반납접수 단계에서 사용할 수 있어요' },
  ]
  // 예약 단계(hold·draft·pending)는 예약승인·취소 버튼이 이 자리를 쓰므로 제외. 종료 상태(완료·취소 등)에서는 모든 알림 버튼을 비활성으로 보여준다.
  const NOTIFY_VISIBLE = $derived(!['hold', 'draft', 'pending'].includes(row.status))

  // ── 운송장 정보 (lazy-fetch, rental 탭 오픈 시 조회) ──────────────────────
  let trackingFetchedForId = $state<number | null>(null)
  let trackingNumber       = $state('')
  let trackingCourierCode  = $state('')
  let trackingLoading      = $state(false)
  let trackingSaving       = $state(false)
  let trackingError        = $state<string | null>(null)
  // 수동 운송장 영역 노출 여부 — 수령방식이 배송형일 때만 true(2026-10-27). null=확인 전(숨김), 응답에 값이 없거나 조회 실패면 true(fail-open)
  let trackingApplicable   = $state<boolean | null>(null)

  $effect(() => {
    if (activeTab !== 'rental') return
    if (trackingLoading) return
    if (trackingFetchedForId === row.reservation_id) return

    const id = row.reservation_id
    trackingFetchedForId = id
    trackingNumber       = ''
    trackingCourierCode  = ''
    trackingError        = null
    trackingApplicable   = null
    trackingLoading      = true

    fetch(`/api/cms/reservations/${id}/tracking`)
      .then(r => r.json())
      .then((d: { tracking_number: string | null; courier_code: string | null; tracking_applicable?: boolean }) => {
        if (trackingFetchedForId === id) {
          trackingNumber      = d.tracking_number ?? ''
          trackingCourierCode = d.courier_code    ?? ''
          trackingApplicable  = d.tracking_applicable === false ? false : true
          trackingLoading     = false
        }
      })
      .catch(() => {
        if (trackingFetchedForId === id) {
          trackingError   = '운송장 정보를 불러오지 못했습니다.'
          trackingApplicable = true
          trackingLoading = false
        }
      })
  })

  async function saveTracking(): Promise<void> {
    trackingSaving = true
    trackingError  = null
    // 앞뒤 공백은 입력칸에서도 바로 지워 저장 결과와 화면 값이 같게 한다(서버도 같은 규칙으로 지운다)
    trackingNumber      = trackingNumber.trim()
    trackingCourierCode = trackingCourierCode.trim()
    try {
      const res = await fetch(`/api/cms/reservations/${row.reservation_id}/tracking`, {
        method:  'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          tracking_number: trackingNumber  || null,
          courier_code:    trackingCourierCode || null,
        }),
      })
      if (!res.ok) {
        const d = await res.json().catch(() => ({})) as { error?: string; message?: string }
        trackingError = d.error ?? d.message ?? '저장에 실패했습니다.'
      } else {
        const d = await res.json().catch(() => ({})) as { notified?: boolean }
        // 새 번호가 등록·변경된 때만 고객에게 안내가 나간다 — 빈 값 저장·같은 번호 재저장은 저장만 된다
        csToast.success(
          d.notified === false
            ? (trackingNumber ? '운송장 정보가 저장되었습니다. (같은 번호라 고객 안내는 다시 보내지 않았어요)' : '운송장 정보가 저장되었습니다. (번호가 없어 고객 안내는 보내지 않았어요)')
            : '운송장 정보가 저장되었습니다. 고객에게 안내가 발송됩니다.'
        )
        // Stage 4 QA 수정: onrefresh() 없으면 row.tracking_number가 stale해
        // canReassignProductCode(재배정 버튼 노출 게이트)가 저장 직후에도 그대로 true로 남아있음.
        onrefresh()
      }
    } catch {
      trackingError = '저장 중 오류가 발생했습니다.'
    } finally {
      trackingSaving = false
    }
  }

  // ── 두발히어로 배송 자동화 상태 (rental 탭 오픈 시 lazy-fetch) ──────────────────
  // DHERO_STATUS_LABEL은 $lib/utils/dheroLabels에서 import (단일 정의 — MEDIUM-2 수정 2026-08-25)
  // 클라이언트 측 중복 정의(PDF 스펙과 다른 잘못된 매핑값 포함)는 제거됨.

  interface DheroInfo {
    bookId:                  string
    status:                  number
    statusText?:             string | null
    deliveryRiderName?:      string | null
    deliveryRiderMobile?:    string | null
    placePageUrl?:           string | null
    sentBackReason?:         string | null
    lostReason?:             string | null
    canceledAt?:             string | null   // 두발히어로 쪽 취소일시(취소돼도 status 코드는 그대로라 이 값으로만 판단)
    canceledReason?:         string | null
    delayedDeliveries?:      Array<{ reason: string; delayedDate?: string; [key: string]: unknown }> | null
    pickupScheduledAt?:      string | null
    deliveryCompletedAt?:    string | null
    [key: string]: unknown
  }

  let dheroFetchedForId  = $state<number | null>(null)
  let dheroLoading       = $state(false)
  let isDheroMethod      = $state(false)  // 두발히어로 연동 대상 방식(is_dhero_integration, Migration #772)
  let dheroData          = $state<DheroInfo | null>(null)
  let returnDheroData    = $state<DheroInfo | null>(null)  // 반납 leg 조회 결과 (보완 1)
  let dheroError         = $state<string | null>(null)
  let dheroCourierCode   = $state<string | null>(null)  // dhero GET 응답의 courier_code (P3 Issue #4)
  let dheroBookLoading   = $state(false)  // 배송접수 POST 진행 중
  let dheroBookError     = $state<string | null>(null)
  let dheroCancelLoading = $state(false)
  let dheroCancelError   = $state<string | null>(null)
  let dheroReturnLoading = $state(false)
  let dheroReturnError   = $state<string | null>(null)
  // 두발히어로 쪽에서 취소된 접수 — 취소 정보를 보여주고 재접수(새 접수번호)를 허용한다(2026-10-27)
  let dheroCanceled      = $derived(isDheroCanceled(dheroData))
  // get_rental_list RPC는 courier_code·dhero_meta를 반환하지 않으므로 비동기로 받아온 값을 조합한다
  // dheroCourierCode = dhero GET에서 받은 d.reservation.courierCode (저장된 값)
  // m-2(보완 4): trackingCourierCode(입력바인딩, 미저장) 를 fallback 으로 쓰지 않는다 — 저장된 값만 신뢰
  //
  // 보완 1: return_requested 상태일 때 반납 leg 데이터(returnDheroData)를 사용
  //   - returnDheroData.bookId === dhero_return_book_id → 검증 통과 → 올바른 단계 표시
  //   - returnDheroData가 null(아직 GET 결과 없음)이면 dheroData 로 폴백 → 기존 접수(index 0) 유지
  //   - 상태 코드의 row.dhero_status_code 폴백은 조회 전·조회 실패 때 DB에 저장된 마지막 값을 보여주기 위한 것이며,
  //     dheroJourneyStage 가 meta.bookId ≠ 반납번호이면 index 0 으로 고정하므로 반출 leg 값이 반납 단계로 오판되지 않는다
  let cmsJourneyDheroStage = $derived(dheroJourneyStage({
    courierCode:     dheroCourierCode,  // m-2 보완 4: 저장된 값만 사용 (trackingCourierCode 폴백 제거)
    dheroStatusCode: row.status === 'return_requested'
      ? (returnDheroData?.status ?? row.dhero_status_code ?? null)
      : (row.dhero_status_code ?? null),
    dheroMeta:       row.status === 'return_requested' ? returnDheroData : dheroData,
    ...(row.status === 'return_requested' ? { returnBookId: row.dhero_return_book_id ?? null } : {}),
  }))

  $effect(() => {
    if (activeTab !== 'rental') return
    if (!canManagePaymentAndLocker) return  // dhero API는 매니저 이상 전용(403) — 파트너는 요청 자체를 생략
    if (dheroLoading) return
    if (dheroFetchedForId === row.reservation_id) return

    const id = row.reservation_id
    dheroFetchedForId = id
    dheroData         = null
    returnDheroData   = null
    dheroError        = null
    isDheroMethod     = false
    dheroCourierCode  = null
    dheroLoading      = true

    fetch(`/api/cms/reservations/${id}/dhero`)
      .then(r => r.json())
      .then((d: { dhero: DheroInfo | null; returnDhero?: DheroInfo | null; is_dhero_integration?: boolean; dhero_error?: { message: string }; reservation?: { courierCode?: string | null } }) => {
        if (dheroFetchedForId === id) {
          isDheroMethod    = d.is_dhero_integration ?? false
          dheroData       = d.dhero ?? null
          returnDheroData  = d.returnDhero ?? null  // 보완 1: 반납 leg 조회 결과
          dheroError      = d.dhero_error?.message ?? null
          dheroCourierCode = d.reservation?.courierCode ?? null
          dheroLoading    = false
        }
      })
      .catch(() => {
        if (dheroFetchedForId === id) {
          dheroLoading = false
        }
      })
  })

  async function refreshDheroStatus(): Promise<void> {
    dheroFetchedForId = null  // 재-fetch 강제
    // 다음 $effect 실행을 위해 상태 초기화
    dheroData        = null
    returnDheroData  = null
    dheroError       = null
    dheroCourierCode = null
  }

  // ── 반출중 단계의 [배송완료 확인] — 두발히어로 자동 접수 건은 자동 전환(10분 조회)에 맡기고, 자동으로 안 넘어간 경우에만 노출(2026-11-18, Stephen 확정) ──
  // 판정은 목록 행 값만 쓴다(대여정보 탭을 열지 않아도 동작): 두발히어로가 저장한 접수(번호·동기화 시각 있음, 라벨이 '취소' 아님)면 두발히어로 연동 건이다.
  //  · 연동 건: 배송완료(5)가 기록됐는데 아직 반출중이거나, 마지막 동기화가 30분 넘게 멈춘 경우에만 버튼을 보여 두발히어로를 직접 조회한다(조회 결과가 배송완료일 때만 대여중으로 전환).
  //  · 그 외(타 택배사·방문·취소된 접수 등 조회할 API가 없는 건): 기존처럼 관리자가 바로 전환한다.
  const DHERO_SYNC_STALE_MS = 30 * 60 * 1000
  let dheroDeliveryCheckLoading = $state(false)
  // 출고중 하단 버튼이 가리키는 상품 — 방문·배송이 섞인 주문은 고객을 기다리는 방문 상품이 먼저, 없으면 남은 배송 상품(서버 planOrderTransition 과 같은 규칙)
  const actionUnit = $derived.by(() => {
    const own = {
      reservationId: row.reservation_id, status: row.own_status ?? row.status, pickupMethod: row.pickup_method,
      trackingNumber: row.tracking_number, dheroSyncedAt: row.dhero_synced_at, dheroStatus: row.dhero_status, dheroStatusCode: row.dhero_status_code,
    }
    if (!isMultiOrder || row.status !== 'shipped') return own
    const shipped = [own, ...rentalSiblings].filter((u) => u.status === 'shipped')
    return shipped.find((u) => u.pickupMethod === 'visit') ?? shipped[0] ?? own
  })
  const actionPickupMethod = $derived(actionUnit.pickupMethod)
  // 여러 상품 주문은 형제 상품의 단계를 알아야 어느 상품을 넘길지 정할 수 있다 — 읽는 중이거나 못 읽었으면 출고중 버튼으로 단계를 바꾸지 않는다
  const shippedNeedsSiblings = $derived(isMultiOrder && row.status === 'shipped')
  const siblingsPending = $derived(shippedNeedsSiblings && (rentalSiblingsLoading || rentalSiblingsFetchedForId !== row.reservation_id))
  const siblingsFailed = $derived(shippedNeedsSiblings && !siblingsPending && rentalSiblingsError !== null)
  // 예약취소는 수령 방식과 무관하게 출고중(고객 수령 전)까지 열어 둔다(2026-12-23, Stephen 확정). 주문 전체 환불이라 상품마다 따로 판정하고,
  // 여러 상품 주문은 형제 단계를 읽는 동안 잠근다(읽지 못하면 서버 cancelLockGuard 가 판정한다).
  const cancelSiblingsPending = $derived(isMultiOrder && (rentalSiblingsLoading || rentalSiblingsFetchedForId !== row.reservation_id))
  // 예약변경은 방문 수령도 출고중부터 잠근다. row.status(주문 상태)는 대표 상품이 취소된 주문의 형제 조회가 실패했을 때를 위해 함께 본다.
  const changeLocked = $derived(cancelSiblingsPending || isAdminChangeLocked(row.status) || lifecycleUnits.some(u => isAdminChangeLocked(u.status)))
  const cancelLocked = $derived(cancelSiblingsPending || lifecycleUnits.some(u => isAdminCancelLocked(u.status)))
  const dheroManagedShipped = $derived(
    row.status === 'shipped' && !siblingsFailed && actionPickupMethod !== 'visit' &&
    !!actionUnit.trackingNumber && !!actionUnit.dheroSyncedAt && actionUnit.dheroStatus !== '취소'
  )
  const dheroDeliveryCheckNeeded = $derived(
    dheroManagedShipped && (
      actionUnit.dheroStatusCode === 5 ||
      (Date.now() - new Date(actionUnit.dheroSyncedAt as string).getTime() > DHERO_SYNC_STALE_MS)
    )
  )

  async function checkDheroDeliveryManually(): Promise<void> {
    dheroDeliveryCheckLoading = true
    try {
      const res = await fetch(`/api/cms/reservations/${actionUnit.reservationId}/dhero`)
      const d = await res.json() as { dhero?: DheroInfo | null; dhero_error?: { message: string }; status_after?: string | null; error?: string }
      if (!res.ok) { csToast.error(d.error ?? '두발히어로 상태를 확인하지 못했습니다.'); return }
      if (d.dhero_error) { csToast.error(`두발히어로 상태를 확인하지 못했습니다: ${d.dhero_error.message}`); return }
      const code = d.dhero?.status
      if (code === 5 && d.status_after && d.status_after !== 'shipped') {
        csToast.success('배송완료를 확인해 대여중으로 전환했습니다.')
      } else if (code === 5) {
        csToast.warning('두발히어로는 배송완료이지만 대여중 전환이 되지 않았습니다. 잠시 후 다시 확인해 주세요.')
      } else {
        const label = d.dhero ? (DHERO_STATUS_LABEL[d.dhero.status] ?? String(d.dhero.status)) : '확인 불가'
        csToast.warning(`두발히어로 현재 상태는 '${label}'로 아직 배송완료가 아닙니다.`)
      }
      rentalSiblingsFetchedForId = null
      dheroFetchedForId = null
      onrefresh()
    } catch {
      csToast.error('두발히어로 상태 확인 중 오류가 발생했습니다.')
    } finally {
      dheroDeliveryCheckLoading = false
    }
  }

  async function registerDheroDelivery(): Promise<void> {
    dheroBookLoading = true
    dheroBookError   = null
    try {
      const res = await fetch(`/api/cms/reservations/${row.reservation_id}/dhero`, {
        method:  'POST',
        headers: { 'content-type': 'application/json' },
      })
      const d = await res.json() as { ok?: boolean; bookId?: string; dhero_error?: { message: string }; error?: string }
      if (res.ok && d.ok) {
        csToast.success('두발히어로 배송이 접수되었습니다.')
        dheroFetchedForId = null  // 재-fetch 강제
        onrefresh()
      } else {
        dheroBookError = d.dhero_error?.message ?? d.error ?? '배송접수에 실패했습니다.'
      }
    } catch {
      dheroBookError = '배송접수 중 오류가 발생했습니다.'
    } finally {
      dheroBookLoading = false
    }
  }

  async function cancelDheroDelivery(): Promise<void> {
    if (!confirm('두발히어로 배송을 취소하시겠습니까?')) return
    dheroCancelLoading = true
    dheroCancelError   = null
    try {
      const res = await fetch(`/api/cms/reservations/${row.reservation_id}/dhero/cancel`, {
        method: 'PUT',
      })
      const d = await res.json() as { ok?: boolean; dhero_cancel_failed?: boolean; dhero_skipped?: boolean; error?: string; dhero_error?: { message: string } }
      if (d.dhero_cancel_failed) {
        dheroCancelError = '두발히어로에서 이미 배차된 건은 취소할 수 없습니다.'
      } else if (!res.ok) {
        dheroCancelError = d.error ?? d.dhero_error?.message ?? '취소에 실패했습니다.'
      } else if (d.dhero_skipped) {
        csToast.info('다른 택배사 운송장이라 두발히어로 취소 대상이 아닙니다.')
        dheroFetchedForId = null
        onrefresh()
      } else {
        csToast.success('배송이 취소되었습니다.')
        dheroFetchedForId = null
        onrefresh()
      }
    } catch {
      dheroCancelError = '취소 중 오류가 발생했습니다.'
    } finally {
      dheroCancelLoading = false
    }
  }

  async function registerDheroReturn(): Promise<void> {
    const bookId = row.tracking_number
    if (!bookId) {
      csToast.error('접수된 배송이 없어 반송 등록을 할 수 없습니다.')
      return
    }
    dheroReturnLoading = true
    dheroReturnError   = null
    try {
      const res = await fetch(`/api/cms/reservations/${row.reservation_id}/dhero/return`, {
        method:  'POST',
        headers: { 'content-type': 'application/json' },
      })
      const d = await res.json() as { ok?: boolean; returnBookId?: string; error?: string; dhero_error?: { message: string } }
      if (res.ok && d.ok) {
        csToast.success('반송 등록이 완료되었습니다.')
        dheroFetchedForId = null
        onrefresh()
      } else {
        dheroReturnError = d.error ?? d.dhero_error?.message ?? '반송 등록에 실패했습니다.'
      }
    } catch {
      dheroReturnError = '반송 등록 중 오류가 발생했습니다.'
    } finally {
      dheroReturnLoading = false
    }
  }

  // ── 무인보관함 비밀번호 (lazy-fetch, rental 탭 오픈 시 조회, manager 이상만) ──────────
  let lockerPwFetchedForId = $state<number | null>(null)
  let lockerPassword       = $state('')
  let lockerNumber         = $state('')   // 무인함 번호(Migration 678) — 비밀번호와 함께 필수
  // 안내 발송 대상 콤보([수령]·[반납], Migration #787) — 관리자가 직접 고른다. 둘 다 꺼져 있으면 [배정 확정]·[시범 발송] 비활성
  let lockerLegPickup      = $state(false)
  let lockerLegReturn      = $state(false)
  const lockerLegs = $derived(legsFromSelection(lockerLegPickup, lockerLegReturn))
  let lockerPwLoading      = $state(false)
  let lockerPwSaving       = $state(false)
  let lockerPwError        = $state<string | null>(null)

  $effect(() => {
    if (activeTab !== 'rental') return
    if (!showLockerPasswordField) return
    if (lockerPwLoading) return
    if (lockerPwFetchedForId === row.reservation_id) return

    const id = row.reservation_id
    lockerPwFetchedForId = id
    lockerPassword       = ''
    lockerNumber         = ''
    lockerLegPickup      = false
    lockerLegReturn      = false
    lockerPwError        = null
    lockerPwLoading      = true

    fetch(`/api/cms/reservations/${id}/locker-password`)
      .then(r => r.json())
      .then((d: { locker_password: string | null; locker_number?: string | null; locker_guide_legs?: string | null }) => {
        if (lockerPwFetchedForId === id) {
          lockerPassword  = d.locker_password ?? ''
          lockerNumber    = d.locker_number ?? ''
          const sel = selectionFromLegs(d.locker_guide_legs)
          lockerLegPickup = sel.pickup
          lockerLegReturn = sel.return
          lockerPwLoading = false
          // 방문·퀵 예약을 처음 열었는데 무인보관함 정보가 아직 없으면 설정 안내(같은 예약은 패널을 다시 열 때까지 1회)
          // 보기 전용(모바일)은 설정 입력칸이 없으므로 안내하지 않는다(sp3 MINOR-2)
          if (!lockerPassword.trim() && !lockerPwClosed && !lockerReadOnly) {
            csToast.warning('무인보관함 정보를 설정해주세요.', { id: 'locker-setup-needed' })
          }
        }
      })
      .catch(() => {
        if (lockerPwFetchedForId === id) {
          lockerPwError   = '비밀번호 정보를 불러오지 못했습니다.'
          lockerPwLoading = false
        }
      })
  })

  async function saveLockerPassword(): Promise<void> {
    lockerPwSaving = true
    lockerPwError  = null
    try {
      const res = await fetch(`/api/cms/reservations/${row.reservation_id}/locker-password`, {
        method:  'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ locker_password: lockerPassword || null, locker_number: lockerNumber || null, locker_guide_legs: lockerLegs }),
      })
      if (!res.ok) {
        // SvelteKit error()는 {message}로, json({error})는 {error}로 응답 — 둘 다 읽어 실제 사유(예: 숫자 4~6자리)를 보여준다
        const d = await res.json().catch(() => ({})) as { error?: string; message?: string }
        if (res.status >= 500) {
          // 서버·DB 쪽 오류(RPC 실패 등 500대 응답) — 사용자가 고칠 수 없는 장애라 확인 요청으로 안내한다(2026-10-23)
          lockerPwError = '서버 또는 DB 장애 확인 요청'
        } else {
          lockerPwError = d.error ?? d.message ?? '저장에 실패했습니다.'
        }
        csToast.error(lockerPwError)
      } else {
        csToast.success('무인보관함 비밀번호가 저장되었습니다.')
        // 배정 확정과 함께 고객에게 '무인보관함 이용안내' 푸시+문자가 실제로 나간 경우에만 알린다(2026-11-12, Stephen)
        const saved = await res.json().catch(() => ({})) as { assign_notice?: string | null }
        if (saved.assign_notice === 'sent') csToast.success("'무인보관함 이용안내' 알림이 발송되었습니다.")
      }
    } catch {
      // 요청이 서버 응답을 받기 전에 끊긴 경우(네트워크 단락) — 서버 오류와 구분해 안내한다(2026-10-23)
      lockerPwError = '네트워크 장애 확인 요청'
      csToast.warning(lockerPwError)
    } finally {
      lockerPwSaving = false
    }
  }

  // 시범 발송 — 회사 테스트폰으로 자동 발송과 같은 문구를 실제 발송하고, 발송 문구·시각을 그대로 보여준다
  let lockerTestSending = $state(false)
  let lockerTestResult  = $state<{ message: string; sent_at: string; to_masked: string } | null>(null)
  let lockerTestResultFor = $state<number | null>(null)

  async function sendLockerTest(): Promise<void> {
    if (lockerTestSending) return
    lockerTestSending = true
    lockerPwError = null
    try {
      const res = await fetch(`/api/cms/reservations/${row.reservation_id}/locker-password/test-send`, {
        method:  'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ locker_password: lockerPassword || null, locker_number: lockerNumber || null, locker_guide_legs: lockerLegs }),
      })
      const d = await res.json().catch(() => ({})) as { error?: string; message?: string; sent_at?: string; to_masked?: string }
      if (!res.ok || !d.message || !d.sent_at) {
        lockerPwError = d.error ?? '시범 발송에 실패했습니다.'
        csToast.error(lockerPwError)
      } else {
        lockerTestResult = { message: d.message, sent_at: d.sent_at, to_masked: d.to_masked ?? '' }
        lockerTestResultFor = row.reservation_id
        csToast.success('시범 발송이 완료되었습니다.')
      }
    } catch {
      lockerPwError = '시범 발송 중 오류가 발생했습니다.'
    } finally {
      lockerTestSending = false
    }
  }

  function formatKstDateTime(iso: string): string {
    return new Date(iso).toLocaleString('ko-KR', {
      timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    })
  }

  // 중복 발송 가드 — 5분 내 동일 알림 발송 이력 추적 (세션 내 휘발, 새로고침 시 초기화)
  const RECENT_NOTIFY_TTL_MS = 5 * 60 * 1000
  let lastSentMap = $state<Map<string, number>>(new Map())

  function notifySentKey(rid: number, type: string): string {
    return `${rid}:${type}`
  }

  function markNotifySent(rid: number, type: string): void {
    const key = notifySentKey(rid, type)
    lastSentMap = new Map(lastSentMap).set(key, Date.now())
  }

  function wasRecentlySent(rid: number, type: string): boolean {
    const ts = lastSentMap.get(notifySentKey(rid, type))
    return ts != null && Date.now() - ts < RECENT_NOTIFY_TTL_MS
  }

  // 승인하기·거부 — 패널 헤더와 하단 액션 영역이 같은 동작을 공유한다(헤더에 중복 배치, 2026-10-15)
  // '예약승인' 버튼 상태(2026-10-15) — 자동발행 표준양식이 켜져 있을 때만 단계별로 바뀐다(꺼져 있으면 기존 '예약승인' 그대로).
  //   done: 계약서가 이미 고객에게 발송됨 → '승인완료' / waiting: 서류 승인 대기·등록요청 발송 후 대기 → '승인대기' / ready: '예약승인'
  let approveRequestedLocally = $state(false)
  $effect(() => { void row.reservation_id; approveRequestedLocally = false })
  const approveState = $derived.by((): 'ready' | 'waiting' | 'done' => {
    if (!(row.status === 'hold' && !isRentalView)) return 'ready'
    // 승인완료 = 예약승인을 실행했거나(approved_at, Migration #719) 계약서가 이미 고객에게 발송된 예약
    if (row.signing_sent_at || customerDocs?.approved) return 'done'
    if (customerDocs?.gate === 'approved') return 'ready'
    // 예약승인을 눌러 서류 승인을 기다리는 예약만 '승인대기'(DB 표식 approve_requested_at 또는 방금 누른 화면 상태) — 누르지 않은 예약은 '예약승인'을 눌러 요청할 수 있어야 한다
    return customerDocs?.approveRequested || approveRequestedLocally ? 'waiting' : 'ready'
  })
  // 계약서 탭 발행·발송 잠금 — 예약승인 전(신청대기·예약현황)에는 전자계약을 발행·발송할 수 없다. 서류 상태 조회 전(null)에는 잠그지 않는다.
  // approvalTracking=false(승인 시각 컬럼이 없는 환경)면 잠그지 않는다 — 마이그레이션 미적용 때 계약서를 못 보내는 일 방지
  const contractApprovalLocked = $derived(row.status === 'hold' && !isRentalView && customerDocs !== null && customerDocs.approvalTracking !== false && approveState !== 'done')
  const approveLabel = $derived(approveState === 'done' ? '승인완료' : approveState === 'waiting' ? '승인대기' : '예약승인')

  const approveEnhance: SubmitFunction = () => {
    isSubmitting = true
    return async ({ result, update }) => {
      isSubmitting = false
      let keepPanelOpen = false
      if (result.type === 'success') {
        customerDocsFetchedKey = null // 승인 상태(approved_at·표식)가 바뀌었으니 목록 새로고침 때 서류 상태를 다시 조회한다
        const d = (result.data ?? {}) as { contractIssued?: boolean; contractSkipped?: string; contractExists?: boolean; identityRequested?: boolean; identityRequestSent?: boolean; identityPending?: boolean; contractNotIssued?: boolean; approvedManual?: boolean }
        if (d.identityRequested) {
          if (d.identityRequestSent === false) csToast.warning('승인 대기로 표시했어요. 24시간 안에 이미 등록요청을 보냈거나 발송 대상이 아니라 새 카드는 보내지 않았습니다. 서류가 승인되면 계약서가 자동 발송됩니다.')
          else csToast.success('본인증명정보 등록요청을 고객에게 발송했습니다. 서류 승인 후 다시 예약승인을 눌러주세요.')
          approveRequestedLocally = true
          keepPanelOpen = true
        } else if (d.identityPending) {
          csToast.warning('본인증명정보 승인 대기 중입니다. 서류를 승인한 뒤 다시 예약승인을 눌러주세요.')
          keepPanelOpen = true
        } else if (d.contractIssued) {
          csToast.success('계약서가 고객에게 발송되었습니다. 서명·결제가 끝나면 예약이 확정됩니다.')
          keepPanelOpen = true
          if (oncontractsent) {
            // 신청대기 목록에서는 이 건이 '계약대기'로 빠지므로, 먼저 계약대기 칩으로 전환해 패널을 유지한다(기존 목록을 먼저 새로고침하면 패널이 닫힌다)
            await oncontractsent(row.reservation_id)
            return
          }
        } else if (d.approvedManual) {
          // 자동발행 표준양식이 없는 경우 — 승인은 완료, 예약은 '계약대기' 칩으로 옮겨지고 계약서 탭에서 전자계약을 수동 발행·발송한다
          csToast.success('예약승인이 완료되었습니다. 계약서 탭에서 전자계약을 발행·발송해 주세요.')
          keepPanelOpen = true
          if (oncontractsent) { await oncontractsent(row.reservation_id); return }
        } else if (d.contractNotIssued) {
          // 자동발행을 못 한 경우 — 승인은 완료(예약은 확정하지 않음), 사유를 해결하거나 계약서 탭에서 직접 발행한다
          csToast.warning(`${d.contractSkipped ?? '계약서를 자동발행하지 못했어요.'} 예약승인은 완료됐습니다. 계약서 탭에서 직접 발행·발송해 주세요.`)
          keepPanelOpen = true
          if (oncontractsent) { await oncontractsent(row.reservation_id); return }
        } else if (d.contractExists) {
          csToast.warning(d.contractSkipped ?? '이 주문에는 이미 계약서가 있어요.')
          keepPanelOpen = true
        } else {
          csToast.success('예약이 승인되었습니다.')
          // 자동발행 표준양식이 있는데 발행하지 못한 경우 — 승인은 진행됐고, 계약서는 '계약서' 탭에서 직접 발행한다
          if (d.contractSkipped) csToast.warning(d.contractSkipped)
        }
      } else csToast.error(actionErrorMessage(result))
      // RSV-NAV-1(2026-09-08): update()가 완전히 끝난 뒤에만 onstatuschange?.() 실행 — 동시 발화 시 CMS 전체화면 로딩 오버레이가 풀리지 않는 현상 방지
      await update()
      // 예약 상태가 바뀌지 않은 결과(등록요청·승인대기·계약 발송)는 패널을 닫지 않는다 — 버튼이 '승인대기'·'승인완료'로 바뀐 것을 바로 보여준다
      if (result.type === 'success' && !keepPanelOpen) onstatuschange?.()
    }
  }
</script>

<div class="panel">
 <div class="panel-content">
  <!-- 패널 헤더 -->
  <div class="panel-header" class:panel-header-joined={showHeaderJourney}>
    <div class="panel-title-wrap">
      {#if showChatButton && row.user_id}
        <CustomerChatButton userId={row.user_id} />
      {/if}
      <span class="panel-label">대여</span>
      <span class="panel-id">{row.status === 'draft' ? `임시-${row.reservation_id}` : reservationCode()}</span>
      {#key row.status}<span class="panel-status">{rowStatusLabel}</span>{/key}
      {#if row.status === 'hold' && row.payment_confirmed_at}
        <span class="payment-contract-badge">결제완료 · 계약대기</span>
      {/if}
    </div>
    <div class="panel-header-actions" class:panel-header-actions--chat={showChatButton}>
      {#if row.status === 'hold' && !isRentalView}
        <!-- 승인하기·거부 — 하단 액션 영역과 동일 동작을 헤더에도 중복 배치(헤더 버튼 규격 .btn-header-action 그대로) -->
        <form method="POST" action="/cms/reservation?/approveReservation" use:enhance={approveEnhance}>
          <input type="hidden" name="reservation_id" value={row.reservation_id} />
          <button type="submit" class="btn-header-action" disabled={isSubmitting || approveState !== 'ready'}>{approveLabel}</button>
        </form>
        <button type="button" class="btn-header-action btn-header-action--danger" onclick={openCancelModal} disabled={isSubmitting || !canChangeOrCancelReservation} title={!canChangeOrCancelReservation ? '예약변경 및 취소 권한이 없습니다' : undefined}>예약취소</button>
      {/if}
      {#if canManagePaymentAndLocker && !isTerminal(row.status) && row.status !== 'hold' && row.status !== 'draft' && !hideChangeCancel}
        <!-- 예약변경: hold(미결제)+계약 리셋 — 전액취소 후 재조정 가능하게 -->
        <form
          method="POST"
          action="/cms/reservation?/changeReservation"
          use:enhance={({ cancel }) => {
            if (!changePending) {
              changePending = true
              csToast.warning('한번 더 누르면 예약이 신청대기 상태로 되돌아가고 결제가 취소됩니다.')
              cancel()
              return
            }
            isChanging = true
            isSubmitting = true
            return async ({ result, update }) => {
              isChanging = false
              isSubmitting = false
              changePending = false
              if (result.type === 'success') csToast.success('예약이 신청대기로 변경됐습니다. 고객에게 안내가 발송됩니다.')
              else csToast.error(actionErrorMessage(result))
              await update()
              if (result.type === 'success') onstatuschange?.()
            }
          }}
        >
          <input type="hidden" name="reservation_id" value={row.reservation_id} />
          <button
            type="submit"
            class="btn-header-action"
            disabled={isChanging || changeLocked || !canChangeOrCancelReservation}
            title={cancelSiblingsPending
              ? '함께 담긴 상품 정보를 불러오는 중입니다'
              : changeLocked
              ? '출고 이후 상태에서는 예약변경이 불가합니다'
              : !canChangeOrCancelReservation
                ? '예약변경 및 취소 권한이 없습니다'
                : undefined}
          >{isChanging ? '처리 중...' : '예약변경'}</button>
        </form>
        <!-- 예약취소: 형제 전체 취소 + 전액환불 (updateStatus cancelled 분기) — 취소사유 등록 창을 거친다 -->
        <button
          type="button"
          class="btn-header-action btn-header-action--danger"
          disabled={isCancelling || cancelLocked || !canChangeOrCancelReservation}
          title={cancelSiblingsPending
            ? '함께 담긴 상품 정보를 불러오는 중입니다'
            : cancelLocked
            ? '고객 수령 이후 상태에서는 예약취소가 불가합니다'
            : !canChangeOrCancelReservation
              ? '예약변경 및 취소 권한이 없습니다'
              : row.cancel_pending
                ? '고객이 취소를 요청한 예약입니다. 실행하면 결제금액이 전액 환불되고 예약이 취소됩니다'
                : undefined}
          onclick={openCancelModal}
        >{isCancelling ? '처리 중...' : '예약취소'}</button>
      {/if}
      {#if canManagePaymentAndLocker && !hideInspectionApprove && (row.status === 'return_requested' || row.status === 'returned' || hideChangeCancelButtons)}
        <!-- 반납 검수 승인 — 예약취소 우측(헤더). 반납 제출 정보 또는 CS 접수 정보가 등록돼야 활성 -->
        <button
          type="button"
          class="btn-header-action"
          disabled={inspBusy || !approveHeaderReady}
          title={approveHeaderReady ? undefined : !canApproveStage ? '반납요청·반납완료 단계에서 승인할 수 있어요' : inspStatus === 'issue' ? 'CS 접수 건은 검수 탭에서 CS 처리 완료 후 마감할 수 있어요' : unconfirmedCards.length > 0 ? '검수 탭의 모든 상품 카드에서 검수확인을 누르면 승인할 수 있어요' : '고객 반납 제출 정보 또는 CS 접수 정보가 등록되면 승인할 수 있어요'}
          onclick={() => runInspection('approve')}
        >반납 검수 승인</button>
      {/if}
      {#if row.cancel_pending && row.status === 'cancelled'}
        <!-- 고객 취소 후 관리자 확인 대기 — 이 [예약취소] 실행 = 관리자 취소확인 (예약·결제는 이미 취소·환불 처리됨) -->
        <button
          type="button"
          class="btn-header-action btn-header-action--danger"
          disabled={isConfirmingCancel || confirmCancelDone || !canChangeOrCancelReservation || !canManagePaymentAndLocker}
          title={!canChangeOrCancelReservation || !canManagePaymentAndLocker
            ? '예약변경 및 취소 권한이 없습니다'
            : '고객이 취소한 예약입니다. 눌러서 취소를 확인하면 고객 마이페이지에서 "취소" 화면으로 이동합니다'}
          onclick={openCancelModal}
        >{isConfirmingCancel ? '처리 중...' : confirmCancelDone ? '확인 완료' : '예약취소'}</button>
      {/if}
      {#if row.status !== 'draft'}
      <div class="reservation-qr-wrap">
        <!-- QR 이미지 자체가 저장 버튼(2026-10-23) — 별도 '↓ QR 저장' 문구 제거, 마우스 오버 시 손가락 커서 + 배경색 변화 -->
        <button class="qr-dl-btn" onclick={downloadReservationQR} title="클릭하면 QR PNG로 저장" aria-label="예약 QR 코드 PNG 저장" type="button">
          <canvas bind:this={reservationQrCanvasEl} width="300" height="300" aria-hidden="true"></canvas>
        </button>
      </div>
      {/if}
      <button class="close-btn" onclick={onclose} aria-label="패널 닫기">✕</button>
    </div>
  </div>

  <!-- 대여 여정 — 패널 공통 헤더 영역(모든 탭에서 보임). 취소 건은 취소·환불 사유 박스가 있는 대여정보 탭의 기존 스텝퍼를 쓴다 -->
  {#if showHeaderJourney}
    <div class="panel-journey">
      <RentalJourneyStepper status={journeyStatus} steps={journeySteps} slim dheroStage={cmsJourneyDheroStage} />
    </div>
  {/if}

  <!-- 탭 -->
  <div class="panel-tabs" class:panel-tabs--large={largeTabs} role="tablist">
    {#each [
      ...(showOrderTab ? [{ id: 'order', label: '주문정보' }] : []),
      { id: 'rental',   label: '대여정보' },
      { id: 'customer', label: '고객정보' },
      { id: 'payment',  label: '결제정보' },
      { id: 'contract', label: '계약서'   },
      ...(showInspectionTab ? [{ id: 'inspection', label: '검수' }] : []),
      { id: 'sms',      label: '알림발송' },
    ].filter((t) => !effectiveHiddenTabs.includes(t.id)) as tab (tab.id)}
      <button
        class="tab"
        class:tab-active={activeTab === tab.id}
        role="tab"
        aria-selected={activeTab === tab.id}
        onclick={() => activeTab = tab.id as typeof activeTab}
      >{tab.label}{#if tab.id === 'inspection' && inspectionBadgeCount > 0}<span class="tab-count-badge" aria-label="검수 항목 {inspectionBadgeCount}건">{inspectionBadgeCount}</span>{/if}</button>
    {/each}
  </div>

  <!-- 탭 바디 -->
  <div class="panel-body">

    {#if activeTab === 'order'}
      {#key row.reservation_id}
        <RentalOrderItems
          reservationId={row.reservation_id}
          contractId={row.contract_id}
          userId={row.user_id}
          account={row.customer_email}
          pickup={methodInfo(row.pickup_method, row.pickup_point_name)}
          dropoff={methodInfo(row.return_method, row.return_point_name)}
        />
      {/key}
    {/if}

    <!-- ─── Tab 1: 예약정보 ─── -->
    {#if activeTab === 'rental'}

      <!-- 대여 여정 스텝퍼 -->
      {#if row.status === 'cancelled'}
      <RentalJourneyStepper status={row.status} steps={stepFilter} cancelledAlign="start" cancelledLabel="취소사유등록" compact>
        {#if row.status === 'cancelled'}
          <!-- 취소·환불 사유(2026-10-14): 스텝퍼 박스 안에 배치 — 대표 사유 선택 + 추가 입력 200자, 자동 저장(저장 버튼 없음) -->
          <div class="cancel-reason-box">
            <SuggestPicker
              id="cancel-reason-picker"
              bind:selectedId={cancelReasonId}
              options={CANCEL_REASON_OPTIONS.map((o) => ({ id: o.id, label: o.label }))}
              placeholder="취소·환불 사유를 등록하세요."
              onselect={(opt) => saveCancelReasonNow(opt.id)}
              oninput={(v) => { if (!v.trim() && cancelReasonLoadedFor === row.reservation_id) saveCancelReasonNow(null) }}
            >
              {#snippet field(ctrl)}
                <input
                  id={ctrl.id}
                  name={ctrl.name}
                  class="cancel-reason-input"
                  class:is-saved={cancelReasonSaved}
                  placeholder={ctrl.placeholder}
                  value={ctrl.value}
                  oninput={ctrl.oninput}
                  onkeydown={ctrl.onkeydown}
                  onfocus={ctrl.onfocus}
                  onblur={ctrl.onblur}
                  aria-autocomplete={ctrl.ariaAutocomplete}
                  aria-expanded={ctrl.ariaExpanded}
                  aria-controls={ctrl.ariaControls}
                  aria-label="취소·환불 사유 선택"
                  autocomplete="off"
                />
              {/snippet}
            </SuggestPicker>
            <div class="cancel-reason-note-wrap">
              <input
                class="cancel-reason-input"
                class:is-saved={cancelReasonSaved}
                type="text"
                maxlength={CANCEL_REASON_NOTE_MAX}
                placeholder="추가 사유를 입력하세요 (200자 이내)"
                aria-label="취소·환불 추가 사유"
                bind:value={cancelReasonNote}
                oninput={scheduleCancelReasonSave}
                onblur={() => { if (cancelReasonTimer) saveCancelReasonNow() }}
              />
              <span class="cancel-reason-count">{cancelReasonNote.length}/{CANCEL_REASON_NOTE_MAX}</span>
            </div>
            <span class="cancel-reason-status" role="status" aria-live="polite">
              {cancelReasonStatus === 'saving' ? '저장 중…' : cancelReasonStatus === 'saved' ? '자동 저장됨' : cancelReasonStatus === 'error' ? '저장 실패' : ''}
            </span>
          </div>
        {/if}
      </RentalJourneyStepper>
      {/if}

      <!-- 예약 정보 -->
      <div class="section-title">대여 정보</div>
      <div class="info-section">
        <div class="info-row">
          <span class="info-label">예약코드</span>
          <span class="info-value mono">{reservationCode()}</span>
        </div>
        <div class="info-row">
          <span class="info-label">현재 상태</span>
          <span class="info-value">{rowStatusLabel}</span>
        </div>
        <div class="info-row">
          <span class="info-label">신청일시</span>
          <span class="info-value">{formatDateTime(row.created_at)}</span>
        </div>
      </div>

      <!-- 승인 이력 — §9 게이팅 완료(confirmed 전환) 3단계 타임라인
           (Q3 확정: "전자계약 서명 완료 → 결제 확인 → 승인확정" 고정 순서, 2026-08-31)
           각 단계는 완료 시각이 있을 때만 표시 — service-operations.md §9 -->
      {#if hasApprovalHistory}
        <div class="section-title">승인 이력</div>
        <div class="info-section approval-history-section">
          {#if approvalSignedAt !== null}
            <div class="info-row approval-history-row">
              <span class="info-label approval-step-label">
                <span class="approval-step-dot approval-step-dot--done"></span>
                전자계약 서명 완료
              </span>
              <span class="info-value">{formatDateTime(approvalSignedAt)}</span>
            </div>
          {/if}
          {#if approvalPaymentAt !== null}
            <div class="info-row approval-history-row">
              <span class="info-label approval-step-label">
                <span class="approval-step-dot approval-step-dot--done"></span>
                결제 확인
              </span>
              <span class="info-value">{formatDateTime(approvalPaymentAt)}</span>
            </div>
          {/if}
          {#if approvalConfirmedAt !== null}
            <div class="info-row approval-history-row">
              <span class="info-label approval-step-label">
                <span class="approval-step-dot approval-step-dot--confirmed"></span>
                승인확정
              </span>
              <span class="info-value fw-bold">{formatDateTime(approvalConfirmedAt)}</span>
            </div>
          {/if}
        </div>
      {/if}

      <!-- 상품 정보 -->
      <div class="section-title-row">
        <span class="section-title">상품 정보{#if productInfoItems.length > 1} ({productInfoItems.length}개){/if}</span>
        <div class="section-title-btns">
          {#if enableQrVerify}
            <button
              type="button"
              class="qr-verify-icon-btn"
              onclick={() => (qrOverlayOpen = true)}
              aria-label="상품 QR 확인"
              title="상품 QR 확인"
            >
              <svg width="18" height="18" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
                <path fill-rule="evenodd" clip-rule="evenodd" d="M10.3882 10.4939C10.3694 10.5503 10.35 10.6473 10.35 10.8L10.35 11.7092L13.05 11.7C13.6387 11.7 14.2455 11.8478 14.6988 12.3009C15.1521 12.754 15.3 13.3607 15.3 13.9492V14.4C15.3 14.8971 14.8971 15.3 14.4 15.3C13.9029 15.3 13.5 14.8971 13.5 14.4V13.9492C13.5 13.7968 13.4806 13.7 13.4619 13.6438C13.4447 13.5924 13.4291 13.5767 13.4263 13.574C13.4236 13.5713 13.4077 13.5554 13.3561 13.5382C13.2997 13.5194 13.2027 13.5 13.05 13.5L10.35 13.5092V14.4092C10.35 14.9062 9.94706 15.3092 9.45 15.3092C8.95294 15.3092 8.55 14.9062 8.55 14.4092L8.55001 10.8C8.55001 10.2113 8.6978 9.60452 9.15088 9.15124C9.60403 8.6979 10.2107 8.55 10.7992 8.55H10.8038H13.0546C13.5516 8.55253 13.9525 8.95752 13.95 9.45457C13.9475 9.95162 13.5425 10.3525 13.0454 10.35L10.7972 10.35C10.6459 10.3502 10.5498 10.3695 10.4938 10.3881C10.4424 10.4053 10.4268 10.4209 10.424 10.4237C10.4213 10.4264 10.4054 10.4423 10.3882 10.4939Z" fill="currentColor"/>
                <path d="M1.8 2.25C1.8 2.00147 2.00147 1.8 2.25 1.8H4.5C4.74853 1.8 4.95 2.00147 4.95 2.25V4.5C4.95 4.74853 4.74853 4.95 4.5 4.95H2.25C2.00147 4.95 1.8 4.74853 1.8 4.5V2.25Z" fill="currentColor"/>
                <path fill-rule="evenodd" clip-rule="evenodd" d="M2.25 0H4.5C5.74264 0 6.75 1.00736 6.75 2.25V4.5C6.75 5.74264 5.74264 6.75 4.5 6.75H2.25C1.00736 6.75 0 5.74264 0 4.5V2.25C0 1.00736 1.00736 0 2.25 0ZM2.25 1.8C2.00147 1.8 1.8 2.00147 1.8 2.25V4.5C1.8 4.74853 2.00147 4.95 2.25 4.95H4.5C4.74853 4.95 4.95 4.74853 4.95 4.5V2.25C4.95 2.00147 4.74853 1.8 4.5 1.8H2.25Z" fill="currentColor"/>
                <path fill-rule="evenodd" clip-rule="evenodd" d="M10.8 0H13.05C14.2926 0 15.3 1.00736 15.3 2.25V4.5C15.3 5.74264 14.2926 6.75 13.05 6.75H10.8C9.55736 6.75 8.55 5.74264 8.55 4.5V2.25C8.55 1.00736 9.55736 0 10.8 0ZM10.8 1.8C10.5515 1.8 10.35 2.00147 10.35 2.25V4.5C10.35 4.74853 10.5515 4.95 10.8 4.95H13.05C13.2985 4.95 13.5 4.74853 13.5 4.5V2.25C13.5 2.00147 13.2985 1.8 13.05 1.8H10.8Z" fill="currentColor"/>
                <path fill-rule="evenodd" clip-rule="evenodd" d="M2.25 8.55H4.5C5.74264 8.55 6.75 9.55736 6.75 10.8V13.05C6.75 14.2926 5.74264 15.3 4.5 15.3H2.25C1.00736 15.3 0 14.2926 0 13.05V10.8C0 9.55736 1.00736 8.55 2.25 8.55ZM2.25 10.35C2.00147 10.35 1.8 10.5515 1.8 10.8V13.05C1.8 13.2985 2.00147 13.5 2.25 13.5H4.5C4.74853 13.5 4.95 13.2985 4.95 13.05V10.8C4.95 10.5515 4.74853 10.35 4.5 10.35H2.25Z" fill="currentColor"/>
              </svg>
            </button>
          {/if}
          {#if canEditProducts}
            <button
              type="button"
              class="btn-add-small"
              onclick={openProductFinder}
              disabled={addingProduct}
              aria-label="상품 추가"
            >+ 추가</button>
          {/if}
        </div>
      </div>
      {#each productGroups as group (group.key)}
        <!-- 재배정 목록(SuggestPicker 레이어, position:absolute)이 박스 경계에서 잘리지 않도록
             재배정 줄이 열린 그룹만 overflow 클리핑을 해제 -->
        <div
          class="info-section"
          class:picker-open={(reassignTargetId !== null && group.units.some(u => u.reservationId === reassignTargetId)) || (bundleReassignKey !== null && group.units.some(u => bundleReassignKey?.startsWith(`${u.reservationId}:`)))}
        >
          {#if group.representative.imageUrl}
            <div class="info-row">
              <span class="info-label">상품 이미지</span>
              <div class="info-value">
                <img
                  src={group.representative.imageUrl}
                  alt={group.representative.name}
                  class="product-thumb"
                  width="60"
                  height="60"
                />
              </div>
            </div>
          {/if}
          <div class="info-row">
            <span class="info-label">상품명</span>
            <span class="info-value fw-bold">
              {group.representative.name}
              {#if group.units.length > 1}
                <span class="qty-count-badge">수량 {group.units.length}</span>
              {/if}
              {#if group.representative.parentProductId && modifiedKeys.has(`prod-${group.representative.parentProductId}`)}
                <span class="badge-modified">수정</span>
              {/if}
            </span>
          </div>
          <div class="info-row">
            <span class="info-label">카테고리</span>
            <span class="info-value">{group.representative.category ?? '-'}</span>
          </div>
          <!-- 상품 코드 — 유닛(=실물 재고) 하나당 한 행. "수량"은 이 행의 개수로 시각적으로
               일치한다(+/- 스텝퍼 대신 행 자체를 추가·삭제하는 방식 — 2026-09-03 UX 재수정). -->
          {#each group.units as unit, i (unit.key)}
            <!-- 상품 코드 행 + 재배정 줄을 하나의 그룹(.unit-block)으로 묶는다(2026-10-06) — 재배정이 열린 동안 한 덩어리 면으로 보임 -->
            <div class="unit-block" class:unit-block--open={canReassignUnit(unit) && reassignTargetId === unit.reservationId}>
            <div class="info-row">
              <span class="info-label">상품 코드{#if group.units.length > 1} #{i + 1}{/if}</span>
              <span class="info-value mono">
                {unit.code ?? '-'}
                {#if unit.isSibling}
                  <span class="sibling-status-badge">{STATUS_LABEL[unit.status ?? ''] ?? unit.status}</span>
                {/if}
              </span>
              {#if canReassignUnit(unit)}
                <button
                  type="button"
                  class="btn-reassign-small"
                  onclick={() => openReassign(unit.reservationId)}
                  aria-label="상품코드 재배정"
                >{reassignTargetId === unit.reservationId ? '닫기' : '상품 재고 재배정'}</button>
              {/if}
              {#if canEditUnit(unit)}
                {@const delKey = `prod-${unit.reservationId}`}
                <button
                  type="button"
                  class="btn-delete-icon"
                  class:btn-delete-icon--pending={deletePendingKeys.has(delKey)}
                  onclick={() => handleDeleteProduct(unit)}
                  disabled={deletingKey === delKey}
                  aria-label="재고 삭제"
                  title={deletePendingKeys.has(delKey) ? '한 번 더 클릭하면 삭제됩니다' : '재고 삭제'}
                >✕</button>
              {/if}
            </div>
            {#if canReassignUnit(unit) && reassignTargetId === unit.reservationId}
              <div class="reassign-row">
                {#if (bundleAssetsByRes[unit.reservationId] ?? []).length > 0}
                  <p class="reassign-note">패키지 재고를 바꾸면 결합상품 재고도 가용 재고 중 가장 낮은 품번으로 함께 자동 재배정됩니다. 결합상품은 아래 줄에서 개별로 다시 바꿀 수 있습니다.</p>
                {/if}
                {#if availableUnitsLoading}
                  <span class="reassign-loading">가용 재고 조회 중...</span>
                {:else if availableUnitsError}
                  <span class="reassign-error">{availableUnitsError}</span>
                {:else if availableUnits.length === 0}
                  <span class="reassign-empty">이 날짜에 교체 가능한 재고가 없습니다.</span>
                {:else}
                  <div class="reassign-meta">
                    <span class="reassign-count">교체 가능 {availableUnits.length}개</span>
                    <button
                      type="button"
                      class="btn-reassign-small"
                      onclick={() => handleAutoPick(unit.reservationId)}
                      disabled={reassigning}
                      aria-label="가용 재고 중 가장 낮은 순번 자동 선택"
                    >{autoPickArmedId === unit.reservationId
                      ? `${pickLowestUnit(availableUnits)?.product_code ?? '(코드 없음)'} 배정 확인`
                      : '자동 선택'}</button>
                  </div>
                  <div class="reassign-picker-wrap">
                    <SuggestPicker
                      options={availableUnits.map(u => ({
                        id: u.id,
                        label: u.product_code ?? '(코드 없음)',
                      }))}
                      onselect={(opt) => {
                        if (opt) handleReassign(unit.reservationId, opt.id)
                      }}
                    >
                      {#snippet field(ctrl)}
                        <input
                          id={ctrl.id}
                          name={ctrl.name}
                          class="reassign-input"
                          placeholder="품번 검색 또는 선택 (예: 0025)"
                          value={ctrl.value}
                          oninput={ctrl.oninput}
                          onkeydown={ctrl.onkeydown}
                          onfocus={ctrl.onfocus}
                          onblur={ctrl.onblur}
                          aria-autocomplete={ctrl.ariaAutocomplete}
                          aria-expanded={ctrl.ariaExpanded}
                          aria-controls={ctrl.ariaControls}
                          disabled={reassigning}
                        />
                      {/snippet}
                    </SuggestPicker>
                  </div>
                {/if}
              </div>
            {/if}
            </div>
            <!-- 결합상품 — 이 유닛(예약)에 배정된 구성품 실물. 상품명 + 상품코드 + 우측 [재배정] (Migration 652) -->
            {#each bundleAssetsByRes[unit.reservationId] ?? [] as asset (asset.id)}
              {@const bKey = bundleKey(unit.reservationId, asset.bundle_product_id)}
              <div class="unit-block" class:unit-block--open={canReassignUnit(unit) && bundleReassignKey === bKey}>
                <div class="info-row">
                  <span class="info-label">결합상품</span>
                  <span class="info-value">
                    <span class="fw-bold">{asset.bundle_name}</span>
                    <span class="mono bundle-code">{asset.product_code ?? '미발행'}</span>
                  </span>
                  {#if canReassignUnit(unit)}
                    <button
                      type="button"
                      class="btn-reassign-small"
                      onclick={() => openBundleReassign(unit.reservationId, asset.bundle_product_id)}
                      aria-label="결합상품 재배정"
                    >{bundleReassignKey === bKey ? '닫기' : '재배정'}</button>
                  {/if}
                </div>
                {#if canReassignUnit(unit) && bundleReassignKey === bKey}
                  <div class="reassign-row">
                    {#if bundleCandidatesLoading}
                      <span class="reassign-loading">가용 재고 조회 중...</span>
                    {:else if bundleCandidatesError}
                      <span class="reassign-error">{bundleCandidatesError}</span>
                    {:else if bundleCandidates.length === 0}
                      <span class="reassign-empty">이 날짜에 교체 가능한 재고가 없습니다.</span>
                    {:else}
                      <div class="reassign-meta">
                        <span class="reassign-count">교체 가능 {bundleCandidates.length}개</span>
                        <button
                          type="button"
                          class="btn-reassign-small"
                          onclick={() => handleBundleAutoPick(unit.reservationId, asset.bundle_product_id)}
                          disabled={bundleReassigning}
                          aria-label="가용 재고 중 가장 낮은 순번 자동 선택"
                        >{bundleAutoPickArmedKey === bKey
                          ? `${pickLowestUnit(bundleCandidates)?.product_code ?? '(코드 없음)'} 배정 확인`
                          : '자동 선택'}</button>
                      </div>
                      <div class="reassign-picker-wrap">
                        <SuggestPicker
                          options={bundleCandidates.map(u => ({
                            id: u.id,
                            label: u.product_code ?? '(코드 없음)',
                          }))}
                          onselect={(opt) => {
                            if (opt) handleBundleReassign(unit.reservationId, asset.bundle_product_id, opt.id)
                          }}
                        >
                          {#snippet field(ctrl)}
                            <input
                              id={ctrl.id}
                              name={ctrl.name}
                              class="reassign-input"
                              placeholder="품번 검색 또는 선택 (예: 0025)"
                              value={ctrl.value}
                              oninput={ctrl.oninput}
                              onkeydown={ctrl.onkeydown}
                              onfocus={ctrl.onfocus}
                              onblur={ctrl.onblur}
                              aria-autocomplete={ctrl.ariaAutocomplete}
                              aria-expanded={ctrl.ariaExpanded}
                              aria-controls={ctrl.ariaControls}
                              disabled={bundleReassigning}
                            />
                          {/snippet}
                        </SuggestPicker>
                      </div>
                    {/if}
                  </div>
                {/if}
              </div>
            {/each}
          {/each}
          {#if canEditProducts && group.representative.parentProductId}
            <div class="info-row">
              <button
                type="button"
                class="btn-add-unit-small"
                onclick={() => handleGroupQtyIncrease(group.representative)}
                disabled={addingProduct}
              >+ 재고 추가</button>
            </div>
          {/if}
        </div>
      {/each}
      {#if rentalSiblingsLoading}
        <div class="loading-box">함께 담긴 상품 조회 중...</div>
      {:else if rentalSiblingsError}
        <div class="error-box">{rentalSiblingsError}</div>
      {/if}

      <!-- 옵션상품 — 메인상품 외 예약에 함께 담긴 상품(reservation_options). 없으면 섹션 자체 미표시 -->
      {#if optionsLoading}
        <!-- 조회 중에는 아무것도 그리지 않는다(2026-10-06) — 옵션이 없는 예약은 섹션 자체가 안 보여야 하고,
             머리글만 잠깐 보였다 사라지는 깜빡임을 막는다. 옵션이 있으면 조회 완료 후 섹션이 나타난다. -->
      {:else if optionsError}
        <div class="section-title">옵션상품</div>
        <div class="error-box">{optionsError}</div>
      {:else if options.length > 0 || canEditProducts}
        <div class="section-title-row">
          <span class="section-title">옵션상품{#if options.length > 0} ({options.length}개){/if}</span>
          {#if canEditProducts}
            <button
              type="button"
              class="btn-add-small"
              onclick={openOptionFinder}
              disabled={addingOption}
              aria-label="옵션상품 추가"
            >+ 추가</button>
          {/if}
        </div>
        {#if options.length > 0}
          <!-- 옵션상품 카드 — 메인상품 "상품 정보" 카드(그룹당 1장, 상품명/상품코드/수량 행
               구조)와 동일한 레이아웃·수량 UI로 통일(2026-09-03, Stephen 지시). reservation_options
               는 유닛별 실물 재고 행이 아니라 "1행 + qty 정수 필드" 구조라(rental-lifecycle.md
               "옵션상품" — 시리얼 단위 추적 안 함, 의도된 설계) 메인상품처럼 "행 자체를 추가/삭제"
               할 수는 없다 — 대신 수량 행의 "+"는 메인상품과 동일한 .btn-add-unit-small 버튼을
               그대로 재사용(qty+1 PATCH), "-"는 그 행 옆 소형 버튼으로 유지(qty-1 PATCH,
               1 미만 차단). 옵션 자체 삭제(전체 제거)는 상품명 행의 ✕ 아이콘이 담당. -->
          {#each options as opt (opt.id)}
            <div
              class="info-section"
              class:picker-open={optionAssetReassignId !== null && (optionAssetsByOption[opt.id] ?? []).some(a => a.id === optionAssetReassignId)}
            >
              <div class="info-row">
                <span class="info-label">옵션명</span>
                <span class="info-value fw-bold">
                  {opt.option_name}
                  {#if modifiedKeys.has(`opt-${opt.id}`)}
                    <span class="badge-modified">수정</span>
                  {/if}
                </span>
                {#if canEditProducts}
                  {@const delKey = `opt-${opt.id}`}
                  <button
                    type="button"
                    class="btn-delete-icon"
                    class:btn-delete-icon--pending={deletePendingKeys.has(delKey)}
                    onclick={() => handleDeleteOption(opt)}
                    disabled={deletingKey === delKey}
                    aria-label="옵션 삭제"
                    title={deletePendingKeys.has(delKey) ? '한 번 더 클릭하면 삭제됩니다' : '옵션 삭제'}
                  >✕</button>
                {/if}
              </div>
              <!-- 옵션이 결합상품이면 구성상품 목록 펼침(구성이 없으면 아무것도 그리지 않는다) -->
              <BundleComponentToggle components={opt.bundle_components ?? []} />
              {#if (optionAssetsByOption[opt.id] ?? []).length > 0}
                <!-- 옵션 실물 배정(Migration 654) — 상품 코드 행 하나당 실물 1대. 메인 상품 코드 행과 같은 구조(.unit-block + 재배정 줄) -->
                {#each optionAssetsByOption[opt.id] ?? [] as oa, i (oa.id)}
                  <div class="unit-block" class:unit-block--open={canReassignProductCode && optionAssetReassignId === oa.id}>
                    <div class="info-row">
                      <span class="info-label">상품 코드{#if opt.qty > 1} #{i + 1}{/if}</span>
                      <span class="info-value mono">{oa.product_code ?? '미발행'}</span>
                      {#if canReassignProductCode}
                        <button
                          type="button"
                          class="btn-reassign-small"
                          onclick={() => openOptionAssetReassign(oa.id)}
                          aria-label="옵션상품 재배정"
                        >{optionAssetReassignId === oa.id ? '닫기' : '재배정'}</button>
                      {/if}
                    </div>
                    {#if canReassignProductCode && optionAssetReassignId === oa.id}
                      <div class="reassign-row">
                        {#if optionCandidatesLoading}
                          <span class="reassign-loading">가용 재고 조회 중...</span>
                        {:else if optionCandidatesError}
                          <span class="reassign-error">{optionCandidatesError}</span>
                        {:else if optionCandidates.length === 0}
                          <span class="reassign-empty">이 날짜에 교체 가능한 재고가 없습니다.</span>
                        {:else}
                          <div class="reassign-meta">
                            <span class="reassign-count">교체 가능 {optionCandidates.length}개</span>
                            <button
                              type="button"
                              class="btn-reassign-small"
                              onclick={() => handleOptionAutoPick(oa.id)}
                              disabled={optionReassigning}
                              aria-label="가용 재고 중 가장 낮은 순번 자동 선택"
                            >{optionAutoPickArmedId === oa.id
                              ? `${pickLowestUnit(optionCandidates)?.product_code ?? '(코드 없음)'} 배정 확인`
                              : '자동 선택'}</button>
                          </div>
                          <div class="reassign-picker-wrap">
                            <SuggestPicker
                              options={optionCandidates.map(u => ({
                                id: u.id,
                                label: u.product_code ?? '(코드 없음)',
                              }))}
                              onselect={(opt2) => {
                                if (opt2) handleOptionAssetReassign(oa.id, opt2.id)
                              }}
                            >
                              {#snippet field(ctrl)}
                                <input
                                  id={ctrl.id}
                                  name={ctrl.name}
                                  class="reassign-input"
                                  placeholder="품번 검색 또는 선택 (예: 0025)"
                                  value={ctrl.value}
                                  oninput={ctrl.oninput}
                                  onkeydown={ctrl.onkeydown}
                                  onfocus={ctrl.onfocus}
                                  onblur={ctrl.onblur}
                                  aria-autocomplete={ctrl.ariaAutocomplete}
                                  aria-expanded={ctrl.ariaExpanded}
                                  aria-controls={ctrl.ariaControls}
                                  disabled={optionReassigning}
                                />
                              {/snippet}
                            </SuggestPicker>
                          </div>
                        {/if}
                      </div>
                    {/if}
                  </div>
                {/each}
              {:else if opt.product_code}
                <div class="info-row">
                  <span class="info-label">상품 코드</span>
                  <span class="info-value mono">{opt.product_code}</span>
                </div>
              {/if}
              <div class="info-row">
                <span class="info-label">수량</span>
                <span class="info-value">
                  {#if canEditProducts}
                    <span class="qty-count-badge">수량 {opt.qty}</span>
                    <button
                      type="button"
                      class="opt-qty-minus-small"
                      onclick={() => handleOptionQtyChange(opt.id, opt.qty - 1)}
                      disabled={opt.qty <= 1}
                      aria-label="수량 감소"
                    >−</button>
                  {:else}
                    {opt.qty}개
                  {/if}
                </span>
              </div>
              {#if canEditProducts}
                <div class="info-row">
                  <button
                    type="button"
                    class="btn-add-unit-small"
                    onclick={() => handleOptionQtyChange(opt.id, opt.qty + 1)}
                  >+ 수량 추가</button>
                </div>
              {/if}
            </div>
          {/each}
        {:else}
          <div class="loading-box" style="color: var(--cs-text-mid); font-style: italic;">옵션 없음 — + 추가로 등록하세요</div>
        {/if}
      {/if}

      <!-- 대여 일정 -->
      <div class="section-title">대여 일정</div>
      <div class="info-section">
        <div class="info-row">
          <span class="info-label">대여기간</span>
          <span class="info-value">{formatDate(row.rental_start)}{row.pickup_time ? ' ' + row.pickup_time : ''} ~ {formatDate(row.rental_end)}{row.return_time ? ' ' + row.return_time : ''}</span>
        </div>
        <div class="info-row">
          <span class="info-label">대여일수</span>
          <span class="info-value">{row.rental_days_label ?? (row.rental_days != null ? `${row.rental_days}일` : '-')}</span>
        </div>
      </div>

      <!-- 대여 방법 — 제목 + 박스를 하나의 그룹으로 묶음(레이아웃 그룹핑만, 스타일 변경 없음, 2026-10-08) -->
      <div class="rental-method-group">
      <div class="section-title">대여 방법</div>
      <div class="info-section">
        <div class="info-row">
          <span class="info-label">수령방식</span>
          <!-- 방문 지점명(Migration #480, 2026-09-10) — "방식명 (지점명)" 형태로 병기.
               contract-data/+server.ts의 {{수령방법지점}} 조합 형식과 동일하게 통일 -->
          <span class="info-value">{row.pickup_method ? (PICKUP_LABELS[row.pickup_method] ?? row.pickup_method) : '-'}{row.pickup_point_name ? ` (${row.pickup_point_name})` : ''}</span>
        </div>
        <div class="info-row">
          <span class="info-label">수령 일시</span>
          <span class="info-value">{formatDate(row.rental_start)}{row.pickup_time ? ' ' + row.pickup_time : ''}</span>
        </div>
        {#if row.pickup_method && ADDRESS_METHODS.has(row.pickup_method)}
          <div class="info-row info-row-note">
            <span class="info-label">수령 주소</span>
            <span class="info-value info-value-note">{requestNotes?.pickup_address ?? '-'}</span>
          </div>
        {/if}
        <div class="info-row">
          <span class="info-label">반납방식</span>
          <span class="info-value">{row.return_method ? (PICKUP_LABELS[row.return_method] ?? row.return_method) : '-'}{row.return_point_name ? ` (${row.return_point_name})` : ''}</span>
        </div>
        <div class="info-row">
          <span class="info-label">반납 일시</span>
          <span class="info-value">{formatDate(row.rental_end)}{row.return_time ? ' ' + row.return_time : ''}</span>
        </div>
        {#if row.return_method && ADDRESS_METHODS.has(row.return_method)}
          <div class="info-row info-row-note">
            <span class="info-label">반납 주소</span>
            <span class="info-value info-value-note">{requestNotes?.return_address ?? '-'}</span>
          </div>
        {/if}
      </div>
      </div>

      <!-- 고객 요청사항 — 장바구니에서 고객이 남긴 수령·반납 요청(공동현관 출입번호·경비실 호출 등). 읽기 전용(2026-10-27) -->
      <div class="section-title">고객 요청사항</div>
      {#if requestNotesLoading}
        <div class="loading-box">요청사항 조회 중...</div>
      {:else if requestNotesError}
        <div class="tracking-error-msg" role="alert">{requestNotesError}</div>
      {:else}
        <div class="info-section">
          {#if requestNotes?.notes}
            <div class="info-row info-row-note">
              <span class="info-label">요청 사항</span>
              <span class="info-value info-value-note">{requestNotes.notes}</span>
            </div>
          {/if}
          <!-- 공동현관 출입번호(Migration #774) — 수령방식이 배송형이고 manager 이상일 때만 행을 둔다(방문·무인보관함은 의미 없음, partner 는 API 가 값을 주지 않아 '-'가 오해를 부름). 값이 없으면 수령·반납 요청과 같이 '-' -->
          {#if trackingApplicable === true && canManagePaymentAndLocker}
            <div class="info-row info-row-note">
              <span class="info-label">공동현관 출입번호</span>
              <span class="info-value info-value-note">{requestNotes?.pickup_frontdoor_password ?? '-'}</span>
            </div>
          {/if}
          <div class="info-row info-row-note">
            <span class="info-label">수령 요청</span>
            <span class="info-value info-value-note">{requestNotes?.pickup_request_note ?? '-'}</span>
          </div>
          <div class="info-row info-row-note">
            <span class="info-label">반납 요청</span>
            <span class="info-value info-value-note">{requestNotes?.return_request_note ?? '-'}</span>
          </div>
        </div>
      {/if}

      <!-- 무인보관함 비밀번호 — 방문대여(visit)+영업외시간(23:00~08:59) 조합일 때만, manager 이상 전용
           (rental-lifecycle.md·service-operations.md 정책 참고 — 2026-08-20 신설) -->
      {#if showLockerPasswordField}
        <!-- 제목 줄 + 입력 박스(+ 시범 발송 결과)를 하나의 그룹으로 묶음(레이아웃 그룹핑만 — 스타일 변경 없음, 2026-10-08) -->
        <div class="locker-group">
        <div class="section-title-row">
          <span class="section-title">무인보관함 배정정보</span>
          <div class="section-title-btns">
            {#if lockerPwError}
              <span class="tracking-error-msg">{lockerPwError}</span>
            {/if}
            {#if !lockerReadOnly}
            <button
              type="button"
              class="btn-reassign-small"
              onclick={sendLockerTest}
              disabled={lockerTestSending || lockerPwClosed || !lockerLegs}
            >{lockerTestSending ? '발송 중...' : '시범 발송'}</button>
            <button
              type="button"
              class="btn-tracking-save btn-tracking-save--sm"
              onclick={saveLockerPassword}
              disabled={lockerPwSaving || lockerPwClosed || !lockerPassword.trim() || !lockerNumber.trim() || !lockerLegs || lockerPwLoading}
            >{lockerPwSaving ? '저장 중...' : '배정 확정'}</button>
            {/if}
          </div>
        </div>
        {#if lockerPwLoading}
          <div class="loading-box">비밀번호 정보 조회 중...</div>
        {:else if lockerReadOnly}
          <!-- 보기 전용(모바일 대여현황): 입력칸 없이 저장된 값만 글자로 — 비어 있으면 '-' (2026-11-06) -->
          <div class="info-section">
            <div class="info-row">
              <span class="info-label">무인함 번호</span>
              <span class="info-value">{lockerNumber || '-'}</span>
            </div>
            <div class="info-row">
              <span class="info-label">비밀번호</span>
              <span class="info-value">{lockerPassword || '-'}</span>
            </div>
            <div class="info-row">
              <span class="info-label">안내 대상</span>
              <div class="locker-leg-group" role="group" aria-label="안내 발송 대상">
                <button type="button" class="locker-leg-btn" class:locker-leg-btn--on={lockerLegPickup} aria-pressed={lockerLegPickup} disabled>수령</button>
                <button type="button" class="locker-leg-btn" class:locker-leg-btn--on={lockerLegReturn} aria-pressed={lockerLegReturn} disabled>반납</button>
              </div>
            </div>
          </div>
        {:else}
          <div class="info-section">
            <div class="info-row">
              <span class="info-label">무인함 정보</span>
              <input
                class="tracking-input locker-input locker-no-input"
                type="text"
                placeholder="무인함 번호 입력"
                maxlength="10"
                value={lockerNumber}
                oninput={(e) => { lockerNumber = sanitizeLockerInput(e.currentTarget.value); e.currentTarget.value = lockerNumber }}
                oncompositionend={(e) => { lockerNumber = sanitizeLockerInput(e.currentTarget.value); e.currentTarget.value = lockerNumber }}
                disabled={lockerPwClosed || lockerReadOnly}
              />
              <input
                class="tracking-input locker-input"
                type="text"
                placeholder="무인보관함 비밀번호 입력"
                maxlength="10"
                value={lockerPassword}
                oninput={(e) => { lockerPassword = sanitizeLockerInput(e.currentTarget.value); e.currentTarget.value = lockerPassword }}
                oncompositionend={(e) => { lockerPassword = sanitizeLockerInput(e.currentTarget.value); e.currentTarget.value = lockerPassword }}
                disabled={lockerPwClosed || lockerReadOnly}
              />
              <!-- 안내 발송 대상 콤보 — 초소형 라운드 버튼형(§0-10-C) 모양 + ON/OFF 콤보(§14) 컬러. 둘 다 선택 가능 -->
              <div class="locker-leg-group" role="group" aria-label="안내 발송 대상">
                <button
                  type="button"
                  class="locker-leg-btn"
                  class:locker-leg-btn--on={lockerLegPickup}
                  aria-pressed={lockerLegPickup}
                  disabled={lockerPwClosed || lockerReadOnly}
                  onclick={() => { lockerLegPickup = !lockerLegPickup }}
                >수령</button>
                <button
                  type="button"
                  class="locker-leg-btn"
                  class:locker-leg-btn--on={lockerLegReturn}
                  aria-pressed={lockerLegReturn}
                  disabled={lockerPwClosed || lockerReadOnly}
                  onclick={() => { lockerLegReturn = !lockerLegReturn }}
                >반납</button>
              </div>
            </div>
          </div>
          {#if lockerTestResult && lockerTestResultFor === row.reservation_id}
            <div class="info-section locker-test-result">
              <div class="info-row">
                <span class="info-label">발송 문자</span>
                <span class="info-value locker-test-msg">{lockerTestResult.message}</span>
              </div>
              <div class="info-row">
                <span class="info-label">발송 시간</span>
                <span class="info-value">{formatKstDateTime(lockerTestResult.sent_at)}{lockerTestResult.to_masked ? ` · 수신 ${lockerTestResult.to_masked}` : ''}</span>
              </div>
            </div>
          {/if}
        {/if}
        <!-- 고객이 반납 제출 화면에서 입력한 무인함 번호·비밀번호·제출 일시(2026-11-06) — 관리자 입력(위)과 구분해 읽기 전용으로 보여 준다 -->
        {#if submittedLockerInfo}
          {@render lockerSubmittedRows()}
        {/if}
        </div>
      {:else if submittedLockerInfo}
        <!-- 관리자 입력 칸이 없는 예약(예: 무인함 반납 선택)도 고객 제출 정보는 같은 제목으로 보여 준다 -->
        <div class="locker-group">
          <div class="section-title-row">
            <span class="section-title">무인보관함 배정정보</span>
          </div>
          {@render lockerSubmittedRows()}
        </div>
      {/if}

      <!-- 운송장/배송 정보 + 상태 액션 + 알림 발송 — 하나의 그룹으로 묶음 (2026-08-25 Stephen 요청) -->
      <div class="rental-shipping-group">
      <!-- 운송장 정보 / 두발히어로 배송 자동화 — pickup_method 의 is_dhero_integration(연동 전용 스위치) 기준 분기 -->
      {#if isDheroMethod}
        <!-- ── 두발히어로 자동화 뷰 ──────────────────────────────────────── -->
        <div class="section-title">두발히어로 배송</div>
        {#if dheroLoading}
          <div class="loading-box">배송 정보 조회 중...</div>
        {:else if row.tracking_number}
          <!-- 배송 접수된 상태: 상태·bookId·라이더·동기화 시각 표시 -->
          <div class="info-section">
            <div class="info-row">
              <span class="info-label">배송상태</span>
              <span class="dhero-status-badge dhero-code-{row.dhero_status_code ?? ''}">
                {dheroCanceled ? '취소' : (row.dhero_status ?? (DHERO_STATUS_LABEL[row.dhero_status_code ?? -1] ?? '접수됨'))}
              </span>
            </div>
            {#if dheroCanceled}
              <div class="info-row">
                <span class="info-label">두발히어로 취소</span>
                <span class="info-value dhero-reason-text">{dheroData?.canceledAt}{dheroData?.canceledReason ? ` · ${dheroData.canceledReason}` : ''}</span>
              </div>
            {/if}
            <div class="info-row">
              <span class="info-label">접수번호(bookId)</span>
              <span class="info-value mono">{row.tracking_number}</span>
            </div>
            <div class="info-row">
              <span class="info-label">택배사</span>
              <span class="info-value">{dheroCourierCode ?? '-'}</span>
            </div>
            <div class="info-row">
              <span class="info-label">운송장 번호</span>
              <span class="info-value mono">{row.tracking_number}</span>
            </div>
            {#if row.dhero_return_book_id}
              <div class="info-row">
                <span class="info-label">반송접수번호</span>
                <span class="info-value mono">{row.dhero_return_book_id}</span>
              </div>
            {/if}
            {#if dheroData?.deliveryRiderName}
              <div class="info-row">
                <span class="info-label">라이더</span>
                <span class="info-value">{dheroData.deliveryRiderName}{dheroData.deliveryRiderMobile ? ` · ${dheroData.deliveryRiderMobile}` : ''}</span>
              </div>
            {/if}
            {#if dheroData?.delayedDeliveries?.length}
              <div class="info-row">
                <span class="info-label">배송 지연</span>
                <span class="info-value">
                  {#each dheroData.delayedDeliveries as d}
                    <span class="dhero-reason-item">{d.reason}{d.delayedDate ? ` (${d.delayedDate})` : ''}</span>
                  {/each}
                </span>
              </div>
            {/if}
            {#if dheroData?.sentBackReason}
              <div class="info-row">
                <span class="info-label">반송 사유</span>
                <span class="info-value dhero-reason-text">{dheroData.sentBackReason}</span>
              </div>
            {/if}
            {#if dheroData?.lostReason}
              <div class="info-row">
                <span class="info-label">분실 사유</span>
                <span class="info-value dhero-reason-text">{dheroData.lostReason}</span>
              </div>
            {/if}
            {#if row.dhero_synced_at}
              <div class="info-row">
                <span class="info-label">마지막 동기화</span>
                <span class="info-value dhero-sync-time">{new Date(row.dhero_synced_at).toLocaleString('ko-KR')}</span>
              </div>
            {/if}
          </div>
          {#if dheroError}
            <div class="tracking-error-msg">상태 조회 실패: {dheroError}</div>
          {/if}
          <div class="tracking-action-row dhero-action-row">
            <button
              class="btn-dhero-refresh"
              onclick={refreshDheroStatus}
              disabled={dheroLoading}
            >
              상태 새로고침
            </button>
            {#if dheroCanceled}
              <!-- 두발히어로 쪽에서 이미 취소된 접수 — 다시 취소·반송 등록은 불가(412·400). 새 접수번호로 재접수만 허용 -->
              <button
                class="btn-dhero-book"
                onclick={registerDheroDelivery}
                disabled={dheroBookLoading}
              >
                {dheroBookLoading ? '접수 중...' : '두발히어로 배송 재접수'}
              </button>
            {:else}
              {#if !row.dhero_return_book_id}
                <button
                  class="btn-dhero-return"
                  onclick={registerDheroReturn}
                  disabled={dheroReturnLoading}
                >
                  {dheroReturnLoading ? '처리 중...' : '반송 등록'}
                </button>
              {/if}
              <button
                class="btn-dhero-cancel"
                onclick={cancelDheroDelivery}
                disabled={dheroCancelLoading}
              >
                {dheroCancelLoading ? '처리 중...' : '배송 취소'}
              </button>
            {/if}
          </div>
          {#if dheroCancelError}
            <div class="tracking-error-msg">{dheroCancelError}</div>
          {/if}
          {#if dheroCanceled && dheroBookError}
            <div class="tracking-error-msg">{dheroBookError}</div>
          {/if}
          {#if dheroReturnError}
            <div class="tracking-error-msg">{dheroReturnError}</div>
          {/if}
        {:else}
          <!-- 배송 미접수: 배송접수 버튼 -->
          <div class="info-section">
            <p class="dhero-pending-note">두발히어로 배송이 아직 접수되지 않았습니다.</p>
          </div>
          {#if dheroBookError}
            <div class="tracking-error-msg">{dheroBookError}</div>
          {/if}
          <div class="tracking-action-row">
            <button
              class="btn-dhero-book"
              onclick={registerDheroDelivery}
              disabled={dheroBookLoading}
            >
              {dheroBookLoading ? '접수 중...' : '두발히어로 배송접수'}
            </button>
          </div>
        {/if}
      {:else if trackingApplicable === true}
        <!-- ── 일반 수동 운송장 입력 뷰 — 수령방식이 배송형일 때만(2026-10-27, Stephen 지시). 방문·무인보관함·퀵서비스에는 운송장이 없다 ────── -->
        <!-- 제목 줄 + 입력 박스(+ 오류 문구)를 하나의 그룹으로 묶음(레이아웃 그룹핑만 — 스타일 변경 없음, 2026-10-08) -->
        <div class="tracking-group">
        <div class="section-title-row">
          <span class="section-title">운송장 정보</span>
          <div class="section-title-btns">
            <button
              type="button"
              class="btn-tracking-save btn-tracking-save--sm"
              onclick={saveTracking}
              disabled={trackingSaving}
            >{trackingSaving ? '저장 중...' : '운송장 저장'}</button>
          </div>
        </div>
        {#if trackingLoading}
          <div class="loading-box">운송장 정보 조회 중...</div>
        {:else}
          <div class="info-section">
            <div class="info-row">
              <span class="info-label">택배사</span>
              <input
                class="tracking-input"
                type="text"
                placeholder="예: CJ대한통운, 한진택배"
                bind:value={trackingCourierCode}
              />
            </div>
            <div class="info-row">
              <span class="info-label">운송장 번호</span>
              <input
                class="tracking-input"
                type="text"
                placeholder="운송장 번호 입력"
                bind:value={trackingNumber}
              />
            </div>
          </div>
          {#if trackingError}
            <div class="tracking-action-row">
              <span class="tracking-error-msg">{trackingError}</span>
            </div>
          {/if}
        {/if}
        </div>
      {/if}

      </div>
    {/if}

    <!-- ─── Tab 2: 고객정보 ─── -->
    {#if activeTab === 'customer'}
      <div class="info-section">
        <div class="info-row">
          <span class="info-label">고객명</span>
          <span class="info-value fw-bold">{row.customer_name ?? '-'}</span>
          {#if !hideCustomerLink}
          <a
            href="/cms/customers?selected={row.user_id}"
            target="_blank"
            rel="noopener noreferrer"
            class="btn-action"
          >고객 상세 보기 ↗</a>
          {/if}
        </div>
        <div class="info-row">
          <span class="info-label">이메일</span>
          <span class="info-value">{row.customer_email ?? '-'}</span>
        </div>
        <div class="info-row">
          <span class="info-label">전화번호</span>
          <span class="info-value">{row.customer_phone ?? '-'}</span>
        </div>
        <div class="info-row">
          <span class="info-label">멤버십 등급</span>
          <span class="info-value grade-badge grade-{row.membership_grade}">
            {gradeLabel(row.membership_grade)}
          </span>
        </div>
        <div class="info-row">
          <span class="info-label">크레이지스코어</span>
          <div class="score-wrap">
            <span class="score-num">{row.credit_score}점</span>
            <div class="score-bar-track">
              <div class="score-bar-fill" style="width:{row.credit_score}%"></div>
            </div>
          </div>
        </div>
        <!-- 본인증명·외국인증명 — 고객 관리 패널과 같은 공용 컴포넌트(CustomerDocRows): 유형 배지·등록일·승인 + 파일 보기/다운로드/재등록 -->
        {#if customerDocsLoading && !customerDocs}
          <div class="info-row"><span class="info-label">본인 증명</span><span class="doc-state-empty">조회 중…</span></div>
        {:else if customerDocs?.userId}
          <div class="doc-rows-host">
            <CustomerDocRows
              userId={customerDocs.userId}
              identityCount={customerDocs.identity.count}
              identityTypes={customerDocs.identity.types ?? null}
              identityVerifiedAt={customerDocs.identity.verifiedAt}
              identityApprovedAt={customerDocs.identity.approvedAt ?? null}
              isForeign={!!customerDocs.isForeign}
              foreignCount={customerDocs.foreign.count}
              foreignTypes={customerDocs.foreign.types ?? null}
              foreignStayType={customerDocs.foreign.stayType ?? null}
              foreignVerifiedAt={customerDocs.foreign.verifiedAt}
              foreignApprovedAt={customerDocs.foreign.approvedAt ?? null}
              canManage={canManagePaymentAndLocker}
              reservationId={row.reservation_id}
              onchanged={refreshCustomerDocs}
            />
          </div>
        {:else}
          <div class="info-row"><span class="info-label">본인 증명</span><span class="doc-state-empty">서류 정보를 불러오지 못했습니다.</span></div>
        {/if}
      </div>
    {/if}

    <!-- ─── Tab 3: 결제정보 ─── -->
    {#if activeTab === 'payment'}
      <!-- 주문 정보 (상시 표시) -->
      <div class="section-title">주문 정보</div>
      <div class="info-section">
        <div class="info-row">
          <span class="info-label">주문번호</span>
          <span class="info-value mono">
            {paymentDetail?.toss_order_id ?? (paymentLoading ? '조회 중…' : (row.order_key ?? '-'))}
          </span>
        </div>
        <div class="info-row">
          <span class="info-label">결제금액</span>
          <span class="info-value fw-bold">{formatAmount(row.order_amount)}</span>
        </div>
        <!-- 2026-09-09(Stephen 지적) — 아래 "정산내역" 섹션의 "회원등급 할인"·"할인쿠폰 적용"
             행과 완전히 중복되는 영역이라 제거함(이전엔 이 자리에 "주문 할인"·"쿠폰 할인"
             2개 행이 있었음). -->
        <div class="info-row">
          <span class="info-label">결제 상태</span>
          <span class="info-value">{row.payment_status ? (PAYMENT_STATUS_LABELS[row.payment_status] ?? row.payment_status) : '-'}</span>
        </div>
      </div>

      <!-- 2026-09-09(Stephen 지적) — "주문 정보"만으로는 최종금액이 어떻게 구성됐는지(기본요금
           대비 어떤 항목이 얼마씩 차감/가산됐는지) 전혀 설명이 안 됨. 별도 "정산내역" 섹션을
           신설해 기본 대여요금부터 최종 대여요금까지 전 구성요소를 항상 표시(Stephen 확정
           "모두 표시" — 값이 0이어도 숨기지 않음). 최종 대여요금은 재계산하지 않고 위 "주문
           정보"와 동일한 row.order_amount(=orders.final_amount, RPC가 이미 전부 반영해 저장한
           값)를 그대로 재사용 — "합산 요금 출처는 시스템에서 가져와야 한다"는 원칙 그대로. -->
      <div class="section-title">정산내역</div>
      <div class="info-section">
        <div class="info-row">
          <span class="info-label">기본 대여요금</span>
          <span class="info-value">{formatAmount(row.total_amount ?? 0)}</span>
        </div>
        <div class="info-row">
          <span class="info-label">회원등급 할인</span>
          <span class="info-value amount-discount">-{formatAmount(row.discount_amount ?? 0)}</span>
        </div>
        {#if (row.coupon_discount_amount ?? 0) > 0 && row.order_id != null}
          <!-- 쿠폰 사용 주문: 클릭하면 적용된 쿠폰 목록과 쿠폰별 할인율(금액)·할인 후 요금 계산을 펼친다(아코디언) -->
          <div class="coupon-acc">
            <button
              type="button"
              class="info-row coupon-acc-head"
              aria-expanded={couponAccOpen}
              aria-controls="coupon-acc-body"
              onclick={() => { couponAccOpen = !couponAccOpen }}
            >
              <span class="info-label">할인쿠폰 적용</span>
              <span class="info-value amount-discount">
                -{formatAmount(row.coupon_discount_amount ?? 0)}
                {#if orderCoupons && orderCoupons.steps.length > 0}
                  <span class="info-note">쿠폰 {orderCoupons.steps.length}장</span>
                {/if}
              </span>
              <span class="coupon-acc-chev"><ChevronIcon direction={couponAccOpen ? 'up' : 'down'} size={7} /></span>
            </button>

            {#if couponAccOpen}
              <div class="coupon-acc-body" id="coupon-acc-body">
                {#if orderCouponsLoading}
                  <div class="coupon-acc-msg">쿠폰 내역 조회 중…</div>
                {:else if orderCouponsError}
                  <div class="coupon-acc-msg coupon-acc-msg--error">{orderCouponsError}</div>
                {:else if !orderCoupons || orderCoupons.steps.length === 0}
                  <div class="coupon-acc-msg">쿠폰 상세 내역이 없습니다.</div>
                {:else}
                  <div class="coupon-total-row">
                    <span>기본 대여요금</span>
                    <b>{formatAmount(orderCoupons.totalAmount)}</b>
                  </div>
                  {#each orderCoupons.steps as st, i (st.couponId)}
                    <div class="coupon-step">
                      <div class="coupon-step-head">
                        <span class="coupon-step-no">{i + 1}</span>
                        <span class="coupon-step-name">{st.name}</span>
                        <span class="coupon-step-rate">{st.rateLabel}{st.scope === 'first_day' ? ' · 1일차 한정' : ''}</span>
                      </div>
                      <div class="coupon-step-calc">{couponCalcText(st)}</div>
                      <div class="coupon-step-result">
                        <span>{st.discountType === 'free_shipping' ? '배송비 잔액' : '할인 후 요금'}</span>
                        <span class="coupon-step-minus amount-discount">-{formatAmount(st.discountAmount)}</span>
                        <b>{formatAmount(st.balanceAfter)}</b>
                      </div>
                    </div>
                  {/each}
                  <div class="coupon-total-row coupon-total-row--sum">
                    <span>쿠폰 적용 후 대여요금 <span class="info-note">(쿠폰 할인 합계 -{formatAmount(orderCoupons.totalDiscount)})</span></span>
                    <b>{formatAmount(orderCoupons.finalBalance)}</b>
                  </div>
                  {#if !orderCoupons.consistent}
                    <div class="coupon-acc-msg coupon-acc-msg--error">
                      화면 계산 합계({formatAmount(orderCoupons.totalDiscount)})가 주문에 저장된 쿠폰 할인액({formatAmount(orderCoupons.storedDiscount)})과 다릅니다. 결제금액은 저장된 값을 기준으로 합니다.
                    </div>
                  {/if}
                {/if}
              </div>
            {/if}
          </div>
        {:else}
          <div class="info-row">
            <span class="info-label">할인쿠폰 적용</span>
            <span class="info-value amount-discount">-{formatAmount(row.coupon_discount_amount ?? 0)}</span>
          </div>
        {/if}
        <div class="info-row">
          <span class="info-label">포인트 사용</span>
          <span class="info-value amount-discount">-{formatAmount(row.selected_points ?? 0)}</span>
        </div>
        <div class="info-row">
          <span class="info-label">배송비</span>
          <span class="info-value">+{formatAmount(row.order_delivery_fee ?? 0)}</span>
        </div>
        <div class="info-row">
          <span class="info-label">부가세</span>
          <span class="info-value">
            {formatAmount(calcVatIncluded((row.total_amount ?? 0) - (row.discount_amount ?? 0)))}
            <span class="info-note">포함</span>
          </span>
        </div>
        <div class="info-row highlight-row">
          <span class="info-label">최종 대여요금</span>
          <span class="info-value fw-bold">{formatAmount(row.order_amount)}</span>
        </div>
      </div>

      {#if modifiedKeys.size > 0}
        <!-- Stage 4: 상품구성 편집 후 금액 정합은 이번 스코프 밖(플랜 "Out of Scope") —
             표시 금액이 실제 변경된 구성을 반영하지 않을 수 있음을 관리자에게 안내만 함 -->
        <div class="amount-sync-notice">
          상품 구성이 변경됐습니다. 위 금액은 변경 전 기준일 수 있으니 별도로 확인해주세요.
        </div>
      {/if}

      <!-- 같은 주문의 다른 상품 — 한 번에 결제된 여러 예약이 있을 때만 노출 -->
      {#if orderSiblingsLoading}
        <div class="section-title">같은 주문의 다른 상품</div>
        <div class="loading-box">주문 상품 조회 중...</div>
      {:else if orderSiblingsError}
        <div class="section-title">같은 주문의 다른 상품</div>
        <div class="error-box">{orderSiblingsError}</div>
      {:else if orderSiblings.length > 0}
        <div class="section-title">같은 주문의 다른 상품 ({orderSiblings.length}개)</div>
        <div class="info-section">
          {#each orderSiblings as sib (sib.reservationId)}
            <div class="info-row">
              <span class="info-label">{sib.reservationCode ?? `CZ-${String(sib.reservationId).padStart(5, '0')}`}</span>
              <span class="info-value">{sib.productName} · {STATUS_LABEL[sib.status] ?? sib.status}</span>
            </div>
          {/each}
        </div>
      {/if}

      <!-- RSV-B-C1: 환불실패 배지 — Toss 취소는 완료됐으나 DB 반영 실패 시 표시 -->
      {#if paymentDetail?.refund_failed_at}
        <div class="refund-failed-banner" role="alert">
          <span class="refund-failed-badge">⚠ 환불실패</span>
          <span class="refund-failed-desc">
            Toss 결제취소는 완료됐으나 DB 반영에 실패했습니다.
            Toss 콘솔에서 직접 확인 후 수동 처리가 필요합니다.
            {#if paymentDetail.refund_failure_reason}
              <br /><span class="refund-failed-reason">사유: {paymentDetail.refund_failure_reason}</span>
            {/if}
          </span>
        </div>
      {/if}

      <!-- PG 결제 정보 (lazy-fetch) -->
      <div class="section-title">PG 결제 정보</div>
      {#if paymentLoading}
        <div class="loading-box">결제 정보 조회 중...</div>
      {:else if paymentError}
        <div class="error-box">{paymentError}</div>
      {:else if !paymentDetail}
        <div class="empty-box">결제 정보가 없습니다. (결제 전 예약)</div>
      {:else}
        <div class="info-section">
          {#if paymentDetail.coupon_discount != null && paymentDetail.coupon_discount > 0}
            <div class="info-row">
              <span class="info-label">쿠폰 할인</span>
              <span class="info-value amount-discount">-{formatAmount(paymentDetail.coupon_discount)}</span>
            </div>
          {/if}
          {#if paymentDetail.point_amount != null && paymentDetail.point_amount > 0}
            <div class="info-row">
              <span class="info-label">포인트 적용</span>
              <span class="info-value amount-discount">-{formatAmount(paymentDetail.point_amount)}</span>
            </div>
          {/if}
          {#if paymentDetail.paid_amount != null}
            <div class="info-row">
              <span class="info-label">부가세 (10%)</span>
              <span class="info-value">
                {formatAmount(Math.floor(paymentDetail.paid_amount / 11))}
                <span class="info-note">포함</span>
              </span>
            </div>
          {/if}
          <div class="info-row highlight-row">
            <span class="info-label">최종 결제금액</span>
            <span class="info-value fw-bold">{formatAmount(paymentDetail.paid_amount)}</span>
          </div>
          <div class="info-row">
            <span class="info-label">결제수단</span>
            <span class="info-value">
              {paymentDetail.payment_method
                ? (PAYMENT_METHOD_LABELS[paymentDetail.payment_method] ?? paymentDetail.payment_method)
                : '-'}
            </span>
          </div>
          <div class="info-row">
            <span class="info-label">Toss 승인코드</span>
            <span class="info-value mono small">{paymentDetail.payment_key ?? '-'}</span>
          </div>
          <div class="info-row">
            <span class="info-label">카드 승인번호</span>
            <span class="info-value mono small">{cardApprovalNumber(paymentDetail)}</span>
          </div>
          <div class="info-row">
            <span class="info-label">결제 승인시간</span>
            <span class="info-value">{formatDateTime(paymentDetail.confirmed_at)}</span>
          </div>
          {#if paymentDetail.status === 'cancelled' || paymentDetail.pg_cancelled_at}
            <!-- 환불 정보(2026-10-14): 고객 자가취소 경로는 pg_cancelled_at을 기록하지 않아 환불시간이 비어 보이던 결함 — 환불 처리 시각(cancelled_at)으로 대체 표시 -->
            <div class="info-row">
              <span class="info-label">환불 상태</span>
              <span class="info-value">{PAYMENT_STATUS_LABELS[paymentDetail.status ?? ''] ?? paymentDetail.status ?? '-'}</span>
            </div>
            {#if paymentDetail.status === 'cancelled' && paymentDetail.paid_amount != null}
              <div class="info-row">
                <span class="info-label">환불 금액</span>
                <span class="info-value fw-bold">{formatAmount(paymentDetail.paid_amount)}</span>
              </div>
            {/if}
            <div class="info-row">
              <span class="info-label">취소 환불시간</span>
              <span class="info-value">{formatDateTime(paymentDetail.pg_cancelled_at ?? paymentDetail.cancelled_at)}</span>
            </div>
            {#if paymentDetail.cancel_reason}
              <div class="info-row">
                <span class="info-label">환불 사유</span>
                <span class="info-value">{paymentDetail.cancel_reason}</span>
              </div>
            {/if}
          {/if}
          <!-- PG(Toss) 실시간 조회 — DB 기록과 별개로 PG 쪽에서 취소가 실제 실행됐는지 확인 -->
          <div class="info-row">
            <span class="info-label">PG 취소 실행 상태</span>
            <span class="info-value">
              {#if pgStatusLoading}
                조회 중…
              {:else if pgStatus?.ok}
                {pgStatus.label}
                {#if (pgStatus.cancelledAmount ?? 0) > 0}
                  <span class="info-note">취소금액 {formatAmount(pgStatus.cancelledAmount ?? 0)}</span>
                {/if}
                {#if pgStatus.lastCancelledAt}
                  <span class="info-note">{formatDateTime(pgStatus.lastCancelledAt)}</span>
                {/if}
              {:else}
                {PG_STATUS_REASON[pgStatus?.reason ?? ''] ?? '조회 불가'}
              {/if}
            </span>
          </div>
        </div>
      {/if}

      <!-- 연체료(2026-11-02, Stephen 지시) — 목록 + 매니저 이상 [결제 확인]. 연체료가 없으면 아무것도 그리지 않는다. -->
      {#key row.reservation_id}
        <LateFeeSection reservationId={row.reservation_id} canConfirm={canManagePaymentAndLocker} />
      {/key}
    {/if}

    <!-- ─── Tab 4: 계약서 ─── -->
    {#if activeTab === 'contract'}
      <RentalContractViewer
        contractId={row.contract_id}
        contractPdfUrl={row.contract_pdf_url}
        autoSignedAt={row.auto_signed_at}
        customerSignedAt={row.customer_signed_at}
        signingToken={row.signing_token}
        signingsentAt={row.signing_sent_at}
        reservationId={row.reservation_id}
        reservationStatus={row.status}
        approvalLocked={contractApprovalLocked}
        productName={row.product_name}
        productCode={row.product_code}
        productCategory={row.product_category}
        rentalStart={row.rental_start}
        rentalEnd={row.rental_end}
        orderAmount={row.order_amount}
        pickupMethod={row.pickup_method}
        pickupTime={row.pickup_time}
        returnMethod={row.return_method}
        returnTime={row.return_time}
        {isRentalView}
        onrefresh={onrefresh}
      />
    {/if}

    <!-- ─── Tab: 검수 (고객이 등록한 반납 증빙 — 1단계 읽기 전용) ─── -->
    {#if activeTab === 'inspection'}
      <!-- 출고검수 카드 — 수령 전 상품 사진(무제한)·등록확인. 등록확인 시 고객 채팅으로 '대여상품 출고검수' 카드 전달 -->
      <div class="section-title-row">
        <div class="section-title">대여상품 출고검수</div>
        {#if !relConfirmed}
          <button type="button" class="btn-add-square" aria-label="출고검수 추가" title="출고검수 추가" onclick={addRelBlock}>＋</button>
        {/if}
      </div>
      <div class="ev-block rel-card" class:is-focus={relFocus} bind:this={relCardEl}>
        {#each relShown as block (block)}
          {@const images = relImagesOf(block)}
          <div class="rel-set">
            <!-- 상품이 여러 개인 주문만 — 이 묶음이 어느 상품인지(반납정보 직접 등록과 같은 칩) -->
            {#if relUnits.length > 1}
              {#if relConfirmed}
                <div class="ev-block-title">{relUnitName(relUnitOf(block))}</div>
              {:else}
                <div class="ev-chips">
                  {#each relUnits as u (u.reservationId)}
                    <button type="button" class="ev-chip ev-chip--name" class:ev-chip-on={relUnitOf(block) === u.reservationId} aria-pressed={relUnitOf(block) === u.reservationId} disabled={relUploading > 0 || relBusy} onclick={() => pickRelUnit(block, u.reservationId)}>{relUnitName(u.reservationId)}</button>
                  {/each}
                </div>
              {/if}
            {/if}
            {#if images.length > 0}
              <ImageGroupCard {images} title="출고검수" onremove={relConfirmed ? undefined : removeReleaseMedia} />
            {/if}
            {#if !relConfirmed}
              <div class="ev-thumbs">
                <label class="ev-thumb ev-thumb-add" aria-label="사진 추가">＋<input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" multiple disabled={!relReady || relUploading > 0 || relBusy} onchange={(e) => pickReleaseFiles(e, block)} /></label>
              </div>
            {/if}
            <!-- 체크리스트 — 대여관리(/cms/set/rental) '검수 체크리스트' 항목. 반납검수 직접 등록과 같은 칩, 등록 뒤에는 체크한 항목만 -->
            {#if relConfirmed}
              {#each relChecklist[block] ?? [] as label}<div class="ev-check">✓ {label}</div>{/each}
            {:else}
              <div class="ev-chips">
                {#each evChecklistItems as c (c.key)}
                  {@const on = relChecks[block]?.includes(c.key) ?? false}
                  <button type="button" class="ev-chip" class:ev-chip-on={on} aria-pressed={on} onclick={() => toggleRelCheck(block, c.key)}>{c.label}</button>
                {/each}
              </div>
            {/if}
          </div>
        {/each}
        <button type="button" class="btn-primary rel-check" disabled={relBusy || isSubmitting || relUploading > 0 || relDone || relMedia.length === 0} aria-pressed={relDone} onclick={handleReleaseConfirm}>
          {#if relDone}<CheckIcon checked />{/if}<span>등록확인</span>
        </button>
      </div>
      <div class="section-title-row">
        <div class="section-title">반납검수{evSubmission ? ` · ${EVIDENCE_METHOD_LABEL[evSubmission.method] ?? evSubmission.method}` : ''}</div>
        {#if !TERMINAL.has(row.status)}
          <button type="button" class="btn-add-square" aria-label="반납검수 추가" title="반납검수 추가" disabled={retLocked || retBusy} onclick={addRetSet}>＋</button>
        {/if}
      </div>
      <!-- 관리자 직접 등록(모든 반납 방식) — 출고검수와 같은 카드. 고객이 제출한 내용은 카드 아래 목록에 그대로 보인다 -->
      {#if !TERMINAL.has(row.status)}
        <div class="ev-block rel-card ret-card" bind:this={retCardEl}>
          {#each retSets as s (s.key)}
            {@const photos = s.media.filter((m) => m.kind === 'photo').map((m) => ({ key: m.path, name: m.file.name, url: m.previewUrl }))}
            <fieldset class="rel-set" class:is-locked={!canRegisterAdminReturn || evError !== null} disabled={retLocked || retBusy}>
              {#if retUnitIds.length > 1}
                <div class="ev-chips">
                  {#each retUnitIds as id (id)}
                    <button type="button" class="ev-chip ev-chip--name" class:ev-chip-on={retUnitOf(s) === id} aria-pressed={retUnitOf(s) === id} disabled={retUploading > 0} onclick={() => pickRetUnit(s, id)}>{retUnitName(id)}{evOrderUnits.find((u) => u.reservation_id === id)?.has_record ? ' ✓' : ''}</button>
                  {/each}
                </div>
              {/if}
              {#if photos.length > 0}
                <ImageGroupCard images={photos} title="반납검수" onremove={(path) => removeRetMedia(s, path)} />
              {/if}
              <div class="ev-thumbs">
                {#each s.media.filter((m) => m.kind === 'video') as m (m.path)}
                  <div class="ev-thumb">
                    <!-- svelte-ignore a11y_media_has_caption -->
                    <video src={m.previewUrl} muted></video>
                    <button type="button" class="ev-thumb-remove" onclick={() => removeRetMedia(s, m.path)} aria-label="첨부 삭제">✕</button>
                  </div>
                {/each}
                {#if s.media.length < INSPECTION_MEDIA_MAX}
                  <label class="ev-thumb ev-thumb-add" aria-label="사진 추가">＋<input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,video/mp4,video/quicktime,video/webm" multiple disabled={retUploading > 0} onchange={(e) => pickRetFiles(e, s)} /></label>
                {/if}
              </div>
              <div class="ev-chips">
                {#each evChecklistItems as c (c.key)}
                  <button type="button" class="ev-chip" class:ev-chip-on={s.checks.includes(c.key)} aria-pressed={s.checks.includes(c.key)} onclick={() => toggleRetCheck(s, c.key)}>{c.label}</button>
                {/each}
              </div>
              <textarea class="cancel-reason-input ev-textarea" rows="2" maxlength={INSPECTION_NOTE_MAX} placeholder="반납 내역 메모 (선택, 사진이 없으면 필수)" bind:value={s.memo}></textarea>
            </fieldset>
          {/each}
          <button type="button" class="btn-primary rel-check" disabled={relBusy || relUploading > 0 || retBusy || retUploading > 0 || (retDraft ? retLocked : !retHasRecord && !relReturnConfirmed)} aria-pressed={retDone} onclick={handleReturnConfirm}>
            {#if retDone}<CheckIcon checked />{/if}<span>등록확인</span>
          </button>
        </div>
      {/if}
      {#if !evLoading && !evError && missingUnits.length > 0}
        <div class="sms-empty" role="alert">반납 정보 미등록 상품: {missingUnits.map((u) => retUnitName(u.reservation_id)).join(', ')} — 모든 상품을 등록해야 검수 승인할 수 있어요.</div>
      {/if}
      {#if evLoading}
        <div class="sms-empty">제출 내용을 불러오는 중…</div>
      {:else if evError}
        <div class="sms-empty" role="alert">{evError}</div>
      {:else if evSubItems.length === 0 && TERMINAL.has(row.status)}
        <div class="sms-empty">고객이 등록한 반납 정보가 아직 없습니다.</div>
      {:else}
        <!-- 상품(예약)별 고객 제출 — 아코디언 목록: 헤더 = 상품 이름 · 품번 + 제출 일시, 펼치면 체크리스트·무인함 정보·이용 평가·사진 -->
        {#each evSubItems as it (it.rid)}
          {@const open = evSubOpen[it.rid] ?? evSubItems.length === 1}
          <div class="ev-block ev-block-sm cs-card">
            <button type="button" class="cs-card-head" aria-expanded={open} onclick={() => (evSubOpen[it.rid] = !open)}>
              <span class="cs-title">{it.name}{#if it.code}<span class="cs-title-code"> · {it.code}</span>{/if}</span>
              <span class="cs-date">제출 {smsDateLabel(it.submission.submitted_at)}</span>
              <ChevronIcon direction={open ? 'up' : 'down'} size={7} />
            </button>
            {#if open}
              <div class="cs-card-body">
                {#if it.submission.checklist.length > 0}
                  <div class="ev-block-title">장비 확인 체크리스트</div>
                  {#each it.submission.checklist as c (c.key)}
                    <div class="ev-check" class:ev-check-off={!c.checked}>{c.checked ? '✓' : '－'} {c.label}</div>
                  {/each}
                {/if}

                {#if it.submission.locker_number || it.submission.locker_password || it.submission.locker_password_hidden}
                  <div class="ev-block-title">무인함 정보 (고객 입력)</div>
                  <div class="ev-check">무인함 번호 {it.submission.locker_number ?? '-'}</div>
                  <div class="ev-check">비밀번호 {it.submission.locker_password_hidden ? '매니저 이상만 확인할 수 있어요' : (it.submission.locker_password ?? '-')}</div>
                {/if}

                {#if it.submission.customer_feedback || it.submission.customer_rating}
                  <div class="ev-block-title">고객 이용 평가{it.submission.customer_rating ? ` · ${it.submission.customer_rating}/5점` : ''}</div>
                  {#if it.submission.customer_feedback}<div class="ev-check">{it.submission.customer_feedback}</div>{/if}
                {/if}

                {#each it.groups as g (g.item_key)}
                  <div class="ev-block-title">{g.label} ({g.items.length})</div>
                  <div class="ev-thumbs">
                    {#each g.items as m (m.id)}
                      {#if !m.url}
                        <div class="ev-thumb ev-thumb-missing">불러올 수 없음</div>
                      {:else if m.kind === 'video'}
                        <!-- svelte-ignore a11y_media_has_caption -->
                        <video class="ev-thumb" src={m.url} controls preload="metadata"></video>
                      {:else if it.isOwn}
                        <button type="button" class="ev-thumb ev-thumb-btn" onclick={() => (evViewerIndex = evPhotoIndex(g.item_key, m.id))} aria-label={`${g.label} 크게 보기`}>
                          <img src={m.url} alt={g.label} />
                        </button>
                      {:else}
                        <a class="ev-thumb ev-thumb-btn" href={m.url} target="_blank" rel="noopener noreferrer"><img src={m.url} alt={g.label} /></a>
                      {/if}
                    {/each}
                  </div>
                {/each}
                {#if it.groups.length === 0}
                  <div class="ev-check ev-check-off">첨부된 사진이 없습니다.</div>
                {/if}
                {#if canInspect && ['return_requested', 'returned'].includes(evUnitStatus(it.rid))}
                  <div class="action-section action-section-end">
                    <button type="button" class="btn-ev-confirm" disabled={evUnitStatus(it.rid) !== 'return_requested' || confirmingUnit !== null || inspBusy} onclick={() => confirmUnit(it.rid)}>{evUnitStatus(it.rid) === 'return_requested' ? '검수확인' : '검수확인 완료'}</button>
                  </div>
                {/if}
              </div>
            {/if}
          </div>
        {/each}
      {/if}

      <!-- 관리자 직접 등록 목록 카드 — 등록한 관리자 이름 배지로 고객 제출과 구분, 카드를 눌러 상세를 펼친다 -->
      {#if !evLoading && !evError}
        {#each evAdminEntries as e (e.id)}
          <div class="ev-block cs-card">
            <button type="button" class="cs-card-head" aria-expanded={!!adminEntryOpen[e.id]} onclick={() => (adminEntryOpen[e.id] = !adminEntryOpen[e.id])}>
              <span class="cs-badge cs-badge-admin">관리자{e.registered_by_name ? ` · ${e.registered_by_name}` : ''}</span>
              <span class="cs-title">{isMultiOrder ? `${retUnitName(e.reservation_id)} — ` : ''}{e.memo?.trim() || (e.checklist.length > 0 ? e.checklist.join(' · ') : '사진 등록')}</span>
              <span class="cs-date">{smsDateLabel(e.created_at)}</span>
              <ChevronIcon direction={adminEntryOpen[e.id] ? 'up' : 'down'} size={7} />
            </button>
            {#if adminEntryOpen[e.id]}
              <div class="cs-card-body">
                {#if e.memo}<div class="ev-check">{e.memo}</div>{/if}
                {#each e.checklist as label}<div class="ev-check">✓ {label}</div>{/each}
                {#if e.media.length > 0}
                  <div class="ev-thumbs">
                    {#each e.media as m}
                      {#if !m.url}
                        <div class="ev-thumb ev-thumb-missing">불러올 수 없음</div>
                      {:else if m.kind === 'video'}
                        <!-- svelte-ignore a11y_media_has_caption -->
                        <video class="ev-thumb" src={m.url} controls preload="metadata"></video>
                      {:else}
                        <a class="ev-thumb ev-thumb-btn" href={m.url} target="_blank" rel="noopener noreferrer"><img src={m.url} alt="관리자 등록 반납 사진" /></a>
                      {/if}
                    {/each}
                  </div>
                {/if}
              </div>
            {/if}
          </div>
        {/each}
      {/if}

      {#if !evLoading && !evError && evInspection}
        <div class="section-title-row ev-insp-title">
          <div class="section-title">CS 접수 검수 · {INSPECTION_STATUS_LABEL[inspStatus]}</div>
        </div>

        <!-- CS 접수 등록 폼(목록 위, 2026-10-22 재구성): 칩 + 내용(100자, 목록 카드 제목을 겸함) -->
        {#if canInspect}
          {#if inspStatus !== 'issue' || row.status !== 'returned'}
            <div class="ev-block cs-form">
              <div class="ev-chips">
                {#each INSPECTION_ISSUE_TYPES as t (t.key)}
                  <button type="button" class="ev-chip" class:ev-chip-on={issueTypesSel.includes(t.key)} aria-pressed={issueTypesSel.includes(t.key)} onclick={() => toggleIssueType(t.key)}>{t.label}</button>
                {/each}
              </div>
              {#if issueTypesSel.includes(BILLING_ISSUE_KEY)}
                <!-- '청구' 하위 옵션 — 들여쓰고 면(lilac)으로 묶어 청구 항목에 딸린 선택임을 보여 준다 -->
                <div class="claim-sub">
                <div class="ev-chips">
                  {#each CLAIM_KINDS as k (k.key)}
                    <button type="button" class="ev-chip" class:ev-chip-on={issueClaimKinds.includes(k.key)} aria-pressed={issueClaimKinds.includes(k.key)} onclick={() => toggleClaimKind(k.key)}>{k.label}</button>
                  {/each}
                </div>
                <!-- 선택한 사유마다 금액 입력칸이 하나씩 생긴다(사유별 청구 금액) -->
                {#each issueClaimKinds as kind (kind)}
                  <div class="cs-input-row">
                    <input
                      type="text"
                      inputmode="numeric"
                      class="cancel-reason-input"
                      placeholder="{claimKindLabel(kind)} 청구 금액(원)"
                      aria-label="{claimKindLabel(kind)} 청구 금액(원)"
                      value={issueClaimAmounts[kind] ?? ''}
                      oninput={(e) => handleClaimAmountInput(kind, e.currentTarget.value, e instanceof InputEvent && e.isComposing)}
                      oncompositionend={(e) => handleClaimAmountInput(kind, e.currentTarget.value)}
                    />
                  </div>
                {/each}
                </div>
              {/if}
              <div class="cs-input-row">
                <input type="text" class="cancel-reason-input" maxlength={INSPECTION_ISSUE_TITLE_MAX} placeholder="내용을 입력하세요 (목록 카드 제목으로 표시돼요)" bind:value={issueDetail} />
                <span class="cs-count">{issueDetail.length}/{INSPECTION_ISSUE_TITLE_MAX}</span>
              </div>
              {#if issueTypesSel.length > 0}
                <div class="ev-thumbs">
                  {#each issueMedia as m, i (m.path)}
                    <div class="ev-thumb">
                      {#if m.kind === 'video'}
                        <!-- svelte-ignore a11y_media_has_caption -->
                        <video src={m.previewUrl} muted></video>
                      {:else}
                        <img src={m.previewUrl} alt={m.name} />
                      {/if}
                      <button type="button" class="ev-thumb-remove" onclick={() => removeIssueMedia(i)} aria-label="첨부 삭제">✕</button>
                    </div>
                  {/each}
                  {#if issueMedia.length < INSPECTION_MEDIA_MAX}
                    <label class="ev-thumb ev-thumb-add">＋<input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,video/mp4,video/quicktime,video/webm" multiple onchange={pickIssueFiles} /></label>
                  {/if}
                </div>
              {/if}
              <div class="action-section action-section-end">
                <button type="button" class="btn-danger-sm" disabled={inspBusy || issueUploading > 0 || issueTypesSel.length === 0 || !issueBillingReady} onclick={() => runInspection('issue')}>CS 접수 등록</button>
              </div>
            </div>
          {:else}
            <div class="ev-block">
              <div class="ev-block-title">CS 처리 완료 (추가 청구·협의 마감)</div>
              <textarea class="cancel-reason-input ev-textarea" rows="2" maxlength={INSPECTION_NOTE_MAX} placeholder="처리 메모 (선택)" bind:value={resolveNote}></textarea>
              <div class="action-section action-section-end">
                <button type="button" class="btn-primary" disabled={inspBusy} onclick={() => runInspection('resolve')}>완료 처리(추가청구)</button>
              </div>
            </div>
          {/if}
        {:else}
          <div class="sms-empty">검수 승인·CS 접수는 매니저 이상만 할 수 있습니다.</div>
        {/if}

        <!-- CS 목록 카드 — 고객 제출(고객CS)·관리자 등록(관리자CS)을 배지로 구분해 한 목록에 모으고, 카드를 눌러 상세를 펼친다 -->
        {#if csItems.length === 0}
          <div class="ev-meta">접수된 CS가 없습니다.</div>
        {/if}
        {#each csItems as c (c.key)}
          <div class="ev-block cs-card" class:cs-card-done={c.done}>
            <button type="button" class="cs-card-head" aria-expanded={!!csOpen[c.key]} onclick={() => (csOpen[c.key] = !csOpen[c.key])}>
              <span class="cs-badge" class:cs-badge-customer={c.who === 'customer'} class:cs-badge-admin={c.who === 'admin'}>{c.who === 'customer' ? '고객CS' : '관리자CS'}</span>
              <span class="cs-title">{c.title}</span>
              <span class="cs-date">{c.at ? smsDateLabel(c.at) : ''}</span>
              <ChevronIcon direction={csOpen[c.key] ? 'up' : 'down'} size={7} />
            </button>
            {#if csOpen[c.key]}
              <div class="cs-card-body">
                {#if c.detail}<div class="ev-check">{c.detail}</div>{/if}
                {#if c.claim}<div class="ev-check">청구 {c.claim}</div>{/if}
                {#if c.pending}<div class="ev-meta">고객이 아직 증빙을 등록하지 않았어요.</div>{/if}
                {#if c.assignee}<div class="ev-meta">담당 {c.assignee}</div>{/if}
                {#if c.resolvedAt}<div class="ev-meta">처리 완료 {smsDateLabel(c.resolvedAt)}</div>{/if}
                {#if c.note}<div class="ev-check">처리 메모: {c.note}</div>{/if}
                {#if c.media.length > 0}
                  <div class="ev-thumbs">
                    {#each c.media as m}
                      {#if !m.url}
                        <div class="ev-thumb ev-thumb-missing">불러올 수 없음</div>
                      {:else if m.kind === 'video'}
                        <!-- svelte-ignore a11y_media_has_caption -->
                        <video class="ev-thumb" src={m.url} controls preload="metadata"></video>
                      {:else}
                        <a class="ev-thumb ev-thumb-btn" href={m.url} target="_blank" rel="noopener noreferrer"><img src={m.url} alt="CS 증빙" /></a>
                      {/if}
                    {/each}
                  </div>
                {/if}
              </div>
            {/if}
          </div>
        {/each}

        {#if (inspStatus === 'pass' || inspStatus === 'resolved') && evInspection.issues.length === 0}
          <div class="ev-block">
            <div class="ev-block-title">{inspStatus === 'pass' ? '검수 통과 — 이상 없이 대여가 완료 처리됐어요.' : '검수 완료'}</div>
            {#if evInspection.inspected_at}<div class="ev-meta">승인 {smsDateLabel(evInspection.inspected_at)}</div>{/if}
          </div>
        {/if}
      {/if}
    {/if}

    <!-- ─── Tab 5: 알림발송 ─── -->
    {#if activeTab === 'sms'}
      <div class="section-title-row">
        <div class="section-title">문자 발송 내역{smsPhoneMasked ? ` · 수신 ${smsPhoneMasked}` : ''}</div>
      </div>
      {#if smsLoading}
        <div class="sms-empty">발송 결과를 불러오는 중…</div>
      {:else if smsError}
        <div class="sms-empty" role="alert">{smsError}</div>
      {:else if smsCards.length === 0}
        <div class="sms-empty">이 예약으로 발송된 문자가 없습니다.</div>
      {:else}
        {#if smsNotice}<div class="sms-notice" role="status">{smsNotice}</div>{/if}
        <div class="sms-card-list">
          {#each smsCards as c (c.log_id)}
            <div class="sms-card">
              <div class="sms-card-main">
                <span class="sms-card-title">{c.label}</span>
                <span class="sms-card-meta">{smsDateLabel(c.sent_at)}{c.kind ? ` · ${c.kind}` : ''}</span>
              </div>
              <div class="sms-card-result">
                <span class="sms-badge sms-badge-{c.state}">{c.state_label}</span>
                {#if c.state !== 'delivered' && (c.reason || c.status_code)}
                  <span class="sms-card-reason">{c.reason ?? ''}{c.status_code ? ` (${c.status_code})` : ''}</span>
                {/if}
              </div>
            </div>
          {/each}
        </div>
        <div class="sms-hint">'미도착 의심'은 이통사 접수 후 30분이 지나도 단말 도착 결과가 오지 않은 문자입니다. 해당 번호로 단말 수신 여부를 직접 확인해 주세요.</div>
      {/if}
    {/if}

  </div>
    <!-- 하단 공통 액션바(2026-10-22, Stephen 확정) — 패널 헤더처럼 모든 탭에서 항상 보인다.
         상태 전환·파손 신고·채팅 알림·이슈 사전 접수 버튼을 모두 노출하고, 현재 상태칩 단계에 따라 활성/비활성만 바뀐다. -->
    <div class="panel-action-bar">
      <!-- 상태 액션 버튼 -->
      <div class="action-section" class:action-section-end={row.status === 'hold' && !isRentalView} class:action-section-tiles={isRentalView}>
        <!-- 예약 단계: 승인하기 / 거부 — reservation 뷰 전용 -->
        {#if row.status === 'hold' && !isRentalView}
          {#if orderSiblings.length > 0}
            <p class="order-batch-note">
              이 예약은 같은 주문의 다른 상품 {orderSiblings.length}건과 하나의 예약입니다.
              예약승인을 누르면 주문의 모든 상품이 함께 처리되고, 계약서는 주문당 1건으로 고객에게 한 번에 발송됩니다.
            </p>
          {/if}
          <form method="POST" action="/cms/reservation?/approveReservation" use:enhance={approveEnhance}>
            <input type="hidden" name="reservation_id" value={row.reservation_id} />
            <button type="submit" class="btn-primary" disabled={isSubmitting || approveState !== 'ready'}>{approveLabel}</button>
          </form>
          <button type="button" class="btn-danger-sm" onclick={openCancelModal} disabled={isSubmitting || !canChangeOrCancelReservation} title={!canChangeOrCancelReservation ? '예약변경 및 취소 권한이 없습니다' : undefined}>예약취소</button>

        <!-- 대여 라이프사이클: 출고 처리 → 수령 확인 → 반납 접수/처리 (2026-10-27 ④, Stephen 확정 — 하단 버튼 하나).
             같은 주문에 상품이 여러 개여도 버튼 하나가 주문 전체를 다음 단계로 처리한다(updateOrderStatus — 가장 덜 진행된 단계의 상품 대상, 고객 알림·두발히어로 접수는 주문당 1회).
             상품별 처리 줄(구 Q1 B안)은 위쪽 "상품 정보"와 정보가 중복이라 제거했다. 상품별 실물 확인은 모바일 QR 스캔이 맡는다. 단일 상품 주문은 기존 updateStatus 그대로. -->
        {:else if dheroManagedShipped && nextStatus(row.status, row.pickup_method, row.return_method)}
          <!-- 두발히어로 자동 접수 건(반출중): 자동 전환에 맡기고, 자동으로 안 넘어간 경우에만 [배송완료 확인]으로 두발히어로를 직접 조회한다(2026-11-18, Stephen 확정) -->
          {#if dheroDeliveryCheckNeeded}
            <button
              type="button"
              class="btn-action"
              style:order={1}
              disabled={dheroDeliveryCheckLoading || siblingsPending}
              onclick={checkDheroDeliveryManually}
              title="두발히어로에서 배송 상태를 직접 조회해, 배송완료이면 대여중으로 전환합니다"
            >
              {@render tileText(dheroDeliveryCheckLoading ? '확인 중...' : nextLabel(row.status, actionPickupMethod, row.return_method))}
            </button>
          {/if}
        {:else if nextStatus(row.status, row.pickup_method, row.return_method)}
          <!-- 반출중(shipped) 단계의 [수령 확인]은 [배송알림 발송] 바로 오른쪽에 둔다(2026-11-18, Stephen 지시) — 알림 버튼 줄과 같은 줄에서 CSS order 로만 위치 조정 -->
          <form
            bind:this={lifecycleForm}
            method="POST"
            action={isMultiOrder ? '/cms/reservation?/updateOrderStatus' : '/cms/reservation?/updateStatus'}
            style:order={row.status === 'shipped' && actionPickupMethod !== 'visit' ? 1 : null}
            use:enhance={async ({ cancel }) => {
              const approved = relApproved
              if (siblingsPending || siblingsFailed) {
                cancel()
                if (siblingsFailed) { csToast.warning('함께 담긴 상품 정보를 다시 불러옵니다. 버튼을 확인한 뒤 다시 눌러 주세요.'); rentalSiblingsFetchedForId = null }
                return
              }
              const releaseMessage = releaseConfirmMessage({
                status: row.status,
                pickupMethod: row.pickup_method,
                startDate: row.rental_start,
                reservationCode: row.reservation_code,
                itemCount: isMultiOrder ? row.order_item_count : 1,
              })
              if (releaseMessage && !approved && !window.confirm(releaseMessage)) { cancel(); return }
              // 출고는 출고검수 등록확인에서만 시작된다 — 고객 채팅 전달이 끝나야 단계를 바꾼다
              const movingId = row.status === 'confirmed' || (row.status === 'shipped' && actionPickupMethod === 'visit') ? row.reservation_id : null
              if (row.status === 'confirmed' && !(await confirmRelease('release', true))) { cancel(); return }
              const moveList = movingId !== null && !!onreleased
              if (moveList) oncancelstate?.(true) // 실시간 새로고침이 먼저 와도 목록 이동 전까지 패널을 닫지 않는다
              isSubmitting = true
              return async ({ result, update }) => {
                if (!moveList) isSubmitting = false // 목록을 옮기는 출고는 이동이 끝날 때까지 다시 누를 수 없게 둔다
                if (result.type === 'success') {
                  const data = (result.data ?? {}) as { processed?: number[]; failed?: { id: number; message: string }[]; skipped?: number[]; waiting?: number[]; dhero_book_failed?: string }
                  if (isMultiOrder) {
                    const nameOf = (id: number) => lifecycleUnits.find((u) => u.reservationId === id)?.name ?? `#${id}`
                    const summary = summarizeOrderTransition(data, nameOf)
                    if (summary.level === 'warning') csToast.warning(summary.text)
                    else csToast.success(summary.text)
                  } else {
                    csToast.success('상태가 변경되었습니다.')
                  }
                  if (typeof data.dhero_book_failed === 'string') csToast.warning(data.dhero_book_failed + ' 운송장 정보를 확인해 주세요.')
                  // 처리 후 형제 목록(각 상품 상태)을 다시 조회해 화면에 남은 이전 상태를 없앤다
                  rentalSiblingsFetchedForId = null
                  if (!moveList) onrefresh()
                }
                else {
                  csToast.error(actionErrorMessage(result))
                  rentalSiblingsFetchedForId = null // 다른 직원이 먼저 처리해 거절됐을 수 있다 — 남은 상품을 다시 읽는다
                  if (moveList) oncancelstate?.(false)
                }
                if (result.type !== 'error') await update(moveList ? { invalidateAll: false } : undefined) // 통신 오류는 안내만 — 오류 화면으로 넘어가지 않게
                try {
                  if (moveList && result.type === 'success' && movingId !== null) await onreleased?.(movingId)
                } finally {
                  // 출고 이동을 기다린 경우에만 여기서 푼다 — 그 밖에는 위에서 이미 풀었고, 다시 풀면 그 사이 누른 다른 버튼의 잠금까지 풀린다
                  if (moveList) isSubmitting = false
                }
              }
            }}
          >
            <input type="hidden" name="reservation_id" value={row.reservation_id} />
            <input type="hidden" name="status" value={nextStatus(row.status, row.pickup_method, row.return_method)} />
            {#if shippedNeedsSiblings}<input type="hidden" name="pickup_group" value={actionPickupMethod === 'visit' ? 'visit' : 'delivery'} />{/if}
            <button
              type={row.status === 'confirmed' ? 'button' : 'submit'}
              class="btn-action"
              disabled={isSubmitting || relBusy || siblingsPending}
              onclick={row.status === 'confirmed' ? openReleaseInspection : undefined}
              title={isMultiOrder ? `같은 주문의 ${row.order_item_count}개 상품이 함께 처리됩니다${row.status_mixed ? ' (이미 더 진행된 상품은 그대로 둡니다)' : ''}` : undefined}
            >
              {@render tileText(nextLabel(row.status, actionPickupMethod, row.return_method))}
            </button>
          </form>
        {/if}

        <!-- 파손 신고 접수는 하단 버튼이 아니라 '검수' 탭의 이슈 등록(외관 파손 태그)으로 통합됐다(2026-10-22, Stephen 확정) — 고객 신고는 채팅으로 받아 관리자가 검수 탭에서 수동 등록한다. -->

        <!-- 채팅 알림 발송 — action-section과 한 행으로 병렬 정렬(2026-09-14) -->
        {#if NOTIFY_VISIBLE}
          {#each NOTIFY_BUTTONS as nb (nb.type)}
            {@const stageOk = nb.statuses.includes(row.status)}
            <form
              method="POST"
              action="/cms/rentals?/sendChatNotify"
              style:order={row.status === 'shipped' && nb.type !== 'shipment_notify' ? 2 : null}
              use:enhance={() => {
                isSubmitting = true
                return async ({ result, update }) => {
                  isSubmitting = false
                  if (result.type === 'success') {
                    csToast.success('채팅 알림을 발송했습니다.')
                    markNotifySent(row.reservation_id, nb.type)
                  } else {
                    csToast.error(actionErrorMessage(result))
                  }
                  await update()
                }
              }}
            >
              <input type="hidden" name="reservation_id" value={row.reservation_id} />
              <input type="hidden" name="notify_type" value={nb.type} />
              <button
                type="submit"
                class="btn-notify"
                disabled={isSubmitting || !stageOk}
                title={stageOk ? undefined : nb.stageHint}
                onclick={(e) => {
                  if (wasRecentlySent(row.reservation_id, nb.type)) {
                    if (!window.confirm('이미 최근에 발송된 알림입니다. 다시 보내시겠습니까?')) {
                      e.preventDefault()
                    }
                  }
                }}
              >
                {@render tileText(nb.label)}
              </button>
            </form>
          {/each}
        {/if}

        <!-- CS 사전 이슈 접수 — 크레이지챗/전화로 장비 이상·파손·분실이 접수된 예약. 반납완료가 되면 자동으로 검수 칩(이슈)으로 간다 -->
        <button
          type="button"
          class="btn-notify"
          disabled={priorBusy || !canPriorIssue}
          title={canPriorIssue ? undefined : '계약완료~반납요청 단계에서 매니저 이상이 사용할 수 있어요'}
          onclick={() => runPriorIssue('register')}
        >{@render tileText(priorOn ? 'CS 접수 재요청' : 'CS 접수 등록')}</button>
        {#if priorOn && canPriorIssue}
          <button type="button" class="btn-notify" disabled={priorBusy} onclick={() => runPriorIssue('cancel')}>{@render tileText('CS 접수 해제')}</button>
        {/if}

        <!-- 단계 되돌리기(2026-11-08, Stephen 확정 A안) — 반납중→대여중 / 대여중→반출중·계약완료. 반출중 되돌리기는 제외. 매니저 이상만(모바일 CMS 는 cmsRole 미전달로 숨김) -->
        {#if canManagePaymentAndLocker && isRentalView && revertTarget(row.status, row.pickup_method)}
          <form
            bind:this={revertFormEl}
            method="POST"
            action="/cms/reservation?/revertStatus"
            use:enhance={() => {
              isSubmitting = true
              return async ({ result, update }) => {
                isSubmitting = false
                if (result.type === 'success') {
                  const data = (result.data ?? {}) as { failed?: { id: number; message: string }[] }
                  if (data.failed && data.failed.length > 0) csToast.warning(`일부 상품은 되돌리지 못했어요: ${data.failed[0].message}`)
                  else csToast.success('이전 단계로 되돌렸어요.')
                  rentalSiblingsFetchedForId = null
                  onrefresh()
                } else {
                  csToast.error(actionErrorMessage(result))
                }
                await update()
              }
            }}
          >
            <input type="hidden" name="reservation_id" value={row.reservation_id} />
            <input type="hidden" name="status" value={row.status} />
            <input type="hidden" name="reason" value={revertReason} />
            <button type="button" class="btn-notify btn-revert" disabled={isSubmitting} onclick={askRevert}>{@render tileText(revertLabel(row.status, row.pickup_method))}</button>
          </form>
        {/if}
      </div>
    </div>
 </div>
</div>

{#snippet tileText(label: string)}
  {#each tileLines(label) as line, i}{#if i > 0}{' '}<br />{/if}{line}{/each}
{/snippet}

{#snippet lockerSubmittedRows()}
  <!-- 고객이 반납 제출 화면에서 등록한 무인함 번호·비밀번호·제출 일시·사진(2026-11-06) — 관리자 입력과 구분되는 읽기 전용 -->
  {#if evSubmission}
    <div class="info-section locker-submitted">
      <div class="info-row">
        <span class="info-label">고객 제출 정보</span>
        <span class="info-value">무인함 번호 {evSubmission.locker_number ?? '-'} · 비밀번호 {evSubmission.locker_password_hidden ? '매니저 이상만 확인할 수 있어요' : (evSubmission.locker_password ?? '-')}</span>
      </div>
      <div class="info-row">
        <span class="info-label">제출 일시</span>
        <span class="info-value">{formatKstDateTime(evSubmission.submitted_at)}</span>
      </div>
      {#each evGroups as g (g.item_key)}
        <div class="info-row">
          <span class="info-label">{g.label}</span>
          <div class="ev-thumbs">
            {#each g.items as m (m.id)}
              {#if !m.url}
                <div class="ev-thumb ev-thumb-missing">불러올 수 없음</div>
              {:else if m.kind === 'video'}
                <!-- svelte-ignore a11y_media_has_caption -->
                <video class="ev-thumb" src={m.url} controls preload="metadata"></video>
              {:else}
                <button type="button" class="ev-thumb ev-thumb-btn" onclick={() => (evViewerIndex = evPhotoIndex(g.item_key, m.id))} aria-label={`${g.label} 크게 보기`}>
                  <img src={m.url} alt={g.label} />
                </button>
              {/if}
            {/each}
          </div>
        </div>
      {/each}
    </div>
  {/if}
{/snippet}

{#if evViewerIndex !== null && evViewerItems.length > 0}
  <MediaViewer items={evViewerItems} bind:index={evViewerIndex} title="반납 증빙" onclose={() => (evViewerIndex = null)} />
{/if}

{#if enableQrVerify}
  <QrScannerOverlay
    bind:open={qrOverlayOpen}
    onDetected={handleProductQrDetected}
    onClose={() => (qrOverlayOpen = false)}
  />
{/if}

<!-- 취소사유 등록 창 — [예약취소] 3곳(신청대기 헤더·하단, 계약완료 헤더, 고객 취소 확인)이 함께 쓴다 -->
<form method="POST" action="/cms/reservation?/updateStatus" use:enhance={cancelEnhance} bind:this={cancelFormEl} hidden>
  <input type="hidden" name="reservation_id" value={row.reservation_id} />
  <input type="hidden" name="status" value="cancelled" />
</form>
{#if relConfirmFor === row.reservation_id}
  <ReleaseConfirmModal
    message={relConfirmText()}
    photos={relMedia.map((m) => ({ key: m.path, url: m.url, label: relUnitName(relUnitOf(m.block)), uploadedAt: m.uploaded_at ?? null }))}
    onclose={() => (relConfirmFor = null)}
    onsubmit={approveRelease}
  />
{/if}
{#if cancelModalForId === row.reservation_id}
  <CancelReasonModal
    busy={isCancelling || isConfirmingCancel}
    initialCode={row.status === 'cancelled' ? cancelReasonId : null}
    initialNote={row.status === 'cancelled' ? cancelReasonNote : ''}
    onclose={() => (cancelModalForId = null)}
    onsubmit={submitCancelReason}
  />
{/if}

<!-- Stage 4: 상품 검색 및 선택 모달 — transform 조상 서브트리 밖에 독립 렌더링
     (ui-mobile.md "CSS transform + position:fixed 충돌" 원칙 준수) -->
<ReservationProductFinderModal
  open={showFinderModal}
  onclose={() => (showFinderModal = false)}
  onselect={handleFinderSelect}
  baseProductId={finderModalPurpose === 'option' ? row.product_id : null}
/>

<style>
  .panel {
    background: var(--cs-white);
    border-radius: var(--cms-radius-md);
    box-shadow: 0px 1px 4px rgba(0,0,0,0.06);
    display: flex;
    flex-direction: column;
    height: 100%;
    overflow: hidden;
  }

  /* 헤더·탭·본문 3영역을 하나로 묶는 래퍼 — .panel의 flex column 흐름을 그대로 이어받아
     기존 레이아웃(헤더·탭 고정 높이, 본문만 스크롤)과 시각적으로 동일하게 동작 */
  .panel-content {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }

  /* 패널 헤더 */
  .panel-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 16px 20px;
    border-bottom: 1px solid var(--cs-lilac);
    flex-shrink: 0;
  }
  /* 헤더 아래 여정 줄이 이어질 때는 헤더 구분선을 여정 줄 아래로 넘긴다 */
  .panel-header.panel-header-joined { border-bottom: none; padding-bottom: 8px; }
  .panel-journey { padding: 0 20px 12px; border-bottom: 1px solid var(--cs-lilac); flex-shrink: 0; }
  /* 상태 배지 — 패널을 열거나 상태가 바뀔 때 1회 버블(오버슈트·언더슈트 후 안착) */
  .panel-status { animation: status-bubble 0.5s ease-out both; transform-origin: 50% 60%; }
  @keyframes status-bubble {
    0%   { transform: scale(0.8); opacity: 0; }
    45%  { transform: scale(1.18); opacity: 1; }
    72%  { transform: scale(0.95); }
    100% { transform: scale(1); }
  }
  @media (prefers-reduced-motion: reduce) { .panel-status { animation: none; } }
  .panel-title-wrap {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .panel-label {
    font: var(--text-pc-script-12);
    color: var(--cs-text-light);
  }
  .panel-id {
    font: var(--text-pc-body-14);
    font-weight: 700;
    color: var(--cs-text);
    font-family: monospace;
  }
  .panel-status {
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: var(--radius-sm);
    font: var(--text-pc-script-12);
    font-weight: 700;
    background: rgba(59,47,138,0.10);
    color: var(--cs-purple);
  }
  .payment-contract-badge {
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: var(--radius-sm);
    font: var(--text-pc-script-12);
    font-weight: 700;
    background: rgba(245,158,11,0.12);
    color: var(--cs-warning);
  }
  /* 헤더 액션 그룹 — 예약변경·예약취소·QR·닫기 묶음 */
  .panel-header-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-left: auto;
  }

  /* 삭제 안전장치 토스트 표준(cms-uiux.md §0-10-B) — 전역 클래스가 아니라 화면마다
     ProductDetailPanel.svelte .btn-danger 정본을 그대로 복사하는 scoped 스타일.
     예약변경은 동일 구조의 퍼플 버전으로 짝을 맞춤(같은 헤더 버튼 그룹 내 크기 통일). */
  /* 고객정보 탭 서류 상태 — 고객 관리 패널(.info-val-empty·.badge-approved)과 같은 색 언어 */
  .doc-state-empty { font: var(--text-pc-script-12); color: var(--cs-text-light); }
  /* 본인·외국인 증명 서류 행(공용 CustomerDocRows) — 이 패널의 info-row 규격(padding 10px 14px·라벨 96px)에 맞춤 */
  .doc-rows-host { --dr-row-pad: 10px 14px; --dr-label-w: 96px; --dr-indent: 122px; --dr-row-border: var(--cs-lilac); --dr-label-weight: 700; display: flex; flex-direction: column; }

  .btn-header-action {
    height: 44px;
    padding: 0 20px;
    background: var(--cs-purple);
    color: var(--cs-white);
    border: none;
    border-radius: var(--radius-md);
    font: var(--text-pc-body-14);
    white-space: nowrap;
    cursor: pointer;
    transition: background 0.12s;
  }
  .btn-header-action:hover:not(:disabled) { background: var(--cs-purple-dark); }
  .btn-header-action:disabled { opacity: 0.6; cursor: not-allowed; }

  .btn-header-action--danger {
    background: var(--cs-red-badge);
  }
  .btn-header-action--danger:hover:not(:disabled) { background: var(--cs-red); }

  .close-btn {
    width: 28px; height: 28px;
    display: flex; align-items: center; justify-content: center;
    border: none; background: none;
    cursor: pointer;
    font-size: 14px; color: var(--cs-text-mid);
    border-radius: 6px;
    transition: background 0.12s;
  }
  .close-btn:hover { background: var(--cs-surface-gray); }

  /* 탭 */
  .panel-tabs {
    display: flex;
    padding: 16px 8px;
    border-bottom: 1px solid var(--cs-lilac);
    flex-shrink: 0;
  }
  .tab {
    flex: 1;
    padding: 10px 8px;
    background: none;
    border: none;
    border-bottom: 2px solid transparent;
    cursor: pointer;
    font: var(--text-pc-script-12);
    font-weight: 400;
    color: var(--cs-text-mid);
    transition: color 0.12s, border-color 0.12s;
    white-space: nowrap;
  }
  /* 모바일 대여현황 전용(largeTabs) — 탭 글자 한 사이즈 크게(12→14px) + 볼드(--text-pc-body-14) */
  .panel-tabs--large .tab { font: var(--text-pc-body-14); font-weight: 700; }
  .panel-tabs--large .tab { padding-inline: 2px; } /* 탭이 하나 늘어(주문정보) 좌우 여백을 줄인다 */
  /* 탭 수량 배지 — 단계 칩 숫자 배지(rentals/+page.svelte .chip-count)·상품 패널 탭 배지와 같은 스타일: 18px 알약·descript-10·red-xlight 면/red 글자 */
  .tab-count-badge {
    display: inline-flex; align-items: center; justify-content: center;
    min-width: 18px; height: 18px; margin-left: 5px; padding: 0 5px;
    border-radius: var(--radius-full, 99px);
    font: var(--text-pc-descript-10); line-height: 18px;
    background: var(--cs-red-xlight); color: var(--cs-red);
    vertical-align: middle;
  }
  .tab:hover   { color: var(--cs-purple); }
  .tab-active  { color: var(--cs-purple); border-bottom-color: var(--cs-purple); font-weight: 700; }

  /* 패널 바디 */
  .panel-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 32px 20px 20px;
    display: block;
  }
  .panel-body > * + * {
    margin-top: 10px;
  }

  /* 섹션 타이틀 */
  .section-title {
    font: var(--text-pc-script-12);
    font-weight: 700;
    color: var(--cs-text-mid);
    padding: 4px 0 2px;
  }

  .section-title-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  /* 여정 스테퍼(위 둥근 박스)와 첫 구역 제목 '대여 정보' 사이 세로 여백 — 아래 구역들과 같은 24px (2026-10-08) */
  :global(.journey-stepper) + .section-title { margin-top: 24px; }
  .section-title-row .section-title { padding: 4px 0 2px; }
  /* 운송장 정보 제목행(저장 버튼 포함)과 아래 입력 박스(.info-section) 사이 분리 여백 — 이 그룹에만 적용 */
  .rental-shipping-group .section-title-row { margin-bottom: 12px; }
  /* 대여 방법 · 무인보관함 배정정보 · 운송장 정보 그룹 간 세로 여백 공통(20px) — 기본 .panel-body > * + *(10px)보다 우선 */
  .panel-body > .rental-method-group,
  .panel-body > .locker-group,
  .panel-body > .rental-shipping-group { margin-top: 20px; }

  /* 알림발송 탭 — 카드형 목록(inlineListRow 표준: gray-150 + 15px 반경) */
  .sms-card-list { display: flex; flex-direction: column; gap: 12px; }
  .sms-card {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 15px 20px;
    border-radius: var(--cms-radius-md);
    background: var(--cs-surface-gray);
  }
  .sms-card-main   { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .sms-card-title  { font: var(--text-pc-body-14); font-weight: 700; color: var(--cs-text); }
  .sms-card-meta   { font: var(--text-pc-script-12); color: var(--cs-text-light); }
  .sms-card-result { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; flex-shrink: 0; }
  .sms-card-reason { font: var(--text-pc-script-12); color: var(--cs-text-light); text-align: right; max-width: 220px; }
  .sms-badge {
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: var(--radius-sm);
    font: var(--text-pc-script-12);
    line-height: 1.6;
    white-space: nowrap;
  }
  .sms-badge-delivered   { background: rgba(16, 185, 129, 0.12); color: var(--cs-success-light); }
  .sms-badge-pending     { background: rgba(59, 47, 138, 0.08);  color: var(--cs-purple); }
  .sms-badge-undelivered,
  .sms-badge-failed      { background: rgba(255, 53, 53, 0.10);  color: var(--cs-red-badge); }
  .sms-badge-unknown     { background: rgba(102, 102, 102, 0.10); color: var(--cs-text-light); }
  .sms-empty  { font: var(--text-pc-body-14); color: var(--cs-text-light); padding: 24px 0; text-align: center; }
  /* 검수 탭(반납 증빙) — 카드 면은 --cs-surface-gray 면 위주, 보더 없음 */
  .ev-meta { font: var(--text-pc-script-12); color: var(--cs-text-light); margin-bottom: 12px; }
  .ev-block { background: var(--cs-surface-gray); border-radius: var(--cms-radius-sm); padding: 14px 16px; margin-bottom: 12px; display: flex; flex-direction: column; gap: 8px; }
  .ev-block-title { font: var(--text-pc-body-14); color: var(--cs-text); font-weight: 700; }
  .ev-check { font: var(--text-pc-body-14); color: var(--cs-text); }
  /* 검수 탭 '고객 반납정보 등록' 영역 블록(체크리스트·무인함·이용 평가·사진 그룹·같은 주문 다른 상품 제출)은 제목·항목 글자를 한 사이즈 작게(14px → 12px, 굵기 유지; 2026-11-12 Stephen 지시) */
  .ev-block-sm .ev-block-title { font: var(--text-pc-script-12); font-weight: 700; }
  /* 항목 글자(✓ 체크리스트·이용 평가·무인함 번호 등)는 볼드 없음 — 토큰 기본 굵기 400(2026-11-12 Stephen 지시) */
  .ev-block-sm .ev-check { font: var(--text-pc-script-12); }
  .ev-check-off { color: var(--cs-text-light); }
  .ev-thumbs { display: flex; flex-wrap: wrap; gap: 8px; }
  .ev-thumb { width: 96px; height: 96px; border-radius: var(--cms-radius-sm); object-fit: cover; background: var(--cs-white); overflow: hidden; display: flex; align-items: center; justify-content: center; }
  .ev-thumb-btn { padding: 0; border: none; cursor: pointer; }
  .ev-thumb-btn img { width: 100%; height: 100%; object-fit: cover; }
  /* 고객 반납정보 등록 영역과 CS 접수 검수(CS 처리 완료 블록 포함) 영역을 분명히 나눈다 — 기존 20px → 32px → 48px(32px의 +50%, 2026-11-12 Stephen 지시) */
  .ev-insp-title { margin-top: 48px; }
  /* CS 접수 등록 폼 — 칩 + 내용 한 줄(100자) */
  .cs-input-row { display: flex; align-items: center; gap: 8px; }
  .cs-input-row .cancel-reason-input { flex: 1; min-width: 0; }
  .cs-input-row .cancel-reason-input:focus { background: var(--cs-white); } /* 선택(포커스) 시 화이트 면 */
  .cs-count { font: var(--text-pc-script-12); color: var(--cs-text-light); flex-shrink: 0; }
  /* CS 목록 카드 — 배지 · 제목(말줄임) · 날짜 · 펼침 */
  .cs-card { gap: 0; }
  .cs-card-head { display: flex; align-items: center; gap: 10px; width: 100%; padding: 0; border: none; background: transparent; cursor: pointer; text-align: left; color: var(--cs-text); }
  .cs-badge { flex-shrink: 0; display: inline-flex; align-items: center; height: 22px; padding: 0 10px; border-radius: var(--radius-sm); font: var(--text-pc-script-12); font-weight: 700; white-space: nowrap; }
  .cs-badge-customer { background: var(--cs-red-xlight); color: var(--cs-red); }
  .cs-badge-admin { background: var(--cs-purple-op10); color: var(--cs-purple); }
  /* CS 목록 카드 제목 14px → 12px 한 사이즈 작게(굵기 유지, 2026-11-12 Stephen 지시) */
  .cs-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: var(--text-pc-script-12); font-weight: 700; }
  .cs-title-code { color: var(--cs-text-light); font-weight: 400; } /* 아코디언 제목의 품번 — 상품 이름과 구분되게 옅은 글자 */
  .cs-date { flex-shrink: 0; font: var(--text-pc-script-12); color: var(--cs-text-light); }
  .cs-card-body { display: flex; flex-direction: column; gap: 8px; padding-top: 12px; }
  .cs-card-done .cs-title { color: var(--cs-text-light); }
  .ev-chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .ev-chip { height: 36px; padding: 0 14px; border: none; border-radius: var(--cms-radius-sm); background: var(--cs-white); color: var(--cs-text); font: var(--text-pc-script-12); cursor: pointer; transition: background 0.15s; }
  /* 상품 이름 칩 — 이름이 길어도 잘리거나 칩 밖으로 넘치지 않게 전체를 좌측 정렬로 줄바꿈해 보여 준다(1개 이상 목록) */
  .ev-chip--name { height: auto; min-height: 36px; max-width: 100%; padding: 8px 14px; text-align: left; white-space: normal; overflow-wrap: anywhere; line-height: 1.5; }
  .ev-chip:hover:not(.ev-chip-on) { background: var(--cs-lilac); }
  .ev-chip-on { background: var(--cs-purple); color: var(--cs-white); }
  .ev-textarea { resize: vertical; min-height: 64px; }
  .ev-thumb { position: relative; }
  .ev-thumb img, .ev-thumb video { width: 100%; height: 100%; object-fit: cover; }
  /* 하단 출고 버튼으로 들어왔을 때 출고검수 카드를 아웃라인으로 강조(2026-12-23 Stephen 지시) */
  .rel-card { scroll-margin-top: 72px; gap: 24px; } /* 72px = 카드 위 제목 줄까지 보이게 */
  .rel-set { display: flex; flex-direction: column; gap: 8px; }
  fieldset.rel-set { min-width: 0; margin: 0; padding: 0; border: none; }
  .rel-set.is-locked { opacity: 0.5; }
  .rel-set.is-locked :is(button, label, textarea) { cursor: default; }
  .rel-card.is-focus { outline: 2px solid var(--cs-purple); }
  /* 등록확인 — 표준 대형 버튼(.btn-primary, §0-10-G). 확인을 마치면 연보라 면 + 체크로 구분한다 */
  .rel-check { display: inline-flex; align-items: center; justify-content: center; gap: 8px; align-self: flex-start; min-width: 120px; --check-w: 18px; }
  .btn-primary.rel-check { background: var(--cs-purple); padding: 0 20px; } /* 전역 .cms-shell .btn-primary(네이비)보다 우선 */
  .btn-primary.rel-check:disabled { background: var(--cs-disabled-button); }
  @media (hover: hover) { .btn-primary.rel-check:hover:not(:disabled) { background: var(--cs-purple-hover); } }
  .btn-primary.rel-check[aria-pressed='true'], .btn-primary.rel-check[aria-pressed='true']:disabled { background: var(--cs-lilac); color: var(--cs-purple); }
  .btn-primary.rel-check[aria-pressed='true']:disabled { cursor: default; }
  @media (hover: hover) { .btn-primary.rel-check[aria-pressed='true']:hover:not(:disabled) { background: var(--cs-purple-pale); } }
  .ev-thumb-add { cursor: pointer; color: var(--cs-purple); font: var(--text-pc-title-18); }
  .ev-thumb-add input { display: none; }
  .ev-thumb-remove { position: absolute; top: 4px; right: 4px; width: 28px; height: 28px; border: none; border-radius: 50%; background: rgba(16, 11, 50, 0.6); color: #fff; font-size: 13px; line-height: 1; cursor: pointer; }
  .ev-thumb-remove:hover { background: var(--cs-red-badge); }
  .ev-thumb-missing { font: var(--text-pc-script-12); color: var(--cs-text-light); text-align: center; }
  .sms-notice { font: var(--text-pc-script-12); color: var(--cs-red-badge); }
  .sms-hint   { font: var(--text-pc-script-12); color: var(--cs-text-light); line-height: 1.6; }

  /* 취소·환불 사유 — 선택(SuggestPicker) + 추가 입력, 자동 저장 */
  .cancel-reason-box {
    display: flex;
    flex-direction: column;
    gap: 8px;
    overflow: visible; /* SuggestPicker 목록 레이어가 잘리지 않게 */
  }
  .cancel-reason-input {
    width: 100%;
    font: var(--text-pc-script-12); /* 한 사이즈 작게(14→12px), 굵기는 기존 700 유지 */
    font-weight: 700;
    padding: 10px 14px;
    border: 1px solid var(--cs-lilac);
    border-radius: var(--cms-radius-sm);
    background: var(--cs-surface-gray);
    color: var(--cs-text);
    outline: none;
  }
  .cancel-reason-input:focus { border-color: var(--cs-purple); }
  /* 안내 문구(placeholder)는 입력값보다 옅게 — 보조 텍스트 토큰 */
  .cancel-reason-input::placeholder { color: var(--cs-text-placeholder); }
  .cancel-reason-note-wrap { position: relative; }
  .cancel-reason-note-wrap .cancel-reason-input { padding-right: 64px; }
  .cancel-reason-count {
    position: absolute;
    right: 12px;
    top: 50%;
    transform: translateY(-50%);
    font: var(--text-pc-script-12);
    color: var(--cs-text-light);
    pointer-events: none;
  }
  .cancel-reason-status { font: var(--text-pc-script-12); color: var(--cs-text-light); text-align: right; min-height: 1em; }
  /* 회색 스텝퍼 박스 안이라 입력칸은 흰 바탕으로 구분 */
  .cancel-reason-box .cancel-reason-input { background: var(--cs-white); }
  /* 저장 완료 상태는 비활성 BG 토큰(박스와 같은 surface-gray), 다시 선택(:focus)하면 활성 BG(white)로 복귀 — cms-uiux.md §0-10-H */
  .cancel-reason-box .cancel-reason-input.is-saved:not(:focus) { background: var(--cs-bg-row-hover); }

  .section-title-btns {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .qr-verify-icon-btn {
    width: 32px;
    height: 32px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--cs-surface-gray);
    border: none;
    border-radius: var(--radius-sm);
    color: var(--cs-purple);
    cursor: pointer;
  }

  /* Stage 4: 상품 편집 UI */
  /* cms-uiux.md §0-10-F DetailPanel 전용 버튼 — 소형 (라운드 사각형·아웃라인·12px/700) */
  .btn-add-small {
    display: inline-flex;
    justify-content: center;
    align-items: center;
    min-width: 78px;
    font-size: 12px;
    font-weight: 700;
    line-height: 1.4;
    padding: 8px 14px;
    border: 1px solid var(--cs-text-mid);
    border-radius: var(--cms-radius-sm);
    background: var(--cs-surface-gray);
    color: var(--cs-text-mid);
    cursor: pointer;
    white-space: nowrap;
    transition: background 0.15s, color 0.15s;
  }
  .btn-add-small:hover:not(:disabled) {
    background: var(--cs-text-mid);
    color: var(--cs-white);
  }
  .btn-add-small:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .btn-delete-icon {
    flex-shrink: 0;
    width: 24px;
    height: 24px;
    display: flex;
    align-items: center;
    justify-content: center;
    border: none;
    border-radius: var(--cms-radius-sm);
    background: var(--cs-surface-gray);
    color: var(--cs-text-mid);
    font-size: 13px;
    cursor: pointer;
    transition: background 0.15s, color 0.15s;
  }
  .btn-delete-icon:hover:not(:disabled) {
    background: rgba(207,0,0,0.12);
    color: var(--cs-error);
  }
  .btn-delete-icon--pending {
    background: var(--cs-error);
    color: #fff;
  }
  .btn-delete-icon--pending:hover:not(:disabled) {
    background: #a80000;
    color: #fff;
  }
  .btn-delete-icon:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  /* 초소형 라운드 버튼형 — cms-uiux.md §0-10-C 정본(.btn-reassign-small) 그대로.
     호버 컬러 반전 원칙: 기본 bg↔폰트 컬러 토큰을 그대로 뒤바꿈, 다른 색상 추가 금지 */
  .btn-reassign-small {
    flex-shrink: 0;
    font-size: 11px;
    font-weight: 600;
    padding: 5px 10px;
    border: none;
    border-radius: var(--radius-full);
    background: var(--cs-surface-gray);
    color: var(--cs-text-mid);
    cursor: pointer;
    white-space: nowrap;
    transition: background 0.15s, color 0.15s;
  }
  .btn-reassign-small:hover {
    background: var(--cs-text-mid);
    color: var(--cs-white);
  }
  .btn-reassign-small:disabled { opacity: 0.5; cursor: not-allowed; }

  /* 무인보관함 안내 발송 대상 콤보([수령]·[반납]) — 모양은 초소형 라운드 버튼형(§0-10-C, .btn-reassign-small과 동일),
     선택(ON) 컬러는 CMS 콤보 ON/OFF 표준(§14: 활성 = --cs-purple 채움 + 흰 글자). border·box-shadow 없음 */
  .locker-leg-group { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
  .locker-leg-btn {
    flex-shrink: 0;
    font-size: 11px;
    font-weight: 600;
    padding: 5px 10px;
    border: none;
    border-radius: var(--radius-full);
    background: var(--cs-surface-gray);
    color: var(--cs-text-mid);
    cursor: pointer;
    white-space: nowrap;
    transition: background 0.15s, color 0.15s;
  }
  .locker-leg-btn:hover:not(:disabled):not(.locker-leg-btn--on) {
    background: var(--cs-text-mid);
    color: var(--cs-white);
  }
  .locker-leg-btn--on { background: var(--cs-purple); color: var(--cs-white); }
  .locker-leg-btn--on:disabled { opacity: 1; cursor: default; }
  .locker-leg-btn:disabled:not(.locker-leg-btn--on) { opacity: 0.38; cursor: not-allowed; }

  /* 상품 코드 행 + 재배정 줄을 하나의 그룹으로 — 그룹 안은 구분선 없이 이어지고 아래 구분선은 그룹 전체에 1줄(2026-10-06) */
  .unit-block {
    border-bottom: 1px solid var(--cs-lilac);
  }
  .unit-block .info-row {
    border-bottom: none;
  }
  .unit-block:last-child {
    border-bottom: none;
  }
  /* 재배정이 열린 동안 그룹 전체를 한 면으로 표시(.highlight-row와 같은 옅은 보라 면 — 재배정 버튼 배경(--cs-surface-gray)과 구분되도록) */
  .unit-block--open {
    background: rgba(59,47,138,0.04);
  }
  .reassign-row {
    padding: 6px 14px 10px;
  }
  .reassign-meta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 6px;
  }
  .reassign-count {
    font-size: 12px;
    color: var(--cs-text-mid);
  }
  .reassign-note {
    margin: 0 0 6px;
    font-size: 12px;
    line-height: 1.5;
    color: var(--cs-text-mid);
  }
  /* 재배정 줄이 열린 상품 그룹만 클리핑 해제 — SuggestPicker 목록 레이어가 잘리지 않게 */
  .info-section.picker-open {
    overflow: visible;
  }
  .reassign-picker-wrap {
    width: 100%;
  }
  .reassign-input {
    width: 100%;
    font-size: 13px;
    padding: 6px 10px;
    border: 1px solid var(--cs-lilac);
    border-radius: var(--cms-radius-sm);
    background: var(--cs-surface-gray);
    color: var(--cs-text);
    outline: none;
  }
  .reassign-input:focus {
    border-color: var(--cs-purple);
  }
  .reassign-loading,
  .reassign-error,
  .reassign-empty {
    font-size: 12px;
    color: var(--cs-text-mid);
    font-style: italic;
  }
  .reassign-error { color: var(--cs-error); }
  /* 결합상품 행 — 상품명 옆 상품코드 */
  .bundle-code { margin-left: 8px; }

  /* 옵션상품 수량 "-" — 메인상품 카드와 톤 통일(.qty-count-badge 옆 소형 원형 버튼) */
  .opt-qty-minus-small {
    width: 22px;
    height: 22px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 1px solid var(--cs-lilac);
    border-radius: 50%;
    background: var(--cs-surface-gray);
    color: var(--cs-text);
    font-size: 14px;
    line-height: 1;
    cursor: pointer;
    transition: background 0.12s;
    vertical-align: middle;
    margin-left: 6px;
  }
  .opt-qty-minus-small:hover:not(:disabled) {
    background: var(--cs-purple);
    border-color: var(--cs-purple);
    color: #fff;
  }
  .opt-qty-minus-small:disabled {
    opacity: 0.35;
    cursor: not-allowed;
  }

  /* Stage 4 UX 재수정(2026-09-03): 그룹당 카드 1장 + 상품코드 행 반복 방식으로 전환하며
     +/- 스텝퍼(.prod-qty-*)는 제거 — "수량"은 이제 상품코드 행 개수 자체로 표현되고, 증가는
     아래 .btn-add-unit-small, 감소는 각 상품코드 행의 .btn-delete-icon이 담당한다. */
  .qty-count-badge {
    display: inline-block;
    margin-left: 6px;
    padding: 1px 8px;
    border-radius: var(--radius-full, 99px);
    background: var(--cs-lilac);
    color: var(--cs-purple);
    font-size: 11px;
    font-weight: 700;
    vertical-align: middle;
  }

  /* 반납정보 관리자 직접 등록 [+] — 라운드 정사각(초소형 라운드 버튼형 §0-10-C 색 반전 규칙: 면 BG, 호버 시 BG↔글자색 반전, 보더·그림자 없음) */
  .btn-add-square {
    flex-shrink: 0; width: 30px; height: 30px; padding: 0; border: none;
    border-radius: var(--cms-radius-sm);
    background: var(--cs-surface-gray); color: var(--cs-text-mid);
    font: var(--text-pc-title-16); line-height: 1; cursor: pointer;
    transition: background 0.15s, color 0.15s;
  }
  .btn-add-square:hover:not(:disabled) { background: var(--cs-text-mid); color: var(--cs-white); }
  .btn-add-square:disabled { opacity: 0.5; cursor: default; }
  .btn-add-unit-small {
    height: 28px;
    padding: 0 12px;
    border: 1.5px dashed var(--cs-purple);
    border-radius: var(--cms-radius-sm);
    background: transparent;
    color: var(--cs-purple);
    font-size: 12px;
    font-weight: 700;
    cursor: pointer;
    transition: background 0.15s, color 0.15s;
  }
  .btn-add-unit-small:hover:not(:disabled) {
    background: var(--cs-purple);
    color: #fff;
  }
  .btn-add-unit-small:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  /* Stage 4: 결제정보 탭 — 상품구성 변경 후 금액 별도확인 안내(cs-warning 톤) */
  .amount-sync-notice {
    margin: 4px 0 12px;
    padding: 8px 12px;
    border-radius: var(--cms-radius-sm);
    background: rgba(245, 158, 11, 0.12);
    color: var(--cs-warning);
    font: var(--text-pc-script-12);
    font-weight: 600;
  }

  /* Stage 4: 클라이언트 세션 한정 "수정" 배지 — cs-info(정보 파랑) 톤, cms-uiux.md §7-6 배지 계열 */
  .badge-modified {
    display: inline-block;
    margin-left: 6px;
    padding: 1px 8px;
    border-radius: var(--radius-full, 99px);
    background: rgba(14, 165, 233, 0.12);
    color: var(--cs-info);
    font-size: 11px;
    font-weight: 700;
    vertical-align: middle;
  }

  /* 정보 섹션 */
  .info-section {
    display: flex;
    flex-direction: column;
    gap: 0;
    border: 1px solid var(--cs-lilac);
    border-radius: var(--cms-radius-sm);
    overflow: hidden;
  }
  .info-row {
    display: flex;
    align-items: center;
    padding: 10px 14px;
    border-bottom: 1px solid var(--cs-lilac);
    gap: 12px;
  }
  .info-row:last-child { border-bottom: none; }
  .highlight-row { background: rgba(59,47,138,0.04); }

  /* 예약 QR 코드(2026-08-26, ProductDetailPanel .qr-wrap/.qr-dl-btn 패턴 재사용) — 패널
     헤더로 이동 배치 + 원래 88px 대비 50% 축소(44px) */
  .reservation-qr-wrap {
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
  }
  .reservation-qr-wrap canvas { display: block; width: 44px; height: 44px; border-radius: var(--cms-radius-sm); border: 1px solid var(--cs-surface-gray); }
  /* QR 이미지가 곧 저장 버튼 — 버튼 BG 는 평소 투명, 호버 시 BG 색만 바뀐다(outline·box-shadow 금지, cms bds §0-10). 터치 타겟 52px(QR 44px + 패딩 4px×2) */
  .reservation-qr-wrap .qr-dl-btn {
    display: block; background: transparent; border: none;
    cursor: pointer; padding: 4px; border-radius: var(--cms-radius-sm);
    transition: background 0.12s;
  }
  .reservation-qr-wrap .qr-dl-btn:hover { background: var(--cs-lilac); }
  /* reservation-qr-wrap--header: 헤더 내 panel-header-actions 그룹으로 이동 — 별도 modifier 불필요 */

  .info-label {
    flex: 0 0 96px;
    font: var(--text-pc-script-12);
    color: var(--cs-text-mid);
    font-weight: 700;
  }
  .info-value {
    flex: 1;
    font: var(--text-pc-body-14);
    color: var(--cs-text);
  }
  /* 고객 요청사항 — 여러 줄 입력도 줄바꿈 그대로 보이게(읽기 전용 표시 전용) */
  .info-row-note { align-items: flex-start; }
  .info-value-note { white-space: pre-wrap; overflow-wrap: anywhere; }
  .info-note {
    font-size: 11px;
    color: var(--cs-text-light);
    margin-left: 4px;
  }
  .fw-bold { font-weight: 700; }
  .mono    { font-family: monospace; }
  .small   { font-size: 11px; word-break: break-all; }

  /* 승인 이력 섹션 (Stage 2, Q3 확정, 2026-08-31) */
  .approval-step-label {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .approval-step-dot {
    flex-shrink: 0;
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }
  .approval-step-dot--done      { background: var(--cs-purple); }
  .approval-step-dot--confirmed { background: var(--cs-orange, #FF4500); }
  .amount-discount { color: var(--cs-error, #ef4444); }

  /* 할인쿠폰 적용 아코디언(2026-10-02) — 머리는 기존 .info-row 모양 유지, 호버는 배경색만, 외곽선·그림자 없음 */
  .coupon-acc { border-bottom: 1px solid var(--cs-lilac); }
  .coupon-acc-head {
    width: 100%;
    background: transparent;
    border: none;
    text-align: left;
    font: inherit;
    cursor: pointer;
    transition: background 0.12s;
  }
  .coupon-acc-head:hover { background: var(--cs-surface-gray); }
  .coupon-acc-chev { flex-shrink: 0; display: inline-flex; align-items: center; }
  .coupon-acc-body {
    padding: 12px 14px;
    background: var(--cs-surface-gray);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .coupon-acc-msg { font: var(--text-pc-script-12); color: var(--cs-text-mid); text-align: center; padding: 8px 0; }
  .coupon-acc-msg--error { color: var(--cs-error, #ef4444); }
  .coupon-total-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 0 2px;
    font: var(--text-pc-script-12);
    color: var(--cs-text-mid);
    font-weight: 700;
  }
  .coupon-total-row b { font: var(--text-pc-body-14); color: var(--cs-text); font-weight: 700; }
  .coupon-total-row--sum { padding-top: 4px; }
  .coupon-total-row--sum b { color: var(--cs-purple); }
  .coupon-step {
    background: var(--cs-white);
    border-radius: var(--cms-radius-sm);
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .coupon-step-head { display: flex; align-items: center; gap: 8px; }
  .coupon-step-no {
    flex-shrink: 0;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: var(--cs-lilac);
    color: var(--cs-purple-dark);
    font: var(--text-pc-script-12);
    font-weight: 700;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .coupon-step-name { flex: 1; min-width: 0; font: var(--text-pc-body-14); color: var(--cs-text); font-weight: 700; word-break: keep-all; }
  .coupon-step-rate {
    flex-shrink: 0;
    padding: 2px 8px;
    border-radius: var(--radius-sm);
    background: var(--cs-lilac);
    color: var(--cs-purple-dark);
    font: var(--text-pc-script-12);
    font-weight: 700;
    white-space: nowrap;
  }
  .coupon-step-calc { font: var(--text-pc-script-12); color: var(--cs-text-mid); }
  .coupon-step-result {
    display: flex;
    align-items: center;
    gap: 8px;
    font: var(--text-pc-script-12);
    color: var(--cs-text-mid);
  }
  .coupon-step-result > span:first-child { flex: 1; font-weight: 700; }
  .coupon-step-minus { font-weight: 700; }
  .coupon-step-result b { font: var(--text-pc-body-14); color: var(--cs-text); font-weight: 700; min-width: 84px; text-align: right; }
  .sibling-status-badge {
    display: inline-block;
    margin-left: 8px;
    font-size: 11px;
    font-weight: 400;
    background: var(--cs-surface-gray);
    padding: 2px 6px;
    border-radius: 4px;
    color: var(--cs-text-mid);
  }

  /* 상품 썸네일 */
  .product-thumb {
    width: 60px;
    height: 60px;
    object-fit: cover;
    border-radius: var(--radius-sm);
    display: block;
  }

  /* 로딩/에러/빈 상자 */
  .loading-box, .error-box, .empty-box {
    padding: 20px 16px;
    text-align: center;
    font: var(--text-pc-script-12);
    border: 1px solid var(--cs-lilac);
    border-radius: var(--cms-radius-sm);
  }
  .loading-box { color: var(--cs-text-mid); }
  .error-box   { color: var(--cs-error, #ef4444); background: rgba(239,68,68,0.04); }
  .empty-box   { color: var(--cs-text-light); }

  /* 등급 배지 */
  .grade-badge {
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: var(--radius-sm);
    font: var(--text-pc-script-12);
    font-weight: 700;
  }
  .grade-none  { background: var(--cs-surface-gray); color: var(--cs-text-mid); }
  .grade-easy  { background: rgba(14,165,233,0.12);  color: var(--cs-info); }
  .grade-pop   { background: rgba(59,47,138,0.10);   color: var(--cs-purple); }
  .grade-crazy { background: rgba(255,69,0,0.12);    color: var(--cs-orange); }
  .grade-admin { background: var(--cs-lilac);        color: var(--cs-purple-dark); }

  /* 스코어 */
  .score-wrap {
    display: flex;
    align-items: center;
    gap: 10px;
    flex: 1;
  }
  .score-num { font: var(--text-pc-body-14); font-weight: 700; color: var(--cs-text); }
  .score-bar-track {
    flex: 1;
    height: 6px;
    background: var(--cs-lilac);
    border-radius: 3px;
    overflow: hidden;
  }
  .score-bar-fill {
    height: 100%;
    background: var(--cs-purple);
    border-radius: 3px;
    transition: width 0.3s ease;
  }

  /* 하단 공통 액션바 — 헤더(.panel-header)와 같은 좌우 20px·구분선 구조, 본문만 스크롤되고 바는 항상 보인다 */
  .panel-action-bar {
    flex-shrink: 0;
    padding: 16px 20px;
    border-top: 1px solid var(--cs-lilac);
    background: var(--cs-white);
    max-height: 40%;
    overflow-y: auto;
  }
  .panel-action-bar .action-section { margin-top: 0; }

  /* 액션 섹션 */
  .action-section {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    margin-top: 32px; /* spacing-4xl — cms-uiux.md DetailPanel 레이아웃 표준과 동일 값 */
  }
  .order-batch-note {
    flex-basis: 100%;
    margin: 0 0 4px;
    padding: 8px 10px;
    background: var(--cs-surface-gray);
    border-radius: var(--cms-radius-sm);
    font: var(--text-pc-script-12);
    color: var(--cs-text-mid);
    line-height: 1.5;
  }

  /* 버튼 */
  /* cms-uiux.md §0-10 ctaPrimaryPurple(44px·radius-md 15px·0 20px·14px/700) — 컬러 토큰은 기존 유지 */
  .btn-primary {
    display: inline-flex;
    align-items: center;
    height: 44px;
    padding: 0 20px;
    background: var(--cs-purple);
    color: var(--cs-white);
    border: none;
    border-radius: var(--cms-radius-md);
    font: var(--text-pc-body-14);
    font-weight: 700;
    cursor: pointer;
    transition: background 0.12s;
    text-decoration: none;
  }
  .btn-primary:hover    { background: var(--cs-purple-hover); }
  /* 전역 `.cms-shell .btn-primary`(ctaPrimary 네이비·padding 0 30px)와 명시도가 같아 소스 순서로 밀리므로,
     기존 퍼플 컬러 토큰·padding 20px을 유지하도록 컨텍스트 셀렉터로 명시도를 올림(!important 미사용) */
  /* 예약 단계(승인하기/거부) 버튼 그룹만 우측 끝 정렬 — 다른 상태의 액션행은 기존 좌측 정렬 유지 */
  .action-section.action-section-end { justify-content: flex-end; }
  /* 상품 카드 [검수확인] — DetailPanel 소형 실행 버튼(§0-10-F) 아웃라인 없는 변형: 면 색만, 호버·터치는 배경 토큰 변경 */
  /* '청구' 하위 옵션 묶음 — 들여쓰기 + lilac 면으로 항목 칩과 구분 */
  .claim-sub { display: flex; flex-direction: column; gap: 10px; margin-left: 24px; padding: 12px; border-radius: var(--cms-radius-sm); background: var(--cs-lilac); }
  .btn-ev-confirm {
    min-width: 78px; text-align: center; flex-shrink: 0;
    font-size: 12px; font-weight: 700; line-height: 1.4; padding: 8px 14px;
    border: none; border-radius: var(--cms-radius-sm);
    background: var(--cs-lilac); color: var(--cs-text-mid);
    cursor: pointer; white-space: nowrap; transition: background 0.15s, color 0.15s;
  }
  @media (hover: hover) { .btn-ev-confirm:hover:not(:disabled) { background: var(--cs-text-mid); color: var(--cs-white); } }
  .btn-ev-confirm:active:not(:disabled) { background: var(--cs-text-mid); color: var(--cs-white); }
  .btn-ev-confirm:disabled { opacity: 0.5; cursor: default; }
  .action-section .btn-primary { background: var(--cs-purple); padding: 0 20px; }
  .action-section .btn-primary:hover:not(:disabled) { background: var(--cs-purple-hover); }
  .btn-primary:disabled { background: var(--cs-disabled-button); cursor: not-allowed; }

  .btn-action {
    display: inline-flex;
    align-items: center;
    height: 34px;
    padding: 0 16px;
    background: var(--cs-purple);
    color: var(--cs-white);
    border: none;
    border-radius: var(--cms-radius-sm);
    font: var(--text-pc-script-12);
    font-weight: 700;
    cursor: pointer;
    transition: background 0.12s;
    text-decoration: none;
  }
  .btn-action:hover    { background: var(--cs-purple-hover); }
  .btn-action:disabled { background: var(--cs-disabled-button); cursor: not-allowed; }
  .btn-action--danger             { background: var(--cs-error); }
  .btn-action--danger:hover       { background: var(--cs-red-badge); }
  .btn-action--danger:disabled    { background: var(--cs-disabled-button); cursor: not-allowed; }
  /* refund-error: handleRefund() 제거로 더 이상 사용 안 됨 — 삭제 */
  /* RSV-B-C1 환불실패 배지 */
  .refund-failed-banner {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    background: #fff5f5;
    border: 1.5px solid var(--cs-error, #e53e3e);
    border-radius: var(--cms-radius-sm, 8px);
    padding: 10px 12px;
    margin-bottom: 12px;
  }
  .refund-failed-badge {
    flex-shrink: 0;
    font-size: 12px;
    font-weight: 700;
    color: var(--cs-error, #e53e3e);
    background: #ffe0e0;
    border-radius: 4px;
    padding: 2px 6px;
  }
  .refund-failed-desc {
    font-size: 12px;
    color: var(--cs-text, #100B32);
    line-height: 1.5;
  }
  .refund-failed-reason {
    color: var(--cs-text-mid, #666);
    font-size: 11px;
  }

  /* 승인하기(.btn-primary)와 나란히 놓이는 짝 버튼 — 높이 44px·radius-md 15px·14px/700·0 20px로 승인 버튼과 통일(cms-uiux.md §0-10 짝 CTA 규칙). 컬러 토큰(cs-error 채움/흰 글자)은 유지 */
  .btn-danger-sm {
    display: inline-flex;
    align-items: center;
    height: 44px;
    padding: 0 20px;
    background: var(--cs-error);
    color: var(--cs-white);
    border: none;
    border-radius: var(--cms-radius-md);
    font: var(--text-pc-body-14);
    font-weight: 700;
    cursor: pointer;
    transition: opacity 0.12s;
  }
  .btn-danger-sm:hover    { opacity: 0.85; }
  .btn-danger-sm:disabled { opacity: 0.5; cursor: not-allowed; }

  .btn-cancel {
    display: inline-flex;
    align-items: center;
    height: 34px;
    padding: 0 16px;
    background: #FFCFCF;
    color: var(--cs-error);
    border: none;
    border-radius: var(--cms-radius-sm);
    font: var(--text-pc-script-12);
    font-weight: 700;
    cursor: pointer;
    transition: opacity 0.12s;
  }
  .btn-cancel:hover    { opacity: 0.85; }
  .btn-cancel:disabled { opacity: 0.5; cursor: not-allowed; }

  /* 운송장 정보 섹션 */
  .tracking-input {
    flex: 1;
    height: 32px;
    padding: 0 10px;
    border: 1px solid var(--cs-lilac);
    border-radius: var(--cms-radius-sm);
    font: var(--text-pc-body-14);
    color: var(--cs-text);
    background: var(--cs-white);
    outline: none;
    transition: border-color 0.12s;
  }
  .tracking-input:focus {
    border-color: var(--cs-purple);
  }
  .tracking-input::placeholder {
    color: var(--cs-text-light);
  }
  .tracking-action-row {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: 4px;
  }
  /* cms-uiux.md §0-10 actionSave(액션 소형 — 저장·등록·반영·발송) 컬러값 적용 —
     기존 아웃라인+회색채움 조합을 채움형(면 우선)으로 교체 */
  .btn-tracking-save {
    display: inline-flex;
    align-items: center;
    height: 34px;
    padding: 0 16px;
    background: var(--crazy-shot-purple-100);
    color: var(--cs-white);
    border: none;
    border-radius: var(--cms-radius-sm);
    font: var(--text-pc-script-12);
    font-weight: 700;
    cursor: pointer;
    transition: background 0.12s;
  }
  /* 대여 방법 · 무인보관함 배정정보 · 운송장 정보 그룹 간 세로 여백 공통(2026-10-08) */
  .rental-method-group,
  .locker-group,
  .tracking-group { margin-top: 24px; }
  /* 무인보관함 제목 줄(배정 확정 버튼 포함)과 아래 입력 박스 사이 여백 — 운송장 그룹(.rental-shipping-group)과 같은 12px */
  .locker-group .section-title-row { margin-bottom: 12px; }
  .locker-no-input { flex: 0 0 130px; }
  /* 상세 패널 폭 안에 입력칸·발송 대상 버튼이 모두 보이도록 줄바꿈(모바일 대여현황과 같은 방식) */
  .locker-group .info-row { flex-wrap: wrap; }
  .locker-group .tracking-input { flex: 1 1 160px; min-width: 0; }
  /* 입력 가이드(placeholder) — 강조 없이 본문보다 한 단계 작은 폰트 토큰(12px), 굵기 보통 */
  .locker-input::placeholder { font: var(--text-pc-script-12); font-weight: 400; }
  .locker-test-result { margin-top: 8px; }
  .locker-test-msg { white-space: pre-wrap; word-break: break-all; }
  .btn-tracking-save:hover:not(:disabled)    { background: var(--crazy-shot-purple-80); }
  .btn-tracking-save:disabled { opacity: 0.5; cursor: not-allowed; }

  /* 제목행(.section-title-btns)에 놓인 인스턴스 전용 모디파이어 — cms-uiux.md §0-10-F
     DetailPanel 실행 버튼 스펙(라운드 사각형·12px/700·8px 14px·min-width 78px).
     호버는 기본 bg↔폰트 컬러 반전. 무인보관함 섹션의 기존 .btn-tracking-save(34px,
     .tracking-action-row)는 이 클래스가 없어 영향 없음 */
  .btn-tracking-save.btn-tracking-save--sm {
    display: inline-flex;
    justify-content: center;
    height: auto;
    min-width: 78px;
    padding: 8px 14px;
    font-size: 12px;
    font-weight: 700;
    line-height: 1.4;
    white-space: nowrap;
    border-radius: var(--cms-radius-sm);
    border: 1px solid var(--cs-text-mid);
    background: var(--cs-surface-gray);
    color: var(--cs-text-mid);
    transition: background 0.15s, color 0.15s;
  }
  .btn-tracking-save.btn-tracking-save--sm:hover:not(:disabled) {
    background: var(--cs-text-mid);
    color: var(--cs-white);
  }
  .tracking-error-msg {
    font: var(--text-pc-script-12);
    color: var(--cs-error, #ef4444);
  }

  /* ── 두발히어로 배송 자동화 UI ──────────────────────────────────────────────── */
  .dhero-status-badge {
    display: inline-block;
    padding: 2px 10px;
    border-radius: var(--radius-full, 99px);
    font: var(--text-pc-script-12);
    font-weight: 700;
    background: var(--cs-surface-gray);
    color: var(--cs-text);
    border: 1px solid var(--cs-lilac);
  }
  /* 배송완료(5) 강조 */
  .dhero-status-badge.dhero-code-5 { background: #d1fae5; color: #065f46; border-color: #6ee7b7; }
  /* 반송/분실/취소(6~9) 경고 */
  .dhero-status-badge.dhero-code-6,
  .dhero-status-badge.dhero-code-7,
  .dhero-status-badge.dhero-code-8,
  .dhero-status-badge.dhero-code-9  { background: #fee2e2; color: #991b1b; border-color: #fca5a5; }
  /* 배송중(3,4) 활성 */
  .dhero-status-badge.dhero-code-3,
  .dhero-status-badge.dhero-code-4  { background: #ede9fe; color: #5b21b6; border-color: #c4b5fd; }
  .dhero-sync-time {
    font-size: 11px;
    color: var(--cs-text-mid);
  }
  .dhero-reason-item {
    display: block;
    font-size: 12px;
    color: var(--cs-text-mid);
    line-height: 1.5;
  }
  .dhero-reason-text {
    font-size: 12px;
    color: var(--cs-text-mid);
  }
  .dhero-action-row {
    flex-wrap: wrap;
    gap: 8px;
  }
  .dhero-pending-note {
    font: var(--text-pc-script-12);
    color: var(--cs-text-mid);
    margin: 0;
  }
  .btn-dhero-refresh,
  .btn-dhero-book,
  .btn-dhero-cancel,
  .btn-dhero-return {
    display: inline-flex;
    align-items: center;
    height: 32px;
    padding: 0 14px;
    border-radius: var(--cms-radius-sm);
    font: var(--text-pc-script-12);
    font-weight: 700;
    cursor: pointer;
    transition: background 0.12s, opacity 0.12s;
    border: 1px solid;
  }
  .btn-dhero-book {
    background: var(--cs-purple);
    color: #fff;
    border-color: var(--cs-purple);
  }
  .btn-dhero-book:hover    { opacity: 0.85; }
  .btn-dhero-book:disabled { opacity: 0.5; cursor: not-allowed; }
  .btn-dhero-refresh {
    background: var(--cs-surface-gray);
    color: var(--cs-purple);
    border-color: var(--cs-purple);
  }
  .btn-dhero-refresh:hover    { background: rgba(59,47,138,0.08); }
  .btn-dhero-refresh:disabled { opacity: 0.5; cursor: not-allowed; }
  .btn-dhero-return {
    background: var(--cs-surface-gray);
    color: var(--cs-text);
    border-color: var(--cs-lilac);
  }
  .btn-dhero-return:hover    { background: rgba(0,0,0,0.04); }
  .btn-dhero-return:disabled { opacity: 0.5; cursor: not-allowed; }
  .btn-dhero-cancel {
    background: var(--cs-surface-gray);
    color: var(--cs-error, #ef4444);
    border-color: var(--cs-error, #ef4444);
  }
  .btn-dhero-cancel:hover    { background: rgba(239,68,68,0.06); }
  .btn-dhero-cancel:disabled { opacity: 0.5; cursor: not-allowed; }
  .mono { font-family: 'Courier New', monospace; font-size: 12px; letter-spacing: 0.02em; }

  /* 채팅 알림 버튼 — action-section 안에서 다른 상태 버튼들과 한 행으로 병렬 정렬 */
  .btn-notify {
    display: inline-flex;
    align-items: center;
    height: 34px;
    padding: 0 16px;
    background: var(--cs-lilac);
    color: var(--cs-purple);
    border: none;
    border-radius: var(--cms-radius-sm);
    font: var(--text-pc-script-12);
    font-weight: 700;
    cursor: pointer;
    transition: background 0.12s, color 0.12s;
  }
  .btn-notify:hover    { background: var(--cs-purple-op10); }
  .btn-notify:disabled { opacity: 0.5; cursor: not-allowed; }
  /* 단계 되돌리기 — 아웃라인 없이 극연한 레드 면(--cs-red-xlight), 호버는 배경색만 변경 */
  .btn-revert { border: none; background: var(--cs-red-xlight); }
  .btn-revert:hover { background: var(--cs-red-light); }

  /* 대여현황 하단 액션 버튼 — 전부 같은 크기(88×88)·같은 간격(8px)의 라운드 정사각형, 글자는 가운데 정렬로 줄바꿈 */
  /* 타일이 아닌 곳(예약 화면)에서는 줄바꿈을 숨겨 한 줄 알약 버튼 그대로 유지 */
  .btn-action :global(br), .btn-notify :global(br) { display: none; }
  .action-section-tiles .btn-action :global(br), .action-section-tiles .btn-notify :global(br) { display: inline; }
  .action-section-tiles { gap: 10.4px; align-items: flex-start; justify-content: center; }
  /* 비활성 타일 — 투명도 70%(opacity 0.3)로 활성 버튼과 확실히 구분 */
  .action-section-tiles .btn-notify:disabled { opacity: 0.3; }
  .action-section-tiles .btn-action,
  .action-section-tiles .btn-notify {
    width: 88px;
    height: 88px;
    padding: 8px;
    justify-content: center;
    text-align: center;
    line-height: 1.35;
    white-space: normal;
    word-break: keep-all;
    border-radius: var(--cms-radius-md);
  }
</style>
