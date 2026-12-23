// @vitest-environment jsdom
/**
 * 예약취소 = 취소사유 등록 창을 거쳐야 실행된다(2026-12-23)
 *  · [예약취소]만으로는 취소되지 않는다. 사유를 골라 [등록완료]를 눌러야 취소 → 사유 저장 → '취소' 칩으로 이동한다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'

const h = vi.hoisted(() => ({
  submitted: [] as Record<string, string>[],
  result: { type: 'success', data: { ok: true } } as Record<string, unknown>,
  update: vi.fn(async () => undefined),
  log: [] as string[],
  reasonOk: [] as boolean[],
  saved: {} as Record<string, unknown>,
  siblings: [] as Record<string, unknown>[] | null,
  onrefresh: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

vi.mock('$app/navigation', () => ({ goto: vi.fn(), invalidateAll: vi.fn(async () => undefined) }))
vi.mock('$app/state', () => ({ page: { data: { cmsRole: 'manager' }, url: new URL('http://x/cms/rentals') } }))
vi.mock('$lib/utils/toast', () => ({ csToast: h.toast }))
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
      h.log.push('cancel')
      await (cb as ((a: unknown) => Promise<void>) | undefined)?.({ result: h.result, update: h.update })
    }
    form.addEventListener('submit', on)
    return { destroy: () => form.removeEventListener('submit', on) }
  },
}))

const { default: RentalDetailPanel } = await import('$lib/components/cms/RentalDetailPanel.svelte')

const baseRow = {
  reservation_id: 77, reservation_code: 'CS1', status: 'confirmed', own_status: 'confirmed', rental_start: '2099-01-01', rental_end: '2099-01-02',
  rental_days: 1, pickup_method: 'visit', return_method: 'visit', pickup_time: '10:00', return_time: '10:00', user_id: 'u', customer_name: '고객',
  customer_email: 'a@b.c', customer_phone: '010-0000-0000', membership_grade: '', credit_score: 0, product_id: 'p', product_name: '상품',
  product_code: null, product_category: 'camera', product_image_url: null, order_id: null, order_key: null, order_amount: null,
  discount_amount: null, coupon_discount_amount: null, total_amount: null, selected_points: null, order_delivery_fee: null, tax_amount: null,
  payment_status: null, contract_id: null, contract_status: null, contract_pdf_url: null, auto_signed_at: null, customer_signed_at: null,
  signing_sent_at: null, signing_token: null, created_at: '2026-01-01T00:00:00Z', total_count: 1, order_item_count: 1,
}

let target: HTMLElement
let app: ReturnType<typeof mount> | null = null
let oncancelled: ReturnType<typeof vi.fn>
const settle = async (ms = 20) => { await new Promise((r) => setTimeout(r, ms)); flushSync() }
const modal = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="취소사유등록"]')
const cancelButtons = () => [...target.querySelectorAll('button')].filter((b) => b.textContent?.trim() === '예약취소')
const submitBtn = () => [...modal()!.querySelectorAll('button')].find((b) => /등록완료|처리 중/.test(b.textContent ?? ''))!

async function open(row: Record<string, unknown> = {}, isRentalView = true, moves = true): Promise<void> {
  app = mount(RentalDetailPanel, {
    target,
    props: { row: { ...baseRow, ...row }, cmsRole: 'manager', isRentalView, onclose: () => undefined, onrefresh: h.onrefresh, oncancelled: moves ? oncancelled : undefined, oncancelstate: (p: boolean) => h.log.push(`state:${p}`) } as never,
  })
  await settle()
}
async function pick(label: string): Promise<void> {
  modal()!.querySelector<HTMLInputElement>('input[aria-label="취소·환불 사유 선택"]')!.dispatchEvent(new FocusEvent('focus'))
  await settle()
  ;[...modal()!.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((o) => o.textContent?.includes(label))!.click()
  await settle()
}

beforeEach(() => {
  h.submitted.length = 0; h.log.length = 0; h.reasonOk = []; h.saved = {}; h.siblings = []
  h.result = { type: 'success', data: { ok: true } }
  for (const f of [h.update, h.onrefresh, ...Object.values(h.toast)]) f.mockClear()
  oncancelled = vi.fn(async () => { h.log.push('move') })
  target = document.createElement('div')
  document.body.appendChild(target)
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    let ok = true
    if (init?.method === 'PUT' && String(url).includes('/cancel-reason')) { ok = h.reasonOk.shift() ?? true; h.log.push(`reason:${init.body as string}`) }
    if (init?.method === 'POST' && String(url).includes('/confirm-cancel')) h.log.push('confirm')
    const saved = !init?.method && String(url).includes('/cancel-reason') ? h.saved : {}
    const siblings = String(url).includes('/rental-siblings') ? { siblings: h.siblings } : {}
    return { ok, status: ok ? 200 : 500, json: async () => ({ ok, ...saved, ...siblings }) }
  }))
})
afterEach(async () => { if (app) await unmount(app); app = null; target.remove(); vi.unstubAllGlobals() })

describe('예약취소 → 취소사유 등록 창', () => {
  it('계약완료: 버튼을 여러 번 눌러도 창만 열리고 취소되지 않으며, 전액 환불을 알린다', async () => {
    await open()
    cancelButtons()[0].click(); await settle()
    cancelButtons()[0].click(); await settle()
    expect(modal()).not.toBeNull()
    expect(document.querySelectorAll('[role="dialog"][aria-label="취소사유등록"]')).toHaveLength(1)
    expect(h.submitted).toHaveLength(0)
    expect(h.toast.warning.mock.calls.flat().join()).toContain('전액 환불')
  })
  it('사유를 고르지 않으면 [등록완료]를 눌러도 취소되지 않는다', async () => {
    await open()
    cancelButtons()[0].click(); await settle()
    h.toast.warning.mockClear()
    submitBtn().click(); await settle()
    expect(h.submitted).toHaveLength(0)
    expect(h.toast.warning).toHaveBeenCalledTimes(1)
    expect(modal()).not.toBeNull()
  })
  it('닫기를 누르면 취소되지 않는다', async () => {
    await open()
    cancelButtons()[0].click(); await settle()
    modal()!.querySelector<HTMLButtonElement>('[aria-label="닫기"]')!.click(); await settle()
    expect(modal()).toBeNull()
    expect(h.submitted).toHaveLength(0)
  })
  it('사유를 고르고 [등록완료]를 두 번 눌러도 취소 → 사유 저장 → 취소 목록 이동이 한 번씩만 일어난다', async () => {
    await open()
    cancelButtons()[0].click(); await settle()
    await pick('기타')
    const note = modal()!.querySelector<HTMLInputElement>('input[aria-label="취소·환불 추가 사유"]')!
    note.value = '메모'; note.dispatchEvent(new Event('input', { bubbles: true })); await settle()
    const b = submitBtn()
    b.click(); b.click(); await settle(50)
    expect(h.submitted).toEqual([{ reservation_id: '77', status: 'cancelled' }])
    expect(h.log).toEqual(['state:true', 'cancel', `reason:${JSON.stringify({ code: 'other', note: '메모' })}`, 'move'])
    expect(oncancelled).toHaveBeenCalledWith(77)
    expect(modal()).toBeNull()
  })
  it('취소에 실패하면 사유를 저장하지 않고 창과 입력을 그대로 둔다', async () => {
    h.result = { type: 'failure', status: 400, data: { message: 'x' } }
    await open()
    cancelButtons()[0].click(); await settle()
    await pick('기타')
    submitBtn().click(); await settle(50)
    expect(h.log).toEqual(['state:true', 'cancel', 'state:false'])
    expect(oncancelled).not.toHaveBeenCalled()
    expect(modal()!.querySelector<HTMLInputElement>('input[aria-label="취소·환불 사유 선택"]')!.value).toBe('기타')
    expect(submitBtn().disabled).toBe(false)
  })
  it('통신이 끊겨도 오류 화면으로 넘어가지 않고 창과 입력을 그대로 둔다', async () => {
    h.result = { type: 'error', error: new Error('net') }
    await open()
    cancelButtons()[0].click(); await settle()
    await pick('기타')
    submitBtn().click(); await settle(50)
    expect(h.update).not.toHaveBeenCalled()
    expect(h.toast.error).toHaveBeenCalledTimes(1)
    expect(submitBtn().disabled).toBe(false)
  })
  it.each(['visit', 'delivery', 'quick', 'locker'])('%s 출고중은 [예약취소]만 열리고 예약변경은 잠긴 채, 등록완료로 취소된다', async (pickup_method) => {
    await open({ status: 'shipped', own_status: 'shipped', pickup_method })
    const change = [...target.querySelectorAll('button')].find((b) => b.textContent?.trim() === '예약변경')!
    expect(change.disabled).toBe(true)
    expect(cancelButtons()[0].disabled).toBe(false)
    cancelButtons()[0].click(); await settle()
    await pick('기타')
    submitBtn().click(); await settle(50)
    expect(h.submitted).toEqual([{ reservation_id: '77', status: 'cancelled' }])
  })
  it.each([['shipped', false], ['in_use', true]])('방문·배송이 섞인 출고중 주문은 배송 상품이 %s 이면 잠금=%s', async (status, locked) => {
    h.siblings = [{ reservationId: 78, status, pickupMethod: 'delivery', returnMethod: 'delivery', productName: 'B', productCode: null }]
    await open({ status: 'shipped', own_status: 'shipped', order_item_count: 2 })
    expect(cancelButtons()[0].disabled).toBe(locked)
  })
  it('방문 상품만 여러 개인 출고중 주문은 취소할 수 있다', async () => {
    h.siblings = [{ reservationId: 78, status: 'shipped', pickupMethod: 'visit', returnMethod: 'visit', productName: 'B', productCode: null }]
    await open({ status: 'shipped', own_status: 'shipped', order_item_count: 2 })
    expect(cancelButtons()[0].disabled).toBe(false)
  })
  it('방문 상품 일부만 출고된 주문(주문 상태 계약완료)도 취소할 수 있다', async () => {
    h.siblings = [{ reservationId: 78, status: 'shipped', pickupMethod: 'visit', returnMethod: 'visit', productName: 'B', productCode: null }]
    await open({ order_item_count: 2 })
    expect(cancelButtons()[0].disabled).toBe(false)
  })
  it.each(['completed', 'damage_claimed', 'in_use'])('계약완료 주문이라도 함께 담긴 상품이 %s 이면 취소·예약변경 모두 잠긴다', async (status) => {
    h.siblings = [{ reservationId: 78, status, pickupMethod: 'visit', returnMethod: 'visit', productName: 'B', productCode: null }]
    await open({ order_item_count: 2 })
    expect(cancelButtons()[0].disabled).toBe(true)
    expect([...target.querySelectorAll('button')].find((b) => b.textContent?.trim() === '예약변경')!.disabled).toBe(true)
  })
  it('형제 정보를 못 읽으면 버튼은 열어 두고, 서버가 거절하면 창과 입력을 그대로 둔다', async () => {
    h.siblings = null
    h.result = { type: 'failure', status: 409, data: { message: '취소할 수 없습니다' } }
    await open({ order_item_count: 2 })
    expect(cancelButtons()[0].disabled).toBe(false)
    cancelButtons()[0].click(); await settle()
    await pick('기타')
    submitBtn().click(); await settle(50)
    expect(h.toast.error).toHaveBeenCalledTimes(1)
    expect(submitBtn().disabled).toBe(false)
    expect(oncancelled).not.toHaveBeenCalled()
  })
  it('목록 이동이 없는 화면(간트·상담)에서는 취소 뒤 패널을 새로 읽는다', async () => {
    await open({}, true, false)
    cancelButtons()[0].click(); await settle()
    await pick('기타')
    submitBtn().click(); await settle(50)
    expect(h.onrefresh).toHaveBeenCalledTimes(1)
    expect(modal()).toBeNull()
  })
  it('사유 목록이 펼쳐져 있을 때 Esc 는 목록만 닫고, 한 번 더 누르면 창을 닫는다', async () => {
    await open()
    cancelButtons()[0].click(); await settle()
    const input = modal()!.querySelector<HTMLInputElement>('input[aria-label="취소·환불 사유 선택"]')!
    input.dispatchEvent(new FocusEvent('focus')); await settle()
    const esc = () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    esc(); await settle()
    expect(modal()).not.toBeNull()
    expect(modal()!.querySelectorAll('[role="option"]')).toHaveLength(0)
    esc(); await settle()
    expect(modal()).toBeNull()
  })
  it('고객이 취소한 건에 이미 저장된 사유·메모가 있으면 채워서 연다', async () => {
    h.saved = { code: 'other', note: '이전 메모' }
    await open({ status: 'cancelled', own_status: 'cancelled', cancel_pending: true })
    cancelButtons()[0].click(); await settle()
    submitBtn().click(); await settle(50)
    expect(h.log.find((l) => l.startsWith('reason:'))).toBe(`reason:${JSON.stringify({ code: 'other', note: '이전 메모' })}`)
  })
  it('사유 저장이 한 번 실패하면 다시 시도하고, 끝내 실패하면 알린 뒤 취소 목록으로 보낸다', async () => {
    h.reasonOk = [false, false]
    await open()
    cancelButtons()[0].click(); await settle()
    await pick('기타')
    submitBtn().click(); await settle(50)
    expect(h.log.filter((l) => l.startsWith('reason:'))).toHaveLength(2)
    expect(h.log.at(-1)).toBe('move')
    expect(h.toast.error).toHaveBeenCalledTimes(1)
  })
  it('신청대기: 헤더·하단 [예약취소] 모두 창을 연다', async () => {
    await open({ status: 'hold', own_status: 'hold' }, false)
    const n = cancelButtons().length
    expect(n).toBe(2)
    for (let i = 0; i < n; i++) {
      cancelButtons()[i].click(); await settle()
      expect(modal()).not.toBeNull()
      modal()!.querySelector<HTMLButtonElement>('[aria-label="닫기"]')!.click(); await settle()
    }
    expect(h.submitted).toHaveLength(0)
  })
  it('고객이 이미 취소한 건: 사유를 먼저 저장한 뒤 취소를 확인하고 이동한다', async () => {
    await open({ status: 'cancelled', own_status: 'cancelled', cancel_pending: true })
    cancelButtons()[0].click(); await settle()
    expect(h.log).toEqual([])
    await pick('기타')
    submitBtn().click(); await settle(50)
    expect(h.submitted).toHaveLength(0)
    expect(h.log.filter((l) => !l.startsWith('state'))).toEqual([`reason:${JSON.stringify({ code: 'other', note: '' })}`, 'confirm', 'move'])
  })
})
