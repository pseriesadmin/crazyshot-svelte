<script lang="ts">
  import type { PageData } from './$types'
  import SignatureCanvas from '$lib/components/common/SignatureCanvas.svelte'
  import type { SignatureData } from '$lib/components/common/SignatureCanvas.svelte'
  import type { ContentBlock } from '$lib/types/content-editor'
  import { isCanvasDocument, isSpreadsheetDocument, isTiptapDocBlock, isHtmlDocument } from '$lib/types/contract-document'
  import type { CanvasDocument, SpreadsheetDocument, TiptapDocBlock } from '$lib/types/contract-document'
  import { renderTiptapDocToHtml } from '$lib/utils/tiptapRender'
  import { renderSpreadsheetToHtml } from '$lib/utils/spreadsheetRender'
  import { browser } from '$app/environment'
  import { invalidateAll } from '$app/navigation'
  import { csToast } from '$lib/utils/toast'
  import { env as publicEnv } from '$env/dynamic/public'

  // Toss v2 standard SDK (CDN 동적 로드) — window.TossPayments 타입 정의
  // ⚠️ 실브라우저 E2E 검증 중 발견: 결제위젯(주문서형·결제창형) 클라이언트 키는 `.payment()`
  // (API 개별연동용 "일반결제" 방식)와 호환되지 않는다 — Toss가 "API 개별 연동 키의 클라이언트
  // 키로 SDK를 연동해주세요. 결제위젯 연동 키는 지원하지 않습니다." 에러를 반환한다. 반드시
  // `.widgets()`로 위젯 인스턴스를 만들고 renderPaymentMethods()/renderAgreement()로 결제수단
  // UI를 화면에 내장(mount)한 뒤 그 인스턴스의 requestPayment()를 호출해야 한다.
  interface TossPaymentWidgets {
    setAmount(amount: { currency: string; value: number }): Promise<void>
    renderPaymentMethods(params: { selector: string; variantKey?: string }): Promise<void>
    renderAgreement(params: { selector: string; variantKey?: string }): Promise<void>
    requestPayment(params: {
      orderId: string
      orderName: string
      successUrl: string
      failUrl: string
      customerName?: string
      customerEmail?: string
    }): Promise<void>
  }
  type TossPaymentsSDK = (clientKey: string) => {
    widgets(opts: { customerKey: string }): TossPaymentWidgets
  }

  interface Props { data: PageData }
  let { data }: Props = $props()

  // data prop은 SvelteKit load() 재실행 시 갱신되므로 $derived로 반응형 추적
  const issuerSignatures = $derived(data.issuerSignatures ?? [])
  const signing = $derived(data.signing)
  const customer = $derived(data.customer)
  const shippingAddress = $derived(data.shippingAddress as string | null)
  const orderData = $derived(data.orderData as {
    total_amount: number | null
    discount_amount: number | null
    coupon_discount_amount: number | null
    tax_amount: number | null
    delivery_fee: number | null
    final_amount: number | null
  } | null)

  // 2026-08-21(TASK.md "예약 결제·계약서명 순서 재설계" Phase C, GATE B Q1): 쿠폰/포인트
  // 선택 UI — cart 체크아웃(1단계)에서 여기(3단계, 서명 완료 직후 결제mock 트리거 전)로 이동.
  type UserCouponRow = {
    id: string
    coupon_id: string | null
    coupons: {
      id: string
      discount_type: string
      discount_value: number
      description: string | null
    } | null
  }
  const userCoupons = $derived((data.userCoupons ?? []) as UserCouponRow[])
  const userPointsAvail = $derived((data.userPoints as number | undefined) ?? 0)
  const finalAmount = $derived(orderData?.final_amount ?? 0)

  // signing이 $derived이므로 이하 파생 const도 $derived로 연쇄 처리 (cascading $derived)
  const contract = $derived(signing.contracts as unknown as {
    id: string
    title: string | null
    content_blocks: (ContentBlock | TiptapDocBlock)[]
    specifications: { key: string; value: string }[]
    document_url: string | null
    authoring_mode: string | null
    canvas_document: unknown
    spreadsheet_document: unknown
    html_document: unknown
    rental_reservations: {
      id: number
      start_date: string
      end_date: string
      reservation_code: string | null
      pickup_method: string | null
      return_method: string | null
      pickup_time: string | null
      return_time: string | null
      products: { name: string; category: string; product_code: string | null } | null
    } | null
  } | null)

  const reservation    = $derived(contract?.rental_reservations)
  const product        = $derived(reservation?.products)
  const contentBlocks  = $derived(contract?.content_blocks ?? [])
  const specifications = $derived((contract?.specifications ?? []).filter((s) => s.key?.trim()))

  // canvas 모드 분기
  const isCanvasMode = $derived(contract?.authoring_mode === 'canvas')
  const canvasDoc = $derived<CanvasDocument | null>(
    isCanvasDocument(contract?.canvas_document)
      ? (contract?.canvas_document as CanvasDocument)
      : null
  )

  // spreadsheet 모드 분기
  const isSpreadsheetMode = $derived(contract?.authoring_mode === 'spreadsheet')
  const spreadsheetDoc = $derived<SpreadsheetDocument | null>(
    isSpreadsheetDocument(contract?.spreadsheet_document)
      ? (contract?.spreadsheet_document as SpreadsheetDocument)
      : null
  )

  // html 모드 분기 — 고정 템플릿 HTML 문서를 그대로 렌더링 (변수 치환은 발행 시점에 완료됨)
  const isHtmlMode = $derived(contract?.authoring_mode === 'html')
  const htmlDoc = $derived<string | null>(
    isHtmlDocument(contract?.html_document) ? (contract?.html_document as string) : null
  )

  // canvas 모드 변수 치환 — ContractSubstitutionData 16개 전체 매핑
  const PICKUP_LABELS: Record<string, string> = {
    crazydelivery: '크레이지샷 배송',
    quick:         '당일퀵 배송',
    locker:        '무인 보관함',
    visit:         '본점 방문수령',
    epost:         '택배',
  }

  function formatAmount(n: number | null | undefined): string {
    if (n == null) return '-'
    return n.toLocaleString('ko-KR') + '원'
  }

  // $derived — customer/reservation/product/orderData가 모두 $derived이므로 연쇄 추적
  const substitutionMap = $derived<Record<string, string>>({
    '고객이름':     customer?.full_name ?? '',
    '연락처':       customer?.phone    ?? '',
    '이메일':       customer?.email    ?? '',
    '주소':         shippingAddress    ?? '',
    '예약코드':     reservation?.reservation_code ?? '',
    '상품코드':     product?.product_code ?? '',
    '상품명':       product?.name ?? '',
    '수량':         '1',
    '수령형태':     reservation?.pickup_method
                    ? (PICKUP_LABELS[reservation.pickup_method] ?? reservation.pickup_method)
                    : '',
    '수령일시':     reservation?.pickup_time
                    ?? (reservation?.start_date ? formatDate(reservation.start_date) : ''),
    '반납형태':     reservation?.return_method
                    ? (PICKUP_LABELS[reservation.return_method] ?? reservation.return_method)
                    : '',
    '반납일시':     reservation?.return_time
                    ?? (reservation?.end_date ? formatDate(reservation.end_date) : ''),
    '기본대여요금': formatAmount(orderData?.total_amount),
    '할인금액':     formatAmount(orderData?.discount_amount),
    '배송비':       formatAmount(orderData?.delivery_fee),
    '부가세':       formatAmount(orderData?.tax_amount),
    '최종합계':     formatAmount(orderData?.final_amount),
    // '서비스 기본 정보' CMS 설정(Migration #566) — 임대인 정보 4개
    '임대인상호명':     data.serviceInfo?.company_name ?? '',
    '임대인대표자명':   data.serviceInfo?.ceo_name ?? '',
    '임대인사업자번호': data.serviceInfo?.biz_reg_no ?? '',
    '임대인사업장주소': data.serviceInfo?.biz_address ?? '',
  })

  // 2026-10-06(법적 증빙 강화): 단일 동의 체크박스 → 필수 동의 3종(서버가 sign API에서 다시 검증·기록)
  let agreeContract = $state(false)
  let agreePrivacy  = $state(false)
  let agreeTerms    = $state(false)
  const allAgreed   = $derived(agreeContract && agreePrivacy && agreeTerms)
  let policyOpen    = $state(false)
  const policyTexts = $derived(data.policyTexts ?? { terms: '', refund: '', privacy: '' })
  let sigValid  = $state(false)
  let sigData   = $state<SignatureData | null>(null)
  // 모바일 서명란: 입력 캔버스를 세로로 키워(PC 대비 3배 이상) 손가락으로 서명하기 편하게 — 저장 이미지는 PC와 같은 600×160 비율로 정규화
  let isMobile  = $state(false)
  $effect(() => {
    const mq = window.matchMedia('(max-width: 767px)')
    const sync = () => {
      if (isMobile === mq.matches) return
      isMobile = mq.matches
      // flow 모드 캔버스는 크기가 바뀌면 그림이 지워지므로(회전·창 크기 변경) 서명 상태도 함께 초기화 — 화면에 보이는 서명 = 제출되는 서명 유지
      // (canvas 모드의 인라인 서명은 크기 불변이라 그림이 남으므로 상태도 유지)
      if (!isCanvasMode) {
        sigValid = false
        sigData  = null
      }
    }
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  })
  let signing_  = $state(false)
  let signError = $state('')
  // EC-1 방어(+page.server.ts 참고) — 서명은 이미 됐지만 결제(mock) 전인 채로 재진입한
  // 경우, load()가 넘겨준 alreadySigned로 곧바로 결제 단계를 보여준다. 이 페이지는 token
  // 라우트 파라미터가 곧 네비게이션 단위라 재방문·새로고침 시 항상 새로 마운트되므로
  // $state(prop) 초기화 금지 규칙의 예외 케이스(최초 마운트 1회 반영이 곧 올바른 동작)다.
  let done      = $state(data.alreadySigned ?? false)

  // Phase C — 서명 완료 후 결제(mock) 단계 상태
  // 2026-08-24: 장바구니(1단계)에서 고른 쿠폰/포인트를 초기값으로 반영(+page.server.ts가
  // 이미 여전히 유효한 경우에만 preselectedCouponIds/preselectedPoints로 검증해 내려줌).
  // done과 동일한 이유로 $state(prop) 금지 규칙의 예외(토큰 라우트라 재방문·새로고침 시
  // 항상 새로 마운트됨, L132-135 참고) — 최초 마운트 1회 반영이 곧 올바른 동작.
  // 2026-09-23(쿠폰 다중중첩 체크아웃 구조 전환 후속): 단일값(selectedCouponId) 대신
  // 여러 장을 동시에 담을 수 있는 배열로 전환 — 이 화면은 여전히 읽기 전용 표시만
  // 담당하며(2026-09-07 확정, 아래 pay-section 주석 참고) 선택 UI를 새로 만들지 않는다.
  let selectedCouponIds = $state<string[]>(data.preselectedCouponIds ?? [])
  let pointsUsed        = $state(data.preselectedPoints ?? 0)
  let paying             = $state(false)
  let payError            = $state('')
  let tossWidgets         = $state<TossPaymentWidgets | null>(null)
  let widgetInitError     = $state('')

  // ⚠️ 2026-09-21 수정: 이 값은 이제 화면 "할인 내역" 표시 전용이다 — 클라이언트에서
  // discount_type별로 재계산하지 않고 서버(sync_order_after_composition_change,
  // Migration 510)가 이미 정확히 계산해 finalAmount에 반영·저장해둔
  // orderData.coupon_discount_amount를 그대로 읽는다. (기존엔 여기서 discount_type을
  // 'fixed'/그외(정률 취급) 2-way로만 분기해 free_shipping이 잘못 계산됐고, 그 값을
  // finalAmount에서 한 번 더 빼는 이중차감 버그까지 있었다 — 아래 payTotal 참고)
  const couponDiscount = $derived(orderData?.coupon_discount_amount ?? 0)
  // 장바구니 선택값 읽기 전용 표시용 라벨(2026-09-07) — 미선택이어도 "없음"으로 항상 표시
  // (블록 자체를 숨기면 "왜 안 보이냐"는 혼란을 유발 — Stephen 지시로 항상 노출로 변경)
  // 2026-09-23(쿠폰 다중중첩 체크아웃 구조 전환 후속): 여러 장이 선택된 경우 ' · '로
  // 이어붙여 한 줄에 전부 표시(기존 <span class="pay-readonly-value"> 마크업 변경 없음).
  const couponLabel = $derived.by(() => {
    if (selectedCouponIds.length === 0) return '없음'
    const labels = selectedCouponIds
      .map((id) => userCoupons.find((u) => u.id === id))
      .filter((uc): uc is UserCouponRow & { coupons: NonNullable<UserCouponRow['coupons']> } => !!uc?.coupons)
      .map((uc) => {
        const c = uc.coupons
        return c.description ?? (c.discount_type === 'fixed' ? `${c.discount_value.toLocaleString('ko-KR')}원 할인` : `${c.discount_value}% 할인`)
      })
    return labels.length > 0 ? labels.join(' · ') : '없음'
  })
  const maxPoints = $derived(Math.min(userPointsAvail, Math.max(0, finalAmount)))
  // 쿠폰 변경으로 maxPoints가 줄어들면 이미 입력된 포인트를 자동 재클램프
  // (cart/+page.svelte의 동일 정합성 보정 패턴 — 2026-08-19 발견 결함 재발 방지)
  $effect(() => {
    if (pointsUsed > maxPoints) pointsUsed = maxPoints
  })
  // ⚠️ 2026-09-21 CRITICAL 수정: finalAmount(orders.final_amount)는 sync_order_after_
  // composition_change에서 이미 쿠폰 할인·포인트 사용을 전부 차감해 저장한 최종 정산금액이다
  // (couponDiscount/pointsUsed는 이 화면에서 재선택 가능한 값이 아니라 장바구니에서 고른
  // 값을 읍기 전용으로 보여주기만 함, L172-179 주석 참고). 기존 코드는 이미 차감된
  // finalAmount에서 couponDiscount·pointsUsed를 또 한 번 빼는 이중차감 상태였다 — 실제
  // Toss 결제 요청 금액이 정산해야 할 금액보다 항상 (쿠폰할인+포인트)만큼 적게 청구되고
  // 있었다. finalAmount를 그대로 결제 요청 금액으로 사용한다.
  const payTotal = $derived(Math.max(0, finalAmount))

  // Toss v2 결제위젯 인스턴스 초기화 — 서명완료+유상결제(payTotal>0) 상태가 되면 1회 마운트.
  // renderPaymentMethods()/renderAgreement()로 결제수단 UI가 실제로 DOM에 렌더링된 뒤에만
  // requestPayment() 호출이 가능하므로, 버튼 클릭 시점이 아니라 여기서 미리 만들어 재사용한다.
  $effect(() => {
    if (!browser || !done || payTotal <= 0 || tossWidgets) return
    let cancelled = false
    ;(async () => {
      try {
        await loadTossSDK()
        const toss = (window as Window & { TossPayments?: TossPaymentsSDK }).TossPayments
        if (!toss) throw new Error('Toss SDK를 불러올 수 없습니다.')
        const widgets = toss(publicEnv.PUBLIC_TOSS_CLIENT_KEY ?? '').widgets({ customerKey: 'ANONYMOUS' })
        await widgets.setAmount({ currency: 'KRW', value: payTotal })
        await widgets.renderPaymentMethods({ selector: '#toss-payment-method', variantKey: 'DEFAULT' })
        await widgets.renderAgreement({ selector: '#toss-agreement', variantKey: 'AGREEMENT' })
        if (!cancelled) tossWidgets = widgets
      } catch (e) {
        if (!cancelled) widgetInitError = e instanceof Error ? e.message : '결제 위젯을 불러오지 못했습니다.'
      }
    })()
    return () => { cancelled = true }
  })

  // 쿠폰·포인트 변경으로 결제금액이 바뀌면 이미 마운트된 위젯에도 즉시 반영
  $effect(() => {
    if (tossWidgets && payTotal > 0) {
      tossWidgets.setAmount({ currency: 'KRW', value: payTotal }).catch(() => {})
    }
  })

  function handleSigChange(valid: boolean, data: SignatureData | null) {
    sigValid = valid
    sigData  = data
  }

  function formatDate(dt: string): string {
    return dt ? dt.slice(0, 10) : '-'
  }

  async function submitSign() {
    if (!allAgreed) { signError = '필수 동의 항목을 모두 체크해야 서명할 수 있습니다.'; return }
    if (!sigValid) { signError = '서명을 완성해 주세요.';    return }
    signError = ''
    signing_  = true
    try {
      const res = await fetch(`/api/contracts/${signing.token}/sign`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({
          signature_data: sigData?.pngBase64 ?? null,
          stroke_count:   sigData?.strokeCount ?? 0,
          consents: [
            { key: 'contract',   checked: agreeContract },
            { key: 'privacy',    checked: agreePrivacy },
            { key: 'terms_copy', checked: agreeTerms },
          ],
        }),
      })
      if (res.ok) {
        // 2026-08-21(Phase C): 서명 완료 즉시 /contract/complete로 리다이렉트하던 흐름을
        // "서명 완료 → 결제(mock) 단계 노출 → 결제 완료 → /contract/complete"로 변경
        // (GATE B Q3 — confirm-mock과 동일한 즉시승인 mock 유지, 실PG 연동은 별도 스코프)
        done = true
      } else {
        const body = await res.json().catch(() => ({}))
        signError = body.error ?? '서명 처리 중 오류가 발생했습니다.'
      }
    } catch {
      signError = '네트워크 오류가 발생했습니다. 다시 시도해 주세요.'
    } finally {
      signing_ = false
    }
  }

  // Toss v2 standard SDK CDN 로드 헬퍼
  async function loadTossSDK(): Promise<void> {
    if ((window as Window & { TossPayments?: unknown }).TossPayments) return
    return new Promise<void>((resolve, reject) => {
      const script = document.createElement('script')
      script.src = 'https://js.tosspayments.com/v2/standard'
      script.onload  = () => resolve()
      script.onerror = () => reject(new Error('Toss SDK 로드에 실패했습니다. 다시 시도해 주세요.'))
      document.head.appendChild(script)
    })
  }

  const COUPON_ERR_MSG: Record<string, string> = {
    MIN_AMOUNT_NOT_MET:     '주문 금액이 쿠폰 최소 사용 금액에 미달해 쿠폰이 적용되지 않았습니다.',
    MIN_DAYS_NOT_MET:       '최소 대여 기간 조건을 충족하지 않아 쿠폰이 적용되지 않았습니다.',
    WALK_IN_ONLY:           '방문 수령 전용 쿠폰입니다. 쿠폰이 적용되지 않았습니다.',
    FIRST_RENTAL_ONLY:      '첫 대여 전용 쿠폰입니다. 쿠폰이 적용되지 않았습니다.',
    STUDENT_ONLY:           '학생 전용 쿠폰입니다. 쿠폰이 적용되지 않았습니다.',
    SUBSCRIPTION_ONLY:      '구독자 전용 쿠폰입니다. 쿠폰이 적용되지 않았습니다.',
    ORDER_CONTEXT_REQUIRED: '쿠폰을 적용할 수 없는 상태입니다. 고객센터에 문의해 주세요.',
    ALREADY_USED:           '이미 사용된 쿠폰입니다.',
    COUPON_REVOKED:         '회수된 쿠폰이라 적용되지 않았습니다.',
    PER_USER_LIMIT_EXCEEDED: '이 쿠폰의 사용 가능 횟수를 모두 사용했습니다.',
    COUPON_EXPIRED:         '쿠폰 유효기간이 만료되었습니다.',
  }

  // Toss 결제 실패 리다이렉트 수신 — failUrl = /contract/[token]?payStatus=fail&code=...
  $effect(() => {
    if (!browser) return
    const params = new URLSearchParams(window.location.search)
    if (params.get('payStatus') === 'fail') {
      const code = params.get('code') ?? ''
      payError   = code
        ? `결제에 실패했습니다. (${decodeURIComponent(code)})`
        : '결제에 실패했습니다. 다시 시도해 주세요.'
    }
  })

  async function submitPay() {
    if (data.adminPreview) return // 관리자 미리보기는 결제를 시작하지 않는다
    payError = ''
    paying   = true
    try {
      if (payTotal === 0) {
        // 쿠폰·포인트로 전액 무료 — pay-mock으로 즉시 처리 (Toss 결제창 불필요)
        const res = await fetch(`/api/contracts/${signing.token}/pay-mock`, {
          method:  'POST',
          headers: { 'Content-Type': 'application/json' },
          // 2026-09-23(쿠폰 다중중첩 체크아웃 구조 전환 후속): 단일값(userCouponId) 대신
          // 선택된 쿠폰 전체를 배열(couponIds)로 전송 — pay-mock이 use_coupons(Migration
          // #532)로 all-or-nothing 소진 처리한다.
          body:    JSON.stringify({ couponIds: selectedCouponIds, pointsUsed }),
        })
        if (res.ok) {
          const body = await res.json().catch(() => ({})) as { couponError?: string | null }
          if (body.couponError) {
            csToast.warning(COUPON_ERR_MSG[body.couponError] ?? '쿠폰이 적용되지 않았습니다.')
          }
          // 기록을 교체한다 — 쌓으면 뒤로가기가 이미 서명된 링크(/contract/signed)로 되돌아가 막다른 화면에 갇힌다
          window.location.replace('/contract/complete')
        } else {
          const body = await res.json().catch(() => ({})) as { error?: string; code?: string }
          payError = body.error ?? '결제 처리 중 오류가 발생했습니다.'
          // 보유 포인트가 부족해 서버가 사용 포인트를 조정한 경우 — 화면의 결제 금액을 서버 값으로 갱신
          if (body.code === 'POINTS_ADJUSTED') await invalidateAll()
        }
      } else {
        // 실결제 — 이미 마운트된 결제위젯 인스턴스(tossWidgets)의 requestPayment() 호출.
        // .payment().requestPayment()(API 개별연동용 "일반결제")는 결제위젯 클라이언트 키와
        // 호환되지 않는다(실브라우저 E2E 검증 중 Toss 응답으로 확인된 실제 제약) — 반드시
        // widgets() 인스턴스여야 한다.
        if (!tossWidgets) throw new Error(widgetInitError || '결제 위젯이 아직 준비되지 않았습니다. 잠시 후 다시 시도해 주세요.')

        // 서버 사전등록(2026-10-04): 청구금액·토스 orderId는 서버(pay-start)가 정한 값만 사용한다.
        // 클라이언트가 만든 금액·orderId로는 결제창을 열지 않는다(pay-result가 같은 값을 다시 검증).
        const startRes = await fetch(`/api/contracts/${signing.token}/pay-start`, { method: 'POST' })
        const start = await startRes.json().catch(() => ({})) as { ok?: boolean; finalAmount?: number; orderName?: string; tossOrderId?: string; error?: string; pointsAdjusted?: boolean }
        if (!startRes.ok || !start.ok || typeof start.finalAmount !== 'number' || !start.tossOrderId) {
          throw new Error(start.error ?? '결제를 시작할 수 없습니다. 새로고침 후 다시 시도해 주세요.')
        }
        // 신청 이후 보유 포인트가 줄어 서버가 사용 포인트를 조정한 경우 — 새 결제금액을 확인한 뒤 다시 결제하도록 안내
        if (start.pointsAdjusted) {
          csToast.warning('보유 포인트가 부족해 사용 포인트가 조정되었어요. 변경된 결제 금액을 확인한 뒤 다시 결제해 주세요.')
          await invalidateAll()
          return
        }
        const tossOrderId = start.tossOrderId
        await tossWidgets.setAmount({ currency: 'KRW', value: start.finalAmount })
        const origin      = window.location.origin
        // 2026-09-23(쿠폰 다중중첩 체크아웃 구조 전환 후속): couponId(단일) → couponIds
        // 반복 쿼리파라미터(URLSearchParams.append)로 전환 — pay-result/+page.server.ts가
        // getAll('couponIds')로 그대로 복원한다. (포인트는 서버가 주문 저장값을 쓰므로 URL로 보내지 않는다)
        const successParams = new URLSearchParams()
        for (const id of selectedCouponIds) successParams.append('couponIds', id)
        const successUrl  = `${origin}/contract/${signing.token}/pay-result?${successParams.toString()}`
        const failUrl     = `${origin}/contract/${signing.token}?payStatus=fail`

        await tossWidgets.requestPayment({
          orderId:       tossOrderId,
          orderName:     start.orderName ?? '크레이지샷 장비 대여',
          successUrl,
          failUrl,
          customerName:  customer?.full_name ?? undefined,
          customerEmail: customer?.email     ?? undefined,
        })
        // requestPayment()는 Toss 결제창으로 리다이렉트되므로 이 줄 이후 실행 안 됨
      }
    } catch (err) {
      payError = err instanceof Error ? err.message : '결제 처리 중 오류가 발생했습니다.'
    } finally {
      paying = false
    }
  }
