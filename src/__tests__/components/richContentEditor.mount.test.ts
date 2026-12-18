// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, unmount, flushSync } from 'svelte'
import RichContentEditor from '$lib/components/editor/RichContentEditor.svelte'
import type { ContentBlock } from '$lib/types/content-editor'

// jsdom 에는 이미지 디코딩(Image onload·canvas)이 없어 업로드 준비 단계가 끝나지 않는다 — 리사이즈 모듈만 대체
const resizeSpy = vi.hoisted(() => vi.fn())
const smallResult = () => ({ thumb: new Blob(['t'], { type: 'image/webp' }), large: new Blob(['l'], { type: 'image/webp' }) })
vi.mock('$lib/utils/imageResize', () => ({
  resizeProductImage: resizeSpy,
  SERVER_UPLOAD_MAX_BYTES: 4 * 1024 * 1024,
}))

/**
 * RichContentEditor — 실제 컴포넌트 mount 검증 (2026-10-05)
 * 핵심 회귀: 툴바 클릭(굵게·크기·정렬·제목)에도 텍스트 선택이 유지되고 결과가 문서에 반영된다.
 * 실행: npm run test:component
 */

let target: HTMLElement
let app: ReturnType<typeof mount> | null = null
let api: { flush: () => { blocks: ContentBlock[]; ok: boolean }; isDirty: () => boolean; setBlocks: (b: ContentBlock[]) => void }

async function wait(ms = 0) {
  await new Promise((r) => setTimeout(r, ms))
  flushSync()
}

async function ready() {
  for (let i = 0; i < 250 && !target.querySelector(".ProseMirror"); i++) await wait(20)
  expect(target.querySelector('.ProseMirror')).toBeTruthy()
}

function mountEditor(blocks: ContentBlock[], extra: Record<string, unknown> = {}) {
  const props = { blocks, keywords: [] as string[], ...extra }
  app = mount(RichContentEditor, { target, props })
  api = app as unknown as typeof api
  return props
}

function btn(label: string): HTMLButtonElement {
  const el = target.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  expect(el, `버튼 ${label}`).toBeTruthy()
  return el!
}

// jsdom에는 레이아웃 API가 없어 ProseMirror의 scrollIntoView가 실패한다 — 빈 값으로 대체(테스트 환경 한계)
const EMPTY_RECT = { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
const EMPTY_RECTS = Object.assign([], { item: () => null }) as unknown as DOMRectList
Range.prototype.getClientRects = () => EMPTY_RECTS
Range.prototype.getBoundingClientRect = () => EMPTY_RECT
Element.prototype.getClientRects = () => EMPTY_RECTS

beforeEach(() => {
  resizeSpy.mockReset()
  resizeSpy.mockImplementation(async () => smallResult())
  target = document.createElement('div')
  document.body.appendChild(target)
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }))
})

afterEach(() => {
  if (app) unmount(app)
  app = null
  target.remove()
  vi.unstubAllGlobals()
})

