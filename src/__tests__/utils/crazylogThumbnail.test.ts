/**
 * 크레이지로그 목록 대표사진 — ★ 지정(thumbnail_url) 우선, 없으면 본문 첫 사진.
 */
import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { pickCrazylogThumbnail } from '$lib/utils/crazylogThumbnail'
import { buildCrazylogDocs } from '$lib/server/searchEngine/adapters/crazylogSearchDocs'

const blocks = [
	{ type: 'text', html: '<p>본문</p>' },
	{ type: 'image', images: [{ url: 'https://x/first.webp' }, { url: 'https://x/second.webp' }] }
]

describe('pickCrazylogThumbnail', () => {
	it('지정한 대표사진이 본문 첫 사진보다 우선한다', () => {
		expect(pickCrazylogThumbnail('https://x/star.webp', blocks)).toBe('https://x/star.webp')
	})
	it('지정이 없거나 빈 문자열이면 본문 첫 사진', () => {
		expect(pickCrazylogThumbnail(null, blocks)).toBe('https://x/first.webp')
		expect(pickCrazylogThumbnail('', blocks)).toBe('https://x/first.webp')
	})
	it('둘 다 없으면 null', () => {
		expect(pickCrazylogThumbnail(null, [])).toBeNull()
		expect(pickCrazylogThumbnail(undefined, null)).toBeNull()
	})
})

describe('검색 결과 대표사진', () => {
	const doc = (thumbnail_url: string | null, content_blocks: unknown) =>
		buildCrazylogDocs([{ id: '1', title: 't', thumbnail_url, content_blocks }], {})[0]

	it('지정 우선, 없으면 본문 첫 사진, 둘 다 없으면 null', () => {
		expect(doc('https://x/star.webp', blocks).thumbnail_url).toBe('https://x/star.webp')
		expect(doc(null, blocks).thumbnail_url).toBe('https://x/first.webp')
		expect(doc(null, []).thumbnail_url).toBeNull()
	})
})

describe('목록 로더 연결', () => {
	it.each([
		'src/routes/+page.server.ts',
		'src/routes/crazylog/+page.server.ts',
		'src/routes/products/[id]/+page.server.ts',
		'src/routes/hype-pack/+page.server.ts'
	])(
		'%s 는 thumbnail_url 을 조회해 공통 규칙을 쓴다',
		(path) => {
			const src = readFileSync(path, 'utf8')
			expect(src).toMatch(/\.select\('id, title,[^']*content_blocks[^']*thumbnail_url[^']*'\)/)
			expect(src).toContain('pickCrazylogThumbnail(p.thumbnail_url, p.content_blocks)')
		}
	)
})
