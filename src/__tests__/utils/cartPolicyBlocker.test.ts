import { describe, it, expect } from 'vitest'
import { cartPolicyBlockMessage, hasPaidOption, type PolicyLine } from '$lib/utils/cartPolicyBlocker'
import { planFollowOptionSync } from '$lib/utils/followOptionSync'

const opt = (over: Partial<PolicyLine['options'][number]> = {}) => ({
  optionProductId: 'a', qty: 1, unitPrice: 10000, unitPrice12h: null, ...over,
})
const line = (over: Partial<PolicyLine> = {}): PolicyLine => ({
  mainId: 'main', priceDisplayMode: null, qty: 1, options: [], ...over,
})

describe('장바구니 요금 표기·옵션 설정 차단', () => {
  it('설정이 없으면 막지 않는다', () => {
    expect(cartPolicyBlockMessage([line({ options: [opt()] })])).toBeNull()
  })

  it('입고예정·가격문의 상품은 막는다', () => {
    expect(cartPolicyBlockMessage([line({ priceDisplayMode: 'coming_soon' })])).toContain('예약신청을 받지 않는')
    expect(cartPolicyBlockMessage([line({ priceDisplayMode: 'inquiry' })])).toContain('예약신청을 받지 않는')
  })

  it('옵션상품담기는 유료 옵션이 1개 이상 있어야 한다', () => {
    const m = (options: PolicyLine['options']) => cartPolicyBlockMessage([line({ priceDisplayMode: 'options_only', options })])
    expect(m([])).toContain('1개 이상')
    expect(m([opt({ isFree: true, unitPrice: 0 })])).toContain('1개 이상')
    expect(m([opt({ qty: 0 })])).toContain('1개 이상')
    expect(m([opt()])).toBeNull()
    expect(hasPaidOption([opt({ unitPrice: 0, unitPrice12h: 5000 })])).toBe(false)
  })

  it('단일 선택 옵션은 같은 본상품 안에서 한 종류만', () => {
    const a = opt({ optionProductId: 'a', singleSelect: true, qty: 2 })
    const b = opt({ optionProductId: 'b', singleSelect: true })
    expect(cartPolicyBlockMessage([line({ options: [a] })])).toBeNull()
    expect(cartPolicyBlockMessage([line({ options: [a] }), line({ options: [b] })])).toContain('하나만')
    expect(cartPolicyBlockMessage([line({ options: [a] }), line({ mainId: 'other', options: [b] })])).toBeNull()
  })

  it('본 상품 수량으로 제한한 옵션은 본상품 수량 합을 넘지 못한다', () => {
    const o = opt({ limitToMainQty: true, qty: 2 })
    expect(cartPolicyBlockMessage([line({ qty: 1, options: [o] })])).toContain('상품 수량')
    expect(cartPolicyBlockMessage([line({ qty: 2, options: [o] })])).toBeNull()
  })

  it('본상품 수량이 줄면 제한 옵션 수량도 따라 줄인다(늘리지는 않는다)', () => {
    const o = { optionProductId: 'a', name: 'A', qty: 3, unitPrice: 1, qtyFollowsMain: false, isRequired: false, limitToMainQty: true }
    expect(planFollowOptionSync([o], 2, () => 10).payload[0].qty).toBe(2)
    expect(planFollowOptionSync([{ ...o, qty: 1 }], 4, () => 10).changed).toBe(false)
  })
})