describe('RichContentEditor — mount', () => {
  it('기존 블록을 단일 문서로 불러오고, 건드리지 않으면 원본을 그대로 돌려준다(무변경 저장)', async () => {
    const original: ContentBlock[] = [
      { type: 'text', html: '<div style="text-align: center;"><span style="font-size: 17px;">안녕</span></div>' },
      { type: 'text', html: '<p>앞<sources-carousel-inline>칩</sources-carousel-inline></p>' },
    ]
    mountEditor(original)
    await ready()
    expect(target.querySelector('.rc-legacy')).toBeTruthy() // 변환 불가 블록은 원본 보존 카드
    expect(target.textContent).toContain('안녕')
    const out = api.flush()
    expect(out.blocks).toBe(original) // 같은 참조 = 재직렬화 없음
    expect(api.isDirty()).toBe(false)
  })

  it('툴바 굵게·크기·정렬·제목 클릭 후에도 선택이 유지되고 결과가 저장 형식에 반영된다', async () => {
    mountEditor([{ type: 'text', html: '<p>안녕하세요 반갑습니다</p>' }])
    await ready()
    const pm = target.querySelector<HTMLElement>('.ProseMirror')!
    const editor = (pm as unknown as { editor: import('@tiptap/core').Editor }).editor
    editor.commands.setTextSelection({ from: 1, to: 6 })
    await wait()

    btn('굵게').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    btn('굵게').click()
    await wait()
    expect(editor.state.selection.from).toBe(1)
    expect(editor.state.selection.to).toBe(6)

    btn('글자 크게').click()
    await wait()
    btn('가운데 정렬').click()
    await wait()
    expect(editor.state.selection.from).toBe(1)
    expect(editor.state.selection.to).toBe(6)

    const html = editor.getHTML()
    expect(html).toContain('<strong>')
    expect(html).toContain('font-size: 17px')
    expect(html).toContain('text-align: center')

    await wait(350) // 디바운스 동기화
    expect(api.isDirty()).toBe(true)
    const out = api.flush()
    expect(out.ok).toBe(true)
    expect((out.blocks[0] as { html: string }).html).toContain('font-size: 17px')
  })

  it('표 안에서 "표 전체 선택" 후 "셀 배경색"을 고르면 모든 셀에 적용·저장되고, "배경색 없음"으로 해제된다', async () => {
    mountEditor([{ type: 'text', html: '<table><tbody><tr><th colspan="1" rowspan="1"><p>가</p></th><th colspan="1" rowspan="1"><p>나</p></th></tr><tr><td colspan="1" rowspan="1"><p>다</p></td><td colspan="1" rowspan="1"><p>라</p></td></tr></tbody></table>' }])
    await ready()
    const pm = target.querySelector<HTMLElement>('.ProseMirror')!
    const editor = (pm as unknown as { editor: import('@tiptap/core').Editor }).editor
    let cellPos = 0
    editor.state.doc.descendants((n, pos) => {
      if (!cellPos && n.type.name === 'tableCell') cellPos = pos
    })
    editor.commands.setTextSelection(cellPos + 2) // 첫 데이터 셀 안
    await wait()

    btn('표 전체 선택').click()
    await wait()
    const { CellSelection } = await import('@tiptap/pm/tables')
    expect(editor.state.selection instanceof CellSelection).toBe(true)
    expect((editor.state.selection as InstanceType<typeof CellSelection>).ranges.length).toBe(4)

    btn('셀 배경색').click()
    await wait()
    const swatch = target.querySelector<HTMLButtonElement>('.rc-swatch')!
    expect(swatch).toBeTruthy()
    swatch.click()
    await wait()
    expect((editor.getHTML().match(/<t[dh][^>]*style="background-color/g) ?? []).length).toBe(4)

    await wait(350)
    const out = api.flush()
    expect(out.ok).toBe(true)
    expect(out.blocks.some((b) => b.type === 'text' && /<t[dh][^>]*style="background-color/.test(b.html))).toBe(true)

    // 같은 셀 선택이 유지된 채로 해제
    btn('셀 배경색').click()
    await wait()
    ;[...target.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === '배경색 없음')!.click()
    await wait()
    expect(editor.getHTML()).not.toContain('background-color')
  })

  it('동영상을 선택하면 크기 조절 점이 나오고, 정렬 버튼으로 정렬이 저장 구성에 반영된다', async () => {
    mountEditor([{ type: 'youtube', videoId: 'abcdefghijk', url: 'https://youtu.be/abcdefghijk' }])
    await ready()
    const pm = target.querySelector<HTMLElement>('.ProseMirror')!
    const editor = (pm as unknown as { editor: import('@tiptap/core').Editor }).editor
    let pos = -1
    editor.state.doc.descendants((n, p) => {
      if (pos < 0 && n.type.name === 'youtubeEmbed') pos = p
    })
    const { NodeSelection } = await import('@tiptap/pm/state')
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)))
    await wait()
    expect(target.querySelector('button[aria-label="크기 조절 점 표시/숨김"]')).toBeTruthy()

    btn('오른쪽 정렬').click()
    await wait()
    expect(editor.getHTML()).toContain('data-align="right"')
    await wait(350)
    const out = api.flush()
    expect(out.blocks[0]).toMatchObject({ type: 'youtube', align: 'right' })
  })

  it('표 칸 안에 사진 묶음이 있는 저장본도 원본 보존 카드가 아니라 편집 가능한 표로 열리고, 건드리지 않으면 그대로 돌려준다', async () => {
    const html = '<table><colgroup><col style="min-width: 25px;"></colgroup><tbody><tr><th colspan="1" rowspan="1" style="background-color: rgb(255, 152, 0);"><div data-rc-image-group="" data-layout="individual" data-images="[{&quot;url&quot;:&quot;https://x.test/a.webp&quot;,&quot;alt&quot;:&quot;a&quot;}]" data-width="40" data-align="center" class="rc-images rc-images--individual" contenteditable="false" style="width: 40%; align-self: center;"><figure class="rc-fig" data-idx="0"><img src="https://x.test/a.webp" alt="a" class="rc-img" draggable="false" loading="lazy"></figure></div></th></tr></tbody></table>'
    const original: ContentBlock[] = [{ type: 'text', html }]
    mountEditor(original)
    await ready()
    expect(target.querySelector('.rc-legacy')).toBeFalsy()
    expect(target.querySelector('.ProseMirror th .rc-images img')).toBeTruthy()
    expect(api.flush().blocks).toBe(original)
  })

  it('표 모서리·칸 경계에 마우스를 올리면 커서 표시(data-rc-edge)가 켜지고, 누르면 표 전체·그 칸이 선택된다', async () => {
    mountEditor([{ type: 'text', html: '<table><tbody><tr><td colspan="1" rowspan="1"><p>가</p></td><td colspan="1" rowspan="1"><p>나</p></td></tr></tbody></table>' }])
    await ready()
    const pm = target.querySelector<HTMLElement>('.ProseMirror')!
    const editor = (pm as unknown as { editor: import('@tiptap/core').Editor }).editor
    const { CellSelection } = await import('@tiptap/pm/tables')
    const cells = [...pm.querySelectorAll<HTMLElement>('td')]
    // jsdom 은 레이아웃이 없어 모든 칸의 좌표가 0 — 클릭 좌표(0,0)가 표 왼쪽 위 모서리에 해당한다
    const ev = (type: string, init: MouseEventInit = {}) => new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 0, clientY: 0, ...init })
    cells[0].dispatchEvent(ev('mousemove'))
    expect(pm.getAttribute('data-rc-edge')).toBe('table')
    cells[0].dispatchEvent(ev('mousedown'))
    await wait()
    expect(editor.state.selection instanceof CellSelection).toBe(true)
    expect((editor.state.selection as InstanceType<typeof CellSelection>).ranges.length).toBe(2)
    pm.dispatchEvent(ev('mouseleave'))
    expect(pm.getAttribute('data-rc-edge')).toBeNull()
  })

  it('사진이 든 표 칸에서 사진 선택 시 도구줄에 칸 선택·표 전체 선택이 보이고, 칸 선택을 누르면 그 칸이 선택된다', async () => {
    const html = '<table><tbody><tr><th colspan="1" rowspan="1"><div data-rc-image-group="" data-layout="individual" data-images="[{&quot;url&quot;:&quot;https://x.test/a.webp&quot;,&quot;alt&quot;:&quot;a&quot;}]" data-width="40" data-align="center" class="rc-images rc-images--individual" contenteditable="false"><figure class="rc-fig" data-idx="0"><img src="https://x.test/a.webp" alt="a" class="rc-img"></figure></div></th></tr></tbody></table>'
    mountEditor([{ type: 'text', html }])
    await ready()
    const pm = target.querySelector<HTMLElement>('.ProseMirror')!
    const editor = (pm as unknown as { editor: import('@tiptap/core').Editor }).editor
    let pos = -1
    editor.state.doc.descendants((n, p) => {
      if (pos < 0 && n.type.name === 'imageGroup') pos = p
    })
    const { NodeSelection } = await import('@tiptap/pm/state')
    const { CellSelection } = await import('@tiptap/pm/tables')
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)))
    await wait()
    btn('칸 선택').click()
    await wait()
    expect(editor.state.selection instanceof CellSelection).toBe(true)
    // 칸 선택 상태에서는 표 도구줄(칸 선택·셀 배경색)이 보인다
    expect(target.querySelector('button[aria-label="셀 배경색"]')).toBeTruthy()
  })

  it('표 전체가 선택된 상태에서 정렬 버튼을 누르면 표 정렬이 바뀌어 저장 구성에 반영된다(폭 조절 손잡이와 같은 경로)', async () => {
    mountEditor([{ type: 'text', html: '<table><tbody><tr><td colspan="1" rowspan="1"><p>가</p></td></tr></tbody></table>' }])
    await ready()
    const pm = target.querySelector<HTMLElement>('.ProseMirror')!
    const editor = (pm as unknown as { editor: import('@tiptap/core').Editor }).editor
    let cellPos = 0
    editor.state.doc.descendants((n, pos) => {
      if (!cellPos && n.type.name === 'tableCell') cellPos = pos
    })
    editor.commands.setTextSelection(cellPos + 2)
    await wait()
    btn('표 전체 선택').click()
    await wait()
    btn('오른쪽 정렬').click()
    await wait()
    expect(editor.getJSON().content?.find((n) => n.type === 'table')?.attrs).toMatchObject({ align: 'right' })
    await wait(350)
    const out = api.flush()
    expect(out.ok).toBe(true)
    expect(out.blocks.some((b) => b.type === 'text' && b.html.includes('margin-left: auto') && b.html.includes('margin-right: 0'))).toBe(true)
  })

  it('표 높이는 저장 style(height)에 남고 다시 열어도 같은 값으로 복원되며 원본 보존으로 떨어지지 않는다', async () => {
    mountEditor([{ type: 'text', html: '<table style="height: 240px"><tbody><tr><td colspan="1" rowspan="1"><p>가</p></td></tr></tbody></table>' }])
    await ready()
    const pm = target.querySelector<HTMLElement>('.ProseMirror')!
    const editor = (pm as unknown as { editor: import('@tiptap/core').Editor }).editor
    expect(editor.getJSON().content?.find((n) => n.type === 'table')?.attrs).toMatchObject({ height: 240 })
    expect(target.querySelector('.tableWrapper')?.getAttribute('style')).toContain('--rc-table-h: 240px')
    await wait(350)
    const out = api.flush()
    expect(out.ok).toBe(true)
    expect(out.blocks.some((b) => b.type === 'text' && /height:\s*240px/.test(b.html))).toBe(true)
  })

  it('표 칸 세로 정렬(위·가운데·아래)을 누르면 칸에 적용돼 저장 style(vertical-align)에 남고, 같은 버튼을 다시 누르면 해제된다', async () => {
    mountEditor([{ type: 'text', html: '<table><tbody><tr><td colspan="1" rowspan="1"><p>가</p></td></tr></tbody></table>' }])
    await ready()
    const pm = target.querySelector<HTMLElement>('.ProseMirror')!
    const editor = (pm as unknown as { editor: import('@tiptap/core').Editor }).editor
    let cellPos = 0
    editor.state.doc.descendants((n, pos) => { if (!cellPos && n.type.name === 'tableCell') cellPos = pos })
    editor.commands.setTextSelection(cellPos + 2)
    await wait()
    btn('칸 아래쪽 맞춤').click()
    await wait()
    expect(editor.getHTML()).toContain('vertical-align: bottom')
    await wait(350)
    const out = api.flush()
    expect(out.ok).toBe(true)
    expect(out.blocks.some((b) => b.type === 'text' && b.html.includes('vertical-align: bottom'))).toBe(true)
    btn('칸 아래쪽 맞춤').click()
    await wait()
    expect(editor.getHTML()).not.toContain('vertical-align')
  })

  it('저장 전 표시: 편집 전에는 없고, 편집하면 도구줄에 "저장 전"이 나타난다', async () => {
    mountEditor([{ type: 'text', html: '<p>가</p>' }])
    await ready()
    const chips = () => Array.from(target.querySelectorAll('.rc-chip')).map((e) => e.textContent?.trim())
    expect(chips()).not.toContain('저장 전')
    const pm = target.querySelector<HTMLElement>('.ProseMirror')!
    const editor = (pm as unknown as { editor: import('@tiptap/core').Editor }).editor
    editor.commands.insertContentAt(editor.state.doc.content.size, '<p>나</p>')
    await wait()
    expect(chips()).toContain('저장 전')
  })

  describe('표 칸 안 사진 추가', () => {
    const editorOf = () => (target.querySelector<HTMLElement>('.ProseMirror') as unknown as { editor: import('@tiptap/core').Editor }).editor
    function fakeUploadCell() {
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        if (String(url).includes('/api/cms/upload')) return new Response(JSON.stringify({ largeUrl: 'https://cdn.test/up.webp' }), { status: 200, headers: { 'content-type': 'application/json' } })
        return new Response('{}', { status: 404 })
      }))
    }
    async function pickPhoto() {
      const input = target.querySelector<HTMLInputElement>('input[type="file"]')!
      const file = new File([new Uint8Array(20)], 'a.png', { type: 'image/png' })
      Object.defineProperty(input, 'files', { value: [file], configurable: true })
      input.dispatchEvent(new Event('change', { bubbles: true }))
      await wait(600)
    }
    function cellsOf(editor: import('@tiptap/core').Editor): Array<{ pos: number; size: number }> {
      const out: Array<{ pos: number; size: number }> = []
      editor.state.doc.descendants((n, pos) => { if (n.type.name === 'tableCell' || n.type.name === 'tableHeader') out.push({ pos, size: n.nodeSize }) })
      return out
    }
    function imagesInCells(editor: import('@tiptap/core').Editor): number {
      let n = 0
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name !== 'imageGroup') return true
        if (editor.state.doc.resolve(pos).parent.type.name === 'tableCell') n++
        return false
      })
      return n
    }
    const TABLE = '<table><tbody><tr><td colspan="1" rowspan="1"><p>가</p></td><td colspan="1" rowspan="1"><p></p></td></tr></tbody></table><p></p>'

    it('빈 칸에 커서를 두고 사진을 추가하면 그 칸 안에 들어간다', async () => {
      fakeUploadCell()
      mountEditor([{ type: 'text', html: TABLE }])
      await ready()
      const editor = editorOf()
      const c = cellsOf(editor)[1]
      editor.commands.setTextSelection(c.pos + 2)
      await wait()
      await pickPhoto()
      expect(imagesInCells(editor)).toBe(1)
    })

    it('칸이 선택된(칸 선택) 상태에서 사진을 추가해도 그 칸 안에 들어가고 표가 망가지지 않는다', async () => {
      fakeUploadCell()
      mountEditor([{ type: 'text', html: TABLE }])
      await ready()
      const editor = editorOf()
      const { CellSelection } = await import('@tiptap/pm/tables')
      const c = cellsOf(editor)[1]
      editor.view.dispatch(editor.state.tr.setSelection(CellSelection.create(editor.state.doc, c.pos)))
      await wait()
      await pickPhoto()
      expect(imagesInCells(editor)).toBe(1)
      expect(cellsOf(editor).length).toBe(2)
    })

    it('사진이 든 칸을 선택하고 사진을 더 추가하면 같은 칸에 이어서 들어간다', async () => {
      fakeUploadCell()
      mountEditor([{ type: 'text', html: TABLE }])
      await ready()
      const editor = editorOf()
      const { CellSelection } = await import('@tiptap/pm/tables')
      const c = cellsOf(editor)[1]
      editor.commands.setTextSelection(c.pos + 2)
      await wait()
      await pickPhoto()
      const c2 = cellsOf(editor)[1]
      editor.view.dispatch(editor.state.tr.setSelection(CellSelection.create(editor.state.doc, c2.pos)))
      await wait()
      await pickPhoto()
      expect(imagesInCells(editor)).toBe(2)
      expect(cellsOf(editor).length).toBe(2)
    })
  })

  it('툴바 mousedown은 기본 동작(포커스 이동)을 막는다', async () => {
    mountEditor([{ type: 'text', html: '<p>a</p>' }])
    await ready()
    const ev = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    btn('굵게').dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)
  })

  it('사진 묶음을 선택하면 도구줄이 나타나고 레이아웃 전환·대표 지정/해제가 된다', async () => {
    mountEditor([
      { type: 'image', layout: 'individual', images: [{ url: 'https://x/a.webp', alt: 'a' }, { url: 'https://x/b.webp', alt: 'b' }] },
    ])
    await ready()
    const pm = target.querySelector<HTMLElement>('.ProseMirror')!
    const editor = (pm as unknown as { editor: import('@tiptap/core').Editor }).editor
    editor.commands.setNodeSelection(0)
    await wait()
    expect(target.querySelector('.rc-ctx')).toBeTruthy()

    ;[...target.querySelectorAll<HTMLButtonElement>('.rc-ctx button')].find((b) => b.getAttribute('aria-label') === '콜라주')!.click()
    await wait()
    expect(editor.getJSON().content?.[0].attrs?.layout).toBe('collage')

    ;[...target.querySelectorAll<HTMLButtonElement>('.rc-ctx button')].find((b) => b.getAttribute('aria-label') === '대표 지정')!.click()
    await wait()
    expect((editor.getJSON().content?.[0].attrs?.images as { isHead?: boolean }[])[0].isHead).toBe(true)
    ;[...target.querySelectorAll<HTMLButtonElement>('.rc-ctx button')].find((b) => b.getAttribute('aria-label') === '대표 해제')!.click()
    await wait()
    expect((editor.getJSON().content?.[0].attrs?.images as { isHead?: boolean }[])[0].isHead).toBeUndefined()
  })

  it('유튜브 주소로 동영상을 커서 위치에 삽입하고 저장 형식은 youtube 블록이다', async () => {
    mountEditor([{ type: 'text', html: '<p>본문</p>' }])
    await ready()
    btn('동영상').click()
    await wait()
    const input = target.querySelector<HTMLTextAreaElement>('textarea[aria-label="유튜브 주소 또는 퍼가기 코드"]')!
    input.value = 'https://youtu.be/dQw4w9WgXcQ'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await wait()
    target.querySelector<HTMLFormElement>('.rc-sheet form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await wait(350)
    const out = api.flush()
    expect(out.blocks.some((b) => b.type === 'youtube' && b.videoId === 'dQw4w9WgXcQ')).toBe(true)
  })

  describe('동영상 입력 시트(주소·퍼가기 코드)', () => {
    const typeVideo = async (text: string) => {
      btn('동영상').click()
      await wait()
      const ta = target.querySelector<HTMLTextAreaElement>('textarea[aria-label="유튜브 주소 또는 퍼가기 코드"]')!
      ta.value = text
      ta.dispatchEvent(new Event('input', { bubbles: true }))
      await wait()
      return ta
    }
    const submitBtn = () => target.querySelector<HTMLButtonElement>('.rc-sheet .rc-video-submit')!

    it('올바른 주소를 넣으면 미리보기 썸네일이 뜨고 삽입 버튼이 켜진다. 비었거나 잘못된 주소는 버튼이 꺼진다', async () => {
      mountEditor([{ type: 'text', html: '<p>본문</p>' }])
      await ready()
      const ta = await typeVideo('')
      expect(submitBtn().disabled).toBe(true)
      expect(target.querySelector('.rc-sheet .rc-err')).toBeNull() // 비어 있을 때는 오류를 띄우지 않는다
      ta.value = 'https://example.com/x'
      ta.dispatchEvent(new Event('input', { bubbles: true }))
      await wait()
      expect(submitBtn().disabled).toBe(true)
      expect(target.querySelector('.rc-sheet .rc-err')?.textContent).toContain('퍼가기 코드')
      expect(target.querySelector('.rc-sheet .rc-video-thumb')).toBeNull()
      ta.value = 'https://youtu.be/dQw4w9WgXcQ'
      ta.dispatchEvent(new Event('input', { bubbles: true }))
      await wait()
      expect(submitBtn().disabled).toBe(false)
      expect(target.querySelector<HTMLImageElement>('.rc-sheet .rc-video-thumb')?.src).toContain('/vi/dQw4w9WgXcQ/')
      expect(target.querySelector('.rc-sheet .rc-err')).toBeNull()
    })

    it('퍼가기(iframe) 코드를 붙이면 영상 ID를 읽어 삽입하고 저장 주소는 대표 주소다', async () => {
      mountEditor([{ type: 'text', html: '<p>본문</p>' }])
      await ready()
      await typeVideo('<iframe width="560" height="315" src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?si=abc" title="YouTube video player" allowfullscreen></iframe>')
      expect(submitBtn().disabled).toBe(false)
      target.querySelector<HTMLFormElement>('.rc-sheet form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await wait(350)
      const yt = api.flush().blocks.find((b) => b.type === 'youtube')
      expect(yt).toEqual({ type: 'youtube', videoId: 'dQw4w9WgXcQ', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' })
    })

    it('Enter는 올바른 입력일 때 삽입하고, Shift+Enter는 줄바꿈으로 둔다', async () => {
      mountEditor([{ type: 'text', html: '<p>본문</p>' }])
      await ready()
      const ta = await typeVideo('https://youtu.be/dQw4w9WgXcQ')
      const shift = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true })
      ta.dispatchEvent(shift)
      expect(shift.defaultPrevented).toBe(false)
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      await wait(350)
      expect(api.flush().blocks.some((b) => b.type === 'youtube')).toBe(true)
    })
  })

  describe('이미지 묶음 편집', () => {
    const img = (n: string, extra: Record<string, unknown> = {}) => ({ url: `https://x/${n}.webp`, alt: n, ...extra })
    const groups = (editor: import('@tiptap/core').Editor) =>
      (editor.getJSON().content ?? []).filter((n) => n.type === 'imageGroup').map((g) => g.attrs as { layout: string; images: { url: string; alt: string; isHead?: boolean }[] })
    const editorOf = () => (target.querySelector<HTMLElement>('.ProseMirror') as unknown as { editor: import('@tiptap/core').Editor }).editor
    const ctxBtn = (label: string) => target.querySelector<HTMLButtonElement>(`.rc-ctx button[aria-label="${label}"]`)!

    it('묶음이 선택된 상태에서 동영상을 넣어도 기존 묶음이 사라지지 않는다(덮어쓰기 회귀)', async () => {
      mountEditor([{ type: 'image', layout: 'individual', images: [img('a')] }])
      await ready()
      const editor = editorOf()
      editor.commands.setNodeSelection(0)
      await wait()
      btn('동영상').click()
      await wait()
      const input = target.querySelector<HTMLTextAreaElement>('textarea[aria-label="유튜브 주소 또는 퍼가기 코드"]')!
      input.value = 'https://youtu.be/dQw4w9WgXcQ'
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await wait()
      target.querySelector<HTMLFormElement>('.rc-sheet form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await wait()
      expect(groups(editor)).toHaveLength(1)
      expect(editor.getJSON().content?.some((n) => n.type === 'youtubeEmbed')).toBe(true)
    })

    it('묶음 나누기·합치기: 한 장씩 나뉘고, 바로 다음 묶음과 다시 합쳐진다', async () => {
      mountEditor([{ type: 'image', layout: 'collage', images: [img('a'), img('b'), img('c')] }])
      await ready()
      const editor = editorOf()
      editor.commands.setNodeSelection(0)
      await wait()
      ctxBtn('묶음 나누기').click()
      await wait()
      expect(groups(editor).map((g) => g.images.length)).toEqual([1, 1, 1])
      editor.commands.setNodeSelection(0)
      await wait()
      expect(ctxBtn('다음 묶음과 합치기').disabled).toBe(false)
      ctxBtn('다음 묶음과 합치기').click()
      await wait()
      expect(groups(editor).map((g) => g.images.map((i) => i.alt))).toEqual([['a', 'b'], ['c']])
    })

    it('대표 이미지는 문서 전체에서 1장만 유지되고, 합칠 때도 중복되지 않는다', async () => {
      mountEditor([
        { type: 'image', layout: 'individual', images: [img('a', { isHead: true })] },
        { type: 'image', layout: 'individual', images: [img('b')] },
      ])
      await ready()
      const editor = editorOf()
      editor.commands.setNodeSelection(editor.state.doc.firstChild!.nodeSize)
      await wait()
      ctxBtn('대표 지정').click()
      await wait()
      const heads = groups(editor).flatMap((g) => g.images).filter((i) => i.isHead)
      expect(heads.map((i) => i.alt)).toEqual(['b'])
      editor.commands.setNodeSelection(0)
      await wait()
      ctxBtn('다음 묶음과 합치기').click()
      await wait()
      expect(groups(editor).flatMap((g) => g.images).filter((i) => i.isHead)).toHaveLength(1)
    })

    it('사진 설명(alt) 편집과 앞으로·뒤로 순서 변경이 저장 형식에 반영된다', async () => {
      mountEditor([{ type: 'image', layout: 'slide', images: [img('a'), img('b'), img('c')] }])
      await ready()
      const editor = editorOf()
      editor.commands.setNodeSelection(0)
      await wait()
      ctxBtn('뒤로').click() // 활성 사진 0 → 뒤로: a와 b 교환
      await wait()
      expect(groups(editor)[0].images.map((i) => i.alt)).toEqual(['b', 'a', 'c'])
      ctxBtn('사진 설명(대체 텍스트)').click()
      await wait()
      const input = target.querySelector<HTMLInputElement>('input[aria-label="사진 설명"]')!
      input.value = '새 설명'
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await wait()
      target.querySelector<HTMLFormElement>('.rc-sheet form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await wait(350)
      expect(groups(editor)[0].images.some((i) => i.alt === '새 설명')).toBe(true)
      const out = api.flush()
      expect(out.ok).toBe(true)
      const saved = out.blocks.find((b) => b.type === 'image') as { images: { alt: string }[] }
      expect(saved.images).toHaveLength(3)
    })

    function stubFigRects(editor: import('@tiptap/core').Editor) {
      const dom = editor.view.nodeDOM(0) as HTMLElement
      const figs = Array.from(dom.querySelectorAll<HTMLElement>('figure.rc-fig'))
      figs.forEach((f, i) => {
        f.getBoundingClientRect = () => ({ left: i * 100, right: i * 100 + 100, top: 0, bottom: 100, width: 100, height: 100, x: i * 100, y: 0, toJSON: () => ({}) }) as DOMRect
      })
      return figs
    }
    const ptr = (type: string, x: number, y = 50) => new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })

    it('선택된 묶음의 사진을 끌어 놓으면 순서가 바뀌고 저장 형식에 반영된다', async () => {
      mountEditor([{ type: 'image', layout: 'collage', images: [img('a'), img('b'), img('c')] }])
      await ready()
      const editor = editorOf()
      editor.commands.setNodeSelection(0)
      await wait()
      const figs = stubFigRects(editor)
      const down = ptr('pointerdown', 50)
      figs[0].dispatchEvent(down)
      expect(down.defaultPrevented).toBe(true) // PM 노드 드래그가 시작되지 않게 막힘
      window.dispatchEvent(ptr('pointermove', 150))
      window.dispatchEvent(ptr('pointermove', 250)) // c 위
      expect(figs[2].classList.contains('rc-fig-drop')).toBe(true)
      expect(figs[0].classList.contains('rc-fig-dragging')).toBe(true)
      window.dispatchEvent(ptr('pointerup', 250))
      await wait(350)
      expect(groups(editor)[0].images.map((i) => i.alt)).toEqual(['b', 'c', 'a'])
      expect(target.querySelector('.rc-fig-dragging, .rc-fig-drop')).toBeNull()
      const saved = api.flush().blocks.find((b) => b.type === 'image') as { images: { alt: string }[] }
      expect(saved.images.map((i) => i.alt)).toEqual(['b', 'c', 'a'])
    })

    it('조금만 움직이거나 Esc를 누르면 순서가 바뀌지 않는다', async () => {
      mountEditor([{ type: 'image', layout: 'collage', images: [img('a'), img('b')] }])
      await ready()
      const editor = editorOf()
      editor.commands.setNodeSelection(0)
      await wait()
      const figs = stubFigRects(editor)
      figs[0].dispatchEvent(ptr('pointerdown', 50))
      window.dispatchEvent(ptr('pointermove', 52)) // 임계값(6px) 미만
      window.dispatchEvent(ptr('pointerup', 52))
      await wait()
      expect(groups(editor)[0].images.map((i) => i.alt)).toEqual(['a', 'b'])

      figs[0].dispatchEvent(ptr('pointerdown', 50))
      window.dispatchEvent(ptr('pointermove', 150))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      window.dispatchEvent(ptr('pointerup', 150))
      await wait()
      expect(groups(editor)[0].images.map((i) => i.alt)).toEqual(['a', 'b'])
    })

    it('선택되지 않은 묶음이나 사진 1장짜리 묶음에서는 끌기를 가로채지 않는다', async () => {
      mountEditor([{ type: 'image', layout: 'individual', images: [img('a')] }])
      await ready()
      const editor = editorOf()
      editor.commands.setNodeSelection(0)
      await wait()
      const figs = stubFigRects(editor)
      const down = ptr('pointerdown', 50)
      figs[0].dispatchEvent(down)
      expect(down.defaultPrevented).toBe(false)
    })

    it('개별사진 묶음(여러 장)은 사진 끌기를 가로채지 않는다 — 블록 통째로 위아래 이동할 수 있어야 한다', async () => {
      mountEditor([{ type: 'image', layout: 'individual', images: [img('a'), img('b'), img('c')] }])
      await ready()
      const editor = editorOf()
      editor.commands.setNodeSelection(0)
      await wait()
      const figs = stubFigRects(editor)
      const down = ptr('pointerdown', 50)
      figs[0].dispatchEvent(down)
      expect(down.defaultPrevented).toBe(false)
    })

    it('사진 버튼으로 여러 장을 올리면 사진마다 따로 끌어 옮길 수 있는 별도 블록이 된다(소스 가드)', async () => {
      const src = (await import('node:fs')).readFileSync('src/lib/components/editor/RichContentEditor.svelte', 'utf8')
      expect(src).toMatch(/bind:this=\{photoInput\}[^\n]*insertImages\(pickedFiles\(e\), 'each'\)/)
    })

    it('폭은 모서리 점 드래그로, 정렬은 서식 도구줄 정렬 버튼으로 바꾸면 문서와 저장 형식에 반영된다(별도 "사진 크기·정렬" 시트는 없다)', async () => {
      mountEditor([{ type: 'image', layout: 'individual', images: [img('a')], width: 50 }])
      await ready()
      const editor = editorOf()
      editor.commands.setNodeSelection(0)
      await wait()
      expect(target.querySelector('.rc-ctx button[aria-label="사진 크기·정렬"]')).toBeNull() // 중복·충돌 기능이라 제거됨
      const dom = editor.view.nodeDOM(0) as HTMLElement
      dom.getBoundingClientRect = () => ({ left: 200, right: 400, top: 0, bottom: 100, width: 200, height: 100, x: 200, y: 0, toJSON: () => ({}) }) as DOMRect
      editor.commands.setNodeSelection(0) // 선택 갱신으로 손잡이 위치 재측정
      await wait()
      const se = target.querySelector<HTMLElement>('.rc-resize-se')!
      const ev = (type: string, x: number) => new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 50, button: 0 })
      se.dispatchEvent(ev('pointerdown', 400))
      se.dispatchEvent(ev('pointermove', 360)) // 중심(300)에서 60 → 폭 = 2*60/400 = 30%
      se.dispatchEvent(ev('pointerup', 360))
      await wait()
      expect(editor.getJSON().content?.[0].attrs?.width).toBe(30)

      target.querySelector<HTMLButtonElement>('.rc-toolbar-wrap button[aria-label="오른쪽 정렬"]')!.click()
      await wait(350)
      expect(editor.getJSON().content?.[0].attrs?.align).toBe('right')
      const saved = api.flush().blocks.find((b) => b.type === 'image') as { width?: number; align?: string }
      expect(saved.width).toBe(30)
      expect(saved.align).toBe('right')
    })

    it('묶음 나누기·합치기에서 폭·정렬이 유지된다', async () => {
      mountEditor([{ type: 'image', layout: 'collage', images: [img('a'), img('b')], width: 60, align: 'left' }])
      await ready()
      const editor = editorOf()
      editor.commands.setNodeSelection(0)
      await wait()
      ctxBtn('묶음 나누기').click()
      await wait()
      const g = (editor.getJSON().content ?? []).filter((n) => n.type === 'imageGroup')
      expect(g.map((n) => [n.attrs?.width, n.attrs?.align])).toEqual([[60, 'left'], [60, 'left']])
      editor.commands.setNodeSelection(0)
      await wait()
      ctxBtn('다음 묶음과 합치기').click()
      await wait()
      const merged = (editor.getJSON().content ?? []).find((n) => n.type === 'imageGroup')!
      expect([merged.attrs?.width, merged.attrs?.align]).toEqual([60, 'left'])
    })

    it('합치면 30장을 넘을 때는 일부를 자르지 않고 합치기를 거부한다(대표 이미지 유실 방지)', async () => {
      const many = Array.from({ length: 20 }, (_, i) => img(`m${i}`))
      mountEditor([
        { type: 'image', layout: 'individual', images: many },
        { type: 'image', layout: 'individual', images: [...many.slice(0, 10), img('head', { isHead: true }), ...many.slice(10)] },
      ])
      await ready()
      const editor = editorOf()
      editor.commands.setNodeSelection(0)
      await wait()
      ctxBtn('다음 묶음과 합치기').click()
      await wait()
      const gs = groups(editor)
      expect(gs).toHaveLength(2)
      expect(gs[0].images).toHaveLength(20)
      expect(gs[1].images.some((i) => i.isHead)).toBe(true)
    })

    it('끄는 사이 선택이 다른 묶음으로 옮겨가도 끌던 묶음만 순서가 바뀌고 다른 묶음은 그대로다', async () => {
      mountEditor([
        { type: 'image', layout: 'collage', images: [img('a'), img('b'), img('c')] },
        { type: 'image', layout: 'collage', images: [img('x'), img('y')] },
      ])
      await ready()
      const editor = editorOf()
      editor.commands.setNodeSelection(0)
      await wait()
      const figs = stubFigRects(editor)
      figs[0].dispatchEvent(ptr('pointerdown', 50))
      window.dispatchEvent(ptr('pointermove', 150))
      window.dispatchEvent(ptr('pointermove', 250))
      editor.commands.setNodeSelection(editor.state.doc.firstChild!.nodeSize) // 드래그 중 다른 묶음으로 선택 이동
      await wait()
      window.dispatchEvent(ptr('pointerup', 250))
      await wait()
      const gs = groups(editor)
      expect(gs[0].images.map((i) => i.alt)).toEqual(['b', 'c', 'a'])
      expect(gs[1].images.map((i) => i.alt)).toEqual(['x', 'y'])
    })

    it('끄는 도중 끌던 묶음이 지워지면 아무것도 반영하지 않고 오류도 없다', async () => {
      mountEditor([{ type: 'image', layout: 'collage', images: [img('a'), img('b'), img('c')] }])
      await ready()
      const editor = editorOf()
      editor.commands.setNodeSelection(0)
      await wait()
      const figs = stubFigRects(editor)
      figs[0].dispatchEvent(ptr('pointerdown', 50))
      window.dispatchEvent(ptr('pointermove', 150))
      window.dispatchEvent(ptr('pointermove', 250))
      editor.chain().focus().deleteSelection().run()
      await wait()
      window.dispatchEvent(ptr('pointerup', 250))
      await wait()
      expect(groups(editor)).toHaveLength(0)
    })

    it('끄는 도중 앞쪽에 다른 노드가 삽입돼 위치만 밀려도 순서 변경은 정상 반영된다(오탐 방지)', async () => {
      mountEditor([{ type: 'image', layout: 'collage', images: [img('a'), img('b'), img('c')] }])
      await ready()
      const editor = editorOf()
      editor.commands.setNodeSelection(0)
      await wait()
      const figs = stubFigRects(editor)
      figs[0].dispatchEvent(ptr('pointerdown', 50))
      window.dispatchEvent(ptr('pointermove', 150))
      window.dispatchEvent(ptr('pointermove', 250))
      editor.commands.insertContentAt(0, { type: 'paragraph', content: [{ type: 'text', text: '위에 새로 생긴 문단' }] }) // 묶음 위치가 밀림
      await wait()
      expect(editor.state.selection.from).toBeGreaterThan(0)
      window.dispatchEvent(ptr('pointerup', 250))
      await wait()
      expect(groups(editor)[0].images.map((i) => i.alt)).toEqual(['b', 'c', 'a'])
    })

    it('원본 보존 블록은 샌드박스 iframe으로만 미리 보이고, 원본 악성 HTML이 편집 화면 DOM에서 실행·삽입되지 않는다', async () => {
      const evil = '<h4>제목</h4><p>본문 <img src="x" onerror="window.__pwned=1"><script>window.__pwned=2</script></p>'
      mountEditor([{ type: 'text', html: evil }])
      await ready()
      const frame = target.querySelector<HTMLIFrameElement>('.rc-legacy iframe')!
      expect(frame).toBeTruthy()
      expect(frame.getAttribute('sandbox')).toBe('') // allow-scripts 등 허용 토큰 없음
      expect(frame.srcdoc).toContain('window.__pwned=1') // 원본은 그대로(바이트 보존)
      expect(frame.srcdoc).toContain("default-src 'none'") // CSP로 스크립트·네트워크 차단
      expect(target.querySelector('.rc-legacy img, .rc-legacy script')).toBeNull() // 호스트 DOM에는 파싱된 요소가 없다
      expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined()
      expect(api.flush().blocks[0]).toEqual({ type: 'text', html: evil }) // 무변경 저장 = 원본 그대로
    })

    it('원본 보존 블록은 다른 곳을 고쳐도 원본이 한 글자도 바뀌지 않고 저장된다(수정 모드 원본 보존)', async () => {
      const original = '<p>앞<img src="https://x/a.png" alt="a"><font color="#f00">빨강</font><sup>2</sup></p>'
      mountEditor([{ type: 'text', html: original }, { type: 'text', html: '<p>일반 문단</p>' }])
      await ready()
      const editor = editorOf()
      editor.commands.focus('end')
      editor.commands.insertContent('추가')
      await wait(350)
      const out = api.flush().blocks
      expect(out.some((b) => b.type === 'text' && b.html === original)).toBe(true)
    })

    it('CMS 변형: HTML 버튼은 캔버스를 코드 편집 화면으로 바꾸고, 고치지 않고 돌아오면 저장 구성이 원본 그대로다', async () => {
      const original: ContentBlock[] = [
        { type: 'text', html: '<p>앞<img src="https://x/a.png"><font color="#f00">빨강</font></p>' },
        { type: 'html', content: '<div style="display:grid"><img src="data:image/png;base64,AAAA"></div>\n' },
        { type: 'image', layout: 'collage', images: [{ url: 'https://x/1.png', alt: '' }], width: 60 },
        { type: 'divider' },
      ]
      mountEditor(original, { variant: 'cms' })
      await ready()
      expect(target.querySelector('.rc-root')!.getAttribute('data-variant')).toBe('cms')
      btn('코드편집기').click()
      await wait()
      const ta = target.querySelector<HTMLTextAreaElement>('textarea.rc-source')!
      expect(ta).toBeTruthy()
      expect(ta.value).toContain('<!--rc:html-->\n<div style="display:grid">')
      expect(btn('기본편집기').textContent).toContain('기본편집기') // 코드 모드에서는 '기본편집기'로 바뀐다
      btn('기본편집기').click() // 고치지 않고 돌아온다
      await wait()
      expect(target.querySelector('textarea.rc-source')).toBeNull()
      const out = api.flush()
      expect(out.ok).toBe(true)
      expect(JSON.stringify(out.blocks)).toBe(JSON.stringify(original))
    })

    it('CMS 변형: 코드 화면에서 외부 HTML을 붙이면 돌아올 때 원본 보존 블록으로 한 글자도 바뀌지 않고 들어간다', async () => {
      mountEditor([{ type: 'text', html: '<p>본문</p>' }], { variant: 'cms' })
      await ready()
      btn('코드편집기').click()
      await wait()
      const raw = '<div class="gemini"><h4>소제목</h4><p style="color:red">빨강<sup>2</sup></p></div>'
      const ta = target.querySelector<HTMLTextAreaElement>('textarea.rc-source')!
      ta.value = `${raw}\n${ta.value}`
      ta.dispatchEvent(new Event('input', { bubbles: true }))
      await wait()
      const blocks = api.flush().blocks // 코드 화면에서 바로 저장해도 반영된다
      expect(blocks[0]).toEqual({ type: 'html', content: raw })
      expect(blocks.some((b) => b.type === 'text' && b.html.includes('본문'))).toBe(true)
    })

    it('CMS 변형: 코드 형식이 깨진 채 저장하면 저장이 멈추고 reported로 일반 문구 중복을 막는다', async () => {
      mountEditor([{ type: 'text', html: '<p>본문</p>' }], { variant: 'cms' })
      await ready()
      btn('코드편집기').click()
      await wait()
      const ta = target.querySelector<HTMLTextAreaElement>('textarea.rc-source')!
      ta.value += '<!--rc:image {oops}-->\n'
      ta.dispatchEvent(new Event('input', { bubbles: true }))
      await wait()
      const out = api.flush()
      expect(out.ok).toBe(false)
      expect((out as { reported?: boolean }).reported).toBe(true)
    })

    it('CMS 변형: 줄바꿈(CRLF)이 든 기존 블록은 코드 화면에서 다른 블록을 고쳐도 원본 그대로 저장된다', async () => {
      const crlf: ContentBlock = { type: 'html', content: '<div>\r\n줄바꿈</div>' }
      mountEditor([crlf, { type: 'text', html: '<p>본문</p>' }], { variant: 'cms' })
      await ready()
      btn('코드편집기').click()
      await wait()
      const ta = target.querySelector<HTMLTextAreaElement>('textarea.rc-source')!
      ta.value = ta.value.replace('<p>본문</p>', '<p>본문 수정</p>')
      ta.dispatchEvent(new Event('input', { bubbles: true }))
      await wait()
      const out = api.flush().blocks
      expect(out[0]).toEqual(crlf)
      expect(out.some((b) => b.type === 'text' && b.html.includes('본문 수정'))).toBe(true)
    })

    it('CMS 변형: 코드로 바꿀 때 달라질 수 있는 본문은 코드 화면을 열지 않는다(저장 구성 보호)', async () => {
      mountEditor([{ type: 'text', html: '<p>a</p><!--rc:html-->\n<p>b</p>' }], { variant: 'cms' })
      await ready()
      btn('코드편집기').click()
      await wait()
      expect(target.querySelector('textarea.rc-source')).toBeNull()
      expect(api.flush().blocks).toEqual([{ type: 'text', html: '<p>a</p><!--rc:html-->\n<p>b</p>' }])
    })

    it('일반(user) 변형에는 "코드편집기" 버튼이 없다', async () => {
      mountEditor([{ type: 'text', html: '<p>본문</p>' }])
      await ready()
      expect(target.querySelector('button[aria-label="코드편집기"]')).toBeNull()
    })
  })

  describe('읽기 전용(readonly)', () => {
    it('내용은 보이지만 편집 불가·도구 없음·키워드 입력 없음, 저장 요청 시 원본 그대로', async () => {
      const blocks: ContentBlock[] = [{ type: 'text', html: '<p>재고 단위에서 보는 본문</p>' }]
      mountEditor(blocks, { variant: 'cms', readonly: true, keywords: ['태그1'] })
      await ready()
      const pm = target.querySelector<HTMLElement>('.ProseMirror')!
      expect(pm.textContent).toContain('재고 단위에서 보는 본문')
      expect(pm.getAttribute('contenteditable')).toBe('false')
      expect(target.querySelector('.rc-toolbar-wrap')).toBeNull()
      expect(target.querySelector('button[aria-label="굵게"]')).toBeNull()
      expect(target.querySelector('.kw-input')).toBeNull()
      expect(target.querySelector('.kw-del')).toBeNull()
      expect(target.textContent).toContain('태그1')
      const flushed = api.flush()
      expect(flushed.ok).toBe(true)
      expect(flushed.blocks).toEqual(blocks)
    })

    it('읽기 전용에서는 묶음 안 사진 끌어 순서 바꾸기도 막혀 있다(소스 가드)', async () => {
      const src = (await import('node:fs')).readFileSync('src/lib/components/editor/RichContentEditor.svelte', 'utf8')
      expect(src).toMatch(/function onHostPointerDown\(e: PointerEvent\) \{\s*if \(readonly \|\| !editor/)
      expect(src).toMatch(/!d\.moved \|\| d\.to === d\.from \|\| !editor \|\| readonly/)
    })

    it('readonly가 아니면 편집 가능하고 툴바가 있다', async () => {
      mountEditor([{ type: 'text', html: '<p>본문</p>' }], { variant: 'cms' })
      await ready()
      expect(target.querySelector('.ProseMirror')!.getAttribute('contenteditable')).toBe('true')
      expect(target.querySelector('.rc-toolbar-wrap')).toBeTruthy()
    })
  })

  describe('바깥 <form> 안에 놓일 때(상품 신규등록 화면)', () => {
    it('편집기 안 팝오버 폼(유튜브·링크 등)의 submit이 바깥 폼의 제출로 번지지 않는다', async () => {
      const outer = document.createElement('form')
      target.appendChild(outer)
      const inner = document.createElement('div')
      outer.appendChild(inner)
      let outerSubmits = 0
      outer.addEventListener('submit', (e) => { outerSubmits += 1; e.preventDefault() })
      app = mount(RichContentEditor, { target: inner, props: { blocks: [{ type: 'text', html: '<p>본문</p>' }], keywords: [] as string[], variant: 'cms' as const } })
      api = app as unknown as typeof api
      for (let i = 0; i < 250 && !target.querySelector(".ProseMirror"); i++) await wait(20)
      btn('동영상').click()
      await wait()
      const input = target.querySelector<HTMLTextAreaElement>('textarea[aria-label="유튜브 주소 또는 퍼가기 코드"]')!
      input.value = 'https://youtu.be/dQw4w9WgXcQ'
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await wait()
      target.querySelector<HTMLFormElement>('.rc-sheet form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await wait(350)
      expect(api.flush().blocks.some((b) => b.type === 'youtube')).toBe(true) // 편집기 기능은 정상 동작
      expect(outerSubmits).toBe(0) // 바깥 폼(상품 등록)은 제출되지 않는다
    })
  })

  describe('원본 HTML 변환 확인 체크박스', () => {
    it('Enter는 무시되고(바깥 폼 암묵 제출 방지), 다른 키는 막지 않는다', async () => {
      mountEditor([{ type: 'html', content: '<p>가</p><noscript>대체문구</noscript>' }], { variant: 'cms' })
      await ready()
      const pm = target.querySelector<HTMLElement>('.ProseMirror')!
      const editor = (pm as unknown as { editor: import('@tiptap/core').Editor }).editor
      let pos = -1
      editor.state.doc.descendants((n, p) => { if (n.type.name === 'legacyHtml' && pos < 0) pos = p })
      editor.commands.setNodeSelection(pos)
      await wait(50)
      ;[...target.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('새 서식으로 변환'))!.click()
      await wait(300)
      const box = target.querySelector<HTMLInputElement>('.rc-modal input[type=checkbox]')!
      expect(box, '변환하면 내용이 달라지는 원본이라 확인 체크박스가 있어야 한다').toBeTruthy()
      const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
      box.dispatchEvent(enter)
      expect(enter.defaultPrevented).toBe(true)
      const space = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
      box.dispatchEvent(space)
      expect(space.defaultPrevented).toBe(false)
    })
  })

  describe('코드 붙여넣기(일반 사용자 편집기)', () => {
    function pasteText(plain: string, html = '') {
      const pm = target.querySelector<HTMLElement>('.ProseMirror')!
      const ev = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(ev, 'clipboardData', {
        value: { files: [], getData: (t: string) => (t === 'text/plain' ? plain : t === 'text/html' ? html : '') },
      })
      pm.dispatchEvent(ev)
      return ev
    }
    it('표식 코드를 붙이면 글자 그대로가 아니라 본문(문단·사진 묶음)으로 변환되고, 원본 HTML 블록은 건너뛴다', async () => {
      mountEditor([{ type: 'text', html: '<p></p>' }], { variant: 'user' })
      await ready()
      const code = '<!--rc:text-->\n<p>정말 조항</p>\n<!--rc:image {"layout":"individual","images":[{"alt":"a","url":"https://x/a.png"}]}-->\n<!--rc:html-->\n<div style="display:grid">외부</div>\n'
      const ev = pasteText(code)
      expect(ev.defaultPrevented).toBe(true)
      await wait(350)
      const out = api.flush().blocks
      expect(out.some((b) => b.type === 'text' && b.html.includes('정말 조항'))).toBe(true)
      expect(out.some((b) => b.type === 'image')).toBe(true)
      expect(out.some((b) => b.type === 'html')).toBe(false)
      expect(JSON.stringify(out)).not.toContain('rc:text')
    })
    it('원본 HTML 블록은 글자·글자 서식·사진으로 변환돼 들어가고 배치는 빠진다(저장 구성에 html 블록이 없다)', async () => {
      mountEditor([{ type: 'text', html: '<p></p>' }], { variant: 'user' })
      await ready()
      const code = '<!--rc:html-->\n<link rel="stylesheet" href="https://f"><div style="display:grid"><h1>제목</h1><p style="text-align:center"><span style="color:#f00"><strong>빨강</strong></span> 본문</p><img src="https://x/a.png" alt="A"></div>\n'
      const ev = pasteText(code)
      expect(ev.defaultPrevented).toBe(true)
      await wait(500)
      const out = api.flush().blocks
      expect(out.some((b) => b.type === 'html')).toBe(false)
      const text = out.filter((b) => b.type === 'text').map((b) => (b as { html: string }).html).join('')
      expect(text).toContain('제목')
      expect(text).toContain('color: rgb(255, 0, 0)') // 글자색 서식 유지(저장 형식은 rgb)
      expect(text).toContain('빨강')
      expect(out.some((b) => b.type === 'image' && b.images[0]?.url === 'https://x/a.png')).toBe(true)
      expect(JSON.stringify(out)).not.toContain('display:grid')
    })
    it('관리자(allowRawHtml): 원본 HTML 블록이 변환 없이 원본 그대로(배치·스타일·사진 주소 포함) 저장 구성의 text 블록으로 들어간다', async () => {
      mountEditor([{ type: 'text', html: '<p></p>' }], { variant: 'user', allowRawHtml: true })
      await ready()
      const code = '<!--rc:html-->\n<link rel="stylesheet" href="https://f"><div style="display:grid;gap:8px"><h1 style="font-size:35px">제목</h1><img src="https://x/a.png" alt="A"><script>alert(1)</script></div>\n'
      const ev = pasteText(code)
      expect(ev.defaultPrevented).toBe(true)
      await wait(500)
      const out = api.flush().blocks
      const raw = out.filter((b) => b.type === 'text').map((b) => (b as { html: string }).html).join('')
      expect(raw).toContain('display:grid')
      expect(raw).toContain('font-size:35px')
      expect(raw).toContain('https://x/a.png')
      expect(raw).not.toMatch(/script|<link/)
      expect(out.some((b) => b.type === 'html')).toBe(false)
    })
    it('일반 글자·HTML 붙여넣기는 건드리지 않는다', async () => {
      mountEditor([{ type: 'text', html: '<p></p>' }], { variant: 'user' })
      await ready()
      pasteText('그냥 글자')
      await wait(350)
      expect(JSON.stringify(api.flush().blocks)).toContain('그냥 글자')
      pasteText('<!--rc:text-->\n<p>서식째</p>', '<p>서식째</p>') // 서식째 복사는 기존 경로(표식 변환 안 함)
      await wait(350)
      const out = JSON.stringify(api.flush().blocks)
      expect(out).toContain('서식째') // HTML이 함께 담긴 붙여넣기는 HTML 쪽이 쓰이는 기존 동작 그대로(표식 변환 경로를 타지 않는다)
    })
  })

  describe('도구 버튼 이름 말풍선', () => {
    const fire = (el: Element, type: string, pointerType: string) => {
      const ev = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(ev, 'pointerType', { value: pointerType })
      el.dispatchEvent(ev)
    }
    it('아이콘만 있는 도구 버튼에 마우스를 올리면 기능 이름 말풍선이 뜨고, 벗어나면 사라진다(기본 title 은 옮겨져 이중 표시가 없다)', async () => {
      mountEditor([{ type: 'text', html: '<p>본문</p>' }])
      await ready()
      const bold = btn('굵게')
      fire(bold, 'pointerover', 'mouse')
      await wait()
      expect(target.querySelector('.rc-tip')?.textContent).toContain('굵게')
      expect(bold.hasAttribute('title')).toBe(false)
      fire(bold, 'pointerout', 'mouse')
      await wait()
      expect(target.querySelector('.rc-tip')).toBeNull()
    })
    it('말풍선 상태는 브라우저 이벤트 안에서 바로 쓰지 않고 한 틱 뒤에 반영한다(이벤트 도중 상태 쓰기 오류 방지)', async () => {
      mountEditor([{ type: 'text', html: '<p>본문</p>' }])
      await ready()
      const bold = btn('굵게')
      fire(bold, 'pointerover', 'mouse')
      expect(target.querySelector('.rc-tip')).toBeNull() // 이벤트가 끝나기 전에는 상태가 바뀌지 않는다
      await wait()
      expect(target.querySelector('.rc-tip')).toBeTruthy()
      // 편집기 안 어디서든 focusout 이 와도 오류 없이 말풍선만 정리된다
      target.querySelector('.rc-root')!.dispatchEvent(new Event('focusout', { bubbles: true }))
      await wait()
      expect(target.querySelector('.rc-tip')).toBeNull()
    })
    it('글자로 이름이 보이는 버튼(사진)은 말풍선이 필요 없다', async () => {
      mountEditor([{ type: 'text', html: '<p>본문</p>' }])
      await ready()
      fire(btn('사진'), 'pointerover', 'mouse')
      await wait()
      expect(target.querySelector('.rc-tip')).toBeNull()
    })
    it('터치로 누르면 이름 말풍선이 잠시 뜨고 자동으로 사라진다. 사진 선택 도구줄의 대표 지정에도 뜬다', async () => {
      mountEditor([{ type: 'image', layout: 'individual', images: [{ url: 'https://x/a.webp', alt: 'a' }] }])
      await ready()
      const editor = (target.querySelector<HTMLElement>('.ProseMirror') as unknown as { editor: import('@tiptap/core').Editor }).editor
      editor.commands.setNodeSelection(0)
      await wait()
      const head = target.querySelector<HTMLButtonElement>('.rc-ctx button[aria-label="대표 지정"]')!
      fire(head, 'pointerdown', 'touch')
      await wait()
      expect(target.querySelector('.rc-tip')?.textContent).toContain('대표 지정')
    })
  })

  describe('도구 버튼 이름 말풍선 — 잔상·가장자리 보정', () => {
    const fire = (el: Element, type: string, pointerType: string) => {
      const ev = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(ev, 'pointerType', { value: pointerType })
      el.dispatchEvent(ev)
    }
    it('마우스를 올린 채 도구줄이 사라지면(사진 선택 해제) 말풍선도 함께 사라진다', async () => {
      mountEditor([{ type: 'image', layout: 'individual', images: [{ url: 'https://x/a.webp', alt: 'a' }] }])
      await ready()
      const editor = (target.querySelector<HTMLElement>('.ProseMirror') as unknown as { editor: import('@tiptap/core').Editor }).editor
      editor.commands.setNodeSelection(0)
      await wait()
      fire(target.querySelector('.rc-ctx button[aria-label="대표 지정"]')!, 'pointerover', 'mouse')
      await wait()
      expect(target.querySelector('.rc-tip')).toBeTruthy()
      editor.commands.setTextSelection(editor.state.doc.content.size - 1) // 선택 해제 → 도구줄 제거(버튼에는 pointerout 이 오지 않는다)
      await wait()
      expect(target.querySelector('.rc-ctx')).toBeNull()
      expect(target.querySelector('.rc-tip')).toBeNull()
    })
    it('화면 맨 왼쪽 버튼의 말풍선은 폭의 절반만큼 안쪽으로 보정돼 화면 밖으로 잘리지 않는다', async () => {
      const desc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
      Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { return (this as HTMLElement).classList.contains('rc-tip') ? 100 : 0 } })
      try {
        mountEditor([{ type: 'text', html: '<p>본문</p>' }])
        await ready()
        const bold = btn('굵게')
        bold.getBoundingClientRect = () => ({ left: 0, right: 10, top: 200, bottom: 230, width: 10, height: 30, x: 0, y: 200, toJSON: () => ({}) })
        fire(bold, 'pointerover', 'mouse')
        await wait(80)
        const left = parseFloat((target.querySelector<HTMLElement>('.rc-tip')!).style.left)
        expect(left).toBeGreaterThanOrEqual(58) // 8px 여백 + 말풍선 폭 100px 의 절반
      } finally {
        if (desc) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', desc)
        else delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetWidth
      }
    })
  })

  describe('대표 이미지 지정 — 말풍선(마우스·터치)과 함께 써도 정상 동작', () => {
    const fire = (el: Element, type: string, pointerType: string) => {
      const ev = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(ev, 'pointerType', { value: pointerType })
      el.dispatchEvent(ev)
    }
    it('올림·터치 직후 눌러도 대표가 한 장만 지정·해제되고 저장 구성에 isHead 가 그대로 반영된다', async () => {
      mountEditor([
        { type: 'image', layout: 'individual', images: [{ url: 'https://x/a.webp', alt: 'a' }], width: 50, align: 'left' },
        { type: 'image', layout: 'individual', images: [{ url: 'https://x/b.webp', alt: 'b', isHead: true }] },
      ])
      await ready()
      const editor = (target.querySelector<HTMLElement>('.ProseMirror') as unknown as { editor: import('@tiptap/core').Editor }).editor
      editor.commands.setNodeSelection(0)
      await wait()
      const ctx = (label: string) => target.querySelector<HTMLButtonElement>(`.rc-ctx button[aria-label="${label}"]`)!
      const heads = () => api.flush().blocks.flatMap((b) => (b.type === 'image' ? b.images : [])).filter((i) => i.isHead).map((i) => i.alt)

      fire(ctx('대표 지정'), 'pointerover', 'mouse') // 말풍선이 title 을 data-tip 으로 옮긴 뒤에도
      await wait()
      expect(target.querySelector('.rc-tip')?.textContent).toBe('대표 지정')
      ctx('대표 지정').click()
      await wait(350)
      expect(heads()).toEqual(['a']) // 기존 대표(b)는 해제되고 a 한 장만 대표

      fire(ctx('대표 해제'), 'pointerdown', 'touch') // 터치 직후에도 라벨이 '대표 해제'로 바뀌어 있고
      await wait()
      expect(target.querySelector('.rc-tip')?.textContent).toBe('대표 해제')
      ctx('대표 해제').click()
      await wait(350)
      expect(heads()).toEqual([])
    })
  })

  describe('미리보기 버튼', () => {
    it('previewHref가 있으면 삽입 도구줄 오른쪽 끝에 생기고 누르면 새 창으로 연다', async () => {
      const opened: unknown[][] = []
      const orig = window.open
      window.open = ((...a: unknown[]) => { opened.push(a); return null }) as typeof window.open
      try {
        mountEditor([{ type: 'text', html: '<p>가</p>' }], { variant: 'cms', previewHref: '/products/abc' })
        await ready()
        const btns = [...target.querySelectorAll<HTMLButtonElement>('.rc-toolbar-ins button')]
        expect(btns[btns.length - 1].textContent).toContain('미리보기')
        btns[btns.length - 1].click()
        expect(opened[0]?.[0]).toBe('/products/abc')
        expect(opened[0]?.[1]).toBe('_blank')
      } finally {
        window.open = orig
      }
    })
    it('previewHref가 없으면 버튼이 없다', async () => {
      mountEditor([{ type: 'text', html: '<p>가</p>' }], { variant: 'cms' })
      await ready()
      expect([...target.querySelectorAll('button')].some((b) => b.textContent?.includes('미리보기'))).toBe(false)
    })
  })

  describe('원본 HTML 변환 — 옮길 수 없는 요소 손실 경고', () => {
    async function openConvert(content: string) {
      mountEditor([{ type: 'html', content }], { variant: 'cms' })
      await ready()
      const pm = target.querySelector<HTMLElement>('.ProseMirror')!
      const editor = (pm as unknown as { editor: import('@tiptap/core').Editor }).editor
      let pos = -1
      editor.state.doc.descendants((n, p) => { if (n.type.name === 'legacyHtml' && pos < 0) pos = p })
      editor.commands.setNodeSelection(pos)
      await wait(50)
      ;[...target.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('새 서식으로 변환'))!.click()
      await wait(300)
      return editor
    }

    it('옮길 수 없는 요소(SVG·일반 동영상)가 사라지면 경고를 보이고 확인 체크 전에는 변환 적용이 막힌다', async () => {
      await openConvert('<div><h1>제목</h1><svg width="10" height="10"></svg><video src="https://x.test/v.mp4"></video></div>')
      const warn = target.querySelector('.rc-modal .rc-err')
      expect(warn?.textContent).toContain('이미지·동영상 2개가 사라져요')
      const apply = [...target.querySelectorAll<HTMLButtonElement>('.rc-modal button')].find((b) => b.textContent?.includes('변환 적용'))!
      expect(apply.disabled).toBe(true)
      target.querySelector<HTMLInputElement>('.rc-modal input[type=checkbox]')!.click()
      await wait(50)
      expect(apply.disabled).toBe(false)
    })

    it('사진(https)·유튜브는 변환해도 보존되므로 경고 없이 바로 적용되고 사진 묶음·동영상 블록이 된다', async () => {
      const editor = await openConvert('<div><h1>제목</h1><p><img src="https://x.test/a.png"></p><iframe src="https://www.youtube.com/embed/abcdefghijk"></iframe></div>')
      expect(target.querySelector('.rc-modal .rc-err')).toBeNull()
      const apply = [...target.querySelectorAll<HTMLButtonElement>('.rc-modal button')].find((b) => b.textContent?.includes('변환 적용'))!
      expect(apply.disabled).toBe(false)
      apply.click()
      await wait(100)
      const types = (editor.getJSON().content ?? []).map((n) => n.type)
      expect(types).toContain('imageGroup')
      expect(types).toContain('youtubeEmbed')
      expect(types).not.toContain('legacyHtml')
    })
  })

  describe('외부 HTML 코드 붙여넣기 — 유튜브·사진 보존(CMS 편집기)', () => {
    const CODE = '<div style="max-width:860px"><div class="a"><p>위 글</p></div><div class="v"><iframe src="https://www.youtube-nocookie.com/embed/adwy3x95akc?rel=0"></iframe></div><div class="b"><p>아래 글</p><img src="https://x.test/a.png" alt="a"></div></div>'

    function fakeUpload() {
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        if (String(url).includes('/api/cms/upload')) return new Response(JSON.stringify({ largeUrl: 'https://cdn.test/up.webp' }), { status: 200, headers: { 'content-type': 'application/json' } })
        return new Response('{}', { status: 404 })
      }))
    }

    it('캔버스: HTML 코드를 붙이면 글자 그대로가 아니라 원본 보존 + 유튜브 동영상 블록으로 들어간다', async () => {
      mountEditor([{ type: 'text', html: '<p></p>' }], { variant: 'cms' })
      await ready()
      const pm = target.querySelector<HTMLElement>('.ProseMirror')!
      const ev = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(ev, 'clipboardData', { value: { files: [], getData: (t: string) => (t === 'text/plain' ? CODE : '') } })
      pm.dispatchEvent(ev)
      expect(ev.defaultPrevented).toBe(true)
      await wait(500)
      const out = api.flush().blocks
      const yt = out.find((b) => b.type === 'youtube') as { videoId: string } | undefined
      expect(yt?.videoId).toBe('adwy3x95akc')
      const raw = out.filter((b) => b.type === 'text').map((b) => (b as { html: string }).html).join('')
      expect(raw).toContain('위 글')
      expect(raw).toContain('아래 글')
      expect(raw).toContain('https://x.test/a.png')
      expect(raw).not.toContain('<iframe')
      expect(raw).not.toContain('&lt;div') // 코드가 글자로 찍히지 않는다
    })

    it('코드편집기: 입력칸에 HTML 코드를 붙이면 유튜브는 표식 블록, 코드 안 base64 사진은 업로드된 https 주소로 바뀐다', async () => {
      fakeUpload()
      mountEditor([{ type: 'text', html: '<p>기존</p>' }], { variant: 'cms' })
      await ready()
      ;(target.querySelector('button[aria-label="코드편집기"]') as HTMLButtonElement).click()
      await wait(100)
      const ta = target.querySelector<HTMLTextAreaElement>('.rc-source')!
      ta.setSelectionRange(ta.value.length, ta.value.length)
      const code = CODE.replace('https://x.test/a.png', `data:image/png;base64,${'A'.repeat(300)}`)
      const ev = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(ev, 'clipboardData', { value: { files: [], getData: (t: string) => (t === 'text/plain' ? code : '') } })
      ta.dispatchEvent(ev)
      expect(ev.defaultPrevented).toBe(true)
      await wait(600)
      expect(ta.value).toContain('<!--rc:youtube')
      expect(ta.value).toContain('adwy3x95akc')
      expect(ta.value).toContain('https://cdn.test/up.webp')
      expect(ta.value).not.toContain('base64')
      expect(ta.value).not.toContain('<iframe')
      // 코드 화면에서 나오면 저장 구성에 유튜브 블록이 생긴다
      ;(target.querySelector('button[aria-label="기본편집기"]') as HTMLButtonElement).click()
      await wait(150)
      const out = api.flush().blocks
      expect(out.some((b) => b.type === 'youtube')).toBe(true)
      expect(JSON.stringify(out)).toContain('기존')
    })

    it('코드편집기: 표식 코드에 든 원본 HTML 블록의 유튜브 iframe·base64 사진도 같은 변환을 거친다', async () => {
      fakeUpload()
      mountEditor([{ type: 'text', html: '<p>기존</p>' }], { variant: 'cms' })
      await ready()
      ;(target.querySelector('button[aria-label="코드편집기"]') as HTMLButtonElement).click()
      await wait(100)
      const ta = target.querySelector<HTMLTextAreaElement>('.rc-source')!
      ta.setSelectionRange(ta.value.length, ta.value.length)
      const code = `<!--rc:text-->\n<p>안내</p>\n<!--rc:html-->\n<div><p>본문</p><iframe src="https://www.youtube-nocookie.com/embed/adwy3x95akc"></iframe><img src="data:image/png;base64,${'B'.repeat(300)}"></div>\n`
      const ev = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(ev, 'clipboardData', { value: { files: [], getData: (t: string) => (t === 'text/plain' ? code : '') } })
      ta.dispatchEvent(ev)
      expect(ev.defaultPrevented).toBe(true)
      await wait(600)
      expect(ta.value).toContain('<!--rc:youtube')
      expect(ta.value).toContain('https://cdn.test/up.webp')
      expect(ta.value).not.toContain('<iframe')
      expect(ta.value).not.toContain('base64')
    })

    it('코드편집기: iframe·base64 가 없는 표식 코드는 기본 붙여넣기 그대로 둔다', async () => {
      mountEditor([{ type: 'text', html: '<p>기존</p>' }], { variant: 'cms' })
      await ready()
      ;(target.querySelector('button[aria-label="코드편집기"]') as HTMLButtonElement).click()
      await wait(100)
      const ta = target.querySelector<HTMLTextAreaElement>('.rc-source')!
      const ev = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(ev, 'clipboardData', { value: { files: [], getData: (t: string) => (t === 'text/plain' ? '<!--rc:text-->\n<p>평범한 표식 코드</p>\n' : '') } })
      ta.dispatchEvent(ev)
      expect(ev.defaultPrevented).toBe(false)
    })

    it('코드편집기: HTML 코드가 아닌 글자 붙여넣기는 건드리지 않는다', async () => {
      mountEditor([{ type: 'text', html: '<p>기존</p>' }], { variant: 'cms' })
      await ready()
      ;(target.querySelector('button[aria-label="코드편집기"]') as HTMLButtonElement).click()
      await wait(100)
      const ta = target.querySelector<HTMLTextAreaElement>('.rc-source')!
      const ev = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(ev, 'clipboardData', { value: { files: [], getData: (t: string) => (t === 'text/plain' ? '그냥 글자' : '') } })
      ta.dispatchEvent(ev)
      expect(ev.defaultPrevented).toBe(false)
    })
  })

  describe('base64 사진 접어 보기 — 원본 HTML 편집·코드편집기', () => {
    const BIG = `data:image/png;base64,${'A'.repeat(600)}`
    const html = `<div><p>원본글</p><img src="${BIG}" alt="x"></div>`

    it('원본 HTML 편집 창은 긴 base64 를 rc-img:1 로 접어 보여주고, 적용하면 원래 주소로 저장한다', async () => {
      mountEditor([{ type: 'html', content: html }], { variant: 'cms' })
      await ready()
      const pm = target.querySelector<HTMLElement>('.ProseMirror')!
      const editor = (pm as unknown as { editor: import('@tiptap/core').Editor }).editor
      editor.commands.setNodeSelection(0)
      await wait(50)
      ;[...target.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('원본 HTML 편집'))!.click()
      await wait(100)
      const ta = target.querySelector<HTMLTextAreaElement>('.rc-modal .rc-textarea')!
      expect(ta.value).toContain('rc-img:1')
      expect(ta.value).not.toContain('base64')
      ta.value = ta.value.replace('원본글', '수정글')
      ta.dispatchEvent(new Event('input', { bubbles: true }))
      await wait(30)
      ;[...target.querySelectorAll<HTMLButtonElement>('.rc-modal button')].find((b) => b.textContent === '적용')!.click()
      await wait(100)
      const out = api.flush()
      expect(out.ok).toBe(true)
      expect(out.blocks[0]).toEqual({ type: 'html', content: `<div><p>수정글</p><img src="${BIG}" alt="x"></div>` })
    })

    it('코드편집기는 base64 를 접어 보여주고, 고치지 않고 나오면 저장 구성이 그대로이며, 글자만 고쳐도 사진은 유지된다', async () => {
      const original: ContentBlock[] = [{ type: 'html', content: html }]
      mountEditor(original, { variant: 'cms' })
      await ready()
      ;(target.querySelector('button[aria-label="코드편집기"]') as HTMLButtonElement).click()
      await wait(100)
      const ta = target.querySelector<HTMLTextAreaElement>('.rc-source')!
      expect(ta.value).toContain('rc-img:1')
      expect(ta.value).not.toContain('base64')
      // 고치지 않고 돌아오기 → 저장 구성 원본 그대로
      ;(target.querySelector('button[aria-label="기본편집기"]') as HTMLButtonElement).click()
      await wait(100)
      expect(api.flush().blocks).toEqual(original)
      // 다시 들어가 글자만 고치기
      ;(target.querySelector('button[aria-label="코드편집기"]') as HTMLButtonElement).click()
      await wait(100)
      const ta2 = target.querySelector<HTMLTextAreaElement>('.rc-source')!
      ta2.value = ta2.value.replace('원본글', '고친글')
      ta2.dispatchEvent(new Event('input', { bubbles: true }))
      await wait(30)
      const out = api.flush()
      expect(out.ok).toBe(true)
      expect(out.blocks).toEqual([{ type: 'html', content: `<div><p>고친글</p><img src="${BIG}" alt="x"></div>` }])
    })
  })

  describe('언마운트 시 대기 중인 입력 보존', () => {
    it('편집 직후(250ms 이내) 편집기가 사라져도 마지막 입력이 바인딩된 blocks에 반영된다', async () => {
      let bound: ContentBlock[] = [{ type: 'text', html: '<p>처음</p>' }]
      const props = {
        get blocks() { return bound },
        set blocks(v: ContentBlock[]) { bound = v },
        keywords: [] as string[],
        variant: 'cms' as const,
      }
      app = mount(RichContentEditor, { target, props })
      api = app as unknown as typeof api
      await ready()
      const pm = target.querySelector<HTMLElement>('.ProseMirror')!
      const editor = (pm as unknown as { editor: import('@tiptap/core').Editor }).editor
      editor.commands.setTextSelection(3)
      editor.commands.insertContent('마지막입력')
      // 디바운스(250ms)가 끝나기 전에 즉시 언마운트 — 탭 전환으로 편집기가 사라지는 상황
      expect(JSON.stringify(bound)).not.toContain('마지막입력')
      unmount(app)
      app = null
      expect(JSON.stringify(bound)).toContain('마지막입력')
    })

    it('flush()로 이미 저장 직렬화한 뒤에는 정리 단계가 같은 내용을 다시 덮어쓰지 않는다', async () => {
      let bound: ContentBlock[] = [{ type: 'text', html: '<p>처음</p>' }]
      const props = {
        get blocks() { return bound },
        set blocks(v: ContentBlock[]) { bound = v },
        keywords: [] as string[],
        variant: 'cms' as const,
      }
      app = mount(RichContentEditor, { target, props })
      api = app as unknown as typeof api
      await ready()
      const pm = target.querySelector<HTMLElement>('.ProseMirror')!
      const editor = (pm as unknown as { editor: import('@tiptap/core').Editor }).editor
      editor.commands.setTextSelection(3)
      editor.commands.insertContent('저장분')
      expect(api.flush().ok).toBe(true) // 저장 직전 반영(대기 타이머 해제)
      const sentinel: ContentBlock[] = [{ type: 'text', html: '<p>서버에서 다시 받은 값</p>' }]
      bound = sentinel // 저장 후 invalidateAll이 서버값으로 재동기화한 상황
      unmount(app)
      app = null
      expect(bound).toBe(sentinel)
    })
  })
  describe('본문 사진 업로드 크기(세로로 긴 사진)', () => {
    const tooBig = () => ({ ...smallResult(), large: new Blob([new Uint8Array(4 * 1024 * 1024 + 1)], { type: 'image/webp' }) })
    const largeMaxCalls = () => resizeSpy.mock.calls.map((c) => c[1]?.largeMax)

    async function pick() {
      const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ largeUrl: 'https://cdn.test/up.webp' }), { status: 200, headers: { 'content-type': 'application/json' } }))
      vi.stubGlobal('fetch', fetchSpy)
      mountEditor([{ type: 'text', html: '<p>가</p>' }])
      await ready()
      const input = target.querySelector<HTMLInputElement>('input[type="file"]')!
      Object.defineProperty(input, 'files', { value: [new File([new Uint8Array(20)], 'a.png', { type: 'image/png' })], configurable: true })
      input.dispatchEvent(new Event('change', { bubbles: true }))
      await wait(600)
      return () => fetchSpy.mock.calls.filter((c) => String((c as unknown[])[0]).includes('/api/cms/upload')).length
    }

    it('상품용 1200×900이 아니라 가로 1200·세로 8000으로 줄여 올린다', async () => {
      const uploads = await pick()
      expect(largeMaxCalls()).toEqual([{ w: 1200, h: 8000 }])
      expect(uploads()).toBe(1)
    })

    it('4MB를 넘으면 다음 단계 크기로 다시 줄인다', async () => {
      resizeSpy.mockImplementationOnce(async () => tooBig())
      const uploads = await pick()
      expect(largeMaxCalls()).toEqual([{ w: 1200, h: 8000 }, { w: 960, h: 6400 }])
      expect(uploads()).toBe(1)
    })

    it('끝까지 줄여도 4MB를 넘으면 올리지 않는다', async () => {
      resizeSpy.mockImplementation(async () => tooBig())
      const uploads = await pick()
      expect(largeMaxCalls()).toHaveLength(5)
      expect(uploads()).toBe(0)
    })
  })
})
