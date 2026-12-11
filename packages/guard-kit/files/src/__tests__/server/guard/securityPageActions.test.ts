import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  denied: null as string | null,
  blockCalls: [] as Array<Record<string, unknown>>,
  updates: [] as Array<Record<string, unknown>>,
  testCalls: [] as string[],
  testOutcome: { sent: true } as { sent: boolean; reason?: string },
  settings: { enabled: true, autoBlock: true, blockThreshold: 100, windowMinutes: 10, blockMinutes: 60, allowIps: ['7.7.7.7'] },
}))

vi.mock('$lib/server/guard/instance', () => ({
  getGuardAdmin: () => ({ from: () => ({ update: (row: Record<string, unknown>) => ({ eq: async () => { state.updates.push(row); return { error: null } } }) }) }),
  guard: { markBlocked: vi.fn(), markUnblocked: vi.fn(), invalidateState: vi.fn() },
  guardAlerter: { sendTest: async (id: string) => { state.testCalls.push(id); return state.testOutcome }, invalidateSettings: vi.fn(), getStatus: async () => null },
}))
vi.mock('$lib/server/guard', () => ({
  blockIp: async (_a: unknown, args: Record<string, unknown>) => { state.blockCalls.push(args) },
  unblockIp: async () => 1,
  fetchActiveBlocks: async () => [],
  fetchSettings: async () => state.settings,
  normalizeIp: (v: string) => v.trim(),
  isPrivateIp: (v: string) => v.startsWith('10.') || v === '127.0.0.1',
  parseIpList: (v: string) => v.split(/[\s,]+/).filter(Boolean),
}))
vi.mock('$lib/server/requireTrueSuperadmin', () => ({ requireTrueSuperadmin: async () => state.denied }))
vi.mock('$lib/server/cmsAdminAuditLog', () => ({ insertCmsAdminAuditLog: async () => {} }))

const { actions, load } = await import('../../../routes/cms/set/security/+page.server')

const locals = { safeGetSession: async () => ({ session: { user: { id: 'u1' } } }) }
const ev = (fields: Record<string, string>, myIp = '1.1.1.1') => {
  const fd = new FormData()
  for (const [k, v] of Object.entries(fields)) fd.set(k, v)
  return { request: { formData: async () => fd }, locals, getClientAddress: () => myIp } as never
}
type ActionResult = { status?: number; data?: { error?: string; ok?: boolean } } | { ok: boolean }
const run = (name: 'block' | 'unblock' | 'saveSettings' | 'saveAlertSettings' | 'testAlert', e: unknown) => (actions[name] as (e: unknown) => Promise<ActionResult>)(e)

beforeEach(() => { state.denied = null; state.blockCalls = []; state.updates = []; state.testCalls = []; state.testOutcome = { sent: true } })

