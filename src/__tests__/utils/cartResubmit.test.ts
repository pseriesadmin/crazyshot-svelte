/**
 * 장바구니에서 신청이 접수된 뒤 같은 화면에서 다시 누를 때(쿠폰 제외·0원 확정 거절·결제창 닫기),
 * 접수한 구성 그대로만 다시 받고, 접수한 예약은 재발행·승격을 다시 하지 않는다.
 */
import { describe, it, expect } from 'vitest'
import { rememberSubmitted, splitResubmit } from '$lib/utils/cartResubmit'

interface Item { reservationIds: string[]; date: string }
const sig = (it: Item) => it.date
const item = (ids: string[], date = '2027-01-01'): Item => ({ reservationIds: ids, date })
const submitted = (items: Item[]) => {
  const memo = new Map<string, string>()
  rememberSubmitted(memo, items, sig)
  return memo
}

describe('[TDD] 접수 후 재신청', () => {
  it('RS-1: 처음 신청은 전부 준비 대상', () => {
    const items = [item(['1']), item(['2', '3'])]
    expect(splitResubmit(new Map(), items, sig, false)).toEqual({ fresh: items, resave: [], blocked: null })
  })

  it('RS-2: 접수한 구성 그대로면 준비·저장 없이 주문 계산만 다시 한다', () => {
    const items = [item(['1']), item(['2', '3'])]
    expect(splitResubmit(submitted(items), items, sig, false)).toEqual({ fresh: [], resave: [], blocked: null })
  })

  it('RS-3: 접수한 예약의 일정·방식이 바뀌면 막는다', () => {
    expect(splitResubmit(submitted([item(['1'])]), [item(['1'], '2027-02-02')], sig, false).blocked).toBe('changed')
  })

  it('RS-4: 접수한 상품을 빼거나(선택 해제) 수량을 줄이면 막는다', () => {
    const memo = submitted([item(['1']), item(['2', '3'])])
    expect(splitResubmit(memo, [item(['1'])], sig, false).blocked).toBe('composition')
    expect(splitResubmit(memo, [item(['1']), item(['2'])], sig, false).blocked).toBe('composition')
    expect(splitResubmit(memo, [item(['1'])], sig, true).blocked).toBe('composition')
  })

  it('RS-5: 수량을 늘리거나 상품을 더 담아도 막는다', () => {
    const memo = submitted([item(['1'])])
    expect(splitResubmit(memo, [item(['1', '2'])], sig, false).blocked).toBe('composition')
    expect(splitResubmit(memo, [item(['1']), item(['9'])], sig, true).blocked).toBe('composition')
  })

  it('RS-6: 판매 직접결제 재시도는 수령 정보를 바꿔도 막지 않고 다시 저장한다', () => {
    const next = [item(['1'], '2027-02-02')]
    expect(splitResubmit(submitted([item(['1'])]), next, sig, true)).toEqual({ fresh: [], resave: next, blocked: null })
  })
})
