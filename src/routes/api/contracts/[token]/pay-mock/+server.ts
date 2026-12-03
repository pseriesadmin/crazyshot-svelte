import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_URL } from '$env/static/public'
import { json } from '@sveltejs/kit'
import { sendPaymentCompletedAdminPush } from '$lib/server/push'
import { resolveApprovalNotifyPlan } from '$lib/server/reservationApprovalNotify'
import { sendApprovalNotifications } from '$lib/server/sendApprovalNotifications'
import type { RequestHandler } from './$types'

// 3단계(계약서명 완료 후) mock 결제 트리거 — TASK.md "예약 결제·계약서명 순서 재설계"
// Phase C(2026-08-21). GATE B Q4 확정: cart 체크아웃(1단계)의 confirm-mock과 별개의 신규
// 엔드포인트로 분리(토큰 기반 단건 예약 컨텍스트가 confirm-mock의 reservationIds 배열
// 기반과 맞지 않음). 내부적으로는 confirm-mock과 동일하게 mark_reservation_payment_confirmed
// /try_confirm_reservation RPC(Migration 284, 시그니처·게이팅 로직 절대 변경 금지)를 그대로
// 재사용한다(Migration #873 의 confirm_free_contract_order 안에서).
//
// 인증: 계약서명 엔드포인트(/api/contracts/[token]/sign)와 동일한 토큰 기반 — 로그인 세션을
// 요구하지 않는다. /contract/[token] 페이지 자체가 이미 비로그인 접근 가능한 토큰 기반 화면
// (contract.md 정책)이라, 그 화면에서만 노출되는 결제 트리거도 동일한 신뢰 모델(토큰 자체가
// 접근 권한)을 따르는 것이 기존 설계와 일관적이다 — 별도 세션 인증을 추가로 요구하면 오히려
// 토큰만으로 서명은 되는데 결제는 로그인해야 하는 불일치가 생긴다.
async function isShortOfPoints(admin: SupabaseClient, userId: string, orderId: number): Promise<boolean> {
  const [{ data: order }, { data: profile }] = await Promise.all([
    admin.from('orders').select('selected_points').eq('id', orderId).maybeSingle(),
    admin.from('user_profiles').select('points').eq('id', userId).maybeSingle(),
  ])
  const wanted = Number((order as { selected_points: number | null } | null)?.selected_points ?? 0)
  const balance = Number((profile as { points: number | null } | null)?.points ?? 0)
  return wanted > balance
}

