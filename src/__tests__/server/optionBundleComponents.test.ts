import { describe, it, expect, vi, beforeEach } from 'vitest'

const { fromMock, result } = vi.hoisted(() => ({
	fromMock: vi.fn(),
	result: { data: [] as unknown[], error: null as { message: string } | null },
}))

vi.mock('$env/dynamic/private', () => ({ env: { SUPABASE_SERVICE_ROLE_KEY: 'test-key' } }))
vi.mock('$lib/env/supabasePublic', () => ({ getSupabaseUrl: () => 'http://localhost' }))
vi.mock('@supabase/supabase-js', () => ({
	createClient: () => ({
		from: (table: string) => {
			fromMock(table)
			const chain = {
				select: () => chain,
				in: () => chain,
				is: () => chain,
				order: () => Promise.resolve(result),
			}
			return chain
		},
	}),
}))

import { loadOptionBundleComponents } from '$lib/server/products/optionBundleComponents'

const link = (productId: string, id: string, name: string, extra: Record<string, unknown> = {}) => ({
	product_id: productId,
	bundle_product_id: id,
	component: { name, image_urls: [`https://example.com/${id}.webp`], deleted_at: null, ...extra },
})

beforeEach(() => {
	fromMock.mockClear()
	result.data = []
	result.error = null
})

describe('loadOptionBundleComponents', () => {
	it('id가 없으면 조회하지 않는다', async () => {
		expect(await loadOptionBundleComponents([])).toEqual({})
		expect(fromMock).not.toHaveBeenCalled()
	})

	it('한 번 조회해 상품별로 묶고 삭제된 구성품은 뺀다', async () => {
		result.data = [
			link('p1', 'a', '조명'),
			link('p1', 'b', '삭제품', { deleted_at: '2026-01-01' }),
			link('p2', 'c', '그립', { image_urls: [] }),
		]
		expect(await loadOptionBundleComponents(['p1', 'p2', 'p1'])).toEqual({
			p1: [{ bundle_product_id: 'a', name: '조명', image_url: 'https://example.com/a.webp' }],
			p2: [{ bundle_product_id: 'c', name: '그립', image_url: null }],
		})
		expect(fromMock).toHaveBeenCalledTimes(1)
	})

	it('조회 실패는 빈 맵', async () => {
		result.error = { message: 'boom' }
		vi.spyOn(console, 'error').mockImplementation(() => {})
		expect(await loadOptionBundleComponents(['p1'])).toEqual({})
	})
})
