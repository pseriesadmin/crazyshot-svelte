import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

// '보기'로 여는 본인·외국인 증명 뷰어가 공통 뷰어(MediaViewer)를 쓰는지, 공통 뷰어가 핀치 확대·축소를 지원하는지 — 소스 배선 점검
describe('증명 문서 보기 — 이미지 확대·축소', () => {
  const rows = readFileSync('src/lib/components/cms/CustomerDocRows.svelte', 'utf8')
  const viewer = readFileSync('src/lib/components/common/MediaViewer.svelte', 'utf8')

  it('CustomerDocRows 는 자체 img 모달 대신 MediaViewer 로 이미지·PDF 를 연다', () => {
    expect(rows).toContain("import MediaViewer from '$lib/components/common/MediaViewer.svelte'")
    expect(rows).toContain("type: signed.isPdf ? 'pdf' : 'image'")
    expect(rows).not.toContain('class="doc-viewer-img"')
    expect(rows).not.toContain('doc-viewer-backdrop')
  })

  it('서명 URL 은 60초 만료라 뷰어 내려받기는 끄고 행의 내려받기 버튼을 쓴다', () => {
    expect(rows).toContain('downloadable={false}')
  })

  it('MediaViewer 이미지는 두 손가락 핀치로 확대·축소하고, 손가락을 떼면 정리한다', () => {
    expect(viewer).toContain('touchPoints')
    expect(viewer).toContain('pinchGeometry')
    expect(viewer).toContain('function onPointerUp(e?: PointerEvent)')
    expect(viewer).toContain('class:dragging={dragging || pinching}')
  })
})
