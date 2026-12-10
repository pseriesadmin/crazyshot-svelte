import type { SupabaseClient } from '@supabase/supabase-js'
import { productSearchOrFilterForTerms } from '$lib/utils/similarNameSuggest'
import { findParentIdsByProductCode } from '$lib/server/products/searchByProductCode'
import { findParentIdsByKeyword } from '$lib/server/products/searchByKeyword'
import { findParentIdsByCompactText } from '$lib/server/products/searchByCompactText'
import { findParentIdsByDetailText } from '$lib/server/products/searchByDetailText'
import { getProductSearchIndexForCms } from '$lib/server/searchEngine/adapters/productSearchIndex'
import { expandQueryForSearch } from '$lib/server/searchEngine/core/synonymExpander'
import { loadSynonymGroups } from '$lib/server/synonymLearning'

// 상품목록(/cms/products)과 같은 기준: 글자 일치 + 동의어 + 품번·키워드·상세, 결과가 약하면 자체 검색엔진 보강
const WEAK_MATCH_THRESHOLD = 3
const MAX_EXTRA_IDS = 200

/** 부모 상품 목록 쿼리의 `.or()` 에 넣을 검색 조건. 각 보강 단계는 실패해도 기본 검색을 유지한다. */
export async function buildCmsProductSearchFilter(admin: SupabaseClient, q: string): Promise<string> {
  let terms = [q]
  let bridgeTerms: string[] = []
  try {
    const expansion = expandQueryForSearch(q, await loadSynonymGroups())
    terms = [q, ...expansion.whole, ...expansion.tokenVariants]
    bridgeTerms = expansion.bridgeTerms
  } catch (e) {
    console.error('[cms/search] 동의어 확장 오류:', e)
  }
  const base = productSearchOrFilterForTerms(terms)

  const ids = new Set<string>()
  const finders = [findParentIdsByProductCode, findParentIdsByKeyword, findParentIdsByCompactText, findParentIdsByDetailText]
  for (const find of finders) {
    try {
      for (const id of await find(admin, q)) ids.add(id)
    } catch (e) {
      console.error('[cms/search] 보조 검색 오류:', e)
    }
  }
  try {
    const { count } = await admin
      .from('products')
      .select('*', { count: 'exact', head: true })
      .is('deleted_at', null)
      .is('parent_product_id', null)
      .or(base)
    if ((count ?? 0) <= WEAK_MATCH_THRESHOLD) {
      const index = await getProductSearchIndexForCms()
      for (const r of index.search(q, { fuzzy: 0.2, prefix: true, limit: 50 })) ids.add(r.document.id)
      for (const term of bridgeTerms) {
        for (const r of index.search(term, { fuzzy: 0, prefix: term.length >= 4, limit: 50 })) ids.add(r.document.id)
      }
    }
  } catch (e) {
    console.error('[cms/search] 검색엔진 보강 오류:', e)
  }
  const extra = [...ids].slice(0, MAX_EXTRA_IDS)
  return extra.length > 0 ? `${base},id.in.(${extra.join(',')})` : base
}
