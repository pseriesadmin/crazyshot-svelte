import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'

/** 쿠폰 회수(#892) — CMS 요청 권한·전달값, 고객 화면의 회수분 제외 배선 */
const h = vi.hoisted(() => ({
  menuDenied: false, role: 'manager', session: true,
  rpc: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  result: { ok: true } as Record<string, unknown>,
}))
vi.mock('$env/dynamic/private', () => ({ env: { SUPABASE_SERVICE_ROLE_KEY: 'svc' } }))
vi.mock('$lib/env/supabasePublic', () => ({ getSupabaseUrl: () => 'http://localhost' }))
vi.mock('$lib/server/requireMenuAccess', () => ({ requireMenuAccessApi: async () => (h.menuDenied ? new Response('{}', { status: 403 }) : null) }))
vi.mock('$lib/server/cmsProfile', () => ({ fetchCmsProfileByAuthId: async () => ({ cms_role: h.role }) }))
vi.mock('@sveltejs/kit', () => ({ json: (body: unknown, init?: { status?: number }) => new Response(JSON.stringify(body), { status: init?.status ?? 200 }) }))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => { h.rpc.push({ fn, args }); return { data: h.result, error: null } },
    from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { user_id: 'auth-1' }, error: null }) }) }) }),
  }),
}))

import { POST } from '../../routes/cms/customers/points/+server'

const UC = '123e4567-e89b-12d3-a456-426614174000'
const call = async (body: unknown) => {
  const res = await (POST as unknown as (e: unknown) => Promise<Response>)({
    request: { json: async () => body },
    locals: { supabase: {}, safeGetSession: async () => ({ session: h.session ? { user: { id: 'admin-1' } } : null }) },
  })
  return { status: res.status, body: (await res.json()) as { ok?: boolean; error?: string } }
}

beforeEach(() => { h.menuDenied = false; h.role = 'manager'; h.session = true; h.result = { ok: true }; h.rpc.length = 0 })

describe('POST /cms/customers/points — 쿠폰 회수', () => {
  it('고객의 로그인 계정 id·관리자 id 를 담아 서버 함수를 부른다', async () => {
    expect(await call({ userId: 'profile-1', userCouponId: UC })).toMatchObject({ status: 200, body: { ok: true } })
    expect(h.rpc).toEqual([{ fn: 'cms_revoke_user_coupon', args: { p_user_coupon_id: UC, p_user_id: 'auth-1', p_admin_id: 'admin-1' } }])
  })
  it('메뉴 권한 없음·미로그인·매니저 미만은 서버 함수를 부르지 않는다', async () => {
    h.menuDenied = true
    expect((await call({ userId: 'p', userCouponId: UC })).status).toBe(403)
    h.menuDenied = false; h.session = false
    expect((await call({ userId: 'p', userCouponId: UC })).status).toBe(403)
    h.session = true; h.role = 'partner'
    expect((await call({ userId: 'p', userCouponId: UC })).status).toBe(403)
    expect(h.rpc).toHaveLength(0)
  })
  it('값이 빠졌거나 형식이 틀리면 400', async () => {
    for (const bad of [null, {}, { userId: 'p' }, { userId: 'p', userCouponId: 'x' }, { userCouponId: UC }]) {
      expect((await call(bad)).status).toBe(400)
    }
    expect(h.rpc).toHaveLength(0)
  })
  it('거절 사유는 안내 문장으로 돌려준다', async () => {
    h.result = { ok: false, error: 'IN_ORDER' }
    const r = await call({ userId: 'p', userCouponId: UC })
    expect(r.status).toBe(409)
    expect(r.body.error).toContain('주문')
  })
})

describe('회수분 제외 배선', () => {
  it.each([
    'src/routes/cart/+page.server.ts',
    'src/routes/contract/[token]/+page.server.ts',
    'src/lib/server/account/loadUserCoupons.ts',
    'src/routes/api/cms/customers/[id]/coupons/+server.ts',
    'src/lib/components/common/GNB.svelte',
  ])('%s 는 회수된 쿠폰을 조회에서 뺀다', (file) => {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 위 고정 목록의 경로만 읽는다
    expect(readFileSync(file, 'utf-8')).toContain(".is('revoked_at', null)")
  })
  it('권한 게이트가 200 으로 돌려주는 거절을 성공으로 처리하지 않는다', () => {
    expect(readFileSync('src/lib/components/cms/CustomerDetailPanel.svelte', 'utf-8')).toContain('body?.ok !== true')
  })
  it('CMS 이력은 회수분을 남겨 보여준다', () => {
    const panel = readFileSync('src/lib/components/cms/CustomerDetailPanel.svelte', 'utf-8')
    expect(panel).toContain('회수됨')
    expect(readFileSync('src/routes/cms/customers/points/+server.ts', 'utf-8')).toContain('revoked_at')
  })
})
