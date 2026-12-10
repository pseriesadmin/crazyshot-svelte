import { describe, it, expect, vi, beforeEach } from 'vitest'

const rpc = vi.fn()
// 표 조회 흉내 — 최근 상담·마지막 메시지를 돌려주고, 표시(update)는 호출 순서와 함께 기록한다
let session: { id: string; status: string } | null = null
let lastSender: string | null = null
let markError: { message: string } | null = null
const calls: string[] = []
const from = (table: string) => {
  const q = {
    select: () => q,
    eq: () => q,
    order: () => q,
    limit: () => q,
    maybeSingle: async () => ({ data: table === 'chat_sessions' ? session : lastSender && { sender_type: lastSender }, error: null }),
    update: (v: Record<string, unknown>) => ({
      eq: async () => {
        calls.push(`mark:${Object.keys(v).join()}`)
        return { error: markError }
      },
    }),
  }
  return q
}
let denied: Response | null = null
let role: string | null = 'partner'

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ rpc, from }) }))
vi.mock('$env/static/private', () => ({ SUPABASE_SERVICE_ROLE_KEY: 'test' }))
vi.mock('$env/static/public', () => ({ PUBLIC_SUPABASE_URL: 'http://localhost' }))
vi.mock('$lib/server/requireMenuAccess', () => ({ requireMenuAccessApi: async () => denied }))
vi.mock('$lib/server/getCmsRoleForAction', () => ({ getCmsRoleForAction: async () => role }))

const { POST } = await import('../../routes/api/cms/customers/[id]/chat-session/+server')
const ID = '11111111-1111-4111-8111-111111111111'
const call = (id = ID) => POST({ params: { id }, locals: {} } as unknown as Parameters<typeof POST>[0])

describe('POST /api/cms/customers/[id]/chat-session', () => {
  beforeEach(() => {
    denied = null
    role = 'partner'
    session = null
    lastSender = null
    markError = null
    calls.length = 0
    rpc.mockReset().mockImplementation(async () => {
      calls.push('rpc')
      return { data: 'session-1', error: null }
    })
  })

  it('고객의 일반 상담 세션을 공용 함수로 찾아 돌려준다', async () => {
    const res = await call()
    expect(await res.json()).toEqual({ sessionId: 'session-1' })
    expect(rpc).toHaveBeenCalledWith('find_or_create_general_chat_session', { p_user_id: ID, p_reservation_id: null })
  })

  it('메뉴 권한이 없거나 CMS 직원이 아니면 세션을 만들지 않는다', async () => {
    denied = new Response(null, { status: 403 })
    expect((await call()).status).toBe(403)
    denied = null
    role = null
    expect((await call()).status).toBe(403)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('고객 id 형식이 틀리면 400, 함수 실패는 500', async () => {
    expect((await call('abc')).status).toBe(400)
    rpc.mockResolvedValue({ data: null, error: { message: 'x' } })
    expect((await call()).status).toBe(500)
  })

  it('종료·대기 상담의 마지막 말이 고객·자동답변이면 다시 열기 전에 미답변 알림에서 제외한다', async () => {
    for (const [status, sender] of [['closed', 'user'], ['pending', 'ai']]) {
      calls.length = 0
      session = { id: 's', status }
      lastSender = sender
      await call()
      expect(calls).toEqual(['mark:unanswered_notified_at', 'rpc'])
    }
  })

  it('이미 진행중이거나 마지막 말이 관리자면 알림 표시를 건드리지 않는다', async () => {
    session = { id: 's', status: 'open' }
    lastSender = 'user'
    await call()
    session = { id: 's', status: 'closed' }
    lastSender = 'admin'
    await call()
    expect(calls).toEqual(['rpc', 'rpc'])
  })

  it('알림 제외 처리에 실패하면 상담을 다시 열지 않는다', async () => {
    session = { id: 's', status: 'closed' }
    lastSender = 'user'
    markError = { message: 'x' }
    expect((await call()).status).toBe(500)
    expect(rpc).not.toHaveBeenCalled()
  })
})
