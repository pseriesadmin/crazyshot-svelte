// @vitest-environment jsdom
/**
 * 출고검수 — 제목 오른쪽 [＋]로 상품별 검수 묶음(사진+체크리스트)을 늘리고, 등록확인은 한 번에 한다 (2026-12-23, Stephen 지시)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'

interface Media { path: string; name?: string; url?: string | null; block: number; reservation_id: number }
const h = vi.hoisted(() => ({
  submitted: [] as Record<string, string>[], update: vi.fn(async () => undefined), result: { type: 'success', data: { ok: true } } as Record<string, unknown>,
  siblings: [] as Record<string, unknown>[], saved: { media: [], checklist: [], confirmed_at: null, return_confirmed_at: null } as Record<string, unknown>,
  puts: [] as { media: unknown[]; base?: unknown[] }[], loadOk: true, stale: false, gate: null as Promise<void> | null, siblingsOk: true, confirms: [] as Record<string, unknown>[], putOk: true, n: 0,
}))

vi.mock('$app/navigation', () => ({ goto: vi.fn(), invalidateAll: vi.fn(async () => undefined) }))
vi.mock('$app/state', () => ({ page: { data: { cmsRole: 'manager' }, url: new URL('http://x/cms/rentals') } }))
vi.mock('$lib/utils/toast', () => ({ csToast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }))
vi.mock('$lib/services/supabase', () => {
  const ch: Record<string, unknown> = {}
  ch.on = () => ch
  ch.subscribe = () => ch
  ch.unsubscribe = () => undefined
  return { supabase: { channel: () => ch, removeChannel: () => undefined, rpc: async () => ({ data: null, error: null }), storage: { from: () => ({ uploadToSignedUrl: async () => ({ error: null }) }) } } }
})
vi.mock('$app/forms', () => ({
  enhance: (form: HTMLFormElement, fn?: (a: unknown) => unknown) => {
    const on = async (e: Event) => {
      e.preventDefault()
      let cancelled = false
      const cb = await fn?.({ cancel: () => { cancelled = true }, formElement: form })
      if (cancelled) return
      h.submitted.push(Object.fromEntries(new FormData(form)) as Record<string, string>)
      await (cb as ((a: unknown) => Promise<void>) | undefined)?.({ result: h.result, update: h.update })
    }
    form.addEventListener('submit', on)
    return { destroy: () => form.removeEventListener('submit', on) }
  },
}))

const { default: RentalDetailPanel } = await import('$lib/components/cms/RentalDetailPanel.svelte')
const { csToast } = await import('$lib/utils/toast')

const baseRow = {
  reservation_id: 77, reservation_code: 'CS1', status: 'confirmed', own_status: 'confirmed', rental_start: '2099-01-01', rental_end: '2099-01-02',
  rental_days: 1, pickup_method: 'visit', return_method: 'visit', pickup_time: '10:00', return_time: '10:00', user_id: 'u', customer_name: '고객',
  product_id: 'p', product_name: '카메라', product_code: 'C-1', product_category: 'camera', created_at: '2026-01-01T00:00:00Z', total_count: 1, order_item_count: 1,
}
const sibling = (id: number, name: string, status = 'confirmed', code = 'L-1') => ({ reservationId: id, productName: name, productCode: code, status, pickupMethod: 'visit', returnMethod: 'visit', trackingNumber: null })
let target: HTMLElement
let app: ReturnType<typeof mount> | null = null
const settle = async (ms = 20): Promise<void> => { await new Promise((r) => setTimeout(r, ms)); flushSync() }
const card = () => target.querySelector<HTMLElement>('.rel-card')!
const sets = () => [...card().querySelectorAll<HTMLElement>('.rel-set')]
const chip = (set: HTMLElement, label: string) => [...set.querySelectorAll<HTMLButtonElement>('.ev-chip')].find((b) => b.textContent?.trim() === label)!
const add = () => target.querySelector<HTMLButtonElement>('button[aria-label="출고검수 추가"]')
const confirmBtn = () => card().querySelector<HTMLButtonElement>('.rel-check')!

async function open(row: Record<string, unknown> = {}): Promise<void> {
  app = mount(RentalDetailPanel, { target, props: { row: { ...baseRow, ...row }, cmsRole: 'manager', isRentalView: true, initialTab: 'inspection', onclose: () => undefined, onrefresh: () => undefined } as never })
  await settle(50)
}
async function upload(set: HTMLElement, count = 1): Promise<void> {
  const input = set.querySelector<HTMLInputElement>('input[type=file]')!
  Object.defineProperty(input, 'files', { configurable: true, value: Array.from({ length: count }, () => new File(['x'], 'a.jpg', { type: 'image/jpeg' })) })
  input.dispatchEvent(new Event('change', { bubbles: true }))
  await settle(50)
}

beforeEach(() => {
  h.submitted.length = 0; h.siblings = []; h.puts = []; h.confirms = []; h.putOk = true; h.loadOk = true; h.stale = false; h.gate = null; h.siblingsOk = true; h.n = 0
  h.saved = { media: [], checklist: [], confirmed_at: null, return_confirmed_at: null }
  vi.mocked(csToast.error).mockClear()
  target = document.createElement('div')
  document.body.appendChild(target)
  Element.prototype.scrollIntoView = vi.fn()
  URL.createObjectURL = vi.fn(() => 'blob:x')
  vi.stubGlobal('confirm', vi.fn(() => true))
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url)
    const res = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body })
    if (u.endsWith('/release-inspection/sign')) return res({ path: `77/release/${++h.n}.jpg`, token: 't' })
    if (u.endsWith('/release-inspection/confirm')) { h.confirms.push(JSON.parse(String(init?.body))); if (h.stale) return res({ error: '바뀜', stale: true }, false); return res({ ok: true, confirmed_at: '2026-12-23T00:00:00Z' }) }
    if (u.endsWith('/release-inspection')) {
      if (init?.method !== 'PUT') { await h.gate; return res(h.saved, h.loadOk) }
      h.puts.push(JSON.parse(String(init.body))); return res({ ok: true }, h.putOk)
    }
    if (u.includes('/rental-siblings')) return h.siblingsOk ? res({ siblings: h.siblings }) : res({ error: '실패' }, false)
    return res({ ok: true })
  }))
})
afterEach(async () => { if (app) await unmount(app); app = null; target.remove(); vi.unstubAllGlobals() })

const modal = () => document.querySelector<HTMLElement>('[aria-label="출고검수 보내기 확인"]')
const modalBtn = (sel: string) => modal()!.querySelector<HTMLButtonElement>(sel)!
/** [등록확인] → 확인창의 [등록확인] */
async function approve(): Promise<void> {
  confirmBtn().click(); await settle()
  if (modal()) modalBtn('.rc-submit').click()
  await settle(50)
}