describe('보안 관제 대시보드 — 권한·입력 검증', () => {
  it('열람은 manager 이상 — partner 는 리다이렉트, 로그인 전은 로그인으로', async () => {
    await expect(load({ parent: async () => ({ cmsRole: 'partner' }), url: new URL('http://x/') } as never)).rejects.toMatchObject({ status: 303 })
    await expect(load({ parent: async () => ({ cmsRole: null }), url: new URL('http://x/') } as never)).rejects.toMatchObject({ status: 303 })
  })
  it('superadmin 이 아니면 차단·해제·설정 모두 403', async () => {
    state.denied = '이 작업은 마스터(superadmin) 계정만 실행할 수 있습니다.'
    for (const name of ['block', 'unblock', 'saveSettings'] as const) {
      const r = (await run(name, ev({ ip: '5.5.5.5', minutes: '60' }))) as { status: number }
      expect(r.status).toBe(403)
    }
    expect(state.blockCalls).toHaveLength(0)
  })
  it('정상 수동 차단', async () => {
    const r = (await run('block', ev({ ip: '5.5.5.5', minutes: '1440', reason: '테스트' }))) as { ok: boolean }
    expect(r.ok).toBe(true)
    expect(state.blockCalls[0]).toMatchObject({ ip: '5.5.5.5', source: 'manual', minutes: 1440 })
  })
  it('내 IP·사설 IP·예외 IP·빈 기간·허용 밖 기간은 거절', async () => {
    const cases: Array<[Record<string, string>, string]> = [
      [{ ip: '1.1.1.1', minutes: '60' }, '내 IP'],
      [{ ip: '10.0.0.5', minutes: '60' }, '내부'],
      [{ ip: '7.7.7.7', minutes: '60' }, '예외 IP'],
      [{ ip: '5.5.5.5', minutes: '' }, '기간'],
      [{ ip: '5.5.5.5', minutes: '31' }, '기간'],
      [{ ip: '', minutes: '60' }, 'IP'],
    ]
    for (const [f, word] of cases) {
      const r = (await run('block', ev(f))) as { status: number; data: { error: string } }
      expect(r.status).toBe(400)
      expect(r.data.error).toContain(word)
    }
    expect(state.blockCalls).toHaveLength(0)
  })
  it('설정 저장은 숫자 범위를 검증한다', async () => {
    const bad = (await run('saveSettings', ev({ block_threshold: '5', window_minutes: '10', block_minutes: '60' }))) as { status: number }
    expect(bad.status).toBe(400)
    const ok = (await run('saveSettings', ev({ enabled: 'on', block_threshold: '100', window_minutes: '10', block_minutes: '60', allow_ips: '1.2.3.4' }))) as { ok: boolean }
    expect(ok.ok).toBe(true)
  })
  it('설정 저장은 횟수 제한 스위치도 함께 저장한다 — 체크하면 켜짐, 비우면 꺼짐', async () => {
    const base = { enabled: 'on', block_threshold: '100', window_minutes: '10', block_minutes: '60' }
    await run('saveSettings', ev({ ...base, rate_limit_field: '1', rate_limit_enabled: 'on' }))
    await run('saveSettings', ev({ ...base, rate_limit_field: '1' }))
    expect(state.updates.map((u) => u.rate_limit_enabled)).toEqual([true, false])
  })
  it('스위치 칸이 없는 옛 화면에서 저장하면 횟수 제한 스위치를 바꾸지 않는다', async () => {
    const r = (await run('saveSettings', ev({ enabled: 'on', block_threshold: '100', window_minutes: '10', block_minutes: '60' }))) as { ok: boolean }
    expect(r.ok).toBe(true)
    expect('rate_limit_enabled' in state.updates[0]).toBe(false)
    expect(state.updates[0]).toMatchObject({ enabled: true, block_threshold: 100 })
  })
  it('경보 설정 저장은 횟수 제한 스위치를 건드리지 않는다', async () => {
    await run('saveAlertSettings', ev({ alert_enabled: 'on', alert_cooldown_minutes: '60' }))
    expect('rate_limit_enabled' in state.updates[0]).toBe(false)
  })
  it('경보 설정 저장·시험 발송도 superadmin 만', async () => {
    state.denied = '이 작업은 마스터(superadmin) 계정만 실행할 수 있습니다.'
    for (const name of ['saveAlertSettings', 'testAlert'] as const) {
      const r = (await run(name, ev({ alert_cooldown_minutes: '60' }))) as { status: number }
      expect(r.status).toBe(403)
    }
    expect(state.updates).toHaveLength(0)
    expect(state.testCalls).toHaveLength(0)
  })
  it('경보 설정 저장은 재경보 간격 범위(10~1440분)를 검증하고 경보 컬럼만 바꾼다', async () => {
    for (const v of ['5', '2000', 'abc', '']) {
      const bad = (await run('saveAlertSettings', ev({ alert_cooldown_minutes: v }))) as { status: number }
      expect(bad.status).toBe(400)
    }
    const ok = (await run('saveAlertSettings', ev({ alert_enabled: 'on', alert_sms: 'on', alert_cooldown_minutes: '120' }))) as { ok: boolean }
    expect(ok.ok).toBe(true)
    expect(state.updates[0]).toMatchObject({ alert_enabled: true, alert_push: false, alert_sms: true, alert_cooldown_minutes: 120 })
    expect(Object.keys(state.updates[0]).some((k) => ['enabled', 'auto_block', 'allow_ips', 'block_threshold'].includes(k))).toBe(false)
  })
  it('시험 발송은 요청한 본인 id 로만 보낸다 · 실패 사유를 안내한다', async () => {
    const ok = (await run('testAlert', ev({ user_id: 'someone-else' }))) as { ok: boolean }
    expect(ok.ok).toBe(true)
    expect(state.testCalls).toEqual(['u1'])
    state.testOutcome = { sent: false, reason: 'not_recipient' }
    const bad = (await run('testAlert', ev({}))) as { status: number; data: { error: string } }
    expect(bad.status).toBe(400)
    expect(bad.data.error.length).toBeGreaterThan(0)
  })
  it('집계 기간은 24시간·7일·14일만 — 보관 기간(14일)보다 긴 값은 24시간으로 돌린다', async () => {
    const hoursOf = async (q: string) => ((await load({ parent: async () => ({ cmsRole: 'manager' }), url: new URL(`http://x/?hours=${q}`) } as never)) as { hours: number }).hours
    expect(await hoursOf('336')).toBe(336)
    expect(await hoursOf('168')).toBe(168)
    expect(await hoursOf('720')).toBe(24)
  })
})
