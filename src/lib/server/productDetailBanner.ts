// 상품상세 배너 저장·조회 — 서버 전용(service_role). 권한 확인은 호출하는 쪽(CMS 액션)이 한다.
import { createClient } from '@supabase/supabase-js'
import { env } from '$env/dynamic/private'
import { getSupabaseUrl } from '$lib/env/supabasePublic'
import { DETAIL_BANNER_KEY, normalizeDetailBanner, type DetailBannerSettings } from '$lib/utils/productDetailBanner'

function admin() {
  const key = env.SUPABASE_SERVICE_ROLE_KEY
  return key ? createClient(getSupabaseUrl(), key) : null
}

/** 조회 실패는 null — 저장 쪽이 '빈 목록'으로 오인해 덮어쓰지 않게 구분한다 */
export async function readDetailBanner(): Promise<DetailBannerSettings | null> {
  const client = admin()
  if (!client) return null
  const { data, error } = await client.from('cms_settings').select('value').eq('key', DETAIL_BANNER_KEY).maybeSingle()
  if (error) {
    console.error('[productDetailBanner] 조회 실패:', error.message)
    return null
  }
  return normalizeDetailBanner((data as { value?: unknown } | null)?.value)
}

export async function writeDetailBanner(value: DetailBannerSettings): Promise<boolean> {
  const client = admin()
  if (!client) return false
  const { error } = await client.rpc('cms_set_product_detail_banner', { p_value: value })
  if (error) console.error('[productDetailBanner] 저장 실패:', error.message)
  return !error
}
