import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'

const isHeic = vi.fn()
const heicTo = vi.fn()
vi.mock('heic-to', () => ({ isHeic: (f: File) => isHeic(f), heicTo: (a: unknown) => heicTo(a) }))

import { convertHeicUrlToJpeg, HEIC_JPEG_QUALITY } from '$lib/utils/heicConvert'

describe('convertHeicUrlToJpeg — 뷰어용 HEIC → JPEG 임시 변환', () => {
  beforeEach(() => {
    isHeic.mockReset()
    heicTo.mockReset()
    vi.restoreAllMocks()
  })

  it('HEIC 이면 JPEG 로 변환해 임시 주소를 돌려준다', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Blob(['heic-bytes'], { type: 'image/heic' }))))
    isHeic.mockResolvedValue(true)
    heicTo.mockResolvedValue(new Blob(['jpeg'], { type: 'image/jpeg' }))
    const out = await convertHeicUrlToJpeg('https://example.test/a')
    expect(out).toMatch(/^blob:/)
    expect(heicTo).toHaveBeenCalledWith(expect.objectContaining({ type: 'image/jpeg', quality: HEIC_JPEG_QUALITY }))
  })

  it('HEIC 가 아니면 변환하지 않고 null', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Blob(['x'], { type: 'image/png' }))))
    isHeic.mockResolvedValue(false)
    expect(await convertHeicUrlToJpeg('https://example.test/a')).toBeNull()
    expect(heicTo).not.toHaveBeenCalled()
  })

  it('내려받기·변환이 실패하면 예외 없이 null', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('no', { status: 404 })))
    expect(await convertHeicUrlToJpeg('https://example.test/a')).toBeNull()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Blob(['h'], { type: 'image/heic' }))))
    isHeic.mockResolvedValue(true)
    heicTo.mockRejectedValue(new Error('decode'))
    expect(await convertHeicUrlToJpeg('https://example.test/a')).toBeNull()
  })
})

describe('MediaViewer 배선 — HEIC 변환', () => {
  const viewer = readFileSync('src/lib/components/common/MediaViewer.svelte', 'utf8')
  it('이미지 로드 실패 시 한 번 변환을 시도하고, 변환 결과를 보여 주며, 닫을 때 임시 주소를 해제한다', () => {
    expect(viewer).toContain("import { convertHeicUrlToJpeg } from '$lib/utils/heicConvert'")
    expect(viewer).toContain('void onImageError(current.url)')
    expect(viewer).toContain('src={convertedUrls[current.url] ?? current.url}')
    expect(viewer).toContain('for (const u of Object.values(convertedUrls)) URL.revokeObjectURL(u)')
    // 변환 대기 중 뷰어가 닫히면 늦게 도착한 임시 주소도 해제한다
    expect(viewer).toContain('viewerClosed = true')
    expect(viewer).toContain('if (viewerClosed) { if (converted) URL.revokeObjectURL(converted); return }')
  })
})
