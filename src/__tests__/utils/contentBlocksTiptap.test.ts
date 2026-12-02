// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { Editor } from '@tiptap/core'
import type { ContentBlock } from '$lib/types/content-editor'
import {
  blocksToDoc,
  docToBlocks,
  classifyBlockFidelity,
  normalizeLegacyHtml,
  textFingerprint,
  verifySerialization,
  previewConversion,
  blocksToSource,
  sourceToBlocks,
  restoreUnchangedBlocks,
  looksLikeRcSource,
  filterPastedBlocksForUser,
  isPastedTextConvertible,
  convertHtmlBlockForUser,
  applyUploadedImages,
  convertPastedBlocksForUser,
  convertPastedBlocksForAdmin,
  prepareRawHtmlForAdmin,
  replaceRawHtmlImageTokens,
  applyUploadedImagesToRawNodes,
  PASTE_DATA_IMAGE_MAX,
  normalizeSourceNewlines,
  blocksTextEqual,
  previewLegacyConvert,
  foldDataImages,
  expandDataImages,
  countUnmatchedFoldTokens,
  looksLikeHtmlCode,
  blocksToSourceText,
} from '$lib/utils/contentBlocksTiptap'
import { createRichExtensions } from '$lib/components/editor/extensions'

/**
 * 콘텐츠 에디터 전면 개편 1단계 — 저장 형식(ContentBlock[]) 호환 + 무손실 보장.
 * 핵심: "변환 가능"으로 판정된 블록은 글자가 동일해야 하고, 판정 못 한 블록은 원본 그대로 보존 노드에 담긴다.
 */

// 기존 에디터(contenteditable) 산출물 — 중첩 div/span, NBSP 연속, 빈 줄, <br>
const NIKON_LIKE =
  '<div style="text-align: center;"><span style="font-size: 17px;">니콘 Z5IIC 공개</span></div>' +
  '<div><br></div>' +
  '<div>첫째&nbsp;&nbsp;&nbsp;줄입니다.<br>둘째 줄입니다.</div>' +
  '<div style="text-align: right;"><b>굵은 오른쪽</b> 일반</div>'

// Gemini 출처 칩(Angular 커스텀 요소)
const GEMINI_CHIP =
  '<p><span>본문 앞</span><sources-carousel-inline><source-inline-chip ng-version="19">출처 A</source-inline-chip></sources-carousel-inline> 뒤</p>'

// imweb font 태그 / h4 / sup
const IMWEB_FONT = '<p><font color="#ff0000" face="Gulim">빨간 글씨</font></p>'
const H4_SUP = '<h4>소제목</h4><p>m<sup>2</sup></p>'
const TW_VARS = '<p style="--tw-ring-offset-width: 0px; margin: 0px;">텍스트</p>'

describe('normalizeLegacyHtml — 레거시 정규화', () => {
  it('div(정렬)를 p로 바꿔 text-align을 보존', () => {
    const out = normalizeLegacyHtml('<div style="text-align: center;">가운데</div>')
    expect(out).toContain('<p')
    expect(out).toContain('text-align: center')
    expect(out).not.toContain('<div')
  })
  it('span의 text-align을 상위 블록으로 승격', () => {
    const out = normalizeLegacyHtml('<div><span style="text-align:right;font-size:17px">우</span></div>')
    expect(out).toMatch(/<p style="text-align: right;">/)
    expect(out).toContain('font-size: 17px')
  })
  it('<p><br></p> 는 빈 문단으로', () => {
    expect(normalizeLegacyHtml('<div><br></div>')).toBe('<p></p>')
  })
})

describe('classifyBlockFidelity — 충실도 관문', () => {
  it('단순 구조(div·span·br·text-align·font-size)는 변환 가능', () => {
    expect(classifyBlockFidelity(NIKON_LIKE)).toEqual({ convertible: true })
  })
  it('Gemini 출처 칩(하이픈 커스텀 요소)은 변환 불가 → 보존', () => {
    const r = classifyBlockFidelity(GEMINI_CHIP)
    expect(r.convertible).toBe(false)
    expect(r.reason).toMatch(/^tag:/)
  })
  it('font 태그·h4·sup·CSS 변수 스타일은 변환 불가', () => {
    expect(classifyBlockFidelity(IMWEB_FONT).convertible).toBe(false)
    expect(classifyBlockFidelity(H4_SUP).convertible).toBe(false)
    expect(classifyBlockFidelity(TW_VARS).convertible).toBe(false)
  })
  it('빈 문자열은 변환 가능(문서에 올리지 않음)', () => {
    expect(classifyBlockFidelity('').convertible).toBe(true)
  })
})

describe('blocksToDoc / docToBlocks — 왕복', () => {
  const blocks: ContentBlock[] = [
    { type: 'text', html: NIKON_LIKE },
    { type: 'image', layout: 'collage', images: [{ url: 'https://x/a.webp', alt: 'a', isHead: true }, { url: 'https://x/b.webp', alt: 'b' }] },
    { type: 'youtube', videoId: 'dQw4w9WgXcQ', url: 'https://youtu.be/dQw4w9WgXcQ' },
    { type: 'divider' },
    { type: 'text', html: GEMINI_CHIP },
    { type: 'html', content: '<div class="x">원본 html</div>' },
  ]

  it('미디어 블록은 같은 값으로 되돌아온다', () => {
    const out = docToBlocks(blocksToDoc(blocks))
    expect(out.filter((b) => b.type === 'image')).toEqual([blocks[1]])
    expect(out.filter((b) => b.type === 'youtube')).toEqual([blocks[2]])
    expect(out.filter((b) => b.type === 'divider')).toHaveLength(1)
  })

  it('변환 불가 text/html 블록은 원본 문자열 그대로 되돌아온다(바이트 동일)', () => {
    const out = docToBlocks(blocksToDoc(blocks))
    expect(out).toContainEqual({ type: 'text', html: GEMINI_CHIP })
    expect(out).toContainEqual({ type: 'html', content: '<div class="x">원본 html</div>' })
  })

  it('전체 글자가 보존된다', () => {
    const out = docToBlocks(blocksToDoc(blocks))
    expect(blocksTextEqual(blocks, out)).toBe(true)
  })

  it('정렬·글자크기 서식이 왕복 후에도 남는다', () => {
    const out = docToBlocks(blocksToDoc([{ type: 'text', html: NIKON_LIKE }]))
    const html = (out[0] as { html: string }).html
    expect(html).toContain('text-align: center')
    expect(html).toContain('font-size: 17px')
    expect(html).toContain('text-align: right')
    expect(html).toContain('<strong>굵은 오른쪽</strong>')
  })

  it('빈 줄은 <br>이 채워진 문단으로 유지된다(상세 화면에서 접히지 않음)', () => {
    const out = docToBlocks(blocksToDoc([{ type: 'text', html: NIKON_LIKE }]))
    expect((out[0] as { html: string }).html).toContain('<p><br></p>')
  })

  it('link-entry와 빈 text 블록은 문서에 올리지 않는다', () => {
    const doc = blocksToDoc([{ type: 'link-entry', url: '', text: '' }, { type: 'text', html: '' }])
    expect(doc.content).toEqual([{ type: 'paragraph' }])
    expect(docToBlocks(doc)).toEqual([{ type: 'text', html: '' }])
  })
})

