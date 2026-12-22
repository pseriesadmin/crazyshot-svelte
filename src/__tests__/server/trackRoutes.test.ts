/**
 * TDD: trackRoutes.test.ts — 기록 서버 주소 2개의 동작 (Migration #929·#930, 2026-12-22)
 * 대상: POST /api/track/event · POST /api/search/click
 * 확인: ① 접속지 한도를 넘으면 저장하지 않는다 ② 회원 번호는 본문이 아니라 로그인 정보에서(임시 계정 제외)
 *       ③ 방문자 키는 서버가 붙이고 본문의 vk 는 버린다 ④ 방문자 키를 붙일 수 없는 큰 부가정보는 저장하지 않는다 ⑤ 어떤 경우에도 204
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const rpc = vi.fn()
const takeRates = vi.fn()
const admin: { rpc: typeof rpc } | null = { rpc }
let adminAvailable = true

vi.mock('$lib/server/guard/instance', () => ({ getGuardAdmin: () => (adminAvailable ? admin : null) }))
vi.mock('$lib/server/guard/rateLimit', async (orig) => {
  const real = await orig<typeof import('$lib/server/guard/rateLimit')>()
  return { ...real, takeRates: (...a: unknown[]) => takeRates(...a) }
})

const { POST: trackPost } = await import('../../routes/api/track/event/+server')
const { POST: clickPost } = await import('../../routes/api/search/click/+server')

const UUID_A = '11111111-1111-4111-8111-111111111111'
const UUID_B = '22222222-2222-4222-8222-222222222222'
type SessionUser = { id: string; is_anonymous?: boolean } | null

function event(body: unknown, user: SessionUser = null, ip = '203.0.113.5'): never {
  return {
    request: new Request('http://localhost/x', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }),
    locals: { safeGetSession: async () => ({ session: user ? { user } : null }) },
    getClientAddress: () => ip,
  } as never
}
const lastArgs = (): Record<string, unknown> => rpc.mock.calls[0]?.[1] as Record<string, unknown>

beforeEach(() => {
  vi.clearAllMocks()
  adminAvailable = true
  takeRates.mockResolvedValue(true)
  rpc.mockResolvedValue({ data: null, error: null })
})

describe('POST /api/track/event', () => {
  const body = { session_id: 's1', event_type: 'click', event_data: { action: 'product_view', product_id: UUID_A, vk: 'fake', user_id: UUID_B }, user_id: UUID_B, p_user_id: UUID_B }

  it('정상 기록 — 회원 번호는 로그인 정보에서, 방문자 키는 서버가 붙인다', async () => {
    const res = await trackPost(event(body, { id: UUID_A }))
    expect(res.status).toBe(204)
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc.mock.calls[0]?.[0]).toBe('track_behavior_event')
    expect(lastArgs().p_user_id).toBe(UUID_A) // 본문의 user_id(UUID_B)는 쓰지 않는다
    expect((lastArgs().p_event_data as { vk: string }).vk).toBe(UUID_A)
  })
  it('비로그인·임시 계정은 회원 번호 없이, 방문자 키는 접속지 해시', async () => {
    await trackPost(event(body, { id: UUID_A, is_anonymous: true }))
    expect(lastArgs().p_user_id).toBeNull()
    const vk = (lastArgs().p_event_data as { vk: string }).vk
    expect(vk.startsWith('ip:')).toBe(true)
    expect(vk).not.toContain('203.0.113.5')
  })
  it('접속지 한도를 넘으면 저장하지 않는다(204)', async () => {
    takeRates.mockResolvedValue(false)
    const res = await trackPost(event(body))
    expect(res.status).toBe(204)
    expect(rpc).not.toHaveBeenCalled()
  })
  it('한도는 접속지 기준으로 센다(본문의 접속 번호가 아니라)', async () => {
    await trackPost(event(body))
    const rules = takeRates.mock.calls[0]?.[1] as Array<{ key: string; max: number }>
    expect(rules.length).toBe(2)
    expect(rules.every((r) => r.key === '203.0.113.5')).toBe(true)
  })
  it('방문자 키를 붙일 수 없을 만큼 큰 부가정보는 저장하지 않는다', async () => {
    const res = await trackPost(event({ session_id: 's1', event_type: 'click', event_data: { action: 'product_view', product_id: UUID_A, pad: 'x'.repeat(1960) } }))
    expect(res.status).toBe(204)
    expect(rpc).not.toHaveBeenCalled()
  })
  it('형식 오류·JSON 아님·서버 연결 없음 — 모두 저장 없이 204', async () => {
    expect((await trackPost(event({ session_id: 's1', event_type: 'admin' }))).status).toBe(204)
    expect((await trackPost(event('not-json'))).status).toBe(204)
    adminAvailable = false
    expect((await trackPost(event(body))).status).toBe(204)
    expect(rpc).not.toHaveBeenCalled()
  })
  it('저장 실패도 204(화면에 영향 없음)', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    rpc.mockResolvedValue({ data: null, error: { message: 'boom' } })
    expect((await trackPost(event(body))).status).toBe(204)
    err.mockRestore()
  })
})

describe('POST /api/search/click', () => {
  const body = { search_log_id: UUID_A, product_id: UUID_B }
  it('정상 — 서버 연결로 클릭 기록 함수를 부른다', async () => {
    const res = await clickPost(event(body))
    expect(res.status).toBe(204)
    expect(rpc).toHaveBeenCalledWith('record_search_click', { p_search_log_id: UUID_A, p_product_id: UUID_B })
  })
  it('접속지 한도 초과·형식 오류는 저장하지 않는다', async () => {
    takeRates.mockResolvedValue(false)
    await clickPost(event(body))
    takeRates.mockResolvedValue(true)
    await clickPost(event({ search_log_id: 'x', product_id: UUID_B }))
    expect(rpc).not.toHaveBeenCalled()
  })
})
