/**
 * /cms/rentals '취소' 칩 — 가장 최근에 취소된 예약이 맨 위에 온다(2026-12-23)
 * 고객 취소 후 관리자 확인 전인 건을 맨 위로 고정하면 방금 취소한 건이 그 아래로 밀려 보이지 않는다.
 */
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('$lib/server/rentalDaysLabel', () => ({ attachRentalDaysLabel: async () => undefined }))
vi.mock('$lib/server/push', () => ({ sendReservationLifecyclePush: vi.fn() }))

const h = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], pendingIds: [] as number[] }))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      // 고객 취소 확인 대기 조회(.is('cancel_confirmed_at', null))에만 대기 예약을 돌려준다
      let pendingQuery = false
      const b: Record<string, unknown> = {}
      for (const k of ['select', 'eq', 'not', 'order', 'limit', 'in', 'neq', 'gt', 'gte', 'lte', 'or']) b[k] = () => b
      b.is = (col: string) => { if (col === 'cancel_confirmed_at') pendingQuery = true; return b }
      b.maybeSingle = async () => ({ data: null, error: null })
      b.then = (ok: (v: unknown) => void) => ok({ data: pendingQuery ? h.pendingIds.map((id) => ({ id })) : [], error: null })
      return b
    },
    rpc: async (_fn: string, args: Record<string, unknown>) => {
      if (args.p_reservation_id != null) return { data: [{ reservation_id: args.p_reservation_id, status: 'cancelled', total_count: 1 }], error: null }
      return { data: h.rows.map((r) => ({ ...r })), error: null }
    },
  }),
}))

type Row = { reservation_id: number; cancel_pending?: boolean }
async function load(query: string): Promise<Row[]> {
  const mod = await import('../../routes/cms/rentals/+page.server')
  const r = await (mod.load as unknown as (a: unknown) => Promise<{ rentals: Row[] }>)({
    parent: async () => ({ cmsRole: 'manager', session: { user: { id: 'a' } } }),
    url: new URL(`http://x/cms/rentals?${query}`),
  })
  return r.rentals
}

beforeEach(() => { h.rows = []; h.pendingIds = [] })

describe('취소 칩 정렬', () => {
  it('고객 취소 확인 대기 건이 있어도 취소된 순서(최신이 위)를 지키고 표식은 남긴다', async () => {
    h.rows = [642, 650, 644, 638, 639].map((id) => ({ reservation_id: id, status: 'cancelled', total_count: 5 }))
    h.pendingIds = [644, 639]
    const rows = await load('status=cancelled_refunded')
    expect(rows.map((r) => r.reservation_id)).toEqual([642, 650, 644, 638, 639])
    expect(rows.filter((r) => r.cancel_pending).map((r) => r.reservation_id)).toEqual([644, 639])
  })
  it("'계약완료' 칩에서는 확인 대기 건을 계속 맨 위에 둔다", async () => {
    h.rows = [{ reservation_id: 1, status: 'confirmed', total_count: 1 }]
    h.pendingIds = [644]
    expect((await load('status=confirmed')).map((r) => r.reservation_id)).toEqual([644, 1])
  })
})

describe('취소 뒤 목록 이동', () => {
  it('이동하는 동안 실시간 새로고침을 미룬다 — 새로고침이 겹치면 이동이 끊긴다', () => {
    const src = readFileSync('src/routes/cms/rentals/+page.svelte', 'utf8')
    const body = src.slice(src.indexOf('async function openInCancelledList'), src.indexOf('async function openInContractPending'))
    expect(body.indexOf('userNavPending = true')).toBeGreaterThan(-1)
    expect(body.indexOf('userNavPending = true')).toBeLessThan(body.indexOf('await goto('))
    expect(body).toMatch(/finally \{ userNavPending = false/)
  })
})