describe('글자 보존 속성 — 판정이 곧 보장', () => {
  const FIXTURES = [NIKON_LIKE, GEMINI_CHIP, IMWEB_FONT, H4_SUP, TW_VARS,
    '<p>일반 문단</p>', '<p>a&nbsp;&nbsp;b</p><p><br></p><p>c</p>', '<ul><li>하나</li><li>둘</li></ul>',
    '<blockquote>인용</blockquote>', '<h2>제목</h2><p>본문 <a href="https://x.com" target="_blank" rel="noopener">링크</a></p>',
    '텍스트만<br>두 줄', '<table><tbody><tr><td>가</td><td>나</td></tr></tbody></table>']

  for (const html of FIXTURES) {
    it(`변환 가능이면 글자 동일, 아니면 보존 노드: ${html.slice(0, 40)}`, () => {
      const r = classifyBlockFidelity(html)
      const doc = blocksToDoc([{ type: 'text', html }])
      const out = docToBlocks(doc)
      if (r.convertible) {
        expect(blocksTextEqual([{ type: 'text', html }], out)).toBe(true)
      } else {
        expect(doc.content?.[0]?.type).toBe('legacyHtml')
        expect(out).toEqual([{ type: 'text', html }])
      }
    })
  }
})

describe('previewConversion / verifySerialization', () => {
  it('강제 변환 미리보기는 글자 일치 여부를 알려준다', () => {
    expect(previewConversion('<p>가나다</p>').textMatches).toBe(true)
    expect(previewConversion('<p>본문<style>.a{color:red}</style></p>').textMatches).toBe(false)
  })
  it('글자가 같아도 사라지는 이미지·동영상 개수를 알려준다', () => {
    const r = previewConversion('<div><h1>제목</h1><img src="data:image/png;base64,AAAA"><img src="https://x.test/a.png"><svg></svg></div>')
    expect(r.textMatches).toBe(true)
    expect(r.lostMedia).toBe(3)
    expect(previewConversion('<p>가나다</p>').lostMedia).toBe(0)
  })
  it('저장 직전 점검은 정상 문서에서 통과한다', () => {
    const doc = blocksToDoc([{ type: 'text', html: NIKON_LIKE }, { type: 'text', html: GEMINI_CHIP }])
    expect(verifySerialization(doc).ok).toBe(true)
  })
  it('textFingerprint는 NBSP·연속 공백을 정규화한다', () => {
    expect(textFingerprint('<p>a&nbsp;&nbsp; b</p>')).toBe('a b')
  })
})

describe('에디터 핵심 회귀 — 선택 후 서식 적용 시 선택이 유지된다', () => {
  function makeEditor(html: string) {
    const el = document.createElement('div')
    document.body.appendChild(el)
    return new Editor({ element: el, extensions: createRichExtensions(), content: html })
  }
  it('선택 → 굵게 → 크기 → 색 → 정렬을 연속 적용해도 선택 범위가 그대로다', () => {
    const editor = makeEditor('<p>안녕하세요 반갑습니다</p>')
    editor.commands.setTextSelection({ from: 1, to: 6 })
    editor.chain().focus().toggleBold().run()
    expect(editor.state.selection.from).toBe(1)
    expect(editor.state.selection.to).toBe(6)
    editor.chain().focus().setFontSize('24px').run()
    editor.chain().focus().setColor('#ff0000').run()
    editor.chain().focus().setTextAlign('center').run()
    expect(editor.state.selection.from).toBe(1)
    expect(editor.state.selection.to).toBe(6)
    const html = editor.getHTML()
    expect(html).toContain('font-size: 24px')
    expect(html).toContain('<strong>')
    expect(html).toContain('text-align: center')
    editor.destroy()
  })
  it('본문/제목2/제목3 전환이 동작한다', () => {
    const editor = makeEditor('<p>제목 후보</p>')
    editor.commands.setTextSelection({ from: 1, to: 3 })
    editor.chain().focus().toggleHeading({ level: 2 }).run()
    expect(editor.getHTML()).toContain('<h2')
    editor.chain().focus().setParagraph().run()
    expect(editor.getHTML()).toContain('<p')
    editor.chain().focus().toggleHeading({ level: 3 }).run()
    expect(editor.getHTML()).toContain('<h3')
    editor.destroy()
  })
  it('들여쓰기·내어쓰기가 padding-left로 기록된다', () => {
    const editor = makeEditor('<p>들여쓰기</p>')
    editor.commands.indentBlock()
    expect(editor.getHTML()).toContain('padding-left: 2em')
    editor.commands.outdentBlock()
    expect(editor.getHTML()).not.toContain('padding-left')
    editor.destroy()
  })
})

