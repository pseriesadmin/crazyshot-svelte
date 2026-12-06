/**
 * 고객 '반납정보 등록하기' 활성화 시각 (2026-12-06, Stephen 확정)
 *  배송 반납 = 반납일 09:00(KST) / 방문·무인함·퀵 = 반납 일시 3시간 전(반납일 0시보다 앞서지 않음)
 */
import { describe, it, expect } from 'vitest'
import { isReturnSubmitOpen, isReturnSubmitOpenForStatus, returnSubmitOpenAt } from '$lib/utils/returnSubmitOpen'

const kst = (s: string): Date => new Date(`${s}+09:00`)

describe('배송 반납(택배류) — 반납일 09:00 직후', () => {
  it.each(['epost', 'delivery', 'crazydelivery', 'airport'])('%s: 08:59 닫힘 / 09:00 열림', (m) => {
    expect(isReturnSubmitOpen(m, '2026-12-06', '18:00', kst('2026-12-06T08:59:00'))).toBe(false)
    expect(isReturnSubmitOpen(m, '2026-12-06', '18:00', kst('2026-12-06T09:00:00'))).toBe(true)
  })
  it('반납 시각과 무관하게 09:00(반납 시각이 이른 아침이어도)', () => {
    expect(returnSubmitOpenAt('delivery', '2026-12-06', '07:00')?.toISOString()).toBe(kst('2026-12-06T09:00:00').toISOString())
  })
  it('전날에는 닫혀 있다', () => {
    expect(isReturnSubmitOpen('delivery', '2026-12-06', '18:00', kst('2026-12-05T23:59:00'))).toBe(false)
  })
})

describe('일반 반납(방문·무인함·퀵) — 반납 일시 3시간 전', () => {
  it.each(['visit', 'locker', 'quick'])('%s: 반납 23:30 이면 20:30 부터', (m) => {
    expect(isReturnSubmitOpen(m, '2026-12-06', '23:30', kst('2026-12-06T20:29:00'))).toBe(false)
    expect(isReturnSubmitOpen(m, '2026-12-06', '23:30', kst('2026-12-06T20:30:00'))).toBe(true)
  })
  it('반납 시각이 없거나 형식 오류면 18:00 기준(15:00 부터)', () => {
    expect(isReturnSubmitOpen('visit', '2026-12-06', null, kst('2026-12-06T14:59:00'))).toBe(false)
    expect(isReturnSubmitOpen('visit', '2026-12-06', null, kst('2026-12-06T15:00:00'))).toBe(true)
    expect(isReturnSubmitOpen('visit', '2026-12-06', 'abc', kst('2026-12-06T15:00:00'))).toBe(true)
    expect(isReturnSubmitOpen('visit', '2026-12-06', '24:00', kst('2026-12-06T14:59:00'))).toBe(false)
  })
  it('반납 시각이 이른 새벽이면 반납일 0시부터(전날로 앞당기지 않음)', () => {
    expect(isReturnSubmitOpen('visit', '2026-12-06', '01:00', kst('2026-12-05T23:00:00'))).toBe(false)
    expect(isReturnSubmitOpen('visit', '2026-12-06', '01:00', kst('2026-12-06T00:00:00'))).toBe(true)
  })
  it('대여 중간에는 닫혀 있다(첫날 등)', () => {
    expect(isReturnSubmitOpen('locker', '2026-12-06', '18:00', kst('2026-12-04T12:00:00'))).toBe(false)
  })
  it('초 단위 시각(10:30:00)도 읽는다', () => {
    expect(isReturnSubmitOpen('visit', '2026-12-06', '10:30:00', kst('2026-12-06T07:30:00'))).toBe(true)
  })
})

describe('예외', () => {
  it('반납일이 없으면 막지 않는다', () => {
    expect(isReturnSubmitOpen('visit', null, '18:00', kst('2026-12-01T00:00:00'))).toBe(true)
  })
  it('반납접수(재제출)는 시각과 무관하게 열려 있다', () => {
    expect(isReturnSubmitOpenForStatus('return_requested', 'visit', '2026-12-06', '18:00', kst('2026-12-01T00:00:00'))).toBe(true)
    expect(isReturnSubmitOpenForStatus('in_use', 'visit', '2026-12-06', '18:00', kst('2026-12-01T00:00:00'))).toBe(false)
  })
})

// ── 대상 조회·카드 묶음에 열림 시각이 반영되는지 ──
import { loadOrderReturnUnits } from '$lib/server/returnSubmitOrderUnits'
import { groupRentalsByOrder, type GroupableRental } from '$lib/utils/groupRentalsByOrder'

type Rsv = { id: number; status: string; end_date: string; return_time: string; return_method: string }
function fakeAdmin(rows: Rsv[]) {
  return {
    from: (table: string) => {
      const q: Record<string, unknown> = {
        select: () => q,
        eq: () => q,
        in: () => q,
        maybeSingle: async () => ({ data: table === 'order_items' ? { order_id: 7 } : null, error: null }),
        then: (ok: (v: unknown) => unknown) => {
          const data =
            table === 'order_items' ? rows.map((r) => ({ reservation_id: r.id }))
            : table === 'rental_reservations' ? rows.map((r) => ({ ...r, reservation_code: 'C', start_date: '2026-12-01' }))
            : []
          return Promise.resolve({ data, error: null }).then(ok)
        },
      }
      return q
    },
  } as never
}

