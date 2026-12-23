// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, unmount, flushSync } from 'svelte'
import RichContentEditor from '$lib/components/editor/RichContentEditor.svelte'
import ContentBlocksView from '$lib/components/common/ContentBlocksView.svelte'
import { sanitizeContentBlocks } from '$lib/server/sanitizeContentHtml'
import { sanitizeCrazylogBlocks } from '$lib/server/sanitizeCrazylogHtml'
import type { ContentBlock, ImageBlock, TextBlock } from '$lib/types/content-editor'
import { readFileSync } from 'node:fs'

/**
 * RichContentEditor — 링크 도구 (2026-12-23)
 * 배경: 사진을 선택하고 링크를 넣으면 아무 표시 없이 버려졌고, 앞부분(https://)을 뺀 주소는 입력칸이 적용을 막았다.
 * 실행: npm run test:component
 */

const toastSpy = vi.hoisted(() => ({ warning: vi.fn(), error: vi.fn(), success: vi.fn(), info: vi.fn() }))
vi.mock('$lib/utils/toast', () => ({ csToast: toastSpy }))

let target: HTMLElement
let app: ReturnType<typeof mount> | null = null
let api: { flush: () => { blocks: ContentBlock[]; ok: boolean } }

async function wait(ms = 0) {
  await new Promise((r) => setTimeout(r, ms))
  flushSync()
}

async function mountEditor(blocks: ContentBlock[]) {
  app = mount(RichContentEditor, { target, props: { blocks, keywords: [] as string[] } })
  api = app as unknown as typeof api
  for (let i = 0; i < 250 && !target.querySelector('.ProseMirror'); i++) await wait(20)
  const pm = target.querySelector<HTMLElement>('.ProseMirror')!
  return (pm as unknown as { editor: import('@tiptap/core').Editor }).editor
}

function btn(label: string): HTMLButtonElement {
  const el = target.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  expect(el, `버튼 ${label}`).toBeTruthy()
  return el!
}

/** 링크 버튼 → 주소 입력 → 실제 폼 제출(브라우저의 입력값 검사를 거친다) */
async function applyLink(url: string) {
  btn('링크').click()
  await wait()
  const input = target.querySelector<HTMLInputElement>('input[aria-label="링크 주소"]')!
  input.value = url
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await wait()
  input.closest('form')!.requestSubmit()
  await wait()
}

const EMPTY_RECT = { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
const EMPTY_RECTS = Object.assign([], { item: () => null }) as unknown as DOMRectList
Range.prototype.getClientRects = () => EMPTY_RECTS
Range.prototype.getBoundingClientRect = () => EMPTY_RECT
Element.prototype.getClientRects = () => EMPTY_RECTS

beforeEach(() => {
  Object.values(toastSpy).forEach((f) => f.mockReset())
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

const PHOTO = { url: 'https://example.com/a.webp', alt: '사진' }
const photoBlock = (): ContentBlock => ({ type: 'image', layout: 'individual', images: [{ ...PHOTO }] })
const savedImage = () => api.flush().blocks.find((b) => b.type === 'image') as ImageBlock
const savedText = () => (api.flush().blocks.find((b) => b.type === 'text') as TextBlock).html

describe('링크 도구', () => {
  it('사진을 선택하고 넣은 링크가 저장 내용에 남는다', async () => {
    const editor = await mountEditor([photoBlock()])
    editor.commands.setNodeSelection(0)
    await wait()
    await applyLink('https://example.com/event')
    expect(savedImage().images[0].href).toBe('https://example.com/event')
  })

  it('https:// 를 빼고 입력해도 링크가 걸린다', async () => {
    const editor = await mountEditor([{ type: 'text', html: '<p>안녕하세요</p>' }])
    editor.commands.setTextSelection({ from: 1, to: 6 })
    await wait()
    await applyLink('naver.com')
    expect(savedText()).toContain('href="https://naver.com"')
  })

  it('글자 링크는 새 탭으로 열리게 저장된다', async () => {
    const editor = await mountEditor([{ type: 'text', html: '<p>안녕하세요</p>' }])
    editor.commands.setTextSelection({ from: 1, to: 6 })
    await wait()
    await applyLink('https://example.com')
    expect(savedText()).toContain('target="_blank"')
  })

  it('글-사진-글을 끌어 선택하면 글자와 사진 모두 링크가 걸린다', async () => {
    const editor = await mountEditor([{ type: 'text', html: '<p>위 글</p>' }, photoBlock(), { type: 'text', html: '<p>아래 글</p>' }])
    editor.commands.setTextSelection({ from: 1, to: editor.state.doc.content.size - 1 })
    await wait()
    await applyLink('https://example.com')
    expect(savedImage().images[0].href).toBe('https://example.com')
    expect(savedText()).toContain('href="https://example.com"')
  })

  it('전체 선택 후에도 사진에 링크가 걸리고, 다시 해제된다', async () => {
    const editor = await mountEditor([{ type: 'text', html: '<p>위 글</p>' }, photoBlock(), { type: 'text', html: '<p>아래 글</p>' }])
    editor.commands.selectAll()
    await wait()
    await applyLink('https://example.com')
    expect(savedImage().images[0].href).toBe('https://example.com')
    editor.commands.selectAll()
    await wait()
    btn('링크').click()
    await wait()
    Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.trim() === '링크 해제')!.click()
    await wait()
    expect(savedImage().images[0].href).toBeUndefined()
  })

  it('사진 링크는 다시 열어도 남고, 링크 해제로 지워진다', async () => {
    const editor = await mountEditor([{ type: 'image', layout: 'individual', images: [{ ...PHOTO, href: 'https://example.com' }] }])
    editor.commands.setNodeSelection(0)
    await wait()
    expect(btn('링크').getAttribute('aria-pressed')).toBe('true')
    btn('링크').click()
    await wait()
    expect(target.querySelector<HTMLInputElement>('input[aria-label="링크 주소"]')!.value).toBe('https://example.com')
    Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.trim() === '링크 해제')!.click()
    await wait()
    expect(savedImage().images[0].href).toBeUndefined()
  })

  it('편집 화면에서 링크가 걸린 사진을 눌러도 다른 곳으로 이동하지 않는다', async () => {
    await mountEditor([{ type: 'image', layout: 'individual', images: [{ ...PHOTO, href: 'https://example.com' }] }])
    const img = target.querySelector<HTMLImageElement>('.ProseMirror figure.rc-fig a img')!
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true })
    img.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)
  })

  it('링크를 걸 수 없는 항목(동영상)은 말없이 버리지 않고 알려준다', async () => {
    const editor = await mountEditor([{ type: 'youtube', videoId: 'dQw4w9WgXcQ', url: 'https://youtu.be/dQw4w9WgXcQ' }])
    editor.commands.setNodeSelection(0)
    await wait()
    btn('링크').click()
    await wait()
    expect(toastSpy.warning).toHaveBeenCalled()
    expect(target.querySelector('input[aria-label="링크 주소"]')).toBeNull()
  })
})

