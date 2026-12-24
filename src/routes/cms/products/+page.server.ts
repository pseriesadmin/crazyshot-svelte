import { requireMenuAccessAction } from '$lib/server/requireMenuAccess'
import { redirect, fail } from '@sveltejs/kit'
import { sanitizeCardKeywords } from '$lib/utils/cardKeywords'
import { parsePriceDisplayMode, priceDisplayModeError } from '$lib/utils/priceDisplayMode'
import { env } from '$env/dynamic/private'
import { getSupabaseUrl } from '$lib/env/supabasePublic'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { PageServerLoad, Actions } from './$types'
import { productSearchOrFilterForTerms } from '$lib/utils/similarNameSuggest'
import { loadSynonymGroups } from '$lib/server/synonymLearning'
import { expandQueryForSearch } from '$lib/server/searchEngine/core/synonymExpander'
import { rankProductsByRelevance, parsePinId } from '$lib/utils/productSearchRanking'
import { invalidateProductSearchCache, getProductSearchIndexForCms } from '$lib/server/searchEngine/adapters/productSearchIndex'
import { registerCrossLingualCandidatesFromParts } from '$lib/server/crossLingualSynonymScan'

// 하이브리드 검색: ilike 결과 "약한 매칭" 기준 — 이 건수 이하면 NLSearch 자연어 폴백 실행
// (nlsearch.md §2, /api/search/products 및 /api/cms/products/search-suggestions와 동일 임계값)
const WEAK_MATCH_THRESHOLD = 3
import { loadSelectedProductDetail, type RentalStatusBucket, type SelectedProductDetail } from '$lib/server/products/loadSelectedProductDetail'
// 버그 수정(2026-08-12): cloneProduct new_product 파트너코드 분기 조합코드 합산 채번
import { buildComboCategoryCode, getRootCode } from '$lib/utils/comboCategoryCode'
import { getCmsRoleForAction } from '$lib/server/getCmsRoleForAction'
import { hasSettingsAccess } from '$lib/utils/cmsPermissions'
import { normalizeKeyValueList, serializeKeyValueList, type KeyValueItem } from '$lib/utils/keyValueList'
import { normalizeManualFiles, parseManualFilesInput, removedManualPaths, PRODUCT_MANUAL_BUCKET } from '$lib/utils/productManuals'
import { removeProductFromHomeCuration } from '$lib/server/removeProductFromHomeCuration'
import { findParentIdsByProductCode } from '$lib/server/products/searchByProductCode'
import { findParentIdsByKeyword } from '$lib/server/products/searchByKeyword'
import { findParentIdsByCompactText } from '$lib/server/products/searchByCompactText'
import { findParentIdsByDetailText } from '$lib/server/products/searchByDetailText'

// rental_period_options / rental_method_options 는 database.ts 미등록 — 우회 헬퍼
function untypedFrom(sb: SupabaseClient, table: string) {
  return (sb as unknown as { from: (t: string) => ReturnType<SupabaseClient['from']> }).from(table)
}

// PERF-2: 상품 선택/해제와 무관한 전역 메타데이터(카테고리 필터·파트너 조합코드·대여옵션·
// 배송설정)는 선택할 때마다 새로 조회할 필요가 없어 서버 프로세스 인메모리에 60초 TTL로
// 캐시한다. 서버리스 콜드스타트마다 자연 초기화되므로 별도 무효화 로직은 불필요.
type RentalOption = { id: string; name: string; display_order: number }
type PickupPointOption = { id: string; name: string; address: string }
type ShippingSettingsRow = {
  enable_round_trip: boolean
  round_trip_fee: number | null
  enable_delivery: boolean
  delivery_fee: number | null
  enable_return: boolean
  return_fee: number | null
  shipping_guide: string
}
type ProductsMetadata = {
  categories: Array<{ value: string; label: string; categoryCode: string | null }>
  categoryLabels: Record<string, string>
  partnerComboItems: Array<{
    combo_row_id: string
    combo_name: string | null
    combo_keywords: string[]
    group_id: string
    group_name: string
    // 기준 코드품번 구조 미리보기 (예: "CSPTN0000000") — /cms/codes node-code-preview와 동일 방식
    code_preview: string
    // 순번1(부모 순번)이 있는 2단 조합인지 — 없으면(1단) 같은 조합·같은 연월 부모의 코드품번이 항상 동일
    has_parent_seq: boolean
    // 1단 조합이면서 이번 연월로 이미 같은 부모 코드품번을 가진 상품이 존재해 복제 등록이 불가한지
    duplicate_parent_code: boolean
  }>
  // 카테고리 키(code_mapping_groups.default_category) → 그 카테고리에 속한 코드조합 목록 전체
  // ("새 상품으로 복제 + 품번(분류코드) 자동 생성" 모달의 필수 선택 목록)
  categoryComboItemsByCategory: Record<string, ProductsMetadata['partnerComboItems']>
  rentalPeriods: RentalOption[]
  rentalMethods: RentalOption[]
  pickupPoints: PickupPointOption[]
  shippingSettings: ShippingSettingsRow | null
}

// generate_product_code가 code_series.year_month에 기록하는 값과 동일한 규칙(DB NOW() = UTC)
function currentYearMonthKey(dateOption: string): string {
  const now = new Date()
  const yy = String(now.getUTCFullYear()).slice(2)
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(now.getUTCDate()).padStart(2, '0')
  return dateOption === 'none' ? 'nodate' : dateOption === 'ymd' ? `${yy}${mm}${dd}` : `${yy}${mm}`
}

// 새 상품 복제 시 Storage 이미지 파일을 새 상품 폴더로 실제 복사한다 — 원본과 같은 파일 주소를
// 공유하면 한쪽 이미지 삭제(DELETE /api/cms/upload는 Storage 파일을 지움)가 다른 쪽을 깨뜨린다.
// 외부(Cloudinary 등) 주소는 파일 삭제 대상이 아니므로 그대로 둔다. large 복사 실패분은 제외하고 개수만 반환.
async function copyProductImages(
  admin: SupabaseClient,
  urls: string[],
  newProductId: string,
): Promise<{ urls: string[]; failed: number }> {
  const bucket = 'product-images'
  const prefix = `${getSupabaseUrl()}/storage/v1/object/public/${bucket}/`
  const copied: string[] = []
  let failed = 0
  for (const url of urls) {
    if (!url.startsWith(prefix)) {
      copied.push(url)
      continue
    }
    const srcLarge = url.slice(prefix.length)
    const base = crypto.randomUUID()
    const newLarge = `${newProductId}/large_${base}.webp`
    const newThumb = `${newProductId}/thumb_${base}.webp`
    const { error: largeErr } = await admin.storage.from(bucket).copy(srcLarge, newLarge)
    if (largeErr) {
      failed += 1
      continue
    }
    // 썸네일은 없는 레거시 이미지도 있으므로 실패해도 무시
    await admin.storage.from(bucket).copy(srcLarge.replace('/large_', '/thumb_'), newThumb)
    copied.push(admin.storage.from(bucket).getPublicUrl(newLarge).data.publicUrl)
  }
  return { urls: copied, failed }
}

const METADATA_CACHE_TTL_MS = 60_000
let metadataCache: { expiresAt: number; data: ProductsMetadata } | null = null

