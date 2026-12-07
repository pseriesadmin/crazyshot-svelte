import { redirect } from '@sveltejs/kit'
import { loadBadgeCouponIds, markBadgeLinkedCoupons } from '$lib/server/productBadges'
import { isFirstRentalUser } from '$lib/server/coupons/firstRental'
import { createClient } from '@supabase/supabase-js'
import { env } from '$env/dynamic/private'
import { getSupabaseUrl } from '$lib/env/supabasePublic'
import { buildOptionLinkFlagIndex, optionLinkFlagsFor, type OptionLinkRow } from '$lib/utils/cartOptionLinkFlags'
import { isRealMemberSession } from '$lib/utils/authGuard'
import { loadCourierClosedDates } from '$lib/server/courierClosedDates'
import { isCouponUserEligible, matchesUserGradeRequired } from '$lib/server/coupons/couponEligibility'
import { isUserCouponExhausted, userCouponUsedCount } from '$lib/utils/couponUsage'
import { groupCartLineItems } from '$lib/utils/cartLineGrouping'
import { resolveParentProductId } from '$lib/services/reservationHelper'
import { resolveParentProductFields, createParentReadClient, PARENT_DISPLAY_FIELDS } from '$lib/server/products/resolveParentProductFields'
import { getDocGateStatus, docLandingKind, type DocGateRow } from '$lib/utils/docApproval'
import { loadPointUseRules } from '$lib/server/pointUseSettings'
import type { PageServerLoad } from './$types'
import type { SupabaseClient } from '@supabase/supabase-js'
import { attachZipRanges } from '$lib/utils/deliveryArea'
import { loadOptionBundleComponents } from '$lib/server/products/optionBundleComponents'
import { parseEditParam, loadCartEditContext, excludeSubmittedReservations, editRedirectLocation, type CartEditContext } from '$lib/server/cartEditLoader'

// database.ts에 rental_guide_settings 미등록 상태 — cms/set/rental/+page.server.ts와 동일 패턴
// (generate_typescript_types 이후 제거)
function untypedFrom(sb: SupabaseClient, table: string) {
  return (sb as unknown as { from: (t: string) => ReturnType<SupabaseClient['from']> }).from(table)
}

