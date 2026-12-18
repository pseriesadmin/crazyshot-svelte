import { describe, it, expect, vi, beforeEach } from 'vitest'

// /api/chat/guest-contact — 비회원 번호 등록 API 방어(로그인·익명 계정·소유권·동의·형식·횟수 제한·가린 번호 응답)

vi.mock('@sveltejs/kit', () => ({
  json: (data: unknown, init?: { status?: number }) => ({ status: init?.status ?? 200, data }),
}))
vi.mock('$env/static/private', () => ({ SUPABASE_SERVICE_ROLE_KEY: 'k' }))
vi.mock('$lib/env/supabasePublic', () => ({ getSupabaseUrl: () => 'https://test.supabase.co' }))

let rateAllowed: Record<string, boolean> = {}
const takeRate = vi.fn(async (_a: unknown, rule: { bucket: string }) => rateAllowed[rule.bucket] ?? true)
vi.mock('$lib/server/guard/rateLimit', () => ({ takeRate: (...a: [unknown, { bucket: string }]) => takeRate(...a), ipRateKey: (ip: string) => ip }))

const MSG = '11111111-1111-4111-8111-111111111111'
let msgRow: unknown
let upserts: Record<string, unknown>[] = []
let inserts: { table: string; row: Record<string, unknown> }[] = []
let insertError: { message: string } | null = null
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (table: string) => {
      const chain: Record<string, unknown> = {}
      for (const m of ['select', 'eq']) chain[m] = () => chain
      chain.maybeSingle = async () => ({ data: table === 'chat_messages' ? msgRow : null, error: null })
      chain.insert = async (row: Record<string, unknown>) => { inserts.push({ table, row }); return { error: insertError } }
      chain.upsert = async (row: Record<string, unknown>) => { upserts.push(row); return { error: null } }
      return chain
    },
  }),
}))

const { POST } = await import('../../routes/api/chat/guest-contact/+server')

type Res = { status: number; data: Record<string, unknown> }
const call = (body: unknown, user: { id: string; is_anonymous?: boolean } | null = { id: 'u1', is_anonymous: true }) =>
  POST({
    request: { json: async () => body },
    locals: { safeGetSession: async () => (user ? { session: {}, user } : { session: null, user: null }) },
    getClientAddress: () => '1.2.3.4',
  } as unknown as Parameters<typeof POST>[0]) as unknown as Promise<Res>

const OK = { message_id: MSG, phone: '010-1234-5678', consent: true }

beforeEach(() => {
  rateAllowed = {}
  upserts = []
  inserts = []
  insertError = null
  takeRate.mockClear()
  msgRow = { session_id: 's1', chat_sessions: { user_id: 'u1', status: 'open' } }
})

describe('POST /api/chat/guest-contact', () => {
  it('비로그인은 401', async () => {
    expect((await call(OK, null)).status).toBe(401)
  })
  it('동의 없으면 400', async () => {
    expect((await call({ ...OK, consent: false })).status).toBe(400)
    expect((await call({ message_id: MSG, phone: OK.phone })).status).toBe(400)
  })
  it('잘못된 번호는 400', async () => {
    expect((await call({ ...OK, phone: '02-123-4567' })).status).toBe(400)
  })
  it('회원 계정은 403', async () => {
    expect((await call(OK, { id: 'u1', is_anonymous: false })).status).toBe(403)
    expect(upserts).toHaveLength(0)
  })
  it('타인의 상담이면 403', async () => {
    msgRow = { session_id: 's1', chat_sessions: { user_id: 'other', status: 'open' } }
    expect((await call(OK)).status).toBe(403)
    expect(upserts).toHaveLength(0)
  })
  it('종료된 상담은 409', async () => {
    msgRow = { session_id: 's1', chat_sessions: { user_id: 'u1', status: 'closed' } }
    expect((await call(OK)).status).toBe(409)
  })
  it('사용자·접속지·번호별 횟수 초과는 429이고 저장하지 않는다', async () => {
    for (const bucket of ['guest_contact_user', 'guest_contact_ip', 'guest_contact_phone']) {
      rateAllowed = { [bucket]: false }
      upserts = []
      expect((await call(OK)).status, bucket).toBe(429)
      expect(upserts).toHaveLength(0)
    }
  })
  it('정상 등록: 번호는 정규화해 저장하고 응답에는 가린 번호만', async () => {
    const res = await call(OK)
    expect(res.status).toBe(200)
    expect(res.data).toEqual({ registered: true, masked: '010-****-5678' })
    expect(upserts[0]).toMatchObject({ session_id: 's1', phone: '01012345678' })
    expect(JSON.stringify(res.data)).not.toContain('1234')
  })
  it('등록하면 관리자에게만 보이는 알림 기록(가린 번호)이 남는다', async () => {
    await call(OK)
    expect(inserts).toHaveLength(1)
    expect(inserts[0].table).toBe('chat_messages')
    expect(inserts[0].row).toMatchObject({ session_id: 's1', admin_only: true, message_type: 'system', action_payload: { type: 'guest_contact_registered' } })
    expect(String(inserts[0].row.content)).toContain('010-****-5678')
    expect(JSON.stringify(inserts[0].row)).not.toContain('01012345678')
  })
  it('알림 기록 저장이 실패해도 등록은 성공이다', async () => {
    insertError = { message: 'x' }
    expect((await call(OK)).status).toBe(200)
  })
  it('실패한 요청(권한·횟수 초과)에는 알림 기록을 남기지 않는다', async () => {
    rateAllowed = { guest_contact_phone: false }
    await call(OK)
    expect(inserts).toHaveLength(0)
  })
})
