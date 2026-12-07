// 내 쿠폰 '보유 / 사용' 탭 (2026-12-07)
import { describe, it, expect } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'
import CouponTabContent from '$lib/components/members/profile/CouponTabContent.svelte'

const coupon = (id: string, status: 'usable' | 'used') => ({
  id, label: id, minPurchaseAmount: 0, validUntil: null, status,
  statusLabel: status === 'used' ? '사용완료' : '사용가능', redeemedCode: null,
})

describe('CouponTabContent', () => {
  it('보유 탭에는 쓸 수 있는 쿠폰만, 사용 탭에는 쓴 쿠폰만 보인다', () => {
    const target = document.createElement('div')
    document.body.appendChild(target)
    const cmp = mount(CouponTabContent, { target, props: { coupons: [coupon('남은쿠폰', 'usable'), coupon('쓴쿠폰', 'used')] } })
    flushSync()
    expect(target.textContent).toContain('남은쿠폰')
    expect(target.textContent).not.toContain('쓴쿠폰')

    const used = [...target.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent?.trim() === '사용')
    expect(used).toBeTruthy()
    used!.click()
    flushSync()
    expect(target.textContent).toContain('쓴쿠폰')
    expect(target.textContent).not.toContain('남은쿠폰')
    unmount(cmp)
    target.remove()
  })
})
