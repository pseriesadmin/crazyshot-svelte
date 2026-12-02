// CMS에서 방금 검색해 추가한 옵션의 결합 구성품 조회(저장 전이라 서버 로드에 없음).
import { supabase } from '$lib/services/supabase'
import type { BundleComponentView } from '$lib/types/bundleComponent'

interface BundleLinkRpcRow {
	bundle_product_id: string
	bundle_name: string
	image_url: string | null
}

// get_product_bundle_links 는 생성 타입(Database)에 없어 서버 쪽 호출과 같은 방식으로 타입을 맞춘다
type BundleLinkRpc = (
	name: string,
	args: { p_product_id: string },
) => Promise<{ data: unknown; error: { message: string } | null }>

export async function fetchBundleComponents(productId: string): Promise<BundleComponentView[]> {
	try {
		const { data, error } = await (supabase.rpc as unknown as BundleLinkRpc).call(
			supabase,
			'get_product_bundle_links',
			{ p_product_id: productId },
		)
		if (error) {
			console.error('[bundleComponents] 결합 구성 조회 실패:', error.message)
			return []
		}
		return ((data ?? []) as BundleLinkRpcRow[]).map((r) => ({
			bundle_product_id: r.bundle_product_id,
			name: r.bundle_name,
			image_url: r.image_url,
		}))
	} catch (err) {
		console.error('[bundleComponents] 결합 구성 조회 실패:', err)
		return []
	}
}
