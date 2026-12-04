import type { PageServerLoad } from './$types'
import { getCategoryKeyByGroupName } from '$lib/server/productCategorySettings'
import { pickCrazylogThumbnail } from '$lib/utils/crazylogThumbnail'

type ShotlogPostRow = {
  id: string
  title: string
  content_blocks: unknown
  thumbnail_url: string | null
  created_at: string
}

export interface ShotlogPost {
  id: string
  title: string
  img: string | null
  desc: string | null
  createdAt: string
}

function extractFirstText(blocks: unknown): string {
  if (!Array.isArray(blocks)) return ''
  for (const block of blocks) {
    const b = block as Record<string, unknown>
    if (b.type === 'text' && typeof b.html === 'string') {
      return b.html.replace(/<[^>]*>/g, '').trim().slice(0, 120)
    }
  }
  return ''
}

function shuffleArray<T>(arr: T[]): T[] {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

interface RawBannerItem {
  product_id: string
  subtitle: string
  order: number
  pc_image_url?: string | null
  mobile_image_url?: string | null
}

interface RawBannerSettings {
  mode: 'random' | 'fixed'
  items: RawBannerItem[]
  keywords: string[]
  keyword_links?: Record<string, string>
}

export interface EnrichedBannerItem {
  product_id: string
  subtitle: string
  order: number
  name: string
  slug: string | null
  image_url: string | null
  pc_image_url: string | null
  mobile_image_url: string | null
  price24h: number | null
  price12h: number | null
  sale_only: boolean
  sale_price: number | null
  price_display_mode: string | null
}

interface ThemeGroupProduct {
  id: string
  name: string
  slug: string | null
  image_urls: string[] | null
  base_price_daily: number
}

export interface ThemeGroupWithProducts {
  id: string
  title: string
  sub_copy: string | null
  image_url: string
  sort_order: number
  products: ThemeGroupProduct[]
}

export interface ThemeGroupAdmin extends ThemeGroupWithProducts {
  is_active: boolean
}

export const load: PageServerLoad = async ({ locals }) => {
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

  // 배너 상품 검색을 "패키지" 카테고리로 잠그기 위한 정본 카테고리 키(code_mapping_groups)
  const packageCategoryKey = await getCategoryKeyByGroupName('추천패키지')

  // "강렬하게 보기추천!" SubView — 크레이지로그 '상품리뷰' 카테고리 콘텐츠를 최대 10개 랜덤 노출
  // (crazylog/+page.server.ts와 동일 패턴 — 최신 30개 취득 후 셔플하여 10개 슬라이스)
  const { data: shotlogRaw } = await locals.supabase
    .from('user_posts')
    .select('id, title, content_blocks, thumbnail_url, created_at')
    .eq('status', 'published')
    .eq('is_public', true)
    .eq('log_type', '상품리뷰')
    .order('created_at', { ascending: false })
    .limit(30)
  const shotlogPosts: ShotlogPost[] = shuffleArray((shotlogRaw ?? []) as ShotlogPostRow[])
    .slice(0, 10)
    .map((p) => ({
      id: p.id,
      title: p.title,
      img: pickCrazylogThumbnail(p.thumbnail_url, p.content_blocks),
      desc: extractFirstText(p.content_blocks) || null,
      createdAt: p.created_at,
    }))

  // Load banner settings from cms_settings
  const { data: settingRow } = await locals.supabase
    .from('cms_settings')
    .select('value')
    .eq('key', 'hype_pack_banner')
    .maybeSingle() as { data: { value: unknown } | null }

  const raw: RawBannerSettings = (settingRow?.value as RawBannerSettings) ?? {
    mode: 'fixed',
    items: [],
    keywords: [],
  }

  // Pack 테마그룹 로드 (hype-pack 전용 — home_theme_groups와 완전히 독립된 테이블/RPC, Migration #342)
  // 공개용(is_active=true만) — 실제 /hype-pack 카드 렌더링에 사용
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: themeGroupsRaw } = await (locals.supabase.rpc as any)('get_hype_pack_theme_groups_with_products')
  const themeGroups: ThemeGroupWithProducts[] = (themeGroupsRaw as ThemeGroupWithProducts[] | null) ?? []

  // 관리자 전용(is_active 무관 전체) — "테마그룹 관리" 모달에서 비노출 그룹도 편집 가능해야
  // 하므로 별도 RPC로 조회(Migration #343). 비관리자에게는 절대 노출되지 않음.
  let themeGroupsAdmin: ThemeGroupAdmin[] = []
  if (isCms) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: adminRaw } = await (locals.supabase.rpc as any)('get_hype_pack_theme_groups_admin')
    themeGroupsAdmin = (adminRaw as ThemeGroupAdmin[] | null) ?? []
  }

  // 12H·24H 실가격 배치 조회 (products.md §대여 기준가격 패턴과 동일)
  // 배너 상품 ID + 테마그룹 상품 ID(공개+관리자 전체)를 하나로 합쳐 단일 쿼리로 처리(중복 쿼리 방지)
  const bannerIds = raw.items.map((i) => i.product_id)
  const themeProductIds = themeGroupsAdmin.length > 0
    ? themeGroupsAdmin.flatMap((g) => g.products.map((p) => p.id))
    : themeGroups.flatMap((g) => g.products.map((p) => p.id))
  const allPriceIds = Array.from(new Set([...bannerIds, ...themeProductIds]))

  const price12hMap: Record<string, number> = {}
  const price24hMap: Record<string, number> = {}
  if (allPriceIds.length > 0) {
    const { data: priceRules } = await locals.supabase
      .from('price_rules')
      .select('product_id, duration_type, price')
      .in('product_id', allPriceIds)
      .in('duration_type', ['12h', '24h'])
      .eq('is_active', true)
      .is('deleted_at', null)
    for (const r of (priceRules ?? []) as { product_id: string; duration_type: string; price: number }[]) {
      if (r.duration_type === '12h') price12hMap[r.product_id] = Number(r.price)
      if (r.duration_type === '24h') price24hMap[r.product_id] = Number(r.price)
    }
  }

  // 판매전용(sale_only) 상품은 대여가격(price_rules)이 없는 게 정상이라(products.md §2-9),
  // sale_price/sale_only를 별도로 조회한다 — /products·홈 목록과 동일한 수정.
  const saleOnlyMap: Record<string, boolean> = {}
  const priceModeMap: Record<string, string | null> = {}
  const salePriceMap: Record<string, number> = {}
  if (allPriceIds.length > 0) {
    const { data: saleRows } = await locals.supabase
      .from('products')
      .select('id, sale_only, sale_price, price_display_mode')
      .in('id', allPriceIds)
    for (const r of (saleRows ?? []) as { id: string; sale_only: boolean | null; sale_price: number | null; price_display_mode?: string | null }[]) {
      priceModeMap[r.id] = r.price_display_mode ?? null
      saleOnlyMap[r.id] = !!r.sale_only
      if (r.sale_price != null) salePriceMap[r.id] = Number(r.sale_price)
    }
  }

  // Enrich banner with product data
  let enrichedItems: EnrichedBannerItem[] = []
  if (raw.items.length > 0) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: products } = await (locals.supabase.rpc as any)('get_products_by_ids', { p_ids: bannerIds })
    const prodMap = new Map<string, { name: string; slug: string | null; image_urls: string[] | null; base_price_daily: number }>()
    for (const p of (products ?? []) as Record<string, unknown>[]) {
      const id = String(p['id'] ?? '')
      if (id) prodMap.set(id, {
        name:             String(p['name'] ?? ''),
        slug:             (p['slug'] as string | null) ?? null,
        image_urls:       (p['image_urls'] as string[] | null) ?? null,
        base_price_daily: Number(p['base_price_daily'] ?? 0),
      })
    }

    enrichedItems = raw.items
      .slice()
      .sort((a, b) => a.order - b.order)
      .map((item) => {
        const prod = prodMap.get(item.product_id)
        const fallbackImage = prod?.image_urls?.[0] ?? null
        const legacyDaily = prod?.base_price_daily ?? 0
        // 2026-09-09: CMS 가격정책(price_rules) 우선 — products/[id]/+page.server.ts
        // attachPrices()와 동일한 우선순위 수정(동일 버그 패턴).
        const rule24h = price24hMap[item.product_id]
        return {
          product_id:       item.product_id,
          subtitle:         item.subtitle,
          order:            item.order,
          name:             prod?.name ?? '',
          slug:             prod?.slug ?? null,
          image_url:        fallbackImage,
          pc_image_url:     item.pc_image_url ?? fallbackImage,
          mobile_image_url: item.mobile_image_url ?? fallbackImage,
          price24h: rule24h != null ? rule24h : (legacyDaily > 0 ? legacyDaily : null),
          price12h: price12hMap[item.product_id] ?? null,
          sale_only: saleOnlyMap[item.product_id] ?? false,
          sale_price: salePriceMap[item.product_id] ?? null,
          price_display_mode: priceModeMap[item.product_id] ?? null,
        }
      })
      .filter((i) => i.name)
  }

  // 테마그룹 상품에도 동일하게 12h/24h 가격 부착
  // 2026-09-09: CMS 가격정책(price_rules) 우선 — 동일 버그 패턴 수정
  const enrichedThemeGroups: ThemeGroupWithProducts[] = themeGroups.map((g) => ({
    ...g,
    products: g.products.map((p) => ({
      ...p,
      base_price_daily: price24hMap[p.id] ?? (p.base_price_daily > 0 ? p.base_price_daily : 0),
    })),
  }))
  const enrichedThemeGroupsAdmin: ThemeGroupAdmin[] = themeGroupsAdmin.map((g) => ({
    ...g,
    products: g.products.map((p) => ({
      ...p,
      base_price_daily: price24hMap[p.id] ?? (p.base_price_daily > 0 ? p.base_price_daily : 0),
    })),
  }))

  return {
    isCms,
    packageCategoryKey,
    banner: {
      mode:     raw.mode,
      items:    enrichedItems,
      keywords: raw.keywords,
      keyword_links: raw.keyword_links ?? {},
    },
    // raw settings for modal initialSettings — pc/mobile_image_url 필드 정규화(null로 채움)
    bannerRaw: {
      mode: raw.mode,
      keywords: raw.keywords,
      keyword_links: raw.keyword_links ?? {},
      items: raw.items.map((item) => ({
        product_id:       item.product_id,
        subtitle:         item.subtitle,
        order:            item.order,
        pc_image_url:     item.pc_image_url ?? null,
        mobile_image_url: item.mobile_image_url ?? null,
      })),
    },
    themeGroups: enrichedThemeGroups,
    themeGroupsAdmin: enrichedThemeGroupsAdmin,
    shotlogPosts,
  }
}