export const load: PageServerLoad = async ({ locals, url }) => {
  const supabase = locals.supabase

  // 2026-10-09(Stephen 지시 — 플로팅 메뉴에서 장바구니 도착이 느림): 아래 공개 설정 조회 8개와 세션 확인은 서로 의존하지 않는데
  // 하나씩 순서대로 기다려 DB 왕복이 누적(비로그인 기준 0.56~0.76s)되고 있었다 — 동시에 시작해 가장 느린 1건 시간만 걸리게 한다.
  // 각 결과의 가공·사용은 아래 원래 자리에서 그대로(조회 내용·옵션·결과 처리 변경 없음). 조회 실패 시 data를 무시하던 동작도 동일.
  const [
    deliveryOptionsRes,
    pickupPointsRes,
    courierClosedDates,
    guideRes,
    cutoffGuideRes,
    consentItemsRes,
    shippingSettingsRes,
    discountTiersRes,
    deliveryAreasRes,
    zipRangesRes,
    sessionRes,
  ] = await Promise.all([
    supabase
      .from('rental_method_options')
      .select('id, method_key, name, deadline_time, return_deadline_time, display_order, is_bulk_delivery, is_courier_dependent, is_delivery_type')
      .eq('is_active', true)
      .is('deleted_at', null)
      .order('display_order', { ascending: true }),
    supabase
      .from('pickup_points')
      .select('id, name, address, phone')
      .eq('is_active', true)
      .is('deleted_at', null)
      .order('created_at', { ascending: true }),
    loadCourierClosedDates(supabase),
    untypedFrom(supabase, 'rental_guide_settings')
      .select('guide_text')
      .limit(1)
      .single(),
    untypedFrom(supabase, 'delivery_cutoff_settings')
      .select('holiday_guide_text')
      .limit(1)
      .single(),
    untypedFrom(supabase, 'rental_consent_items')
      .select('id, content, display_order')
      .eq('is_active', true)
      .is('deleted_at', null)
      .order('display_order', { ascending: true }),
    untypedFrom(supabase, 'rental_shipping_settings')
      .select('enable_round_trip, round_trip_fee, enable_delivery, delivery_fee, enable_return, return_fee, shipping_guide, locker_guide_text, max_rental_days')
      .limit(1)
      .single(),
    untypedFrom(supabase, 'delivery_fee_discount_tiers')
      .select('min_rental_amount, condition_types, discount_rate')
      .eq('is_active', true)
      .is('deleted_at', null)
      .order('min_rental_amount', { ascending: true }),
    // 배송 허용지역(/cms/set/rental "배송지역 관리정보") — 1건 이상이면 배송형 수령·반납 주소 제한, 0건이면 제한 없음
    untypedFrom(supabase, 'delivery_service_areas')
      .select('sido, sigungu')
      .is('deleted_at', null),
    // 두발히어로 배송 가능 우편번호 구간(Migration #703) — 허용지역 안에서도 배송 가능한 동네(우편번호)만 통과시키는 정밀 판정용
    (supabase as unknown as { rpc: (fn: string) => Promise<{ data: unknown }> }).rpc('get_delivery_zip_ranges'),
    locals.safeGetSession(),
  ])
  const deliveryAreas = attachZipRanges(
    ((deliveryAreasRes as { data: Array<{ sido: string; sigungu: string | null }> | null }).data ?? []),
    ((zipRangesRes as { data: Array<{ sido: string; sigungu: string; range_start: number; range_end: number }> | null }).data ?? []),
  )

  // 배송 방식 옵션 — 세션 불필요, 모든 사용자에게 제공
  const deliveryOptionsData = deliveryOptionsRes.data
  const deliveryOptions = (deliveryOptionsData ?? []) as DeliveryOptionRow[]

  // 방문대여 지점 — 세션 불필요, 모든 사용자에게 제공(deliveryOptions와 동일 패턴).
  // 상품별 허용 지점(allowed_pickup_ids) 교집합 필터링은 클라이언트에서 수행(deliveryTabs와 동일 원칙)
  const pickupPointsData = pickupPointsRes.data
  const pickupPoints = (pickupPointsData ?? []) as PickupPointRow[]

  // 택배 휴무일 캘린더 제어(2026-08-24) — 마스터 토글 OFF면 완전히 스킵(빈 배열),
  // ON이면 활성 토글에 해당하는 휴무일자만 모아 courierClosedDates로 전달.
  // isDeliveryLocked(delivery/crazydelivery) 방식일 때만 클라이언트에서 실제로 적용됨.
  // (courierClosedDates는 위 선행 동시 조회에서 이미 확보)

  // 공통 대여 안내문(/cms/set/rental "공통 대여 안내문") — 이용안내 모달 내용, 세션 불필요
  const guideData = guideRes.data
  const rentalGuideText = (guideData as { guide_text?: string } | null)?.guide_text ?? ''

  // 배송 휴무일 안내 스크립트(/cms/set/rental "휴무일 제어 옵션" 하위, 2026-09-16 신설) —
  // 자동연장이 발생했을 때 카트 달력 하단에 노출. rentalGuideText와 동일 패턴(세션 불필요,
  // 독립 조회). loadCourierClosedDates()(휴무일 Set 계산 전용 유틸)의 책임을 넘어서는
  // 확장이라 그 함수에 합치지 않고 여기서 별도 조회한다(싱글톤 행 조회라 비용 무시 가능).
  const cutoffGuideData = cutoffGuideRes.data
  const holidayGuideText = (cutoffGuideData as { holiday_guide_text?: string } | null)?.holiday_guide_text ?? ''

  // 필수 동의문 항목(/cms/set/rental "필수 동의문 항목") — 체크아웃 진행 전 고객이 개별로
  // 확인·체크해야 하는 항목 목록. 세션 불필요, 공개 조회(rentalGuideText와 동일 패턴).
  // 2026-08-30: 등록 UI만 있고 카트/체크아웃 어디서도 조회되지 않던 공백을 감사로 발견해 연결.
  const consentItemsData = consentItemsRes.data
  const consentItems = (consentItemsData ?? []) as Array<{ id: string; content: string; display_order: number }>

  // 배송비(왕복/배송/반납요금) — CMS "/cms/set/rental > 배송적용옵션"에서 설정한 전역 요금.
  // 상품상세(products/[id])의 "예상 배송비" 안내와 동일 테이블·동일 select — 실제 가격 계산은
  // 상품별 shipping_round_trip/delivery/return 플래그(products 테이블) × 수령·반납 방식이
  // 실제 배송(is_bulk_delivery)인지를 클라이언트에서 조합해 판정한다(2026-08-25 — 그동안
  // rental_method_options.fee_amount(전부 0)만 보고 있어 "무료"로 잘못 표시되던 결함 수정).
  // 2026-08-30: CMS에 fee_amount 입력 UI 자체가 없어 항상 0으로 방치되던 죽은 코드 경로를
  // 감사(RSC-C3)로 발견 — rental_method_options의 fee_amount/is_free_for_top_grade select·
  // 사용을 완전히 제거하고 이 테이블(rental_shipping_settings)만으로 배송비를 계산.
  const shippingSettingsData = shippingSettingsRes.data
  const shippingSettings = shippingSettingsData as {
    enable_round_trip: boolean
    round_trip_fee: number | null
    enable_delivery: boolean
    delivery_fee: number | null
    enable_return: boolean
    return_fee: number | null
    shipping_guide: string | null
    locker_guide_text: string | null
    max_rental_days: number | null
  } | null

  // 배송료 우대설정(/cms/set/rental "배송료 우대설정") — 조건 만족 시 배송비 할인 조합(최대
  // 5개). 세션 무관, 공개 조회(deliveryOptions/shippingSettings와 동일 패턴).
  const discountTiersData = discountTiersRes.data
  const discountTiers = (discountTiersData ?? []) as Array<{
    min_rental_amount: number
    condition_types: Array<'long_term_rental' | 'sale_only_purchase' | 'rental_item'>
    discount_rate: number
  }>

  const { session } = sessionRes

  // 장바구니는 가입 완료 계정만 접근 가능 (2026-08-18) — 비회원·익명세션은 /account와
  // 동일하게 로그인 화면으로 리다이렉트한다. 예약(hold/draft)이 실제로 존재하려면 이미
  // 상품상세 예약 게이트를 통과한 실회원이어야 하므로, 여기 도달하는 비회원은 애초에
  // 담긴 항목이 없는 빈 장바구니를 볼 이유도 없다.
  if (!session || !isRealMemberSession(session)) {
    throw redirect(303, '/auth/login?redirect=/cart')
  }

  // 예약정보 수정 모드(/cart?edit=<예약 id>) — 수정 가능 여부는 DB 판정(get_reservation_edit_state)만 쓴다.
  // 불가·타인 주문·조회 오류는 전부 마이페이지 목록으로 돌려보내며 사유 코드를 editError 로 전달한다. edit 가 없으면 아래는 전혀 실행되지 않는다.
  let editContext: CartEditContext | null = null
  const editParam = parseEditParam(url.searchParams.get('edit'))
  if (editParam.present) {
    if (editParam.id === null) throw redirect(303, editRedirectLocation('BAD_REQUEST'))
    const editResult = await loadCartEditContext(supabase, session.user.id, editParam.id)
    if (!editResult.ok) throw redirect(303, editRedirectLocation(editResult.reason))
    editContext = editResult
  }

  const FIRST_RENTAL_EXCLUDE = ['hold', 'draft', 'cancelled', 'expired'] as const

  // relative_days 쿠폰: 장바구니 진입 시 아직 first_viewed_at이 없는 쿠폰에 현재 시각을 기록.
  // Promise.all보다 먼저 호출해야 이후 SELECT에서 방금 기록된 first_viewed_at을 읽을 수 있다.
  // 오류가 나도 나머지 흐름을 막지 않는다(fail-soft).
  // mark_coupons_first_viewed는 Migration #518 신규 RPC — 타입 재생성 전까지 캐스트 사용.
  // 2026-09-21(긴급 수정) — supabase.rpc(...)가 반환하는 PostgrestFilterBuilder는
  // .catch 메서드를 직접 노출하지 않아 "supabase.rpc(...).catch is not a function"
  // TypeError로 /cart 전체가 500 오류를 내고 있었다(사용자 실보고로 발견). 페일소프트
  // 의도(RPC 실패해도 카트 진입은 막지 않음)는 try/await로 그대로 유지하고, .catch()
  // 체이닝만 제거.
  type RpcCallable = (name: string, args: Record<string, string>) => Promise<unknown>
  try {
    await (supabase.rpc as unknown as RpcCallable)(
      'mark_coupons_first_viewed', { p_user_id: session.user.id }
    )
  } catch {
    // fail-soft — RPC(마이그레이션 미적용 등)가 실패해도 나머지 카트 로드 흐름은 계속 진행
  }

  const [cartResult, profileResult, couponResult, addressResult, firstRentalResult, studentResult, subscriptionResult] = await Promise.all([
    supabase
      .from('rental_reservations')
      .select('id, product_id, start_date, end_date, status, pickup_method, return_method, pickup_time, return_time, duration_type')
      .eq('user_id', session.user.id)
      .in('status', ['hold', 'draft'])
      .order('created_at', { ascending: false }),

    supabase
      .from('user_profiles')
      .select('membership_grade, credit_score, points, full_name, phone, email, identity_doc_url, identity_type, identity_verified_at, identity_approved_at, foreign_doc_url, foreign_doc_urls, foreign_type, foreign_verified_at, foreign_approved_at')
      .eq('id', session.user.id)
      .maybeSingle(),

    supabase
      .from('user_coupons')
      .select(`id, coupon_id, used_at, used_count, first_viewed_at,
        coupons(
          id, code, type, discount_type, discount_value, display_name, allow_stacking, allow_coupon_stacking, discount_scope,
          is_active, deleted_at, valid_from, valid_until, validity_type, valid_days,
          user_grade_required, usage_limit, usage_count, total_usage_limit,
          is_first_rental_only, is_student_only, is_subscription_only, is_walk_in_only,
          min_purchase_amount, min_rental_amount, min_rental_days,
          per_user_limit, applicable_categories, max_discount_amount, allow_with_points,
          applies_to_rental, applies_to_sale
        )`)
      .eq('user_id', session.user.id)
      .is('revoked_at', null),
    // 사용한 쿠폰도 함께 가져와 1인당 사용 횟수(per_user_limit) 소진 여부를 아래에서 판정한다
    // (Migration 623 — 0=무제한이면 한 번 썼어도 계속 노출, N이면 N번 쓴 뒤 제외)

    // "회원정보 반영" 체크박스 활성화 판단 + 실제 자동채움용 — 기본 배송지(is_default) 우선,
    // 없으면 등록순 첫 배송지
    supabase
      .from('user_shipping_addresses')
      .select('road_address, detail_address, postal_code')
      .eq('user_id', session.user.id)
      .order('is_default', { ascending: false })
      .order('sort_order', { ascending: true })
      .limit(1),

    // 쿠폰 7개 자격조건 中 사용자의존 조건 — Q2/학생/구독 (order-context 불필요)
    // Q2: rental_reservations 직접 조회, rental_count 컬럼 사용 금지 (products.md §2 동일 원칙)
    // ⚠️ rental_reservations에는 deleted_at 컬럼이 없음(Migration 348 적용 전 재검증으로 발견,
    // use_coupon RPC와 동일한 실수 — 여기서도 함께 수정) — 조건에서 제외
    supabase
      .from('rental_reservations')
      .select('id')
      .eq('user_id', session.user.id)
      .not('status', 'in', `(${FIRST_RENTAL_EXCLUDE.map(s => `"${s}"`).join(',')})`)
      .limit(1),

    supabase
      .from('user_profiles')
      .select('is_student, legacy_purchase_count')
      .eq('id', session.user.id)
      .maybeSingle(),

    // 실제 구독 테이블명은 subscriptions가 아니라 user_subscriptions이고, 이 테이블에도
    // deleted_at 컬럼이 없음(status CHECK 제약이 'active'/'cancelled'/'expired'만 허용) —
    // use_coupon RPC(Migration 348)와 동일하게 교정
    // plan_id도 함께 조회 — 적립 예정 포인트 표시에 구독상품별 "더블 적립" 보너스율을
    // 반영하려면 어느 구독상품에 가입했는지 알아야 한다(award_rental_complete_points와 동일 판별 조건).
    supabase
      .from('user_subscriptions')
      .select('id, plan_id')
      .eq('user_id', session.user.id)
      .eq('status', 'active')
      .order('started_at', { ascending: false })
      .limit(1),
  ])

  const addressRows = (addressResult.data ?? []) as Array<{ road_address: string | null; detail_address: string | null; postal_code: string | null }>
  const hasUserAddress = addressRows.some(row => !!row.road_address)
  const primaryAddress = addressRows.find(row => !!row.road_address) ?? null

  // ── 쿠폰 1차 필터 (기본 조건 — 날짜·등급·소진한도) ──────────────────────────
  // 7개 자격조건(order-dependent/user-dependent) 2차 필터는 calcTotal 확정 후 적용
  const now = new Date().toISOString()
  const memberGrade = (profileResult.data as ProfileRow | null)?.membership_grade ?? null
  // 필수 회원 분류(general/student/subscriber, Migration #528) 판정용 — 과거엔 membership_grade와 직접
  // 비교해 분류가 설정된 쿠폰이 항상 제외되던 결함이 있었다(2026-10-01 교정)
  const gradeUser = {
    isStudent: (studentResult.data as { is_student?: boolean | null } | null)?.is_student === true,
    membershipGrade: memberGrade,
    hasActiveSubscription: (subscriptionResult.data?.length ?? 0) > 0,
  }

  const basicFilteredCoupons = ((couponResult.data ?? []) as RawUserCouponRow[]).filter(uc => {
    const c = uc.coupons
    if (!c) return false
    if (!c.is_active) return false
    if (c.deleted_at) return false
    if (c.valid_from && c.valid_from > now) return false
    // relative_days 만료 체크: first_viewed_at + valid_days < now → 만료
    // first_viewed_at이 NULL이면 카운트다운 미시작 → 만료 없음(unlimited 취급)
    if (c.validity_type === 'relative_days') {
      const fva = uc.first_viewed_at
      if (fva !== null && c.valid_days !== null) {
        const expiry = new Date(new Date(fva).getTime() + c.valid_days * 86400_000)
        if (expiry.toISOString() < now) return false
      }
    } else {
      if (c.valid_until && c.valid_until < now) return false
    }
    // 등급 조건: user_grade_required가 설정된 쿠폰은 회원 등급 일치 필수
    if (c.user_grade_required && !matchesUserGradeRequired(c.user_grade_required, gradeUser)) return false
    // 1인당 사용 횟수 소진(Migration 623) — 0=무제한, N=N번 사용하면 장바구니 목록에서 제외
    if (isUserCouponExhausted(uc.used_at, uc.used_count, c.per_user_limit)) return false
    // (총 발행 개수 total_usage_limit는 "배포 중단"용이라 장바구니 노출과 무관 — 발급 단계(user_coupons 트리거)에서만 집행)
    // 개별 사용 한도 소진
    if (c.usage_limit > 0 && c.usage_count >= c.usage_limit) return false
    return true
  })

  const rawReservationsUnfiltered = (cartResult.data ?? []) as ReservationRow[]

  // 2026-09-10 결함 수정: "예약신청완료" 제출 후에도 rental_reservations.status는 여전히
  // 'hold'로 남는다(rental-lifecycle.md — 계약서명+결제가 둘 다 끝나야 confirmed로 전환,
  // hold가 "장바구니 담기"와 "제출완료·계약대기" 두 상태를 모두 가리키는 알려진 설계
  // 공백). status만으로 카트 노출 여부를 걸러 이미 제출 완료된 예약까지 계속 재노출되던
  // 버그 — 제출 시점(create-order API → create_reservation_order RPC)에 생성되는
  // order_items 연결 여부로 "이미 제출됨"을 구분해 제외한다. 제출 완료 건의 수정은
  // /account/rental/[id]("예약신청수정" 버튼)에서만 하는 것이 정규 경로 — 카트는 "아직
  // 제출 전" hold/draft만 보여준다.
  let rawReservations = rawReservationsUnfiltered
  if (rawReservationsUnfiltered.length > 0) {
    const { data: linkedOrderItems } = await supabase
      .from('order_items')
      .select('reservation_id')
      .in('reservation_id', rawReservationsUnfiltered.map(r => r.id))
    const alreadySubmittedIds = new Set(
      ((linkedOrderItems ?? []) as Array<{ reservation_id: number | string }>)
        .map(row => String(row.reservation_id))
    )
    // 수정 모드에서는 수정 대상 주문의 예약만 면제(editContext 가 없으면 기존 동작 그대로)
    rawReservations = excludeSubmittedReservations(
      rawReservationsUnfiltered,
      alreadySubmittedIds,
      new Set(editContext?.editOrderReservationIds ?? []),
    )
  }
  // id는 Stage DB bigint이지만 CalculateCartTotalArgs는 string[] — String() 변환으로 호환
  const reservationIds  = rawReservations.map(r => String(r.id))

  let serverProducts: ProductRow[] = []
  let cartProducts:   ProductRow[] = []   // 예약 순서대로 정렬된 카드용 상품 (하위호환)
  let cartLineItems:  CartLineItem[] = []
  let cartLineGroups: ReturnType<typeof groupCartLineItems> = []
  const availableStock: Record<string, number> = {}
  // 옵션으로 담긴 결합상품의 구성상품(펼침 표시 전용)
  let optionBundleComponents: Awaited<ReturnType<typeof loadOptionBundleComponents>> = {}
  let productPriceRules: Record<string, { price12h: number | null; price24h: number | null; deposit: number | null }> = {}
  let calcTotal = 0, calcDiscount = 0, calcFinal = 0, depositTotal = 0

  if (rawReservations.length > 0) {
    // rental_reservations.product_id는 예약 시 배정된 자식 상품(재고 유닛)의 UUID를 직접 보관
    // (create_hold_reservation RPC 참조) — products RLS는 status='active' 기준이라 일반 세션으로도 조회 가능
    const productIds = [...new Set(rawReservations.map(r => r.product_id).filter((id): id is string => id != null))]
    const reservationIdsRaw = rawReservations.map(r => r.id)
    const [productsResult, priceRulesResult, optionsResult] = await Promise.all([
      productIds.length > 0
        ? supabase
            .from('products')
            .select('id, name, category, brand, slug, image_urls, is_active, created_at, updated_at, deleted_at, allowed_method_ids, allowed_pickup_ids, parent_product_id, shipping_round_trip, shipping_delivery, shipping_return, sale_only, sale_price, price_display_mode')
            .in('id', productIds)
        : Promise.resolve({ data: [] as ProductRow[] }),
      productIds.length > 0
        ? supabase
            .from('price_rules')
            .select('product_id, duration_type, price, deposit_amount')
            .in('product_id', productIds)
            .in('duration_type', ['12h', '24h'])
            // 활성·미삭제 요금만(2026-09-30) — 삭제된 요금이 화면·청구에 남는 것을 막는다.
            // 서버 compute_reservation_line_amount(Migration 584)와 동일 기준. 상세·목록·홈과도 동일.
            .eq('is_active', true)
            .is('deleted_at', null)
        : Promise.resolve({ data: [] as Array<{ product_id: string; duration_type: string; price: number; deposit_amount: number | null }> }),
      // 옵션상품 + 수량 (Migration 176 reservation_options) — 상품 상세에서 선택한 옵션이 카드에 노출되도록
      supabase
        .from('reservation_options')
        .select('reservation_id, option_product_id, option_name, qty, unit_price')
        .in('reservation_id', reservationIdsRaw),
    ])
    serverProducts = (productsResult.data ?? []) as ProductRow[]

    // 대여방식(allowed_method_ids)·방문지점(allowed_pickup_ids)·배송옵션(shipping_round_trip/
    // delivery/return)은 CMS 대여정책 탭이 부모 상품에만 설정되는 필드(products.md §4-1 —
    // "rental" 탭은 부모 전용) — 예약에 배정된 자식 재고 유닛은 이 값들이 항상 비어있거나(배열)
    // null(배송옵션)이므로, parent_product_id가 있는 자식은 항상 부모 상품의 설정을 대신
    // 조회해 채운다.
    const parentIdsNeeded = [...new Set(
      serverProducts
        .filter(p => p.parent_product_id)
        .map(p => p.parent_product_id as string)
    )]
    // 부모 값은 서비스 클라이언트로 읽는다 — 고객 세션(RLS)은 노출 OFF·삭제된 부모를 읽지 못하는데, 새 재고(자식)는 판매전용·이미지 등을
    // 복사해 갖고 있지 않아(Phase 5) 폴백이 먹지 않는다. 서버(DB 함수)는 부모를 정상으로 읽으므로 화면·서버 판정이 어긋나지 않게 한다.
    const parentReadClient = createParentReadClient()
    if (parentIdsNeeded.length > 0) {
      const { data: parentRows } = await parentReadClient
        .from('products')
        .select('id, allowed_method_ids, allowed_pickup_ids, shipping_round_trip, shipping_delivery, shipping_return, sale_only, sale_price, price_display_mode')
        .in('id', parentIdsNeeded)
      const parentRowsTyped = (parentRows ?? []) as Array<{
        id: string
        allowed_method_ids: string[] | null
        allowed_pickup_ids: string[] | null
        shipping_round_trip: boolean | null
        shipping_delivery: boolean | null
        shipping_return: boolean | null
        sale_only: boolean | null
        sale_price: number | null
        price_display_mode: string | null
      }>
      const parentMethodMap = new Map(parentRowsTyped.map(p => [p.id, p.allowed_method_ids ?? []]))
      const parentPickupMap = new Map(parentRowsTyped.map(p => [p.id, p.allowed_pickup_ids ?? []]))
      const parentShippingMap = new Map(parentRowsTyped.map(p => [p.id, p]))
      serverProducts = serverProducts.map(p => {
        if (!p.parent_product_id) return p
        const next = { ...p }
        if (!p.allowed_method_ids || p.allowed_method_ids.length === 0) {
          next.allowed_method_ids = parentMethodMap.get(p.parent_product_id) ?? p.allowed_method_ids
        }
        if (!p.allowed_pickup_ids || p.allowed_pickup_ids.length === 0) {
          next.allowed_pickup_ids = parentPickupMap.get(p.parent_product_id) ?? p.allowed_pickup_ids
        }
        const parentShipping = parentShippingMap.get(p.parent_product_id)
        if (parentShipping) {
          next.shipping_round_trip = parentShipping.shipping_round_trip
          next.shipping_delivery   = parentShipping.shipping_delivery
          next.shipping_return     = parentShipping.shipping_return
          next.sale_only           = parentShipping.sale_only
          next.sale_price          = parentShipping.sale_price
          next.price_display_mode  = parentShipping.price_display_mode
        }
        return next
      })
    }

    // 표시·분류 값(이름·브랜드·분류·슬러그·이미지)도 부모 우선으로 해석 — 자식 재고에 복사된 옛 값 대신 부모 값을 쓴다
    // (쿠폰 카테고리 판정은 서버 _validate_and_consume_coupon과 같은 기준 — Migration #654)
    serverProducts = await resolveParentProductFields(parentReadClient, serverProducts, PARENT_DISPLAY_FIELDS)

    for (const row of (priceRulesResult.data ?? []) as Array<{ product_id: string; duration_type: string; price: number; deposit_amount: number | null }>) {
      const entry = productPriceRules[row.product_id] ?? { price12h: null, price24h: null, deposit: null }
      if (row.duration_type === '12h') entry.price12h = row.price
      if (row.duration_type === '24h') { entry.price24h = row.price; entry.deposit = row.deposit_amount }
      productPriceRules[row.product_id] = entry
    }

    const optionRows = (optionsResult.data ?? []) as Array<{ reservation_id: number | string; option_product_id: string | null; option_name: string; qty: number; unit_price: number }>

    // 옵션상품 썸네일 — 카드 UI에서 본상품과 동일한 카드 형태로 노출하기 위해 이미지 추가 조회
    const optionProductIds = [...new Set(optionRows.map(r => r.option_product_id).filter((id): id is string => id != null))]
    optionBundleComponents = await loadOptionBundleComponents(optionProductIds)
    const optionImageMap = new Map<string, string | null>()
    if (optionProductIds.length > 0) {
      const { data: optionProducts } = await supabase
        .from('products')
        .select('id, image_urls')
        .in('id', optionProductIds)
      for (const p of (optionProducts ?? []) as Array<{ id: string; image_urls: string[] | null }>) {
        optionImageMap.set(p.id, p.image_urls?.[0] ?? null)
      }
    }

    // 옵션상품 자체의 12h 요금(2026-09-03, Stephen 확정 — unit_price/2로 파생시키면 안 됨:
    // 옵션도 본상품처럼 12h/24h 요금이 서로 독립적으로 설정돼 있을 수 있음, 예) 24h=30000인데
    // 12h=25000처럼 절반이 아닌 경우가 실데이터에도 존재). 해당 옵션 상품에 12h price_rule이
    // 없으면 null — 호출부(itemOptionsAmount)가 flat(unit_price×qty)으로 폴백.
    const optionPrice12hMap = new Map<string, number>()
    if (optionProductIds.length > 0) {
      const { data: optionPriceRules } = await supabase
        .from('price_rules')
        .select('product_id, price')
        .in('product_id', optionProductIds)
        .eq('duration_type', '12h')
        .eq('is_active', true)
        .is('deleted_at', null)
      for (const p of (optionPriceRules ?? []) as Array<{ product_id: string; price: number }>) {
        optionPrice12hMap.set(p.product_id, p.price)
      }
    }

    // 옵션상품 배송대여 불가/필수/최소1개선택/수량연동 여부(product_option_links) — 상품상세 등록 시점 설정
    // (products.md §옵션상품)을 카트 화면까지 이어받아 배송방식 선택 제한 + 배지 표시에 사용.
    // reservation_options에는 이 플래그들이 저장되지 않으므로(옵션 확정 시 스냅샷되지 않음) 매번
    // product_option_links를 다시 조회한다.
    // ⛔ 2026-10-01 수정(SONY UWP-D21 사례): 과거에는 옵션 id만으로 링크를 모아 "하나라도 true면 true"(OR)로
    // 판정해, "빠른 재고 등록"이 재고(자식)에 복사해 둔 오래된 링크(부모는 이미 수정됐는데 복사본은 그대로)나
    // 다른 본상품의 링크가 새어 배송 방식이 장바구니에서 사라졌다. 이제 이 예약의 본상품(부모) + 옵션 쌍의
    // 링크만 읽는다(상품 상세 get_product_option_links와 동일 기준 — cartOptionLinkFlags.ts).
    // 무료 제공(is_free) 옵션 — 본상품 범위에서만, 대여방식·기간·시간과 무관하게 무조건 0원
    // (2026-09-30, Stephen 확정 · 서버 compute_reservation_line_amount Migration 585와 동일 판정).
    //   ① 무료 판정 키는 "본상품(부모) id : 옵션상품 id" 쌍 — 같은 옵션이 다른 본상품에서 유료이면 그쪽은
    //      영향받지 않는다(과거엔 옵션 id만으로 판정해 다른 본상품까지 무료로 번질 수 있었다).
    //   ② 무료면 저장된 unit_price와 무관하게 unitPrice=0, unitPrice12h=null로 고정 → itemOptionFee의
    //      flat 폴백(unitPrice × qty)과 옵션 휴무일 가산 제외(unitPrice12h==null)가 모두 0으로 귀결된다.
    //   ③ 삭제된 링크(deleted_at)는 무료로 보지 않는다(서버 set_reservation_options와 동일).
    // 예약 상품이 재고(자식)일 수 있어 본상품은 parent_product_id ?? id 로 환산한다(옵션 링크는 부모 기준).
    const mainParentByReservation = new Map<string, string>()
    for (const rr of rawReservations) {
      if (rr.product_id == null) continue
      const prod = serverProducts.find(pp => pp.id === rr.product_id)
      mainParentByReservation.set(String(rr.id), (prod?.parent_product_id as string | null | undefined) ?? rr.product_id)
    }
    let optionLinkIndex = buildOptionLinkFlagIndex([])
    if (optionProductIds.length > 0) {
      const { data: optionLinkRows } = await supabase
        .from('product_option_links')
        .select('product_id, option_product_id, delivery_rental_disabled, is_required, min_select_required, qty_follows_main, is_free, limit_to_main_qty, single_select, deleted_at')
        .in('option_product_id', optionProductIds)
      optionLinkIndex = buildOptionLinkFlagIndex((optionLinkRows ?? []) as OptionLinkRow[])
    }

    const optionsByReservation: Record<string, CartLineItemOption[]> = {}
    for (const row of optionRows) {
      const key = String(row.reservation_id)
      const list = optionsByReservation[key] ?? []
      // 이 예약의 본상품(부모) 링크 기준 플래그 — 무료·배송불가·필수·최소선택·수량연동
      const linkFlags = optionLinkFlagsFor(optionLinkIndex, mainParentByReservation.get(key) ?? '', row.option_product_id ?? '')
      // 무료로 지정된 옵션 — 저장된 unit_price와 무관하게 0원 고정
      const isFreeForThisMain = !!row.option_product_id && linkFlags.isFree
      list.push({
        optionProductId: row.option_product_id,
        name:            row.option_name,
        qty:             row.qty,
        unitPrice:       isFreeForThisMain ? 0 : row.unit_price,
        unitPrice12h:    row.option_product_id && !isFreeForThisMain
          ? optionPrice12hMap.get(row.option_product_id) ?? null
          : null,
        imageUrl:        row.option_product_id ? optionImageMap.get(row.option_product_id) ?? null : null,
        deliveryRentalDisabled: linkFlags.deliveryRentalDisabled,
        isRequired:      linkFlags.isRequired,
        minSelectRequired: linkFlags.minSelectRequired,
        qtyFollowsMain:  linkFlags.qtyFollowsMain,
        isFree:          isFreeForThisMain,
        ...(linkFlags.limitToMainQty ? { limitToMainQty: true } : {}),
        ...(linkFlags.singleSelect ? { singleSelect: true } : {}),
      })
      optionsByReservation[key] = list
    }

    // 예약 순서 그대로 상품 매핑 (하위호환 — 카드 UI는 cartLineItems 사용)
    cartProducts = rawReservations.map(r => {
      if (r.product_id == null) return null
      return serverProducts.find(p => p.id === r.product_id) ?? null
    }).filter((p): p is ProductRow => p !== null)

    // 예약-상품-요금 1:1 매핑 (상품 미해결 예약도 누락 없이 포함 — 카트 화면 무제한 목록용)
    cartLineItems = rawReservations.map(r => {
      const product = r.product_id != null ? serverProducts.find(p => p.id === r.product_id) ?? null : null
      const rules = r.product_id != null ? productPriceRules[r.product_id] : undefined
      return {
        reservationId: String(r.id),
        productId:     r.product_id,
        product,
        price12h:      rules?.price12h ?? null,
        price24h:      rules?.price24h ?? null,
        deposit:       rules?.deposit ?? null,
        startDate:     r.start_date,
        endDate:       r.end_date,
        pickupMethod:  r.pickup_method,
        returnMethod:  r.return_method,
        pickupTime:    r.pickup_time,
        returnTime:    r.return_time,
        // 판매전용 상품은 구매 성격 — DB 값이 비어 있어도(과거 draft) 구매로 판정
        durationType:  r.duration_type ?? (product?.sale_only ? 'purchase' : null),
        options:       optionsByReservation[String(r.id)] ?? [],
        status:        r.status,
      }
    })

    // 장바구니 표시 레이어 그룹핑(2026-08-28, Stephen GATE B 승인) — 예약행(재고단위)은 그대로
    // 1건=1대 유지하되, 같은 부모상품+같은 날짜(hold)/같은 부모상품(draft)인 예약행들을 카드
    // 1개로 묶어 표시한다. calculate_cart_total 등 금액 계산은 예약행 단위 그대로 유지(아래).
    cartLineGroups = groupCartLineItems(cartLineItems)

    // 가용 재고 수 — 각 그룹의 메인상품(부모 해석) + 옵션상품 전부 배치 조회(Migration 421).
    // products/[id]/+page.server.ts와 동일 규칙("등록된 총 수량 - 점유되지 않은 실제 가용
    // 재고", 날짜 무관 현재시점 스냅샷) — 카트 수량(+) 버튼·옵션 수량(+) 버튼의 사전차단에 사용.
    const stockProductIds = [...new Set(
      cartLineGroups.flatMap(g => {
        const ids: string[] = []
        const parentId = resolveParentProductId(g.product)
        if (parentId) ids.push(parentId)
        for (const o of g.options) {
          if (o.optionProductId) ids.push(o.optionProductId)
        }
        return ids
      })
    )]
    if (stockProductIds.length > 0) {
      type StockRpcFn = (name: string, args: Record<string, unknown>) => Promise<{
        data: Array<{ product_id: string; available_count: number }> | null
        error: unknown
      }>
      const { data: stockRows, error: stockError } = await (supabase.rpc as unknown as StockRpcFn)(
        'get_available_stock_counts',
        { p_product_ids: stockProductIds },
      )
      if (stockError) {
        console.error('[cart] get_available_stock_counts 실패:', (stockError as { message?: string }).message)
      } else {
        for (const r of stockRows ?? []) availableStock[r.product_id] = r.available_count
      }
    }

    // calculate_cart_total RPC — subtotal, discount_amount, final_total, deposit_required 반환
    // (Database.Functions 타입 불일치로 as unknown as 캐스트 사용 — 기존 products/[id] 패턴 동일)
    // draft 행(날짜 NULL)이 섞이면 subtotal이 NULL로 오염되므로 hold 상태 행만 필터링해 전달 (DB-5는 2차 방어)
    const holdReservationIds = rawReservations.filter(r => r.status === 'hold').map(r => String(r.id))
    type CalcRow = { subtotal: number; discount_amount: number; final_total: number; deposit_required: number }
    type CalcRpcFn = (name: string, args: Record<string, unknown>) => Promise<{ data: CalcRow[] | null; error: unknown }>
    const calcResp = await (supabase.rpc as unknown as CalcRpcFn)('calculate_cart_total', {
      p_reservation_ids: holdReservationIds,
    })
    const row = calcResp.data?.[0] ?? null
    if (row) {
      calcTotal    = row.subtotal         ?? 0
      calcDiscount = row.discount_amount  ?? 0
      calcFinal    = row.final_total      ?? 0
      depositTotal = row.deposit_required ?? 0
    }
  }

  // ── 쿠폰 2차 필터: 7개 자격조건 (Migration 348 서버사이드 방어, isCouponEligible 순수함수) ──
  // 사용자 컨텍스트 — 위 Promise.all에서 확보한 쿼리 결과 사용(추가 DB 쿼리 없음)
  const isFirstRental         = isFirstRentalUser(firstRentalResult.data?.length ?? 0, (studentResult.data as { legacy_purchase_count?: number | null } | null)?.legacy_purchase_count)
  const isStudent             = (studentResult.data as { is_student?: boolean | null } | null)?.is_student === true
  const hasActiveSubscription = (subscriptionResult.data?.length  ?? 0) > 0

  // 주문 컨텍스트 — cart는 orders가 아직 없어 calcTotal을 대리값으로 사용
  // Q1 전체AND: rawReservations의 최소 대여일수, 모든 예약 방문 여부
  const cartRsvs = rawReservations.filter(r => r.status === 'hold' || r.status === 'draft')
  const minRentalDaysInCart = cartRsvs.length > 0
    ? Math.min(...cartRsvs.map(r => {
        const s = new Date(r.start_date), e = new Date(r.end_date)
        return Math.round((e.getTime() - s.getTime()) / 86400000) + 1
      }))
    : null
  const allWalkIn = cartRsvs.length > 0 ? cartRsvs.every(r => r.pickup_method === 'visit') : null

  // 적용 카테고리 검증용 — 카트에 담긴 상품들의 카테고리 목록 (2026-09-21 추가)
  const cartCategories = [...new Set(serverProducts.map(p => p.category).filter((c): c is string => c != null))]

  const filteredCoupons = basicFilteredCoupons.filter(uc => {
    const c = uc.coupons
    if (!c) return false
    // B-1: 주문 의존 조건(최소 금액·대여일수·방문 전용)은 서버 로드 시점엔 판정할 수 없다(draft 예약은 날짜가 없고
    // 수령 방식은 체크아웃 전까지 DB에 없음) — 여기서는 사용자 의존 조건만 걸러 내려주고, 주문 의존 조건은
    // 화면이 현재 선택 상태로 판정한다. 최종 방어는 create-order 사전검증과 결제 소진(use_coupons)이 맡는다.
    const result = isCouponUserEligible(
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
        orderAmount:           calcTotal > 0 ? calcTotal : null,
        minRentalDaysInOrder:  minRentalDaysInCart,
        allWalkIn,
        isFirstRental,
        isStudent,
        hasActiveSubscription,
        usedCountForCoupon:    userCouponUsedCount(uc.used_at, uc.used_count),
        cartCategories,
      },
    )
    return result.ok
  })

  // 적립 예정 포인트 표시용 적립률 — CMS "적립 규칙"(point_earn_rules, rental_complete)이 정본.
  // 구독회원은 award_rental_complete_points(Migration #603)의 "더블 적립"과 동일하게 공통
  // 적립률 + 구독상품별 "적립포인트"(tier_benefits.LOYALTY_POINTS, 구독료 결제 적립과 동일
  // 값 재사용) 보너스율을 합산해서 보여준다 — 그래야 실제 지급액과 장바구니 표시가 일치한다.
  // RLS가 CMS 계정만 SELECT를 허용하므로 서버에서 service_role로만 읽는다(키는 서버 밖으로 나가지 않음).
  // 규칙이 없거나 비활성·조회 실패면 그 부분은 0으로 취급(임의 비율로 추정하지 않는다).
  // ⚠️ 표시는 단순 비율 합산 추정치다 — 실제 지급 시 적용되는 min_purchase_amount·
  // max_points_per_order 상한은 여기서는 반영하지 않는다(최종 정확한 금액은 서버 RPC가 산정).
  let earnRate: number | null = null
  try {
    const earnAdmin = createClient(getSupabaseUrl(), env.SUPABASE_SERVICE_ROLE_KEY ?? '')
    let combinedRate = 0

    const { data: earnRule, error: earnRuleError } = await earnAdmin
      .from('point_earn_rules')
      .select('rate, is_active')
      .eq('event_type', 'rental_complete')
      .maybeSingle()
    if (earnRuleError) {
      console.error('[cart] point_earn_rules 조회 실패', earnRuleError)
    } else if (earnRule && earnRule.is_active === true) {
      const rate = Number(earnRule.rate)
      if (Number.isFinite(rate) && rate > 0) combinedRate += rate
    }

    // 구독회원 "더블 적립" 보너스 — award_rental_complete_points와 동일 판별 조건(활성 구독의 plan_id)
    const activePlanId = (subscriptionResult.data?.[0] as { plan_id?: number } | null | undefined)?.plan_id
    if (activePlanId) {
      const { data: loyaltyBenefit, error: loyaltyError } = await earnAdmin
        .from('tier_benefits')
        .select('benefit_params')
        .eq('plan_id', activePlanId)
        .eq('benefit_type', 'LOYALTY_POINTS')
        .eq('is_enabled', true)
        .maybeSingle()
      if (loyaltyError) {
        console.error('[cart] tier_benefits(LOYALTY_POINTS) 조회 실패', loyaltyError)
      } else if (loyaltyBenefit?.benefit_params) {
        const bonusRatePercent = Number((loyaltyBenefit.benefit_params as Record<string, unknown>).points_rate)
        if (Number.isFinite(bonusRatePercent) && bonusRatePercent > 0) combinedRate += bonusRatePercent / 100
      }
    }

    if (combinedRate > 0) earnRate = combinedRate
  } catch (e) {
    console.error('[cart] point_earn_rules 조회 예외', e)
  }

  return {
    deliveryOptions,
    pickupPoints,
    courierClosedDates,
    rentalGuideText,
    holidayGuideText,
    consentItems,
    shippingSettings,
    discountTiers,
    deliveryAreas,
    userId:          session.user.id,
    reservationIds,
    cartProducts,
    cartLineItems,
    cartLineGroups,
    optionBundleComponents,
    availableStock,
    productPriceRules,
    depositTotal,
    earnRate,
    calcTotal,
    calcDiscount,
    calcFinal,
    serverCartItems: rawReservations,
    serverProducts,
    membershipGrade: (profileResult.data as ProfileRow | null)?.membership_grade ?? null,
    crazyScore:      (profileResult.data as ProfileRow | null)?.credit_score     ?? null,
    userPoints:      (profileResult.data as ProfileRow | null)?.points           ?? 0,
    // 포인트 사용 규칙(CMS 설정) — 입력 제한·안내용. 서버(주문 저장)가 같은 규칙으로 다시 보정한다(Migration #639·#640)
    pointUseRules:   await loadPointUseRules(supabase),
    docGate:        getDocGateStatus(profileResult.data as ProfileRow | null),
    docLanding:     docLandingKind(profileResult.data as ProfileRow | null),
    // 배지 연동 쿠폰: 카트 상품에 붙은 배지의 연결 쿠폰을 앞으로 + badgeLinked 표식(가격·할인 계산 무관)
    userCoupons:     markBadgeLinkedCoupons(filteredCoupons, await loadBadgeCouponIds(supabase, serverProducts.map((p) => p.id))) as UserCouponRow[],
    isServerLoaded:  rawReservations.length > 0,
    // 예약정보 수정 모드 — edit 파라미터가 없으면 전부 기본값(isEditMode=false)
    isEditMode:             editContext !== null,
    editReservationId:      editContext?.editReservationId ?? null,
    editOrderId:            editContext?.editOrderId ?? null,
    editOrderReservationIds: editContext?.editOrderReservationIds ?? ([] as string[]),
    initialPoints:          editContext?.initialPoints ?? null,
    initialCouponIds:       editContext?.initialCouponIds ?? ([] as string[]),
    editReservationDetails: editContext?.reservationDetails ?? ({} as Record<string, import('$lib/server/cartEditLoader').EditReservationDetail>),
    hasUserAddress,
    // "회원정보 반영" 체크박스 자동채움용 — 체크 시 이 값으로 폼 필드를 덮어씀(BND: front-uiux 검수
    // 2026-08-17 발견 — 기존엔 체크박스가 토글만 될 뿐 실제 반영 로직이 전혀 없었음)
    userProfileInfo: {
      name:  (profileResult.data as ProfileRow | null)?.full_name ?? null,
      phone: (profileResult.data as ProfileRow | null)?.phone ?? null,
      email: (profileResult.data as ProfileRow | null)?.email ?? null,
    },
    userAddressInfo: primaryAddress
      ? { road_address: primaryAddress.road_address, detail_address: primaryAddress.detail_address, postal_code: primaryAddress.postal_code }
      : null,
  }
}

