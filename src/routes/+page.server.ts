import { normalizeCardTone, type CardTone } from '$lib/utils/cardTone'
import { env } from '$env/dynamic/private'
import { loadProductBadgeMap } from '$lib/server/productBadges'
import { loadCardKeywordMap } from '$lib/server/productCardKeywords'
import { loadCardImageMaps, loadMobileImageMap } from '$lib/server/productMobileImages'
import { getSupabaseUrl } from '$lib/env/supabasePublic'
import { createClient } from '@supabase/supabase-js'
import type { PageServerLoad } from './$types'
import { loadBannerSlots } from '$lib/server/crazylogBannerSlots'
import { plainTextPreview } from '$lib/utils/crazylogText'
import { pickCrazylogThumbnail } from '$lib/utils/crazylogThumbnail'
import { getWishedProductIds } from '$lib/server/getWishedProductIds'
import { orderByOnceSeed, type ProductListMode } from '$lib/utils/productListOrder'
import { resolveOnceSeed } from '$lib/server/onceRandomSeed'

export type BannerSlot = {
  id: string
  slot_key: string
  title: string | null
  sub_copy: string | null
  image_url: string
  link_url: string | null
  device_type: string
  sort_order: number
  is_active: boolean
  valid_from: string | null
  valid_until: string | null
}

