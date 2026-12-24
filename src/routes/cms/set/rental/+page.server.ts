import { fail, redirect } from '@sveltejs/kit'
import { env } from '$env/dynamic/private'
import { getSupabaseUrl } from '$lib/env/supabasePublic'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { getCmsRoleForAction } from '$lib/server/getCmsRoleForAction'
import { hasSettingsAccess } from '$lib/utils/cmsPermissions'
import { syncNationalHolidays } from '$lib/server/holidaySync'
import { toAreaFromRegionNames, attachZipRanges, type ZipRange } from '$lib/utils/deliveryArea'
import { validateAddress } from '$lib/server/dhero'
import type { Actions, PageServerLoad } from './$types'

// database.ts에 신규 테이블/RPC 미등록 상태 — generate_typescript_types 이후 제거
function untypedFrom(sb: SupabaseClient, table: string) {
  return (sb as unknown as { from: (t: string) => ReturnType<SupabaseClient['from']> }).from(table)
}
function untypedRpc(sb: SupabaseClient, fn: string, args?: Record<string, unknown>) {
  return (sb as unknown as { rpc: (f: string, a?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }> }).rpc(fn, args)
}

// 임시 휴무일 날짜 서버 검증(QA L-3, 2026-09-24) — 형식 YYYY-MM-DD + 실존 날짜 + (옵션) 오늘(KST) 이전 금지.
// UI(달력)는 이미 과거 날짜를 막지만 조작된 요청·형식 오류가 Postgres 원문 에러로 노출되는 것을 방지.
// 실존 날짜는 왕복 변환으로 판정 — Date.parse는 2026-02-30 같은 날짜를 NaN이 아닌 값으로 통과시킴(재검수 지적).
// 수정(update) 시 날짜가 바뀌지 않았다면 과거 검증을 건너뛰어 이미 지난 항목의 사유 수정은 허용(checkPast=false).
function validateManualHolidayDate(date: string, checkPast = true): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return '날짜 형식이 올바르지 않습니다.'
  const parsed = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return '존재하지 않는 날짜입니다.'
  if (checkPast) {
    const todayKst = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10)
    if (date < todayKst) return '지난 날짜에는 임시 휴무일을 등록할 수 없습니다.'
  }
  return null
}

/** 반납 검수 항목(Migration #738) — 반납 필수 체크리스트 마스터. customer_visible = '고객검수'(고객 반납 등록 화면 노출) */
export interface ReturnInspectionItem {
  id: string
  item_key: string
  label: string
  customer_visible: boolean
  display_order: number
}

/** 반납 사진등록 항목(Migration #744) — 택배 반납 고객 반납정보 등록 화면의 사진 카드 마스터 */
export interface ReturnPhotoItem {
  id: string
  item_key: string
  label: string
  customer_visible: boolean
  display_order: number
}

const MAX_INSPECTION_LABEL = 100
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_PHOTO_LABEL = 50

// 검수 항목 테이블은 서버 전용(service_role만 접근)이라 load·액션 모두 서비스 키 클라이언트로 다룬다.
function inspectionAdmin(): SupabaseClient | null {
  const key = env.SUPABASE_SERVICE_ROLE_KEY
  return key ? createClient(getSupabaseUrl(), key) : null
}

const INSPECTION_ERRORS: Record<string, string> = {
  label_required: '검수항목을 입력해주세요.',
  label_too_long: `검수항목은 ${MAX_INSPECTION_LABEL}자 이내로 입력해주세요.`,
  limit_reached: '검수항목은 최대 20개까지 등록할 수 있습니다.',
  not_found: '이미 삭제되었거나 존재하지 않는 항목입니다.',
}

const PHOTO_ERRORS: Record<string, string> = {
  label_required: '사진등록 항목명을 입력해주세요.',
  label_too_long: `사진등록 항목명은 ${MAX_PHOTO_LABEL}자 이내로 입력해주세요.`,
  limit_reached: '사진등록 항목은 최대 10개까지 등록할 수 있습니다.',
  not_found: '이미 삭제되었거나 존재하지 않는 항목입니다.',
}

export interface RentalPeriodOption {
  id: string
  name: string
  display_order: number
  is_active: boolean
}

export interface RentalMethodOption {
  id: string
  name: string
  method_key: string | null
  display_order: number
  is_active: boolean
  is_bulk_delivery: boolean
  // 두발히어로 연동 대상 방식(배송 접수·반품·취소·동기화·주소 사전 확인) — 장바구니 "요청 A"(is_bulk_delivery)와 완전히 분리된
  // 전용 스위치(Migration #772, 2026-10-27). 기본 false, 켜기는 이 화면에서만.
  is_dhero_integration: boolean
  // 휴무일 캘린더 제한 대상(택배사 의존 여부) — is_bulk_delivery("요청 A" 전용)와는
  // 별개 목적(감사 RSC-B3, Migration #386). /cart courierClosedMap 적용 방식 판정에만 쓰임.
  is_courier_dependent: boolean
  // "배송 반납 허용 지정" — ON이면 수령이 배송이 아닐 때 반납 콤보에서 제외됨(Migration #440·#441·#443,
  // 2026-09-04) — is_bulk_delivery와 완전히 분리된 별개 플래그. 같은 방식이 두 플래그를
  // 동시에 true로 가질 수 없다(toggle RPC 상호배타 가드, Migration #441). 별도 마스터 토글
  // 없음(is_delivery_type=true 존재 자체가 활성화 조건).
  is_delivery_type: boolean
  // 사용자 장바구니 "수령방식" 화면 노출용 안내문구(예: "19시마감") — /cart 수령 탭에서
  // tab.deadline로 노출됨(cart/+page.server.ts 조회, cart/+page.svelte 렌더). CMS 목록에서
  // 배지 클릭 시 인라인 수정 가능(updateMethodDeadline 액션, 2026-09-21 후속 — 최초엔
  // 읽기 전용이었으나 Stephen 요청으로 기존 항목도 편집 가능하도록 확장).
  deadline_time: string | null
  // 사용자 장바구니 "반납방식" 화면 노출용 안내문구 — deadline_time과 완전히 독립된
  // 별도 필드(Migration #524, 2026-09-23 Stephen 요청). 같은 방식이 수령·반납 각각에서
  // 선택될 때 서로 다른 안내문구를 노출할 수 있도록 분리.
  return_deadline_time: string | null
}

export interface PickupPoint {
  id: string
  name: string
  address: string
  phone: string | null
  contact_person: string | null
  is_active: boolean
}