// ─── 로컬 타입 ─────────────────────────────────────────────────────────────────

interface ReservationRow {
  id:            number | string
  product_id:    string | null
  start_date:    string
  end_date:      string
  status:        string
  pickup_method: string | null
  return_method: string | null
  pickup_time:   string | null
  return_time:   string | null
  duration_type: string | null
}

interface ProductRow {
  id:                  string
  name:                string
  category:            string
  brand:               string | null
  slug:                string
  image_urls:          string[]
  is_active:           boolean
  created_at:          string
  updated_at:          string
  deleted_at:          string | null
  allowed_method_ids?: string[] | null
  allowed_pickup_ids?: string[] | null
  parent_product_id?:  string | null
  shipping_round_trip?: boolean | null
  shipping_delivery?:   boolean | null
  shipping_return?:     boolean | null
  sale_only?:           boolean | null
  sale_price?:          number | null
  price_display_mode?:  string | null
}

interface PickupPointRow {
  id:      string
  name:    string
  address: string
  phone:   string | null
}

interface CartLineItemOption {
  optionProductId: string | null
  name:            string
  qty:             number
  unitPrice:       number
  unitPrice12h:    number | null
  imageUrl:        string | null
  deliveryRentalDisabled: boolean
  isRequired: boolean
  minSelectRequired: boolean
  qtyFollowsMain: boolean
  limitToMainQty?: boolean
  singleSelect?: boolean
  isFree?: boolean
}

