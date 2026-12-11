import { describe, it, expect, vi, beforeEach } from 'vitest'

/** 아이디 찾기 사전 확인(문자 발송 없음) — 일치 여부만 알리고, 접속지당 분당 10회·시간당 60회로 제한한다(DB 원자 제한, Migration #809) */
vi.mock('@sveltejs/kit', () => ({ json: (data: unknown, init?: { status?: number }) => ({ status: init?.status ?? 200, data }) }))
vi.mock('$env/static/private', () => ({ SUPABASE_SERVICE_ROLE_KEY: 'k' }))
vi.mock('$env/static/public', () => ({ PUBLIC_SUPABASE_URL: 'https://example.supabase.co' }))

const state: { rows: unknown[] } = { rows: [] }
const rate = vi.hoisted(() => ({ ok: true, rules: [] as Array<{ bucket: string; key: string; max: number }>, reports: [] as Array<Record<string, unknown>> }))
vi.mock('$lib/server/guard/rateLimit', () => ({
  ipRateKey: (v: string) => v || 'unknown',
  takeRates: async (_a: unknown, rules: Array<{ bucket: string; key: string; max: number }>) => { rate.rules.push(...rules); return rate.ok },
}))
vi.mock('$lib/server/guard/instance', () => ({ guard: { report: async (e: Record<string, unknown>) => { rate.reports.push(e) } } }))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      const p: unknown = new Proxy({}, {
        get: (_t, prop) => (prop === 'then' ? (res: (v: unknown) => unknown) => Promise.resolve({ data: state.rows, error: null }).then(res) : () => p),
      })
      return p
    },
  }),
}))

const { POST } = await import('../../routes/api/auth/find-email/check/+server')
type H = (e: never) => Promise<{ status: number; data: { ok: boolean; matched?: boolean } }>
let n = 0
const post = (body: unknown, ip = `ip-${n}`) =>
  (POST as unknown as H)({ request: new Request('https://x.test', { method: 'POST', body: JSON.stringify(body) }), getClientAddress: () => ip } as never)
const row = (o = {}) => ({ user_id: 'u', full_name: '홍길동', cms_role: null, withdrawal_status: 'none', email: 'a@b.com', ...o })
const body = { name: '홍길동', phone: '010-1234-5678' }

beforeEach(() => { n++; state.rows = [row()]; rate.ok = true; rate.rules = []; rate.reports = [] })

describe('POST /api/auth/find-email/check', () => {
  it('일치하면 matched true, 불일치·관리자는 false', async () => {
    expect((await post(body)).data).toEqual({ ok: true, matched: true })
    state.rows = [row({ full_name: '김철수' })]
    expect((await post(body)).data.matched).toBe(false)
    state.rows = [row({ cms_role: 'manager' })]
    expect((await post(body)).data.matched).toBe(false)
  })
  it('형식 오류는 400', async () => {
    expect((await post({ name: '홍', phone: '010-1234-5678' })).status).toBe(400)
  })
  it('접속지 기준 분당 10회·시간당 60회를 조회 전에 센다 — 넘으면 429(일치 여부 미공개) + 보안 관제 기록', async () => {
    expect((await post(body, 'same')).status).toBe(200)
    expect(rate.rules.map((r) => [r.bucket, r.key, r.max])).toEqual([['find_email_check_ip_min', 'same', 10], ['find_email_check_ip_hour', 'same', 60]])
    rate.ok = false
    const r = await post(body, 'same')
    expect(r.status).toBe(429)
    expect(r.data.matched).toBeUndefined()
    expect(rate.reports[0]).toMatchObject({ signature: 'find_email_check_rate', severity: 1 })
  })
})
