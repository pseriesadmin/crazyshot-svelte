import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  parsePriceDisplayMode,
  priceDisplayModeError,
  priceDisplayLabel,
  priceDisplayBadgeLabel,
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

describe('상품상세 요금 자리 배지 문구', () => {
  it('옵션상품담기도 배지 문구를 갖고, priceDisplayLabel(장바구니·검색 제안·하입팩 배너 문구)은 그대로 비어 있다', () => {
    expect(priceDisplayBadgeLabel('options_only')).toBe('옵션상품담기')
    expect(priceDisplayBadgeLabel('coming_soon')).toBe('입고예정')
    expect(priceDisplayBadgeLabel('inquiry')).toBe('가격문의')
    expect(priceDisplayBadgeLabel(null)).toBe('')
    expect(priceDisplayLabel('options_only')).toBe('')
  })

  it('상품상세 요금 자리가 배지 문구 함수(priceDisplayBadgeLabel)로 배지를 그린다', () => {
    const src = readFileSync('src/routes/products/[id]/+page.svelte', 'utf8')
    expect(src).toContain('{:else if priceDisplayBadgeLabel(priceMode)}')
    expect(src).toContain('<PriceModeBadge label={priceDisplayBadgeLabel(priceMode)} large />')
  })

  it.each([
    'src/lib/components/products/ProductDPCard.svelte',
    'src/routes/+page.svelte',
    'src/routes/products/+page.svelte',
  ])('상품 카드·목록(%s)도 옵션상품담기 배지 문구 함수를 쓴다', (file) => {
    const src = readFileSync(file, 'utf8')
    expect(src).toContain('priceDisplayBadgeLabel')
    expect(src).not.toMatch(/\bpriceDisplayLabel\b/)
  })
})