describe('사진 링크 — 고객 화면용 정화', () => {
  const blocks: ContentBlock[] = [
    {
      type: 'image',
      layout: 'collage',
      images: [
        { ...PHOTO, href: 'https://example.com/ok' },
        { ...PHOTO, href: 'javascript:alert(1)' },
      ],
    },
  ]

  it('상품설명: 정상 주소는 남기고 위험한 주소는 지운다', () => {
    const out = sanitizeContentBlocks(blocks)[0] as ImageBlock
    expect(out.images[0].href).toBe('https://example.com/ok')
    expect(out.images[1].href).toBeUndefined()
  })

  it('크레이지로그(회원 작성): 위험한 주소는 지운다', () => {
    const out = (sanitizeCrazylogBlocks(blocks) as ImageBlock[])[0]
    expect(out.images[0].href).toBe('https://example.com/ok')
    expect(out.images[1].href).toBeUndefined()
  })
})

describe('사진 링크 — 고객 화면', () => {
  it('링크 사진은 새 탭 링크로 감싸고, 링크 없는 사진·위험한 주소는 감싸지 않는다', () => {
    app = mount(ContentBlocksView, {
      target,
      props: {
        blocks: [
          {
            type: 'image',
            layout: 'collage',
            images: [{ ...PHOTO, href: 'https://example.com/ok' }, { ...PHOTO }, { ...PHOTO, href: 'javascript:alert(1)' }],
          },
        ],
      },
    })
    flushSync()
    const links = target.querySelectorAll('a')
    expect(links).toHaveLength(1)
    expect(links[0].getAttribute('href')).toBe('https://example.com/ok')
    expect(links[0].getAttribute('target')).toBe('_blank')
    expect(links[0].getAttribute('rel')).toContain('noopener')
    expect(links[0].querySelector('img.cbv-img')).toBeTruthy()
    expect(target.querySelectorAll('img')).toHaveLength(3)
  })
})

