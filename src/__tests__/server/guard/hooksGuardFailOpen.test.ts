import { beforeEach, describe, expect, it, vi } from 'vitest'

const guardCheck = vi.hoisted(() => vi.fn())
const guardObserve = vi.hoisted(() => vi.fn())
vi.mock('$lib/server/guard/instance', () => ({ guard: { check: guardCheck, observe: guardObserve } }))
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

beforeEach(() => { guardCheck.mockReset(); guardObserve.mockReset(); vi.spyOn(console, 'error').mockImplementation(() => {}) })

describe('hooks 보안 관제 블록 — fail-open', () => {
  it('차단 판정이면 403 이고 resolve 를 호출하지 않는다', async () => {
    guardCheck.mockResolvedValue({ blocked: true, detections: [] })
    const { res, resolve } = await run(makeEvent(() => '9.9.9.9'))
    expect(res.status).toBe(403)
    expect(resolve).not.toHaveBeenCalled()
  })
  it('속도 제한 판정이면 429 와 Retry-After 로 답하고 resolve·수집을 호출하지 않는다', async () => {
    guardCheck.mockResolvedValue({ blocked: false, detections: [{ category: 'abuse', score: 0 }], throttled: { retryAfterSec: 7 } })
    const { res, resolve } = await run(makeEvent(() => '9.9.9.9'))
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBe('7')
    expect(resolve).not.toHaveBeenCalled()
    expect(guardObserve).not.toHaveBeenCalled()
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
  it('검사를 통과한 요청은 응답 뒤에 방문 요약으로 넘긴다(응답 코드·징후 여부 포함)', async () => {
    guardCheck.mockResolvedValue({ blocked: false, detections: [{ category: 'probe', score: 30 }] })
    const { res } = await run(makeEvent(() => '9.9.9.9'), vi.fn(async () => new Response('x', { status: 404 })))
    expect(res.status).toBe(404)
    expect(guardObserve).toHaveBeenCalledWith(expect.objectContaining({ ip: '9.9.9.9', path: '/products' }), 404, true)
  })
  it('차단된 요청·검사가 실패한 요청·내부 호출은 넘기지 않는다', async () => {
    guardCheck.mockResolvedValue({ blocked: true, detections: [] })
    await run(makeEvent(() => '9.9.9.9'))
    guardCheck.mockRejectedValue(new Error('boom'))
    await run(makeEvent(() => '9.9.9.9'))
    guardCheck.mockResolvedValue({ blocked: false, detections: [] })
    await run({ ...makeEvent(() => '9.9.9.9'), isSubRequest: true } as ReturnType<typeof makeEvent>)
    expect(guardObserve).not.toHaveBeenCalled()
  })
  it('수집이 예외를 던져도 응답은 그대로 나간다', async () => {
    guardCheck.mockResolvedValue({ blocked: false, detections: [] })
    guardObserve.mockImplementation(() => { throw new Error('boom') })
    const { res } = await run(makeEvent(() => '9.9.9.9'))
    expect(res.status).toBe(200)
  })
})