</script>

<svelte:head>
  <title>전자계약서 서명 — 크레이지샷</title>
</svelte:head>

<div class="contract-page">
  <!-- 헤더 -->
  <header class="contract-header">
    <svg class="logo-svg" width="71" height="40" viewBox="0 0 117 66" fill="none" aria-label="CRAZYSHOT" role="img">
      <g filter="url(#filter0_d_825_3724)">
        <path d="M2.86165 31.3874C3.17999 29.6409 3.73159 28.0166 4.5026 26.5235C5.3029 24.9936 6.28756 23.6138 7.45376 22.3919C8.61787 21.1516 9.93791 20.1055 11.4114 19.2651C12.8846 18.421 14.4493 17.8267 16.1069 17.4933C17.6336 17.186 19.2025 17.1527 20.8203 17.3853C21.1158 17.4335 21.2785 17.7199 21.2199 18.0872C21.0849 18.928 20.9536 19.7683 20.8162 20.6205C20.7206 21.2188 20.6282 21.8131 20.5322 22.4077C20.4338 23.0138 19.801 23.4985 19.3282 23.3626C18.468 23.122 17.5878 23.0324 16.6876 23.0938C15.4373 23.1838 14.2653 23.5364 13.1612 24.1601C12.0564 24.7764 11.1137 25.6421 10.325 26.7505C9.53659 27.8291 9.00668 29.1535 8.72505 30.7322C8.44299 32.3073 8.51675 33.578 8.94631 34.5442C9.37788 35.4953 10.0601 36.1651 11.0079 36.5557C11.9526 36.9503 13.0645 37.0507 14.3545 36.8521C15.2831 36.7131 16.2423 36.4181 17.2326 35.971C17.777 35.7232 18.2785 36.0789 18.1764 36.6854C18.0779 37.2915 17.9758 37.898 17.8709 38.5123C17.7351 39.3457 17.5952 40.1759 17.4561 41.0134C17.3938 41.3811 17.1237 41.7204 16.7915 41.84C14.9874 42.454 13.3285 42.7764 11.8008 42.8124C10.1392 42.8488 8.67472 42.5914 7.40415 42.0442C6.13157 41.5121 5.10519 40.7252 4.3234 39.7024C3.5437 38.6978 3.01686 37.4972 2.74413 36.1116C2.4991 34.708 2.53922 33.1307 2.86165 31.3874Z" fill="#CF0000"/>
        <path d="M21.8006 41.847C21.3903 41.8677 21.1254 41.4999 21.2026 41.0338C21.8467 37.0826 22.4891 33.1167 23.136 29.1243C23.7718 25.1331 24.3963 21.1729 25.0082 17.2328C25.078 16.7675 25.4637 16.3333 25.8687 16.265C26.9306 16.0885 27.9921 15.9084 29.0536 15.7283C30.3814 15.503 31.6986 15.2827 33.0044 15.0599C34.6572 14.7829 36.0483 14.9185 37.1827 15.4775C38.3218 16.0136 39.1352 16.9213 39.6226 18.2007C40.1333 19.4552 40.2616 21.0097 40.0027 22.8535C39.7806 24.433 39.3187 25.8649 38.6173 27.153C38.0597 28.1682 37.4055 29.0531 36.6542 29.804C36.3169 30.1398 36.1493 30.6608 36.2857 31.0431C36.8181 32.522 37.3498 34.0269 37.8705 35.5665C38.3397 36.8814 38.8016 38.1972 39.2602 39.5171C39.4612 40.1078 38.987 40.909 38.4143 40.9406C37.7715 40.9765 37.1282 41.0087 36.4853 41.0446C35.5544 41.0983 34.6231 41.1484 33.6919 41.1984C33.4222 41.2142 33.2027 41.0495 33.1151 40.7695C32.7076 39.4735 32.2947 38.1633 31.8732 36.8429C31.471 35.5278 31.0569 34.2401 30.6278 32.9838C30.5391 32.7261 30.3217 32.5798 30.0529 32.6029C29.8175 32.6259 29.5785 32.6494 29.3317 32.67C29.2065 32.6805 29.0817 32.6947 28.9528 32.7056C28.5445 32.7446 28.1531 33.1609 28.0772 33.638C27.8961 34.7926 27.7101 35.9701 27.5254 37.1586C27.3338 38.3516 27.1487 39.5364 26.9652 40.7024C26.8893 41.1795 26.4974 41.5922 26.0834 41.6132C25.385 41.6516 24.6757 41.6914 23.9585 41.7282C23.2418 41.7688 22.521 41.8061 21.8006 41.847ZM32.103 21.1969C31.7555 21.2476 31.3934 21.2999 31.0202 21.3534C30.9068 21.37 30.7935 21.3866 30.6764 21.4037C30.2702 21.461 29.8841 21.8915 29.8123 22.3719C29.7124 23.0302 29.612 23.6849 29.5121 24.3432C29.4121 25.0015 29.3122 25.6598 29.2122 26.3181C29.14 26.7948 29.4097 27.1397 29.8172 27.0934C29.986 27.0742 30.1549 27.055 30.3307 27.0313C30.7418 26.9846 31.1598 26.9334 31.5783 26.8858C32.2349 26.8075 32.8106 26.4744 33.3076 25.875C33.8091 25.2492 34.1182 24.5336 34.2381 23.7243C34.3588 22.8889 34.2319 22.2303 33.8501 21.7494C33.4939 21.2657 32.9117 21.0827 32.103 21.1969Z" fill="#CF0000"/>
        <path d="M40.5608 40.8194C40.0582 40.8468 39.7953 40.2669 40.032 39.6674C41.7043 35.406 43.3645 31.0716 45.0205 26.667C46.7469 22.0313 48.4309 17.4154 50.0688 12.8195C50.2126 12.4165 50.5268 12.1056 50.8551 12.0498C51.9786 11.8589 53.1131 11.6667 54.2655 11.4688C55.4469 11.2639 56.6177 11.064 57.7771 10.8616C58.1127 10.8048 58.376 11.0277 58.4267 11.4087C58.9787 15.8077 59.4836 20.3162 59.9451 24.9337C60.3785 29.402 60.7777 33.8631 61.16 38.3074C61.213 38.9372 60.7541 39.6103 60.2556 39.6409C59.6246 39.6828 58.9932 39.7211 58.3511 39.7644C57.5647 39.8128 56.775 39.8654 55.9848 39.9143C55.6634 39.9322 55.4184 39.6738 55.3802 39.2728C55.3247 38.5876 55.2728 37.9019 55.2209 37.2162C55.1812 36.5069 55.128 35.8102 55.0651 35.1257C55.0307 34.7244 54.7861 34.4696 54.4585 34.4994C53.3752 34.5853 52.2885 34.6753 51.1942 34.7625C50.1186 34.8513 49.0389 34.9368 47.9629 35.0219C47.6386 35.0476 47.3109 35.3377 47.1597 35.7415C46.8958 36.4296 46.6406 37.1279 46.3898 37.8331C46.1402 38.5159 45.8869 39.1991 45.6222 39.8798C45.4706 40.28 45.1421 40.5627 44.817 40.5811C44.0452 40.6279 43.2616 40.6686 42.4601 40.7151C41.8245 40.7501 41.189 40.7852 40.5608 40.8194ZM50.2102 27.4455C49.9906 28.0653 50.2593 28.6297 50.7552 28.5771C51.2035 28.5299 51.6481 28.4831 52.0926 28.4362C52.5556 28.3874 53.0111 28.3393 53.4631 28.2917C53.959 28.239 54.4058 27.5896 54.3525 26.9896C54.2335 25.7464 54.1137 24.4959 53.9824 23.2429C53.921 22.6364 53.8558 22.0303 53.791 21.4279C53.6979 20.5424 52.6616 20.6825 52.3216 21.6172C52.0894 22.2571 51.854 22.901 51.6145 23.5417C51.1392 24.8562 50.6701 26.1588 50.2102 27.4455Z" fill="#CF0000"/>
        <path d="M63.6666 39.4243C63.2529 39.449 62.9924 39.0213 63.0751 38.4727C63.1955 37.6671 63.3191 36.8574 63.4419 36.0403C63.5988 35 63.7525 33.9637 63.9045 32.9463C63.9391 32.7267 64.0222 32.509 64.1433 32.3317C66.0224 29.5303 67.936 26.673 69.8833 23.7523C71.511 21.2918 73.1246 18.8367 74.7275 16.3864C75.2087 15.6476 74.9893 14.7318 74.3568 14.826C73.2859 14.9886 72.2035 15.1488 71.1069 15.3143C69.7546 15.5201 68.4165 15.7205 67.0968 15.9188C66.6727 15.9819 66.3939 15.5897 66.4684 15.0346C66.5786 14.2376 66.6875 13.4295 66.7997 12.6174C66.9123 11.8089 67.0217 11.0045 67.1315 10.2038C67.2031 9.65651 67.6107 9.15286 68.0409 9.07794C70.5419 8.64128 73.0723 8.20128 75.6169 7.75593C78.1799 7.30851 80.7213 6.86725 83.2329 6.42566C83.6631 6.35075 83.9363 6.75845 83.85 7.34084C83.7232 8.18812 83.5936 9.04315 83.4611 9.90594C83.2958 11.003 83.1268 12.1005 82.963 13.1787C82.9265 13.4134 82.8377 13.6466 82.7109 13.8395C80.761 16.8683 78.7923 19.8955 76.8057 22.9284C75.1597 25.4244 73.5417 27.8727 71.9447 30.2776C71.4684 30.9936 71.6751 31.9293 72.2898 31.8744C73.3393 31.7848 74.3994 31.6904 75.4631 31.5955C76.7888 31.4821 78.0993 31.3666 79.3915 31.2532C79.8075 31.2171 80.0697 31.6595 79.9733 32.2505C79.8391 33.0986 79.7026 33.9581 79.5628 34.8218C79.423 35.6854 79.286 36.5413 79.1523 37.393C79.0582 37.9726 78.6499 38.4689 78.2362 38.4936C75.8296 38.6481 73.3931 38.8023 70.9347 38.959C68.4946 39.1136 66.0696 39.2702 63.6666 39.4243Z" fill="#CF0000"/>
        <path d="M88.4148 37.8574C88.0012 37.8821 87.7475 37.4164 87.8468 36.8177C88.1169 35.203 88.3894 33.577 88.6603 31.9363C88.9839 30.007 89.3014 28.0895 89.6161 26.1798C89.645 26.0092 89.645 25.8456 89.6206 25.6959C89.009 22.4079 88.3728 19.1004 87.7061 15.7853C87.1147 12.9374 86.5195 10.1533 85.9252 7.44336C85.7755 6.77996 86.2734 5.89423 86.8492 5.79161C87.4985 5.68065 88.1546 5.56518 88.8144 5.4493C89.7295 5.28954 90.6373 5.1306 91.5377 4.97251C91.8403 4.91953 92.0737 5.10865 92.1439 5.46505C92.4736 7.12305 92.7989 8.80759 93.1304 10.5137C93.3856 11.7452 93.6298 12.9779 93.8605 14.2233C94.0074 15.0246 94.8418 14.9074 95.2582 14.0235C95.9124 12.6478 96.5629 11.2725 97.2232 9.885C98.1343 7.95586 99.0311 6.03205 99.919 4.12785C100.11 3.71573 100.423 3.42365 100.725 3.37068C101.619 3.21709 102.516 3.06308 103.417 2.91232C104.059 2.80219 104.701 2.69574 105.344 2.59296C105.924 2.49726 106.16 3.32568 105.782 4.12707C104.248 7.38002 102.691 10.6579 101.107 13.9612C99.2693 17.7469 97.4672 21.4542 95.6966 25.0798C95.6146 25.2415 95.5596 25.4114 95.531 25.5857C95.1948 27.535 94.8595 29.4917 94.5217 31.4598C94.2321 33.1324 93.9483 34.7895 93.6631 36.4356C93.5573 37.0425 93.1405 37.5621 92.7268 37.5868C92.0216 37.6297 91.3057 37.6776 90.5857 37.7222C89.8621 37.7673 89.1348 37.8128 88.4148 37.8574Z" fill="#CF0000"/>
        <path d="M104.936 0.039884C105.755 -0.0918887 106.614 0.101096 107.307 0.645123C107.946 1.14663 108.262 1.79827 108.409 2.31431C108.698 3.32764 108.521 4.38225 108.122 5.22886L108.122 5.23002C106.585 8.48743 105.026 11.7705 103.439 15.0793L103.436 15.0851L103.434 15.0904C101.61 18.8473 99.8201 22.5285 98.0616 26.1299C97.7317 28.0432 97.4022 29.9635 97.0703 31.8971L97.07 31.9007C96.7857 33.5431 96.492 35.255 96.2111 36.877L96.2107 36.8796C96.0848 37.6017 95.7758 38.294 95.3199 38.8569C94.9083 39.3652 94.0957 40.0944 92.884 40.1678C92.1653 40.2116 91.4979 40.2567 90.7459 40.3034C90.0234 40.3483 89.2951 40.3939 88.575 40.4386L88.5717 40.4386L88.5689 40.4389C87.1799 40.5218 86.1569 39.705 85.6685 38.8103C85.2223 37.9928 85.1771 37.1091 85.2956 36.3945L85.2963 36.3908C85.5666 34.775 85.8386 33.1523 86.1089 31.515L86.1092 31.5117L86.1099 31.5083C86.4229 29.6426 86.7298 27.7871 87.0346 25.9379C86.4391 22.7417 85.8212 19.5292 85.1741 16.3111L84.9335 15.1624C84.9176 15.1881 84.9014 15.2137 84.8849 15.2391L84.8853 15.2394C82.9311 18.2748 80.9586 21.3078 78.969 24.3455L78.9668 24.3486L78.9646 24.3521C77.94 25.9059 76.9252 27.4412 75.9201 28.9598C77.0117 28.8655 78.0931 28.7711 79.1653 28.6771L79.1678 28.6768C80.5008 28.561 81.565 29.287 82.1054 30.2089C82.5892 31.0341 82.6422 31.9344 82.5271 32.654L82.5275 32.6544C82.3932 33.5033 82.2562 34.3666 82.1156 35.2349C81.9763 36.0955 81.84 36.9473 81.7071 37.7939L81.705 37.8073C81.5856 38.5429 81.2703 39.241 80.8047 39.8024C80.3752 40.3202 79.5698 41.0001 78.402 41.074C75.9947 41.2285 73.5561 41.3831 71.0993 41.5397L71.0982 41.5398C68.6595 41.6943 66.2366 41.8508 63.8321 42.005L63.8206 42.0056C63.179 42.0439 62.6004 41.8895 62.1145 41.6134C61.6729 41.9277 61.1118 42.1762 60.4272 42.2209C59.745 42.2663 59.1966 42.2993 58.5248 42.3445L58.5176 42.345L58.51 42.3455C57.6502 42.3985 57.0245 42.4411 56.1444 42.4956L56.1368 42.4957L56.1289 42.4963C53.9516 42.6177 52.9259 40.7801 52.8058 39.5178L52.8041 39.4998L52.8028 39.4818C52.7465 38.7885 52.6941 38.096 52.6423 37.4115L52.6401 37.386L52.639 37.3607C52.6368 37.3207 52.6339 37.2808 52.6316 37.241C52.2308 37.2735 51.8255 37.3061 51.4068 37.3395C50.6903 37.3986 49.9724 37.4565 49.2564 37.5134C49.1119 37.9041 48.9688 38.2994 48.8265 38.6995L48.8227 38.7105L48.8185 38.7211C48.5666 39.41 48.3064 40.1121 48.0323 40.8169L48.0319 40.8166C47.6404 41.8303 46.617 43.064 44.9736 43.162C44.9701 43.1622 44.9663 43.163 44.9628 43.1632C44.1967 43.2096 43.38 43.2523 42.6099 43.2969L42.6063 43.297L42.6023 43.2971C41.9669 43.3321 41.3305 43.3674 40.7014 43.4016C40.3185 43.4225 39.9604 43.3764 39.6315 43.2789C39.313 43.4111 38.9557 43.5004 38.5583 43.5225C38.2326 43.5406 37.9073 43.5582 37.5864 43.5752C37.266 43.5921 36.9498 43.6084 36.6344 43.626C35.6976 43.6801 34.7611 43.7308 33.8307 43.7808C32.2302 43.8687 31.0422 42.7993 30.6482 41.5453L30.0337 39.5944C29.9725 39.4009 29.9104 39.2074 29.8489 39.0134C29.7383 39.7135 29.629 40.4105 29.5198 41.1045L29.5192 41.1089C29.3937 41.8971 29.0203 42.5966 28.5145 43.1221C28.0218 43.6341 27.2393 44.1401 26.2254 44.1949C25.5304 44.2332 24.8144 44.2739 24.0913 44.3111C23.2999 44.3558 22.728 44.3847 21.9475 44.429L21.9388 44.4293L21.9302 44.4299C20.852 44.484 19.8516 43.9973 19.2318 43.1502C18.8348 43.6426 18.3051 44.0435 17.667 44.2732L17.6461 44.281L17.6248 44.2881C15.6291 44.9673 13.7069 45.3541 11.8618 45.3977L11.8575 45.3978C9.90546 45.4405 8.07043 45.1414 6.40664 44.4298C6.39976 44.4269 6.39293 44.4241 6.38606 44.4212C6.38449 44.4205 6.38269 44.4199 6.38111 44.4192L6.38143 44.4188C4.72868 43.7235 3.34376 42.6726 2.28096 41.2876L2.28064 41.288C2.27834 41.285 2.27611 41.2819 2.27381 41.279C2.27218 41.2768 2.27035 41.2748 2.26873 41.2726L2.26905 41.2722C1.22132 39.9171 0.546831 38.3391 0.206692 36.6109L0.201405 36.5836L0.196476 36.5562C-0.112405 34.7866 -0.0459955 32.8943 0.317818 30.9238C0.680416 28.9345 1.31242 27.0654 2.205 25.3369L2.20793 25.3308L2.21126 25.3249C3.06378 23.6952 4.10559 22.2059 5.33467 20.8713L5.58306 20.6063C6.91583 19.1894 8.43222 17.9877 10.1258 17.0212L10.4473 16.8412C12.0627 15.9568 13.781 15.3232 15.5967 14.9579L15.9407 14.8927C17.6641 14.5856 19.4157 14.5706 21.1882 14.8254L21.237 14.8329C21.8665 14.9357 22.4215 15.2244 22.8538 15.6379C23.0037 15.3568 23.1834 15.103 23.3798 14.8821C23.8161 14.3912 24.5092 13.8717 25.4384 13.715L25.4416 13.7146L25.4448 13.7139C26.5016 13.5383 27.5588 13.3589 28.621 13.1786L32.5693 12.5106L32.5733 12.5102L32.5768 12.5094C34.5689 12.1755 36.5321 12.2881 38.2835 13.1375C40.07 13.9783 41.3164 15.4127 42.0224 17.2372C42.7527 19.0389 42.8629 21.0816 42.5635 23.2134C42.3019 25.0739 41.7503 26.8071 40.8886 28.3898L40.8861 28.3937L40.8841 28.3979C40.3541 29.3627 39.7386 30.2493 39.0336 31.0461C39.2835 31.746 39.5329 32.4536 39.7814 33.1691C40.7228 30.7218 41.6621 28.2509 42.5998 25.7567C44.3212 21.1344 46.0001 16.5324 47.6328 11.9512L47.6331 11.9505C47.9797 10.9793 48.8845 9.76208 50.421 9.50045L50.4221 9.50033L53.8277 8.92013C55.0195 8.71344 56.1732 8.51653 57.3325 8.31415L57.3392 8.31266L57.346 8.31153C58.2158 8.1645 59.1447 8.37748 59.8759 8.99422C60.5316 9.54722 60.856 10.2742 60.9702 10.9359L60.9902 11.0672L60.9913 11.0769L60.9928 11.0866C61.5477 15.5088 62.0548 20.0391 62.5183 24.6765L62.5191 24.684C62.6731 26.271 62.8211 27.8569 62.9671 29.4409C64.5321 27.1063 66.1207 24.7336 67.7315 22.3176C68.6823 20.8804 69.6275 19.4444 70.5695 18.0104C69.529 18.1677 68.4982 18.3233 67.4813 18.4761L67.4773 18.4765C66.2813 18.6544 65.1525 18.1419 64.4878 17.2067C63.8962 16.3744 63.8063 15.4269 63.9052 14.6905L63.9061 14.6857L63.9066 14.6805C64.0286 13.7981 64.1124 13.1723 64.2379 12.2635L64.2383 12.2605C64.3497 11.4608 64.4581 10.6671 64.5677 9.86769C64.6694 9.09159 64.9959 8.38839 65.4405 7.83826C65.8632 7.31521 66.5812 6.70796 67.5961 6.53086C70.1 6.0937 72.6267 5.65382 75.1712 5.20851L75.1722 5.20839C77.7384 4.76041 80.2757 4.32006 82.7853 3.87882L82.7892 3.87802C83.4525 3.7625 84.0967 3.86238 84.6547 4.13005C85.0848 3.73029 85.6583 3.37698 86.3955 3.2456L86.4044 3.24423L86.4136 3.24245C87.0557 3.13271 87.7053 3.01831 88.3669 2.90211L88.3698 2.90178C89.284 2.74216 90.1909 2.58351 91.0905 2.42557L91.0915 2.42509C91.9156 2.2808 92.8224 2.46079 93.5577 3.05766C94.2459 3.61634 94.5599 4.35454 94.6802 4.96054C94.8776 5.95305 95.0731 6.95549 95.2691 7.96363C96.0452 6.31478 96.8128 4.67042 97.5753 3.03499C97.9481 2.23408 98.8048 1.08144 100.279 0.82325L100.283 0.822802L100.287 0.821995C101.18 0.668464 102.083 0.513364 102.991 0.361525C103.639 0.250403 104.287 0.142921 104.936 0.039167L104.936 0.039884ZM105.344 2.59296C104.701 2.69574 104.059 2.80219 103.417 2.91232L102.068 3.14057C101.62 3.21711 101.172 3.29388 100.725 3.37068C100.423 3.42365 100.11 3.71573 99.919 4.12785L98.5797 6.99701C98.1306 7.95713 97.6788 8.92044 97.2232 9.885C96.5629 11.2725 95.9124 12.6478 95.2582 14.0235C94.8548 14.8797 94.059 15.0165 93.8762 14.2957L93.8605 14.2233C93.6298 12.9779 93.3856 11.7452 93.1304 10.5137C92.7989 8.80759 92.4736 7.12305 92.1439 5.46505C92.0737 5.10865 91.8403 4.91953 91.5377 4.97251C90.6373 5.1306 89.7295 5.28954 88.8144 5.4493C88.1546 5.56518 87.4985 5.68065 86.8492 5.79161C86.2734 5.89423 85.7755 6.77996 85.9252 7.44336C86.5195 10.1533 87.1147 12.9374 87.7061 15.7853C88.3728 19.1004 89.009 22.4079 89.6206 25.6959C89.645 25.8456 89.645 26.0092 89.6161 26.1798C89.3014 28.0895 88.9839 30.007 88.6603 31.9363C88.3894 33.577 88.1169 35.203 87.8468 36.8177C87.7475 37.4164 88.0012 37.8821 88.4148 37.8574C89.1348 37.8128 89.8621 37.7673 90.5857 37.7222C91.3057 37.6776 92.0216 37.6297 92.7268 37.5868C93.1146 37.5636 93.5052 37.1055 93.6397 36.5483L93.6631 36.4356L94.5217 31.4598C94.8595 29.4917 95.1948 27.535 95.531 25.5857C95.5524 25.4549 95.5889 25.3267 95.6403 25.2024L95.6966 25.0798C96.5819 23.2669 97.4752 21.4337 98.3768 19.5804L101.107 13.9612C102.691 10.6579 104.248 7.38002 105.782 4.12707C106.16 3.32568 105.924 2.49726 105.344 2.59296ZM75.6169 7.75593C73.0723 8.20128 70.5419 8.64128 68.0409 9.07794L67.9607 9.09684C67.5611 9.21582 67.1987 9.69065 67.1315 10.2038C67.0217 11.0045 66.9123 11.8089 66.7997 12.6174L66.4684 15.0346L66.4584 15.1367C66.4311 15.6035 66.6645 15.9315 67.0189 15.9252L67.0968 15.9188C68.4165 15.7205 69.7546 15.5201 71.1069 15.3143C72.2035 15.1488 73.2859 14.9886 74.3568 14.826C74.9893 14.7318 75.2087 15.6476 74.7275 16.3864L72.3146 20.0655C71.5074 21.2931 70.6972 22.522 69.8833 23.7523L66.9878 28.0868C66.0311 29.5163 65.0828 30.931 64.1433 32.3317L64.0997 32.4C64.0022 32.5634 63.9348 32.7542 63.9045 32.9463L63.4419 36.0403C63.3191 36.8574 63.1955 37.6671 63.0751 38.4727C62.9924 39.0213 63.2529 39.449 63.6666 39.4243C66.0696 39.2702 68.4946 39.1136 70.9347 38.959C73.3931 38.8023 75.8296 38.6481 78.2362 38.4936C78.6499 38.4689 79.0582 37.9726 79.1523 37.393C79.2191 36.9671 79.2867 36.5401 79.3551 36.1117L79.5628 34.8218C79.7026 33.9581 79.8391 33.0986 79.9733 32.2505C80.0697 31.6595 79.8075 31.2171 79.3915 31.2532C78.0993 31.3666 76.7888 31.4821 75.4631 31.5955C74.3994 31.6904 73.3393 31.7848 72.2898 31.8744C71.6751 31.9293 71.4684 30.9936 71.9447 30.2776C72.7432 29.0751 73.5471 27.8618 74.357 26.6371L76.8057 22.9284C78.7923 19.8955 80.761 16.8683 82.7109 13.8395C82.8218 13.6707 82.9037 13.471 82.9469 13.2666L82.963 13.1787C83.1268 12.1005 83.2958 11.003 83.4611 9.90594C83.5936 9.04315 83.7232 8.18812 83.85 7.34084C83.9363 6.75845 83.6631 6.35075 83.2329 6.42566C80.7213 6.86725 78.1799 7.30851 75.6169 7.75593ZM57.7771 10.8616C56.6177 11.064 55.4469 11.2639 54.2655 11.4688L50.8551 12.0498C50.5268 12.1056 50.2126 12.4165 50.0688 12.8195C48.4309 17.4154 46.7469 22.0313 45.0205 26.667L44.3993 28.3154C42.9493 32.154 41.4952 35.9386 40.032 39.6674C39.7953 40.2669 40.0582 40.8468 40.5608 40.8194C41.189 40.7852 41.8245 40.7501 42.4601 40.7151C43.2616 40.6686 44.0452 40.6279 44.817 40.5811C45.1421 40.5627 45.4706 40.28 45.6222 39.8798C45.8869 39.1991 46.1402 38.5159 46.3898 37.8331C46.5779 37.3043 46.7684 36.7792 46.9632 36.2595L47.1597 35.7415C47.3109 35.3377 47.6386 35.0476 47.9629 35.0219C49.0389 34.9368 50.1186 34.8513 51.1942 34.7625C52.2885 34.6753 53.3752 34.5853 54.4585 34.4994L54.5191 34.4971C54.8159 34.5021 55.0328 34.7496 55.0651 35.1257C55.128 35.8102 55.1812 36.5069 55.2209 37.2162C55.128 35.8102 55.1812 36.5069 55.2209 37.2162L55.3802 39.2728L55.3897 39.3465C55.4493 39.705 55.6836 39.931 55.9848 39.9143C56.775 39.8654 57.5647 39.8128 58.3511 39.7644C58.9932 39.7211 59.6246 39.6828 60.2556 39.6409C60.7541 39.6103 61.213 38.9372 61.16 38.3074C60.8255 34.4186 60.4781 30.5169 60.1061 26.6089L59.9451 24.9337C59.5413 20.8934 59.1042 16.9364 58.6314 13.0633L58.4267 11.4087C58.376 11.0277 58.1127 10.8048 57.7771 10.8616ZM37.1827 15.4775C36.0483 14.9185 34.6572 14.7829 33.0044 15.0599C31.6986 15.2827 30.3814 15.503 29.0536 15.7283C27.9921 15.9084 26.9306 16.0885 25.8687 16.265C25.4637 16.3333 25.078 16.7675 25.0082 17.2328L24.5471 20.1919C24.0835 23.155 23.6128 26.1309 23.136 29.1243C22.4891 33.1167 21.8467 37.0826 21.2026 41.0338C21.1254 41.4999 21.3903 41.8677 21.8006 41.847C22.521 41.8061 23.2418 41.7688 23.9585 41.7282C24.6757 41.6914 25.385 41.6516 26.0834 41.6132C26.4974 41.5922 26.8893 41.1795 26.9652 40.7024C27.1487 39.5364 27.3338 38.3516 27.5254 37.1586C27.7101 35.9701 27.8961 34.7926 28.0772 33.638C28.1531 33.1609 28.5445 32.7446 28.9528 32.7056C29.0817 32.6947 29.2065 32.6805 29.3317 32.67C29.5785 32.6494 29.8175 32.6259 30.0529 32.6029C30.3217 32.5798 30.5391 32.7261 30.6278 32.9838C31.0569 34.2401 31.471 35.5278 31.8732 36.8429L32.4995 38.8153C32.7064 39.4699 32.9114 40.1215 33.1151 40.7695C33.2027 41.0495 33.4222 41.2142 33.6919 41.1984C34.6231 41.1484 35.5544 41.0983 36.4853 41.0446C37.1282 41.0087 37.7715 40.9765 38.4143 40.9406C38.987 40.909 39.4612 40.1078 39.2602 39.5171C38.8016 38.1972 38.3397 36.8814 37.8705 35.5665C37.3498 34.0269 36.8181 32.522 36.2857 31.0431C36.1578 30.6847 36.2972 30.2045 36.5931 29.8692L36.6542 29.804C37.3585 29.1 37.9777 28.2783 38.5117 27.3418L38.6173 27.153C39.2749 25.9454 39.7218 24.6113 39.9581 23.1478L40.0027 22.8535C40.2616 21.0097 40.1333 19.4552 39.6226 18.2007C39.1352 16.9213 38.3218 16.0136 37.1827 15.4775ZM15.7971 17.5589C14.2541 17.902 12.7924 18.4738 11.4114 19.2651L11.1371 19.4251C9.77363 20.2371 8.54515 21.2291 7.45376 22.3919L7.23737 22.6227C6.16528 23.7868 5.25291 25.0892 4.5026 26.5235C3.73159 28.0166 3.17999 29.6409 2.86165 31.3874C2.53922 33.1307 2.4991 34.708 2.74413 36.1116C3.01686 37.4972 3.5437 38.6978 4.3234 39.7024C5.10519 40.7252 6.13157 41.5121 7.40415 42.0442C8.67472 42.5914 10.1392 42.8488 11.8008 42.8124C13.233 42.7786 14.7804 42.4931 16.4548 41.9517L16.7915 41.84C17.1237 41.7204 17.3938 41.3811 17.4561 41.0134C17.5952 40.1759 17.7351 39.3457 17.8709 38.5123C17.9758 37.898 18.0779 37.2915 18.1764 36.6854C18.2785 36.0789 17.777 35.7232 17.2326 35.971L17.0473 36.0529C16.1226 36.4543 15.225 36.7217 14.3545 36.8521C13.0645 37.0507 11.9526 36.9503 11.0079 36.5557C10.0601 36.1651 9.37788 35.4953 8.94631 34.5442C8.54365 33.6384 8.45375 32.4649 8.67647 31.024L8.72505 30.7322C8.98909 29.2521 9.47144 27.9956 10.1803 26.9556L10.325 26.7505C11.0643 25.7114 11.9391 24.8855 12.9559 24.2785L13.1612 24.1601C14.2653 23.5364 15.4373 23.1838 16.6876 23.0938C17.5878 23.0324 18.468 23.122 19.3282 23.3626C19.801 23.4985 20.4338 23.0138 20.5322 22.4077C20.6282 21.8131 20.7206 21.2188 20.8162 20.6205C20.9536 19.7683 21.0849 18.928 21.2199 18.0872C21.2785 17.7199 21.1158 17.4335 20.8203 17.3853C19.2025 17.1527 17.6336 17.186 16.1069 17.4933L15.7971 17.5589ZM16.8656 25.6737C16.001 25.737 15.2023 25.9771 14.4332 26.4116L14.4271 26.4152L14.4213 26.4184C13.6824 26.8306 13.0194 27.4241 12.4319 28.2498L12.4225 28.2632L12.4128 28.2766C11.9008 28.9772 11.4977 29.9142 11.2707 31.1863L11.2706 31.1881C11.0394 32.4793 11.1683 33.1645 11.3033 33.4796C11.4721 33.8496 11.6751 34.0335 11.993 34.1644L11.9987 34.167L12.0048 34.1693C12.4087 34.338 13.019 34.4413 13.9611 34.2962L13.9717 34.2943C14.6286 34.196 15.3585 33.9797 16.1681 33.6141C17.1451 33.172 18.4285 33.1468 19.4857 33.9295C19.5636 33.9872 19.6374 34.0478 19.7077 34.1101C19.9989 32.3153 20.2907 30.5159 20.5832 28.7108C20.7501 27.663 20.9146 26.6171 21.08 25.5735C20.4497 25.9005 19.5919 26.123 18.6317 25.8528C18.0587 25.6925 17.4743 25.6324 16.8656 25.6737ZM52.3216 21.6172C52.6616 20.6825 53.6979 20.5424 53.791 21.4279L53.9824 23.2429C54.1137 24.4959 54.2335 25.7464 54.3525 26.9896C54.4058 27.5896 53.959 28.239 53.4631 28.2917L52.0926 28.4362C51.6481 28.4831 51.2035 28.5299 50.7552 28.5771C50.2593 28.6297 49.9906 28.0653 50.2102 27.4455C50.6701 26.1588 51.1392 24.8562 51.6145 23.5417C51.854 22.901 52.0894 22.2571 52.3216 21.6172ZM32.103 21.1969C32.9117 21.0827 33.4939 21.2657 33.8501 21.7494C34.2319 22.2303 34.3588 22.8889 34.2381 23.7243C34.1182 24.5336 33.8091 25.2492 33.3076 25.875C32.8106 26.4744 32.2349 26.8075 31.5783 26.8858C31.1598 26.9334 30.7418 26.9846 30.3307 27.0313C30.1549 27.055 29.986 27.0742 29.8172 27.0934L29.7424 27.0977C29.3773 27.0962 29.1445 26.765 29.2122 26.3181L29.8123 22.3719C29.8841 21.8915 30.2702 21.461 30.6764 21.4037C30.7935 21.3866 30.9068 21.37 31.0202 21.3534C31.3934 21.2999 31.7555 21.2476 32.103 21.1969Z" fill="white"/>
        <path d="M48.4186 55.0884C48.3977 56.1655 48.1123 57.0403 47.5468 57.6949C47.0027 58.33 46.2684 58.7704 45.3398 59.0053C44.4258 59.2357 43.4074 59.286 42.2631 59.172C41.2937 59.0796 40.3049 58.8881 39.2897 58.6055C38.9862 58.5195 38.7662 58.2374 38.7562 57.9383C38.7455 57.5431 38.7387 57.1514 38.7315 56.7523C38.7237 56.5012 38.7159 56.2501 38.7121 56.0062C38.6984 55.5445 39.1799 55.2377 39.6597 55.3785C40.3912 55.6039 41.0639 55.758 41.6929 55.8438C42.5974 55.9725 43.3146 55.9656 43.8408 55.8268C44.3846 55.6688 44.645 55.3795 44.6447 54.969C44.6426 54.6807 44.495 54.447 44.2016 54.2571C43.9041 54.0599 43.5113 53.8819 43.0307 53.7226C42.5614 53.5703 42.065 53.3896 41.5383 53.1956C41.011 52.9867 40.5079 52.7398 40.0171 52.4405C39.5409 52.1369 39.1422 51.7483 38.8322 51.278C38.5289 50.7927 38.372 50.1933 38.3502 49.4732C38.3242 48.5831 38.5744 47.8283 39.0815 47.1912C39.5996 46.5535 40.3049 46.0442 41.1943 45.6817C42.1199 45.2991 43.1491 45.0819 44.3 45.0181C45.2884 44.958 46.3161 45.0293 47.3493 45.2224C47.6739 45.2852 47.8826 45.5604 47.8714 45.8827C47.8545 46.3198 47.8373 46.7533 47.8235 47.1792C47.8164 47.4273 47.8131 47.679 47.8095 47.9232C47.8 48.4414 47.2507 48.8031 46.7482 48.6523C46.1337 48.477 45.5482 48.3707 44.9918 48.3333C44.1489 48.2609 43.4748 48.3177 42.9659 48.5111C42.4598 48.6859 42.2098 48.9599 42.2123 49.337C42.2135 49.6069 42.3604 49.8258 42.6641 49.9968C42.9716 50.1714 43.3523 50.3277 43.8323 50.4722C44.3156 50.6091 44.8298 50.7741 45.357 50.9793C45.8833 51.166 46.3799 51.4317 46.8499 51.7615C47.3309 52.0909 47.7167 52.5207 48.0038 53.0549C48.2906 53.5854 48.4288 54.2595 48.4186 55.0884Z" fill="#FEFEFF"/>
        <path d="M53.8549 59.1258C53.8334 59.5446 53.5188 59.8623 53.1332 59.8393C52.7733 59.8151 52.4095 59.7837 52.0386 59.76C51.6675 59.7326 51.2964 59.7052 50.9253 59.6778C50.5467 59.647 50.2458 59.2947 50.2494 58.8877C50.2924 56.6779 50.3461 54.4565 50.3993 52.2277C50.4744 49.9906 50.5577 47.7715 50.6597 45.5553C50.6743 45.1478 51.0241 44.7916 51.441 44.7688C51.836 44.7544 52.2378 44.7249 52.6439 44.71C53.0348 44.6847 53.426 44.6668 53.8131 44.6417C54.2338 44.6224 54.5367 44.9377 54.5045 45.3645C54.4574 46.0323 54.4142 46.7037 54.3709 47.375C54.3348 48.0387 54.2987 48.706 54.2585 49.3624C54.237 49.7813 54.5445 50.1149 54.94 50.1116C55.4611 50.1025 55.9786 50.0973 56.5035 50.0918C57.021 50.0866 57.5383 50.0777 58.0372 50.0696C58.4365 50.0661 58.7826 49.71 58.8108 49.2761C58.8681 48.5893 58.9221 47.91 58.9827 47.2157C59.0432 46.5176 59.1114 45.8266 59.1756 45.1284C59.2186 44.6938 59.5864 44.3256 59.9958 44.3032C60.3869 44.2816 60.7816 44.2598 61.1724 44.2345C61.5671 44.2127 61.9508 44.1915 62.3344 44.1702C62.7365 44.1481 63.0148 44.4904 62.9647 44.9328C62.6951 47.3638 62.4525 49.8194 62.248 52.2992C62.0767 54.7774 61.9151 57.2257 61.7748 59.6544C61.7508 60.0993 61.4188 60.44 61.0405 60.4166C60.6805 60.3887 60.3242 60.3606 59.9568 60.3331C59.5968 60.3052 59.2259 60.2815 58.8548 60.2541C58.48 60.2269 58.189 59.8482 58.2062 59.4147C58.2509 58.6138 58.2878 57.8059 58.325 57.0017C58.3727 56.1859 58.4135 55.3815 58.4587 54.5917C58.4834 54.1616 58.1933 53.8014 57.8009 53.7935C57.3087 53.7864 56.8016 53.7763 56.2945 53.7663C55.7763 53.7567 55.2729 53.7465 54.7584 53.7368C54.366 53.7288 54.0334 54.0584 54.0193 54.477C53.9874 55.2329 53.9601 56.0107 53.9258 56.7963C53.9059 57.5739 53.871 58.3447 53.8549 59.1258Z" fill="#FEFEFF"/>
        <path d="M70.4382 61.5581C69.4543 61.4737 68.5718 61.1813 67.7683 60.6744C66.9607 60.1604 66.2866 59.4922 65.7267 58.6525C65.1712 57.8273 64.7618 56.8808 64.494 55.7984C64.2298 54.7121 64.1465 53.5399 64.2481 52.2853C64.3535 51.0341 64.633 49.8675 65.0835 48.804C65.5373 47.7292 66.1194 46.7928 66.8296 45.9873C67.5463 45.1631 68.3593 44.5046 69.2504 44.0163C70.1444 43.5094 71.0819 43.2261 72.0697 43.155C73.0507 43.0953 73.9234 43.255 74.6932 43.671C75.4811 44.0787 76.134 44.6886 76.6525 45.5117C77.1929 46.3302 77.5785 47.3221 77.8059 48.4915C78.0408 49.6641 78.0931 50.9672 77.9689 52.3745C77.8523 53.7852 77.5717 55.0887 77.1343 56.2774C76.7069 57.4434 76.1493 58.4305 75.4733 59.2566C74.8044 60.0749 74.0373 60.687 73.1722 61.0964C72.3245 61.4828 71.4142 61.6318 70.4382 61.5581ZM70.7351 57.3803C71.3948 57.413 71.9782 57.2309 72.4778 56.8345C72.9876 56.4192 73.4005 55.8234 73.7166 55.0544C74.0512 54.2847 74.2612 53.3801 74.351 52.3516C74.4369 51.3195 74.3847 50.4233 74.1874 49.6668C73.9976 48.9136 73.6936 48.3321 73.2568 47.9194C72.8272 47.5027 72.2819 47.3058 71.621 47.3286C70.9638 47.3513 70.3787 47.5778 69.8471 48.0016C69.3265 48.4248 68.8948 49.0104 68.5479 49.7548C68.219 50.4873 68.0135 51.3289 67.9287 52.3054C67.8403 53.2821 67.902 54.1446 68.1027 54.8936C68.3145 55.642 68.6416 56.2446 69.0835 56.6867C69.5433 57.1168 70.0902 57.3506 70.7351 57.3803Z" fill="#FEFEFF"/>
        <path d="M81.8184 62.0615C81.4435 62.0306 81.1827 61.5839 81.2182 61.0683C81.3851 58.9785 81.5579 56.8552 81.7333 54.7096C81.915 52.5378 82.0937 50.3847 82.2741 48.2647C82.32 47.7338 82.0495 47.3172 81.6766 47.3305C81.381 47.3367 81.0933 47.3535 80.8012 47.3558C80.506 47.3693 80.2178 47.3751 79.9226 47.3886C79.5533 47.4018 79.2868 46.9925 79.3299 46.4801C79.3702 46.0678 79.4068 45.6556 79.4396 45.2399C79.4862 44.8051 79.5227 44.3892 79.563 43.9768C79.6135 43.4642 79.9527 43.0381 80.3288 43.0135C81.6966 42.9213 83.0829 42.8283 84.4877 42.7381C85.8926 42.6478 87.2756 42.5623 88.6477 42.4847C89.0203 42.464 89.2954 42.8989 89.2538 43.4444C89.2192 43.9009 89.181 44.3575 89.1506 44.8249C89.1123 45.2815 89.0809 45.7267 89.0462 46.1795C89.0049 46.7324 88.663 47.1808 88.2898 47.1868C88.0051 47.1887 87.7277 47.1866 87.4358 47.1926C87.1363 47.1952 86.852 47.2045 86.5598 47.2031C86.1828 47.2093 85.8446 47.6575 85.8029 48.1993C85.6254 50.382 85.4457 52.5944 85.2632 54.8291C85.0826 57.023 84.9011 59.1985 84.7255 61.3404C84.6757 61.8678 84.3428 62.2714 83.9679 62.2404C83.6154 62.2159 83.2625 62.1803 82.9025 62.1524C82.546 62.1206 82.1823 62.0929 81.8184 62.0615Z" fill="#FEFEFF"/>
      </g>
      <defs>
        <filter id="filter0_d_825_3724" x="0" y="0" width="116.552" height="65.2422" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB">
          <feFlood flood-opacity="0" result="BackgroundImageFix"/>
          <feColorMatrix in="SourceAlpha" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0" result="hardAlpha"/>
          <feOffset dx="8" dy="3"/>
          <feComposite in2="hardAlpha" operator="out"/>
          <feColorMatrix type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.5 0"/>
          <feBlend mode="normal" in2="BackgroundImageFix" result="effect1_dropShadow_825_3724"/>
          <feBlend mode="normal" in="SourceGraphic" in2="effect1_dropShadow_825_3724" result="shape"/>
        </filter>
      </defs>
    </svg>
  </header>

  <main class="contract-main">
    <!-- 계약 요약 -->
    <div class="summary-card">
      <h1 class="summary-title">크레이지샷 상품대여 전자계약서</h1>
      {#if reservation?.reservation_code}
        <div class="summary-item">
          <span class="summary-label">예약코드</span>
          <span class="summary-value">{reservation.reservation_code}</span>
        </div>
      {/if}
      {#if product}
        <div class="summary-item">
          <span class="summary-label">대여 상품</span>
          <span class="summary-value">{product.name}</span>
        </div>
      {/if}
      {#if reservation}
        <div class="summary-item">
          <span class="summary-label">대여 기간</span>
          <span class="summary-value">
            {formatDate(reservation.start_date)} ~ {formatDate(reservation.end_date)}
          </span>
        </div>
      {/if}
      {#if customer?.full_name}
        <div class="summary-item">
          <span class="summary-label">예약자</span>
          <span class="summary-value">{customer.full_name}</span>
        </div>
      {/if}
      {#if customer?.phone}
        <div class="summary-item">
          <span class="summary-label">전화번호</span>
          <span class="summary-value">{customer.phone}</span>
        </div>
      {/if}
      {#if customer?.email}
        <div class="summary-item">
          <span class="summary-label">이메일</span>
          <span class="summary-value">{customer.email}</span>
        </div>
      {/if}
    </div>

    <!-- 계약서 본문 — canvas / spreadsheet / flow 모드 분기 -->
    {#if isCanvasMode && canvasDoc}
      <!-- canvas 모드: 배경 이미지 + 좌표 기반 필드 오버레이 -->
      <div class="doc-section canvas-doc-section">
        {#if contract?.title}
          <h2 class="doc-title">{contract.title}</h2>
        {/if}
        <p class="canvas-hint">계약서를 확인하고 서명란에 서명해 주세요.</p>

        {#each canvasDoc.pages as page (page.id)}
          <!-- 페이지 컨테이너: aspect-ratio 박스 + position:relative 기반 -->
          <div
            class="canvas-page"
            style="padding-bottom: {(page.height / page.width) * 100}%"
          >
            <!-- 배경 이미지 -->
            <img
              src={page.imageUrl}
              alt="계약서 {canvasDoc.pages.indexOf(page) + 1}페이지"
              class="canvas-bg"
              loading="lazy"
            />

            <!-- 필드 오버레이 -->
            {#each canvasDoc.fields.filter((f) => f.pageId === page.id) as field (field.id)}
              <div
                class="canvas-field canvas-field-{field.type}"
                style="
                  left:   {(field.x / page.width) * 100}%;
                  top:    {(field.y / page.height) * 100}%;
                  width:  {(field.width / page.width) * 100}%;
                  height: {(field.height / page.height) * 100}%;
                "
              >
                {#if field.type === 'signature'}
                  <!-- 서명 필드: SignatureCanvas 인라인 배치 -->
                  <div class="canvas-sig-wrap">
                    <SignatureCanvas
                      width={field.width}
                      height={field.height}
                      onchange={handleSigChange}
                    />
                  </div>
                {:else if field.type === 'text'}
                  <!-- 텍스트 필드: 변수 치환 값 표시 -->
                  <span class="canvas-text-value">
                    {field.boundVariable ? (substitutionMap[field.boundVariable] ?? '') : ''}
                  </span>
                {:else if field.type === 'label'}
                  <!-- 라벨 필드: 고정 텍스트 -->
                  <span class="canvas-label-value">{field.label}</span>
                {:else if field.type === 'issuer-image'}
                  <!-- 발행자 서명·직인 이미지 — 읽기 전용, 시각적 배치만 -->
                  {#if field.imageUrl}
                    <img
                      src={field.imageUrl}
                      alt={field.label || '발행자 서명·직인 이미지'}
                      class="canvas-issuer-img"
                      draggable="false"
                    />
                  {/if}
                {/if}
              </div>
            {/each}
          </div>
        {/each}
      </div>
    {:else if isSpreadsheetMode && spreadsheetDoc}
      <!-- spreadsheet 모드: 시트를 HTML 표로 렌더링 (읽기 전용, SSR 안전) -->
      <div class="doc-section">
        {#if contract?.title}
          <h2 class="doc-title">{contract.title}</h2>
        {/if}
        <div class="spreadsheet-doc-content">
          {@html renderSpreadsheetToHtml(spreadsheetDoc)}
        </div>
      </div>
    {:else if isHtmlMode && htmlDoc}
      <!-- html 모드: 고정 템플릿 HTML — 변수 치환은 발행(applyContractTemplate) 시점에 완료됨 -->
      <div class="doc-section html-contract-doc">
        {@html htmlDoc}
      </div>
    {:else if contentBlocks.length > 0}
      <!-- flow 모드: TipTap contentBlocks 렌더링 -->
      <div class="doc-section">
        {#if contract?.title}
          <h2 class="doc-title">{contract.title}</h2>
        {/if}
        <div class="doc-content">
          {#each contentBlocks as block (block)}
            {#if isTiptapDocBlock(block)}
              <!-- tiptap-doc: generateHTML는 DOM(document) 의존 → browser 가드 필수 -->
              <!-- SSR(Vercel Node.js)에서 호출 시 "window is not defined" 크래시 발생 -->
              <div class="doc-block doc-block-tiptap">
                {#if browser}
                  {@html renderTiptapDocToHtml(block.doc)}
                {:else}
                  <div class="doc-loading">계약서 내용을 불러오는 중...</div>
                {/if}
              </div>
            {:else if block.type === 'text'}
              <div class="doc-block">{@html block.html}</div>
            {:else if block.type === 'html'}
              <div class="doc-block">{@html block.content}</div>
            {:else if block.type === 'divider'}
              <hr class="doc-divider" />
            {/if}
          {/each}
        </div>
      </div>
    {:else}
      <div class="pdf-placeholder">
        <p>계약서 내용을 준비 중입니다. 잠시 후 다시 시도해 주세요.</p>
      </div>
    {/if}

    <!-- 특약 조항 -->
    {#if specifications.length > 0}
      <div class="doc-section">
        <h2 class="doc-title">특약 조항</h2>
        <div class="spec-content">
          {#each specifications as spec (spec.key)}
            <div class="spec-row">
              <span class="spec-key">{spec.key}</span>
              <span class="spec-value">{spec.value}</span>
            </div>
          {/each}
        </div>
      </div>
    {/if}

    <!-- P8B-5: 발행자(갑) 서명·직인 렌더링 (flow 모드: 문서 최하단) -->
    {#if issuerSignatures.length > 0}
      <div class="doc-section issuer-sig-section">
        <h2 class="doc-title">발행자 서명</h2>
        <div class="issuer-sig-grid">
          {#each issuerSignatures as isig (isig.id)}
            <div class="issuer-sig-item">
              <span class="issuer-sig-label">
                {isig.signature_type === 'company_seal' ? '법인직인' : '발행자 서명'}
              </span>
              {#if isig.signature_image_url}
                <img
                  src={isig.signature_image_url}
                  alt={isig.signature_type === 'company_seal' ? '법인직인' : '발행자 서명'}
                  class="issuer-sig-img"
                />
              {:else}
                <div class="issuer-sig-placeholder">서명 이미지 없음</div>
              {/if}
            </div>
          {/each}
        </div>
      </div>
    {/if}

    <!-- 서명 폼 -->
    {#if !done}
      <div class="sign-section">
        <!-- 필수 동의 3종 (§17 체크아이콘 버튼 · §27 아코디언 화살표) -->
        <div class="consent-list">
          <button type="button" class="consent-btn" role="checkbox" aria-checked={agreeContract}
                  onclick={() => (agreeContract = !agreeContract)}>
            <span class="checkbox-btn checkbox-btn-terms" class:checked={agreeContract}>
              <svg width="18" height="12" viewBox="0 0 18 12" fill="none" aria-hidden="true">
                <path d="M14.788 0.40847C15.5937 -0.206503 16.7506 -0.123176 17.4589 0.632103C18.2144 1.4379 18.1729 2.70376 17.3671 3.45925L17.3622 3.46413C17.3585 3.46759 17.3528 3.47297 17.3456 3.47976C17.3311 3.49333 17.3101 3.51407 17.2821 3.54031C17.2261 3.59279 17.1437 3.66974 17.039 3.76784C16.8294 3.96413 16.5289 4.24474 16.1669 4.58327C15.4428 5.26035 14.4707 6.169 13.4774 7.09304C12.4848 8.01654 11.4689 8.95836 10.6591 9.70144C9.90326 10.3949 9.21125 11.0229 8.954 11.219C8.38484 11.6526 7.64783 12.0001 6.7831 12.0003C5.89707 12.0003 5.14509 11.6357 4.57217 11.138C4.258 10.865 3.25694 9.9462 2.37197 9.13015C1.92122 8.71451 1.48885 8.31388 1.16885 8.01785C1.0088 7.86979 0.875998 7.74749 0.78408 7.66238C0.738281 7.61997 0.702073 7.58638 0.677634 7.56374C0.665704 7.55269 0.656551 7.54415 0.650291 7.53835C0.647126 7.53542 0.644094 7.53301 0.642478 7.53152L0.641502 7.52956H0.640525C-0.169647 6.77877 -0.217693 5.51259 0.533103 4.70242C1.28393 3.89251 2.55017 3.84526 3.36025 4.59597L3.36123 4.59792C3.3628 4.59938 3.36592 4.60089 3.36904 4.60378C3.37524 4.60953 3.38439 4.61807 3.39638 4.62917C3.42067 4.65167 3.45618 4.68551 3.50185 4.72781C3.59333 4.81251 3.72524 4.93384 3.88467 5.08132C4.2037 5.37646 4.63512 5.77493 5.08388 6.18874C5.73477 6.78894 6.40077 7.39812 6.82217 7.78054C6.86093 7.74604 6.90358 7.70918 6.94814 7.66921C7.21008 7.43424 7.55408 7.12113 7.954 6.75417C8.7536 6.02049 9.76226 5.0859 10.7528 4.16433C11.7428 3.24336 12.7128 2.33711 13.4354 1.6614C13.7965 1.32374 14.0957 1.04357 14.3046 0.847923C14.409 0.750147 14.491 0.67359 14.5468 0.621361C14.5745 0.595342 14.5959 0.575239 14.6103 0.56179C14.6174 0.555065 14.6232 0.549566 14.6269 0.546165L14.6317 0.541282L14.788 0.40847Z" fill="currentColor" />
              </svg>
            </span>
            <span class="consent-text"><em>[필수]</em> 위 계약서 내용을 모두 확인하였으며, 본 전자계약에 동의합니다.</span>
          </button>

          <button type="button" class="consent-btn" role="checkbox" aria-checked={agreePrivacy}
                  onclick={() => (agreePrivacy = !agreePrivacy)}>
            <span class="checkbox-btn checkbox-btn-terms" class:checked={agreePrivacy}>
              <svg width="18" height="12" viewBox="0 0 18 12" fill="none" aria-hidden="true">
                <path d="M14.788 0.40847C15.5937 -0.206503 16.7506 -0.123176 17.4589 0.632103C18.2144 1.4379 18.1729 2.70376 17.3671 3.45925L17.3622 3.46413C17.3585 3.46759 17.3528 3.47297 17.3456 3.47976C17.3311 3.49333 17.3101 3.51407 17.2821 3.54031C17.2261 3.59279 17.1437 3.66974 17.039 3.76784C16.8294 3.96413 16.5289 4.24474 16.1669 4.58327C15.4428 5.26035 14.4707 6.169 13.4774 7.09304C12.4848 8.01654 11.4689 8.95836 10.6591 9.70144C9.90326 10.3949 9.21125 11.0229 8.954 11.219C8.38484 11.6526 7.64783 12.0001 6.7831 12.0003C5.89707 12.0003 5.14509 11.6357 4.57217 11.138C4.258 10.865 3.25694 9.9462 2.37197 9.13015C1.92122 8.71451 1.48885 8.31388 1.16885 8.01785C1.0088 7.86979 0.875998 7.74749 0.78408 7.66238C0.738281 7.61997 0.702073 7.58638 0.677634 7.56374C0.665704 7.55269 0.656551 7.54415 0.650291 7.53835C0.647126 7.53542 0.644094 7.53301 0.642478 7.53152L0.641502 7.52956H0.640525C-0.169647 6.77877 -0.217693 5.51259 0.533103 4.70242C1.28393 3.89251 2.55017 3.84526 3.36025 4.59597L3.36123 4.59792C3.3628 4.59938 3.36592 4.60089 3.36904 4.60378C3.37524 4.60953 3.38439 4.61807 3.39638 4.62917C3.42067 4.65167 3.45618 4.68551 3.50185 4.72781C3.59333 4.81251 3.72524 4.93384 3.88467 5.08132C4.2037 5.37646 4.63512 5.77493 5.08388 6.18874C5.73477 6.78894 6.40077 7.39812 6.82217 7.78054C6.86093 7.74604 6.90358 7.70918 6.94814 7.66921C7.21008 7.43424 7.55408 7.12113 7.954 6.75417C8.7536 6.02049 9.76226 5.0859 10.7528 4.16433C11.7428 3.24336 12.7128 2.33711 13.4354 1.6614C13.7965 1.32374 14.0957 1.04357 14.3046 0.847923C14.409 0.750147 14.491 0.67359 14.5468 0.621361C14.5745 0.595342 14.5959 0.575239 14.6103 0.56179C14.6174 0.555065 14.6232 0.549566 14.6269 0.546165L14.6317 0.541282L14.788 0.40847Z" fill="currentColor" />
              </svg>
            </span>
            <span class="consent-text"><em>[필수]</em> 개인정보 수집·이용 및 고유식별정보 처리에 동의합니다. (계약서 하단 '개인정보동의' 내용)</span>
          </button>

          <button type="button" class="consent-btn" role="checkbox" aria-checked={agreeTerms}
                  onclick={() => (agreeTerms = !agreeTerms)}>
            <span class="checkbox-btn checkbox-btn-terms" class:checked={agreeTerms}>
              <svg width="18" height="12" viewBox="0 0 18 12" fill="none" aria-hidden="true">
                <path d="M14.788 0.40847C15.5937 -0.206503 16.7506 -0.123176 17.4589 0.632103C18.2144 1.4379 18.1729 2.70376 17.3671 3.45925L17.3622 3.46413C17.3585 3.46759 17.3528 3.47297 17.3456 3.47976C17.3311 3.49333 17.3101 3.51407 17.2821 3.54031C17.2261 3.59279 17.1437 3.66974 17.039 3.76784C16.8294 3.96413 16.5289 4.24474 16.1669 4.58327C15.4428 5.26035 14.4707 6.169 13.4774 7.09304C12.4848 8.01654 11.4689 8.95836 10.6591 9.70144C9.90326 10.3949 9.21125 11.0229 8.954 11.219C8.38484 11.6526 7.64783 12.0001 6.7831 12.0003C5.89707 12.0003 5.14509 11.6357 4.57217 11.138C4.258 10.865 3.25694 9.9462 2.37197 9.13015C1.92122 8.71451 1.48885 8.31388 1.16885 8.01785C1.0088 7.86979 0.875998 7.74749 0.78408 7.66238C0.738281 7.61997 0.702073 7.58638 0.677634 7.56374C0.665704 7.55269 0.656551 7.54415 0.650291 7.53835C0.647126 7.53542 0.644094 7.53301 0.642478 7.53152L0.641502 7.52956H0.640525C-0.169647 6.77877 -0.217693 5.51259 0.533103 4.70242C1.28393 3.89251 2.55017 3.84526 3.36025 4.59597L3.36123 4.59792C3.3628 4.59938 3.36592 4.60089 3.36904 4.60378C3.37524 4.60953 3.38439 4.61807 3.39638 4.62917C3.42067 4.65167 3.45618 4.68551 3.50185 4.72781C3.59333 4.81251 3.72524 4.93384 3.88467 5.08132C4.2037 5.37646 4.63512 5.77493 5.08388 6.18874C5.73477 6.78894 6.40077 7.39812 6.82217 7.78054C6.86093 7.74604 6.90358 7.70918 6.94814 7.66921C7.21008 7.43424 7.55408 7.12113 7.954 6.75417C8.7536 6.02049 9.76226 5.0859 10.7528 4.16433C11.7428 3.24336 12.7128 2.33711 13.4354 1.6614C13.7965 1.32374 14.0957 1.04357 14.3046 0.847923C14.409 0.750147 14.491 0.67359 14.5468 0.621361C14.5745 0.595342 14.5959 0.575239 14.6103 0.56179C14.6174 0.555065 14.6232 0.549566 14.6269 0.546165L14.6317 0.541282L14.788 0.40847Z" fill="currentColor" />
              </svg>
            </span>
            <span class="consent-text"><em>[필수]</em> 서비스이용정책·환불규정·개인정보처리방침 사본을 수령하였으며 내용을 확인하였습니다.</span>
          </button>

          <!-- 약관 사본 열람 — 서명 시 서버가 같은 원문을 스냅샷(SHA-256)으로 기록한다 -->
          <button type="button" class="policy-toggle" aria-expanded={policyOpen}
                  aria-controls="policy-copy-body" onclick={() => (policyOpen = !policyOpen)}>
            <span>서비스이용정책·환불규정·개인정보처리방침 전문 보기</span>
            <svg width="13" height="13" viewBox="0 0 13 13" fill="none" aria-hidden="true"
                 style="transform:{policyOpen ? 'scaleY(-1)' : 'none'}">
              <path d="M2 4.5L6.5 9L11 4.5" stroke="#3b2f8a" stroke-width="2"
                    stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
          {#if policyOpen}
            <div id="policy-copy-body" class="policy-body">
              {#each [
                { title: '서비스이용정책', text: policyTexts.terms },
                { title: '환불규정', text: policyTexts.refund },
                { title: '개인정보처리방침', text: policyTexts.privacy },
              ] as doc (doc.title)}
                <section class="policy-doc">
                  <h3 class="policy-doc-title">{doc.title}</h3>
                  <p class="policy-doc-text">{doc.text.trim() ? doc.text : '등록된 내용이 없습니다.'}</p>
                </section>
              {/each}
            </div>
          {/if}
        </div>

        <!-- 전자 서명 캔버스 (flow 모드 전용 — canvas 모드는 위 페이지 내 인라인 서명) -->
        {#if !isCanvasMode}
          <div class="sig-section">
            {#key isMobile}
              <SignatureCanvas
                width={600}
                height={isMobile ? 480 : 160}
                lineWidth={isMobile ? 4 : 2}
                exportSize={isMobile ? { width: 600, height: 160 } : undefined}
                onchange={handleSigChange}
              />
            {/key}
          </div>
        {:else}
          <p class="canvas-sign-hint">위 계약서 서명란에 직접 서명해 주세요.</p>
        {/if}

        {#if signError}
          <p class="sign-error" role="alert">{signError}</p>
        {/if}

        <button
          class="btn-sign"
          onclick={submitSign}
          disabled={signing_ || !allAgreed || !sigValid}
        >
          {signing_ ? '서명 처리 중...' : '서명하기'}
        </button>
      </div>
    {:else}
      <!-- 2026-08-21(Phase C): 서명 완료 → 결제(mock) 단계 — GATE B Q1(쿠폰/포인트 선택 UI를
           여기로 이동) + Q3(confirm-mock과 동일한 즉시승인 mock 유지) 반영 -->
      <div class="sign-done">
        <span class="done-icon">✅</span>
        <p>서명이 완료되었습니다. 결제를 진행해 주세요.</p>
      </div>

      <div class="sign-section pay-section">
        <!-- 2026-09-07(Stephen 확정): 쿠폰/포인트는 장바구니(1단계)에서 이미 확정된 선택값이다
             — 이 화면에서 다시 고르거나 바꾸게 하면 그 선택이 실제 결제금액·쿠폰소진(use_coupon)/
             포인트차감(use_points)의 유일한 입력값이라 장바구니와 다른 값으로 결제가 나갈 위험이
             있다. 편집 UI(체크박스·입력창)는 제거하고 장바구니에서 고른 값만 읽기 전용으로
             표시한다 — selectedCouponIds/pointsUsed 상태·payTotal 계산·실제 결제 요청 로직은
             전혀 변경하지 않음(값의 출처가 이제 "재선택 불가"가 됐을 뿐, 여전히 preselected 값).
             2026-09-23: 단일값→배열 전환은 값의 "개수"만 바뀐 것 — 읽기전용 원칙 자체는
             동일하게 유지(새 선택 UI 추가 없음). -->
        <div class="pay-sub-block">
          <span class="pay-sub-label">적용된 쿠폰</span>
          <span class="pay-readonly-value">{couponLabel}</span>
        </div>

        <div class="pay-sub-block">
          <span class="pay-sub-label">사용 포인트</span>
          <span class="pay-readonly-value">{pointsUsed.toLocaleString('ko-KR')}p</span>
        </div>

        <!-- 2026-08-21: 장바구니(cart/+page.svelte)와 동일하게 최종 결제금액 이전에 상세
             금액 내역을 항목별로 나열 — "결제 금액 0원"만 덩그러니 보이던 것을 보완 -->
        <div class="pay-detail-list">
          <div class="pay-detail-row">
            <span>기본대여요금</span>
            <span>{formatAmount(orderData?.total_amount)}</span>
          </div>
          {#if (orderData?.discount_amount ?? 0) > 0}
            <div class="pay-detail-row pay-detail-row-discount">
              <span>할인금액</span>
              <span>-{formatAmount(orderData?.discount_amount)}</span>
            </div>
          {/if}
          {#if (orderData?.delivery_fee ?? 0) > 0}
            <div class="pay-detail-row">
              <span>배송비</span>
              <span>{formatAmount(orderData?.delivery_fee)}</span>
            </div>
          {/if}
          <div class="pay-detail-row">
            <span>부가세</span>
            <span>{formatAmount(orderData?.tax_amount)}</span>
          </div>
          {#if couponDiscount > 0}
            <div class="pay-detail-row pay-detail-row-discount">
              <span>쿠폰 할인</span>
              <span>-{formatAmount(couponDiscount)}</span>
            </div>
          {/if}
          {#if pointsUsed > 0}
            <div class="pay-detail-row pay-detail-row-discount">
              <span>포인트 사용</span>
              <span>-{formatAmount(pointsUsed)}</span>
            </div>
          {/if}
        </div>

        <div class="pay-amount-row">
          <span>결제 금액</span>
          <strong>{payTotal.toLocaleString('ko-KR')}원</strong>
        </div>

        {#if payTotal > 0}
          <!-- Toss 결제위젯 마운트 지점 — renderPaymentMethods/renderAgreement가 이 id를 채운다 -->
          <div id="toss-payment-method"></div>
          <div id="toss-agreement"></div>
          {#if widgetInitError && !tossWidgets}
            <p class="sign-error" role="alert">{widgetInitError}</p>
          {/if}
        {/if}

        {#if payError}
          <p class="sign-error" role="alert">{payError}</p>
        {/if}

        <button
          class="btn-sign"
          onclick={submitPay}
          disabled={paying || data.adminPreview || (payTotal > 0 && !tossWidgets)}
        >
          {paying ? '결제 처리 중...' : `${payTotal.toLocaleString('ko-KR')}원 결제하기`}
        </button>
      </div>
    {/if}
  </main>
</div>

<style>
  :global(body) {
    background: var(--cs-lilac, #ECEBF4);
    margin: 0;
  }

  .contract-page {
    min-height: 100dvh;
    display: flex;
    flex-direction: column;
  }

  /* 헤더 */
  .contract-header {
    background: var(--cs-dark, #100B32);
    padding: 16px 20px;
    display: flex;
    align-items: center;
  }
  .logo-svg {
    display: block;
  }

  /* 메인 — A4 폭 기준 */
  .contract-main {
    flex: 1;
    max-width: 210mm;
    margin: 0 auto;
    width: 100%;
    padding: 24px 20px 48px;
    display: flex;
    flex-direction: column;
    gap: 20px;
    box-sizing: border-box;
  }

  /* 요약 카드 */
  .summary-card {
    background: #fff;
    border-radius: 20px;
    padding: 24px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .summary-title {
    font-size: 18px;
    font-weight: 700;
    color: var(--cs-dark, #100B32);
    margin: 0 0 4px;
  }
  .summary-item {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .summary-label {
    flex: 0 0 80px;
    font-size: 13px;
    color: #666;
    font-weight: 700;
  }
  .summary-value {
    font-size: 14px;
    color: var(--cs-dark, #100B32);
    font-weight: 600;
  }

  /* 계약서 본문 */
  .doc-section {
    background: #fff;
    border-radius: 20px;
    padding: 24px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    position: relative; /* overlay 이미지 absolute 배치 기준점 */
  }
  .doc-title {
    font-size: 16px;
    font-weight: 700;
    color: var(--cs-dark, #100B32);
    margin: 0 0 4px;
  }
  .doc-content {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .doc-block {
    font-size: 14px;
    line-height: 1.7;
    color: var(--cs-dark, #100B32);
  }
  /*
   * overlay 이미지(position:absolute)가 이 블록을 기준으로 배치됨.
   *
   * ⛔ 2026-08-19 좌표계 원점 불일치 수정(1차 시도, 틀렸음 — 아래 2차로 정정) — 처음에는
   * "이 블록 자신에게 패딩을 주면 그 패딩만큼 내부 absolute 자식이 안쪽으로 밀릴 것"이라고
   * 가정하고 `padding: calc(20mm - 44px)`를 부여했다. 그런데 이건 CSS의 기본 동작과
   * 반대다 — position:absolute 자식은 가장 가까운 position:relative 조상의 "border box"
   * 모서리를 기준으로 배치되며, **그 조상 자신의 padding은 이 기준점에 전혀 영향을 주지
   * 않는다**(padding은 안쪽 콘텐츠만 밀어낼 뿐, 요소 자신의 테두리 위치 자체를 옮기지
   * 않음). 실측(Claude Browser, `offsetFromWrapBorderBox`)으로 직접 확인: 1차 수정을
   * 적용한 채로도 이미지는 여전히 `.doc-block-tiptap`의 border box 모서리 + 저장된
   * x/y만큼에 정확히 렌더링됐고, 새로 추가한 패딩은 이미지 위치에 아무 효과가 없었다
   * (텍스트만 안쪽으로 밀려 오히려 텍스트-이미지 간 새로운 불일치만 생겼다).
   *
   * ✅ 2차(진짜) 수정 — 같은 방법으로 CMS 에디터(`.ProseMirror{padding:20mm}`)도 함께
   * 실측한 결과, CMS도 이미지가 `.ProseMirror`의 padding이 아니라 **border box** 기준(=
   * `.cde-editor-content`와 거의 동일한 지점, 그 사이에 패딩이 없으므로)으로 렌더링되고
   * 있었다 — 즉 "20mm 안쪽 여백이 원점"이라는 1차 진단의 전제 자체가 틀렸고, CMS·미리보기
   * 모달·고객화면 전부 원래부터 "각자의 anchor 요소가 자기 페이지 컨테이너로부터 얼마나
   * 떨어져 있는가"만이 실제 변수였다. CMS는 `.ProseMirror`가 `.cde-editor-content`(=페이지)
   * 바로 안에 패딩 없이 앉아있어 오프셋이 0이지만, 이 고객 화면은 `.doc-block-tiptap` 이전에
   * `.contract-main`(20px)·`.doc-section`(24px) 패딩이 누적돼(좌 44px·상 48px·우 44px·
   * 하 72px) anchor의 border box 자체가 그만큼 안쪽에서 시작한다.
   * 수정: `margin`을 그 누적 패딩만큼 음수로 줘서 이 블록의 border box를 다시
   * `.contract-main`(페이지) 모서리까지 끌어낸 뒤(=오프셋 0, CMS와 동일 기준점 확보),
   * 텍스트 콘텐츠의 기존 시각적 여백은 잃지 않도록 동일한 크기를 `padding`으로 되돌려
   * 부여한다(margin -N + padding +N → 일반 흐름 콘텐츠의 화면 위치는 변화 없음, 반면
   * overlay 이미지의 기준점인 border box만 실제로 이동함 — padding은 border box 위치에
   * 영향 없다는 위 원리를 반대로 이용).
   */
  /*
   * ⛔ 2026-08-19 폭 불일치 수정("2번") — 35라운드로 겹치기 이미지의 좌표 원점은
   * CMS와 정합됐지만, 실측 결과 이미지가 여전히 CMS와 다른 문단 근처에 나타났다.
   * 원인은 좌표 원점이 아니라 "텍스트가 줄바꿈되는 폭 자체"가 CMS(.ProseMirror
   * 콘텐츠 폭 = 210mm − 20mm×2 = 170mm)와 이 화면(margin/padding 상쇄 후에도 여전히
   * .doc-content 컨테이너 폭 그대로, 약 706px ≈ 187mm)이 서로 달라 같은 y값이 서로
   * 다른 줄/문단에 도달하기 때문이었다 — 오버레이 이미지의 x/y는 절대 px값이라
   * "어느 문단 위에 찍히는가"는 전적으로 텍스트가 실제로 몇 번째 줄까지 내려갔는지에
   * 좌우된다. line-height(CMS 1.8 vs 이 화면 1.7)·font-weight(CMS는 --text-pc-body-14
   * 토큰이 700(Bold) 지정, 이 화면은 미지정=기본 400)도 줄 간격·글자폭에 영향을 주므로
   * 함께 맞춘다.
   * 수정: max-width로 콘텐츠 폭을 CMS와 동일한 170mm로 상한(패딩 88px를 더한
   * calc(170mm + 88px)를 border-box 폭 상한으로 지정 — 콘텐츠 폭만 170mm가 되도록
   * 역산, 위 좌표 원점 수정에 쓰인 margin/padding 값은 그대로 유지해 원점 정합은
   * 깨지지 않는다) + line-height 1.8 + font-weight 700으로 CMS `.ProseMirror`와
   * 동일하게 맞춤. max-width라 좁은(모바일) 화면에서는 자연스럽게 그보다 좁게
   * 줄어들 뿐 넘치지 않는다 — 다만 그런 좁은 화면에서는 애초에 CMS의 고정폭 데스크톱
   * 캔버스와 줄바꿈이 똑같아질 수 없다는 한계는 이 수정으로도 해소되지 않는다(좌표가
   * 고정 px값으로 저장되는 설계 자체의 한계).
   */
  .doc-block-tiptap {
    position: relative;
    margin: -48px -44px -72px -44px;
    padding: 48px 44px 72px 44px;
    max-width: calc(170mm + 88px);
    line-height: 1.8;
    font-weight: 700;
  }
  /*
   * CMS `.ProseMirror p { margin: 0 0 0.5em }`(=14px 기준 7px) 재현 — 이 화면은 문단
   * 하단 여백이 아예 0이라 문단 수가 누적될수록(13개 조항 기준 약 13×7≈91px) CMS보다
   * 콘텐츠가 압축돼, 폭·줄간격·굵기를 맞춘 뒤에도 같은 y값이 CMS보다 더 뒤쪽 문단에
   * 도달하는 잔여 오차의 원인이었다(실측: 폭만 맞췄을 때 CMS "제8조" 대비 이 화면은
   * "제10조" 근처로 여전히 2개 조항 어긋남). em이 아니라 CMS와 동일한 절대 px(7px)로
   * 지정 — line-height 등 다른 em 기준값과 섞여 계산되는 것을 피함.
   */
  .doc-block-tiptap :global(p) {
    margin: 0 0 7px;
  }
  /*
   * renderTiptapDocToHtml()이 표를 감싸는 래퍼 — 넓은 표가 A4 페이지(.contract-main) 폭
   * 밖으로 넘치지 않도록 표만 가로 스크롤(tiptapRender.ts 참고).
   */
  .doc-block-tiptap :global(.tt-table-scroll) {
    overflow-x: auto;
    max-width: 100%;
  }
  /*
   * TipTap 표(tiptap-doc content_blocks에서 생성) 기본 스타일 — 아래 cs-contract-table은
   * 레거시 ContentBlock 표용이라 TipTap이 생성한 <table>에는 적용되지 않아 고객 서명
   * 화면에서 표 서식이 소실된 것처럼 보였다(2026-08-15 실사용 중 발견,
   * ContractTemplatePreviewModal.svelte와 동일 수정).
   */
  .doc-block-tiptap :global(table) {
    border-collapse: collapse;
    width: 100%;
    margin: 0.5em 0;
  }
  .doc-block-tiptap :global(table th),
  .doc-block-tiptap :global(table td) {
    border: 1px solid #ddd;
    padding: 4px 6px;
    overflow-wrap: anywhere;
  }
  .doc-block-tiptap :global(table th) {
    background: #f6f6f6;
    font-weight: 700;
  }
  .doc-block :global(table.cs-contract-table) {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
  }
  .doc-block :global(table.cs-contract-table th),
  .doc-block :global(table.cs-contract-table td) {
    border: 1px solid #DDDDDD;
    padding: 7px 10px;
    text-align: left;
  }
  .doc-block :global(table.cs-contract-table th) {
    background: #f6f6f6;
    color: #666;
    font-weight: 700;
    white-space: nowrap;
  }
  /* SSR 중 tiptap-doc 로딩 플레이스홀더 */
  .doc-loading {
    font-size: 13px;
    color: #888;
    padding: 8px 0;
  }
  .doc-divider {
    border: none;
    border-top: 1px solid var(--cs-lilac, #ECEBF4);
    margin: 4px 0;
  }
  .pdf-placeholder {
    background: #fff;
    border-radius: 20px;
    padding: 40px 20px;
    text-align: center;
    color: #888;
    font-size: 14px;
  }

  /* 특약 조항 */
  .spec-content {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .spec-row {
    display: flex;
    gap: 12px;
    padding: 8px 0;
    border-bottom: 1px solid var(--cs-lilac, #ECEBF4);
    font-size: 14px;
    line-height: 1.6;
  }
  .spec-row:last-child { border-bottom: none; }
  .spec-key {
    flex: 0 0 120px;
    font-weight: 700;
    color: var(--cs-dark, #100B32);
    white-space: pre-wrap;
    word-break: break-word;
  }
  .spec-value {
    flex: 1;
    color: var(--cs-dark, #100B32);
    white-space: pre-wrap;
    word-break: break-word;
  }

  /* 서명 섹션 */
  .sign-section {
    background: #fff;
    border-radius: 20px;
    padding: 24px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  /* 필수 동의 3종 — front-uiux.md §17(체크아이콘 버튼)·§27(아코디언 화살표) */
  .consent-list { display: flex; flex-direction: column; gap: 4px; }
  .consent-btn {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    width: 100%;
    min-height: 44px;
    padding: 10px 8px;
    background: none;
    border: none;
    border-radius: var(--radius-md, 15px);
    text-align: left;
    cursor: pointer;
    font: inherit;
    font-size: 14px;
    color: var(--cs-dark, #100B32);
    line-height: 1.5;
  }
  .consent-btn:hover { background: var(--cs-surface-gray, #f6f6f6); }
  .consent-text em { font-style: normal; font-weight: 700; color: var(--cs-red-badge, #FF3535); }
  .checkbox-btn { display: inline-flex; flex-shrink: 0; }
  .checkbox-btn-terms { color: var(--cs-purple-op10, rgba(59, 47, 138, 0.1)); }
  .checkbox-btn-terms.checked { color: var(--cs-purple, #3B2F8A); }
  .checkbox-btn-terms svg { width: 22px; height: 15px; }
  @media (min-width: 768px) {
    .checkbox-btn-terms svg { width: 18px; height: 12px; }
  }
  /* §17 수직정렬 광학보정 — 이 화면 버튼 클래스로만 스코프(전역 .checkbox-btn-terms 직접 수정 금지) */
  .consent-btn .checkbox-btn-terms { transform: translateY(2px); }
  .policy-toggle {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    min-height: 44px;
    padding: 10px 8px;
    background: none;
    border: none;
    border-radius: var(--radius-md, 15px);
    cursor: pointer;
    font: inherit;
    font-size: 13px;
    font-weight: 700;
    color: var(--cs-purple, #3B2F8A);
  }
  .policy-toggle:hover { background: var(--cs-surface-gray, #f6f6f6); }
  .policy-body {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 12px;
    background: var(--cs-surface-gray, #f6f6f6);
    border-radius: var(--radius-md, 15px);
    max-height: 320px;
    overflow-y: auto;
  }
  .policy-doc-title { margin: 0 0 4px; font-size: 13px; font-weight: 700; color: var(--cs-dark, #100B32); }
  .policy-doc-text {
    margin: 0;
    font-size: 12px;
    line-height: 1.7;
    color: var(--cs-text-dark, #444444);
    white-space: pre-wrap;
    word-break: break-word;
  }

  /* 서명 캔버스 영역 */
  .sig-section {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .sign-error {
    font-size: 13px;
    color: var(--cs-red-badge, #FF3535);
    margin: 0;
  }
  .btn-sign {
    width: 100%;
    height: 54px;
    background: var(--cs-red-badge, #FF3535);
    color: #fff;
    border: none;
    border-radius: 30px;
    font-size: 16px;
    font-weight: 700;
    cursor: pointer;
    transition: background 0.15s;
    min-height: 54px;
  }
  .btn-sign:hover:not(:disabled) { background: var(--cs-red, #CF0000); }
  .btn-sign:disabled {
    background: #ccc;
    cursor: not-allowed;
  }

  /* P8B-5: 발행자 서명 렌더링 */
  .issuer-sig-section { margin-top: 0; }
  .issuer-sig-grid {
    display: flex;
    gap: 24px;
    flex-wrap: wrap;
    margin-top: 8px;
  }
  .issuer-sig-item {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    padding: 16px;
    background: #f9f9f9;
    border-radius: 12px;
    min-width: 120px;
  }
  .issuer-sig-label {
    font-size: 12px;
    font-weight: 600;
    color: #666;
    text-align: center;
  }
  .issuer-sig-img {
    max-width: 120px;
    max-height: 80px;
    object-fit: contain;
  }
  .issuer-sig-placeholder {
    width: 120px;
    height: 60px;
    background: #eee;
    border-radius: 8px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 12px;
    color: #999;
  }

  /* 서명 완료 */
  .sign-done {
    background: #fff;
    border-radius: 20px;
    padding: 32px 24px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    text-align: center;
  }
  .done-icon { font-size: 40px; }

  /* Phase C — 서명 완료 후 결제(mock) 단계 */
  .pay-section { margin-top: 16px; }
  .pay-sub-block { display: flex; flex-direction: column; gap: 8px; }
  .pay-sub-label { font-size: 13px; font-weight: 700; color: var(--cs-dark, #100B32); }
  /* 장바구니 선택값 읽기 전용 표시(2026-09-07) — 쿠폰 체크박스·포인트 입력창 대체 */
  .pay-readonly-value { font-size: 14px; color: var(--cs-dark, #100B32); }
  .pay-detail-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding-top: 8px;
    border-top: 1px solid #eee;
  }
  .pay-detail-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 13px;
    color: var(--cs-text-mid, #666);
  }
  .pay-detail-row-discount { color: var(--cs-purple, #3B2F8A); }
  .pay-amount-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding-top: 8px;
    border-top: 1px solid #eee;
    font-size: 15px;
    font-weight: 700;
    color: var(--cs-dark, #100B32);
  }
  .sign-done p { font-size: 15px; color: var(--cs-dark, #100B32); font-weight: 600; margin: 0; }

  /* ── canvas 모드 ──────────────────────────────────── */
  .canvas-doc-section { padding: 16px; }

  .canvas-hint, .canvas-sign-hint {
    font-size: 13px;
    color: #666;
    margin: 0 0 8px;
  }
  .canvas-sign-hint { margin: 0; }

  /* 페이지 aspect-ratio 박스 */
  .canvas-page {
    position: relative;
    width: 100%;
    overflow: hidden;
    border: 1px solid #e0e0e0;
    border-radius: 8px;
    background: #fff;
    margin-bottom: 12px;
  }

  /* 배경 이미지: 절대 배치로 박스 전체 채움 */
  .canvas-bg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: contain;
    display: block;
  }

  /* 필드 공통 — 절대 배치, 퍼센트 좌표 */
  .canvas-field {
    position: absolute;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    justify-content: flex-start;
    overflow: hidden;
  }

  /* 서명 필드 */
  .canvas-field-signature {
    border: 2px dashed var(--cs-purple, #3B2F8A);
    border-radius: 4px;
    background: rgba(59, 47, 138, 0.04);
  }
  .canvas-sig-wrap {
    width: 100%;
    height: 100%;
    display: flex;
    align-items: stretch;
  }
  /* SignatureCanvas가 필드 크기에 맞게 늘어나도록 */
  .canvas-sig-wrap :global(canvas) {
    width: 100% !important;
    height: 100% !important;
    object-fit: contain;
  }

  /* 텍스트 필드 (DB 변수 바인딩) */
  .canvas-field-text {
    border-bottom: 1px solid #aaa;
    padding: 0 4px;
  }
  .canvas-text-value {
    font-size: clamp(10px, 1.4vw, 14px);
    color: var(--cs-dark, #100B32);
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* 라벨 필드 (고정 텍스트) */
  .canvas-field-label { padding: 0 2px; }
  .canvas-label-value {
    font-size: clamp(9px, 1.2vw, 12px);
    color: #444;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* 발행자 서명·직인 이미지 필드 (issuer-image) — 읽기 전용 */
  .canvas-field-issuer-image {
    padding: 0;
    overflow: hidden;
  }
  .canvas-issuer-img {
    width: 100%;
    height: 100%;
    object-fit: contain;
    display: block;
    pointer-events: none;
    user-select: none;
  }

  /* ── spreadsheet 모드 ──────────────────────────────── */
  .spreadsheet-doc-content {
    overflow-x: auto;
  }
  /* renderSpreadsheetToHtml()이 생성하는 .ss-sheet-page / .ss-sheet-name / .ss-table 기본 스타일 */
  .spreadsheet-doc-content :global(.ss-sheet-page) {
    margin-bottom: 24px;
  }
  .spreadsheet-doc-content :global(.ss-sheet-name) {
    font-size: 13px;
    font-weight: 700;
    color: var(--cs-dark, #100B32);
    margin: 0 0 8px;
  }
  .spreadsheet-doc-content :global(.ss-table) {
    border-collapse: collapse;
    font-size: 12px;
    color: var(--cs-dark, #100B32);
    min-width: 100%;
  }
  .spreadsheet-doc-content :global(.ss-table td) {
    border: 1px solid #ccc;
    padding: 4px 6px;
    white-space: pre-wrap;
    vertical-align: top;
    word-break: break-all;
  }
  /* 서명/직인 이미지 오버레이 (renderSpreadsheetToHtml()의 .ss-cell-image) — 셀의 원본
     텍스트 위에 절대위치로 겹쳐 그린다(도장 개념). 부모 <td>는 오버레이가 있을 때만
     renderSpreadsheetToHtml()이 인라인 style="position:relative"를 부여한다.
     ⚠️ max-width:80%/max-height:70%(셀 크기 기준 %)였던 기존 값은 폐기 — 실제 도장처럼
     셀보다 커도 되는데 셀 크기에 강제로 눌려 크기설정 프리셋(100/200/400)이 시각적으로
     거의 차이 없어 보이던 원인(2026-08-16, CMS 에디터 .cse-cell-image와 동일 수정).
     width는 renderSpreadsheetToHtml()이 인라인 style로 직접 지정(20~1200px clamp
     완료)하므로 여기서는 극단값 방지용 안전 상한만 둔다. */
  .spreadsheet-doc-content :global(.ss-cell-image) {
    position: absolute;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    max-width: 600px;
    height: auto;
    z-index: 5;
    pointer-events: none;
  }
  @media print {
    .spreadsheet-doc-content { overflow: visible; }
    .spreadsheet-doc-content :global(.ss-table) { page-break-inside: auto; }
  }


  /* ══════════════════════════════════════════════════════════════════════
     모바일(≤767px) 전자계약 수신·서명 화면 보정 (2026-10-07)
     - 계약서 HTML 서식은 A4 데스크톱 고정 레이아웃(5열 표·nowrap 라벨)이라 모바일에서 열이 눌리고
       페이지가 가로로 밀렸다 → 저장된 계약서 HTML은 그대로 두고 이 화면의 CSS로만 재배치(저장·해시·PDF 무영향)
     - 표 3종(당사자·정산)은 '라벨 | 값' 2열, 장비내역은 카드형으로 재배치
     ══════════════════════════════════════════════════════════════════════ */
  @media (max-width: 767px) {
    .contract-main { padding: 16px 12px 40px; gap: 14px; }
    .summary-card { padding: 18px 16px; }
    .summary-item { align-items: flex-start; }
    .summary-label { flex: 0 0 72px; }
    .summary-value { min-width: 0; overflow-wrap: anywhere; word-break: keep-all; }

    .html-contract-doc { padding: 14px 8px; min-width: 0; overflow: hidden; }
    /* margin:auto + flex 세로 컨테이너는 내용 폭만큼만 줄어들어(shrink-to-fit) 좌우 여백이 과도해짐 → 폭 100% 고정 */
    .html-contract-doc :global(.contract-wrap) { width: 100%; margin: 0; padding: 4px 0 12px; font-size: 14px; max-width: 100%; }
    .html-contract-doc :global(.contract-wrap h1.contract-title) { font-size: 20px; letter-spacing: 4px; margin-bottom: 14px; }
    .html-contract-doc :global(.contract-wrap .issue-date-row) { flex-wrap: wrap; margin-bottom: 18px; }
    .html-contract-doc :global(.contract-wrap td),
    .html-contract-doc :global(.contract-wrap th) {
      font-size: 13px; padding: 9px 8px; line-height: 1.5;
      word-break: keep-all; overflow-wrap: anywhere;
    }
    .html-contract-doc :global(.contract-wrap .label-cell) { white-space: normal; width: auto; }
    .html-contract-doc :global(.contract-wrap .terms) { font-size: 13px; line-height: 1.85; }

    /* ① 당사자·정산 표(라벨 셀이 있는 표): 행 구조를 풀어 '라벨 | 값' 2열 그리드로 */
    .html-contract-doc :global(.contract-wrap table:has(.label-cell)) { display: block; border: 0; }
    .html-contract-doc :global(.contract-wrap table:has(.label-cell) tbody) {
      display: grid; grid-template-columns: 38% minmax(0, 1fr); border-top: 1px solid #333; border-left: 1px solid #333;
    }
    .html-contract-doc :global(.contract-wrap table:has(.label-cell) tr) { display: contents; }
    .html-contract-doc :global(.contract-wrap table:has(.label-cell) td) {
      border-top: 0; border-left: 0; text-align: left !important; width: auto !important; min-width: 0;
    }
    /* 한 행에 셀이 5개인 당사자 표의 첫 칸(임대인/임차인)은 제목 줄로 전체 폭 */
    .html-contract-doc :global(.contract-wrap table:has(.label-cell) td.label-cell:first-child:nth-last-child(5):not([rowspan])) {
      grid-column: 1 / -1; background: #dce6f1; font-size: 14px;
    }
    /* 정산표: 특약사항은 맨 아래 전체 폭, '구분' 제목 줄도 전체 폭 */
    .html-contract-doc :global(.contract-wrap td.label-cell[rowspan="5"]) { grid-column: 1 / -1; order: 98; background: #dce6f1; }
    .html-contract-doc :global(.contract-wrap td.cs-special-notes-cell) { grid-column: 1 / -1; order: 99; }
    .html-contract-doc :global(.contract-wrap tr.final-row td.label-cell[rowspan="2"]:nth-child(3)) { grid-column: 1 / -1; background: #dce6f1; }

    /* ② 대여 장비내역(5열 표): 헤더를 숨기고 한 행씩 카드로 */
    .html-contract-doc :global(.contract-wrap table:has(thead th:nth-child(5))) { display: block; border: 0; }
    .html-contract-doc :global(.contract-wrap table:has(thead th:nth-child(5)) thead) { display: none; }
    .html-contract-doc :global(.contract-wrap table:has(thead th:nth-child(5)) tbody) { display: block; }
    .html-contract-doc :global(.contract-wrap table:has(thead th:nth-child(5)) tr) {
      display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); border: 1px solid #333; margin-bottom: 10px;
    }
    .html-contract-doc :global(.contract-wrap table:has(thead th:nth-child(5)) td) {
      border: 0; border-bottom: 1px solid #ddd; text-align: left !important;
    }
    .html-contract-doc :global(.contract-wrap table:has(thead th:nth-child(5)) td:nth-child(2)) { grid-column: 1 / -1; font-weight: 700; }
    .html-contract-doc :global(.contract-wrap table:has(thead th:nth-child(5)) td:nth-child(5)) { grid-column: 1 / -1; border-bottom: 0; }
    .html-contract-doc :global(.contract-wrap table:has(thead th:nth-child(5)) td:nth-child(1))::before { content: 'NO. '; font-weight: 700; }
    .html-contract-doc :global(.contract-wrap table:has(thead th:nth-child(5)) td:nth-child(3))::before { content: '수량 '; font-weight: 700; }
    .html-contract-doc :global(.contract-wrap table:has(thead th:nth-child(5)) td:nth-child(4))::before { content: '금액 '; font-weight: 700; }
    .html-contract-doc :global(.contract-wrap table:has(thead th:nth-child(5)) td:nth-child(5))::before { content: '비고 '; font-weight: 700; }

    /* 도장·서명 이미지가 칸 밖으로 커지지 않게 */
    .html-contract-doc :global(.contract-wrap .issuer-sig-overlay) { max-width: 84px !important; height: auto !important; }
    .html-contract-doc :global(.contract-wrap .customer-sig-overlay) { max-width: 140px !important; height: auto !important; }

    /* 서명 영역 */
    .sign-section { padding: 18px 14px; }
    .consent-text, .policy-toggle span { word-break: keep-all; overflow-wrap: break-word; }
    .policy-toggle { text-align: left; gap: 8px; }
    .sig-section :global(.sig-canvas) { min-height: 240px; }   /* 서명란 세로: 기존(약 80px)의 3배 이상 */
  }

  /* 인쇄 — A4 기준 출력 */
  @page {
    size: A4;
    margin: 20mm;
  }
  @media print {
    :global(body) { background: white !important; }
    .contract-header { display: none !important; }
    .contract-main { max-width: none; padding: 0; }
    .summary-card { display: none !important; }
    .sign-section { display: none !important; }
    .doc-section {
      border-radius: 0;
      box-shadow: none;
      padding: 0;
      break-inside: avoid;
    }
  }
</style>
