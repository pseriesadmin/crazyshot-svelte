/**
 * 예약 합계 결제의 돈 경로 (2026-12-04) — 접근 검사 · 결제 화면 합계 · 상담 카드 금액 · 완료 알림 금액
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('$env/dynamic/private', () => ({ env: { SUPABASE_SERVICE_ROLE_KEY: 'k' } }))
vi.mock('$lib/env/supabasePublic', () => ({ getSupabaseUrl: () => 'https://t.supabase.co' }))
vi.mock('$lib/server/products/resolveParentProductFields', () => ({
  applyParentFieldsToRowProducts: vi.fn(async () => undefined),
  resolveParentProductFields: vi.fn(async (_a: unknown, rows: unknown[]) => rows),
}))
const notifyPaid = vi.fn(async (..._a: unknown[]) => undefined)
vi.mock('$lib/server/lateFeeNotify', () => ({ notifyLateFeePaid: (...a: unknown[]) => notifyPaid(...a) }))
vi.mock('$lib/server/orderUnitNotice', () => ({ orderProductLabel: vi.fn(async (_a: unknown, _id: number, n: number) => `A7 외 ${n - 1}개 상품`) }))
let admin: unknown
vi.mock('@supabase/supabase-js', () => ({ createClient: () => admin }))

import { validateLateFeeAccess } from '$lib/server/lateFeeUtils'
import { enrichActionCard } from '$lib/server/chatActionEnrich'

const OWNER = 'user-1'
type Fee = { id: string; reservation_id: number; fee_amount: number; hours_late: number; is_paid: boolean; paid_at: string | null }
const fee = (id: string, rsv: number, amount: number, paid = false, hours = 24): Fee => ({ id, reservation_id: rsv, fee_amount: amount, hours_late: hours, is_paid: paid, paid_at: null })

/** 예약 1·2 가 주문 10 */
function makeAdmin(fees: Fee[]) {
  const rows = [1, 2].map((id) => ({ id, user_id: OWNER, reservation_code: 'CS-1', end_date: '2026-12-01', products: { name: `장비${id}` } }))
  return {
    from: (table: string) => {
      const eq: Record<string, unknown> = {}
      let ids: number[] | null = null
      const list = (): unknown[] => {
        if (table === 'order_items') return eq.reservation_id !== undefined ? [{ order_id: 10 }] : [{ reservation_id: 1 }, { reservation_id: 2 }]
        const source: Record<string, unknown>[] = table === 'late_fees' ? fees : rows
        return source.filter((r) => Object.entries(eq).every(([k, v]) => r[k] === v) && (!ids || ids.includes((table === 'late_fees' ? r.reservation_id : r.id) as number)))
      }
      const q: Record<string, unknown> = {
        select: () => q, order: () => q, limit: () => q,
        eq: (c: string, v: unknown) => { eq[c] = v; return q },
        in: (_c: string, v: number[]) => { ids = v; return q },
        maybeSingle: async () => ({ data: list()[0] ?? null, error: null }),
        then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: list(), error: null }).then(ok),
      }
      return q
    },
    rpc: vi.fn(),
  } as never
}

describe('validateLateFeeAccess — 결제된 장비의 링크', () => {
  it('같은 예약에 미납이 남아 있으면 계속 결제할 수 있다', async () => {
    const r = await validateLateFeeAccess('a', OWNER, makeAdmin([fee('a', 1, 1000, true), fee('b', 2, 2000)]))
    expect(r.ok).toBe(true)
  })
  it('남이 쓰면 403', async () => {
    const r = await validateLateFeeAccess('a', 'other', makeAdmin([fee('a', 1, 1000, true), fee('b', 2, 2000)]))
    expect(r).toMatchObject({ ok: false, status: 403 })
  })
  it('전부 결제됐으면 409', async () => {
    const r = await validateLateFeeAccess('a', OWNER, makeAdmin([fee('a', 1, 1000, true), fee('b', 2, 2000, true)]))
    expect(r).toMatchObject({ ok: false, status: 409 })
  })
})

