import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * 포인트를 지급하는 서버 분기의 동작 (Migration #889·#890, 2026-12-07 sp3 M1 보강)
 *  ① 가져오기 확정 — 인증 완료 회원에게 지급 / 미인증 대기 행의 적립금 갱신 / 권한 거부
 *  ② 인증 완료 — 새 계정에 지급, 지급 실패해도 인증은 성공
 *  ③ 대여이력 직접 입력 — 권한 거부·글자 수 제한
 */
const h = vi.hoisted(() => ({
  menuDenied: false,
  role: 'manager',
  session: true,
  profile: null as null | { user_id: string; legacy_claimed_at: string | null },
  staging: null as null | { id: string },
  grantData: { ok: true, granted: true } as unknown,
  grantError: null as null | { message: string },
  updateError: null as null | { message: string },
  member: null as null | Record<string, unknown>,
  rpcCalls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  writes: [] as Array<{ table: string; op: string; payload: Record<string, unknown> }>,
}))

vi.mock('$env/dynamic/private', () => ({ env: { SUPABASE_SERVICE_ROLE_KEY: 'svc-key' } }))
vi.mock('$lib/env/supabasePublic', () => ({ getSupabaseUrl: () => 'http://localhost', getSupabaseAnonKey: () => 'anon-key' }))
vi.mock('$lib/server/requireMenuAccess', () => ({ requireMenuAccessAction: async () => (h.menuDenied ? { status: 403, data: {} } : null) }))
vi.mock('$lib/server/getCmsRoleForAction', () => ({ getCmsRoleForAction: async () => h.role }))
vi.mock('$lib/server/piiViewAudit', () => ({ trackCustomerPiiViewInBackground: () => undefined }))
vi.mock('$lib/server/signupRestriction', () => ({ signupRestrictedMessage: async () => null }))
vi.mock('@sveltejs/kit', () => ({
  fail: (status: number, data: unknown) => ({ status, data }),
  redirect: (status: number, to: string) => ({ status, to }),
  json: (body: unknown, init?: { status?: number }) => new Response(JSON.stringify(body), { status: init?.status ?? 200 }),
}))
vi.mock('@supabase/ssr', () => ({
  createServerClient: () => ({ auth: { signInWithPassword: async () => ({ data: { session: {} }, error: null }) } }),
}))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      h.rpcCalls.push({ fn, args })
      if (fn === 'find_legacy_member') return { data: h.member, error: null }
      return { data: h.grantData, error: h.grantError }
    },
    from(table: string) {
      const st = { op: 'select' }
      const chain: Record<string, unknown> = {}
      const result = () => {
        if (st.op === 'update') return { data: null, error: table === 'legacy_member_staging' ? h.updateError : null }
        if (st.op !== 'select') return { data: null, error: null }
        if (table === 'user_profiles') return { data: h.profile, error: null }
        if (table === 'legacy_member_staging') return { data: h.staging, error: null }
        if (table === 'legacy_claim_otps') return { data: { id: 'tok', phone: '01012345678', verified_at: new Date(Date.now() - 60_000).toISOString() }, error: null }
        return { data: null, error: null }
      }
      const write = (op: string) => (payload: Record<string, unknown>) => { st.op = op; h.writes.push({ table, op, payload }); return chain }
      chain.insert = write('insert')
      chain.update = write('update')
      chain.delete = () => { st.op = 'delete'; return chain }
      chain.select = () => chain
      chain.eq = () => chain
      chain.not = () => chain
      chain.is = () => chain
      chain.single = async () => result()
      chain.maybeSingle = async () => result()
      chain.then = (ok: (v: unknown) => unknown, ng?: (e: unknown) => unknown) => Promise.resolve(result()).then(ok, ng)
      return chain
    },
    auth: { admin: { createUser: async () => ({ data: { user: { id: 'new-user' } }, error: null }), deleteUser: async () => ({ error: null }) } },
  }),
}))

import { actions as importActions } from '../../routes/cms/customers/legacy-import/+page.server'
import { actions as customerActions } from '../../routes/cms/customers/+page.server'
import { POST as completeClaim } from '../../routes/api/auth/legacy-claim/complete/+server'

type ActionResult = {
  status?: number
  ok?: boolean
  results?: Array<{ status: string; reason?: string }>
}
type Action = (e: unknown) => Promise<ActionResult>