describe('표 — 셀 선택·병합·분할·머리글', () => {
  async function tableEditor() {
    const { CellSelection } = await import('@tiptap/pm/tables')
    const el = document.createElement('div')
    document.body.appendChild(el)
    const editor = new Editor({ element: el, extensions: createRichExtensions(), content: '<p>x</p>' })
    editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
    return { editor, CellSelection }
  }
  function cellPositions(editor: Editor): number[] {
    const out: number[] = []
    editor.state.doc.descendants((n, pos) => {
      if (n.type.name === 'tableCell' || n.type.name === 'tableHeader') out.push(pos)
    })
    return out
  }

  it('여러 셀을 셀 선택으로 잡아 병합하고, 분할하면 원래대로 돌아온다', async () => {
    const { editor, CellSelection } = await tableEditor()
    const cells = cellPositions(editor)
    editor.view.dispatch(editor.state.tr.setSelection(CellSelection.create(editor.state.doc, cells[3], cells[4])))
    expect(editor.state.selection instanceof CellSelection).toBe(true)
    expect(editor.can().mergeCells()).toBe(true)
    editor.chain().mergeCells().run()
    expect(editor.getHTML()).toContain('colspan="2"')
    expect(editor.can().splitCell()).toBe(true)
    editor.chain().splitCell().run()
    expect(editor.getHTML()).not.toContain('colspan="2"')
    editor.destroy()
  })

  it('행·열 추가/삭제와 머리글 행 전환이 동작한다', async () => {
    const { editor } = await tableEditor()
    const count = (tag: string) => (editor.getHTML().match(new RegExp(`<${tag}[ >]`, 'g')) ?? []).length
    expect(count('tr')).toBe(3)
    editor.chain().addRowBefore().addRowAfter().run()
    expect(count('tr')).toBe(5)
    editor.chain().deleteRow().run()
    expect(count('tr')).toBe(4)
    const cols = count('th') + count('td')
    editor.chain().addColumnBefore().run()
    expect(count('th') + count('td')).toBeGreaterThan(cols)
    const headersBefore = count('th')
    editor.chain().toggleHeaderRow().run()
    expect(count('th')).not.toBe(headersBefore)
    editor.destroy()
  })

  it('셀 배경색: 선택한 셀에만 적용·해제되고 저장 형식 왕복·충실도 판정을 통과한다', async () => {
    const { editor, CellSelection } = await tableEditor()
    const cells = cellPositions(editor)
    editor.view.dispatch(editor.state.tr.setSelection(CellSelection.create(editor.state.doc, cells[3], cells[4])))
    editor.chain().setCellAttribute('backgroundColor', '#fde68a').run()
    const html = editor.getHTML()
    expect((html.match(/background-color: rgb\(253, 230, 138\)/g) ?? []).length).toBe(2)
    const saved = docToBlocks(editor.getJSON()).find((b) => b.type === 'text' && b.html.includes('<table')) as { html: string }
    expect(saved.html).toContain('rgb(253, 230, 138)')
    expect(classifyBlockFidelity(saved.html).convertible).toBe(true) // 표 최소 너비 style·colgroup 포함해도 재로드 시 원본 보존으로 떨어지지 않는다
    const out = docToBlocks(blocksToDoc([{ type: 'text', html: saved.html }]))
    expect((out[0] as { html: string }).html).toContain('rgb(253, 230, 138)')
    editor.chain().setCellAttribute('backgroundColor', null).run()
    expect(editor.getHTML()).not.toContain('background-color')
    editor.destroy()
  })

  it('셀 배경색: 허용 형식이 아닌 값(url·expression 등)은 읽지 않는다', () => {
    const html = '<table><tbody><tr><td style="background-color: url(x)"><p>a</p></td></tr></tbody></table>'
    expect(classifyBlockFidelity(html).convertible).toBe(false) // 새 서식으로 읽히지 않고 원본 보존으로 남는다
  })

  it('병합된 표가 저장 형식 왕복에서 colspan 그대로 유지된다', async () => {
    const html = '<table><tbody><tr><td colspan="2" rowspan="1"><p>합침</p></td><td colspan="1" rowspan="1"><p>c</p></td></tr></tbody></table>'
    expect(classifyBlockFidelity(html).convertible).toBe(true)
    const out = docToBlocks(blocksToDoc([{ type: 'text', html }]))
    expect((out[0] as { html: string }).html).toContain('colspan="2"')
  })
})

describe('원본 보존 → 새 서식 변환 — 목록·표·제목 안 사진', () => {
  it('목록·표·제목 안에 사진만 있는 항목이 있어도 빈 글자 조각이 남지 않아 편집기에 삽입된다', () => {
    const html = '<h2><img src="https://x.test/a.jpg"></h2><ul><li><img src="https://x.test/b.jpg"></li><li>글</li></ul><table><tbody><tr><td><img src="https://x.test/c.jpg"></td><td>d</td></tr></tbody></table><p>끝</p>'
    const r = previewLegacyConvert(html)
    const hasEmpty = (n: { type?: string; text?: string; content?: unknown[] }): boolean =>
      (n.type === 'text' && !n.text) || (Array.isArray(n.content) && n.content.some((c) => hasEmpty(c as never)))
    expect(r.content.some((n) => hasEmpty(n as never))).toBe(false)
    const el = document.createElement('div')
    document.body.appendChild(el)
    const editor = new Editor({ element: el, extensions: createRichExtensions(), content: '<p>x</p>' })
    expect(() => editor.chain().insertContentAt({ from: 0, to: editor.state.doc.content.size }, r.content).run()).not.toThrow()
    expect(editor.getHTML()).toContain('끝')
    editor.destroy()
  })
})

describe('표 칸·목록 안 사진·동영상', () => {
  const find = (n: { type?: string; content?: unknown[] }, type: string): boolean =>
    n.type === type || (Array.isArray(n.content) && n.content.some((c) => find(c as never, type)))

  it('편집기가 표 칸 안에 넣은 사진 묶음은 저장 후 다시 열어도 새 서식으로 읽힌다(원본 보존으로 떨어지지 않는다)', () => {
    const el = document.createElement('div')
    document.body.appendChild(el)
    const editor = new Editor({ element: el, extensions: createRichExtensions(), content: '<p>x</p>' })
    editor.chain().insertTable({ rows: 2, cols: 2, withHeaderRow: true }).run()
    let pos = -1
    editor.state.doc.descendants((n, p) => {
      if (pos < 0 && n.type.name === 'tableHeader') pos = p
    })
    editor.commands.insertContentAt(pos + 2, { type: 'imageGroup', attrs: { layout: 'individual', images: [{ url: 'https://x.test/a.webp', alt: 'a' }], width: 40, align: 'center' } })
    editor.commands.insertContentAt(editor.state.doc.content.size, '<p>끝</p>')
    const saved = docToBlocks(editor.getJSON()).find((b) => b.type === 'text' && b.html.includes('<table')) as { html: string }
    expect(saved.html).toContain('data-rc-image-group')
    expect(classifyBlockFidelity(saved.html).convertible).toBe(true)
    const doc = blocksToDoc([{ type: 'text', html: saved.html }])
    expect(find(doc as never, 'legacyHtml')).toBe(false)
    expect(find(doc as never, 'imageGroup')).toBe(true)
    // 한 번 더 저장해도 사진 주소·폭이 그대로
    const again = docToBlocks(doc).find((b) => b.type === 'text' && b.html.includes('<table')) as { html: string }
    expect(again.html).toContain('https://x.test/a.webp')
    expect(again.html).toContain('data-width="40"')
    editor.destroy()
  })

  it('외부 HTML을 변환할 때 표 칸·목록 항목·제목 안의 사진은 버리지 않고 그 자리에 사진 묶음으로 옮긴다', () => {
    const html = '<h2>제목<img src="https://x.test/h.jpg"></h2><ul><li><img src="https://x.test/l.jpg">글</li></ul><table><tbody><tr><td><img src="https://x.test/c.jpg"></td><td>d</td></tr></tbody></table><p>끝</p>'
    const r = previewLegacyConvert(html)
    expect(r.lostMedia).toBe(0)
    const json = JSON.stringify(r.content)
    for (const u of ['h.jpg', 'l.jpg', 'c.jpg']) expect(json).toContain(u)
    const table = r.content.find((n) => n.type === 'table')!
    expect(find(table as never, 'imageGroup')).toBe(true)
    const list = r.content.find((n) => n.type === 'bulletList')!
    const item = (list.content ?? [])[0]
    expect(item.content?.[0].type).toBe('paragraph') // 목록 항목의 첫 줄은 문단
    const el = document.createElement('div')
    document.body.appendChild(el)
    const editor = new Editor({ element: el, extensions: createRichExtensions(), content: '<p>x</p>' })
    expect(() => editor.chain().insertContentAt({ from: 0, to: editor.state.doc.content.size }, r.content).run()).not.toThrow()
    expect(editor.getHTML()).toContain('c.jpg')
    editor.destroy()
  })

  it('칸 안 동영상(유튜브)도 같은 방식으로 옮겨진다', () => {
    const html = '<table><tbody><tr><td><iframe src="https://www.youtube.com/embed/abcdefghijk"></iframe></td></tr></tbody></table>'
    const r = previewLegacyConvert(html)
    expect(r.lostMedia).toBe(0)
    expect(find(r.content[0] as never, 'youtubeEmbed')).toBe(true)
    const saved = docToBlocks({ type: 'doc', content: r.content }).find((b) => b.type === 'text') as { html: string }
    expect(classifyBlockFidelity(saved.html).convertible).toBe(true)
  })
})

