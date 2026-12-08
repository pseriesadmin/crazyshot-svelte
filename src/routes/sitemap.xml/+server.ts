// GET /sitemap.xml (2026-10-28) — 검색·AI 검색용 사이트맵: 고정 공개 페이지 + 노출 중인 부모 상품
// + 상품이 있는 분류 목록·공개 발행 크레이지로그 글·하입팩 테마(2026-12-08).
// 상품 조회는 검색 색인과 같은 조건(부모·활성·옵션전용 아님·삭제 안 됨)이고, 묶음 하나가 실패해도 나머지는 내려준다(fail-soft).
// 글·상품·테마는 anon 클라이언트로 읽는다(RLS가 공개분만 노출). 분류 체계만 공용 헬퍼(getCategoryGroups)를 쓴다.

import { supabase } from '$lib/services/supabase'
import { getCategoryGroups } from '$lib/server/productCategorySettings'
import { PRODUCT_LIST_PATH, STATIC_SITEMAP_PATHS, buildSitemapXml, type SitemapEntry } from '$lib/utils/seoMeta'
import type { RequestHandler } from './$types'

const PRODUCT_LIMIT = 5000
const POST_LIMIT = 5000
/** 분류 메뉴에서 목록이 아니라 /hype-pack 으로 이동하는 분류 */
const HYPE_PACK_CATEGORY_NAME = '추천패키지'

function logFail(what: string, e: unknown): void {
  console.error(`[sitemap] ${what} 조회 실패:`, e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e))
}

/** 공개 상품이 하나라도 있는 분류만 — 상품 목록은 응답 행 수가 잘릴 수 있어 분류마다 한 건씩 따로 확인한다 */
async function categoryEntries(): Promise<SitemapEntry[]> {
  try {
    const groups = (await getCategoryGroups()).filter((g) => g.name !== HYPE_PACK_CATEGORY_NAME)
    const found = await Promise.all(
      groups.map(async (g) => {
        const { data, error } = await supabase
          .from('products')
          .select('id')
          .is('parent_product_id', null)
          .eq('is_active', true)
          .eq('option_only', false)
          .is('deleted_at', null)
          .ilike('category', g.id)
          .limit(1)
        if (error) throw error
        return (data ?? []).length > 0 ? g.id : null
      }),
    )
    return found.filter((id): id is string => !!id).map((id) => ({ path: PRODUCT_LIST_PATH, category: id }))
  } catch (e) {
    logFail('분류', e)
    return []
  }
}

async function postEntries(): Promise<SitemapEntry[]> {
  try {
    const { data, error } = await supabase
      .from('user_posts')
      .select('id, created_at')
      .eq('status', 'published')
      .eq('is_public', true)
      .order('created_at', { ascending: false })
      .limit(POST_LIMIT)
    if (error) throw error
    return ((data ?? []) as { id: string; created_at: string | null }[]).map((p) => ({
      path: `/crazylog/view/${p.id}`,
      lastmod: p.created_at,
    }))
  } catch (e) {
    logFail('크레이지로그', e)
    return []
  }
}

async function themeEntries(): Promise<SitemapEntry[]> {
  try {
    const { data, error } = await supabase.rpc('get_hype_pack_theme_groups_with_products')
    if (error) throw error
    return ((data ?? []) as { id: string }[]).map((g) => ({ path: `/hype-pack/theme/${g.id}` }))
  } catch (e) {
    logFail('하입팩 테마', e)
    return []
  }
}

export const GET: RequestHandler = async () => {
  const entries: SitemapEntry[] = STATIC_SITEMAP_PATHS.map((path) => ({ path }))

  try {
    const { data, error } = await supabase
      .from('products')
      .select('id, slug, updated_at')
      .is('parent_product_id', null)
      .eq('is_active', true)
      .eq('option_only', false)
      .is('deleted_at', null)
      .order('updated_at', { ascending: false })
      .limit(PRODUCT_LIMIT)
    if (!error) {
      for (const row of (data ?? []) as { id: string; slug: string | null; updated_at: string | null }[]) {
        entries.push({ path: `/products/${row.slug ?? row.id}`, lastmod: row.updated_at })
      }
    } else {
      console.error('[sitemap] 상품 조회 실패:', error.message)
    }
  } catch (e) {
    console.error('[sitemap] 상품 조회 오류:', e instanceof Error ? e.message : String(e))
  }

  const extra = await Promise.all([categoryEntries(), postEntries(), themeEntries()])
  entries.push(...extra.flat())

  return new Response(buildSitemapXml(entries), {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=3600, s-maxage=3600',
    },
  })
}
