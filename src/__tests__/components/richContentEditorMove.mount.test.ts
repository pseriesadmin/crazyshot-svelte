/**
 * RichContentEditor — 요소 위·아래 이동 버튼 (2026-12-23, Stephen 지시)
 * 사진·표·동영상·구분선·원본 보존 블록 오른쪽의 작은 화살표로 순서를 바꾼다. 글 문단에는 버튼이 없다.
 * 실제 배치(오른쪽 바깥 위치)는 jsdom 이 계산하지 않으므로 e2e·브라우저 확인 몫이다.
 * 실행: npm run test:component
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, unmount, flushSync } from 'svelte'
import RichContentEditor from '$lib/components/editor/RichContentEditor.svelte'
import type { ContentBlock } from '$lib/types/content-editor'

vi.mock('$lib/utils/toast', () => ({ csToast: { warning: vi.fn(), error: vi.fn(), success: vi.fn(), info: vi.fn() } }))

let target: HTMLElement
let app: ReturnType<typeof mount> | null = null
let api: { flush: () => { blocks: ContentBlock[]; ok: boolean } }

async function wait(ms = 0) {
  await new Promise((r) => setTimeout(r, ms))
  flushSync()
}

async function mountEditor(blocks: ContentBlock[], props: Record<string, unknown> = {}) {
  app = mount(RichContentEditor, { target, props: { blocks, keywords: [] as string[], ...props } })
  api = app as unknown as typeof api
  for (let i = 0; i < 250 && !target.querySelector('.ProseMirror'); i++) await wait(20)
  await wait()
  const pm = target.querySelector<HTMLElement>('.ProseMirror')!
  return (pm as unknown as { editor: import('@tiptap/core').Editor }).editor
}

const ups = () => Array.from(target.querySelectorAll<HTMLButtonElement>('button[aria-label="위로 이동"]'))
const downs = () => Array.from(target.querySelectorAll<HTMLButtonElement>('button[aria-label="아래로 이동"]'))

/** 문서 최상위 순서를 짧은 이름으로 — 빈 문단은 뺀다 */
function order(editor: import('@tiptap/core').Editor): string[] {
  const out: string[] = []
  editor.state.doc.forEach((n) => {
    if (n.type.name === 'paragraph') {
      if (n.textContent) out.push(n.textContent)
    } else if (n.type.name === 'imageGroup') out.push(`사진:${(n.attrs.images as { alt: string }[])[0].alt}`)
    else out.push(n.type.name)
  })
  return out
}

const photo = (alt: string): ContentBlock => ({ type: 'image', layout: 'individual', images: [{ url: `https://example.com/${alt}.webp`, alt }] })
const text = (html: string): ContentBlock => ({ type: 'text', html })

const EMPTY_RECT = { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
const EMPTY_RECTS = Object.assign([], { item: () => null }) as unknown as DOMRectList
Range.prototype.getClientRects = () => EMPTY_RECTS
Range.prototype.getBoundingClientRect = () => EMPTY_RECT
Element.prototype.getClientRects = () => EMPTY_RECTS

beforeEach(() => {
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

describe('요소 위·아래 이동 버튼', () => {
  it('글 문단에는 없고 사진·표·구분선에만 붙는다', async () => {
    await mountEditor([text('<p>첫 줄</p>'), photo('A'), text('<table><tbody><tr><td><p>칸</p></td></tr></tbody></table><hr><p>끝</p>')])
    expect(ups()).toHaveLength(3)
    expect(downs()).toHaveLength(3)
  })

  it('위로·아래로 누르면 바로 옆 블록과 자리가 바뀌고 저장 결과에도 반영된다', async () => {
    const editor = await mountEditor([text('<p>첫 줄</p>'), photo('A'), text('<p>끝</p>')])
    ups()[0].click()
    await wait()
    expect(order(editor)).toEqual(['사진:A', '첫 줄', '끝'])
    expect(api.flush().blocks[0].type).toBe('image')
    downs()[0].click()
    await wait()
    downs()[0].click()
    await wait()
    expect(order(editor)).toEqual(['첫 줄', '끝', '사진:A'])
  })

  it('표도 내용 그대로 옮겨지고, 실행취소 한 번으로 되돌아온다', async () => {
    const editor = await mountEditor([photo('A'), text('<table><tbody><tr><td><p>칸</p></td></tr></tbody></table>')])
    ups()[1].click()
    await wait()
    expect(order(editor)).toEqual(['table', '사진:A'])
    expect(editor.getHTML()).toContain('칸')
    editor.commands.undo()
    await wait()
    expect(order(editor)).toEqual(['사진:A', 'table'])
  })

  it('맨 위에서는 위로, 뒤에 빈 줄만 있으면 아래로 버튼이 꺼진다', async () => {
    await mountEditor([photo('A'), photo('B')])
    expect(ups().map((b) => b.disabled)).toEqual([true, false])
    expect(downs().map((b) => b.disabled)).toEqual([false, true])
  })

  it('옮긴 뒤에도 버튼을 이어서 누를 수 있다', async () => {
    const editor = await mountEditor([photo('A'), photo('B'), photo('C')])
    ups()[2].click()
    await wait()
    ups()[1].click()
    await wait()
    expect(order(editor)).toEqual(['사진:C', '사진:A', '사진:B'])
  })

  describe('옮긴 요소를 따라 스크롤', () => {
    /** 최상위 블록이 100px 씩 쌓인 것처럼 위치를 흉내 낸다(jsdom 은 배치를 계산하지 않는다) */
    function fakeLayout() {
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        const parent = this.parentElement
        if (!parent?.classList.contains('ProseMirror')) return EMPTY_RECT
        const top = Array.from(parent.children).indexOf(this) * 100
        return { ...EMPTY_RECT, top, bottom: top + 100, height: 100, right: 300, width: 300 } as DOMRect
      })
    }
    afterEach(() => vi.restoreAllMocks())

    it('옮긴 만큼 화면을 움직여 요소와 버튼이 같은 자리에 남는다', async () => {
      const scrollBy = vi.fn()
      vi.stubGlobal('scrollBy', scrollBy)
      fakeLayout()
      await mountEditor([text('<p>첫 줄</p>'), photo('A'), text('<p>끝</p>')])
      ups()[0].click()
      await wait()
      expect(scrollBy).toHaveBeenCalledWith(0, -100)
      scrollBy.mockClear()
      downs()[0].click()
      await wait()
      expect(scrollBy).toHaveBeenCalledWith(0, 100)
    })

    it('편집기가 스크롤 상자 안에 있으면 그 상자를 움직인다', async () => {
      const scrollBy = vi.fn()
      vi.stubGlobal('scrollBy', scrollBy)
      fakeLayout()
      await mountEditor([text('<p>첫 줄</p>'), photo('A'), text('<p>끝</p>')])
      let y = 500
      target.style.overflowY = 'auto'
      Object.defineProperty(target, 'scrollHeight', { configurable: true, value: 2000 })
      Object.defineProperty(target, 'clientHeight', { configurable: true, value: 600 })
      Object.defineProperty(target, 'scrollTop', { configurable: true, get: () => y, set: (v: number) => (y = v) })
      downs()[0].click()
      await wait()
      expect(y).toBeGreaterThan(500)
    })
  })

  it('읽기 전용에서는 버튼이 없다', async () => {
    await mountEditor([photo('A'), photo('B')], { readonly: true })
    expect(ups()).toHaveLength(0)
  })
})
