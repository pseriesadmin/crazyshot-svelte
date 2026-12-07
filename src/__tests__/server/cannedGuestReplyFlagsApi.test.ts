import { describe, it, expect, vi, beforeEach } from 'vitest'

// 빠른답변 저장 API의 '우선 자동 발송' 지정 2종(2026-12-07) — 값이 바뀔 때만 지정 함수를 부른다

vi.mock('@sveltejs/kit', () => ({
  json: (data: unknown, init?: { status?: number }) => ({ status: init?.status ?? 200, data }),
}))
vi.mock('$env/static/private', () => ({ SUPABASE_SERVICE_ROLE_KEY: 'k' }))
vi.mock('$env/static/public', () => ({ PUBLIC_SUPABASE_URL: 'https://test.supabase.co' }))
vi.mock('$lib/server/requireMenuAccess', () => ({
  requireMenuAccessApi: vi.fn().mockResolvedValue(null),
  requireAnyMenuAccessApi: vi.fn().mockResolvedValue(null),
}))
vi.mock('$lib/server/getCmsRoleForAction', () => ({ getCmsRoleForAction: vi.fn().mockResolvedValue('manager') }))

const rpc = vi.fn()
let row: Record<string, unknown>
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => {
    const chain: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'update', 'insert']) chain[m] = () => chain
    chain.single = async () => ({ data: row, error: null })
    return { from: () => chain, rpc }
  },
}))

const { PATCH } = await import('../../routes/api/cms/canned-responses/[id]/+server')
const { POST } = await import('../../routes/api/cms/canned-responses/+server')

type Res = { status: number; data: Record<string, unknown> }
const locals = { safeGetSession: async () => ({ session: { user: { id: 'a1' } } }) }
const patch = async (body: Record<string, unknown>) =>
  (await PATCH({ locals, params: { id: 'c1' }, request: { json: async () => ({ title: 't', ...body }) } } as unknown as Parameters<typeof PATCH>[0])) as unknown as Res
const create = async (body: Record<string, unknown>) =>
  (await POST({ locals, request: { json: async () => ({ title: 't', content: 'c', help_category: HELP, ...body }) } } as unknown as Parameters<typeof POST>[0])) as unknown as Res

const { VALID_HELP_CATEGORIES } = await import('$lib/constants/helpCategories')
const HELP = VALID_HELP_CATEGORIES[0]

describe('우선 자동 발송 지정 저장', () => {
  beforeEach(() => {
    rpc.mockReset().mockResolvedValue({ error: null })
    row = { id: 'c1', guest_first_reply: false, guest_off_hours_reply: false }
  })

  it('수정: 값이 그대로면 지정 함수를 부르지 않는다', async () => {
    row = { id: 'c1', guest_first_reply: true, guest_off_hours_reply: false }
    await patch({ guest_first_reply: true, guest_off_hours_reply: false })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('수정: 바뀐 조건의 함수만 부른다', async () => {
    const res = await patch({ guest_first_reply: false, guest_off_hours_reply: true })
    expect(rpc.mock.calls).toEqual([['set_canned_guest_off_hours_reply', { p_id: 'c1', p_on: true }]])
    expect(res.data.guest_off_hours_reply).toBe(true)
  })

  it('수정: 지정 해제도 저장한다', async () => {
    row = { id: 'c1', guest_first_reply: true, guest_off_hours_reply: false }
    await patch({ guest_first_reply: false })
    expect(rpc.mock.calls).toEqual([['set_canned_guest_first_reply', { p_id: 'c1', p_on: false }]])
  })

  it('등록: 켠 조건만 지정한다', async () => {
    const res = await create({ guest_off_hours_reply: true, guest_first_reply: false })
    expect(res.status).toBe(201)
    expect(rpc.mock.calls).toEqual([['set_canned_guest_off_hours_reply', { p_id: 'c1', p_on: true }]])
  })

  it('지정 실패는 500과 안내 문구', async () => {
    rpc.mockResolvedValue({ error: { message: 'x' } })
    const res = await patch({ guest_off_hours_reply: true })
    expect(res.status).toBe(500)
    expect(res.data.error).toContain('비회원 영업시간 외 응답')
  })
})
