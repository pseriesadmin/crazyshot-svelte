import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * /api/chat/message — 비회원 우선 자동응답 연결(2026-12-07)
 *  · 방금 보낸 우선 답변은 같은 메시지의 빠른답변 후보에서 뺀다
 *  · 우선 답변을 보낸 메시지에는 '담당자 확인' 대기 안내를 겹쳐 보내지 않는다
 *  · 이번 밤 영업 외 답변을 보낸 비회원에게는 '상담 응대시간' 안내를 겹쳐 보내지 않는다
 */

vi.mock('@sveltejs/kit', () => ({
  json: (data: unknown, init?: { status?: number }) => ({ status: init?.status ?? 200, data }),
}))
vi.mock('$env/dynamic/private', () => ({ env: { SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key' } }))
vi.mock('$env/static/private', () => ({ ANTHROPIC_API_KEY: 'test-anthropic-key' }))
vi.mock('$lib/env/supabasePublic', () => ({ getSupabaseUrl: () => 'https://test.supabase.co' }))
vi.mock('@anthropic-ai/sdk', () => ({ default: class { messages = { create: vi.fn() } } }))
vi.mock('$lib/server/synonymLearning', () => ({ loadSynonymGroups: vi.fn().mockResolvedValue([]) }))
vi.mock('$lib/server/chatActionEnrich', () => ({ enrichActionCard: vi.fn().mockResolvedValue(null) }))
vi.mock('$lib/server/crossLingualSynonymScan', () => ({ registerCrossLingualCandidates: vi.fn().mockResolvedValue(undefined) }))
vi.mock('$lib/server/push', () => ({
  sendPushToUser: vi.fn().mockResolvedValue(undefined),
  sendUrgentChatAdminPush: vi.fn().mockResolvedValue(undefined),
  sendCustomerMessageAdminPush: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('$lib/server/crazychat/agent', () => ({ runCrazychatAgent: vi.fn().mockResolvedValue({ handled: false }) }))

const mockDecide = vi.fn()
vi.mock('$lib/server/cannedAutoReply', async () => {
  const actual = await vi.importActual<typeof import('$lib/server/cannedAutoReply')>('$lib/server/cannedAutoReply')
  return { ...actual, decideAutoReply: (...a: unknown[]) => mockDecide(...a) }
})

const mockGuest = vi.fn()
const mockHasOff = vi.fn()
vi.mock('$lib/server/guestFirstReply', () => ({
  sendGuestFirstReply: (...a: unknown[]) => mockGuest(...a),
  hasGuestOffHoursReply: (...a: unknown[]) => mockHasOff(...a),
}))

const NOTICE = '지금은 상담 응대시간이 아니에요.'
vi.mock('$lib/server/consultHours', () => ({ getConsultHours: vi.fn().mockResolvedValue({}) }))
vi.mock('$lib/utils/consultHours', async () => {
  const actual = await vi.importActual<typeof import('$lib/utils/consultHours')>('$lib/utils/consultHours')
  return { ...actual, activeConsultNotice: () => NOTICE }
})

import { WAIT_REPLY } from '$lib/server/cannedAutoReply'

type Result = { data: unknown; error?: unknown }
let inserts: { table: string; row: Record<string, unknown> }[]

function makeChain(table: string, single: Result, thenResult?: Result) {
  const chain: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'neq', 'in', 'order', 'limit', 'update', 'gte']) chain[m] = vi.fn(() => chain)
  chain.insert = vi.fn((row: Record<string, unknown>) => { inserts.push({ table, row }); return chain })
  chain.single = vi.fn().mockResolvedValue(single)
  chain.maybeSingle = vi.fn().mockResolvedValue(single)
  chain.then = (res: (v: Result) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(thenResult ?? single).then(res, rej)
  return chain
}

const CANNED = [{ id: 'guest-canned', content: 'a' }, { id: 'other-canned', content: 'b' }]
let mockAdmin: { from: ReturnType<typeof vi.fn>; rpc: ReturnType<typeof vi.fn> }
let mockDb: { from: ReturnType<typeof vi.fn> }

function setup() {
  inserts = []
  mockDecide.mockReturnValue({
    evaluation: { decision: 'no_match', best: null, reason: 'x', tokenCount: 1, top: [] },
    verdict: { decision: 'wait', probability: null, bestId: null, reason: 'x' },
    answer: null,
  })
  mockAdmin = {
    from: vi.fn((table: string) => {
      if (table === 'auto_reply_settings') return makeChain(table, { data: { enabled: true, observe_mode: false } })
      if (table === 'canned_responses') return makeChain(table, { data: CANNED })
      if (table === 'chat_messages') return makeChain(table, { data: { id: 'new-msg-id', content: null, created_at: null } }, { data: [] })
      // 응대시간 안내의 선점(갱신 시각 일치 조건) 조회
      if (table === 'chat_sessions') return makeChain(table, { data: { updated_at: '2026-12-07T00:00:00Z' } }, { data: [{ id: 's1' }] })
      return makeChain(table, { data: null })
    }),
    rpc: vi.fn().mockResolvedValue({ data: null, error: null }),
  }
  mockDb = {
    from: vi.fn((table: string) => {
      if (table === 'chat_sessions') {
        return makeChain(table, { data: { user_id: 'u1', status: 'open', context_type: 'general', context_id: null, manual_mode: false, admin_id: null } })
      }
      return makeChain(table, { data: { id: 'user-msg-id' } }, { data: [] })
    }),
  }
}

vi.mock('@supabase/supabase-js', () => ({ createClient: () => mockAdmin }))
const { POST } = await import('../../routes/api/chat/message/+server')

type Res = { status: number; data: { ai_message: { id?: string } | null } }
async function run(isAnonymous = true): Promise<Res> {
  const event = {
    request: { json: async () => ({ session_id: 's1', content: '문의드려요' }), headers: new Headers() },
    locals: { safeGetSession: vi.fn().mockResolvedValue({ session: { user: { id: 'u1', is_anonymous: isAnonymous } } }), supabase: mockDb },
    getClientAddress: () => '127.0.0.1',
  } as unknown as Parameters<typeof POST>[0]
  return (await POST(event)) as unknown as Res
}
const aiContents = () => inserts.filter((i) => i.table === 'chat_messages' && i.row.sender_type === 'ai').map((i) => i.row.content)

describe('비회원 우선 자동응답 연결', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setup()
    mockGuest.mockResolvedValue(null)
    mockHasOff.mockResolvedValue(false)
  })

  it('비회원 여부를 우선 자동응답에 그대로 전달한다', async () => {
    await run(true)
    expect(mockGuest.mock.calls[0][1]).toMatchObject({ sessionId: 's1', userId: 'u1', isAnonymous: true, adminId: null })
    await run(false)
    expect(mockGuest.mock.calls[1][1]).toMatchObject({ isAnonymous: false })
  })

  it('우선 답변을 보내지 않았으면 응대시간 안내와 대기 안내가 평소대로 나간다', async () => {
    await run()
    expect(aiContents()).toEqual([NOTICE, WAIT_REPLY])
  })

  it('우선 답변을 보낸 메시지에는 대기 안내를 겹쳐 보내지 않고 그 답변을 돌려준다', async () => {
    mockGuest.mockResolvedValue({ cannedId: 'guest-canned', message: { id: 'guest-msg' }, kind: 'first' })
    const res = await run()
    expect(aiContents()).toEqual([NOTICE])
    expect(res.data.ai_message).toMatchObject({ id: 'guest-msg' })
  })

  it('방금 보낸 우선 답변은 빠른답변 후보에서 뺀다', async () => {
    mockGuest.mockResolvedValue({ cannedId: 'guest-canned', message: { id: 'guest-msg' }, kind: 'first' })
    await run()
    expect((mockDecide.mock.calls[0][1] as { id: string }[]).map((c) => c.id)).toEqual(['other-canned'])
  })

  it('이번 밤 영업 외 답변을 보낸 비회원에게는 응대시간 안내를 보내지 않는다', async () => {
    mockHasOff.mockResolvedValue(true)
    await run()
    expect(aiContents()).not.toContain(NOTICE)
  })

  it('회원은 영업 외 답변 여부를 확인하지 않고 응대시간 안내를 받는다', async () => {
    mockHasOff.mockResolvedValue(true)
    await run(false)
    expect(mockHasOff).not.toHaveBeenCalled()
    expect(aiContents()).toContain(NOTICE)
  })
})
