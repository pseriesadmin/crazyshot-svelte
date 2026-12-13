import { describe, it, expect } from 'vitest'
import { splitRows, buildUseBlockHtml, exportSlidesHtml, usageTextWarnings } from '$lib/utils/usageBlock'
import { USAGE_PRESETS, SLIDE_PRESETS } from '$lib/constants/usageBlockData'

describe('splitRows — 한 줄에 1개만 남지 않게(최소 2개)', () => {
  const cases: [number, number[]][] = [[1, [1]], [4, [4]], [5, [3, 2]], [6, [4, 2]], [7, [4, 3]], [8, [4, 4]], [9, [4, 3, 2]], [10, [4, 4, 2]]]
  it.each(cases)('wrap-center n=%i', (n, exp) => {
    expect(splitRows(n, 4, 'wrap-center', 2)).toEqual(exp)
  })
  it('balanced 5개 → 3+2', () => expect(splitRows(5, 4, 'balanced', 2)).toEqual([3, 2]))
  it('single 은 항상 한 줄', () => expect(splitRows(9, 4, 'single', 2)).toEqual([9]))
  it('0개는 빈 배열', () => expect(splitRows(0, 4, 'wrap-left', 2)).toEqual([]))
  it('합계는 항상 n', () => {
    for (let n = 1; n <= 12; n++) for (const l of ['wrap-center', 'balanced', 'single'] as const)
      expect(splitRows(n, 4, l, 2).reduce((a, b) => a + b, 0)).toBe(n)
  })
})

describe('HTML 생성', () => {
  const p = USAGE_PRESETS[0]
  const block = { product_name: p.product_name, title: '이런 상황에 추천해요', label: 'RECOMMENDED USE', layout: 'wrap-center' as const, per_row: 4, min_per_row: 2, items: p.items }
  it('제목과 상품명이 들어가고 사용자 입력은 이스케이프된다', () => {
    const html = buildUseBlockHtml({ ...block, title: '<b>x</b>' })
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;')
    expect(buildUseBlockHtml(block)).toContain('이런 상황에 추천해요')
  })
  it('프리셋 20종·슬라이드 10종', () => {
    expect(USAGE_PRESETS.length).toBe(20)
    expect(SLIDE_PRESETS.length).toBe(10)
  })
  it('슬라이드 A/B/C 내보내기에 스타일과 스크립트가 포함된다', () => {
    for (const t of ['A', 'B', 'C'] as const) {
      const h = exportSlidesHtml(t, SLIDE_PRESETS)
      expect(h).toContain('<style>')
      expect(h).toContain('<script>')
    }
  })
  it('긴 문구 경고', () => {
    expect(usageTextWarnings({ ...block, items: [{ icon: 'camera', label: '아주아주아주긴용도이름입니다', desc: 'x' }] }).length).toBe(1)
  })
})