describe('표 폭·정렬', () => {
  const tbl = (style: string) => `<table${style ? ` style="${style}"` : ''}><tbody><tr><td colspan="1" rowspan="1"><p>가</p></td></tr></tbody></table>`
  const tableAttrs = (doc: { content?: { type?: string; attrs?: Record<string, unknown> }[] }) => doc.content?.find((n) => n.type === 'table')?.attrs
  it('저장 형식(표 style)의 폭·정렬을 읽고 다시 같은 형식으로 쓴다', () => {
    const doc = blocksToDoc([{ type: 'text', html: tbl('width: 60%; margin-left: auto; margin-right: auto') }])
    expect(tableAttrs(doc as never)).toMatchObject({ width: 60, align: 'center' })
    const out = docToBlocks(doc)[0] as { html: string }
    expect(out.html).toMatch(/width: 60%/)
    expect(out.html).toContain('margin-left: auto')
    expect(classifyBlockFidelity(out.html).convertible).toBe(true)
    const right = blocksToDoc([{ type: 'text', html: tbl('width: 40%; margin-left: auto; margin-right: 0') }])
    expect(tableAttrs(right as never)).toMatchObject({ width: 40, align: 'right' })
  })
  it('기본 표(폭·정렬 없음)는 기존 저장 형식 그대로이고, 범위 밖 폭은 허용 범위로 한정된다', () => {
    const plain = blocksToDoc([{ type: 'text', html: tbl('') }])
    expect(tableAttrs(plain as never)).toMatchObject({ width: 100, align: 'left' })
    expect((docToBlocks(plain)[0] as { html: string }).html).not.toMatch(/width: \d+%/)
    const small = blocksToDoc([{ type: 'text', html: tbl('width: 5%') }])
    expect(tableAttrs(small as never)?.width).toBe(20)
  })
})

describe('동영상 폭·정렬', () => {
  it('폭·정렬이 저장 형식 왕복에서 유지되고, 기본값(100%·가운데)이면 쓰지 않는다', () => {
    const sized = docToBlocks(blocksToDoc([{ type: 'youtube', videoId: 'abcdefghijk', url: 'u', width: 60, align: 'right' }]))
    expect(sized[0]).toEqual({ type: 'youtube', videoId: 'abcdefghijk', url: 'u', width: 60, align: 'right' })
    const plain = docToBlocks(blocksToDoc([{ type: 'youtube', videoId: 'abcdefghijk', url: 'u' }]))
    expect(plain[0]).toEqual({ type: 'youtube', videoId: 'abcdefghijk', url: 'u' })
  })
  it('범위 밖 값은 허용 범위로 한정된다', () => {
    const out = docToBlocks(blocksToDoc([{ type: 'youtube', videoId: 'abcdefghijk', url: 'u', width: 5, align: 'x' as never }]))
    expect(out[0]).toEqual({ type: 'youtube', videoId: 'abcdefghijk', url: 'u', width: 20 })
  })
  it('코드 표식(rc:youtube)에 폭·정렬이 실려 무손실 왕복한다', () => {
    const blocks: ContentBlock[] = [{ type: 'youtube', videoId: 'abcdefghijk', url: 'u', width: 40, align: 'left' }]
    const back = sourceToBlocks(blocksToSource(blocks) ?? '')
    expect(back.ok).toBe(true)
    if (back.ok) expect(back.blocks).toEqual(blocks)
  })
})

describe('이미지 묶음 폭·정렬', () => {
  const imgs = [{ url: 'https://x/a.webp', alt: 'a' }]
  it('폭·정렬이 저장 형식 왕복에서 유지되고, 기본값이면 필드를 쓰지 않는다', () => {
    const custom = docToBlocks(blocksToDoc([{ type: 'image', layout: 'individual', images: imgs, width: 50, align: 'right' }]))
    expect(custom[0]).toMatchObject({ type: 'image', width: 50, align: 'right' })
    const plain = docToBlocks(blocksToDoc([{ type: 'image', layout: 'individual', images: imgs }]))
    expect(plain[0]).toEqual({ type: 'image', layout: 'individual', images: imgs }) // 기존 형식과 동일(필드 없음)
  })
  it('비정상 값(범위 밖·문자열·잘못된 정렬)은 허용 범위로 정규화된다', () => {
    const out = docToBlocks(blocksToDoc([{ type: 'image', layout: 'individual', images: imgs, width: 9999, align: 'diagonal' as never }]))
    expect(out[0]).toEqual({ type: 'image', layout: 'individual', images: imgs }) // 9999→100, diagonal→center → 기본값이라 생략
    const small = docToBlocks(blocksToDoc([{ type: 'image', layout: 'individual', images: imgs, width: 3 }]))
    expect((small[0] as { width: number }).width).toBe(20)
  })
  it('편집 화면 DOM에 폭·정렬 스타일이 반영된다', async () => {
    const { ImageGroup } = await import('$lib/components/editor/nodes/ImageGroup')
    expect(ImageGroup).toBeTruthy()
    const el = document.createElement('div')
    document.body.appendChild(el)
    const editor = new Editor({
      element: el,
      extensions: createRichExtensions(),
      content: { type: 'doc', content: [{ type: 'imageGroup', attrs: { layout: 'individual', images: imgs, width: 50, align: 'right' } }, { type: 'paragraph' }] },
    })
    const group = el.querySelector<HTMLElement>('.rc-images')!
    expect(group.style.width).toBe('50%')
    expect(group.style.alignSelf).toBe('flex-end')
    expect(group.getAttribute('layout')).toBeNull() // 불필요한 잡속성이 붙지 않음
    editor.destroy()
  })
})

describe('원본 그대로 불러온 본문의 위험 링크', () => {
  it('변환 가능 블록의 javascript: 링크는 문서로 불러올 때 제거된다(링크 마크로 남지 않음)', () => {
    const out = docToBlocks(blocksToDoc([{ type: 'text', html: '<p><a href="javascript:alert(1)">클릭</a> 글</p>' }]))
    const html = (out[0] as { html: string }).html
    expect(html).not.toMatch(/javascript:/i)
    expect(html).toContain('클릭')
  })
})

