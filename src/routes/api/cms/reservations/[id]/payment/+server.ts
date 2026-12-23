import { requireMenuAccessApi } from '$lib/server/requireMenuAccess'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_URL } from '$env/static/public'
import { env } from '$env/dynamic/private'
import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { getCmsRoleForAction } from '$lib/server/getCmsRoleForAction'
import { hasSettingsAccess } from '$lib/utils/cmsPermissions'
import { sendReservationLifecyclePush } from '$lib/server/push'
import { cancelDelivery, DheroApiError } from '$lib/server/dhero'
import { isDheroBooking } from '$lib/server/dheroOrderUnits'
import { rpcRetryWithFailSoftLog } from '$lib/server/rpcRetryWithFailSoftLog'
import { checkOrderCancelLock } from '$lib/server/cancelLockGuard'
import { findOrderPaymentTransaction } from '$lib/server/findOrderPaymentTransaction'

export const GET: RequestHandler = async ({ params, locals }) => {
  const denied = await requireMenuAccessApi(locals, 'rental.reservation')
  if (denied) return denied
  const cmsRole = await getCmsRoleForAction(locals)
  if (!cmsRole) return json({ error: 'Unauthorized' }, { status: 401 })
  // 정책 결정 2026-11-11(Stephen): 결제정보 탭은 파트너 접근 불가 — 결제 상세(PG 원문 포함)는 매니저 이상만
  if (!hasSettingsAccess(cmsRole)) return json({ error: '결제정보는 매니저 이상만 볼 수 있습니다.' }, { status: 403 })

  const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

  const { data, error } = await findOrderPaymentTransaction(admin, Number(params.id))

  if (error) return json({ error: error.message }, { status: 500 })
  return json({ payment: data ?? null })
}

