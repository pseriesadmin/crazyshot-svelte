import { json } from '@sveltejs/kit'
import { createClient } from '@supabase/supabase-js'
import { env } from '$env/dynamic/private'
import { getSupabaseUrl } from '$lib/env/supabasePublic'
import { validateLateFeeAccess } from '$lib/server/lateFeeUtils'
import { notifyLateFeePaid } from '$lib/server/lateFeeNotify'
import { orderProductLabel } from '$lib/server/orderUnitNotice'
import { loadLateFeeGroup } from '$lib/server/lateFeeGroup'
import type { RequestHandler } from './$types'

// 연체료 결제 (임시 자동승인)
// confirm-mock/+server.ts와 동일한 "버튼 클릭 → 즉시 서버 처리" 패턴
// 실제 토스 연동(S1-M3 BLOCKED)과 무관 — PG 미연동 시범서비스용

export const POST: RequestHandler = async ({ params, locals, request }) => {
  const { session } = await locals.safeGetSession()
  if (!session) return json({ success: false, error: '인증 필요' }, { status: 401 })

  const lateFeeId = params.id
  if (!lateFeeId) {
    return json({ success: false, error: '연체료 ID가 필요합니다.' }, { status: 400 })
  }

  const admin = createClient(getSupabaseUrl(), env.SUPABASE_SERVICE_ROLE_KEY)

  // 소유권 + 중복결제 방지 검증 (lateFeeUtils 헬퍼 사용)
  const validation = await validateLateFeeAccess(lateFeeId, session.user.id, admin)
  if (!validation.ok) {
    return json({ success: false, error: validation.error }, { status: validation.status })
  }

  // 완료 알림의 기준 장비 — 링크의 장비가 이미 결제돼 있으면 이번에 결제되는 첫 미납 장비(결제 전에 정한다)
  let noticeFee = { id: lateFeeId, reservationId: validation.lateFee.reservation_id }
  if (validation.lateFee.is_paid) {
    try {
      const first = (await loadLateFeeGroup(admin, validation.lateFee.reservation_id)).find((i) => !i.is_paid)
      if (first) noticeFee = { id: first.id, reservationId: first.reservation_id }
    } catch { /* 확인 실패 — 링크의 장비 기준 */ }
  }

  // 화면에 보여준 예약 합계 — 주면 같은 예약의 미납분을 한 번에 결제하고, 없으면 이 1건만(옛 화면 호환)
  let expectedTotal: number | null = null
  try {
    const body = (await request.json()) as { expected_total?: unknown }
    if (typeof body.expected_total === 'number' && Number.isFinite(body.expected_total) && body.expected_total > 0) {
      expectedTotal = body.expected_total
    }
  } catch { /* 본문 없음 */ }

  // RPC로 결제 처리 (RPC 내부가 auth.uid() 기준으로 소유권을 재검증하므로 반드시
  // locals.supabase(관리자/고객 실세션)로 호출해야 함 — service_role로 호출하면 auth.uid()가
  // NULL이라 RPC가 항상 401을 반환한다. 2026-08-16 QA 재검증: p_user_id를 클라이언트가 직접
  // 넘기던 구조는 타인 UUID를 알면 대신 결제완료 처리할 수 있는 약점이라 제거함)
  type PayRpcResult = { ok: boolean; error?: string; fee_amount?: number; count?: number; status?: number }
  const { data: rpcResult, error: rpcErr } = await (locals.supabase.rpc as unknown as (
    fn: string, args: Record<string, unknown>
  ) => Promise<{ data: unknown; error: { message: string } | null }>)('pay_late_fee_mock', {
    p_late_fee_id: lateFeeId,
    ...(expectedTotal !== null ? { p_expected_total: expectedTotal } : {}),
  })

  if (rpcErr) {
    console.error('[late-fee/pay-mock] pay_late_fee_mock RPC 실패:', rpcErr)
    return json({ success: false, error: '결제 처리 중 오류가 발생했습니다.' }, { status: 500 })
  }

  const result = rpcResult as PayRpcResult | null
  if (!result?.ok) {
    const status = result?.status ?? 500
    return json({ success: false, error: result?.error ?? '결제 실패' }, { status })
  }

  // 결제 완료 알림 — 채팅 대화카드 + 푸시 + 문자(공용 함수, 2026-11-02 Stephen 지시). 세션 조회는 공용 함수 안에서
  // find_or_create_general_chat_session RPC 경유(결함A/B-2·coupon-gift와 동일 유형의 세션단절 방지, reservation-rental-execution.md §0-3).
  // 모든 단계가 fail-soft라 알림 실패가 결제 응답에 영향을 주지 않는다.
  const paidAmount = Number(result.fee_amount ?? validation.lateFee.fee_amount)
  const productLabel = (result.count ?? 1) > 1
    ? await orderProductLabel(admin, noticeFee.reservationId, result.count ?? 1).catch(() => undefined)
    : undefined
  await notifyLateFeePaid(admin, {
    lateFeeId:     noticeFee.id,
    reservationId: noticeFee.reservationId,
    feeAmount:     paidAmount,
    userId:        session.user.id,
    ...(productLabel ? { productLabel } : {}),
  })

  return json({
    success:    true,
    fee_amount: paidAmount,
    hours_late: validation.lateFee.hours_late,
  })
}
