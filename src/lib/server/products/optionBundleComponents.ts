// 옵션상품으로 담은 결합상품(패키지)의 구성품 일괄 조회.
// 이름·썸네일 규칙은 get_product_bundle_links(Migration #544)와 같다(삭제 제외, display_order 순).
// product_bundle_links 는 공개 읽기 정책이 없어 service_role 로 읽고, 화면에는 아래 3개 값만 내려보낸다.
import { createClient } from '@supabase/supabase-js'
import { env } from '$env/dynamic/private'
import { getSupabaseUrl } from '$lib/env/supabasePublic'
import type { BundleComponentView } from '$lib/types/bundleComponent'

interface BundleLinkJoinRow {
	product_id: string
	bundle_product_id: string
	component: { name: string; image_urls: unknown; deleted_at: string | null } | null
}

function firstImage(imageUrls: unknown): string | null {
	if (!Array.isArray(imageUrls)) return null
	const first: unknown = imageUrls[0]
	return typeof first === 'string' && first !== '' ? first : null
}

/** 상품 id 목록 → 구성품이 있는 상품만 담은 맵. 조회 1회. 실패하면 빈 맵(화면 표시용). */
export async function loadOptionBundleComponents(
	productIds: string[],
): Promise<Record<string, BundleComponentView[]>> {
	const ids = [...new Set(productIds.filter(Boolean))]
	if (ids.length === 0) return {}

	// 구성품 표시는 보조 정보 — 키 누락·조회 오류가 상품 화면 전체를 막지 않게 한다
	let data: unknown[]
	try {
		const admin = createClient(getSupabaseUrl(), env.SUPABASE_SERVICE_ROLE_KEY ?? '')
		const res = await admin
			.from('product_bundle_links')
			.select(
				'product_id, bundle_product_id, component:products!product_bundle_links_bundle_product_id_fkey(name, image_urls, deleted_at)',
			)
			.in('product_id', ids)
			.is('deleted_at', null)
			.order('display_order', { ascending: true })
		if (res.error) throw new Error(res.error.message)
		data = res.data ?? []
	} catch (err) {
		console.error('[optionBundleComponents] 결합 구성 조회 실패:', err instanceof Error ? err.message : err)
		return {}
	}

	const result: Record<string, BundleComponentView[]> = {}
	for (const row of data as BundleLinkJoinRow[]) {
		if (!row.component || row.component.deleted_at) continue
		;(result[row.product_id] ??= []).push({
			bundle_product_id: row.bundle_product_id,
			name: row.component.name,
			image_url: firstImage(row.component.image_urls),
		})
	}
	return result
}