describe('링크 도구 — 표 칸·사진만 선택', () => {
  const cellHtml = (n: number) =>
    `<div data-rc-image-group data-layout="individual" data-images='[{"url":"https://example.com/${n}.webp","alt":""}]'></div>`
  const tableBlock: ContentBlock = {
    type: 'text',
    html: `<table><tbody><tr><td>${cellHtml(1)}</td><td>${cellHtml(2)}</td><td>${cellHtml(3)}</td></tr></tbody></table>`,
  }
  const cellHrefs = () => {
    const html = api.flush().blocks.map((b) => (b.type === 'text' ? b.html : '')).join('')
    const doc = new DOMParser().parseFromString(html, 'text/html')
    return Array.from(doc.querySelectorAll('[data-rc-image-group]')).map(
      (el) => (JSON.parse(el.getAttribute('data-images') ?? '[]') as { href?: string }[])[0]?.href ?? null,
    )
  }

  async function selectAllCells(editor: import('@tiptap/core').Editor) {
    const { CellSelection } = await import('@tiptap/pm/tables')
    const cells: number[] = []
    editor.state.doc.descendants((n, pos) => {
      if (n.type.name === 'tableCell') cells.push(pos)
      return true
    })
    editor.view.dispatch(editor.state.tr.setSelection(CellSelection.create(editor.state.doc, cells[0], cells[cells.length - 1])))
    await wait()
  }

  it('사진이 든 칸 여러 개를 선택하면 모든 사진에 걸리고, 모두 해제된다', async () => {
    // 칸을 한 글자라도 고쳐야 저장 형식이 다시 만들어진다
    const editor = await mountEditor([tableBlock])
    await selectAllCells(editor)
    await applyLink('https://example.com/go')
    expect(cellHrefs()).toEqual(['https://example.com/go', 'https://example.com/go', 'https://example.com/go'])
    await selectAllCells(editor)
    btn('링크').click()
    await wait()
    Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.trim() === '링크 해제')!.click()
    await wait()
    expect(cellHrefs()).toEqual([null, null, null])
  })

  it('표 칸 사진의 링크는 다시 불러와도 남는다', async () => {
    const editor = await mountEditor([tableBlock])
    await selectAllCells(editor)
    await applyLink('https://example.com/go')
    const saved = api.flush().blocks
    unmount(app!)
    app = null
    target.innerHTML = ''
    const again = await mountEditor(saved)
    expect(again.getHTML()).toContain('href="https://example.com/go"')
  })

  it('사진만 있는 범위를 선택해 건 링크도 다시 열어 해제할 수 있다', async () => {
    const editor = await mountEditor([photoBlock(), photoBlock()])
    editor.commands.selectAll()
    await wait()
    await applyLink('https://example.com')
    editor.commands.selectAll()
    await wait()
    expect(btn('링크').getAttribute('aria-pressed')).toBe('true')
    btn('링크').click()
    await wait()
    expect(target.querySelector<HTMLInputElement>('input[aria-label="링크 주소"]')!.value).toBe('https://example.com')
    Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.trim() === '링크 해제')!.click()
    await wait()
    expect(api.flush().blocks.filter((b) => b.type === 'image').every((b) => !(b as ImageBlock).images[0].href)).toBe(true)
  })
})

describe('링크 주소 입력값', () => {
  const link = async (input: string) => {
    const editor = await mountEditor([{ type: 'text', html: '<p>안녕하세요</p>' }])
    editor.commands.setTextSelection({ from: 1, to: 6 })
    await wait()
    await applyLink(input)
    return /href="([^"]*)"/.exec(editor.getHTML())?.[1] ?? null
  }

  it.each([
    ['naver.com', 'https://naver.com'],
    ['www.naver.com/event?a=1', 'https://www.naver.com/event?a=1'],
    ['example.com:8080/a', 'https://example.com:8080/a'],
    ['HTTP://Example.com', 'HTTP://Example.com'],
    ['hello@crazyshot.kr', 'mailto:hello@crazyshot.kr'],
    ['010-1234-5678', 'tel:010-1234-5678'],
    ['tel:010-1234-5678', 'tel:010-1234-5678'],
  ])('%s → %s', async (input, expected) => {
    expect(await link(input)).toBe(expected)
  })

  it.each(['/products/abc', '//naver.com', 'www.naver.com 이벤트', 'abc', 'https://', 'https:/naver.com', 'javascript:alert(1)', 'data:text/html,x'])(
    '%s 는 저장하지 않고 알려준다',
    async (input) => {
      expect(await link(input)).toBeNull()
      expect(toastSpy.warning).toHaveBeenCalled()
    },
  )
})

describe('안내·배선', () => {
  it('원본 보존 영역은 말없이 버리지 않고 알려준다', async () => {
    const editor = await mountEditor([{ type: 'html', content: '<div class="x"><img src="https://example.com/a.webp"></div>' }])
    editor.commands.setNodeSelection(0)
    await wait()
    btn('링크').click()
    await wait()
    expect(toastSpy.warning).toHaveBeenCalled()
    expect(target.querySelector('input[aria-label="링크 주소"]')).toBeNull()
  })

  it.each([
    ['src/routes/products/[id]/+page.svelte', 1],
    ['src/routes/subscribe/[planId]/+page.svelte', 1],
    ['src/routes/crazylog/view/[slug]/+page.svelte', 2],
    ['src/routes/help/+page.svelte', 1],
  ])('%s 의 본문 사진은 링크 감싸개를 거친다', (file, count) => {
    const src = readFileSync(file as string, 'utf8')
    expect(src.match(/<ImageLink href=\{img\.href\}[^>]*><img /g) ?? []).toHaveLength(count as number)
  })
})
