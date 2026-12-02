import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { editBaseRatio, MAX_EDIT_AREA } from '../../lib/utils/mediaEditSize'

const size = (w: number, h: number, maxSide: number) => {
  const k = editBaseRatio(w, h, maxSide)
  return [Math.round(w * k), Math.round(h * k)]
}

describe('이미지 편집 작업 크기', () => {
  it('기본 상한 2400은 이전과 같다', () => {
    expect(size(4000, 3000, 2400)).toEqual([2400, 1800])
    expect(size(1200, 6000, 2400)).toEqual([480, 2400])
    expect(size(800, 600, 2400)).toEqual([800, 600])
  })

  it('본문 편집기 상한(8000)에서는 긴 사진이 줄지 않는다', () => {
    expect(size(1200, 6000, 8000)).toEqual([1200, 6000])
    expect(size(1200, 8000, 8000)).toEqual([1200, 8000])
  })

  it('상한을 올려도 면적 상한을 넘지 않는다', () => {
    const [w, h] = size(6000, 8000, 8000)
    expect(w * h).toBeLessThanOrEqual(MAX_EDIT_AREA * 1.001)
  })

  it('본문 편집기가 이미지 편집에 세로 상한을 넘긴다', () => {
    const editor = readFileSync('src/lib/components/editor/RichContentEditor.svelte', 'utf8')
    expect(editor).toContain('maxEditSide={BODY_IMAGE_MAX.h}')
    const viewer = readFileSync('src/lib/components/common/MediaViewer.svelte', 'utf8')
    expect(viewer).toContain('editBaseRatio(sw, sh, maxEditSide)')
  })
})
