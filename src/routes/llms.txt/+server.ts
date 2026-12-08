// GET /llms.txt (2026-12-01) — AI 검색·답변 엔진용 사이트 안내 문서: 서비스 소개 + 주요 페이지 + 노출 중인 부모 상품 목록.
// 상품 조회는 sitemap.xml 과 같은 조건(부모·활성·옵션전용 아님·삭제 안 됨)이고, 조회가 실패해도 고정 안내는 내려준다(fail-soft).
// 공개 조회만 쓰므로 anon 클라이언트를 사용한다(products RLS가 부모+활성+미삭제만 노출, 서비스 정보 RPC도 공개).

import { supabase } from '$lib/services/supabase'
import { getServiceInfoSettings } from '$lib/services/serviceInfoSettings'
import { LLMS_PRODUCT_LIMIT, buildLlmsTxt, type LlmsProduct } from '$lib/utils/llmsTxt'
import type { RequestHandler } from './$types'

export const GET: RequestHandler = async () => {
  const products: LlmsProduct[] = []

  try {
    const { data, error } = await supabase
      .from('products')
      .select('id, name, slug, updated_at')
      .is('parent_product_id', null)
      .eq('is_active', true)
      .eq('option_only', false)
      .is('deleted_at', null)
      .order('updated_at', { ascending: false })
      .limit(LLMS_PRODUCT_LIMIT)
    if (!error) {
      for (const row of (data ?? []) as { id: string; name: string | null; slug: string | null }[]) {
        if (row.name) products.push({ name: row.name, slug: row.slug ?? row.id })
      }
    } else {
      console.error('[llms.txt] 상품 조회 실패:', error.message)
    }
  } catch (e) {
    console.error('[llms.txt] 상품 조회 오류:', e instanceof Error ? e.message : String(e))
  }

  const serviceInfo = await getServiceInfoSettings(supabase)

  return new Response(buildLlmsTxt({ products, serviceInfo }), {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600, s-maxage=3600',
    },
  })
}
