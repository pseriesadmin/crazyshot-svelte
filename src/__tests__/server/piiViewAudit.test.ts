import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

vi.mock('$lib/server/guard/instance', () => ({ guardAlerter: { notice: async () => ({ sent: false }) } }))
vi.mock('$lib/server/contractArchive/archiveNow', () => ({ runInBackground: () => false }))
vi.mock('$lib/server/cmsAdminAuditLog', () => ({ insertCmsAdminAuditLog: async () => {} }))

const { trackCustomerPiiView } = await import('$lib/server/piiViewAudit')

function setup(distinct: number, opts: { sent?: boolean; rpcError?: boolean; auditTaken?: boolean } = {}) {
  const calls = { rpc: [] as Array<Record<string, unknown>>, notices: [] as Array<Record<string, unknown>>, audits: [] as Array<Record<string, unknown>> }
  const admin = {
    rpc: async (n: string, args: Record<string, unknown>) => {
      if (n === 'security_rate_take') return { data: opts.auditTaken !== true, error: null }
      calls.rpc.push(args)
      return opts.rpcError ? { data: null, error: { message: 'x' } } : { data: distinct, error: null }
    },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { pii_view_alert_threshold: 300 }, error: null }) }) }) }),
  } as unknown as SupabaseClient
  const deps = {
    notice: async (n: Record<string, unknown>) => { calls.notices.push(n); return { sent: opts.sent ?? true } },
    audit: async (_a: unknown, e: Record<string, unknown>) => { calls.audits.push(e) },
  }
  return { admin, calls, deps: deps as never }
}

describe('CMS 고객정보 열람 집계·이상 열람 경보(B3)', () => {
  it('기준 이하면 집계만 한다(경보·감사 없음) — 중복 id 는 한 번만 넘긴다', async () => {
    const { admin, calls, deps } = setup(120)
    expect(await trackCustomerPiiView(admin, 'staff', ['a', 'b', 'a', ''], 'customers.list', deps)).toBe(120)
    expect(calls.rpc[0]).toEqual({ p_staff: 'staff', p_customers: ['a', 'b'] })
    expect(calls.notices).toHaveLength(0)
    expect(calls.audits).toHaveLength(0)
  })
  it('기준 초과면 경보 1건 + 요약 감사 1건 — 본문에 고객·직원 식별 정보가 없다', async () => {
    const { admin, calls, deps } = setup(301)
    await trackCustomerPiiView(admin, 'staff-uuid', ['cust-1'], 'customers.list', deps)
    expect(calls.notices[0]).toMatchObject({ subject: 'staff-uuid', reason: 'pii_access' })
    const text = `${calls.notices[0].pushTitle}${calls.notices[0].pushBody}${calls.notices[0].smsText}`
    expect(text).not.toContain('staff-uuid')
    expect(text).not.toContain('cust-1')
    expect([...String(calls.notices[0].smsText)].reduce((n, ch) => n + ((ch.codePointAt(0) ?? 0) <= 0x7f ? 1 : 2), 0)).toBeLessThanOrEqual(90)
    expect(calls.audits[0]).toMatchObject({ actorId: 'staff-uuid', actionType: 'customer_pii_view', afterValue: { distinct_customers: 301, threshold: 300, source: 'customers.list' } })
  })
  it('경보가 억제·꺼짐이어도 감사 행은 남는다(직원×시간당 1건 — 이미 남겼으면 생략) · 집계 실패·빈 목록은 조용히 넘어간다', async () => {
    const a = setup(500, { sent: false })
    await trackCustomerPiiView(a.admin, 's', ['c'], 'x', a.deps)
    expect(a.calls.notices).toHaveLength(1)
    expect(a.calls.audits).toHaveLength(1)
    const again = setup(520, { auditTaken: true })
    await trackCustomerPiiView(again.admin, 's', ['c'], 'x', again.deps)
    expect(again.calls.audits).toHaveLength(0)
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const b = setup(0, { rpcError: true })
    expect(await trackCustomerPiiView(b.admin, 's', ['c'], 'x', b.deps)).toBeNull()
    expect(await trackCustomerPiiView(b.admin, 's', [], 'x', b.deps)).toBeNull()
    err.mockRestore()
  })
})
