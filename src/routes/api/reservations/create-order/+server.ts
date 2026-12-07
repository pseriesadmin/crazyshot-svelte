import { json } from '@sveltejs/kit'
import { createClient } from '@supabase/supabase-js'
import { env } from '$env/dynamic/private'
import { getSupabaseUrl } from '$lib/env/supabasePublic'
import { sendPushToAdmins, sendPushToManagers } from '$lib/server/push'
import { findUnsubmittedReservationIds, sendOrderHoldNotice } from '$lib/server/reservationHoldNotify'
import type { RequestHandler } from './$types'

const CHECKOUT_REJECTIONS: Record<string, string> = {
  INVALID_TIME: '반납 일시가 수령 일시보다 늦어야 합니다. 일정을 다시 선택해 주세요.',
  ZERO_RENTAL_FEE: '대여요금이 계산되지 않는 일정입니다. 일정을 다시 선택해 주세요.',
  ORDER_ALREADY_SUBMITTED: '이미 신청이 접수된 예약입니다. 마이페이지에서 확인해 주세요.',
  DELIVERY_FEE_FAILED: '배송비를 확인하지 못했습니다. 수령·반납 방식을 다시 선택해 주세요.',
  // 요금 대체 표기·옵션 설정(Migration 875)
  PRICE_BLOCKED: '지금은 예약신청을 받지 않는 상품이 있습니다. 해당 상품을 빼고 다시 신청해 주세요.',
  OPTION_REQUIRED: '옵션상품을 1개 이상 담아야 신청할 수 있습니다.',
  OPTION_SINGLE_SELECT: '하나만 선택할 수 있는 옵션이 두 가지 이상 담겨 있습니다.',
  OPTION_QTY_LIMIT: '옵션 수량은 상품 수량을 넘을 수 없습니다.',
}

