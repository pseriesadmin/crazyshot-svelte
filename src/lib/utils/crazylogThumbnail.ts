/** 크레이지로그 목록 카드 사진: 글쓴이가 ★ 지정한 대표사진(thumbnail_url) 우선, 없으면 본문 첫 사진. */
export function pickCrazylogThumbnail(thumbnailUrl: string | null | undefined, blocks: unknown): string | null {
	if (thumbnailUrl) return thumbnailUrl
	if (!Array.isArray(blocks)) return null
	for (const block of blocks) {
		const b = block as Record<string, unknown>
		if (b.type === 'image' && Array.isArray(b.images) && b.images.length > 0) {
			const img = b.images[0] as { url?: string }
			if (img.url) return img.url
		}
	}
	return null
}
