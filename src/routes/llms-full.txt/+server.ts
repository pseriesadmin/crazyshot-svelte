// GET /llms-full.txt (2026-12-01) — /llms.txt 본문 + 도움말 질문·답변 전문(분류별).
// FAQ는 /help 와 같은 공개 조회(canned_responses, 미검토 pending_review=false 만)이고, 조회가 실패해도 /llms.txt 본문은 내려준다(fail-soft).
// 공개 조회만 쓰므로 anon 클라이언트를 사용한다(cr_read 정책 = 공개 읽기, 상품 RLS는 부모+활성+미삭제만 노출).

import { supabase } from '$lib/services/supabase'
import { getServiceInfoSettings } from '$lib/services/serviceInfoSettings'
import { LLMS_FAQ_LIMIT, LLMS_PRODUCT_LIMIT, buildLlmsFullTxt, type LlmsFaq, type LlmsProduct } from '$lib/utils/llmsTxt'
import type { RequestHandler } from './$types'

export const GET: RequestHandler = async () => {
  const products: LlmsProduct[] = []
  const faqs: LlmsFaq[] = []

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
      console.error('[llms-full.txt] 상품 조회 실패:', error.message)
    }
  } catch (e) {
    console.error('[llms-full.txt] 상품 조회 오류:', e instanceof Error ? e.message : String(e))
  }

  try {
    const { data, error } = await supabase
      .from('canned_responses')
      .select('title, content, help_category')
      .eq('pending_review', false)
      .order('usage_count', { ascending: false })
      .order('title', { ascending: true })
      .limit(LLMS_FAQ_LIMIT)
    if (!error) {
      for (const row of (data ?? []) as { title: string | null; content: string | null; help_category: string | null }[]) {
        faqs.push({ title: row.title ?? '', content: row.content ?? '', help_category: row.help_category })
      }
    } else {
      console.error('[llms-full.txt] FAQ 조회 실패:', error.message)
    }
  } catch (e) {
    console.error('[llms-full.txt] FAQ 조회 오류:', e instanceof Error ? e.message : String(e))
  }

  const serviceInfo = await getServiceInfoSettings(supabase)

  return new Response(buildLlmsFullTxt({ products, serviceInfo, faqs }), {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600, s-maxage=3600',
    },
  })
}
