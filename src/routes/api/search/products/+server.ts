// GET /api/search/products?q=&category=&page=&limit=
// 통합 검색 API — 하이브리드: search_products RPC (FTS + trgm + AI CTR 부스트) + MiniSearch 자연어 폴백
// RLS: products 공개 읽기, search_logs INSERT는 SECURITY DEFINER RPC 내부 처리
//
// 2026-08-06 하이브리드 구조:
//   1차: search_products RPC (CTR 랭킹·search_logs 학습자산 보존) — 항상 우선
//   2차 (폴백): MiniSearch 자연어 검색 — RPC 결과 0건 또는 약한 매칭일 때만 보강
//              keywords/product_caption/content_blocks 텍스트도 검색 대상에 포함
//   dedupe: product id 기준 중복 제거 (RPC 결과 우선 유지)
//
// 세션 조회: event.locals.safeGetSession() 사용 — 쿠키 기반 인증 (anon 클라이언트 .auth.getSession()은
//   항상 null 반환 → 로그인 사용자 CTR 개인화 학습이 죽는 버그 FIX-2 수정, 2026-08-06)
//
// G-3 (2026-08-07): RPC 응답에 search_log_id 포함 — 클라이언트에서 클릭 시 record_search_click RPC 호출에 사용
//
// L-1 (2026-08-09): §J 학습루프 빈틈 수정 — RPC 0건 반환 시 search_log_id 후속 조회
//   search_products RPC는 q.length >= 2 이면 결과가 0건이어도 search_logs에 INSERT한다(migration 203).
//   그러나 RETURN QUERY row-set이 비어 search_log_id 컬럼을 실어 나를 행이 없으므로 TS 레이어는
//   undefined를 받아 null로 응답한다. 이것이 MiniSearch 폴백 발동 조건(0건)과 정확히 겹쳐
//   가장 도움이 될 폴백 결과의 클릭이 §J 학습 데이터(product_search_stats)에 쌓이지 못하는 맹점.
//   수정: service_role로 방금 생성된 로그를 후속 조회해 searchLogId를 채운다.

import { json, error as httpError } from '@sveltejs/kit'
import { loadProductBadgeMap } from '$lib/server/productBadges'
import { loadCardKeywordMap } from '$lib/server/productCardKeywords'
import { createClient } from '@supabase/supabase-js'
import { PUBLIC_SUPABASE_URL } from '$env/static/public'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { ipRateKey, takeRates } from '$lib/server/guard/rateLimit'
import { countableUserId, visitorKey } from '$lib/server/visitorKey'
import { getProductSearchIndex } from '$lib/server/searchEngine/adapters/productSearchIndex'
import { recordSemanticShadow, semanticFallbackCandidates, withTimeout, SHADOW_MAX_WAIT_MS } from '$lib/server/searchEngine/adapters/semanticShadow'
import { loadSynonymGroups } from '$lib/server/synonymLearning'
import { expandQueryForSearch } from '$lib/server/searchEngine/core/synonymExpander'
import { splitCompoundQuery } from '$lib/server/searchEngine/core/compoundQuery'
import { getWishedProductIds } from '$lib/server/getWishedProductIds'
import { getPriceMinForProducts } from '$lib/server/getPriceMinForProducts'
import { getPrice12hForProducts } from '$lib/server/getPrice12hForProducts'
import { getImageUrlsForProducts } from '$lib/server/getImageUrlsForProducts'
import type { RequestHandler } from './$types'

// RPC 결과 "약한 매칭" 기준 — 이 건수 이하면 자연어 폴백 보강 실행
const WEAK_MATCH_THRESHOLD = 3

// L-1: RPC 0건 반환 시 방금 생성된 search_log_id를 후속 조회
// search_logs RLS: anon/authenticated는 본인 행만 SELECT 가능, anonymous(user_id=NULL) 행은 anon 클라이언트로 SELECT 불가
// → service_role 클라이언트로 조회 (productSearchIndex.ts의 admin 클라이언트 패턴 동일)
// 후속 조회 실패(DB 에러·미발견) 시 null 반환 — 검색 자체는 계속 정상 동작
async function fetchRecentSearchLogId(query: string): Promise<string | null> {
  try {
    const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
    // 10초 이내 + 동일 검색어 + 가장 최근 생성 → 방금 INSERT된 로그를 특정
    const tenSecondsAgo = new Date(Date.now() - 10_000).toISOString()
    const { data } = await admin
      .from('search_logs')
      .select('id')
      .eq('query', query)
      .gte('created_at', tenSecondsAgo)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    return (data?.id as string | undefined) ?? null
  } catch {
    // 후속 조회 실패해도 null 반환 — 상위 레이어가 null 폴백 처리
    return null
  }
}

