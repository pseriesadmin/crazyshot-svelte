/**
 * 반납 방법 화면 — 저장 전 배송비 안내 (#870 정책의 화면 안내)
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { returnDeliveryNotice } from '$lib/utils/returnDeliveryNotice'

const base = {
  status: 'hold', pickupMethod: 'crazydelivery', currentReturnMethod: 'visit',
  selectedMethod: 'crazydelivery', deliveryMethods: ['crazydelivery'],
}

describe('[TDD] 배송 반납 안내', () => {
  it('RDN-1: 신청대기에서 배송 수령 예약이 반납을 배송으로 고르면 배송비 추가를 알린다', () => {
    expect(returnDeliveryNotice(base)).toBe('배송 반납으로 바꾸면 배송비가 추가될 수 있어요.')
  })

  it('RDN-2: 신청대기가 지난 예약은 배송비 대신 상담채팅을 안내한다', () => {
    for (const status of ['pending', 'confirmed', 'shipped']) {
      expect(returnDeliveryNotice({ ...base, status }), status)
        .toBe('계약·결제 뒤에는 배송 반납으로 바꿀 수 없어요. 상담채팅으로 문의해 주세요.')
    }
  })

  it('RDN-3: 배송이 아닌 방법을 고르거나, 이미 배송 반납이거나, 수령이 배송이 아니면 안내하지 않는다', () => {
    expect(returnDeliveryNotice({ ...base, selectedMethod: 'locker' })).toBeNull()
    expect(returnDeliveryNotice({ ...base, selectedMethod: '' })).toBeNull()
    expect(returnDeliveryNotice({ ...base, currentReturnMethod: 'crazydelivery' })).toBeNull()
    expect(returnDeliveryNotice({ ...base, pickupMethod: 'visit' })).toBeNull()
    expect(returnDeliveryNotice({ ...base, pickupMethod: null })).toBeNull()
  })

  it('RDN-4: 화면과 로더가 연결돼 있다', () => {
    const dir = 'src/routes/account/rental/[id]/return-method'
    expect(readFileSync(`${dir}/+page.svelte`, 'utf8')).toContain('returnDeliveryNotice(')
    const load = readFileSync(`${dir}/+page.server.ts`, 'utf8')
    expect(load).toContain("from('rental_method_options')")
    expect(load).toContain('pickup_method')
  })
})