describe('출고검수 상품별 묶음', () => {
  it('제목과 [＋]는 회색 카드 밖에 있고, 사진과 체크리스트가 한 묶음이다', async () => {
    await open()
    expect(card().textContent).not.toContain('대여상품 출고검수')
    expect(card().previousElementSibling!.textContent).toContain('대여상품 출고검수')
    expect(card().previousElementSibling!.contains(add())).toBe(true)
    expect(sets()).toHaveLength(1)
    expect(sets()[0].querySelector('input[type=file]')).toBeTruthy()
    expect(chip(sets()[0], '본체 외관 이상 없음')).toBeTruthy()
  })
  it('[＋]를 누르면 묶음이 늘고, 사진·체크는 묶음마다 따로이며 등록확인은 하나다', async () => {
    await open()
    add()!.click(); await settle()
    expect(sets()).toHaveLength(2)
    expect(card().querySelectorAll('.rel-check')).toHaveLength(1)
    await upload(sets()[0]); await upload(sets()[1], 2)
    expect(h.puts.at(-1)!.media).toEqual([
      { path: '77/release/1.jpg', block: 0, reservation_id: 77 }, { path: '77/release/2.jpg', block: 1, reservation_id: 77 }, { path: '77/release/3.jpg', block: 1, reservation_id: 77 },
    ])
    chip(sets()[1], '본체 외관 이상 없음').click(); await settle()
    expect(chip(sets()[0], '본체 외관 이상 없음').getAttribute('aria-pressed')).toBe('false')
    await approve()
    expect(h.confirms).toHaveLength(1)
    expect(h.confirms[0]).toMatchObject({ kind: 'release', checked: true, checklist: [{ block: 1, items: [expect.any(String)] }] })
    expect(h.submitted).toEqual([{ reservation_id: '77', status: 'shipped' }])
  })
  it('상품이 여러 개인 주문은 묶음마다 상품을 고르고, 추가한 묶음은 아직 없는 상품을 고른 채 열린다(취소된 상품 제외)', async () => {
    h.siblings = [sibling(78, '렌즈'), sibling(79, '조명', 'cancelled')]
    await open({ order_item_count: 3 })
    expect(chip(sets()[0], '카메라').getAttribute('aria-pressed')).toBe('true')
    expect(chip(sets()[0], '조명')).toBeUndefined()
    add()!.click(); await settle()
    expect(chip(sets()[1], '렌즈').getAttribute('aria-pressed')).toBe('true')
    await upload(sets()[1])
    expect(h.puts.at(-1)!.media).toEqual([{ path: '77/release/1.jpg', block: 1, reservation_id: 78 }])
    chip(sets()[1], '카메라').click(); await settle()
    expect(h.puts.at(-1)!.media).toEqual([{ path: '77/release/1.jpg', block: 1, reservation_id: 77 }])
  })
  it('상품을 바꾸는 저장이 실패하면 고른 상품을 되돌린다', async () => {
    h.siblings = [sibling(78, '렌즈')]
    await open({ order_item_count: 2 })
    await upload(sets()[0])
    h.putOk = false
    chip(sets()[0], '렌즈').click(); await settle()
    expect(chip(sets()[0], '카메라').getAttribute('aria-pressed')).toBe('true')
    expect(csToast.error).toHaveBeenCalled()
  })
  it('같은 상품 여러 대는 품번으로 구분하고, 상품이 하나면 상품 칩이 없다', async () => {
    await open()
    expect(card().querySelector('.ev-chip--name')).toBeNull()
    await unmount(app!); app = null; target.innerHTML = ''
    h.siblings = [sibling(78, '카메라', 'confirmed', 'C-2')]
    await open({ order_item_count: 2 })
    expect([...sets()[0].querySelectorAll('.ev-chip--name')].map((b) => b.textContent?.trim())).toEqual(['카메라 C-1', '카메라 C-2'])
  })
  it('다시 열면 저장한 묶음과 상품이 그대로 보인다', async () => {
    h.siblings = [sibling(78, '렌즈')]
    h.saved.media = [{ path: 'a', name: '1', url: 'x', block: 0, reservation_id: 77 }, { path: 'b', name: '2', url: 'x', block: 3, reservation_id: 78 }] satisfies Media[]
    await open({ order_item_count: 2 })
    expect(sets()).toHaveLength(2)
    expect(chip(sets()[1], '렌즈').getAttribute('aria-pressed')).toBe('true')
  })
  it('체크만 하고 사진이 없는 묶음이 있으면 등록확인하지 않고 알린다. 빈 묶음은 무시한다', async () => {
    await open()
    await upload(sets()[0])
    add()!.click(); await settle()
    chip(sets()[1], '본체 외관 이상 없음').click(); await settle()
    await approve()
    expect(h.confirms).toHaveLength(0)
    expect(csToast.error).toHaveBeenCalled()
    chip(sets()[1], '본체 외관 이상 없음').click(); await settle()
    await approve()
    expect(h.confirms[0]).toMatchObject({ checklist: [] })
  })
  it('사진이 없는 상품이 있으면 이름을 알리고 출고하지 않는다. 모두 등록하면 출고한다', async () => {
    h.siblings = [sibling(78, '렌즈'), sibling(79, '조명', 'cancelled'), sibling(80, '삼각대', 'shipped')]
    await open({ order_item_count: 4 })
    await upload(sets()[0])
    await approve()
    expect(h.confirms).toHaveLength(0)
    expect(h.submitted).toHaveLength(0)
    const message = String(vi.mocked(csToast.error).mock.calls.at(-1)?.[0])
    expect(message).toContain('렌즈')
    for (const other of ['카메라', '조명', '삼각대']) expect(message).not.toContain(other)
    add()!.click(); await settle()
    await upload(sets()[1])
    await approve()
    expect(h.confirms).toHaveLength(1)
    expect(h.submitted).toHaveLength(1)
  })
  it('함께 담긴 상품을 읽지 못했으면 등록확인 때 다시 읽어 상품을 고를 수 있게 한다', async () => {
    h.siblings = [sibling(78, '렌즈')]; h.siblingsOk = false
    await open({ order_item_count: 2 })
    await upload(sets()[0])
    h.siblingsOk = true
    await approve()
    expect(h.confirms).toHaveLength(0)
    expect(h.submitted).toHaveLength(0)
    expect(chip(sets()[0], '렌즈')).toBeTruthy()
  })
  it('저장·등록확인 때 화면에서 본 목록을 함께 보낸다', async () => {
    await open()
    await upload(sets()[0]); await upload(sets()[0])
    const one = { path: '77/release/1.jpg', block: 0, reservation_id: 77 }
    expect(h.puts.map((p) => p.base)).toEqual([[], [one]])
    await approve()
    expect(h.confirms[0].media).toEqual([one, { ...one, path: '77/release/2.jpg' }])
  })
  it('다른 화면이 먼저 바꿔 등록확인이 거절되면 출고하지 않고 최신 내용을 보여준다', async () => {
    h.siblings = [sibling(78, '렌즈')]
    await open({ order_item_count: 2 })
    await upload(sets()[0])
    add()!.click(); await settle()
    await upload(sets()[1])
    chip(sets()[0], '본체 외관 이상 없음').click(); await settle()
    h.stale = true
    h.saved = { ...h.saved, media: [{ path: 'b', name: '1', url: 'x', block: 0, reservation_id: 78 }] }
    await approve()
    expect(h.submitted).toHaveLength(0)
    expect(chip(sets()[0], '렌즈').getAttribute('aria-pressed')).toBe('true')
    expect(chip(sets()[0], '본체 외관 이상 없음').getAttribute('aria-pressed')).toBe('false')
  })
  it('저장이 거절된 뒤 최신 내용을 다시 읽는 동안에는 사진을 추가할 수 없다', async () => {
    await open()
    h.putOk = false
    let release = (): void => undefined
    h.gate = new Promise<void>((r) => { release = r })
    await upload(sets()[0])
    const add1 = () => sets()[0].querySelector<HTMLInputElement>('input[type=file]')!.disabled
    expect(add1()).toBe(true)
    release(); await settle(50)
    expect(add1()).toBe(false)
  })
  it('기존 사진을 불러오지 못했으면 사진을 추가할 수 없다(기존 사진을 지우지 않게)', async () => {
    h.loadOk = false
    await open()
    expect(vi.mocked(fetch).mock.calls.filter(([u]) => String(u).endsWith('/release-inspection'))).toHaveLength(1)
    expect(sets()[0].querySelector<HTMLInputElement>('input[type=file]')!.disabled).toBe(true)
  })
  it('고객에게 전달한 뒤에는 묶음별 사진·체크 항목만 보이고 [＋]는 없다', async () => {
    h.siblings = [sibling(78, '렌즈', 'shipped')]
    h.saved = { media: [{ path: 'a', name: '1', url: 'x', block: 0, reservation_id: 77 }, { path: 'b', name: '2', url: 'x', block: 1, reservation_id: 78 }], checklist: [{ block: 1, labels: ['본체 외관 이상 없음'] }], confirmed_at: '2026-12-23T00:00:00Z', return_confirmed_at: null }
    await open({ status: 'shipped', own_status: 'shipped', order_item_count: 2 })
    expect(add()).toBeNull()
    expect(sets()).toHaveLength(2)
    expect(sets()[0].textContent).toContain('카메라')
    expect(sets()[0].textContent).not.toContain('본체 외관 이상 없음')
    expect(sets()[1].textContent).toContain('렌즈')
    expect(sets()[1].textContent).toContain('본체 외관 이상 없음')
    expect(card().querySelector('.ev-chip, input')).toBeNull()
  })
})

describe('등록확인 확인창 — 보낼 사진 보여주기(2026-12-24)', () => {
  it('저장돼 있던 사진과 올린 시각(KST)을 보여주고, 누르기 전에는 아무것도 보내지 않는다', async () => {
    h.saved = { media: [{ path: '77/release/a.png', block: 0, reservation_id: 77, name: '출고검수_1', url: 'blob:a', uploaded_at: '2026-12-23T04:38:29Z' }], checklist: [], confirmed_at: null, return_confirmed_at: null }
    await open()
    confirmBtn().click(); await settle()
    expect(modal()!.querySelectorAll('img')).toHaveLength(1)
    expect(modal()!.textContent).toContain('12.23 13:38')
    expect(modal()!.textContent).toContain('CS1')
    expect(h.confirms).toHaveLength(0)
    expect(h.submitted).toHaveLength(0)
    modalBtn('.rc-close').click(); await settle()
    expect(modal()).toBeNull()
    expect(h.confirms).toHaveLength(0)
    await approve()
    expect(h.confirms).toHaveLength(1)
    expect(h.submitted).toEqual([{ reservation_id: '77', status: 'shipped' }])
    expect(window.confirm).not.toHaveBeenCalled()
  })
})
