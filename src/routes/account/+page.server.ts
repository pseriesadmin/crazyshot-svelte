import { loadPriceModeMap } from '$lib/utils/priceDisplayMode'
import { redirect, fail } from '@sveltejs/kit'
import { loadProductBadgeMap } from '$lib/server/productBadges'
import { loadCardKeywordMap } from '$lib/server/productCardKeywords'
import { isRealMemberSession } from '$lib/utils/authGuard'
import type { PageServerLoad, Actions } from './$types'
import { callTypedRpc } from '$lib/utils/rpc'
import { loadUserCoupons } from '$lib/server/account/loadUserCoupons'
import { loadMyActivity } from '$lib/server/account/loadMyActivity'
import { loadPointTransactions } from '$lib/server/account/loadPointTransactions'
import { loadRentalContractStatus } from '$lib/server/account/loadRentalContractStatus'
import { loadCancelKinds, loadCancelRequestedIds, loadReservationOrderIds } from '$lib/server/cancelPolicyLoader'
import { groupRentalsByOrder } from '$lib/utils/groupRentalsByOrder'
import { buildJourneyStepDetails } from '$lib/utils/journeyStepInfo'
import { liveDheroBookings } from '$lib/utils/dheroLabels'
import { dheroStageForReservation } from '$lib/server/dheroStageForReservation'
import { loadPaymentReceipts, pickCardPayment } from '$lib/server/account/loadPaymentReceipts'
import { createClient } from '@supabase/supabase-js'
import { env } from '$env/dynamic/private'
import { getSupabaseUrl } from '$lib/env/supabasePublic'
import { getReturnNoticeBeforeTimer } from '$lib/server/returnNoticeBeforeTimer'
import { maskDocUrlsForClient } from '$lib/server/userDocs'
import { applyParentFieldsToRowProducts } from '$lib/server/products/resolveParentProductFields'

interface AccountProfile {
  id: string
  email: string
  full_name: string | null
  avatar_url: string | null
  phone: string | null
  birth_date: string | null
  address: Record<string, string> | null
  member_code: string | null
  member_type: string | null
  membership_grade: string
  credit_score: number
  rental_count: number
  points: number
  allow_rental_alert: boolean
  allow_benefit_alert: boolean
  allow_privacy_consent: boolean
  allow_third_party_consent: boolean
  identity_type: string[] | null
  identity_doc_url: string[] | null
  identity_verified_at: string | null
  identity_approved_at?: string | null
  is_foreign: boolean
  foreign_doc_url: string | null
  foreign_doc_urls: string[] | null
  foreign_type: string[] | null
  foreign_stay_type: string | null
  foreign_verified_at: string | null
  foreign_approved_at?: string | null
  created_at: string | null
  cms_role: string | null
  // 탈회 관련
  withdrawal_status?: string | null
  withdrawal_requested_at?: string | null
  withdrawal_purge_at?: string | null
}

