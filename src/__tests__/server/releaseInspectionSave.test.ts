/**
 * 출고검수 사진 저장·조회 서버 — 두 화면이 같은 예약을 등록해도 서로의 사진을 지우지 않는다 (2026-12-23)
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ row: null as Record<string, unknown> | null, beforeWrite: null as (() => void) | null }))

vi.mock('$lib/server/requireMenuAccess', () => ({ requireMenuAccessApi: async () => null }))
vi.mock('$lib/server/getCmsRoleForAction', () => ({ getCmsRoleForAction: async () => 'manager' }))
vi.mock('$lib/server/returnInspectionItems', () => ({ loadReturnInspectionItems: async () => ({ active: [], labelByKey: new Map([['body', '본체']]) }) }))
vi.mock('$lib/server/dheroOrderUnits', () => ({ listOrderReservationIds: async () => [7, 8] }))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    storage: { from: () => ({ createSignedUrls: async (paths: string[]) => ({ data: paths.map((path) => ({ path, signedUrl: `u/${path}`, error: null })), error: null }), list: async (folder: string) => ({ data: folder === '7/release' ? [{ name: 'b.jpg', created_at: '2026-12-23T04:38:29Z' }] : [], error: null }) }) },
    from: (table: string) => {
      const where: [string, unknown][] = []
      let patch: Record<string, unknown> | null = null
      const chain = {
        select: () => chain,
        update: (v: Record<string, unknown>) => { patch = v; return chain },
        eq: (k: string, v: unknown) => { where.push([k, v]); return chain },
        is: (k: string, v: unknown) => { where.push([k, v]); return chain },
        maybeSingle: async () => ({ data: table === 'rental_reservations' ? { status: 'confirmed' } : h.row && { ...h.row }, error: null }),
        insert: async (v: Record<string, unknown>) => {
          h.beforeWrite?.()
          if (h.row) return { error: { code: '23505', message: 'dup' } }
          h.row = { confirmed_at: null, ...v }
          return { error: null }
        },
        then: (ok: (v: unknown) => void) => {
          h.beforeWrite?.()
          const hit = !!h.row && where.every(([k, v]) => (h.row as Record<string, unknown>)[k] === v)
          if (hit && patch) Object.assign(h.row as object, patch)
          ok({ data: hit ? [{ reservation_id: 7 }] : [], error: null })
        },
      }
      return chain
    },
  }),
}))

import { GET, PUT } from '../../routes/api/cms/reservations/[id]/release-inspection/+server'

const uuid = (n: number): string => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`
const photo = (n: number, block = 0, reservation_id = 7) => ({ path: `7/release/${uuid(n)}.jpg`, block, reservation_id })
const event = (body?: unknown) => ({
  params: { id: '7' },
  request: new Request('http://localhost/', { method: 'PUT', body: JSON.stringify(body) }),
  locals: { safeGetSession: async () => ({ session: { user: { id: 'admin' } } }) },
})
async function put(body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await PUT(event(body) as unknown as Parameters<typeof PUT>[0])
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}
const row = (media: unknown[]) => ({ reservation_id: 7, media, checklist: [], confirmed_at: null, return_confirmed_at: null, updated_at: 't0' })
beforeEach(() => { h.row = null; h.beforeWrite = null })

describe('출고검수 사진 저장', () => {
  it('처음 저장하고, 본 목록이 그대로면 이어서 저장한다', async () => {
    expect((await put({ media: [photo(1)], base: [] })).status).toBe(200)
    expect((await put({ media: [photo(1), photo(2, 1, 8)], base: [photo(1)] })).status).toBe(200)
    expect(h.row?.media).toEqual([photo(1), photo(2, 1, 8)])
  })
  it('그사이 다른 화면이 사진이나 상품을 바꿨으면 덮어쓰지 않는다', async () => {
    h.row = row([photo(1)])
    expect(await put({ media: [photo(2, 0, 8)], base: [] })).toMatchObject({ status: 409, body: { stale: true } })
    expect(await put({ media: [], base: [photo(1, 0, 8)] })).toMatchObject({ status: 409, body: { stale: true } })
    expect(h.row.media).toEqual([photo(1)])
  })
  it('확인과 저장 사이에 바뀌어도 덮어쓰지 않는다', async () => {
    h.row = row([photo(1)])
    h.beforeWrite = () => { Object.assign(h.row as object, { media: [photo(3)], updated_at: 't1' }) }
    expect((await put({ media: [photo(1), photo(2)], base: [photo(1)] })).status).toBe(409)
    expect(h.row.media).toEqual([photo(3)])
    h.row = null
    h.beforeWrite = () => { h.row = row([photo(3)]) }
    expect((await put({ media: [photo(1)], base: [] })).status).toBe(409)
  })
  it('배포 전에 열어 둔 화면(본 목록·묶음 정보 없음)도 저장된다', async () => {
    h.row = row([{ path: photo(1).path }])
    expect((await put({ media: [{ path: photo(1).path }, { path: photo(2).path }] })).status).toBe(200)
    expect(h.row.media).toEqual([photo(1), photo(2)])
  })
  it('다른 주문의 상품은 거절하고, 전달한 뒤에는 바꿀 수 없다', async () => {
    expect((await put({ media: [photo(1, 0, 9)], base: [] })).status).toBe(400)
    h.row = { ...row([photo(1)]), confirmed_at: 'x' }
    expect((await put({ media: [], base: [photo(1)] })).status).toBe(409)
    expect(h.row.media).toEqual([photo(1)])
  })
})

describe('출고검수 조회', () => {
  it('묶음이 생기기 전 기록은 첫 묶음·그 예약의 상품으로 내려준다', async () => {
    h.row = { ...row([{ path: 'a.jpg' }]), checklist: ['body'] }
    const b = (await (await GET(event({}) as unknown as Parameters<typeof GET>[0])).json()) as Record<string, unknown>
    expect(b.media).toEqual([{ path: 'a.jpg', block: 0, reservation_id: 7, name: '출고검수_1', url: 'u/a.jpg', uploaded_at: null }])
    expect(b.checklist).toEqual([{ block: 0, labels: ['본체'] }])
  })
  it('사진마다 저장소에 올린 시각을 붙인다(등록확인 확인창 표시용)', async () => {
    h.row = row([{ path: '7/release/b.jpg' }])
    const b = (await (await GET(event({}) as unknown as Parameters<typeof GET>[0])).json()) as { media: { uploaded_at: string | null }[] }
    expect(b.media.map((m) => m.uploaded_at)).toEqual(['2026-12-23T04:38:29Z'])
  })
})