interface CartLineItem {
  reservationId: string
  productId:     string | null
  product:       ProductRow | null
  price12h:      number | null
  price24h:      number | null
  deposit:       number | null
  startDate:     string
  endDate:       string
  pickupMethod:  string | null
  returnMethod:  string | null
  pickupTime:    string | null
  returnTime:    string | null
  durationType:  string | null
  options:       CartLineItemOption[]
  status:        string
}

interface ProfileRow extends DocGateRow {
  membership_grade: string | null
  credit_score:     number | null
  points:           number
  full_name:        string | null
  phone:            string | null
  email:            string | null
}

// 노출 필터링 후 클라이언트로 전달되는 타입
interface UserCouponRow {
  id:         string
  coupon_id:  string
  used_count: number
  coupons: {
    id:                  string
    code:                string | null   // sequenced 모드 쿠폰은 NULL — B-0 타입 정합성 보완
    type:                string
    discount_type:       string
    discount_value:      number
    display_name:        string | null
    allow_stacking:      boolean
    valid_until:         string | null
    min_purchase_amount: number
    min_rental_amount:   number
    min_rental_days:     number
    max_discount_amount: number | null
    allow_with_points:   boolean
    applies_to_rental?:  boolean   // CMS 쿠폰 "적용 대상"(Migration 615) — 장바구니가 대여/판매 구성으로 활성 판정
    applies_to_sale?:    boolean
  } | null
}

