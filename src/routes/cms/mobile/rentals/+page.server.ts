import { requireMenuAccessAction } from '$lib/server/requireMenuAccess'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_URL } from '$env/static/public'
import { redirect, fail } from '@sveltejs/kit'
import type { Actions, PageServerLoad } from './$types'
import { getCmsRoleForAction } from '$lib/server/getCmsRoleForAction'
import { hasSettingsAccess } from '$lib/utils/cmsPermissions'
import { clearIssuedContractContent } from '$lib/server/clearIssuedContractHelper'
import { attachRentalDaysLabel } from '$lib/server/rentalDaysLabel'

import type { RentalListRow } from '../../reservation/+page.server'
export type { RentalListRow }

// 데스크톱 /cms/rentals/+page.server.ts와 동일 스코프(예약 단계 제외, 대여 라이프사이클 전용).
// 데스크톱 파일은 변경하지 않으므로 동일 상수를 이 파일에도 유지한다.
const RENTAL_STATUSES = ['confirmed', 'shipped', 'in_use', 'return_requested', 'returned', 'completed', 'damage_claimed']

// 목록 상단 [수령]·[반납] 버튼(?view=) — 앞으로 처리할 건만 남기고 예정일시 순(지난 건이 맨 위). 정렬 키는 PC 대여현황과 같은 get_rental_list p_sort
const DUE_VIEWS = {
  pickup: { statuses: ['confirmed'], sort: 'pickup_asc' },
  return: { statuses: ['in_use', 'return_requested'], sort: 'delay_return_asc' },
} as const

// 스크롤 추가 불러오기 — ?count= 만큼 처음부터 다시 읽는다(상태 변경 뒤 새로고침에도 본 만큼 유지)
const PAGE_SIZE = 30
const MAX_COUNT = 600

// 고객을 기다리는 방문 상품(출고중)이 있는 주문 — 목록의 수령 방식 필터는 대표 상품만 보므로, 배송 상품이 대표인 섞인 주문까지 잡으려고 예약에서 직접 찾는다
async function loadVisitReady(admin: SupabaseClient, listArgs: Record<string, unknown>): Promise<{ rows: RentalListRow[]; error: { message: string } | null }> {
  const { data: visits, error: visitError } = await admin.from('rental_reservations').select('id').eq('status', 'shipped').eq('pickup_method', 'visit')
  if (visitError) return { rows: [], error: visitError }
  const visitIds = (visits ?? []).map((v) => v.id as number)
  if (visitIds.length === 0) return { rows: [], error: null }

  const { data: own, error: ownError } = await admin.from('order_items').select('order_id').in('reservation_id', visitIds)
  if (ownError) return { rows: [], error: ownError }
  const orderIds = [...new Set((own ?? []).map((o) => o.order_id as string | number))]
  const { data: items, error: itemsError } = orderIds.length > 0
    ? await admin.from('order_items').select('reservation_id').in('order_id', orderIds)
    : { data: [], error: null }
  if (itemsError) return { rows: [], error: itemsError }

  const wanted = new Set([...visitIds, ...(items ?? []).map((i) => i.reservation_id as number)])
  const { data, error } = await admin.rpc('get_rental_list', { ...listArgs, p_include_statuses: ['shipped'], p_per_page: MAX_COUNT })
  return { rows: ((data ?? []) as RentalListRow[]).filter((r) => wanted.has(r.reservation_id)), error }
}

