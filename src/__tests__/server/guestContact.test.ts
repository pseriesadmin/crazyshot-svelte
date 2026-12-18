import { describe, it, expect } from 'vitest'
import { normalizeKrMobile, maskKrMobile } from '$lib/server/guestContact'

describe('guestContact', () => {
  it('하이픈·공백이 섞여도 숫자 11자리로 정규화한다', () => {
    expect(normalizeKrMobile('010-1234-5678')).toBe('01012345678')
    expect(normalizeKrMobile('010 1234 5678')).toBe('01012345678')
    expect(normalizeKrMobile('011-123-4567')).toBe('0111234567')
  })
  it('휴대폰이 아니거나 비정상 입력은 거절한다', () => {
    expect(normalizeKrMobile('02-123-4567')).toBeNull()
    expect(normalizeKrMobile('010-12-345')).toBeNull()
    expect(normalizeKrMobile('010-1234-5678 / 010-1111-2222')).toBeNull()
    expect(normalizeKrMobile(12345)).toBeNull()
    expect(normalizeKrMobile('0'.repeat(30))).toBeNull()
  })
  it('가린 번호는 앞 3자리와 뒤 4자리만 남긴다', () => {
    expect(maskKrMobile('01012345678')).toBe('010-****-5678')
    expect(maskKrMobile('0111234567')).toBe('011-****-4567')
  })
})
