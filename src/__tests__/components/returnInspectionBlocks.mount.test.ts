// @vitest-environment jsdom
/**
 * 반납검수 — 출고검수와 같은 카드(제목 오른쪽 [＋] · 상품별 묶음 · 등록확인 하나)로 관리자가 직접 등록한다. 고객 제출 표시는 그대로 (2026-12-23, Stephen 지시)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'

const h = vi.hoisted(() => ({
  siblings: [] as Record<string, unknown>[], evidence: {} as Record<string, unknown>, evidenceOk: true,
  signs: [] as string[], entries: [] as { rid: number; body: Record<string, unknown> }[], failFor: [] as number[], dheroFail: [] as number[], onEntry: null as null | (() => void),
  marks: [] as Record<string, unknown>[], returnConfirmed: null as string | null, n: 0, refresh: vi.fn(),
}))
vi.mock('$app/navigation', () => ({ goto: vi.fn(), invalidateAll: vi.fn(async () => undefined) }))
vi.mock('$app/state', () => ({ page: { data: { cmsRole: 'manager' }, url: new URL('http://x/cms/rentals') } }))
vi.mock('$app/forms', () => ({ enhance: () => ({ destroy: () => undefined }) }))
vi.mock('$lib/utils/toast', () => ({ csToast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }))
vi.mock('$lib/services/supabase', () => {
  const ch: Record<string, unknown> = {}
  ch.on = () => ch
  ch.subscribe = () => ch
  ch.unsubscribe = () => undefined
  return { supabase: { channel: () => ch, removeChannel: () => undefined, rpc: async () => ({ data: null, error: null }), storage: { from: () => ({ uploadToSignedUrl: async () => ({ error: null }) }) } } }
})

const { default: RentalDetailPanel } = await import('$lib/components/cms/RentalDetailPanel.svelte')
const { csToast } = await import('$lib/utils/toast')

const baseRow = {
  reservation_id: 77, reservation_code: 'CS1', status: 'in_use', own_status: 'in_use', rental_start: '2026-01-01', rental_end: '2099-01-02',
  rental_days: 1, pickup_method: 'visit', return_method: 'visit', pickup_time: '10:00', return_time: '10:00', user_id: 'u', customer_name: '고객',
  product_id: 'p', product_name: '카메라', product_code: 'C-1', product_category: 'camera', created_at: '2026-01-01T00:00:00Z', total_count: 1, order_item_count: 1,
}
const sibling = (id: number, name: string, status = 'in_use', code = 'L-1') => ({ reservationId: id, productName: name, productCode: code, status, pickupMethod: 'visit', returnMethod: 'visit', trackingNumber: null })
const unit = (id: number, name: string, has = false, status = 'in_use') => ({ reservation_id: id, product_name: name, status, has_record: has, exempt: false })
const submission = { method: 'courier', submitted_at: '2026-12-23T00:00:00Z', checklist: [], locker_number: null, locker_password: null }
const evidence = (over: Record<string, unknown> = {}) => ({ submission: null, groups: [], order_units: [unit(77, '카메라')], sibling_submissions: [], inspection: null, admin_entries: [], inspection_items: [], ...over })

let target: HTMLElement
let app: ReturnType<typeof mount> | null = null
const settle = async (ms = 20): Promise<void> => { await new Promise((r) => setTimeout(r, ms)); flushSync() }
const card = () => target.querySelector<HTMLElement>('.ret-card')!
const sets = () => [...card().querySelectorAll<HTMLElement>('.rel-set')]
const chip = (set: HTMLElement, label: string) => [...set.querySelectorAll<HTMLButtonElement>('.ev-chip')].find((b) => b.textContent?.trim() === label)!
const add = () => target.querySelector<HTMLButtonElement>('button[aria-label="반납검수 추가"]')!
const confirmBtn = () => card().querySelector<HTMLButtonElement>('.rel-check')!
const on = (el: HTMLElement) => el.getAttribute('aria-pressed') === 'true'
const locked = (el: Element) => el.matches(':disabled')

async function open(row: Record<string, unknown> = {}): Promise<void> {
  app = mount(RentalDetailPanel, { target, props: { row: { ...baseRow, ...row }, cmsRole: 'manager', isRentalView: true, initialTab: 'inspection', onclose: () => undefined, onrefresh: h.refresh } as never })
  await settle(60)
}
async function upload(set: HTMLElement, type = 'image/jpeg'): Promise<void> {
  const input = set.querySelector<HTMLInputElement>('input[type=file]')!
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], 'a', { type })] })
  input.dispatchEvent(new Event('change', { bubbles: true }))
  await settle(50)
}
async function memo(set: HTMLElement, text: string): Promise<void> {
  const el = set.querySelector('textarea')!
  el.value = text
  el.dispatchEvent(new Event('input', { bubbles: true }))
  await settle()
}

beforeEach(() => {
  h.siblings = []; h.evidence = evidence(); h.evidenceOk = true; h.signs = []; h.entries = []; h.failFor = []; h.dheroFail = []; h.onEntry = null; h.marks = []; h.returnConfirmed = null; h.n = 0
  for (const f of [h.refresh, csToast.error, csToast.success, csToast.warning]) vi.mocked(f).mockClear()
  target = document.createElement('div')
  document.body.appendChild(target)
  Element.prototype.scrollIntoView = vi.fn()
  URL.createObjectURL = vi.fn(() => 'blob:x')
  URL.revokeObjectURL = vi.fn()
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url)
    const res = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body })
    const rid = Number(u.match(/reservations\/(\d+)\//)?.[1])
    if (u.endsWith('/return-entries/sign')) { h.signs.push(String(rid)); const video = JSON.parse(String(init?.body)).content_type.startsWith('video'); return res({ path: `${rid}/admin/${++h.n}`, token: 't', kind: video ? 'video' : 'photo' }) }
    if (u.endsWith('/return-entries')) { h.entries.push({ rid, body: JSON.parse(String(init?.body)) }); h.onEntry?.(); return h.failFor.includes(rid) ? res({ error: '실패' }, false) : res({ ok: true, ...(h.dheroFail.includes(rid) ? { dhero_return_failed: '반품 접수 여부를 확인하지 못했습니다.' } : {}) }) }
    if (u.endsWith('/return-evidence')) return res(h.evidenceOk ? h.evidence : { error: '조회 실패' }, h.evidenceOk)
    if (u.endsWith('/release-inspection/confirm')) { const b = JSON.parse(String(init?.body)); h.marks.push({ ...b, rid }); return res({ ok: true, return_confirmed_at: b.checked ? '2026-12-23T00:00:00Z' : null }) }
    if (u.endsWith('/release-inspection')) return res({ media: [], checklist: [], confirmed_at: '2026-12-22T00:00:00Z', return_confirmed_at: h.returnConfirmed })
    if (u.includes('/rental-siblings')) return res({ siblings: h.siblings })
    return res({ ok: true })
  }))
})
afterEach(async () => { if (app) await unmount(app); app = null; target.remove(); vi.unstubAllGlobals() })

describe('반납검수 상품별 묶음', () => {
  it('출고검수와 같은 구성 — 제목·[＋]는 카드 밖, 사진·체크리스트·메모가 한 묶음, 등록확인은 카드 안 하나', async () => {
    await open()
    expect(card().classList.contains('rel-card')).toBe(true)
    expect(card().previousElementSibling!.textContent).toContain('반납검수')
    expect(card().previousElementSibling!.contains(add())).toBe(true)
    expect(sets()).toHaveLength(1)
    expect(sets()[0].querySelector('input[type=file]')).toBeTruthy()
    expect(sets()[0].querySelector('textarea')).toBeTruthy()
    expect(chip(sets()[0], '본체 외관 이상 없음')).toBeTruthy()
    expect(card().querySelectorAll('.rel-check')).toHaveLength(1)
    expect(target.textContent).not.toContain('고객이 등록한 반납 정보가 아직 없습니다')
    expect(confirmBtn().disabled).toBe(true)
  })
  it('여러 상품을 한 번에 등록한다 — 상품마다 따로 저장하고 등록확인으로 표시한 뒤 새로 고친다', async () => {
    h.siblings = [sibling(78, '렌즈')]
    h.evidence = evidence({ order_units: [unit(77, '카메라'), unit(78, '렌즈')] })
    await open({ order_item_count: 2 })
    expect(on(chip(sets()[0], '카메라'))).toBe(true)
    add().click(); await settle()
    expect(on(chip(sets()[1], '렌즈'))).toBe(true)
    await upload(sets()[0]); await upload(sets()[1], 'video/mp4')
    chip(sets()[1], '본체 외관 이상 없음').click(); await settle()
    await memo(sets()[1], ' 흠집 ')
    confirmBtn().click(); await settle(80)
    expect(h.entries.map((e) => e.rid)).toEqual([77, 78])
    expect(h.entries[0].body).toMatchObject({ checklist: [], media: [{ path: '77/admin/1', kind: 'photo' }] })
    expect(h.entries[1].body).toMatchObject({ checklist: [expect.any(String)], media: [{ path: '78/admin/2', kind: 'video' }], memo: ' 흠집 ' })
    expect(h.marks).toEqual([{ kind: 'return', checked: true, rid: 77 }])
    expect(h.refresh).toHaveBeenCalledTimes(1)
    expect(sets()).toHaveLength(1)
    expect(sets()[0].querySelector('img, video')).toBeNull()
  })
  it('기록이 없는 상품을 먼저 고르고, 이미 등록된 상품은 ✓로 보인다', async () => {
    h.siblings = [sibling(78, '렌즈'), sibling(79, '조명')]
    h.evidence = evidence({ order_units: [unit(77, '카메라', true), unit(78, '렌즈'), unit(79, '조명')] })
    await open({ order_item_count: 3 })
    expect(chip(sets()[0], '카메라 ✓')).toBeTruthy()
    expect(on(chip(sets()[0], '렌즈'))).toBe(true)
    add().click(); await settle()
    expect(on(chip(sets()[1], '조명'))).toBe(true)
  })
  it('사진을 올린 뒤 상품을 바꾸면 그 상품으로 다시 올려 저장한다', async () => {
    h.siblings = [sibling(78, '렌즈')]
    h.evidence = evidence({ order_units: [unit(77, '카메라'), unit(78, '렌즈')] })
    await open({ order_item_count: 2 })
    await upload(sets()[0])
    chip(sets()[0], '렌즈').click(); await settle(50)
    expect(h.signs).toEqual(['77', '78'])
    confirmBtn().click(); await settle(80)
    expect(h.entries).toHaveLength(1)
    expect(h.entries[0]).toMatchObject({ rid: 78, body: { media: [{ path: '78/admin/2' }] } })
  })
  it('일부만 저장되면 실패한 상품의 입력을 남기고 등록확인 표시는 하지 않는다. 다시 누르면 남은 것만 저장한다', async () => {
    h.siblings = [sibling(78, '렌즈')]
    h.evidence = evidence({ order_units: [unit(77, '카메라'), unit(78, '렌즈')] })
    h.failFor = [78]
    await open({ order_item_count: 2 })
    add().click(); await settle()
    await memo(sets()[0], 'A'); await memo(sets()[1], 'B')
    confirmBtn().click(); await settle(80)
    expect(csToast.error).toHaveBeenCalled()
    expect(h.marks).toEqual([])
    expect(h.refresh).not.toHaveBeenCalled() // 채팅 화면은 새로 고치면 패널을 다시 만들어 남은 입력이 사라진다
    expect(sets()).toHaveLength(1)
    expect(sets()[0].querySelector('textarea')!.value).toBe('B')
    expect(on(chip(sets()[0], '렌즈'))).toBe(true)
    h.failFor = []
    confirmBtn().click(); await settle(80)
    expect(h.entries.map((e) => e.rid)).toEqual([77, 78, 78])
    expect(h.marks).toHaveLength(1)
  })
  it('두발히어로 반품 접수가 확인되지 않으면 다음 상품을 이어서 저장하지 않는다(중복 수거 방지)', async () => {
    h.siblings = [sibling(78, '렌즈')]
    h.evidence = evidence({ order_units: [unit(77, '카메라'), unit(78, '렌즈')] })
    h.dheroFail = [77]
    await open({ order_item_count: 2 })
    add().click(); await settle()
    await memo(sets()[0], 'A'); await memo(sets()[1], 'B')
    confirmBtn().click(); await settle(80)
    expect(h.entries.map((e) => e.rid)).toEqual([77])
    expect(vi.mocked(csToast.warning).mock.calls[0][0]).toMatch(/반품 접수 여부.*남은 상품/)
    expect(sets()).toHaveLength(1)
    expect(sets()[0].querySelector('textarea')!.value).toBe('B')
    expect(h.marks).toEqual([])
  })
  it('저장하는 동안 패널이 닫혀도 처음 연 예약에 등록확인을 남긴다', async () => {
    const props = { row: { ...baseRow } as Record<string, unknown> | null }
    app = mount(RentalDetailPanel, { target, props: { get row() { return props.row }, cmsRole: 'manager', isRentalView: true, initialTab: 'inspection', onclose: () => undefined, onrefresh: h.refresh } as never })
    await settle(60)
    await memo(sets()[0], 'A')
    h.onEntry = () => { const a = app!; app = null; void unmount(a); props.row = null }
    confirmBtn().click(); await settle(80)
    expect(h.marks).toEqual([{ kind: 'return', checked: true, rid: 77 }])
    expect(csToast.error).not.toHaveBeenCalled()
  })
  it('상품 현황을 못 읽은 채 입력을 시작하면, 나중에 현황이 와도 고른 상품이 바뀌지 않는다', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      h.siblings = [sibling(78, '렌즈')]
      h.evidence = evidence({ order_units: [] })
      await open({ order_item_count: 2 })
      await memo(sets()[0], 'A')
      h.evidence = evidence({ order_units: [unit(77, '카메라', true), unit(78, '렌즈')] })
      vi.advanceTimersByTime(15000); await settle(50)
      expect(chip(sets()[0], '카메라 ✓')).toBeTruthy()
      confirmBtn().click(); await settle(80)
      expect(h.entries.map((e) => e.rid)).toEqual([77])
    } finally { vi.useRealTimers() }
  })
  it('체크만 하고 사진·메모가 없는 묶음이 있으면 아무것도 저장하지 않고 알린다', async () => {
    await open()
    await memo(sets()[0], '정상')
    add().click(); await settle()
    chip(sets()[1], '본체 외관 이상 없음').click(); await settle()
    confirmBtn().click(); await settle(50)
    expect(h.entries).toHaveLength(0)
    expect(csToast.error).toHaveBeenCalled()
  })
  it('고객이 제출한 건은 그대로 보이고, 추가 등록 없이 등록확인만 켜고 끌 수 있다', async () => {
    h.evidence = evidence({ submission, order_units: [unit(77, '카메라', true, 'return_requested')] })
    await open({ status: 'return_requested', own_status: 'return_requested' })
    expect(target.querySelector('.cs-card')!.textContent).toContain('제출')
    confirmBtn().click(); await settle(50)
    expect(h.entries).toHaveLength(0)
    expect(on(confirmBtn())).toBe(true)
    confirmBtn().click(); await settle(50)
    expect(h.marks.map((m) => m.checked)).toEqual([true, false])
  })
  it('등록확인한 뒤에도 더 등록할 수 있다 — 입력하면 버튼이 다시 등록 상태가 되고 표시는 풀리지 않는다', async () => {
    h.returnConfirmed = '2026-12-23T00:00:00Z'
    h.evidence = evidence({ submission })
    await open()
    expect(on(confirmBtn())).toBe(true)
    await memo(sets()[0], '추가 확인')
    expect(on(confirmBtn())).toBe(false)
    confirmBtn().click(); await settle(80)
    expect(h.entries).toHaveLength(1)
    expect(h.marks.every((m) => m.checked === true)).toBe(true)
    expect(on(confirmBtn())).toBe(true)
  })
  it('아직 대여중이 아니면 같은 모양을 잠근 채 보여준다', async () => {
    h.siblings = [sibling(78, '렌즈', 'confirmed')]
    h.evidence = evidence({ order_units: [] })
    await open({ status: 'confirmed', own_status: 'confirmed', order_item_count: 2 })
    expect([...sets()[0].querySelectorAll('.ev-chip--name')].map((b) => b.textContent?.trim())).toEqual(['카메라', '렌즈'])
    for (const el of [add(), sets()[0].querySelector('input[type=file]')!, chip(sets()[0], '본체 외관 이상 없음'), confirmBtn()]) expect(locked(el)).toBe(true)
  })
  it('제출 내용을 불러오지 못했으면 등록을 잠근다', async () => {
    h.evidenceOk = false
    await open()
    expect(locked(sets()[0].querySelector('textarea')!)).toBe(true)
    expect(locked(add())).toBe(true)
  })
  it('끝난 대여는 등록 카드 없이 기록만 보이고, 기록이 없으면 없다고 알린다', async () => {
    h.evidence = evidence({ order_units: [] })
    await open({ status: 'completed', own_status: 'completed' })
    expect(card()).toBeNull()
    expect(target.textContent).toContain('고객이 등록한 반납 정보가 아직 없습니다')
  })
  it('관리자 등록 목록은 상품이 여러 개면 상품 이름을 함께 보인다', async () => {
    h.siblings = [sibling(78, '렌즈')]
    h.evidence = evidence({ order_units: [unit(77, '카메라', true), unit(78, '렌즈', true)], admin_entries: [{ id: 1, reservation_id: 78, registered_by_name: '직원', memo: '정상', checklist: [], created_at: '2026-12-23T00:00:00Z', media: [] }] })
    await open({ order_item_count: 2 })
    expect(target.querySelector('.cs-card')!.textContent).toMatch(/렌즈.*정상/)
  })
})