async function loadProductsMetadata(admin: SupabaseClient): Promise<ProductsMetadata> {
  if (metadataCache && metadataCache.expiresAt > Date.now()) {
    return metadataCache.data
  }

  // 서로 독립적인 6개 쿼리 병렬 실행 (partnerComboItems만 partnerGroupIds에 의존해 아래 별도 처리)
  const [
    { data: rawCategoryGroups },
    { data: rawPartnerGroups },
    periodsRes,
    methodsRes,
    pickupsRes,
    { data: shippingRaw },
  ] = await Promise.all([
    // BUG-FIX(2026-08-10, Stephen 확정): code_mapping_groups가 카테고리 체계의 유일한
    // 정본 — "그룹명"(name)이 곧 /cms/products 카테고리 필터 바 UI에 노출돼야 할 표시
    // 라벨이고, "카테고리 키"(default_category)는 products.category·예약·대여 전역에
    // 걸친 절대 분류 기준값이다(변형·치환 금지). product_category_codes는 이 목적과
    // 무관한 별개 코드체계(품번 프리픽스·쿠폰·회원등급 등이 섞인 테이블)이므로 카테고리
    // 라벨 조회에 관여시키지 않는다. show_in_product_filter 필터 없이 전체를 가져와
    // categoryLabels(카드 배지 등 전역 라벨 조회용)를 만들고, 탭 목록(categories)만
    // show_in_product_filter=true로 별도 필터링한다.
    admin
      .from('code_mapping_groups')
      .select('id, name, sort_order, default_category, show_in_product_filter')
      .not('default_category', 'is', null)
      .eq('is_active', true)
      .order('sort_order', { ascending: true })
      .order('name', { ascending: true }),
    // 협력사 전용코드 그룹(is_partner_type=true)의 조합코드 목록 (빠른 재고 등록 모달 조합코드 선택용)
    admin
      .from('code_mapping_groups')
      .select('id, name')
      .eq('is_partner_type', true)
      .eq('is_active', true)
      .order('sort_order', { ascending: true })
      .order('name', { ascending: true }),
    untypedFrom(admin, 'rental_period_options').select('id, name, display_order').eq('is_active', true).is('deleted_at', null).order('display_order'),
    untypedFrom(admin, 'rental_method_options').select('id, name, display_order').eq('is_active', true).is('deleted_at', null).order('display_order'),
    admin.from('pickup_points').select('id, name, address').eq('is_active', true).is('deleted_at', null).order('created_at'),
    untypedFrom(admin, 'rental_shipping_settings')
      .select('enable_round_trip, round_trip_fee, enable_delivery, delivery_fee, enable_return, return_fee, shipping_guide')
      .limit(1)
      .single(),
  ])

  // 카테고리 키(default_category) → 그룹명(name) 전역 라벨 맵(카드 배지 등에서 사용,
  // show_in_product_filter 무관 — 필터에서 숨긴 카테고리도 이미 등록된 상품엔 라벨이 필요)
  const categoryLabels: Record<string, string> = Object.fromEntries(
    (rawCategoryGroups ?? [])
      .filter((g) => g.default_category)
      .map((g) => [g.default_category as string, g.name as string])
  )

  // 카테고리 필터 탭 목록 — show_in_product_filter=true인 그룹만
  const categories = (rawCategoryGroups ?? [])
    .filter((g) => g.show_in_product_filter)
    .map((g) => ({
      value: g.id,
      label: g.name,
      // categoryCode: 상세 패널에서 products.category에 저장할 실제 값 (default_category 문자열)
      categoryCode: (g.default_category ?? null) as string | null,
    }))

  const partnerGroupIds = (rawPartnerGroups ?? []).map((g) => g.id)
  const partnerGroupNameById: Record<string, string> = Object.fromEntries(
    (rawPartnerGroups ?? []).map((g) => [g.id, g.name])
  )
  // 카테고리 키를 가진 모든 활성 그룹 — 복제 모달 "자동 생성"의 카테고리별 조합코드 목록용
  const categoryGroupById = new Map(
    (rawCategoryGroups ?? []).map((g) => [g.id as string, g as { id: string; name: string; default_category: string | null }])
  )
  const comboGroupIds = [...new Set([...partnerGroupIds, ...categoryGroupById.keys()])]

  // combo_row_id 기준으로 중복 제거한 flat 조합코드 목록 (rawPartnerGroups 의존 → 순차)
  // 기준 코드품번 미리보기(code_preview) 계산용으로 taxonomy_code_id/date_option/
  // max_sequence/parent_max_sequence도 함께 조회(2026-08-17 추가)
  type PartnerItemRow = {
    group_id: string
    combo_row_id: string
    combo_name: string | null
    combo_keywords: string[]
    taxonomy_code_id: string
    date_option: string
    max_sequence: number | null
    parent_max_sequence: number | null
  }
  const { data: rawPartnerItems } = comboGroupIds.length > 0
    ? await admin
        .from('code_mapping_items')
        .select('group_id, combo_row_id, combo_name, combo_keywords, taxonomy_code_id, date_option, max_sequence, parent_max_sequence')
        .in('group_id', comboGroupIds)
        .order('sort_order', { ascending: true }) as { data: PartnerItemRow[] | null }
    : { data: [] as PartnerItemRow[] }

  // combo_row_id별로 전체 아이템(코드 2개 이상 합산 대비) 묶기
  const comboRowItemsMap = new Map<string, PartnerItemRow[]>()
  for (const item of rawPartnerItems ?? []) {
    const list = comboRowItemsMap.get(item.combo_row_id) ?? []
    list.push(item)
    comboRowItemsMap.set(item.combo_row_id, list)
  }

  // 관련 taxonomy_code_id 전체 배치 조회(code_preview 계산용 — code/code_tier/depth/code_rule)
  const partnerTaxonomyCodeIds = [...new Set((rawPartnerItems ?? []).map((i) => i.taxonomy_code_id))]
  const { data: partnerTaxonomyCodes } = partnerTaxonomyCodeIds.length > 0
    ? await admin
        .from('product_category_codes')
        .select('id, code, code_tier, depth, code_rule')
        .in('id', partnerTaxonomyCodeIds)
    : { data: [] as Array<{ id: string; code: string; code_tier: string | null; depth: number; code_rule: Record<string, unknown> | null }> }
  const taxonomyCodeById = new Map((partnerTaxonomyCodes ?? []).map((c) => [c.id, c]))

  // 전역 기본 품번 포맷(신규 상품 등록과 동일 키 — products.md §2-3 Migration #248)
  const { data: globalFmtRow } = await admin
    .from('cms_settings')
    .select('value')
    .eq('key', 'product_code_format')
    .maybeSingle()
  const globalFmt = {
    prefix: 'CS', date_format: 'YYMM', seq_digits: 3,
    ...(globalFmtRow?.value && typeof globalFmtRow.value === 'object' ? globalFmtRow.value as Record<string, unknown> : {}),
  } as { prefix?: string; date_format?: string; seq_digits?: number }

  // 1단(순번1 없음) 부모가 이미 쓰고 있는 기준 코드품번 키 — 복제 모달이 동일 중복 조합을 사전 차단하는 데 사용
  const { data: singleTierParents } = await admin
    .from('products')
    .select('code_series')
    .is('parent_product_id', null)
    .is('deleted_at', null)
    .not('code_series', 'is', null)
  const usedSingleTierKeys = new Set<string>()
  for (const row of singleTierParents ?? []) {
    const cs = row.code_series as Record<string, unknown> | null
    if (cs && !cs.parent_seq_digits) usedSingleTierKeys.add(`${cs.category_code}|${cs.year_month}`)
  }

  function buildComboFlags(items: Array<{ taxonomy_code_id: string; date_option: string; parent_max_sequence: number | null }>): { has_parent_seq: boolean; duplicate_parent_code: boolean } {
    const codes = items
      .map((i) => taxonomyCodeById.get(i.taxonomy_code_id))
      .filter((c): c is NonNullable<typeof c> => Boolean(c))
    const lead = items[0]
    const hasParentSeq = lead?.parent_max_sequence != null
    if (codes.length === 0 || hasParentSeq) return { has_parent_seq: hasParentSeq, duplicate_parent_code: false }
    const key = `${buildComboCategoryCode(codes)}|${currentYearMonthKey(lead?.date_option ?? 'ym')}`
    return { has_parent_seq: false, duplicate_parent_code: usedSingleTierKeys.has(key) }
  }

  function buildPartnerCodePreview(items: Array<{ taxonomy_code_id: string; date_option: string; max_sequence: number | null; parent_max_sequence: number | null }>): string {
    const codes = items
      .map((i) => taxonomyCodeById.get(i.taxonomy_code_id))
      .filter((c): c is NonNullable<typeof c> => Boolean(c))
    if (codes.length === 0) return '—'
    const catCode = buildComboCategoryCode(codes)
    const rootCodeId = getRootCode(codes)?.id ?? null
    const rootRule = (rootCodeId ? taxonomyCodeById.get(rootCodeId)?.code_rule : null) ?? null
    const prefix = ((rootRule?.prefix as string) || globalFmt.prefix || 'CS').trim().toUpperCase()
    const lead = items[0]
    let datePartStr = ''
    if (lead?.date_option === 'ymd') {
      const now = new Date()
      datePartStr = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`
    } else if (lead?.date_option !== 'none') {
      const now = new Date()
      const df = globalFmt.date_format ?? 'YYMM'
      datePartStr = df === 'YYYYMM'
        ? `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`
        : `${String(now.getFullYear()).slice(2)}${String(now.getMonth() + 1).padStart(2, '0')}`
    }
    const seqPlaceholder = (lead?.parent_max_sequence && lead?.max_sequence)
      ? '0'.repeat(String(lead.parent_max_sequence).length) + '0'.repeat(String(lead.max_sequence).length)
      : '0'.repeat(globalFmt.seq_digits ?? 3)
    return `${prefix}${catCode}${datePartStr}${seqPlaceholder}`
  }

  const partnerGroupIdSet = new Set(partnerGroupIds)
  const seenComboRows = new Set<string>()
  const partnerComboItems: ProductsMetadata['partnerComboItems'] = []
  const seenCategoryCombos = new Set<string>()
  const categoryComboItemsByCategory: ProductsMetadata['categoryComboItemsByCategory'] = {}
  for (const item of rawPartnerItems ?? []) {
    const comboItems = comboRowItemsMap.get(item.combo_row_id) ?? []
    if (partnerGroupIdSet.has(item.group_id) && !seenComboRows.has(item.combo_row_id)) {
      seenComboRows.add(item.combo_row_id)
      partnerComboItems.push({
        combo_row_id: item.combo_row_id,
        combo_name: item.combo_name,
        combo_keywords: item.combo_keywords ?? [],
        group_id: item.group_id,
        group_name: partnerGroupNameById[item.group_id] ?? '',
        code_preview: buildPartnerCodePreview(comboItems),
        ...buildComboFlags(comboItems),
      })
    }
    const categoryGroup = categoryGroupById.get(item.group_id)
    const categoryKey = categoryGroup?.default_category
    if (categoryGroup && categoryKey && !seenCategoryCombos.has(`${categoryKey}|${item.combo_row_id}`)) {
      seenCategoryCombos.add(`${categoryKey}|${item.combo_row_id}`)
      ;(categoryComboItemsByCategory[categoryKey] ??= []).push({
        combo_row_id: item.combo_row_id,
        combo_name: item.combo_name,
        combo_keywords: item.combo_keywords ?? [],
        group_id: item.group_id,
        group_name: categoryGroup.name,
        code_preview: buildPartnerCodePreview(comboItems),
        ...buildComboFlags(comboItems),
      })
    }
  }

  const data: ProductsMetadata = {
    categories,
    categoryLabels,
    partnerComboItems,
    categoryComboItemsByCategory,
    rentalPeriods: ((periodsRes as { data: RentalOption[] | null }).data ?? []),
    rentalMethods: ((methodsRes as { data: RentalOption[] | null }).data ?? []),
    pickupPoints: (pickupsRes.data ?? []) as PickupPointOption[],
    shippingSettings: (shippingRaw as ShippingSettingsRow | null) ?? null,
  }

  metadataCache = { expiresAt: Date.now() + METADATA_CACHE_TTL_MS, data }
  return data
}

export const load: PageServerLoad = async ({ locals, url, parent }) => {
  const { session } = await locals.safeGetSession()
  if (!session) throw redirect(303, '/cms/login')
  // 화면 데이터만 따로 요청하면 상위 확인(로그인·직원·메뉴 권한)을 건너뛸 수 있다 — 읽기 전에 여기서 다시 실행한다
  const { cmsRole } = await parent()
  if (!cmsRole) throw redirect(303, '/cms/login')

  const category = url.searchParams.get('category') ?? 'all'
  const q = url.searchParams.get('q') ?? ''
  const sort = (url.searchParams.get('sort') ?? 'newest') as 'newest' | 'oldest' | 'asc' | 'desc'
  const pageParam = Math.max(1, parseInt(url.searchParams.get('page') ?? '1'))
  const selectedId = url.searchParams.get('selected') ?? null
  // 검색 근접도 모드: 검색어(q)가 있고 정렬(sort)이 URL에 명시되지 않은 경우만 활성 — 명시 정렬은 기존 그대로
  const relevanceMode = q.trim() !== '' && !url.searchParams.has('sort')
  // 제안목록에서 직접 선택한 상품 — 근접도 모드에서 1페이지 최상단에 고정(UUID 형식만 허용)
  const pinId = relevanceMode ? parsePinId(url.searchParams.get('pin')) : null
  const initialTab = url.searchParams.get('tab') ?? null

  // BND-REGWARN-1: 상품 등록 후 경고 파라미터 읽기 (qr/inv/code/price/options/thumb)
  const regWarnParam = url.searchParams.get('regWarn') ?? null
  const regWarn: string[] = regWarnParam
    ? regWarnParam.split(',').map(s => s.trim()).filter(Boolean)
    : []

  const PAGE_SIZE = 20

  const admin = createClient(getSupabaseUrl(), env.SUPABASE_SERVICE_ROLE_KEY ?? '')

  // PERF-2: 선택 무관 전역 메타데이터는 60초 TTL 인메모리 캐시에서 서빙(카테고리 필터·
  // 파트너 조합코드·대여옵션·배송설정 — 상품 선택/해제로는 절대 바뀌지 않는 값들)
  const {
    categories,
    categoryLabels,
    partnerComboItems,
    categoryComboItemsByCategory,
    rentalPeriods,
    rentalMethods,
    pickupPoints,
    shippingSettings,
  } = await loadProductsMetadata(admin)

  // 카테고리 필터: code_mapping_groups.default_category → products.category 문자열 매핑
  let categoryValues: string[] | null = null
  if (category !== 'all') {
    const { data: group } = await admin
      .from('code_mapping_groups')
      .select('default_category')
      .eq('id', category)
      .single()

    categoryValues = group?.default_category ? [group.default_category] : ['__none__']
  }

  // 전체 개수 쿼리 (페이지네이션용, 1차: ilike 기본 필터) — 부모 상품만 (재고 자식 제외)
  // 동의어 변환어(예: 소니→Sony)도 항상 함께 검색한다 — 일반 검색 결과가 4건 이상이면 아래 자연어 보강이 실행되지 않아
  // 영문 표기 상품이 통째로 빠지던 문제(2026-10-27). 동의어 조회 실패 시 원 검색어만 사용.
  let searchTerms: string[] = q ? [q] : []
  // 붙여 쓴 검색어("니콘카메라" → "니콘 카메라")·한글 단어의 영문 발음 후보("nikon")는 자연어 보강(MiniSearch)에서만 쓴다 —
  // 부분 문자열(ilike) 검색에 영문 후보를 쓰면 'rait'가 'Portrait'에 걸리는 식의 잡음이 생긴다. (2026-11-17)
  let naturalExtraTerms: string[] = []
  let bridgeTermSet = new Set<string>()
  if (q) {
    let groups: Awaited<ReturnType<typeof loadSynonymGroups>> = []
    try {
      groups = await loadSynonymGroups()
    } catch (e) {
      console.error('[cms/products] 동의어 확장 오류:', e)
    }
    const expansion = expandQueryForSearch(q, groups)
    searchTerms = [q, ...expansion.whole, ...expansion.tokenVariants]
    bridgeTermSet = new Set(expansion.bridgeTerms)
    naturalExtraTerms = [...(expansion.normalized && expansion.normalized !== q ? [expansion.normalized] : []), ...expansion.bridgeTerms]
  }
  const searchOr = q ? productSearchOrFilterForTerms(searchTerms) : ''

  let countQ = admin
    .from('products')
    .select('*', { count: 'exact', head: true })
    .is('deleted_at', null)
    .is('parent_product_id', null)
  if (categoryValues) countQ = countQ.in('category', categoryValues)
  // BND-5: 자동완성 매치 필드와 동일하게 name·brand·description·product_caption 확장 검색
  if (q) countQ = countQ.or(searchOr)

  // BND-3: count 먼저 조회해 totalPages 산출 → pageParam을 clamp한 뒤 range 쿼리 실행
  const { count: ilikeCount } = await countQ

  // ── 하이브리드 NLSearch 폴백: ilike 결과 약할 때 자연어 검색으로 보강 (K-3) ─────
  // (nlsearch.md §2 동일 패턴 — ilike 우선, NLSearch는 보강만)
  let totalCount = ilikeCount ?? 0
  // 품번 검색: 부모 상품은 product_code가 없어 기본 ilike(name·brand 등)로는 '기준 품번'·자식 품번을 못 찾는다 —
  // 품번처럼 보이는 검색어일 때만 해당 부모 id를 모아 필터에 합친다(실패해도 기본 검색은 그대로).
  let codeMatchIds: string[] = []
  if (q) {
    try {
      codeMatchIds = await findParentIdsByProductCode(admin, q)
    } catch (e) {
      console.error('[cms/products] 품번 검색 오류:', e)
    }
    // 키워드(배열 칼럼)는 ilike 필터로 못 찾으므로 별도 매칭 id를 합친다 — 실패해도 기본 검색은 그대로
    try {
      const keywordIds = await findParentIdsByKeyword(admin, q)
      codeMatchIds = Array.from(new Set([...codeMatchIds, ...keywordIds]))
    } catch (e) {
      console.error('[cms/products] 키워드 검색 오류:', e)
    }
    // 공백·하이픈 무시 매칭("R6 Mark II"↔"R6MarkII", "AGCX10"↔"AG-CX10") — 실패해도 기본 검색은 그대로
    try {
      const compactIds = await findParentIdsByCompactText(admin, q)
      codeMatchIds = Array.from(new Set([...codeMatchIds, ...compactIds]))
    } catch (e) {
      console.error('[cms/products] 공백 무시 검색 오류:', e)
    }
    // 상세설명·구성품·사양(JSONB 칸)은 ilike로 못 찾으므로 서버 비교로 매칭 id를 합친다 — 실패해도 기본 검색은 그대로
    try {
      const detailIds = await findParentIdsByDetailText(admin, q)
      codeMatchIds = Array.from(new Set([...codeMatchIds, ...detailIds]))
    } catch (e) {
      console.error('[cms/products] 상세설명·구성품·사양 검색 오류:', e)
    }
  }
  let nlsearchFallbackIds: string[] = [...codeMatchIds]

  if (q && ((ilikeCount ?? 0) <= WEAK_MATCH_THRESHOLD || codeMatchIds.length > 0)) {
    // NLSearch 자연어 검색은 실패해도 품번 매칭 결과(codeMatchIds)로 건수 재계산까지 이어가도록 별도 try로 분리
    let naturalIds: string[] = []
    if ((ilikeCount ?? 0) <= WEAK_MATCH_THRESHOLD) {
      try {
        const index = await getProductSearchIndexForCms()
        const naturalResults = index.search(q, {
          fuzzy: 0.2,
          prefix: true,
          limit: 50, // PAGE_SIZE(20)보다 충분히 큰 값 — dedupe 여유 확보
        })
        naturalIds = naturalResults.map((r) => r.document.id)
        // 붙임말 분리·영문 발음 후보는 정확 일치(fuzzy 0)로만 찾아 원문 결과를 밀어내지 않는다 — 원문 결과 뒤에 덧붙인다
        for (const extra of naturalExtraTerms) {
          const extraResults = index.search(extra, { fuzzy: 0, prefix: !(bridgeTermSet.has(extra) && extra.length < 4), limit: 50 })
          for (const r of extraResults) if (!naturalIds.includes(r.document.id)) naturalIds.push(r.document.id)
        }
      } catch (e) {
        console.error('[cms/products] NLSearch 폴백 오류:', e)
      }
    }
    try {
      const mergedIds = Array.from(new Set([...codeMatchIds, ...naturalIds]))

      if (mergedIds.length > 0) {
        nlsearchFallbackIds = mergedIds

        // 확장 OR 필터: ilike + NLSearch 폴백 IDs 합집합
        const expandedOrFilter = `${searchOr},id.in.(${nlsearchFallbackIds.join(',')})`

        // 확장 필터로 totalCount 재계산 (정확한 페이지네이션을 위해 countQ 재구성)
        let expandedCountQ = admin
          .from('products')
          .select('*', { count: 'exact', head: true })
          .is('deleted_at', null)
          .is('parent_product_id', null)
        if (categoryValues) expandedCountQ = expandedCountQ.in('category', categoryValues)
        expandedCountQ = expandedCountQ.or(expandedOrFilter)
        const { count: expandedCount } = await expandedCountQ
        totalCount = expandedCount ?? totalCount
      }
    } catch (e) {
      console.error('[cms/products] 검색 건수 재계산 오류:', e)
      // 폴백 실패 시 ilike 카운트로 계속 진행 (서비스 중단 방지)
    }
  }
  // ─────────────────────────────────────────────────────────────────────────────

  // ── 검색 근접도 모드: 후보를 근접도순으로 정렬한 id 목록 산출 (페이지는 아래에서 슬라이스) ──────
  // 후보는 목록과 동일 필터(삭제·부모·카테고리·ilike 4필드 + NLSearch 폴백 id)로 정렬 없이 최대 500건만
  // 가져와 랭킹 재료로만 쓴다(부모 상품 규모상 충분). 정렬은 순수 함수(rankProductsByRelevance)가 담당.
  let rankedIds: string[] | null = null
  if (relevanceMode) {
    const rankOrFilter = nlsearchFallbackIds.length > 0
      ? `${searchOr},id.in.(${nlsearchFallbackIds.join(',')})`
      : searchOr
    let rankQ = admin
      .from('products')
      .select('id, name, brand, description, product_caption')
      .is('deleted_at', null)
      .is('parent_product_id', null)
      .or(rankOrFilter)
      .limit(500)
    if (categoryValues) rankQ = rankQ.in('category', categoryValues)
    const { data: rankCandidates, error: rankErr } = await rankQ

    if (!rankErr) {
      type RankRow = { id: string; name: string; brand: string | null; description: string | null; product_caption: string | null }
      const candidates = (rankCandidates ?? []) as RankRow[]

      // 제안목록에서 고른 상품이 현재 필터(카테고리 등)의 후보에 없으면 단건 조회해 맨 앞에 추가(총 건수 +1)
      if (pinId && !candidates.some((r) => r.id === pinId)) {
        const { data: pinRow } = await admin
          .from('products')
          .select('id, name, brand, description, product_caption')
          .eq('id', pinId)
          .is('deleted_at', null)
          .is('parent_product_id', null)
          .maybeSingle()
        if (pinRow) candidates.push(pinRow as RankRow)
      }
      rankedIds = rankProductsByRelevance(candidates, q, pinId, searchTerms.slice(1)).map((r) => r.id)
      // 총 건수는 실제로 정렬·노출되는 후보 수와 항상 일치시킨다(500건 상한·pin 추가 시에도 빈 페이지 없음)
      totalCount = rankedIds.length
    }
    // 후보 조회 실패 시 rankedIds=null → 아래에서 기존(등록일순) 목록 쿼리로 안전하게 폴백
  }

  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))
  const page = Math.min(pageParam, totalPages)

  // 목록 쿼리 — 부모 상품만 (재고 자식 제외)
  let listQ = admin
    .from('products')
    .select('id, category, name, slug, brand, image_urls, is_active, created_at, sale_only')
    .is('deleted_at', null)
    .is('parent_product_id', null)

  if (sort === 'asc')         listQ = listQ.order('name', { ascending: true })
  else if (sort === 'desc')   listQ = listQ.order('name', { ascending: false })
  else if (sort === 'oldest') listQ = listQ.order('created_at', { ascending: true })
  else                        listQ = listQ.order('created_at', { ascending: false })

  if (categoryValues) listQ = listQ.in('category', categoryValues)
  // BND-5 + K-3 하이브리드: ilike 필터 (+ NLSearch 폴백 IDs OR 병합)
  if (q) {
    if (nlsearchFallbackIds.length > 0) {
      listQ = listQ.or(`${searchOr},id.in.(${nlsearchFallbackIds.join(',')})`)
    } else {
      listQ = listQ.or(searchOr)
    }
  }

  listQ = listQ.range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1)

  const LIST_COLS = 'id, category, name, slug, brand, image_urls, is_active, created_at, sale_only'
  let products: Awaited<typeof listQ>['data']
  if (rankedIds) {
    // 근접도 모드: 해당 페이지 id만 조회한 뒤 근접도 순서로 재배열(이후 집계 코드는 products 배열 순서만 따름)
    const pageIds = rankedIds.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
    if (pageIds.length === 0) {
      products = []
    } else {
      const { data: pageRows } = await admin.from('products').select(LIST_COLS).in('id', pageIds)
      const byId = new Map((pageRows ?? []).map((r) => [r.id as string, r]))
      products = pageIds.map((id) => byId.get(id)).filter((r): r is NonNullable<typeof r> => !!r)
    }
  } else {
    products = (await listQ).data
  }

  const productIds = (products ?? []).map((p) => p.id)

  const stockCounts: Record<string, { active: number; total: number }> = {}
  let prices24h: Record<string, number> = {}
  let prices12h: Record<string, number> = {}

  // 자식 price_rules fallback을 위한 맵 (부모에 price_rules 없을 때 카드 표시용)
  const childFallback12h: Record<string, number> = {}
  const childFallback24h: Record<string, number> = {}

  // 대여 라이프사이클 상태별 재고 집계 (자식 id → 부모 id 매핑 + rental_reservations 집계)
  // (RentalStatusBucket 타입은 loadSelectedProductDetail.ts에서 단일 정의 후 재사용)
  const childIdToParentId: Record<string, string> = {}
  const rentalStatusCounts: Record<string, RentalStatusBucket> = {}

  if (productIds.length > 0) {
    // PERF-1: 재고 수(+ 자식 price_rules fallback) / 24h / 12h 가격 — 서로 독립적이므로 병렬 실행
    // (rentalRows만 childIdToParentId 완성 후 실행 필요 — 아래에서 별도 처리)
    const [{ data: childRows }, { data: rules24hRaw }, { data: rules12hRaw }] = await Promise.all([
      admin
        .from('products')
        .select('id, parent_product_id, is_active, price_rules!left(duration_type, price, is_active, deleted_at)')
        .in('parent_product_id', productIds)
        .is('deleted_at', null),
      admin
        .from('price_rules')
        .select('product_id, price')
        .in('product_id', productIds)
        .eq('duration_type', '24h')
        .eq('is_active', true)
        .is('deleted_at', null),
      admin
        .from('price_rules')
        .select('product_id, price')
        .in('product_id', productIds)
        .eq('duration_type', '12h')
        .eq('is_active', true)
        .is('deleted_at', null),
    ])

    type ChildRow = {
      id: string
      parent_product_id: string
      is_active: boolean
      price_rules: Array<{ duration_type: string; price: number; is_active: boolean; deleted_at: string | null }> | null
    }
    for (const row of (childRows ?? []) as ChildRow[]) {
      const pid = row.parent_product_id
      childIdToParentId[row.id] = pid  // rental_reservations 집계용 매핑
      // pid는 DB에서 조회한 parent_product_id — 사용자 입력 아님
      // eslint-disable-next-line security/detect-object-injection
      if (!stockCounts[pid]) stockCounts[pid] = { active: 0, total: 0 }
      // eslint-disable-next-line security/detect-object-injection
      stockCounts[pid].total += 1
      // eslint-disable-next-line security/detect-object-injection
      if (row.is_active) stockCounts[pid].active += 1

      // 자식 가격 수집 (첫 번째 자식 기준 — 부모 price_rules 없을 때 카드 fallback용)
      // eslint-disable-next-line security/detect-object-injection
      if (!childFallback12h[pid] || !childFallback24h[pid]) {
        for (const r of row.price_rules ?? []) {
          if (!r.is_active || r.deleted_at) continue
          // eslint-disable-next-line security/detect-object-injection
          if (r.duration_type === '12h' && !childFallback12h[pid]) childFallback12h[pid] = r.price
          // eslint-disable-next-line security/detect-object-injection
          if (r.duration_type === '24h' && !childFallback24h[pid]) childFallback24h[pid] = r.price
        }
      }
    }

    // 24h/12h 가격 (부모 기준) — 위에서 병렬 조회한 원시 결과를 맵으로 변환
    prices24h = (rules24hRaw ?? []).reduce<Record<string, number>>((acc, p) => {
      acc[p.product_id] = p.price
      return acc
    }, {})

    prices12h = (rules12hRaw ?? []).reduce<Record<string, number>>((acc, p) => {
      acc[p.product_id] = p.price
      return acc
    }, {})

    // 대여 라이프사이클 상태별 집계 — 단일 쿼리로 모든 자식의 현재 예약 상태 취득
    // rental_reservations.deleted_at 컬럼 없음 → 필터 없음
    const allChildIds = Object.keys(childIdToParentId)
    if (allChildIds.length > 0) {
      const { data: rentalRows } = await admin
        .from('rental_reservations')
        .select('product_id, status')
        .in('product_id', allChildIds)
        .in('status', ['hold', 'confirmed', 'shipped', 'in_use', 'return_requested', 'returned', 'completed'])

      type RentalRowEntry = { product_id: string; status: string | null }
      for (const row of (rentalRows ?? []) as unknown as RentalRowEntry[]) {
        // parentId는 DB에서 조회한 childIdToParentId 매핑 결과 — 사용자 입력 아님
        const parentId = childIdToParentId[row.product_id]
        if (!parentId || !row.status) continue
        // eslint-disable-next-line security/detect-object-injection
        if (!rentalStatusCounts[parentId]) {
          // eslint-disable-next-line security/detect-object-injection
          rentalStatusCounts[parentId] = { holding: 0, outgoing: 0, renting: 0, returning: 0, returned: 0 }
        }
        // eslint-disable-next-line security/detect-object-injection
        const sc = rentalStatusCounts[parentId]
        const s = row.status
        if (s === 'hold') sc.holding += 1
        else if (s === 'confirmed' || s === 'shipped') sc.outgoing += 1
        else if (s === 'in_use') sc.renting += 1
        else if (s === 'return_requested') sc.returning += 1
        else if (s === 'returned' || s === 'completed') sc.returned += 1
      }
    }
  }

  // PERF-3: 선택된 상품 상세 데이터 로드 — loadSelectedProductDetail.ts로 이관된 로직 호출
  // (+page.server.ts는 selectedId가 있을 때만 이 헬퍼를 호출, 응답 형태는 이관 전과 동일)
  let selectedProduct: SelectedProductDetail['selectedProduct'] = null
  let selectedPriceRules: SelectedProductDetail['selectedPriceRules'] = []
  let rootProduct: SelectedProductDetail['rootProduct'] = null
  let inventoryList: SelectedProductDetail['inventoryList'] = []

  if (selectedId) {
    const detail = await loadSelectedProductDetail(admin, selectedId)
    selectedProduct = detail.selectedProduct
    selectedPriceRules = detail.selectedPriceRules
    rootProduct = detail.rootProduct
    inventoryList = detail.inventoryList
    // rootRentalStatusCounts를 페이지 목록의 rentalStatusCounts 맵에 병합 — 이관 전 동작과 동일
    if (rootProduct && detail.rootRentalStatusCounts) {
      rentalStatusCounts[rootProduct.id] = detail.rootRentalStatusCounts
    }
  }

  // PERF-2: shippingSettings도 loadProductsMetadata()에서 이미 제공됨(위 상단 구조분해) — 재조회 없음

  return {
    products: (products ?? []).map((p) => ({
      ...p,
      assetCount: stockCounts[p.id]?.active ?? 0,
      assetTotal: stockCounts[p.id]?.total ?? 0,
      price24h: (prices24h[p.id] ?? childFallback24h[p.id] ?? null) as number | null,
      price12h: (prices12h[p.id] ?? childFallback12h[p.id] ?? null) as number | null,
    })),
    categories,
    categoryLabels,
    category,
    q,
    // 근접도 모드면 'relevance'(정렬 버튼 라벨 표시용) — 그 외에는 기존 정렬값 그대로
    sort: rankedIds ? ('relevance' as const) : sort,
    page,
    totalPages,
    totalCount,
    selectedId,
    initialTab,
    selectedProduct,
    selectedPriceRules,
    rootProduct,
    inventoryList,
    partnerComboItems,
    categoryComboItemsByCategory,
    rentalPeriods,
    rentalMethods,
    pickupPoints,
    shippingSettings,
    rentalStatusCounts,
    regWarn,  // BND-REGWARN-1: 상품 등록 경고 코드 목록
  }
}

export const actions: Actions = {
  // QR-RETRY-1: 과거 '빠른 재고 등록' 당시 품번 채번(generate_inventory_product_code)이 실패해
  // 영구히 품번 없이 남은 자식(재고) 상품을 위한 자가복구 액션. 이미 품번이 있으면 아무 것도 하지
  // 않음(§2-2 영구불변 — 재발급 아님, 미완료 채번을 완료시키는 것뿐).
  retryProductCode: async ({ request, locals }) => {
    const denied = await requireMenuAccessAction(locals, 'products.list')
    if (denied) return denied
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })

    const form = await request.formData()
    const productId = form.get('product_id') as string | null
    if (!productId) return fail(400, { error: '상품 ID 누락' })

    const admin = createClient(getSupabaseUrl(), env.SUPABASE_SERVICE_ROLE_KEY ?? '')

    const { data: child, error: childErr } = await admin
      .from('products')
      .select('id, product_code, parent_product_id')
      .eq('id', productId)
      .is('deleted_at', null)
      .single()

    if (childErr || !child) return fail(404, { error: '상품을 찾을 수 없습니다.' })
    if (!child.parent_product_id) return fail(400, { error: '대표 상품에는 품번을 채번할 수 없습니다.' })
    if (child.product_code) return { success: true, alreadyIssued: true }

    let { error: codeErr } = await admin.rpc('generate_inventory_product_code', {
      p_product_id: child.id,
      p_parent_product_id: child.parent_product_id,
    })

    // QR-RETRY-3: 레거시 부모(product_code는 있으나 code_series 없음)의 품번 문자열 역산 폴백은
    // prefix가 관례값 'CS'가 아니면 실패한다(migration 194 — 실사용 중 확인된 한계). 그런
    // 경우 정공법(카테고리 기준 code_series 정식 설정)으로 자동 전환 후 1회 재시도한다.
    if (codeErr) {
      const { data: parent } = await admin
        .from('products')
        .select('category, code_series')
        .eq('id', child.parent_product_id)
        .is('deleted_at', null)
        .single()

      if (parent && !parent.code_series) {
        const { error: seriesErr } = await admin.rpc('generate_product_code', {
          p_product_id: child.parent_product_id,
          p_category: parent.category,
          p_code_id: null,
        })
        if (!seriesErr) {
          ;({ error: codeErr } = await admin.rpc('generate_inventory_product_code', {
            p_product_id: child.id,
            p_parent_product_id: child.parent_product_id,
          }))
        }
      }
    }

    if (codeErr) return fail(500, { error: `품번 채번에 실패했습니다: ${codeErr.message}` })

    return { success: true }
  },

  // QR-RETRY-2: 등록 당시 generate_product_code 호출이 실패해(regWarn=code) code_series가
  // 영구히 비어있는 대표 상품을 위한 자가복구 액션. code_series가 이미 있으면 아무 것도 하지
  // 않음(generate_product_code 자체에도 동일 가드가 있어 이중 안전).
  retryCodeSeries: async ({ request, locals }) => {
    const denied = await requireMenuAccessAction(locals, 'products.list')
    if (denied) return denied
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })

    const form = await request.formData()
    const productId = form.get('product_id') as string | null
    if (!productId) return fail(400, { error: '상품 ID 누락' })

    const admin = createClient(getSupabaseUrl(), env.SUPABASE_SERVICE_ROLE_KEY ?? '')

    const { data: parent, error: parentErr } = await admin
      .from('products')
      .select('id, category, code_series, parent_product_id')
      .eq('id', productId)
      .is('deleted_at', null)
      .single()

    if (parentErr || !parent) return fail(404, { error: '상품을 찾을 수 없습니다.' })
    if (parent.parent_product_id) return fail(400, { error: '자식(재고) 상품에는 품번 체계를 설정할 수 없습니다. 대표 상품에서 진행하세요.' })
    if (parent.code_series) return { success: true, alreadySet: true }

    const { error: seriesErr } = await admin.rpc('generate_product_code', {
      p_product_id: parent.id,
      p_category: parent.category,
      p_code_id: null,
    })
    if (seriesErr) return fail(500, { error: `품번 체계 설정에 실패했습니다: ${seriesErr.message}` })

    return { success: true }
  },

  // 2026-08-25: "코드 재반영" 재설계 — "새 상품으로 복제 + 품번(분류코드) 자동 생성"으로
  // 생성된, 원본과 1단 계층 code_series가 완전히 동일한 후발 중복 부모상품에 한해(§2-11)
  // 관리자가 선택한 조합코드로 code_series를 실제로 재할당한다. loadSelectedProductDetail의
  // hasOlderDuplicateCode 계산과 짝을 이루는 액션 — 재고(자식) 0개 부모만 허용(RPC 내부
  // has_existing_inventory 가드로 이중 방어). 코드 체계 자체를 바꾸는 액션이라 /cms/codes
  // 액션들과 동일하게 manager 이상 권한 필요(security-auth.md QR-CASE-2 선례).
  reassignCodeSeries: async ({ request, locals }) => {
    const denied = await requireMenuAccessAction(locals, 'products.list')
    if (denied) return denied
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })
    const cmsRole = await getCmsRoleForAction(locals)
    if (!hasSettingsAccess(cmsRole ?? '')) return fail(403, { error: '권한 없음 — 매니저 이상만 품번 체계를 재할당할 수 있습니다.' })

    const form = await request.formData()
    const productId = form.get('product_id') as string | null
    const comboRowId = form.get('combo_row_id') as string | null
    if (!productId || !comboRowId) return fail(400, { error: '필수 값 누락' })

    const admin = createClient(getSupabaseUrl(), env.SUPABASE_SERVICE_ROLE_KEY ?? '')

    const { data: parent, error: parentErr } = await admin
      .from('products')
      .select('id, category')
      .eq('id', productId)
      .is('deleted_at', null)
      .single()
    if (parentErr || !parent) return fail(404, { error: '상품을 찾을 수 없습니다.' })

    const { data: comboRows } = await admin
      .from('code_mapping_items')
      .select('taxonomy_code_id, date_option, max_sequence, parent_max_sequence')
      .eq('combo_row_id', comboRowId)
    if (!comboRows || comboRows.length === 0) return fail(400, { error: '선택한 조합코드를 찾을 수 없습니다.' })

    const taxonomyIds = comboRows.map((r) => r.taxonomy_code_id as string)
    const { data: taxonomyCodes } = await admin
      .from('product_category_codes')
      .select('id, code, code_tier, depth, code_rule')
      .in('id', taxonomyIds)
    if (!taxonomyCodes || taxonomyCodes.length === 0) return fail(400, { error: '조합코드에 연결된 분류코드를 찾을 수 없습니다.' })

    const categoryCodeOverride = buildComboCategoryCode(
      taxonomyCodes as Array<{ id: string; code: string; code_tier: string | null; depth: number }>
    )
    const rootCode = getRootCode(
      taxonomyCodes as Array<{ id: string; code: string; code_tier: string | null; depth: number }>
    )
    const rootCodeId = rootCode?.id ?? null
    if (!categoryCodeOverride || !rootCodeId) return fail(400, { error: '조합코드 해석에 실패했습니다.' })

    const lead = comboRows[0]

    const { error: reassignErr } = await admin.rpc('reassign_product_code_series', {
      p_product_id: productId,
      p_category: parent.category,
      p_code_id: rootCodeId,
      p_date_option: lead.date_option,
      p_max_sequence: lead.max_sequence,
      p_parent_max_sequence: lead.parent_max_sequence,
      p_category_code_override: categoryCodeOverride,
    })
    if (reassignErr) return fail(400, { error: reassignErr.message })

    return { success: true }
  },

  toggleStatus: async ({ request, locals }) => {
    const denied = await requireMenuAccessAction(locals, 'products.list')
    if (denied) return denied
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })

    const form = await request.formData()
    const id = form.get('id') as string
    const isActive = form.get('is_active') === 'true'

    if (!id) return fail(400, { error: '상품 ID 누락' })

    const admin = createClient(getSupabaseUrl(), env.SUPABASE_SERVICE_ROLE_KEY ?? '')

    // ④ 판매 자동 비활성 마커(auto_deactivated_reservation_id) 보호 — 대여·판매 공통(마커 없는 재고는 기존 동작)
    const { data: cur, error: curErr } = await admin
      .from('products')
      .select('auto_deactivated_reservation_id')
      .eq('id', id)
      .maybeSingle()
    if (curErr) return fail(500, { error: '상태 변경에 실패했습니다.' })
    const marker = (cur as { auto_deactivated_reservation_id: number | null } | null)?.auto_deactivated_reservation_id ?? null

    if (marker !== null && !isActive) {
      const { data: resv } = await admin
        .from('rental_reservations')
        .select('status')
        .eq('id', marker)
        .maybeSingle()
      const st = (resv as { status: string } | null)?.status
      // 취소·만료된(또는 사라진) 예약의 잔존 마커는 판매 진행 중이 아니므로 켜기 허용
      if (st && st !== 'cancelled' && st !== 'expired') {
        return fail(400, { error: '판매 완료된 재고입니다. 환불·취소 처리 후 자동 복원됩니다.' })
      }
    }

    // BND-4: 서버 UPDATE 실패 시 fail() 반환. 수동 토글은 자동 복원 대상에서 제외(마커 정리)
    const { error: toggleErr } = await admin
      .from('products')
      .update(marker !== null
        ? { is_active: !isActive, auto_deactivated_reservation_id: null }
        : { is_active: !isActive })
      .eq('id', id)

    if (toggleErr) return fail(500, { error: '상태 변경에 실패했습니다.' })

    invalidateProductSearchCache() // is_active 변경 → 검색 인덱스 즉시 무효화
    return { success: true }
  },

  updateSection: async ({ request, locals }) => {
    const denied = await requireMenuAccessAction(locals, 'products.list')
    if (denied) return denied
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })

    const form = await request.formData()
    const productId = form.get('product_id') as string | null
    const sectionType = form.get('section_type') as string | null

    if (!productId || !sectionType) {
      return fail(400, { error: '필수 파라미터 누락' })
    }

    const admin = createClient(getSupabaseUrl(), env.SUPABASE_SERVICE_ROLE_KEY ?? '')

    // 재고 단위(자식) 상품은 images 외 모든 section 저장 차단 — 대표(부모) 기준 조회이므로
    // 자식에 저장된 데이터는 고객 화면에 반영되지 않으며 데이터 불일치 사고로 이어짐
    const childBlockedSections = ['basic', 'slug', 'pricing', 'content', 'manuals', 'components', 'specs', 'options', 'bundles', 'rental']
    if (childBlockedSections.includes(sectionType)) {
      const { data: childCheck } = await admin
        .from('products')
        .select('parent_product_id')
        .eq('id', productId)
        .single()
      if ((childCheck as { parent_product_id: string | null } | null)?.parent_product_id) {
        return fail(400, { error: '재고 단위 상품은 대표 상품에서 수정하세요.' })
      }
    }

    if (sectionType === 'basic') {
      const name = ((form.get('name') as string | null) ?? '').trim()
      const brand = ((form.get('brand') as string | null) ?? '').trim() || null
      const caption = ((form.get('caption') as string | null) ?? '').trim().slice(0, 20) || null
      const is_active = form.get('is_active') === 'true'
      const option_only = form.get('option_only') === 'true'
      const category = ((form.get('category') as string | null) ?? '').trim() || null

      if (!name) return fail(400, { error: '상품명은 필수입니다.' })

      const updatePayload: Record<string, unknown> = { name, brand, product_caption: caption, is_active, option_only }
      if (category) updatePayload.category = category

      const { error: updateError } = await admin
        .from('products')
        .update(updatePayload)
        .eq('id', productId)

      if (updateError) return fail(500, { error: '수정에 실패했습니다.' })

      // §C-2: 기본정보 저장 시 이중언어 병기 패턴 학습 훅 (fire-and-forget)
      registerCrossLingualCandidatesFromParts([name, brand, caption], { autoConfirm: true }).catch(() => {})
    }

    if (sectionType === 'slug') {
      const newSlug = ((form.get('slug') as string | null) ?? '').trim().toLowerCase()
      if (!newSlug || !/^[a-z0-9-]+$/.test(newSlug)) {
        return fail(400, { error: '코드는 영소문자·숫자·하이픈(-)만 사용 가능합니다.' })
      }
      const { data: existing } = await admin
        .from('products')
        .select('id')
        .eq('slug', newSlug)
        .neq('id', productId)
        .is('deleted_at', null)
        .maybeSingle()
      if (existing) return fail(409, { error: '이미 사용 중인 코드입니다.' })
      const { error: updateError } = await admin
        .from('products')
        .update({ slug: newSlug })
        .eq('id', productId)
      if (updateError) return fail(500, { error: '저장에 실패했습니다.' })
    }

    if (sectionType === 'pricing') {
      // M-2(2026-08-31 감사 발견): `parseInt(x) || null`은 "0"을 falsy로 취급해 명시적으로
      // 입력한 0원이 조용히 null로 유실됐다 — 빈 문자열만 null, 그 외 숫자는 0 포함 그대로 저장.
      // (priceMap 12h/24h/monthly는 아래 `price && price > 0` 게이트가 0/null을 똑같이
      // "미제공"으로 취급하도록 이미 의도된 설계라 별도 수정 불필요 — sale_price만 직접
      // DB에 쓰여 이 falsy-zero 버그의 영향을 받았다.)
      const salePriceRaw = (form.get('sale_price') as string | null) ?? ''
      const salePriceParsed = parseInt(salePriceRaw, 10)
      const salePrice = salePriceRaw === '' || isNaN(salePriceParsed) ? null : salePriceParsed
      const saleOnly = form.get('sale_only') === 'true'
      const priceDisplayMode = parsePriceDisplayMode(form.get('price_display_mode'))

      const depositAmount = parseFloat((form.get('deposit_amount') as string | null) ?? '0') || 0
      const lateFeePerHour = parseFloat((form.get('late_fee_per_hour') as string | null) ?? '0') || 0
      const damageFeePercentage = parseFloat((form.get('damage_fee_percentage') as string | null) ?? '0') || 0

      // BND-8: 서버측 범위 검증 (클라이언트 min/max 우회 방어)
      if (depositAmount < 0 || depositAmount > 10_000_000)
        return fail(400, { error: '보증금은 0~1,000만원 사이여야 합니다.' })
      if (lateFeePerHour < 0 || lateFeePerHour > 500_000)
        return fail(400, { error: '연체료는 0~500,000원 사이여야 합니다.' })
      if (damageFeePercentage < 0 || damageFeePercentage > 100)
        return fail(400, { error: '파손비율은 0~100 사이여야 합니다.' })
      if (salePrice !== null && (salePrice < 0 || salePrice > 99_999_999))
        return fail(400, { error: '판매가 범위를 초과했습니다.' })

      type DurationTypeEnum = '12h' | '24h' | 'monthly'
      const durationTypes: DurationTypeEnum[] = ['12h', '24h', 'monthly']
      const priceMap: Record<DurationTypeEnum, number | null> = {
        '12h': parseFloat((form.get('price_12h') as string | null) ?? '') || null,
        '24h': parseFloat((form.get('price_24h') as string | null) ?? '') || null,
        'monthly': parseFloat((form.get('price_monthly') as string | null) ?? '') || null,
      }

      // BND-9 폐기(2026-09-28, Stephen 지시): 24시간 가격 필수 강제 제거 — products.md §2-9
      // 정책 반전, 대여가격 항목(12h/24h/월간) 전부 선택 입력으로 통일. 신규등록(new/+page.server.ts)
      // 동일 게이트도 함께 제거.
      // QA(2026-09-01, Migration #416 검수) 발견 — sale_only인데 판매금액이 비어있으면
      // 고객이 실제로 0원에 구매를 완료할 수 있는 결제 위험이 있어 BND-9와 대칭으로 필수화.
      if (saleOnly && (salePrice === null || salePrice <= 0))
        return fail(400, { error: '판매전용 상품은 판매금액이 필수입니다.' })

      const modeError = priceDisplayModeError(priceDisplayMode, {
        price12h: priceMap['12h'], price24h: priceMap['24h'], saleOnly,
      })
      if (modeError) return fail(400, { error: modeError })

      // sale_price / sale_only / price_display_mode → products 테이블
      // M-3(2026-08-31 감사 발견): 아래 가격 관련 DB 호출 전체가 .error를 확인하지 않아
      // 부분 실패가 서버·클라 양쪽에서 조용히 무시됐다 — 전부 체크 후 실패 시 fail(500) 반환.
      const { error: saleUpdateError } = await admin
        .from('products')
        .update({ sale_price: salePrice, sale_only: saleOnly, price_display_mode: priceDisplayMode })
        .eq('id', productId)
      if (saleUpdateError) return fail(500, { error: '판매금액 저장에 실패했습니다.' })

      for (const dtype of durationTypes) {
        // eslint-disable-next-line security/detect-object-injection
        const price = priceMap[dtype]
        // soft-delete된 행 포함 조회 (partial unique index WHERE deleted_at IS NULL 대응)
        const { data: anyRule, error: anyRuleError } = await admin
          .from('price_rules')
          .select('id, deleted_at')
          .eq('product_id', productId)
          .eq('duration_type', dtype)
          .maybeSingle()
        if (anyRuleError) return fail(500, { error: '가격정책 조회에 실패했습니다.' })

        if (price && price > 0) {
          // 가격 입력 있음 → 기존 행 재활성화 또는 신규 INSERT
          if (anyRule) {
            const { error: priceUpdateError } = await admin.from('price_rules').update({
              price,
              deposit_amount: depositAmount,
              late_fee_per_hour: lateFeePerHour,
              damage_fee_percentage: damageFeePercentage,
              is_active: true,
              deleted_at: null,
            }).eq('id', anyRule.id)
            if (priceUpdateError) return fail(500, { error: '가격정책 저장에 실패했습니다.' })
          } else {
            const { error: priceInsertError } = await admin.from('price_rules').insert({
              product_id: productId,
              duration_type: dtype,
              price,
              deposit_amount: depositAmount,
              late_fee_per_hour: lateFeePerHour,
              damage_fee_percentage: damageFeePercentage,
            })
            if (priceInsertError) return fail(500, { error: '가격정책 저장에 실패했습니다.' })
          }
        } else if (anyRule && !anyRule.deleted_at) {
          // BND-PRICEDEL-1(2026-09-28, BND-9 폐기에 맞춰 24h 예외 제거): 12h/24h/monthly
          // 전부 가격을 비워서 저장하면 소프트삭제 — 과거엔 24h만 "필수 보호"를 이유로
          // 예외 처리해, 24h를 비워도 서버가 조용히 아무 것도 안 해 화면(목록 카드·패널
          // 요약바)에 기존 값이 그대로 남아있는 것처럼 보이는 원인이었다(2026-09-28 제보).
          // anyRule.deleted_at이 null인 active 행만 대상 (이미 soft-deleted인 행은 변경 불필요)
          const { error: priceDeleteError } = await admin.from('price_rules').update({
            is_active: false,
            deleted_at: new Date().toISOString(),
          }).eq('id', anyRule.id)
          if (priceDeleteError) return fail(500, { error: '가격정책 삭제에 실패했습니다.' })
        }
      }
    }

    if (sectionType === 'images') {
      let image_urls: string[] = []
      const imagesStr = form.get('image_urls') as string | null
      if (imagesStr) {
        try { image_urls = JSON.parse(imagesStr) } catch { /* ignore */ }
      }
      image_urls = image_urls.filter(Boolean)

      // 클라이언트(ProductDetailPanel.svelte handleFilesUpload/addByUrl)와 동일한 상한 —
      // 클라이언트 체크만으로는 API 직접 호출 시 우회 가능해 서버에서도 동일하게 강제
      if (image_urls.length > 8) {
        return fail(400, { error: '이미지는 최대 8장까지 등록할 수 있습니다.' })
      }

      // 자식 상품인 경우 부모 ID 기준으로 저장 (카드·목록 썸네일에 반영)
      let imgTargetId = productId
      const { data: imgSelfCheck } = await admin
        .from('products')
        .select('parent_product_id')
        .eq('id', productId)
        .single()
      const imgParentId = (imgSelfCheck as Record<string, unknown> | null)?.parent_product_id as string | null
      if (imgParentId) imgTargetId = imgParentId

      const { error: updateError } = await admin
        .from('products')
        .update({ image_urls })
        .eq('id', imgTargetId)

      if (updateError) return fail(500, { error: '이미지 수정에 실패했습니다.' })
    }

    if (sectionType === 'mobile_images') {
      // 모바일 전용 이미지 [{src,url,enabled}] — PC 이미지(image_urls)와 같은 자리끼리 짝지어 모바일 상품상세 헤더에서 대체 노출
      // 읽을 수 없는 입력(비어 있음·JSON 오류·배열 아님)은 저장하지 않고 거절한다 — 조용히 빈 목록으로 저장하면 기존 모바일 이미지가 전부 지워진다
      const mobStr = form.get('mobile_images') as string | null
      let parsed: unknown = null
      if (mobStr) {
        try { parsed = JSON.parse(mobStr) } catch { parsed = null }
      }
      if (!Array.isArray(parsed)) return fail(400, { error: '모바일 이미지 정보가 올바르지 않습니다.' })
      const mobStorageUrlPrefix = `${getSupabaseUrl()}/storage/v1/object/public/product-images/`
      const seenSrc = new Set<string>()
      const mobile_images: { src: string; url: string; enabled: boolean; primary: boolean }[] = []
      for (const m of parsed as unknown[]) {
        if (!m || typeof m !== 'object') return fail(400, { error: '모바일 이미지 정보가 올바르지 않습니다.' })
        const { src, url, primary } = m as { src?: unknown; url?: unknown; primary?: unknown }
        if (typeof src !== 'string' || typeof url !== 'string' || !src || src.length > 1000 || url.length > 1000) {
          return fail(400, { error: '모바일 이미지 정보가 올바르지 않습니다.' })
        }
        // 모바일 이미지 파일은 우리 상품 이미지 저장소의 것만 허용
        if (!url.startsWith(mobStorageUrlPrefix)) return fail(400, { error: '모바일 이미지 주소가 올바르지 않습니다.' })
        if (seenSrc.has(src)) continue   // 같은 PC 이미지에 모바일 이미지는 한 장만
        seenSrc.add(src)
        mobile_images.push({ src, url, enabled: true, primary: primary === true })
      }
      // 모바일 대표는 한 장만 — 여러 장이 지정돼 오면 첫 장만 남긴다
      let primaryTaken = false
      for (const m of mobile_images) {
        if (m.primary && primaryTaken) m.primary = false
        if (m.primary) primaryTaken = true
      }
      if (mobile_images.length > 8) {
        return fail(400, { error: '모바일 이미지는 최대 8장까지 등록할 수 있습니다.' })
      }
      // 자식 상품이면 부모 기준으로 저장(이미지 섹션과 동일)
      let mobTargetId = productId
      const { data: mobSelf } = await admin.from('products').select('parent_product_id').eq('id', productId).single()
      const mobParentId = (mobSelf as Record<string, unknown> | null)?.parent_product_id as string | null
      if (mobParentId) mobTargetId = mobParentId
      const { error: mobErr } = await admin.from('products').update({ mobile_images }).eq('id', mobTargetId)
      if (mobErr) return fail(500, { error: '모바일 이미지 저장에 실패했습니다.' })
    }

    if (sectionType === 'specs') {
      // 순서 보존 배열 [{key,value}]로 저장 (객체 입력도 배열로 전환 — products.md §4-1)
      let specifications: KeyValueItem[] | null = null
      const specsStr = form.get('specifications') as string | null
      if (specsStr) {
        try { specifications = serializeKeyValueList(normalizeKeyValueList(JSON.parse(specsStr))) } catch { /* ignore */ }
      }

      const { error: updateError } = await admin
        .from('products')
        .update({ specifications })
        .eq('id', productId)

      if (updateError) return fail(500, { error: '사양 수정에 실패했습니다.' })
    }

    if (sectionType === 'components') {
      let components: KeyValueItem[] | null = null
      const compStr = form.get('components') as string | null
      if (compStr) {
        try { components = serializeKeyValueList(normalizeKeyValueList(JSON.parse(compStr))) } catch { /* ignore */ }
      }

      const { error: updateError } = await admin
        .from('products')
        .update({ components })
        .eq('id', productId)

      if (updateError) return fail(500, { error: '구성품 수정에 실패했습니다.' })
    }

    if (sectionType === 'content') {
      let content_blocks: unknown = null
      let keywords: string[] = []
      const blocksStr = form.get('content_blocks') as string | null
      const keywordsStr = form.get('keywords') as string | null
      if (blocksStr) { try { content_blocks = JSON.parse(blocksStr) } catch { /* ignore */ } }
      if (keywordsStr) { try { keywords = JSON.parse(keywordsStr) } catch { /* ignore */ } }
      // RTN-LOW-1(3): 등록과 동일하게 최대 10개 cap
      keywords = (Array.isArray(keywords) ? keywords : []).filter(Boolean).slice(0, 10)
      // 카드 노출 키워드 — 등록된 키워드 안의 값만, 최대 MAX_CARD_KEYWORDS 개
      let cardRaw: unknown = []
      const cardStr = form.get('card_keywords') as string | null
      if (cardStr) { try { cardRaw = JSON.parse(cardStr) } catch { /* ignore */ } }
      const card_keywords = sanitizeCardKeywords(cardRaw, keywords)

      const { error: updateError } = await admin
        .from('products')
        .update({ content_blocks, keywords, card_keywords })
        .eq('id', productId)

      if (updateError) return fail(500, { error: '상품설명 수정에 실패했습니다.' })

      // §C-2: 상품설명 저장 시 이중언어 병기 패턴 학습 훅 (fire-and-forget)
      // blocksStr는 Tiptap JSON 원문 — 문자열에 포함된 "한글(영문)" 패턴도 추출 대상
      registerCrossLingualCandidatesFromParts([keywords.join(' '), blocksStr], { autoConfirm: true }).catch(() => {})
    }

    if (sectionType === 'manuals') {
      // 상품설명서(PDF) 목록 저장 — 경로 소유·개수·크기를 서버가 다시 검사하고, 목록에서 빠진 파일은 저장소에서도 지운다
      const { data: cur } = await admin.from('products').select('manual_files').eq('id', productId).maybeSingle()
      const existing = normalizeManualFiles((cur as { manual_files: unknown } | null)?.manual_files)
      const parsed = parseManualFilesInput(form.get('manual_files') as string | null, { productId, existing })
      if (!parsed.ok) return fail(400, { error: parsed.error })

      const { error: updateError } = await admin
        .from('products')
        .update({ manual_files: parsed.files })
        .eq('id', productId)
      if (updateError) return fail(500, { error: '상품설명서 저장에 실패했습니다.' })

      const removed = removedManualPaths(existing, parsed.files)
      if (removed.length > 0) {
        // 저장은 이미 끝났다 — 파일 정리 실패는 화면에 영향 없음(고아 파일만 남음)
        await admin.storage.from(PRODUCT_MANUAL_BUCKET).remove(removed).catch(() => {})
      }
    }

    if (sectionType === 'options') {
      const optionsStr = form.get('option_links') as string | null
      let option_links: unknown[] = []
      if (optionsStr) { try { option_links = JSON.parse(optionsStr) } catch { /* ignore */ } }

      // JSONB 파라미터는 JS 배열 직접 전달 (JSON.stringify 금지 — string으로 처리되어 silent fail)
      const { error: updateError } = await admin
        .rpc('upsert_product_option_links', {
          p_product_id:   productId,
          p_option_links: option_links,
        })

      if (updateError) {
        // Migration #853: 옵션상품 등록 검증 오류를 쉬운 문구로 돌려준다
        const msg = updateError.message
        if (msg.includes('OPTION_SELF_REF'))        return fail(400, { error: '자기 자신을 옵션상품으로 추가할 수 없습니다.' })
        if (msg.includes('OPTION_CHILD_PRODUCT'))   return fail(400, { error: '재고 단위 상품은 옵션상품으로 추가할 수 없습니다.' })
        if (msg.includes('OPTION_DELETED_PRODUCT')) return fail(400, { error: '삭제된 상품은 옵션상품으로 추가할 수 없습니다.' })
        if (msg.includes('OPTION_BUNDLE_OVERLAP'))  return fail(400, { error: '이 상품의 결합상품 구성품은 옵션상품으로 추가할 수 없습니다.' })
        return fail(500, { error: `옵션상품 수정에 실패했습니다: ${msg}` })
      }
    }

    if (sectionType === 'bundles') {
      const cmsRole = await getCmsRoleForAction(locals)
      if (!cmsRole) return fail(403, { error: '권한 없음' })

      const bundlesStr = form.get('bundle_links') as string | null
      let bundle_links: unknown[] = []
      if (bundlesStr) { try { bundle_links = JSON.parse(bundlesStr) } catch { /* ignore */ } }

      // #575 정책: 결합상품 분류(is_bundle_product)는 등록 시점에만 결정 — 단품에는 링크를 저장하지 않는다.
      // (빈 목록 저장 = 정리는 허용)
      if (Array.isArray(bundle_links) && bundle_links.length > 0) {
        const { data: bundleFlagRow } = await admin
          .from('products')
          .select('is_bundle_product')
          .eq('id', productId)
          .maybeSingle()
        if (!bundleFlagRow?.is_bundle_product) {
          return fail(400, { error: '결합상품으로 등록된 상품만 결합상품을 구성할 수 있습니다.' })
        }
      }

      const { error: updateError } = await admin
        .rpc('upsert_product_bundle_links', {
          p_product_id:    productId,
          p_bundle_links:  bundle_links,
        })

      if (updateError) {
        // Migration #572(2026-09-28, Stephen 지시): BUNDLE_IS_NESTED("이미 다른 패키지의
        // 결합상품이면 이 상품에 결합상품 등록 금지")·BUNDLE_OPTION_OVERLAP("옵션상품과
        // 중복 금지") 두 제약을 RPC에서 완전히 제거했으므로, 그 두 예외 메시지 매핑도 함께
        // 제거한다(RPC가 더 이상 이 코드를 던지지 않으므로 죽은 분기가 됨).
        const msg = updateError.message
        if (msg.includes('BUNDLE_SELF_REF'))         return fail(400, { error: '자기 자신을 결합상품으로 추가할 수 없습니다.' })
        if (msg.includes('BUNDLE_CHILD_PRODUCT'))    return fail(400, { error: '재고 단위 상품은 결합상품으로 추가할 수 없습니다.' })
        if (msg.includes('BUNDLE_DELETED_PRODUCT'))  return fail(400, { error: '삭제된 상품은 결합상품으로 추가할 수 없습니다.' })
        if (msg.includes('BUNDLE_NESTING_FORBIDDEN')) return fail(400, { error: '이미 결합상품 목록을 가진 상품은 결합상품으로 추가할 수 없습니다.' })
        if (msg.includes('BUNDLE_IS_PART_OF_PACKAGE')) return fail(400, { error: '이미 다른 패키지의 결합상품으로 쓰이는 상품은 자신의 결합상품을 구성할 수 없습니다.' })
        return fail(500, { error: `결합상품 수정에 실패했습니다: ${msg}` })
      }
    }

    if (sectionType === 'rental') {
      let allowed_period_ids: string[] = []
      // ⛔ 2026-09-07 수정: 관리자가 수령/반납 방식을 하나도 선택하지 않고 저장하면 빈
      // 배열([])이 아니라 null로 저장한다 — 카트(cart/+page.svelte computeAllowedMethodIds)는
      // "allowed_method_ids 미설정 상품 → 전체 허용"을 의도하는데, 빈 배열은 Array.isArray()가
      // true라 "허용 방식 0개로 명시 제한"으로 오인돼, 그 상품이 다른 상품과 함께 장바구니에
      // 담기면 교집합이 항상 빈 값이 되어 다중 상품 예약 자체가 막히는 실사용 결함으로
      // 이어졌다(카트 쪽은 방어 로직 추가로 이미 수정 — 이건 애초에 잘못된 값이 저장되지
      // 않도록 하는 근본 수정).
      let allowed_method_ids: string[] | null = null
      // ⛔ 2026-09-07(같은 날 후속) — allowed_method_ids와 완전히 동일한 결함이
      // allowed_pickup_ids(방문 지점 허용 목록)에도 있었다 — 빈 배열이 "허용 지점 0개로
      // 명시 제한"으로 오인돼, 그 상품이 다른 상품과 함께 담기면 방문 지점 콤보 자체가
      // 통째로 사라지는 실사용 결함으로 이어졌다(카트 쪽 computeAllowedPickupIds도 동일하게
      // 방어 로직 추가). 동일하게 null로 저장.
      let allowed_pickup_ids: string[] | null = null
      const periodStr = form.get('allowed_period_ids') as string | null
      const methodStr = form.get('allowed_method_ids') as string | null
      const pickupStr = form.get('allowed_pickup_ids') as string | null
      if (periodStr) { try { allowed_period_ids = JSON.parse(periodStr) } catch { /* ignore */ } }
      if (methodStr) {
        try {
          const parsed = JSON.parse(methodStr)
          allowed_method_ids = Array.isArray(parsed) && parsed.length > 0 ? parsed : null
        } catch { /* ignore */ }
      }
      if (pickupStr) {
        try {
          const parsed = JSON.parse(pickupStr)
          allowed_pickup_ids = Array.isArray(parsed) && parsed.length > 0 ? parsed : null
        } catch { /* ignore */ }
      }

      const { error: updateError } = await admin
        .from('products')
        .update({ allowed_period_ids, allowed_method_ids, allowed_pickup_ids })
        .eq('id', productId)

      if (updateError) return fail(500, { error: '대여정책 수정에 실패했습니다.' })

      // 배송 옵션 (대여정책 탭에 통합 저장)
      const shipRoundTripStr = form.get('shipping_round_trip')
      if (shipRoundTripStr !== null) {
        const { error: shipError } = await admin.rpc('update_product_shipping_options', {
          p_product_id: productId,
          p_round_trip: shipRoundTripStr === 'true',
          p_delivery:   form.get('shipping_delivery') === 'true',
          p_return:     form.get('shipping_return') === 'true',
        })
        if (shipError) return fail(500, { error: '배송 옵션 저장에 실패했습니다.' })
      }
    }

    // 검색 인덱스 대상 필드(name/brand/category/product_caption/content_blocks/slug)를 변경한 경우 즉시 무효화
    if (['basic', 'slug', 'content', 'specs', 'components'].includes(sectionType ?? '')) {
      invalidateProductSearchCache()
    }
    return { success: true, sectionType }
  },

  deleteProduct: async ({ request, locals }) => {
    const denied = await requireMenuAccessAction(locals, 'products.list')
    if (denied) return denied
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })

    const form = await request.formData()
    const productId = form.get('product_id') as string | null
    if (!productId) return fail(400, { error: '상품 ID 누락' })

    const admin = createClient(getSupabaseUrl(), env.SUPABASE_SERVICE_ROLE_KEY ?? '')

    const { data: target } = await admin
      .from('products')
      .select('parent_product_id')
      .eq('id', productId)
      .single()

    const now = new Date().toISOString()
    const { error } = await admin
      .from('products')
      .update({ deleted_at: now })
      .eq('id', productId)

    if (error) return fail(500, { error: '삭제에 실패했습니다.' })

    const parentId = (target as { parent_product_id: string | null } | null)?.parent_product_id

    if (parentId) {
      // 자식(재고 단위) 삭제 — 부모의 남은 재고가 0이 되면 부모 노출 자동 OFF
      const { count } = await admin
        .from('products')
        .select('id', { count: 'exact', head: true })
        .eq('parent_product_id', parentId)
        .is('deleted_at', null)
      if ((count ?? 0) === 0) {
        await admin.from('products').update({ is_active: false }).eq('id', parentId)
      }
    } else {
      // BND-1: 부모 삭제 시 활성 자식(재고) 모두 소프트삭제 → 예약 배정 대상 제외
      await admin
        .from('products')
        .update({ deleted_at: now })
        .eq('parent_product_id', productId)
        .is('deleted_at', null)

      // 홈 큐레이션(추천상품·카테고리 상품·취향직격 테마그룹) 참조 자동정리 —
      // 부모(=고객 화면에 노출되는 유일한 단위) 삭제 시에만 대상. is_cms_user() 검사를
      // 통과해야 하므로 service_role(admin)이 아니라 세션 클라이언트(locals.supabase)로
      // 호출한다. fail-soft — 실패해도 상품 삭제 자체는 이미 완료된 상태라 롤백하지 않음.
      try {
        await removeProductFromHomeCuration(locals.supabase, productId)
      } catch (curationErr) {
        console.error('[deleteProduct] 홈 큐레이션 참조 정리 실패:', curationErr)
      }
    }

    invalidateProductSearchCache() // 상품 삭제 → 검색 인덱스 즉시 무효화
    return { success: true, action: 'deleteProduct' }
  },

  // INV-DEL-1: 인벤토리 아코디언 "N개 삭제" — 체크된 자식(재고) 일괄 소프트삭제.
  // deleteProduct의 자식 삭제 분기(부모 남은 재고 0이면 부모 노출 자동 OFF)와 동일 정책을
  // 여러 건에 적용한다.
  deleteSelectedInventory: async ({ request, locals }) => {
    const denied = await requireMenuAccessAction(locals, 'products.list')
    if (denied) return denied
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })

    const form = await request.formData()
    const idsRaw = (form.get('ids') as string | null) ?? ''
    const ids = idsRaw.split(',').map((s) => s.trim()).filter(Boolean)
    if (ids.length === 0) return fail(400, { error: '삭제할 항목이 없습니다.' })

    const admin = createClient(getSupabaseUrl(), env.SUPABASE_SERVICE_ROLE_KEY ?? '')

    const { data: targets } = await admin
      .from('products')
      .select('id, parent_product_id')
      .in('id', ids)
      .not('parent_product_id', 'is', null)
      .is('deleted_at', null)

    if (!targets || targets.length === 0) return fail(404, { error: '삭제할 항목을 찾을 수 없습니다.' })

    const now = new Date().toISOString()
    const { error } = await admin
      .from('products')
      .update({ deleted_at: now })
      .in('id', ids)

    if (error) return fail(500, { error: '삭제에 실패했습니다.' })

    // 부모의 남은 재고가 0이 되면 부모 노출 자동 OFF (단일 삭제와 동일 정책)
    const parentIds = [...new Set(
      targets.map((t) => (t as { parent_product_id: string | null }).parent_product_id).filter((id): id is string => !!id)
    )]
    for (const parentId of parentIds) {
      const { count } = await admin
        .from('products')
        .select('id', { count: 'exact', head: true })
        .eq('parent_product_id', parentId)
        .is('deleted_at', null)
      if ((count ?? 0) === 0) {
        await admin.from('products').update({ is_active: false }).eq('id', parentId)
      }
    }

    return { success: true, action: 'deleteSelectedInventory', count: targets.length }
  },

  cloneProduct: async ({ request, locals }) => {
    const denied = await requireMenuAccessAction(locals, 'products.list')
    if (denied) return denied
    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증 필요' })

    const form = await request.formData()
    const sourceProductId = form.get('source_product_id') as string | null
    const mode = (form.get('mode') as string | null) ?? 'new_product'
    // 새 상품 복제는 항상 1개(동일 부모 코드품번 상품 중복 금지 정책), 재고 추가는 최대 50개
    const count = mode === 'add_inventory'
      ? Math.min(50, Math.max(1, Math.floor(Number(form.get('count'))) || 1))
      : 1
    const partnerCode = form.get('partner_code') === 'true'
    const partnerComboRowId = (form.get('partner_combo_row_id') as string | null) ?? ''

    if (!sourceProductId) return fail(400, { error: '원본 상품 ID가 누락됐습니다.' })

    const admin = createClient(getSupabaseUrl(), env.SUPABASE_SERVICE_ROLE_KEY ?? '')

    const { data: sourceRow, error: sourceError } = await admin
      .from('products')
      .select('id, category, name, slug, brand, description, product_caption, image_urls, specifications, sale_price, sale_only, option_only, is_bundle_product, product_code, code_series, parent_product_id, content_blocks, keywords, card_keywords, components, allowed_period_ids, allowed_method_ids, allowed_pickup_ids, shipping_round_trip, shipping_delivery, shipping_return, price_display_mode')
      .eq('id', sourceProductId)
      .is('deleted_at', null)
      .single()

    if (sourceError || !sourceRow) return fail(404, { error: '원본 상품을 찾을 수 없습니다.' })

    // 자식 재고는 복제 원본이 될 수 없다(2026-11-16, Stephen 정책): 자식의 정보는 전부 부모에 귀속되고 자식 고유 정보는 상품이력뿐이다.
    // 화면은 자식 선택 시 복제 버튼을 숨기지만 직접 요청·오래된 화면으로 들어오는 경로도 서버에서 막는다.
    if ((sourceRow as { parent_product_id?: string | null }).parent_product_id) {
      return fail(400, { error: '재고(자식) 상품은 복제할 수 없어요. 대표 상품에서 복제해 주세요.' })
    }

    // 위 가드로 원본은 항상 부모 상품이다(자식 원본의 부모 값 해석 분기는 2026-11-16 제거).
    const source = sourceRow

    // ── add_inventory 모드: 동일 상품 재고 추가 ──────────────────
    if (mode === 'add_inventory') {
      // CODE-SERIES-5: product_code 체크 → code_series 체크로 변경
      // 부모에 채번 구조(code_series)가 없으면 자식 품번 채번 불가.
      // 단, code_series 정책 이전에 이미 product_code를 발급받은 레거시 부모는
      // generate_inventory_product_code의 즉석 역산 폴백(Migration 194)으로 계속 동작 가능하므로 허용.
      const codeSeries = (source as Record<string, unknown>).code_series
      const legacyProductCode = (source as Record<string, unknown>).product_code
      if (!codeSeries && !legacyProductCode) {
        return fail(400, { error: '부모 상품의 품번 체계가 설정되지 않았습니다. 먼저 상품을 다시 등록하거나 관리자에게 문의하세요.' })
      }

      // 원본은 항상 부모 상품이므로 루트 ID 는 원본 ID
      const rootProductId = sourceProductId

      // 재고 순번 상한 사전 차단: 남은 순번보다 많이 등록하려 하면 하나도 만들지 않고 막는다
      // (만든 뒤 상한에 걸리면 품번 없는 재고가 남는 결함 방지 + 번호 소모 방지)
      const rootSeries = codeSeries as Record<string, unknown> | null | undefined
      const maxSeq = rootSeries && rootSeries.max_sequence != null ? Number(rootSeries.max_sequence) : null
      if (rootSeries && maxSeq !== null) {
        const { data: seqRow } = rootSeries.parent_seq_digits
          ? await admin.from('product_child_sequences_by_parent').select('next_seq').eq('parent_product_id', rootProductId).maybeSingle()
          : await admin.from('product_code_sequences').select('next_seq')
              .eq('category_code', rootSeries.category_code as string)
              .eq('year_month', (rootSeries.year_month as string | null) ?? 'nodate')
              .maybeSingle()
        const nextSeq = Number((seqRow as { next_seq?: number } | null)?.next_seq ?? 1)
        const remaining = maxSeq - (nextSeq - 1)
        if (remaining < count) {
          return fail(400, {
            error: remaining <= 0
              ? `재고 순번 상한(${maxSeq})에 도달해 재고를 추가할 수 없습니다. 코드설정에서 순번 상한을 늘려주세요.`
              : `재고 순번 상한(${maxSeq})까지 ${remaining}개만 추가할 수 있어 ${count}개는 등록할 수 없습니다.`,
          })
        }
      }

      const { data: sourcePriceRulesInv } = await admin
        .from('price_rules')
        .select('duration_type, price, deposit_amount, late_fee_per_hour, damage_fee_percentage')
        .eq('product_id', sourceProductId)
        .eq('is_active', true)
        .is('deleted_at', null)

      const createdIds: string[] = []
      const invWarnings: string[] = []
      for (let i = 1; i <= count; i++) {
        // RTN-3: new_product 모드와 동일하게 slug 중복 확인 루프 적용
        let slug = `${source.slug}-inv`
        let invSuffix = 1
        while (true) {
          const { data: slugCheck } = await admin
            .from('products').select('id').eq('slug', slug).is('deleted_at', null).maybeSingle()
          if (!slugCheck) break
          slug = `${source.slug}-inv-${invSuffix++}`
        }
        const newId = crypto.randomUUID()

        const { data: newProduct, error: insertError } = await admin
          .from('products')
          .insert({
            id: newId,
            qr_payload: `https://crazyshot.kr/qr/product/${newId}`,
            // 재고(자식)는 부모 정보를 복사해 저장하지 않고 참조한다(products.md §2-16, 자식 재고 부모 참조 전환 Phase 5).
            // NOT NULL인 name·category만 부모 값을 넣는다(폴백 겸용) — 브랜드·설명·이미지·사양·콘텐츠·판매전용·판매가 등은 복사 금지.
            category: source.category,
            name: source.name,
            slug,
            is_active: true, // products.md §3: 신규 자식 기본값 true (즉시 대여 가능)
            parent_product_id: rootProductId,
          })
          .select('id')
          .single()

        if (insertError || !newProduct) {
          return fail(500, { error: `${i}번째 재고 추가에 실패했습니다.` })
        }

        let { error: codeErr } = await admin.rpc('generate_inventory_product_code', {
          p_product_id: newProduct.id,
          p_parent_product_id: rootProductId,
        })
        if (codeErr) {
          // 순번 상한(max_sequence_exceeded): 재시도 없이 즉시 실패 반환 — 이 부모의 자식을 더 생성할 수 없음
          if (codeErr.message?.includes('max_sequence_exceeded')) {
            // 품번 없는 대여가능 재고가 남지 않도록 방금 만든 재고를 소프트삭제하고 차단
            await admin.from('products').update({ is_active: false, deleted_at: new Date().toISOString() }).eq('id', newProduct.id)
            return fail(400, { error: `재고 순번 상한에 도달해 재고를 추가할 수 없습니다. 코드설정에서 해당 조합코드의 순번2(자식) 상한을 늘려주세요.` })
          }
          // products.md §2-3: 모든 재고는 생성과 동시에 품번(QR 콘텐츠)을 반드시 가져야 함 —
          // 일시적 오류(락 경합 등) 대비 1회 재시도 후에도 실패하면 경고로 알림
          ;({ error: codeErr } = await admin.rpc('generate_inventory_product_code', {
            p_product_id: newProduct.id,
            p_parent_product_id: rootProductId,
          }))
        }
        if (codeErr) {
          if (codeErr.message?.includes('max_sequence_exceeded')) {
            await admin.from('products').update({ is_active: false, deleted_at: new Date().toISOString() }).eq('id', newProduct.id)
            return fail(400, { error: `재고 순번 상한에 도달해 재고를 추가할 수 없습니다. 코드설정에서 해당 조합코드의 순번2(자식) 상한을 늘려주세요.` })
          }
          invWarnings.push(`${i}번째 재고 품번 발행 실패 (수동 확인 필요)`)
        }

        if (sourcePriceRulesInv && sourcePriceRulesInv.length > 0) {
          const { error: priceErr } = await admin.from('price_rules').insert(
            sourcePriceRulesInv.map((rule) => ({
              product_id: newProduct.id,
              duration_type: rule.duration_type,
              price: rule.price,
              deposit_amount: rule.deposit_amount,
              late_fee_per_hour: rule.late_fee_per_hour,
              damage_fee_percentage: rule.damage_fee_percentage,
            }))
          )
          if (priceErr) invWarnings.push(`${i}번째 재고 가격정책 복사 실패 (수동 확인 필요)`)
        }

        // 옵션 링크(product_option_links)는 재고(자식)에 복사하지 않는다 — 재고는 부모에 귀속된 개체로서 부모의
        // 링크를 그대로 따른다(2026-10-01, Stephen 확정). 정본은 부모 상품의 링크뿐이며(products.md §4-0·§4-1),
        // 상품상세·장바구니·금액 계산(compute_reservation_line_amount)·set_reservation_options는 전부 부모 링크를 읽는다.
        // 과거에는 여기서 부모 링크를 재고에 복사했고, 이후 부모 설정을 고쳐도 복사본이 따라가지 않아 장바구니
        // 배송 방식이 사라지는 사고가 났다(SONY UWP-D21). 새 상품으로 복제(new_product)할 때만 새 부모에 복사한다.

        createdIds.push(newProduct.id)
      }
      return {
        success: true,
        cloned: createdIds.length,
        createdIds,
        mode: 'add_inventory',
        partnerCode: false,
        warnings: invWarnings.length > 0 ? invWarnings : undefined,
      }
    }

    // ── new_product 모드: 기존 복제 로직 ─────────────────────────
    // 선택된 조합코드(combo_row_id) 기반 파트너 품번 해석
    // 버그 수정(2026-08-12): 기존에는 depth=1 subCode 단 하나만 p_code_id로 전달 →
    //   콤보에 코드가 2개 이상이어도 1개만 채번에 반영. new/+page.server.ts와 동일 패턴으로 수정.
    let partnerCodeId: string | null = null            // p_code_id (대분류 루트 코드 — code_rule 조회용)
    let partnerComboCategoryCode: string | null = null // p_category_code_override (TIER_ORDER 합산 분류코드)
    let partnerDateOption: string | null = null
    let partnerMaxSequence: number | null = null
    let partnerParentMaxSequence: number | null = null

    // 새 상품 복제는 "새로운 부모상품 등록"이므로 원본과 동일한 코드품번 구조를 그대로 물려받는
    // 복제(=동일 부모코드품번 상품의 중복 존재)를 허용하지 않는다 — 어느 모드든 코드조합 선택 필수.
    if (!partnerComboRowId) {
      return fail(400, { error: '새 상품 복제는 코드조합을 선택해야 등록할 수 있습니다. 코드조합을 선택해주세요.' })
    }

    {
      // 1. 선택 combo_row의 taxonomy_code_id + 공통 속성 수집
      const { data: comboItems } = await admin
        .from('code_mapping_items')
        .select('group_id, taxonomy_code_id, date_option, max_sequence, parent_max_sequence')
        .eq('combo_row_id', partnerComboRowId)

      // "자동 생성" 모드는 원본 상품의 카테고리에 속한 조합코드만 허용(협력사 모드는 기존대로 무검증)
      if (!partnerCode) {
        const comboGroupId = (comboItems?.[0] as { group_id?: string } | undefined)?.group_id
        const { data: comboGroup } = comboGroupId
          ? await admin.from('code_mapping_groups').select('default_category').eq('id', comboGroupId).maybeSingle()
          : { data: null }
        if (!comboGroup || comboGroup.default_category !== source.category) {
          return fail(400, { error: '선택한 조합코드가 이 상품의 카테고리에 속하지 않습니다.' })
        }
      }

      const tcIds = (comboItems ?? []).map((i: { taxonomy_code_id: string }) => i.taxonomy_code_id).filter(Boolean)

      if (tcIds.length > 0) {
        // 콤보 행 공통 속성 추출 (모든 아이템이 동일한 값을 가짐)
        partnerDateOption = (comboItems![0] as { date_option: string }).date_option
        partnerMaxSequence = (comboItems![0] as { max_sequence: number | null }).max_sequence ?? null
        partnerParentMaxSequence = (comboItems![0] as { parent_max_sequence: number | null }).parent_max_sequence ?? null

        // 버그 수정(2026-08-17): BND-PARTNERCODE-1(2026-08-XX 도입)이 "선택한 코드가
        // source.category의 depth=1 자식이어야 한다"는 검증을 걸고 있었으나, 협력사 전용코드
        // (is_partner_type=true 그룹)는 애초에 product_category=null·depth=0·parent_id=null인
        // 완전 독립 코드 체계로 설계돼 있다(원본 상품 카테고리와 무관하게 별도 계열로 편입시키는
        // 게 이 기능의 목적) — DB 확인 결과 활성 product_category_codes 전체(25건)가 전부
        // product_category=null이라 이 검증은 구조적으로 100% 항상 실패했다(어떤 협력사코드를
        // 골라도 "카테고리가 맞지 않습니다" fail(400)). new/+page.server.ts의 콤보 처리(카테고리
        // 일치성 검증 없음, 이미 GATE E 통과)와 동일하게 선택된 콤보의 코드를 그대로 신뢰해
        // 합산한다 — "카테고리 불일치" 개념 자체가 이 기능에 적용되지 않는다.
        // 전체 코드 조회 (depth 무관 — TIER_ORDER 합산 분류코드 빌드용, 활성/미삭제 필터 유지)
        const { data: allCodes } = await admin
          .from('product_category_codes')
          .select('id, code, code_tier, depth')
          .in('id', tcIds)
          .eq('is_active', true)
          .is('deleted_at', null)

        if (allCodes && allCodes.length > 0) {
          partnerComboCategoryCode = buildComboCategoryCode(
            allCodes as Array<{ id: string; code: string; code_tier?: string | null; depth?: number }>
          )
          const rootCode = getRootCode(
            allCodes as Array<{ id: string; code: string; code_tier?: string | null; depth?: number }>
          )
          partnerCodeId = rootCode?.id ?? null
        }

        // 콤보에 포함된 코드가 전부 비활성/삭제돼 유효한 코드가 하나도 없을 때만 차단
        if (!partnerCodeId || !partnerComboCategoryCode) {
          return fail(400, { error: '선택한 조합코드에 유효한 분류코드가 없습니다. 코드설정에서 확인해주세요.' })
        }
      }
    }

    // 존재하지 않는 조합코드(combo_row_id)면 위 블록이 통째로 건너뛰어지므로 여기서 최종 차단
    if (!partnerCodeId || !partnerComboCategoryCode) {
      return fail(400, { error: '선택한 조합코드를 찾을 수 없습니다. 코드설정에서 확인해주세요.' })
    }

    // 새 부모상품의 기준 코드품번이 기존 부모와 동일해지는 등록 차단(2026-09-24 정책):
    // 순번1(부모 순번)이 없는 1단 조합은 같은 조합·같은 연월이면 부모 코드품번이 항상 동일해지므로
    // 이미 그 코드의 부모가 있으면 등록 불가(새 상품 복제는 항상 1개씩 등록).
    // 순번1이 있는 2단 조합은 부모마다 순번1이 원자적으로 +1되어 항상 서로 다르다.
    if (partnerParentMaxSequence === null) {
      const newYearMonth = currentYearMonthKey(partnerDateOption ?? 'ym')
      const { data: sameCodeParents } = await admin
        .from('products')
        .select('id, code_series')
        .is('parent_product_id', null)
        .is('deleted_at', null)
        .contains('code_series', { category_code: partnerComboCategoryCode, year_month: newYearMonth })
      const hasSameParentCode = (sameCodeParents ?? []).some((row) => {
        const cs = row.code_series as Record<string, unknown> | null
        return cs && !cs.parent_seq_digits
      })
      if (hasSameParentCode) {
        return fail(400, { error: '선택한 코드조합은 이미 동일한 부모 코드품번을 가진 상품이 있어 등록할 수 없습니다. 순번1이 있는 코드조합이나 다른 코드조합을 선택해주세요.' })
      }
    }

    const { data: sourcePriceRules } = await admin
      .from('price_rules')
      .select('duration_type, price, deposit_amount, late_fee_per_hour, damage_fee_percentage')
      .eq('product_id', sourceProductId)
      .eq('is_active', true)
      .is('deleted_at', null)

    // 옵션상품 연결(옵션상품 탭)도 그대로 복제 — get 결과 행(option_product_id 등)을 upsert 입력으로 그대로 사용
    // 옵션·결합상품 링크는 부모에만 있다 — 원본이 자식 재고면 그 부모의 링크를 복제한다(is_bundle_product를 부모 값으로 복제하는 것과 일치)
    const sourceLinkOwnerId = sourceProductId
    const { data: sourceOptionLinks } = await admin.rpc('get_product_option_links', { p_product_id: sourceLinkOwnerId })
    const createdIds: string[] = []
    const cloneWarnings: string[] = []

    // 결합상품 연결(결합상품 탭)도 그대로 복제
    const { data: sourceBundleLinks, error: bundleFetchErr } = await admin.rpc('get_product_bundle_links', { p_product_id: sourceLinkOwnerId })
    if (bundleFetchErr) cloneWarnings.push('결합상품 목록을 불러오지 못해 복사하지 못했습니다 (결합상품 탭에서 다시 저장해주세요)')
    // BND-BATCH-2: 순번 상한 도달 시 이미 생성된 상품(품번 미발급)은 그대로 인정하고,
    // 남은 개수는 더 시도해봤자 동일 사유로 실패하므로 즉시 중단(§2-10③ 배치 부분실패 정책과 동일 원리)
    let sequenceCapReached = false

    for (let i = 1; i <= count; i++) {
      let slug = `${source.slug}-copy`
      let suffix = 1
      while (true) {
        const { data: existing } = await admin
          .from('products').select('id').eq('slug', slug).is('deleted_at', null).maybeSingle()
        if (!existing) break
        slug = `${source.slug}-copy-${suffix++}`
      }

      const cloneId = crypto.randomUUID()
      const { data: newProduct, error: insertError } = await admin
        .from('products')
        .insert({
          id: cloneId,
          qr_payload: `https://crazyshot.kr/qr/product/${cloneId}`,
          category: source.category,
          name: source.name,
          slug,
          brand: source.brand,
          description: source.description,
          product_caption: source.product_caption,
          image_urls: [], // 이미지는 아래에서 Storage 파일을 새로 복사한 뒤 채운다(원본과 파일 공유 금지)
          specifications: source.specifications,
          content_blocks: (source as Record<string, unknown>).content_blocks ?? [],
          keywords: (source as Record<string, unknown>).keywords ?? [],
          card_keywords: (source as Record<string, unknown>).card_keywords ?? [],
          components: (source as Record<string, unknown>).components ?? null,
          allowed_period_ids: (source as Record<string, unknown>).allowed_period_ids ?? [],
          allowed_method_ids: (source as Record<string, unknown>).allowed_method_ids ?? null,
          allowed_pickup_ids: (source as Record<string, unknown>).allowed_pickup_ids ?? null,
          shipping_round_trip: (source as Record<string, unknown>).shipping_round_trip ?? true,
          shipping_delivery: (source as Record<string, unknown>).shipping_delivery ?? true,
          shipping_return: (source as Record<string, unknown>).shipping_return ?? true,
          is_active: false, // 신규 부모 복제 상품은 미노출 상태로 시작 (의도된 동작)
          sale_price: source.sale_price,
          sale_only: source.sale_only,
          price_display_mode: (source as Record<string, unknown>).price_display_mode ?? null,
          option_only: (source as Record<string, unknown>).option_only ?? false,
          // 2026-09-29 정책: 결합상품 분류는 등록 시점에만 결정·고정 — 복제도 "등록"의
          // 일종이므로 원본의 분류를 그대로 물려받는다(아래에서 결합상품 링크도 함께
          // 복사되므로, 분류만 빠지면 탭이 숨겨진 채 링크만 있는 불일치 상태가 됨).
          is_bundle_product: (source as Record<string, unknown>).is_bundle_product ?? false,
        })
        .select('id')
        .single()

      if (insertError || !newProduct) {
        return fail(500, { error: `${i}번째 복제 등록에 실패했습니다.` })
      }

      {
        // 버그 수정(2026-08-12): 3-param → 7-param (p_category_code_override = TIER_ORDER 합산 분류코드)
        // new/+page.server.ts(GATE E 통과)와 동일 호출 패턴
        const { error: codeErr } = await admin.rpc('generate_product_code', {
          p_product_id:              newProduct.id,
          p_category:               source.category,
          p_code_id:                partnerCodeId,
          p_date_option:            partnerDateOption ?? 'ym',
          p_max_sequence:           partnerMaxSequence,
          p_parent_max_sequence:    partnerParentMaxSequence,
          p_category_code_override: partnerComboCategoryCode,
        })
        if (codeErr) {
          // BND-BATCH-2: 순번 상한 도달은 하드 실패로 응답하지 않음 — 이미 INSERT된 이 상품(i번째)은
          // 품번만 미발급된 채로 그대로 인정(§2-10① regWarn='code'와 동일 원리)하고, 남은 개수는
          // 계속 시도해도 같은 사유로 실패하므로 이번 반복 끝에서 루프를 중단한다.
          if (codeErr.message?.includes('parent_max_sequence_exceeded')) {
            cloneWarnings.push(`${i}번째 복제 상품은 생성됐으나 순번1(부모) 상한 도달로 품번이 발급되지 않았습니다 — 코드설정에서 순번1 상한을 늘린 후 상품 상세에서 품번을 재시도해주세요.`)
            sequenceCapReached = true
          } else if (codeErr.message?.includes('max_sequence_exceeded')) {
            cloneWarnings.push(`${i}번째 복제 상품은 생성됐으나 순번2(자식) 상한 도달로 품번이 발급되지 않았습니다 — 코드설정에서 순번2(max_sequence) 상한을 늘린 후 상품 상세에서 품번을 재시도해주세요.`)
            sequenceCapReached = true
          } else {
            cloneWarnings.push(`${i}번째 복제 품번 발행 실패 (수동 확인 필요)`)
          }
        }
      }

      if (sourcePriceRules && sourcePriceRules.length > 0) {
        const { error: priceErr } = await admin.from('price_rules').insert(
          sourcePriceRules.map((rule) => ({
            product_id: newProduct.id,
            duration_type: rule.duration_type,
            price: rule.price,
            deposit_amount: rule.deposit_amount,
            late_fee_per_hour: rule.late_fee_per_hour,
            damage_fee_percentage: rule.damage_fee_percentage,
          }))
        )
        if (priceErr) cloneWarnings.push(`${i}번째 복제 가격정책 복사 실패 (수동 확인 필요)`)
      }

      const sourceImages = ((source as Record<string, unknown>).image_urls as string[] | null) ?? []
      if (sourceImages.length > 0) {
        const { urls: copiedUrls, failed: imgFailed } = await copyProductImages(admin, sourceImages, newProduct.id)
        if (copiedUrls.length > 0) {
          const { error: imgErr } = await admin.from('products').update({ image_urls: copiedUrls }).eq('id', newProduct.id)
          if (imgErr) cloneWarnings.push('복제 상품 이미지 저장 실패 (이미지 탭에서 다시 등록해주세요)')
        }
        if (imgFailed > 0) cloneWarnings.push(`이미지 ${imgFailed}개 복사 실패 (이미지 탭에서 다시 등록해주세요)`)
      }

      if (Array.isArray(sourceOptionLinks) && sourceOptionLinks.length > 0) {
        const { error: optErr } = await admin.rpc('upsert_product_option_links', {
          p_product_id: newProduct.id,
          p_option_links: sourceOptionLinks,
        })
        if (optErr) cloneWarnings.push('옵션상품 연결 복사 실패 (옵션상품 탭에서 다시 저장해주세요)')
      }

      if (Array.isArray(sourceBundleLinks) && sourceBundleLinks.length > 0) {
        const { error: bundleErr } = await admin.rpc('upsert_product_bundle_links', {
          p_product_id:   newProduct.id,
          p_bundle_links: sourceBundleLinks,
        })
        if (bundleErr) cloneWarnings.push('결합상품 연결 복사 실패 (결합상품 탭에서 다시 저장해주세요)')
      }

      createdIds.push(newProduct.id)

      // BND-BATCH-2: 순번 상한 도달 시 이번(i번째) 항목까지는 정상 처리했으니, 남은 개수는
      // 계속 시도해도 동일 사유로 실패하므로 여기서 중단하고 몇 개가 시도되지 못했는지 알린다.
      if (sequenceCapReached) {
        if (i < count) {
          cloneWarnings.push(`나머지 ${count - i}개는 순번 상한으로 인해 생성되지 않았습니다.`)
        }
        break
      }
    }

    metadataCache = null // 새 부모가 생겼으니 복제 모달의 동일 중복 판정 캐시를 즉시 무효화
    return {
      success: true,
      cloned: createdIds.length,
      createdIds,
      partnerCode,
      warnings: cloneWarnings.length > 0 ? cloneWarnings : undefined,
    }
  },

}
// RTN-8: updateShippingOptions 액션 제거 — updateSection(rental 섹션)과 중복, 호출부 0건 확인 후 삭제
// 배송 옵션 저장은 updateSection sectionType='rental' 내 shipping 파라미터로 처리됨