export interface RentalShippingSettings {
  enable_round_trip: boolean
  round_trip_fee: number | null
  enable_delivery: boolean
  delivery_fee: number | null
  enable_return: boolean
  return_fee: number | null
  shipping_guide: string
  locker_guide_text: string  // 무인보관함 안내문({방식} 토큰 = 방문대여/방문반납)
  max_rental_days: number | null  // [11] 최대 대여일수 (기본값 15일)
}

export interface DeliveryFeeDiscountTier {
  id: string
  min_rental_amount: number
  condition_types: ('long_term_rental' | 'sale_only_purchase' | 'rental_item')[]
  discount_rate: number
  is_active: boolean
}

export interface DeliveryCutoffSettings {
  enable_prev_day_check: boolean
  enable_fixed_holidays: boolean
  enable_manual_holidays: boolean
  holiday_guide_text: string
  updated_at: string
}

export interface PublicHolidayRow {
  id: string
  date: string
  name: string
  holiday_type: 'national' | 'manual'
  note: string | null
  is_active: boolean
}

export interface DeliveryServiceArea {
  id: string
  sido: string
  sigungu: string | null
  lat: number | null
  lng: number | null
  postal_code: string | null
  created_at: string
  /** 두발히어로 배송가능 우편번호 카탈로그 구간(없으면 null) */
  zipRanges: ZipRange[] | null
  /** 카탈로그의 우편번호 개수 */
  zipCount: number
}

/** 두발히어로 배송가능 우편번호 카탈로그의 시/군/구(등록 여부와 무관) — "+ 지역 추가" 후보 */
export interface DeliveryCatalogRegion {
  sido: string
  sigungu: string
  zipCount: number
  zipMin: number
  zipMax: number
}

const MAX_DELIVERY_AREAS = 300

export const load: PageServerLoad = async ({ locals, parent }) => {
  // 화면 데이터만 따로 요청하면 상위 확인(로그인·직원·메뉴 권한)을 건너뛸 수 있다 — 읽기 전에 여기서 다시 실행한다
  const { cmsRole } = await parent()
  if (!cmsRole) throw redirect(303, '/cms/login')
  const supabase = locals.supabase
  const todayIso = new Date().toISOString().slice(0, 10)

  const [periods, methods, branches, shippingRow, cutoffRow, holidays, discountTiers, deliveryAreas, zipRangeRes] = await Promise.all([
    untypedFrom(supabase, 'rental_period_options')
      .select('id, name, display_order, is_active')
      .is('deleted_at', null)
      .order('display_order'),

    untypedFrom(supabase, 'rental_method_options')
      .select('id, name, method_key, display_order, is_active, is_bulk_delivery, is_dhero_integration, is_courier_dependent, is_delivery_type, deadline_time, return_deadline_time')
      .is('deleted_at', null)
      .order('display_order'),

    supabase
      .from('pickup_points')
      .select('id, name, address, phone, contact_person, is_active')
      .is('deleted_at', null)
      .order('created_at'),

    untypedFrom(supabase, 'rental_shipping_settings')
      .select('enable_round_trip, round_trip_fee, enable_delivery, delivery_fee, enable_return, return_fee, shipping_guide, locker_guide_text, max_rental_days')
      .limit(1)
      .single(),

    untypedFrom(supabase, 'delivery_cutoff_settings')
      .select('enable_prev_day_check, enable_fixed_holidays, enable_manual_holidays, holiday_guide_text, updated_at')
      .limit(1)
      .single(),

    untypedFrom(supabase, 'public_holidays')
      .select('id, date, name, holiday_type, note, is_active')
      .gte('date', todayIso)
      .order('date'),

    untypedFrom(supabase, 'delivery_fee_discount_tiers')
      .select('id, min_rental_amount, condition_types, discount_rate, is_active')
      .is('deleted_at', null)
      .order('display_order')
      .order('created_at'),

    untypedFrom(supabase, 'delivery_service_areas')
      .select('id, sido, sigungu, lat, lng, postal_code, created_at')
      .is('deleted_at', null)
      .order('sido')
      .order('sigungu', { nullsFirst: true }),

    untypedRpc(supabase, 'get_delivery_zip_ranges'),
  ])

  // 반납 검수 항목 — 조회 실패(테이블 미적용 등)는 목록만 비우고 화면 전체는 계속 렌더링한다(fail-soft)
  let inspectionItems: ReturnInspectionItem[] = []
  let inspectionReady = false
  const inspectionClient = inspectionAdmin()
  if (inspectionClient) {
    const { data: inspRows, error: inspErr } = await untypedFrom(inspectionClient, 'return_inspection_items')
      .select('id, item_key, label, customer_visible, display_order')
      .is('deleted_at', null)
      .order('display_order')
    if (!inspErr) {
      inspectionItems = (inspRows ?? []) as unknown as ReturnInspectionItem[]
      inspectionReady = true
    }
  }

  // 반납 사진등록 항목 — 검수 항목과 같은 fail-soft
  let photoItems: ReturnPhotoItem[] = []
  let photoReady = false
  if (inspectionClient) {
    const { data: photoRows, error: photoErr } = await untypedFrom(inspectionClient, 'return_photo_items')
      .select('id, item_key, label, customer_visible, display_order')
      .is('deleted_at', null)
      .order('display_order')
    if (!photoErr) {
      photoItems = (photoRows ?? []) as unknown as ReturnPhotoItem[]
      photoReady = true
    }
  }

  type ZipRangeRow = { sido: string; sigungu: string; range_start: number; range_end: number; zip_count: number }
  const zipRows = ((zipRangeRes.data as ZipRangeRow[] | null) ?? [])
  const countByKey = new Map<string, number>()
  for (const r of zipRows) countByKey.set(`${r.sido}|${r.sigungu}`, (countByKey.get(`${r.sido}|${r.sigungu}`) ?? 0) + r.zip_count)
  const catalogMap = new Map<string, DeliveryCatalogRegion>()
  for (const r of zipRows) {
    const key = `${r.sido}|${r.sigungu}`
    const cur = catalogMap.get(key)
    if (cur) {
      cur.zipCount += r.zip_count
      cur.zipMin = Math.min(cur.zipMin, r.range_start)
      cur.zipMax = Math.max(cur.zipMax, r.range_end)
    } else {
      catalogMap.set(key, { sido: r.sido, sigungu: r.sigungu, zipCount: r.zip_count, zipMin: r.range_start, zipMax: r.range_end })
    }
  }
  const catalogRegions = [...catalogMap.values()]
  const areasWithZips = attachZipRanges(
    ((deliveryAreas as { data: Omit<DeliveryServiceArea, 'zipRanges' | 'zipCount'>[] | null }).data ?? []),
    zipRows,
  ).map((a) => ({ ...a, zipCount: countByKey.get(`${a.sido}|${a.sigungu ?? ''}`) ?? 0 }))

  return {
    periods: ((periods as { data: RentalPeriodOption[] | null }).data ?? []),
    methods: ((methods as { data: RentalMethodOption[] | null }).data ?? []),
    branches: (branches.data ?? []) as PickupPoint[],
    shippingSettings: ((shippingRow as { data: RentalShippingSettings | null }).data ?? null),
    cutoffSettings: ((cutoffRow as { data: DeliveryCutoffSettings | null }).data ?? null),
    holidays: ((holidays as { data: PublicHolidayRow[] | null }).data ?? []),
    discountTiers: ((discountTiers as { data: DeliveryFeeDiscountTier[] | null }).data ?? []),
    deliveryAreas: areasWithZips as DeliveryServiceArea[],
    catalogRegions,
    inspectionItems,
    inspectionReady,
    photoItems,
    photoReady,
  }
}