// PUT — 환불 처리 (Toss 전액 취소 → cancel_reservation_payment RPC)
// 권한: manager 이상 (security-auth.md CMS 역할 매트릭스 "환불 처리")
export const PUT: RequestHandler = async ({ params, locals, request }) => {
  const denied = await requireMenuAccessApi(locals, 'rental.reservation')
  if (denied) return denied
  // 2-E: 환불 처리(Toss 전액취소)는 예약변경·취소 권한(rental.change_cancel)도 필요 — 패널 [예약취소]·confirm-cancel과 같은 기준
  const cancelDenied = await requireMenuAccessApi(locals, 'rental.change_cancel')
  if (cancelDenied) return cancelDenied
  const { session } = await locals.safeGetSession()
  if (!session) return json({ error: '인증 필요' }, { status: 401 })

  const cmsRole = await getCmsRoleForAction(locals)
  if (!cmsRole || !hasSettingsAccess(cmsRole)) {
    return json({ error: '환불은 매니저 이상 권한이 필요합니다.' }, { status: 403 })
  }

  const reservationId = Number(params.id)
  if (!Number.isFinite(reservationId)) return json({ error: '잘못된 예약 ID' }, { status: 400 })

  const body = await request.json().catch(() => ({})) as { cancelReason?: string }
  const cancelReason = typeof body.cancelReason === 'string' && body.cancelReason.trim()
    ? body.cancelReason.trim()
    : '관리자 환불'

  const tossSecretKey = env.TOSS_SECRET_KEY
  if (!tossSecretKey) return json({ error: '서버 설정 오류입니다.' }, { status: 500 })

  const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

  // 1. payment_key 조회 — 이 예약이 대표가 아닌 형제 예약이어도 같은 주문의 결제 행을 찾는다
  //    (findOrderPaymentTransaction, GET과 동일 로직 — 2026-08-31 CRITICAL 수정)
  const { data: pt } = await findOrderPaymentTransaction(admin, reservationId)

  const ptRow = pt as { payment_key?: string | null; status?: string | null } | null
  const paymentKey = ptRow?.payment_key
  if (!paymentKey) return json({ error: '결제 정보를 찾을 수 없습니다.' }, { status: 404 })

  // 더블가드: 이미 cancelled이거나 done이 아닌 결제는 환불 불가
  if (ptRow?.status !== 'done') {
    return json({ error: '환불 가능한 결제 상태가 아닙니다. (이미 취소됐거나 결제 미완료)' }, { status: 400 })
  }

  // 더블가드: 예약 상태 확인 — 이미 cancelled인 예약은 환불 불가
  const { data: rv } = await admin
    .from('rental_reservations')
    .select('status')
    .eq('id', reservationId)
    .maybeSingle()
  if ((rv as { status?: string } | null)?.status === 'cancelled') {
    return json({ error: '이미 취소된 예약입니다.' }, { status: 400 })
  }

  // 환불 전에 주문 전체의 현재 단계를 다시 확인한다(고객 수령 이후는 환불 불가 — 패널 [예약취소]와 같은 기준)
  const lock = await checkOrderCancelLock(admin, reservationId)
  if (!lock.ok) return json({ error: lock.message }, { status: lock.status })

  // 2. Toss 전액 취소 API (결제 취소는 Toss가 먼저, DB는 RPC에서)
  const tossAuth = 'Basic ' + Buffer.from(`${tossSecretKey}:`).toString('base64')
  const tossRes  = await fetch(`https://api.tosspayments.com/v1/payments/${encodeURIComponent(paymentKey)}/cancel`, {
    method:  'POST',
    headers: { Authorization: tossAuth, 'Content-Type': 'application/json' },
    body:    JSON.stringify({ cancelReason }),
  })
  const tossData = await tossRes.json() as Record<string, unknown>

  if (!tossRes.ok) {
    const code    = (tossData.code    as string) ?? 'TOSS_ERROR'
    const message = (tossData.message as string) ?? '결제 취소에 실패했습니다.'
    return json({ error: `[${code}] ${message}` }, { status: 400 })
  }

  // 3. DB 상태 갱신 — cancel_reservation_payment RPC (rpcRetryWithFailSoftLog: 3회 재시도 + fail-soft)
  // RSV-B-C1 (GATE B Q1 확정): Toss 취소는 이미 완료됐으므로 RPC만 최대 3회 재시도.
  type CancelResult = { success: boolean; payment_key?: string; cancelled_reservation_ids?: number[]; error?: string; error_code?: string }

  const { rpcResult, failed: rpcFailed, failureReason } = await rpcRetryWithFailSoftLog<CancelResult>({
    admin,
    rpcName: 'cancel_reservation_payment',
    rpcParams: {
      p_reservation_id: reservationId,
      p_admin_id:       session.user.id,
      p_cancel_reason:  cancelReason,
    },
    isSuccess: (r) => r !== null && r.success !== false,
    paymentKey,
    reservationId,
    contextLabel: '관리자 환불',
  })

  if (rpcFailed) {
    return json(
      { error: `DB 반영 실패: ${failureReason}. Toss 취소는 이미 완료됐습니다 — Toss 콘솔에서 직접 확인해주세요.` },
      { status: 500 },
    )
  }

  const cancelledIds: number[] = rpcResult?.cancelled_reservation_ids ?? []

  // 4. 취소된 예약 각각에 알림·두발히어로 취소 — fail-soft (환불 자체는 이미 완료)
  for (const rsvId of cancelledIds) {
    // 채팅 알림 (reservation_cancelled — AUTO_NOTIFY 매핑)
    try {
      await admin.rpc('send_rental_chat_notification', {
        p_reservation_id: rsvId,
        p_notify_type:    'reservation_cancelled',
      })
    } catch (e) {
      console.error(`[refund/chat-notify] fail-soft [${rsvId}]:`, e instanceof Error ? e.message : e)
    }
    // 브라우저 푸시
    try {
      await sendReservationLifecyclePush(admin, rsvId, 'reservation_cancelled')
    } catch (e) {
      console.error(`[refund/push-notify] fail-soft [${rsvId}]:`, e instanceof Error ? e.message : e)
    }
    // 두발히어로 취소 — tracking_number + courier_code 있을 때만 (P3-2: isDheroBooking 가드)
    try {
      const { data: rsvRow } = await admin
        .from('rental_reservations')
        .select('tracking_number, courier_code')
        .eq('id', rsvId)
        .maybeSingle()
      const trackingNumber = (rsvRow as { tracking_number?: string | null } | null)?.tracking_number
      const courierCode = (rsvRow as { courier_code?: string | null } | null)?.courier_code
      if (trackingNumber && isDheroBooking(courierCode)) {
        try {
          await cancelDelivery(trackingNumber)
        } catch (e) {
          // 412: 이미 취소됨 등 — 무시 가능
          if (!(e instanceof DheroApiError && e.statusCode === 412)) {
            console.error(`[refund/dhero-cancel] fail-soft [${rsvId}]:`, e instanceof Error ? e.message : e)
          }
        }
      }
    } catch (e) {
      console.error(`[refund/dhero-lookup] fail-soft [${rsvId}]:`, e instanceof Error ? e.message : e)
    }
  }

  return json({ ok: true, cancelledIds })
}
