/** 검수 탭 조회 — 관리자 반납 등록은 같은 주문의 모든 상품 것을 상품 id 와 함께 내려준다 (2026-12-23) */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ order: true }))
vi.mock('$env/static/private', () => ({ SUPABASE_SERVICE_ROLE_KEY: 'k' }))
vi.mock('$env/static/public', () => ({ PUBLIC_SUPABASE_URL: 'https://proj.supabase.co' }))
vi.mock('$lib/server/requireMenuAccess', () => ({ requireMenuAccessApi: vi.fn(async () => null) }))
vi.mock('$lib/server/getCmsRoleForAction', () => ({ getCmsRoleForAction: vi.fn(async () => 'partner') }))
vi.mock('$lib/server/returnInspectionItems', () => ({
  loadReturnInspectionItems: vi.fn(async () => ({ active: [], labelByKey: new Map([['body', '본체 이상 없음']]) })),
  loadReturnPhotoItems: vi.fn(async () => ({ active: [], labelByKey: new Map() })),
}))
vi.mock('$lib/server/products/resolveParentProductFields', () => ({ applyParentFieldsToRowProducts: vi.fn(async () => undefined) }))
vi.mock('$lib/server/inspection', () => ({ listMissingReturnRecords: vi.fn(async () => []) }))
vi.mock('@supabase/supabase-js', () => {
  const entry = (id: number, reservation_id: number) => ({ id, reservation_id, registered_by: null, memo: `m${id}`, checklist: ['body'], media: [], created_at: 't' })
  const tables: Record<string, Record<string, unknown>[]> = {
    order_items: [{ order_id: 1, reservation_id: 5 }, { order_id: 1, reservation_id: 6 }, { order_id: 2, reservation_id: 7 }],
    reservation_return_admin_entries: [entry(1, 5), entry(2, 6), entry(3, 7)],
  }
  const query = (t: string) => {
    let rows = t === 'order_items' && !h.order ? [] : (tables[t] ?? [])
    const q: Record<string, unknown> = {}
    for (const m of ['select', 'order', 'neq']) q[m] = () => q
    q.eq = (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); return q }
    q.in = (c: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[c])); return q }
    q.maybeSingle = async () => ({ data: rows[0] ?? null, error: null })
    q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(ok)
    return q
  }
  return { createClient: () => ({ from: query, storage: { from: () => ({ createSignedUrls: async () => ({ data: [] }) }) } }) }
})
const { GET } = await import('../../routes/api/cms/reservations/[id]/return-evidence/+server')
const entries = async (): Promise<Record<string, unknown>[]> => {
  const res = await GET({ params: { id: '5' }, locals: {} } as never)
  expect(res.status).toBe(200)
  return (await res.json()).admin_entries
}
beforeEach(() => { h.order = true })

describe('return-evidence 관리자 반납 등록', () => {
  it('같은 주문의 다른 상품에 등록한 것도 상품 id 와 함께 내려주고, 다른 주문 것은 내려주지 않는다', async () => {
    expect((await entries()).map((e) => [e.id, e.reservation_id])).toEqual([[1, 5], [2, 6]])
    expect((await entries())[1]).toMatchObject({ memo: 'm2', checklist: ['본체 이상 없음'] })
  })
  it('주문에 묶이지 않은 예약은 자기 것만 내려준다', async () => {
    h.order = false
    expect((await entries()).map((e) => e.id)).toEqual([1])
  })
})