describe('HTML 코드 모드 — 블록 ↔ 코드 무손실 왕복', () => {
  const sample: ContentBlock[] = [
    { type: 'text', html: '<p style="text-align:center">가나다</p>\n<h2>제목</h2>' },
    { type: 'html', content: '<link href="https://f.test/a.css" rel="stylesheet">\n<div style="display:grid"><img src="data:image/png;base64,AAAA=="></div>\n' },
    { type: 'image', layout: 'collage', images: [{ url: 'https://x/a.png', alt: '가 -->' , isHead: true }, { url: 'https://x/b.png', alt: '' }], width: 60, align: 'left' },
    { type: 'youtube', videoId: 'dQw4w9WgXcQ', url: 'https://youtu.be/dQw4w9WgXcQ' },
    { type: 'divider' },
    { type: 'text', html: '' },
  ]
  it('모든 블록 종류가 한 글자도 바뀌지 않고 왕복한다', () => {
    const src = blocksToSource(sample)
    expect(src).not.toBeNull()
    const back = sourceToBlocks(src as string)
    expect(back.ok && JSON.stringify(back.blocks)).toBe(JSON.stringify(sample))
  })
  it('600KB 원본 HTML 블록도 왕복한다', () => {
    const big: ContentBlock[] = [{ type: 'html', content: `<img src="data:image/png;base64,${'A'.repeat(600000)}">` }]
    const src = blocksToSource(big)
    expect(src).not.toBeNull()
    const back = sourceToBlocks(src as string)
    expect(back.ok && (back.blocks[0] as { content: string }).content).toBe((big[0] as { content: string }).content)
  })
  it('표식 문자열이 본문에 섞여 왕복이 깨질 블록은 코드 모드 진입을 거부한다(null)', () => {
    expect(blocksToSource([{ type: 'text', html: '<p>a</p><!--rc:html-->\n<p>b</p>' }])).toBeNull()
  })
  it('표식 없는 외부 HTML을 앞에 붙이면 원본 보존 블록으로 담긴다', () => {
    const r = sourceToBlocks('<div style="display:flex">외부</div>\n<!--rc:text-->\n<p>가</p>\n')
    expect(r.ok && JSON.stringify(r.blocks)).toBe(JSON.stringify([{ type: 'html', content: '<div style="display:flex">외부</div>' }, { type: 'text', html: '<p>가</p>' }]))
  })
  it('깨진 표식 값은 오류로 알려준다', () => {
    expect(sourceToBlocks('<!--rc:image {"layout":"x"}-->\n').ok).toBe(false)
    expect(sourceToBlocks('<!--rc:image {oops}-->\n').ok).toBe(false)
  })
  it('줄바꿈(CRLF)이 든 기존 블록은 코드 화면(LF)을 거쳐도, 고치지 않은 블록은 원본 바이트 그대로 돌아온다', () => {
    const orig: ContentBlock[] = [{ type: 'text', html: '<p>가</p>\r\n<p>나</p>' }, { type: 'html', content: '<div>\r\nx</div>' }]
    const src = blocksToSource(orig)
    expect(src).not.toBeNull()
    const edited = normalizeSourceNewlines(src as string) + '<!--rc:divider-->\n'
    const r = sourceToBlocks(edited)
    expect(r.ok).toBe(true)
    if (r.ok) {
      const out = restoreUnchangedBlocks(r.blocks, orig)
      expect(out[0]).toEqual(orig[0])
      expect(out[1]).toEqual(orig[1])
      expect(out[2]).toEqual({ type: 'divider' })
    }
  })
})

