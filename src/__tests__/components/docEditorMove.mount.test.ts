/**
 * 계약서 문서 편집기(DocEditor) — 요소 위·아래 이동 버튼 (2026-12-23, Stephen 지시)
 * 상품설명 편집기와 같은 규칙: 사진·표·구분선 오른쪽의 작은 화살표로 순서를 바꾼다. 글 문단에는 버튼이 없다.
 * 겹치기(글 위에 띄운) 사진은 자리를 끌어서 정하므로 버튼이 없고, 다른 요소를 옮길 때는 건너뛴다.
 * 실제 배치(오른쪽 바깥 위치)는 jsdom 이 계산하지 않으므로 e2e·브라우저 확인 몫이다.
 * 실행: npm run test:component
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, unmount, flushSync } from 'svelte'
import DocEditor from '$lib/modules/doc-editor/ui/DocEditor.svelte'
import type { Editor, JSONContent } from '@tiptap/core'

let target: HTMLElement
let app: ReturnType<typeof mount> | null = null

async function wait(ms = 0) {
  await new Promise((r) => setTimeout(r, ms))
  flushSync()
}

async function mountEditor(content: JSONContent[], props: Record<string, unknown> = {}): Promise<Editor> {
  app = mount(DocEditor, { target, props: { iconFontUrl: null, initialContent: { type: 'doc', content }, ...props } })
  for (let i = 0; i < 100 && !target.querySelector('.ProseMirror'); i++) await wait(20)
  await wait()
  return (target.querySelector('.ProseMirror') as unknown as { editor: Editor }).editor
}

const ups = () => Array.from(target.querySelectorAll<HTMLButtonElement>('button[aria-label="위로 이동"]'))
const downs = () => Array.from(target.querySelectorAll<HTMLButtonElement>('button[aria-label="아래로 이동"]'))

const text = (t: string): JSONContent => ({ type: 'paragraph', content: [{ type: 'text', text: t }] })
const empty: JSONContent = { type: 'paragraph' }
const photo = (alt: string, attrs: Record<string, unknown> = {}): JSONContent => ({ type: 'image', attrs: { src: `https://example.com/${alt}.webp`, alt, ...attrs } })
const table: JSONContent = { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [text('칸')] }] }] }
const hr: JSONContent = { type: 'horizontalRule' }

/** 문서 최상위 순서를 짧은 이름으로 — 빈 문단은 뺀다 */
function order(editor: Editor): string[] {
  const out: string[] = []
  editor.state.doc.forEach((n) => {
    if (n.type.name === 'paragraph') {
      if (n.textContent) out.push(n.textContent)
    } else if (n.type.name === 'image') out.push(`사진:${n.attrs.alt}`)
    else out.push(n.type.name)
  })
  return out
}

const EMPTY_RECT = { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
const EMPTY_RECTS = Object.assign([], { item: () => null }) as unknown as DOMRectList
Range.prototype.getClientRects = () => EMPTY_RECTS
Range.prototype.getBoundingClientRect = () => EMPTY_RECT
Element.prototype.getClientRects = () => EMPTY_RECTS

/** 요소가 속한 문서 최상위 블록 */
function blockOf(el: Element): Element {
  return el.parentElement && !el.parentElement.classList.contains('ProseMirror') ? blockOf(el.parentElement) : el
}

beforeEach(() => {
  target = document.createElement('div')
  document.body.appendChild(target)
})

afterEach(() => {
  if (app) unmount(app)
  app = null
  target.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('계약서 편집기 — 요소 위·아래 이동 버튼', () => {
  it('글 문단에는 없고 사진·표·구분선에만 붙는다', async () => {
    await mountEditor([text('첫 줄'), photo('A'), table, hr, text('끝')])
    expect(ups()).toHaveLength(3)
    expect(downs()).toHaveLength(3)
  })

  it('위로·아래로 누르면 바로 옆 블록과 자리가 바뀌고, 문서 변경이 알려진다', async () => {
    const onchange = vi.fn()
    const editor = await mountEditor([text('첫 줄'), photo('A'), text('끝')], { onchange })
    onchange.mockClear()
    ups()[0].click()
    await wait()
    expect(order(editor)).toEqual(['사진:A', '첫 줄', '끝'])
    expect(onchange).toHaveBeenCalled()
    downs()[0].click()
    await wait()
    downs()[0].click()
    await wait()
    expect(order(editor)).toEqual(['첫 줄', '끝', '사진:A'])
  })

  it('표도 내용 그대로 옮겨지고, 실행취소 한 번으로 되돌아온다', async () => {
    const editor = await mountEditor([photo('A'), table])
    ups()[1].click()
    await wait()
    expect(order(editor)).toEqual(['table', '사진:A'])
    expect(editor.getHTML()).toContain('칸')
    editor.commands.undo()
    await wait()
    expect(order(editor)).toEqual(['사진:A', 'table'])
  })

  it('맨 위에서는 위로, 뒤에 빈 줄만 있으면 아래로 버튼이 꺼진다', async () => {
    await mountEditor([photo('A'), photo('B'), empty])
    expect(ups().map((b) => b.disabled)).toEqual([true, false])
    expect(downs().map((b) => b.disabled)).toEqual([false, true])
  })

  it('겹치기 사진에는 버튼이 없고, 다른 요소를 옮길 때는 건너뛴다', async () => {
    const editor = await mountEditor([text('첫 줄'), photo('도장', { overlay: true, x: 10, y: 10 }), photo('A')])
    expect(ups()).toHaveLength(1)
    ups()[0].click()
    await wait()
    expect(order(editor)).toEqual(['사진:A', '첫 줄', '사진:도장'])
  })

  it('옮긴 뒤에도 버튼을 이어서 누를 수 있다', async () => {
    const editor = await mountEditor([photo('A'), photo('B'), photo('C')])
    ups()[2].click()
    await wait()
    ups()[1].click()
    await wait()
    expect(order(editor)).toEqual(['사진:C', '사진:A', '사진:B'])
  })

  it('옮긴 만큼 스크롤 상자를 움직여 요소가 같은 자리에 남는다', async () => {
    // 최상위 블록이 100px 씩 쌓인 것처럼 위치를 흉내 낸다(jsdom 은 배치를 계산하지 않는다)
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      // 사진은 상자 안의 img 를 재므로, 그 요소가 속한 최상위 블록의 자리를 돌려준다
      const block = blockOf(this)
      const parent = block.parentElement
      if (!parent) return EMPTY_RECT
      const top = Array.from(parent.children).indexOf(block) * 100
      return { ...EMPTY_RECT, top, bottom: top + 100, height: 100, right: 300, width: 300 } as DOMRect
    })
    await mountEditor([text('첫 줄'), photo('A'), text('끝')])
    let y = 500
    target.style.overflowY = 'auto'
    Object.defineProperty(target, 'scrollHeight', { configurable: true, value: 2000 })
    Object.defineProperty(target, 'clientHeight', { configurable: true, value: 600 })
    Object.defineProperty(target, 'scrollTop', { configurable: true, get: () => y, set: (v: number) => (y = v) })
    vi.stubGlobal('scrollBy', vi.fn())
    downs()[0].click()
    await wait()
    expect(y).toBeGreaterThan(500)
  })

  it('읽기 전용에서는 버튼이 없다', async () => {
    await mountEditor([photo('A'), photo('B')], { readonly: true })
    expect(ups()).toHaveLength(0)
  })
})
