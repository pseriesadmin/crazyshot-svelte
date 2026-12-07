// 내 쿠폰 — 만료된 미사용 쿠폰은 빠지고, 다 쓴 쿠폰은 '사용' 목록용으로 남는다 (2026-12-07)
import { describe, it, expect, vi } from 'vitest'

vi.mock('$lib/server/coupons/couponEligibility', () => ({
  buildCouponEligibilityContext: async () => ({}),
  // 사용 한도를 다 쓴 쿠폰은 자격 검사에서 탈락한다(실제 동작) — 사용 목록은 이 검사를 거치면 안 된다
  isCouponEligible: (c: { per_user_limit: number }, ctx: { usedCountForCoupon: number }) =>
    c.per_user_limit > 0 && ctx.usedCountForCoupon >= c.per_user_limit ? { ok: false, reason: 'PER_USER_LIMIT' } : { ok: true },
}))

import { loadUserCoupons } from '$lib/server/account/loadUserCoupons'

const past = '2020-01-01T00:00:00Z'
const future = '2099-01-01T00:00:00Z'
function row(id: string, over: Record<string, unknown> = {}, coupon: Record<string, unknown> = {}) {
  return {
    id, coupon_id: id, used_at: null, used_count: 0, redeemed_code: null, first_viewed_at: null, ...over,
    coupons: { code: null, discount_type: 'fixed', discount_value: 1000, display_name: id, valid_until: null,
      validity_type: 'fixed_period', valid_days: null, per_user_limit: 1, ...coupon },
  }
}
function client(rows: unknown[]) {
  const q = { select: () => q, eq: () => q, is: () => q, order: async () => ({ data: rows }) }
  return { from: () => q } as never
}

describe('loadUserCoupons', () => {
  it('유효기간이 지난 미사용 쿠폰은 빼고, 남은 쿠폰은 둔다', async () => {
    const list = await loadUserCoupons(client([
      row('지난', {}, { valid_until: past }),
      row('남은', {}, { valid_until: future }),
      row('상시'),
      row('첫확인후만료', { first_viewed_at: past }, { validity_type: 'relative_days', valid_days: 3 }),
    ]), 'u')
    expect(list.map((c) => c.id)).toEqual(['남은', '상시'])
  })

  it('다 쓴 쿠폰은 기간이 지났어도 사용 상태로 내려준다', async () => {
    const list = await loadUserCoupons(client([row('쓴것', { used_at: past, used_count: 1 }, { valid_until: past })]), 'u')
    expect(list).toMatchObject([{ id: '쓴것', status: 'used', statusLabel: '사용완료' }])
  })

  it('횟수가 남은 다회 쿠폰도 한 번이라도 썼으면 기간이 지난 뒤 사용 목록에 남는다', async () => {
    const list = await loadUserCoupons(client([
      row('다회', { used_at: past, used_count: 1 }, { per_user_limit: 3, valid_until: past }),
      row('무제한', { used_at: past, used_count: 2 }, { per_user_limit: 0, valid_until: past }),
    ]), 'u')
    expect(list).toMatchObject([
      { id: '다회', status: 'used', statusLabel: '기간만료' },
      { id: '무제한', status: 'used', statusLabel: '기간만료' },
    ])
  })

  it('횟수가 남고 기간도 남은 다회 쿠폰은 보유 목록에 있다', async () => {
    const list = await loadUserCoupons(client([row('남은다회', { used_at: past, used_count: 1 }, { per_user_limit: 3, valid_until: future })]), 'u')
    expect(list).toMatchObject([{ id: '남은다회', status: 'usable' }])
  })
})