describe('코드 붙여넣기 — 일반 사용자 편집기', () => {
  it('표식 코드로 시작하는 글자만 코드로 판별한다', () => {
    expect(looksLikeRcSource('<!--rc:text-->\n<p>a</p>\n')).toBe(true)
    expect(looksLikeRcSource('  \n<!--rc:image {"layout":"individual","images":[]}-->')).toBe(true)
    expect(looksLikeRcSource('<p>그냥 HTML</p>')).toBe(false)
    expect(looksLikeRcSource('안녕 <!--rc:text-->')).toBe(false)
  })
  it('서식 문단·사진·유튜브·구분선만 남기고 원본 HTML·위험 주소·표현 불가 문단은 건너뛴다', () => {
    const r = filterPastedBlocksForUser([
      { type: 'text', html: '<p>정상</p>' },
      { type: 'html', content: '<div style="display:grid">x</div>' },
      { type: 'text', html: '<p><img src="https://x/a.png">그림</p>' },
      { type: 'image', layout: 'individual', images: [{ url: 'https://x/a.png', alt: '' }, { url: 'javascript:alert(1)', alt: '' }] },
      { type: 'image', layout: 'individual', images: [{ url: 'data:image/png;base64,AAAA', alt: '' }] },
      { type: 'youtube', videoId: 'dQw4w9WgXcQ', url: '' },
      { type: 'youtube', videoId: '"><x>', url: '' },
      { type: 'divider' },
    ])
    expect(r.blocks.map((b) => b.type)).toEqual(['text', 'image', 'youtube', 'divider'])
    expect((r.blocks[1] as { images: unknown[] }).images).toHaveLength(1)
    expect(r.skipped).toBe(5) // 원본 HTML 1 + 표현 불가 문단 1 + 위험 주소 사진 1 + data 사진 묶음 1 + 잘못된 유튜브 1
  })
  it('문단 끝 공백이 있는 실제 상품설명 글자 블록은 불러오기 판정은 엄격해도 붙여넣기에서는 넣을 수 있다', () => {
    const real = '<p style="text-align: center;"><span style="font-size: 20px;"><strong>두께 7.4mm, 무게 29g의 초슬림 디자인으로 </strong></span></p><p style="text-align: center;"><span style="font-size: 20px;"><strong>언제 어디서나 선명하게!</strong></span></p><p style="text-align: center;"><br></p><p style="text-align: center;">7.4mm 초슬림·29g 초경량 바디에 </p>'
    expect(classifyBlockFidelity(real).convertible).toBe(false) // 저장본 불러오기: 엄격(원본 보존 블록으로 둔다) — 이 동작은 바꾸지 않는다
    expect(isPastedTextConvertible(real)).toBe(true)
    const r = filterPastedBlocksForUser([{ type: 'text', html: real }, { type: 'html', content: '<div style="display:grid">x</div>' }])
    expect(r.blocks.map((b) => b.type)).toEqual(['text'])
    expect(r.skipped).toBe(1)
  })
  it('붙여넣기에서도 글자가 실제로 바뀌거나 표현 불가 요소가 있으면 건너뛴다', () => {
    expect(isPastedTextConvertible('<p>가</p><script>alert(1)</script>')).toBe(false)
    expect(isPastedTextConvertible('<p>가<img src="https://x/a.png"></p>')).toBe(false)
  })
  describe('원본 HTML 블록 → 글자·서식·사진 변환', () => {
    const summary = (c: { content: { type?: string; attrs?: Record<string, unknown>; content?: { text?: string }[] }[] }) =>
      c.content.map((n) => (n.type === 'imageGroup' ? `img×${(n.attrs?.images as unknown[]).length}` : `${n.type}:${(n.content ?? []).map((t) => t.text ?? '').join('')}`))

    it('글자 서식은 편집기 서식으로 옮기고 사진은 문서 순서대로 사진 묶음이 되며 스크립트·링크 태그·배치는 빠진다', () => {
      const c = convertHtmlBlockForUser(
        '<link href="x" rel="stylesheet"><div style="display:grid"><h1>제목</h1><p style="text-align:center"><span style="color:#f00;font-size:20px"><strong>빨강</strong></span> 글</p><div><img src="https://x/a.png" alt="A"><img src="https://x/b.png"></div><p>사이</p><img src="data:image/png;base64,AAAA" alt="D"><script>alert(1)</script></div>',
      )
      expect(summary(c)).toEqual(['heading:제목', 'paragraph:빨강 글', 'img×2', 'paragraph:사이', 'img×1'])
      expect(JSON.stringify(c.content)).toContain('"color":"#f00"') // 글자색 유지
      expect(JSON.stringify(c.content)).toContain('"textAlign":"center"') // 정렬 유지
      expect(JSON.stringify(c.content)).not.toContain('alert')
      expect(c.dataImages).toEqual([{ token: 'rc-pending:2', mime: 'image/png', base64: 'AAAA', alt: 'D' }])
      expect(c.skipped).toBe(0)
    })
    it('문단 중간의 사진은 앞 글·사진·뒤 글로 나뉘고, 위험 주소·허용 밖 형식 사진과 iframe·SVG 는 건너뛴다', () => {
      const c = convertHtmlBlockForUser('<p>앞 <img src="https://x/c.png"> 뒤</p><img src="javascript:alert(1)"><img src="data:image/gif;base64,AAAA"><iframe src="https://e"></iframe><svg></svg>')
      expect(summary(c)).toEqual(['paragraph:앞 ', 'img×1', 'paragraph: 뒤'])
      expect(c.skipped).toBe(4)
    })
    it('목록·표 안의 사진도 그 자리(항목·칸 안)에 사진 묶음으로 옮기고 글자도 그대로 둔다', () => {
      const c = convertHtmlBlockForUser('<ul><li><img src="https://x/z.png">목록 글</li></ul>')
      expect(c.content.map((n) => n.type)).toEqual(['bulletList'])
      const json = JSON.stringify(c.content)
      expect(json).toContain('목록 글')
      expect(json).toContain('imageGroup')
      expect(json).toContain('https://x/z.png')
      expect(c.skipped).toBe(0)
    })
    it('칸 안 data: 사진도 업로드된 주소로 바뀌고, 올리지 못한 사진은 빠진 뒤에도 칸에는 빈 문단이 남는다', () => {
      const c = convertHtmlBlockForUser('<table><tbody><tr><td><img src="data:image/png;base64,AAAA"></td><td><img src="data:image/png;base64,BBBB"></td></tr></tbody></table>')
      const r = applyUploadedImages(c.content, { 'rc-pending:0': 'https://store/a.webp', 'rc-pending:1': null })
      const json = JSON.stringify(r.content)
      expect(json).toContain('https://store/a.webp')
      expect(json).not.toContain('rc-pending')
      expect(r.dropped).toBe(1)
      const el = document.createElement('div')
      document.body.appendChild(el)
      const editor = new Editor({ element: el, extensions: createRichExtensions(), content: '<p>x</p>' })
      expect(() => editor.chain().insertContentAt({ from: 0, to: editor.state.doc.content.size }, r.content).run()).not.toThrow()
      editor.destroy()
    })
    it('업로드된 주소로 임시 주소를 바꾸고, 올리지 못한 사진은 빼며 빈 묶음은 지운다', () => {
      const c = convertHtmlBlockForUser('<img src="data:image/png;base64,AAAA"><p>글</p><img src="data:image/webp;base64,BBBB"><img src="https://x/k.png">')
      const r = applyUploadedImages(c.content, { 'rc-pending:0': 'https://store/a.webp', 'rc-pending:1': null })
      expect(summary({ content: r.content })).toEqual(['img×1', 'paragraph:글', 'img×1'])
      expect(JSON.stringify(r.content)).toContain('https://store/a.webp')
      expect(r.dropped).toBe(1)
    })
    it('블록 순서가 유지되고 원본 HTML 블록은 변환 개수로 알린다', () => {
      const r = convertPastedBlocksForUser([
        { type: 'text', html: '<p>첫</p>' },
        { type: 'html', content: '<div><p>가운데</p><img src="https://x/m.png"></div>' },
        { type: 'divider' },
      ])
      expect(summary({ content: r.content })).toEqual(['paragraph:첫', 'paragraph:가운데', 'img×1', 'horizontalRule:'])
      expect(r.htmlConverted).toBe(1)
    })
  })
  describe('붙여넣기 변환 보강(상한·고아 업로드·위조 토큰)', () => {
    it('목록 안 data: 사진도 올릴 사진 목록에 들어가고, 위조 토큰 글자는 본문에 남지 않는다', () => {
      const c = convertHtmlBlockForUser('<ul><li><img src="data:image/png;base64,AAAA">글</li></ul><p>⟦RCIMG:7⟧</p><p>끝</p>')
      expect(c.dataImages.map((d) => d.token)).toEqual(['rc-pending:0'])
      expect(JSON.stringify(c.content)).not.toContain('RCIMG')
    })
    it(`한 번에 올릴 data: 사진은 ${PASTE_DATA_IMAGE_MAX}장까지이고 초과분은 건너뛴다`, () => {
      const imgs = Array.from({ length: PASTE_DATA_IMAGE_MAX + 3 }, () => '<img src="data:image/png;base64,AAAA">').join('')
      const c = convertHtmlBlockForUser(`<div>${imgs}</div>`)
      expect(c.dataImages).toHaveLength(PASTE_DATA_IMAGE_MAX)
      expect(c.skipped).toBe(3)
    })
  })

  describe('관리자용 원본 HTML 그대로 싣기', () => {
    const grid = '<link rel="stylesheet" href="https://f"><div style="display:grid;gap:8px"><h1 style="font-size:35px">제목</h1><img src="https://x/a.png"><img src="data:image/png;base64,AAAA" alt="D"><script>alert(1)</script></div>'
    it('원본 HTML 블록과 변환 불가 글자 블록은 원본 보존 노드(text 로 저장)로, 배치·스타일은 그대로이며 스크립트·link 는 걷는다', () => {
      const r = convertPastedBlocksForAdmin([{ type: 'text', html: '<p>일반</p>' }, { type: 'html', content: grid }, { type: 'text', html: '<p>가<img src="https://x/q.png"></p>' }])
      expect(r.content.map((n) => n.type)).toEqual(['paragraph', 'legacyHtml', 'legacyHtml'])
      const raw = String((r.content[1].attrs as { html: string }).html)
      expect(raw).toContain('display:grid')
      expect(raw).toContain('font-size:35px')
      expect(raw).toContain('https://x/a.png')
      expect(raw).not.toMatch(/script|<link/)
      expect((r.content[1].attrs as { kind: string }).kind).toBe('text')
      expect(r.rawKept).toBe(2)
      expect(r.dataImages).toHaveLength(1)
      expect(raw).toContain(r.dataImages[0].token)
    })
    it('업로드된 주소로 바꾸고 올리지 못한 사진은 지운다', () => {
      const p = prepareRawHtmlForAdmin('<img src="data:image/png;base64,AAAA"><img src="data:image/webp;base64,BBBB">')
      const ok = replaceRawHtmlImageTokens(p.html, { 'rc-pending:0': 'https://store/a.webp', 'rc-pending:1': null })
      expect(ok.html).toContain('https://store/a.webp')
      expect(ok.html.match(/<img/g)).toHaveLength(1)
      expect(ok.dropped).toBe(1)
      const nodes = applyUploadedImagesToRawNodes([{ type: 'legacyHtml', attrs: { html: p.html, kind: 'text', id: 'x' } }], { 'rc-pending:0': 'https://store/a.webp', 'rc-pending:1': 'https://store/b.webp' })
      expect(String((nodes.content[0].attrs as { html: string }).html)).toContain('https://store/b.webp')
    })
    it('허용 밖 주소 사진(javascript:·gif·http:)은 지우고 상한을 넘는 data: 사진도 뺀다', () => {
      const many = Array.from({ length: PASTE_DATA_IMAGE_MAX + 2 }, () => '<img src="data:image/png;base64,AAAA">').join('')
      const p = prepareRawHtmlForAdmin(`<img src="javascript:alert(1)"><img src="http://x/a.png"><img src="data:image/gif;base64,AAAA">${many}`)
      expect(p.dataImages).toHaveLength(PASTE_DATA_IMAGE_MAX)
      expect(p.skipped).toBe(5)
      expect(p.html).not.toMatch(/javascript|http:|gif/)
    })
  })
  it('올릴 사진 판정은 토큰 정확 일치 — 표·목록 안 사진(rc-pending:1)과 rc-pending:10 이 모두 올릴 목록에 들어간다', () => {
    const imgs = Array.from({ length: 11 }, (_, i) => (i === 1 ? '<ul><li><img src="data:image/png;base64,AAAA">목록</li></ul>' : '<img src="data:image/png;base64,AAAA">')).join('')
    const c = convertHtmlBlockForUser(imgs)
    expect(c.dataImages.map((d) => d.token)).toContain('rc-pending:1')
    expect(c.dataImages.map((d) => d.token)).toContain('rc-pending:10')
    expect(c.dataImages).toHaveLength(11)
  })

  it('원본 보존 → 새 서식 변환은 사진(https·data:)과 유튜브를 문서 순서대로 보존한다', () => {
    const html = '<div><p>앞 글자</p><iframe src="https://www.youtube-nocookie.com/embed/adwy3x95akc?rel=0"></iframe><p><img src="https://x.test/a.png" alt="a"></p><p><img src="data:image/png;base64,AAAA" alt="b"></p><p>뒤 글자</p></div>'
    const r = previewLegacyConvert(html)
    const types = r.content.map((n) => n.type)
    expect(types).toContain('youtubeEmbed')
    expect(types.filter((t) => t === 'imageGroup').length).toBeGreaterThan(0)
    const yt = r.content.find((n) => n.type === 'youtubeEmbed')
    expect(yt?.attrs?.videoId).toBe('adwy3x95akc')
    expect(r.dataImages).toHaveLength(1)
    expect(r.lostMedia).toBe(0)
    expect(r.textMatches).toBe(true)
  })

  it('원본 보존 변환: 유튜브가 아닌 iframe·동영상은 옮기지 못한 것으로 센다', () => {
    const r = previewLegacyConvert('<p>글</p><iframe src="https://evil.test/x"></iframe><video src="https://x.test/v.mp4"></video>')
    expect(r.lostMedia).toBe(2)
    expect(r.content.some((n) => n.type === 'youtubeEmbed')).toBe(false)
  })

  it('원본 안에 위조된 유튜브 토큰 글자는 동영상으로 바뀌지 않는다', () => {
    const r = previewLegacyConvert('<p>⟦RCYT:abcdefghijk⟧ 글자</p>')
    expect(r.content.some((n) => n.type === 'youtubeEmbed')).toBe(false)
  })

  it('관리자 붙여넣기: 원본 HTML 안 유튜브 iframe 은 동영상 블록으로 살리고 나머지는 원본 보존으로 둔다(순서 유지)', () => {
    const blocks: ContentBlock[] = [
      { type: 'html', content: '<div><div class="a"><p>위</p></div><div class="v"><iframe src="https://www.youtube-nocookie.com/embed/adwy3x95akc?rel=0"></iframe></div><div class="b"><p>아래</p><iframe src="https://evil.test/x"></iframe></div></div>' },
    ]
    const r = convertPastedBlocksForAdmin(blocks)
    const types = r.content.map((n) => n.type)
    expect(types).toContain('youtubeEmbed')
    const yt = r.content.find((n) => n.type === 'youtubeEmbed')
    expect(yt?.attrs?.videoId).toBe('adwy3x95akc')
    const raws = r.content.filter((n) => n.type === 'legacyHtml').map((n) => String(n.attrs?.html))
    expect(raws.join('')).toContain('위')
    expect(raws.join('')).toContain('아래')
    expect(raws.join('')).not.toContain('<iframe')
    expect(r.skipped).toBe(1) // 유튜브가 아닌 iframe 하나만 제외
    // 동영상은 그것이 있던 자리('위'와 '아래' 사이)에 온다 — 단일 래퍼 안에 있어도 마찬가지
    expect(types).toEqual(['legacyHtml', 'youtubeEmbed', 'legacyHtml'])
    expect(String(r.content[0].attrs?.html)).toContain('위')
    expect(String(r.content[2].attrs?.html)).toContain('아래')
  })

  it('관리자 붙여넣기: iframe 이 없는 원본은 지금처럼 원본 보존 블록 하나로 넣는다', () => {
    const r = convertPastedBlocksForAdmin([{ type: 'html', content: '<div><p>글</p></div>' }])
    expect(r.content).toHaveLength(1)
    expect(r.content[0].type).toBe('legacyHtml')
    expect(r.rawKept).toBe(1)
  })

  it('다른 호스트에 유튜브 주소를 끼운 가짜 iframe 은 동영상으로 바꾸지 않는다(변환·관리자 붙여넣기 모두)', () => {
    const fake = '<iframe src="https://evil.test/embed/abcdefghijk?x=https://www.youtube.com/embed/abcdefghijk"></iframe>'
    expect(previewLegacyConvert(`<p>글</p>${fake}`).content.some((n) => n.type === 'youtubeEmbed')).toBe(false)
    const r = convertPastedBlocksForAdmin([{ type: 'html', content: `<div><p>글</p>${fake}</div>` }])
    expect(r.content.some((n) => n.type === 'youtubeEmbed')).toBe(false)
    expect(r.skipped).toBe(1)
  })

  it('관리자 붙여넣기: 같은 요소 안 글자 사이의 유튜브도 래퍼를 유지한 채 앞·뒤 조각으로 나뉜다', () => {
    const html = '<p style="margin:0">앞<iframe src="https://www.youtube.com/embed/abcdefghijk"></iframe><br>뒤</p>'
    const r = convertPastedBlocksForAdmin([{ type: 'html', content: html }])
    expect(r.content.map((n) => n.type)).toEqual(['legacyHtml', 'youtubeEmbed', 'legacyHtml'])
    expect(String(r.content[0].attrs?.html)).toMatch(/^<p style="margin:\s*0(px)?;?">앞<\/p>$/)
    expect(String(r.content[2].attrs?.html)).toMatch(/^<p style="margin:\s*0(px)?;?"><br>뒤<\/p>$/)
    expect(r.content[0].attrs?.id).not.toBe(r.content[2].attrs?.id)
  })

  it('관리자 붙여넣기: 조각 사이의 base64 사진 임시 주소 번호가 이어진다', () => {
    const html = '<div><p><img src="data:image/png;base64,AAAA"></p><iframe src="https://www.youtube.com/embed/abcdefghijk"></iframe><p><img src="data:image/png;base64,BBBB"></p></div>'
    const r = convertPastedBlocksForAdmin([{ type: 'html', content: html }])
    expect(r.dataImages.map((d) => d.token)).toEqual(['rc-pending:0', 'rc-pending:1'])
  })
})

