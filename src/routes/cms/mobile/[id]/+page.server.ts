import { error, redirect } from '@sveltejs/kit'
import { env } from '$env/dynamic/private'
import { getSupabaseUrl } from '$lib/env/supabasePublic'
import { createClient } from '@supabase/supabase-js'
import { resolveParentProductFields } from '$lib/server/products/resolveParentProductFields'
import type { PageServerLoad } from './$types'

interface Asset {
  id: string
  asset_code: string | null
  serial_number: string | null
  label_image_url: string | null
  ocr_raw_text: string | null
  status: string
  deleted_at: string | null
}

export const load: PageServerLoad = async ({ params, parent }) => {
  // 화면 데이터만 따로 요청하면 상위 확인(로그인·직원·메뉴 권한)을 건너뛸 수 있다 — 읽기 전에 여기서 다시 실행한다
  const { cmsRole } = await parent()
  if (!cmsRole) throw redirect(303, '/cms/login')
  const admin = createClient(getSupabaseUrl(), env.SUPABASE_SERVICE_ROLE_KEY ?? '')

  const { data: product, error: productError } = await admin
    .from('products')
    .select('id, name, product_code, category, image_urls, is_active, description, parent_product_id')
    .eq('id', params.id)
    .is('deleted_at', null)
    .single()

  if (productError || !product) throw error(404, '상품을 찾을 수 없습니다.')

  // 자식 상품이면 image_urls는 부모 기준으로 조회 (products.md §4-0)
  // 자식은 정책상 이미지를 갖지 않으므로 부모 image_urls를 대신 공급
  type RawProduct = {
    id: string
    name: string
    product_code: string | null
    category: string
    image_urls: string[] | null
    is_active: boolean
    description: string | null
    parent_product_id: string | null
  }
  // 이름·분류·설명·이미지는 부모 값을 따른다(품번 product_code·is_active는 자식 고유값 — 자식 재고 부모 참조 전환)
  const [resolved] = await resolveParentProductFields(admin, [product as RawProduct], [
    'name', 'category', 'description', 'image_urls',
  ])
  const raw = resolved
  const resolvedImageUrls: string[] = resolved.image_urls ?? []
  const resolvedName = resolved.name
  const resolvedCategory = resolved.category
  const resolvedDescription = resolved.description

  const { data: assets } = await admin
    .from('assets')
    .select('id, asset_code, serial_number, label_image_url, ocr_raw_text, status, deleted_at')
    .eq('product_id', params.id)
    .is('deleted_at', null)
    .order('created_at', { ascending: true })

  return {
    product: {
      id: raw.id,
      name: resolvedName,
      product_code: raw.product_code,
      category: resolvedCategory,
      image_urls: resolvedImageUrls,
      is_active: raw.is_active,
      description: resolvedDescription,
    } as {
      id: string
      name: string
      product_code: string | null
      category: string
      image_urls: string[]
      is_active: boolean
      description: string | null
    },
    assets: (assets ?? []) as Asset[],
  }
}
