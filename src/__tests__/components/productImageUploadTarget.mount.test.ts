// @vitest-environment jsdom
// CMS 상품 상세 이미지 탭 — 업로드 대상 선택(공통/모바일)과 업로드 중 상품 전환 방어 (2026-12-03)
// 패널은 상품 id 로 {#key} 되어 있어 전환하면 이전 패널이 파괴되지만 진행 중인 비동기 작업은 계속 돌고,
// 그때 product prop 을 다시 읽으면 새 상품이 나온다. 저장·업로드 대상은 처음 상품으로 고정돼야 한다.
// 실행: npm run test:component
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { mount, unmount, flushSync } from 'svelte'

const mocks = vi.hoisted(() => ({
  invalidateAll: vi.fn(async () => {}),
  warning: vi.fn(),
  error: vi.fn(),
}))
vi.mock('$env/dynamic/public', () => ({ env: {} }))
vi.mock('$app/navigation', () => ({ goto: vi.fn(), invalidateAll: mocks.invalidateAll, beforeNavigate: vi.fn(), afterNavigate: vi.fn() }))
vi.mock('$app/forms', () => ({ enhance: () => ({ destroy() {} }), applyAction: vi.fn(), deserialize: (t: string) => JSON.parse(t) }))
vi.mock('$lib/utils/toast', () => ({ csToast: { warning: mocks.warning, error: mocks.error, success: vi.fn(), info: vi.fn() } }))
vi.mock('$lib/utils/imageResize', () => ({ resizeProductImage: vi.fn(async () => ({ thumb: new Blob(['t']), large: new Blob(['l']) })) }))

import ProductDetailPanel from '$lib/components/cms/ProductDetailPanel.svelte'

interface Sent { url: string; method: string; productId: string; section: string; body: FormData | null }
let sent: Sent[] = []
let uploadGate: Promise<void> = Promise.resolve()
let saveResult = 'success'
let cmp: Record<string, unknown> | null = null
let current: Record<string, unknown>

const makeProduct = (id: string, extra: Record<string, unknown> = {}) => ({
  id, name: `상품 ${id}`, brand: '', category: 'camera', slug: id, product_caption: '', is_active: true,
  option_only: false, sale_only: false, sale_price: null, parent_product_id: null,
  image_urls: [], mobile_images: [], specifications: [], components: [], content_blocks: [], search_keywords: [],
  option_links: [], bundle_links: [], manual_files: [],
  created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', ...extra,
})

beforeEach(() => {
  sent = []
  uploadGate = Promise.resolve()
  saveResult = 'success'
  mocks.warning.mockClear()
  mocks.error.mockClear()
  Object.defineProperty(Element.prototype, 'animate', { configurable: true, writable: true, value: vi.fn(() => ({ cancel() {}, finished: Promise.resolve() })) })
  let n = 0
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body instanceof FormData ? init.body : null
    sent.push({ url, method: init?.method ?? 'GET', productId: String(body?.get('product_id') ?? ''), section: String(body?.get('section_type') ?? ''), body })
    if (url === '/api/cms/upload' && init?.method === 'POST') {
      await uploadGate
      n += 1
      return new Response(JSON.stringify({ largeUrl: `https://x/storage/large_${n}.webp` }))
    }
    if (url.startsWith('?/')) return new Response(JSON.stringify({ type: saveResult }))
    return new Response(JSON.stringify({ records: [] }))
  }))
})
afterEach(() => {
  if (cmp) unmount(cmp)
  cmp = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const onsectionsaved = vi.fn()
function render(product: Record<string, unknown>): void {
  onsectionsaved.mockClear()
  current = product
  const props = { get product() { return current }, priceRules: [], categories: [], categoryLabel: '카메라', initialTab: 'images', onsectionsaved }
  cmp = mount(ProductDetailPanel as never, { target: document.body, props: props as never })
  flushSync()
}
function drop(count: number): void {
  const files = Array.from({ length: count }, (_, i) => new File(['x'], `f${i}.png`, { type: 'image/png' }))
  const event = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: { files } })
  document.body.querySelector('.drop-zone')!.dispatchEvent(event)
  flushSync()
}
const chips = (): HTMLButtonElement[] => Array.from(document.body.querySelectorAll<HTMLButtonElement>('.upload-target-chip'))
function choose(label: string): void {
  chips().find((b) => b.textContent?.trim() === label)!.click()
  flushSync()
}
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); flushSync() }
const uploads = (): Sent[] => sent.filter((s) => s.url === '/api/cms/upload' && s.method === 'POST')
const saves = (): Sent[] => sent.filter((s) => s.url.startsWith('?/'))
const deletes = (): Sent[] => sent.filter((s) => s.method === 'DELETE')