export const GET: RequestHandler = async ({ url, locals, getClientAddress }) => {
  // 검색 기능(search_products)은 서버 전용이다(Migration #930) — 서버 연결로 부르고, 접속지별 횟수를 제한한다.
  // 검색할 때마다 검색 기록이 남고 인기 검색어·검색 학습의 재료가 되므로, 한 접속지가 기록을 무제한으로 쌓지 못하게 한다.
  const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } })
  let rawIp = ''
  try { rawIp = getClientAddress() } catch { /* dev·프리렌더 — 공용 키로 제한 */ }
  // 한도는 사무실·학교처럼 여럿이 함께 쓰는 접속지를 넉넉히 허용한다(분당 120회·시간당 2,000회). 검사 실패 시 통과(fail-open).
  const rateOk = await takeRates(admin, [
    { bucket: 'search_products_ip_min', key: ipRateKey(rawIp), windowSeconds: 60, max: 120 },
    { bucket: 'search_products_ip_hour', key: ipRateKey(rawIp), windowSeconds: 3600, max: 2000 },
  ])
  if (!rateOk) return json({ error: '검색 요청이 너무 많아요. 잠시 후 다시 시도해 주세요.' }, { status: 429 })

  const rawQ     = (url.searchParams.get('q') ?? '').trim()
  // 붙여 쓴 검색어("니콘카메라")는 끝말 기준으로 나눠("니콘 카메라") 검색한다 — RPC의 분류 의도 판정·검색 기록·폴백이 모두 나눈 형태를 쓴다.
  // 나눌 게 없으면 rawQ와 같다. 응답의 query는 사용자가 입력한 원문 그대로 돌려준다. (2026-11-17)
  const q        = splitCompoundQuery(rawQ)
  const category = url.searchParams.get('category') || null
  const page     = Math.max(1, parseInt(url.searchParams.get('page') ?? '1'))
  const limit    = Math.min(50, Math.max(1, parseInt(url.searchParams.get('limit') ?? '20')))

  // security-auth.md 표준 패턴: 쿠키 기반 세션 조회 (로그인 사용자 CTR 개인화용)
  // 비로그인 사용자: session = null → p_user_id = null로 익명 검색 정상 동작
  const { session } = await locals.safeGetSession()

  // ── 동의어 확장 — 결과 수와 상관없이 항상 계산한다(2026-10-27) ─────────────────────
  // 이전에는 1차 결과가 3건 이하일 때만 확장해 "소니"(18건)처럼 결과가 있는 검색어는 영문 표기(Sony) 상품이 통째로 빠졌다.
  // 확장어는 1차 RPC의 p_extra_terms(FTS OR)로 한 번에 넘긴다 — search_logs·페이지·총 건수는 원래 검색어 기준 그대로.
  // synonymGroups가 없거나 비면 확장어 없이 기존 동작과 같다. 동의어 로드가 실패해도 기존 검색은 그대로 진행한다.
  let expandedTerms: string[] = []
  // 단어 단위 치환 변형("소니 카메라" → "Sony 카메라") — MiniSearch 폴백에서도 쓴다.
  let tokenVariantTerms: string[] = []
  // 한글 단어의 영문 발음 후보(니콘→nikon) — 상품 데이터에 영문 상호만 있는 경우를 잇는다. 동의어 조회가 실패해도 이 후보는 쓴다.
  let bridgeTerms: string[] = []
  if (q.length >= 1) {
    let synonymGroups: Awaited<ReturnType<typeof loadSynonymGroups>> = []
    try {
      synonymGroups = await loadSynonymGroups()
    } catch (e) {
      // 동의어 확장 실패 시 확장어 없이 진행 — 서비스 중단 없음(장애를 알아챌 수 있게 로그만 남긴다)
      console.error('[api/search/products] 동의어 확장 오류:', e)
    }
    const expansion = expandQueryForSearch(q, synonymGroups)
    expandedTerms = expansion.whole
    tokenVariantTerms = expansion.tokenVariants
    bridgeTerms = expansion.bridgeTerms
  }
  // 보조어 순서(SQL은 앞 10개만 쓴다): 분리형·변형 → 붙여 쓴 원문 → 영문 발음 후보 → 동의어.
  // 붙여 쓴 원문을 함께 보내야 기존에 '충전케이블' 같은 붙임말 키워드로 맞던 상품이 FTS 점수를 그대로 받는다(sp3 M1·M3, 2026-11-17).
  const extraTerms = [...tokenVariantTerms, ...(rawQ && rawQ !== q ? [rawQ] : []), ...bridgeTerms, ...expandedTerms]

  // ── 1차: search_products RPC (기존 CTR 랭킹 · 학습자산 보존) ──────────────
  const { data: rpcData, error } = await admin.rpc('search_products', {
    p_query:      q.length >= 1 ? q : null,
    p_category:   category,
    p_page:       page,
    p_limit:      limit,
    // 방문자 키: 회원 번호, 비로그인은 접속지 해시 — 서로 다른 방문자 수를 세는 인기 검색어·검색 클릭 학습의 기준
    // 임시(익명 로그인) 계정은 회원으로 세지 않는다 — 접속지 기준(countableUserId)
    p_session_id: visitorKey(countableUserId(session?.user), rawIp),
    p_user_id:    countableUserId(session?.user),
    p_extra_terms: extraTerms,
  })

  if (error) return httpError(500, error.message)

  const rpcResults: Record<string, unknown>[] = rpcData ?? []

  // G-3: RPC 응답에서 search_log_id 추출 (migration 203에서 RETURNS TABLE에 추가됨)
  // 모든 결과 행에 동일한 값이 들어있으므로 첫 번째 행에서만 읽음
  let searchLogId = (rpcResults[0]?.['search_log_id'] as string | null) ?? null

  // L-1: RPC 0건 반환 + 검색어 2자 이상 → RPC가 search_logs에 이미 INSERT했으나(migration 203)
  // RETURN QUERY row-set이 비어 search_log_id를 받지 못한 상황.
  // MiniSearch 폴백이 발동하는 바로 그 조건이므로, 폴백 결과 클릭이 §J 학습에 쌓이려면 필수.
  if (searchLogId === null && rpcResults.length === 0 && q.length >= 2) {
    searchLogId = await fetchRecentSearchLogId(q)
  }

  // q가 비어있거나 RPC 결과가 충분하면 자연어 폴백 없이 바로 반환
  const shouldFallback = q.length >= 1 && rpcResults.length <= WEAK_MATCH_THRESHOLD

  if (!shouldFallback) {
    const wishedIds = await getWishedProductIds(
      locals.supabase,
      session?.user?.id,
      rpcResults.map((r) => String(r['product_id'] ?? r['id'] ?? '')),
    )
    const wishedSet = new Set(wishedIds)
    // 12h 실값(CMS price_rules) — 화면이 24h×0.7로 계산하지 않도록 함께 내려준다
    const price12hMap = await getPrice12hForProducts(
      locals.supabase,
      rpcResults.map((r) => String(r['product_id'] ?? r['id'] ?? '')),
    )
    const saleMap = await getSaleInfoForProducts(
      locals.supabase,
      rpcResults.map((r) => String(r['product_id'] ?? r['id'] ?? '')),
    )
    const badgeMap = await loadProductBadgeMap(locals.supabase, rpcResults.map((r) => String(r['product_id'] ?? r['id'] ?? '')))
    const cardKwMap = await loadCardKeywordMap(locals.supabase, rpcResults.map((r) => String(r['product_id'] ?? r['id'] ?? '')))
    const results = rpcResults.map((r) => {
      const id = String(r['product_id'] ?? r['id'] ?? '')
      return {
        ...r,
        badges: badgeMap[id] ?? [],
        card_keywords: cardKwMap[id] ?? [],
        price_12h: price12hMap[id] ?? null,
        sale_only: saleMap[id]?.sale_only ?? false,
        sale_price: saleMap[id]?.sale_price ?? null,
        price_display_mode: saleMap[id]?.price_display_mode ?? null,
        wished: wishedSet.has(id),
      }
    })
    await observeShadow(q, category, page, searchLogId, results)
    return json({ results, query: rawQ, page, limit, search_log_id: searchLogId })
  }

  // ── 2차: 동의어 확장 RPC 재조회 + 3차 MiniSearch 폴백 (약한 매칭 보강 — §E-2) ──
  // synonymGroups가 없거나 빈 배열이면 확장어 없이 기존 동작과 100% 동일합니다.
  const seenIds = new Set(
    rpcResults.map((r) => String(r['product_id'] ?? r['id'] ?? ''))
  )
  const mergedResults = [...rpcResults]

  // 동의어 확장어는 위 1차 RPC(p_extra_terms)에서 이미 반영됐다 — 확장어로 RPC를 다시 부르지 않는다(검색 기록 중복 방지).

  // ── 3차: MiniSearch 자연어 폴백 (여전히 부족하면) ─────────────────────────
  try {
    const index = await getProductSearchIndex()

    // 단어 치환 변형(두 단어를 모두 포함하는 더 구체적인 검색)을 원문보다 먼저 검색한다 — 원문(OR 매칭)이 limit을
    // 먼저 채워 변형 결과가 밀려나는 것을 막는다. 변형이 없으면(동의어 없음/단어 하나) 기존 순서 [q, ...확장어] 그대로.
    for (const qItem of [...bridgeTerms, ...tokenVariantTerms, q, ...expandedTerms]) {
      if (mergedResults.length >= limit) break
      const results = index.search(qItem, {
        fuzzy: bridgeTerms.includes(qItem) ? 0 : 0.2, // 영문 발음 후보는 정확 일치만(잡음 방지)
        prefix: !(bridgeTerms.includes(qItem) && qItem.length < 4), // 3글자 후보는 접두 일치도 끈다('nai'→'Naia' 방지)
        limit: limit * 2,
      })
      for (const r of results) {
        if (!seenIds.has(r.document.id)) {
          seenIds.add(r.document.id)
          mergedResults.push({
            product_id: r.document.id,
            id: r.document.id,
            name: r.document['name'],
            brand: r.document['brand'],
            category: r.document['category'],
            slug: r.document['slug'],
            _source: 'natural_fallback',
          })
        }
      }
    }
  } catch {
    // 자연어 폴백 실패 시 현재까지 병합된 결과만 반환 (서비스 중단 방지)
  }

  // B-5(기본 꺼짐: 설정 semantic.weight 0): 약한 매칭 폴백에서만 "뜻이 가까운 새 후보"를 최대 3개 뒤에 덧붙인다 — 기존 결과 순서·내용은 불변
  if (page === 1 && !category) {
    const semantic = await withTimeout(semanticFallbackCandidates({ query: q, excludeIds: seenIds }), SHADOW_MAX_WAIT_MS, [])
    for (const c of semantic) {
      if (seenIds.has(c.id)) continue
      seenIds.add(c.id)
      mergedResults.push({ ...c, _source: 'semantic' })
    }
  }

  const finalResults = mergedResults.slice(0, limit)

  // 자연어 폴백(natural_fallback) 결과는 search_products RPC를 거치지 않아 price_min이 없다 —
  // 배치 조회로 채워 넣는다(2026-09-01, 검색결과 가격 0원/누락 버그 수정).
  const missingPriceIds = finalResults
    .filter((r) => r['price_min'] == null)
    .map((r) => String(r['product_id'] ?? r['id'] ?? ''))
  const priceMinMap = await getPriceMinForProducts(locals.supabase, missingPriceIds)

  // 보충 결과(natural_fallback·semantic)는 image_urls 도 없다 — 이미지가 없는 행만 배치 조회로 채운다(2026-11-01, 검색 결과 기본 이미지 버그 수정).
  // RPC 행(image_urls 또는 image_url 보유)은 그대로 둔다.
  const hasImage = (r: Record<string, unknown>): boolean =>
    (Array.isArray(r['image_urls']) && (r['image_urls'] as unknown[]).length > 0) || !!r['image_url']
  const missingImageIds = finalResults.filter((r) => !hasImage(r)).map((r) => String(r['product_id'] ?? r['id'] ?? ''))
  const imageMap = await getImageUrlsForProducts(locals.supabase, missingImageIds)

  const wishedIds = await getWishedProductIds(
    locals.supabase,
    session?.user?.id,
    finalResults.map((r) => String(r['product_id'] ?? r['id'] ?? '')),
  )
  const wishedSet = new Set(wishedIds)
  const price12hMap = await getPrice12hForProducts(
    locals.supabase,
    finalResults.map((r) => String(r['product_id'] ?? r['id'] ?? '')),
  )
  const saleMap = await getSaleInfoForProducts(
    locals.supabase,
    finalResults.map((r) => String(r['product_id'] ?? r['id'] ?? '')),
  )
  const badgeMap = await loadProductBadgeMap(locals.supabase, finalResults.map((r) => String(r['product_id'] ?? r['id'] ?? '')))
  const cardKwMap = await loadCardKeywordMap(locals.supabase, finalResults.map((r) => String(r['product_id'] ?? r['id'] ?? '')))
  const results = finalResults.map((r) => {
    const id = String(r['product_id'] ?? r['id'] ?? '')
    return {
      ...r,
      badges: badgeMap[id] ?? [],
      card_keywords: cardKwMap[id] ?? [],
      price_min: r['price_min'] ?? priceMinMap[id] ?? null,
      ...(hasImage(r) || !imageMap[id] ? {} : { image_urls: imageMap[id] }),
      price_12h: price12hMap[id] ?? null,
      sale_only: saleMap[id]?.sale_only ?? false,
      sale_price: saleMap[id]?.sale_price ?? null,
      price_display_mode: saleMap[id]?.price_display_mode ?? null,
      wished: wishedSet.has(id),
    }
  })

  await observeShadow(q, category, page, searchLogId, results)
  return json({ results, query: rawQ, page, limit, search_log_id: searchLogId })
}