export const POST: RequestHandler = async ({ params, request }) => {
  const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

  const { data: signing, error: findErr } = await admin
    .from('contract_signings')
    .select('id, contract_id, user_id, signed_at')
    .eq('token', params.token)
    .maybeSingle()

  if (findErr || !signing || !signing.contract_id) {
    return json({ error: '유효하지 않은 서명 링크입니다.' }, { status: 404 })
  }

  const { data: contract } = await admin
    .from('contracts')
    .select('reservation_id')
    .eq('id', signing.contract_id)
    .maybeSingle()

  const reservationId = (contract as { reservation_id?: number | null } | null)?.reservation_id
  if (!reservationId) {
    return json({ error: '예약 정보를 찾을 수 없습니다.' }, { status: 404 })
  }

  const { data: reservation, error: resErr } = await admin
    .from('rental_reservations')
    .select('id, status, reservation_code, user_id')
    .eq('id', reservationId)
    .maybeSingle()

  if (resErr || !reservation) {
    return json({ error: '예약을 찾을 수 없습니다.' }, { status: 404 })
  }

  const reservationUserId = (reservation as { user_id: string | null }).user_id

  // EC-3: 이미 confirmed(관리자 수동승인 등)이거나 취소·만료 등으로 더 이상 hold가 아니면
  // 결제 트리거를 안전하게 no-op 처리(중복 결제·중복 승인 방지, 멱등)
  if (reservation.status !== 'hold') {
    return json({
      ok:               true,
      confirmed:        reservation.status === 'confirmed',
      alreadyProcessed: true,
      reservationCode:  reservation.reservation_code,
    })
  }

  // 서명한 뒤에만 결제를 기록한다(pay-result 의 NOT_SIGNED 와 같은 규칙, 2026-12-03)
  if (!(signing as { signed_at: string | null }).signed_at) {
    return json({ error: '계약서에 서명한 뒤에 결제를 진행해 주세요.', code: 'NOT_SIGNED' }, { status: 409 })
  }

  const body = await request.json().catch(() => ({}))
  // 2026-09-23(쿠폰 다중중첩 체크아웃 구조 전환 후속): 장바구니(1단계)가 다중쿠폰을 선택해
  // orders/order_coupons에 반영해도, 이 3단계 결제확정 엔드포인트가 여전히 단일값
  // userCouponId만 읽으면 계약서명 페이지가 보낸 나머지 쿠폰이 전혀 소진되지 않는다 —
  // couponIds 배열로 통일(contract/[token]/+page.svelte가 이제 배열로 전송).
  const couponIds = Array.isArray(body.couponIds)
    ? (body.couponIds as unknown[]).filter((v): v is string => typeof v === 'string' && v.length > 0)
    : []

  // 이 예약이 속한 주문(order) — 쿠폰/포인트 소진 연결(migration 297/303)에 사용.
  // create_reservation_order(cart 1단계 체크아웃)가 이미 생성해둔 값을 그대로 조회만 한다.
  const { data: orderItem } = await admin
    .from('order_items')
    .select('order_id')
    .eq('reservation_id', reservationId)
    .maybeSingle()
  const orderId = (orderItem as { order_id: number | null } | null)?.order_id ?? null

  // ── 서버 저장 금액 대조 (2026-10-03, CRITICAL) ───────────────────────────────────
  // 이 엔드포인트는 "결제금액이 0원인 주문(쿠폰·포인트 전액)"을 결제창 없이 확정하는 용도다.
  // 토큰만 있으면 호출할 수 있으므로 클라이언트 주장이 아니라 서버에 저장된 orders.final_amount를 기준으로
  // 판정한다 — 0원이 아니면 거부(유료 주문을 이 경로로 우회 확정할 수 없다. api/checkout/pay-free와 동일 원칙).
  // 주문이 없는 예약은 비교할 금액이 없으므로 확정하지 않는다(2026-10-03 폐쇄 — Stephen 승인).
  // Production 조사 시점에 주문 없는 신청대기 예약이 0건이었고, 장바구니 신청은 항상 주문을 만든다.
  // 쿠폰·포인트도 body가 아니라 주문에 저장된 값(order_coupons·selected_points)으로 소진한다.
  if (!orderId) {
    return json({ error: '주문 정보가 없어 결제를 진행할 수 없습니다.', code: 'ORDER_REQUIRED' }, { status: 409 })
  }
  {
    const { data: orderRow, error: orderErr } = await admin
      .from('orders')
      .select('final_amount')
      .eq('id', orderId)
      .maybeSingle()
    const finalAmount = Number((orderRow as { final_amount: number | string | null } | null)?.final_amount ?? NaN)
    if (orderErr || !orderRow || !Number.isFinite(finalAmount)) {
      console.error('[contracts/pay-mock] 주문 금액 조회 실패:', orderErr?.message ?? 'no order row')
      return json({ error: '주문 정보를 확인할 수 없습니다.' }, { status: 500 })
    }
    if (finalAmount > 0) {
      return json({ error: '결제가 필요한 주문입니다. 결제를 진행해 주세요.', code: 'PAYMENT_REQUIRED' }, { status: 402 })
    }
  }

  // 쿠폰·포인트 소진과 결제확정은 한 번에(Migration #873) — 서명·0원을 잠근 상태에서 다시 확인하고,
  // 하나라도 실패하면 전부 되돌린다. 쿠폰·포인트는 주문 저장값을 쓰며, body 의 couponIds 는
  // 다중쿠폰 이전(order_coupons 행이 없는) 주문에서만 쓰인다.
  // 같은 주문의 형제 예약도 함께 확정된다(mark_reservation_payment_confirmed_order 재사용).
  const { data: confirmData, error: rpcErr } = await admin.rpc('confirm_free_contract_order', {
    p_reservation_id: reservationId,
    p_fallback_coupon_ids: couponIds,
  })
  if (rpcErr) {
    if (rpcErr.message.includes('COUPON_STACK_REJECTED')) {
      return json({ error: '이 주문의 쿠폰을 사용할 수 없어 결제를 완료하지 못했어요. 상담채팅으로 문의해 주세요.', code: 'COUPON_REJECTED' }, { status: 409 })
    }
    if (rpcErr.message.includes('POINTS_REJECTED')) {
      // 신청 뒤 잔액이 줄었으면 주문을 현재 잔액 기준으로 재보정해(결제금액이 0원에서 올라감) 다시 결제하게 한다
      if (rpcErr.message.includes('INSUFFICIENT_POINTS')) {
        await admin.rpc('sync_order_after_composition_change', { p_order_id: orderId })
        return json({ error: '보유 포인트가 부족해 사용 포인트가 조정되었어요. 화면을 새로고침해 결제 금액을 확인해 주세요.', code: 'POINTS_ADJUSTED' }, { status: 409 })
      }
      return json({ error: '포인트 사용 처리에 실패했습니다. 잠시 후 다시 시도해 주세요.', code: 'POINTS_UNAVAILABLE' }, { status: 409 })
    }
    if (rpcErr.message.includes('NOT_SIGNED')) {
      return json({ error: '계약서에 서명한 뒤에 결제를 진행해 주세요.', code: 'NOT_SIGNED' }, { status: 409 })
    }
    if (rpcErr.message.includes('NOT_FREE')) {
      // 쿠폰 재계산에서 부족해진 포인트가 줄면 POINTS_REJECTED 대신 NOT_FREE 가 난다 — 되돌려진 저장값은 0원 그대로라
      // 그냥 두면 새로고침해도 같은 거절이 반복된다. 잔액이 모자란 경우에만 주문을 다시 맞춘다.
      if (reservationUserId && await isShortOfPoints(admin, reservationUserId, orderId)) {
        await admin.rpc('sync_order_after_composition_change', { p_order_id: orderId })
        return json({ error: '보유 포인트가 부족해 사용 포인트가 조정되었어요. 화면을 새로고침해 결제 금액을 확인해 주세요.', code: 'POINTS_ADJUSTED' }, { status: 409 })
      }
      return json({ error: '결제 금액이 바뀌었어요. 화면을 새로고침해 확인해 주세요.', code: 'PAYMENT_REQUIRED' }, { status: 402 })
    }
    console.error('[contracts/pay-mock] confirm_free_contract_order 실패:', rpcErr)
    return json({ error: '결제 처리 중 오류가 발생했습니다.' }, { status: 500 })
  }
  const result = confirmData as {
    already: boolean
    confirmed: boolean
    coupon_used?: boolean
    redeemed_code?: string | null
    points_deducted?: number
  } | null
  if (result?.already) {
    // 동시 요청의 두 번째 — 알림·소진을 다시 하지 않는다
    return json({
      ok:               true,
      confirmed:        result.confirmed,
      alreadyProcessed: true,
      reservationCode:  reservation.reservation_code,
    })
  }
  const confirmed = result?.confirmed === true

  if (confirmed === true && reservationUserId) {
    // 결제완료 관리자 푸시 — 승인 관련 고객 알림과 별도로 즉시 발송
    await sendPaymentCompletedAdminPush(admin, reservationId, reservationUserId, 0)

    // 채팅 알림 + 고객 푸시 — 공용 헬퍼로 통합 (NTF-C2 수정, 2026-08-31)
    // mode='hold' 시 채팅·푸시 둘 다 보류. 푸시는 §4 판정 이후에만 발송 — service-operations.md §4/§15
    const notifyPlan = await resolveApprovalNotifyPlan(admin, reservationId)
    await sendApprovalNotifications(admin, reservationId, notifyPlan)
  }

  // 구독 "혜택관리" 무료배송(FREE_SHIPPING) 소진 — 판정(preview)과 소진(consume) 분리(Migration
  // 554, 2026-09-27). 청구금액에 대한 0원 반영은 이미 hold 신청 시점(create-order)에
  // p_consume:false로 미리 판정돼 orders.delivery_fee/final_amount에 반영되어 있다 — 여기서는
  // "실제로 결제가 확정됐으니 이번 달 사용횟수를 소진해도 되는가"만 p_consume:true로 확정한다
  // (쿠폰·포인트의 use_coupon/use_points와 동일하게 결제 확정 시점에만 소진). 이 호출이
  // applies:false(예: hold~결제확정 사이 다른 주문이 월 한도를 먼저 소진)를 반환해도 이미 확정된
  // 청구액(orders.final_amount)은 되돌리지 않는다 — use_coupon 거부 시 되돌리지 않는 것과 동일한
  // 기존 원칙(실제 청구가 이미 끝난 뒤에는 금액을 사후 변경하지 않음). fail-soft.
  if (confirmed === true && reservationUserId && orderId) {
    try {
      const { data: orderItemsForShipping } = await admin
        .from('order_items')
        .select('reservation_id')
        .eq('order_id', orderId)
      const siblingReservationIds = ((orderItemsForShipping ?? []) as { reservation_id: number }[])
        .map((row) => row.reservation_id)

      if (siblingReservationIds.length > 0) {
        const { error: shippingErr } = await admin.rpc('apply_subscription_free_shipping', {
          p_user_id: reservationUserId,
          p_reservation_ids: siblingReservationIds,
          p_consume: true,
        })
        if (shippingErr) {
          console.error('[contracts/pay-mock] apply_subscription_free_shipping(consume) 실패:', shippingErr)
        }
      }
    } catch (err) {
      console.error('[contracts/pay-mock] 구독 무료배송 소진 중 예외:', err instanceof Error ? err.message : err)
    }
  }

  return json({
    ok:               true,
    confirmed,
    reservationCode:  reservation.reservation_code,
    couponUsed:       result?.coupon_used === true,
    couponRedeemedCode: result?.redeemed_code ?? null,
    couponError:      null,
    pointsDeducted:   result?.points_deducted ?? 0,
    pointsOk: true,
  })
}
