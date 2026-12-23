/**
 * 출고검수 등록확인 서버 동작 (2026-12-23) — 화면은 성공 응답을 받아야만 출고하므로 '전달됨'을 잘못 알리면 안 된다
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null,
  status: 'confirmed',
  claimed: true,
  card: { ok: true, messageId: 'm1' } as { ok: boolean; messageId?: string; error?: string },
  updates: [] as Record<string, unknown>[],
  cardCalls: 0,
  cardMedia: null as unknown,
  readError: null as { message: string } | null,
  claimWhere: [] as [string, unknown][],
  units: [{ id: 7, status: 'confirmed' }] as { id: number; status: string }[],
  unitsError: null as { message: string } | null,
}))

vi.mock('$lib/server/requireMenuAccess', () => ({ requireMenuAccessApi: async () => null }))
vi.mock('$lib/server/getCmsRoleForAction', () => ({ getCmsRoleForAction: async () => 'manager' }))
vi.mock('$lib/server/returnInspectionItems', () => ({ loadReturnInspectionItems: async () => ({ active: [{ key: 'body', label: '본체', customerVisible: true }], labelByKey: new Map() }) }))
vi.mock('$lib/server/releaseInspectionCard', () => ({ postReleaseInspectionCard: async (...a: unknown[]) => { h.cardCalls++; h.cardMedia = a[3]; return h.card } }))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (table: string) => {
      const where: [string, unknown][] = []
      const chain = {
        select: () => chain, eq: (k: string, v: unknown) => { where.push([k, v]); return chain },
        in: () => chain,
        is: () => ({ select: async () => { h.claimWhere = where; return { data: h.claimed ? [{ reservation_id: 7 }] : [], error: null } } }),
        upsert: async (v: Record<string, unknown>) => { h.updates.push(v); return { error: null } },
        update: (v: Record<string, unknown>) => { h.updates.push(v); return chain },
        maybeSingle: async () => ({ data: table === 'rental_reservations' ? { status: h.status, user_id: 'u1' } : h.readError ? null : h.row, error: table === 'rental_reservations' ? null : h.readError }),
        then: (ok: (v: unknown) => void) => ok(
          table === 'order_items' ? { data: h.units.map((u) => ({ order_id: 1, reservation_id: u.id })), error: null }
            : table === 'rental_reservations' ? { data: h.unitsError ? null : h.units, error: h.unitsError }
              : { error: null },
        ),
      }
      return chain
    },
  }),
}))

import { POST } from '../../routes/api/cms/reservations/[id]/release-inspection/confirm/+server'

async function press(checklist: unknown[] = [{ block: 0, items: ['body', 'fake'] }], seen?: unknown[], kind = 'release'): Promise<{ status: number; body: Record<string, unknown> }> {
  const event = {
    params: { id: '7' },
    request: new Request('http://localhost/', { method: 'POST', body: JSON.stringify({ kind, checked: true, checklist, media: seen }) }),
    locals: { safeGetSession: async () => ({ session: { user: { id: 'admin' } } }) },
  }
  const res = await POST(event as unknown as Parameters<typeof POST>[0])
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

const media = [{ path: '7/release/a.jpg' }]
beforeEach(() => {
  h.row = { media, confirmed_at: null, chat_message_id: null }
  h.status = 'confirmed'; h.claimed = true; h.card = { ok: true, messageId: 'm1' }; h.updates = []; h.cardCalls = 0; h.readError = null; h.claimWhere = []
  h.units = [{ id: 7, status: 'confirmed' }]; h.unitsError = null
})

describe('반납검수 등록확인 표시', () => {
  it('대표 상품만 먼저 완료됐어도 진행 중인 상품이 있으면 남긴다. 모두 끝났거나 못 읽으면 거절한다', async () => {
    h.status = 'completed'
    h.units = [{ id: 7, status: 'completed' }, { id: 8, status: 'return_requested' }]
    expect((await press([], undefined, 'return')).status).toBe(200)
    expect(h.updates[0]).toMatchObject({ reservation_id: 7, return_confirmed_by: 'admin' })
    expect((await press()).status).toBe(409) // 출고 등록확인은 그대로 대표 단계로 막는다
    h.units = [{ id: 7, status: 'completed' }, { id: 8, status: 'completed' }]
    expect((await press([], undefined, 'return')).status).toBe(409)
    h.unitsError = { message: 'x' }
    expect((await press([], undefined, 'return')).status).toBe(409)
  })
})

describe('출고검수 등록확인', () => {
  it('카드를 한 번 보내고 등록된 체크 항목만 저장한다', async () => {
    expect((await press()).status).toBe(200)
    expect(h.cardCalls).toBe(1)
    expect(h.updates[0]).toMatchObject({ checklist: [{ block: 0, items: ['body'] }] })
  })
  it('여러 상품의 사진을 묶음 순서대로 카드 한 장에 담는다', async () => {
    h.row = { media: [{ path: '7/release/b.jpg', block: 1, reservation_id: 8 }, { path: '7/release/a.jpg', block: 0, reservation_id: 7 }], confirmed_at: null, chat_message_id: null }
    expect((await press([{ block: 0, items: ['body'] }, { block: 1, items: ['body'] }])).status).toBe(200)
    expect(h.cardCalls).toBe(1)
    expect(h.cardMedia).toEqual([{ path: '7/release/a.jpg', block: 0, reservation_id: 7 }, { path: '7/release/b.jpg', block: 1, reservation_id: 8 }])
  })
  it('체크했는데 사진이 없는 묶음이 있으면 전달하지 않는다', async () => {
    expect((await press([{ block: 0, items: ['body'] }, { block: 1, items: ['body'] }])).status).toBe(400)
    expect(h.cardCalls).toBe(0)
  })
  it('화면에 보이던 사진·상품과 저장된 내용이 다르면 카드를 보내지 않는다', async () => {
    h.units = [{ id: 7, status: 'cancelled' }, { id: 8, status: 'confirmed' }]
    h.row = { media: [{ path: '7/release/a.jpg', block: 0, reservation_id: 8 }], confirmed_at: null, chat_message_id: null }
    for (const seen of [[], [{ path: '7/release/a.jpg', block: 0, reservation_id: 7 }], [{ path: '7/release/a.jpg', block: 0, reservation_id: 8 }, { path: '7/release/b.jpg', block: 1, reservation_id: 7 }]]) {
      expect(await press([], seen)).toMatchObject({ status: 409, body: { stale: true } })
    }
    expect(h.cardCalls).toBe(0)
    expect((await press([], [{ path: '7/release/a.jpg', block: 0, reservation_id: 8 }])).status).toBe(200)
  })
  it('읽은 뒤 바뀌지 않은 기록만 선점하고, 기록을 읽지 못하면 바뀐 것으로 안내하지 않는다', async () => {
    h.row = { media, confirmed_at: null, chat_message_id: null, updated_at: 't0' }
    await press()
    expect(h.claimWhere).toContainEqual(['updated_at', 't0'])
    h.readError = { message: 'x' }; h.cardCalls = 0
    const r = await press([], [{ path: '7/release/a.jpg', block: 0, reservation_id: 7 }])
    expect(r.status).toBe(500)
    expect(r.body.stale).toBeUndefined()
    expect(h.cardCalls).toBe(0)
  })
  it('아직 나가지 않은 상품 중 사진이 없는 것이 있으면 전달하지 않는다', async () => {
    h.units = [{ id: 7, status: 'confirmed' }, { id: 8, status: 'confirmed' }]
    expect((await press([])).status).toBe(400)
    expect(h.cardCalls).toBe(0)
    h.row = { media: [{ path: 'a', block: 0, reservation_id: 7 }, { path: 'b', block: 1, reservation_id: 8 }], confirmed_at: null, chat_message_id: null }
    expect((await press([])).status).toBe(200)
  })
  it('취소됐거나 이미 나간 상품의 사진은 요구하지 않는다', async () => {
    h.units = [{ id: 7, status: 'confirmed' }, { id: 8, status: 'cancelled' }, { id: 9, status: 'expired' }, { id: 10, status: 'shipped' }]
    expect((await press([])).status).toBe(200)
  })
  it('주문의 상품을 읽지 못하면 전달하지 않는다', async () => {
    h.unitsError = { message: 'x' }
    expect((await press([])).status).toBe(500)
    expect(h.cardCalls).toBe(0)
  })
  it('사진이 없으면 거절하고 카드를 보내지 않는다', async () => {
    h.row = { media: [], confirmed_at: null, chat_message_id: null }
    expect((await press()).status).toBe(400)
    expect(h.cardCalls).toBe(0)
  })
  it('카드 발송이 실패하면 실패로 답하고 확인·체크 기록을 되돌린다', async () => {
    h.card = { ok: false, error: '실패' }
    expect((await press()).status).toBe(500)
    expect(h.updates.at(-1)).toEqual({ confirmed_at: null, confirmed_by: null, checklist: [] })
  })
  it('이미 전달한 건은 카드 없이 성공 — 출고만 다시 할 수 있다', async () => {
    h.row = { media, confirmed_at: new Date().toISOString(), chat_message_id: 'm0' }
    expect(await press()).toMatchObject({ status: 200, body: { duplicate: true } })
    expect(h.cardCalls).toBe(0)
  })
  it('다른 사람이 보내는 중이면 성공으로 답하지 않는다', async () => {
    h.row = { media, confirmed_at: new Date().toISOString(), chat_message_id: null }
    expect((await press()).status).toBe(409)
    h.row = { media, confirmed_at: null, chat_message_id: null }; h.claimed = false
    expect((await press()).status).toBe(409)
    expect(h.cardCalls).toBe(0)
  })
  it('카드 연결 기록만 빠진 오래된 건은 막히지 않는다', async () => {
    h.row = { media, confirmed_at: new Date(Date.now() - 6 * 60_000).toISOString(), chat_message_id: null }
    expect((await press()).status).toBe(200)
  })
})