export const load: PageServerLoad = async ({ locals, cookies, url }) => {
  const now = new Date().toISOString()

  const { session } = await locals.safeGetSession()
  let isCms = false
  if (session?.user.id) {
    const { data: profile } = await locals.supabase
      .from('user_profiles')
      .select('cms_role')
      .eq('id', session.user.id)
      .single()
    isCms = !!(profile as { cms_role?: string | null } | null)?.cms_role
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = locals.supabase as unknown as any

  const { data: banners } = await db
    .from('banners')
    .select('id, slot_key, title, sub_copy, image_url, link_url, device_type, sort_order')
    .eq('is_active', true)
    .or(`valid_from.is.null,valid_from.lte.${now}`)
    .or(`valid_until.is.null,valid_until.gte.${now}`)
    .order('slot_key')
    .order('sort_order')

  // slot_key 별로 그룹핑 (표시용 — is_active + 날짜 필터 적용)
  const bannerMap: Record<string, BannerSlot[]> = {}
  for (const b of banners ?? []) {
    if (!bannerMap[b.slot_key]) bannerMap[b.slot_key] = []
    bannerMap[b.slot_key].push(b as BannerSlot)
  }

  // ── 홈 히어로 배너 RAW (편집용 — 필터 없이 전체, is_active 무관) ──────────
  // 주의: 이 데이터는 HomeBannerModal(CMS 편집)에만 전달 — 표시용은 bannerMap 사용
  const { data: heroBannersRaw } = await db
    .from('banners')
    .select('id, slot_key, title, sub_copy, image_url, link_url, sort_order, is_active')
    .in('slot_key', ['hero_pc', 'hero_mobile'])
    .is('deleted_at', null)
    .order('slot_key')
    .order('sort_order')

  type HeroBannerRow = {
    id: string; slot_key: string; title: string | null; sub_copy: string | null
    image_url: string; link_url: string | null; sort_order: number; is_active: boolean
  }
  const heroBannerRowsRaw = {
    hero_pc:     ((heroBannersRaw ?? []) as HeroBannerRow[]).filter((b) => b.slot_key === 'hero_pc'),
    hero_mobile: ((heroBannersRaw ?? []) as HeroBannerRow[]).filter((b) => b.slot_key === 'hero_mobile'),
  }

  // ── 홈 히어로 배너 설정 (pc_mode / mobile_mode) ──────────────────────────
  const { data: heroBannerSettingsRow } = await locals.supabase
    .from('cms_settings')
    .select('value')
    .eq('key', 'home_hero_banner_settings')
    .maybeSingle()

  type HeroBannerSettings = {
    pc_mode: 'random' | 'fixed'; mobile_mode: 'random' | 'fixed'
    pc_first_id?: string | null; mobile_first_id?: string | null   // '먼저 노출' 배너 — 순서·랜덤과 무관하게 맨 앞
  }
  const heroBannerSettings: HeroBannerSettings =
    ((heroBannerSettingsRow as { value: unknown } | null)?.value as HeroBannerSettings | null) ??
    { pc_mode: 'fixed', mobile_mode: 'fixed' }

  // 랜덤 모드는 서버에서 섞어 내려준다 — 클라이언트에서 섞으면 SSR 첫 HTML과 달라 기본 배경이 깜빡임
  const shuffled = <T,>(list: T[]): T[] => {
    const a = [...list]
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[a[i], a[j]] = [a[j], a[i]]
    }
    return a
  }
  if (bannerMap['hero_pc'] && heroBannerSettings.pc_mode === 'random') bannerMap['hero_pc'] = shuffled(bannerMap['hero_pc'])
  if (bannerMap['hero_mobile'] && heroBannerSettings.mobile_mode === 'random') bannerMap['hero_mobile'] = shuffled(bannerMap['hero_mobile'])
  // '먼저 노출' 배너를 맨 앞으로(노출 기간·활성 필터를 통과한 배너일 때만)
  const withFirst = <T extends { id: string }>(list: T[] | undefined, firstId: string | null | undefined): T[] | undefined => {
    if (!list || !firstId) return list
    const hit = list.find((b) => b.id === firstId)
    return hit ? [hit, ...list.filter((b) => b.id !== firstId)] : list
  }
  if (bannerMap['hero_pc']) bannerMap['hero_pc'] = withFirst(bannerMap['hero_pc'], heroBannerSettings.pc_first_id) ?? []
  if (bannerMap['hero_mobile']) bannerMap['hero_mobile'] = withFirst(bannerMap['hero_mobile'], heroBannerSettings.mobile_first_id) ?? []

  // BUG-FIX(2026-08-10): 홈 화면 카테고리 탭이 하드코딩 배열(CATEGORY_TABS)로 고정돼
  // 있었음 — /products와 동일하게 백오피스(code_mapping_groups) 값으로 통일. RLS가
  // is_cms_user()라 service_role 사용(RLS 정책 자체는 무변경, 비민감 카테고리 라벨
  // 조회이므로 안전). Stephen 확정: code_mapping_groups가 유일한 정본 — "그룹명"(name)이
  // 곧 노출 라벨, product_category_codes는 무관한 별개 코드체계라 관여시키지 않는다.
  const admin = createClient(getSupabaseUrl(), env.SUPABASE_SERVICE_ROLE_KEY ?? '')
  const { data: groupsRaw } = await admin
    .from('code_mapping_groups')
    .select('name, default_category, sort_order')
    .not('default_category', 'is', null)
    .eq('is_active', true)
    .eq('show_in_product_filter', true)
    .order('sort_order')

  type GroupRow = { name: string; default_category: string; sort_order: number }
  const categories = ((groupsRaw ?? []) as GroupRow[]).map((g) => ({
    id:         g.default_category,
    code:       g.default_category,
    name:       g.name,
    sort_order: g.sort_order,
  }))

  // ── 1-A. 크레이지로그 미리보기 동기화 ─────────────────────────────
  // get_crazylog_banner_settings: anon GRANT 있음 (migration 210 + 262)
  // get_crazylog_posts_by_ids: anon GRANT 있음 (migration 210 + 262)
  const SLOT_FALLBACK_COLORS: Record<string, string> = {
    crazylog_banner_slot1: '#201857',
    crazylog_banner_slot2: '#cf0000',
    crazylog_banner_slot3: '#3b2f8a',
  }
  const LOG_TYPE_COLORS: Record<string, string> = {
    '상품리뷰': '#ff3535',
    '일상공유': '#553fe0',
    '채널홍보': '#3b2f8a',
  }

  const crazylogPosts: Array<{ id: string; img: string; cat: string; catBg: string; title: string; desc: string | null }> = []

  // /crazylog 헤더 카드 3장과 동일한 로더(슬롯 설정·고정/랜덤·분류 라벨 일치) — PC 카드는 bannerSlots를 그대로 렌더링
  const bannerSlots = await loadBannerSlots(locals.supabase, 'home')

  // 모바일 슬라이드용: 슬롯별 대표 1건(비어 있는 슬롯은 건너뜀)
  for (const slot of bannerSlots) {
    const lead = slot.items[0]
    if (!lead) continue
    crazylogPosts.push({
      id:    lead.id,
      img:   lead.img ?? '',
      cat:   lead.logType ?? 'Flash Deals',
      catBg: LOG_TYPE_COLORS[lead.logType ?? ''] ?? SLOT_FALLBACK_COLORS[slot.slotKey] ?? '#201857',
      title: lead.title,
      desc:  lead.desc,
    })
  }

  // ── 1-A-2. 모바일 "더 다양한 로그 둘러보기" — 실제 크레이지로그 최신글 연동 ──────────
  // 기존엔 ARTICLES 하드코딩 더미(가짜 이미지·가짜 작성자·가짜 시각)였음 — user_posts(공개+
  // 게시됨) 소스로 교체. user_posts_select RLS가 "is_public=true AND status='published'"를
  // anon에게 허용하므로 서비스키 없이 조회 가능. 카드 UI는 /crazylog "K-Trend Log" 섹션
  // (m-article-card: bg 이미지+그라디언트 오버레이+날짜·제목·본문 미리보기)과 동일 구조를
  // 반영 — 그 섹션의 필드 구성(날짜·제목·desc, 작성자·로그타입 태그 없음)을 그대로 따른다.
  type RecentLogPostRow = {
    id: string
    title: string
    content_blocks: unknown
    thumbnail_url: string | null
    created_at: string
  }

  // /crazylog/+page.server.ts extractFirstText()와 동일 로직 — 본문 첫 텍스트 블록 미리보기
  function extractFirstLogText(blocks: unknown): string {
    if (!Array.isArray(blocks)) return ''
    for (const block of blocks) {
      const b = block as Record<string, unknown>
      if (b.type === 'text' && typeof b.html === 'string') {
        return plainTextPreview(b.html)
      }
    }
    return ''
  }

  const { data: recentLogRaw } = await locals.supabase
    .from('user_posts')
    .select('id, title, content_blocks, thumbnail_url, created_at')
    .eq('status', 'published')
    .eq('is_public', true)
    .order('created_at', { ascending: false })
    .limit(5)

  const recentLogPosts = ((recentLogRaw ?? []) as RecentLogPostRow[]).map((p) => ({
    id:        p.id,
    img:       pickCrazylogThumbnail(p.thumbnail_url, p.content_blocks),
    title:     p.title,
    createdAt: p.created_at,
    desc:      extractFirstLogText(p.content_blocks) || null,
  }))

  // ── 1-B. 헬프 FAQ 상위 5개 ──────────────────────────────────────────
  // canned_responses: cr_read 정책 (FOR SELECT USING (true)) → anon 가능
  const { data: faqRaw } = await locals.supabase
    .from('canned_responses')
    .select('id, title, content, help_category')
    .eq('pending_review', false) // 미검토 항목 제외 — CMS 관리자 세션은 RLS로 전체가 보이므로 앱에서도 필터
    .order('usage_count', { ascending: false })
    .order('title', { ascending: true })
    .limit(5)

  const topFaqs = (faqRaw ?? []) as Array<{ id: string; title: string; content: string; help_category: string }>

  // ── 1-B. 헬프 히어로 배경이미지 ─────────────────────────────────────
  // help_hero_bg_images: migration 312 "public read display keys" 정책 → anon 가능
  const { data: heroBgRow } = await locals.supabase
    .from('cms_settings')
    .select('value')
    .eq('key', 'help_hero_bg_images')
    .maybeSingle()

  type HeroBgValue = { images?: Array<{ url: string; path: string }>; mode?: 'random' | 'fixed'; title?: string; sub?: string }
  const heroBgVal = ((heroBgRow as { value: unknown } | null)?.value ?? {}) as HeroBgValue
  const heroBgImages = heroBgVal.images ?? []
  const heroBgModeVal: 'random' | 'fixed' = heroBgVal.mode ?? 'random'

  let faqHeroBgUrl = ''
  if (heroBgImages.length > 0) {
    faqHeroBgUrl =
      heroBgModeVal === 'random'
        ? heroBgImages[Math.floor(Math.random() * heroBgImages.length)].url
        : heroBgImages[0].url
  }

  // 헬프 히어로 문구·이미지 목록(모바일 FAQ 헤더 관리 모달용) — 같은 설정값 재사용
  const faqHeroTitle = (heroBgVal.title ?? '').trim()
  const faqHeroSub = (heroBgVal.sub ?? '').trim()

  // ── Phase 3: 취향직격 테마그룹 ────────────────────────────────────────
  // get_home_theme_groups_with_products: migration #322 — stage 적용 전까지 오류 무시
  type ThemeGroupProduct = {
    id: string; name: string; slug: string;
    image_urls: string[] | null; base_price_daily: number
    price_12h?: number | null; price_24h?: number | null
    sale_only?: boolean; sale_price?: number | null
    price_display_mode?: string | null
    /** 슬라이드 카드 바탕색('white'|'dark'|'lilac', 없으면 기존 다크) — 테마그룹 상품별 설정 */
    card_tone?: 'white' | 'dark' | 'lilac' | null
  }
  type ThemeGroupWithProducts = {
    id: string; title: string; sub_copy: string | null;
    image_url: string; sort_order: number; products: ThemeGroupProduct[]
  }
  type ThemeGroupAdmin = ThemeGroupWithProducts & { is_active: boolean }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: tgData, error: tgError } = await (db.rpc as any)('get_home_theme_groups_with_products')
  const themeGroupsRaw: ThemeGroupWithProducts[] = tgError
    ? []
    : ((tgData as ThemeGroupWithProducts[] | null) ?? [])

  // '우선노출지정' 테마그룹(cms_settings home_theme_group_settings.first_id) — 노출 중인 그룹일 때만 맨 앞으로(홈 테마 탭이 첫 그룹부터 열린다)
  const { data: themeGroupSettingsRow } = await locals.supabase
    .from('cms_settings')
    .select('value')
    .eq('key', 'home_theme_group_settings')
    .maybeSingle()
  const themeGroupSettings: { first_id: string | null } = {
    first_id: ((themeGroupSettingsRow as { value: { first_id?: unknown } | null } | null)?.value?.first_id as string | undefined) ?? null,
  }
  const themeFirst = themeGroupsRaw.find((g) => g.id === themeGroupSettings.first_id)
  const themeGroups: ThemeGroupWithProducts[] = themeFirst
    ? [themeFirst, ...themeGroupsRaw.filter((g) => g.id !== themeFirst.id)]
    : themeGroupsRaw

  // 관리자 전용(is_active 무관 전체) — "테마그룹 관리" 모달에서 비노출 그룹도 편집 가능해야
  // 하므로 별도 RPC로 조회(Migration #355, hype-pack #343과 동일 패턴). 비관리자에게는 절대 노출 안 됨.
  let themeGroupsAdmin: ThemeGroupAdmin[] = []
  if (isCms) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: tgAdminData } = await (db.rpc as any)('get_home_theme_groups_admin')
    themeGroupsAdmin = (tgAdminData as ThemeGroupAdmin[] | null) ?? []
  }

  // ── Phase 4: 카테고리+상품 큐레이션 ────────────────────────────────────────
  // home_category_products: migration #325 적용 후 RLS 화이트리스트 추가됨
  // 적용 전에는 maybeSingle() → null → { items: [] } 폴백으로 슬라이더 빈 상태
  // product_page_md_picks: /products 페이지의 "MD 추천"과 완전히 동일한 cms_settings 키를
  // 그대로 재사용 — 관리 기능을 별도로 만들지 않고 /products의 "✦ MD 추천 설정" 모달과
  // 100% 동기화되도록 함(어느 화면에서 편집해도 같은 데이터를 공유)
  const [catProductsSettingRes, catPageSettingRes, kwPageSettingRes, mdPicksSettingRes] = await Promise.all([
    locals.supabase.from('cms_settings').select('value').eq('key', 'home_category_products').maybeSingle(),
    locals.supabase.from('cms_settings').select('value').eq('key', 'product_page_categories').maybeSingle(),
    locals.supabase.from('cms_settings').select('value').eq('key', 'product_page_keywords').maybeSingle(),
    locals.supabase.from('cms_settings').select('value').eq('key', 'product_page_md_picks').maybeSingle(),
  ])

  type CatProductEntry = { category_id: string; products: { id: string; order: number; tone?: CardTone | null }[]; mode: 'random' | 'fixed' }
  type HomeCatProductsRaw = { items: CatProductEntry[] }

  const homeCategoryProductsRaw: HomeCatProductsRaw =
    ((catProductsSettingRes.data as { value: unknown } | null)?.value as HomeCatProductsRaw | null) ??
    { items: [] }

  const categoryPageSettings =
    ((catPageSettingRes.data as { value: unknown } | null)?.value as {
      items: { code_id: string; icon_key: string; sort_order: number; name?: string | null; icon_url?: string | null; icon_active_url?: string | null }[]
    } | null) ?? { items: [] }

  const keywordsPageSettings =
    ((kwPageSettingRes.data as { value: unknown } | null)?.value as { items: string[] } | null) ??
    { items: [] }

  type MdPicksRaw = { products: { id: string; order: number }[]; mode: ProductListMode }
  const mdPicksRaw: MdPicksRaw =
    ((mdPicksSettingRes.data as { value: unknown } | null)?.value as MdPicksRaw | null) ??
    { products: [], mode: 'fixed' }

  // 전체 상품 ID 수집 + get_products_by_ids 일괄 조회
  type HomeProductRow = {
    id: string; name: string; slug: string; category: string
    image_urls: string[] | null; base_price_daily: number
    product_caption: string | null; is_active: boolean
    price_12h?: number | null; price_24h?: number | null
    sale_only?: boolean; sale_price?: number | null
    price_display_mode?: string | null
    /** 슬라이드 카드 바탕색(카테고리 상품 슬라이드의 상품별 설정, 없으면 기존 다크) */
    card_tone?: CardTone | null
  }

  const mdPickIds = mdPicksRaw.products.map((p) => p.id)
  const allCatProductIds = [
    ...new Set([
      ...homeCategoryProductsRaw.items.flatMap((it) => it.products.map((p) => p.id)),
      ...mdPickIds,
    ])
  ]

  let homeProductRows: HomeProductRow[] = []
  if (allCatProductIds.length > 0) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: prodsData } = await (db.rpc as any)('get_products_by_ids', { p_ids: allCatProductIds })
    homeProductRows = (prodsData as HomeProductRow[] | null) ?? []
  }

  const homeProductById = new Map<string, HomeProductRow>()
  for (const p of homeProductRows) homeProductById.set(p.id, p)

  const categoryProducts: Record<string, HomeProductRow[]> = {}
  for (const item of homeCategoryProductsRaw.items) {
    const ordered: HomeProductRow[] = item.products
      .slice()
      .sort((a, b) => a.order - b.order)
      .map((p): HomeProductRow | undefined => {
        const row = homeProductById.get(p.id)
        return row ? { ...row, card_tone: normalizeCardTone(p.tone) } : undefined
      })
      .filter((p): p is HomeProductRow => !!p)

    if (item.mode === 'random') {
      for (let i = ordered.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        ;[ordered[i], ordered[j]] = [ordered[j], ordered[i]]
      }
    }
    categoryProducts[item.category_id] = ordered
  }

  let mdProducts: HomeProductRow[] = mdPicksRaw.products
    .slice()
    .sort((a, b) => a.order - b.order)
    .map((p) => homeProductById.get(p.id))
    .filter((p): p is HomeProductRow => !!p)
  if (mdPicksRaw.mode === 'random_once') {
    // 1회 랜덤노출(2026-11-13) — 브라우저 세션당 처음 한 번만 섞고 이후 방문은 같은 순서(/products 의 MD 추천과 같은 'md' 기준)
    mdProducts = orderByOnceSeed(mdProducts, resolveOnceSeed(cookies, url.protocol === 'https:'), 'md')
  } else if (mdPicksRaw.mode === 'random') {
    for (let i = mdProducts.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[mdProducts[i], mdProducts[j]] = [mdProducts[j], mdProducts[i]]
    }
  }

  // ── 표준 상품슬라이드(prod-card) Day/12H 이중가격 — Figma node 600:862 스펙 반영 ──
  // 2026-09-09: CMS 가격정책(price_rules)이 항상 우선 — price_rules 24h 값이 있으면 그 값을
  // 쓰고, price_rules 자체가 없는 상품(레거시 미설정)만 옛 base_price_daily로 폴백한다.
  // products/[id]/+page.server.ts attachPrices()와 동일한 우선순위 수정(동일 버그 패턴).
  // price_12h는 기존과 동일하게 price_rules 전용.
  const themeProductIdsForPrice = themeGroupsAdmin.length > 0
    ? themeGroupsAdmin.flatMap((g) => g.products.map((p) => p.id))
    : themeGroups.flatMap((g) => g.products.map((p) => p.id))
  const priceProductIds = [
    ...new Set([
      ...themeProductIdsForPrice,
      ...Object.values(categoryProducts).flatMap((rows) => rows.map((p) => p.id)),
      ...mdProducts.map((p) => p.id),
    ]),
  ]
  const price12hMap: Record<string, number> = {}
  const price24hMap: Record<string, number> = {}
  if (priceProductIds.length > 0) {
    const { data: priceRules } = await locals.supabase
      .from('price_rules')
      .select('product_id, duration_type, price')
      .in('product_id', priceProductIds)
      .in('duration_type', ['12h', '24h'])
      .eq('is_active', true)
      .is('deleted_at', null)
    for (const r of (priceRules ?? []) as { product_id: string; duration_type: string; price: number }[]) {
      if (r.duration_type === '12h') price12hMap[r.product_id] = Number(r.price)
      if (r.duration_type === '24h') price24hMap[r.product_id] = Number(r.price)
    }
  }

  // 판매전용(sale_only) 상품은 대여가격(price_rules)이 없는 게 정상이라(products.md §2-9),
  // sale_price/sale_only를 별도로 조회해 카드에 실어준다 — /products 목록과 동일한 수정.
  const salePriceMap: Record<string, number> = {}
  const saleOnlyMap: Record<string, boolean> = {}
  const priceModeMap: Record<string, string | null> = {}
  if (priceProductIds.length > 0) {
    const { data: saleRows } = await locals.supabase
      .from('products')
      .select('id, sale_only, sale_price, price_display_mode')
      .in('id', priceProductIds)
    for (const r of (saleRows ?? []) as { id: string; sale_only: boolean | null; sale_price: number | null; price_display_mode?: string | null }[]) {
      priceModeMap[r.id] = r.price_display_mode ?? null
      saleOnlyMap[r.id] = !!r.sale_only
      if (r.sale_price != null) salePriceMap[r.id] = Number(r.sale_price)
    }
  }

  const withDualPrice = <T extends { id: string; base_price_daily: number }>(p: T) => ({
    ...p,
    price_12h: price12hMap[p.id] ?? null,
    price_24h: price24hMap[p.id] ?? (p.base_price_daily > 0 ? p.base_price_daily : null),
    sale_only: saleOnlyMap[p.id] ?? false,
    sale_price: salePriceMap[p.id] ?? null,
    price_display_mode: priceModeMap[p.id] ?? null,
  })
  for (const g of themeGroups) g.products = g.products.map(withDualPrice)
  for (const g of themeGroupsAdmin) g.products = g.products.map(withDualPrice)
  for (const key of Object.keys(categoryProducts)) categoryProducts[key] = categoryProducts[key].map(withDualPrice)
  mdProducts = mdProducts.map(withDualPrice)

  // MD 추천 카드의 찜 버튼용 — 로그인 사용자가 이미 찜한 MD 추천 상품 id (비로그인이면 빈 배열, /products 와 같은 헬퍼)
  const wishedIds = await getWishedProductIds(locals.supabase, session?.user.id, mdProducts.map((p) => p.id))

  // MD 추천 카드 썸네일 배지(CMS 프로모션 '배지') — 화면의 상품 id 묶음으로 1회 조회
  const productBadges = await loadProductBadgeMap(locals.supabase, mdProducts.map((p) => p.id))
  const productCardKeywords = await loadCardKeywordMap(locals.supabase, mdProducts.map((p) => p.id))
  // MD 추천(미·칠 PICK) 카드는 모바일 폭 영역에만 있어 '모바일 대표 이미지'를 쓴다(없으면 PC 이미지)
  const mdMobileImages = await loadMobileImageMap(locals.supabase, mdProducts.map((p) => p.id))
  // PC 전용 카테고리 슬라이드 — PC 첫 이미지와 짝인 모바일 비율 이미지(직접 지정한 모바일 대표는 PC 에 쓰지 않는다)
  const categoryMobileImages = (await loadCardImageMaps(locals.supabase, Object.values(categoryProducts).flatMap((rows) => rows.map((p) => p.id)))).pc

  return {
    bannerMap, isCms, categories, crazylogPosts, bannerSlots, recentLogPosts, topFaqs, faqHeroBgUrl, faqHeroTitle, faqHeroSub, faqHeroBgImages: heroBgImages, faqHeroBgMode: heroBgModeVal,
    heroBannerRowsRaw, heroBannerSettings, themeGroups, themeGroupSettings, themeGroupsAdmin,
    homeCategoryProductsRaw, categoryProducts, categoryPageSettings, keywordsPageSettings,
    mdPicksRaw, mdProducts, mdMobileImages, categoryMobileImages,
    isLoggedIn: !!session?.user.id, wishedIds, productBadges, productCardKeywords,
  }
}
