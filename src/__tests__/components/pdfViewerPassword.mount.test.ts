// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, unmount, flushSync } from 'svelte'

/**
 * 비밀번호가 걸린 PDF(증명 서류 등)를 공통 뷰어에서 열기 — pdf.js 는 가짜로 대체한다.
 * 실행: npm run test:component
 */
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  GlobalWorkerOptions: {} as Record<string, string>,
  getDocument: () => {
    const doc = {
      numPages: 1,
      getPage: async () => ({
        rotate: 0,
        getViewport: ({ scale }: { scale: number }) => ({ width: 595 * scale, height: 842 * scale }),
        render: () => ({ promise: Promise.resolve(), cancel() {} }),
      }),
      destroy: async () => {},
    }
    let resolve: (d: unknown) => void = () => {}
    const task = {
      onPassword: null as null | ((update: (pw: string) => void, reason: number) => void),
      promise: new Promise((r) => { resolve = r }),
      destroy: async () => {},
    }
    const ask = (reason: number) => task.onPassword?.((pw) => {
      setTimeout(() => (pw === 'secret1' ? resolve(doc) : ask(2)), 0)
    }, reason)
    setTimeout(() => ask(1), 0)
    return task
  },
}))

import PdfViewer from '$lib/components/common/PdfViewer.svelte'

let target: HTMLElement
let app: ReturnType<typeof mount> | null = null

async function until(cond: () => boolean, tries = 60) {
  for (let i = 0; i < tries && !cond(); i++) {
    await new Promise((r) => setTimeout(r, 10))
    flushSync()
  }
  expect(cond()).toBe(true)
}

const input = () => target.querySelector<HTMLInputElement>('input[type="password"]')
function type(value: string) {
  input()!.value = value
  input()!.dispatchEvent(new Event('input', { bubbles: true }))
  flushSync()
}
const submit = () => target.querySelector<HTMLButtonElement>('.pv-pw-btn')!.click()

beforeEach(() => {
  target = document.createElement('div')
  document.body.appendChild(target)
  class Observer { observe() {} unobserve() {} disconnect() {} }
  vi.stubGlobal('IntersectionObserver', Observer)
  vi.stubGlobal('ResizeObserver', Observer)
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, arrayBuffer: async () => new Uint8Array([37, 80, 68, 70]).buffer })))
  Element.prototype.scrollTo = (() => {}) as Element['scrollTo']
  HTMLCanvasElement.prototype.getContext = (() => ({})) as unknown as HTMLCanvasElement['getContext']
  app = mount(PdfViewer, { target, props: { src: '/x.pdf' } })
})

afterEach(() => {
  if (app) unmount(app)
  app = null
  target.remove()
  vi.unstubAllGlobals()
})

describe('PdfViewer — 비밀번호 PDF', () => {
  it('오류 대신 비밀번호 입력칸을 보여 준다', async () => {
    await until(() => !!input())
    expect(target.textContent).not.toContain('불러오지 못했어요')
    expect(target.textContent).not.toContain('틀렸어요')
  })

  it('틀리면 안내 후 다시 입력받고, 맞으면 문서를 연다 — 인쇄 버튼은 숨긴다', async () => {
    await until(() => !!input())
    type('wrong')
    submit()
    await until(() => target.textContent!.includes('비밀번호가 틀렸어요'))
    type('secret1')
    submit()
    await until(() => target.querySelectorAll('[data-page]').length === 1)
    expect(input()).toBeNull()
    expect(target.querySelector('[aria-label="인쇄"]')).toBeNull()
  })

  it('Enter 키로 확인하며, 바깥 폼이 제출되지 않게 막는다', async () => {
    await until(() => !!input())
    type('secret1')
    const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    input()!.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)
    await until(() => target.querySelectorAll('[data-page]').length === 1)
  })

  it('빈 비밀번호는 보내지 않는다', async () => {
    await until(() => !!input())
    submit()
    flushSync()
    expect(input()).toBeTruthy()
    expect(target.textContent).not.toContain('틀렸어요')
  })
})

describe('PdfViewer — 쪽 목록 폭 조절', () => {
  it('손잡이를 화살표 키와 끌기로 조절하며, 최소·최대를 넘지 않는다', async () => {
    await until(() => !!input())
    type('secret1')
    submit()
    await until(() => !!target.querySelector('[role="separator"]'))
    const handle = target.querySelector<HTMLElement>('[role="separator"]')!
    const list = target.querySelector<HTMLElement>('.pv-sidebar')!
    const key = (k: string) => {
      handle.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))
      flushSync()
    }
    const drag = (dx: number) => {
      for (const [type, x] of [['pointerdown', 0], ['pointermove', dx], ['pointerup', dx]] as const) {
        handle.dispatchEvent(new MouseEvent(type, { clientX: x, bubbles: true, cancelable: true }))
      }
      flushSync()
    }
    expect(list.style.width).toBe('152px')
    key('ArrowRight')
    expect(list.style.width).toBe('168px')
    drag(1000)
    expect(list.style.width).toBe('360px')
    drag(-1000)
    expect(list.style.width).toBe('120px')
  })
})