// B-4(2026-10-10): 의미 점수 그림자 관찰 — 응답은 바꾸지 않는다. 설정(semantic.shadow)이 꺼져 있거나 모델이 없으면 즉시 반환하고,
// 어떤 실패도 삼킨다(semanticShadow.ts). 분류 필터·2쪽 이후 요청은 비교 기준이 달라 제외한다.
async function observeShadow(
  q: string,
  category: string | null,
  page: number,
  searchLogId: string | null,
  results: Record<string, unknown>[],
): Promise<void> {
  if (category || page !== 1 || q.length < 2) return
  // 응답을 오래 붙잡지 않는다(설정 조회가 느려도 SHADOW_MAX_WAIT_MS 뒤에는 그대로 응답)
  await withTimeout(
    recordSemanticShadow({
      query: q,
      searchLogId,
      currentIds: results.map((r) => String(r['product_id'] ?? r['id'] ?? '')),
    }),
    SHADOW_MAX_WAIT_MS,
    undefined,
  )
}

/** 판매전용(sale_only) 상품은 대여가격이 없는 게 정상 — 카드가 "Day 0" 대신 판매가를 보이도록 판매 정보를 함께 내려준다(products.md §2-9). */
async function getSaleInfoForProducts(
  supabase: App.Locals['supabase'],
  ids: string[],
): Promise<Record<string, { sale_only: boolean; sale_price: number | null; price_display_mode?: string }>> {
  const out: Record<string, { sale_only: boolean; sale_price: number | null; price_display_mode?: string }> = {}
  const uniq = [...new Set(ids.filter(Boolean))]
  if (uniq.length === 0) return out
  const { data } = await supabase.from('products').select('id, sale_only, sale_price, price_display_mode').in('id', uniq)
  for (const r of (data ?? []) as { id: string; sale_only: boolean | null; sale_price: number | null; price_display_mode?: string | null }[]) {
    if (r.sale_only) out[r.id] = { sale_only: true, sale_price: r.sale_price != null ? Number(r.sale_price) : null }
    else if (r.price_display_mode) out[r.id] = { sale_only: false, sale_price: null, price_display_mode: r.price_display_mode }
  }
  return out
}
