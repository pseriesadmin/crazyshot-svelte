import { createClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_URL } from '$env/static/public'
import { error, redirect } from '@sveltejs/kit'
import { recordAuditLog } from '$lib/contract-signature/auditLog'
import { isFirstRentalUser } from '$lib/server/coupons/firstRental'
import { isCouponEligible, matchesUserGradeRequired } from '$lib/server/coupons/couponEligibility'
import { isUserCouponExhausted, userCouponUsedCount } from '$lib/utils/couponUsage'
import { isContractIssueBlocked } from '$lib/utils/contractIssueGuard'
import { getServiceInfoSettings } from '$lib/services/serviceInfoSettings'
import type { PageServerLoad } from './$types'
import { getCmsRoleForAction } from '$lib/server/getCmsRoleForAction'
import { hasSettingsAccess } from '$lib/utils/cmsPermissions'
import { applyParentFieldsToRowProducts } from '$lib/server/products/resolveParentProductFields'

export const load: PageServerLoad = async ({ params, url, locals }) => {
  const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

  // 관리자 채팅의 '고객 입장 화면' 미리보기(?adminPreview=1) — manager 이상 CMS 로그인 상태에서만 인정한다.
  // 미리보기는 고객 열람 기록(viewed_at·감사로그 viewed)을 남기지 않고 결제 시작을 막는다(+page.svelte).
  let adminPreview = false
  if (url?.searchParams?.get('adminPreview') === '1') {
    const previewRole = await getCmsRoleForAction(locals)
    adminPreview = !!previewRole && hasSettingsAccess(previewRole)
  }

  const { data: signing, error: signingErr } = await admin
    .from('contract_signings')
    .select(`
      id,
      token,
      sent_at,
      viewed_at,
      signed_at,
      expires_at,
      contracts (
        id,
        title,
        content_blocks,
        specifications,
        document_url,
        reservation_id,
        authoring_mode,
        canvas_document,
        spreadsheet_document,
        html_document,
        rental_reservations (
          id,
          status,
          start_date,
          end_date,
          reservation_code,
          user_id,
          pickup_method,
          return_method,
          pickup_time,
          return_time,
          products!rental_reservations_product_id_fkey ( name, category, product_code, parent_product_id )
        )
      )
    `)
    .eq('token', params.token)
    .maybeSingle()

  if (signingErr || !signing) {
    throw error(404, '유효하지 않은 계약서 링크입니다.')
  }

  // 자식 재고의 이름·분류는 부모 값을 따른다(품번은 자식 고유값 유지 — 자식 재고 부모 참조 전환 Phase 3-B)
  await applyParentFieldsToRowProducts(
    [(signing.contracts as unknown as { rental_reservations?: unknown } | null)?.rental_reservations],
    ['name', 'category'],
    admin,
  )

  // 2026-08-21(TASK.md "예약 결제·계약서명 순서 재설계" Phase C, EC-1 방어): 서명은 이미
  // 끝났지만 결제(mock)를 아직 안 한 예약(status='hold' 유지 중)은 '/contract/signed'
  // 안내 페이지로 보내지 않는다 — 그 페이지엔 결제 UI가 없어 재접속 시 결제로 이어갈 방법이
  // 영구히 사라진다(고객이 서명 후 페이지를 닫거나 새로고침하면 예약이 hold에 갇히는
  // CRITICAL 회귀, sp3-qa-agent 발견). 서명+결제가 모두 끝나 confirmed로 전환된 경우에만
  // 기존처럼 안내 페이지로 보낸다. 이미 서명된 링크는 만료(expires_at) 여부와 무관하게
  // 결제 재개를 허용한다 — 서명이라는 목적은 이미 달성됐으므로 만료 체크의 원 취지(미서명
  // 상태로 방치된 링크 차단)가 적용되지 않는다.
  const signedReservationStatus = (signing.contracts as unknown as {
    rental_reservations: { status?: string | null } | null
  } | null)?.rental_reservations?.status ?? null

  if (signing.signed_at) {
    if (signedReservationStatus !== 'hold') {
      throw redirect(302, '/contract/signed')
    }
    // else: 서명완료 + 결제대기(hold) — 아래로 계속 진행해 결제 단계를 그대로 보여준다
  } else if (
    (signing.expires_at && new Date(signing.expires_at) < new Date()) ||
    // 2026-09-10 보완 — 서명링크 자체의 30일 만료(expires_at)와는 별개로, HOLD 30분
    // 자동만료(status='expired', service-operations.md §10)·취소(cancelled)로 예약이
    // 이미 종료된 뒤에도 서명 페이지가 그대로 열려 서명을 계속 접수할 수 있었다 —
    // send-chat/content(PATCH)·sign(POST)과 동일 기준(isContractIssueBlocked)으로 통일.
    isContractIssueBlocked(signedReservationStatus)
  ) {
    throw redirect(302, '/contract/expired')
  }

  // viewed_at 최초 기록 + P8A-3: viewed 감사로그 (관리자 미리보기는 고객 열람이 아니므로 기록하지 않는다)
  if (!adminPreview && !signing.viewed_at) {
    await admin
      .from('contract_signings')
      .update({ viewed_at: new Date().toISOString() })
      .eq('id', signing.id)
  }

  const reservation = (signing.contracts as unknown as {
    rental_reservations: { id: number; user_id: string } | null
  } | null)?.rental_reservations

  // P8A-3: viewed 이벤트 기록 (최초/재방문 모두 기록 — append-only)
  const contractId = (signing.contracts as { id?: string } | null)?.id ?? null
  if (contractId && !adminPreview) {
    await recordAuditLog(admin as Parameters<typeof recordAuditLog>[0], {
      contractId,
      eventType:  'viewed',
      actorType:  'customer',
      actorId:    reservation?.user_id ?? null,
      ipAddress:  null, // load()는 getClientAddress 없음 — SSR load에서 IP는 미지원
    })
  }

  let customer: { full_name: string | null; phone: string | null; email: string | null } | null = null
  if (reservation?.user_id) {
    const { data: profile } = await admin
      .from('user_profiles')
      .select('full_name, phone, email')
      .eq('id', reservation.user_id)
      .maybeSingle()
    customer = profile
  }

  // P8B-5: 발행자 서명·직인 조회 (고객 화면 렌더링용)
  interface IssuerSig { id: string; signature_type: string; signature_image_url: string | null; signed_at: string }
  let issuerSignatures: IssuerSig[] = []
  if (contractId) {
    const { data: isigs } = await (admin as unknown as {
      from: (t: string) => {
        select: (s: string) => {
          eq: (k: string, v: string) => {
            order: (k: string, o: { ascending: boolean }) => Promise<{ data: IssuerSig[] | null }>
          }
        }
      }
    }).from('contract_issuer_signatures')
      .select('id, signature_type, signature_image_url, signed_at')
      .eq('contract_id', contractId)
      .order('signed_at', { ascending: true })
    issuerSignatures = isigs ?? []
  }

  // canvas 모드 substitutionMap 16개 전체 채움 — 주소·주문금액 추가 조회
  let shippingAddress: string | null = null
  type OrderData = {
    total_amount: number | null
    discount_amount: number | null
    coupon_discount_amount: number | null
    tax_amount: number | null
    delivery_fee: number | null
    final_amount: number | null
    selected_coupon_id: string | null
    selected_points: number | null
  }
  let orderData: OrderData | null = null
  // 2026-09-23(쿠폰 다중중첩 체크아웃 구조 전환 후속): order_coupons(Migration #531) 조회에
  // 재사용하기 위해 orderId를 바깥 스코프로 끌어올림 — 기존엔 아래 if 블록 내부에서만
  // 쓰이고 버려지던 지역변수였다.
  let orderId: string | null = null

  if (reservation?.user_id) {
    const { data: addrData } = await admin
      .from('user_shipping_addresses')
      .select('road_address, detail_address')
      .eq('user_id', reservation.user_id)
      .eq('is_default', true)
      .maybeSingle()

    if (addrData) {
      const parts = [
        (addrData as { road_address?: string | null }).road_address,
        (addrData as { detail_address?: string | null }).detail_address,
      ].filter(Boolean)
      shippingAddress = parts.join(' ') || null
    }
  }

  if (reservation?.id) {
    const { data: orderItemData } = await admin
      .from('order_items')
      .select('order_id')
      .eq('reservation_id', reservation.id)
      .maybeSingle()

    if (orderItemData && (orderItemData as { order_id?: string | null }).order_id) {
      orderId = (orderItemData as { order_id: string }).order_id
      const { data: o } = await admin
        .from('orders')
        .select('total_amount, discount_amount, coupon_discount_amount, tax_amount, delivery_fee, final_amount, selected_coupon_id, selected_points')
        .eq('id', orderId)
        .maybeSingle()
      orderData = o as OrderData | null
    }
  }

  // 2026-08-21(TASK.md "예약 결제·계약서명 순서 재설계" Phase C, GATE B Q1): 쿠폰/포인트
  // 선택 UI가 cart 체크아웃(1단계)에서 이 계약서명 페이지(3단계, 결제mock 트리거 직전)로
  // 이동했다 — cart/+page.server.ts의 조회·필터 로직과 동일 원칙(등급·기간·소진한도 검증)을
  // 그대로 적용한다. 이 페이지는 비로그인 토큰 기반 화면이라 세션이 아닌 reservation.user_id
  // 기준으로 조회한다.
  type RawUserCouponRow = {
    id: string
    coupon_id: string | null
    used_at: string | null
    used_count: number
    first_viewed_at: string | null
    coupons: {
      id: string
      code: string | null
      type: string
      discount_type: string
      discount_value: number
      description: string | null
      is_active: boolean
      deleted_at: string | null
      valid_from: string | null
      valid_until: string | null
      validity_type: string
      valid_days: number | null
      user_grade_required: string | null
      usage_limit: number
      usage_count: number
      total_usage_limit: number | null
      // 7개 자격조건 (Migration 348)
      min_purchase_amount:  number
      min_rental_amount:    number
      min_rental_days:      number
      is_first_rental_only: boolean
      is_student_only:      boolean
      is_subscription_only: boolean
      is_walk_in_only:      boolean
      // 2026-09-21 추가: 1인당 사용 한도 + 적용 카테고리
      per_user_limit:        number
      applicable_categories: string[] | null
    } | null
  }
  let userCoupons: RawUserCouponRow[] = []
  let userPoints = 0

  if (reservation?.user_id) {
    const [profileResult, couponResult] = await Promise.all([
      admin
        .from('user_profiles')
        .select('membership_grade, points')
        .eq('id', reservation.user_id)
        .maybeSingle(),
      admin
        .from('user_coupons')
        .select(`id, coupon_id, used_at, used_count, first_viewed_at,
          coupons(
            id, code, type, discount_type, discount_value, description,
            is_active, deleted_at, valid_from, valid_until, validity_type, valid_days,
            user_grade_required, usage_limit, usage_count, total_usage_limit,
            min_purchase_amount, min_rental_amount, min_rental_days,
            is_first_rental_only, is_student_only, is_subscription_only, is_walk_in_only,
            per_user_limit, applicable_categories
          )`)
        .eq('user_id', reservation.user_id)
        .is('revoked_at', null),
      // 사용한 쿠폰도 함께 가져와 1인당 사용 횟수(per_user_limit) 소진 여부를 아래에서 판정한다 (Migration 623)
    ])

    // 적용 카테고리 검증용 — 이 계약서에 연결된 예약 1건의 상품 카테고리
    const reservationProductCategory = (signing.contracts as unknown as {
      rental_reservations: { products: { category?: string | null } | null } | null
    } | null)?.rental_reservations?.products?.category ?? null
    const contractCartCategories = reservationProductCategory ? [reservationProductCategory] : null

    const memberGrade = (profileResult.data as { membership_grade?: string | null } | null)?.membership_grade ?? null
    userPoints = (profileResult.data as { points?: number } | null)?.points ?? 0

    const now = new Date().toISOString()
    // 1차 필터: 기본 날짜·등급·소진한도
    const basicFiltered = ((couponResult.data ?? []) as unknown as RawUserCouponRow[]).filter((uc) => {
      const c = uc.coupons
      if (!c) return false
      if (!c.is_active) return false
      if (c.deleted_at) return false
      if (c.valid_from && c.valid_from > now) return false
      if (c.validity_type === 'relative_days') {
        const fva = uc.first_viewed_at
        if (fva !== null && c.valid_days !== null) {
          const expiry = new Date(new Date(fva).getTime() + c.valid_days * 86400_000)
          if (expiry.toISOString() < now) return false
        }
      } else {
        if (c.valid_until && c.valid_until < now) return false
      }
      // 필수 회원 분류(general/student/subscriber) 판정은 학생·구독 여부를 조회한 뒤 아래 2차 필터에서 수행
      // 1인당 사용 횟수 소진(Migration 623) — 0=무제한, N=N번 사용하면 제외. (총 발행 개수는 발급 단계에서만 집행)
      if (isUserCouponExhausted(uc.used_at, uc.used_count, c.per_user_limit)) return false
      if (c.usage_limit > 0 && c.usage_count >= c.usage_limit) return false
      return true
    })

    // 2차 필터: 7개 자격조건 (Migration 348 서버사이드 방어)
    // 계약서 화면에서는 orders.total_amount를 orderAmount로, 예약 1건의 방문여부를 allWalkIn으로 사용
    const contractOrderAmount = (orderData?.total_amount ?? 0) > 0 ? (orderData?.total_amount ?? null) : null
    const contractPickup = (signing.contracts as unknown as {
      rental_reservations: { pickup_method?: string | null } | null
    } | null)?.rental_reservations?.pickup_method ?? null
    const contractRsvStart = (signing.contracts as unknown as {
      rental_reservations: { start_date?: string | null; end_date?: string | null } | null
    } | null)?.rental_reservations
    const contractDays = (contractRsvStart?.start_date && contractRsvStart?.end_date)
      ? Math.round((new Date(contractRsvStart.end_date).getTime() - new Date(contractRsvStart.start_date).getTime()) / 86400000) + 1
      : null

    // 첫 대여 / 학생 / 구독자 컨텍스트는 reservation.user_id 기준으로 별도 조회
    let contractIsFirstRental   = false
    let contractIsStudent       = false
    let contractHasSubscription = false
    if (reservation?.user_id) {
      // ⚠️ rental_reservations에는 deleted_at 컬럼이 없고, 구독 테이블명은 subscriptions가
      // 아니라 user_subscriptions(이 테이블도 deleted_at 없음) — use_coupon RPC(Migration 348)
      // 재검증 때 발견한 것과 동일한 실수라 여기서도 함께 교정(cart/+page.server.ts와 통일)
      const [firstRentalRes, studentRes, subRes] = await Promise.all([
        admin.from('rental_reservations').select('id')
          .eq('user_id', reservation.user_id)
          .not('status', 'in', '("hold","draft","cancelled","expired")')
          .limit(1),
        admin.from('user_profiles').select('is_student, legacy_purchase_count')
          .eq('id', reservation.user_id).maybeSingle(),
        admin.from('user_subscriptions').select('id')
          .eq('user_id', reservation.user_id).eq('status', 'active').limit(1),
      ])
      contractIsFirstRental   = isFirstRentalUser(firstRentalRes.data?.length ?? 0, (studentRes.data as { legacy_purchase_count?: number | null } | null)?.legacy_purchase_count)
      contractIsStudent       = (studentRes.data as { is_student?: boolean | null } | null)?.is_student === true
      contractHasSubscription = (subRes.data?.length ?? 0) > 0
    }

    userCoupons = basicFiltered.filter((uc) => {
      const c = uc.coupons
      if (c && c.user_grade_required && !matchesUserGradeRequired(c.user_grade_required, {
        isStudent: contractIsStudent, membershipGrade: memberGrade, hasActiveSubscription: contractHasSubscription,
      })) return false
      if (!c) return false
      return isCouponEligible(
        {
          min_purchase_amount:  c.min_purchase_amount,
          min_rental_amount:    c.min_rental_amount,
          min_rental_days:      c.min_rental_days,
          is_first_rental_only: c.is_first_rental_only,
          is_student_only:      c.is_student_only,
          is_subscription_only: c.is_subscription_only,
          is_walk_in_only:      c.is_walk_in_only,
          per_user_limit:       c.per_user_limit,
          type:                 c.type,
          applicable_categories: c.applicable_categories,
        },
        {
          orderAmount:          contractOrderAmount,
          minRentalDaysInOrder: contractDays,
          allWalkIn:            contractPickup !== null ? contractPickup === 'visit' : null,
          isFirstRental:        contractIsFirstRental,
          isStudent:            contractIsStudent,
          hasActiveSubscription: contractHasSubscription,
          usedCountForCoupon:   userCouponUsedCount(uc.used_at, uc.used_count),
          cartCategories:       contractCartCategories,
        },
      ).ok
    })
  }

  // 2026-08-24: 장바구니(1단계)에서 고른 쿠폰/포인트(orders.selected_coupon_id/selected_points,
  // Migration 340)를 이 페이지의 초기 선택값으로 반영 — 카트 제출 이후 쿠폰이 만료/소진되는
  // 등 더 이상 유효하지 않을 수 있어, 위에서 이미 검증·필터링된 userCoupons 목록에 실제로
  // 남아있는 경우에만 그대로 사용하고, 그렇지 않으면 미선택으로 되돌린다(무효 쿠폰 미리선택
  // 방지). 포인트도 그사이 잔액이 줄었을 수 있어 현재 userPoints로 재클램프.
  // 다중쿠폰 주문은 create_reservation_order(Migration #533)가 orders.selected_coupon_id를 항상
  // NULL로 남기고 실제 선택값은 order_coupons(Migration #531)에만 저장한다 — order_coupons를 우선
  // 조회하고, 비어있을 때만(레거시 단일값 주문 보호) selected_coupon_id로 폴백한다.
  let orderCouponIds: string[] = []
  if (orderId) {
    const { data: ocRows } = await admin
      .from('order_coupons')
      .select('user_coupon_id')
      .eq('order_id', orderId)
    orderCouponIds = ((ocRows ?? []) as { user_coupon_id: string }[]).map((r) => r.user_coupon_id)
  }
  const rawPreselectedCouponIds = orderCouponIds.length > 0
    ? orderCouponIds
    : (orderData?.selected_coupon_id ? [orderData.selected_coupon_id] : [])
  const preselectedCouponIds = rawPreselectedCouponIds.filter((id) => userCoupons.some((uc) => uc.id === id))
  const preselectedPoints = Math.max(0, Math.min(orderData?.selected_points ?? 0, userPoints))

  // '서비스 기본 정보'(Migration #566) — canvas 모드 substitutionMap의 임대인 4개 변수 소스.
  // html 모드는 발행 시점(CMS contract-data API)에 이미 치환된 html_document를 그대로
  // 렌더링하므로 이 값이 불필요하지만, canvas 모드 템플릿이 {{임대인...}}을 바인딩할 수도
  // 있어 일관되게 함께 내려준다(실패해도 fail-soft로 빈 값).
  const serviceInfo = await getServiceInfoSettings(admin)

  // 2026-10-06(법적 증빙 강화): 서명 화면에서 고객이 열람·수령 확인하는 서비스이용정책·환불규정·
  // 개인정보처리방침 원문. 서명 시 서버가 같은 테이블을 다시 읽어 스냅샷·해시를 남기므로(sign API)
  // 화면 표시용일 뿐 증빙의 근거는 서버 값이다. 이미 서명된 건은 필요 없어 조회하지 않는다.
  let policyTexts: { terms: string; refund: string; privacy: string } = { terms: '', refund: '', privacy: '' }
  if (!signing.signed_at) {
    const { data: policyRow } = await admin
      .from('rental_policy_settings')
      .select('terms_text, refund_text, privacy_text')
      .limit(1)
      .maybeSingle()
    policyTexts = {
      terms:   (policyRow?.terms_text as string | null)   ?? '',
      refund:  (policyRow?.refund_text as string | null)  ?? '',
      privacy: (policyRow?.privacy_text as string | null) ?? '',
    }
  }

  return {
    signing,
    customer,
    policyTexts,
    issuerSignatures,
    shippingAddress,
    orderData,
    serviceInfo,
    userCoupons,
    userPoints,
    preselectedCouponIds,
    preselectedPoints,
    // EC-1 방어(위 참고) — 이미 서명된 상태(결제만 남음)로 재진입했음을 +page.svelte에 알려
    // 서명 UI 대신 결제 단계를 바로 렌더링하게 한다.
    alreadySigned: !!signing.signed_at,
    adminPreview,
  }
}
