import { loadPriceModeMap } from '$lib/utils/priceDisplayMode'
import { error } from '@sveltejs/kit'
import { loadProductBadgeMap } from '$lib/server/productBadges'
import { loadCardKeywordMap } from '$lib/server/productCardKeywords'
import { getWishedProductIds } from '$lib/server/getWishedProductIds'
import type { PageServerLoad } from './$types'

interface ThemeGroupProduct {
  id: string
  name: string
  slug: string | null
  category: string | null
  image_urls: string[] | null
  base_price_daily: number
}

interface ThemeGroupWithProducts {
  id: string
  title: string
  sub_copy: string | null
  image_url: string
  sort_order: number
  products: ThemeGroupProduct[]
}

export interface ThemeGroupProductCard extends ThemeGroupProduct {
  price24h: number | null
  price12h: number | null
  price_display_mode: string | null
}

export const load: PageServerLoad = async ({ locals, params }) => {
  const { session } = await locals.safeGetSession()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: groupsRaw } = await (locals.supabase.rpc as any)('get_hype_pack_theme_groups_with_products')
  const groups: ThemeGroupWithProducts[] = (groupsRaw as ThemeGroupWithProducts[] | null) ?? []

  const group = groups.find((g) => g.id === params.id)
  if (!group) throw error(404, '테마그룹을 찾을 수 없습니다.')

  const productIds = group.products.map((p) => p.id)
  const price12hMap: Record<string, number> = {}
  const price24hMap: Record<string, number> = {}
  if (productIds.length > 0) {
    const { data: priceRules } = await locals.supabase
      .from('price_rules')
      .select('product_id, duration_type, price')
      .in('product_id', productIds)
      .in('duration_type', ['12h', '24h'])
      .eq('is_active', true)
      .is('deleted_at', null)
    for (const r of (priceRules ?? []) as { product_id: string; duration_type: string; price: number }[]) {
      if (r.duration_type === '12h') price12hMap[r.product_id] = Number(r.price)
      if (r.duration_type === '24h') price24hMap[r.product_id] = Number(r.price)
    }
  }

  // 2026-09-09: CMS 가격정책(price_rules) 우선 — products/[id]/+page.server.ts attachPrices()와
  // 동일한 우선순위 수정(동일 버그 패턴).
  const priceModeMap = await loadPriceModeMap(locals.supabase, productIds)
  const products: ThemeGroupProductCard[] = group.products.map((p) => ({
    ...p,
    price24h: price24hMap[p.id] ?? (p.base_price_daily > 0 ? p.base_price_daily : null),
    price12h: price12hMap[p.id] ?? null,
    price_display_mode: priceModeMap[p.id] ?? null,
  }))

  const wishedIds = await getWishedProductIds(locals.supabase, session?.user.id, productIds)
  const productBadges = await loadProductBadgeMap(locals.supabase, productIds)
  const productCardKeywords = await loadCardKeywordMap(locals.supabase, productIds)

  return {
    group: {
      id:         group.id,
      title:      group.title,
      sub_copy:   group.sub_copy,
      image_url:  group.image_url,
      sort_order: group.sort_order,
    },
    products,
    productBadges,
    productCardKeywords,
    wishedIds,
    isLoggedIn: !!session?.user.id,
  }
}
