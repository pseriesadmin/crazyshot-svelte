<script lang="ts">
  import LinkifiedText from './LinkifiedText.svelte'
  import CheckIcon from '$lib/components/common/CheckIcon.svelte'
  // PRD.1.7.5 — ActionCard: 6종 액션 카드 렌더링
  // Figma node: 2497:8761 (product card with CTA), 2497:8702

  import type { ActionPayload, CtaModalRequest } from '$lib/types/chat'
  import { csToast } from '$lib/utils/toast'
  import { smsNotifyTypesForCard } from '$lib/utils/smsCardTypes'
  import { mediaThumbUrl } from '$lib/utils/cannedBlocks'
  import { safeActionUrl } from '$lib/utils/safeActionUrl'
  import MediaViewer from '$lib/components/common/MediaViewer.svelte'
  import ImageGroupCard, { type ImageGroupItem } from '$lib/components/common/ImageGroupCard.svelte'
  import { supabase } from '$lib/services/supabase'
  import type { MediaViewerItem } from '$lib/types/media-viewer'

  interface Props {
    payload: ActionPayload
    onaction?: (payload: ActionPayload) => void
    /** 서버측 만료 재검증용 메시지 ID (MessageBubble에서 전달, 선택적) */
    messageId?: string
    /** 관리자 뷰 여부 — true 시 pending 쿠폰카드에 승인/거절 버튼 표시 + CTA를 새창 대신 레이어 모달로 전환 */
    isAdmin?: boolean
    /** COUPON_GIFT_CARD 승인/거절 콜백 — AdminChatPanel에서 주입 */
    oncouponapprove?: (messageId: string, reject: boolean) => void
    /** 관리자 CTA 레이어 모달 오픈 요청 — AdminChatPanel 최상위에서 렌더링(transform 조상 없는
        위치)해야 하므로 이 컴포넌트는 상태를 들고 있지 않고 요청만 위임한다.
        (ui-mobile.md "CSS transform + position:fixed 충돌" 문서화된 패턴 — 메시지 트리 깊숙이
        중첩된 컴포넌트 안에 position:fixed 모달을 직접 렌더링하지 않는다)
        kind별로 AdminChatPanel이 서로 다른 컴포넌트를 모달에 마운트한다 — 전부 컴포넌트
        직접 마운트이며 iframe·CMS 페이지 전체 embed 아님(Stephen 요청: "필요한 요소 레이아웃만"):
          'reservation'       → RentalDetailPanel (대여정보/계약서 탭)
          'contract-preview'  → ContractTemplatePreviewModal(viewOnly) — 고객이 보는 계약서 미리보기
          'inquiry'           → PcInquiryPanel — 고객의 빠른문의 답변 목록
          'empty'             → CMS에서 보여줄 화면이 없음 안내 */
    onctamodal?: (info: CtaModalRequest) => void
    /** 카드와 함께 보낸 안내 문구 — 카드 안에서 CTA 버튼 바로 위에 보여 준다(문구를 읽은 뒤 버튼을 누르는 순서) */
    script?: string | null
    /** 카드 안 입력칸(비회원 연락처)에서 고객 발신 텍스트를 채팅으로 보낸다 — ChatWindow.handleSend */
  }

  let { payload, onaction, messageId, isAdmin = false, oncouponapprove, onctamodal, script = null }: Props = $props()

  // COUPON_GIFT_CARD 승인 대기 처리
  let approvalStatus = $derived(
    payload.type === 'COUPON_GIFT_CARD' ? (payload.approval_status ?? null) : null
  )
  let isCouponPending   = $derived(approvalStatus === 'pending')
  let isCouponRejected  = $derived(approvalStatus === 'rejected')

  let isApproving = $state(false)

  async function handleCouponApprove(reject: boolean): Promise<void> {
    if (!messageId || isApproving) return
    isApproving = true
    try {
      oncouponapprove?.(messageId, reject)
    } finally {
      isApproving = false
    }
  }

  // CS-A2: 서버측 재검증 실패 시 에러 메시지 표시
  // 2026-09-08 수정(QA 관찰사항): 예전엔 단순 boolean이라 execute-action이 410을 반환하면
  // 무조건 "기한 만료"로만 표시됐다 — 실제로는 reservation_hold의 410이 "만료"뿐 아니라
  // "취소"(고객 본인 취소·관리자 거부) 사유로도 발생하는데, 클릭 시점의 서버 응답
  // (가장 최신·정확한 신호)이 라이브체크(reservationHoldStatusLive, 주기적이라 뒤처질 수
  // 있음)보다 먼저 도착하면 실제로는 "취소됨"인 카드가 영구히 "기한 만료"로 고착됐다.
  // 서버가 돌려주는 code('expired'|'cancelled')를 그대로 보관해 같은 구분을 반영한다.
  let serverBlockedReason = $state<'expired' | 'cancelled' | null>(null)

  // 상품 이미지 URL — product_image는 Cloudinary public_id 또는 Supabase Storage 전체 URL
  // 둘 다 올 수 있음(products.image_urls 저장 형식이 실제로 Storage 전체 URL이라 ProductHero.svelte와
  // 동일하게 방어 분기 필요 — L1 QA 재검수에서 발견된 회귀 수정, chatActionEnrich.ts:113-115 참고)
  let imageUrl = $derived(
    payload.product_image
      ? payload.product_image.startsWith('http')
        ? payload.product_image
        : `https://res.cloudinary.com/crazyshot/image/upload/w_128,h_128,c_fill,f_auto,q_auto/${payload.product_image}.jpg`
      : null
  )

  // 상품 이미지를 못 불러오는 경우(주소 없음·삭제된 파일·네트워크 오류) — 빈 회색 칸 대신 크레이지샷 엠블럼을 대체 이미지로 표시(2026-10-09, Stephen 지시)
  let imageFailed = $state(false)
  $effect(() => {
    void imageUrl
    imageFailed = false
  })

  // 빠른답변 서식 본문의 이미지·동영상 썸네일(canned_cta) — 눌러서 확대/재생(2026-10-14)
  let mediaItems = $derived(
    payload.type === 'canned_cta' && Array.isArray(payload.media)
      ? payload.media.filter((m) => (m.type === 'youtube' ? /^[\w-]{11}$/.test(m.videoId) : m.type === 'image' && /^(?:https?:\/\/|\/(?!\/))/i.test(m.url)))
      : []
  )
  // 확대·재생은 공통 이미지·영상 뷰어(MediaViewer)로 연다 — 카드 안 이미지·동영상 전체가 썸네일 정렬에 나열된다.
  // (뷰어는 body로 옮겨 렌더링되므로 채팅창 transform 안 fixed 어긋남 문제가 없다)
  let viewerIdx = $state<number | null>(null)
  let viewerItems = $derived<MediaViewerItem[]>(
    mediaItems.map((m, i) =>
      m.type === 'youtube'
        ? { url: `https://youtu.be/${m.videoId}`, type: 'youtube', videoId: m.videoId, thumbUrl: mediaThumbUrl(m), name: `동영상 ${i + 1}` }
        : { url: m.url, type: 'image', name: m.alt || `이미지 ${i + 1}` }
    )
  )
  // 썸네일만 있는 카드(대표 이미지·버튼 문구·링크 없음) — 버튼을 숨긴다(서버가 button_label을 빈 문자열로 보낸다)
  let hideCta = $derived((payload.type === 'canned_cta' || payload.type === 'RESERVATION_STATUS_CARD') && payload.button_label === '' && !safeActionUrl(payload.action_url)) // RESERVATION_STATUS_CARD: 반납 안내(택배) 등 버튼 없는 사전 안내 카드(2026-12-06)
  // 비회원 우선 자동답변 카드의 '답변 알림 받기' 영역(2026-12-18, Migration #922) — 서버가 payload.collect_phone=true 로 보낸 카드의 고객 화면에만 보인다.
  // 번호는 채팅 메시지가 아니라 /api/chat/guest-contact 로 따로 저장돼 상담원에게는 가린 번호만 보이고, 상담 종료 시 삭제된다.
  let collectPhone = $derived(payload.type === 'canned_cta' && payload.collect_phone === true && !isAdmin && !!messageId)
  let phoneInput = $state('')
  let phoneConsent = $state(false)
  let phoneBusy = $state(false)
  let phoneChanging = $state(false)
  let phoneDismissed = $state(false)
  let phoneMasked = $state<string | null>(null)
  let phoneLoaded = $state(false)

  $effect(() => {
    if (!collectPhone || !messageId) return
    const id = messageId
    fetch(`/api/chat/guest-contact?message_id=${encodeURIComponent(id)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { masked?: string | null } | null) => { if (d) phoneMasked = d.masked ?? null })
      .catch(() => {})
      .finally(() => { phoneLoaded = true })
  })

  /** 휴대폰 번호(010 등)가 맞는지 숫자만 남겨 검사한다 */
  function isKrMobile(raw: string): boolean {
    return /^01[016789]\d{7,8}$/.test(raw.replace(/\D/g, ''))
  }
  /** 입력 중 010-1234-5678 형태로 자동 하이픈 */
  function onPhoneInput(e: Event): void {
    const d = (e.currentTarget as HTMLInputElement).value.replace(/\D/g, '').slice(0, 11)
    phoneInput = d.length < 4 ? d : d.length < 8 ? `${d.slice(0, 3)}-${d.slice(3)}` : d.length < 11 ? `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}` : `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`
  }
  async function callGuestContact(method: 'POST' | 'DELETE'): Promise<{ masked: string | null } | null> {
    try {
      const res = await fetch('/api/chat/guest-contact', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(method === 'POST' ? { message_id: messageId, phone: phoneInput, consent: phoneConsent } : { message_id: messageId }),
      })
      const d = (await res.json().catch(() => ({}))) as { masked?: string | null; error?: string }
      if (!res.ok) {
        csToast.error(d.error ?? '처리하지 못했어요. 잠시 후 다시 시도해 주세요.')
        return null
      }
      return { masked: d.masked ?? null }
    } catch {
      csToast.error('처리하지 못했어요. 잠시 후 다시 시도해 주세요.')
      return null
    }
  }
  async function submitPhone(): Promise<void> {
    if (phoneBusy) return
    if (!isKrMobile(phoneInput)) { csToast.error('휴대폰 번호를 정확히 입력해 주세요.'); return }
    if (!phoneConsent) { csToast.error('위 내용에 동의해 주세요.'); return }
    phoneBusy = true
    const r = await callGuestContact('POST')
    phoneBusy = false
    if (!r) return
    phoneMasked = r.masked
    phoneChanging = false
    phoneInput = ''
    phoneConsent = false
  }
  async function deletePhone(): Promise<void> {
    if (phoneBusy) return
    phoneBusy = true
    const r = await callGuestContact('DELETE')
    phoneBusy = false
    if (r) { phoneMasked = null; phoneChanging = false }
  }
  // release_inspection — '대여상품 출고검수' 카드: 상품 사진 묶음(이미지 묶음 대화카드와 같은 공용 컴포넌트). 비공개 버킷이라 사진마다 서명 주소를 받는다.
  let releaseSigned = $state<Record<string, string>>({})
  $effect(() => {
    if (payload.type !== 'release_inspection') return
    for (const img of payload.release_images ?? []) {
      if (releaseSigned[img.path]) continue
      supabase.storage
        .from('chat-attachments')
        .createSignedUrl(img.path, 3600)
        .then(({ data }) => { if (data?.signedUrl) releaseSigned[img.path] = data.signedUrl })
    }
  })
  const releaseImages = $derived<ImageGroupItem[]>(
    (payload.release_images ?? []).map((g) => ({ key: g.path, name: g.name, url: releaseSigned[g.path] ?? null }))
  )
  // CTA 버튼 레이블 + 색상 결정
  // 취소문의 카드: 고객에게는 '대여 정보 확인', 관리자에게는 payload 의 '취소문의 확인'
  let ctaLabel = $derived(payload.type === 'cancel_inquiry' && !isAdmin ? '대여 정보 확인' : (payload.button_label ?? ctaDefaults(payload.type).label))
  let ctaColor = $derived(payload.button_color ?? ctaDefaults(payload.type).color)
  // 버튼 주소는 항상 검사를 거친다(javascript:·data: 등 실행 가능한 주소 차단, sp5 SEC-001 2026-10-24)
  // 취소문의 카드는 고객 화면에서 payload 의 CMS 주소를 열지 못하게 대여 정보(대여예약카드)로 고정한다(2026-10-26)
  let ctaUrl = $derived(payload.type === 'cancel_inquiry' && !isAdmin ? '/account/rental' : safeActionUrl(payload.action_url))

  // SHIPMENT_TRACKING_CARD — 운송장 미등록 상태(chatActionEnrich.ts enrichShipmentTrackingCard)는
  // action_url이 없어 CTA 버튼이 눌러도 반응 없는 죽은 버튼이 된다 — 대신 등록 안내 문구로 폴백.
  let isShipmentPending = $derived(payload.type === 'SHIPMENT_TRACKING_CARD' && !ctaUrl)

  function ctaDefaults(type: string): { label: string; color: 'purple' | 'red' | 'green' | 'orange' } {
    switch (type) {
      case 'PAYMENT_REQUEST_CARD':   return { label: '대여 계약 결제하기', color: 'purple' }
      // ⚠️ RESERVATION_STATUS_CARD는 여러 서로 다른 시나리오(일반 예약조회·대여완료·예약취소·
      // 파손신고·hold만료·무인보관함안내)가 공유하는 타입이라 여기서 하나의 라벨로 고정하면 안
      // 된다 — 시나리오별 정확한 라벨은 각 발신 지점(send_rental_chat_notification RPC 등)이
      // button_label을 명시적으로 실어 보내고, 여기 기본값은 그 필드가 없는 경우(일반 예약조회,
      // AI 세션시작 카드)에만 쓰이는 범용 폴백이다.
      case 'RESERVATION_STATUS_CARD': return { label: '예약 상세 보기', color: 'purple' }
      case 'RETURN_REGISTRATION_CARD': return { label: '반납 방법 선택', color: 'orange' }
      case 'SHIPMENT_TRACKING_CARD': return { label: '배송 추적', color: 'green' }
      case 'COUPON_GIFT_CARD':       return { label: '쿠폰 확인하기', color: 'purple' }
      case 'PRODUCT_CARD':           return { label: '바로 예약하기', color: 'purple' }
      // 관리자 발행 액션 타입
      case 'payment_request':        return { label: '대여 계약 결제하기', color: 'purple' }
      case 'reservation_hold':        return { label: '예약 신청 확인', color: 'purple' }
      case 'reservation_approval':   return { label: '예약 승인 확인', color: 'purple' }
      case 'shipment_notify':        return { label: '배송 추적', color: 'green' }
      case 'tracking_notify':        return { label: '배송 정보 확인', color: 'green' }
      case 'rental_confirm':         return { label: '대여 정보 확인', color: 'purple' }
      case 'return_remind':          return { label: '반납 등록하기', color: 'orange' }
      case 'coupon_issued':          return { label: '쿠폰 확인하기', color: 'purple' }
      case 'contract_link':          return { label: '전자계약서명', color: 'purple' }
      case 'contract_signed':        return { label: '전자계약완료', color: 'purple' }
      case 'late_fee_paid':          return { label: '대여 정보 확인', color: 'purple' }
      case 'refund_failed':          return { label: '환불실패확인', color: 'red' }
      case 'INQUIRY_REPLY_CARD':     return { label: '답변 확인하기', color: 'purple' }
      case 'INQUIRY_NEW_CARD':       return { label: '빠른문의 답변등록', color: 'purple' }
      case 'identity_review_request': return { label: '본인증명정보 등록', color: 'purple' }
      case 'identity_approved':      return { label: '내 정보 확인하기', color: 'green' }
      case 'cancel_request':         return { label: '취소요청 확인', color: 'red' }
      case 'cancel_inquiry':         return { label: '취소문의 확인', color: 'red' }
      case 'return_submitted':       return { label: '반납등록 확인', color: 'orange' }
      // GSD-17: 제품 링크 카드 (관리자 @ 멘션으로 삽입)
      case 'product_link':           return { label: '상품 상세 보기', color: 'purple' }
      // GSD-20: CTA가 있는 자동응답 카드
      case 'canned_cta':             return { label: payload.button_label ?? '확인하기', color: 'purple' }
      default:                       return { label: '확인하기', color: 'purple' }
    }
  }

  // 2026-09-08(Stephen 지시) — 아래 세 라이브체크는 전부 "마운트 시 1회만 확인하고 다시
  // 재검증하지 않는" 동일한 구조적 약점이 있었다: 카드가 생성된 직후(예: 전자계약 콘텐츠
  // 저장이 채 끝나기 전) 그 찰나에 체크가 돌면, 이후 실제 상태가 정상으로 바뀌어도 브라우저
  // 새로고침 전까지 "기한 만료"가 그대로 고착되는 실사용 결함으로 이어졌다(전자계약 발송
  // 직후 "기한 만료" 오표시 사례로 발견). 재검증 트리거 2종을 추가:
  //   ① 탭이 다시 보이거나(visibilitychange) 창이 포커스를 되찾을 때(focus) 즉시 재검증
  //   ② 그래도 여전히 "차단/만료"로 나오면 2초 뒤 1회만 더 재확인(무한 폴링 아님) —
  //      탭을 벗어나지 않고 화면을 계속 보고 있는 경우까지 새로고침 없이 스스로 회복시킨다.
  let revalidateTick = $state(0)

  $effect(() => {
    function revalidate() {
      if (document.visibilityState === 'visible') revalidateTick++
    }
    document.addEventListener('visibilitychange', revalidate)
    window.addEventListener('focus', revalidate)
    return () => {
      document.removeEventListener('visibilitychange', revalidate)
      window.removeEventListener('focus', revalidate)
    }
  })

  async function fetchJsonSafe<T>(url: string): Promise<T | null> {
    try {
      const res = await fetch(url)
      if (!res.ok) return null
      return (await res.json()) as T
    } catch {
      return null
    }
  }

  // Stephen 확정(2026-08-15): return_remind CTA는 예약의 "현재" 상태에 따라 동작이 갈림 —
  // 예정(in_use·return_requested)=등록화면 / 지난(returned·completed)=목록화면(둘 다 같은
  // /account/rental/[id]/history 라우트, 그 페이지 안에서 status로 모드 분기) / 취소·이상
  // (cancelled·damage_claimed)=버튼 자체를 비활성화. 발송 시점이 아니라 "지금" 상태를 봐야 하므로
  // 매 렌더 시 가볍게 조회한다(실패 시 fail-open — 목적지 페이지에도 동일한 서버측 가드가 있음).
  let returnRemindBlocked = $state(false)

  $effect(() => {
    revalidateTick // 탭 재활성화 시 재실행되도록 의존성 등록
    if (payload.type !== 'return_remind' || !ctaUrl) { returnRemindBlocked = false; return }
    const match = ctaUrl.match(/\/account\/rental\/(\d+)\/history/)
    if (!match) { returnRemindBlocked = false; return }
    let cancelled = false
    const url = `/api/chat/reservation-status/${match[1]}`
    ;(async () => {
      for (let attempt = 0; attempt < 2 && !cancelled; attempt++) {
        const data = await fetchJsonSafe<{ status: string }>(url)
        if (cancelled) return
        const blocked = data ? ['cancelled', 'damage_claimed'].includes(data.status) : false
        returnRemindBlocked = blocked
        if (!blocked || attempt === 1) return
        await new Promise((r) => setTimeout(r, 2000))
      }
    })()
    return () => { cancelled = true }
  })

  // HOLD 정책 전면 개편(2026-09-07, Stephen 확정) — "예약신청완료"(reservation_hold) 카드는
  // 발송 시점엔 만료 여부를 알 수 없다(전자계약 발송 전까지 hold 자체에 타이머가 없음 —
  // service-operations.md §10). 그래서 send_rental_chat_notification이 이 타입엔 is_expired/
  // expires_at을 채워준 적이 없고, 대신 매 렌더 시 실제 예약 상태를 가볍게 조회해 판단한다
  // (returnRemindBlocked와 동일 패턴 재사용). 이 카드가 더 이상 유효하지 않은 경우는 두
  // 갈래로 나뉜다: ① 전자계약 발송 후 미서명 상태로 30분 경과(status='expired') → "기한
  // 만료" ② 고객 본인 예약취소 또는 관리자 예약거부(둘 다 DB상 status='cancelled'로
  // 수렴, 액터 구분 컬럼 없음) → "취소됨". 2026-09-08(이전 세션) 이전에는 ①②를 구분 없이
  // 전부 "기한 만료"로 표시해, 스스로 취소한 예약도 마치 시간이 초과된 것처럼 보이는
  // 라벨 오표시가 있었다 — status 값 자체를 보관해 둘을 구분한다.
  let reservationHoldStatusLive = $state<'expired' | 'cancelled' | null>(null)

  // 2026-09-10(Stephen 지시) — contract_link(전자계약서명 요청) 카드도 예약 HOLD 30분
  // 만료 타이머의 영향을 그대로 받는다: 계약 발송 후 미서명·미결제 상태로 30분이 지나면
  // release_reservation_hold()가 예약을 status='expired'로 전환한다(service-operations.md
  // §10). 반면 서명 링크 자체의 contract_signings.expires_at은 30일로 훨씬 길어 그 값만
  // 보고는 이 30분 만료를 감지할 수 없다 — reservation_hold와 동일한 라이브 재조회를
  // 그대로 재사용해 예약이 expired가 되면 이 카드도 "기한 만료"로 표시+버튼 비활성 전환한다
  // (isExpired 파생값이 아래 reservationHoldExpiredLive를 타입 구분 없이 그대로 반영하므로
  // 추가 배선 불필요). "취소"(고객 자진취소·관리자 거부) 판정은 이번 스코프에서 제외 —
  // isReservationCancelled는 여전히 reservation_hold 전용으로 남겨, 계약카드의 기존
  // "발행취소"(isContractCancelled, 관리자 명시적 액션) 라벨과 혼동되지 않게 한다. 이
  // 컴포넌트는 고객 ChatWindow와 CMS AdminChatPanel 양쪽이 공유하므로 별도 반영 불필요.
  $effect(() => {
    revalidateTick
    const isReservationTimedCard = payload.type === 'reservation_hold' || payload.type === 'contract_link'
    if (!isReservationTimedCard || !payload.reservation_id) {
      reservationHoldStatusLive = null
      return
    }
    let cancelled = false
    const url = `/api/chat/reservation-status/${payload.reservation_id}`
    ;(async () => {
      for (let attempt = 0; attempt < 2 && !cancelled; attempt++) {
        const data = await fetchJsonSafe<{ status: string }>(url)
        if (cancelled) return
        const status = data?.status
        const terminal = status === 'expired' || status === 'cancelled' ? status : null
        reservationHoldStatusLive = terminal
        if (!terminal || attempt === 1) return
        await new Promise((r) => setTimeout(r, 2000))
      }
    })()
    return () => { cancelled = true }
  })

  // 관리자 전용 — 이 카드가 SMS로도 동시 발송됐는지 한 줄 표시(2026-10-02). 고객 화면에는 노출하지
  // 않으며(chat_messages에 저장 금지, service-operations.md §17) 관리자 뷰에서만 API로 라이브 조회한다.
  let smsSentLive = $state(false)
  $effect(() => {
    if (!isAdmin || !messageId || smsNotifyTypesForCard(payload.type).length === 0) {
      smsSentLive = false
      return
    }
    let cancelled = false
    ;(async () => {
      const data = await fetchJsonSafe<{ sent: boolean }>(`/api/cms/chat/sms-status/${messageId}`)
      if (!cancelled) smsSentLive = data?.sent === true
    })()
    return () => { cancelled = true }
  })

  let reservationHoldExpiredLive = $derived(reservationHoldStatusLive === 'expired')
  let reservationHoldCancelledLive = $derived(reservationHoldStatusLive === 'cancelled')

  // 전자계약 발행취소 반영(2026-09-07 신규) — 관리자가 "발행 취소"(서명완료건 포함,
  // cancel_issued_contract RPC)를 실행하면 이 두 카드 타입("전자계약서명" 요청 카드와
  // "전자계약완료" 확인 카드)은 더 이상 유효하지 않다. reservationHoldExpiredLive와 동일한
  // 패턴 재사용 — send_rental_chat_notification 계열과 무관하게 이 두 타입은 발송 시점에
  // is_expired/expires_at을 채운 적이 없으므로 매 렌더 시 라이브로 재확인해야 한다.
  let contractCancelledLive = $state(false)

  $effect(() => {
    revalidateTick
    const isContractCard = payload.type === 'contract_link' || payload.type === 'contract_signed'
    if (!isContractCard || !payload.contract_id) {
      contractCancelledLive = false
      return
    }
    let cancelled = false
    const url = `/api/chat/contract-status/${payload.contract_id}`
    ;(async () => {
      for (let attempt = 0; attempt < 2 && !cancelled; attempt++) {
        const data = await fetchJsonSafe<{ cancelled: boolean }>(url)
        if (cancelled) return
        const isCancelled = data?.cancelled === true
        contractCancelledLive = isCancelled
        if (!isCancelled || attempt === 1) return
        await new Promise((r) => setTimeout(r, 2000))
      }
    })()
    return () => { cancelled = true }
  })

  // 대여 라이프사이클(확정 이후) 상태 — /cms/rentals 소관. 그 외(hold/pending/cancelled 등)는
  // /cms/reservation 소관(rental-lifecycle.md — 두 화면은 상태 도메인이 배타적으로 분리됨)
  const RENTAL_LIFECYCLE_STATUSES = new Set([
    'confirmed', 'shipped', 'in_use', 'return_requested', 'returned', 'completed', 'damage_claimed',
  ])

  // 고객 입장 화면 미리보기(관리자 전용) — 서명은 끝났고 결제만 남은 계약이면, 고객이 이 카드를 눌렀을 때 보게 되는
  // "서명 완료 → 결제 이어가기" 화면 주소를 서버에서 받는다. 해당하지 않거나 조회 실패면 null → 기존 관리자 화면으로 동작.
  async function resolveCustomerContractUrl(contractId: string): Promise<string | null> {
    const data = await fetchJsonSafe<{ payable?: boolean; url?: string | null }>(`/api/cms/contracts/${encodeURIComponent(contractId)}/customer-view`)
    return data?.payable === true && typeof data.url === 'string' ? safeActionUrl(data.url) : null
  }

  // 관리자 CTA 모달 컨텍스트 결정 — 예약 컨텍스트(reservation_id/reservation_no/late_fee_id)가
  // 있는 카드는 고객 화면(/account/...)이 아니라 RentalDetailPanel을 모달에 직접 마운트해
  // 보여준다(iframe 아님 — CMS 목록 페이지 전체가 아니라 패널 레이아웃만 노출하기 위함,
  // AdminChatPanel.svelte 참고). late_fee_id 카드(연체료 결제 요청)는 예약 식별자를 직접
  // 갖지 않고 late_fees.reservation_id로만 연결되므로 서버(resolve 엔드포인트)에서 한 단계
  // 더 조회한다. menuUrl은 하단 "메뉴 가기" 버튼이 이동할 실제 CMS 목록 화면(status=''로
  // 두 화면의 기본 상태 필터에 걸려 안 보이는 일이 없게 함).
  //
  // ⛔ 예약 컨텍스트를 못 찾으면(비-예약 카드, 조회 실패 등) reservationId를 null로 반환한다 —
  // 절대 ctaUrl(고객용 /account/·/contract/·/pay/ 등 전체 페이지)로 폴백하지 않는다.
  async function resolveAdminReservationContext(): Promise<{ reservationId: number | null; menuUrl: string | null }> {
    if (!payload.reservation_id && !payload.reservation_no && !payload.late_fee_id) {
      return { reservationId: null, menuUrl: null }
    }
    try {
      const qs = payload.reservation_id
        ? `id=${encodeURIComponent(payload.reservation_id)}`
        : payload.reservation_no
        ? `code=${encodeURIComponent(payload.reservation_no)}`
        : `late_fee_id=${encodeURIComponent(payload.late_fee_id as string)}`
      const res = await fetch(`/api/cms/reservations/resolve?${qs}`)
      if (!res.ok) return { reservationId: null, menuUrl: null }
      const info = (await res.json()) as { id: number; status: string }
      const targetPage = RENTAL_LIFECYCLE_STATUSES.has(info.status) ? '/cms/rentals' : '/cms/reservation'
      return { reservationId: info.id, menuUrl: `${targetPage}?status=&selected=${info.id}` }
    } catch {
      return { reservationId: null, menuUrl: null }
    }
  }

  // CS-A2: 서버측 만료 재검증 후 CTA 실행
  async function handleCta(): Promise<void> {
    if (ctaDisabled) return
    serverBlockedReason = null

    // 관리자(CMS) 화면은 새 창을 열지 않고 레이어 모달로 미리보기 — 팝업 제스처 소비 트릭 불필요.
    // 고객 화면은 기존 새 창 동작 그대로 유지.
    // 2026-09-15(검증 지시로 발견·수정): canned_cta(빠른답변 CTA)만은 예외 — 예약·계약 등
    // 다른 관리자용 카드와 달리 고객 개인정보 페이지가 아니라 관리자 본인이 직접 입력한
    // 임의의 외부 링크라 "레이어 모달로 미리보기" 대상이 아니다(모달에 띄울 CMS 화면 자체가
    // 없음). 관리자가 클릭해도 고객과 동일하게 그 링크가 새 탭으로 열려야 하므로, 팝업 차단
    // 방지용 사전 오픈 트릭도 고객 경로와 동일하게 적용한다.
    let pendingWindow: Window | null = null
    if (ctaUrl && (!isAdmin || payload.type === 'canned_cta')) {
      // 팝업 차단 방지(products.md QR-AUTO-1과 동일 패턴): await fetch 이후 window.open을
      // 호출하면 사용자 제스처 유효기간이 끝나 브라우저가 조용히 차단한다 — 클릭 직후(await 이전)
      // 빈 창을 먼저 열어 제스처를 소비해두고, 검증이 끝나면 그 창의 위치만 바꾼다.
      // 대부분의 ctaUrl은 자사 내부 경로지만 canned_cta는 관리자가 직접 입력한 임의의 외부
      // 링크일 수 있어(2026-09-15 sp3-qa-agent 권고) 새 탭의 opener를 끊어 reverse
      // tabnabbing을 막는다 — window.open()의 'noopener' 세 번째 인자는 반환값 자체를
      // null로 만들어 이 pendingWindow 참조(나중에 .location.href로 실제 목적지를 넣는
      // 용도)가 무효화되므로 쓸 수 없다. 대신 연 뒤 .opener = null로 동일한 효과만 얻는다.
      pendingWindow = window.open('', '_blank')
      if (pendingWindow) pendingWindow.opener = null
    }

    // messageId가 있으면 서버에 만료 여부 재확인 (클라이언트 시계 신뢰 X)
    // 2026-09-08 수정: 410(진짜 만료) 외의 실패(403 권한거부·500 등)까지 전부 "기한 만료"로
    // 표시하던 결함 발견 — 계약발행 관리자가 아닌 다른 CMS 관리자가 같은 카드를 클릭하면
    // execute-action이 403을 반환하는데, 이걸 그대로 "기한 만료"로 오인 표시하고 있었다
    // (근본 원인인 403 자체는 execute-action/+server.ts의 cms_role 체크 누락을 수정해 해소—
    // 이 쪽은 방어적으로 에러 종류를 구분해 남겨둔다: 410만 영구적인 "기한 만료" 상태로
    // 전환하고, 그 외 실패는 토스트 안내만 하고 버튼은 다시 시도 가능하게 유지).
    if (messageId) {
      try {
        const res = await fetch(`/api/chat/messages/${messageId}/execute-action`, {
          method: 'POST',
        })
        if (res.status === 410) {
          // 서버가 만료/취소 확인 → 로컬 상태 갱신 후 중단. code가 'cancelled'면 "취소됨",
          // 그 외(기본값 'expired' 포함)는 "기한 만료"로 표시 — reservation_hold 타입만
          // execute-action이 code를 구분해 보내주고, 그 외 타입(계약 등)은 항상 'expired'다.
          const body = await res.json().catch(() => ({}))
          const code = (body as { code?: string }).code
          serverBlockedReason = code === 'cancelled' ? 'cancelled' : 'expired'
          pendingWindow?.close()
          return
        }
        if (!res.ok) {
          // 410이 아닌 실패(403 권한거부·500 등) — "기한 만료"로 오인 표시하지 않고
          // 실제 사유를 토스트로 안내, 버튼은 재시도 가능한 상태로 유지
          const body = await res.json().catch(() => ({}))
          csToast.error((body as { error?: string }).error ?? '처리 중 오류가 발생했습니다. 잠시 후 다시 시도해주세요.')
          pendingWindow?.close()
          return
        }
      } catch {
        // fetch 자체 실패(네트워크 등) — 재시도 가능한 상태로 안내만
        csToast.error('네트워크 오류로 처리하지 못했습니다. 잠시 후 다시 시도해주세요.')
        pendingWindow?.close()
        return
      }
    }

    if (onaction) onaction(payload)
    if (ctaUrl) {
      if (isAdmin) {
        // 전자계약 카드(서명 요청·서명 완료) — 서명 후 결제 대기 건이면 고객이 보는 결제 이어가기 화면을 그대로 보여준다
        if ((payload.type === 'contract_link' || payload.type === 'contract_signed') && payload.contract_id) {
          const customerUrl = await resolveCustomerContractUrl(payload.contract_id)
          if (customerUrl) {
            onctamodal?.({ kind: 'customer-contract', title: ctaLabel, url: customerUrl })
            return
          }
        }
        // 카드 타입별로 모달에 마운트할 컴포넌트가 다르다 — 전부 null이어도 모달은 연다
        // ("관리 화면 정보 없음" 상태를 보여주기 위함, 고객 페이지로 조용히 폴백하지 않음).
        //
        // 2026-09-15(검증 지시로 발견·수정): canned_cta는 위 원칙의 예외 — 관리 화면에
        // 띄울 CMS 컴포넌트 자체가 없는 "관리자가 직접 입력한 임의 링크"라, 여기서 걸러지지
        // 않으면 아래 else 분기로 떨어져 무조건 "관리 화면 정보 없음"만 뜨고 실제 링크는
        // 영원히 열리지 않았다(고객 클릭 시 정상 동작과 비교해 발견). 예약 카드류와 달리
        // 고객 개인정보 페이지로 새는 것도 아니므로 고객과 동일하게 새 탭으로 연다.
        if (payload.type === 'canned_cta') {
          if (pendingWindow) pendingWindow.location.href = ctaUrl
          else window.open(ctaUrl, '_blank', 'noopener')
        } else if (payload.type === 'INQUIRY_REPLY_CARD') {
          onctamodal?.({ kind: 'inquiry', title: ctaLabel })
        } else if (payload.type === 'COUPON_GIFT_CARD' || payload.type === 'coupon_issued') {
          onctamodal?.({ kind: 'coupon', title: ctaLabel })
        } else if (payload.type === 'INQUIRY_NEW_CARD' && payload.post_id) {
          onctamodal?.({ kind: 'inquiry-reply-form', title: ctaLabel, postId: payload.post_id })
        } else if (payload.type === 'contract_link' && payload.contract_id && payload.reservation_id) {
          onctamodal?.({
            kind: 'contract-preview',
            title: ctaLabel,
            contractId: payload.contract_id,
            reservationId: Number(payload.reservation_id),
          })
        } else if (payload.type === 'identity_review_request') {
          // 본인증명/외국인증명 검토요청 — 다른 카드류와 달리 패널 내 모달(onctamodal)이
          // 아니라 CMS 고객목록 페이지 자체로 실제 이동한다(요구사항 자체가 페이지 이동).
          const { goto } = await import('$app/navigation')
          goto(ctaUrl)
        } else {
          const ctx = await resolveAdminReservationContext()
          if (ctx.reservationId != null) {
            onctamodal?.({
              kind: 'reservation',
              title: ctaLabel,
              reservationId: ctx.reservationId,
              menuUrl: ctx.menuUrl,
              // 전자계약완료 카드는 "대여정보"가 아니라 "계약서" 탭이 곧바로 보여야
              // "관리자 확인용 전자계약서명 정보 화면"이라는 요구 취지에 맞음
              initialTab: payload.type === 'contract_signed' ? 'contract' : payload.type === 'return_submitted' ? 'inspection' : undefined,
            })
          } else {
            onctamodal?.({ kind: 'empty', title: ctaLabel })
          }
        }
      } else if (pendingWindow) {
        pendingWindow.location.href = ctaUrl
      } else {
        window.open(ctaUrl, '_blank')
      }
    }
  }

  // 만료 여부 (PAYMENT_REQUEST_CARD: expires_at 체크 + reservation_hold/contract_link/
  // contract_signed: 라이브 상태 체크 + 클릭 시점 서버 재검증)
  // ⚠️ contractCancelledLive는 여기서 제외했다 — "계약 발행취소"는 시간초과가 아니라
  // 별도 사유(아래 isContractCancelled)라 "기한 만료"에 합류시키지 않는다(2026-09-08).
  let isExpired = $derived(
    payload.is_expired === true ||
    (payload.expires_at ? new Date(payload.expires_at) < new Date() : false) ||
    reservationHoldExpiredLive ||
    serverBlockedReason === 'expired'
  )

  // 예약 자체가 취소된 경우(고객 본인 취소·관리자 거부) — isExpired와 별개 상태로 분리
  // 유지해, "기한 만료"(시간초과)와 다른 라벨("취소됨")로 표시한다(2026-09-08). 라이브체크
  // (reservationHoldCancelledLive, 재검증 트리거 발생 시에만 갱신)와 클릭 시점 서버 응답
  // (serverBlockedReason, 가장 최신·정확한 신호) 둘 중 하나라도 취소를 가리키면 반영한다 —
  // 라이브체크가 아직 못 따라잡은 찰나에 클릭해도 서버 응답이 즉시 정확한 라벨을 준다.
  // payload.type 가드 필수 — serverBlockedReason='cancelled'는 reservation_hold·계약카드
  // 양쪽에서 다 나올 수 있어 타입으로 구분하지 않으면 서로 다른 카드에 엉뚱한 라벨이 샌다.
  let isReservationCancelled = $derived(
    payload.type === 'reservation_hold' &&
    (reservationHoldCancelledLive || serverBlockedReason === 'cancelled')
  )

  // 계약(contract_link/contract_signed) 발행취소 — "기한 만료"·"취소됨" 둘 다 아닌
  // "발행취소" 전용 라벨(2026-09-08, Stephen 지시). 2026-09-10 갱신 — contract_link의
  // "기한 만료"는 이 변수가 아니라 위 isExpired(reservationHoldExpiredLive 확장분,
  // 예약 HOLD 30분 만료 기준)가 담당하게 됐다. contract_signings.expires_at(서명링크
  // 자체의 30일 유효기간)은 여전히 이 카드에서 체크 대상이 아니다 — 미서명 상태에서는
  // 실질적으로 30분(예약 만료)이 30일보다 항상 먼저 도래해 무의미하고, 서명 완료 후에는
  // /contract/[token] 페이지 자체가 expires_at 체크를 건너뛰므로(만료 걱정 없이 재조회
  // 가능) 어느 경우에도 별도로 확인할 필요가 없다(Stephen 확인).
  let isContractCancelled = $derived(
    (payload.type === 'contract_link' || payload.type === 'contract_signed') &&
    (contractCancelledLive || serverBlockedReason === 'cancelled')
  )

  let isBlocked = $derived(isExpired || isReservationCancelled || isContractCancelled)
  let blockedLabel = $derived(
    isExpired ? '기한 만료' : isReservationCancelled ? '취소됨' : isContractCancelled ? '발행취소' : '기한 만료'
  )
  let blockedAriaLabel = $derived(
    isExpired
      ? '기한 만료된 액션'
      : isReservationCancelled
      ? '취소된 액션'
      : isContractCancelled
      ? '발행취소된 액션'
      : '기한 만료된 액션'
  )

  // pending 상태: 고객 화면에선 CTA 비활성 / 관리자 화면엔 승인·거절 버튼으로 대체
  let ctaDisabled = $derived(isBlocked || returnRemindBlocked || isCouponPending || isCouponRejected)
</script>

{#snippet mediaStrip()}
  {#if mediaItems.length > 0}
    <div class="media-strip">
      {#each mediaItems as m, i (i)}
        <button
          type="button"
          class="media-thumb"
          onclick={() => (viewerIdx = i)}
          aria-label={m.type === 'youtube' ? '동영상 재생' : (m.alt || '이미지 크게 보기')}
        >
          <img src={mediaThumbUrl(m)} alt={m.type === 'image' ? m.alt : ''} loading="lazy" />
          {#if m.type === 'youtube'}<span class="media-play" aria-hidden="true">▶</span>{/if}
        </button>
      {/each}
    </div>
  {/if}
{/snippet}

{#snippet phoneForm()}
  {#if !phoneLoaded || phoneDismissed}
    <!-- 확인 전·거절 후에는 표시하지 않는다 -->
  {:else if phoneMasked && !phoneChanging}
    <div class="phone-box">
      <p class="phone-done">알림 등록 완료</p>
      <p class="phone-note">{phoneMasked} 번호로 답변 알림을 보내드릴게요. 상담원에게는 번호가 보이지 않아요.</p>
      <div class="phone-actions">
        <button type="button" class="cta-btn cta-btn--purple phone-btn" disabled={phoneBusy} onclick={() => { phoneChanging = true }}>번호 변경</button>
        <button type="button" class="cta-btn cta-btn--purple phone-btn" disabled={phoneBusy} onclick={() => void deletePhone()}>삭제</button>
      </div>
    </div>
  {:else}
    <form class="phone-box" onsubmit={(e) => { e.preventDefault(); void submitPhone() }}>
      <p class="phone-title">답변 알림 받기 (선택)</p>
      <ul class="phone-list">
        <li>답변 알림 문자 발송에만 사용</li>
        <li>상담원에게는 번호가 보이지 않아요</li>
        <li>상담 종료 시 자동 삭제</li>
      </ul>
      <label class="phone-label" for="guest-phone-{messageId}">휴대폰 번호</label>
      <input
        id="guest-phone-{messageId}"
        class="phone-input"
        type="tel"
        inputmode="tel"
        autocomplete="tel"
        maxlength="13"
        placeholder="010-0000-0000"
        value={phoneInput}
        oninput={onPhoneInput}
        disabled={phoneBusy}
      />
      <button type="button" class="phone-consent" aria-pressed={phoneConsent} onclick={() => { phoneConsent = !phoneConsent }}>
        <CheckIcon checked={phoneConsent} />
        <span>위 내용에 동의합니다 (필수)</span>
      </button>
      <div class="phone-actions">
        <button type="submit" class="cta-btn cta-btn--purple phone-btn" disabled={phoneBusy}>{phoneBusy ? '저장 중' : '알림 받기'}</button>
        <button type="button" class="cta-btn cta-btn--purple phone-btn" disabled={phoneBusy} onclick={() => { if (phoneChanging) phoneChanging = false; else phoneDismissed = true }}>직접 확인할게요</button>
      </div>
    </form>
  {/if}
{/snippet}

{#snippet scriptText()}
  {#if script}<p class="card-script"><LinkifiedText text={script} /></p>{/if}
  {#if collectPhone}{@render phoneForm()}{/if}
{/snippet}

<div class="action-card" class:expired={isBlocked}>
  <!-- GSD-17: product_link 전용 렌더링 (썸네일+상품명+가격+상세보기 링크) -->
  {#if payload.type === 'product_link'}
    <div class="product-link-card">
      {#if imageUrl && !imageFailed}
        <img
          class="product-img"
          src={imageUrl}
          alt="{payload.product_name ?? '상품'} 이미지"
          width="64"
          height="64"
          loading="lazy"
          onerror={() => (imageFailed = true)}
        />
      {:else}
        <!-- 대체 이미지: 크레이지샷 엠블럼(/crazychat-badge.svg와 같은 원형 마크) -->
        <div class="product-img product-img--placeholder" aria-hidden="true">
          <img class="product-img-emblem" src="/crazychat-badge.svg" alt="" width="40" height="40" />
        </div>
      {/if}
      <div class="product-meta">
        <p class="product-link-badge">상품 안내</p>
        {#if payload.product_name}
          <p class="product-name">{payload.product_name}</p>
        {/if}
        {#if payload.product_price}
          <p class="product-link-price">{payload.product_price.toLocaleString()}원/일</p>
        {/if}
        {@render scriptText()}
        {#if payload.product_slug}
          <a
            class="cta-btn cta-btn--purple cta-btn--link"
            href="/products/{payload.product_slug}"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="{payload.product_name ?? '상품'} 상세 보기"
          >상세 보기</a>
        {:else if payload.product_id}
          <a
            class="cta-btn cta-btn--purple cta-btn--link"
            href="/products/{payload.product_id}"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="{payload.product_name ?? '상품'} 상세 보기"
          >상세 보기</a>
        {:else if ctaUrl}
          <a
            class="cta-btn cta-btn--purple cta-btn--link"
            href={ctaUrl}
            target="_blank"
            rel="noopener noreferrer"
          >{ctaLabel}</a>
        {/if}
      </div>
    </div>

  <!-- 상품 정보 행 (이미지 + 메타) -->
  {:else if payload.product_name || imageUrl}
    <div class="product-row">
      {#if imageUrl && !imageFailed}
        <img
          class="product-img"
          src={imageUrl}
          alt="{payload.product_name ?? '상품'} 이미지"
          width="64"
          height="64"
          loading="lazy"
          onerror={() => (imageFailed = true)}
        />
      {:else}
        <!-- 대체 이미지: 크레이지샷 엠블럼(/crazychat-badge.svg와 같은 원형 마크) -->
        <div class="product-img product-img--placeholder" aria-hidden="true">
          <img class="product-img-emblem" src="/crazychat-badge.svg" alt="" width="40" height="40" />
        </div>
      {/if}
      <div class="product-meta">
        <!-- 통합 예약승인 카드(Migration 275) — 체크아웃 배치로 2건 이상 동시 승인된 경우
             상품별 개별 카드 대신 하나의 카드 안에 항목 목록으로 표시 -->
        {#if payload.items && payload.items.length > 1}
          <ul class="items-list">
            <!-- 예약코드(reservation_no)는 2026-08-31 Migration 400부터 "주문 단위"로 통일되어,
                 같은 주문에 묶인 항목들이 전부 동일한 값을 공유한다(products.md·TASK.md 참고) —
                 더 이상 항목별 고유키가 아니므로 인덱스를 섞어 키 충돌을 방지한다
                 (2026-09-08, 실사용 중 each_key_duplicate 크래시로 발견). -->
            {#each payload.items as it, idx (`${it.reservation_no}-${idx}`)}
              <li class="items-list-row">
                <span class="items-list-name">{it.product_name}</span>
                <span class="items-list-no">{it.reservation_no}</span>
              </li>
            {/each}
          </ul>
        {:else}
          {#if payload.type === 'cancel_request'}
            <p class="product-link-badge">예약 취소 요청</p>
          {:else if payload.type === 'cancel_inquiry'}
            <p class="product-link-badge">예약 취소 문의</p>
          {:else if payload.type === 'return_submitted'}
            <p class="product-link-badge">반납 등록 완료</p>
          {:else if payload.type === 'release_inspection'}
            <p class="product-link-badge">대여상품 출고검수</p>
          {/if}
          {#if payload.reservation_no}
            <p class="reservation-no">예약번호: {payload.reservation_no}</p>
          {/if}
          {#if payload.product_name}
            <p class="product-name">{payload.product_name}</p>
          {/if}
          {#if payload.rental_period}
            <p class="rental-period">{payload.rental_period}</p>
          {/if}
          {#if payload.options && payload.options.length > 0}
            <p class="options-info">
              포함 옵션 {payload.options.map((o) => `${o.name} ${o.qty}개`).join(', ')}
            </p>
          {/if}
        {/if}
        {#if payload.type === 'release_inspection' && releaseImages.length > 0}
          <ImageGroupCard images={releaseImages} title="출고검수" />
        {/if}
        {#if payload.product_price}
          <p class="product-price">{payload.product_price.toLocaleString()}원/일</p>
        {/if}
        <!-- 쿠폰 카드 전용 -->
        {#if payload.discount_label}
          <p class="discount-label">{payload.discount_label}</p>
        {/if}
        <!-- 배송 카드 전용 -->
        {#if payload.tracking_number}
          <p class="tracking-info">{payload.carrier} · {payload.tracking_number}</p>
        {/if}
        <!-- 반납 카드 전용 -->
        {#if payload.return_deadline}
          <p class="return-deadline">반납기한: {payload.return_deadline}</p>
        {/if}
        <!-- 연체료 카드 전용 (PAYMENT_REQUEST_CARD + late_fee_id) -->
        {#if payload.fee_amount !== undefined && payload.hours_late !== undefined}
          <p class="late-fee-info">연체 {payload.hours_late}시간 · {payload.fee_amount.toLocaleString()}원</p>
        {/if}

        {@render mediaStrip()}
        {@render scriptText()}
        <!-- CTA 버튼 — Figma node 2497:8767 -->
        {#if isShipmentPending}
          <p class="shipment-pending-note">아직 배송 정보가 등록되지 않았습니다. 등록되면 알려드릴게요.</p>
        {:else if payload.type === 'cancel_request' && !isAdmin}
          <!-- 고객 화면: 안내 전용(CTA 없음) — 관리자가 채팅 세션에서 확인 후 직접 처리 -->
          <p class="shipment-pending-note">취소 요청이 접수되었습니다. 관리자가 확인 후 이 채팅으로 안내드립니다. (취소 수수료가 적용될 수 있습니다)</p>
        {:else if payload.type === 'return_submitted' && !isAdmin}
          <!-- 고객 화면: 안내 전용(CTA 없음) — 관리자가 검수 탭에서 확인한다 -->
          <p class="shipment-pending-note">반납 정보가 등록되었습니다. 담당자가 확인 후 이 채팅으로 안내드립니다.</p>
        {:else if payload.type === 'release_inspection'}
          <!-- 출고검수 카드: 사진 확인 전용 — 누를 버튼 없음 -->
        {:else if hideCta}
          <!-- 썸네일만 있는 빠른답변 카드 — 누를 곳이 없으므로 버튼 없음 -->
        {:else}
          <button
            class="cta-btn cta-btn--{ctaColor}"
            onclick={handleCta}
            disabled={ctaDisabled}
            aria-label={isBlocked ? blockedAriaLabel : ctaLabel}
          >
            {isBlocked ? blockedLabel : ctaLabel}
          </button>
        {/if}
        {#if smsSentLive}
          <p class="sms-sent-note">SMS 발송 성공.</p>
        {/if}
      </div>
    </div>
  {:else}
    <!-- 상품 이미지 없는 단순 카드 (쿠폰 코드 / 연체료 등) -->
    <div class="simple-content">
      {#if payload.type === 'coupon_duplicate_warning'}
        <p class="dup-warning-title" role="alert">⚠ 이미 보유 중인 쿠폰입니다.</p>
        {#if payload.discount_label}
          <p class="dup-warning-sub">{payload.discount_label} · 고객에게는 알림이 발송되지 않았습니다.</p>
        {/if}
      {:else if payload.fee_amount !== undefined && payload.hours_late !== undefined}
        <!-- 연체료 결제 요청 카드 -->
        <p class="late-fee-title">연체료 결제 요청</p>
        <p class="late-fee-amount">{payload.fee_amount.toLocaleString()}원</p>
        <p class="late-fee-sub">연체 {payload.hours_late}시간 기준</p>
      {:else if payload.discount_label}
        <p class="discount-label-lg">{payload.discount_label}</p>
      {/if}
      {#if payload.coupon_code}
        <p class="coupon-code">{payload.coupon_code}</p>
      {/if}

      {@render mediaStrip()}
      {@render scriptText()}
      {#if payload.type === 'coupon_duplicate_warning'}
        <!-- 경고 카드는 안내 전용 — CTA 버튼 없음 -->
      {:else if isCouponPending && isAdmin}
        <!-- 관리자 화면: pending 상태 → 승인·거절 버튼 -->
        <div class="coupon-approve-row">
          <button
            class="cta-btn cta-btn--purple coupon-approve-btn"
            onclick={() => handleCouponApprove(false)}
            disabled={isApproving}
            aria-label="쿠폰 승인"
          >
            {isApproving ? '처리 중...' : '승인'}
          </button>
          <button
            class="cta-btn cta-btn--reject coupon-reject-btn"
            onclick={() => handleCouponApprove(true)}
            disabled={isApproving}
            aria-label="쿠폰 거절"
          >
            거절
          </button>
        </div>
      {:else if isCouponPending && !isAdmin}
        <!-- 고객 화면: pending 상태 → 비활성 안내 버튼 -->
        <button
          class="cta-btn cta-btn--pending cta-btn--full"
          disabled
          aria-label="쿠폰 확인 중"
        >
          쿠폰 확인 중입니다
        </button>
      {:else if isCouponRejected}
        <!-- 거절된 쿠폰 — 만료 처리 (isExpired와 동일 시각) -->
        <button class="cta-btn cta-btn--purple cta-btn--full" disabled>
          발급 취소됨
        </button>
      {:else if hideCta}
        <!-- 썸네일만 있는 빠른답변 카드 — 누를 곳이 없으므로 버튼 없음 -->
      {:else}
        <button
          class="cta-btn cta-btn--{ctaColor} cta-btn--full"
          onclick={handleCta}
          disabled={ctaDisabled}
        >
          {isBlocked ? blockedLabel : ctaLabel}
        </button>
      {/if}
      {#if smsSentLive}
        <p class="sms-sent-note">SMS 발송 성공.</p>
      {/if}
    </div>
  {/if}

  {#if viewerIdx !== null}
    <MediaViewer items={viewerItems} bind:index={viewerIdx} title="첨부" onclose={() => (viewerIdx = null)} downloadable={false} />
  {/if}

  <!-- 만료(또는 취소·발행취소) 오버레이 -->
  {#if isBlocked}
    <div class="expired-overlay" aria-hidden="true">{blockedLabel}</div>
  {/if}
</div>

<style>
  .action-card {
    position: relative;
    width: 100%;
  }

  .action-card.expired {
    opacity: 0.55;
    pointer-events: none;
  }

  /* 상품 행 — Figma node 2497:8702 */
  .product-row {
    display: flex;
    gap: 20px;
    align-items: center;
    width: 100%;
  }

  /* 64px 상품 이미지 — Figma node 2497:8703 */
  .product-img {
    width: 64px;
    height: 64px;
    border-radius: 10px;
    object-fit: cover;
    flex-shrink: 0;
  }

  .product-img--placeholder {
    background: var(--cs-lilac);
    border-radius: 10px;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  /* 대체 이미지(엠블럼) — 64px 칸 안에 40px */
  .product-img-emblem {
    width: 40px;
    height: 40px;
    object-fit: contain;
    display: block;
  }

  .product-meta {
    display: flex;
    flex-direction: column;
    gap: 5px;
    flex: 1;
    min-width: 0;
  }

  /* Noto Sans KR Regular 12px — Figma node 2497:8706 */
  .reservation-no {
    font: 400 12px/2 'Noto Sans KR', sans-serif;
    color: var(--cs-text);
    margin: 0;
  }

  .rental-period {
    font: 400 12px/1.6 'Noto Sans KR', sans-serif;
    color: var(--cs-text-mid, #777);
    margin: 0;
  }

  /* Noto Sans KR Bold 14px — Figma node 2497:8707 */
  .product-name {
    font: 700 14px/1 'Noto Sans KR', sans-serif;
    color: var(--cs-text);
    letter-spacing: -0.5px;
    margin: 0;
    overflow: hidden;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
  }

  /* 통합 예약승인 카드(Migration 275) — 항목 목록 */
  .items-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 0 0 2px;
    padding: 0;
    list-style: none;
  }
  .items-list-row {
    display: flex;
    align-items: baseline;
    gap: 6px;
  }
  .items-list-name {
    font: 700 14px/1.4 'Noto Sans KR', sans-serif;
    color: var(--cs-text);
    letter-spacing: -0.5px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  .items-list-no {
    font: 400 11px/1.4 'Noto Sans KR', sans-serif;
    color: var(--cs-text-light, #aaaaaa);
    flex-shrink: 0;
  }

  .product-price,
  .discount-label,
  .tracking-info,
  .return-deadline,
  .options-info {
    font: 400 12px/1.5 'Noto Sans KR', sans-serif;
    color: var(--cs-text-dark);
    margin: 0;
  }

  /* CTA 버튼 — Figma node 2497:8767, 2497:8782 */
  /* 빠른답변 서식 본문의 이미지·동영상 썸네일 — 눌러서 확대 */
  .media-strip {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin: 8px 0;
  }
  .media-thumb {
    position: relative;
    width: 72px;
    height: 72px;
    min-width: 44px;
    min-height: 44px;
    padding: 0;
    border: none;
    border-radius: 10px;
    overflow: hidden;
    background: var(--cs-lilac);
    cursor: zoom-in;
  }
  .media-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .media-play {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--cs-white);
    background: rgba(16, 11, 50, 0.35);
    font-size: 18px;
  }
  .cta-btn {
    border: none;
    border-radius: 10px;
    padding: 4px 10px;
    width: 100%;
    /* 2026-10-20(Stephen 지시): 세로폭 20% 축소(44px → 35px) + 글자 토큰 한 단계 축소(16px → --text-pc-body-14 14px, Bold 유지).
       ⚠️ 모바일 터치 기준 44px 미달은 기존 모바일 예외(35px)와 같은 값 — PC 기본값도 35px로 맞춘 것. 줄높이 200%면 글자만 28px라 35px에 못 미치므로 1.5로 낮춘다 */
    min-height: 35px;
    font: var(--text-pc-body-14);
    line-height: 1.5;
    color: var(--cs-white);
    cursor: pointer;
    transition: filter 0.15s;
    margin-top: 5px;
  }

  /* 모바일(<640px) — 2026-10-09(Stephen 지시): 사용자 화면 버튼 반경 30px(--radius-xl, front-uiux.md §5)로 더 둥글게, 글자 토큰 한 단계 작게
     (16px Bold → --text-m-script-14B 14px Bold). 높이 44px(min-height)는 그대로 */
  @media (max-width: 639px) {
    .cta-btn {
      border-radius: var(--radius-xl);
      font: var(--text-m-script-14B);
      padding: 4px 8px; /* 기존 5px 10px에서 가로·세로 20% 축소(2026-10-09 Stephen 지시) */
      /* 버튼 높이 44px → 35px(20% 축소, Stephen 지시 "20% 더 줄여") — 높이를 정하는 건 min-height라 padding 축소만으로는 보이는 변화가 없었음.
         ⚠️ 모바일 터치 기준 44px 미달(Stephen 확정 예외). 글자 줄높이 200%(28px)면 최소 높이가 36px가 돼 35px에 못 미치므로 1.5로 낮춘다 */
      min-height: 35px;
      line-height: 1.5;
    }
  }

  .cta-btn:hover:not(:disabled) {
    filter: brightness(0.92);
  }

  .cta-btn:disabled {
    cursor: not-allowed;
  }

  /* 색상 variants */
  .cta-btn--purple { background: var(--cs-purple); }
  .cta-btn--red    { background: var(--cs-red-badge); }
  .cta-btn--green  { background: #2ecc71; }
  .cta-btn--orange { background: var(--cs-orange); }

  .cta-btn--full { width: 100%; }

  /* 비회원 '답변 알림 받기' 영역 — 말풍선 배경(회색)과 구분되도록 입력칸은 흰 면, 보더·그림자 없음 */
  .phone-box { display: flex; flex-direction: column; gap: 6px; width: 100%; margin-top: 8px; }
  .phone-title { margin: 0; font: var(--text-pc-body-14); font-weight: 700; color: var(--cs-text); }
  .phone-list { margin: 0; padding-left: 16px; font: var(--text-pc-script-12); line-height: 1.6; color: var(--cs-text-dark); }
  .phone-label { font: var(--text-pc-script-12); color: var(--cs-text-dark); }
  .phone-input {
    width: 100%;
    box-sizing: border-box;
    border: none;
    border-radius: var(--radius-sm);
    background: var(--cs-white);
    padding: 6px 14px;
    min-height: 40px;
    font: var(--text-pc-body-14);
    line-height: 1.5;
    color: var(--cs-text);
  }
  .phone-input::placeholder { color: var(--cs-text-light); }
  .phone-input:focus { outline: 2px solid var(--cs-purple); outline-offset: -2px; }
  .phone-consent { display: flex; align-items: center; gap: 6px; padding: 4px 0; border: none; background: none; cursor: pointer; font: var(--text-pc-script-12); color: var(--cs-text); text-align: left; }
  .phone-actions { display: flex; gap: 6px; }
  .phone-btn { flex: 1; margin-top: 0; }
  .phone-btn:disabled { background: var(--cs-disabled-button); }
  .phone-done { margin: 0; font: var(--text-pc-body-14); font-weight: 700; line-height: 1.5; color: var(--cs-purple); }
  .phone-note { margin: 0; font: var(--text-pc-script-12); line-height: 1.5; color: var(--cs-text-dark); }

  /* 단순 카드 */
  .simple-content {
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: 100%;
  }

  .discount-label-lg {
    font: 700 18px/1.2 'Noto Sans KR', sans-serif;
    color: var(--cs-purple);
    margin: 0;
  }

  .coupon-code {
    font: 400 13px/1 'Courier New', monospace;
    color: var(--cs-text-dark);
    background: var(--cs-surface-gray);
    padding: 6px 10px;
    border-radius: var(--radius-sm);
    letter-spacing: 1px;
    margin: 0;
  }

  /* 쿠폰 재선물 경고 카드 (관리자 전용) */
  .dup-warning-title {
    font: 700 14px/1.4 'Noto Sans KR', sans-serif;
    color: var(--cs-red-badge);
    margin: 0;
  }

  .dup-warning-sub {
    font: 400 12px/1.5 'Noto Sans KR', sans-serif;
    color: var(--cs-text-mid, #777);
    margin: 0;
  }

  /* 연체료 카드 전용 (PAYMENT_REQUEST_CARD + late_fee_id) */
  .late-fee-info {
    font: 400 12px/1.5 'Noto Sans KR', sans-serif;
    color: var(--cs-orange, #FF4500);
    margin: 0;
  }

  .late-fee-title {
    font: 700 13px/1 'Noto Sans KR', sans-serif;
    color: var(--cs-text-mid, #777);
    margin: 0;
    text-transform: uppercase;
    letter-spacing: 0.3px;
  }

  .late-fee-amount {
    font: 700 22px/1.2 'Noto Sans KR', sans-serif;
    color: var(--cs-red-badge, #FF3535);
    margin: 4px 0 0;
  }

  .late-fee-sub {
    font: 400 12px/1.5 'Noto Sans KR', sans-serif;
    color: var(--cs-text-mid, #777);
    margin: 0;
  }

  /* GSD-17: product_link 카드 */
  .product-link-card {
    display: flex;
    gap: 12px;
    align-items: flex-start;
    width: 100%;
  }

  .product-link-badge {
    font: 700 10px/1 'Noto Sans KR', sans-serif;
    color: var(--cs-purple);
    text-transform: uppercase;
    letter-spacing: 0.5px;
    margin: 0 0 4px;
  }

  .product-link-price {
    font: 400 12px/1.5 'Noto Sans KR', sans-serif;
    color: var(--cs-text-dark);
    margin: 0;
  }

  /* 링크형 CTA(<a>) — 공통 표준 CTA(.cta-btn / .cta-btn--purple, 44px·반경 10px·16px Bold·호버 밝기만 변경)를 그대로 쓰고
     버튼이 아닌 앵커라서 가운데 정렬·밑줄 제거만 보탠다(2026-10-20, Stephen 지시: 관리자 발송 공식 대화카드 CTA는 표준값 적용) */
  .cta-btn--link {
    display: flex;
    align-items: center;
    justify-content: center;
    text-decoration: none;
    box-sizing: border-box;
  }

  /* 만료 오버레이 */
  .expired-overlay {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(236, 235, 244, 0.6);
    border-radius: 10px;
    font: 700 14px/1 'Noto Sans KR', sans-serif;
    color: var(--cs-text-mid, #777777);
    backdrop-filter: blur(2px);
  }

  /* 쿠폰 승인·거절 버튼 행 (관리자 전용) */
  .coupon-approve-row {
    display: flex;
    gap: 8px;
    width: 100%;
  }
  .coupon-approve-btn,
  .coupon-reject-btn {
    flex: 1;
    min-height: 36px;
    padding: 5px 8px;
    font-size: 14px;
  }
  .cta-btn--reject {
    background: var(--cs-text-light, #aaaaaa);
  }
  .cta-btn--reject:hover:not(:disabled) {
    filter: brightness(0.88);
  }

  /* pending 상태 안내 버튼 (고객용) */
  .cta-btn--pending {
    background: var(--cs-text-light, #aaaaaa);
    cursor: not-allowed;
  }

  /* SHIPMENT_TRACKING_CARD — 운송장 미등록 안내 문구 (죽은 CTA 버튼 대체) */
  /* 관리자 뷰 전용 SMS 동시 발송 결과 한 줄 */
  /* 카드 안 안내 문구(MessageBubble .bubble-text와 같은 글꼴) */
  .card-script {
    font: 700 14px/1.5 'Noto Sans KR', sans-serif;
    color: var(--cs-dark);
    letter-spacing: -0.5px;
    margin: 0;
    word-break: break-word;
    white-space: pre-wrap;
  }

  .sms-sent-note {
    font: 400 12px/1.5 'Noto Sans KR', sans-serif;
    color: var(--cs-text-mid, #777);
    margin: 6px 0 0;
  }

  .shipment-pending-note {
    font: 400 12px/1.5 'Noto Sans KR', sans-serif;
    color: var(--cs-text-mid, #777);
    background: var(--cs-surface-gray);
    border-radius: var(--radius-sm);
    padding: 10px 12px;
    margin: 5px 0 0;
  }

</style>