export const load: PageServerLoad = async ({ locals, depends, url }) => {
  depends('app:rental-status')
  const { session } = await locals.safeGetSession()
  // 익명(채팅 게스트) 세션은 가입 전 계정이라 로그인으로 보낸다(빈 화면 방지, 2026-10-27)
  if (!isRealMemberSession(session)) throw redirect(303, `/auth/login?redirect=${encodeURIComponent(url.pathname)}`)
  if (!session) throw redirect(303, `/auth/login?redirect=${encodeURIComponent(url.pathname)}`)

  // relative_days("첫 확인일로부터 N일") 쿠폰: 이 화면에서 쿠폰 목록을 열어보는 시점을
  // "첫 확인"으로 기록해 유효일수 카운트다운을 시작한다 — account/profile/+page.server.ts
  // (모바일)와 동일 패턴, 아래 loadUserCoupons 조회보다 먼저 호출. fail-soft.
  // mark_coupons_first_viewed는 Migration #518 신규 RPC — 타입 재생성 전까지 캐스트 사용.
  // 2026-09-21(긴급 수정) — supabase.rpc(...)가 반환하는 PostgrestFilterBuilder는 .catch
  // 메서드를 직접 노출하지 않아 ".catch is not a function" TypeError로 이 화면 전체가
  // 500 오류를 내고 있었다(cart/+page.server.ts와 동일 결함, 사용자 실보고로 발견).
  // 페일소프트 의도는 try/await로 유지하고 .catch() 체이닝만 제거.
  type RpcCallable = (name: string, args: Record<string, string>) => Promise<unknown>
  try {
    await (locals.supabase.rpc as unknown as RpcCallable)(
      'mark_coupons_first_viewed', { p_user_id: session.user.id }
    )
  } catch {
    // fail-soft — RPC 실패해도 나머지 화면 로드는 계속 진행
  }

  const [profileRes, addressRes, statsRes, recentRentalRes, rentalsRes, cancelsRes, inquiriesRes, wishlistRes, coupons, myActivity, pointTransactions] = await Promise.all([
    locals.supabase
      .from('user_profiles')
      .select('id, email, full_name, avatar_url, phone, birth_date, address, member_code, member_type, membership_grade, credit_score, rental_count, points, allow_rental_alert, allow_benefit_alert, allow_privacy_consent, allow_third_party_consent, identity_type, identity_doc_url, identity_verified_at, identity_approved_at, is_foreign, foreign_doc_url, foreign_doc_urls, foreign_type, foreign_stay_type, foreign_verified_at, foreign_approved_at, created_at, cms_role, withdrawal_status, withdrawal_requested_at, withdrawal_purge_at')
      .eq('id', session.user.id)
      .maybeSingle(),
    locals.supabase
      .from('user_shipping_addresses')
      .select('id, label, recipient, phone, road_address, detail_address, postal_code, is_default, sort_order, created_at')
      .order('sort_order'),
    (locals.supabase.rpc as unknown as (fn: string, params: Record<string, string>) => Promise<{ data: unknown; error: unknown }>)(
      'get_user_rental_stats', { p_user_id: session.user.id }
    ),
    locals.supabase
      .from('rental_reservations')
      .select('id, status, reservation_code, start_date, end_date, return_method, return_time, created_at:submitted_at, product_id, products!rental_reservations_product_id_fkey(name, category, parent_product_id)')
      .eq('user_id', session.user.id)
      .order('submitted_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    // PC 패널용: 대여 목록
    locals.supabase
      .from('rental_reservations')
      .select('id, status, reservation_code, start_date, end_date, return_method, return_time, created_at:submitted_at, product_id, tracking_number, courier_code, dhero_status_code, dhero_meta, dhero_return_book_id, pickup_method, pickup_time, customer_cancelled_at, cancel_confirmed_at, cancel_requested_at, products!rental_reservations_product_id_fkey(name, category, parent_product_id)')
      .eq('user_id', session.user.id)
      .or('status.in.(hold,confirmed,shipped,in_use,return_requested,returned,completed),and(status.eq.cancelled,customer_cancelled_at.not.is.null,cancel_confirmed_at.is.null)')
      .order('submitted_at', { ascending: false })
      .limit(30),
    // PC 패널용: 취소 목록
    locals.supabase
      .from('rental_reservations')
      .select('id, status, reservation_code, start_date, end_date, created_at:submitted_at')
      .eq('user_id', session.user.id)
      .in('status', ['cancelled'])
      // 취소중(고객 취소 후 관리자 확인 전)은 대여 목록에 남아 있다가 확인되면 이 목록으로 이동
      .or('customer_cancelled_at.is.null,cancel_confirmed_at.not.is.null')
      .order('submitted_at', { ascending: false })
      .limit(30),
    // PC 패널용: 빠른 문의 목록
    locals.supabase
      .from('cs_posts')
      .select('id, title, content, category, status, created_at, cs_inquiries(id, response, is_resolution, created_at)')
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .limit(30),
    // 찜 목록
    (locals.supabase.rpc as unknown as (fn: string, params: Record<string, string>) => Promise<{ data: unknown; error: unknown }>)(
      'get_user_wishlists', { p_user_id: session.user.id }
    ),
    loadUserCoupons(locals.supabase, session.user.id),
    loadMyActivity(locals.supabase, session.user.id),
    loadPointTransactions(locals.supabase, session.user.id),
  ])

  // 자식 재고의 이름·분류는 부모 값을 따른다(자식 재고 부모 참조 전환 Phase 3-B)
  await applyParentFieldsToRowProducts(
    [recentRentalRes.data, ...((rentalsRes.data ?? []) as unknown[])],
    ['name', 'category'],
  )

  const stats = (statsRes.data as Array<{
    total_count: number; active_count: number; shipping_count: number; done_count: number; cancelled_count: number
  }> | null)?.[0]

  const profile = (profileRes.data ?? null) as AccountProfile | null

  // PC 대여 패널 카드에 "전자계약 확인"(서명완료) / "전자계약 서명하기"(서명대기) 버튼을
  // 노출할지 판단 — 모바일 /account/rental과 동일 헬퍼 공유(loadRentalContractStatus 참고)
  const rentalReservationIds = ((rentalsRes.data ?? []) as Array<Record<string, unknown>>).map(r => r.id as string | number)
  const contractStatus = await loadRentalContractStatus(locals.supabase, rentalReservationIds)

  // 취소 판정 (2026-09-30 정책) — 모바일 /account/rental과 동일 헬퍼 공유(형제 예약 포함)
  const pcNowMs = Date.now()
  const rentalCancelRequestedIds = await loadCancelRequestedIds(locals.supabase, rentalReservationIds)
  const rentalCancelKinds = await loadCancelKinds(
    locals.supabase,
    ((rentalsRes.data ?? []) as Array<Record<string, unknown>>).map(r => ({
      id: r.id as string | number,
      status: r.status as string,
      tracking_number: (r.tracking_number as string | null) ?? null,
      start_date: (r.start_date as string | null) ?? null,
      pickup_method: (r.pickup_method as string | null) ?? null,
    })),
    pcNowMs,
  )

  // 같은 주문의 예약은 PC 대여 패널에서도 카드 1장으로 묶는다(주문 1건 = 카드 1장)
  const rentalOrderIds = await loadReservationOrderIds(locals.supabase, rentalReservationIds)

  // 단계 배지 설명용 — 예약 id → 운송장·택배사
  // 두발히어로에서 취소된 접수번호는 운송장으로 보여주지 않는다(/account/rental 과 같은 기준, 2026-10-27)
  const liveBookingIds = new Set(
    liveDheroBookings(((rentalsRes.data ?? []) as Array<Record<string, unknown>>).map(r => ({
      id: String(r.id),
      trackingNumber: (r.tracking_number as string | null) ?? null,
      courierCode: (r.courier_code as string | null) ?? null,
      dheroMeta: (r.dhero_meta as Record<string, unknown> | null) ?? null,
    }))).map(u => u.id),
  )
  const rentalTrackingById = new Map(((rentalsRes.data ?? []) as Array<Record<string, unknown>>).map(r => [
    String(r.id),
    liveBookingIds.has(String(r.id))
      ? {
          id:                     String(r.id),
          tracking_number:        (r.tracking_number as string | null) ?? null,
          courier_code:           (r.courier_code as string | null) ?? null,
          dhero_status_code:      (r.dhero_status_code as number | null) ?? null,
          dhero_meta:             (r.dhero_meta as { bookId?: unknown; canceledAt?: unknown; accidentAt?: unknown } | null) ?? null,
          dhero_return_book_id:   (r.dhero_return_book_id as string | null) ?? null,
          status:                 (r.status as string),
        }
      : { id: String(r.id), tracking_number: null, courier_code: null, dhero_status_code: null, dhero_meta: null, dhero_return_book_id: null, status: (r.status as string) },
  ]))

  // 카드 영수증·취소내역 버튼 정보(결제 행이 있는 예약만) — 서버 전용 서비스 롤, 최소 정보만 내려감
  const cancelRows = (cancelsRes.data ?? []) as Array<{ id: string }>
  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY
  const cardPayments = serviceRoleKey
    ? await loadPaymentReceipts(createClient(getSupabaseUrl(), serviceRoleKey), session.user.id, [...rentalReservationIds, ...cancelRows.map(c => c.id)])
    : new Map()

  const returnNoticeBefore = serviceRoleKey ? await getReturnNoticeBeforeTimer(createClient(getSupabaseUrl(), serviceRoleKey)) : { quick: 180, locker: 60 }

  return {
    returnNoticeBefore,
    user: {
      name: profile?.full_name ?? '고객',
      email: session.user.email ?? '',
    },
    profile: maskDocUrlsForClient(profile),
    myActivity,
    isCmsAdmin: !!(profile?.cms_role),
    authEmail: session.user.email ?? null,
    addresses: (addressRes.data ?? []) as Array<{
      id: string; label: string; recipient: string | null; phone: string | null
      road_address: string; detail_address: string | null; postal_code: string | null
      is_default: boolean; sort_order: number; created_at: string
    }>,
    rentalStats: {
      active:    stats?.active_count    ?? 0,
      shipping:  stats?.shipping_count  ?? 0,
      completed: stats?.done_count      ?? 0,
      cancelled: stats?.cancelled_count ?? 0,
    },
    recentRental: (() => {
      const r = recentRentalRes.data as Record<string, unknown> | null
      if (!r) return null
      // "최근 예약 진행 상태" 섹션은 그 예약이 1개월 이내 생성된 경우에만 노출한다
      // (1개월 넘은 오래된 예약이 계속 "최근"으로 표시되는 걸 방지 — Stephen 확정)
      const createdAt = r.created_at as string | null
      if (createdAt) {
        const oneMonthAgo = new Date()
        oneMonthAgo.setMonth(oneMonthAgo.getMonth() - 1)
        if (new Date(createdAt) < oneMonthAgo) return null
      }
      const product = r.products as { name: string; category: string } | null
      return {
        id:               r.id as number,
        status:           r.status as string,
        reservation_code: r.reservation_code as string,
        start_date:       r.start_date as string | null,
        end_date:         r.end_date as string | null,
        return_method:    r.return_method as string | null,
        return_time:      r.return_time as string | null,
        product_name:     product?.name ?? null,
      }
    })(),
    rentals: groupRentalsByOrder(((rentalsRes.data ?? []) as Array<Record<string, unknown>>).map(r => {
      const product = r.products as { name: string; category: string } | null
      const status = contractStatus.get(String(r.id))
      return {
        id:                     r.id as string,
        status:                 r.status as string,
        reservation_code:       r.reservation_code as string,
        start_date:             r.start_date as string | null,
        end_date:               r.end_date as string | null,
        pickup_method:          r.pickup_method as string | null,
        return_method:          r.return_method as string | null,
        return_time:            r.return_time as string | null,
        created_at:             r.created_at as string,
        product_name:           product?.name ?? null,
        product_category:       product?.category ?? null,
        has_signed_contract:    status?.signed ?? false,
        pending_contract_token: status?.pendingToken ?? null,
        tracking_number:        liveBookingIds.has(String(r.id)) ? (r.tracking_number as string | null) : null,
        courier_code:           liveBookingIds.has(String(r.id)) ? ((r.courier_code as string | null) ?? null) : null,
        returnSubmittable:      false,
        returnSubmitted:        false,
        cancelKind: rentalCancelKinds.get(String(r.id)) ?? 'unavailable',
        cancelRequested: rentalCancelRequestedIds.has(String(r.id)),
        cancelling: (r.status === 'cancelled' && !!r.customer_cancelled_at && !r.cancel_confirmed_at) || (r.status !== 'cancelled' && !!r.cancel_requested_at),
        canCancel: (rentalCancelKinds.get(String(r.id)) ?? 'unavailable') === 'free',
      }
    }), rentalOrderIds).map(g => {
      // 운송장은 같은 주문의 구성원 중 등록된 첫 번째 값을 쓴다
      const tracked = g.items.map(i => rentalTrackingById.get(String(i.id))).find(t => !!t?.tracking_number)
      return {
        ...g,
        dheroStage: tracked ? dheroStageForReservation({
          id:                tracked.id,
          trackingNumber:    tracked.tracking_number,
          courierCode:       tracked.courier_code,
          dheroStatusCode:   tracked.dhero_status_code,
          dheroMeta:         tracked.dhero_meta,
          dheroReturnBookId: tracked.dhero_return_book_id,
          cardStatus:        g.status,
        }) : null,
        payment: pickCardPayment(g.items.map(i => i.id), cardPayments),
        journeyDetails: buildJourneyStepDetails({
          status: g.status, start_date: g.start_date, end_date: g.end_date, created_at: g.created_at, return_time: g.return_time,
          tracking_number: tracked?.tracking_number ?? g.tracking_number, courier_code: tracked?.courier_code ?? g.courier_code, pickup_method: g.pickup_method,
        }),
      }
    }),
    cancels: ((cancelsRes.data ?? []) as Array<{
      id: string; status: string; reservation_code: string
      start_date: string | null; end_date: string | null; created_at: string
    }>).map(c => ({ ...c, payment: cardPayments.get(String(c.id)) ?? null })),
    inquiries: (inquiriesRes.data ?? []) as Array<{
      id: string; title: string; content: string; category: string; status: string; created_at: string
      cs_inquiries: Array<{ id: string; response: string; is_resolution: boolean; created_at: string }>
    }>,
    wishPriceModes: await loadPriceModeMap(locals.supabase, ((wishlistRes.data ?? []) as Array<{ product_id: string }>).map((w) => w.product_id)),
    wishlists: (wishlistRes.data ?? []) as Array<{
      wishlist_id: string; product_id: string; product_name: string; category: string
      image_url: string; slug: string; price24h: number | null; price12h: number | null; wished_at: string
    }>,
    // 찜 카드 썸네일 배지(CMS 프로모션 '배지') — 찜 목록 상품 id 묶음으로 1회 조회
    productCardKeywords: await loadCardKeywordMap(locals.supabase, ((wishlistRes.data ?? []) as Array<{ product_id: string }>).map((w) => w.product_id)),
    productBadges: await loadProductBadgeMap(locals.supabase, ((wishlistRes.data ?? []) as Array<{ product_id: string }>).map((w) => w.product_id)),
    // TODO(DB): notifications 테이블 미열람 건수 또는 events 집계로 교체
    benefitCount: 3,
    coupons,
    pointTransactions,
  }
}

export const actions: Actions = {
  updateConsent: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(403, { ok: false, error: '로그인 필요' })

    const form = await request.formData()
    const privacyRaw    = form.get('allow_privacy_consent')
    const thirdPartyRaw = form.get('allow_third_party_consent')

    const p_allow_privacy_consent     = privacyRaw    !== null ? privacyRaw    === 'true' : null
    const p_allow_third_party_consent = thirdPartyRaw !== null ? thirdPartyRaw === 'true' : null

    const { data, error } = await callTypedRpc<{ ok: boolean; error?: string }>(
      locals.supabase,
      'update_user_consent',
      { p_allow_privacy_consent, p_allow_third_party_consent },
    )

    if (error) return fail(500, { ok: false, error: error.message })
    const result = data as { ok: boolean; error?: string } | null
    if (!result?.ok) return fail(400, { ok: false, error: result?.error ?? '저장 실패' })
    return { ok: true }
  },
}
