import { describe, it, expect } from 'vitest'
import { mobileAppRedirectPath } from '$lib/utils/cmsMobileApp'

describe('mobileAppRedirectPath — 휴대폰에 설치한 앱이 PC 관리자 화면에 들어왔을 때 갈 모바일 화면', () => {
  it.each([
    ['/cms', '/cms/mobile'],
    ['/cms/products', '/cms/mobile/products'],
    ['/cms/chat', '/cms/mobile/chat'],
    ['/cms/rentals', '/cms/mobile/rentals'],
    ['/cms/reservation', '/cms/mobile/rentals'],
    ['/cms/accounts', '/cms/mobile'],
  ])('%s → %s', (from, to) => {
    expect(mobileAppRedirectPath(from)).toBe(to)
  })

  it.each(['/cms/mobile', '/cms/mobile/rentals', '/cms/login', '/', '/products', '/cmsx'])(
    '%s 는 그대로 둔다',
    (path) => {
      expect(mobileAppRedirectPath(path)).toBeNull()
    },
  )
})

describe('mobileAppRedirectPath — 알림 링크가 가리키는 대상은 현장앱에서도 유지한다', () => {
  it.each([
    ['/cms/chat', '?session=abc-123', '/cms/mobile/chat?session=abc-123'],
    ['/cms/rentals', '?status=hold&selected=110104', '/cms/mobile/rentals?selected=110104'],
    ['/cms/reservation', '?selected=7', '/cms/mobile/rentals?selected=7'],
    ['/cms/rentals', '?status=completed&search=x', '/cms/mobile/rentals'],
    ['/cms/rentals', '?selected=abc', '/cms/mobile/rentals'],
    ['/cms/products', '?selected=7', '/cms/mobile/products'],
  ])('%s%s → %s', (path, search, to) => {
    expect(mobileAppRedirectPath(path, search)).toBe(to)
  })
})