export const actions: Actions = {
  // ─── 반납 검수 항목(Migration #738) ────────────
  addInspectionItem: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const admin = inspectionAdmin()
    if (!admin) return fail(500, { error: '서버 설정 오류' })
    const data = await request.formData()
    const label = (data.get('label') as string | null)?.trim() ?? ''
    if (!label) return fail(400, { error: INSPECTION_ERRORS.label_required })
    if ([...label].length > MAX_INSPECTION_LABEL) return fail(400, { error: INSPECTION_ERRORS.label_too_long })
    const customerVisible = data.get('customer_visible') !== 'false'
    const { data: res, error } = await untypedRpc(admin, 'cms_upsert_return_inspection_item', {
      p_id: null,
      p_label: label,
      p_customer_visible: customerVisible,
    })
    if (error) return fail(500, { error: error.message })
    const r = res as { ok: boolean; error?: string } | null
    if (!r?.ok) return fail(400, { error: INSPECTION_ERRORS[r?.error ?? ''] ?? '추가에 실패했습니다.' })
    return { success: true }
  },

  // 항목명 수정(자동 저장)·'고객검수' 노출 토글 — 넘어온 값만 바꾼다
  updateInspectionItem: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const admin = inspectionAdmin()
    if (!admin) return fail(500, { error: '서버 설정 오류' })
    const data = await request.formData()
    const id = data.get('id') as string | null
    if (!id) return fail(400, { error: 'id required' })
    const rawLabel = data.get('label')
    const label = typeof rawLabel === 'string' ? rawLabel.trim() : null
    if (label !== null && !label) return fail(400, { error: INSPECTION_ERRORS.label_required })
    if (label !== null && [...label].length > MAX_INSPECTION_LABEL) return fail(400, { error: INSPECTION_ERRORS.label_too_long })
    const rawVisible = data.get('customer_visible')
    const customerVisible = rawVisible === null ? null : rawVisible !== 'false'
    if (label === null && customerVisible === null) return fail(400, { error: '변경할 내용이 없습니다.' })
    const { data: res, error } = await untypedRpc(admin, 'cms_upsert_return_inspection_item', {
      p_id: id,
      p_label: label,
      p_customer_visible: customerVisible,
    })
    if (error) return fail(500, { error: error.message })
    const r = res as { ok: boolean; error?: string } | null
    if (!r?.ok) return fail(400, { error: INSPECTION_ERRORS[r?.error ?? ''] ?? '저장에 실패했습니다.' })
    return { success: true }
  },

  deleteInspectionItem: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const admin = inspectionAdmin()
    if (!admin) return fail(500, { error: '서버 설정 오류' })
    const data = await request.formData()
    const id = data.get('id') as string | null
    if (!id) return fail(400, { error: 'id required' })
    const { data: res, error } = await untypedRpc(admin, 'cms_delete_return_inspection_item', { p_id: id })
    if (error) return fail(500, { error: error.message })
    const r = res as { ok: boolean; error?: string } | null
    if (!r?.ok) return fail(400, { error: INSPECTION_ERRORS[r?.error ?? ''] ?? '삭제에 실패했습니다.' })
    return { success: true }
  },

  reorderInspectionItems: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const admin = inspectionAdmin()
    if (!admin) return fail(500, { error: '서버 설정 오류' })
    const data = await request.formData()
    const raw = data.get('ids')
    if (typeof raw !== 'string') return fail(400, { error: 'ids required' })
    let ids: unknown
    try { ids = JSON.parse(raw) } catch { return fail(400, { error: 'ids invalid' }) }
    if (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string' || !UUID_RE.test(x))) return fail(400, { error: 'ids invalid' })
    const { error } = await untypedRpc(admin, 'cms_reorder_return_inspection_items', { p_ids: ids })
    if (error) return fail(500, { error: error.message })
    return { success: true }
  },

  // ─── 반납 사진등록 항목(Migration #744) ────────────
  addPhotoItem: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const admin = inspectionAdmin()
    if (!admin) return fail(500, { error: '서버 설정 오류' })
    const data = await request.formData()
    const label = (data.get('label') as string | null)?.trim() ?? ''
    if (!label) return fail(400, { error: PHOTO_ERRORS.label_required })
    if ([...label].length > MAX_PHOTO_LABEL) return fail(400, { error: PHOTO_ERRORS.label_too_long })
    const { data: res, error } = await untypedRpc(admin, 'cms_upsert_return_photo_item', {
      p_id: null,
      p_label: label,
      p_customer_visible: data.get('customer_visible') !== 'false',
    })
    if (error) return fail(500, { error: error.message })
    const r = res as { ok: boolean; error?: string } | null
    if (!r?.ok) return fail(400, { error: PHOTO_ERRORS[r?.error ?? ''] ?? '추가에 실패했습니다.' })
    return { success: true }
  },

  updatePhotoItem: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const admin = inspectionAdmin()
    if (!admin) return fail(500, { error: '서버 설정 오류' })
    const data = await request.formData()
    const id = data.get('id') as string | null
    if (!id) return fail(400, { error: 'id required' })
    const rawLabel = data.get('label')
    const label = typeof rawLabel === 'string' ? rawLabel.trim() : null
    if (label !== null && !label) return fail(400, { error: PHOTO_ERRORS.label_required })
    if (label !== null && [...label].length > MAX_PHOTO_LABEL) return fail(400, { error: PHOTO_ERRORS.label_too_long })
    const rawVisible = data.get('customer_visible')
    const customerVisible = rawVisible === null ? null : rawVisible !== 'false'
    if (label === null && customerVisible === null) return fail(400, { error: '변경할 내용이 없습니다.' })
    const { data: res, error } = await untypedRpc(admin, 'cms_upsert_return_photo_item', {
      p_id: id,
      p_label: label,
      p_customer_visible: customerVisible,
    })
    if (error) return fail(500, { error: error.message })
    const r = res as { ok: boolean; error?: string } | null
    if (!r?.ok) return fail(400, { error: PHOTO_ERRORS[r?.error ?? ''] ?? '저장에 실패했습니다.' })
    return { success: true }
  },

  deletePhotoItem: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const admin = inspectionAdmin()
    if (!admin) return fail(500, { error: '서버 설정 오류' })
    const data = await request.formData()
    const id = data.get('id') as string | null
    if (!id) return fail(400, { error: 'id required' })
    const { data: res, error } = await untypedRpc(admin, 'cms_delete_return_photo_item', { p_id: id })
    if (error) return fail(500, { error: error.message })
    const r = res as { ok: boolean; error?: string } | null
    if (!r?.ok) return fail(400, { error: PHOTO_ERRORS[r?.error ?? ''] ?? '삭제에 실패했습니다.' })
    return { success: true }
  },

  reorderPhotoItems: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const admin = inspectionAdmin()
    if (!admin) return fail(500, { error: '서버 설정 오류' })
    const data = await request.formData()
    const raw = data.get('ids')
    if (typeof raw !== 'string') return fail(400, { error: 'ids required' })
    let ids: unknown
    try { ids = JSON.parse(raw) } catch { return fail(400, { error: 'ids invalid' }) }
    if (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string' || !UUID_RE.test(x))) return fail(400, { error: 'ids invalid' })
    const { error } = await untypedRpc(admin, 'cms_reorder_return_photo_items', { p_ids: ids })
    if (error) return fail(500, { error: error.message })
    return { success: true }
  },

  // ─── 대여 기간 조건 ───────────────────────────
  addPeriod: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()
    const name = (data.get('name') as string | null)?.trim() ?? ''
    const count = parseInt(data.get('count') as string, 10)

    if (!name) return fail(400, { error: '조건명을 입력해주세요.' })
    if (count >= 10) return fail(400, { error: '대여 기간 조건은 최대 10개까지 등록할 수 있습니다.' })

    const { error } = await untypedRpc(locals.supabase, 'upsert_rental_period_option', {
      p_id: null,
      p_name: name,
      p_display_order: count,
    })
    if (error) return fail(500, { error: error.message })
    return { success: true }
  },

  deletePeriod: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()
    const id = data.get('id') as string
    const { data: inUse } = await untypedRpc(locals.supabase, 'check_rental_period_option_in_use', { p_id: id })
    if (inUse) return fail(409, { error: '이미 상품정보에 적용중입니다.' })
    const { error } = await untypedRpc(locals.supabase, 'delete_rental_period_option', { p_id: id })
    if (error) return fail(500, { error: error.message })
    return { success: true }
  },

  reorderPeriods: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()
    const raw = data.get('ids')
    if (!raw) return fail(400, { error: 'ids required' })
    const ids = JSON.parse(raw as string) as string[]
    const { error } = await untypedRpc(locals.supabase, 'reorder_rental_period_options', { p_ids: ids })
    if (error) return fail(500, { error: error.message })
    return { success: true }
  },

  // ─── 대여 방식 ────────────────────────────────
  addMethod: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()
    const name = (data.get('name') as string | null)?.trim() ?? ''
    const count = parseInt(data.get('count') as string, 10)
    const methodKey = (data.get('method_key') as string | null)?.trim() || null
    // 사용자 장바구니 화면 노출용 안내문구(deadline_time, 예: "19:00 마감") — 30자 길이
    // 제한만 서버에서 재검증(클라이언트 검증 우회 방지 원칙, 2026-09-21 최초 20자 →
    // 2026-09-23 30자로 상향). 문자 종류 제한(한글·영문·숫자만)은 2026-09-21 같은 날
    // 후속 지시로 해제 — 공백·콜론 등 특수문자 입력 허용.
    const deadlineTimeRaw = (data.get('deadline_time') as string | null)?.trim() ?? ''
    const deadlineTime = deadlineTimeRaw || null

    if (!name) return fail(400, { error: '대여방식명을 입력해주세요.' })
    // 2026-08-30: method_key 없이 등록되면 카트의 deliveryTabs/isDeliveryLocked가 이 방식을
    // 전혀 인식하지 못해 카트에 노출도 안 되고 "일괄적용" 토글도 무효과가 되는 결함이었음
    // (감사 RSC-B1) — 필수값으로 강제.
    if (!methodKey) return fail(400, { error: '방식 유형을 선택하세요.' })
    if (count >= 10) return fail(400, { error: '대여 방식은 최대 10개까지 등록할 수 있습니다.' })
    if (deadlineTime && deadlineTime.length > 30) {
      return fail(400, { error: '안내문구는 최대 30자까지 입력 가능합니다.' })
    }

    const { error } = await untypedRpc(locals.supabase, 'upsert_rental_method_option', {
      p_id: null,
      p_name: name,
      p_display_order: count,
      p_method_key: methodKey,
      p_deadline_time: deadlineTime,
      // 신규 등록 화면에는 반납방식 안내문구 입력란이 없음 — 등록 후 인라인 수정
      // 아코디언(updateMethodDeadline)에서 추가 설정.
      p_return_deadline_time: null,
    })
    if (error) return fail(500, { error: error.message })
    return { success: true }
  },

  // 기존 대여방식 행의 안내문구(deadline_time·return_deadline_time) 인라인 수정
  // (2026-09-21 신설, 2026-09-23 반납방식 안내문구 추가 — Migration #524) —
  // upsert_rental_method_option UPDATE 분기(p_id 지정)를 재사용. name/display_order는
  // 이 RPC가 항상 덮어쓰므로(COALESCE 대상 아님) 클라이언트가 그 행의 현재값을 hidden
  // 필드로 그대로 재전송한다(RentalDetailPanel.svelte 등 다른 인라인 수정 패턴과 동일 원칙).
  updateMethodDeadline: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()
    const id = (data.get('id') as string | null) ?? ''
    const name = (data.get('name') as string | null)?.trim() ?? ''
    const displayOrder = parseInt(data.get('display_order') as string, 10)
    const methodKey = (data.get('method_key') as string | null)?.trim() || null
    const deadlineTimeRaw = (data.get('deadline_time') as string | null)?.trim() ?? ''
    const deadlineTime = deadlineTimeRaw || null
    const returnDeadlineTimeRaw = (data.get('return_deadline_time') as string | null)?.trim() ?? ''
    const returnDeadlineTime = returnDeadlineTimeRaw || null

    if (!id) return fail(400, { error: '잘못된 요청입니다.' })
    if (!name) return fail(400, { error: '대여방식명이 비어있습니다.' })
    if (deadlineTime && deadlineTime.length > 80) {
      return fail(400, { error: '수령방식 안내문구는 최대 80자까지 입력 가능합니다.' })
    }
    if (returnDeadlineTime && returnDeadlineTime.length > 80) {
      return fail(400, { error: '반납방식 안내문구는 최대 80자까지 입력 가능합니다.' })
    }

    const { error } = await untypedRpc(locals.supabase, 'upsert_rental_method_option', {
      p_id: id,
      p_name: name,
      p_display_order: displayOrder,
      p_method_key: methodKey,
      p_deadline_time: deadlineTime,
      p_return_deadline_time: returnDeadlineTime,
    })
    if (error) return fail(500, { error: error.message })
    return { success: true }
  },

  deleteMethod: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()
    const id = data.get('id') as string
    const { data: inUse } = await untypedRpc(locals.supabase, 'check_rental_method_option_in_use', { p_id: id })
    if (inUse) return fail(409, { error: '이미 상품정보에 적용중입니다.' })
    const { error } = await untypedRpc(locals.supabase, 'delete_rental_method_option', { p_id: id })
    if (error) return fail(500, { error: error.message })
    return { success: true }
  },

  reorderMethods: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()
    const raw = data.get('ids')
    if (!raw) return fail(400, { error: 'ids required' })
    const ids = JSON.parse(raw as string) as string[]
    const { error } = await untypedRpc(locals.supabase, 'reorder_rental_method_options', { p_ids: ids })
    if (error) return fail(500, { error: error.message })
    return { success: true }
  },

  // 배송대여 수령/반납 일괄 지정 — /cart 반납방식 강제고정+시간선택 비활성화 대상 토글
  toggleBulkDelivery: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()
    const id = data.get('id') as string
    const { error } = await untypedRpc(locals.supabase, 'toggle_rental_method_bulk_delivery', { p_id: id })
    if (error) return fail(400, { error: error.message })
    return { success: true }
  },

  // 두발히어로 연동 대상 방식 지정(2026-10-27, Migration #772) — 장바구니 "요청 A"(is_bulk_delivery)와 완전히 분리된 전용 스위치.
  // 켜면 그 방식의 새 배송 접수(출고 처리 시)·반품 접수·장바구니 주소 사전 확인이 두발히어로로 나간다(외부 호출 — 매니저 이상만).
  // 이미 운송장이 저장된 예약의 취소·상태 동기화는 이 스위치와 무관하게 계속된다.
  // RPC 도 is_cms_manager_or_above 로 한 번 더 막는다.
  toggleDheroIntegration: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()
    const id = data.get('id') as string
    const { error } = await untypedRpc(locals.supabase, 'toggle_rental_method_dhero_integration', { p_id: id })
    if (error) return fail(400, { error: error.message })
    return { success: true }
  },

  // 휴무일 캘린더 제한 대상(택배사 의존 여부) — is_bulk_delivery("요청 A")와 별개 목적
  // (감사 RSC-B3, 2026-08-30). /cart courierClosedMap 적용 방식 판정 전용.
  toggleCourierDependent: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()
    const id = data.get('id') as string
    const { error } = await untypedRpc(locals.supabase, 'toggle_rental_method_courier_dependent', { p_id: id })
    if (error) return fail(400, { error: error.message })
    return { success: true }
  },

  // "반납 배송선택 제한" 판정 전용 플래그(Migration #440/#441, 2026-09-04) — is_bulk_delivery
  // ("요청 A" 전용)와 완전히 분리. RPC 자체에 상호배타 가드가 있어(같은 방식이 두 플래그를
  // 동시에 true로 가질 수 없음) 여기서 별도 사전검증 없이 RPC 에러 메시지를 그대로 전달한다.
  toggleDeliveryType: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()
    const id = data.get('id') as string
    const { error } = await untypedRpc(locals.supabase, 'toggle_rental_method_delivery_type', { p_id: id })
    if (error) return fail(400, { error: error.message })
    return { success: true }
  },

  // ─── 지점 정보 ────────────────────────────────
  addBranch: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()
    const name = (data.get('name') as string | null)?.trim() ?? ''
    const count = parseInt(data.get('count') as string, 10)

    if (!name) return fail(400, { error: '지점명을 입력해주세요.' })
    if (count >= 20) return fail(400, { error: '지점은 최대 20개까지 등록할 수 있습니다.' })

    const { error } = await untypedRpc(locals.supabase, 'upsert_pickup_point', {
      p_id: null,
      p_name: name,
      p_address: '',
      p_phone: '',
      p_contact_person: '',
    })
    if (error) return fail(500, { error: error.message })
    return { success: true }
  },

  updateBranch: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()
    const id = data.get('id') as string
    const name = (data.get('name') as string | null)?.trim() ?? ''
    const address = (data.get('address') as string | null)?.trim() ?? ''
    const phone = (data.get('phone') as string | null)?.trim() ?? ''
    const contactPerson = (data.get('contact_person') as string | null)?.trim() ?? ''

    if (!name) return fail(400, { error: '지점명을 입력해주세요.' })
    if (contactPerson.length > 10) return fail(400, { error: '담당자명은 최대 10자까지 입력 가능합니다.' })

    const { error } = await untypedRpc(locals.supabase, 'upsert_pickup_point', {
      p_id: id,
      p_name: name,
      p_address: address,
      p_phone: phone,
      p_contact_person: contactPerson,
    })
    if (error) return fail(500, { error: error.message })
    return { success: true }
  },

  deleteBranch: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()
    const id = data.get('id') as string
    const { data: inUse } = await untypedRpc(locals.supabase, 'check_pickup_point_in_use', { p_id: id })
    if (inUse) return fail(409, { error: '이미 상품정보에 적용중입니다.' })
    const { error } = await untypedRpc(locals.supabase, 'delete_pickup_point', { p_id: id })
    if (error) return fail(500, { error: error.message })
    return { success: true }
  },

  // ─── 배송 허용지역 ─────────────────────────────
  // 허용지역이 1건 이상이면 장바구니 배송형 수령·반납 주소가 그 안이어야 한다(0건이면 제한 없음).
  addDeliveryArea: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()
    const area = toAreaFromRegionNames(
      (data.get('sido') as string | null) ?? '',
      (data.get('sigungu') as string | null) ?? '',
    )
    if (!area) return fail(400, { error: '시/도를 확인할 수 없습니다.' })

    const latRaw = Number(data.get('lat'))
    const lngRaw = Number(data.get('lng'))
    const lat = Number.isFinite(latRaw) && latRaw >= 33 && latRaw <= 39 ? latRaw : null
    const lng = Number.isFinite(lngRaw) && lngRaw >= 124 && lngRaw <= 132 ? lngRaw : null

    const postalRaw = ((data.get('postal_code') as string | null) ?? '').trim()
    const postalCode = /^[0-9]{5}$/.test(postalRaw) ? postalRaw : null

    const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY
    if (!serviceRoleKey) return fail(500, { error: '서버 설정 오류' })
    const admin = createClient(getSupabaseUrl(), serviceRoleKey)

    const { count } = await untypedFrom(admin, 'delivery_service_areas')
      .select('id', { count: 'exact', head: true })
      .is('deleted_at', null)
    if ((count ?? 0) >= MAX_DELIVERY_AREAS) {
      return fail(400, { error: `배송 허용지역은 최대 ${MAX_DELIVERY_AREAS}개까지 등록할 수 있습니다.` })
    }

    const { data: result, error } = await untypedRpc(admin, 'cms_add_delivery_area', {
      p_sido: area.sido,
      p_sigungu: area.sigungu,
      p_lat: lat,
      p_lng: lng,
      p_user_id: session.user.id,
      p_postal_code: postalCode,
    })
    if (error) return fail(500, { error: error.message })
    const r = result as { ok?: boolean; error?: string } | null
    if (!r?.ok) {
      if (r?.error === 'duplicate') return fail(409, { error: '이미 등록된 지역입니다.' })
      return fail(400, { error: '지역을 등록하지 못했습니다.' })
    }
    return { success: true }
  },

  // 지역 추가 전 사전 확인 — 고른 주소가 두발히어로 배송 가능 주소로 조회되는지(참고용, 차단하지 않음).
  // dhero_valid: true/false = 조회 결과, null = 확인 불가(환경변수 없음·API 오류) — 이 경우 화면은 조용히 넘어간다.
  checkDheroAddress: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()
    const address = ((data.get('address') as string | null) ?? '').trim().slice(0, 200)
    const postalCode = ((data.get('postal_code') as string | null) ?? '').trim().slice(0, 10)
    if (!address) return { success: true, dhero_valid: null }
    try {
      const res = await validateAddress({ address, postalCode })
      return { success: true, dhero_valid: res.valid }
    } catch {
      return { success: true, dhero_valid: null }
    }
  },

  // "더보기" 모달 — 한 시/군/구의 배송 가능 주소지(우편번호·동·지역그룹) 목록
  listAreaZips: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()
    const area = toAreaFromRegionNames((data.get('sido') as string | null) ?? '', (data.get('sigungu') as string | null) ?? '')
    if (!area || !area.sigungu) return { success: true, zips: [] as Array<{ postal_code: string; dong: string; group_name: string | null }> }
    const { data: rows, error } = await untypedFrom(locals.supabase, 'delivery_area_zipcodes')
      .select('postal_code, dong, group_name')
      .eq('sido', area.sido)
      .eq('sigungu', area.sigungu)
      .order('postal_code')
      .limit(2000)
    if (error) return fail(500, { error: error.message })
    return { success: true, zips: (rows ?? []) as Array<{ postal_code: string; dong: string; group_name: string | null }> }
  },

  // "+ 지역 추가" — 두발히어로 카탈로그의 시/군/구를 여러 곳 한 번에 허용지역으로 등록(카탈로그에 있는 지역만 허용)
  addDeliveryAreas: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()
    const wanted = [...new Set(data.getAll('region').map((v) => String(v)))].slice(0, 100)
    if (wanted.length === 0) return fail(400, { error: '추가할 지역을 선택해주세요.' })

    const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY
    if (!serviceRoleKey) return fail(500, { error: '서버 설정 오류' })
    const admin = createClient(getSupabaseUrl(), serviceRoleKey)

    const { data: zipRowsRaw, error: zipErr } = await untypedRpc(admin, 'get_delivery_zip_ranges')
    if (zipErr) return fail(500, { error: zipErr.message })
    const catalogKeys = new Set(((zipRowsRaw as Array<{ sido: string; sigungu: string }> | null) ?? []).map((r) => `${r.sido}|${r.sigungu}`))

    const { count } = await untypedFrom(admin, 'delivery_service_areas')
      .select('id', { count: 'exact', head: true })
      .is('deleted_at', null)
    if ((count ?? 0) + wanted.length > MAX_DELIVERY_AREAS) {
      return fail(400, { error: `배송 허용지역은 최대 ${MAX_DELIVERY_AREAS}개까지 등록할 수 있습니다.` })
    }

    let added = 0
    let duplicates = 0
    for (const key of wanted) {
      const [sidoRaw, sigunguRaw] = key.split('|')
      const area = toAreaFromRegionNames(sidoRaw ?? '', sigunguRaw ?? '')
      if (!area || !area.sigungu || !catalogKeys.has(`${area.sido}|${area.sigungu}`)) {
        return fail(400, { error: '배송 가능 카탈로그에 없는 지역이 포함되어 있습니다.' })
      }
      const { data: result, error } = await untypedRpc(admin, 'cms_add_delivery_area', {
        p_sido: area.sido,
        p_sigungu: area.sigungu,
        p_lat: null,
        p_lng: null,
        p_user_id: session.user.id,
        p_postal_code: null,
      })
      if (error) return fail(500, { error: error.message })
      const r = result as { ok?: boolean; error?: string } | null
      if (r?.ok) added++
      else if (r?.error === 'duplicate') duplicates++
      else return fail(400, { error: '지역을 등록하지 못했습니다.' })
    }
    return { success: true, added, duplicates }
  },

  // 크레이지샷 자체 배송 지역 직접 추가 — 두발히어로 카탈로그에 없는 시/군/구를 이름으로 등록한다.
  // 이름은 주소 검색 결과의 표기("양평군", "성남시 분당구")와 같아야 판정에 걸리므로 형식을 검증한다.
  addCustomDeliveryArea: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()
    const sigungu = ((data.get('sigungu') as string | null) ?? '').trim().replace(/\s+/g, ' ')
    const area = toAreaFromRegionNames((data.get('sido') as string | null) ?? '', sigungu)
    if (!area) return fail(400, { error: '시/도를 확인할 수 없습니다.' })
    if (area.sido !== '세종' && !/^[가-힣]{1,10}(시|군|구)( [가-힣]{1,10}구)?$/.test(sigungu)) {
      return fail(400, { error: '시/군/구 이름을 주소 표기대로 입력해주세요. (예: 양평군, 성남시 분당구)' })
    }

    const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY
    if (!serviceRoleKey) return fail(500, { error: '서버 설정 오류' })
    const admin = createClient(getSupabaseUrl(), serviceRoleKey)

    const { count } = await untypedFrom(admin, 'delivery_service_areas')
      .select('id', { count: 'exact', head: true })
      .is('deleted_at', null)
    if ((count ?? 0) >= MAX_DELIVERY_AREAS) {
      return fail(400, { error: `배송 허용지역은 최대 ${MAX_DELIVERY_AREAS}개까지 등록할 수 있습니다.` })
    }

    const { data: result, error } = await untypedRpc(admin, 'cms_add_delivery_area', {
      p_sido: area.sido,
      p_sigungu: area.sigungu,
      p_lat: null,
      p_lng: null,
      p_user_id: session.user.id,
      p_postal_code: null,
    })
    if (error) return fail(500, { error: error.message })
    const r = result as { ok?: boolean; error?: string } | null
    if (!r?.ok) {
      if (r?.error === 'duplicate') return fail(409, { error: '이미 등록된 지역입니다.' })
      return fail(400, { error: '지역을 등록하지 못했습니다.' })
    }
    return { success: true }
  },

  deleteDeliveryArea: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()
    const id = (data.get('id') as string | null) ?? ''
    if (!/^[0-9a-f-]{36}$/i.test(id)) return fail(400, { error: '잘못된 요청입니다.' })

    const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY
    if (!serviceRoleKey) return fail(500, { error: '서버 설정 오류' })
    const admin = createClient(getSupabaseUrl(), serviceRoleKey)

    const { data: result, error } = await untypedRpc(admin, 'cms_delete_delivery_area', { p_id: id })
    if (error) return fail(500, { error: error.message })
    if (!(result as { ok?: boolean } | null)?.ok) return fail(404, { error: '이미 삭제된 지역입니다.' })
    return { success: true }
  },

  // ─── 배송 설정 ────────────────────────────────
  saveShipping: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()

    const enableRoundTrip = data.get('enable_round_trip') === 'true'
    const roundTripFeeRaw = (data.get('round_trip_fee') as string | null) ?? ''
    const roundTripFee = roundTripFeeRaw !== '' ? parseInt(roundTripFeeRaw, 10) : null

    const enableDelivery = data.get('enable_delivery') === 'true'
    const deliveryFeeRaw = (data.get('delivery_fee') as string | null) ?? ''
    const deliveryFee = deliveryFeeRaw !== '' ? parseInt(deliveryFeeRaw, 10) : null

    const enableReturn = data.get('enable_return') === 'true'
    const returnFeeRaw = (data.get('return_fee') as string | null) ?? ''
    const returnFee = returnFeeRaw !== '' ? parseInt(returnFeeRaw, 10) : null

    const shippingGuide = (data.get('shipping_guide') as string | null) ?? ''
    const maxRentalDaysRaw = (data.get('max_rental_days') as string | null) ?? ''
    const maxRentalDays = maxRentalDaysRaw !== '' ? parseInt(maxRentalDaysRaw, 10) : 15
    if (isNaN(maxRentalDays) || maxRentalDays < 1 || maxRentalDays > 365) {
      return fail(400, { error: '최대 대여일수는 1~365 사이 정수여야 합니다.' })
    }

    if (shippingGuide.length > 200) return fail(400, { error: '배송 안내문은 최대 200자까지 입력 가능합니다.' })

    const { error } = await untypedRpc(locals.supabase, 'upsert_rental_shipping_settings', {
      p_enable_round_trip: enableRoundTrip,
      p_round_trip_fee:    roundTripFee,
      p_enable_delivery:   enableDelivery,
      p_delivery_fee:      deliveryFee,
      p_enable_return:     enableReturn,
      p_return_fee:        returnFee,
      p_shipping_guide:    shippingGuide,
      p_max_rental_days:   maxRentalDays,
    })
    if (error) return fail(500, { error: error.message })
    return { success: true }
  },

  // ─── 무인보관함 안내문 ─────────────────────────
  // /cart 방문대여·방문반납 영업외시간(무인보관함) 선택 시 노출되는 빨간 안내문(Migration #659).
  // 배송 설정 폼과 별도 폼·전용 RPC — 요금 자동저장과 섞이지 않게 분리.
  saveLockerGuide: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()
    const lockerGuideText = ((data.get('locker_guide_text') as string | null) ?? '').trim()
    if (lockerGuideText.length > 200) return fail(400, { error: '무인보관함 안내문은 최대 200자까지 입력 가능합니다.' })

    const { error } = await untypedRpc(locals.supabase, 'upsert_rental_locker_guide_text', {
      p_locker_guide_text: lockerGuideText,
    })
    if (error) return fail(500, { error: error.message })
    return { success: true }
  },

  // ─── 택배 휴무일 캘린더 제어 ───────────────────
  saveCutoffSettings: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()

    const enablePrevDayCheck = data.get('enable_prev_day_check') === 'true'
    const enableFixedHolidays = data.get('enable_fixed_holidays') === 'true'
    const enableManualHolidays = data.get('enable_manual_holidays') === 'true'
    const holidayGuideText = (data.get('holiday_guide_text') as string | null) ?? ''

    if (holidayGuideText.length > 200) {
      return fail(400, { error: '배송 휴무일 안내문은 최대 200자까지 입력 가능합니다.' })
    }

    const { error } = await untypedRpc(locals.supabase, 'upsert_delivery_cutoff_settings', {
      p_enable_prev_day_check: enablePrevDayCheck,
      p_enable_fixed_holidays: enableFixedHolidays,
      p_enable_manual_holidays: enableManualHolidays,
      p_holiday_guide_text: holidayGuideText,
    })
    if (error) return fail(500, { error: error.message })
    return { success: true }
  },

  addManualHoliday: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()
    const date = (data.get('date') as string | null) ?? ''
    const note = (data.get('note') as string | null)?.trim() ?? ''

    if (!date) return fail(400, { error: '날짜를 선택해주세요.' })
    const dateError = validateManualHolidayDate(date)
    if (dateError) return fail(400, { error: dateError })
    // 사유 길이: 최초 100자 → 2026-09-24 Stephen 지시(달력 더블클릭 등록 모달)로 20자 통일
    if (note.length > 20) return fail(400, { error: '사유는 최대 20자까지 입력 가능합니다.' })

    const { error } = await untypedRpc(locals.supabase, 'upsert_manual_holiday', {
      p_id: null,
      p_date: date,
      p_note: note,
    })
    if (error) return fail(400, { error: error.message })
    return { success: true }
  },

  // 달력 레이어 모달에서 기존 임시 휴무일 편집(2026-09-24) — upsert_manual_holiday UPDATE 분기 재사용
  updateManualHoliday: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()
    const id = (data.get('id') as string | null) ?? ''
    const date = (data.get('date') as string | null) ?? ''
    const note = (data.get('note') as string | null)?.trim() ?? ''

    if (!id) return fail(400, { error: '잘못된 요청입니다.' })
    if (!date) return fail(400, { error: '날짜를 선택해주세요.' })
    // 날짜가 기존과 같으면(사유만 수정) 과거 검증 생략 — 형식·실존 검증은 항상 수행
    const { data: existingRow } = await untypedFrom(locals.supabase, 'public_holidays')
      .select('date')
      .eq('id', id)
      .eq('holiday_type', 'manual')
      .maybeSingle()
    const dateUnchanged = (existingRow as { date: string } | null)?.date === date
    const dateError = validateManualHolidayDate(date, !dateUnchanged)
    if (dateError) return fail(400, { error: dateError })
    if (note.length > 20) return fail(400, { error: '사유는 최대 20자까지 입력 가능합니다.' })

    const { error } = await untypedRpc(locals.supabase, 'upsert_manual_holiday', {
      p_id: id,
      p_date: date,
      p_note: note,
    })
    if (error) return fail(400, { error: error.message })
    return { success: true }
  },

  deleteManualHoliday: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()
    const id = data.get('id') as string
    const { error } = await untypedRpc(locals.supabase, 'delete_manual_holiday', { p_id: id })
    if (error) return fail(400, { error: error.message })
    return { success: true }
  },

  syncHolidaysNow: async ({ locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })

    const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY
    if (!serviceRoleKey) return fail(500, { error: '서버 설정 오류' })
    const admin = createClient(getSupabaseUrl(), serviceRoleKey)

    try {
      const result = await syncNationalHolidays(admin, env.DATA_GO_KR_HOLIDAY_API_KEY)
      return { success: true, ...result }
    } catch (err) {
      const message = err instanceof Error ? err.message : '동기화에 실패했습니다.'
      return fail(500, { error: message })
    }
  },

  // ─── 배송료 우대설정 (최대 5개) ─────────────────
  addDiscountTier: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()
    const amountRaw = (data.get('min_rental_amount') as string | null) ?? ''
    const amount = amountRaw !== '' ? parseInt(amountRaw, 10) : NaN
    const conditionTypesRaw = (data.get('condition_types') as string | null) ?? '[]'
    let conditionTypes: string[] = []
    try {
      conditionTypes = JSON.parse(conditionTypesRaw)
    } catch {
      conditionTypes = []
    }
    const discountKey = (data.get('discount_rate') as string | null) ?? ''
    const count = parseInt(data.get('count') as string, 10)

    if (Number.isNaN(amount) || amount < 0) return fail(400, { error: '대여금액을 입력하세요.' })
    const VALID_CONDITION_TYPES = ['long_term_rental', 'sale_only_purchase', 'rental_item']
    if (
      !Array.isArray(conditionTypes) ||
      conditionTypes.length === 0 ||
      !conditionTypes.every((c) => VALID_CONDITION_TYPES.includes(c))
    ) {
      return fail(400, { error: '조건을 선택하세요.' })
    }
    // 'base'(기본왕복배송요금, discount_rate=0)는 2026-09-15 Stephen 확정으로 비활성화됨 —
    // best(calcShippingDiscountRate 초기값 0)를 절대 넘어설 수 없어 등록해도 실질 할인
    // 효과가 전혀 없는 죽은 옵션이었다. 맵 항목 자체는 제거하지 않는다(Stephen 지시 — 기존
    // DB에 이미 저장된 discount_rate=0 티어를 그대로 조회·표시하는 화면들과의 호환 유지
    // 목적, +page.svelte TIER_DISCOUNT_LABELS/list-row 표시 참고) — 신규 등록만 서버단에서도
    // 차단한다(클라이언트 disabled 버튼 우회 방지).
    const DISCOUNT_RATE_MAP: Record<string, number> = { free: 1, half: 0.5, base: 0 }
    if (discountKey === 'base') {
      return fail(400, { error: '이 우대옵션은 실질 할인 효과가 없어 더 이상 등록할 수 없습니다.' })
    }
    const discountRate = DISCOUNT_RATE_MAP[discountKey]
    if (discountRate === undefined) return fail(400, { error: '우대옵션을 선택하세요.' })
    if (count >= 5) return fail(400, { error: '배송료 우대설정은 최대 5개까지 등록할 수 있습니다.' })

    const { error } = await untypedRpc(locals.supabase, 'upsert_delivery_fee_discount_tier', {
      p_id: null,
      p_min_rental_amount: amount,
      p_condition_types: conditionTypes,
      p_discount_rate: discountRate,
    })
    if (error) return fail(500, { error: error.message })
    return { success: true }
  },

  reorderDiscountTiers: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()
    const raw = data.get('ids')
    if (!raw) return fail(400, { error: 'ids required' })
    const ids = JSON.parse(raw as string) as string[]
    const { error } = await untypedRpc(locals.supabase, 'reorder_delivery_fee_discount_tiers', { p_ids: ids })
    if (error) return fail(500, { error: error.message })
    return { success: true }
  },

  deleteDiscountTier: async ({ request, locals }) => {
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음' })
    const data = await request.formData()
    const id = data.get('id') as string
    const { error } = await untypedRpc(locals.supabase, 'delete_delivery_fee_discount_tier', { p_id: id })
    if (error) return fail(500, { error: error.message })
    return { success: true }
  },
}
