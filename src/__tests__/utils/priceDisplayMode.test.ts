import { describe, it, expect } from 'vitest'
import {
  parsePriceDisplayMode,
  priceDisplayModeError,
  priceDisplayLabel,
  isBookingBlockedByMode,
} from '$lib/utils/priceDisplayMode'
import { stripServerGuardPrefix } from '$lib/utils/pickupLeadTime'

const blank = { price12h: null, price24h: null, saleOnly: false }

describe('요금 대체 표기', () => {
  it('아는 값만 읽고 나머지는 표기 없음', () => {
    expect(parsePriceDisplayMode('coming_soon')).toBe('coming_soon')
    expect(parsePriceDisplayMode('inquiry')).toBe('inquiry')
    expect(parsePriceDisplayMode('options_only')).toBe('options_only')
    expect(parsePriceDisplayMode('')).toBeNull()
    expect(parsePriceDisplayMode('free')).toBeNull()
    expect(parsePriceDisplayMode(null)).toBeNull()
  })

  it('입고예정·가격문의만 예약신청을 막고 문구를 보여준다', () => {
    expect(isBookingBlockedByMode('coming_soon')).toBe(true)
    expect(isBookingBlockedByMode('inquiry')).toBe(true)
    expect(isBookingBlockedByMode('options_only')).toBe(false)
    expect(isBookingBlockedByMode(null)).toBe(false)
    expect(priceDisplayLabel('coming_soon')).toBe('입고예정')
    expect(priceDisplayLabel('inquiry')).toBe('가격문의')
    expect(priceDisplayLabel('options_only')).toBe('')
    expect(priceDisplayLabel(null)).toBe('')
  })

  it('옵션상품담기는 12시간·24시간 요금이 비어 있고 판매전용이 아닐 때만', () => {
    expect(priceDisplayModeError('options_only', blank)).toBeNull()
    expect(priceDisplayModeError('options_only', { ...blank, price12h: 0, price24h: 0 })).toBeNull()
    expect(priceDisplayModeError('options_only', { ...blank, price24h: 10000 })).not.toBeNull()
    expect(priceDisplayModeError('options_only', { ...blank, price12h: 10000 })).not.toBeNull()
    expect(priceDisplayModeError('options_only', { ...blank, saleOnly: true })).not.toBeNull()
  })

  it('판매전용에는 어떤 표기도 두지 않는다', () => {
    expect(priceDisplayModeError('coming_soon', { ...blank, saleOnly: true })).not.toBeNull()
    expect(priceDisplayModeError('coming_soon', { ...blank, price24h: 10000 })).toBeNull()
    expect(priceDisplayModeError(null, { ...blank, saleOnly: true })).toBeNull()
  })

  it('서버 거절 문구는 코드 이름을 떼고 보여준다', () => {
    expect(stripServerGuardPrefix('PRICE_BLOCKED: 지금은 예약신청을 받지 않는 상품입니다.')).toBe('지금은 예약신청을 받지 않는 상품입니다.')
  })
})
