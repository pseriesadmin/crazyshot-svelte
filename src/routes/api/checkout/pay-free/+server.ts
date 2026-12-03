import { json } from '@sveltejs/kit'
import { createClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_URL } from '$env/static/public'
import { loadDirectPayOrder, finalizeDirectPayment, buildPaidSuccessQuery } from '$lib/server/checkout/directPay'
import type { RequestHandler } from './$types'

// 판매전용 단독 주문 — 쿠폰·포인트로 결제금액이 0원이 된 경우 결제창 없이 바로 확정 (2026-10-01)
// 계약서명 흐름의 api/contracts/[token]/pay-mock(0원 분기)과 같은 확정 RPC를 쓰되 로그인 세션 + 주문 소유로 인증한다.
// 금액은 서버에 저장된 orders.final_amount만 본다 — 0원이 아니면 거부(유료 주문을 이 경로로 우회 확정할 수 없다).
const CONFIRM_REJECTIONS: Record<string, number> = { ORDER_CHANGED: 409, NOT_FREE: 400, NOT_DIRECT_PAY: 400, ORDER_NOT_FOUND: 400, FEE_CHANGED: 400 }

// 쿠폰·포인트 소진 실패(Migration 872) — 확정되지 않았으므로 고객이 선택을 바꿔 다시 신청한다
const CONSUME_REJECTIONS = [
  { match: 'COUPON_STACK_REJECTED', code: 'COUPON_REJECTED', error: '선택한 쿠폰을 사용할 수 없어요. 쿠폰을 해제하고 다시 신청해 주세요.' },
  { match: 'POINTS_REJECTED', code: 'POINTS_REJECTED', error: '보유 포인트가 부족해요. 사용할 포인트를 확인하고 다시 신청해 주세요.' },
]

export const POST: RequestHandler = async ({ locals, request }) => {
  const { session } = await locals.safeGetSession()
  if (!session) return json({ ok: false, error: '로그인이 필요합니다.' }, { status: 401 })

  const body = (await request.json().catch(() => ({}))) as { orderId?: unknown }
  const orderId = Number(body.orderId)
  const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

  const loaded = await loadDirectPayOrder(admin, orderId, session.user.id)
  if (!loaded.ok) {
    if (loaded.code === 'ALREADY_PAID') return json({ ok: true, alreadyProcessed: true })
    return json({ ok: false, error: '결제할 수 없는 주문입니다.', code: loaded.code }, { status: loaded.code === 'NOT_OWNER' ? 403 : 400 })
  }
  const order = loaded.order
  if (order.finalAmount !== 0) {
    return json({ ok: false, error: '결제금액이 0원이 아닌 주문입니다.', code: 'NOT_FREE' }, { status: 400 })
  }

  // 확인한 줄만, 줄·주문을 잠근 채 확정한다(#869) — 확인과 처리 사이에 덧붙은 줄이 함께 확정되지 않게
  const { data: confirmed, error: rpcErr } = await admin.rpc('confirm_free_sale_order', {
    p_user_id: session.user.id,
    p_order_id: orderId,
    p_reservation_ids: order.reservationIds,
  })
  if (rpcErr) {
    const consume = CONSUME_REJECTIONS.find((c) => rpcErr.message.includes(c.match))
    if (consume) return json({ ok: false, error: consume.error, code: consume.code }, { status: 400 })
    const code = Object.keys(CONFIRM_REJECTIONS).find((c) => rpcErr.message.includes(c))
    if (rpcErr.message.includes('ALREADY_PAID')) return json({ ok: true, alreadyProcessed: true })
    if (code) return json({ ok: false, error: '결제할 수 없는 주문입니다.', code }, { status: CONFIRM_REJECTIONS[code] })
    console.error('[checkout/pay-free] confirm_free_sale_order 실패:', rpcErr)
    return json({ ok: false, error: '결제 처리 중 오류가 발생했습니다.' }, { status: 500 })
  }
  const row = (confirmed as Array<{ selected_points: number; user_coupon_ids: string[] }> | null)?.[0]
  if (!row) return json({ ok: false, error: '주문 확정에 실패했습니다.' }, { status: 500 })

  // 쿠폰·포인트는 확정 시점(잠금 안)의 값으로 소진한다
  const finalOrder = { ...order, selectedPoints: row.selected_points, userCouponIds: row.user_coupon_ids }
  const { couponError } = await finalizeDirectPayment(admin, { userId: session.user.id, order: finalOrder, paidAmount: 0 })
  const successQuery = await buildPaidSuccessQuery(admin, finalOrder, null)
  return json({ ok: true, couponError, successQuery })
}
