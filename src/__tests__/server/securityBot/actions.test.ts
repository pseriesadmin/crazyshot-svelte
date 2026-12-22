import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

/** 보안봇 조치 실행 — 승인한 것만, 한 번만, 실행 시점에 안전 조건을 다시 확인한다 */
const st = vi.hoisted(() => ({
  claimed: null as { title: string; action: unknown } | null,
  settles: [] as Array<{ ok: boolean; error: string | null }>,
  updates: [] as Array<{ table: string; row: Record<string, unknown> }>,
  blocks: [] as string[], unblocks: [] as string[], audits: [] as Array<Record<string, unknown>>,
  staff: [] as string[], allow: [] as string[], threshold: 100, blockFails: false,
  blocked: [] as Array<{ source: string; expires_at: string | null }>, seenAgoMs: 0, baselines: [] as unknown[],
  modes: [] as Array<Record<string, unknown>>, modeError: null as string | null, ready: true,
}))
vi.mock('$lib/server/guard/learner/store', () => ({ setResponseMode: async (_a: unknown, x: Record<string, unknown>) => { if (st.modeError) throw new Error(st.modeError); st.modes.push(x); return 'block' } }))
vi.mock('$lib/server/guard', () => ({
  blockIp: async (_a: unknown, x: { ip: string }) => { if (st.blockFails) throw new Error('db secret detail'); st.blocks.push(x.ip) },
  unblockIp: async (_a: unknown, ip: string) => { st.unblocks.push(ip); return 1 },
  fetchSettings: async () => ({ allowIps: st.allow, blockThreshold: st.threshold }),
  isPrivateIp: (ip: string) => ip.startsWith('10.'),
}))
vi.mock('$lib/server/cmsAdminAuditLog', () => ({ insertCmsAdminAuditLog: async (_a: unknown, e: { afterValue: Record<string, unknown> }) => { st.audits.push(e.afterValue) } }))
vi.mock('$lib/server/securityBot/run', () => ({ fetchStaffIps: async () => st.staff, learnedBlockReady: async () => st.ready }))

const { approveFinding, dismissFinding } = await import('$lib/server/securityBot/actions')
const admin = {
  rpc: async (name: string, p: { p_ok: boolean; p_error: string | null }) => {
    if (name === 'security_bot_claim') { const c = st.claimed; st.claimed = null; return { data: c && { ...c, severity: 2, last_seen_at: new Date(Date.now() - st.seenAgoMs).toISOString() }, error: null } }
    if (name === 'security_bot_baseline') { st.baselines.push(p); return { data: null, error: null } }
    st.settles.push({ ok: p.p_ok, error: p.p_error }); return { data: null, error: null }
  },
  from: (table: string) => ({ select: () => ({ eq: () => ({ is: async () => ({ data: st.blocked, error: null }) }) }), update: (row: Record<string, unknown>) => { st.updates.push({ table, row }); return { eq: () => Object.assign(Promise.resolve({ error: null }), { select: async () => ({ data: [{ id: 1 }], error: null }) }) } } }),
} as unknown as SupabaseClient
const hooks = { markBlocked: vi.fn(), markUnblocked: vi.fn(), invalidate: vi.fn() }
const approve = (action: unknown) => { st.claimed = { title: '제목', action }; return approveFinding(admin, { id: 1, by: 'u1', myIp: '9.9.9.9' }, hooks) }

beforeEach(() => { Object.assign(st, { claimed: null, settles: [], updates: [], blocks: [], unblocks: [], audits: [], staff: [], allow: [], threshold: 100, blockFails: false, blocked: [], seenAgoMs: 0, baselines: [], modes: [], modeError: null, ready: true }); vi.clearAllMocks() })

