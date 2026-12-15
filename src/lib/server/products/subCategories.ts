import { env } from '$env/dynamic/private'
import { createClient } from '@supabase/supabase-js'
import { getSupabaseUrl } from '$lib/env/supabasePublic'
import {
  buildSubCombos,
  type SubCombo,
  type SubGroupRow,
  type SubItemRow,
  type SubTaxonomyRow,
} from '$lib/utils/subCategories'

const PAGE = 1000

/**
 * 분류별 코드 조합 + 상품 수. 코드 체계 표는 RLS 로 고객이 읽을 수 없어 service_role 로 조회한다
 * (getCategoryGroups 와 같은 이유). 화면에는 분류코드·이름만 내려보낸다. 실패하면 빈 값(하위 분류만 숨고 목록은 정상).
 */
export async function loadSubCombos(): Promise<Record<string, SubCombo[]>> {
  try {
    const admin = createClient(getSupabaseUrl(), env.SUPABASE_SERVICE_ROLE_KEY ?? '')

    const groupsRes = await admin
      .from('code_mapping_groups')
      .select('id, default_category')
      .not('default_category', 'is', null)
      .eq('is_active', true)
      .eq('show_in_product_filter', true)
    if (groupsRes.error) throw new Error(groupsRes.error.message)
    const groups = (groupsRes.data ?? []) as SubGroupRow[]
    if (!groups.length) return {}

    const items: SubItemRow[] = []
    for (let from = 0; ; from += PAGE) {
      const res = await admin
        .from('code_mapping_items')
        .select('group_id, combo_row_id, taxonomy_code_id, combo_name, sort_order, created_at')
        .in('group_id', groups.map((g) => g.id))
        .order('id')
        .range(from, from + PAGE - 1)
      if (res.error) throw new Error(res.error.message)
      items.push(...((res.data ?? []) as SubItemRow[]))
      if ((res.data?.length ?? 0) < PAGE) break
    }

    const taxonomyIds = [...new Set(items.map((i) => i.taxonomy_code_id))]
    const taxonomyRes = await admin
      .from('product_category_codes')
      .select('id, code, code_tier, depth')
      .in('id', taxonomyIds)
    if (taxonomyRes.error) throw new Error(taxonomyRes.error.message)

    // 상품 수 — 목록 조회(get_products_sorted)와 같은 조건
    const products: { category: string | null; category_code: string | null }[] = []
    for (let from = 0; ; from += PAGE) {
      const res = await admin
        .from('products')
        .select('category, category_code:code_series->>category_code')
        .is('deleted_at', null)
        .is('parent_product_id', null)
        .eq('option_only', false)
        .eq('is_active', true)
        .order('id')
        .range(from, from + PAGE - 1)
      if (res.error) throw new Error(res.error.message)
      products.push(...((res.data ?? []) as unknown as typeof products))
      if ((res.data?.length ?? 0) < PAGE) break
    }

    return buildSubCombos(groups, items, (taxonomyRes.data ?? []) as SubTaxonomyRow[], products)
  } catch (e) {
    console.error('[products] 하위 분류 조회 실패:', e instanceof Error ? e.message : e)
    return {}
  }
}
