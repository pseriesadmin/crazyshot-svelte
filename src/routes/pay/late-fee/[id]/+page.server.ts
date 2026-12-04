/**
 * /pay/late-fee/[id] — 연체료 결제 랜딩 페이지 서버 로드
 * window.open(_blank)으로 채팅 CTA에서 열리는 별도 창
 * 소유권 검증: 고객 A가 고객 B의 연체료에 접근 불가
 */
import { error, redirect } from '@sveltejs/kit'
import { createClient } from '@supabase/supabase-js'
import { env } from '$env/dynamic/private'
import { getSupabaseUrl } from '$lib/env/supabasePublic'
import { loadLateFeeGroup, unpaidTotal, type LateFeeGroupItem } from '$lib/server/lateFeeGroup'
import { applyParentFieldsToRowProducts } from '$lib/server/products/resolveParentProductFields'
import type { PageServerLoad } from './$types'

export interface LateFeeDetail {
  id: string
  reservation_id: number
  fee_amount: number
  hours_late: number
  is_paid: boolean
  paid_at: string | null
  reservation_code: string | null
  end_date: string | null
}

/** 결제 대상 1건(장비 1대분) */
export interface LateFeeLine {
  id: string
  product_name: string
  hours_late: number
  fee_amount: number
}

export const load: PageServerLoad = async ({ params, locals, url }) => {
  const { session } = await locals.safeGetSession()
  if (!session) throw redirect(303, `/auth/login?redirect=${encodeURIComponent(url.pathname)}`)

  const lateFeeId = params.id
  if (!lateFeeId) throw redirect(303, '/account')

  const admin = createClient(getSupabaseUrl(), env.SUPABASE_SERVICE_ROLE_KEY)

  // 1단계: late_fees 조회
  const { data: feeRaw, error: feeErr } = await admin
    .from('late_fees')
    .select('id, reservation_id, fee_amount, hours_late, is_paid, paid_at')
    .eq('id', lateFeeId)
    .maybeSingle()

  if (feeErr || !feeRaw) throw redirect(303, '/account')

  const fee = feeRaw as {
    id: string
    reservation_id: number
    fee_amount: number
    hours_late: number
    is_paid: boolean
    paid_at: string | null
  }

  // 2단계: 예약 소유권 + 예약 정보 조회
  const { data: reservationRaw, error: resErr } = await admin
    .from('rental_reservations')
    .select('id, user_id, reservation_code, end_date')
    .eq('id', fee.reservation_id)
    .maybeSingle()

  if (resErr || !reservationRaw) throw redirect(303, '/account')

  const reservation = reservationRaw as {
    id: number
    user_id: string
    reservation_code: string | null
    end_date: string | null
  }

  // 소유권 검증 — 다른 고객의 연체료 접근 차단
  if (reservation.user_id !== session.user.id) {
    throw redirect(303, '/account')
  }

  const lateFee: LateFeeDetail = {
    id:               fee.id,
    reservation_id:   fee.reservation_id,
    fee_amount:       fee.fee_amount,
    hours_late:       fee.hours_late,
    is_paid:          fee.is_paid,
    paid_at:          fee.paid_at,
    reservation_code: reservation.reservation_code,
    end_date:         reservation.end_date,
  }

  // 3단계: 같은 예약(주문)의 연체료 — 미납분을 한 번에 결제한다. 미납이 없으면 결제 완료 화면
  let group: LateFeeGroupItem[]
  try {
    group = await loadLateFeeGroup(admin, fee.reservation_id)
  } catch (err) {
    console.error('[pay/late-fee] 예약 연체료 조회 실패:', err)
    throw error(500, '연체료를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.')
  }
  const unpaid = group.filter((i) => !i.is_paid)
  const shown = unpaid.length > 0 ? unpaid : group

  const { data: nameRows } = await admin
    .from('rental_reservations')
    .select('id, user_id, products!rental_reservations_product_id_fkey(name, parent_product_id)')
    .in('id', shown.map((i) => i.reservation_id))
    .eq('user_id', session.user.id)
  type NameRow = { id: number; products: { name?: string } | { name?: string }[] | null }
  const rows = (nameRows ?? []) as unknown as NameRow[]
  await applyParentFieldsToRowProducts(rows, ['name'], admin)
  const names = new Map(rows.map((r) => [r.id, (Array.isArray(r.products) ? r.products[0]?.name : r.products?.name) ?? '상품']))

  const lines: LateFeeLine[] = shown.map((i) => ({
    id: i.id,
    product_name: names.get(i.reservation_id) ?? '상품',
    hours_late: i.hours_late,
    fee_amount: Number(i.fee_amount),
  }))
  const total = unpaid.length > 0 ? unpaidTotal(group) : lines.reduce((sum, l) => sum + l.fee_amount, 0)

  return { lateFee: { ...lateFee, is_paid: unpaid.length === 0 }, lines, total }
}
