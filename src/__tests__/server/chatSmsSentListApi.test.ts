import { describe, it, expect, vi } from 'vitest'

// 상담의 '문자 발송됨' 목록은 메시지가 지금 속한 대화 기준으로 찾는다 — 비회원 대화가 회원 대화로 통합돼도 표시가 남아야 한다

vi.mock('@sveltejs/kit', () => ({
  json: (data: unknown, init?: { status?: number }) => ({ status: init?.status ?? 200, data }),
}))
vi.mock('$env/static/private', () => ({ SUPABASE_SERVICE_ROLE_KEY: 'k' }))
vi.mock('$env/static/public', () => ({ PUBLIC_SUPABASE_URL: 'https://test.supabase.co' }))
vi.mock('$lib/server/requireMenuAccess', () => ({ requireMenuAccessApi: vi.fn().mockResolvedValue(null) }))
vi.mock('$lib/server/getCmsRoleForAction', () => ({ getCmsRoleForAction: vi.fn().mockResolvedValue('partner') }))

// 버튼 노출 판정은 chatSms.test.ts 에서 따로 검증한다
vi.mock('$lib/server/chatSms', () => ({ canShowChatSmsButton: vi.fn().mockResolvedValue(true) }))

const OLD = '11111111-1111-4111-8111-111111111111'
const NEW = '22222222-2222-4222-8222-222222222222'
// 통합 뒤 상태: 발송 기록의 session_id 는 옛 대화, 메시지는 새 대화에 있다
const LOGS = [{ message_id: 'm1', session_id: OLD, status: 'sent', 'chat_messages.session_id': NEW }]

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      let select = ''
      const filters: [string, string][] = []
      const chain: Record<string, unknown> = {}
      chain.select = (c: string) => { select = c; return chain }
      chain.eq = (col: string, v: string) => { filters.push([col, v]); return chain }
      chain.then = (res: (v: unknown) => unknown) => {
        const joined = select.includes('chat_messages!inner')
        const rows = LOGS.filter((row) =>
          filters.every(([col, v]) => (col.startsWith('chat_messages.') && !joined ? false : (row as Record<string, string>)[col] === v)),
        )
        return Promise.resolve({ data: rows.map((r) => ({ message_id: r.message_id })), error: null }).then(res)
      }
      return chain
    },
  }),
}))

const { GET } = await import('../../routes/api/cms/chat/sessions/[id]/sms/+server')
const sentFor = async (id: string) =>
  ((await GET({ params: { id }, locals: {} } as unknown as Parameters<typeof GET>[0])) as unknown as { data: { sent: string[] } }).data.sent

describe('상담의 문자 발송 목록', () => {
  it('통합된 대화에서도 발송 표시가 남는다', async () => {
    expect(await sentFor(NEW)).toEqual(['m1'])
  })

  it('메시지가 더 이상 없는 옛 대화에는 나오지 않는다', async () => {
    expect(await sentFor(OLD)).toEqual([])
  })
})