describe('보안봇 조치 실행', () => {
  it('차단 승인 → 차단·결과·감사 기록', async () => {
    expect((await approve({ type: 'block_ip', ip: '8.8.8.8', minutes: 1440 })).ok).toBe(true)
    expect(st.blocks).toEqual(['8.8.8.8'])
    expect(st.settles).toEqual([{ ok: true, error: null }])
    expect(st.audits[0]).toMatchObject({ action: 'bot_approve', result: 'executed' })
    expect(hooks.markBlocked).toHaveBeenCalledOnce()
  })
  it('제안 뒤에 직원·예외·내 접속지가 됐거나 내부 주소면 실행하지 않는다', async () => {
    st.staff = ['1.1.1.1']; st.allow = ['2.2.2.2']
    for (const ip of ['1.1.1.1', '2.2.2.2', '9.9.9.9', '10.0.0.1']) expect((await approve({ type: 'block_ip', ip, minutes: 1440 })).ok).toBe(false)
    expect(st.blocks).toEqual([])
    expect(st.settles.every((s) => !s.ok)).toBe(true)
  })
  it('이미 처리된 항목은 아무것도 하지 않는다', async () => {
    expect((await approveFinding(admin, { id: 1, by: 'u1', myIp: '' }, hooks)).ok).toBe(false)
    expect((await dismissFinding(admin, { id: 1, by: 'u1' })).ok).toBe(false)
    expect([st.settles, st.audits, st.updates]).toEqual([[], [], []])
  })
  it('허용 목록 밖 조치는 거절한다', async () => {
    expect((await approve({ type: 'setting_on', key: 'allow_ips' })).ok).toBe(false)
    expect(st.updates).toEqual([])
  })
  it('켜기는 그 항목만 바꾸고, 경보는 푸시를 함께 켜되 문자는 건드리지 않는다', async () => {
    await approve({ type: 'setting_on', key: 'auto_block' })
    await approve({ type: 'setting_on', key: 'alert_enabled' })
    expect(st.updates[0].row).toMatchObject({ auto_block: true })
    expect(st.updates[0].row).not.toHaveProperty('enabled')
    expect(st.updates[1].row).toMatchObject({ alert_enabled: true, alert_push: true })
    expect(st.updates[1].row).not.toHaveProperty('alert_sms')
  })
  it('차단 기준은 낮출 때만 바꾼다', async () => {
    st.threshold = 30
    expect((await approve({ type: 'block_threshold', value: 50 })).ok).toBe(true)
    expect(st.updates).toEqual([])
  })
  it('기준 승인은 더하고, 없어진 예약작업은 뺀다', async () => {
    await approve({ type: 'accept_baseline', key: 'definer_public', values: ['b'] })
    await approve({ type: 'accept_baseline', key: 'cron_jobs', values: ['j1'] })
    expect(st.baselines).toMatchObject([{ p_key: 'definer_public', p_values: ['b'], p_remove: false, p_by: 'u1' }, { p_key: 'cron_jobs', p_values: ['j1'], p_remove: true }])
  })
  it('차단 해제는 지금도 자동 차단이고 직원 접속지일 때만 — 사람이 막은 것은 풀지 않는다', async () => {
    const un = () => approve({ type: 'unblock_ip', ip: '1.1.1.1' })
    const later = new Date(Date.now() + 3600_000).toISOString()
    st.staff = ['1.1.1.1']
    st.blocked = [{ source: 'manual', expires_at: later }]
    expect((await un()).ok).toBe(false)
    st.blocked = [{ source: 'auto', expires_at: null }]
    expect((await un()).ok).toBe(false)
    st.blocked = [{ source: 'auto', expires_at: later }]
    st.staff = []
    expect((await un()).ok).toBe(false)
    expect(st.unblocks).toEqual([])
    st.staff = ['1.1.1.1']
    expect((await un()).ok).toBe(true)
    expect(st.unblocks).toEqual(['1.1.1.1'])
  })
  it('3시간 넘게 확인되지 않은 제안은 실행하지 않는다', async () => {
    st.seenAgoMs = 4 * 3600_000
    expect((await approve({ type: 'block_ip', ip: '8.8.8.8', minutes: 1440 })).ok).toBe(false)
    expect(st.blocks).toEqual([])
  })
  it('실행이 실패하면 다시 열리고 내부 오류 내용은 화면에 내지 않는다', async () => {
    st.blockFails = true
    const r = await approve({ type: 'block_ip', ip: '8.8.8.8', minutes: 1440 })
    expect(r).toEqual({ ok: false, error: '조치를 실행하지 못했습니다.' })
    expect(st.settles[0].ok).toBe(false)
  })
})

describe('보안봇 조치 실행 — 행동 판별 차단 단계 승인', () => {
  it('승인하면 승인자를 실어 차단 단계로 올리고 설정 캐시를 비운다', async () => {
    expect((await approve({ type: 'learned_block_on' })).ok).toBe(true)
    expect(st.modes).toEqual([{ mode: 'block', reason: 'approved', by: 'u1' }])
    expect(hooks.invalidate).toHaveBeenCalledTimes(1)
    expect(st.audits[0]).toMatchObject({ action: 'bot_approve', proposal: { type: 'learned_block_on' }, result: 'executed' })
  })
  it('그 사이 조건이 깨졌으면(DB 가 거절) 올리지 않고 사유를 보여준다', async () => {
    st.modeError = 'NOT_READY'
    const r = await approve({ type: 'learned_block_on' })
    expect(r).toMatchObject({ ok: false })
    expect(r.ok === false && r.error).toContain('올릴 수 없습니다')
    expect(hooks.invalidate).not.toHaveBeenCalled()
    expect(st.settles).toEqual([{ ok: false, error: expect.stringContaining('올릴 수 없습니다') }])
  })
  it('가장 최근 점검에서 조건이 깨졌으면 DB 를 부르지 않고 거절한다', async () => {
    st.ready = false
    const r = await approve({ type: 'learned_block_on' })
    expect(r.ok === false && r.error).toContain('올릴 수 없습니다')
    expect(st.modes).toEqual([])
    expect(hooks.invalidate).not.toHaveBeenCalled()
  })
  it('다른 DB 오류는 내용을 화면에 내보내지 않는다', async () => {
    st.modeError = 'connection secret detail'
    const r = await approve({ type: 'learned_block_on' })
    expect(r).toEqual({ ok: false, error: '조치를 실행하지 못했습니다.' })
  })
})