describe('코드 입력창용 base64 사진 접기', () => {
  const B64 = 'A'.repeat(400)
  const data = (n: string) => `data:image/png;base64,${n.repeat(400)}`

  it('긴 data: 사진 주소를 rc-img:N 으로 접고 되돌리면 원본과 완전히 같다', () => {
    const src = `<p>글</p><img src="${data('A')}" alt="a"><img src="${data('B')}"><img src="${data('A')}">`
    const f = foldDataImages(src)
    expect(f.text).not.toContain('base64')
    expect(f.text).toBe('<p>글</p><img src="rc-img:1" alt="a"><img src="rc-img:2"><img src="rc-img:1">')
    expect(Object.keys(f.map)).toEqual(['rc-img:1', 'rc-img:2'])
    expect(expandDataImages(f.text, f.map)).toBe(src)
  })

  it('짧은 data: 주소·https 주소는 접지 않는다', () => {
    const src = '<img src="data:image/png;base64,AAAA"><img src="https://x.test/a.png">'
    const f = foldDataImages(src)
    expect(f.text).toBe(src)
    expect(f.map).toEqual({})
  })

  it('원본에 이미 rc-img: 글자가 있으면 되돌릴 때 뒤섞이지 않도록 접지 않는다', () => {
    const src = `<p>rc-img:7</p><img src="${data('A')}">`
    const f = foldDataImages(src)
    expect(f.text).toBe(src)
  })

  it('사용자가 접힌 코드를 고쳐도(글자 수정·태그 삭제·복제) 표시만 원래 주소로 되돌아간다', () => {
    const f = foldDataImages(`<p>글</p><img src="${data('A')}">`)
    const edited = f.text.replace('글', '수정') + '<img src="rc-img:1">'
    const out = expandDataImages(edited, f.map)
    expect(out).toBe(`<p>수정</p><img src="${data('A')}"><img src="${data('A')}">`)
    expect(expandDataImages('<p>사진 지움</p>', f.map)).toBe('<p>사진 지움</p>')
  })

  it('목록에 없는 표시는 그대로 두고 개수를 센다', () => {
    const f = foldDataImages(`<img src="${data('A')}">`)
    const edited = '<img src="rc-img:1"><img src="rc-img:9"><img src="rc-img:10">'
    expect(expandDataImages(edited, f.map)).toBe(`<img src="${data('A')}"><img src="rc-img:9"><img src="rc-img:10">`)
    expect(countUnmatchedFoldTokens(edited, f.map)).toBe(2)
  })

  it('긴 base64 안의 공백·줄바꿈도 한 사진으로 접고 그대로 되돌린다', () => {
    const wrapped = `data:image/png;base64,${B64}\n${B64}\r\n${B64}`
    const src = `<img src="${wrapped}">`
    const f = foldDataImages(src)
    expect(f.text).toBe('<img src="rc-img:1">')
    expect(expandDataImages(f.text, f.map)).toBe(src)
  })
})

