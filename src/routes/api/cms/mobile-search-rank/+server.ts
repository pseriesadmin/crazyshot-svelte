/**
 * /api/cms/mobile-search-rank
 * CMS 모바일(/cms/mobile) 상품 검색 — NLSearch(자연어검색엔진) 랭킹 조회 전용
 * GET ?q=검색어 → 관련도 순 상품 id 배열 반환
 *
 * 실제 필터링(초성·품번 매칭)은 클라이언트의 chosungSearch가 그대로 담당하고,
 * 이 엔드포인트는 필터링된 결과의 "정렬 순서(관련도)"만 보강한다 — nlsearch.md §2 정본 재사용.
 */
import { requireMenuAccessApi } from '$lib/server/requireMenuAccess'
import { json, error } from '@sveltejs/kit'
import { getProductSearchIndexForCms } from '$lib/server/searchEngine/adapters/productSearchIndex'
import { expandQueryForSearch } from '$lib/server/searchEngine/core/synonymExpander'
import { loadSynonymGroups } from '$lib/server/synonymLearning'
import { getCmsRoleForAction } from '$lib/server/getCmsRoleForAction'
import type { RequestHandler } from './$types'

export const GET: RequestHandler = async ({ url, locals }) => {
  const denied = await requireMenuAccessApi(locals, 'rental.reservation')
  if (denied) return denied
  const { session } = await locals.safeGetSession()
  if (!session) throw error(401, '인증 필요')
  if (!(await getCmsRoleForAction(locals))) throw error(403, '접근 권한이 없습니다.')

  const q = (url.searchParams.get('q') ?? '').trim()
  if (!q) return json({ ids: [] })

  const index = await getProductSearchIndexForCms()
  const ids = new Set(index.search(q, { fuzzy: 0.2, prefix: true }).map((r) => r.document.id))
  try {
    // 동의어·영문 발음 변형(소니→Sony 등) 결과는 원 검색어 결과 뒤에 붙인다
    const expansion = expandQueryForSearch(q, await loadSynonymGroups())
    for (const term of [...expansion.whole, ...expansion.tokenVariants]) {
      for (const r of index.search(term, { fuzzy: 0.2, prefix: true })) ids.add(r.document.id)
    }
    for (const term of expansion.bridgeTerms) {
      for (const r of index.search(term, { fuzzy: 0, prefix: term.length >= 4 })) ids.add(r.document.id)
    }
  } catch (e) {
    console.error('[cms/mobile-search-rank] 동의어 확장 오류:', e)
  }

  return json({ ids: [...ids] })
}
