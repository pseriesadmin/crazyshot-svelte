import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  rateOk: true,
  rules: [] as Array<{ bucket: string; key: string }>,
  rpc: [] as Array<{ name: string; args: Record<string, unknown> }>,
  reports: [] as Array<Record<string, unknown>>,
  registered: true,
}))

vi.mock('$lib/server/guard/instance', () => ({
  getGuardAdmin: () => ({ rpc: async (name: string, args: Record<string, unknown>) => { state.rpc.push({ name, args }); return { data: state.registered, error: null } } }),
  guard: { report: async (e: Record<string, unknown>) => { state.reports.push(e) } },
}))
vi.mock('$lib/server/guard/rateLimit', () => ({
  ipRateKey: (v: string) => v || 'unknown',
  takeRates: async (_a: unknown, rules: Array<{ bucket: string; key: string }>) => { state.rules.push(...rules); return state.rateOk },
}))

const { POST } = await import('../../routes/api/auth/check-registered/+server')
const call = async (body: unknown) => {
  const res = await (POST as (e: unknown) => Promise<Response>)({
    request: new Request('http://x/api/auth/check-registered', { method: 'POST', body: JSON.stringify(body) }),
    getClientAddress: () => '203.0.113.5',
  })
  return { status: res.status, body: (await res.json()) as { ok: boolean; registered?: boolean; error?: string } }
}

beforeEach(() => { state.rateOk = true; state.rules = []; state.rpc = []; state.reports = []; state.registered = true })

describe('POST /api/auth/check-registered — 가입 여부 확인(서버 경유)', () => {
  it('이메일·휴대폰을 정규화해 서버 함수로 확인한다', async () => {
    expect(await call({ type: 'email', value: ' User@Example.com ' })).toEqual({ status: 200, body: { ok: true, registered: true } })
    expect(state.rpc[0]).toEqual({ name: 'check_email_registered', args: { p_email: 'user@example.com' } })
    state.registered = false
    expect((await call({ type: 'phone', value: '010-1234-5678' })).body).toEqual({ ok: true, registered: false })
    expect(state.rpc[1]).toEqual({ name: 'check_phone_registered', args: { p_phone: '01012345678' } })
  })
  it('형식이 틀리면 조회하지 않고 400', async () => {
    for (const b of [{ type: 'email', value: 'nope' }, { type: 'phone', value: '0212345678' }, { type: 'name', value: 'a@b.co' }, null, { type: 'email' }]) {
      expect((await call(b)).status).toBe(400)
    }
    expect(state.rpc).toHaveLength(0)
    expect(state.rules).toHaveLength(0)
  })
  it('접속지(분·시간)와 대상별로 센다 · 한도 초과는 429 + 보안 관제 보고, 가입 여부는 알려주지 않는다', async () => {
    await call({ type: 'email', value: 'a@b.co' })
    expect(state.rules.map((r) => r.bucket)).toEqual(['signup_check_ip_min', 'signup_check_ip_hour', 'signup_check_target'])
    expect(state.rules[0].key).toBe('203.0.113.5')
    expect(state.rules[2].key).toBe('email:a@b.co')
    state.rateOk = false
    state.rpc = []
    const r = await call({ type: 'email', value: 'a@b.co' })
    expect(r.status).toBe(429)
    expect(r.body.registered).toBeUndefined()
    expect(state.rpc).toHaveLength(0)
    expect(state.reports[0]).toMatchObject({ category: 'abuse', signature: 'signup_check_rate', severity: 1, score: 10, ip: '203.0.113.5' })
  })
})
