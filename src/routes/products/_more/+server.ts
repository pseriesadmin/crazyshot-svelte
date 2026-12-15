import { json } from '@sveltejs/kit'
import { getCategoryGroups } from '$lib/server/productCategorySettings'
import { isSubsEnabled, parseSubParam, visibleSubCategories } from '$lib/utils/subCategories'
import { loadSubCombos } from '$lib/server/products/subCategories'
import { attachCardPrices, fetchGridRowsWithFixed, GRID_SORT_FIXED, mapGridRows, pickFixedIdsForCategory, pickGridSortForCategory, resolveCategoryCase, resolveGridSort } from '$lib/server/products/productGrid'
import { getWishedProductIds } from '$lib/server/getWishedProductIds'
import { loadProductBadgeMap } from '$lib/server/productBadges'
import { loadCardKeywordMap } from '$lib/server/productCardKeywords'
import type { RequestHandler } from './$types'

// /products "전체" 목록 무한스크롤 추가 조회 — 목록(그리드)만 가져온다(hero·MD추천·키워드 등 페이지 전체 load 재실행 없음).
// GET /products/_more?offset=20&limit=10&seed=abc[&category=lens[&sub=LENCAN]]  →  { products, wishedIds, hasMore }
const MAX_TOTAL = 200 // get_products_sorted 조회 상한(Migration #579)과 동일

export const GET: RequestHandler = async ({ locals, url }) => {
  const offset = Math.max(0, Math.floor(Number(url.searchParams.get('offset')) || 0))
  const limit = Math.min(30, Math.max(1, Math.floor(Number(url.searchParams.get('limit')) || 10)))
  const seed = (url.searchParams.get('seed') ?? '').slice(0, 32)
  const total = Math.min(MAX_TOTAL, offset + limit)
  if (offset >= MAX_TOTAL) return json({ products: [], wishedIds: [], productBadges: {}, productCardKeywords: {}, hasMore: false })

  const { session } = await locals.safeGetSession()

  // 노출 순서·카테고리 설정(product_page_grid) — 페이지 load와 같은 설정 RPC 1회만 조회
  const { data: settingsRaw, error: settingsError } = await locals.supabase.rpc('get_product_page_settings')
  if (settingsError) {
    console.error('[products/_more] get_product_page_settings 실패:', settingsError.message)
    return json({ error: 'settings_unavailable' }, { status: 500 })
  }
  const grid = ((settingsRaw as Record<string, unknown> | null)?.['product_page_grid'] ?? {}) as {
    category?: string
    sort?: string
    sortByCategory?: Record<string, string>
    fixedProducts?: { id: string; order: number }[]
    fixedByCategory?: Record<string, { id: string; order: number }[]>
  }

  // 페이지 load 와 같은 합성 규칙(고정노출 정렬이면 고정 상품 + 나머지 조회수순) — 누적 limit 후 offset 으로 잘라 순서가 이어진다
  // 카테고리를 선택한 목록이면 화면이 넘긴 ?category= 가 설정보다 우선(페이지 load와 같은 규칙)
  const urlCategory = (url.searchParams.get('category') ?? '').trim().slice(0, 64)
  const gridCategory = resolveCategoryCase(
    urlCategory && urlCategory !== 'all'
      ? urlCategory
      : (!grid.category || grid.category === 'all' ? null : grid.category),
    await getCategoryGroups().then((g) => g.map((c) => c.id)).catch(() => [] as string[]), // 카테고리 목록 조회 실패 시 입력값 그대로(종전 동작)
  )
  // 노출 순서도 카테고리별 개별 설정을 따른다(페이지 load와 같은 규칙)
  const gridSortSetting = pickGridSortForCategory(grid, gridCategory)
  // 하위 분류 — 페이지 load 와 같은 규칙으로 서버가 다시 확인한다: 상위 분류가 있고, 관리자가 노출을 끄지 않았고, 실제 목록에 있는 코드만 적용(아니면 무시)
  const subParam = urlCategory && urlCategory !== 'all' ? parseSubParam(url.searchParams.get('sub')) : null
  let activeSub: string | null = null
  if (subParam && gridCategory) {
    const catSetting = ((settingsRaw as Record<string, unknown> | null)?.['product_page_categories'] as { items?: { code_id: string; subs?: unknown; subs_enabled?: boolean }[] } | undefined)
      ?.items?.find((i) => i.code_id === gridCategory)
    if (isSubsEnabled(catSetting)) {
      const combos = (await loadSubCombos())[gridCategory]
      activeSub = visibleSubCategories(combos, catSetting?.subs).find((s) => s.code === subParam)?.code ?? null
    }
  }
  const { data } = await fetchGridRowsWithFixed(locals.supabase, {
    category: gridCategory,
    sub: activeSub,
    sort: resolveGridSort(gridSortSetting),
    limit: total,
    seed,
    userId: session?.user.id ?? null,
    fixedIds: gridSortSetting === GRID_SORT_FIXED ? pickFixedIdsForCategory(grid, gridCategory) : [],
  })

  const rows = (data ?? []) as Record<string, unknown>[]
  const page = mapGridRows(rows).slice(offset)
  const products = await attachCardPrices(locals.supabase, page)
  const wishedIds = await getWishedProductIds(locals.supabase, session?.user.id, products.map((p) => p.id))

  const productBadges = await loadProductBadgeMap(locals.supabase, products.map((p) => p.id))
  const productCardKeywords = await loadCardKeywordMap(locals.supabase, products.map((p) => p.id))

  return json({ products, wishedIds, productBadges, productCardKeywords, hasMore: rows.length >= total && total < MAX_TOTAL })
}
