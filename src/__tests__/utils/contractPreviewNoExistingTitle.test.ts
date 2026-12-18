import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

// 계약서 보기(현재 편집본) 미리보기에는 "현재 편집된 내용 미리보기" 제목 줄이 없어야 한다 — 바로 인쇄 시 불필요하게 찍힘
describe('계약서 미리보기 — existing 모드 제목 줄 제거', () => {
  const src = readFileSync('src/lib/components/cms/ContractTemplatePreviewModal.svelte', 'utf8')
  it('"현재 편집된 내용 미리보기" 문구가 코드에 남아 있지 않다', () => {
    expect(src).not.toContain("'현재 편집된 내용 미리보기'")
    expect(src).not.toContain('preview-title-existing')
  })
  it('제목 줄은 existing 모드가 아닐 때만 그린다', () => {
    expect(src).toContain("{#if contentMode !== 'existing'}")
    expect(src).toContain('<div class="preview-title">{previewTitle}</div>')
  })
})