export const load: PageServerLoad = async ({ parent, url }) => {
  const { cmsRole } = await parent()
  if (!cmsRole) throw redirect(303, '/cms/login')

  const admin  = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
  const status = url.searchParams.get('status') ?? ''
  const search = url.searchParams.get('search') ?? ''
  const countParam = Number(url.searchParams.get('count'))
  const limit = Number.isInteger(countParam) ? Math.min(Math.max(countParam, PAGE_SIZE), MAX_COUNT) : PAGE_SIZE

  const viewParam = url.searchParams.get('view')
  const view = viewParam === 'pickup' || viewParam === 'return' ? viewParam : null

  const listArgs = {
    p_status:           status   || null,
    p_search:           search   || null,
    p_date_from:        null,
    p_date_to:          null,
    p_page:             1,
    p_per_page:         limit,
    p_include_statuses: view ? [...DUE_VIEWS[view].statuses] : RENTAL_STATUSES,
    p_group_by_order:   true, // 주문 1건 = 카드 1장(PC 대여현황과 같은 대표 행)
    ...(view ? { p_sort: DUE_VIEWS[view].sort } : {}),
  }
  // [수령]에는 출고검수를 마치고 고객을 기다리는 방문 예약(출고중)도 있어야 한다 — 배송 중인 예약은 제외
  const [main, visitReady] = await Promise.all([
    admin.rpc('get_rental_list', listArgs),
    view === 'pickup' ? loadVisitReady(admin, listArgs) : null,
  ])
  const error = main.error ?? visitReady?.error ?? null
  if (error) console.error('[cms/mobile/rentals] get_rental_list error:', error.message)

  const mainRows = (main.data ?? []) as RentalListRow[]
  const visitRows = visitReady?.rows ?? []
  const dueKey = (r: RentalListRow): string => `${r.rental_start} ${r.pickup_time ?? '24:00'}`
  const rentals = visitRows.length > 0
    ? [...mainRows, ...visitRows].sort((a, b) => dueKey(a).localeCompare(dueKey(b))).slice(0, limit)
    : mainRows
  const totalCount = (mainRows[0]?.total_count ?? 0) + visitRows.length
  const hasMore = totalCount > limit && limit < MAX_COUNT

  // 알림 링크(?selected=)로 연 예약이 이 목록에 없으면(신청대기·취소처럼 목록 대상이 아닌 상태 포함) 그 1건만 가져와 맨 위에 붙인다
  const selectedParam = url.searchParams.get('selected') ?? ''
  let selectedId = /^[1-9]\d*$/.test(selectedParam) ? Number(selectedParam) : null
  if (selectedId != null && !rentals.some((r) => r.reservation_id === selectedId)) {
    const { data: one, error: oneError } = await admin.rpc('get_rental_list', {
      p_status: null, p_search: null, p_date_from: null, p_date_to: null, p_page: 1, p_per_page: 1,
      p_reservation_id: selectedId, p_group_by_order: true,
    })
    if (oneError) console.error('[cms/mobile/rentals] 링크 예약 조회 실패:', oneError.message)
    const linked = (one as RentalListRow[] | null)?.[0]
    // 같은 주문의 다른 상품을 가리키는 링크는 대표 행으로 온다 — 이미 있으면 그 카드를 펼친다
    if (linked) {
      selectedId = linked.reservation_id
      if (!rentals.some((r) => r.reservation_id === linked.reservation_id)) rentals.unshift(linked)
    }
  }
  await attachRentalDaysLabel(admin, rentals)

  // 조회 실패를 '0건'으로 보이지 않게 화면에 따로 알린다
  return { rentals, totalCount, status, search, cmsRole, selectedId, view, limit, hasMore, loadError: !!error }
}

export const actions: Actions = {
  clearIssuedContract: async ({ request, locals }) => {
    const denied = await requireMenuAccessAction(locals, 'rental.reservation')
    if (denied) return denied
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!cmsRole || !hasSettingsAccess(cmsRole)) return fail(403, { error: '권한 없음' })

    const admin      = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
    const data       = await request.formData()
    const contractId = data.get('id') as string
    if (!contractId) return fail(400, { error: '계약서 ID가 없습니다.' })

    const result = await clearIssuedContractContent(contractId, admin)
    if (!result.ok) return fail(result.httpStatus, { error: result.error })
    return { ok: true }
  },
}
