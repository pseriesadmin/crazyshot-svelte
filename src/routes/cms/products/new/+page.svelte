<script lang="ts">
  import MediaViewer from '$lib/components/common/MediaViewer.svelte'
  import { enhance } from '$app/forms'
  import { supabase } from '$lib/services/supabase'
  import { csToast } from '$lib/utils/toast'
  import CmsSimilarNameInput from '$lib/components/cms/CmsSimilarNameInput.svelte'
  import CmsDragList from '$lib/components/cms/CmsDragList.svelte'
  import BundleComponentToggle from '$lib/components/products/BundleComponentToggle.svelte'
  import { fetchBundleComponents, fetchEmptyBundleIds } from '$lib/utils/bundleComponentsClient'
  import type { BundleComponentView } from '$lib/types/bundleComponent'
  import { applyOptionFlag } from '$lib/utils/optionLinkFlags'
  import { PRICE_DISPLAY_MODE_OPTIONS, priceDisplayModeError, type PriceDisplayMode } from '$lib/utils/priceDisplayMode'
  import SuggestPicker from '$lib/components/common/SuggestPicker.svelte'
  import RichContentEditor from '$lib/components/editor/RichContentEditor.svelte'
  import type { ContentBlock } from '$lib/types/content-editor'
  import type { SimilarNameItem } from '$lib/types/cms-similar-name'
  import type { SuggestPickerOption } from '$lib/types/suggest-picker'
  import { productSearchOrFilter } from '$lib/utils/similarNameSuggest'
  import { fetchSuggestedProductIds, orderByIds } from '$lib/utils/cmsPickerSearch'
  import { resizeProductImage } from '$lib/utils/imageResize'
  import { datePart } from '../../codes/_shared'
  import type { CodeFormat } from '../../codes/+page.server'
  import type { PageData, ActionData } from './$types'
  import type { MappingGroupSimple, MappingItemSimple, TaxonomyCodeSimple, RentalPeriodSimple, RentalMethodSimple, PickupPointSimple, CategoryOptionSimple } from './+page.server'
  import { sortByTier } from '$lib/utils/comboCategoryCode'
  import { serializeKeyValueList } from '$lib/utils/keyValueList'
  import ProductManualsEditor from '$lib/components/cms/ProductManualsEditor.svelte'
  import type { ProductManualFile } from '$lib/utils/productManuals'

  interface Props { data: PageData; form: ActionData }
  let { data, form }: Props = $props()

  type FormResult = { error?: string } | null

  // ⛔ 2026-09-03 버그 수정: $lib/utils/productCategoryTaxonomy.ts의 정적 9종 배열을 더 이상
  // 쓰지 않는다 — 실제 등록 상품·code_mapping_groups 라벨과 어긋나 있었음(ReservationProductFinderModal.svelte
  // 카테고리 필터 버그와 동일 원인, TASK.md 참고). 이 <select>는 "그룹 미등록 시" 폴백 경로에서만
  // 노출되므로(아래 706행 부근) load()가 실제 등록 상품 기준으로 미리 계산해준 값을 그대로 쓴다.
  let CATEGORIES = $derived(data.categoryFallbackOptions as CategoryOptionSimple[])

  // generate_product_code RPC(supabase/migrations/…_248_product_code_format_separation.sql)와
  // 동일한 폴백 원칙 — product_category_codes(이미 load()가 taxonomyCodes로 로드해둠)에서
  // depth=0 매칭 코드를 우선 쓰고, 없으면 UPPER(LEFT(category,3))로 계산(Migration 240과 동일
  // 원칙 — 정적 CATEGORY_CODES 맵을 대신 하드코딩하지 않음). 이 값은 어디까지나 미리보기용이며
  // 실제 품번은 제출 시 서버의 generate_product_code RPC가 최종 결정한다.
  function categoryCodePrefix(cat: string): string {
    if (!cat) return ''
    const matched = (data.taxonomyCodes as TaxonomyCodeSimple[])
      .find((t) => t.product_category === cat && t.depth === 0)
    return matched?.code ?? cat.slice(0, 3).toUpperCase()
  }

  // ─── 옵션상품 ───────────────────────────────────────────────
  interface OptionSearchResult {
    id: string
    name: string
    price_24h: number
    stock_quantity: number
    image_url: string | null
  }
  interface SelectedOption {
    option_product_id: string
    name: string
    price_24h: number
    stock_quantity: number
    image_url: string | null
    is_required: boolean
    min_select_required: boolean
    delivery_rental_disabled: boolean
    is_free: boolean
    qty_follows_main: boolean
    limit_to_main_qty: boolean
    single_select: boolean
  }

  let optionKeyword = $state('')
  let showOptionModal = $state(false)
  let optionResults = $state<OptionSearchResult[]>([])
  let optionSearching = $state(false)
  let selectedOptions = $state<SelectedOption[]>([])
  // 옵션으로 담은 결합상품의 구성품(표시 전용)
  let optionComponents = $state<Record<string, BundleComponentView[]>>({})
  // 결합상품인데 구성상품이 0개인 옵션 — 펼침에 안내를 보여준다
  let emptyBundleIds = $state<string[]>([])
  let optionIdKey = $derived(selectedOptions.map((o) => o.option_product_id).join(','))
  $effect(() => {
    const ids = optionIdKey ? optionIdKey.split(',') : []
    let stale = false
    void fetchEmptyBundleIds(ids).then((found) => {
      if (!stale) emptyBundleIds = found
    })
    return () => { stale = true }
  })
  let bulkRequired = $state(false)
  let bulkMinSelectRequired = $state(false)
  let bulkDeliveryDisabled = $state(false)
  let bulkFree = $state(false)
  let bulkQtyFollowsMain = $state(false)
  let bulkLimitToMainQty = $state(false)
  let bulkSingleSelect = $state(false)

  interface ProductSearchRow {
    id: string
    name: string
    stock_quantity: number
    image_urls: string[]
    price_rules: { price: number; duration_type: string }[]
  }

  async function searchOptionProducts() {
    const kw = optionKeyword.trim()
    if (!kw) return
    optionSearching = true
    showOptionModal = true
    // 자동완성과 같은 검색(동의어·품번·키워드·검색엔진). API 실패 시에만 글자 일치 검색
    const ids = await fetchSuggestedProductIds(kw)
    const base = supabase
      .from('products')
      .select<string, ProductSearchRow>('id, name, stock_quantity, image_urls, price_rules(price, duration_type)')
      .eq('is_active', true)
      .is('deleted_at', null)
      .is('parent_product_id', null)
    const { data: found, error: err } = await (ids ? base.in('id', ids) : base.or(productSearchOrFilter(kw))).limit(20)
    const data = found && ids ? orderByIds(found, ids) : found
    optionSearching = false
    if (err) { csToast.error('상품 검색 중 오류가 발생했습니다.'); return }
    optionResults = (data ?? []).map((p) => ({
      id: p.id,
      name: p.name,
      stock_quantity: p.stock_quantity ?? 0,
      image_url: p.image_urls[0] ?? null,
      price_24h: p.price_rules.find((r) => r.duration_type === '24h')?.price ?? 0,
    }))
  }

  function onOptionSuggestSelect() {
    void searchOptionProducts()
  }

  function addOptionProduct(item: OptionSearchResult) {
    if (selectedOptions.some((o) => o.option_product_id === item.id)) {
      csToast.info('이미 추가된 상품입니다.')
      return
    }
    selectedOptions = [
      ...selectedOptions,
      {
        option_product_id: item.id,
        name: item.name,
        price_24h: item.price_24h,
        stock_quantity: item.stock_quantity,
        image_url: item.image_url,
        is_required: false,
        min_select_required: false,
        delivery_rental_disabled: false,
        is_free: false,
        qty_follows_main: false,
        limit_to_main_qty: false,
        single_select: false,
      },
    ]
    showOptionModal = false
    optionKeyword = ''
    optionResults = []
    void fetchBundleComponents(item.id).then((parts) => {
      optionComponents = { ...optionComponents, [item.id]: parts }
    })
  }

  function removeOption(id: string) {
    selectedOptions = selectedOptions.filter((o) => o.option_product_id !== id)
  }

  function applyBulk() {
    selectedOptions = selectedOptions.map((o) => ({
      ...o,
      is_required: bulkRequired,
      min_select_required: bulkMinSelectRequired,
      delivery_rental_disabled: bulkDeliveryDisabled,
      is_free: bulkFree,
      qty_follows_main: bulkQtyFollowsMain,
      limit_to_main_qty: bulkLimitToMainQty,
      single_select: bulkSingleSelect,
    }))
  }

  function serializeOptionLinks(): string {
    return JSON.stringify(
      selectedOptions.map((o, i) => ({
        option_product_id: o.option_product_id,
        is_required: o.is_required,
        min_select_required: o.min_select_required,
        delivery_rental_disabled: o.delivery_rental_disabled,
        is_free: o.is_free,
        qty_follows_main: o.qty_follows_main,
        limit_to_main_qty: o.limit_to_main_qty,
        single_select: o.single_select,
        display_order: i,
      }))
    )
  }

  // ── 결합상품 (Phase 1 — Migration #544) ──────────────────────
  interface NewBundleLink {
    bundle_product_id: string
    name: string
    image_url: string | null
  }
  let selectedBundles = $state<NewBundleLink[]>([])
  // 2026-09-29 Stephen 지시 — "결합상품" 콤보토글: 단품이 아닌 패키지형(다중 상품 구성)
  // 상품임을 분류선택 단계에서 미리 표시. 기본값 false(미선택) — ③-B 섹션은 이 토글이
  // true일 때만 노출된다(아래 템플릿).
  // 2026-09-29 후속(Stephen 정책 확정): 이 값은 `products.is_bundle_product` 컬럼에
  // 등록 시점에 영구 저장된다(hidden input, 아래) — "결합상품 여부"는 이제 등록 시점에
  // 한 번 확정되며, 이후 기존 단일상품에 결합상품을 추가해 결합상품으로 전환하는 것은
  // 금지 정책(ProductDetailPanel의 '결합상품' 탭은 이 컬럼이 true인 상품에만 노출).
  let isBundlePackage = $state(false)
  let bundleKeyword = $state('')
  let showBundleModal = $state(false)
  let bundleResults = $state<OptionSearchResult[]>([])
  let bundleSearching = $state(false)

  async function searchBundleProducts() {
    const kw = bundleKeyword.trim()
    if (!kw) return
    bundleSearching = true
    showBundleModal = true
    // 자동완성과 같은 검색(동의어·품번·키워드·검색엔진). API 실패 시에만 글자 일치 검색
    const ids = await fetchSuggestedProductIds(kw)
    const base = supabase
      .from('products')
      .select<string, ProductSearchRow>('id, name, stock_quantity, image_urls, price_rules(price, duration_type)')
      .eq('is_active', true)
      .is('deleted_at', null)
      .is('parent_product_id', null)
    const { data: found, error: err } = await (ids ? base.in('id', ids) : base.or(productSearchOrFilter(kw))).limit(20)
    const rows = found && ids ? orderByIds(found, ids) : found
    bundleSearching = false
    if (err) { csToast.error('상품 검색 중 오류가 발생했습니다.'); return }
    bundleResults = (rows ?? []).map((p) => ({
      id: p.id,
      name: p.name,
      stock_quantity: p.stock_quantity ?? 0,
      image_url: p.image_urls[0] ?? null,
      price_24h: p.price_rules.find((r) => r.duration_type === '24h')?.price ?? 0,
    }))
  }

  function onBundleSuggestSelect() {
    void searchBundleProducts()
  }

  function addBundleProduct(item: OptionSearchResult) {
    // 자기 자신 제외
    // (신규 등록 시점에는 product.id가 없으므로 selectedBundles 중복만 체크)
    if (selectedBundles.some((b) => b.bundle_product_id === item.id)) {
      csToast.warning('이미 추가된 상품입니다.')
      return
    }
    // 옵션상품으로 이미 선택된 상품 제외
    if (selectedOptions.some((o) => o.option_product_id === item.id)) {
      csToast.warning('이미 옵션상품으로 추가된 상품입니다.')
      return
    }
    selectedBundles = [
      ...selectedBundles,
      {
        bundle_product_id: item.id,
        name: item.name,
        image_url: item.image_url,
      },
    ]
    showBundleModal = false
    bundleKeyword = ''
    bundleResults = []
  }

  function removeBundle(id: string) {
    selectedBundles = selectedBundles.filter((b) => b.bundle_product_id !== id)
  }

  function serializeBundleLinks(): string {
    // 결합상품 토글이 OFF면 담아둔 목록이 있어도 저장 대상에서 제외(등록 시점 분류 고정 정책 — #575)
    if (!isBundlePackage) return '[]'
    return JSON.stringify(
      selectedBundles.map((b, i) => ({
        bundle_product_id: b.bundle_product_id,
        display_order: i,
      }))
    )
  }
  // ────────────────────────────────────────────────────────────

  // ── 조합그룹 / 콤보 선택 ─────────────────────────────────────────────────
  interface ComboRow {
    combo_row_id: string
    combo_name: string | null
    date_option: 'none' | 'ym' | 'ymd'
    max_sequence: number | null        // 순번2(자식) 상한 — NULL = 무제한
    parent_max_sequence: number | null // 순번1(부모) 상한 — NULL = 2단 미사용
    codes: TaxonomyCodeSimple[]
  }

  let selectedGroupId    = $state<string | null>(null)
  let selectedComboRowId = $state<string | null>(null)
  let comboNameByRowId   = $state<Record<string, string | null>>({})
  // SuggestPicker가 넘기는 previousId는 검색창 재입력 중 조용히 null이 될 수 있어(핸들러 내부
  // 직접 대입, onselect 미경유) 신뢰할 수 없다 — 이 화면이 직접 확정된 그룹만 추적해 비교한다.
  let lastConfirmedGroupId = $state<string | null>(null)

  const DEFAULT_CODE_FORMAT: CodeFormat = {
    prefix: 'CS',
    date_format: 'YYMM',
    seq_digits: 3,
    reset_monthly: true,
    suffix: '',
  }
  let codeFormat = $state<CodeFormat>(DEFAULT_CODE_FORMAT)
  let codeRuleById = $state<Record<string, Record<string, unknown> | null>>({})

  $effect(() => {
    const codeIds = [...new Set((data.mappingItems as MappingItemSimple[]).map((i) => i.taxonomy_code_id))]
    void (async () => {
      try {
        type CodeRuleRow = { id: string; code_rule: Record<string, unknown> | null }
        type SettingRow = { value: unknown } | null
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const fmtPromise = (supabase as any).from('cms_settings').select('value').eq('key', 'product_code_format').maybeSingle() as Promise<{ data: SettingRow; error: unknown }>
        const codesPromise: Promise<{ data: CodeRuleRow[] | null; error: unknown }> = codeIds.length > 0
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          ? (supabase as any).from('product_category_codes').select('id, code_rule').in('id', codeIds)
          : Promise.resolve({ data: [] as CodeRuleRow[], error: null })
        const [{ data: fmtRow }, codesRes] = await Promise.all([fmtPromise, codesPromise])
        if (fmtRow?.value && typeof fmtRow.value === 'object') {
          codeFormat = { ...DEFAULT_CODE_FORMAT, ...(fmtRow.value as CodeFormat) }
        }
        const map: Record<string, Record<string, unknown> | null> = {}
        for (const row of codesRes.data ?? []) {
          map[row.id] = row.code_rule
        }
        codeRuleById = map
      } catch {
        /* 기본 포맷 유지 */
      }
    })()
  })

  $effect(() => {
    const items = data.mappingItems as MappingItemSimple[]
    const rowIds = [...new Set(items.map((i) => i.combo_row_id))]
    if (rowIds.length === 0) {
      comboNameByRowId = {}
      return
    }
    void (async () => {
      try {
        type ComboNameRow = { combo_row_id: string; combo_name: string | null }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { data: rows } = await (supabase as any)
          .from('code_mapping_items')
          .select('combo_row_id, combo_name')
          .in('combo_row_id', rowIds) as { data: ComboNameRow[] | null }
        const map: Record<string, string | null> = {}
        for (const row of rows ?? []) {
          if (!(row.combo_row_id in map)) {
            map[row.combo_row_id] = row.combo_name
          }
        }
        comboNameByRowId = map
      } catch {
        comboNameByRowId = {}
      }
    })()
  })

  function comboCatCodeStr(codes: TaxonomyCodeSimple[]): string {
    return codes
      .map((c) => c.code)
      .filter(Boolean)
      .join('')
      .toUpperCase()
  }

  function comboPreviewFmt(combo: ComboRow): CodeFormat {
    // combo.codes는 sortByTier()로 이미 대→중→소 정렬됨 — 첫 번째가 곧 루트(대분류) 코드.
    // (과거 depth===0 매칭은 대/소분류가 같은 depth를 공유하는 데이터에서 잘못된 코드를 고를 수 있었음)
    const root = combo.codes[0]
    const rootRule = root ? codeRuleById[root.id] : null
    let date_format: CodeFormat['date_format'] = codeFormat.date_format ?? 'YYMM'
    if (combo.date_option === 'none') date_format = 'NONE'
    else if (combo.date_option === 'ym') date_format = codeFormat.date_format ?? 'YYMM'
    else if (combo.date_option === 'ymd') date_format = 'YYYYMMDD'
    // 2단 모드(순번1+순번2 둘 다 설정)면 두 자릿수를 합산, 아니면 순번2(자식) 자릿수만
    const seq_digits = (combo.parent_max_sequence && combo.max_sequence)
      ? String(combo.parent_max_sequence).length + String(combo.max_sequence).length
      : combo.max_sequence
      ? String(combo.max_sequence).length
      : (codeFormat.seq_digits ?? 3)
    return {
      ...codeFormat,
      ...(rootRule?.prefix ? { prefix: rootRule.prefix as string } : {}),
      date_format,
      seq_digits,
    }
  }

  // 이 미리보기는 등록 전 "기준 코드구조"만 보여주는 용도 — 실제 채번은 등록(순번1) 또는
  // 빠른재고등록(순번2) 시점에만 일어나므로, 아직 정해지지 않은 순번 자리는 항상 0으로 표시한다
  // (/cms/codes 조합 미리보기와 동일 관례 — 실제로 이미 채번된 것처럼 보이면 안 됨).
  function buildComboPreview(combo: ComboRow): string {
    const catCode = comboCatCodeStr(combo.codes)
    if (!catCode) return '—'
    const fmt = comboPreviewFmt(combo)
    const prefix = (fmt.prefix ?? 'CS').trim().toUpperCase()
    const suffix = (fmt.suffix ?? '').trim().toUpperCase()
    let d = ''
    if (combo.date_option === 'ymd') {
      const now = new Date()
      d = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`
    } else if (combo.date_option !== 'none') {
      d = datePart(fmt.date_format === 'YYYYMM' ? 'YYYYMM' : 'YYMM')
    }
    const seqPlaceholder = (combo.parent_max_sequence && combo.max_sequence)
      ? '0'.repeat(String(combo.parent_max_sequence).length) + '0'.repeat(String(combo.max_sequence).length)
      : '0'.repeat(fmt.seq_digits || 3)
    return `${prefix || 'CS'}${catCode}${d}${seqPlaceholder}${suffix}`
  }

  function comboPrefix(combo: ComboRow): string {
    return (comboPreviewFmt(combo).prefix ?? 'CS').trim().toUpperCase() || 'CS'
  }

  function comboDatePart(combo: ComboRow): string | null {
    if (combo.date_option === 'none') return null
    const fmt = comboPreviewFmt(combo)
    if (combo.date_option === 'ymd') {
      const now = new Date()
      return `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`
    }
    const df = fmt.date_format ?? 'YYMM'
    if (df === 'YYYYMMDD') {
      const now = new Date()
      return `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`
    }
    return datePart(df === 'YYYYMM' ? 'YYYYMM' : 'YYMM')
  }

  // ⚠️ 버그 수정(2026-08-10): max_sequence가 NULLABLE(무제한)이 된 이후 null 가드가 없어
  // "~null"이 그대로 노출되던 문제 — 무제한 표시 + 2단(순번1) 설정 시 부모 상한도 함께 표시
  function comboSeqMax(combo: ComboRow): string {
    const childLabel = combo.max_sequence != null ? `~${combo.max_sequence}` : '무제한'
    if (combo.parent_max_sequence != null) {
      return `부모~${combo.parent_max_sequence} · 자식${childLabel}`
    }
    return childLabel
  }

  let combosForGroup = $derived<ComboRow[]>(
    selectedGroupId
      ? (() => {
          const items = (data.mappingItems as MappingItemSimple[]).filter(i => i.group_id === selectedGroupId)
          const rowIds = [...new Set(items.map(i => i.combo_row_id))]
          return rowIds.map(rid => {
            const rowItems = items.filter(i => i.combo_row_id === rid)
            const first = rowItems[0]
            const codes = sortByTier(
              rowItems
                .map(i => (data.taxonomyCodes as TaxonomyCodeSimple[]).find(tc => tc.id === i.taxonomy_code_id))
                .filter((tc): tc is TaxonomyCodeSimple => tc !== undefined)
            )
            return {
              combo_row_id: rid,
              combo_name: comboNameByRowId[rid] ?? null,
              date_option: first.date_option,
              max_sequence: first.max_sequence,
              parent_max_sequence: first.parent_max_sequence,
              codes,
            }
          })
        })()
      : []
  )

  function onGroupChange() {
    selectedComboRowId = null
    category = ''
  }

  let CATEGORY_LABELS = $derived<Record<string, string>>(
    Object.fromEntries(CATEGORIES.map((c) => [c.value, c.label]))
  )

  let groupPickerOptions = $derived<SuggestPickerOption[]>(
    (data.mappingGroups as MappingGroupSimple[]).map((mg) => ({
      id: mg.id,
      label: mg.name,
      meta: [
        mg.description,
        mg.default_category ? (CATEGORY_LABELS[mg.default_category] ?? mg.default_category) : null,
      ].filter((v): v is string => Boolean(v)),
    }))
  )

  function onGroupPickerSelect(opt: SuggestPickerOption, _previousId: string | null) {
    // ⚠️ SuggestPicker의 previousId는 검색창 재입력 도중(정확히 일치하지 않는 입력) 내부적으로
    // selectedId를 조용히 null로 만들었다가 재선택 시 넘어오므로 신뢰 불가 —
    // 같은 그룹을 재선택한 것으로 오인해 콤보 선택(selectedComboRowId)을 지워버리는 버그가 있었다.
    // 이 화면이 직접 확정한 lastConfirmedGroupId와 비교해 진짜 그룹 변경 시에만 리셋한다.
    if (opt.id !== lastConfirmedGroupId) onGroupChange()
    lastConfirmedGroupId = opt.id
  }

  function onGroupPickerInput(val: string) {
    if (!val.trim() && selectedGroupId) {
      selectedGroupId = null
      lastConfirmedGroupId = null
      onGroupChange()
    }
  }

  function selectCombo(combo: ComboRow) {
    selectedComboRowId = combo.combo_row_id
    const codeWithCat = combo.codes.find(tc => tc.product_category)
    const cat = codeWithCat?.product_category ?? ''
    if (cat) {
      category = cat
      if (nameVal) slugVal = autoSlug(nameVal, cat)
    }
  }
  // ─────────────────────────────────────────────────────────────────────────

  let isLoading = $state(false)
  let isActive = $state(true)
  // 옵션 상품 전용(2026-09-01 신규): ON이면 고객 화면 상품 썸네일 목록(카탈로그·홈·
  // 하이프팩·검색)에서 제외되고, 다른 부모상품의 '옵션상품' 설정에서만 선택 가능해진다.
  // OFF(기본값)는 기존과 동일하게 전 화면에 정상 노출.
  let optionOnly = $state(false)
  let saleOnly = $state(false)
  let priceDisplayMode = $state<PriceDisplayMode | null>(null)

  function togglePriceMode(mode: PriceDisplayMode): void {
    if (priceDisplayMode === mode) { priceDisplayMode = null; return }
    const message = priceDisplayModeError(mode, {
      price12h: Number(priceSubmitValue('price_12h')) || null, price24h: Number(priceSubmitValue('price_24h')) || null, saleOnly,
    })
    if (message) { csToast.warning(message); return }
    priceDisplayMode = mode
  }
  let category = $state('')

  // ─── 대여 정책 ───────────────────────────────────────────────
  let allowedPeriodIds = $state<string[]>([])
  let allowedMethodIds = $state<string[]>([])
  let allowedPickupIds = $state<string[]>([])

  function toggleRentalPeriod(id: string) {
    allowedPeriodIds = allowedPeriodIds.includes(id)
      ? allowedPeriodIds.filter((v) => v !== id)
      : [...allowedPeriodIds, id]
  }
  function toggleRentalMethod(id: string) {
    allowedMethodIds = allowedMethodIds.includes(id)
      ? allowedMethodIds.filter((v) => v !== id)
      : [...allowedMethodIds, id]
  }
  function togglePickupPoint(id: string) {
    allowedPickupIds = allowedPickupIds.includes(id)
      ? allowedPickupIds.filter((v) => v !== id)
      : [...allowedPickupIds, id]
  }
  // ────────────────────────────────────────────────────────────

  type PriceField = 'price_12h' | 'price_24h' | 'price_monthly' | 'sale_price' | 'deposit_amount' | 'late_fee_per_hour'
  // 2026-08-31 되돌림: 기본값을 '0'으로 강제 표기했더니 입력칸이 항상 채워진 상태가 되어
  // placeholder 안내문구(예: "-예: 45,000")가 영구히 가려지는 회귀가 발생했다(Stephen 지적).
  // 빈 문자열 기본값으로 원복하고, "0을 입력하면 사라지는 버그"만 handlePriceInput에서 계속 방지한다.
  let localPricing = $state<Record<PriceField, string>>({
    price_12h: '',
    price_24h: '',
    price_monthly: '',
    sale_price: '',
    deposit_amount: '',
    late_fee_per_hour: '',
  })

  // Svelte의 oninput 타입은 plain Event라 isComposing이 없다 — as InputEvent 직접 캐스팅은
  // core-rules.md "as unknown as T 금지" 규칙에 걸려 타입 가드 함수로 우회한다.
  function isComposingEvent(e: Event): boolean {
    return 'isComposing' in e && Boolean((e as unknown as { isComposing?: boolean }).isComposing)
  }

  // IME-SAFE-INPUT(core-rules.md): 한글 등 조합 중(isComposing)에는 값을 건드리지 않고,
  // 조합이 끝난 뒤(oncompositionend) 다시 걸러낸다 — 조합 중 강제로 value를 초기화하면
  // 브라우저 IME 오버레이와 충돌해 "가다나" 같은 비숫자 텍스트가 필터링되지 않고 그대로
  // 남는 사례가 있었다(2026-08-31 실사용 중 발견, ProductDetailPanel.svelte와 동일 결함).
  // '0' 입력 시 사라지던 버그(2026-08-31)는 `num ? ... : ''` 삼항연산 제거로 계속 방지 —
  // 다만 전부 지웠을 때는 '0'이 아니라 원래대로 빈 문자열로 복귀해 placeholder가 다시 보이게 한다.
  function handlePriceInput(field: PriceField, raw: string, isComposing = false): void {
    if (isComposing) return
    const digits = raw.replace(/[^0-9]/g, '')
    if (!digits) { localPricing[field] = ''; return }
    localPricing[field] = parseInt(digits, 10).toLocaleString('ko-KR')
  }

  function priceSubmitValue(field: PriceField): string {
    return localPricing[field].replace(/,/g, '')
  }
  let nameVal = $state('')
  let brandVal = $state('')
  let captionVal = $state('')
  let slugVal = $state('')
  let imageUrls = $state<string[]>([])
  const tempId = globalThis.crypto.randomUUID()
  let isUploading = $state(false)
  let uploadError = $state<string | null>(null)
  let isDragging = $state(false)
  let dragCounter = $state(0)
  let showUrlInput = $state(false)
  let urlInputVal = $state('')
  let fileInputEl = $state<HTMLInputElement | null>(null)
  let viewerOpen = $state(false)
  let viewerIndex = $state(0)
  // 이미지 그리드 드래그 순서 변경 상태
  let imgDragIdx = $state<number | null>(null)
  let imgOverIdx = $state<number | null>(null)

  function handleImgDragEnd() {
    if (imgDragIdx !== null && imgOverIdx !== null && imgDragIdx !== imgOverIdx) {
      const arr = [...imageUrls.filter(Boolean)]
      const [moved] = arr.splice(imgDragIdx, 1)
      arr.splice(imgOverIdx, 0, moved)
      imageUrls = arr
    }
    imgDragIdx = null
    imgOverIdx = null
  }

  let specs = $state<{ key: string; value: string }[]>([{ key: '', value: '' }])
  let components = $state<{ key: string; value: string }[]>([{ key: '', value: '' }])
  // 상품설명서(PDF) — 올린 파일 목록(등록 시 함께 저장, 파일은 임시 폴더 temp/{tempId} 에 둔다)
  let manualFiles = $state<ProductManualFile[]>([])

  let result = $derived(form as FormResult)

  $effect(() => {
    if (result?.error) csToast.error(result.error)
  })

  function autoSlug(name: string, cat: string): string {
    const catCode = cat ? categoryCodePrefix(cat).toLowerCase() : ''
    const cleaned = name
      .toLowerCase()
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
    const ym = new Date().toISOString().slice(2, 7).replace('-', '')
    const parts = [catCode, cleaned, ym].filter(Boolean)
    return parts.join('-').slice(0, 200)
  }

  function onNameInput(val: string) {
    if (!slugVal || slugVal === autoSlug(val.slice(0, -1), category)) {
      slugVal = autoSlug(val, category)
    }
  }

  function onNameSelect(item: SimilarNameItem, previousValue: string) {
    const prevAuto = autoSlug(previousValue, category)
    if (!slugVal || slugVal === prevAuto) {
      slugVal = autoSlug(item.name, category)
    }
  }
  function onCategoryChange() {
    if (nameVal) slugVal = autoSlug(nameVal, category)
  }

  async function uploadFile(file: File): Promise<string | null> {
    isUploading = true
    uploadError = null
    try {
      const { thumb, large } = await resizeProductImage(file)
      const fd = new FormData()
      fd.append('product_id', 'temp/' + tempId) // '/' 포함 → append_product_image_url RPC 스킵
      fd.append('thumb', new File([thumb], 'thumb.webp', { type: 'image/webp' }))
      fd.append('large', new File([large], 'large.webp', { type: 'image/webp' }))
      const res = await fetch('/api/cms/upload', { method: 'POST', body: fd })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        uploadError = (err as { message?: string }).message ?? '업로드 실패'
        return null
      }
      const data = await res.json() as { largeUrl: string }
      return data.largeUrl
    } catch (e) {
      uploadError = e instanceof Error ? e.message : '업로드 실패'
      return null
    } finally {
      isUploading = false
    }
  }

  async function handleFilesUpload(files: FileList | File[]) {
    for (const file of Array.from(files)) {
      if (imageUrls.filter(Boolean).length >= 8) break
      const url = await uploadFile(file)
      if (url) imageUrls = [...imageUrls.filter(Boolean), url]
    }
  }

  function handleDragEnter(e: DragEvent) { e.preventDefault(); dragCounter++; isDragging = true }
  function handleDragLeave() { dragCounter--; if (dragCounter <= 0) { dragCounter = 0; isDragging = false } }
  function handleDragOver(e: DragEvent) { e.preventDefault() }
  function handleDrop(e: DragEvent) {
    e.preventDefault(); dragCounter = 0; isDragging = false
    const files = e.dataTransfer?.files
    if (files?.length) handleFilesUpload(files)
  }
  function triggerFileInput(e: MouseEvent) {
    if ((e.target as HTMLElement).closest('.dz-url-btn')) return
    fileInputEl?.click()
  }
  function handleFileSelect(e: Event) {
    const files = (e.target as HTMLInputElement).files
    if (files?.length) handleFilesUpload(files)
    ;(e.target as HTMLInputElement).value = ''
  }
  function toggleUrlInput(e: MouseEvent) { e.stopPropagation(); showUrlInput = !showUrlInput; urlInputVal = '' }
  function addByUrl() {
    const url = urlInputVal.trim()
    if (!url || imageUrls.filter(Boolean).length >= 8) return
    imageUrls = [...imageUrls.filter(Boolean), url]
    urlInputVal = ''
    showUrlInput = false
  }
  function removeImage(i: number) {
    const list = imageUrls.filter(Boolean)
    const removed = list[i]
    imageUrls = list.filter((_, idx) => idx !== i)
    if (removed) {
      fetch('/api/cms/upload', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ largeUrl: removed }),
      }).catch(() => {})
    }
  }
  const viewerItems = $derived(imageUrls.filter(Boolean).map((u, i) => ({ url: u, thumbUrl: thumbUrl(u), name: `상품 이미지 ${i + 1}` })))
  function openLightbox(url: string) {
    const i = imageUrls.filter(Boolean).indexOf(url)
    viewerIndex = i >= 0 ? i : 0
    viewerOpen = true
  }
  function closeLightbox() { viewerOpen = false }
  async function deleteFromViewer(i: number): Promise<boolean> {
    removeImage(i)
    return true
  }

  // ── 콘텐츠 에디터 ──────────────────────────────────
  let contentBlocks = $state<ContentBlock[]>([])
  let contentKeywords = $state<string[]>([])
  let contentEditorRef = $state<RichContentEditor | undefined>()

  function addSpec() { specs = [...specs, { key: '', value: '' }] }
  function removeSpec(i: number) { specs = specs.filter((_, idx) => idx !== i) }

  function addComponent() { components = [...components, { key: '', value: '' }] }
  function removeComponent(i: number) { components = components.filter((_, idx) => idx !== i) }
  function serializeComponents(): string {
    return JSON.stringify(serializeKeyValueList(components))
  }

  function serializeSpecs(): string {
    return JSON.stringify(serializeKeyValueList(specs))
  }

  function serializeImages(): string {
    return JSON.stringify(imageUrls.filter(Boolean))
  }

  function thumbUrl(url: string): string {
    if (!url) return ''
    if (url.includes('/large_')) return url.replace('/large_', '/thumb_')
    if (url.startsWith('http')) return url
    return `https://res.cloudinary.com/crazyshot/image/upload/w_120,h_90,c_fill,f_auto,q_auto/${url}.jpg`
  }

  // BUG-FIX(2026-08-14): 부모상품이 실제로 선택한 조합코드(콤보) 구조가 이 미리보기에
  // 전혀 반영되지 않고, 당시 CATEGORY_CODES(고정 3자 코드 정적 맵, 2026-09-03 categoryCodePrefix()로
  // 대체됨 — 위 33행 참고)로만 계산되고 있었음 — 콤보를 선택한 경우 실제 채번 로직
  // (buildComboPreview, generate_product_code 7-param 경로)과 동일한 코드 구조를 보여주도록
  // 우선순위를 바꿈. 콤보 미선택 시에만 기존 카테고리 기반 추정값으로 폴백.
  let selectedCombo = $derived(
    selectedComboRowId
      ? combosForGroup.find((c) => c.combo_row_id === selectedComboRowId) ?? null
      : null
  )
  let assetCodePreview = $derived(
    selectedCombo
      ? buildComboPreview(selectedCombo)
      : category
        ? `CS-${categoryCodePrefix(category)}-${new Date().toISOString().slice(2, 7).replace('-', '')}-001`
        : 'CS-???-2607-001'
  )
</script>

<svelte:head><title>상품등록 — CrazyShot CMS</title></svelte:head>

<div class="form-wrap">
  {#if result?.error}
    <div class="error-banner" role="alert">{result.error}</div>
  {/if}

  <form
    method="POST"
    action="?/create"
    use:enhance={({ cancel, formData }) => {
      // 버그 수정(2026-08-13): 선택된 그룹에 조합코드가 있는데 콤보 카드를 하나도 안 고르고
      // 제출하면 서버가 조용히 카테고리 자동 폴백(코드설정에 없는 임의 품번)으로 빠지던 문제
      // 방지 — 콤보가 존재하는 그룹은 제출 전에 선택을 강제한다(서버에도 동일 검증 이중 적용).
      if (selectedGroupId && combosForGroup.length > 0 && !selectedComboRowId) {
        csToast.error('이 분류에는 선택 가능한 조합코드가 있습니다. 조합코드를 먼저 선택해주세요.')
        cancel()
        return
      }
      // 새 에디터는 250ms 디바운스로 본문을 반영하므로, 제출 직전에 대기분을 즉시 반영하고 직렬화 누락 여부를 점검한다
      const flushed = contentEditorRef?.flush()
      if (flushed && !flushed.ok) {
        csToast.error('본문을 저장 형식으로 변환하는 중 내용이 달라져 등록을 멈췄어요. 새로고침 후 다시 시도해주세요.')
        cancel()
        return
      }
      if (flushed) formData.set('content_blocks', JSON.stringify(flushed.blocks))
      isLoading = true
      return async ({ update }) => { await update(); isLoading = false }
    }}
    class="product-form"
  >
    <!-- Hidden serialized fields -->
    <input type="hidden" name="specifications" value={serializeSpecs()} />
    <input type="hidden" name="components" value={serializeComponents()} />
    <input type="hidden" name="image_urls" value={serializeImages()} />
    <input type="hidden" name="manual_files" value={JSON.stringify(manualFiles)} />
    <input type="hidden" name="is_active" value={isActive.toString()} />
    <input type="hidden" name="option_only" value={optionOnly.toString()} />
    <input type="hidden" name="is_bundle_product" value={isBundlePackage.toString()} />
    <input type="hidden" name="option_links" value={serializeOptionLinks()} />
    <input type="hidden" name="bundle_links" value={serializeBundleLinks()} />
    <!-- BND-11: 임시 업로드 폴더 식별자 — 서버에서 temp/{tempId} → {productId} 이관 처리 -->
    <input type="hidden" name="temp_id" value={tempId} />

    <!-- ① 기본정보 -->
    <section class="form-section">
      <h2 class="section-title">① 기본정보</h2>

      <div class="field-row field-row-with-toggle">
        <div class="field-row-picker-wrap">
        {#if (data.mappingGroups as MappingGroupSimple[]).length > 0}
          <SuggestPicker
            id="cat-group-sel"
            bind:selectedId={selectedGroupId}
            options={groupPickerOptions}
            placeholder="분류선택-조합그룹 검색 또는 선택..."
            listLabel="조합그룹 제안"
            oninput={onGroupPickerInput}
            onselect={onGroupPickerSelect}
            required
          >
            {#snippet field(c)}
              <input
                type="text"
                class="f-input"
                id={c.id}
                placeholder={c.placeholder}
                required={c.required}
                aria-label="분류선택 (필수)"
                value={c.value}
                oninput={c.oninput}
                onkeydown={c.onkeydown}
                onfocus={c.onfocus}
                onblur={c.onblur}
                aria-autocomplete={c.ariaAutocomplete}
                aria-expanded={c.ariaExpanded}
                aria-controls={c.ariaControls}
                autocomplete="off"
              />
            {/snippet}
          </SuggestPicker>

          <!-- 폼 전송용 hidden 필드 -->
          {#if category}
            <input type="hidden" name="category" value={category} />
          {/if}
          {#if selectedGroupId}
            <input type="hidden" name="group_id" value={selectedGroupId} />
          {/if}
          {#if selectedComboRowId}
            <input type="hidden" name="combo_row_id" value={selectedComboRowId} />
          {/if}
        {:else}
          <!-- 그룹 미등록 시 기존 카테고리 선택 -->
          <select
            id="cat-group-sel"
            name="category"
            class="f-input f-select"
            bind:value={category}
            onchange={onCategoryChange}
            aria-label="분류선택 (필수)"
            required
          >
            <option value="">분류선택-카테고리 선택</option>
            {#each CATEGORIES as cat}
              <option value={cat.value}>{cat.label}</option>
            {/each}
          </select>
        {/if}
        </div>
        <button
          type="button"
          class="opt-combo-btn bundle-toggle-btn"
          class:opt-combo-btn--on={isBundlePackage}
          onclick={() => {
            isBundlePackage = !isBundlePackage
            // OFF 전환 시 담아둔 결합상품 목록을 비워 숨은 상태로 저장되는 것을 방지
            if (!isBundlePackage) selectedBundles = []
          }}
          aria-pressed={isBundlePackage}
        >결합상품</button>
      </div>

      {#if (data.mappingGroups as MappingGroupSimple[]).length > 0 && selectedGroupId}
        <div class="field-row field-row-combo">
          <div class="field-label">코드 조합 <span class="required">*</span></div>
          {#if combosForGroup.length > 0}
            <div class="combo-rows">
              {#each combosForGroup as combo (combo.combo_row_id)}
                <button
                  type="button"
                  class="combo-row-btn"
                  class:combo-row-selected={selectedComboRowId === combo.combo_row_id}
                  onclick={() => selectCombo(combo)}
                  title={buildComboPreview(combo)}
                >
                  {#if combo.combo_name}
                    <span class="combo-name-label">{combo.combo_name}</span>
                  {/if}
                  <span class="combo-row-chips">
                    <span class="combo-prefix-chip">{comboPrefix(combo)}</span>
                    <span class="combo-sep">·</span>
                    <span class="combo-chips">
                      {#each combo.codes as tc, i}
                        {#if i > 0}<span class="combo-sep">·</span>{/if}
                        <span class="combo-chip">{tc.code}</span>
                      {/each}
                    </span>
                    {#if comboDatePart(combo)}
                      <span class="combo-sep">·</span>
                      <span class="combo-meta-chip combo-ym-chip" title="등록일 기준 년월">
                        {comboDatePart(combo)}
                      </span>
                    {/if}
                    <span class="combo-sep">·</span>
                    <span class="combo-meta-chip combo-seq-chip" title="순번 상한">
                      {comboSeqMax(combo)}
                    </span>
                  </span>
                </button>
              {/each}
            </div>
          {:else}
            <p class="combo-empty">이 그룹에 등록된 조합이 없습니다.</p>
          {/if}
        </div>
      {/if}

      <div class="field-row">
        <CmsSimilarNameInput
          id="name"
          name="name"
          bind:value={nameVal}
          placeholder="상품명-예: Sony FX3 Full-Frame Cinema Camera"
          categoryLabels={CATEGORY_LABELS}
          oninput={onNameInput}
          onselect={onNameSelect}
          required
        >
          {#snippet field(c)}
            <input
              type="text"
              class="f-input"
              id={c.id}
              name={c.name}
              placeholder={c.placeholder}
              required={c.required}
              aria-label="상품명 (필수)"
              value={c.value}
              oninput={c.oninput}
              onkeydown={c.onkeydown}
              onfocus={c.onfocus}
              onblur={c.onblur}
              aria-autocomplete={c.ariaAutocomplete}
              aria-expanded={c.ariaExpanded}
              aria-controls={c.ariaControls}
              autocomplete="off"
            />
          {/snippet}
        </CmsSimilarNameInput>
      </div>

      <div class="field-row">
        <CmsSimilarNameInput
          id="brand"
          name="brand"
          bind:value={brandVal}
          source="brand"
          placeholder="브랜드-예: Sony"
          categoryLabels={CATEGORY_LABELS}
          minChars={1}
        >
          {#snippet field(c)}
            <input
              type="text"
              class="f-input"
              id={c.id}
              name={c.name}
              placeholder={c.placeholder}
              required={c.required}
              aria-label="브랜드"
              value={c.value}
              oninput={c.oninput}
              onkeydown={c.onkeydown}
              onfocus={c.onfocus}
              onblur={c.onblur}
              aria-autocomplete={c.ariaAutocomplete}
              aria-expanded={c.ariaExpanded}
              aria-controls={c.ariaControls}
              autocomplete="off"
            />
          {/snippet}
        </CmsSimilarNameInput>
      </div>

      <div class="field-row">
        <input
          id="product_caption"
          name="caption"
          type="text"
          class="f-input"
          placeholder="상품카피-예: 4K 풀프레임 시네마"
          aria-label="상품카피 — 상품명 아래 노출, 20자 이내 (한·영·숫자)"
          bind:value={captionVal}
          maxlength="20"
        />
      </div>

      <div class="field-row">
        <input
          id="slug"
          name="slug"
          type="text"
          class="f-input"
          placeholder="슬러그-예: sony-fx3-2607"
          aria-label="슬러그 (필수) — URL에 사용됩니다, 영문·숫자·하이픈만"
          bind:value={slugVal}
          pattern="[a-z0-9\-]+"
          required
        />
      </div>

      <div class="field-row">
        <div class="field-label">노출 조건</div>
        <div class="toggle-row">
          <div class="toggle-wrap">
            <button
              type="button"
              class="toggle-btn"
              class:on={isActive}
              onclick={() => (isActive = !isActive)}
              aria-pressed={isActive}
              aria-label="판매 상태 전환"
            >
              <span class="toggle-knob"></span>
            </button>
            <span class="toggle-label">{isActive ? '활성 (판매중)' : '비활성 (숨김)'}</span>
          </div>

          <!-- 옵션 상품 전용(2026-09-01): ON이면 카탈로그·홈·하이프팩·검색 등 사용자 화면
               상품 썸네일 목록에서 제외되고, 다른 부모상품의 '옵션상품' 설정에서만 선택
               가능해진다(그 피커는 is_active만 검사하므로 별도 처리 불필요 — products.md
               §2-12). OFF(기본값)는 기존과 동일하게 정상 노출. '노출 조건' 활성 토글
               우측에 나란히 배치(Stephen 2026-08-31 확정). -->
          <div class="toggle-wrap toggle-wrap-secondary">
            <span class="toggle-sublabel">옵션 상품</span>
            <button
              type="button"
              class="toggle-btn"
              class:on={optionOnly}
              onclick={() => (optionOnly = !optionOnly)}
              aria-pressed={optionOnly}
              aria-label="옵션 상품 전용 전환"
            >
              <span class="toggle-knob"></span>
            </button>
            <span class="toggle-label">{optionOnly ? '옵션 전용 (썸네일 미노출)' : '일반 (정상 노출)'}</span>
          </div>
        </div>
      </div>
    </section>

    <!-- ② 상품 설명 & 스펙 -->
    <section class="form-section">
      <h2 class="section-title">② 상품 설명 & 스펙</h2>

      <!-- 콘텐츠 에디터 -->
      <div class="field-row">
        <div class="content-editor-box">
          <RichContentEditor
            bind:this={contentEditorRef}
            bind:blocks={contentBlocks}
            bind:keywords={contentKeywords}
            variant="cms"
            placeholder="상품설명을 입력하세요"
          />
        </div>
        <!-- 직렬화 hidden inputs -->
        <input type="hidden" name="content_blocks" value={JSON.stringify(contentBlocks)} />
        <input type="hidden" name="keywords" value={JSON.stringify(contentKeywords)} />
      </div>

      <!-- 구성품 -->
      <div class="field-row field-row-separated">
        <label class="field-label">구성품</label>
        <div class="spec-list">
          {#each components as comp, i (i)}
            <div class="spec-row">
              <input
                type="text"
                class="f-input spec-key"
                placeholder={i === 0 ? '품명 (예: 배터리)' : '품명 (예: 배터리)'}
                bind:value={comp.key}
                aria-label={i === 0 ? '구성품 품명 — 키-값 형식으로 입력합니다' : `구성품 품명 ${i + 1}`}
              />
              <input
                type="text"
                class="f-input spec-val"
                placeholder="수량 or 기타 (예: 1개, 단일)"
                bind:value={comp.value}
                aria-label={`구성품 수량/기타 ${i + 1}`}
              />
              <button
                type="button"
                class="remove-btn"
                onclick={() => removeComponent(i)}
                aria-label="구성품 항목 삭제"
                disabled={components.length === 1}
              >✕</button>
            </div>
          {/each}
          <button type="button" class="add-btn" onclick={addComponent}>+ 구성품 추가</button>
        </div>
      </div>

      <!-- 스펙 (키-값 구조형) -->
      <div class="field-row">
        <label class="field-label">기술 스펙 (항목-값)</label>
        <div class="spec-list">
          {#each specs as spec, i (i)}
            <div class="spec-row">
              <input
                type="text"
                class="f-input spec-key"
                placeholder={i === 0 ? '스펙 항목-항목명 (예: 센서)' : '항목명 (예: 센서)'}
                bind:value={spec.key}
                aria-label={i === 0
                  ? '스펙 항목 — 키-값 형식으로 입력, JSON으로 저장됩니다'
                  : `스펙 항목명 ${i + 1}`}
              />
              <input
                type="text"
                class="f-input spec-val"
                placeholder="값 (예: 풀프레임 CMOS)"
                bind:value={spec.value}
                aria-label={`스펙 값 ${i + 1}`}
              />
              <button
                type="button"
                class="remove-btn"
                onclick={() => removeSpec(i)}
                aria-label="스펙 항목 삭제"
                disabled={specs.length === 1}
              >✕</button>
            </div>
          {/each}
          <button type="button" class="add-btn" onclick={addSpec}>+ 스펙 항목 추가</button>
        </div>
      </div>

      <!-- 상품설명서 (PDF) -->
      <div class="field-row field-row-separated">
        <span class="field-label">상품설명서 (PDF)</span>
        <ProductManualsEditor
          files={manualFiles}
          {tempId}
          variant="form"
          onchange={(next) => { manualFiles = next }}
        />
      </div>
    </section>

    <!-- ③ 옵션상품 -->
    <section class="form-section">
      <h2 class="section-title">③ 옵션상품</h2>
      <p class="section-desc">함께 대여 가능한 옵션상품을 상품 DB에서 검색해 추가합니다.</p>

      <!-- 검색 입력폼 -->
      <div class="option-search-row">
        <div class="option-search-field">
          <CmsSimilarNameInput
            id="option-search"
            bind:value={optionKeyword}
            source="product_search"
            activeOnly={true}
            placeholder="상품명 또는 키워드 입력 후 검색..."
            categoryLabels={CATEGORY_LABELS}
            onselect={onOptionSuggestSelect}
          >
            {#snippet field(c)}
              <input
                type="text"
                class="f-input option-search-input"
                id={c.id}
                placeholder={c.placeholder}
                required={c.required}
                value={c.value}
                oninput={c.oninput}
                onkeydown={(e) => {
                  c.onkeydown(e)
                  if (e.key === 'Enter' && !e.defaultPrevented) {
                    e.preventDefault()
                    void searchOptionProducts()
                  }
                }}
                onfocus={c.onfocus}
                onblur={c.onblur}
                aria-label="옵션상품 검색"
                aria-autocomplete={c.ariaAutocomplete}
                aria-expanded={c.ariaExpanded}
                aria-controls={c.ariaControls}
                autocomplete="off"
              />
            {/snippet}
          </CmsSimilarNameInput>
        </div>
        <button type="button" class="btn-search" onclick={searchOptionProducts} disabled={optionSearching}>
          {optionSearching ? '검색 중...' : '검색'}
        </button>
      </div>

      <!-- 검색 결과 모달 -->
      {#if showOptionModal}
        <div
          class="option-modal-backdrop"
          onclick={() => { showOptionModal = false }}
          role="presentation"
        >
          <div
            class="option-modal"
            role="dialog"
            aria-modal="true"
            aria-label="옵션상품 검색 결과"
            onclick={(e) => e.stopPropagation()}
          >
            <div class="option-modal-header">
              <p class="option-modal-title">검색 결과</p>
              <button
                type="button"
                class="option-modal-close"
                onclick={() => { showOptionModal = false }}
                aria-label="닫기"
              >✕</button>
            </div>
            {#if optionSearching}
              <p class="option-modal-empty">검색 중...</p>
            {:else if optionResults.length === 0}
              <p class="option-modal-empty">검색 결과가 없습니다.</p>
            {:else}
              <ul class="option-result-list">
                {#each optionResults as item (item.id)}
                  <li class="option-result-item">
                    {#if item.image_url}
                      <img
                        src={item.image_url}
                        alt={item.name}
                        class="option-result-thumb"
                        width="56"
                        height="42"
                        loading="lazy"
                      />
                    {:else}
                      <div class="option-result-thumb option-result-thumb--empty">No img</div>
                    {/if}
                    <div class="option-result-info">
                      <p class="option-result-name">{item.name}</p>
                      <p class="option-result-meta">
                        24h: {item.price_24h.toLocaleString()}원 · 재고: {item.stock_quantity}개
                      </p>
                      <a
                        href="/products/{item.id}"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="btn-detail-link"
                      >상세정보 더보기</a>
                    </div>
                    <button
                      type="button"
                      class="btn-add-option"
                      onclick={() => addOptionProduct(item)}
                    >추가</button>
                  </li>
                {/each}
              </ul>
            {/if}
          </div>
        </div>
      {/if}

      <!-- 선택된 옵션 목록 -->
      {#if selectedOptions.length > 0}
        <!-- 일괄 적용 행 -->
        <div class="bulk-row">
          <span class="bulk-label">일괄 적용</span>
          <div class="opt-combo-group">
            <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={bulkRequired}
              onclick={() => { bulkRequired = !bulkRequired; selectedOptions = applyOptionFlag(selectedOptions, 'is_required', bulkRequired); if (bulkRequired) { bulkSingleSelect = false; selectedOptions = applyOptionFlag(selectedOptions, 'single_select', false) } }}>필수 선택</button>
            <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={bulkMinSelectRequired}
              onclick={() => { bulkMinSelectRequired = !bulkMinSelectRequired; selectedOptions = applyOptionFlag(selectedOptions, 'min_select_required', bulkMinSelectRequired) }}>최소 1개 선택 필수</button>
            <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={bulkDeliveryDisabled}
              onclick={() => { bulkDeliveryDisabled = !bulkDeliveryDisabled; selectedOptions = applyOptionFlag(selectedOptions, 'delivery_rental_disabled', bulkDeliveryDisabled) }}>배송 대여 불가</button>
            <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={bulkFree}
              onclick={() => { bulkFree = !bulkFree; selectedOptions = applyOptionFlag(selectedOptions, 'is_free', bulkFree) }}>무료 제공</button>
            <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={bulkQtyFollowsMain}
              onclick={() => { bulkQtyFollowsMain = !bulkQtyFollowsMain; selectedOptions = applyOptionFlag(selectedOptions, 'qty_follows_main', bulkQtyFollowsMain); if (bulkQtyFollowsMain) { bulkLimitToMainQty = false; selectedOptions = applyOptionFlag(selectedOptions, 'limit_to_main_qty', false) } }}>수량 본상품 연동</button>
            <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={bulkLimitToMainQty}
              onclick={() => { bulkLimitToMainQty = !bulkLimitToMainQty; selectedOptions = applyOptionFlag(selectedOptions, 'limit_to_main_qty', bulkLimitToMainQty); if (bulkLimitToMainQty) { bulkQtyFollowsMain = false; selectedOptions = applyOptionFlag(selectedOptions, 'qty_follows_main', false) } }}>본 상품 수량으로 제한</button>
            <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={bulkSingleSelect}
              onclick={() => { bulkSingleSelect = !bulkSingleSelect; selectedOptions = applyOptionFlag(selectedOptions, 'single_select', bulkSingleSelect); if (bulkSingleSelect) { bulkRequired = false; selectedOptions = applyOptionFlag(selectedOptions, 'is_required', false) } }}>단일 선택(다중선택 제한)</button>
          </div>
          <button type="button" class="btn-bulk-apply" onclick={applyBulk}>적용</button>
        </div>

        <CmsDragList bind:items={selectedOptions} itemKey={(o) => o.option_product_id} class="selected-option-list">
          {#snippet renderItem(opt, i)}
            <div class="selected-option-card" class:selected-option-card--parts={(optionComponents[opt.option_product_id]?.length ?? 0) > 0 || emptyBundleIds.includes(opt.option_product_id)}>
              {#if opt.image_url}
                <img
                  src={opt.image_url}
                  alt={opt.name}
                  class="selected-option-thumb"
                  width="64"
                  height="48"
                  loading="lazy"
                />
              {:else}
                <div class="selected-option-thumb selected-option-thumb--empty">No img</div>
              {/if}
              <div class="selected-option-info">
                <p class="selected-option-name">{opt.name}</p>
                <p class="selected-option-meta">
                  24h: {opt.price_24h.toLocaleString()}원 · 재고: {opt.stock_quantity}개
                </p>
                <div class="selected-option-cbs">
                  <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={selectedOptions[i].is_required}
                    onclick={() => { selectedOptions[i].is_required = !selectedOptions[i].is_required; if (selectedOptions[i].is_required) selectedOptions[i].single_select = false }}>필수 선택</button>
                  <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={selectedOptions[i].min_select_required}
                    onclick={() => { selectedOptions[i].min_select_required = !selectedOptions[i].min_select_required }}>최소 1개 선택 필수</button>
                  <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={selectedOptions[i].delivery_rental_disabled}
                    onclick={() => { selectedOptions[i].delivery_rental_disabled = !selectedOptions[i].delivery_rental_disabled }}>배송 대여 불가</button>
                  <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={selectedOptions[i].is_free}
                    onclick={() => { selectedOptions[i].is_free = !selectedOptions[i].is_free }}>무료 제공</button>
                  <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={selectedOptions[i].qty_follows_main}
                    onclick={() => { selectedOptions[i].qty_follows_main = !selectedOptions[i].qty_follows_main; if (selectedOptions[i].qty_follows_main) selectedOptions[i].limit_to_main_qty = false }}>수량 본상품 연동</button>
                  <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={selectedOptions[i].limit_to_main_qty}
                    onclick={() => { selectedOptions[i].limit_to_main_qty = !selectedOptions[i].limit_to_main_qty; if (selectedOptions[i].limit_to_main_qty) selectedOptions[i].qty_follows_main = false }}>본 상품 수량으로 제한</button>
                  <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={selectedOptions[i].single_select}
                    onclick={() => { selectedOptions[i].single_select = !selectedOptions[i].single_select; if (selectedOptions[i].single_select) selectedOptions[i].is_required = false }}>단일 선택(다중선택 제한)</button>
                </div>
                <BundleComponentToggle iconOnly components={optionComponents[opt.option_product_id] ?? []} emptyNotice={emptyBundleIds.includes(opt.option_product_id)} />
              </div>
              <button
                type="button"
                class="remove-btn"
                onclick={() => removeOption(opt.option_product_id)}
                aria-label="{opt.name} 옵션 제거"
              >✕</button>
            </div>
          {/snippet}
        </CmsDragList>
      {:else}
        <p class="no-option-msg">추가된 옵션상품이 없습니다.</p>
      {/if}
    </section>

    <!-- ③-B 결합상품 — "결합상품" 콤보토글(①에서 선택) 켰을 때만 노출, 기본 미선택 시 항상 숨김 -->
    {#if isBundlePackage}
    <section class="form-section">
      <h2 class="section-title">③-B 결합상품</h2>
      <p class="section-desc">패키지로 함께 제공되는 결합상품을 상품 DB에서 검색해 추가합니다.</p>

      <!-- 검색 입력폼 -->
      <div class="option-search-row">
        <div class="option-search-field">
          <CmsSimilarNameInput
            id="bundle-search"
            bind:value={bundleKeyword}
            source="product_search"
            activeOnly={true}
            placeholder="상품명 또는 키워드 입력 후 검색..."
            categoryLabels={CATEGORY_LABELS}
            onselect={onBundleSuggestSelect}
          >
            {#snippet field(c)}
              <input
                type="text"
                class="f-input option-search-input"
                id={c.id}
                placeholder={c.placeholder}
                required={c.required}
                value={c.value}
                oninput={c.oninput}
                onkeydown={(e) => {
                  c.onkeydown(e)
                  if (e.key === 'Enter' && !e.defaultPrevented) {
                    e.preventDefault()
                    void searchBundleProducts()
                  }
                }}
                onfocus={c.onfocus}
                onblur={c.onblur}
                aria-label="결합상품 검색"
                aria-autocomplete={c.ariaAutocomplete}
                aria-expanded={c.ariaExpanded}
                aria-controls={c.ariaControls}
                autocomplete="off"
              />
            {/snippet}
          </CmsSimilarNameInput>
        </div>
        <button type="button" class="btn-search" onclick={searchBundleProducts} disabled={bundleSearching}>
          {bundleSearching ? '검색 중...' : '검색'}
        </button>
      </div>

      <!-- 검색 결과 모달 -->
      {#if showBundleModal}
        <div
          class="option-modal-backdrop"
          onclick={() => { showBundleModal = false }}
          role="presentation"
        >
          <div
            class="option-modal"
            role="dialog"
            aria-modal="true"
            aria-label="결합상품 검색 결과"
            onclick={(e) => e.stopPropagation()}
          >
            <div class="option-modal-header">
              <p class="option-modal-title">검색 결과</p>
              <button
                type="button"
                class="option-modal-close"
                onclick={() => { showBundleModal = false }}
                aria-label="닫기"
              >✕</button>
            </div>
            {#if bundleSearching}
              <p class="option-modal-empty">검색 중...</p>
            {:else if bundleResults.length === 0}
              <p class="option-modal-empty">검색 결과가 없습니다.</p>
            {:else}
              <ul class="option-result-list">
                {#each bundleResults as item (item.id)}
                  <li class="option-result-item">
                    {#if item.image_url}
                      <img
                        src={item.image_url}
                        alt={item.name}
                        class="option-result-thumb"
                        width="56"
                        height="42"
                        loading="lazy"
                      />
                    {:else}
                      <div class="option-result-thumb option-result-thumb--empty">No img</div>
                    {/if}
                    <div class="option-result-info">
                      <p class="option-result-name">{item.name}</p>
                    </div>
                    <button
                      type="button"
                      class="btn-add-option"
                      onclick={() => addBundleProduct(item)}
                    >추가</button>
                  </li>
                {/each}
              </ul>
            {/if}
          </div>
        </div>
      {/if}

      <!-- 선택된 결합상품 목록 -->
      {#if selectedBundles.length > 0}
        <CmsDragList bind:items={selectedBundles} itemKey={(b) => b.bundle_product_id} class="selected-option-list">
          {#snippet renderItem(bnd, _i)}
            <div class="selected-option-card">
              {#if bnd.image_url}
                <img
                  src={bnd.image_url}
                  alt={bnd.name}
                  class="selected-option-thumb"
                  width="64"
                  height="48"
                  loading="lazy"
                />
              {:else}
                <div class="selected-option-thumb selected-option-thumb--empty">No img</div>
              {/if}
              <div class="selected-option-info">
                <p class="selected-option-name">{bnd.name}</p>
              </div>
              <button
                type="button"
                class="remove-btn"
                onclick={() => removeBundle(bnd.bundle_product_id)}
                aria-label="{bnd.name} 결합상품 제거"
              >✕</button>
            </div>
          {/snippet}
        </CmsDragList>
      {:else}
        <p class="no-option-msg">추가된 결합상품이 없습니다.</p>
      {/if}
    </section>
    {/if}

    <!-- ④ 가격 정책 -->
    <section class="form-section">
      <h2 class="section-title">④ 가격 정책</h2>
      <p class="section-desc">가격 항목은 전부 선택 입력입니다. 미입력 시 해당 유형 가격정책은 생성되지 않습니다.</p>

      <div class="price-grid">
        <div class="field-row" class:row-disabled={saleOnly}>
          <input
            id="price_12h"
            type="text"
            inputmode="numeric"
            class="f-input f-input-number"
            placeholder="12시간 가격 (원)-예: 45,000"
            aria-label="12시간 가격 (원)"
            disabled={saleOnly}
            value={localPricing.price_12h}
            oninput={(e) => handlePriceInput('price_12h', e.currentTarget.value, isComposingEvent(e))}
            oncompositionend={(e) => handlePriceInput('price_12h', e.currentTarget.value)}
          />
        </div>
        <div class="field-row" class:row-disabled={saleOnly}>
          <input
            id="price_24h"
            type="text"
            inputmode="numeric"
            class="f-input f-input-number"
            placeholder="24시간 가격 (원)-예: 85,000"
            aria-label="24시간 가격 (원)"
            disabled={saleOnly}
            value={localPricing.price_24h}
            oninput={(e) => handlePriceInput('price_24h', e.currentTarget.value, isComposingEvent(e))}
            oncompositionend={(e) => handlePriceInput('price_24h', e.currentTarget.value)}
          />
        </div>
        <div class="field-row" class:row-disabled={saleOnly}>
          <input
            id="price_monthly"
            type="text"
            inputmode="numeric"
            class="f-input f-input-number"
            placeholder="월정액 가격 (원)-예: 1,200,000"
            aria-label="월정액 가격 (원)"
            disabled={saleOnly}
            value={localPricing.price_monthly}
            oninput={(e) => handlePriceInput('price_monthly', e.currentTarget.value, isComposingEvent(e))}
            oncompositionend={(e) => handlePriceInput('price_monthly', e.currentTarget.value)}
          />
        </div>
        <div class="field-row">
          <div class="price-input-row">
            <input
              id="sale_price"
              type="text"
              inputmode="numeric"
              class="f-input f-input-number"
              placeholder="판매금액 (원)-예: 3,500,000"
              aria-label="판매금액 (원)"
              value={localPricing.sale_price}
              oninput={(e) => handlePriceInput('sale_price', e.currentTarget.value, isComposingEvent(e))}
              oncompositionend={(e) => handlePriceInput('sale_price', e.currentTarget.value)}
            />
            <label class="sale-only-label">
              <input
                type="checkbox"
                class="sale-only-cb"
                checked={saleOnly}
                onchange={(e) => {
                  saleOnly = e.currentTarget.checked
                  if (saleOnly) priceDisplayMode = null
                  if (saleOnly) csToast.warning('판매금액만 표시되고 대여 불가능합니다.')
                }}
              />
              <span>판매만 가능</span>
            </label>
          </div>
        </div>
      </div>
      <input type="hidden" name="price_12h" value={priceSubmitValue('price_12h')} />
      <input type="hidden" name="price_24h" value={priceSubmitValue('price_24h')} />
      <input type="hidden" name="price_monthly" value={priceSubmitValue('price_monthly')} />
      <input type="hidden" name="sale_price" value={priceSubmitValue('sale_price')} />
      <input type="hidden" name="sale_only" value={saleOnly.toString()} />
      <input type="hidden" name="price_display_mode" value={priceDisplayMode ?? ''} />

      <div class="bulk-row" class:row-disabled={saleOnly}>
        <span class="bulk-label">요금 대체 표기</span>
        <div class="opt-combo-group" role="group" aria-label="요금 대체 표기">
          {#each PRICE_DISPLAY_MODE_OPTIONS as mode (mode.value)}
            <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={priceDisplayMode === mode.value}
              aria-pressed={priceDisplayMode === mode.value} disabled={saleOnly}
              onclick={() => togglePriceMode(mode.value)}>{mode.label}</button>
          {/each}
        </div>
      </div>

      <div class="price-grid price-grid-3">
        <div class="field-row" class:row-disabled={saleOnly}>
          <input
            id="deposit_amount"
            type="text"
            inputmode="numeric"
            class="f-input f-input-number"
            placeholder="보증금 (원)-예: 500,000"
            aria-label="보증금 (원)"
            disabled={saleOnly}
            value={localPricing.deposit_amount}
            oninput={(e) => handlePriceInput('deposit_amount', e.currentTarget.value, isComposingEvent(e))}
            oncompositionend={(e) => handlePriceInput('deposit_amount', e.currentTarget.value)}
          />
        </div>
        <div class="field-row" class:row-disabled={saleOnly}>
          <input
            id="late_fee_per_hour"
            type="text"
            inputmode="numeric"
            class="f-input f-input-number"
            placeholder="연체료/시간 (원)-예: 5,000"
            aria-label="연체료/시간 (원)"
            disabled={saleOnly}
            value={localPricing.late_fee_per_hour}
            oninput={(e) => handlePriceInput('late_fee_per_hour', e.currentTarget.value, isComposingEvent(e))}
            oncompositionend={(e) => handlePriceInput('late_fee_per_hour', e.currentTarget.value)}
          />
        </div>
        <div class="field-row" class:row-disabled={saleOnly}>
          <input
            id="damage_fee_percentage"
            name="damage_fee_percentage"
            type="number"
            class="f-input"
            placeholder="파손 수수료 (%)-예: 20"
            aria-label="파손 수수료 (%)"
            min="0"
            max="100"
            step="1"
            disabled={saleOnly}
          />
        </div>
      </div>
      <input type="hidden" name="deposit_amount" value={priceSubmitValue('deposit_amount')} />
      <input type="hidden" name="late_fee_per_hour" value={priceSubmitValue('late_fee_per_hour')} />
    </section>

    <!-- ⑤ 대여 정책 -->
    <section class="form-section">
      <h2 class="section-title">⑤ 대여 정책</h2>
      <p class="section-desc">허용할 대여 조건과 방식을 설정합니다. 미선택 시 모두 허용으로 처리됩니다.</p>

      <div class="field-row">
        <span class="field-label">허용 대여 기간</span>
        {#if data.rentalPeriods.length === 0}
          <p class="no-option-msg"><a href="/cms/set/rental" class="f-link">대여 설정</a>에서 대여 기간을 등록하세요.</p>
        {:else}
          <div class="combo-rows">
            {#each data.rentalPeriods as period}
              <button
                type="button"
                class="combo-row-btn"
                class:combo-row-selected={allowedPeriodIds.includes(period.id)}
                onclick={() => toggleRentalPeriod(period.id)}
              >{period.name}</button>
            {/each}
          </div>
        {/if}
      </div>

      <div class="field-row">
        <span class="field-label">허용 대여 방식</span>
        {#if data.rentalMethods.length === 0}
          <p class="no-option-msg"><a href="/cms/set/rental" class="f-link">대여 설정</a>에서 대여 방식을 등록하세요.</p>
        {:else}
          <div class="combo-rows">
            {#each data.rentalMethods as method}
              <button
                type="button"
                class="combo-row-btn"
                class:combo-row-selected={allowedMethodIds.includes(method.id)}
                onclick={() => toggleRentalMethod(method.id)}
              >{method.name}</button>
            {/each}
          </div>
        {/if}
      </div>

      {#if data.pickupPoints.length > 0}
        <div class="field-row">
          <span class="field-label">허용 방문 지점</span>
          <div class="combo-rows">
            {#each data.pickupPoints as pt}
              <button
                type="button"
                class="combo-row-btn"
                class:combo-row-selected={allowedPickupIds.includes(pt.id)}
                onclick={() => togglePickupPoint(pt.id)}
              >
                {pt.name}
                {#if pt.address}<span class="combo-sub">{pt.address}</span>{/if}
              </button>
            {/each}
          </div>
        </div>
      {/if}

      <input type="hidden" name="allowed_period_ids" value={JSON.stringify(allowedPeriodIds)} />
      <input type="hidden" name="allowed_method_ids" value={JSON.stringify(allowedMethodIds)} />
      <input type="hidden" name="allowed_pickup_ids" value={JSON.stringify(allowedPickupIds)} />
    </section>

    <!-- ⑥ 이미지 -->
    <section class="form-section">
      <h2 class="section-title">⑥ 이미지</h2>
      <p class="section-desc">파일을 드래그하거나 클릭해 업로드하세요. 첫 번째 이미지가 대표 이미지입니다.</p>

      {#if isUploading}
        <span class="img-status uploading">업로드 중...</span>
      {:else if uploadError}
        <span class="img-status error">{uploadError}</span>
      {/if}

      {#if imageUrls.filter(Boolean).length < 8}
        <div
          class="drop-zone"
          class:drag-over={isDragging}
          class:uploading={isUploading}
          role="button"
          tabindex="0"
          aria-label="이미지 파일을 드래그하거나 클릭하여 업로드"
          ondragenter={handleDragEnter}
          ondragleave={handleDragLeave}
          ondragover={handleDragOver}
          ondrop={handleDrop}
          onclick={triggerFileInput}
          onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') triggerFileInput(e as unknown as MouseEvent) }}
        >
          <input
            bind:this={fileInputEl}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif,image/bmp"
            multiple
            style="display:none"
            onchange={handleFileSelect}
          />
          <p class="dz-text">이미지를 드래그하거나 클릭하여 업로드</p>
          <button
            type="button"
            class="dz-url-btn"
            onclick={toggleUrlInput}
            aria-label="URL로 이미지 추가"
          >+URL</button>
        </div>
      {/if}

      {#if showUrlInput}
        <div class="url-input-row">
          <input
            class="f-input url-field"
            type="text"
            placeholder="Cloudinary Public ID 또는 전체 URL"
            bind:value={urlInputVal}
            onkeydown={(e) => { if (e.key === 'Enter') addByUrl() }}
            autofocus
          />
          <button type="button" class="btn-url-add" onclick={addByUrl} disabled={!urlInputVal.trim()}>추가</button>
          <button type="button" class="btn-icon-close" onclick={(e) => { e.stopPropagation(); showUrlInput = false; urlInputVal = '' }} aria-label="URL 입력 닫기">✕</button>
        </div>
      {/if}

      {#if imageUrls.filter(Boolean).length > 0}
        <div class="img-card-grid">
          {#each imageUrls.filter(Boolean) as url, i}
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div
              class="img-card"
              class:primary={i === 0}
              class:img-card--dragging={imgDragIdx === i}
              class:img-card--over={imgOverIdx === i && imgDragIdx !== i}
              role="group"
              aria-label={`이미지 ${i + 1}${i === 0 ? ' (대표)' : ''}`}
              draggable={!isUploading}
              ondragstart={(e) => {
                if (isUploading) { e.preventDefault(); return }
                imgDragIdx = i
              }}
              ondragover={(e) => { e.preventDefault(); imgOverIdx = i }}
              ondragend={handleImgDragEnd}
            >
              <button
                type="button"
                class="img-card-view"
                onclick={() => openLightbox(url)}
                aria-label={`이미지 ${i + 1} 확대 보기`}
              >
                <img src={thumbUrl(url)} alt={`이미지 ${i + 1}`} class="img-card-thumb" loading="lazy" />
                <span class="img-card-overlay">🔍 확대</span>
              </button>
              <button
                type="button"
                class="img-card-remove"
                onclick={() => removeImage(i)}
                aria-label={`이미지 ${i + 1} 제거`}
                title="이미지 제거"
              >✕</button>
            </div>
          {/each}
        </div>
      {:else}
        <p class="empty-hint">이미지를 드래그하거나 URL을 추가하세요.</p>
      {/if}
    </section>

    <!-- ⑦ 재고 안내 -->
    <section class="form-section info-section">
      <h2 class="section-title">⑦ 실물 재고 (Asset) 등록 안내</h2>
      <div class="info-box">
        <p class="info-text">
          상품 등록 후, 실물 재고는 <strong>[재고관리]</strong> 탭에서 시리얼번호 단위로 등록합니다.
        </p>
        <p class="info-text">
          품번 자동 생성 형식: <code class="asset-code-preview">{assetCodePreview}</code>
        </p>
        <p class="info-subtext">
          CS-{selectedCombo ? comboCatCodeStr(selectedCombo.codes) : (category ? categoryCodePrefix(category) : '???')}-{'{'}YYMM{'}'}-{'{'}SEQ{'}'}  형식으로 생성됩니다.
        </p>
      </div>
    </section>

    <!-- 제출 버튼 -->
    <div class="form-actions">
      <a href="/cms/products" class="cancel-btn">취소</a>
      <button type="submit" class="submit-btn" disabled={isLoading}>
        {isLoading ? '등록 중...' : '상품 등록'}
      </button>
    </div>
  </form>

  {#if viewerOpen}
    <MediaViewer items={viewerItems} bind:index={viewerIndex} title="상품 이미지" onclose={closeLightbox} onDelete={deleteFromViewer} />
  {/if}
</div>

<style>
  .form-wrap {
    display: flex;
    flex-direction: column;
    gap: 20px;
    padding: 20px;
    overflow-y: auto;
    height: 100%;
  }

  .error-banner {
    padding: 14px 20px;
    background: rgba(255,53,53,0.08);
    border: 1px solid var(--cs-red-badge);
    border-radius: var(--cms-radius-sm);
    color: var(--cs-red-badge);
    font: var(--text-pc-body-14);
  }

  /* 폼 섹션 */
  .product-form {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  /* 새 콘텐츠 에디터(RichContentEditor) 래퍼 — 상품 상세 상품설명 탭과 동일. overflow:clip은 내부 sticky 툴바를 유지하면서 모서리만 자른다 */
  .content-editor-box {
    border: 1px solid var(--cs-lilac);
    border-radius: var(--radius-sm);
    overflow: clip;
    width: 100%;
  }

  .form-section {
    background: var(--cs-white);
    border-radius: var(--cms-radius-lg);
    padding: 28px 32px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .section-title {
    font: var(--text-pc-title-18);
    color: var(--cs-text);
    margin: 0 0 4px;
    padding-bottom: 12px;
    border-bottom: 1px solid var(--cs-lilac);
  }
  .section-desc {
    font: var(--text-pc-script-12);
    color: var(--cs-text-light);
    margin: -8px 0 0;
  }

  /* 필드 */
  .field-row {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .field-row-combo {
    gap: 10px;
  }
  /* 분류선택 행 우측 "결합상품" 콤보토글 — 2026-09-29 */
  .field-row-with-toggle {
    flex-direction: row;
    align-items: center;
    gap: 12px;
  }
  .field-row-picker-wrap {
    flex: 1;
    min-width: 0;
  }
  .bundle-toggle-btn {
    flex-shrink: 0;
  }
  /* ProductDetailPanel.svelte .opt-combo-btn과 동일 스타일(기존 CMS 콤보토글 패턴 재사용) */
  .opt-combo-btn {
    display: inline-flex; align-items: center;
    padding: 5px 12px;
    border: 1.5px solid var(--cs-lilac);
    border-radius: var(--cms-radius-md);
    background: var(--cs-white);
    font: var(--text-pc-script-12); font-weight: 500;
    color: var(--cs-text-mid);
    cursor: pointer;
    white-space: nowrap;
    transition: border-color .15s, background .15s, color .15s;
  }
  .opt-combo-btn:hover:not(.opt-combo-btn--on) {
    border-color: var(--cs-purple);
    background: rgba(59,47,138,.06);
    color: var(--cs-purple);
  }
  .opt-combo-btn--on {
    border-color: var(--cs-purple);
    background: var(--cs-purple);
    color: var(--cs-white);
    font-weight: 600;
  }
  .opt-combo-btn--on:hover {
    background: var(--cs-dark);
    border-color: var(--cs-dark);
  }
  /* 콘텐츠 에디터(상품 설명) 블록과 구성품 블록이 동일한 16px 간격으로 붙어있어
     서로 다른 입력 영역이라는 구분이 잘 안 됐음 — 위쪽에 여백을 추가로 확보 */
  .field-row-separated {
    margin-top: var(--spacing-8);
    padding-top: var(--spacing-6);
    border-top: 1px solid var(--cs-lilac);
  }
  .field-label {
    font: var(--text-pc-body-14);
    color: var(--cs-text-dark);
    display: flex;
    align-items: baseline;
    gap: 6px;
  }
  .required { color: var(--cs-red-badge); font: var(--text-pc-script-12); }
  .field-hint {
    font: var(--text-pc-script-12);
    color: var(--cs-text-light);
    font-weight: 400;
  }

  .f-input {
    background: var(--cs-surface-gray);
    border: none;
    border-radius: var(--cms-radius-sm);
    padding: 12px 16px;
    font: var(--text-pc-body-14);
    color: var(--cs-text);
    width: 100%;
    box-sizing: border-box;
  }
  .f-input::placeholder { color: var(--cs-text-placeholder); }
  .f-input:focus { outline: 2px solid var(--cs-focus-ring); outline-offset: -2px; }
  /* 금액 입력은 숫자 정렬 관례상 우측 정렬(ProductDetailPanel.svelte .il-number와 동일 원칙) */
  .f-input-number { text-align: right; }
  .f-select { cursor: pointer; }
  .f-textarea { resize: vertical; min-height: 100px; }

  /* 토글 */
  .toggle-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--spacing-6);
  }
  .toggle-wrap {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 44px;
  }
  .toggle-wrap-secondary {
    padding-left: var(--spacing-6);
    border-left: 1px solid var(--cs-lilac);
  }
  .toggle-sublabel {
    font: var(--text-pc-body-14);
    color: var(--cs-text-dark);
  }
  .toggle-btn {
    position: relative;
    width: 48px;
    height: 28px;
    border: none;
    border-radius: 14px;
    background: var(--cs-surface-gray);
    cursor: pointer;
    transition: background 0.2s;
    flex-shrink: 0;
  }
  .toggle-btn.on { background: var(--cs-purple); }
  .toggle-knob {
    position: absolute;
    top: 4px;
    left: 4px;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: var(--cs-white);
    transition: transform 0.2s;
    box-shadow: 0 1px 3px rgba(0,0,0,0.2);
  }
  .toggle-btn.on .toggle-knob { transform: translateX(20px); }
  .toggle-label {
    font: var(--text-pc-body-14);
    color: var(--cs-text-dark);
  }

  /* 스펙 */
  .spec-list { display: flex; flex-direction: column; gap: 8px; }
  .spec-row { display: flex; gap: 8px; align-items: center; }
  .spec-key { flex: 2; }
  .spec-val { flex: 3; }

  /* 가격 그리드 */
  .price-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
  }
  .price-grid-3 { grid-template-columns: 1fr 1fr 1fr; }

  .price-input-row {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .price-input-row .f-input { flex: 1; min-width: 0; }
  .sale-only-label {
    display: flex;
    align-items: center;
    gap: 5px;
    flex-shrink: 0;
    cursor: pointer;
    white-space: nowrap;
    font: var(--text-pc-script-12);
    color: var(--cs-text-mid);
    user-select: none;
  }
  .sale-only-cb {
    accent-color: var(--cs-purple);
    width: 14px;
    height: 14px;
    cursor: pointer;
  }
  .row-disabled { opacity: 0.45; }

  /* 이미지 업로드 */
  .img-status {
    display: inline-flex; align-items: center;
    padding: 4px 12px; border-radius: var(--radius-full);
    font: var(--text-pc-script-12); margin-bottom: 4px;
  }
  .img-status.uploading { background: rgba(59,47,138,0.08); color: var(--cs-purple); }
  .img-status.error { background: rgba(255,53,53,0.08); color: var(--cs-red-badge); }

  .drop-zone {
    display: flex; flex-direction: row; align-items: center; justify-content: center;
    gap: 10px; min-height: 48px;
    border: 2px dashed var(--cs-border); border-radius: var(--cms-radius-md);
    background: var(--cs-surface-gray);
    cursor: pointer; padding: 10px 20px;
    transition: border-color 0.15s, background 0.15s; user-select: none;
  }
  .drop-zone:hover, .drop-zone:focus-visible {
    border-color: var(--cs-purple); background: rgba(59,47,138,0.04); outline: none;
  }
  .drop-zone.drag-over { border-color: var(--cs-purple); background: rgba(59,47,138,0.08); transform: scale(1.01); }
  .drop-zone.uploading { pointer-events: none; opacity: 0.6; }
  .dz-text { font: var(--text-pc-body-14); color: var(--cs-text-mid); margin: 0; }
  .dz-url-btn {
    background: transparent; border: 1px solid var(--cs-border); border-radius: var(--radius-full);
    color: var(--cs-text-mid); font: var(--text-pc-script-12); padding: 4px 14px;
    cursor: pointer; min-height: 28px; transition: border-color 0.12s, color 0.12s;
  }
  .dz-url-btn:hover { border-color: var(--cs-purple); color: var(--cs-purple); }

  .url-input-row { display: flex; align-items: center; gap: 8px; }
  .url-field { flex: 1; }
  .btn-url-add {
    padding: 8px 16px; background: var(--cs-purple); color: var(--cs-white);
    border: none; border-radius: var(--radius-sm); font: var(--text-pc-script-12);
    cursor: pointer; min-height: 36px; white-space: nowrap; transition: background 0.12s;
  }
  .btn-url-add:hover { background: var(--cs-purple-hover); }
  .btn-url-add:disabled { background: var(--cs-disabled-button); cursor: not-allowed; }
  .btn-icon-close {
    width: 32px; height: 32px; border: none; background: transparent; color: var(--cs-text-light);
    border-radius: var(--radius-sm); cursor: pointer; min-height: 32px;
    transition: background 0.12s, color 0.12s;
  }
  .btn-icon-close:hover { background: rgba(255,53,53,0.08); color: var(--cs-red-badge); }

  .img-card-grid { display: flex; flex-wrap: wrap; gap: 10px; }
  .img-card { position: relative; width: 120px; height: 90px; border-radius: var(--radius-sm); }
  .img-card-view {
    display: block; width: 100%; height: 100%;
    border: none; background: transparent; padding: 0;
    cursor: pointer; border-radius: var(--radius-sm); overflow: hidden; position: relative;
  }
  .img-card-thumb { width: 100%; height: 100%; object-fit: cover; display: block; transition: opacity 0.15s; }
  .img-card-overlay {
    position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
    background: rgba(0,0,0,0.35); color: white; font-size: 18px;
    opacity: 0; transition: opacity 0.15s; border-radius: var(--radius-sm);
  }
  .img-card-view:hover .img-card-overlay { opacity: 1; }
  .img-card-view:hover .img-card-thumb { opacity: 0.85; }
  .img-card-remove {
    position: absolute; top: -8px; right: -8px;
    width: 24px; height: 24px; border-radius: 50%;
    border: none; background: var(--cs-surface-gray); color: var(--cs-text-mid);
    font-size: 12px; cursor: pointer; display: flex; align-items: center; justify-content: center;
    opacity: 0; transition: opacity 0.15s, background 0.12s;
    box-shadow: 0 1px 3px rgba(0,0,0,0.2);
  }
  .img-card:hover .img-card-remove { opacity: 1; }
  .img-card-remove:hover { background: var(--cs-red-badge); color: var(--cs-white); }
  .img-card.primary { outline: 3px solid var(--cs-purple); outline-offset: -1px; }

  /* 이미지 그리드 드래그 피드백 */
  .img-card[draggable="true"] { cursor: grab; }
  .img-card[draggable="true"]:active { cursor: grabbing; }
  .img-card--dragging { opacity: 0.4; }
  .img-card--over {
    background: color-mix(in srgb, var(--cs-purple) 6%, transparent);
    outline: 2px dashed var(--cs-purple);
    outline-offset: -2px;
  }

  .empty-hint { font: var(--text-pc-script-12); color: var(--cs-text-light); margin: 0; }


  /* 공통 버튼 (스펙 행 삭제 / 스펙 항목 추가) */
  .remove-btn {
    flex-shrink: 0;
    width: 36px; height: 36px;
    border: none; border-radius: var(--radius-sm);
    background: var(--cs-surface-gray); color: var(--cs-text-mid);
    cursor: pointer; font: var(--text-pc-script-12);
    transition: background 0.12s, color 0.12s;
  }
  .remove-btn:hover:not(:disabled) { background: rgba(255,53,53,0.1); color: var(--cs-red-badge); }
  .remove-btn:disabled { opacity: 0.35; cursor: not-allowed; }
  .add-btn {
    align-self: flex-start;
    padding: 8px 16px;
    border: 1.5px dashed rgba(59,47,138,0.25);
    border-radius: var(--radius-md);
    background: transparent;
    color: var(--cs-purple);
    font: var(--text-pc-body-14);
    cursor: pointer;
    min-height: 44px;
    transition: background 0.12s, border-color 0.12s;
  }
  .add-btn:hover { background: var(--cs-lilac); border-color: var(--cs-purple); }

  /* 안내 섹션 */
  .info-section { background: var(--cs-lilac); }
  .info-box {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 16px 20px;
    background: white;
    border-radius: var(--cms-radius-sm);
    border-left: 3px solid var(--cs-purple);
  }
  .info-text {
    font: var(--text-pc-body-14);
    color: var(--cs-text-dark);
    margin: 0;
  }
  .info-subtext {
    font: var(--text-pc-script-12);
    color: var(--cs-text-light);
    margin: 0;
  }
  /* 등록 전 반드시 확인해야 하는 실제 채번 구조라 시인성을 2배로 키움
     (font: --text-pc-script-12 12px → --text-pc-htitle-25 25px, padding도 비례 확대) */
  .asset-code-preview {
    display: inline-block;
    padding: 4px 16px;
    background: var(--cs-dark);
    color: var(--cs-orange);
    border-radius: var(--radius-sm);
    font: var(--text-pc-htitle-25);
    letter-spacing: 0.5px;
  }

  /* 폼 액션 버튼 */
  .form-actions {
    display: flex;
    gap: 10px;
    justify-content: flex-end;
    padding: 8px 0 20px;
  }
  .cancel-btn {
    display: inline-flex;
    align-items: center;
    height: 50px;
    padding: 0 28px;
    border-radius: var(--radius-xl);
    background: var(--cs-surface-gray);
    color: var(--cs-text-dark);
    text-decoration: none;
    font: var(--text-pc-body-14);
    transition: background 0.12s;
  }
  .cancel-btn:hover { background: var(--cs-purple-op10); }
  .submit-btn {
    height: 50px;
    padding: 0 36px;
    border: none;
    border-radius: var(--radius-xl);
    background: var(--cs-purple);
    color: var(--cs-white);
    font: var(--text-pc-body-14);
    cursor: pointer;
    transition: background 0.12s;
  }
  .submit-btn:hover:not(:disabled) { background: var(--cs-purple-hover); }
  .submit-btn:disabled { background: var(--cs-disabled-button); cursor: not-allowed; }

  /* ─── 옵션상품 섹션 ──────────────────────────────────────── */
  .option-search-row {
    display: flex;
    gap: 10px;
    align-items: flex-start;
  }
  .option-search-field {
    flex: 1;
    min-width: 0;
  }
  .option-search-input { width: 100%; }
  .btn-search {
    flex-shrink: 0;
    height: 44px;
    padding: 0 20px;
    border: 1.5px solid var(--cs-purple);
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--cs-purple);
    font: var(--text-pc-body-14);
    cursor: pointer;
    white-space: nowrap;
    transition: background 0.12s;
  }
  .btn-search:hover:not(:disabled) { background: rgba(59,47,138,0.06); }
  .btn-search:disabled { opacity: 0.5; cursor: not-allowed; }

  /* 모달 */
  .option-modal-backdrop {
    position: fixed;
    inset: 0;
    z-index: 200;
    background: rgba(16,11,50,0.45);
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .option-modal {
    background: var(--cs-white);
    border-radius: var(--cms-radius-lg);
    padding: 24px 28px;
    width: 560px;
    max-width: calc(100vw - 40px);
    max-height: 70vh;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .option-modal-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .option-modal-title {
    font: var(--text-pc-title-16);
    color: var(--cs-text);
    margin: 0;
  }
  .option-modal-close {
    width: 32px;
    height: 32px;
    border: none;
    border-radius: var(--radius-sm);
    background: var(--cs-surface-gray);
    color: var(--cs-text-mid);
    cursor: pointer;
    font: var(--text-pc-script-12);
    transition: background 0.12s;
  }
  .option-modal-close:hover { background: rgba(255,53,53,0.1); color: var(--cs-red-badge); }
  .option-modal-empty {
    font: var(--text-pc-body-14);
    color: var(--cs-text-light);
    margin: 0;
    padding: 20px 0;
    text-align: center;
  }
  .option-result-list {
    list-style: none;
    padding: 0;
    margin: 0;
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .option-result-item {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 12px;
    border-radius: var(--cms-radius-sm);
    background: var(--cs-surface-gray);
  }
  .option-result-thumb {
    width: 56px;
    height: 42px;
    object-fit: cover;
    border-radius: var(--radius-sm);
    flex-shrink: 0;
  }
  .option-result-thumb--empty {
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--cs-lilac);
    font: var(--text-pc-descript-10);
    color: var(--cs-text-light);
  }
  .option-result-info { flex: 1; min-width: 0; }
  .option-result-name {
    font: var(--text-pc-body-14);
    color: var(--cs-text);
    margin: 0 0 2px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .option-result-meta {
    font: var(--text-pc-script-12);
    color: var(--cs-text-mid);
    margin: 0 0 2px;
  }
  .btn-detail-link {
    display: inline-flex;
    align-items: center;
    font: var(--text-pc-script-12);
    color: var(--cs-purple);
    text-decoration: none;
  }
  .btn-detail-link:hover { color: var(--cs-purple-hover); text-decoration: underline; }
  .btn-add-option {
    flex-shrink: 0;
    height: 36px;
    padding: 0 14px;
    border: none;
    border-radius: var(--radius-sm);
    background: var(--cs-purple);
    color: var(--cs-white);
    font: var(--text-pc-script-12);
    cursor: pointer;
    transition: background 0.12s;
  }
  .btn-add-option:hover { background: var(--cs-purple-hover); }

  /* 일괄 적용 행 */
  .bulk-row {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 14px;
    background: rgba(59,47,138,0.04);
    border-radius: var(--cms-radius-sm);
    flex-wrap: wrap;
  }
  .bulk-label {
    font: var(--text-pc-body-14);
    color: var(--cs-text-mid);
    white-space: nowrap;
    flex-shrink: 0;
  }
  /* 옵션 설정 버튼형 콤보 — ProductDetailPanel.svelte 옵션상품 탭의 .opt-combo-btn 과 동일 스펙 */
  .opt-combo-group { display: flex; flex-wrap: wrap; gap: 6px; flex: 1; }
  .opt-combo-btn {
    display: inline-flex; align-items: center;
    padding: 5px 12px;
    border: 1.5px solid var(--cs-lilac);
    border-radius: var(--cms-radius-md);
    background: var(--cs-white);
    font: var(--text-pc-script-12); font-weight: 500;
    color: var(--cs-text-mid);
    cursor: pointer;
    white-space: nowrap;
    transition: border-color .15s, background .15s, color .15s;
  }
  .opt-combo-btn:hover:not(.opt-combo-btn--on) {
    border-color: var(--cs-purple);
    background: rgba(59,47,138,.06);
    color: var(--cs-purple);
  }
  .opt-combo-btn--on {
    border-color: var(--cs-purple);
    background: var(--cs-purple);
    color: var(--cs-white);
    font-weight: 600;
  }
  .opt-combo-btn--on:hover {
    background: var(--cs-dark);
    border-color: var(--cs-dark);
  }
  .btn-bulk-apply {
    margin-left: auto;
    height: 36px;
    padding: 0 16px;
    border: 1.5px solid var(--cs-purple);
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--cs-purple);
    font: var(--text-pc-script-12);
    cursor: pointer;
    transition: background 0.12s;
  }
  .btn-bulk-apply:hover { background: rgba(59,47,138,0.08); }

  /* 선택된 옵션 카드 — CmsDragList에 class prop으로 전달된 문자열은 그 컴포넌트 자신의
     스코프 해시를 받으므로 스코프된 셀렉터로는 매치되지 않아 :global 필수
     (ProductDetailPanel.svelte 동일 결함, 2026-09-29 Stephen 제보로 발견·수정) */
  :global(.selected-option-list) {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .selected-option-card {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px 14px;
    background: var(--cs-white);
    border: 1px solid var(--cs-border);
    border-radius: var(--cms-radius-md);
  }
  .selected-option-thumb {
    width: 64px;
    height: 48px;
    object-fit: cover;
    border-radius: var(--radius-sm);
    flex-shrink: 0;
  }
  .selected-option-thumb--empty {
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--cs-surface-gray);
    font: var(--text-pc-descript-10);
    color: var(--cs-text-light);
  }
  /* 구성품이 있는 카드: ✕ 를 위로 올리고 그 아래에 펼침 화살표를 둔다(✕ 36px 기준 가운데 정렬) */
  .selected-option-card--parts {
    position: relative;
    align-items: flex-start;
    min-height: 106px;
    --bct-icon-top: 55px;
    --bct-icon-right: 16.5px;
    --bct-icon-shift: 0;
    --bct-list-gap: 8px;
  }
  .selected-option-info { flex: 1; min-width: 0; }
  .selected-option-name {
    font: var(--text-pc-body-14);
    color: var(--cs-text);
    margin: 0 0 2px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .selected-option-meta {
    font: var(--text-pc-script-12);
    color: var(--cs-text-mid);
    margin: 0 0 6px;
  }
  .selected-option-cbs {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .no-option-msg {
    font: var(--text-pc-body-14);
    color: var(--cs-text-light);
    margin: 0;
    padding: 16px 0;
  }

  @media (max-width: 640px) {
    .form-section { padding: 20px 16px; }
    .price-grid { grid-template-columns: 1fr; }
    .price-grid-3 { grid-template-columns: 1fr; }
    .bulk-row { flex-wrap: wrap; }
  }

  /* ── 카테고리 콤보 선택 ─────────────────────────────────────────── */
  .combo-rows {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 4px;
  }
  .combo-row-btn {
    display: inline-flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
    padding: 8px 14px;
    border: 1.5px solid #ECEBF4;
    border-radius: var(--radius-sm);
    background: var(--cs-white);
    cursor: pointer;
    transition: border-color 0.12s, background 0.12s;
    min-height: 44px;
  }
  .combo-row-btn:hover { border-color: rgba(59,47,138,0.35); background: rgba(59,47,138,0.04); }
  .combo-row-selected { border-color: var(--cs-purple) !important; background: var(--cs-purple-op10) !important; }
  .combo-sub { display: block; font: var(--text-pc-script-12); color: var(--cs-text-mid); margin-top: 2px; }

  .combo-name-label {
    font: var(--text-pc-descript-10);
    color: var(--cs-text-light);
    line-height: 1.2;
    align-self: flex-start;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .combo-row-chips {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px 6px;
  }

  .combo-prefix-chip {
    padding: 2px 7px;
    background: var(--cs-dark);
    color: var(--cs-white);
    border-radius: 4px;
    font: var(--text-pc-body-14);
    font-weight: 700;
    letter-spacing: 0.04em;
    font-family: 'Courier New', monospace;
  }
  .combo-row-selected .combo-prefix-chip {
    background: var(--cs-purple-dark);
  }
  .combo-chips { display: flex; align-items: center; gap: 4px; }
  .combo-chip {
    padding: 2px 7px;
    background: var(--cs-lilac);
    color: var(--cs-purple-dark);
    border-radius: 4px;
    font: var(--text-pc-body-14);
    font-weight: 700;
    letter-spacing: 0.01em;
  }
  .combo-row-selected .combo-chip {
    background: var(--cs-purple);
    color: var(--cs-white);
  }
  .combo-sep { color: var(--cs-text-light); font-size: 11px; }
  .combo-meta-chip {
    padding: 2px 7px;
    border-radius: 4px;
    font: var(--text-pc-script-12);
    font-weight: 600;
    font-family: 'Courier New', monospace;
    letter-spacing: 0.02em;
  }
  .combo-ym-chip {
    color: var(--cs-text-dark);
    background: var(--cs-surface-gray);
  }
  .combo-seq-chip {
    color: var(--cs-purple-dark);
    background: rgba(59, 47, 138, 0.08);
  }
  .combo-row-selected .combo-ym-chip {
    color: var(--cs-purple-dark);
    background: rgba(59, 47, 138, 0.12);
  }
  .combo-row-selected .combo-seq-chip {
    color: var(--cs-white);
    background: var(--cs-purple);
  }
  .combo-empty { font: var(--text-pc-script-12); color: var(--cs-text-light); margin: 4px 0 0; }
</style>
