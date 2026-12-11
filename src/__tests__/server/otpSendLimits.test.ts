import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 인증번호 발송 상한(보안 관제 2차 B2) — 프로필·가입 인증(profile/send-otp)과 레거시 회원 인증(legacy-claim/send-otp).
 * 완료기준: 한도 초과는 429·문자 미발송 / 상한은 "실제 발송 직전"에만 센다(이미 발송됨으로 거절된 재요청·불일치 조회가 번호 한도를 깎지 않는다).
 */
vi.mock('@sveltejs/kit', () => ({ json: (data: unknown, init?: { status?: number }) => ({ status: init?.status ?? 200, data }) }))
vi.mock('$app/environment', () => ({ dev: false }))
vi.mock('$env/static/private', () => ({ SUPABASE_SERVICE_ROLE_KEY: 'k' }))
vi.mock('$env/static/public', () => ({ PUBLIC_SUPABASE_URL: 'https://x.supabase.co' }))
vi.mock('$env/dynamic/private', () => ({ env: { SUPABASE_SERVICE_ROLE_KEY: 'k' } }))
vi.mock('$lib/env/supabasePublic', () => ({ getSupabaseUrl: () => 'https://x.supabase.co' }))
vi.mock('$lib/server/otpCode', () => ({ generateOtpCode: () => '123456' }))

const sendSms = vi.fn(async (..._a: unknown[]) => {})
vi.mock('$lib/server/sms', () => ({ sendSms: (...a: unknown[]) => sendSms(...a) }))

const state = vi.hoisted(() => ({
  deny: [] as string[],
  calls: [] as string[][],
  activeOtp: null as { created_at: string } | null,
  gtArgs: [] as Array<[string, string]>,
  legacy: 'found' as 'found' | 'not_found',
}))
vi.mock('$lib/server/guard/rateLimit', () => ({
  ipRateKey: (v: string) => v || 'unknown',
  takeRates: async (_a: unknown, rules: Array<{ bucket: string }>) => {
    const names = rules.map((r) => r.bucket)
    state.calls.push(names)
    return !names.some((n) => state.deny.includes(n))
  },
}))
vi.mock('$lib/server/legacyClaim', () => ({
  lookupLegacyForClaim: async () => (state.legacy === 'found' ? { status: 'found', member: { staging_id: 's1' } } : { status: 'not_found' }),
}))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      const q: Record<string, unknown> = {}
      for (const m of ['select', 'eq', 'is', 'order', 'limit', 'update']) q[m] = () => q
      q.gt = (c: string, v: string) => { state.gtArgs.push([c, v]); return q }
      q.maybeSingle = async () => ({ data: state.activeOtp, error: null })
      q.insert = async () => ({ error: null })
      q.then = (resolve: (v: unknown) => void) => resolve({ data: null, error: null })
      return q
    },
  }),
}))

const profile = (await import('../../routes/api/profile/send-otp/+server')).POST as unknown as (e: unknown) => Promise<{ status: number; data: { ok: boolean; found?: boolean } }>
const legacy = (await import('../../routes/api/auth/legacy-claim/send-otp/+server')).POST as unknown as (e: unknown) => Promise<{ status: number; data: { ok: boolean; found?: boolean } }>
const ev = (body: unknown, loggedIn = true) => ({
  request: new Request('http://x/api', { method: 'POST', body: JSON.stringify(body) }),
  locals: { safeGetSession: async () => ({ session: loggedIn ? { user: { id: 'u1' } } : null }) },
  getClientAddress: () => '203.0.113.9',
})

beforeEach(() => { vi.clearAllMocks(); state.deny = []; state.calls = []; state.activeOtp = null; state.gtArgs = []; state.legacy = 'found' })