describe('외부 HTML 코드 판별·표식 코드 변환', () => {
  it('HTML 코드로 시작하는 글자만 코드로 본다(서식 글자·표식 코드·짧은 글은 제외)', () => {
    expect(looksLikeHtmlCode('<div style="x"><p>글</p></div>')).toBe(true)
    expect(looksLikeHtmlCode('  <link href="https://f" rel="stylesheet">\n<div><iframe src="https://www.youtube.com/embed/abcdefghijk"></iframe></div>')).toBe(true)
    expect(looksLikeHtmlCode('<img src="https://x/a.png" alt="a" width="100">')).toBe(true)
    expect(looksLikeHtmlCode('그냥 글자 입니다 그냥 글자 입니다 그냥 글자')).toBe(false)
    expect(looksLikeHtmlCode('<!--rc:text-->\n<p>표식 코드는 제외하는 글자</p>')).toBe(false)
    expect(looksLikeHtmlCode('<p>짧음</p>')).toBe(false)
    expect(looksLikeHtmlCode('가격은 <b>비쌉니다</b> 그리고 아주 많이 비쌉니다 정말로')).toBe(false)
  })

  it('블록을 표식 코드로 펼쳐 다시 읽으면 같은 블록이 된다(유튜브 포함)', () => {
    const blocks: ContentBlock[] = [
      { type: 'text', html: '<div><p>위</p></div>' },
      { type: 'youtube', videoId: 'abcdefghijk', url: 'https://www.youtube.com/watch?v=abcdefghijk' },
      { type: 'text', html: '<div><p>아래</p></div>' },
    ]
    const src = blocksToSourceText(blocks)
    expect(src).toContain('<!--rc:youtube')
    const back = sourceToBlocks(src)
    expect(back.ok).toBe(true)
    if (back.ok) expect(back.blocks).toEqual(blocks)
  })
})