const locals = { safeGetSession: async () => ({ session: h.session ? { user: { id: 'admin-1' } } : null }) }
const submit = (action: unknown, fields: Record<string, string>) => {
  const fd = new FormData()
  for (const [k, v] of Object.entries(fields)) fd.set(k, v)
  return (action as Action)({ request: { formData: async () => fd }, locals })
}

const group = (totalPoints: unknown) => ({
  phone: '01012345678',
  rows: [{ name: '홍길동', email: 'a@example.com', phone: '01012345678', signupAt: null, purchaseCount: 0, purchaseAmount: 0, memo: null, birthDate: null, source: 'kakao', isStaff: false, rawLine: '' }],
  representEmail: 'a@example.com',
  totalPurchaseCount: 0,
  totalPurchaseAmount: 0,
  totalPoints,
  memo: null,
  staff: false,
  excluded: false,
})
const confirmImport = (totalPoints: unknown) =>
  submit((importActions as unknown as Record<string, unknown>).confirm, { groups_json: JSON.stringify([group(totalPoints)]) })

const grants = () => h.rpcCalls.filter((c) => c.fn === 'grant_legacy_points')
const CLAIMED = { user_id: 'user-1', legacy_claimed_at: '2026-10-01T00:00:00Z' }

beforeEach(() => {
  h.menuDenied = false
  h.role = 'manager'
  h.session = true
  h.profile = null
  h.staging = null
  h.grantData = { ok: true, granted: true }
  h.grantError = null
  h.updateError = null
  h.member = null
  h.rpcCalls.length = 0
  h.writes.length = 0
})

describe('가져오기 확정 — 이미 인증을 마친 회원', () => {
  it('그 회원에게 보유 적립금을 지급하고 새 대기 행은 만들지 않는다', async () => {
    h.profile = CLAIMED
    const res = await confirmImport(1354)
    expect(grants()).toEqual([{ fn: 'grant_legacy_points', args: { p_user_id: 'user-1', p_amount: 1354 } }])
    expect(res.results?.[0]).toMatchObject({ status: 'skipped', reason: expect.stringContaining('1,354P 이전') })
    expect(h.writes).toHaveLength(0)
  })

  it('이미 지급한 회원이면 "이미 이전됨"으로 안내한다', async () => {
    h.profile = CLAIMED
    h.grantData = { ok: true, granted: false }
    const res = await confirmImport(1354)
    expect(res.results?.[0].reason).toContain('이미 이전됨')
  })

  it('지급 호출이 실패하면 오류 건으로 보고한다', async () => {
    h.profile = CLAIMED
    h.grantError = { message: 'boom' }
    const res = await confirmImport(1354)
    expect(res.results?.[0]).toMatchObject({ status: 'error', reason: expect.stringContaining('적립금 이전 실패') })
  })

  it('인증 이력이 없는 일반 계정에는 지급하지 않는다', async () => {
    h.profile = { user_id: 'user-2', legacy_claimed_at: null }
    await confirmImport(1354)
    expect(grants()).toHaveLength(0)
  })

  it('적립금이 0·음수·숫자 아님이면 지급하지 않는다', async () => {
    h.profile = CLAIMED
    for (const bad of [0, -100, 'abc', null]) await confirmImport(bad)
    expect(grants()).toHaveLength(0)
  })

  it('상한 1억을 넘는 값은 1억으로, 소수는 내림해 지급한다', async () => {
    h.profile = CLAIMED
    await confirmImport(999_999_999_999)
    await confirmImport(10.9)
    expect(grants().map((c) => c.args.p_amount)).toEqual([100_000_000, 10])
  })
})

describe('가져오기 확정 — 아직 인증하지 않은 대기 행', () => {
  it('대기 행의 적립금만 갱신하고 지급·신규 등록은 하지 않는다', async () => {
    h.staging = { id: 'st-9' }
    const res = await confirmImport(576)
    expect(h.writes).toEqual([{ table: 'legacy_member_staging', op: 'update', payload: { legacy_points: 576 } }])
    expect(grants()).toHaveLength(0)
    expect(res.results?.[0].reason).toContain('576P 반영')
  })

  it('적립금이 0이면 대기 행을 건드리지 않는다', async () => {
    h.staging = { id: 'st-9' }
    await confirmImport(0)
    expect(h.writes).toHaveLength(0)
  })

  it('갱신이 실패하면 오류 건으로 보고한다', async () => {
    h.staging = { id: 'st-9' }
    h.updateError = { message: 'denied' }
    const res = await confirmImport(576)
    expect(res.results?.[0]).toMatchObject({ status: 'error', reason: expect.stringContaining('적립금 저장 실패') })
  })
})

