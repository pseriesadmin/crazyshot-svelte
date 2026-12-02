/** 옵션 카드 아코디언에 보여주는 결합 구성품 — 고객에게도 내려가는 값이라 이름·썸네일만 둔다. */
export interface BundleComponentView {
	bundle_product_id: string
	name: string
	image_url: string | null
}