describe('profile/send-otp — 발송 상한', () => {
  it('정상 발송: 사용자·번호·접속지 한도를 모두 센 뒤 문자 1통', async () => {
    const r = await profile(ev({ phone: '010-1234-5678', context: 'signup' }))
    expect(r.status).toBe(200)
    expect(sendSms).toHaveBeenCalledTimes(1)
    expect(state.calls[0]).toEqual(['profile_otp_user_hour', 'profile_otp_user_day', 'profile_otp_phone_hour', 'profile_otp_phone_day', 'profile_otp_ip_hour', 'profile_otp_ip_day'])
  })
  it.each(['profile_otp_user_hour', 'profile_otp_phone_day', 'profile_otp_ip_hour'])('%s 초과 → 429, 문자를 보내지 않는다', async (bucket) => {
    state.deny = [bucket]
    const r = await profile(ev({ phone: '01012345678', context: 'signup' }))
    expect(r.status).toBe(429)
    expect(sendSms).not.toHaveBeenCalled()
  })
  it('최근 3분 안에 보낸 인증번호가 있어 거절되는 재요청은 상한을 깎지 않는다 — 남은 시간은 보낸 시각 기준', async () => {
    state.activeOtp = { created_at: new Date(Date.now() - 120_000).toISOString() }
    const r = await profile(ev({ phone: '01012345678', context: 'signup' }))
    expect(r.status).toBe(429)
    expect((r.data as { error?: string }).error).toMatch(/(59|60)초 후/)
    expect(state.calls).toHaveLength(0)
    expect(sendSms).not.toHaveBeenCalled()
  })
  it('재발송 간격은 만료 여부가 아니라 보낸 시각으로 판정한다 — 5번 틀려 즉시 만료된 인증번호(Migration #861)도 3분 간격을 지킨다', async () => {
    await profile(ev({ phone: '01012345678', context: 'signup' }))
    const [col, since] = state.gtArgs[0]
    expect(col).toBe('created_at')
    const ago = Date.now() - new Date(since).getTime()
    expect(ago).toBeGreaterThan(179_000)
    expect(ago).toBeLessThan(181_000)
    expect(state.gtArgs.some(([c]) => c === 'expires_at')).toBe(false)
  })
  it('로그인(익명 세션 포함) 없이는 401', async () => {
    expect((await profile(ev({ phone: '01012345678' }, false))).status).toBe(401)
    expect(state.calls).toHaveLength(0)
  })
})

describe('legacy-claim/send-otp — 발송 상한', () => {
  it('일치하면 접속지 한도 → 번호 한도 순으로 세고 문자 1통(found 안내 유지)', async () => {
    const r = await legacy(ev({ name: '홍길동', phone: '01012345678' }))
    expect(r.data).toMatchObject({ ok: true, found: true })
    expect(state.calls).toEqual([['legacy_claim_ip_hour'], ['legacy_claim_phone_min', 'legacy_claim_phone_hour']])
    expect(sendSms).toHaveBeenCalledTimes(1)
  })
  it('접속지 한도 초과는 조회·발송 전에 429', async () => {
    state.deny = ['legacy_claim_ip_hour']
    const r = await legacy(ev({ name: '홍길동', phone: '01012345678' }))
    expect(r.status).toBe(429)
    expect(state.calls).toHaveLength(1)
    expect(sendSms).not.toHaveBeenCalled()
  })
  it('번호 한도 초과는 문자를 보내지 않는다 · 불일치 조회는 번호 한도를 세지 않는다(남의 번호로 잠그기 방지)', async () => {
    state.deny = ['legacy_claim_phone_hour']
    expect((await legacy(ev({ name: '홍길동', phone: '01012345678' }))).status).toBe(429)
    expect(sendSms).not.toHaveBeenCalled()
    state.deny = []; state.calls = []; state.legacy = 'not_found'
    const r = await legacy(ev({ name: '오타', phone: '01012345678' }))
    expect(r.data).toMatchObject({ ok: true, found: false })
    expect(state.calls).toEqual([['legacy_claim_ip_hour']])
  })
})
