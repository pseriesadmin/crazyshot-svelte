<script lang="ts">
  import { PRICE_DISPLAY_MODE_OPTIONS, priceDisplayModeError, type PriceDisplayMode } from '$lib/utils/priceDisplayMode'
  import { onDestroy, untrack } from 'svelte'
  import { enhance, applyAction, deserialize } from '$app/forms'
  import { invalidateAll } from '$app/navigation'
  import type { ActionResult } from '@sveltejs/kit'
  import { resizeProductImage } from '$lib/utils/imageResize'
  import { csToast } from '$lib/utils/toast'
  import { createDeleteSafetyToast } from '$lib/utils/deleteSafetyToast.svelte'
  import { baseCodeDisplay } from '$lib/utils/baseCodeDisplay'
  import { supabase } from '$lib/services/supabase'
  import { parseCardKeywords } from '$lib/utils/cardKeywords'
  import { resolveInitialTab } from '$lib/utils/productPanelTab'
  import RichContentEditor from '$lib/components/editor/RichContentEditor.svelte'
  import type { ContentBlock } from '$lib/types/content-editor'
  import CmsSimilarNameInput from '$lib/components/cms/CmsSimilarNameInput.svelte'
  import CmsDragList from '$lib/components/cms/CmsDragList.svelte'
  import BundleComponentToggle from '$lib/components/products/BundleComponentToggle.svelte'
  import { fetchBundleComponents, fetchEmptyBundleIds } from '$lib/utils/bundleComponentsClient'
  import type { BundleComponentView } from '$lib/types/bundleComponent'
  import MediaViewer from '$lib/components/common/MediaViewer.svelte'
  import { isLiveMobileSrc, isSoloMobileSrc, newSoloSrc, orderedMobileSrcs } from '$lib/utils/mobileImages'
  import ProductManualsEditor from '$lib/components/cms/ProductManualsEditor.svelte'
  import { normalizeManualFiles, type ProductManualFile } from '$lib/utils/productManuals'
  import { productSearchOrFilter } from '$lib/utils/similarNameSuggest'
  import { fetchSuggestedProductIds, orderByIds } from '$lib/utils/cmsPickerSearch'
  import { buildProductQrPayload, renderQrToCanvas, downloadQrWithLabel } from '$lib/utils/qrIssue'
  import { normalizeKeyValueList, serializeKeyValueList } from '$lib/utils/keyValueList'
  import type { SimilarNameItem } from '$lib/types/cms-similar-name'

  interface PriceRule {
    duration_type: string
    price: number
    deposit_amount: number | null
    late_fee_per_hour: number | null
    damage_fee_percentage: number | null
  }

  interface AssetDetail {
    id: string
    asset_code: string | null
    serial_number: string | null
    status: string
    condition_notes: string | null
    warehouse_location: string | null
    label_image_url: string | null
    ocr_raw_text: string | null
  }

  interface RentalOption   { id: string; name: string; display_order: number }
  interface PickupPointOpt { id: string; name: string; address: string }

  /** 모바일 전용 이미지 — src=PC 이미지 주소, url=모바일 large 주소, primary=모바일 대표(헤더 첫 장) */
  interface MobileImage { src: string; url: string; enabled?: boolean; primary?: boolean }

  interface ProductDetail {
    id: string
    category: string
    name: string
    slug: string
    product_code?: string | null
    code_series?: Record<string, unknown> | null
    brand: string | null
    description: string | null
    product_caption: string | null
    image_urls: string[]
        mobile_images?: MobileImage[] | null
    parent_product_id?: string | null
    specifications: { key: string; value: string }[] | Record<string, string> | null
    components?: { key: string; value: string }[] | Record<string, string> | null
    is_active: boolean
    created_at: string
    qr_payload: string | null
    sale_price: number | null
    sale_only: boolean
    price_display_mode?: PriceDisplayMode | null
    option_only: boolean
    option_only_unlinked?: boolean
    // 2026-09-29 정책: "결합상품" 분류는 등록 시점에만 결정·영구 고정 — '결합상품' 탭은
    // 이 값이 true인 상품에만 노출된다(TABS derived 참고). 기존 단일상품에 결합상품을
    // 추가해 사후 전환하는 것은 금지.
    is_bundle_product?: boolean
    assetCount: number
    price12h: number | null
    price24h: number | null
    assets?: AssetDetail[]
    content_blocks?: unknown
    keywords?: unknown
    card_keywords?: unknown
    manual_files?: unknown
    option_links?: unknown
    option_bundle_components?: Record<string, BundleComponentView[]>
    bundle_links?: unknown
    bundleLinksError?: boolean
    allowed_period_ids?: string[]
    allowed_method_ids?: string[]
    allowed_pickup_ids?: string[]
    shipping_round_trip?: boolean
    shipping_delivery?: boolean
    shipping_return?: boolean
    // 2026-08-25: "코드 재반영" 재설계(products.md §2-11) — 이 부모가 자신보다 먼저 생성된
    // 다른 활성 부모와 완전히 동일한 1단 계층 code_series를 공유하는 후발 중복일 때만 true.
    hasOlderDuplicateCode?: boolean
    categoryComboItems?: Array<{
      combo_row_id: string
      combo_name: string | null
      combo_keywords: string[]
      group_id: string
      group_name: string
      code_preview: string
    }>
  }

  interface InventoryUnit {
    id: string
    name: string
    product_code: string | null
    is_active: boolean
    price_rules: Array<{ duration_type: string; price: number }>
  }

  interface ShippingSettings {
    enable_round_trip: boolean
    round_trip_fee: number | null
    enable_delivery: boolean
    delivery_fee: number | null
    enable_return: boolean
    return_fee: number | null
    shipping_guide: string
  }

  interface RentalStatusBucket {
    holding: number    // 예약중: hold
    outgoing: number   // 반출중: confirmed, shipped
    renting: number    // 대여중: in_use
    returning: number  // 반납중: return_requested
    returned: number   // 반납완료: returned, completed
  }

  interface Props {
    product: ProductDetail
    priceRules: PriceRule[]
    categories: Array<{ value: string; label: string; categoryCode?: string | null }>
    categoryLabel: string
    initialTab?: string | null
    inventoryList?: InventoryUnit[]
    partnerComboItems?: Array<{
      combo_row_id: string
      combo_name: string | null
      combo_keywords: string[]
      group_id: string
      group_name: string
      code_preview: string
      has_parent_seq: boolean
      duplicate_parent_code: boolean
    }>
    // 카테고리 키(default_category) → 그 카테고리의 코드조합 전체 — "새 상품으로 복제 + 자동 생성"의 필수 선택 목록
    categoryComboMap?: Record<string, Array<{
      combo_row_id: string
      combo_name: string | null
      combo_keywords: string[]
      group_id: string
      group_name: string
      code_preview: string
      has_parent_seq: boolean
      duplicate_parent_code: boolean
    }>>
    rentalPeriods?: RentalOption[]
    rentalMethods?: RentalOption[]
    pickupPoints?: PickupPointOpt[]
    shippingSettings?: ShippingSettings | null
    rentalStatusCounts?: RentalStatusBucket | null
    tabs?: TabKey[]  // 미지정 시 전체 탭 노출. 지정 시 해당 탭만 탭바에 표시(이력관리 전용 화면 등)
    onclose: () => void
    // '빠른 재고 등록' 성공 시 생성된 자식 상품 id 목록 — 부모(+page.svelte)가 QR 노출 영역에 자동 반영
    oninventorycreated?: (ids: string[], sourceProductId: string) => void
    // PANEL-CLOSE-1: 탭 저장(기본정보/가격정책/대여정책/상품설명/구성품/사양/옵션상품/결합상품/이미지)이
    // 성공할 때마다 호출 — invalidateAll()의 재조회가 얕은 라우팅(shallow routing)으로 열린 상세패널의
    // ?selected= 쿼리를 프로덕션 네트워크 지연 조건에서 간헐적으로 누락시켜 패널이 닫힌 목록 상태로
    // 보이는 결함(2026-09-28 Stephen 프로덕션 재현 확인)이 있어, 부모(+page.svelte)가 이 콜백을 받아
    // /cms/products/{id}/detail 전용 엔드포인트(쿼리 없이 라우트 파라미터만 사용 — 이 결함의 영향을
    // 받지 않음)로 직접 재조회해 패널을 다시 확실히 채운다.
    onsectionsaved?: (productId: string) => void
  }

  let { product, priceRules, categories, categoryLabel, initialTab = null, inventoryList = [], partnerComboItems = [], categoryComboMap = {}, rentalPeriods = [], rentalMethods = [], pickupPoints = [], shippingSettings = null, rentalStatusCounts = null, tabs: tabsFilter, onclose, oninventorycreated, onsectionsaved }: Props = $props()


  // 카테고리 레이블 맵 (picker용)
  const CATEGORY_LABEL = $derived(
    Object.fromEntries(categories.map(c => [c.value, c.label]))
  )

  type TabKey = 'basic' | 'options' | 'bundles' | 'pricing' | 'rental' | 'content' | 'components' | 'images' | 'specs' | 'history'
  const validTabs: TabKey[] = ['basic', 'options', 'bundles', 'pricing', 'rental', 'content', 'components', 'images', 'specs', 'history']
  // 자식(재고) 상품은 나머지 8개 탭이 부모와 동일한 내용을 읽기전용으로 중복 노출할 뿐이라
  // 실질 정보가 없음 — history 탭으로 고정 진입
  // 2026-09-29 정책: ?tab=bundles로 직접 진입해도 결합상품 미분류 상품에는 그 탭 내용이 열리지 않게 함(TABS derived의 탭바 숨김과 동일 기준 — URL 우회 방지)
  // 판정은 productPanelTab.ts(시험 있음)
  const parsedInitialTab = resolveInitialTab<TabKey>({
    parentProductId: product.parent_product_id,
    initialTab,
    tabsFilter,
    isBundleProduct: product.is_bundle_product,
    validTabs,
  }) as TabKey
  let activeTab = $state<TabKey>(parsedInitialTab)
  // 자식 상품(빠른재고등록 생성) 여부 — history 탭만 수정 허용, 나머지 읽기 전용
  const isChildProduct = $derived(!!product.parent_product_id)
  // 탭 상태는 마운트 시 1회 정해진다 — 목록 화면이 {#key 실제 상품 id} 와 isPanelDataFor 로 '자기 데이터가 도착한 뒤에만' 마운트하므로
  // 이 패널이 다른 상품 데이터로 먼저 열려 탭이 틀어지는 경로는 없다(별도 방어 효과를 두지 않는다 — 2026-11-16).
  // 부모 상품이면서 자식(인벤토리)이 1개 이상인 경우 — 이력 탭을 집계 모드로 표시
  const isAggregatedMode = $derived(!isChildProduct && inventoryList.length > 0)

  // 자식 상품 읽기전용 탭 — 입력요소 포커스 시 토스트 경고 + 즉시 블러(수정 차단)
  function blockChildInputFocus(e: FocusEvent) {
    if (!isChildProduct) return
    const target = e.target as HTMLElement | null
    if (!target) return
    const tag = target.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) {
      target.blur()
      csToast.warning('대표 상품정보에서 수정하세요.')
    }
  }
  let canvasEl = $state<HTMLCanvasElement | null>(null)
  let isSaving = $state(false)
  let showCategoryPicker = $state(false)
  let catPickerRef: HTMLDivElement | null = null

  function toggleCategoryPicker() {
    showCategoryPicker = !showCategoryPicker
  }

  // ── 기본정보 로컬 상태 ──────────────────────────────────────
  let localBasic = $state({
    name: product.name,
    brand: product.brand ?? '',
    caption: product.product_caption ?? '',
    is_active: product.is_active,
    option_only: product.option_only,
    category: product.category,
  })
  const isDirtyBasic = $derived(
    localBasic.name !== product.name ||
    localBasic.brand !== (product.brand ?? '') ||
    localBasic.caption !== (product.product_caption ?? '') ||
    localBasic.is_active !== product.is_active ||
    localBasic.option_only !== product.option_only ||
    localBasic.category !== product.category
  )

  // ── 슬러그 (별도 section_type='slug' 저장) ─────────────────
  let localSlug = $state(product.slug)
  const isDirtySlug = $derived(localSlug !== product.slug)

  // ── 가격 포맷 헬퍼 (천단위 콤마) ───────────────────────────
  function fmtPriceStr(val: number | null | undefined): string {
    // PRICE-ZERO-1: `!val`는 0을 falsy로 취급해 실제로 저장된 0원(예: 월간요금 미사용,
    // 보증금 0원)이 빈칸(placeholder "0")으로 표시돼 "이미 0이 들어있는지 비어있는지"를
    // 구분할 수 없었다(+page.server.ts BND-9와 동일한 falsy-zero 버그 클래스,
    // 2026-09-28 "가격정책 탭 저장 불가" 제보 조사 중 발견) — null/undefined만 빈 문자열,
    // 0을 포함한 그 외 숫자는 그대로 문자열화한다.
    if (val === null || val === undefined) return ''
    return val.toLocaleString('ko-KR')
  }

  // Svelte의 oninput 타입은 plain Event라 isComposing이 없다 — as InputEvent 직접 캐스팅은
  // core-rules.md "as unknown as T 금지" 규칙에 걸려 타입 가드 함수로 우회한다.
  function isComposingEvent(e: Event): boolean {
    return 'isComposing' in e && Boolean((e as unknown as { isComposing?: boolean }).isComposing)
  }

  // IME-SAFE-INPUT(core-rules.md): 한글 등 조합 중(e.isComposing)에는 값을 건드리지 않고,
  // 조합이 끝난 뒤(oncompositionend) 다시 한 번 걸러낸다 — 그렇지 않으면 조합 중 강제로
  // value를 초기화할 때 브라우저 IME 오버레이와 충돌해 "가다나" 같은 비숫자 텍스트가
  // 필터링되지 않고 그대로 화면에 남는 사례가 있었다(2026-08-31 실사용 중 발견).
  function handlePriceInput(field: keyof typeof localPricing, raw: string, isComposing = false) {
    if (isComposing) return
    const digits = raw.replace(/[^0-9]/g, '')
    if (!digits) { localPricing[field] = ''; return }
    localPricing[field] = parseInt(digits, 10).toLocaleString('ko-KR')
  }

  // ── 가격정책 로컬 상태 ──────────────────────────────────────
  let localPricing = $state({
    price_12h:            fmtPriceStr(priceRules.find(r => r.duration_type === '12h')?.price),
    price_24h:            fmtPriceStr(priceRules.find(r => r.duration_type === '24h')?.price),
    price_monthly:        fmtPriceStr(priceRules.find(r => r.duration_type === 'monthly')?.price),
    deposit_amount:       fmtPriceStr(priceRules.find(r => r.duration_type === '24h')?.deposit_amount),
    late_fee_per_hour:    fmtPriceStr(priceRules.find(r => r.duration_type === '24h')?.late_fee_per_hour),
    damage_fee_percentage:String(priceRules.find(r => r.duration_type === '24h')?.damage_fee_percentage ?? ''),
    sale_price:           fmtPriceStr(product.sale_price),
  })
  let localSaleOnly = $state(product.sale_only ?? false)
  let localPriceMode = $state<PriceDisplayMode | null>(product.price_display_mode ?? null)

  function togglePriceMode(mode: PriceDisplayMode) {
    if (localPriceMode === mode) { localPriceMode = null; return }
    const toNumber = (v: string) => Number(v.replace(/,/g, '')) || null
    const message = priceDisplayModeError(mode, {
      price12h: toNumber(localPricing.price_12h), price24h: toNumber(localPricing.price_24h), saleOnly: localSaleOnly,
    })
    if (message) { csToast.warning(message); return }
    localPriceMode = mode
  }

  // $derived: priceRules/product prop 변경 시(저장 후 invalidateAll) 자동 재계산 → isDirtyPricing 초기화
  const origPricing = $derived({
    price_12h:            fmtPriceStr(priceRules.find(r => r.duration_type === '12h')?.price),
    price_24h:            fmtPriceStr(priceRules.find(r => r.duration_type === '24h')?.price),
    price_monthly:        fmtPriceStr(priceRules.find(r => r.duration_type === 'monthly')?.price),
    deposit_amount:       fmtPriceStr(priceRules.find(r => r.duration_type === '24h')?.deposit_amount),
    late_fee_per_hour:    fmtPriceStr(priceRules.find(r => r.duration_type === '24h')?.late_fee_per_hour),
    damage_fee_percentage:String(priceRules.find(r => r.duration_type === '24h')?.damage_fee_percentage ?? ''),
    sale_price:           fmtPriceStr(product.sale_price),
  })
  const origSaleOnly = $derived(product.sale_only ?? false)
  const origPriceMode = $derived(product.price_display_mode ?? null)
  const isDirtyPricing = $derived(
    localPricing.price_12h             !== origPricing.price_12h ||
    localPricing.price_24h             !== origPricing.price_24h ||
    localPricing.price_monthly         !== origPricing.price_monthly ||
    localPricing.deposit_amount        !== origPricing.deposit_amount ||
    localPricing.late_fee_per_hour     !== origPricing.late_fee_per_hour ||
    // M-1(2026-08-31 감사 발견): damage_fee_percentage는 type="number" bind:value라
    // 사용자가 값을 건드리면 런타임 타입이 string→number로 바뀌는데 origPricing은 항상
    // String()이라 저장 후에도 !==가 영구 true가 될 수 있었다 — 양쪽 Number()로 정규화.
    Number(localPricing.damage_fee_percentage) !== Number(origPricing.damage_fee_percentage) ||
    localPricing.sale_price            !== origPricing.sale_price ||
    localSaleOnly                      !== origSaleOnly ||
    localPriceMode                     !== origPriceMode
  )

  // ── 배송 옵션 로컬 상태 ──────────────────────────────────────
  let shipRoundTrip = $state<boolean>(product.shipping_round_trip ?? true)
  let shipDelivery  = $state<boolean>(product.shipping_delivery   ?? true)
  let shipReturn    = $state<boolean>(product.shipping_return     ?? true)

  const origShip = $derived({
    roundTrip: product.shipping_round_trip ?? true,
    delivery:  product.shipping_delivery   ?? true,
    returnOpt: product.shipping_return     ?? true,
  })
  const isDirtyShip = $derived(
    shipRoundTrip !== origShip.roundTrip ||
    shipDelivery  !== origShip.delivery  ||
    shipReturn    !== origShip.returnOpt
  )

  // ── 대여정책 로컬 상태 ──────────────────────────────────────
  let localPeriodIds = $state<string[]>([...(product.allowed_period_ids ?? [])])
  let localMethodIds = $state<string[]>([...(product.allowed_method_ids ?? [])])
  let localPickupIds = $state<string[]>([...(product.allowed_pickup_ids ?? [])])

  const origRental = $derived({
    periodIds: JSON.stringify([...(product.allowed_period_ids ?? [])].sort()),
    methodIds: JSON.stringify([...(product.allowed_method_ids ?? [])].sort()),
    pickupIds: JSON.stringify([...(product.allowed_pickup_ids ?? [])].sort()),
  })
  const isDirtyRental = $derived(
    JSON.stringify([...localPeriodIds].sort()) !== origRental.periodIds ||
    JSON.stringify([...localMethodIds].sort()) !== origRental.methodIds ||
    JSON.stringify([...localPickupIds].sort()) !== origRental.pickupIds ||
    isDirtyShip
  )

  function togglePeriod(id: string) {
    localPeriodIds = localPeriodIds.includes(id) ? localPeriodIds.filter(v => v !== id) : [...localPeriodIds, id]
  }
  function toggleMethod(id: string) {
    localMethodIds = localMethodIds.includes(id) ? localMethodIds.filter(v => v !== id) : [...localMethodIds, id]
  }
  function togglePickup(id: string) {
    localPickupIds = localPickupIds.includes(id) ? localPickupIds.filter(v => v !== id) : [...localPickupIds, id]
  }

  // ── 구성품 로컬 상태 ─────────────────────────────────────────
  // 저장 형식: 순서 보존 배열 [{key,value}] (레거시 객체는 읽기 호환 — keyValueList.ts)
  let localComponents = $state<Array<{ key: string; value: string }>>(
    normalizeKeyValueList(product.components)
  )
  // $derived: product 갱신 시 재계산 → 저장 후 isDirty 즉시 false 전환
  const origComponentsJson = $derived(JSON.stringify(normalizeKeyValueList(product.components)))
  const isDirtyComponents = $derived(
    JSON.stringify(serializeKeyValueList(localComponents)) !== origComponentsJson
  )

  // ── 사양 로컬 상태 ──────────────────────────────────────────
  let localSpecs = $state<Array<{ key: string; value: string }>>(
    normalizeKeyValueList(product.specifications)
  )
  // $derived: product 갱신 시 재계산 → 저장 후 isDirty 즉시 false 전환
  const origSpecsJson = $derived(JSON.stringify(normalizeKeyValueList(product.specifications)))
  const isDirtySpecs = $derived(
    JSON.stringify(serializeKeyValueList(localSpecs)) !== origSpecsJson
  )

  // ── 이미지 탭 전용 상태 ─────────────────────────────────────
  // 이 패널은 호출부가 상품 id 로 {#key} 하므로 인스턴스 하나는 상품 하나다. 업로드·저장 중에 다른 상품을 열면 패널은
  // 파괴돼도 진행 중인 작업은 계속 돌고, 그때 product.id 를 다시 읽으면 새 상품이 나온다 — 대상은 처음 값으로 고정한다.
  const panelProductId = untrack(() => product.id)
  const panelFolderId = untrack(() => product.parent_product_id ?? product.id)
  let panelAlive = true
  onDestroy(() => { panelAlive = false })

  // 저장 뒤 목록 새로고침 + 선택 유지. 시작 시점에 이미 다른 상품으로 옮겨간 패널은 선택을 되돌리지 않는다.
  async function refreshAfterImageSave(): Promise<void> {
    const stillHere = panelAlive
    await invalidateAll()
    if (stillHere) onsectionsaved?.(panelProductId)
  }

  let localImages = $state<string[]>([...product.image_urls])
  let localMobile = $state<MobileImage[]>([...(product.mobile_images ?? [])])
  let isDragging = $state(false)
  let dragCounter = 0
  let isAutoSaving = $state(false)
  let isUploading = $state(false)
  let uploadError = $state<string | null>(null)
  let showUrlInput = $state(false)
  let urlInputVal = $state('')
  let fileInputEl = $state<HTMLInputElement | null>(null)
  // 드래그·파일 선택으로 받은 파일 — 공통/모바일 중 어디에 등록할지 고를 때까지 대기
  let pendingFiles = $state<File[]>([])
  let viewerOpen = $state(false)
  let viewerIndex = $state(0)
  let holdTimer = $state<ReturnType<typeof setTimeout> | null>(null)
  // 이미지 그리드 드래그 순서 변경 상태
  let imgDragIdx = $state<number | null>(null)
  let imgOverIdx = $state<number | null>(null)

  function handleImgDragEnd() {
    if (imgDragIdx !== null && imgOverIdx !== null && imgDragIdx !== imgOverIdx) {
      const arr = [...localImages.filter(Boolean)]
      const [moved] = arr.splice(imgDragIdx, 1)
      arr.splice(imgOverIdx, 0, moved)
      localImages = arr
      void autoSave()
    }
    imgDragIdx = null
    imgOverIdx = null
  }

  $effect(() => {
    localImages = [...product.image_urls]
    localMobile = [...(product.mobile_images ?? [])]
    localSpecs = normalizeKeyValueList(product.specifications)
    localComponents = normalizeKeyValueList(product.components)
    localSlug = product.slug
    // localBasic 전체 재동기화: product prop 변경(invalidateAll) 시 기본정보 탭 isDirtyBasic 오탐 방지
    localBasic.name     = product.name
    localBasic.brand    = product.brand ?? ''
    localBasic.caption  = product.product_caption ?? ''
    localBasic.category = product.category
    localBasic.is_active = product.is_active
    localBasic.option_only = product.option_only
    // 배송 옵션 재동기화: product prop 변경 시 isDirtyShip 오탐 방지
    shipRoundTrip = product.shipping_round_trip ?? true
    shipDelivery  = product.shipping_delivery   ?? true
    shipReturn    = product.shipping_return     ?? true
    // priceRules/product 변경 시(저장 후 invalidateAll) localPricing 동기화 → isDirtyPricing 초기화
    localPricing = {
      price_12h:             fmtPriceStr(priceRules.find(r => r.duration_type === '12h')?.price),
      price_24h:             fmtPriceStr(priceRules.find(r => r.duration_type === '24h')?.price),
      price_monthly:         fmtPriceStr(priceRules.find(r => r.duration_type === 'monthly')?.price),
      deposit_amount:        fmtPriceStr(priceRules.find(r => r.duration_type === '24h')?.deposit_amount),
      late_fee_per_hour:     fmtPriceStr(priceRules.find(r => r.duration_type === '24h')?.late_fee_per_hour),
      damage_fee_percentage: String(priceRules.find(r => r.duration_type === '24h')?.damage_fee_percentage ?? ''),
      sale_price:            fmtPriceStr(product.sale_price),
    }
    localSaleOnly = product.sale_only ?? false
    localPriceMode = product.price_display_mode ?? null
    localPeriodIds = [...(product.allowed_period_ids ?? [])]
    localMethodIds = [...(product.allowed_method_ids ?? [])]
    localPickupIds = [...(product.allowed_pickup_ids ?? [])]
    localOptions = parseOptionLinks(product)
    localBundles = parseBundleLinks(product)
    optionNamesLoaded = false
    // H-1(2026-08-31 감사 발견): 콘텐츠/키워드 재동기화 누락 — {#key activeSelectedId}는
    // "다른 상품 선택"만 방어하고, "같은 상품에서 다른 탭 저장→invalidateAll"은 방어하지
    // 못해 콘텐츠 탭의 미저장 로컬 편집이 조용히 남아있던 버그(products.md §4-2 위반).
    localContentBlocks = parseContentBlocks(product)
    localKeywords = parseKeywords(product)
    localCardKeywords = parseCardKeywords(product.card_keywords)
    // 새 에디터는 마운트 이후 prop 변경을 따라가지 않으므로 서버값 재동기화는 {#key}로 재마운트한다
    // (+= 는 읽기+쓰기라 untrack 없이는 이 $effect가 자기 자신을 다시 실행해 무한 루프가 된다)
    // 첫 실행은 초기값과 같으므로 재마운트하지 않는다(편집기가 마운트 직후 한 번 더 만들어지는 낭비 방지)
    if (contentEditorSynced) untrack(() => { contentEditorKey += 1 })
    contentEditorSynced = true
  })

  // 탭 전환: 미저장 변경 존재 시 경고 토스트
  function switchTab(tab: TabKey) {
    const dirty =
      (activeTab === 'basic'       && isDirtyBasic)       ||
      (activeTab === 'pricing'     && isDirtyPricing)     ||
      (activeTab === 'rental'      && isDirtyRental)      ||
      (activeTab === 'specs'       && isDirtySpecs)       ||
      (activeTab === 'components'  && isDirtyComponents)  ||
      (activeTab === 'content'     && isDirtyContent)     ||
      (activeTab === 'options'     && isDirtyOptions)  ||
      (activeTab === 'bundles'     && isDirtyBundles)
    if (dirty) csToast.warning('변경 정보 저장 확인')
    activeTab = tab
    if (tab === 'history' && !historyLoaded) {
      loadHistory()
    }
  }

  // QR 코드 렌더링 — QR-CONTENT-1: payload = product_code 원문(카테고리 미병기, 2026-11-02)
  $effect(() => {
    const code = product.product_code
    const canvas = canvasEl
    if (!code || !canvas) return
    const payload = buildProductQrPayload(code)
    renderQrToCanvas(canvas, payload)
  })

  // initialTab='history'로 패널 열릴 때 자동 로드
  $effect(() => {
    if (parsedInitialTab === 'history' && !historyLoaded) {
      loadHistory()
    }
  })

  function downloadQR() {
    if (!canvasEl) return
    const code = product.product_code
    downloadQrWithLabel(canvasEl, null, `qr-${code ?? product.slug}.png`)
  }

  function formatDate(d: string): string {
    return d.slice(0, 10).replace(/-/g, '.')
  }

  function thumbUrl(url: string): string {
    if (!url) return ''
    // Supabase Storage: large_ → thumb_ 경로 치환
    if (url.includes('/storage/v1/object/public/product-images/') && url.includes('/large_')) {
      return url.replace('/large_', '/thumb_')
    }
    // 기존 Cloudinary URL 및 외부 URL — 그대로 사용
    return url
  }

  function largeUrl(url: string): string {
    // large URL이 이미 저장되어 있으므로 그대로 반환
    return url
  }

  // 저장 핸들러 (enhance 콜백)
  // RTN-LOW-1(2): SubmitFunction 시그니처 — { cancel }을 외부 파라미터로 받아 폼 제출 방지
  function handleSectionSave({ cancel }: { cancel: () => void }) {
    if (isChildProduct) {
      csToast.warning('대표 상품에서 수정하세요.')
      cancel()
      return
    }
    // RACE-SAVE-1(+PANEL-CLOSE-1로 확장): use:enhance의 submit 콜백은 폼이 제출될 때마다
    // 매번 호출되며, 이전 제출이 아직 진행 중인지 여기서 확인하지 않으면 버튼 disabled 속성이
    // DOM에 반영되기 전(Svelte 상태 flush 이전)에 도착하는 두 번째 제출 이벤트(연타·다른 탭의
    // 저장 등)가 그대로 통과해 invalidateAll()이 겹쳐 호출된다. 실사용(프로덕션)에서 겹친
    // invalidateAll() 요청 중 하나가 net::ERR_ABORTED로 취소되고 그 여파로 선택된 상품 정보를
    // 잃은 채 패널이 닫힌 목록 화면으로 보이는 결함이 재현됨(2026-09-28) — isSaving 단독이
    // 아니라 옵션·결합·이미지 탭까지 포함한 isAnySaving으로 차단 범위를 넓힘.
    if (isAnySaving) {
      cancel()
      return
    }
    // PRODUCT-NULL-RACE-1(2026-09-28): 저장 시작 시점의 product.id를 미리 스냅샷해둔다 —
    // 아래 콜백은 await invalidateAll() 이후에 실행되는데, product는 $props()로 받은 살아있는
    // 반응형 값이라 그 사이 부모의 activeDetail이 일시적으로 재계산되며 product가 null이 될
    // 수 있다(정확히 이 타이밍에 재현 확인, 2026-09-28). 그 순간 product.id를 다시 읽으면
    // "Cannot read properties of null (reading 'id')"로 크래시하고, 이 크래시가 saveOptions/
    // saveBundles처럼 try 블록 안에서 발생하면 catch에 걸려 "저장은 실제로 성공했는데 실패
    // 토스트가 뜨는" 것처럼 보인다. 저장 시작 시점엔 product가 반드시 유효하므로(위 체크들을
    // 통과했다는 것 자체가 증거) 여기서 미리 값을 고정해 이후 재평가를 피한다.
    const savedProductId = product.id
    isSaving = true
    return async ({ result }: { result: ActionResult }) => {
      isSaving = false
      if (result.type === 'success') {
        // BND-6: 다른 탭에 미저장 변경이 있으면 경고 (invalidateAll 후 해당 탭 로컬 상태 초기화됨)
        const otherDirtyTabs = [
          activeTab !== 'basic'      && isDirtyBasic      ? '기본정보' : null,
          activeTab !== 'pricing'    && isDirtyPricing    ? '가격정책' : null,
          activeTab !== 'rental'     && isDirtyRental     ? '대여정책' : null,
          activeTab !== 'specs'      && isDirtySpecs      ? '사양'     : null,
          activeTab !== 'components' && isDirtyComponents ? '구성품'   : null,
          activeTab !== 'content'    && isDirtyContent    ? '상품설명' : null,
          activeTab !== 'options'    && isDirtyOptions    ? '옵션상품' : null,
          activeTab !== 'bundles'    && isDirtyBundles    ? '결합상품' : null,
        ].filter(Boolean) as string[]

        await invalidateAll()
        onsectionsaved?.(savedProductId)

        if (otherDirtyTabs.length > 0) {
          csToast.warning(`저장됐습니다. [${otherDirtyTabs.join('·')}] 탭의 미저장 내용이 초기화됐습니다.`)
        } else {
          csToast.success('저장됐습니다.')
        }
      } else if (result.type === 'failure') {
        // BND-9 등 서버측 검증 실패(예: sale_only 아닌 상품의 24시간 가격 0원)가 여기서
        // 아무 표시 없이 조용히 무시되고 있었다 — handleReassignCodeSeries/cloneProduct와
        // 동일한 패턴으로 fail()의 error 메시지를 토스트로 노출(2026-09-28, "가격정책 탭
        // 저장이 안 된다" 제보로 발견).
        const msg = (result.data as { error?: string } | undefined)?.error ?? '저장에 실패했습니다.'
        csToast.error(msg)
        await applyAction(result)
      } else {
        await applyAction(result)
      }
    }
  }

  // ─── 이미지 탭 함수 ───────────────────────────────────────

  // 저장 성공 여부를 돌려준다 — 호출한 쪽은 false 면 파일 삭제·모바일 정리 같은 후속 동작을 하지 않는다(저장 중이라 건너뛴 경우도 false)
  async function autoSave(): Promise<boolean> {
    if (isAnySaving) return false
    isAutoSaving = true
    uploadError = null
    try {
      const fd = new FormData()
      fd.append('product_id', panelProductId)
      fd.append('section_type', 'images')
      fd.append('image_urls', JSON.stringify(localImages.filter(Boolean)))
      const res = await fetch('?/updateSection', { method: 'POST', body: fd })
      // action의 fail()은 HTTP 200 + type:'failure'로 오므로 응답 내용으로 판정한다(saveMobileImages와 동일 패턴).
      // 결과를 읽지 않으면 서버가 거절해도(로그인 만료·권한 없음 등) 안내 없이 화면만 되돌아갔다.
      const result = deserialize(await res.text()) as { type: string; data?: { error?: string } }
      if (result.type !== 'success') throw new Error(result.data?.error ?? '')
      await refreshAfterImageSave()
      return true
    } catch (e) {
      uploadError = (e instanceof Error && e.message) || '저장 실패. 다시 시도해주세요.'
      // 화면에서만 재정렬된 상태로 서버와 어긋나지 않도록 서버 값으로 복구
      await refreshAfterImageSave()
      return false
    } finally {
      isAutoSaving = false
    }
  }

  async function uploadFile(file: File, opts: { largeMax?: { w: number; h: number } } = {}): Promise<string | null> {
    isUploading = true
    uploadError = null
    try {
      // 1. 클라이언트 리사이즈: thumb(400×300) + large(1200×900) WebP 동시 생성
      const { thumb, large } = await resizeProductImage(file, opts)

      // 2. 서버 업로드 (Supabase Storage)
      const fd = new FormData()
      fd.append('product_id', panelProductId)
      fd.append('thumb', new File([thumb], 'thumb.webp', { type: 'image/webp' }))
      fd.append('large', new File([large], 'large.webp', { type: 'image/webp' }))

      const res = await fetch('/api/cms/upload', { method: 'POST', body: fd })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        uploadError = (err as { message?: string }).message ?? '업로드 실패'
        return null
      }
      // largeUrl을 image_urls에 저장 → thumbUrl()에서 /large_ → /thumb_ 치환으로 도출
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
    if (isChildProduct) { csToast.warning('대표 상품에서 수정하세요.'); return }
    // 순서 저장(autoSave)은 이미지 배열 전체를 덮어쓰고 업로드 API는 배열에 1장씩 이어 붙인다 —
    // 저장 중에 업로드를 시작하면 방금 올린 이미지가 유실될 수 있어 저장 완료까지 막는다.
    // PANEL-CLOSE-1: 다른 탭 저장(invalidateAll())과 겹치는 것도 함께 차단하기 위해
    // isAutoSaving 단독이 아닌 isAnySaving으로 확장.
    if (isAnySaving) { csToast.warning('저장 중입니다. 잠시 후 다시 시도하세요.'); return }
    const arr = Array.from(files)
    let added = false
    for (const file of arr) {
      if (localImages.filter(Boolean).length >= 8) break
      const url = await uploadFile(file)
      if (url) {
        localImages = [...localImages.filter(Boolean), url]
        added = true
      }
    }
    // BND-10: 업로드 API가 이미 append_product_image_url RPC로 DB에 직접 기록했으므로
    // 중복 autoSave() 호출 제거 → invalidateAll()로 서버 상태를 가져와 localImages 갱신
    if (added) await invalidateAll()
  }

  function handleDragEnter(e: DragEvent) {
    e.preventDefault()
    dragCounter++
    isDragging = true
  }

  function handleDragLeave() {
    dragCounter--
    if (dragCounter <= 0) { dragCounter = 0; isDragging = false }
  }

  function handleDragOver(e: DragEvent) { e.preventDefault() }

  function handleDrop(e: DragEvent) {
    e.preventDefault()
    dragCounter = 0
    isDragging = false
    const files = e.dataTransfer?.files
    if (files?.length) askUploadTarget(files)
  }

  // FileList 는 입력창을 초기화하면 비워지므로 받는 즉시 배열로 복사한다
  function askUploadTarget(files: FileList): void {
    if (isChildProduct) { csToast.warning('대표 상품에서 수정하세요.'); return }
    pendingFiles = Array.from(files)
  }

  async function applyUploadTarget(target: 'common' | 'mobile'): Promise<void> {
    if (isAnySaving || isUploading) { csToast.warning('저장 중입니다. 잠시 후 다시 시도하세요.'); return }
    const files = pendingFiles
    pendingFiles = []
    if (target === 'common') await handleFilesUpload(files)
    else await handleMobileFilesUpload(files)
  }

  // 모바일 전용 등록 — PC 이미지(image_urls)에는 넣지 않고 모바일 칸에만 저장한다
  async function handleMobileFilesUpload(files: File[]): Promise<void> {
    const room = 8 - localMobile.length
    if (room <= 0) { csToast.warning('모바일 이미지는 최대 8장까지 등록할 수 있습니다.'); return }
    if (files.length > room) csToast.warning(`모바일 이미지는 최대 8장이라 ${room}장만 등록합니다.`)
    const added: MobileImage[] = []
    isUploading = true
    uploadError = null
    try {
      for (const file of files.slice(0, room)) {
        // 세로로 긴 모바일 이미지가 기본 상한(높이 900)에 줄지 않도록 상한을 넓힌다
        const url = await uploadMobileFiles(await resizeProductImage(file, { largeMax: { w: 4000, h: 4000 } }))
        if (url) added.push({ src: newSoloSrc(), url, enabled: true, primary: false })
        else csToast.error('모바일 이미지 업로드에 실패했습니다.')
      }
    } catch (e) {
      csToast.error(e instanceof Error ? e.message : '모바일 이미지 업로드에 실패했습니다.')
    } finally {
      isUploading = false
    }
    if (added.length === 0) return
    if (!(await saveMobileList([...localMobile, ...added]))) {
      for (const m of added) fetch('/api/cms/upload', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ largeUrl: m.url }) }).catch(() => {})
    }
  }

  function triggerFileInput(e: MouseEvent) {
    // URL 추가 버튼 클릭 시 파일 피커 미실행
    if ((e.target as HTMLElement).closest('.dz-url-btn')) return
    fileInputEl?.click()
  }

  function handleFileSelect(e: Event) {
    const files = (e.target as HTMLInputElement).files
    if (files?.length) askUploadTarget(files)
    // input 초기화 (같은 파일 재선택 허용)
    ;(e.target as HTMLInputElement).value = ''
  }

  function toggleUrlInput(e: MouseEvent) {
    e.stopPropagation()
    showUrlInput = !showUrlInput
    urlInputVal = ''
  }

  async function addByUrl() {
    // RTN-LOW-1(1): isChildProduct 가드 추가 (handleFilesUpload/removeImageAndSave와 동일 패턴)
    if (isChildProduct) { csToast.warning('대표 상품에서 수정하세요.'); return }
    const url = urlInputVal.trim()
    if (!url) return
    if (localImages.filter(Boolean).length >= 8) return
    localImages = [...localImages.filter(Boolean), url]
    urlInputVal = ''
    showUrlInput = false
    await autoSave()
  }

  async function removeImageAndSave(i: number): Promise<boolean> {
    if (isChildProduct) { csToast.warning('대표 상품에서 수정하세요.'); return false }
    // RACE-IMG-1: autoSave()는 isAutoSaving 중이면 조용히 no-op(저장 스킵)하는데, 그 아래
    // Storage 정리 DELETE 호출은 그와 무관하게 항상 실행되며 DELETE 핸들러가 image_urls를
    // 별도로 read-modify-write한다 — 두 번째 제거가 첫 번째 저장 도중 겹치면 DELETE의 오래된
    // read가 첫 번째 저장 결과를 덮어써 방금 지운 이미지가 되살아날 수 있었다. 버튼
    // disabled(§ img-card-remove)로 정상 클릭 경로는 막았지만, 여기서도 한 번 더 막아
    // 프로그램적 호출(연타 등)에 대한 방어선을 이중으로 둔다. PANEL-CLOSE-1로 다른 탭 저장과의
    // 겹침도 함께 차단(isAnySaving).
    if (isAnySaving) { csToast.warning('저장 중입니다. 잠시 후 다시 시도하세요.'); return false }
    const removedUrl = localImages[i]
    const removedMobile = mobileOf(removedUrl)
    localImages = localImages.filter((_, idx) => idx !== i)
    // 목록 저장이 실패하면 여기서 멈춘다 — 이미지는 서버 값으로 되돌아와 있고, 모바일 정리·파일 삭제를 하면 목록에 남은 이미지의 파일만 사라진다
    if (!(await autoSave())) return false
    // 그 PC 이미지로 만든 모바일 전용 이미지도 함께 정리(저장 목록 + 파일)
    if (removedMobile) {
      const mobileSaved = await saveMobileList(localMobile.filter((m) => m.src !== removedUrl))
      // 목록 저장이 성공했을 때만 파일을 지운다(실패하면 목록과 파일이 어긋나 고아 항목이 남는다)
      if (mobileSaved) fetch('/api/cms/upload', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ largeUrl: removedMobile.url }) }).catch(() => {})
      else csToast.warning('PC 이미지는 삭제됐지만 모바일 이미지 정리에 실패했습니다. 새로고침 후 모바일 칸을 확인해 주세요.')
    }
    // Supabase Storage 오브젝트 정리 (외부 URL은 서버에서 무시)
    if (removedUrl) {
      fetch('/api/cms/upload', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ largeUrl: removedUrl }),
      }).catch(() => { /* 정리 실패는 비침묵 — UI에는 영향 없음 */ })
    }
    return true
  }

  // ── 모바일 전용 이미지 ─────────────────────────────────────
  /** PC 이미지 주소 → 그 이미지로 만든 모바일 전용 이미지 */
  function mobileOf(src: string): MobileImage | undefined {
    return localMobile.find((m) => m.src === src)
  }

  async function saveMobileList(next: MobileImage[]): Promise<boolean> {
    isAutoSaving = true
    uploadError = null
    try {
      const fd = new FormData()
      fd.append('product_id', panelProductId)
      fd.append('section_type', 'mobile_images')
      fd.append('mobile_images', JSON.stringify(next))
      const res = await fetch('?/updateSection', { method: 'POST', body: fd })
      const result = deserialize(await res.text())
      if (result.type !== 'success') throw new Error('save')
      localMobile = next
      await refreshAfterImageSave()
      return true
    } catch {
      uploadError = '모바일 이미지 저장 실패. 다시 시도해주세요.'
      await refreshAfterImageSave()
      return false
    } finally {
      isAutoSaving = false
    }
  }

  // 모바일 이미지 파일 업로드 — 상품 폴더의 mobile/ 하위에 저장(상품 이미지 목록에 자동으로 붙지 않는 경로, 서버가 부모 id 폴더로 받는다)
  async function uploadMobileFiles(files: { large: Blob; thumb: Blob }): Promise<string | null> {
    const fd = new FormData()
    fd.append('product_id', `${panelFolderId}/mobile`)
    fd.append('thumb', new File([files.thumb], 'thumb.webp', { type: 'image/webp' }))
    fd.append('large', new File([files.large], 'large.webp', { type: 'image/webp' }))
    const res = await fetch('/api/cms/upload', { method: 'POST', body: fd })
    if (!res.ok) return null
    const data = await res.json() as { largeUrl: string }
    return data.largeUrl
  }

  async function createMobileImage(i: number, files: { large: Blob; thumb: Blob }): Promise<boolean> {
    if (isChildProduct) { csToast.warning('대표 상품에서 수정하세요.'); return false }
    if (isAnySaving || isUploading) { csToast.warning('저장 중입니다. 잠시 후 다시 시도하세요.'); return false }
    const src = localImages.filter(Boolean)[i]
    if (!src) return false
    if (!mobileOf(src) && localMobile.length >= 8) { csToast.warning('모바일 이미지는 최대 8장까지 등록할 수 있습니다.'); return false }
    isUploading = true
    let newUrl: string | null
    try { newUrl = await uploadMobileFiles(files) } catch { newUrl = null } finally { isUploading = false }
    if (!newUrl) { csToast.error('모바일 이미지 업로드에 실패했습니다.'); return false }
    const old = mobileOf(src)
    const next = [...localMobile.filter((m) => m.src !== src), { src, url: newUrl, enabled: true, primary: old?.primary === true }]
    const ok = await saveMobileList(next)
    if (!ok) {
      // 저장에 실패하면 방금 올린 파일이 남지 않도록 정리
      fetch('/api/cms/upload', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ largeUrl: newUrl }) }).catch(() => {})
      return false
    }
    // 같은 이미지로 만들어 둔 이전 모바일 이미지는 새 것으로 교체됐으니 파일 정리
    if (old) fetch('/api/cms/upload', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ largeUrl: old.url }) }).catch(() => {})
    // 저장 직후 PC 이미지 뷰어를 닫고, 방금 만든 모바일 이미지를 모바일 뷰어로 바로 보여준다
    const mobIdx = orderedMobileSrcs(localImages, localMobile).indexOf(src)
    viewerOpen = false
    mobViewerIndex = mobIdx >= 0 ? mobIdx : 0
    mobViewerOpen = true
    return true
  }

  // 모바일 대표(모바일 화면에서만 쓰는 대표) — PC 대표와 같은 방식(2초 누르기), 한 장만 지정.
  // 지정한 칸을 다시 2초 누르면 해제되어 PC 대표를 따른다.
  let mobHoldTimer: ReturnType<typeof setTimeout> | null = null
  let mobHoldFired = false // 길게 누른 뒤 손을 뗄 때의 클릭으로 뷰어가 열리지 않게 한다
  function startMobHold(src: string): void {
    if (isChildProduct) return
    cancelMobHold()
    mobHoldFired = false
    mobHoldTimer = setTimeout(async () => {
      mobHoldTimer = null
      mobHoldFired = true
      if (isAnySaving || isUploading) return
      const unset = mobileOf(src)?.primary === true
      await saveMobileList(localMobile.map((m) => ({ ...m, primary: !unset && m.src === src })))
    }, 2000)
  }
  function cancelMobHold(): void {
    if (mobHoldTimer) { clearTimeout(mobHoldTimer); mobHoldTimer = null }
  }
  function leaveMobSlot(): void {
    cancelMobHold()
    mobHoldFired = false
  }
  function clickMobSlot(src: string): void {
    if (mobHoldFired) { mobHoldFired = false; return }
    openMobViewer(src)
  }

  async function removeMobileImage(src: string): Promise<void> {
    if (isChildProduct) { csToast.warning('대표 상품에서 수정하세요.'); return }
    if (isAnySaving || isUploading) { csToast.warning('저장 중입니다. 잠시 후 다시 시도하세요.'); return }
    const cur = mobileOf(src)
    if (!cur) return
    const ok = await saveMobileList(localMobile.filter((m) => m.src !== src))
    if (ok) fetch('/api/cms/upload', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ largeUrl: cur.url }) }).catch(() => {})
  }

  // 모바일 이미지 보정 저장 — 편집본으로 같은 PC 이미지의 모바일 이미지를 교체(대표 지정 유지)하고 이전 파일은 정리
  async function saveEditedMobileImage(i: number, blob: Blob): Promise<boolean> {
    if (isChildProduct) { csToast.warning('대표 상품에서 수정하세요.'); return false }
    if (isAnySaving || isUploading) { csToast.warning('저장 중입니다. 잠시 후 다시 시도하세요.'); return false }
    const src = orderedMobileSrcs(localImages, localMobile)[i]
    const old = src ? mobileOf(src) : undefined
    if (!src || !old) return false
    isUploading = true
    let newUrl: string | null = null
    try {
      // 확대·선명도 보정이 들어갈 수 있어 큰 사이즈 상한을 넓힌다(서버 한도 안에서 화질만 조정)
      const resized = await resizeProductImage(new File([blob], 'edited.webp', { type: 'image/webp' }), { largeMax: { w: 4000, h: 4000 } })
      newUrl = await uploadMobileFiles(resized)
    } catch { newUrl = null } finally { isUploading = false }
    if (!newUrl) { csToast.error('편집 이미지 업로드에 실패했습니다.'); return false }
    const ok = await saveMobileList(localMobile.map((m) => (m.src === src ? { ...m, url: newUrl as string } : m)))
    if (!ok) {
      fetch('/api/cms/upload', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ largeUrl: newUrl }) }).catch(() => {})
      return false
    }
    fetch('/api/cms/upload', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ largeUrl: old.url }) }).catch(() => {})
    return true
  }

  // 모바일 이미지 미리보기 뷰어(읽기 전용) — PC 이미지 순서대로
  let mobViewerOpen = $state(false)
  let mobViewerIndex = $state(0)
  const soloMobiles = $derived(localMobile.filter((m) => isSoloMobileSrc(m.src)))
  // 모바일에서 대표로 보이는 칸 — 직접 지정한 모바일 대표, 없으면 PC 대표(첫 이미지), PC 이미지가 없으면 첫 모바일 이미지
  const mobileRepSrc = $derived(
    localMobile.find((m) => m.primary && isLiveMobileSrc(m.src, localImages))?.src ?? localImages.find(Boolean) ?? soloMobiles[0]?.src ?? null
  )
  const mobViewerItems = $derived(
    orderedMobileSrcs(localImages, localMobile).map((src, n) => {
      const url = localMobile.find((x) => x.src === src)?.url ?? ''
      return { url, thumbUrl: thumbUrl(url), name: `${localBasic.name || product.name} 모바일 이미지 ${n + 1}` }
    })
  )
  function openMobViewer(src: string): void {
    const idx = orderedMobileSrcs(localImages, localMobile).indexOf(src)
    mobViewerIndex = idx >= 0 ? idx : 0
    mobViewerOpen = true
  }

    // 공통 이미지·문서 뷰어(MediaViewer) — 현재 이미지 목록을 그대로 넘긴다
  const viewerItems = $derived(
    localImages.filter(Boolean).map((u, i) => ({ url: largeUrl(u), thumbUrl: thumbUrl(u), name: `${localBasic.name || product.name} 이미지 ${i + 1}` }))
  )
  function openLightbox(url: string) {
    const i = localImages.filter(Boolean).indexOf(url)
    viewerIndex = i >= 0 ? i : 0
    viewerOpen = true
  }
  function closeLightbox() { viewerOpen = false }
  // 뷰어 안 이미지 편집 저장 — 편집본을 새 파일로 올려 같은 자리의 이미지를 교체하고, 이전 파일은 저장소에서 정리한다
  async function saveEditedImage(i: number, blob: Blob): Promise<boolean> {
    if (isChildProduct) { csToast.warning('대표 상품에서 수정하세요.'); return false }
    if (isAnySaving || isUploading) { csToast.warning('저장 중입니다. 잠시 후 다시 시도하세요.'); return false }
    const list = localImages.filter(Boolean)
    const oldUrl = list[i]
    if (!oldUrl) return false
    // 편집 결과는 확대·선명도 보정이 들어갈 수 있어 큰 사이즈 상한을 넓혀 다시 줄어들지 않게 한다(서버 한도 안에서 화질만 조정)
    const newUrl = await uploadFile(new File([blob], 'edited.webp', { type: 'image/webp' }), { largeMax: { w: 4000, h: 4000 } })
    if (!newUrl) { csToast.error(uploadError ?? '편집 이미지 업로드에 실패했습니다.'); return false }
    // 업로드 API가 배열 끝에 새 주소를 이어 붙여 두므로, 같은 자리 교체본으로 배열 전체를 다시 저장한다
    localImages = list.map((u, idx) => (idx === i ? newUrl : u))
    // 목록 저장이 실패하면 이전 파일을 지우지 않고 실패로 끝낸다(뷰어가 상태 글자를 가리므로 토스트로 사유 안내)
    if (!(await autoSave())) { csToast.error(uploadError ?? '편집 이미지 저장에 실패했습니다.'); return false }
    // PC 이미지를 편집해 새 주소가 되면 모바일 전용 이미지도 새 주소에 다시 연결
    if (localMobile.some((m) => m.src === oldUrl)) {
      const relinked = await saveMobileList(localMobile.map((m) => (m.src === oldUrl ? { ...m, src: newUrl } : m)))
      if (!relinked) csToast.warning('PC 이미지는 저장됐지만 모바일 전용 이미지 연결에 실패했습니다. 모바일 이미지를 다시 만들어 주세요.')
    }
    fetch('/api/cms/upload', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ largeUrl: oldUrl }),
    }).catch(() => { /* 정리 실패는 화면에 영향 없음 */ })
    return true
  }
  // 뷰어 안 삭제 — 기존 이미지 제거(자동 저장 + 저장소 정리)와 같은 경로. 저장 중이면 막는다
  async function deleteFromViewer(i: number): Promise<boolean> {
    if (isChildProduct) { csToast.warning('대표 상품에서 수정하세요.'); return false }
    if (isAnySaving || isUploading) { csToast.warning('저장 중입니다. 잠시 후 다시 시도하세요.'); return false }
    // 실패(false)면 뷰어의 삭제 안전 토스트가 '삭제에 실패했습니다.'를 띄운다 — 여기서 또 띄우지 않는다
    return removeImageAndSave(i)
  }

  // 대표이미지: image_urls[0] = 대표 (2초 홀드로 설정)
  function startHold(url: string) {
    // RTN-LOW-1(1): isChildProduct 가드 추가
    if (isChildProduct) return
    holdTimer = setTimeout(async () => {
      holdTimer = null
      const filtered = localImages.filter(Boolean)
      const idx = filtered.indexOf(url)
      if (idx <= 0) return  // 이미 대표이거나 없음
      const reordered = [url, ...filtered.filter((u) => u !== url)]
      localImages = reordered
      await autoSave()
    }, 2000)
  }

  function cancelHold() {
    if (holdTimer) { clearTimeout(holdTimer); holdTimer = null }
  }

  // ─── 이력 탭 상태 ────────────────────────────────────────

  interface HistoryImage {
    url: string
    thumb_url: string
    comment: string
    display_order: number
  }

  interface HistoryRecord {
    id: string
    product_id: string
    recorded_date: string
    images: HistoryImage[]
    created_by: string
    updated_by: string | null
    created_by_email: string | null
    updated_by_email: string | null
    created_at: string
    updated_at: string
  }

  // 편집 중인 이력 레코드 (null = 신규 등록 폼 닫힘)
  interface EditingRecord {
    id: string | null        // null = 신규
    recorded_date: string
    images: HistoryImage[]
  }

  let historyRecords = $state<HistoryRecord[]>([])
  let historyLoading = $state(false)
  let historyLoaded = $state(false)
  let historyEditingId = $state<string | null | 'new'>(null)  // null=닫힘, 'new'=신규, ID=수정
  let editingRecord = $state<EditingRecord | null>(null)
  let historyUploading = $state(false)
  let historyUploadError = $state<string | null>(null)
  let historyFileInputEl = $state<HTMLInputElement | null>(null)
  let historyDragIndex = $state<number | null>(null)
  let historyDragoverIndex = $state<number | null>(null)
  let historyConfirmDeleteId = $state<string | null>(null)
  let historyIsSaving = $state(false)

  function todayDate(): string {
    return new Date().toISOString().slice(0, 10)
  }

  async function loadHistory() {
    if (historyLoading) return
    historyLoading = true
    historyUploadError = null
    try {
      let fetchUrl: string
      if (!isChildProduct && inventoryList.length > 0) {
        // 부모 상품 + 자식 존재 → 자식 전체 이력 집계
        const ids = inventoryList.map(u => u.id).join(',')
        fetchUrl = `/api/cms/product-history?product_ids=${encodeURIComponent(ids)}`
      } else {
        // 자식 상품 또는 자식 없는 단일 부모 → 해당 상품만 조회
        fetchUrl = `/api/cms/product-history?product_id=${product.id}`
      }
      const res = await fetch(fetchUrl)
      if (!res.ok) throw new Error('이력 로드 실패')
      const json = await res.json() as { records: HistoryRecord[] }
      historyRecords = json.records
      historyLoaded = true
    } catch (e) {
      historyUploadError = e instanceof Error ? e.message : '이력 로드 실패'
    } finally {
      historyLoading = false
    }
  }

  function openNewHistory() {
    editingRecord = { id: null, recorded_date: todayDate(), images: [] }
    historyEditingId = 'new'
  }

  function openEditHistory(rec: HistoryRecord) {
    editingRecord = {
      id: rec.id,
      recorded_date: rec.recorded_date,
      images: rec.images.map(img => ({ ...img })),
    }
    historyEditingId = rec.id
  }

  function closeHistoryEditor() {
    historyEditingId = null
    editingRecord = null
    historyUploadError = null
  }

  async function uploadHistoryFile(file: File): Promise<{ url: string; thumb_url: string } | null> {
    historyUploading = true
    historyUploadError = null
    try {
      const { thumb, large } = await resizeProductImage(file)
      const fd = new FormData()
      fd.append('product_id', product.id + '/history')
      fd.append('thumb', new File([thumb], 'thumb.webp', { type: 'image/webp' }))
      fd.append('large', new File([large], 'large.webp', { type: 'image/webp' }))
      const res = await fetch('/api/cms/upload', { method: 'POST', body: fd })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        historyUploadError = (err as { message?: string }).message ?? '업로드 실패'
        return null
      }
      const data = await res.json() as { largeUrl: string; thumbUrl: string }
      return { url: data.largeUrl, thumb_url: data.thumbUrl }
    } catch (e) {
      historyUploadError = e instanceof Error ? e.message : '업로드 실패'
      return null
    } finally {
      historyUploading = false
    }
  }

  async function handleHistoryFileSelect(e: Event) {
    const input = e.target as HTMLInputElement
    const files = input.files
    if (!files?.length || !editingRecord) return
    // FileList는 input의 live 참조 — value 초기화 전에 배열로 복사해야 함
    const arr = Array.from(files)
    input.value = ''
    for (const file of arr) {
      if (editingRecord.images.length >= 20) break
      const result = await uploadHistoryFile(file)
      if (result) {
        const newImg: HistoryImage = {
          url: result.url,
          thumb_url: result.thumb_url,
          comment: '',
          display_order: editingRecord.images.length,
        }
        editingRecord = { ...editingRecord, images: [...editingRecord.images, newImg] }
      }
    }
  }

  function removeHistoryImage(idx: number) {
    if (!editingRecord) return
    editingRecord = {
      ...editingRecord,
      images: editingRecord.images.filter((_, i) => i !== idx)
        .map((img, i) => ({ ...img, display_order: i })),
    }
  }

  function updateHistoryImageComment(idx: number, val: string) {
    if (!editingRecord) return
    editingRecord = {
      ...editingRecord,
      images: editingRecord.images.map((img, i) =>
        i === idx ? { ...img, comment: val.slice(0, 50) } : img
      ),
    }
  }

  // 드래그 정렬
  function historyDragStart(idx: number) { historyDragIndex = idx }
  function historyDragOver(e: DragEvent, idx: number) {
    e.preventDefault()
    historyDragoverIndex = idx
  }
  function historyDragEnd() {
    if (historyDragIndex === null || historyDragoverIndex === null || !editingRecord) {
      historyDragIndex = null; historyDragoverIndex = null; return
    }
    if (historyDragIndex === historyDragoverIndex) {
      historyDragIndex = null; historyDragoverIndex = null; return
    }
    const imgs = [...editingRecord.images]
    const [moved] = imgs.splice(historyDragIndex, 1)
    imgs.splice(historyDragoverIndex, 0, moved)
    editingRecord = {
      ...editingRecord,
      images: imgs.map((img, i) => ({ ...img, display_order: i })),
    }
    historyDragIndex = null
    historyDragoverIndex = null
  }

  async function saveHistoryRecord() {
    if (!editingRecord) return
    historyIsSaving = true
    historyUploadError = null
    try {
      const isNew = editingRecord.id === null
      const method = isNew ? 'POST' : 'PUT'
      const body = isNew
        ? { product_id: product.id, recorded_date: editingRecord.recorded_date, images: editingRecord.images }
        : { id: editingRecord.id, recorded_date: editingRecord.recorded_date, images: editingRecord.images }
      const res = await fetch('/api/cms/product-history', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        historyUploadError = (err as { message?: string }).message ?? '저장 실패'
        return
      }
      csToast.success('이력이 저장됐습니다.')
      closeHistoryEditor()
      await loadHistory()
    } catch (e) {
      historyUploadError = e instanceof Error ? e.message : '저장 실패'
    } finally {
      historyIsSaving = false
    }
  }

  async function deleteHistoryRecord(id: string) {
    try {
      const res = await fetch(`/api/cms/product-history?id=${id}`, { method: 'DELETE' })
      if (!res.ok) throw new Error('삭제 실패')
      csToast.success('이력이 삭제됐습니다.')
      historyConfirmDeleteId = null
      historyRecords = historyRecords.filter(r => r.id !== id)
    } catch (e) {
      csToast.error(e instanceof Error ? e.message : '삭제 실패')
    }
  }

  // ─── 구성품 관리 ──────────────────────────────────────────

  function addComponent() { localComponents = [...localComponents, { key: '', value: '' }] }
  function removeComponent(i: number) { localComponents = localComponents.filter((_, idx) => idx !== i) }
  function updateComponentKey(i: number, val: string) {
    localComponents = localComponents.map((c, idx) => idx === i ? { ...c, key: val } : c)
  }
  function updateComponentVal(i: number, val: string) {
    localComponents = localComponents.map((c, idx) => idx === i ? { ...c, value: val } : c)
  }

  // ─── 사양 관리 ────────────────────────────────────────────

  function addSpec() { localSpecs = [...localSpecs, { key: '', value: '' }] }
  function removeSpec(i: number) { localSpecs = localSpecs.filter((_, idx) => idx !== i) }
  function updateSpecKey(i: number, val: string) {
    localSpecs = localSpecs.map((s, idx) => idx === i ? { ...s, key: val } : s)
  }
  function updateSpecVal(i: number, val: string) {
    localSpecs = localSpecs.map((s, idx) => idx === i ? { ...s, value: val } : s)
  }

  // ── 상품설명 (content_blocks / keywords) ────────────────────
  function parseContentBlocks(p: ProductDetail): ContentBlock[] {
    const raw = p.content_blocks
    if (!raw) return []
    try { return Array.isArray(raw) ? (raw as ContentBlock[]) : [] } catch { return [] }
  }
  function parseKeywords(p: ProductDetail): string[] {
    const raw = p.keywords
    if (!raw) return []
    try { return Array.isArray(raw) ? (raw as string[]) : [] } catch { return [] }
  }
  let localContentBlocks = $state<ContentBlock[]>(parseContentBlocks(product))
  let localKeywords = $state<string[]>(parseKeywords(product))
  let localCardKeywords = $state<string[]>(parseCardKeywords(product.card_keywords))
  let isSavingContent = $state(false)
  let contentEditorKey = $state(0)
  let contentEditorSynced = false // 비반응형 — 재동기화 $effect의 첫 실행 구분용
  let contentEditorRef = $state<RichContentEditor | undefined>()
  const isDirtyContent = $derived(
    JSON.stringify(localContentBlocks) !== JSON.stringify(parseContentBlocks(product)) ||
    JSON.stringify(localKeywords) !== JSON.stringify(parseKeywords(product)) ||
    JSON.stringify(localCardKeywords) !== JSON.stringify(parseCardKeywords(product.card_keywords))
  )

  // QR-RETRY-1: 과거 등록 당시 품번 채번이 실패해 영구히 '미발행'으로 남은 자식 상품 자가복구
  let isRetryingCode = $state(false)
  async function retryProductCode() {
    if (isRetryingCode) return
    isRetryingCode = true
    try {
      const fd = new FormData()
      fd.append('product_id', product.id)
      const res = await fetch('?/retryProductCode', { method: 'POST', body: fd })
      // res.ok만으로는 실제 실패 사유를 알 수 없어 deserialize로 ActionResult를 직접 해석 —
      // 액션 자체가 라우트에 아직 반영 안 됐거나(dev server 미반영) 다른 사유로 실패해도
      // 정확한 원인이 토스트에 표시되도록 함
      const result = deserialize(await res.text()) as { type: string; data?: { error?: string } }
      if (result.type !== 'success') {
        throw new Error(result.data?.error ?? `채번 요청이 실패했습니다 (status ${res.status})`)
      }
      await invalidateAll()
      csToast.success('품번이 발급됐습니다.')
    } catch (e) {
      csToast.error(e instanceof Error ? e.message : '품번 채번에 실패했습니다.')
    } finally {
      isRetryingCode = false
    }
  }

  // QR-RETRY-2: 등록 당시 품번 체계(code_series) 설정이 실패해 '빠른 재고 등록'이 막힌
  // 대표 상품 자가복구 — 자식 품번과 달리 이 값은 QR로 직접 노출되지 않음(§2-1)
  let isRetryingSeries = $state(false)
  async function retryCodeSeries() {
    if (isRetryingSeries) return
    isRetryingSeries = true
    try {
      const fd = new FormData()
      fd.append('product_id', product.id)
      const res = await fetch('?/retryCodeSeries', { method: 'POST', body: fd })
      const result = deserialize(await res.text()) as { type: string; data?: { error?: string; alreadySet?: boolean } }
      if (result.type !== 'success') {
        throw new Error(result.data?.error ?? `설정 요청이 실패했습니다 (status ${res.status})`)
      }
      await invalidateAll()
      csToast.success('품번 체계가 설정됐습니다. 이제 빠른 재고 등록을 사용할 수 있습니다.')
    } catch (e) {
      csToast.error(e instanceof Error ? e.message : '품번 체계 설정에 실패했습니다.')
    } finally {
      isRetryingSeries = false
    }
  }

  async function saveContent() {
    if (isChildProduct) { csToast.warning('대표 상품에서 수정하세요.'); return }
    if (isAnySaving) return
    // PRODUCT-NULL-RACE-1: product.id를 시작 시점에 스냅샷(handleSectionSave 주석 참고)
    const savedProductId = product.id
    // 대기 중인 편집(디바운스 250ms)을 즉시 반영하고 직렬화 누락 여부를 점검 — 변경이 없으면 원본 그대로
    const flushed = contentEditorRef?.flush()
    if (flushed && !flushed.ok) {
      // 코드 화면의 형식 오류는 편집기가 이미 구체 사유를 알렸으므로 일반 문구는 띄우지 않는다
      if (!flushed.reported) csToast.error('본문을 저장 형식으로 변환하는 중 내용이 달라져 저장을 멈췄어요. 새로고침 후 다시 시도해주세요.')
      return
    }
    const blocksToSave = flushed?.blocks ?? localContentBlocks
    isSavingContent = true
    try {
      const fd = new FormData()
      fd.append('product_id', savedProductId)
      fd.append('section_type', 'content')
      fd.append('content_blocks', JSON.stringify(blocksToSave))
      fd.append('keywords', JSON.stringify(localKeywords))
      fd.append('card_keywords', JSON.stringify(localCardKeywords))
      const res = await fetch('?/updateSection', { method: 'POST', body: fd })
      // OPT-SAVE-ERR-1과 동일 수정: res.ok가 아니라 deserialize로 판정해야 실제 실패
      // 사유(세션 만료 등, CMS 중앙 게이트 차단 포함)가 화면에 정확히 표시된다.
      const result = deserialize(await res.text()) as { type: string; data?: { error?: string } }
      if (result.type !== 'success') {
        csToast.error(result.data?.error ?? '저장에 실패했습니다.')
        return
      }
      await invalidateAll()
      onsectionsaved?.(savedProductId)
      csToast.success('저장됐습니다.')
    } catch {
      csToast.error('저장에 실패했습니다.')
    } finally {
      isSavingContent = false
    }
  }

  // ── 상품설명서(PDF) 목록 — 올리기·변경·삭제가 끝날 때마다 바로 저장(이미지 탭과 같은 자동 저장) ──
  const manualFiles = $derived(normalizeManualFiles(product.manual_files))
  let isSavingManuals = $state(false)
  async function saveManuals(next: ProductManualFile[]): Promise<void> {
    if (isChildProduct) { csToast.warning('대표 상품에서 수정하세요.'); return }
    // 파일은 이미 저장소에 올라간 뒤라, 다른 탭 저장이 끝나기를 잠시 기다렸다가 저장한다(그냥 돌려보내면 올린 파일이 목록 없이 고아로 남음)
    for (let i = 0; i < 40 && isAnySaving; i++) await new Promise((r) => setTimeout(r, 250))
    if (isAnySaving) { csToast.warning('다른 저장이 오래 걸리고 있어요. 잠시 후 파일을 다시 추가해 주세요.'); return }
    const savedProductId = product.id
    isSavingManuals = true
    try {
      const fd = new FormData()
      fd.append('product_id', savedProductId)
      fd.append('section_type', 'manuals')
      fd.append('manual_files', JSON.stringify(next))
      const res = await fetch('?/updateSection', { method: 'POST', body: fd })
      const result = deserialize(await res.text()) as { type: string; data?: { error?: string } }
      if (result.type !== 'success') {
        csToast.error(result.data?.error ?? '상품설명서 저장에 실패했습니다.')
        return
      }
      await invalidateAll()
      onsectionsaved?.(savedProductId)
      csToast.success('상품설명서가 저장됐습니다.')
    } catch {
      csToast.error('상품설명서 저장에 실패했습니다.')
    } finally {
      isSavingManuals = false
    }
  }

  // ── 옵션상품 (option_links) ──────────────────────────────────
  interface OptionLink {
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
  interface OptionSearchResult {
    id: string
    name: string
    price_24h: number
    stock_quantity: number
    image_url: string | null
  }
  interface ProductSearchRow {
    id: string
    name: string
    stock_quantity: number
    image_urls: string[]
    price_rules: { price: number; duration_type: string }[]
  }

  function parseOptionLinks(p: ProductDetail): OptionLink[] {
    const raw = p.option_links
    if (!raw) return []
    try {
      const arr = Array.isArray(raw) ? raw : JSON.parse(raw as string)
      return (arr as Record<string, unknown>[]).map((l) => ({
        option_product_id: (l.option_product_id as string),
        name: (l.option_product_name as string) ?? (l.name as string) ?? '',
        price_24h: (l.price_24h as number) ?? 0,
        stock_quantity: (l.stock_quantity as number) ?? 0,
        image_url: (l.image_url as string | null)?.replace(/^"|"$/g, '') ?? null,
        is_required: (l.is_required as boolean) ?? false,
        min_select_required: (l.min_select_required as boolean) ?? false,
        delivery_rental_disabled: (l.delivery_rental_disabled as boolean) ?? false,
        is_free: (l.is_free as boolean) ?? false,
        qty_follows_main: (l.qty_follows_main as boolean) ?? false,
        limit_to_main_qty: (l.limit_to_main_qty as boolean) ?? false,
        single_select: (l.single_select as boolean) ?? false,
      }))
    } catch { return [] }
  }

  let localOptions = $state<OptionLink[]>(parseOptionLinks(product))
  let optionNamesLoaded = $state(false)
  let optionKeyword = $state('')
  let showOptionModal = $state(false)
  let optionResults = $state<OptionSearchResult[]>([])
  let optionSearching = $state(false)
  let bulkRequired = $state(false)
  let bulkMinSelectRequired = $state(false)
  let bulkDeliveryDisabled = $state(false)
  let bulkFree = $state(false)
  let bulkQtyFollowsMain = $state(false)
  let bulkLimitToMainQty = $state(false)
  let bulkSingleSelect = $state(false)
  let isSavingOptions = $state(false)
  const isDirtyOptions = $derived.by(() => {
    const toSaveKey = (opts: OptionLink[]) =>
      JSON.stringify(opts.map((o, i) => ({
        option_product_id: o.option_product_id,
        is_required: o.is_required,
        min_select_required: o.min_select_required,
        delivery_rental_disabled: o.delivery_rental_disabled,
        is_free: o.is_free,
        qty_follows_main: o.qty_follows_main,
        limit_to_main_qty: o.limit_to_main_qty,
        single_select: o.single_select,
        display_order: i,
      })))
    return toSaveKey(localOptions) !== toSaveKey(parseOptionLinks(product))
  })

  async function loadOptionNames() {
    const ids = localOptions.filter(o => !o.name || o.name === '').map(o => o.option_product_id)
    if (ids.length === 0) { optionNamesLoaded = true; return }
    const { data } = await supabase
      .from('products')
      .select<string, ProductSearchRow>('id, name, stock_quantity, image_urls, price_rules(price, duration_type)')
      .in('id', ids)
      .is('deleted_at', null)
    if (data) {
      localOptions = localOptions.map((o) => {
        const p = data.find((d) => d.id === o.option_product_id)
        if (!p) return o
        return {
          ...o,
          name: p.name,
          stock_quantity: p.stock_quantity ?? 0,
          image_url: p.image_urls[0] ?? null,
          price_24h: p.price_rules.find((r) => r.duration_type === '24h')?.price ?? 0,
        }
      })
    }
    optionNamesLoaded = true
  }

  $effect(() => {
    if (activeTab === 'options' && !optionNamesLoaded) {
      void loadOptionNames()
    }
  })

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

  // UX 흐름 단순화(2026-09-29, Stephen 지시): 자동완성 후보를 고르면 그 이름으로 다시
  // 검색해 모달을 여는 대신, 그 후보를 즉시 옵션상품으로 추가한다 — "타이핑→후보 클릭→
  // 모달에서 또 한 번 클릭"이던 2단계를 1클릭으로 줄임. source="product_search" 응답에는
  // SimilarNameItem 타입 선언에 없는 image_url·price_24h가 실제로 포함돼 있음
  // (ChatInput.svelte handlePopupProductSelect와 동일한 확장 캐스팅 패턴 재사용).
  // stock_quantity는 이 화면 어디에도 렌더링되지 않는 필드라 0 기본값으로 충분(저장
  // 페이로드에도 포함 안 됨 — saveOptions() 참고).
  function onOptionSuggestSelect(item: SimilarNameItem): void {
    const extended = item as SimilarNameItem & { image_url?: string | null; price_24h?: number | null }
    addOptionProduct({
      id: extended.id,
      name: extended.name,
      price_24h: extended.price_24h ?? 0,
      stock_quantity: 0,
      image_url: extended.image_url ?? null,
    })
  }

  // 옵션으로 담은 결합상품의 구성품(표시 전용 — 저장 값·변경 감지에 넣지 않는다)
  let addedComponents = $state<Record<string, BundleComponentView[]>>({})
  let optionComponents = $derived({ ...(product.option_bundle_components ?? {}), ...addedComponents })
  // 결합상품인데 구성상품이 0개인 옵션 — 펼침에 안내를 보여준다
  let emptyBundleIds = $state<string[]>([])
  let optionIdKey = $derived(localOptions.map((o) => o.option_product_id).join(','))
  $effect(() => {
    const ids = optionIdKey ? optionIdKey.split(',') : []
    let stale = false
    void fetchEmptyBundleIds(ids).then((found) => {
      if (!stale) emptyBundleIds = found
    })
    return () => { stale = true }
  })

  function addOptionProduct(item: OptionSearchResult) {
    if (item.id === product.id) {
      csToast.info('자기 자신은 옵션상품으로 추가할 수 없습니다.')
      return
    }
    if (localOptions.some((o) => o.option_product_id === item.id)) {
      csToast.info('이미 추가된 상품입니다.')
      return
    }
    localOptions = [
      ...localOptions,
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
      addedComponents = { ...addedComponents, [item.id]: parts }
    })
  }

  function removeOption(id: string) {
    localOptions = localOptions.filter((o) => o.option_product_id !== id)
  }

  function applyBulk() {
    localOptions = localOptions.map((o) => ({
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

  async function saveOptions() {
    if (isChildProduct) {
      csToast.warning('대표 상품에서 수정하세요.')
      return
    }
    if (isAnySaving) return
    // PRODUCT-NULL-RACE-1: product.id를 시작 시점에 스냅샷(handleSectionSave 주석 참고) —
    // 실제로 이 지점에서 "저장은 성공했는데 catch에 걸려 실패 토스트가 뜨는" 증상이
    // 재현됐다(2026-09-28, Stephen 제보로 발견).
    const savedProductId = product.id
    isSavingOptions = true
    try {
      const fd = new FormData()
      fd.append('product_id', savedProductId)
      fd.append('section_type', 'options')
      fd.append('option_links', JSON.stringify(
        localOptions.map((o, i) => ({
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
      ))
      const res = await fetch('?/updateSection', { method: 'POST', body: fd })
      // OPT-SAVE-ERR-1(2026-09-28): action의 fail()은 HTTP 200 + type:'failure'로 오므로
      // res.ok가 아니라 deserialize로 판정해야 한다(saveBundles/retryProductCode와 동일 패턴).
      // res.ok만 보면 실제 실패 사유(세션 만료 등)가 전부 뭉뚱그려져 "저장에 실패했습니다"로만
      // 표시되고, CMS 중앙 게이트가 막은 경우 등 실제 원인을 알 수 없었다.
      const result = deserialize(await res.text()) as { type: string; data?: { error?: string } }
      if (result.type !== 'success') {
        csToast.error(result.data?.error ?? '저장에 실패했습니다.')
        return
      }
      await invalidateAll()
      onsectionsaved?.(savedProductId)
      csToast.success('저장됐습니다.')
    } catch {
      csToast.error('저장에 실패했습니다.')
    } finally {
      isSavingOptions = false
    }
  }

  // ── 결합상품 (bundle_links) ──────────────────────────────────
  interface BundleLink {
    bundle_product_id: string
    name: string
    components: Record<string, string> | null
    image_url: string | null
  }

  function parseBundleLinks(p: ProductDetail): BundleLink[] {
    const raw = p.bundle_links
    if (!raw) return []
    try {
      const arr = Array.isArray(raw) ? raw : JSON.parse(raw as string)
      return (arr as Record<string, unknown>[]).map((l) => ({
        bundle_product_id: (l.bundle_product_id as string),
        name: (l.bundle_name as string) ?? (l.name as string) ?? '',
        components: (l.components as Record<string, string> | null) ?? null,
        image_url: (l.image_url as string | null)?.replace(/^"|"$/g, '') ?? null,
      }))
    } catch { return [] }
  }

  let localBundles = $state<BundleLink[]>(parseBundleLinks(product))
  let bundleKeyword = $state('')
  let showBundleModal = $state(false)
  let bundleResults = $state<OptionSearchResult[]>([])
  let bundleSearching = $state(false)
  let isSavingBundles = $state(false)
  // PANEL-CLOSE-1: 기본정보/가격정책/대여정책/상품설명/구성품/사양(isSaving)·옵션상품
  // (isSavingOptions)·결합상품(isSavingBundles)·이미지(isAutoSaving)는 서로 독립된 저장
  // 플래그라, 한 탭 저장이 아직 끝나기 전(invalidateAll() 응답 대기 중)에 다른 탭을 연달아
  // 저장하면 invalidateAll() 요청 두 개가 겹쳐 호출될 수 있었다 — 실사용(프로덕션)에서 겹친
  // 요청 중 하나가 net::ERR_ABORTED로 취소되고, 그 여파로 선택된 상품 정보를 잃은 채 패널이
  // 닫힌 목록 화면으로 보이는 결함이 재현됨(2026-09-28). 네 플래그를 하나로 묶어 어느 탭에서든
  // 저장이 진행 중이면 다른 모든 탭의 저장 시도를 차단해 invalidateAll() 중복 호출 자체를 막는다.
  // PANEL-CLOSE-1 누락분 수정(2026-09-28): 상품설명(content) 탭의 isSavingContent가 이
  // 통합 플래그에서 빠져 있었다 — 상품설명 저장 중에 다른 탭을 저장하면(또는 그 반대) 여전히
  // invalidateAll() 중복 호출 경합이 가능한 상태였다.
  const isAnySaving = $derived(isSaving || isSavingOptions || isSavingBundles || isSavingContent || isSavingManuals || isAutoSaving)
  const isDirtyBundles = $derived.by(() => {
    const toKey = (bundles: BundleLink[]) =>
      JSON.stringify(bundles.map((b) => b.bundle_product_id))
    return toKey(localBundles) !== toKey(parseBundleLinks(product))
  })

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
    const data = found && ids ? orderByIds(found, ids) : found
    bundleSearching = false
    if (err) { csToast.error('상품 검색 중 오류가 발생했습니다.'); return }
    bundleResults = (data ?? []).map((p) => ({
      id: p.id,
      name: p.name,
      stock_quantity: p.stock_quantity ?? 0,
      image_url: p.image_urls[0] ?? null,
      price_24h: p.price_rules.find((r) => r.duration_type === '24h')?.price ?? 0,
    }))
  }

  // UX 흐름 단순화(2026-09-29, Stephen 지시) — onOptionSuggestSelect와 동일 이유·동일 패턴.
  function onBundleSuggestSelect(item: SimilarNameItem): void {
    const extended = item as SimilarNameItem & { image_url?: string | null; price_24h?: number | null }
    addBundleProduct({
      id: extended.id,
      name: extended.name,
      price_24h: extended.price_24h ?? 0,
      stock_quantity: 0,
      image_url: extended.image_url ?? null,
    })
  }

  function addBundleProduct(item: OptionSearchResult) {
    if (item.id === product.id) {
      csToast.warning('자기 자신을 결합상품으로 추가할 수 없습니다.')
      return
    }
    // Migration #572(2026-09-28, Stephen 지시): 옵션상품과 겹치는 상품도 결합상품으로 등록
    // 가능하도록 정책 변경 — 서버(upsert_product_bundle_links RPC)의 BUNDLE_OPTION_OVERLAP
    // 검증은 이미 제거했으나, 여기 클라이언트 쪽에 남아있던 동일 차단 로직을 놓쳐서 화면에서
    // 먼저 막히고 있었다(서버까지 요청이 가지도 않음) — 함께 제거.
    if (localBundles.some((b) => b.bundle_product_id === item.id)) {
      csToast.info('이미 추가된 상품입니다.')
      return
    }
    localBundles = [
      ...localBundles,
      {
        bundle_product_id: item.id,
        name: item.name,
        components: null,
        image_url: item.image_url,
      },
    ]
    showBundleModal = false
    bundleKeyword = ''
    bundleResults = []
  }

  function removeBundleProduct(id: string) {
    localBundles = localBundles.filter((b) => b.bundle_product_id !== id)
  }

  async function saveBundles() {
    if (isChildProduct) {
      csToast.warning('대표 상품에서 수정하세요.')
      return
    }
    if (isAnySaving) return
    // PRODUCT-NULL-RACE-1: product.id를 시작 시점에 스냅샷(handleSectionSave 주석 참고)
    const savedProductId = product.id
    isSavingBundles = true
    try {
      const fd = new FormData()
      fd.append('product_id', savedProductId)
      fd.append('section_type', 'bundles')
      fd.append('bundle_links', JSON.stringify(
        localBundles.map((b, i) => ({
          bundle_product_id: b.bundle_product_id,
          display_order: i,
        }))
      ))
      const res = await fetch('?/updateSection', { method: 'POST', body: fd })
      // action의 fail()은 HTTP 200 + type:'failure'로 오므로 res.ok가 아니라 deserialize로 판정
      // (retryProductCode와 동일 패턴 — 중첩·중복 등 서버 거절 사유를 그대로 안내)
      const result = deserialize(await res.text()) as { type: string; data?: { error?: string } }
      if (result.type !== 'success') {
        csToast.error(result.data?.error ?? '저장에 실패했습니다.')
        return
      }
      await invalidateAll()
      onsectionsaved?.(savedProductId)
      csToast.success('저장됐습니다.')
    } catch {
      csToast.error('저장에 실패했습니다.')
    } finally {
      isSavingBundles = false
    }
  }

  const ALL_TABS: { key: TabKey; label: string }[] = [
    { key: 'basic', label: '기본정보' },
    { key: 'options', label: '옵션상품' },
    { key: 'bundles', label: '결합상품' },
    { key: 'pricing', label: '가격정책' },
    { key: 'rental', label: '대여정책' },
    { key: 'content', label: '상품설명' },
    { key: 'components', label: '구성품' },
    { key: 'images', label: '이미지' },
    { key: 'specs', label: '사양' },
    { key: 'history', label: '이력' },
  ]
  // 2026-09-29 정책: "결합상품" 탭은 products.is_bundle_product가 true인 상품에만 노출된다
  // (등록 시점에만 결정·영구 고정 — 기존 단일상품에 결합상품을 추가해 사후 전환하는 경로
  // 자체를 화면에서 차단). isChildProduct/tabsFilter 필터와 무관하게 마지막에 한 번 더 걸러
  // 어떤 경로로도 결합상품 탭이 잘못 노출되지 않게 한다.
  const TABS = $derived(
    (isChildProduct
      ? ALL_TABS.filter(t => t.key === 'history')
      : (tabsFilter ? ALL_TABS.filter(t => tabsFilter.includes(t.key)) : ALL_TABS)
    ).filter(t => t.key !== 'bundles' || !!product.is_bundle_product)
  )

  // 탭메뉴 수량 배지(2026-09-29, Stephen 지시) — 목록형 탭 6종(옵션상품·결합상품·구성품·
  // 이미지·사양·이력)에만 적용. 각 탭이 이미 들고 있는 로컬 state 배열의 길이를 그대로
  // 보여주는 순수 표시 전용 파생값 — 탭 내부 저장·로드·검증 로직은 전혀 참조하지 않는다.
  // '이력' 탭은 지연 로드(historyLoaded)라 아직 열어보지 않았으면 0으로 보임 — 이 배지
  // 표시를 위해 이력을 미리 로드하는 등 기존 지연로드 로직을 바꾸지 않는다(요청 조건 ①).
  const TAB_ITEM_COUNTS: Partial<Record<TabKey, number>> = $derived({
    options: localOptions.length,
    bundles: localBundles.length,
    components: localComponents.length,
    images: localImages.length,
    specs: localSpecs.length,
    history: historyRecords.length,
  })

  // ─── 상품 삭제 (삭제 안전 토스트 — $lib/utils/deleteSafetyToast.svelte.ts, cms-uiux.md §0-10-B 정본) ──
  // 삭제 성공 시 패널을 닫은 뒤 목록을 재조회해 삭제된 상품이 목록에서 즉시 사라지게 한다
  const deleteSafety = createDeleteSafetyToast({
    successMessage: '상품이 삭제됐습니다.',
    onSuccess: async () => {
      onclose()
      await invalidateAll()
    },
  })

  // ─── 상품 복제 (빠른 재고 등록) ───────────────────────────────
  let showCloneModal = $state(false)
  let cloneMode = $state<'new_product' | 'add_inventory'>('new_product')
  let cloneCount = $state(1)
  let cloneAutoCode = $state(true)
  let clonePartnerCode = $state(false)
  let clonePartnerComboRowId = $state('')
  let cloneAutoComboRowId = $state('')
  let isCloning = $state(false)
  // 자동 생성 모드에서 선택 가능한 이 상품 카테고리의 코드조합 전체
  const cloneCategoryCombos = $derived(categoryComboMap[product.category] ?? [])

  function openCloneModal(mode: 'new_product' | 'add_inventory' = 'new_product') {
    cloneMode = mode
    cloneCount = 1
    cloneAutoCode = mode === 'new_product'
    clonePartnerCode = false
    clonePartnerComboRowId = ''
    cloneAutoComboRowId = ''
    showCloneModal = true
  }

  function closeCloneModal() {
    if (!isCloning) showCloneModal = false
  }

  // 실행 전 사전 차단: 코드조합 미선택 / 이미 동일한 부모 코드품번 상품 존재
  const CLONE_BLOCK_MSG = '품번코드 미선택(동일 중복) 오류로 상품 등록할 수 없습니다.'
  function cloneBlockedByCode(): boolean {
    if (cloneMode !== 'new_product') return false
    const rowId = cloneAutoCode ? cloneAutoComboRowId : clonePartnerComboRowId
    if (!rowId) return true
    const combo = (cloneAutoCode ? cloneCategoryCombos : partnerComboItems).find((c) => c.combo_row_id === rowId)
    if (!combo) return true
    return combo.duplicate_parent_code
  }

  function handleCloneProduct() {
    isCloning = true
    // REFRESH-STALE-1(2026-08-25): 아래 invalidateAll() 도중 부모(+page.svelte)의 shallow-
    // routing 선택 상태가 흔들려, 제출 시점 이후에 rp.id/unit.id를 다시 읽으면(reactive
    // closure) 이미 다른 상품으로 바뀌어 있을 수 있다 — 반드시 제출 "시작 시점"의 product.id를
    // 지금 이 지역 변수로 고정해 콜백에 넘긴다.
    const sourceProductId = product.id
    const submittedMode = cloneMode
    return async ({ result }: { result: ActionResult }) => {
      isCloning = false
      if (result.type === 'success') {
        const data = result.data as { cloned?: number; createdIds?: string[]; mode?: string; warnings?: string[] } | undefined
        const cloned = data?.cloned ?? 0
        const warnings = data?.warnings ?? []
        showCloneModal = false
        await invalidateAll()  // 성공·실패 양쪽 모두 실제 생성분 목록 반영
        csToast.success(
          submittedMode === 'new_product'
            ? '새로운 상품이 등록되었습니다.'
            : `재고 ${cloned}개가 등록됐습니다.`
        )
        // BND-BATCH-1: 개별 항목 품번/가격 복사 실패 경고 표시
        for (const warn of warnings) {
          csToast.warning(warn)
        }
        // QR-AUTO-1: '빠른 재고 등록'으로 생성된 재고는 품번+QR이 즉시 발행되므로,
        // 부모 화면의 QR 노출 영역(일괄 인쇄 선택)에 자동 반영해 바로 노출되게 한다
        if (data?.mode === 'add_inventory' && data.createdIds && data.createdIds.length > 0) {
          oninventorycreated?.(data.createdIds, sourceProductId)
        }
      } else if (result.type === 'failure') {
        // BND-BATCH-1: 실패 시에도 모달 닫고 실제 생성분 목록 반영 (재시도는 관리자 직접 판단)
        const msg = (result.data as { error?: string } | undefined)?.error ?? '재고 등록 중 오류가 발생했습니다.'
        showCloneModal = false
        await invalidateAll()
        csToast.error(msg)
      } else {
        await applyAction(result)
      }
    }
  }

  // ─── 코드 재반영 (2026-08-25 재설계) ──────────────────────────
  // "새 상품으로 복제 + 품번(분류코드) 자동 생성"으로 생긴, 원본과 1단 계층 code_series가
  // 완전히 동일한 후발 중복 부모(product.hasOlderDuplicateCode)에서만 노출·동작한다.
  // 기존 retryCodeSeries(고아 부모 자가복구, no-op 안전장치)와는 별개 경로 —
  // 이 모달은 실제로 code_series를 새 조합코드로 재할당한다(reassignCodeSeries 액션).
  let showReassignModal = $state(false)
  let reassignComboRowId = $state('')
  let isReassigning = $state(false)

  function openReassignModal() {
    reassignComboRowId = ''
    showReassignModal = true
  }

  function closeReassignModal() {
    if (!isReassigning) showReassignModal = false
  }

  function handleReassignCodeSeries() {
    isReassigning = true
    return async ({ result }: { result: ActionResult }) => {
      isReassigning = false
      if (result.type === 'success') {
        showReassignModal = false
        await invalidateAll()
        csToast.success('기준 품번이 재할당됐습니다.')
      } else if (result.type === 'failure') {
        const msg = (result.data as { error?: string } | undefined)?.error ?? '코드 재반영에 실패했습니다.'
        csToast.error(msg)
      } else {
        await applyAction(result)
      }
    }
  }

</script>

<div class="panel-wrap">
<div class="detail-panel">

  <!-- 품번 행 — 자식(재고단위) 전용. 닫기 버튼은 상위 아코디언 헤더 토글 우측으로 이동 배치됨 -->
  {#if isChildProduct}
  <div class="ph-code-row">
    <span class="ph-code-label">품번</span>
    {#if product.product_code}
      <span class="ph-code-val">{product.product_code}</span>
    {:else}
      <span class="ph-code-pending">미발행</span>
      <button type="button" class="ph-code-retry-btn" onclick={retryProductCode} disabled={isRetryingCode}>
        {isRetryingCode ? '채번 중...' : '품번 채번'}
      </button>
    {/if}
  </div>
  {/if}

  <!-- 패널 헤더 본문 — 자식(재고단위) 전용. 부모 패널에서는 rep-section 카드가 대신함 -->
  {#if isChildProduct}
  <div class="ph-body">
    <!-- 대표 이미지 썸네일 (image_urls[0], thumb 사이즈) -->
    <div class="ph-thumb">
      {#if product.image_urls?.[0]}
        <img
          src={product.image_urls[0].replace('/large_', '/thumb_')}
          alt={product.name}
          class="ph-thumb-img"
        />
      {/if}
    </div>
    <div class="ph-left">
      <span class="ph-cat">{categoryLabel}</span>
      <h2 class="ph-name">{product.name}</h2>
      {#if product.product_caption}
        <p class="ph-caption">{product.product_caption}</p>
      {/if}
    </div>
    <div class="ph-right">
      <!-- QR-CONTENT-1: product_code를 QR 콘텐츠로 사용 -->
      <div class="qr-wrap">
        {#if product.product_code}
          <canvas bind:this={canvasEl} width="300" height="300" aria-label="상품 QR 코드"></canvas>
          <button class="qr-dl-btn" onclick={downloadQR} title="QR PNG 다운로드" type="button">↓ QR 저장</button>
        {:else}
          <div class="qr-placeholder" aria-label="품번 발급 후 QR 생성 가능">QR</div>
        {/if}
      </div>
    </div>
  </div>
  {:else}
  <!-- QR-HIDE-1: 부모는 실물 재고 단위가 아니므로 QR을 표시하지 않는다(레거시 부모의 자체
       품번이 있어도 동일) — §2-4 BND-7 정책 폐기, 텍스트 기준 품번 표시로 대체(+page.svelte
       rep-card-code). QR은 자식(재고)에만 노출한다. -->
  <!-- §2-3 레거시 폴백(migration 194): code_series가 없어도 product_code(레거시)만 있으면
       generate_inventory_product_code가 그 문자열을 역산해 정상 채번 가능 — 경고는 둘 다
       없을 때만 표시해야 함(둘 중 하나라도 있으면 '빠른 재고 등록' 정상 동작) -->
  {#if !product.code_series && !product.product_code}
  <!-- QR-RETRY-2: 등록 당시 품번 체계 설정 실패로 '빠른 재고 등록'이 막힌 상태 자가복구 -->
  <div class="ph-code-series-warn">
    <span>품번 체계가 설정되지 않아 빠른 재고 등록을 사용할 수 없습니다.</span>
    <button type="button" class="ph-code-retry-btn" onclick={retryCodeSeries} disabled={isRetryingSeries}>
      {isRetryingSeries ? '설정 중...' : '품번 체계 설정'}
    </button>
  </div>
  {:else if product.code_series}
  <!-- 코드 재반영(2026-08-25 재설계, Stephen 요청): "새 상품으로 복제 + 품번(분류코드)
       자동 생성"으로 원본과 완전히 동일한 1단 계층 code_series를 물려받은 "후발 중복" 부모
       (product.hasOlderDuplicateCode)에서만 버튼을 노출한다 — 복제 대상(원본) 쪽에는 표시되지
       않아 어느 쪽을 눌러야 하는지 헷갈리지 않는다. 클릭 시 카테고리 조합코드 그룹 목록에서
       새 코드품번을 선택하는 모달을 열고, 선택한 코드에 부모순번(2단 계층) 개념이 있으면
       reassignCodeSeries 액션이 즉시 원자적으로 채번해 실제로 다른 값으로 재할당한다. -->
  <div class="ph-code-row">
    <span class="ph-code-label">기준 품번</span>
    <span class="ph-code-val">{baseCodeDisplay(product)}</span>
    {#if product.hasOlderDuplicateCode}
      <button type="button" class="ph-code-retry-btn ph-code-retry-btn--reapply" onclick={openReassignModal}>
        코드 재반영
      </button>
    {/if}
  </div>
  {/if}
  {/if}

  <!-- 요약 바 -->
  <div class="summary-bar">
    <div class="summary-bar-left">
      <div class="summary-badges">
        <!-- PRICE-DUP-1(2026-09-28): 가격 배지는 이 패널 바로 위 rep-header(대표 상품정보
             미니카드)에 항상 노출돼 있어(접힌 상태에서도) 패널을 펼치면 동일 값이 바로 아래
             한 번 더 중복 표시되던 것을 제거 — 실제 편집 가능한 값은 가격정책 탭에만 남김.
             (과거 QR-DUP-1: 자식 선택 시 부모와 동일 값이라 부모 패널에서만 표시하던 조건도
             이번에 통째로 제거 — 애초에 항상 중복이었으므로) -->
        <span class="sb-date-badge">등록(수정): {formatDate(product.created_at)}</span>
      </div>
      <span class="sb-status-pill" class:sb-status-on={product.is_active}>
        {product.is_active ? '노출(ON)' : '미노출(OFF)'}
      </span>
      {#if !isChildProduct && rentalStatusCounts && (rentalStatusCounts.holding + rentalStatusCounts.outgoing + rentalStatusCounts.renting + rentalStatusCounts.returning + rentalStatusCounts.returned) > 0}
        <div class="sb-rental-status-row">
          {#if rentalStatusCounts.holding > 0}<span class="sb-rs-chip">예약중 {rentalStatusCounts.holding}</span>{/if}
          {#if rentalStatusCounts.outgoing > 0}<span class="sb-rs-chip">출고중 {rentalStatusCounts.outgoing}</span>{/if}
          {#if rentalStatusCounts.renting > 0}<span class="sb-rs-chip sb-rs-chip--active">대여중 {rentalStatusCounts.renting}</span>{/if}
          {#if rentalStatusCounts.returning > 0}<span class="sb-rs-chip">반납중 {rentalStatusCounts.returning}</span>{/if}
          {#if rentalStatusCounts.returned > 0}<span class="sb-rs-chip sb-rs-chip--done">반납완료 {rentalStatusCounts.returned}</span>{/if}
        </div>
      {/if}
    </div>
    {#if !isChildProduct && !tabsFilter}
    <button type="button" class="status-cta-btn" onclick={() => openCloneModal('add_inventory')}>상품 복제/재고 등록</button>
    {/if}
  </div>

  <!-- 탭 네비게이션 (탭이 1개로 제한된 경우 선택 UI 불필요 — 숨김) -->
  {#if TABS.length > 1}
  <div class="tab-nav" role="tablist">
    {#each TABS as tab}
      <button
        role="tab"
        aria-selected={activeTab === tab.key}
        class="tab-btn"
        class:active={activeTab === tab.key}
        onclick={() => switchTab(tab.key)}
        type="button"
      >{tab.label}{#if TAB_ITEM_COUNTS[tab.key] !== undefined}<span class="tab-count-badge" class:is-empty={TAB_ITEM_COUNTS[tab.key] === 0}>{TAB_ITEM_COUNTS[tab.key]}</span>{/if}</button>
    {/each}
  </div>
  {/if}

  <!-- 탭 콘텐츠 -->
  <div class="tab-content">

    <!-- ① 기본정보 -->
    {#if activeTab === 'basic'}
      <div class="section" role="tabpanel" onfocusin={blockChildInputFocus}>
        {#if isChildProduct}
          <div class="child-readonly-notice" role="status">재고 단위 상품입니다. 수정은 <strong>대표 상품</strong>에서 해주세요.</div>
        {/if}
        <div class="section-header">
          <span class="section-title">기본정보</span>
          {#if !isChildProduct}
          <button
            form="form-basic"
            type="submit"
            class="btn-save-inline"
            class:dirty={isDirtyBasic}
            disabled={!isDirtyBasic || isAnySaving}
          >{isSaving ? '저장 중...' : '저장'}</button>
          {/if}
        </div>
        <form id="form-basic" method="POST" action="?/updateSection" use:enhance={handleSectionSave} class="inline-form">
          <input type="hidden" name="product_id" value={product.id} />
          <input type="hidden" name="section_type" value="basic" />
          <input type="hidden" name="is_active" value={String(localBasic.is_active)} />
          <input type="hidden" name="option_only" value={String(localBasic.option_only)} />
          <input type="hidden" name="category" value={localBasic.category} />
          <div class="inline-row">
            <span class="vr-label">카테고리</span>
            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <div class="cat-picker-wrap" role="presentation" bind:this={catPickerRef}>
              <button type="button" class="cat-current" onclick={toggleCategoryPicker}>
                <span class="cat-current-label">{CATEGORY_LABEL[localBasic.category] ?? localBasic.category}</span>
                <span class="cat-caret" class:open={showCategoryPicker}>▾</span>
              </button>
            </div>
          </div>
          <div class="inline-row">
            <label class="vr-label" for="ib-name">상품명 <span class="required">*</span></label>
            <input id="ib-name" class="il-input" type="text" name="name"
              bind:value={localBasic.name} required />
          </div>
          <div class="inline-row">
            <label class="vr-label" for="ib-brand">브랜드</label>
            <input id="ib-brand" class="il-input" type="text" name="brand"
              bind:value={localBasic.brand} />
          </div>
          <div class="inline-row">
            <label class="vr-label" for="ib-caption">상품 카피</label>
            <div class="caption-wrap">
              <input id="ib-caption" class="il-input" type="text" name="caption"
                maxlength="20"
                placeholder="20자 이내 (한·영·숫자)"
                bind:value={localBasic.caption} />
              <span class="caption-counter" class:over={localBasic.caption.length >= 20}>{localBasic.caption.length}/20</span>
            </div>
          </div>
          <div class="inline-row">
            <span class="vr-label">노출 조건</span>
            <div class="toggle-wrap">
              <button
                type="button"
                class="toggle-btn"
                class:on={localBasic.is_active}
                onclick={() => { localBasic.is_active = !localBasic.is_active }}
                aria-pressed={localBasic.is_active}
                aria-label="노출 조건 전환"
              >
                <span class="toggle-thumb"></span>
              </button>
              <span class="toggle-state-label">{localBasic.is_active ? '노출(ON)' : '미노출(OFF)'}</span>
            </div>
          </div>
          <!-- 옵션 상품 전용(2026-09-01): ON이면 카탈로그·홈·하이프팩·검색 등 사용자 화면
               상품 썸네일 목록에서 제외되고, 다른 부모상품의 '옵션상품' 설정에서만 선택
               가능해진다(그 피커는 is_active만 검사하므로 별도 처리 불필요 —
               products.md §2-12). OFF(기본값)는 기존과 동일하게 정상 노출. 라디오 버튼
               2개짜리 그룹이 "노출 조건"과 나란히 있어 헷갈린다는 피드백으로 cms-uiux.md
               §7-8 표준 슬라이딩 토글(toggle-btn)로 전환(Stephen 2026-08-31 확정). -->
          <div class="inline-row">
            <span class="vr-label">옵션 상품</span>
            <div class="toggle-wrap">
              <button
                type="button"
                class="toggle-btn"
                class:on={localBasic.option_only}
                onclick={() => { localBasic.option_only = !localBasic.option_only }}
                aria-pressed={localBasic.option_only}
                aria-label="옵션 상품 전용 전환"
              >
                <span class="toggle-thumb"></span>
              </button>
              <span class="toggle-state-label">{localBasic.option_only ? '옵션 전용(썸네일 미노출)' : '일반(정상 노출)'}</span>
              {#if localBasic.option_only && product.option_only && product.option_only_unlinked}
                <span class="toggle-state-label toggle-state-warn">옵션으로 연결된 상품이 없어 고객에게 노출되지 않습니다.</span>
              {/if}
            </div>
          </div>
        </form>

        <!-- slug 편집 (별도 form) -->
        <form id="form-slug" method="POST" action="?/updateSection" use:enhance={handleSectionSave} class="inline-form">
          <input type="hidden" name="product_id" value={product.id} />
          <input type="hidden" name="section_type" value="slug" />
          <div class="inline-row">
            <label class="vr-label" for="ib-slug">슬러그</label>
            <div class="slug-edit-wrap">
              <input id="ib-slug" class="il-input vr-mono" type="text" name="slug"
                bind:value={localSlug}
                pattern="[a-z0-9\-]+"
                placeholder="영소문자·숫자·하이픈만" />
              {#if !isChildProduct}
              <button form="form-slug" type="submit" class="btn-save-inline"
                class:dirty={isDirtySlug}
                disabled={!isDirtySlug || isAnySaving}>
                {isSaving ? '저장 중...' : '저장'}
              </button>
              {/if}
            </div>
          </div>
        </form>

        <!-- 장치 정보 (읽기 전용) -->
        {#if product.assets && product.assets.length > 0}
          <div class="device-info-section">
            <div class="device-card-list">
              {#each product.assets as asset (asset.id)}
                <div class="device-card">
                  <div class="device-card-thumb">
                    {#if asset.label_image_url}
                      <img src={asset.label_image_url} alt="장치 라벨 스캔" class="device-thumb-img" />
                    {:else}
                      <div class="device-thumb-placeholder">
                        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                          <rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/>
                        </svg>
                      </div>
                    {/if}
                  </div>
                  <div class="device-card-info">
                    <div class="device-card-row">
                      <span class="device-label">자산코드</span>
                      <span class="device-value mono">{asset.asset_code ?? '—'}</span>
                    </div>
                    <div class="device-card-row">
                      <span class="device-label">시리얼번호</span>
                      <span class="device-value mono">{asset.serial_number ?? '—'}</span>
                    </div>
                    {#if asset.ocr_raw_text}
                      <div class="device-card-row">
                        <span class="device-label">OCR 스캔</span>
                        <span class="device-value ocr-text">{asset.ocr_raw_text}</span>
                      </div>
                    {/if}
                    <div class="device-card-row">
                      <span class="device-label">보관위치</span>
                      <span class="device-value">{asset.warehouse_location ?? '—'}</span>
                    </div>
                    {#if asset.condition_notes}
                      <div class="device-card-row">
                        <span class="device-label">비고</span>
                        <span class="device-value">{asset.condition_notes}</span>
                      </div>
                    {/if}
                  </div>
                  <div class="device-card-status">
                    <span class="device-status-badge"
                      class:badge-active={asset.status === 'available'}
                      class:badge-inactive={asset.status !== 'available' && asset.status !== 'rented'}
                      class:badge-rented={asset.status === 'rented'}
                    >{asset.status === 'available' ? '대여가능' : asset.status === 'rented' ? '대여중' : asset.status}</span>
                  </div>
                </div>
              {/each}
            </div>
          </div>
        {:else if product.assets}
          <div class="device-info-section">
            <p class="no-device-msg">장치 정보</p>
          </div>
        {/if}

      </div>
    {/if}

    <!-- ② 옵션상품 -->
    {#if activeTab === 'options'}
      <div class="section" role="tabpanel" onfocusin={blockChildInputFocus}>
        <div class="section-header">
          <span class="section-title">옵션상품</span>
          {#if !isChildProduct}
          <button type="button" class="btn-save-inline"
            class:dirty={isDirtyOptions}
            disabled={!isDirtyOptions || isAnySaving}
            onclick={saveOptions}>
            {isSavingOptions ? '저장 중...' : '저장'}
          </button>
          {/if}
        </div>

        {#if isChildProduct}
          <div class="child-readonly-notice" role="status">재고 단위 상품입니다. 수정은 <strong>대표 상품</strong>에서 해주세요.</div>
        {/if}

        <p class="section-desc">함께 대여 가능한 옵션상품을 상품 DB에서 검색해 추가합니다.</p>

        <!-- 검색 입력폼 -->
        <div class="option-search-row">
          <div class="option-search-field">
            <CmsSimilarNameInput
              id="opt-search"
              floating={true}
              bind:value={optionKeyword}
              source="product_search"
              activeOnly={true}
              excludeId={product.id}
              placeholder="상품명 또는 키워드 입력 후 검색..."
              categoryLabels={{}}
              onselect={onOptionSuggestSelect}
            >
              {#snippet field(c)}
                <input
                  type="text"
                  class="opt-search-input"
                  id={c.id}
                  placeholder={c.placeholder}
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
          <button type="button" class="btn-opt-search" onclick={searchOptionProducts} disabled={optionSearching}>
            {optionSearching ? '검색 중...' : '검색'}
          </button>
        </div>

        <!-- 검색 결과 모달 -->
        {#if showOptionModal}
          <div class="option-modal-backdrop" onclick={() => { showOptionModal = false }} role="presentation">
            <div class="option-modal" role="dialog" aria-modal="true" aria-label="옵션상품 검색 결과" onclick={(e) => e.stopPropagation()}>
              <div class="option-modal-header">
                <p class="option-modal-title">검색 결과</p>
                <button type="button" class="option-modal-close" onclick={() => { showOptionModal = false }} aria-label="닫기">✕</button>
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
                        <img src={item.image_url} alt={item.name} class="option-result-thumb" width="56" height="42" loading="lazy" />
                      {:else}
                        <div class="option-result-thumb option-result-thumb--empty">No img</div>
                      {/if}
                      <div class="option-result-info">
                        <p class="option-result-name">{item.name}</p>
                      </div>
                      <button type="button" class="btn-add-option" onclick={() => addOptionProduct(item)}>추가</button>
                    </li>
                  {/each}
                </ul>
              {/if}
            </div>
          </div>
        {/if}

        <!-- 선택된 옵션 목록 -->
        {#if localOptions.length > 0}
          <div class="bulk-row">
            <span class="bulk-label">일괄 적용</span>
            <div class="opt-combo-group">
              <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={bulkRequired}
                onclick={() => { bulkRequired = !bulkRequired; if (bulkRequired) bulkSingleSelect = false }}>필수 선택</button>
              <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={bulkMinSelectRequired}
                onclick={() => { bulkMinSelectRequired = !bulkMinSelectRequired }}>최소 1개 선택 필수</button>
              <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={bulkDeliveryDisabled}
                onclick={() => { bulkDeliveryDisabled = !bulkDeliveryDisabled }}>배송 대여 불가</button>
              <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={bulkFree}
                onclick={() => { bulkFree = !bulkFree }}>무료 제공</button>
              <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={bulkQtyFollowsMain}
                onclick={() => { bulkQtyFollowsMain = !bulkQtyFollowsMain; if (bulkQtyFollowsMain) bulkLimitToMainQty = false }}>수량 본상품 연동</button>
              <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={bulkLimitToMainQty}
                onclick={() => { bulkLimitToMainQty = !bulkLimitToMainQty; if (bulkLimitToMainQty) bulkQtyFollowsMain = false }}>본 상품 수량으로 제한</button>
              <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={bulkSingleSelect}
                onclick={() => { bulkSingleSelect = !bulkSingleSelect; if (bulkSingleSelect) bulkRequired = false }}>단일 선택(다중선택 제한)</button>
            </div>
            <button type="button" class="btn-bulk-apply" onclick={applyBulk}>적용</button>
          </div>
          <CmsDragList bind:items={localOptions} itemKey={(o) => o.option_product_id} class="selected-option-list">
            {#snippet renderItem(opt, _i)}
              <div class="selected-option-card" class:selected-option-card--parts={(optionComponents[opt.option_product_id]?.length ?? 0) > 0 || emptyBundleIds.includes(opt.option_product_id)}>
                {#if opt.image_url}
                  <img src={opt.image_url} alt={opt.name} class="selected-option-thumb" width="64" height="48" loading="lazy" />
                {:else}
                  <div class="selected-option-thumb selected-option-thumb--empty">No img</div>
                {/if}
                <div class="selected-option-info">
                  <p class="selected-option-name">{opt.name}</p>
                  <div class="selected-option-cbs">
                    <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={opt.is_required}
                      onclick={() => { opt.is_required = !opt.is_required; if (opt.is_required) opt.single_select = false }}>필수 선택</button>
                    <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={opt.min_select_required}
                      onclick={() => { opt.min_select_required = !opt.min_select_required }}>최소 1개 선택 필수</button>
                    <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={opt.delivery_rental_disabled}
                      onclick={() => { opt.delivery_rental_disabled = !opt.delivery_rental_disabled }}>배송 대여 불가</button>
                    <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={opt.is_free}
                      onclick={() => { opt.is_free = !opt.is_free }}>무료 제공</button>
                    <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={opt.qty_follows_main}
                      onclick={() => { opt.qty_follows_main = !opt.qty_follows_main; if (opt.qty_follows_main) opt.limit_to_main_qty = false }}>수량 본상품 연동</button>
                    <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={opt.limit_to_main_qty}
                      onclick={() => { opt.limit_to_main_qty = !opt.limit_to_main_qty; if (opt.limit_to_main_qty) opt.qty_follows_main = false }}>본 상품 수량으로 제한</button>
                    <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={opt.single_select}
                      onclick={() => { opt.single_select = !opt.single_select; if (opt.single_select) opt.is_required = false }}>단일 선택(다중선택 제한)</button>
                  </div>
                  <BundleComponentToggle iconOnly components={optionComponents[opt.option_product_id] ?? []} emptyNotice={emptyBundleIds.includes(opt.option_product_id)} />
                </div>
                <button type="button" class="remove-btn" onclick={() => removeOption(opt.option_product_id)} aria-label="{opt.name} 옵션 제거">✕</button>
              </div>
            {/snippet}
          </CmsDragList>
        {:else}
          <p class="no-option-msg">{optionNamesLoaded ? '추가된 옵션상품이 없습니다.' : '로딩 중...'}</p>
        {/if}
      </div>
    {/if}

    <!-- ② 결합상품 -->
    {#if activeTab === 'bundles'}
      <div class="section" role="tabpanel" onfocusin={blockChildInputFocus}>
        <div class="section-header">
          <span class="section-title">결합상품</span>
          {#if !isChildProduct}
          <button type="button" class="btn-save-inline"
            class:dirty={isDirtyBundles}
            disabled={!isDirtyBundles || isAnySaving || !!product.bundleLinksError}
            onclick={saveBundles}>
            {isSavingBundles ? '저장 중...' : '저장'}
          </button>
          {/if}
        </div>

        {#if isChildProduct}
          <div class="child-readonly-notice" role="status">재고 단위 상품입니다. 수정은 <strong>대표 상품</strong>에서 해주세요.</div>
        {/if}

        {#if product.bundleLinksError}
          <div class="child-readonly-notice" role="alert">결합상품을 불러오지 못했습니다. 페이지를 새로고침 후 다시 시도해주세요.</div>
        {/if}

        <p class="section-desc">이 상품을 패키지로 구성할 때 함께 포함되는 결합상품을 상품 DB에서 검색해 추가합니다.</p>

        <!-- 검색 입력폼 -->
        <div class="option-search-row">
          <div class="option-search-field">
            <CmsSimilarNameInput
              id="bnd-search"
              floating={true}
              bind:value={bundleKeyword}
              source="product_search"
              activeOnly={true}
              excludeId={product.id}
              limit={20}
              placeholder="상품명 또는 키워드 입력 후 검색..."
              categoryLabels={{}}
              onselect={onBundleSuggestSelect}
            >
              {#snippet field(c)}
                <input
                  type="text"
                  class="opt-search-input"
                  id={c.id}
                  placeholder={c.placeholder}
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
          <button type="button" class="btn-opt-search" onclick={searchBundleProducts} disabled={bundleSearching}>
            {bundleSearching ? '검색 중...' : '검색'}
          </button>
        </div>

        <!-- 검색 결과 모달 -->
        {#if showBundleModal}
          <div class="option-modal-backdrop" onclick={() => { showBundleModal = false }} role="presentation">
            <div class="option-modal" role="dialog" aria-modal="true" aria-label="결합상품 검색 결과" onclick={(e) => e.stopPropagation()}>
              <div class="option-modal-header">
                <p class="option-modal-title">검색 결과</p>
                <button type="button" class="option-modal-close" onclick={() => { showBundleModal = false }} aria-label="닫기">✕</button>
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
                        <img src={item.image_url} alt={item.name} class="option-result-thumb" width="56" height="42" loading="lazy" />
                      {:else}
                        <div class="option-result-thumb option-result-thumb--empty">No img</div>
                      {/if}
                      <div class="option-result-info">
                        <p class="option-result-name">{item.name}</p>
                      </div>
                      <button type="button" class="btn-add-option" onclick={() => addBundleProduct(item)}>추가</button>
                    </li>
                  {/each}
                </ul>
              {/if}
            </div>
          </div>
        {/if}

        <!-- 선택된 결합상품 목록 -->
        {#if localBundles.length > 0}
          <CmsDragList bind:items={localBundles} itemKey={(b) => b.bundle_product_id} class="selected-option-list">
            {#snippet renderItem(bnd, _i)}
              <div class="selected-option-card">
                {#if bnd.image_url}
                  <img src={bnd.image_url} alt={bnd.name} class="selected-option-thumb" width="64" height="48" loading="lazy" />
                {:else}
                  <div class="selected-option-thumb selected-option-thumb--empty">No img</div>
                {/if}
                <div class="selected-option-info">
                  <p class="selected-option-name">{bnd.name}</p>
                </div>
                <button type="button" class="remove-btn" onclick={() => removeBundleProduct(bnd.bundle_product_id)} aria-label="{bnd.name} 결합상품 제거">✕</button>
              </div>
            {/snippet}
          </CmsDragList>
        {:else}
          <p class="no-option-msg">추가된 결합상품이 없습니다.</p>
        {/if}
      </div>
    {/if}

    <!-- ③ 가격정책 -->
    {#if activeTab === 'pricing'}
      <div class="section" role="tabpanel" onfocusin={blockChildInputFocus}>
        {#if isChildProduct}
          <div class="child-readonly-notice" role="status">재고 단위 상품입니다. 수정은 <strong>대표 상품</strong>에서 해주세요.</div>
        {/if}
        <div class="section-header">
          <span class="section-title">가격정책</span>
          {#if !isChildProduct}
          <button
            form="form-pricing"
            type="submit"
            class="btn-save-inline"
            class:dirty={isDirtyPricing}
            disabled={!isDirtyPricing || isAnySaving}
          >{isSaving ? '저장 중...' : '저장'}</button>
          {/if}
        </div>
        <form id="form-pricing" method="POST" action="?/updateSection" use:enhance={handleSectionSave} class="inline-form">
          <input type="hidden" name="product_id" value={product.id} />
          <input type="hidden" name="section_type" value="pricing" />
          <!-- 서버 제출용 raw 숫자 (콤마 제거) -->
          <input type="hidden" name="price_12h"            value={localPricing.price_12h.replace(/,/g, '')} />
          <input type="hidden" name="price_24h"            value={localPricing.price_24h.replace(/,/g, '')} />
          <input type="hidden" name="price_monthly"        value={localPricing.price_monthly.replace(/,/g, '')} />
          <input type="hidden" name="deposit_amount"       value={localPricing.deposit_amount.replace(/,/g, '')} />
          <input type="hidden" name="late_fee_per_hour"    value={localPricing.late_fee_per_hour.replace(/,/g, '')} />
          <input type="hidden" name="damage_fee_percentage" value={localPricing.damage_fee_percentage} />
          <input type="hidden" name="sale_price"           value={localPricing.sale_price.replace(/,/g, '')} />
          <input type="hidden" name="sale_only"            value={String(localSaleOnly)} />
          <input type="hidden" name="price_display_mode"   value={localPriceMode ?? ''} />
          <div class="inline-row" class:row-disabled={localSaleOnly}>
            <span class="vr-label">요금 대체 표기</span>
            <div class="opt-combo-group" role="group" aria-label="요금 대체 표기">
              {#each PRICE_DISPLAY_MODE_OPTIONS as mode (mode.value)}
                <button type="button" class="opt-combo-btn" class:opt-combo-btn--on={localPriceMode === mode.value}
                  aria-pressed={localPriceMode === mode.value} disabled={localSaleOnly}
                  onclick={() => togglePriceMode(mode.value)}>{mode.label}</button>
              {/each}
            </div>
          </div>
          <!-- 대여 요금 항목 (sale_only 체크 시 비활성) -->
          <div class="inline-row" class:row-disabled={localSaleOnly}>
            <label class="vr-label" for="ip-12h">12시간 요금</label>
            <input id="ip-12h" class="il-input il-number" type="text" inputmode="numeric" placeholder="0"
              disabled={localSaleOnly}
              value={localPricing.price_12h}
              oninput={(e) => handlePriceInput('price_12h', e.currentTarget.value, isComposingEvent(e))}
              oncompositionend={(e) => handlePriceInput('price_12h', e.currentTarget.value)} />
          </div>
          <div class="inline-row" class:row-disabled={localSaleOnly}>
            <label class="vr-label" for="ip-24h">24시간(1일)</label>
            <input id="ip-24h" class="il-input il-number" type="text" inputmode="numeric" placeholder="0"
              disabled={localSaleOnly}
              value={localPricing.price_24h}
              oninput={(e) => handlePriceInput('price_24h', e.currentTarget.value, isComposingEvent(e))}
              oncompositionend={(e) => handlePriceInput('price_24h', e.currentTarget.value)} />
          </div>
          <div class="inline-row" class:row-disabled={localSaleOnly}>
            <label class="vr-label" for="ip-mo">월간 요금</label>
            <input id="ip-mo" class="il-input il-number" type="text" inputmode="numeric" placeholder="0"
              disabled={localSaleOnly}
              value={localPricing.price_monthly}
              oninput={(e) => handlePriceInput('price_monthly', e.currentTarget.value, isComposingEvent(e))}
              oncompositionend={(e) => handlePriceInput('price_monthly', e.currentTarget.value)} />
          </div>
          <!-- 판매금액 + 판매만 가능 체크박스 (월간요금 다음) -->
          <div class="inline-row">
            <label class="vr-label" for="ip-sale">판매금액</label>
            <input id="ip-sale" class="il-input il-number" type="text" inputmode="numeric" placeholder="0"
              value={localPricing.sale_price}
              oninput={(e) => handlePriceInput('sale_price', e.currentTarget.value, isComposingEvent(e))}
              oncompositionend={(e) => handlePriceInput('sale_price', e.currentTarget.value)} />
            <!-- svelte-ignore a11y_label_has_associated_control -->
            <label class="sale-only-label">
              <input
                type="checkbox"
                class="sale-only-cb"
                checked={localSaleOnly}
                onchange={(e) => {
                  localSaleOnly = e.currentTarget.checked
                  if (localSaleOnly) localPriceMode = null
                  if (e.currentTarget.checked) csToast.warning('판매금액만 표시되고 대여 불가능합니다.')
                }}
              />
              <span>판매만 가능</span>
            </label>
          </div>
          <div class="inline-row" class:row-disabled={localSaleOnly}>
            <label class="vr-label" for="ip-dep">보증금</label>
            <input id="ip-dep" class="il-input il-number" type="text" inputmode="numeric" placeholder="0"
              disabled={localSaleOnly}
              value={localPricing.deposit_amount}
              oninput={(e) => handlePriceInput('deposit_amount', e.currentTarget.value, isComposingEvent(e))}
              oncompositionend={(e) => handlePriceInput('deposit_amount', e.currentTarget.value)} />
          </div>
          <div class="inline-row" class:row-disabled={localSaleOnly}>
            <label class="vr-label" for="ip-late">연체료/시간</label>
            <input id="ip-late" class="il-input il-number" type="text" inputmode="numeric" placeholder="0"
              disabled={localSaleOnly}
              value={localPricing.late_fee_per_hour}
              oninput={(e) => handlePriceInput('late_fee_per_hour', e.currentTarget.value, isComposingEvent(e))}
              oncompositionend={(e) => handlePriceInput('late_fee_per_hour', e.currentTarget.value)} />
          </div>
          <div class="inline-row" class:row-disabled={localSaleOnly}>
            <label class="vr-label" for="ip-dmg">손상배상 (%)</label>
            <input id="ip-dmg" class="il-input il-number" type="number" name="_unused_dmg"
              min="0" max="100" step="1" placeholder="0"
              disabled={localSaleOnly}
              bind:value={localPricing.damage_fee_percentage} />
          </div>
        </form>
      </div>
    {/if}

    <!-- ④ 대여정책 -->
    {#if activeTab === 'rental'}
      <div class="section" role="tabpanel" onfocusin={blockChildInputFocus}>
        <div class="section-header">
          <span class="section-title">대여정책</span>
          {#if !isChildProduct}
          <button
            form="form-rental"
            type="submit"
            class="btn-save-inline"
            class:dirty={isDirtyRental}
            disabled={!isDirtyRental || isAnySaving}
          >{isSaving ? '저장 중...' : '저장'}</button>
          {/if}
        </div>
        {#if isChildProduct}
          <div class="child-readonly-notice" role="status">재고 단위 상품입니다. 수정은 <strong>대표 상품</strong>에서 해주세요.</div>
        {/if}
        <form id="form-rental" method="POST" action="?/updateSection" use:enhance={handleSectionSave} class="inline-form">
          <input type="hidden" name="product_id" value={product.id} />
          <input type="hidden" name="section_type" value="rental" />
          <input type="hidden" name="allowed_period_ids" value={JSON.stringify(localPeriodIds)} />
          <input type="hidden" name="allowed_method_ids" value={JSON.stringify(localMethodIds)} />
          <input type="hidden" name="allowed_pickup_ids" value={JSON.stringify(localPickupIds)} />
          <input type="hidden" name="shipping_round_trip" value={String(shipRoundTrip)} />
          <input type="hidden" name="shipping_delivery"   value={String(shipDelivery)} />
          <input type="hidden" name="shipping_return"     value={String(shipReturn)} />

          <!-- 허용 대여 기간 -->
          <div class="inline-row inline-row--wrap">
            <span class="vr-label">허용 대여 기간</span>
            {#if rentalPeriods.length === 0}
              <a href="/cms/set/rental" class="il-empty-link">대여 설정에서 등록</a>
            {:else}
              <div class="combo-chips">
                {#each rentalPeriods as period}
                  <button
                    type="button"
                    class="combo-row-btn"
                    class:combo-row-selected={localPeriodIds.includes(period.id)}
                    onclick={() => togglePeriod(period.id)}
                  >{period.name}</button>
                {/each}
              </div>
            {/if}
          </div>

          <!-- 허용 대여 방식 -->
          <div class="inline-row inline-row--wrap">
            <span class="vr-label">허용 대여 방식</span>
            {#if rentalMethods.length === 0}
              <a href="/cms/set/rental" class="il-empty-link">대여 설정에서 등록</a>
            {:else}
              <div class="combo-chips">
                {#each rentalMethods as method}
                  <button
                    type="button"
                    class="combo-row-btn"
                    class:combo-row-selected={localMethodIds.includes(method.id)}
                    onclick={() => toggleMethod(method.id)}
                  >{method.name}</button>
                {/each}
              </div>
            {/if}
          </div>

          <!-- 허용 방문 지점 -->
          {#if pickupPoints.length > 0}
            <div class="inline-row inline-row--wrap">
              <span class="vr-label">허용 방문 지점</span>
              <div class="combo-chips">
                {#each pickupPoints as pt}
                  <button
                    type="button"
                    class="combo-row-btn"
                    class:combo-row-selected={localPickupIds.includes(pt.id)}
                    onclick={() => togglePickup(pt.id)}
                  >
                    {pt.name}
                    {#if pt.address}<span class="combo-sub">{pt.address}</span>{/if}
                  </button>
                {/each}
              </div>
            </div>
          {/if}
        </form>

        <!-- 배송 정책 — 상품별 옵션 선택 -->
        <div class="inline-row inline-row--wrap rental-shipping-row">
          <span class="vr-label">배송 정책</span>
          {#if shippingSettings}
            {#if !shippingSettings.enable_round_trip && !shippingSettings.enable_delivery && !shippingSettings.enable_return}
              <a href="/cms/set/rental" class="il-empty-link">배송 설정에서 등록</a>
            {:else}
              <div class="shipping-form">
                <div class="shipping-combo-wrap">
                  {#if shippingSettings.enable_round_trip}
                    <button
                      type="button"
                      class="ship-combo-btn"
                      class:ship-combo-btn--on={shipRoundTrip}
                      onclick={() => { shipRoundTrip = !shipRoundTrip }}
                    >
                      왕복 요금
                      <span class="ship-fee">{(shippingSettings.round_trip_fee ?? 0).toLocaleString()}원</span>
                    </button>
                  {/if}
                  {#if shippingSettings.enable_delivery}
                    <button
                      type="button"
                      class="ship-combo-btn"
                      class:ship-combo-btn--on={shipDelivery}
                      onclick={() => { shipDelivery = !shipDelivery }}
                    >
                      배송요금
                      <span class="ship-fee">{(shippingSettings.delivery_fee ?? 0).toLocaleString()}원</span>
                    </button>
                  {/if}
                  {#if shippingSettings.enable_return}
                    <button
                      type="button"
                      class="ship-combo-btn"
                      class:ship-combo-btn--on={shipReturn}
                      onclick={() => { shipReturn = !shipReturn }}
                    >
                      반송요금
                      <span class="ship-fee">{(shippingSettings.return_fee ?? 0).toLocaleString()}원</span>
                    </button>
                  {/if}
                </div>

                {#if shippingSettings.shipping_guide}
                  <p class="shipping-guide-text">{shippingSettings.shipping_guide}</p>
                {/if}
              </div>
            {/if}
          {:else}
            <a href="/cms/set/rental" class="il-empty-link">배송 설정에서 등록</a>
          {/if}
        </div>
      </div>
    {/if}

    <!-- ⑤ 상품설명(content_blocks) -->
    {#if activeTab === 'content'}
      <div class="section" role="tabpanel" onfocusin={blockChildInputFocus}>
        {#if isChildProduct}
          <div class="child-readonly-notice" role="status">재고 단위 상품입니다. 수정은 <strong>대표 상품</strong>에서 해주세요.</div>
        {/if}
        <div class="section-header">
          <span class="section-title">상품설명</span>
          {#if !isChildProduct}
          <button type="button" class="btn-save-inline"
            class:dirty={isDirtyContent}
            disabled={!isDirtyContent || isAnySaving}
            onclick={saveContent}>
            {isSavingContent ? '저장 중...' : '저장'}
          </button>
          {/if}
        </div>
        {#key contentEditorKey}
          <div class="content-editor-box">
            <RichContentEditor
              bind:this={contentEditorRef}
              bind:blocks={localContentBlocks}
              bind:keywords={localKeywords}
              bind:cardKeywords={localCardKeywords}
              variant="cms"
              previewHref={`/products/${product.parent_product_id ?? product.id}`}
              readonly={isChildProduct}
              placeholder="상품설명을 입력하세요"
            />
          </div>
        {/key}
        <!-- 상품설명서(PDF) — 편집기 아래 목록. 파일 변경·추가·삭제·PDF 보기 -->
        <div class="manuals-box">
          <div class="section-header">
            <span class="section-title">상품설명서 (PDF)</span>
            {#if isSavingManuals}<span class="img-status saving">저장 중...</span>{/if}
          </div>
          <ProductManualsEditor
            files={manualFiles}
            productId={product.id}
            readonly={isChildProduct}
            disabled={isAnySaving}
            variant="panel"
            onchange={saveManuals}
          />
        </div>
      </div>
    {/if}

    <!-- ⑤ 이미지 — 통합 모드 (보기+수정 결합, 자동저장) -->
    {#if activeTab === 'images'}
      <div class="section img-section" role="tabpanel">

        <!-- 섹션 헤더 (수정 버튼 없음) -->
        <div class="section-header">
          <span class="section-title">이미지 ({localImages.filter(Boolean).length}장)</span>
          <div class="img-header-status">
            {#if isUploading}
              <span class="img-status uploading">업로드 중...</span>
            {:else if isAutoSaving}
              <span class="img-status saving">저장 중...</span>
            {:else if uploadError}
              <span class="img-status error">{uploadError}</span>
            {/if}
          </div>
        </div>

        <!-- 자식 상품 선택 시 이미지 관리 안내 -->
        {#if isChildProduct}
          <div class="child-readonly-notice" role="status">재고 단위 상품입니다. 수정은 <strong>대표 상품</strong>에서 해주세요.</div>
        {/if}

        <!-- 드롭존 (클릭: 파일 피커 / 드래그: 파일 업로드) -->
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
          <p class="dz-text" class:dz-covered={pendingFiles.length > 0}>이미지를 드래그하거나 클릭하여 업로드</p>
          <button
            type="button"
            class="dz-url-btn"
            class:dz-covered={pendingFiles.length > 0}
            onclick={toggleUrlInput}
            aria-label="URL로 이미지 추가"
          >+URL</button>
          <!-- 드래그·파일 선택 뒤 등록 대상 선택 — 안내 문구를 덮고, 안에서 누른 것은 파일 선택 창으로 번지지 않는다 -->
          {#if pendingFiles.length > 0}
            <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
            <div
              class="upload-target-row"
              role="group"
              aria-label="이미지 등록 대상 선택"
              onclick={(e) => e.stopPropagation()}
              onkeydown={(e) => e.stopPropagation()}
            >
              <button type="button" class="upload-target-chip" disabled={isAnySaving || isUploading} onclick={() => applyUploadTarget('common')}>공통 이미지</button>
              <button type="button" class="upload-target-chip" disabled={isAnySaving || isUploading} onclick={() => applyUploadTarget('mobile')}>모바일 이미지</button>
              <button type="button" class="btn-icon-close" onclick={() => (pendingFiles = [])} aria-label="이미지 등록 취소">✕</button>
            </div>
          {/if}
        </div>

        <!-- URL 입력 (접이식) -->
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

        <!-- 이미지 카드 그리드 -->
        {#snippet mobSlot(src: string, label: string)}
          {@const mob = mobileOf(src)}
          <div class="img-mob-slot" class:primary={mobileRepSrc === src}>
            <button
              type="button"
              class="img-mob-view"
              onclick={() => clickMobSlot(src)}
              onmousedown={(e) => { if (e.button === 0) startMobHold(src) }}
              onmouseup={cancelMobHold}
              ondragstart={(e) => { e.preventDefault(); leaveMobSlot() }}
              onmouseleave={leaveMobSlot}
              aria-label={`${label} 모바일 전용 이미지 보기${mobileRepSrc === src ? ' (모바일 대표)' : ''}`}
              title={mob?.primary ? '클릭: 크게 보기 · 2초간 누르기: 모바일 대표 해제(PC 대표를 따름)' : '클릭: 크게 보기 · 2초간 누르기: 모바일 대표 이미지로 설정'}
            >
              <img src={thumbUrl(mob?.url ?? '')} alt={`${label} 모바일 전용`} loading="lazy" />
            </button>
            {#if mobileRepSrc === src}<span class="img-rep-badge">대표</span>{/if}
            <button
              type="button"
              class="img-mob-remove"
              disabled={isAnySaving || isUploading || isChildProduct}
              onclick={() => removeMobileImage(src)}
              aria-label={`${label} 모바일 전용 이미지 제거`}
              title="모바일 이미지 제거"
            >✕</button>
          </div>
        {/snippet}

        {#if localImages.filter(Boolean).length > 0 || soloMobiles.length > 0}
          <div class="img-card-grid">
            {#each localImages.filter(Boolean) as url, i}
              <div class="img-cell">
              <!-- svelte-ignore a11y_no_static_element_interactions -->
              <div
                class="img-card"
                class:primary={i === 0}
                class:img-card--dragging={imgDragIdx === i}
                class:img-card--over={imgOverIdx === i && imgDragIdx !== i}
                role="group"
                aria-label={`이미지 ${i + 1}${i === 0 ? ' (대표)' : ''}`}
                draggable={!isChildProduct && !isUploading && !isAnySaving}
                ondragstart={(e) => {
                  if (isChildProduct || isUploading || isAnySaving) { e.preventDefault(); return }
                  cancelHold()
                  imgDragIdx = i
                }}
                ondragover={(e) => { e.preventDefault(); imgOverIdx = i }}
                ondragend={handleImgDragEnd}
              >
                <button
                  type="button"
                  class="img-card-view"
                  onclick={() => openLightbox(url)}
                  onmousedown={() => startHold(url)}
                  onmouseup={cancelHold}
                  onmouseleave={cancelHold}
                  aria-label={`이미지 ${i + 1} 확대 보기`}
                >
                  <img
                    src={thumbUrl(url)}
                    alt={`이미지 ${i + 1}`}
                    class="img-card-thumb"
                    loading="lazy"
                  />
                  <span class="img-card-overlay">🔍 확대</span>
                </button>
                {#if i === 0}<span class="img-rep-badge">대표</span>{/if}
                <button
                  type="button"
                  class="img-card-remove"
                  disabled={isAnySaving || isUploading}
                  onclick={() => removeImageAndSave(i)}
                  aria-label={`이미지 ${i + 1} 제거`}
                  title="이미지 제거"
                >✕</button>
              </div>
              <!-- 모바일 전용 이미지 칸 — PC 이미지 아래, 있으면 썸네일(2초 누르기 = 모바일 대표) / 없으면 빈 칸 -->
              {#if mobileOf(url)}
                {@render mobSlot(url, `이미지 ${i + 1}`)}
              {:else}
                <div class="img-mob-slot img-mob-slot--empty" class:primary={mobileRepSrc === url}>{#if mobileRepSrc === url}<span class="img-rep-badge">대표</span>{/if}<span class="img-mob-label">모바일 이미지 없음</span></div>
              {/if}
              </div>
            {/each}
            <!-- 짝 없는 모바일 전용 이미지 — 위(PC) 자리는 비우고 모바일 칸만 -->
            {#each soloMobiles as solo, n (solo.src)}
              <div class="img-cell">
                {#if localImages.filter(Boolean).length > 0}<div class="img-card-gap" aria-hidden="true"></div>{/if}
                {@render mobSlot(solo.src, `모바일 이미지 ${n + 1}`)}
              </div>
            {/each}
          </div>
        {:else}
          <p class="empty-hint">이미지를 드래그하거나 URL을 추가하세요.</p>
        {/if}

      </div>
    {/if}

    <!-- ④-1 구성품 -->
    {#if activeTab === 'components'}
      <div class="section" role="tabpanel" onfocusin={blockChildInputFocus}>
        {#if isChildProduct}
          <div class="child-readonly-notice" role="status">재고 단위 상품입니다. 수정은 <strong>대표 상품</strong>에서 해주세요.</div>
        {/if}
        <div class="section-header">
          <span class="section-title">구성품</span>
          {#if !isChildProduct}
          <button
            form="form-components"
            type="submit"
            class="btn-save-inline"
            class:dirty={isDirtyComponents}
            disabled={!isDirtyComponents || isAnySaving}
          >{isSaving ? '저장 중...' : '저장'}</button>
          {/if}
        </div>
        <form id="form-components" method="POST" action="?/updateSection" use:enhance={handleSectionSave} class="inline-form">
          <input type="hidden" name="product_id" value={product.id} />
          <input type="hidden" name="section_type" value="components" />
          <input type="hidden" name="components"
            value={JSON.stringify(serializeKeyValueList(localComponents))} />
          <div class="specs-list">
            <CmsDragList bind:items={localComponents} class="specs-drag-list">
              {#snippet renderItem(comp, i)}
                <div class="spec-row-inner">
                  <input class="il-input spec-key" type="text" placeholder="품명 (예: 배터리)" value={comp.key}
                    oninput={(e) => updateComponentKey(i, (e.target as HTMLInputElement).value)} />
                  <input class="il-input spec-val" type="text" placeholder="수량 or 기타 (예: 1개, 단일)" value={comp.value}
                    oninput={(e) => updateComponentVal(i, (e.target as HTMLInputElement).value)} />
                  <button type="button" class="btn-icon-close" onclick={() => removeComponent(i)} aria-label="구성품 항목 제거">✕</button>
                </div>
              {/snippet}
            </CmsDragList>
            <button type="button" class="btn-add-dashed" onclick={addComponent}>+ 구성품 추가</button>
          </div>
        </form>
      </div>
    {/if}

    <!-- ④ 사양 -->
    {#if activeTab === 'specs'}
      <div class="section" role="tabpanel" onfocusin={blockChildInputFocus}>
        {#if isChildProduct}
          <div class="child-readonly-notice" role="status">재고 단위 상품입니다. 수정은 <strong>대표 상품</strong>에서 해주세요.</div>
        {/if}
        <div class="section-header">
          <span class="section-title">상품 사양</span>
          {#if !isChildProduct}
          <button
            form="form-specs"
            type="submit"
            class="btn-save-inline"
            class:dirty={isDirtySpecs}
            disabled={!isDirtySpecs || isAnySaving}
          >{isSaving ? '저장 중...' : '저장'}</button>
          {/if}
        </div>
        <form id="form-specs" method="POST" action="?/updateSection" use:enhance={handleSectionSave} class="inline-form">
          <input type="hidden" name="product_id" value={product.id} />
          <input type="hidden" name="section_type" value="specs" />
          <input type="hidden" name="specifications"
            value={JSON.stringify(serializeKeyValueList(localSpecs))} />
          <div class="specs-list">
            <CmsDragList bind:items={localSpecs} class="specs-drag-list">
              {#snippet renderItem(spec, i)}
                <div class="spec-row-inner">
                  <input class="il-input spec-key" type="text" placeholder="항목명" value={spec.key}
                    oninput={(e) => updateSpecKey(i, (e.target as HTMLInputElement).value)} />
                  <input class="il-input spec-val" type="text" placeholder="값" value={spec.value}
                    oninput={(e) => updateSpecVal(i, (e.target as HTMLInputElement).value)} />
                  <button type="button" class="btn-icon-close" onclick={() => removeSpec(i)} aria-label="항목 제거">✕</button>
                </div>
              {/snippet}
            </CmsDragList>
            <button type="button" class="btn-add-dashed" onclick={addSpec}>+ 항목 추가</button>
          </div>
        </form>
      </div>
    {/if}

    <!-- ⑤ 이력 -->
    {#if activeTab === 'history'}
      <div class="section" role="tabpanel">
        <div class="section-header">
          <span class="section-title">상품 이력</span>
          {#if !isAggregatedMode}
          <button type="button" class="btn-primary-sm" onclick={openNewHistory}
            disabled={historyEditingId === 'new'}>
            + 이력 등록
          </button>
          {/if}
        </div>

        {#if isAggregatedMode}
          <div class="history-aggregate-note">
            재고 단위(자식 상품)들의 이력을 모아서 보고 있습니다.
            이력 등록·수정·삭제는 각 자식 상품 패널의 이력 탭에서 진행하세요.
          </div>
        {/if}

        {#if historyLoading}
          <div class="history-empty">이력을 불러오는 중...</div>
        {:else if historyUploadError && !editingRecord}
          <div class="error-bar" role="alert">{historyUploadError}</div>
        {:else}

          <!-- 신규 등록 폼 -->
          {#if historyEditingId === 'new' && editingRecord}
            <div class="history-editor-card">
              <div class="history-editor-header">
                <span class="history-editor-title">새 이력 등록</span>
                <div class="history-editor-date-wrap">
                  <label class="vr-label" for="new-hist-date">날짜</label>
                  <input
                    id="new-hist-date"
                    type="date"
                    class="inline-input"
                    bind:value={editingRecord.recorded_date}
                  />
                </div>
              </div>

              <!-- 이미지 그리드 -->
              <div class="history-img-grid">
                {#each editingRecord.images as img, idx}
                  <!-- svelte-ignore a11y_no_static_element_interactions -->
                  <div
                    class="history-img-item"
                    class:drag-over={historyDragoverIndex === idx}
                    draggable="true"
                    ondragstart={() => historyDragStart(idx)}
                    ondragover={(e) => historyDragOver(e, idx)}
                    ondragend={historyDragEnd}
                  >
                    <div class="history-img-thumb-wrap">
                      <img src={img.thumb_url || img.url} alt="이력 이미지 {idx + 1}" class="history-img-thumb" />
                      <button type="button" class="history-img-remove" onclick={() => removeHistoryImage(idx)} aria-label="이미지 제거">✕</button>
                    </div>
                    <input
                      type="text"
                      class="inline-input history-comment"
                      placeholder="코멘트 (50자)"
                      maxlength="50"
                      value={img.comment}
                      oninput={(e) => updateHistoryImageComment(idx, (e.target as HTMLInputElement).value)}
                    />
                  </div>
                {/each}

                {#if editingRecord.images.length < 20}
                  <button
                    type="button"
                    class="history-img-add-btn"
                    onclick={() => historyFileInputEl?.click()}
                    disabled={historyUploading}
                    aria-label="이미지 추가"
                  >
                    {#if historyUploading}
                      <span class="uploading-dot"></span>
                    {:else}
                      <span class="add-icon">+</span>
                      <span class="add-label">이미지 추가</span>
                    {/if}
                  </button>
                {/if}
              </div>

              <input
                bind:this={historyFileInputEl}
                type="file"
                accept="image/webp,image/jpeg,image/png"
                multiple
                style="display:none"
                onchange={handleHistoryFileSelect}
              />

              {#if historyUploadError}
                <div class="error-bar" role="alert">{historyUploadError}</div>
              {/if}

              <div class="history-editor-actions">
                <button type="button" class="btn-ghost-sm" onclick={closeHistoryEditor}>취소</button>
                <button
                  type="button"
                  class="btn-primary-sm"
                  onclick={saveHistoryRecord}
                  disabled={historyIsSaving || editingRecord.images.length === 0}
                >
                  {historyIsSaving ? '저장 중...' : '저장'}
                </button>
              </div>
            </div>
          {/if}

          <!-- 이력 카드 목록 -->
          {#if historyRecords.length === 0 && !historyLoading}
            <div class="history-empty">등록된 이력이 없습니다.</div>
          {:else}
            {#each historyRecords as rec (rec.id)}
              <div class="history-card" class:editing={historyEditingId === rec.id}>
                <div class="history-card-header">
                  <div class="history-card-meta">
                    <span class="history-card-date">{rec.recorded_date}</span>
                    {#if isAggregatedMode}
                      {@const unitCode = inventoryList.find(u => u.id === rec.product_id)?.product_code}
                      {#if unitCode}
                        <span class="history-unit-badge">{unitCode}</span>
                      {/if}
                    {/if}
                    <span class="history-card-by">{rec.created_by_email ?? ''}</span>
                  </div>
                  <div class="history-card-actions">
                    {#if !isAggregatedMode && historyEditingId !== rec.id}
                      <button type="button" class="btn-ghost-sm" onclick={() => openEditHistory(rec)}>수정</button>
                      <button type="button" class="btn-danger-sm" onclick={() => { historyConfirmDeleteId = rec.id }}>삭제</button>
                    {/if}
                  </div>
                </div>

                {#if historyEditingId === rec.id && editingRecord}
                  <!-- 수정 폼 인라인 -->
                  <div class="history-editor-date-wrap" style="margin: 8px 0;">
                    <label class="vr-label" for="edit-hist-date-{rec.id}">날짜</label>
                    <input
                      id="edit-hist-date-{rec.id}"
                      type="date"
                      class="inline-input"
                      bind:value={editingRecord.recorded_date}
                    />
                  </div>

                  <div class="history-img-grid">
                    {#each editingRecord.images as img, idx}
                      <!-- svelte-ignore a11y_no_static_element_interactions -->
                      <div
                        class="history-img-item"
                        class:drag-over={historyDragoverIndex === idx}
                        draggable="true"
                        ondragstart={() => historyDragStart(idx)}
                        ondragover={(e) => historyDragOver(e, idx)}
                        ondragend={historyDragEnd}
                      >
                        <div class="history-img-thumb-wrap">
                          <img src={img.thumb_url || img.url} alt="이력 이미지 {idx + 1}" class="history-img-thumb" />
                          <button type="button" class="history-img-remove" onclick={() => removeHistoryImage(idx)} aria-label="이미지 제거">✕</button>
                        </div>
                        <input
                          type="text"
                          class="inline-input history-comment"
                          placeholder="코멘트 (50자)"
                          maxlength="50"
                          value={img.comment}
                          oninput={(e) => updateHistoryImageComment(idx, (e.target as HTMLInputElement).value)}
                        />
                      </div>
                    {/each}

                    {#if editingRecord.images.length < 20}
                      <button
                        type="button"
                        class="history-img-add-btn"
                        onclick={() => historyFileInputEl?.click()}
                        disabled={historyUploading}
                        aria-label="이미지 추가"
                      >
                        {#if historyUploading}
                          <span class="uploading-dot"></span>
                        {:else}
                          <span class="add-icon">+</span>
                          <span class="add-label">이미지 추가</span>
                        {/if}
                      </button>
                    {/if}
                  </div>

                  <input
                    bind:this={historyFileInputEl}
                    type="file"
                    accept="image/webp,image/jpeg,image/png"
                    multiple
                    style="display:none"
                    onchange={handleHistoryFileSelect}
                  />

                  {#if historyUploadError}
                    <div class="error-bar" role="alert">{historyUploadError}</div>
                  {/if}

                  <div class="history-editor-actions">
                    <button type="button" class="btn-ghost-sm" onclick={closeHistoryEditor}>취소</button>
                    <button
                      type="button"
                      class="btn-primary-sm"
                      onclick={saveHistoryRecord}
                      disabled={historyIsSaving}
                    >
                      {historyIsSaving ? '저장 중...' : '저장'}
                    </button>
                  </div>

                  {#if rec.updated_by_email}
                    <div class="history-updated-by">최종수정: {rec.updated_by_email}</div>
                  {/if}

                {:else}
                  <!-- 보기 모드 -->
                  <div class="history-img-view-grid">
                    {#each rec.images as img}
                      <div class="history-view-item">
                        <img src={img.thumb_url || img.url} alt="이력 이미지" class="history-img-thumb" />
                        {#if img.comment}
                          <span class="history-view-comment">{img.comment}</span>
                        {/if}
                      </div>
                    {/each}
                  </div>
                  {#if rec.updated_by_email}
                    <div class="history-updated-by">최종수정: {rec.updated_by_email}</div>
                  {/if}
                {/if}
              </div>
            {/each}
          {/if}
        {/if}

      </div>
    {/if}

  </div>

  <!-- 상품 삭제 푸터 (흰 카드 안 최하단) — 삭제 안전 토스트(cms-uiux.md §0-10-B) 적용 -->
  <!-- tabs 제한 화면(이력관리 전용 등)에서는 상품 관리 액션 노출 안 함 -->
  {#if !tabsFilter}
  <div class="delete-footer">
    <form method="POST" action="?/deleteProduct" use:enhance={deleteSafety.handleSubmit}>
      <input type="hidden" name="product_id" value={product.id} />
      <button
        type="submit"
        class="btn-danger"
        class:btn-danger--pending={deleteSafety.pending}
        disabled={deleteSafety.isDeleting}
      >{deleteSafety.isDeleting ? '삭제 중...' : deleteSafety.pending ? '한번 더 누르면 삭제됩니다' : '상품정보 삭제'}</button>
    </form>
  </div>
  {/if}

</div>

</div>

<!-- 상품 복제 모달 -->
{#if showCloneModal}
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div class="clone-modal-backdrop" onclick={closeCloneModal} role="presentation">
    <div
      class="clone-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="clone-modal-title"
      onclick={(e) => e.stopPropagation()}
    >
      <div class="clone-modal-header">
        <h3 id="clone-modal-title" class="clone-modal-title">상품정보 복제 자동 등록</h3>
        <button type="button" class="clone-modal-close" onclick={closeCloneModal} aria-label="닫기" disabled={isCloning}>✕</button>
      </div>
      <div class="clone-modal-body">
        <div class="clone-mode-toggle" role="group" aria-label="등록 방식">
          <button
            type="button"
            class="clone-mode-btn"
            class:clone-mode-btn--on={cloneMode === 'new_product'}
            onclick={() => { cloneMode = 'new_product'; cloneAutoCode = true; clonePartnerCode = false }}
            disabled={isCloning}
            aria-pressed={cloneMode === 'new_product'}
          >새 상품으로 복제</button>
          <button
            type="button"
            class="clone-mode-btn"
            class:clone-mode-btn--on={cloneMode === 'add_inventory'}
            onclick={() => { cloneMode = 'add_inventory'; cloneAutoCode = false; clonePartnerCode = false }}
            disabled={isCloning}
            aria-pressed={cloneMode === 'add_inventory'}
          >동일 상품 재고 추가</button>
        </div>
        <div class="clone-info-group">
        <p class="clone-modal-desc">
          {#if cloneMode === 'add_inventory'}
            동일 상품의 재고를 추가 등록합니다.<br />
            부모 품번 기반의 고유 품번이 자동 발행됩니다.
          {:else}
            현재 상품의 정보(기본정보·옵션상품·가격정책·대여정책·상품설명·구성품·이미지·사양)를 복제해
            새 부모상품 1개를 등록합니다.<br />
            장치정보·이력·재고는 복제되지 않습니다.
          {/if}
        </p>
        <div class="clone-source-box">
          {#if product.image_urls && product.image_urls.length > 0}
            <img
              class="clone-source-thumb"
              src={product.image_urls[0]}
              alt={product.name}
            />
          {/if}
          <div class="clone-source-info">
            <span class="clone-source-label">원본 상품</span>
            <span class="clone-source-name">{product.name}</span>
            {#if product.product_code}
              <span class="clone-source-code">{product.product_code}</span>
            {/if}
          </div>
        </div>
        {#if cloneMode === 'add_inventory'}
        <label class="clone-field">
          <span class="clone-field-label">등록 수량 (최대 50개)</span>
          <input
            class="f-input clone-count-input"
            type="number"
            min="1"
            max="50"
            bind:value={cloneCount}
            oninput={() => { if (typeof cloneCount === 'number' && cloneCount > 50) cloneCount = 50 }}
            aria-label="등록 수량"
            disabled={isCloning}
          />
        </label>
        {/if}
        </div>
        {#if cloneMode === 'new_product'}
        <div class="clone-code-group">
        <div class="clone-options-row">
          <button
            type="button"
            class="clone-option-toggle"
            class:clone-option-toggle--on={cloneAutoCode}
            onclick={() => { cloneAutoCode = true; clonePartnerCode = false }}
            disabled={isCloning}
            aria-pressed={cloneAutoCode}
          >
            품번(분류코드) 자동 생성
          </button>
          <button
            type="button"
            class="clone-option-toggle"
            class:clone-option-toggle--on={clonePartnerCode}
            onclick={() => { clonePartnerCode = true; cloneAutoCode = false }}
            disabled={isCloning}
            aria-pressed={clonePartnerCode}
          >
            협력사 품번코드 선택 생성
          </button>
        </div>
        {#if cloneAutoCode}
          {#if cloneCategoryCombos.length === 0}
            <p class="clone-combo-empty">이 카테고리에 등록된 코드조합이 없습니다.<br/>코드설정 &gt; 코드조합에서 이 카테고리의 조합을 먼저 추가해주세요.</p>
          {:else}
            <div class="clone-combo-list" role="listbox" aria-label="카테고리 코드조합 선택">
              {#each cloneCategoryCombos as item (item.combo_row_id)}
                <button
                  type="button"
                  class="clone-combo-row"
                  class:clone-combo-row--on={cloneAutoComboRowId === item.combo_row_id}
                  onclick={() => (cloneAutoComboRowId = item.combo_row_id)}
                  disabled={isCloning}
                  role="option"
                  aria-selected={cloneAutoComboRowId === item.combo_row_id}
                >
                  <span class="ccr-group">{item.group_name}</span>
                  <span class="ccr-name">{item.combo_name ?? '(이름 없음)'}</span>
                  {#if item.combo_keywords && item.combo_keywords.length > 0}
                    <span class="ccr-tags">
                      {#each item.combo_keywords as kw}
                        <span class="ccr-tag">{kw}</span>
                      {/each}
                    </span>
                  {/if}
                  <span class="ccr-code">{item.code_preview}</span>
                </button>
              {/each}
            </div>
          {/if}
        {/if}
        {#if clonePartnerCode}
          {#if partnerComboItems.length === 0}
            <p class="clone-combo-empty">협력사 전용코드로 지정된 조합코드그룹이 없습니다.<br/>코드설정 &gt; 코드조합에서 그룹을 설정해주세요.</p>
          {:else}
            <div class="clone-combo-list" role="listbox" aria-label="조합코드 선택">
              {#each partnerComboItems as item (item.combo_row_id)}
                <button
                  type="button"
                  class="clone-combo-row"
                  class:clone-combo-row--on={clonePartnerComboRowId === item.combo_row_id}
                  onclick={() => (clonePartnerComboRowId = item.combo_row_id)}
                  disabled={isCloning}
                  role="option"
                  aria-selected={clonePartnerComboRowId === item.combo_row_id}
                >
                  <span class="ccr-group">{item.group_name}</span>
                  <span class="ccr-name">{item.combo_name ?? '(이름 없음)'}</span>
                  {#if item.combo_keywords && item.combo_keywords.length > 0}
                    <span class="ccr-tags">
                      {#each item.combo_keywords as kw}
                        <span class="ccr-tag">{kw}</span>
                      {/each}
                    </span>
                  {/if}
                  <span class="ccr-code">{item.code_preview}</span>
                </button>
              {/each}
            </div>
          {/if}
        {/if}
        </div>
        {/if}
      </div>
      <div class="clone-modal-actions clone-modal-actions--col">
        <form method="POST" action="?/cloneProduct" use:enhance={handleCloneProduct} style="width:100%">
          <input type="hidden" name="source_product_id" value={product.id} />
          <input type="hidden" name="mode" value={cloneMode} />
          <input type="hidden" name="count" value={cloneMode === 'new_product' ? 1 : cloneCount} />
          <input type="hidden" name="auto_code" value={String(cloneAutoCode)} />
          <input type="hidden" name="partner_code" value={String(clonePartnerCode)} />
          <input type="hidden" name="partner_combo_row_id" value={cloneAutoCode ? cloneAutoComboRowId : clonePartnerComboRowId} />
          <button
            type="submit"
            class="cta-btn cta-btn--wide"
            disabled={isCloning || (cloneMode === 'add_inventory' && !(cloneCount >= 1))}
            onclick={(e) => {
              if (cloneBlockedByCode()) {
                e.preventDefault()
                csToast.warning(CLONE_BLOCK_MSG)
              }
            }}
          >
            {isCloning ? '등록 중...' : cloneMode === 'new_product' ? '복제 등록 실행' : '재고 등록 실행'}
          </button>
        </form>
        <button type="button" class="clone-cancel-link" onclick={closeCloneModal} disabled={isCloning}>취소</button>
      </div>
    </div>
  </div>
{/if}

<!-- 코드 재반영 모달(2026-08-25) — 후발 중복 부모상품에서만 열림(product.hasOlderDuplicateCode) -->
{#if showReassignModal}
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div class="clone-modal-backdrop" onclick={closeReassignModal} role="presentation">
    <div
      class="clone-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="reassign-modal-title"
      onclick={(e) => e.stopPropagation()}
    >
      <div class="clone-modal-header">
        <h3 id="reassign-modal-title" class="clone-modal-title">기준 품번 재할당</h3>
        <button type="button" class="clone-modal-close" onclick={closeReassignModal} aria-label="닫기" disabled={isReassigning}>✕</button>
      </div>
      <div class="clone-modal-body">
        <p class="clone-modal-desc">
          "새 상품으로 복제"로 생성돼 원본과 기준 품번이 동일한 상품입니다.<br />
          아래 조합코드 중 하나를 선택하면 이 상품의 기준 품번만 재할당됩니다(원본은 변경되지 않음).
        </p>
        {#if !product.categoryComboItems || product.categoryComboItems.length === 0}
          <p class="clone-combo-empty">이 카테고리에 설정된 조합코드그룹이 없습니다.<br/>코드설정 &gt; 코드조합에서 그룹을 설정해주세요.</p>
        {:else}
          <div class="clone-combo-list" role="listbox" aria-label="재할당할 조합코드 선택">
            {#each product.categoryComboItems as item (item.combo_row_id)}
              <button
                type="button"
                class="clone-combo-row"
                class:clone-combo-row--on={reassignComboRowId === item.combo_row_id}
                onclick={() => (reassignComboRowId = item.combo_row_id)}
                disabled={isReassigning}
                role="option"
                aria-selected={reassignComboRowId === item.combo_row_id}
              >
                <span class="ccr-group">{item.group_name}</span>
                <span class="ccr-name">{item.combo_name ?? '(이름 없음)'}</span>
                {#if item.combo_keywords && item.combo_keywords.length > 0}
                  <span class="ccr-tags">
                    {#each item.combo_keywords as kw}
                      <span class="ccr-tag">{kw}</span>
                    {/each}
                  </span>
                {/if}
                <span class="ccr-code">{item.code_preview}</span>
              </button>
            {/each}
          </div>
        {/if}
      </div>
      <div class="clone-modal-actions clone-modal-actions--col">
        <form method="POST" action="?/reassignCodeSeries" use:enhance={handleReassignCodeSeries} style="width:100%">
          <input type="hidden" name="product_id" value={product.id} />
          <input type="hidden" name="combo_row_id" value={reassignComboRowId} />
          <button
            type="submit"
            class="cta-btn cta-btn--wide"
            disabled={isReassigning || !reassignComboRowId}
          >
            {isReassigning ? '재할당 중...' : '선택한 코드로 재할당'}
          </button>
        </form>
        <button type="button" class="clone-cancel-link" onclick={closeReassignModal} disabled={isReassigning}>취소</button>
      </div>
    </div>
  </div>
{/if}

<!-- 이력 삭제 확인 모달 -->
{#if historyConfirmDeleteId}
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div class="confirm-backdrop" onclick={() => { historyConfirmDeleteId = null }} role="presentation">
    <div class="confirm-dialog" role="dialog" aria-modal="true" onclick={(e) => e.stopPropagation()}>
      <p class="confirm-msg">이력을 삭제할까요?</p>
      <p class="confirm-sub">삭제된 이력은 복구할 수 없습니다.</p>
      <div class="confirm-actions">
        <button type="button" class="btn-ghost-sm" onclick={() => { historyConfirmDeleteId = null }}>취소</button>
        <button type="button" class="btn-danger-sm" onclick={() => { if (historyConfirmDeleteId) deleteHistoryRecord(historyConfirmDeleteId) }}>삭제</button>
      </div>
    </div>
  </div>
{/if}

<!-- 카테고리 픽커 드롭다운 (overflow:hidden 탈출용 fixed 포지션) -->
{#if showCategoryPicker && catPickerRef}
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div class="cat-picker-backdrop" onclick={() => showCategoryPicker = false}></div>
  <div
    class="cat-dropdown-fixed"
    role="listbox"
    style={(() => { const r = catPickerRef!.getBoundingClientRect(); return `top:${r.bottom + 4}px;left:${r.left}px;width:${r.width}px` })()}
  >
    {#each categories as cat}
      {@const catCode = cat.categoryCode ?? cat.value}
      <button
        type="button"
        role="option"
        aria-selected={localBasic.category === catCode}
        class="cat-option"
        class:selected={localBasic.category === catCode}
        onclick={() => { localBasic.category = catCode; showCategoryPicker = false }}
      >{cat.label}</button>
    {/each}
  </div>
{/if}

<!-- 이미지 뷰어(공통 MediaViewer) -->
{#if mobViewerOpen}
  <MediaViewer
    items={mobViewerItems}
    bind:index={mobViewerIndex}
    title="모바일 전용 이미지"
    onclose={() => (mobViewerOpen = false)}
    onSave={isChildProduct ? undefined : saveEditedMobileImage}
  />
{/if}

{#if viewerOpen}
  <MediaViewer
    items={viewerItems}
    bind:index={viewerIndex}
    title="상품 이미지"
    onclose={closeLightbox}
    onDelete={isChildProduct ? undefined : deleteFromViewer}
    onSave={isChildProduct ? undefined : saveEditedImage}
    onMobileCreate={isChildProduct ? undefined : createMobileImage}
  />
{/if}

<style>
  .panel-wrap {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  /* overflow:clip — hidden 은 상품설명 편집기 도구줄이 스크롤을 따라오지 못하게 한다(모서리 자르기는 동일) */
  .detail-panel {
    display: flex;
    flex-direction: column;
    background: var(--cs-white);
    border-radius: var(--cms-radius-lg);
    overflow: clip;
  }

  /* 상품코드 행 */
  .ph-code-row {
    display: flex;
    align-items: center;
    gap: 8px;
    position: relative;
    padding: 16px 20px 0;
    flex-shrink: 0;
  }
  .ph-code-label {
    font: var(--text-pc-descript-10);
    color: var(--cs-text-light);
    flex-shrink: 0;
    min-width: 22px;
  }
  .ph-code-val {
    font: var(--text-pc-body-14);
    color: var(--cs-text-mid);
    padding: 2px 6px;
  }
  .ph-code-pending {
    font: var(--text-pc-script-12);
    color: var(--cs-text-light);
    background: var(--cs-surface-gray);
    border-radius: var(--cms-radius-sm);
    padding: 2px 8px;
  }
  .ph-code-retry-btn {
    font: var(--text-pc-script-12);
    font-weight: 700;
    color: var(--cs-purple);
    background: #fff;
    border: 1px solid var(--cs-purple);
    border-radius: var(--radius-sm);
    padding: 2px 10px;
    min-height: 24px;
    cursor: pointer;
    transition: background 0.12s, color 0.12s;
  }
  .ph-code-retry-btn:hover:not(:disabled) { background: var(--cs-purple); color: #fff; }
  .ph-code-retry-btn:disabled { opacity: 0.5; cursor: default; }
  /* 코드 재반영(2026-08-17) — 기준 품번 값 우측 끝에 고정 배치 */
  .ph-code-retry-btn--reapply { margin-left: auto; }

  /* ph-body: 썸네일 + 상품명·카피 + QR */
  .ph-body {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 16px;
    padding: 10px 20px 14px;
    border-bottom: 1px solid var(--cs-surface-gray);
    flex-shrink: 0;
  }

  /* 대표 이미지 썸네일 */
  .ph-thumb {
    width: 72px;
    height: 72px;
    flex-shrink: 0;
    border-radius: var(--cms-radius-sm);
    background: #2a2a40;
    overflow: hidden;
  }
  .ph-thumb-img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .ph-left { flex: 1; min-width: 0; }
  .ph-cat {
    display: inline-block;
    padding: 2px 8px;
    background: rgba(59,47,138,0.08);
    color: var(--cs-purple);
    border-radius: var(--radius-sm);
    font: var(--text-pc-script-12);
    margin-bottom: 6px;
  }
  .ph-name {
    font: var(--text-pc-title-18);
    color: var(--cs-text);
    margin: 0 0 2px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ph-caption { font: var(--text-pc-script-12); color: var(--cs-text-mid); margin: 2px 0 0; font-style: italic; }
  .ph-right { flex-shrink: 0; }

  /* QR */
  .qr-wrap {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
  }
  .qr-wrap canvas { display: block; width: 88px; height: 88px; border-radius: var(--cms-radius-sm); border: 1px solid var(--cs-surface-gray); }
  .qr-dl-btn {
    background: transparent; border: none;
    color: var(--cs-text-light); font: var(--text-pc-script-12);
    cursor: pointer; padding: 2px 6px; border-radius: var(--radius-sm); min-height: 24px;
    transition: color 0.12s, background 0.12s;
  }
  .qr-dl-btn:hover { background: var(--cs-lilac); color: var(--cs-purple); }
  .qr-placeholder {
    width: 88px; height: 88px;
    background: var(--cs-surface-gray);
    border-radius: var(--cms-radius-sm);
    display: flex; align-items: center; justify-content: center;
    color: var(--cs-text-light); font: var(--text-pc-script-12);
  }
  /* QR-RETRY-2: 품번 체계 미설정 경고 */
  .ph-code-series-warn {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 10px;
    padding: 8px 16px 0;
    font: var(--text-pc-script-12);
    color: var(--cs-error, #e0433c);
    text-align: right;
  }
  /* 상태 바 */
  /* ─── 요약 바 ─────────────────────────────── */
  .summary-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 6px;
    padding: 25px 20px;
    background: var(--cs-surface-gray);
    border-top: 1px solid var(--cs-lilac);
    border-bottom: 1px solid var(--cs-lilac);
    flex-shrink: 0;
  }
  .summary-bar-left {
    display: flex;
    align-items: center;
    gap: 20px;
    flex-wrap: wrap;
  }
  .summary-badges {
    display: flex;
    align-items: center;
    gap: 20px;
  }
  /* 등록(수정) 날짜 배지 — bg purpleTint-100 #ECEBF4, 10px/400 */
  .sb-date-badge {
    display: inline-flex;
    align-items: center;
    padding: 5px 10px;
    background: var(--cs-lilac);
    color: var(--cs-text-mid);
    border-radius: var(--radius-sm);
    font: var(--text-pc-descript-10);
    white-space: nowrap;
  }
  /* 노출상태 필 — bg #ECEBF4, 11px/700, radius 20px */
  .sb-status-pill {
    display: inline-flex;
    align-items: center;
    padding: 5px 10px;
    background: var(--cs-lilac);
    color: var(--cs-text-mid);
    border-radius: var(--radius-lg);
    font-family: 'Noto Sans KR', sans-serif;
    font-size: 11px;
    font-weight: 700;
    line-height: normal;
    white-space: nowrap;
  }
  .sb-status-pill.sb-status-on {
    background: var(--cs-lilac);
    color: var(--cs-text-mid);
  }
  /* 대여 라이프사이클 상태별 재고 카운트 — 부모 상품 선택 시 요약바에 표시 */
  .sb-rental-status-row {
    display: flex;
    flex-wrap: wrap;
    gap: 3px;
  }
  .sb-rs-chip {
    display: inline-flex;
    align-items: center;
    padding: 2px 6px;
    background: var(--cs-surface-gray);
    color: var(--cs-text-mid);
    border-radius: var(--radius-sm);
    font-family: 'Noto Sans KR', sans-serif;
    font-size: 10px;
    font-weight: 500;
    white-space: nowrap;
  }
  .sb-rs-chip--active {
    background: rgba(59, 47, 138, 0.08);
    color: var(--cs-purple);
  }
  .sb-rs-chip--done {
    background: rgba(0, 0, 0, 0.04);
    color: var(--cs-text-light);
  }
  /* 빠른 재고 등록 버튼 — bg purple, padding 10px 20px, radius 10px */
  .status-cta-btn {
    display: inline-flex; align-items: center; justify-content: center;
    flex-shrink: 0;
    padding: 10px 20px;
    background: var(--cs-purple); color: var(--cs-white);
    border: none; border-radius: var(--cms-radius-sm);
    font: var(--text-pc-script-12);
    white-space: nowrap; cursor: pointer;
    transition: background 0.12s;
  }
  .status-cta-btn:hover:not(:disabled) { background: var(--cs-purple-hover); }
  .status-cta-btn:disabled { background: var(--cs-disabled-button); cursor: not-allowed; }
  .cta-btn {
    display: inline-flex; align-items: center; justify-content: center;
    height: 44px; padding: 0 20px;
    background: var(--cs-purple); color: var(--cs-white);
    border: none; border-radius: var(--radius-xl);
    font: var(--text-pc-body-14);
    white-space: nowrap; cursor: pointer;
    transition: background 0.12s;
  }
  .cta-btn:hover:not(:disabled) { background: var(--cs-purple-hover); }
  .cta-btn:disabled { background: var(--cs-disabled-button); cursor: not-allowed; }

  /* 탭 */
  .tab-nav {
    display: flex; gap: 0; padding: 10px 10px 0;
    /* 2026-09-29 Stephen 지시로 가로 스크롤 제거 — 탭 10개가 컨테이너 폭에 맞춰
       균등 축소(flex:1)되어 한 줄에 전부 보이도록 변경(기존 overflow-x:auto 폐기) */
    border-bottom: 1px solid var(--cs-surface-gray);
    flex-shrink: 0; background: var(--cs-white);
  }
  .tab-btn {
    flex: 1 1 0; min-width: 0;
    padding: 8px 4px; border: none; border-bottom: 2px solid transparent;
    background: transparent; color: var(--cs-text-mid);
    font: var(--text-pc-body-14); cursor: pointer; min-height: 40px;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    text-align: center;
    transition: color 0.12s, border-color 0.12s; margin-bottom: -1px;
  }
  .tab-btn:hover { color: var(--cs-text); }
  .tab-btn.active { color: var(--cs-purple); border-bottom-color: var(--cs-purple); font-weight: 700; }

  /* 탭메뉴 수량 배지 — 탭 라벨(--text-pc-body-14, 14px Bold)보다 작고 볼드 없는
     --text-pc-descript-10(10px, weight 300 — script-12보다 한 단계 작은 토큰, 2026-09-29
     재조정. tag-11은 weight 700이라 "볼드 없음" 조건과 맞지 않아 제외) 토큰 적용.
     등록 있음: red-5%bg/red-100 텍스트(2026-09-29 재조정), 등록 없음: --cs-surface-gray
     bg(정확한 "grey-5%" 명명 토큰이 디자인 시스템에 없어 Stephen이 기존 토큰 중 직접
     선택, 2026-09-29)/grey-70% 텍스트(무변경) */
  .tab-count-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 18px;
    height: 18px;
    margin-left: 5px;
    padding: 0 5px;
    border-radius: var(--radius-full, 99px);
    font: var(--text-pc-descript-10);
    line-height: 18px;
    background: var(--cs-red-xlight);
    color: var(--cs-red);
    vertical-align: middle;
  }
  .tab-count-badge.is-empty {
    background: var(--cs-surface-gray);
    color: var(--cs-text-mid);
  }

  /* 탭 콘텐츠 */
  .tab-content { padding: 26px 26px 65px; }

  /* 섹션 공통 */
  .section { display: flex; flex-direction: column; gap: 16px; }
  .section-header { display: flex; align-items: center; justify-content: space-between; }
  .section-title { font: var(--text-pc-title-16); color: var(--cs-text); }

  .btn-edit {
    padding: 5px 12px; border: 1.5px solid var(--cs-purple);
    border-radius: var(--radius-sm); background: transparent; color: var(--cs-purple);
    font: var(--text-pc-script-12); cursor: pointer; min-height: 32px; transition: background 0.12s;
  }
  .btn-edit:hover { background: rgba(59,47,138,0.06); }
  .btn-cancel {
    padding: 5px 12px; border: 1.5px solid var(--cs-border);
    border-radius: var(--radius-sm); background: transparent; color: var(--cs-text-mid);
    font: var(--text-pc-script-12); cursor: pointer; min-height: 32px; transition: background 0.12s;
  }
  .btn-cancel:hover { background: var(--cs-surface-gray); }

  /* 폼 */
  .edit-form { display: flex; flex-direction: column; gap: 12px; }
  .field-row { display: flex; flex-direction: column; gap: 6px; }
  .field-row-inline { flex-direction: row; align-items: center; gap: 16px; }
  .f-label { font: var(--text-pc-script-12); color: var(--cs-text-mid); }
  .required { color: var(--cs-red-badge); }
  .f-input {
    background: var(--cs-surface-gray); border: none;
    border-radius: var(--cms-radius-sm); padding: 9px 14px;
    font: var(--text-pc-body-14); color: var(--cs-text); width: 100%;
  }
  .f-input:focus { outline: 2px solid var(--cs-focus-ring); outline-offset: -2px; }
  .f-textarea { resize: vertical; min-height: 80px; }
  /* 슬라이딩 토글 스위치 — cms-uiux.md §7-8 표준 (36×20px / ON: --cs-purple) */
  .toggle-wrap { display: flex; align-items: center; gap: 10px; }
  .toggle-btn {
    position: relative;
    display: inline-flex;
    align-items: center;
    width: 36px;
    height: 20px;
    border-radius: var(--cms-radius-sm);
    background: var(--cs-disabled-toggle);
    border: none;
    cursor: pointer;
    padding: 0;
    flex-shrink: 0;
    transition: background 0.18s;
  }
  .toggle-btn.on { background: var(--cs-purple); }
  .toggle-thumb {
    position: absolute;
    left: 2px;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--cs-white);
    box-shadow: 0 1px 3px rgba(0,0,0,0.2);
    transition: transform 0.18s;
  }
  .toggle-btn.on .toggle-thumb { transform: translateX(16px); }
  .toggle-state-label { font: var(--text-pc-body-14); color: var(--cs-text); }
  .toggle-state-warn { color: var(--cs-error); }
  .price-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .form-footer { display: flex; justify-content: flex-end; padding-top: 4px; }
  .btn-save {
    padding: 8px 24px; background: var(--cs-purple); color: var(--cs-white);
    border: none; border-radius: var(--radius-sm); font: var(--text-pc-body-14);
    cursor: pointer; min-height: 36px; transition: background 0.12s;
  }
  .btn-save:hover { background: var(--cs-purple-hover); }
  .btn-save:disabled { background: var(--cs-disabled-button); cursor: not-allowed; }

  /* 인라인 편집 — 저장 버튼 (헤더 우측) */
  .btn-save-inline {
    padding: 5px 14px;
    border: 1.5px solid var(--cs-border);
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--cs-text-light);
    font: var(--text-pc-script-12);
    cursor: not-allowed;
    min-height: 32px;
    transition: background 0.15s, color 0.15s, border-color 0.15s;
  }
  .btn-save-inline.dirty {
    border-color: var(--cs-purple);
    background: var(--cs-purple);
    color: var(--cs-white);
    cursor: pointer;
  }
  .btn-save-inline.dirty:hover { background: var(--cs-purple-hover); border-color: var(--cs-purple-hover); }

  /* 인라인 편집 폼 */
  .inline-form { display: flex; flex-direction: column; gap: 0; }

  .inline-row {
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 9px 0;
    border-bottom: 1px solid var(--cs-surface-gray);
  }
  .inline-row:last-child { border-bottom: none; }
  .inline-row-top { align-items: flex-start; padding-top: 10px; }
  .row-disabled { opacity: 0.4; pointer-events: none; }

  /* 판매만 가능 체크박스 레이블 */
  .caption-wrap { display: flex; align-items: center; gap: 6px; flex: 1; }
  .caption-counter { font: var(--text-pc-descript-10); color: var(--cs-text-light); white-space: nowrap; flex-shrink: 0; }
  .caption-counter.over { color: var(--cs-red-badge); }

  .sale-only-label {
    display: flex;
    align-items: center;
    gap: 5px;
    margin-left: auto;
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

  /* 인라인 입력: 기본 숨김 스타일, 클릭 시 활성화 */
  .il-input {
    flex: 1;
    background: transparent;
    border: none;
    border-radius: var(--cms-radius-sm);
    padding: 3px 8px;
    font: var(--text-pc-body-14);
    color: var(--cs-text);
    transition: background 0.12s, outline 0.12s;
    min-height: 32px;
  }
  .il-input:hover { background: rgba(59,47,138,0.04); }
  .il-input:focus {
    background: var(--cs-surface-gray);
    outline: 2px solid var(--cs-focus-ring);
    outline-offset: -2px;
  }
  .il-textarea {
    resize: vertical;
    min-height: 72px;
    align-self: stretch;
    padding: 6px 8px;
  }
  .il-number { max-width: 160px; text-align: right; }

  /* 카테고리 picker */
  .cat-picker-wrap { position: relative; flex: 1; }
  .cat-current {
    display: flex; align-items: center; gap: 6px;
    background: transparent; border: none;
    border-radius: var(--cms-radius-sm);
    padding: 3px 8px; cursor: pointer;
    font: var(--text-pc-body-14); color: var(--cs-text);
    min-height: 32px; width: 100%; text-align: left;
    transition: background 0.12s;
  }
  .cat-current:hover { background: rgba(59,47,138,0.04); }
  .cat-current-label { flex: 1; }
  .cat-caret { color: var(--cs-text-light); font-size: 11px; transition: transform 0.15s; }
  .cat-caret.open { transform: rotate(180deg); }
  /* 카테고리 드롭다운 (fixed 포지션 — overflow:hidden 탈출) */
  :global(.cat-picker-backdrop) {
    position: fixed; inset: 0; z-index: 199;
  }
  :global(.cat-dropdown-fixed) {
    position: fixed;
    min-width: 180px;
    max-height: 220px;
    overflow-y: auto;
    background: var(--cs-white);
    border-radius: var(--cms-radius-sm);
    box-shadow: 0 4px 16px rgba(16,11,50,0.12);
    z-index: 200;
    padding: 4px;
  }
  .cat-option {
    display: block; width: 100%;
    padding: 8px 12px;
    text-align: left;
    background: transparent; border: none; border-radius: 6px;
    font: var(--text-pc-body-14); color: var(--cs-text);
    cursor: pointer; transition: background 0.1s;
  }
  .cat-option:hover { background: rgba(59,47,138,0.06); }
  .cat-option.selected { background: rgba(59,47,138,0.10); color: var(--cs-purple); font-weight: 700; }

  /* 사양 */

  /* 뷰 필드 */
  .view-fields { display: flex; flex-direction: column; gap: 0; }
  .view-row {
    display: flex; align-items: flex-start; gap: 16px;
    padding: 10px 0; border-bottom: 1px solid var(--cs-surface-gray);
  }
  .view-row:last-child { border-bottom: none; }
  .vr-label { flex: 0 0 90px; font: var(--text-pc-script-12); color: var(--cs-text-light); padding-top: 1px; }
  .vr-value { flex: 1; font: var(--text-pc-body-14); color: var(--cs-text); word-break: break-word; }
  .vr-highlight { color: var(--cs-purple); font-weight: 700; }
  .vr-mono { font-family: monospace; font-size: 12px; color: var(--cs-text-mid); }
  .vr-desc { white-space: pre-wrap; }

  /* ─── 이미지 탭 전용 ─────────────────────────────── */

  .img-section { gap: 12px; }

  .img-header-status { display: flex; align-items: center; }
  .img-status {
    font: var(--text-pc-script-12);
    padding: 3px 10px;
    border-radius: var(--radius-full);
  }
  .img-status.uploading { background: rgba(59,47,138,0.08); color: var(--cs-purple); }
  .img-status.saving    { background: rgba(59,47,138,0.06); color: var(--cs-text-mid); }
  .img-status.error     { background: rgba(255,53,53,0.08); color: var(--cs-red-badge); }

  /* 자식 상품 이미지 안내 배너 (레거시 — 현재 미사용) */
  .child-image-notice {
    margin-bottom: 12px;
    padding: 10px 14px;
    background: rgba(255,160,0,0.08);
    border: 1px solid rgba(255,160,0,0.3);
    border-radius: var(--cms-radius-sm);
    font: var(--text-pc-script-12);
    color: var(--cs-text-mid);
    line-height: 1.5;
  }
  .child-image-notice strong { color: var(--cs-text); }

  /* 자식 상품 읽기 전용 안내 배너 */
  /* 새 콘텐츠 에디터(RichContentEditor) 래퍼 — 구독 설명 탭과 동일. overflow:clip은 내부 sticky 툴바를 유지하면서 모서리만 자른다 */
  .manuals-box { margin-top: 24px; display: flex; flex-direction: column; gap: 10px; }
  .content-editor-box {
    border: 1px solid var(--cs-lilac);
    border-radius: var(--radius-sm);
    overflow: clip;
  }
  .child-readonly-notice {
    margin-bottom: 16px;
    padding: 10px 14px;
    background: var(--cs-lilac);
    border-left: 3px solid var(--cs-purple);
    border-radius: var(--cms-radius-sm);
    font: var(--text-pc-script-12);
    font-weight: 600;
    color: var(--cs-text);
    line-height: 1.5;
  }
  .child-readonly-notice strong { font-weight: 700; }

  /* 드롭존 */
  .drop-zone {
    position: relative;
    display: flex;
    flex-direction: row;
    align-items: center;
    justify-content: center;
    gap: 10px;
    min-height: 48px;
    border: 2px dashed var(--cs-border);
    border-radius: var(--cms-radius-md);
    background: var(--cs-surface-gray);
    cursor: pointer;
    padding: 10px 20px;
    transition: border-color 0.15s, background 0.15s;
    user-select: none;
  }
  .drop-zone:hover,
  .drop-zone:focus-visible {
    border-color: var(--cs-purple);
    background: rgba(59,47,138,0.04);
    outline: none;
  }
  .drop-zone.drag-over {
    border-color: var(--cs-purple);
    background: rgba(59,47,138,0.08);
    transform: scale(1.01);
  }
  .drop-zone.uploading {
    pointer-events: none;
    opacity: 0.6;
  }
  .dz-text {
    font: var(--text-pc-body-14);
    color: var(--cs-text-mid);
    margin: 0;
  }
  .dz-url-btn {
    margin-top: 4px;
    background: transparent;
    border: 1px solid var(--cs-border);
    border-radius: var(--radius-full);
    color: var(--cs-text-mid);
    font: var(--text-pc-script-12);
    padding: 4px 14px;
    cursor: pointer;
    min-height: 28px;
    transition: border-color 0.12s, color 0.12s;
  }
  .dz-url-btn:hover { border-color: var(--cs-purple); color: var(--cs-purple); }

  /* URL 입력 행 */
  .url-input-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .url-field { flex: 1; }
  .btn-url-add {
    padding: 8px 16px;
    background: var(--cs-purple); color: var(--cs-white);
    border: none; border-radius: var(--radius-sm);
    font: var(--text-pc-script-12); cursor: pointer; min-height: 36px; white-space: nowrap;
    transition: background 0.12s;
  }
  .btn-url-add:hover { background: var(--cs-purple-hover); }
  .btn-url-add:disabled { background: var(--cs-disabled-button); cursor: not-allowed; }
  .btn-icon-close {
    width: 32px; height: 32px;
    border: none; background: transparent; color: var(--cs-text-light);
    border-radius: var(--radius-sm); cursor: pointer; min-height: 32px;
    transition: background 0.12s, color 0.12s;
  }
  .btn-icon-close:hover { background: rgba(255,53,53,0.08); color: var(--cs-red-badge); }

  /* 업로드 대상 선택 — CMS 콤보버튼(옵션 선택) 표준 mk-chip */
  .dz-covered { visibility: hidden; }
  .upload-target-row { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; gap: 8px; cursor: default; }
  .upload-target-chip {
    height: 32px;
    padding: 0 14px;
    border: 1.5px solid var(--cs-lilac);
    border-radius: var(--cms-radius-xl, 30px);
    background: var(--cs-white);
    color: var(--cs-text-mid);
    font: var(--text-pc-script-12);
    font-weight: 600;
    cursor: pointer;
    transition: color 0.15s, border-color 0.15s;
  }
  .upload-target-chip:hover:not(:disabled) { border-color: var(--cs-purple); color: var(--cs-purple); }
  .upload-target-chip:disabled { cursor: not-allowed; opacity: 0.38; }

  /* 이미지 카드 그리드 */
  .img-card-gap { aspect-ratio: 1; }
  .img-card-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
    gap: 10px;
  }
  .img-card {
    position: relative;
    border-radius: var(--cms-radius-sm);
    overflow: hidden;
    background: var(--cs-surface-gray);
    aspect-ratio: 1;
  }
  .img-card-view {
    display: block;
    width: 100%; height: 100%;
    border: none; padding: 0; cursor: zoom-in; background: transparent;
    position: relative;
  }
  .img-card-thumb {
    width: 100%; height: 100%;
    object-fit: cover;
    display: block;
    transition: opacity 0.15s;
  }
  .img-card-overlay {
    position: absolute;
    inset: 0;
    background: rgba(16,11,50,0.45);
    color: var(--cs-white);
    font: var(--text-pc-script-12);
    display: flex;
    align-items: center;
    justify-content: center;
    opacity: 0;
    transition: opacity 0.15s;
    pointer-events: none;
  }
  .img-card-view:hover .img-card-overlay { opacity: 1; }
  .img-card-view:hover .img-card-thumb { opacity: 0.85; }

  .img-card-remove {
    position: absolute;
    top: 5px; right: 5px;
    width: 24px; height: 24px;
    border: none; border-radius: 50%;
    background: rgba(16,11,50,0.65);
    color: var(--cs-white);
    font-size: 12px;
    cursor: pointer;
    display: flex; align-items: center; justify-content: center;
    opacity: 0;
    transition: opacity 0.15s, background 0.12s;
    z-index: 2;
    min-height: unset;
  }
  .img-card:hover .img-card-remove { opacity: 1; }
  .img-card-remove:hover { background: var(--cs-red-badge); }

  /* PC 이미지 + 모바일 전용 이미지 칸(세로로 한 쌍) */
  .img-cell { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .img-mob-slot {
    position: relative;
    height: 112px;
    padding: 5px;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    border-radius: var(--cms-radius-sm);
    background: var(--cs-surface-gray);
  }
  .img-mob-slot.primary { outline: 3px solid var(--cs-purple); outline-offset: -1px; }
  .img-mob-slot--empty { justify-content: center; background: transparent; border: 1px dashed var(--cs-lilac); }
  .img-mob-view {
    flex-shrink: 0;
    height: 100%;
    aspect-ratio: 390 / 800;
    padding: 0;
    border: none;
    border-radius: 6px;
    overflow: hidden;
    background: var(--cs-white);
    cursor: zoom-in;
  }
  .img-mob-view img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .img-mob-label { font: var(--text-pc-script-12); color: var(--cs-text-mid); }
  .img-mob-remove {
    position: absolute;
    top: 5px; right: 5px;
    width: 24px; height: 24px;
    min-height: unset;
    border: none; border-radius: 50%;
    background: rgba(16,11,50,0.65);
    color: var(--cs-white);
    font-size: 12px;
    cursor: pointer;
    display: flex; align-items: center; justify-content: center;
    opacity: 0;
    transition: opacity 0.15s, background 0.12s;
  }
  .img-mob-slot:hover .img-mob-remove { opacity: 1; }
  .img-mob-remove:hover:not(:disabled) { background: var(--cs-red-badge); }
  .img-mob-remove:disabled { cursor: not-allowed; }

  /* 대표 배지 — 구독 상품 이미지(SubscriptionDetailPanel)와 같은 모양. 아래 칸의 누르기·클릭을 가리지 않는다 */
  .img-rep-badge {
    position: absolute; top: 4px; left: 4px; padding: 2px 6px; border-radius: var(--radius-sm);
    background: var(--cs-purple); color: var(--cs-white); font: var(--text-pc-descript-10); font-weight: 700;
    pointer-events: none; z-index: 1;
  }

  /* 대표이미지 아웃라인 */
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

  /* 사양 */
  .specs-list { display: flex; flex-direction: column; gap: 8px; }
  .spec-row { display: flex; align-items: center; gap: 8px; }
  .spec-key { flex: 2; }
  .spec-val { flex: 3; }
  .btn-add-dashed {
    background: transparent;
    border: 1.5px dashed var(--cs-border);
    border-radius: var(--cms-radius-sm);
    color: var(--cs-text-mid);
    font: var(--text-pc-script-12);
    padding: 8px;
    cursor: pointer;
    min-height: 36px;
    transition: border-color 0.12s, color 0.12s;
  }
  .btn-add-dashed:hover { border-color: var(--cs-purple); color: var(--cs-purple); }

  .empty-hint {
    font: var(--text-pc-script-12);
    color: var(--cs-text-light);
    padding: 20px 0;
    text-align: center;
  }

  /* ── 이력 탭 ──────────────────────────────────────── */
  .history-empty {
    text-align: center;
    padding: 32px 20px;
    font: var(--text-pc-script-12);
    color: var(--cs-text-light);
  }

  .btn-primary-sm {
    background: var(--cs-purple);
    color: var(--cs-white);
    border: none;
    border-radius: var(--radius-sm);
    padding: 6px 14px;
    font: var(--text-pc-body-14);
    height: 34px;
    cursor: pointer;
    transition: background 0.15s;
    white-space: nowrap;
  }
  .btn-primary-sm:hover { background: var(--cs-purple-hover); }
  .btn-primary-sm:disabled { background: var(--cs-disabled-button); cursor: not-allowed; }

  .btn-ghost-sm {
    background: transparent;
    border: 1.5px solid var(--cs-purple);
    border-radius: var(--radius-sm);
    color: var(--cs-purple);
    padding: 5px 12px;
    font: var(--text-pc-script-12);
    height: 32px;
    cursor: pointer;
    transition: background 0.15s;
    white-space: nowrap;
  }
  .btn-ghost-sm:hover { background: rgba(59,47,138,0.06); }

  .btn-danger-sm {
    height: 28px;
    padding: 0 12px;
    background: var(--cs-error, #E53E3E);
    border: none;
    border-radius: var(--cms-radius-sm);
    color: var(--cs-white);
    font: var(--text-pc-script-12);
    cursor: pointer;
    transition: opacity 0.15s;
    flex-shrink: 0;
  }
  .btn-danger-sm:hover { opacity: 0.8; }

  .history-editor-card {
    background: var(--cs-lilac);
    border-radius: var(--cms-radius-md);
    padding: 16px;
    margin-bottom: 16px;
  }

  .history-editor-header {
    display: flex;
    align-items: center;
    gap: 16px;
    margin-bottom: 12px;
  }

  .history-editor-title {
    font: var(--text-pc-body-14);
    color: var(--cs-text);
    flex: 1;
  }

  .history-editor-date-wrap {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .history-img-grid {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    margin-bottom: 12px;
  }

  .history-img-item {
    display: flex;
    flex-direction: column;
    gap: 4px;
    width: 100px;
    cursor: grab;
    opacity: 1;
    transition: opacity 0.15s;
  }
  .history-img-item.drag-over { opacity: 0.5; }

  .history-img-thumb-wrap {
    position: relative;
    width: 100px;
    height: 75px;
    border-radius: var(--radius-sm);
    overflow: hidden;
    background: var(--cs-surface-gray);
  }

  .history-img-thumb {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .history-img-remove {
    position: absolute;
    top: 4px; right: 4px;
    width: 20px; height: 20px;
    background: rgba(16,11,50,0.65);
    border: none;
    border-radius: 50%;
    color: var(--cs-white);
    font-size: 10px;
    cursor: pointer;
    display: flex; align-items: center; justify-content: center;
    transition: background 0.12s;
  }
  .history-img-remove:hover { background: var(--cs-red-badge); }

  .history-comment {
    width: 100%;
    font: var(--text-pc-descript-10);
  }

  .history-img-add-btn {
    width: 100px;
    height: 75px;
    border: 2px dashed var(--cs-border);
    border-radius: var(--radius-sm);
    background: var(--cs-white);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    cursor: pointer;
    transition: border-color 0.15s, background 0.15s;
    flex-shrink: 0;
  }
  .history-img-add-btn:hover { border-color: var(--cs-purple); background: rgba(59,47,138,0.04); }
  .history-img-add-btn:disabled { opacity: 0.5; cursor: not-allowed; }

  .add-icon { font-size: 20px; color: var(--cs-text-light); }
  .add-label { font: var(--text-pc-descript-10); color: var(--cs-text-light); }

  .uploading-dot {
    width: 12px; height: 12px;
    border-radius: 50%;
    border: 2px solid var(--cs-purple);
    border-top-color: transparent;
    animation: spin 0.6s linear infinite;
    display: block;
  }
  @keyframes spin { to { transform: rotate(360deg); } }

  .history-editor-actions {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
    margin-top: 8px;
  }

  .history-card {
    background: var(--cs-white);
    border: 1px solid var(--cs-border);
    border-radius: var(--cms-radius-md);
    padding: 14px 16px;
    margin-bottom: 12px;
  }
  .history-card.editing {
    border-color: var(--cs-purple);
    background: rgba(59,47,138,0.02);
  }

  .history-card-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 10px;
  }

  .history-card-meta {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .history-card-date {
    font: var(--text-pc-body-14);
    color: var(--cs-text);
  }

  .history-card-by {
    font: var(--text-pc-script-12);
    color: var(--cs-text-mid);
  }

  .history-unit-badge {
    font: var(--text-pc-script-12);
    font-weight: 700;
    color: var(--cs-purple);
    background: rgba(59,47,138,0.08);
    border-radius: var(--radius-sm);
    padding: 2px 7px;
  }

  .history-aggregate-note {
    font: var(--text-pc-script-12);
    color: var(--cs-text-mid);
    background: var(--cs-lilac);
    border-radius: var(--radius-sm);
    padding: 8px 12px;
    margin-bottom: 12px;
  }

  .history-card-actions {
    display: flex;
    gap: 6px;
  }

  .history-img-view-grid {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .history-view-item {
    display: flex;
    flex-direction: column;
    gap: 4px;
    width: 90px;
  }

  .history-view-comment {
    font: var(--text-pc-descript-10);
    color: var(--cs-text-mid);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .history-updated-by {
    font: var(--text-pc-descript-10);
    color: var(--cs-text-light);
    margin-top: 8px;
    text-align: right;
  }

  /* 삭제 확인 모달 */
  .confirm-backdrop {
    position: fixed; inset: 0; z-index: 200;
    background: rgba(16,11,50,0.45);
    display: flex; align-items: center; justify-content: center;
  }
  .confirm-dialog {
    background: var(--cs-white);
    border-radius: var(--cms-radius-lg);
    padding: 28px 32px;
    min-width: 300px;
    max-width: 400px;
    text-align: center;
  }
  .confirm-msg { font: var(--text-pc-body-14); color: var(--cs-text); margin: 0 0 8px; }
  .confirm-sub { font: var(--text-pc-script-12); color: var(--cs-text-mid); margin: 0 0 20px; }
  .confirm-actions { display: flex; gap: 10px; justify-content: center; }

  /* 상품 복제 모달 */
  .clone-modal-backdrop {
    position: fixed; inset: 0; z-index: 200;
    background: rgba(16,11,50,0.45);
    display: flex; align-items: center; justify-content: center;
  }
  .clone-modal {
    background: var(--cs-white);
    border-radius: var(--cms-radius-lg);
    padding: 24px 28px;
    width: 520px;
    max-width: calc(100vw - 40px);
    display: flex;
    flex-direction: column;
    gap: 20px;
  }
  .clone-modal-header {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
  }
  .clone-modal-title {
    font: var(--text-pc-title-16);
    color: var(--cs-text);
    margin: 0;
  }
  .clone-modal-close {
    width: 32px; height: 32px;
    border: none; border-radius: var(--radius-sm);
    background: var(--cs-surface-gray); color: var(--cs-text-mid);
    cursor: pointer; font-size: 14px;
    transition: background 0.12s;
  }
  .clone-modal-close:hover:not(:disabled) { background: rgba(255,53,53,0.1); color: var(--cs-red-badge); }
  .clone-modal-close:disabled { opacity: 0.5; cursor: not-allowed; }
  .clone-modal-desc {
    font: var(--text-pc-script-12);
    color: var(--cs-text-mid);
    margin: 0;
    line-height: 1.6;
  }
  /* 설명·원본 상품·등록 수량을 하나의 그룹 카드로 묶음 — 면(fill) 위계: 그룹=회색, 내부 요소=흰색 */
  .clone-info-group {
    display: flex; flex-direction: column; gap: 12px;
    padding: 16px;
    background: var(--cs-surface-gray);
    border-radius: var(--cms-radius-sm);
  }
  .clone-source-box {
    display: flex; flex-direction: row; align-items: center; gap: 12px;
    padding: 12px 16px;
    background: var(--cs-white);
    border-radius: var(--cms-radius-sm);
  }
  .clone-source-thumb {
    width: 56px; height: 56px;
    object-fit: cover;
    border-radius: var(--radius-sm);
    flex-shrink: 0;
  }
  .clone-source-info {
    display: flex; flex-direction: column; gap: 4px;
    min-width: 0;
  }
  .clone-source-label {
    font: var(--text-pc-script-12);
    color: var(--cs-text-light);
  }
  .clone-source-name {
    font: var(--text-pc-body-14);
    color: var(--cs-text);
  }
  .clone-source-code {
    font: var(--text-pc-script-12);
    color: var(--cs-text-mid);
    font-family: monospace;
  }
  .clone-field { display: flex; flex-direction: column; gap: 6px; }
  .clone-field-label {
    font: var(--text-pc-script-12);
    color: var(--cs-text-mid);
  }
  .clone-modal-actions {
    display: flex; align-items: center; justify-content: flex-end; gap: 10px;
  }
  .clone-modal-actions form { margin: 0; }
  .clone-modal-actions--col {
    flex-direction: column; align-items: stretch; gap: 8px;
  }
  .clone-count-input { width: 100px; }
  .clone-info-group .clone-count-input { background: var(--cs-white); }
  /* ── 조합코드 목록 리스트 ── */
  .clone-combo-empty {
    margin: 0;
    padding: 12px 14px;
    background: #F3F4F6;
    border-radius: var(--cms-radius-sm);
    font: var(--text-pc-script-12);
    color: var(--cs-text-mid);
    line-height: 160%;
  }
  .clone-combo-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 220px;
    overflow-y: auto;
    padding: 4px 0;
  }
  .clone-combo-row {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 9px 12px;
    background: var(--cs-white);
    border: 1.5px solid #ECEBF4;
    border-radius: var(--cms-radius-sm);
    text-align: left;
    cursor: pointer;
    transition: background 0.12s, border-color 0.12s;
  }
  .clone-combo-row:hover:not(:disabled) {
    background: rgba(59,47,138,0.04);
    border-color: var(--cs-purple);
  }
  .clone-combo-row--on {
    background: rgba(59,47,138,0.08);
    border-color: var(--cs-purple);
  }
  .clone-combo-row:disabled { opacity: 0.5; cursor: not-allowed; }
  .ccr-group {
    flex-shrink: 0;
    font: var(--text-pc-script-12);
    color: var(--cs-text-light);
    white-space: nowrap;
    min-width: 56px;
  }
  .ccr-name {
    flex: 1;
    font: var(--text-pc-body-14);
    color: var(--cs-text);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .clone-combo-row--on .ccr-name { color: var(--cs-purple); }
  .ccr-tags {
    display: flex;
    gap: 4px;
    flex-wrap: nowrap;
    flex-shrink: 0;
  }
  .ccr-tag {
    display: inline-flex;
    align-items: center;
    padding: 2px 6px;
    background: var(--cs-purple-op10);
    color: var(--cs-purple);
    border-radius: 4px;
    font: var(--text-pc-script-12);
    font-weight: 700;
    white-space: nowrap;
  }
  /* 기준 코드품번 구조 미리보기 — /cms/codes .node-code-preview와 동일 스타일, 행 우측 끝 고정 */
  .ccr-code {
    flex-shrink: 0;
    font: var(--text-pc-script-12);
    font-weight: 700;
    letter-spacing: 0.07em;
    font-family: monospace;
    color: var(--cs-text-dark);
    background: var(--cs-surface-gray);
    padding: 2px 8px;
    border-radius: var(--radius-sm);
    white-space: nowrap;
  }
  /* 품번 생성 방식 토글 + 코드조합 목록을 하나의 그룹 카드로 묶음 (설명·원본·수량 그룹과 동일한 회색 면 위계) */
  .clone-code-group {
    display: flex; flex-direction: column; gap: 12px;
    padding: 16px;
    background: var(--cs-surface-gray);
    border-radius: var(--cms-radius-sm);
  }
  .clone-options-row {
    display: flex;
    gap: 8px;
  }
  .clone-option-toggle {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 9px 12px;
    border-radius: var(--radius-xl);
    border: 1.5px solid var(--cs-border);
    background: var(--cs-white);
    color: var(--cs-text-mid);
    font: var(--text-pc-script-12);
    cursor: pointer;
    transition: background 0.15s, color 0.15s, border-color 0.15s;
    text-align: center;
    line-height: 1.4;
    min-height: 44px;
  }
  .clone-option-toggle:hover:not(:disabled) {
    border-color: var(--cs-purple);
    color: var(--cs-purple);
  }
  .clone-option-toggle--on {
    background: rgba(59,47,138,0.10);
    border-color: var(--cs-purple);
    color: var(--cs-purple);
  }
  .clone-option-toggle:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .cta-btn--wide { width: 100%; }

  /* 클론 모드 토글 */
  .clone-mode-toggle {
    display: flex;
    gap: 6px;
    margin-bottom: 14px;
  }
  .clone-mode-btn {
    flex: 1;
    height: 36px;
    border: 1px solid var(--cs-border);
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--cs-text-mid);
    font: var(--text-pc-script-12);
    cursor: pointer;
    transition: background 0.12s, color 0.12s, border-color 0.12s;
  }
  .clone-mode-btn:hover:not(:disabled) {
    background: rgba(59,47,138,0.06);
    color: var(--cs-text);
  }
  .clone-mode-btn--on {
    background: var(--cs-purple);
    color: var(--cs-white);
    border-color: var(--cs-purple);
  }
  .clone-mode-btn:disabled { opacity: 0.5; cursor: not-allowed; }

  .clone-cancel-link {
    background: none; border: none;
    font: var(--text-pc-script-12);
    color: var(--cs-text-light);
    cursor: pointer; text-align: center;
    padding: 4px 0;
    transition: color 0.12s;
  }
  .clone-cancel-link:hover:not(:disabled) { color: var(--cs-text-mid); }
  .clone-cancel-link:disabled { opacity: 0.5; cursor: not-allowed; }

  /* 장치 정보 섹션 */
  .device-info-section {
    margin-top: 20px;
    border-top: 1px solid var(--cs-surface-gray);
    padding-top: 16px;
  }
  .device-card-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .device-card {
    display: flex;
    align-items: flex-start;
    gap: 14px;
    background: var(--cs-lilac);
    border-radius: var(--cms-radius-sm);
    padding: 12px 14px;
  }
  .device-card-thumb {
    flex-shrink: 0;
    width: 72px;
    height: 72px;
    border-radius: var(--radius-sm);
    overflow: hidden;
    background: var(--cs-surface-gray);
  }
  .device-thumb-img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .device-thumb-placeholder {
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--cs-text-light);
  }
  .device-card-info {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .device-card-row {
    display: flex;
    align-items: flex-start;
    gap: 8px;
  }
  .device-label {
    flex-shrink: 0;
    width: 64px;
    font: var(--text-pc-descript-10);
    color: var(--cs-text-light);
    padding-top: 1px;
  }
  .device-value {
    font: var(--text-pc-script-12);
    color: var(--cs-text);
    min-width: 0;
    word-break: break-all;
  }
  .device-value.mono { font-family: monospace; font-size: 11px; letter-spacing: 0.03em; }
  .device-value.ocr-text {
    color: var(--cs-text-mid);
    font-size: 10px;
    line-height: 1.5;
    white-space: pre-wrap;
    max-height: 48px;
    overflow: hidden;
  }
  .device-card-status {
    flex-shrink: 0;
    padding-top: 2px;
  }
  .device-status-badge {
    display: inline-block;
    padding: 2px 8px;
    border-radius: var(--radius-full);
    font: var(--text-pc-descript-10);
  }
  .device-status-badge.badge-active { background: rgba(16,185,129,0.12); color: var(--cs-success-light); }
  .device-status-badge.badge-rented { background: rgba(59,47,138,0.10); color: var(--cs-purple); }
  .device-status-badge.badge-inactive { background: var(--cs-surface-gray); color: var(--cs-text-light); }
  .no-device-msg {
    font: var(--text-pc-script-12);
    color: var(--cs-text-light);
    padding: 12px 0;
    margin: 0;
  }

  /* error-bar (이력 탭 공용) */
  .error-bar {
    background: var(--cs-bg-error);
    border-left: 3px solid var(--cs-red-badge);
    border-radius: var(--cms-radius-sm);
    padding: 8px 12px;
    font: var(--text-pc-script-12);
    color: var(--cs-error);
    margin-top: 8px;
    margin-bottom: 8px;
  }

  /* 모바일 링크 복사 버튼 */
  .mobile-link-row {
    margin-top: 20px;
    padding-top: 16px;
    border-top: 1px solid var(--cs-surface-gray);
  }
  .mobile-link-btn {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 16px;
    background: var(--cs-lilac);
    border: 1.5px dashed var(--cs-purple);
    border-radius: var(--radius-sm);
    color: var(--cs-purple);
    font: var(--text-pc-script-12);
    cursor: pointer;
    min-height: 36px;
    transition: background 0.15s;
    width: 100%;
    justify-content: center;
  }
  .mobile-link-btn:hover { background: rgba(59,47,138,0.08); }

  /* 상품 삭제 푸터 (흰 카드 밖) */
  .delete-footer {
    flex-shrink: 0;
    display: flex;
    justify-content: flex-end;
    padding: 12px 20px 20px;
    border-top: 1px solid var(--cs-lilac);
    margin-top: 8px;
  }

  .btn-danger {
    display: inline-flex;
    align-items: center;
    height: 44px;
    padding: 0 20px;
    background: var(--cs-red-badge);
    color: var(--cs-white);
    border: none;
    border-radius: var(--radius-md);
    font: var(--text-pc-body-14);
    white-space: nowrap;
    cursor: pointer;
    transition: background 0.12s;
  }
  .btn-danger:hover { background: var(--cs-red); }
  .btn-danger:disabled { opacity: 0.6; cursor: not-allowed; }
  .btn-danger--pending { background: var(--cs-red); }

  /* ─── slug 편집 ──────────────────────────────── */
  .slug-edit-wrap {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 1;
  }
  .slug-edit-wrap .il-input { flex: 1; }

  /* ─── 옵션상품 탭 ─────────────────────────────── */
  .section-desc {
    font: var(--text-pc-script-12);
    color: var(--cs-text-mid);
    margin: 0 0 12px;
  }
  .option-search-row {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    margin-bottom: 16px;
  }
  .option-search-field { flex: 1; min-width: 0; }
  .opt-search-input {
    background: var(--cs-surface-gray);
    border: none;
    border-radius: var(--cms-radius-sm);
    padding: 12px 16px;
    font: var(--text-pc-body-14);
    color: var(--cs-text);
    width: 100%;
  }
  .opt-search-input::placeholder { color: var(--cs-text-light); }
  .opt-search-input:focus { outline: 2px solid var(--cs-focus-ring); outline-offset: -2px; }
  .btn-opt-search {
    flex-shrink: 0;
    height: 44px; padding: 0 20px;
    background: transparent; color: var(--cs-purple);
    border: 1.5px solid var(--cs-purple); border-radius: var(--radius-sm);
    font: var(--text-pc-body-14); cursor: pointer;
    white-space: nowrap;
    transition: background 0.12s;
  }
  .btn-opt-search:hover:not(:disabled) { background: rgba(59,47,138,0.06); }
  .btn-opt-search:disabled { opacity: 0.5; cursor: not-allowed; }
  .option-modal-backdrop {
    position: fixed;
    inset: 0;
    z-index: 300;
    background: rgba(16,11,50,0.45);
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .option-modal {
    background: var(--cs-white);
    border-radius: var(--cms-radius-lg);
    width: 520px;
    max-width: calc(100vw - 40px);
    max-height: 70vh;
    display: flex;
    flex-direction: column;
    gap: 16px;
    padding: 24px 28px;
    box-shadow: 0 4px 20px rgba(16,11,50,0.2);
  }
  .option-modal-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .option-modal-title { font: var(--text-pc-body-14); color: var(--cs-text); margin: 0; }
  .option-modal-close {
    width: 32px; height: 32px;
    background: var(--cs-surface-gray); border: none;
    border-radius: var(--radius-sm);
    cursor: pointer; font-size: 14px; color: var(--cs-text-mid);
    display: flex; align-items: center; justify-content: center;
    transition: background 0.12s;
  }
  .option-modal-close:hover { background: rgba(255,53,53,0.1); color: var(--cs-red-badge); }
  .option-modal-empty { padding: 20px; text-align: center; color: var(--cs-text-light); font: var(--text-pc-script-12); margin: 0; }
  .option-result-list {
    list-style: none; padding: 0; margin: 0;
    display: flex; flex-direction: column; gap: 8px;
    overflow-y: auto;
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
    width: 56px; height: 42px;
    object-fit: cover;
    border-radius: var(--radius-sm);
    flex-shrink: 0;
  }
  .option-result-thumb--empty {
    background: var(--cs-lilac);
    display: flex; align-items: center; justify-content: center;
    font: var(--text-pc-script-12); color: var(--cs-text-light);
  }
  .option-result-info { flex: 1; min-width: 0; }
  .option-result-name { font: var(--text-pc-body-14); color: var(--cs-text); margin: 0 0 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .option-result-meta { font: var(--text-pc-script-12); color: var(--cs-text-mid); margin: 0; }
  .btn-add-option {
    flex-shrink: 0;
    height: 36px; padding: 0 16px;
    background: var(--cs-purple); color: var(--cs-white);
    border: none; border-radius: var(--radius-sm);
    font: var(--text-pc-script-12); cursor: pointer;
    min-width: 44px;
    transition: background 0.12s;
  }
  .btn-add-option:hover { background: var(--cs-purple-hover); }
  .bulk-row {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 14px;
    background: rgba(59,47,138,0.04);
    border-radius: var(--cms-radius-sm);
    margin-bottom: 12px;
    flex-wrap: wrap;
  }
  .bulk-label { font: var(--text-pc-body-14); color: var(--cs-text-mid); flex-shrink: 0; }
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
  .selected-option-cbs { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
  .btn-bulk-apply {
    margin-left: auto;
    display: inline-flex; align-items: center;
    height: 36px; padding: 0 16px;
    background: transparent; color: var(--cs-purple);
    border: 1.5px solid var(--cs-purple); border-radius: var(--radius-sm);
    font: var(--text-pc-script-12); cursor: pointer;
    transition: background 0.12s;
    white-space: nowrap;
  }
  .btn-bulk-apply:hover { background: rgba(59,47,138,0.06); }
  /* CmsDragList에 class prop으로 전달된 문자열은 그 컴포넌트 자신의 스코프 해시를 받으므로
     여기서 스코프된 셀렉터로는 절대 매치되지 않는다(Svelte 스코프 CSS 특성 — 부모가 자식
     컴포넌트 내부에 렌더링되는 DOM에 직접 스타일을 주려면 :global 필수). 이 때문에 gap이
     선언은 돼 있었지만 실제로는 한 번도 적용된 적이 없어 선택된 옵션상품·결합상품 카드가
     서로 붙어 보이던 결함이었음(2026-09-29 Stephen 제보로 발견·수정) */
  :global(.selected-option-list) { display: flex; flex-direction: column; gap: 8px; }
  .selected-option-card {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    padding: 12px 14px;
    background: var(--cs-white);
    border: 1px solid var(--cs-border);
    border-radius: var(--cms-radius-md);
  }
  .selected-option-thumb {
    width: 64px; height: 48px;
    object-fit: cover;
    border-radius: var(--radius-sm);
    flex-shrink: 0;
  }
  .selected-option-thumb--empty {
    background: var(--cs-surface-gray);
    display: flex; align-items: center; justify-content: center;
    font: var(--text-pc-script-12); color: var(--cs-text-light);
  }
  /* 구성품이 있는 카드: ✕ 아래에 펼침 화살표를 둔다(✕ 44px 기준 가운데 정렬) */
  .selected-option-card--parts {
    position: relative;
    min-height: 114px;
    --bct-icon-top: 62px;
    --bct-icon-right: 20.5px;
    --bct-icon-shift: 0;
    --bct-list-gap: 8px;
  }
  .selected-option-info { flex: 1; min-width: 0; }
  .selected-option-name { font: var(--text-pc-body-14); color: var(--cs-text); margin: 0 0 2px; }
  .selected-option-meta { font: var(--text-pc-script-12); color: var(--cs-text-mid); margin: 0 0 6px; }
  .remove-btn {
    background: none; border: none; cursor: pointer;
    color: var(--cs-text-light); font-size: 14px;
    min-width: 44px; min-height: 44px;
    display: flex; align-items: center; justify-content: center;
    flex-shrink: 0;
  }
  .remove-btn:hover { color: var(--cs-red-badge); }
  .no-option-msg { font: var(--text-pc-script-12); color: var(--cs-text-light); padding: 20px 0; text-align: center; margin: 0; }

  /* ─── specs 드래그 ─────────────────────────────── */
  .specs-drag-list { gap: 4px; }
  .spec-row-inner {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 1;
    min-width: 0;
  }

  /* 대여정책 탭 */
  .combo-chips { display: flex; flex-wrap: wrap; gap: 6px; flex: 1; }
  .combo-row-btn {
    display: inline-flex; flex-direction: column; align-items: flex-start;
    padding: 6px 12px; border: 1px solid var(--cs-lilac); border-radius: var(--radius-sm);
    background: var(--color-surface, #fff); cursor: pointer; font: var(--text-pc-body-14);
    color: var(--cs-text); transition: border-color .15s, background .15s;
  }
  .combo-row-btn:hover { border-color: rgba(59,47,138,.35); background: rgba(59,47,138,.04); }
  .combo-row-btn.combo-row-selected { border-color: var(--cs-purple) !important; background: var(--cs-purple-op10, rgba(59,47,138,.08)) !important; }
  .combo-sub { display: block; font: var(--text-pc-script-12); color: var(--cs-text-mid, #666); margin-top: 2px; }
  .inline-row--wrap { align-items: flex-start; flex-wrap: wrap; gap: 6px; }
  .il-empty-link { font: var(--text-pc-script-12); color: var(--cs-purple); text-decoration: underline; }

  /* 배송 정책 표시 */
  .rental-shipping-row { border-top: 1px solid var(--cs-lilac); margin-top: 4px; padding-top: 12px; }

  /* 배송 옵션 콤보 버튼 */
  .shipping-form { display: flex; flex-direction: column; gap: 8px; flex: 1; }
  .shipping-combo-wrap { display: flex; flex-wrap: wrap; gap: 8px; }
  .ship-combo-btn {
    display: inline-flex; flex-direction: row; align-items: center; gap: 6px;
    padding: 6px 14px;
    border: 1.5px solid var(--cs-lilac);
    border-radius: var(--cms-radius-md);
    background: var(--cs-white);
    cursor: pointer;
    transition: border-color .15s, background .15s, color .15s;
    font: var(--text-pc-body-14);
    color: var(--cs-text-mid);
  }
  .ship-combo-btn:hover:not(.ship-combo-btn--on) {
    border-color: var(--cs-purple);
    background: rgba(59,47,138,.06);
    color: var(--cs-purple);
  }
  .ship-combo-btn--on {
    border-color: var(--cs-purple);
    background: var(--cs-purple);
    color: var(--cs-white);
    font-weight: 600;
  }
  .ship-combo-btn--on:hover {
    background: var(--cs-dark);
    border-color: var(--cs-dark);
  }
  .ship-fee {
    font: var(--text-pc-script-12);
    color: var(--cs-text-mid);
  }
  .ship-combo-btn--on .ship-fee { color: rgba(255,255,255,0.75); }
  .shipping-guide-text {
    margin: 0;
    padding: 8px 12px;
    background: var(--cs-surface-gray);
    border-radius: var(--cms-radius-sm);
    font: var(--text-pc-script-12);
    color: var(--cs-text-mid);
    white-space: pre-wrap;
    line-height: 1.6;
  }
</style>