/** 업로드를 붙잡아 둔 채 상품을 바꾸고(패널 파괴) 풀어 준다 */
async function switchDuringUpload(target: string, count: number): Promise<void> {
  let release = (): void => {}
  uploadGate = new Promise<void>((r) => { release = r })
  render(makeProduct('A'))
  drop(count)
  choose(target)
  await settle()
  current = makeProduct('B')
  unmount(cmp!)
  cmp = null
  release()
  await settle()
}

describe('업로드 대상 선택', () => {
  it('파일을 놓으면 두 버튼이 나오고, 고르기 전에는 올리지 않는다', async () => {
    render(makeProduct('A'))
    drop(1)
    await settle()
    expect(chips().map((b) => b.textContent?.trim())).toEqual(['공통 이미지', '모바일 이미지'])
    expect(uploads()).toHaveLength(0)
  })
  it('선택 버튼은 업로드 칸 안에서 안내 문구를 덮고, 눌러도 파일 창이 다시 열리지 않으며 고르면 사라진다', async () => {
    render(makeProduct('A'))
    const zone = document.body.querySelector('.drop-zone')!
    const picker = vi.spyOn(zone.querySelector<HTMLInputElement>('input[type="file"]')!, 'click')
    drop(1)
    expect(zone.querySelector('.upload-target-row')).not.toBeNull()
    expect(zone.querySelector('.dz-text')!.classList.contains('dz-covered')).toBe(true)
    expect(zone.querySelector('.dz-url-btn')!.classList.contains('dz-covered')).toBe(true)
    chips()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    choose('모바일 이미지')
    await settle()
    expect(picker).not.toHaveBeenCalled()
    expect(zone.querySelector('.upload-target-row')).toBeNull()
    expect(zone.querySelector('.dz-text')!.classList.contains('dz-covered')).toBe(false)
  })
  it('모바일 이미지는 mobile 폴더에 올리고 모바일 목록에만 solo 항목으로 저장한다', async () => {
    render(makeProduct('A'))
    drop(1)
    choose('모바일 이미지')
    await settle()
    expect(uploads().map((s) => s.productId)).toEqual(['A/mobile'])
    expect(saves().map((s) => s.section)).toEqual(['mobile_images'])
    const list = JSON.parse(String(saves()[0].body?.get('mobile_images'))) as { src: string }[]
    expect(list).toHaveLength(1)
    expect(list[0].src.startsWith('solo:')).toBe(true)
  })
  it('모바일 이미지가 8장이면 올리지 않고 안내한다', async () => {
    render(makeProduct('A', { mobile_images: Array.from({ length: 8 }, (_, i) => ({ src: `solo:${i}`, url: `https://x/${i}` })) }))
    drop(1)
    choose('모바일 이미지')
    await settle()
    expect(uploads()).toHaveLength(0)
    expect(mocks.warning).toHaveBeenCalledWith('모바일 이미지는 최대 8장까지 등록할 수 있습니다.')
  })
  it('목록 저장이 실패하면 방금 올린 파일을 지운다', async () => {
    saveResult = 'failure'
    render(makeProduct('A'))
    drop(1)
    choose('모바일 이미지')
    await settle()
    expect(deletes()).toHaveLength(1)
  })
  it('재고(자식) 상품에는 업로드 칸 자체가 없다', async () => {
    render(makeProduct('C', { parent_product_id: 'A' }))
    await settle()
    expect(document.body.querySelector('.drop-zone')).toBeNull()
  })
})

describe('업로드 중 다른 상품으로 전환', () => {
  it('모바일 업로드 — 저장·업로드 대상은 처음 상품이고, 선택을 되돌리지 않는다', async () => {
    await switchDuringUpload('모바일 이미지', 2)
    expect(uploads().map((s) => s.productId)).toEqual(['A/mobile', 'A/mobile'])
    expect(saves().map((s) => s.productId)).toEqual(['A'])
    expect(onsectionsaved).not.toHaveBeenCalled()
  })
  it('공통 업로드 — 남은 파일도 처음 상품에 붙는다', async () => {
    await switchDuringUpload('공통 이미지', 2)
    expect(uploads().map((s) => s.productId)).toEqual(['A', 'A'])
  })
})

