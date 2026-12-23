/**
 * 상품목록 상세 패널 — 상품설명 편집기 도구줄이 스크롤을 따라오는 조건 (2026-12-23, Stephen 지시)
 * sticky 도구줄은 가장 가까운 "스크롤 상자"를 기준으로 붙는다. overflow:hidden 은 스크롤되지 않는 스크롤 상자를 만들어
 * 도구줄이 따라오지 않게 하므로, 편집기와 실제 스크롤 영역(.detail-pane) 사이의 상자는 overflow:clip 이어야 한다.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const PANEL = 'src/lib/components/cms/ProductDetailPanel.svelte'
const PAGE = 'src/routes/cms/products/+page.svelte'

function rules(file: string, selector: string): string {
  const css = readFileSync(file, 'utf-8').split('<style>').at(-1)!.replace(/\/\*[\s\S]*?\*\//g, '')
  const escaped = selector.replace('.', '\\.')
  return [...css.matchAll(new RegExp(`(?:^|[\\n}])\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]).join(';')
}

describe('상품목록 상세 패널의 도구줄 고정 조건', () => {
  it.each([
    [PANEL, '.detail-panel'],
    [PANEL, '.content-editor-box'],
    [PAGE, '.rep-section'],
    [PAGE, '.rep-body'],
  ])('%s 의 %s 는 overflow:clip 이다', (file, selector) => {
    const body = rules(file, selector)
    expect(body).toMatch(/overflow:\s*clip/)
    expect(body).not.toMatch(/overflow(-y)?:\s*(hidden|auto|scroll)/)
  })

  it('실제 스크롤 영역은 .detail-pane 이다', () => {
    expect(rules(PAGE, '.detail-pane')).toMatch(/overflow-y:\s*auto/)
  })
})