// 예약 신청(hold) 시점 주문(orders/order_items) 연결 — create_checkout_reservation_order(Migration 868).
// 한 번에 신청한 장비는 하나의 예약(주문 1건·예약번호 1개)이다. 이 연결이 번호를 합치는 지점이므로
// 실패하면 신청완료가 아니며(장바구니가 다시 신청하게 한다), 접수안내는 연결에 성공한 뒤 1회만 보낸다.
export const POST: RequestHandler = async ({ locals, request }) => {
  const { session } = await locals.safeGetSession()
  if (!session) return json({ error: '인증 필요' }, { status: 401 })

  const body = await request.json().catch(() => ({}))
  const reservationIds = Array.isArray(body.reservationIds)
    ? (body.reservationIds as unknown[]).map(Number).filter((n) => Number.isFinite(n))
    : null

  if (!reservationIds || reservationIds.length === 0) {
    return json({ error: 'reservationIds가 필요합니다' }, { status: 400 })
  }

  // 장바구니에서 고른 쿠폰/포인트 — 계약서명 페이지(/contract/[token])가 다시 읽어 미리
  // 선택된 상태로 보여주기 위한 사전선택 캐시(Migration 340). 실제 소진은 여전히 결제
  // 확정 시점(pay-mock)에서만 일어난다.
  // 2026-10-01(쿠폰 다중 선택, Migration 533/605): 단일값(couponId) 대신 배열(couponIds)을 받아
  // create_reservation_order의 p_selected_coupon_ids로 전달한다. 구 클라이언트 호환을 위해 단일값도 배열로 흡수.
  const rawCouponIds: unknown[] = Array.isArray(body.couponIds)
    ? body.couponIds
    : (typeof body.couponId === 'string' && body.couponId ? [body.couponId] : [])
  const selectedCouponIds = [...new Set(rawCouponIds.filter((v): v is string => typeof v === 'string' && v.length > 0))]
  const selectedPoints = Number.isFinite(body.points) && body.points > 0 ? Math.floor(body.points) : 0
  const admin = createClient(getSupabaseUrl(), env.SUPABASE_SERVICE_ROLE_KEY)

  // 배송비는 화면 값이 아니라 DB 함수가 저장된 방식·설정으로 계산한다(Migration 868). 구독 무료배송도
  // 그 안에서 판정만 하고, 월 사용횟수 소진은 결제가 확정되는 시점(pay-mock·pay-result)에만 한다.
  type CheckoutOrderRpcFn = (
    name: 'create_checkout_reservation_order',
    args: {
      p_user_id: string
      p_reservation_ids: number[]
      p_selected_points: number
      p_selected_coupon_ids: string[] | null
    }
  ) => Promise<{ data: { order_id: number; order_key: string; final_amount: number; delivery_fee: number }[] | null; error: unknown }>
  const callCreateOrder = (couponIds: string[]) =>
    (admin.rpc as unknown as CheckoutOrderRpcFn)('create_checkout_reservation_order', {
      p_user_id: session.user.id,
      p_reservation_ids: reservationIds,
      p_selected_points: selectedPoints,
      p_selected_coupon_ids: couponIds.length > 0 ? couponIds : null,
    })
  // 이번에 새로 접수되는 예약 — 연결 전에 확인해 둔다(같은 신청을 다시 부르면 안내하지 않는다)
  const newReservationIds = await findUnsubmittedReservationIds(admin, reservationIds)
  let { data, error } = await callCreateOrder(selectedCouponIds)

  if (error) {
    // 24h 요금 미등록 대여 상품(Migration 587 PRICE-UNSET-GUARD) — 서버 오류가 아니라 요청 거부(400)
    const errMessage = (error as { message?: string } | null)?.message ?? ''
    if (errMessage.includes('PRICE_UNSET')) {
      return json(
        { error: '요금이 등록되지 않은 상품이 있어 예약을 신청할 수 없습니다.', code: 'PRICE_UNSET' },
        { status: 400 },
      )
    }
    // "쿠폰끼리 중복 허용"이 꺼진 쿠폰이 2장 이상 선택에 섞임(Migration 605) — 요청 거부(400)
    if (errMessage.includes('COUPON_STACKING_NOT_ALLOWED')) {
      return json(
        { error: '함께 사용할 수 없는 쿠폰이 포함되어 있습니다.', code: 'COUPON_STACKING_NOT_ALLOWED' },
        { status: 400 },
      )
    }
    // 화면을 연 뒤 관리자가 회수한 쿠폰(Migration 892) — 새로고침하면 목록에서 빠진다
    if (errMessage.includes('COUPON_REVOKED')) {
      return json(
        { error: '회수된 쿠폰이 있어 쿠폰 선택을 모두 해제했어요. 사용할 쿠폰을 다시 고르고 금액을 확인한 뒤 신청해 주세요.', code: 'COUPON_REVOKED' },
        { status: 400 },
      )
    }
    // "배송 대여 불가" 옵션이 담긴 상품을 배송형 방식으로 신청(Migration 769) — 요청 거부(400)
    if (errMessage.includes('OPTION_DELIVERY_DISABLED')) {
      return json(
        { error: '배송 대여가 불가능한 옵션상품이 포함되어 있어 배송 방식으로 신청할 수 없습니다. 수령·반납 방식을 변경해 주세요.', code: 'OPTION_DELIVERY_DISABLED' },
        { status: 400 },
      )
    }
    // 서버 확인 거절(Migration 868) — 시각·0원·재신청·배송비 판정 불가
    const rejected = Object.entries(CHECKOUT_REJECTIONS).find(([code]) => errMessage.includes(code))
    if (rejected) {
      return json({ error: rejected[1], code: rejected[0] }, { status: 400 })
    }
    console.error('[reservations/create-order] create_checkout_reservation_order 실패:', error)
    return json({ error: '주문 연결 생성 실패' }, { status: 500 })
  }

  let order = data?.[0] ?? null

  // 쿠폰 사전검증(Migration 605 validate_order_coupons) — 주문이 만들어진 뒤 결제 소진 규칙(최소 금액·대여일수·
  // 방문 전용·첫 렌탈·1인당 한도 등)을 같은 기준으로 미리 돌려, 화면 조작을 우회해 들어온 부적격 쿠폰이
  // 할인에 반영되는 것을 막는다. 부적격 쿠폰만 빼고 주문을 다시 계산하고 제외 내역을 응답에 담는다.
  // fail-soft — 사전검증 자체가 실패하면 기존 동작(결제 소진 시점 use_coupons 검증)에 맡긴다.
  const droppedCoupons: Array<{ userCouponId: string; reason: string }> = []
  if (order?.order_id && selectedCouponIds.length > 0) {
    try {
      const { data: validation, error: validationError } = await admin.rpc('validate_order_coupons', {
        p_user_id: session.user.id,
        p_order_id: order.order_id,
        p_user_coupon_ids: selectedCouponIds,
      })
      if (validationError) {
        console.error('[reservations/create-order] validate_order_coupons 실패:', validationError)
      } else {
        const results = ((validation as { results?: Array<{ user_coupon_id: string; ok: boolean; error?: string | null }> } | null)?.results ?? [])
        const bad = results.filter((r) => r.ok === false)
        if (bad.length > 0) {
          for (const b of bad) droppedCoupons.push({ userCouponId: b.user_coupon_id, reason: b.error ?? 'UNKNOWN' })
          const keep = selectedCouponIds.filter((id) => !bad.some((b) => b.user_coupon_id === id))
          const retry = await callCreateOrder(keep)
          // 주문 연결과 번호 통합은 첫 호출에서 끝났으므로 재계산이 실패해도 '신청 실패'가 아니다.
          // 제외 내역을 그대로 알리면 장바구니가 다시 누르게 하고, 그때 쿠폰을 뺀 금액으로 다시 계산된다.
          if (retry.error) console.error('[reservations/create-order] 부적격 쿠폰 제외 후 재계산 실패:', retry.error)
          else order = retry.data?.[0] ?? order
        }
      }
    } catch (err) {
      console.error('[reservations/create-order] 쿠폰 사전검증 예외:', err)
    }
  }

  await sendOrderHoldNotice(admin, session.user.id, newReservationIds)

  // 3-2: 신규 예약 관리자 푸시 복구 (fail-soft — 실패해도 예약 신청 결과에 영향 없음)
  try {
    const { data: profile } = await admin
      .from('user_profiles')
      .select('full_name, blacklisted')
      .eq('id', session.user.id)
      .maybeSingle()
    const profileRow = profile as { full_name?: string; blacklisted?: boolean | null } | null
    const customerName = profileRow?.full_name ?? '고객'
    await sendPushToAdmins('new_reservation', {
      title: '새 예약 신청이 들어왔어요',
      body: `${customerName}님이 장비 ${reservationIds.length}대 예약 신청을 했어요.`,
      link: '/cms/reservation',
    })
    // 관리대상(관리고객) 계정이면 매니저 이상에게만 경고 푸시를 추가 발송 — 관리대상 정보는 파트너에게 비공개(고객 요약 API와 같은 기준)
    if (profileRow?.blacklisted === true) {
      await sendPushToManagers('new_reservation_managed', {
        title: '관리고객이 예약을 신청했어요',
        body: `관리대상 고객 ${customerName}님이 장비 ${reservationIds.length}대 예약 신청을 했어요. 확인 후 진행해 주세요.`,
        link: '/cms/reservation',
      })
    }
  } catch {
    // 관리자 푸시 실패는 무시
  }

  return json({ orderId: order?.order_id ?? null, orderKey: order?.order_key ?? null, droppedCoupons })
}
