// 기존 회원 인증번호 확인(/api/auth/legacy-claim/verify-otp) — 해시 비교·시도 횟수 원자 증가·접속지 상한 (2026-11-29)
import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const ID = '11111111-2222-3333-4444-555555555555'
const HASH = createHash('sha256').update(`${ID}:123456`).digest('hex')

const state: {
  row: Record<string, unknown> | null
  bumped: Array<{ id: string }> | null
  bumpError: unknown
  bumpFilters: Array<[string, unknown]>
  verified: boolean
  rateOk: boolean
  rateRules: Array<{ bucket: string; key: string; max: number }>
} = { row: null, bumped: [{ id: ID }], bumpError: null, bumpFilters: [], verified: false, rateOk: true, rateRules: [] }

vi.mock('$env/dynamic/private', () => ({ env: { SUPABASE_SERVICE_ROLE_KEY: 'test-key' } }))
vi.mock('$lib/env/supabasePublic', () => ({ getSupabaseUrl: () => 'https://x.test' }))
vi.mock('$lib/server/guard/rateLimit', () => ({
  ipRateKey: (raw: string) => raw || 'unknown',
  takeRates: async (_admin: unknown, rules: Array<{ bucket: string; key: string; max: number }>) => { state.rateRules = rules; return state.rateOk },
}))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => ({
      select: () => {
        const q: Record<string, unknown> = {}
        for (const m of ['eq', 'is', 'gt', 'order', 'limit']) q[m] = () => q
        q.single = async () => ({ data: state.row, error: null })
        return q
      },
      update: (patch: Record<string, unknown>) => {
        const filters: Array<[string, unknown]> = []
        const q = {
          eq: (c: string, v: unknown) => { filters.push([c, v]); return q },
          select: async () => { state.bumpFilters = filters; return { data: state.bumped, error: state.bumpError } },
          then: (resolve: (v: { data: null; error: null }) => void) => { if ('verified_at' in patch) state.verified = true; resolve({ data: null, error: null }) },
        }
        return q
      },
    }),
  }),
}))

const { POST } = await import('../../routes/api/auth/legacy-claim/verify-otp/+server')
type Handler = (event: never) => Promise<Response>
const post = (body: unknown): Promise<Response> =>
  (POST as unknown as Handler)({
    request: new Request('https://x.test/api', { method: 'POST', body: JSON.stringify(body) }),
    getClientAddress: () => '203.0.113.7',
  } as never)

beforeEach(() => {
  state.row = { id: ID, code: null, code_hash: HASH, attempt_count: 0 }
  state.bumped = [{ id: ID }]
  state.bumpError = null
  state.bumpFilters = []
  state.verified = false
  state.rateOk = true
  state.rateRules = []
})

describe('legacy-claim/verify-otp', () => {
  it('해시가 맞는 번호는 통과하고 인증 완료로 표시한다', async () => {
    const res = await post({ phone: '01012345678', code: '123456' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, token: ID })
    expect(state.verified).toBe(true)
  })

  it('틀린 번호·원문 칸에 남은 값은 거절한다(해시가 있으면 해시로만 판정)', async () => {
    expect((await post({ phone: '01012345678', code: '654321' })).status).toBe(400)
    state.row = { id: ID, code: '654321', code_hash: HASH, attempt_count: 0 }
    expect((await post({ phone: '01012345678', code: '654321' })).status).toBe(400)
    expect(state.verified).toBe(false)
  })

  it('횟수는 "읽은 값이 그대로일 때만" 올린다 — 올리지 못하면(동시 요청이 먼저 올림) 맞는 번호도 거절', async () => {
    state.row = { id: ID, code: null, code_hash: HASH, attempt_count: 3 }
    state.bumped = []
    const res = await post({ phone: '01012345678', code: '123456' })
    expect(res.status).toBe(400)
    expect(state.verified).toBe(false)
    expect(state.bumpFilters).toEqual([['id', ID], ['attempt_count', 3]])
    state.bumped = [{ id: ID }]
    state.bumpError = { message: 'db' }
    expect((await post({ phone: '01012345678', code: '123456' })).status).toBe(400)
  })

  it('5회를 채운 인증번호는 맞는 번호도 거절한다', async () => {
    state.row = { id: ID, code: null, code_hash: HASH, attempt_count: 5 }
    expect((await post({ phone: '01012345678', code: '123456' })).status).toBe(400)
    expect(state.verified).toBe(false)
  })

  it('접속지 상한(시간당 30회)을 넘으면 429 — 번호를 비교하지 않는다', async () => {
    state.rateOk = false
    const res = await post({ phone: '01012345678', code: '123456' })
    expect(res.status).toBe(429)
    expect(state.verified).toBe(false)
    expect(state.rateRules).toEqual([{ bucket: 'legacy_claim_verify_ip_hour', key: '203.0.113.7', windowSeconds: 3600, max: 30 }])
  })
})