const DENIALS: Array<[string, () => void]> = [
  ['메뉴 권한 없음', () => { h.menuDenied = true }],
  ['로그인 없음', () => { h.session = false }],
  ['파트너 등급', () => { h.role = 'partner' }],
  ['관리자 등급 없음', () => { h.role = '' }],
]

describe('권한 거부 — 지급·저장이 일어나지 않는다', () => {
  const manual = { user_id: '123e4567-e89b-12d3-a456-426614174000', product_name: '소니 A7M4', start_date: '2026-01-01', end_date: '2026-01-03', rental_fee: '50,000' }

  it.each(DENIALS)('가져오기 확정: %s', async (_name, deny) => {
    h.profile = CLAIMED
    deny()
    const res = await confirmImport(1354)
    expect(res.status).toBeGreaterThanOrEqual(401)
    expect(h.rpcCalls).toHaveLength(0)
    expect(h.writes).toHaveLength(0)
  })

  it.each(DENIALS)('대여이력 추가·삭제: %s', async (_name, deny) => {
    deny()
    const add = await submit((customerActions as unknown as Record<string, unknown>).addManualRental, manual)
    const del = await submit((customerActions as unknown as Record<string, unknown>).deleteManualRental, { id: '1' })
    expect(add.status).toBe(403)
    expect(del.status).toBe(403)
    expect(h.rpcCalls).toHaveLength(0)
  })

  it('상품명 101자·메모 501자는 서버 함수를 부르기 전에 거절하고, 100자·500자는 통과한다', async () => {
    const add = (customerActions as unknown as Record<string, unknown>).addManualRental
    expect((await submit(add, { ...manual, product_name: 'ㄱ'.repeat(101) })).status).toBe(400)
    expect((await submit(add, { ...manual, memo: 'ㄱ'.repeat(501) })).status).toBe(400)
    expect(h.rpcCalls).toHaveLength(0)
    h.grantData = { ok: true, points: 0 }
    expect(await submit(add, { ...manual, product_name: 'ㄱ'.repeat(100), memo: 'ㄱ'.repeat(500) })).toMatchObject({ ok: true })
    expect(h.rpcCalls).toHaveLength(1)
  })
})

describe('인증 완료 — 새 계정에 보유 적립금 지급', () => {
  const member = {
    staging_id: 'st-1', email: 'a@example.com', name: '홍길동', phone: '01012345678',
    legacy_source: 'kakao', legacy_signup_at: null, legacy_purchase_count: 0, legacy_imported_at: '2026-10-01T00:00:00Z',
  }
  const claim = () =>
    completeClaim({
      request: new Request('http://x/api', { method: 'POST', body: JSON.stringify({ token: 'tok', name: '홍길동', phone: '01012345678' }) }),
      cookies: { getAll: () => [], set: () => undefined },
    } as never)

  it('새로 만든 계정 id 로 대기 행의 적립금을 지급한다', async () => {
    h.member = { ...member, legacy_points: 576 }
    expect((await (await claim()).json()).ok).toBe(true)
    expect(grants()).toEqual([{ fn: 'grant_legacy_points', args: { p_user_id: 'new-user', p_amount: 576 } }])
  })

  it('적립금이 없거나 0·음수면 지급을 호출하지 않는다', async () => {
    for (const legacy_points of [undefined, 0, -5, '100']) {
      h.member = { ...member, legacy_points }
      await claim()
    }
    expect(grants()).toHaveLength(0)
  })

  it('지급이 실패해도 인증은 성공하고 실패를 기록한다', async () => {
    h.member = { ...member, legacy_points: 576 }
    h.grantError = { message: 'boom' }
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect((await (await claim()).json()).ok).toBe(true)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('적립금 이전 실패'), 'new-user', 'boom')
    log.mockRestore()
  })
})
