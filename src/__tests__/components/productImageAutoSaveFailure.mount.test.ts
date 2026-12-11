// @vitest-environment jsdom
// CMS 상품 상세 이미지 탭 — 목록 저장(자동저장)이 실패하면 후속 동작(모바일 정리·파일 삭제)을 하지 않는다 (2026-12-08, sp3 MAJOR)
// 이전에는 저장이 거절돼도 파일 삭제가 그대로 나가, 목록에는 남은 이미지의 파일만 사라질 수 있었다.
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
vi.mock('$lib/utils/imageResize', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/imageResize')>()),
  resizeProductImage: vi.fn(async () => ({ thumb: new Blob(['t']), large: new Blob(['l']) })),
}))

import ProductDetailPanel from '$lib/components/cms/ProductDetailPanel.svelte'

interface Sent { url: string; method: string; section: string }
let sent: Sent[] = []
/** 이미지 목록 저장(section_type=images)의 응답 */
let imagesSave: { type: string; data?: { error?: string } } = { type: 'success' }
let cmp: Record<string, unknown> | null = null

const PC = ['https://x/storage/large_a.webp', 'https://x/storage/large_b.webp']
const MOBILE = [{ src: PC[0], url: 'https://x/storage/large_ma.webp' }]

const makeProduct = (extra: Record<string, unknown> = {}) => ({
  id: 'A', name: '상품 A', brand: '', category: 'camera', slug: 'a', product_caption: '', is_active: true,
  option_only: false, sale_only: false, sale_price: null, parent_product_id: null,
  image_urls: PC, mobile_images: MOBILE, specifications: [], components: [], content_blocks: [], search_keywords: [],
  option_links: [], bundle_links: [], manual_files: [],
  created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', ...extra,
})

beforeEach(() => {
  sent = []
  imagesSave = { type: 'success' }
  mocks.warning.mockClear()
  mocks.error.mockClear()
  Object.defineProperty(Element.prototype, 'animate', { configurable: true, writable: true, value: vi.fn(() => ({ cancel() {}, finished: Promise.resolve() })) })
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body instanceof FormData ? init.body : null
    const section = String(body?.get('section_type') ?? '')
    sent.push({ url, method: init?.method ?? 'GET', section })
    if (url.startsWith('?/')) return new Response(JSON.stringify(section === 'images' ? imagesSave : { type: 'success' }))
    return new Response(JSON.stringify({ records: [] }))
  }))
})
afterEach(() => {
  if (cmp) unmount(cmp)
  cmp = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

function render(): void {
  const product = makeProduct()
  const props = { get product() { return product }, priceRules: [], categories: [], categoryLabel: '카메라', initialTab: 'images', onsectionsaved: vi.fn() }
  cmp = mount(ProductDetailPanel as never, { target: document.body, props: props as never })
  flushSync()
}
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); flushSync() }
const saves = (): string[] => sent.filter((s) => s.url.startsWith('?/')).map((s) => s.section)
const deletes = (): Sent[] => sent.filter((s) => s.method === 'DELETE')
async function removeFirst(): Promise<void> {
  document.body.querySelector<HTMLButtonElement>('.img-card-remove')!.click()
  await settle()
}

describe('이미지 삭제 — 목록 저장 결과에 따른 후속 동작', () => {
  it('저장이 거절되면 모바일 정리·파일 삭제를 하지 않고, 서버 사유를 상태 글자로 보여준다', async () => {
    imagesSave = { type: 'failure', data: { error: '인증이 필요합니다.' } }
    render()
    await removeFirst()
    expect(saves()).toEqual(['images'])
    expect(deletes()).toHaveLength(0)
    expect(document.body.querySelector('.img-status.error')?.textContent).toBe('인증이 필요합니다.')
    // 사실과 다른 "PC 이미지는 삭제됐지만…" 안내가 나오지 않는다
    expect(mocks.warning).not.toHaveBeenCalled()
  })

  it('사유 없는 실패는 기본 문구를 보여주고, 역시 파일을 지우지 않는다', async () => {
    imagesSave = { type: 'error' }
    render()
    await removeFirst()
    expect(deletes()).toHaveLength(0)
    expect(document.body.querySelector('.img-status.error')?.textContent).toBe('저장 실패. 다시 시도해주세요.')
  })

  it('저장이 성공하면 모바일 목록을 정리하고 PC·모바일 파일을 지운다', async () => {
    render()
    await removeFirst()
    expect(saves()).toEqual(['images', 'mobile_images'])
    expect(deletes()).toHaveLength(2)
    expect(document.body.querySelector('.img-status.error')).toBeNull()
  })
})
