// 검색 클릭 이벤트 기록 + 자동완성 유틸
// AI 학습 피드백 루프: 클릭 → product_search_stats CTR 갱신 → 다음 검색 랭킹 반영
// 클라이언트 컴포넌트에서 import 가능 — 클릭 기록은 서버 주소(POST /api/search/click)로 보낸다(Migration #929·#930)

import { supabase } from '$lib/services/supabase'

export interface SearchResult {
  product_id: string
  name: string
  slug: string
  category: string
  brand: string | null
  price_min: number | null
  image_url: string | null
  rank_score: number
  total_count: number
}

export interface TopSearchTerm {
  normalized_term: string
  search_count: number
  avg_result_count: number
}

// 상품 클릭 이벤트 기록 (AI 학습 피드백 루프)
export async function recordSearchClick(searchLogId: string, productId: string): Promise<void> {
  try {
    await fetch('/api/search/click', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      keepalive: true, // 상품 화면으로 넘어가는 순간에도 전송이 끊기지 않게
      body: JSON.stringify({ search_log_id: searchLogId, product_id: productId }),
    })
  } catch (e) {
    // 실패해도 검색 화면 동작에는 영향이 없다 — 알아챌 수 있게 경고만 남긴다
    console.warn('[searchService] 검색 클릭 기록 실패:', e instanceof Error ? e.message : e)
  }
}

// 인기 검색어 Top N (자동완성용 — Materialized View 조회)
export async function getTopSearchTerms(limit = 10): Promise<TopSearchTerm[]> {
  const { data } = await supabase
    .from('mv_top_search_terms')
    .select('normalized_term, search_count, avg_result_count')
    .order('search_count', { ascending: false })
    .limit(limit)
  return (data ?? []) as TopSearchTerm[]
}

// 유사 검색어 (오타 교정용 — trgm 기반)
export async function getSimilarSearchTerms(query: string, limit = 5): Promise<string[]> {
  const { data } = await supabase
    .from('mv_top_search_terms')
    .select('normalized_term')
    .ilike('normalized_term', `%${query.slice(0, 3)}%`)
    .order('search_count', { ascending: false })
    .limit(limit)
  return (data ?? []).map((d: { normalized_term: string }) => d.normalized_term)
}
