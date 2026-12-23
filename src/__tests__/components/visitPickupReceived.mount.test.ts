// @vitest-environment jsdom
/**
 * 방문 수령 — 출고검수로 출고중이 된 뒤 하단 버튼은 [수령완료]이고, 누르면 대여중으로 바뀌며 목록이 옮겨간다(2026-12-23)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { flushSync, mount, unmount } from 'svelte'

const h = vi.hoisted(() => ({ submitted: [] as Record<string, string>[], update: vi.fn(async () => undefined), siblings: [] as Record<string, unknown>[] | null, result: { type: 'success', data: { ok: true } } as Record<string, unknown> }))

vi.mock('$app/navigation', () => ({ goto: vi.fn(), invalidateAll: vi.fn(async () => undefined) }))
vi.mock('$app/state', () => ({ page: { data: { cmsRole: 'manager' }, url: new URL('http://x/cms/rentals') } }))
vi.mock('$lib/utils/toast', () => ({ csToast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }))
vi.mock('$lib/services/supabase', () => {
  const ch: Record<string, unknown> = {}
  ch.on = () => ch
  ch.subscribe = () => ch
  ch.unsubscribe = () => undefined
  return { supabase: { channel: () => ch, removeChannel: () => undefined, rpc: async () => ({ data: null, error: null }), storage: { from: () => ({}) } } }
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

const baseRow = {
  reservation_id: 77, reservation_code: 'CS1', status: 'shipped', own_status: 'shipped', rental_start: '2099-01-01', rental_end: '2099-01-02',
  rental_days: 1, pickup_method: 'visit', return_method: 'visit', pickup_time: '10:00', return_time: '10:00', user_id: 'u', customer_name: '고객',
  product_id: 'p', product_name: '상품', product_code: null, product_category: 'camera', created_at: '2026-01-01T00:00:00Z', total_count: 1, order_item_count: 1,
}
let target: HTMLElement
let app: ReturnType<typeof mount> | null = null
const onreleased = vi.fn(async () => undefined)
const confirmSpy = vi.fn(() => true)
const settle = async (ms = 20): Promise<void> => { await new Promise((r) => setTimeout(r, ms)); flushSync() }
const button = (label: string) => [...target.querySelectorAll('button')].find((b) => b.textContent?.replace(/\s/g, '') === label.replace(/\s/g, ''))

async function open(row: Record<string, unknown> = {}): Promise<void> {
  app = mount(RentalDetailPanel, { target, props: { row: { ...baseRow, ...row }, cmsRole: 'manager', isRentalView: true, onclose: () => undefined, onrefresh: () => undefined, onreleased } as never })
  await settle()
}

beforeEach(() => {
  h.submitted.length = 0
  h.siblings = []
  h.update.mockClear()
  h.result = { type: 'success', data: { ok: true } }
  onreleased.mockClear(); confirmSpy.mockClear()
  target = document.createElement('div')
  document.body.appendChild(target)
  vi.stubGlobal('confirm', confirmSpy)
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, media: [], siblings: h.siblings }) })))
})
afterEach(async () => { if (app) await unmount(app); app = null; target.remove(); vi.unstubAllGlobals() })

describe('방문 수령 [수령완료]', () => {
  it('출고중이면 [수령완료]가 보이고, 누르면 대여중으로 바꾼 뒤 옮겨간 목록을 연다', async () => {
    await open()
    expect(button('방문 출고 처리')).toBeUndefined()
    button('수령완료')!.click(); await settle(50)
    expect(h.submitted).toEqual([{ reservation_id: '77', status: 'in_use' }])
    expect(onreleased).toHaveBeenCalledWith(77)
    expect(confirmSpy).not.toHaveBeenCalled()
  })
  it('처리에 실패하면 목록을 옮기지 않고 다시 누를 수 있다', async () => {
    h.result = { type: 'failure', status: 400, data: { message: 'x' } }
    await open()
    button('수령완료')!.click(); await settle(50)
    expect(onreleased).not.toHaveBeenCalled()
    expect(button('수령완료')!.disabled).toBe(false)
  })
  it('통신 오류면 오류 화면으로 넘기지 않고 다시 누를 수 있다', async () => {
    h.result = { type: 'error', error: new Error('network') }
    await open()
    button('수령완료')!.click(); await settle(50)
    expect(h.update).not.toHaveBeenCalled()
    expect(onreleased).not.toHaveBeenCalled()
    expect(button('수령완료')!.disabled).toBe(false)
  })
  it('계약완료의 [방문 출고 처리]는 단계를 바꾸지 않는다(출고검수로 이동)', async () => {
    Element.prototype.scrollIntoView = vi.fn()
    await open({ status: 'confirmed', own_status: 'confirmed' })
    button('방문 출고 처리')!.click(); await settle(50)
    expect(h.submitted).toHaveLength(0)
  })
  it('배송 수령은 기존 [배송완료 확인] 그대로이고 목록을 옮기지 않는다', async () => {
    await open({ pickup_method: 'quick' })
    button('배송완료 확인')!.click(); await settle(50)
    expect(h.submitted).toEqual([{ reservation_id: '77', status: 'in_use' }])
    expect(onreleased).not.toHaveBeenCalled()
  })

  // 방문·배송이 섞인 주문 — 대표 상품이 어느 쪽이든 남은 방문 상품의 [수령완료]가 보여야 한다
  const delivered = { pickup_method: 'crazydelivery', tracking_number: 'B1', dhero_synced_at: new Date().toISOString(), dhero_status_code: 1, order_item_count: 2 }
  const sibling = (pickupMethod: string, status: string) => ({ reservationId: 78, productName: '형제', productCode: null, status, pickupMethod, returnMethod: 'visit', trackingNumber: null })
  it('대표가 두발히어로 배송 상품이어도 방문 상품이 기다리면 [수령완료]가 보인다', async () => {
    h.siblings = [sibling('visit', 'shipped')]
    await open(delivered)
    await settle(50)
    expect(button('수령완료')).toBeDefined()
  })
  it('방문 상품을 이미 전달했으면 두발히어로 건은 자동 전환에 맡긴다', async () => {
    h.siblings = [sibling('visit', 'in_use')]
    await open(delivered)
    await settle(50)
    expect(button('수령완료')).toBeUndefined()
    expect(button('배송완료 확인')).toBeUndefined()
  })
  it('대표 방문 상품은 전달했고 배송 상품만 남았으면 [배송완료 확인]이다', async () => {
    h.siblings = [sibling('quick', 'shipped')]
    await open({ own_status: 'in_use', order_item_count: 2 })
    await settle(50)
    expect(button('수령완료')).toBeUndefined()
    expect(button('배송완료 확인')).toBeDefined()
  })

  it('형제 정보를 못 읽었으면 단계를 바꾸지 않고 다시 읽는다', async () => {
    h.siblings = null
    await open({ own_status: 'in_use', order_item_count: 2 })
    await settle(50)
    h.siblings = [sibling('quick', 'shipped')]
    button('수령완료')!.click(); await settle(50)
    expect(h.submitted).toHaveLength(0)
    expect(button('수령완료')).toBeUndefined()
    button('배송완료 확인')!.click(); await settle(50)
    expect(h.submitted).toEqual([{ reservation_id: '77', status: 'in_use', pickup_group: 'delivery' }])
  })
  it('남은 형제가 두발히어로 접수 건이면 조회 없이 넘기는 버튼을 보이지 않는다', async () => {
    h.siblings = [{ ...sibling('crazydelivery', 'shipped'), trackingNumber: 'B1', dheroSyncedAt: new Date().toISOString(), dheroStatus: '배송접수', dheroStatusCode: 0 }]
    await open({ own_status: 'in_use', order_item_count: 2 })
    await settle(50)
    expect(button('배송완료 확인')).toBeUndefined()
    expect(button('수령완료')).toBeUndefined()
  })
  it('두발히어로 배송완료인데 안 넘어간 형제는 그 예약으로 직접 조회한다', async () => {
    h.siblings = [{ ...sibling('crazydelivery', 'shipped'), trackingNumber: 'B1', dheroSyncedAt: new Date().toISOString(), dheroStatus: '배송완료', dheroStatusCode: 5 }]
    await open({ own_status: 'in_use', order_item_count: 2 })
    await settle(50)
    button('배송완료 확인')!.click(); await settle(50)
    expect(h.submitted).toHaveLength(0)
    expect(vi.mocked(fetch).mock.calls.map((c) => String(c[0]))).toContain('/api/cms/reservations/78/dhero')
  })

  it('거절되면 형제 정보를 다시 읽어 알맞은 버튼으로 바꾼다', async () => {
    h.siblings = [sibling('quick', 'shipped'), { ...sibling('visit', 'shipped'), reservationId: 79 }]
    await open({ own_status: 'in_use', order_item_count: 3 })
    await settle(50)
    h.result = { type: 'failure', status: 400, data: { message: 'x' } }
    h.siblings = [sibling('quick', 'shipped'), { ...sibling('visit', 'in_use'), reservationId: 79 }]
    button('수령완료')!.click(); await settle(80)
    expect(button('수령완료')).toBeUndefined()
    expect(button('배송완료 확인')!.disabled).toBe(false)
  })
  it('형제 정보를 읽는 도중 다시 읽기를 요청해도 버튼이 잠긴 채 남지 않는다', () => {
    const panel = readFileSync('src/lib/components/cms/RentalDetailPanel.svelte', 'utf8')
    const load = panel.slice(panel.indexOf('/rental-siblings`)'), panel.indexOf('interface ProductInfoItem'))
    expect(load).toMatch(/\.finally\(\(\) => \{ rentalSiblingsLoading = false \}\)/)
    expect(load.match(/rentalSiblingsLoading = false/g)).toHaveLength(1)
  })
})
