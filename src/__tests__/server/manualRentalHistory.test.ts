import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'

/** 상품대여이력 직접 입력(Migration #890) — 서버 액션 검증·배선·마이그레이션 권한 */
const h = vi.hoisted(() => ({ rpcCalls: [] as Array<{ fn: string; args: Record<string, unknown> }>, rpcResult: { ok: true, points: 1500 } as Record<string, unknown> }))
vi.mock('$env/dynamic/private', () => ({ env: { SUPABASE_SERVICE_ROLE_KEY: 'svc' } }))
vi.mock('$lib/env/supabasePublic', () => ({ getSupabaseUrl: () => 'http://localhost' }))
vi.mock('$lib/server/requireMenuAccess', () => ({ requireMenuAccessAction: async () => null }))
vi.mock('$lib/server/getCmsRoleForAction', () => ({ getCmsRoleForAction: async () => 'manager' }))
vi.mock('$lib/server/piiViewAudit', () => ({ trackCustomerPiiViewInBackground: () => undefined }))
vi.mock('@sveltejs/kit', () => ({ fail: (status: number, data: unknown) => ({ status, data }), redirect: (s: number, t: string) => ({ status: s, to: t }) }))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ rpc: async (fn: string, args: Record<string, unknown>) => { h.rpcCalls.push({ fn, args }); return { data: h.rpcResult, error: null } } }),
}))

import { actions } from '../../routes/cms/customers/+page.server'

const UID = '123e4567-e89b-12d3-a456-426614174000'
const run = async (name: 'addManualRental' | 'deleteManualRental', fields: Record<string, string>) => {
  const fd = new FormData()
  for (const [k, v] of Object.entries(fields)) fd.set(k, v)
  const act = (actions as unknown as Record<string, (e: unknown) => Promise<{ status?: number; ok?: boolean; data?: { error?: string } }>>)[name]
  return act({ request: { formData: async () => fd }, locals: { safeGetSession: async () => ({ session: { user: { id: 'admin-1' } } }) } })
}
const ok = { user_id: UID, product_name: '소니 A7M4', start_date: '2026-01-01', end_date: '2026-01-03', rental_fee: '50,000', memo: '메모' }

beforeEach(() => { h.rpcCalls.length = 0; h.rpcResult = { ok: true, points: 1500 } })

describe('addManualRental', () => {
  it('값을 정리해 서버 함수로 넘기고 관리자 id 를 남긴다', async () => {
    const r = await run('addManualRental', { ...ok, is_late: 'on' })
    expect(r).toMatchObject({ ok: true, points: 1500 })
    expect(h.rpcCalls[0]).toMatchObject({ fn: 'cms_add_manual_rental_history', args: { p_user_id: UID, p_product_name: '소니 A7M4', p_rental_fee: 50000, p_is_late: true, p_is_damaged: false, p_admin_id: 'admin-1' } })
  })
  it('빈 상품명·반납일이 시작일보다 이른 경우·잘못된 id 는 서버 함수를 부르기 전에 거절', async () => {
    for (const bad of [{ product_name: ' ' }, { end_date: '2025-12-31' }, { start_date: '' }, { user_id: 'x' }, { rental_fee: '999,999,999' }]) {
      const r = await run('addManualRental', { ...ok, ...bad })
      expect(r.status).toBe(400)
    }
    expect(h.rpcCalls).toHaveLength(0)
  })
})

describe('deleteManualRental', () => {
  it('정수 id 만 받는다', async () => {
    expect((await run('deleteManualRental', { id: 'abc' })).status).toBe(400)
    expect(await run('deleteManualRental', { id: '7' })).toMatchObject({ ok: true })
    expect(h.rpcCalls[0]).toMatchObject({ fn: 'cms_delete_manual_rental_history', args: { p_id: 7, p_admin_id: 'admin-1' } })
  })
})

describe('마이그레이션 #890·화면 배선', () => {
  const sql = readFileSync('supabase/migrations/20261207120000_890_manual_rental_history.sql', 'utf-8')
  const panel = readFileSync('src/lib/components/cms/CustomerDetailPanel.svelte', 'utf-8')
  const rentals = readFileSync('src/routes/cms/customers/rentals/+server.ts', 'utf-8')
  it('표·함수는 서버 전용이고 고객 목록·활동 횟수에 합산한다', () => {
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY')
    expect(sql).toContain('TO service_role')
    expect(sql).not.toMatch(/GRANT[^;]*TO (anon|authenticated)/)
    expect(sql).toContain('manual_rental_history m WHERE m.user_id = up.id AND m.is_late')
    expect(sql).toContain("'manual_rental_history'")
  })
  it('실제 예약·재고 표는 건드리지 않는다', () => {
    expect(sql).not.toMatch(/(INSERT INTO|UPDATE|DELETE FROM)\s+(public\.)?(rental_reservations|products|late_fees)/)
  })
  it('이력 조회가 직접 입력 건을 섞어 주고 화면에 입력 폼·직접입력 표시가 있다', () => {
    expect(rentals).toContain("from('manual_rental_history')")
    expect(panel).toContain('/cms/customers?/addManualRental')
    expect(panel).toContain('직접입력')
  })
})

describe('#891 보정(부호·잠금·시퀀스 권한)', () => {
  const sql = readFileSync('supabase/migrations/20261207140000_891_manual_rental_history_fixes.sql', 'utf-8')
  it('삭제 회수 내역은 음수로 저장한다', () => {
    expect(sql).toContain("'admin_deduct', -v_back")
    expect(sql).not.toMatch(/'admin_deduct',\s*v_back/)
  })
  it('활동 횟수 재계산은 회원 행 잠금(#859)과 직접 입력 합산을 모두 가진다', () => {
    expect(sql).toContain('FOR UPDATE')
    expect(sql).toContain('manual_rental_history m WHERE m.user_id = p_user_id AND m.is_damaged')
  })
  it('시퀀스 권한은 service_role 만', () => {
    expect(sql).toContain('REVOKE ALL ON SEQUENCE public.manual_rental_history_id_seq FROM PUBLIC, anon, authenticated')
    const code = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n')
    expect(code).not.toMatch(/GRANT[^;]*SEQUENCE[^;]*TO[^;]*(anon|authenticated)/)
  })
})

