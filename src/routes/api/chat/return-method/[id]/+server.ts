/**
 * GET /api/chat/return-method/[id] — 현재 반납 방법 + 예약 상태 조회
 * PUT /api/chat/return-method/[id] — 반납 방법 변경 (in_use 진입 전에만 허용)
 *
 * 보안:
 *  - 로그인 필수 (session 검증)
 *  - 소유권 검증 (rental_reservations.user_id === session.user.id)
 *  - status가 in_use 이상이면 PUT 차단 (서버측 강제)
 *
 * 저장은 change_reservation_return_method(서버 전용, #864) — 소유·상태 검증을 DB 에서도 한 번 더 한다.
 * 배송 반납 여부가 바뀌면 같은 함수가 배송비를 총액에 반영하고, 계약·결제 뒤의 배송 반납 변경은 거절한다(#870).
 */
import { json, error } from '@sveltejs/kit'
import { createClient } from '@supabase/supabase-js'
import { env } from '$env/dynamic/private'
import { getSupabaseUrl } from '$lib/env/supabasePublic'
import type { RequestHandler } from './$types'

// in_use 이상 상태 = 반납방법 변경 차단
const LOCKED_STATUSES = new Set([
  'in_use', 'return_requested', 'returned', 'completed', 'damage_claimed',
])

function parseReservationId(idStr: string): number {
  const n = parseInt(idStr, 10)
  if (isNaN(n) || n <= 0) throw error(400, '유효하지 않은 예약 ID입니다.')
  return n
}

export const GET: RequestHandler = async ({ params, locals }) => {
  const { session } = await locals.safeGetSession()
  if (!session) throw error(401, '로그인이 필요합니다.')

  const reservationId = parseReservationId(params.id)

  const { data: res, error: resErr } = await locals.supabase
    .from('rental_reservations')
    .select('status, return_method, user_id')
    .eq('id', reservationId)
    .maybeSingle()

  if (resErr || !res) throw error(404, '예약을 찾을 수 없습니다.')

  const r = res as { status: string; return_method: string | null; user_id: string }
  if (r.user_id !== session.user.id) throw error(403, '접근 권한이 없습니다.')

  return json({
    status: r.status,
    return_method: r.return_method ?? null,
    is_locked: LOCKED_STATUSES.has(r.status),
  })
}

export const PUT: RequestHandler = async ({ request, params, locals }) => {
  const { session } = await locals.safeGetSession()
  if (!session) throw error(401, '로그인이 필요합니다.')

  const reservationId = parseReservationId(params.id)

  const body = await request.json() as { return_method: string }
  const newReturnMethod = (body.return_method ?? '').trim()
  if (!newReturnMethod) throw error(400, '반납 방법을 선택해주세요.')

  // 소유권 검증 + 현재 상태 조회
  const { data: res, error: resErr } = await locals.supabase
    .from('rental_reservations')
    .select('status, user_id')
    .eq('id', reservationId)
    .maybeSingle()

  if (resErr || !res) throw error(404, '예약을 찾을 수 없습니다.')

  const r = res as { status: string; user_id: string }
  if (r.user_id !== session.user.id) throw error(403, '접근 권한이 없습니다.')

  if (LOCKED_STATUSES.has(r.status)) {
    throw error(409, '이미 대여가 진행 중이어서 반납 방법을 변경할 수 없습니다.')
  }

  // 반납 방법만 바꾸는 서버 전용 함수(#864) — 시각·수령 지점은 DB 가 기존 값을 유지한다.
  // set_reservation_shipment_method 는 신청 전 예약 전용(#865)이라 여기서 쓰지 않는다.
  const admin = createClient(getSupabaseUrl(), env.SUPABASE_SERVICE_ROLE_KEY ?? '')
  const { error: rpcErr } = await admin.rpc('change_reservation_return_method', {
    p_user_id:        session.user.id,
    p_reservation_id: reservationId,
    p_return_method:  newReturnMethod,
  })

  if (rpcErr) {
    if (rpcErr.message.includes('RETURN_METHOD_LOCKED')) {
      throw error(409, '반납 방법을 변경할 수 없는 상태입니다.')
    }
    if (rpcErr.message.includes('ORDER_CHANGED')) {
      throw error(409, '예약 내용이 방금 바뀌었어요. 다시 시도해 주세요.')
    }
    if (rpcErr.message.includes('RETURN_DELIVERY_LOCKED')) {
      throw error(409, '계약 진행 또는 결제 이후에는 배송 반납으로 바꿀 수 없어요. 상담채팅으로 문의해 주세요.')
    }
    throw error(500, '반납 방법 저장 중 오류가 발생했습니다.')
  }

  return json({ success: true, return_method: newReturnMethod })
}