describe('loadOrderReturnUnits — 열림 시각 전 대여중 상품은 대상에서 뺀다', () => {
  const rows: Rsv[] = [
    { id: 1, status: 'in_use', end_date: '2026-12-06', return_time: '23:30', return_method: 'visit' },
    { id: 2, status: 'in_use', end_date: '2026-12-06', return_time: '23:30', return_method: 'delivery' },
  ]
  it('08:00 에는 둘 다 닫힘', async () => {
    expect(await loadOrderReturnUnits(fakeAdmin(rows), 1, 'u', { now: kst('2026-12-06T08:00:00') })).toEqual([])
  })
  it('09:30 배송은 열리고 방문(20:30)은 아직', async () => {
    const out = await loadOrderReturnUnits(fakeAdmin(rows), 1, 'u', { now: kst('2026-12-06T09:30:00') })
    expect(out.map((u) => u.id)).toEqual([2])
  })
  it('includeNotOpen 이면 닫힌 상품도 submitOpen=false 로 돌려준다', async () => {
    const out = await loadOrderReturnUnits(fakeAdmin(rows), 1, 'u', { now: kst('2026-12-06T09:30:00'), includeNotOpen: true })
    expect(out.map((u) => [u.id, u.submitOpen])).toEqual([[1, false], [2, true]])
  })
})

describe('groupRentalsByOrder — returnOpen', () => {
  const base = { start_date: null, end_date: null, product_name: null, product_category: null, has_signed_contract: false, pending_contract_token: null, cancelling: false, status: 'in_use', returnSubmittable: true, returnSubmitted: false }
  const mk = (id: string, over: Partial<GroupableRental>): GroupableRental => ({ id, ...base, ...over })
  it('열린 상품이 하나라도 있으면 열림, 대상은 열린 상품', () => {
    const [g] = groupRentalsByOrder([mk('1', { returnOpen: false }), mk('2', { returnOpen: true })], new Map([['1', 9], ['2', 9]]))
    expect(g.returnOpen).toBe(true)
    expect(g.returnTargetId).toBe('2')
  })
  it('모두 닫혔으면 닫힘', () => {
    const [g] = groupRentalsByOrder([mk('1', { returnOpen: false }), mk('2', { returnOpen: false })], new Map([['1', 9], ['2', 9]]))
    expect(g.returnOpen).toBe(false)
  })
})

// ── CMS '반납정보 등록요청 발송 시점'(반납 일시 기준 N시간 전, 2026-12-06 Stephen) — 지정돼 있으면 버튼 열림 시각 = 그 시각 ──
describe('CMS 등록요청 발송 시간 반영', () => {
  const timer = { visit: 300, quick: 120, locker: 1440, courier: 240 }
  it('방문 5시간 전 지정(반납 18:00): 12:59 닫힘 / 13:00 열림', () => {
    expect(isReturnSubmitOpen('visit', '2026-12-06', '18:00', kst('2026-12-06T12:59:00'), timer)).toBe(false)
    expect(isReturnSubmitOpen('visit', '2026-12-06', '18:00', kst('2026-12-06T13:00:00'), timer)).toBe(true)
  })
  it('퀵 2시간 전 지정(반납 15:30): 13:29 닫힘 / 13:30 열림', () => {
    expect(isReturnSubmitOpen('quick', '2026-12-06', '15:30', kst('2026-12-06T13:29:00'), timer)).toBe(false)
    expect(isReturnSubmitOpen('quick', '2026-12-06', '15:30', kst('2026-12-06T13:30:00'), timer)).toBe(true)
  })
  it('무인함 24시간 전은 전날 같은 시각(반납 시각 없으면 18:00 기준)', () => {
    expect(isReturnSubmitOpen('locker', '2026-12-06', null, kst('2026-12-05T17:59:00'), timer)).toBe(false)
    expect(isReturnSubmitOpen('locker', '2026-12-06', null, kst('2026-12-05T18:00:00'), timer)).toBe(true)
  })
  it('배송 4시간 전 지정(반납 18:00): 13:59 닫힘 / 14:00 열림', () => {
    expect(isReturnSubmitOpen('delivery', '2026-12-06', '18:00', kst('2026-12-06T13:59:00'), timer)).toBe(false)
    expect(isReturnSubmitOpen('delivery', '2026-12-06', '18:00', kst('2026-12-06T14:00:00'), timer)).toBe(true)
  })
  it('지정이 없는 방식(없음)은 기존 규칙(방문 3시간 전, 배송 09:00)', () => {
    const only = { visit: null, quick: null, locker: null, courier: null }
    expect(isReturnSubmitOpen('visit', '2026-12-06', '18:00', kst('2026-12-06T14:59:00'), only)).toBe(false)
    expect(isReturnSubmitOpen('visit', '2026-12-06', '18:00', kst('2026-12-06T15:00:00'), only)).toBe(true)
    expect(isReturnSubmitOpen('delivery', '2026-12-06', '18:00', kst('2026-12-06T08:59:00'), only)).toBe(false)
    expect(isReturnSubmitOpen('delivery', '2026-12-06', '18:00', kst('2026-12-06T09:00:00'), only)).toBe(true)
  })
  it('대여중이 아닌 반납접수는 시각 무관', () => {
    expect(isReturnSubmitOpenForStatus('return_requested', 'visit', '2026-12-06', '18:00', kst('2026-12-01T00:00:00'), timer)).toBe(true)
  })
})