// 쿠폰 조회 raw 타입 (필터링 전)
interface RawCouponFields {
  id:                   string
  code:                 string | null   // sequenced 모드 쿠폰은 NULL — B-0 타입 정합성 보완
  type:                 string
  discount_type:        string
  discount_value:       number
  display_name:         string | null
  allow_stacking:       boolean
  is_active:            boolean
  deleted_at:           string | null
  valid_from:           string | null
  valid_until:          string | null
  validity_type:        string
  valid_days:           number | null
  user_grade_required:  string | null
  usage_limit:          number
  usage_count:          number
  total_usage_limit:    number | null
  is_first_rental_only: boolean
  is_student_only:      boolean
  is_subscription_only: boolean
  is_walk_in_only:      boolean
  min_purchase_amount:  number
  min_rental_amount:    number
  min_rental_days:      number
  per_user_limit:       number
  applicable_categories: string[] | null
  max_discount_amount:  number | null
  allow_with_points:    boolean
  applies_to_rental?:   boolean
  applies_to_sale?:     boolean
}
interface RawUserCouponRow {
  id:              string
  coupon_id:       string
  used_at:         string | null
  used_count:      number
  first_viewed_at: string | null
  coupons:         RawCouponFields | null
}

interface DeliveryOptionRow {
  id:               string
  method_key:       string
  name:             string
  deadline_time:    string | null
  // 반납방식 노출용 안내문구 — deadline_time(수령방식용)과 독립된 별도 필드
  // (Migration #524, 2026-09-23 Stephen 요청).
  return_deadline_time: string | null
  display_order:    number
  // 배송대여 수령/반납 일괄 지정(2026-08-24) — true인 방식은 /cart에서 반납방식 강제고정+
  // 시간선택 비활성화 대상(cms/set/rental "배송대여 수령/반납 일괄 지정" 콤보로 관리자 토글)
  is_bulk_delivery: boolean
  // 휴무일 캘린더 제한 대상(택배사 의존 여부) — is_bulk_delivery("요청 A" 전용)와는 별개
  // 목적(감사 RSC-B3, Migration #386). courierClosedMap 적용 방식 판정에만 쓰인다.
  is_courier_dependent: boolean
  // "배송 반납 허용 지정" — ON이면 수령이 배송이 아닐 때 반납 콤보에서 제외됨(Migration #440·#441·#443,
  // 2026-09-04) — is_bulk_delivery("요청 A" 전용)와 완전히 분리된 별개 플래그. 별도 마스터
  // 토글 없음(is_delivery_type=true 존재 자체가 활성화 조건).
  is_delivery_type: boolean
}
