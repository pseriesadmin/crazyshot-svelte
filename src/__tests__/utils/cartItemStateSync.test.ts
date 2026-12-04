/**
 * 화면을 다시 읽은 뒤 장바구니 카드 상태 맞추기 (2026-12-04)
 * 같은 상품 2대 중 1대만 접수되면 카드가 갈라진다 — 남은 카드가 옛 예약번호 목록을 들고 있으면 재신청이 계속 실패한다.
 */
import { describe, it, expect } from 'vitest'
import { syncItemsWithGroups } from '$lib/utils/cartLineGrouping'

type Item = { id: string; reservationIds: string[]; checked: boolean }
const create = (g: { canonicalReservationId: string; reservationIds: string[] }): Item => ({
  id: g.canonicalReservationId, reservationIds: g.reservationIds, checked: true,
})
const group = (...ids: string[]) => ({ canonicalReservationId: ids[0], reservationIds: ids })

describe('syncItemsWithGroups', () => {
  it('카드가 갈라지면 남은 카드의 예약번호도 새 목록으로 바뀌어 번호가 겹치지 않는다', () => {
    const prev: Item[] = [{ id: '10', reservationIds: ['10', '11'], checked: false }]
    const next = syncItemsWithGroups([group('10'), group('11')], prev, create)
    expect(next.flatMap((i) => i.reservationIds)).toEqual(['10', '11'])
    expect(next[0].checked).toBe(false) // 화면 상태(선택 등)는 유지
  })
  it('갈라진 카드를 지운 뒤에는 취소된 번호가 남지 않는다', () => {
    const prev: Item[] = [{ id: '10', reservationIds: ['10', '11'], checked: true }]
    expect(syncItemsWithGroups([group('10')], prev, create)[0].reservationIds).toEqual(['10'])
  })
  it('처음 보는 카드는 새로 만들고, 사라진 카드는 뺀다', () => {
    const prev: Item[] = [{ id: '9', reservationIds: ['9'], checked: false }]
    expect(syncItemsWithGroups([group('12', '13')], prev, create)).toEqual([{ id: '12', reservationIds: ['12', '13'], checked: true }])
  })
})