describe('결제 화면 load — 합계', () => {
  const run = async (fees: Fee[]) => {
    admin = makeAdmin(fees)
    const { load } = await import('../../routes/pay/late-fee/[id]/+page.server')
    return (await load({
      params: { id: 'a' },
      url: new URL('http://x/pay/late-fee/a'),
      locals: { safeGetSession: async () => ({ session: { user: { id: OWNER } } }) },
    } as never)) as unknown as { total: number; lines: { id: string; fee_amount: number }[]; lateFee: { is_paid: boolean } }
  }
  it('미납분만 더한다', async () => {
    const d = await run([fee('a', 1, 1000), fee('b', 2, 2000)])
    expect(d.total).toBe(3000)
    expect(d.lines.map((l) => l.id)).toEqual(['a', 'b'])
    expect(d.lateFee.is_paid).toBe(false)
  })
  it('링크의 장비는 결제됐어도 남은 미납이 있으면 결제 화면', async () => {
    const d = await run([fee('a', 1, 1000, true), fee('b', 2, 2000)])
    expect(d.total).toBe(2000)
    expect(d.lines.map((l) => l.id)).toEqual(['b'])
    expect(d.lateFee.is_paid).toBe(false)
  })
  it('전부 결제됐으면 완료 화면', async () => {
    const d = await run([fee('a', 1, 1000, true), fee('b', 2, 2000, true)])
    expect(d.lateFee.is_paid).toBe(true)
    expect(d.total).toBe(3000)
  })
})

describe('상담 결제요청 카드', () => {
  it('금액은 그 예약의 미납 합계', async () => {
    const card = await enrichActionCard('PAYMENT_REQUEST_CARD', OWNER, { context_type: 'general', context_id: null }, makeAdmin([fee('a', 1, 1000), fee('b', 2, 2000)]))
    expect(card.fee_amount).toBe(3000)
  })
})

describe('pay-mock — 결제 금액과 완료 알림', () => {
  beforeEach(() => notifyPaid.mockClear())
  const pay = async (fees: Fee[], rpcData: unknown, expected: number) => {
    admin = makeAdmin(fees)
    const { POST } = await import('../../routes/api/checkout/late-fee/[id]/pay-mock/+server')
    const res = await POST({
      params: { id: 'a' },
      locals: { safeGetSession: async () => ({ session: { user: { id: OWNER } } }), supabase: { rpc: vi.fn(async () => ({ data: rpcData, error: null })) } },
      request: { json: async () => ({ expected_total: expected }) },
    } as never)
    return { status: res.status, body: (await res.json()) as { fee_amount?: number; error?: string } }
  }
  it('응답·알림 금액은 결제 함수가 돌려준 합계, 알림 1번', async () => {
    const r = await pay([fee('a', 1, 1000), fee('b', 2, 2000)], { ok: true, fee_amount: 3000, count: 2 }, 3000)
    expect(r.body.fee_amount).toBe(3000)
    expect(notifyPaid).toHaveBeenCalledTimes(1)
    expect(notifyPaid.mock.calls[0][1]).toMatchObject({ lateFeeId: 'a', reservationId: 1, feeAmount: 3000, productLabel: 'A7 외 1개 상품' })
  })
  it('결제된 장비의 링크로 남은 건을 내면 알림은 실제 결제한 장비 기준', async () => {
    await pay([fee('a', 1, 1000, true), fee('b', 2, 2000)], { ok: true, fee_amount: 2000, count: 1 }, 2000)
    expect(notifyPaid.mock.calls[0][1]).toMatchObject({ lateFeeId: 'b', reservationId: 2, feeAmount: 2000 })
  })
  it('금액이 바뀌었으면 409를 그대로 전달하고 알리지 않는다', async () => {
    const r = await pay([fee('a', 1, 1000)], { ok: false, status: 409, error: '결제할 금액이 바뀌었습니다.' }, 500)
    expect(r.status).toBe(409)
    expect(notifyPaid).not.toHaveBeenCalled()
  })
})