describe('모바일 대표 지정', () => {
  const PC = ['https://x/storage/large_a.webp', 'https://x/storage/large_b.webp']
  const mobile = (primaryIdx = -1) => [
    { src: PC[1], url: 'https://x/storage/large_mb.webp', primary: primaryIdx === 0 },
    { src: 'solo:1', url: 'https://x/storage/large_s1.webp', primary: primaryIdx === 1 },
  ]
  const slots = (): HTMLElement[] => Array.from(document.body.querySelectorAll<HTMLElement>('.img-mob-slot'))
  const marked = (): boolean[] => slots().map((el) => el.classList.contains('primary'))
  const view = (i: number): HTMLButtonElement => slots()[i].querySelector<HTMLButtonElement>('.img-mob-view')!
  const savedPrimary = (): string[] =>
    (JSON.parse(String(saves()[0].body?.get('mobile_images'))) as { src: string; primary?: boolean }[]).filter((m) => m.primary).map((m) => m.src)

  async function hold(i: number): Promise<void> {
    vi.useFakeTimers()
    view(i).dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    await vi.advanceTimersByTimeAsync(2000)
    vi.useRealTimers()
    view(i).dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    view(i).click()
    await settle()
  }

  it('지정하지 않으면 PC 대표(첫 이미지) 칸이 모바일 대표로 표시된다 — 모바일 이미지가 없는 칸 포함', () => {
    render(makeProduct('A', { image_urls: PC, mobile_images: mobile() }))
    expect(marked()).toEqual([true, false, false])
  })
  it("'대표' 배지는 PC 첫 이미지와 모바일 대표 칸에만 붙는다", () => {
    render(makeProduct('A', { image_urls: PC, mobile_images: mobile(1) }))
    const has = (el: Element): boolean => el.querySelector('.img-rep-badge')?.textContent === '대표'
    expect(Array.from(document.body.querySelectorAll('.img-card')).map(has)).toEqual([true, false])
    expect(slots().map(has)).toEqual([false, false, true])
  })
  it('직접 지정한 칸이 있으면 그 칸만 표시된다', () => {
    render(makeProduct('A', { image_urls: PC, mobile_images: mobile(1) }))
    expect(marked()).toEqual([false, false, true])
  })
  it('2초 누르면 지정되고, 손을 뗄 때 뷰어가 열리지 않으며 PC 이미지 순서는 저장하지 않는다', async () => {
    render(makeProduct('A', { image_urls: PC, mobile_images: mobile() }))
    await hold(2)
    expect(saves().map((s) => s.section)).toEqual(['mobile_images'])
    expect(savedPrimary()).toEqual(['solo:1'])
    expect(marked()).toEqual([false, false, true])
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
  })
  it('PC 이미지와 연결이 끊긴 항목이 대표로 남아 있으면 PC 대표를 따른다', () => {
    render(makeProduct('A', { image_urls: PC, mobile_images: [...mobile(), { src: 'https://x/storage/gone.webp', url: 'g', primary: true }] }))
    expect(marked()).toEqual([true, false, false])
  })
  it('누른 채 끌면 대표가 바뀌지 않고 기본 끌기도 막는다', async () => {
    render(makeProduct('A', { image_urls: PC, mobile_images: mobile() }))
    vi.useFakeTimers()
    view(2).dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    const drag = new Event('dragstart', { bubbles: true, cancelable: true })
    view(2).querySelector('img')!.dispatchEvent(drag)
    await vi.advanceTimersByTimeAsync(2500)
    vi.useRealTimers()
    await settle()
    expect(drag.defaultPrevented).toBe(true)
    expect(saves()).toHaveLength(0)
  })
  it('오른쪽 버튼을 누르고 있어도 대표가 바뀌지 않는다', async () => {
    render(makeProduct('A', { image_urls: PC, mobile_images: mobile() }))
    vi.useFakeTimers()
    view(2).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 2 }))
    await vi.advanceTimersByTimeAsync(2500)
    vi.useRealTimers()
    await settle()
    expect(saves()).toHaveLength(0)
  })
  it('지정한 칸을 다시 2초 누르면 해제되어 PC 대표를 따른다', async () => {
    render(makeProduct('A', { image_urls: PC, mobile_images: mobile(1) }))
    await hold(2)
    expect(savedPrimary()).toEqual([])
    expect(marked()).toEqual([true, false, false])
  })
})
