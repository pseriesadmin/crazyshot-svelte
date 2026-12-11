import { beforeEach, describe, expect, it, vi } from 'vitest'

const guardCheck = vi.hoisted(() => vi.fn())
vi.mock('$lib/server/guard/instance', () => ({ guard: { check: guardCheck } }))
vi.mock('@supabase/ssr', () => ({ createServerClient: vi.fn(() => ({ auth: { getSession: vi.fn(), getUser: vi.fn() } })) }))
vi.mock('$lib/env/supabasePublic', () => ({ requireSupabasePublicEnv: () => ({ url: 'https://x.supabase.co', anonKey: 'k' }) }))

const { handle } = await import('../../../hooks.server')

const makeEvent = (getClientAddress: () => string) => ({
  cookies: { getAll: () => [], set: () => {}, get: () => undefined },
  request: { method: 'GET', headers: new Headers({ 'user-agent': 'Mozilla/5.0' }) },
  url: new URL('https://crazyshot.kr/products'),
  locals: {} as Record<string, unknown>,
  getClientAddress,
})

const run = (e: ReturnType<typeof makeEvent>, resolve = vi.fn(async () => new Response('ok'))) =>
  (handle as unknown as (i: { event: unknown; resolve: unknown }) => Promise<Response>)({ event: e, resolve }).then((res) => ({ res, resolve }))

beforeEach(() => { guardCheck.mockReset(); vi.spyOn(console, 'error').mockImplementation(() => {}) })

describe('hooks 보안 관제 블록 — fail-open', () => {
  it('차단 판정이면 403 이고 resolve 를 호출하지 않는다', async () => {
    guardCheck.mockResolvedValue({ blocked: true, detections: [] })
    const { res, resolve } = await run(makeEvent(() => '9.9.9.9'))
    expect(res.status).toBe(403)
    expect(resolve).not.toHaveBeenCalled()
  })
  it('guard 가 예외를 던져도 요청은 정상 처리된다', async () => {
    guardCheck.mockRejectedValue(new Error('boom'))
    const { res, resolve } = await run(makeEvent(() => '9.9.9.9'))
    expect(res.status).toBe(200)
    expect(resolve).toHaveBeenCalled()
  })
  it('getClientAddress 가 실패해도(프리렌더·dev) 빈 접속지로 통과', async () => {
    guardCheck.mockResolvedValue({ blocked: false, detections: [] })
    const { res } = await run(makeEvent(() => { throw new Error('no addr') }))
    expect(res.status).toBe(200)
    expect(guardCheck).toHaveBeenCalledWith(expect.objectContaining({ ip: '' }))
  })
  it('server-internal sub-request skips the guard check (isSubRequest)', async () => {
    guardCheck.mockResolvedValue({ blocked: true, detections: [] })
    const { res, resolve } = await run({ ...makeEvent(() => '9.9.9.9'), isSubRequest: true } as ReturnType<typeof makeEvent>)
    expect(guardCheck).not.toHaveBeenCalled()
    expect(res.status).toBe(200)
    expect(resolve).toHaveBeenCalled()
  })
})
