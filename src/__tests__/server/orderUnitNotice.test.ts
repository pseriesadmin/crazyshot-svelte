/**
 * 장바구니 일괄 신청 = 예약 1건 — 단계 안내는 예약당 한 번 (2026-12-04)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockPush = vi.fn(async (..._args: unknown[]) => undefined)
vi.mock('$lib/server/push', () => ({ sendReservationLifecyclePush: (...a: unknown[]) => mockPush(...a) }))
vi.mock('$lib/server/products/resolveParentProductFields', () => ({ applyParentFieldsToRowProducts: vi.fn(async () => undefined) }))

import { planOrderStageNotice, sendOrderStageNotice, sendOrderChangeNotice, orderUnitLabel } from '$lib/server/orderUnitNotice'

type Unit = { id: number; status: string; name?: string; pickup_method?: string; return_method?: string }

function makeAdmin(units: Unit[], opts: { orderId?: number | null; fail?: boolean } = {}) {
  const orderId = opts.orderId === undefined ? 9 : opts.orderId
  const rpc = vi.fn(async (..._args: unknown[]) => ({ data: { ok: true }, error: null }))
  const from = (table: string) => {
    if (opts.fail && table === 'rental_reservations') throw new Error('down')
    const filters: Record<string, unknown> = {}
    const result = () => {
      if (table === 'order_items') {
        if ('reservation_id' in filters) return { data: orderId == null ? null : { order_id: orderId }, error: null }
        return { data: units.map((u) => ({ reservation_id: u.id })), error: null }
      }
      const ids = (filters.ids as number[] | undefined) ?? [filters.id as number]
      const rows = units.filter((u) => ids.includes(u.id)).map((u) => ({ id: u.id, status: u.status, pickup_method: u.pickup_method ?? 'delivery', return_method: u.return_method ?? 'delivery', products: { name: u.name ?? `장비${u.id}` } }))
      return { data: 'ids' in filters ? rows : (rows[0] ?? null), error: null }
    }
    const q: Record<string, unknown> = {
      select: () => q,
      eq: (c: string, v: unknown) => { filters[c] = v; return q },
      in: (_c: string, v: unknown) => { filters.ids = v; return q },
      maybeSingle: async () => result(),
      then: (ok: (v: unknown) => unknown) => Promise.resolve(result()).then(ok),
    }
    return q
  }
  return { rpc, from } as never as { rpc: typeof rpc }
}

beforeEach(() => mockPush.mockClear())

describe('orderUnitLabel', () => {
  it('1개면 표기 없음, 여러 개면 대표명 외 N개 상품', () => {
    expect(orderUnitLabel('A7', 1)).toBeUndefined()
    expect(orderUnitLabel('A7', 3)).toBe('A7 외 2개 상품')
  })
})

describe('planOrderStageNotice', () => {
  it('첫 장비가 단계에 도달하면 보내고 대표명 외 N개 상품을 붙인다', async () => {
    const a = makeAdmin([{ id: 1, status: 'shipped', name: 'A7' }, { id: 2, status: 'confirmed' }, { id: 3, status: 'confirmed' }])
    expect(await planOrderStageNotice(a as never, 1, 'shipped')).toEqual({ send: true, label: 'A7 외 2개 상품' })
  })
  it.each([
    ['shipped', 'shipped'], ['shipped', 'in_use'], ['in_use', 'in_use'], ['in_use', 'returned'],
    ['return_requested', 'return_requested'], ['return_requested', 'completed'],
  ])('%s 안내는 같은 예약의 다른 장비가 이미 %s 이면 보내지 않는다', async (stage, sibling) => {
    const a = makeAdmin([{ id: 1, status: sibling }, { id: 2, status: stage }])
    expect((await planOrderStageNotice(a as never, 2, stage)).send).toBe(false)
  })
  it('다른 장비가 이전 단계면 보낸다(반출중이어도 대여 시작 안내는 처음)', async () => {
    const a = makeAdmin([{ id: 1, status: 'shipped' }, { id: 2, status: 'in_use' }])
    expect((await planOrderStageNotice(a as never, 2, 'in_use')).send).toBe(true)
  })
  it('취소된 장비는 수에서 뺀다', async () => {
    const a = makeAdmin([{ id: 1, status: 'in_use' }, { id: 2, status: 'cancelled' }])
    expect(await planOrderStageNotice(a as never, 1, 'in_use')).toEqual({ send: true })
  })
  it('주문에 묶이지 않은 예약은 그대로 보낸다', async () => {
    const a = makeAdmin([{ id: 1, status: 'in_use' }], { orderId: null })
    expect(await planOrderStageNotice(a as never, 1, 'in_use')).toEqual({ send: true })
  })
  it('조회에 실패하면 안내를 놓치지 않도록 보낸다', async () => {
    const a = makeAdmin([{ id: 1, status: 'in_use' }, { id: 2, status: 'in_use' }], { fail: true })
    expect(await planOrderStageNotice(a as never, 2, 'in_use')).toEqual({ send: true })
  })
})

describe('방문·배송이 섞인 예약', () => {
  it.each(['in_use', 'returned'])('방문 수령 장비가 %s 여도 배송 장비의 반출 안내는 나간다', async (st) => {
    const a = makeAdmin([{ id: 1, status: st, pickup_method: 'visit' }, { id: 2, status: 'shipped' }])
    expect((await planOrderStageNotice(a as never, 2, 'shipped')).send).toBe(true)
  })
  it('방문 수령 장비가 출고중이어도 배송 장비의 반출 안내는 나간다', async () => {
    const a = makeAdmin([{ id: 1, status: 'shipped', pickup_method: 'visit' }, { id: 2, status: 'shipped' }])
    expect((await planOrderStageNotice(a as never, 2, 'shipped')).send).toBe(true)
  })
  it('방문 수령은 출고중이 돼도 "발송됐어요" 안내를 보내지 않는다(단건·여러 장비)', async () => {
    const one = makeAdmin([{ id: 1, status: 'shipped', pickup_method: 'visit' }], { orderId: null })
    expect((await planOrderStageNotice(one as never, 1, 'shipped')).send).toBe(false)
    const many = makeAdmin([{ id: 1, status: 'shipped', pickup_method: 'visit' }, { id: 2, status: 'shipped', pickup_method: 'visit' }])
    expect((await planOrderStageNotice(many as never, 1, 'shipped', [1, 2])).send).toBe(false)
  })
  it('방문 수령도 수령완료(대여중) 안내는 나간다', async () => {
    const a = makeAdmin([{ id: 1, status: 'in_use', pickup_method: 'visit' }], { orderId: null })
    expect((await planOrderStageNotice(a as never, 1, 'in_use')).send).toBe(true)
  })
  it('방문 반납이 끝난 장비가 있어도 배송 반납 장비의 반납 안내는 나간다', async () => {
    const a = makeAdmin([{ id: 1, status: 'returned', return_method: 'visit' }, { id: 2, status: 'return_requested' }])
    expect((await planOrderStageNotice(a as never, 2, 'return_requested')).send).toBe(true)
  })
  it('방문 반납 장비라도 반납요청 상태면 이미 안내된 것으로 본다', async () => {
    const a = makeAdmin([{ id: 1, status: 'return_requested', return_method: 'visit' }, { id: 2, status: 'return_requested' }])
    expect((await planOrderStageNotice(a as never, 2, 'return_requested')).send).toBe(false)
  })
})

describe('버튼 하나로 여러 장비를 함께 처리한 경우(이번 처리분 제외)', () => {
  it('이번에 함께 바꾼 장비끼리는 서로를 이유로 안내를 막지 않는다', async () => {
    const a = makeAdmin([{ id: 1, status: 'shipped', name: 'A7' }, { id: 2, status: 'shipped' }])
    expect(await planOrderStageNotice(a as never, 1, 'shipped', [1, 2])).toEqual({ send: true, label: 'A7 외 1개 상품' })
  })
  it('먼저 스캔해 안내한 장비가 있으면 나머지를 처리해도 다시 보내지 않는다', async () => {
    const a = makeAdmin([{ id: 1, status: 'shipped' }, { id: 2, status: 'shipped' }, { id: 3, status: 'shipped' }])
    expect((await planOrderStageNotice(a as never, 2, 'shipped', [2, 3])).send).toBe(false)
  })
})

describe('sendOrderStageNotice', () => {
  it('대화카드 1건 + 푸시 1건에 같은 상품 표기를 쓴다', async () => {
    const a = makeAdmin([{ id: 1, status: 'in_use', name: 'A7' }, { id: 2, status: 'shipped' }])
    await sendOrderStageNotice(a as never, 1, 'in_use', 'rental_confirm')
    expect(a.rpc).toHaveBeenCalledWith('send_rental_chat_notification', { p_reservation_id: 1, p_notify_type: 'rental_confirm', p_product_label: 'A7 외 1개 상품' })
    expect(mockPush).toHaveBeenCalledTimes(1)
    expect(mockPush.mock.calls[0].slice(1)).toEqual([1, 'rental_confirm', { productNameOverride: 'A7 외 1개 상품' }])
  })
  it('이미 안내된 단계면 아무것도 보내지 않는다', async () => {
    const a = makeAdmin([{ id: 1, status: 'in_use' }, { id: 2, status: 'in_use' }])
    await sendOrderStageNotice(a as never, 2, 'in_use', 'rental_confirm')
    expect(a.rpc).not.toHaveBeenCalled()
    expect(mockPush).not.toHaveBeenCalled()
  })
})

describe('sendOrderChangeNotice (예약변경)', () => {
  it('장비가 여러 개여도 푸시는 1번, 이미 취소된 장비는 카드·표기에서 뺀다', async () => {
    const a = makeAdmin([{ id: 1, status: 'hold', name: 'A7' }, { id: 2, status: 'hold' }, { id: 3, status: 'cancelled' }])
    await sendOrderChangeNotice(a as never, 2, [1, 2, 3])
    expect(a.rpc).toHaveBeenCalledWith('send_rental_chat_notification_batch', { p_reservation_ids: [1, 2], p_notify_type: 'payment_cancelled_reissue' })
    expect(mockPush).toHaveBeenCalledTimes(1)
    expect(mockPush.mock.calls[0].slice(1)).toEqual([1, 'payment_cancelled_reissue', { productNameOverride: 'A7 외 1개 상품' }])
    // 대표 = 묶음 카드와 같은 가장 작은 예약 id
    expect(mockPush.mock.calls[0][1]).toBe(1)
  })
  it('상태 조회에 실패하면 받은 목록 그대로 카드 1건 + 푸시 1건', async () => {
    const a = makeAdmin([{ id: 1, status: 'hold' }, { id: 2, status: 'hold' }], { fail: true })
    await sendOrderChangeNotice(a as never, 1, [1, 2])
    expect(a.rpc).toHaveBeenCalledWith('send_rental_chat_notification_batch', { p_reservation_ids: [1, 2], p_notify_type: 'payment_cancelled_reissue' })
    expect(mockPush).toHaveBeenCalledTimes(1)
  })
})
