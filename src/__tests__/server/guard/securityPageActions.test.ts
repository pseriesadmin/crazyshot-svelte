import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  denied: null as string | null,
  blockCalls: [] as Array<Record<string, unknown>>,
  controlCalls: [] as unknown[][],
  rollback: { day: '2026-12-21' } as { day: string } | { error: string },
  controlsFail: false,
  updates: [] as Array<Record<string, unknown>>,
  tableUpdates: [] as Array<{ table: string; row: Record<string, unknown> }>,
  audits: [] as Array<{ beforeValue?: Record<string, unknown> | null; afterValue?: Record<string, unknown> }>,
  learningRow: null as { respond_enabled: boolean } | null,
  learningUpdateError: null as { message: string } | null,
  blockUpdates: [] as Array<{ row: Record<string, unknown>; filters: string[] }>,
  blockUpdated: [{ ip_address: '5.5.5.5' }] as unknown[],
  testCalls: [] as string[],
  chipCalls: [] as unknown[][],
  chipError: null as string | null,
  chipSwitches: { enabled: true, auto: true } as { enabled: boolean; auto: boolean } | 'error',
  botCalls: [] as string[],
  filters: [] as string[],
  columns: {} as Record<string, string>,
  role: 'manager' as string | null,
  rpcCalls: [] as unknown[],
  blockRows: [] as unknown[],
  blockCount: 0 as number,
  blockCountError: null as { message: string } | null,
  rpcAutoBlocks: undefined as number | undefined,
  gteCalls: [] as string[],
  warnCount: 0 as number,
  blockedWarn: 0 as number,
  blockedHigh: 0 as number,
  eqCalls: [] as string[],
  active: [] as unknown[],
  testOutcome: { sent: true } as { sent: boolean; reason?: string },
  settings: { enabled: true, autoBlock: true, blockThreshold: 100, windowMinutes: 10, blockMinutes: 60, allowIps: ['7.7.7.7'] },
}))

vi.mock('$lib/server/guard/instance', () => ({
  getGuardAdmin: () => ({ rpc: async (fn: string, args: Record<string, unknown>) => { state.rpcCalls.push([fn, args]); return { data: { total: 0, ...(state.rpcAutoBlocks === undefined ? {} : { auto_blocks: state.rpcAutoBlocks }) }, error: null } }, from: (table: string) => ({ select: (cols = '', opts?: { head?: boolean }) => {
    if (!opts?.head) state.columns[table] = cols
    let usedIn = false
    let sev: 'warn' | 'high' | null = null
    const q: Record<string, unknown> = { then: (f: (v: unknown) => unknown) => Promise.resolve(opts?.head && table === 'security_blocked_ips' ? { data: null, count: state.blockCount, error: state.blockCountError } : opts?.head && table === 'security_events' ? { data: null, count: usedIn ? (sev === 'high' ? state.blockedHigh : state.blockedWarn) : state.warnCount, error: null } : { data: table === 'security_blocked_ips' ? state.blockRows : table === 'security_learning_settings' ? state.learningRow : [], count: 0, error: null }).then(f) }
    q.in = () => { usedIn = true; return q }
    for (const k of ['is', 'order', 'limit', 'range', 'single', 'maybeSingle']) q[k] = () => q
    q.eq = (col: string, val: unknown) => { if (opts?.head && table === 'security_events') { if (usedIn) sev = 'warn'; else state.eqCalls.push(`${col}:${String(val)}`) } return q }
    q.gte = (col: string, val: string) => { if (opts?.head && table === 'security_blocked_ips') state.gteCalls.push(`${col}:${val}`); if (opts?.head && table === 'security_events' && col === 'severity') sev = 'high'; return q }
    for (const k of ['neq', 'not']) q[k] = (...args: string[]) => { state.filters.push(`${table} ${k}:${args.join(',')}`); return q }
    return q
  }, update: (row: Record<string, unknown>) => {
    if (table !== 'security_blocked_ips') return { eq: async () => { state.tableUpdates.push({ table, row }); if (table === 'security_learning_settings') return { error: state.learningUpdateError }; state.updates.push(row); return { error: null } } }
    const call = { row, filters: [] as string[] }
    state.blockUpdates.push(call)
    const q: Record<string, unknown> = { select: async () => ({ data: state.blockUpdated, error: null }) }
    for (const k of ['eq', 'is', 'or']) q[k] = (...args: unknown[]) => { call.filters.push(`${k}:${args.join(',')}`); return q }
    return q
  } }) }),
  guard: { markBlocked: vi.fn(), markUnblocked: vi.fn(), invalidateState: vi.fn(), markControl: (...a: unknown[]) => { state.controlCalls.push(['mark', ...a]) }, setEmergencyUntil: (...a: unknown[]) => { state.controlCalls.push(['emergencyCache', ...a]) } },
  guardAlerter: { sendTest: async (id: string) => { state.testCalls.push(id); return state.testOutcome }, invalidateSettings: vi.fn(), getStatus: async () => null },
}))
vi.mock('$lib/server/guard', () => ({
  blockIp: async (_a: unknown, args: Record<string, unknown>) => { state.blockCalls.push(args) },
  unblockIp: async () => 1,
  fetchActiveControls: async () => { if (state.controlsFail) throw new Error('relation does not exist'); return [{ ip: '6.6.6.6', kind: 'throttle', reason: null, createdAt: '2026-12-22T00:00:00Z', expiresAt: '2099-01-01T00:00:00Z' }] },
  fetchEmergencyUntil: async () => { if (state.controlsFail) throw new Error('column does not exist'); return Date.UTC(2099, 0, 1) },
  setIpControl: async (_a: unknown, args: Record<string, unknown>) => { state.controlCalls.push(['set', args]); return 1_900_000_000_000 },
  releaseIpControl: async (_a: unknown, ip: string, by: string) => { state.controlCalls.push(['release', ip, by]); return 1 },
  setEmergency: async (_a: unknown, minutes: number, by: string) => { state.controlCalls.push(['emergency', minutes, by]); return minutes === 0 ? 0 : 1_900_000_000_000 },
  rollbackLearning: async (_a: unknown, by: string) => { state.controlCalls.push(['rollback', by]); return state.rollback },
  fetchChipSwitches: async () => { if (state.chipSwitches === 'error') throw new Error('column does not exist'); return state.chipSwitches },
  fetchChipRecords: async () => [
    { id: 'c-off', status: 'off', action: 'throttle', score: 0, category: 'probe', cond: { pathPrefix: '/old' }, source: 'auto', note: null, createdAt: '2026-12-20T00:00:00Z', statusChangedAt: '2026-12-21T00:00:00Z' },
    { id: 'c-live', status: 'active', action: 'score', score: 10, category: 'scanner', cond: { uaIncludes: 'zgrabber', method: 'GET' }, source: 'manual', note: '메모', createdAt: '2026-12-22T00:00:00Z', statusChangedAt: '2026-12-22T00:00:00Z' },
  ],
  fetchChipScores: async () => new Map([['c-live', { hits: 12, guarded: 1, recentGuarded: 0, lastDay: '2026-12-23', visitors: ['a'.repeat(32), 'b'.repeat(32)], visitorCount: 2 }]]),
  setChipStatus: async (_a: unknown, id: string, status: string, by: string) => { if (state.chipError) throw new Error(state.chipError); state.chipCalls.push(['status', id, status, by]); return status },
  setChipAuto: async (_a: unknown, on: boolean) => { state.chipCalls.push(['auto', on]) },
  fetchActiveBlocks: async () => state.active,
  fetchSettings: async () => state.settings,
  normalizeIp: (v: string) => v.trim(),
  isPrivateIp: (v: string) => v.startsWith('10.') || v === '127.0.0.1',
  parseIpList: (v: string) => v.split(/[\s,]+/).filter(Boolean),
}))
vi.mock('$lib/server/requireTrueSuperadmin', () => ({ requireTrueSuperadmin: async () => state.denied }))
vi.mock('$lib/server/getCmsRoleForAction', () => ({ getCmsRoleForAction: async () => state.role }))
vi.mock('$lib/server/cmsAdminAuditLog', () => ({ insertCmsAdminAuditLog: async (_a: unknown, entry: { beforeValue?: Record<string, unknown> | null; afterValue?: Record<string, unknown> }) => { state.audits.push(entry) } }))

const { actions, load, _loadLiveBlock } = await import('../../../routes/cms/set/security/+page.server')
const { GET: liveGet } = await import('../../../routes/cms/set/security/live/+server')

const CHIP_ID = '11111111-2222-4333-8444-555555555555'
const locals = { safeGetSession: async () => ({ session: { user: { id: 'u1' } } }) }
const ev = (fields: Record<string, string>, myIp = '1.1.1.1') => {
  const fd = new FormData()
  for (const [k, v] of Object.entries(fields)) fd.set(k, v)
  return { request: { formData: async () => fd }, locals, getClientAddress: () => myIp } as never
}
vi.mock('$lib/server/securityBot/run', () => ({ fetchBotSettings: async () => ({ enabled: true, alertEnabled: false, baseline: {} }), fetchStaffIps: async () => [], runSecurityBot: async () => { state.botCalls.push('run'); return { status: 'done', open: 2, created: 0, failedAreas: [] } } }))
vi.mock('$lib/server/securityBot/actions', () => ({ approveFinding: async (_a: unknown, x: { id: number }) => { state.botCalls.push(`approve:${x.id}`); return { ok: true, title: 't' } }, dismissFinding: async (_a: unknown, x: { id: number }) => { state.botCalls.push(`dismiss:${x.id}`); return { ok: true, title: 't' } } }))

type ActionResult = { status?: number; data?: { error?: string; ok?: boolean } } | { ok: boolean }
const run = (name: 'chipStatus' | 'chipAuto' | 'ipControl' | 'ipControlRelease' | 'emergency' | 'learnRollback' | 'ipDetail' | 'block' | 'changeBlock' | 'unblock' | 'saveSettings' | 'saveAlertSettings' | 'testAlert' | 'botRun' | 'botApprove' | 'botDismiss' | 'saveBotSettings', e: unknown) => (actions[name] as (e: unknown) => Promise<ActionResult>)(e)

beforeEach(() => { state.chipCalls = []; state.chipError = null; state.chipSwitches = { enabled: true, auto: true }; state.controlCalls = []; state.rollback = { day: '2026-12-21' }; state.controlsFail = false; state.denied = null; state.rpcCalls = []; state.blockCalls = []; state.updates = []; state.tableUpdates = []; state.audits = []; state.learningRow = null; state.learningUpdateError = null; state.blockUpdates = []; state.blockUpdated = [{ ip_address: '5.5.5.5' }]; state.testCalls = []; state.botCalls = []; state.testOutcome = { sent: true } })

describe('보안 관제 대시보드 — 권한·입력 검증', () => {
  it('열람은 manager 이상 — partner 는 리다이렉트, 로그인 전은 로그인으로', async () => {
    await expect(load({ parent: async () => ({ cmsRole: 'partner' }), url: new URL('http://x/') } as never)).rejects.toMatchObject({ status: 303 })
    await expect(load({ parent: async () => ({ cmsRole: null }), url: new URL('http://x/') } as never)).rejects.toMatchObject({ status: 303 })
  })
  it('끝난 차단도 접속지마다 한 줄로 남고, 차단 중이면 그 상태가 우선한다', async () => {
    const row = (ip: string, blocked: string, expires: string | null, released: string | null) => ({ ip_address: ip, reason: null, source: 'auto', score: 110, blocked_at: blocked, expires_at: expires, released_at: released })
    state.active = [{ ip: '1.1.1.1', reason: null, source: 'auto', score: 0, blockedAt: '2026-12-16T05:00:00Z', expiresAt: null }]
    state.blockRows = [
      row('1.1.1.1', '2026-12-16T05:00:00Z', null, null),
      row('2.2.2.2', '2026-12-16T04:00:00Z', '2026-12-16T05:00:00Z', null),
      row('3.3.3.3', '2026-12-16T03:00:00Z', '2026-12-16T04:00:00Z', '2026-12-16T03:10:00+00:00'),
      row('4.4.4.4', '2026-12-16T02:30:00Z', '2026-12-16T03:00:00Z', '2026-12-16T09:00:00+00:00'),
      row('2.2.2.2', '2026-12-15T04:00:00Z', '2026-12-15T05:00:00Z', '2026-12-15T04:10:00Z'),
    ]
    const r = (await load({ parent: async () => ({ cmsRole: 'manager' }), url: new URL('http://x/') } as never)) as { blocks: Array<{ ip: string; endedAt: string | null; released: boolean }>; loadError: string | null }
    state.active = []
    state.blockRows = []
    expect(r.loadError).toBeNull()
    expect(r.blocks.map((b) => [b.ip, b.endedAt, b.released])).toEqual([
      ['1.1.1.1', null, false],
      ['2.2.2.2', '2026-12-16T05:00:00Z', false],
      ['3.3.3.3', '2026-12-16T03:10:00+00:00', true],
      ['4.4.4.4', '2026-12-16T03:00:00Z', false],
    ])
  })
  it("'자동 차단' 숫자는 수동 차단도 합산한다 — DB 요약이 자동만 센 값이어도 기간 안 전체 차단 수로 덮어쓴다", async () => {
    state.rpcAutoBlocks = 1
    state.blockCount = 4
    state.blockCountError = null
    const r = (await load({ parent: async () => ({ cmsRole: 'manager' }), url: new URL('http://x/') } as never)) as { summary: { auto_blocks: number } }
    expect(r.summary.auto_blocks).toBe(4)
    state.rpcAutoBlocks = undefined
    state.blockCount = 0
  })
  it('차단 수를 읽지 못하면 DB 요약의 값을 그대로 둔다', async () => {
    state.rpcAutoBlocks = 7
    state.blockCountError = { message: 'boom' }
    const r = (await load({ parent: async () => ({ cmsRole: 'manager' }), url: new URL('http://x/') } as never)) as { summary: { auto_blocks: number } }
    const live = (await _loadLiveBlock('summary', new URL('http://x/'))) as { summary: { auto_blocks: number } }
    expect(r.summary.auto_blocks).toBe(7)
    expect(live.summary.auto_blocks).toBe(7)
    state.rpcAutoBlocks = undefined
    state.blockCountError = null
  })
  it('처음 열 때와 자동 갱신이 같은 기간·같은 값으로 센다', async () => {
    state.rpcAutoBlocks = 1
    state.blockCount = 5
    state.blockCountError = null
    state.gteCalls = []
    const url = new URL('http://x/?hours=168')
    const first = (await load({ parent: async () => ({ cmsRole: 'manager' }), url } as never)) as { summary: { auto_blocks: number } }
    const live = (await _loadLiveBlock('summary', url)) as { summary: { auto_blocks: number } }
    expect(live.summary.auto_blocks).toBe(first.summary.auto_blocks)
    expect(live.summary.auto_blocks).toBe(5)
    expect(state.gteCalls).toHaveLength(2)
    for (const g of state.gteCalls) {
      const [col, since] = [g.slice(0, g.indexOf(':')), g.slice(g.indexOf(':') + 1)]
      expect(col).toBe('blocked_at')
      const hoursAgo = (Date.now() - new Date(since).getTime()) / 3600_000
      expect(hoursAgo).toBeGreaterThan(167.9)
      expect(hoursAgo).toBeLessThan(168.1)
    }
    state.rpcAutoBlocks = undefined
    state.blockCount = 0
    state.gteCalls = []
  })
  it("'위험 등급' 카드는 위험도 2(주의) 탐지 수를 따로 세어 요약에 실어 보낸다 — 처음 열 때와 자동 갱신 모두", async () => {
    state.warnCount = 5
    state.eqCalls = []
    const url = new URL('http://x/')
    const first = (await load({ parent: async () => ({ cmsRole: 'manager' }), url } as never)) as { summary: { warn_severity: number } }
    const live = (await _loadLiveBlock('summary', url)) as { summary: { warn_severity: number } }
    expect(first.summary.warn_severity).toBe(5)
    expect(live.summary.warn_severity).toBe(5)
    expect(state.eqCalls).toEqual(['severity:2', 'severity:2'])
    state.warnCount = 0
    state.eqCalls = []
  })
  it("'위험 등급' 카드는 차단된 접속지에서 나온 주의·위험 탐지 수도 따로 세어 보낸다 — 두 경로 동일, 차단 접속지가 없으면 0", async () => {
    const url = new URL('http://x/')
    type S = { summary: { blocked_warn: number; blocked_high: number } }
    state.blockRows = []
    const none = (await load({ parent: async () => ({ cmsRole: 'manager' }), url } as never)) as S
    expect([none.summary.blocked_warn, none.summary.blocked_high]).toEqual([0, 0])
    state.blockRows = [{ ip_address: '1.1.1.1' }, { ip_address: '1.1.1.1' }]
    state.blockedWarn = 4
    state.blockedHigh = 2
    const first = (await load({ parent: async () => ({ cmsRole: 'manager' }), url } as never)) as S
    const live = (await _loadLiveBlock('summary', url)) as S
    expect([first.summary.blocked_warn, first.summary.blocked_high]).toEqual([4, 2])
    expect([live.summary.blocked_warn, live.summary.blocked_high]).toEqual([4, 2])
    state.blockRows = []
    state.blockedWarn = 0
    state.blockedHigh = 0
  })
  it('탐지 기록은 상세 보기에 필요한 항목까지 읽고, 회원 번호는 화면으로 보내지 않는다', async () => {
    await load({ parent: async () => ({ cmsRole: 'manager' }), url: new URL('http://x/') } as never)
    const cols = state.columns.security_events.split(',')
    for (const c of ['method', 'user_agent', 'detail', 'path', 'score', 'action']) expect(cols).toContain(c)
    expect(cols).not.toContain('user_id')
  })
  it('superadmin 이 아니면 차단·해제·설정 모두 403', async () => {
    state.denied = '이 작업은 마스터(superadmin) 계정만 실행할 수 있습니다.'
    for (const name of ['block', 'changeBlock', 'unblock', 'saveSettings'] as const) {
      const r = (await run(name, ev({ ip: '5.5.5.5', minutes: '60' }))) as { status: number }
      expect(r.status).toBe(403)
    }
    expect(state.blockCalls).toHaveLength(0)
    expect(state.blockUpdates).toHaveLength(0)
  })
  it('행위 기록은 매니저 이상만 — 파트너·비로그인은 조회조차 하지 않는다', async () => {
    for (const role of ['partner', null]) {
      state.role = role
      expect(((await run('ipDetail', ev({ ip: '5.5.5.5' }))) as { status: number }).status).toBe(403)
    }
    expect(state.rpcCalls).toEqual([])
    state.role = 'manager'
    expect(((await run('ipDetail', ev({ ip: ' ' }))) as { status: number }).status).toBe(400)
    expect(await run('ipDetail', ev({ ip: '5.5.5.5' }))).toMatchObject({ ok: true, profile: { total: 0 } })
    expect(state.rpcCalls).toEqual([['cms_security_ip_profile', { p_ip: '5.5.5.5' }]])
  })
  it('보안봇 점검·승인·무시·설정도 마스터만 — 아니면 아무것도 실행하지 않는다', async () => {
    state.denied = '마스터만'
    for (const name of ['botRun', 'botApprove', 'botDismiss', 'saveBotSettings'] as const) expect(((await run(name, ev({ id: '3' }))) as { status: number }).status).toBe(403)
    expect([state.botCalls, state.updates]).toEqual([[], []])
    state.denied = null
    for (const name of ['botRun', 'botApprove', 'botDismiss'] as const) await run(name, ev({ id: '3' }))
    expect(((await run('botApprove', ev({ id: '1 or 1' }))) as { status: number }).status).toBe(400)
    expect(state.botCalls).toEqual(['run', 'approve:3', 'dismiss:3'])
    await run('saveBotSettings', ev({ bot_enabled: 'on' }))
    expect(state.updates[0]).toMatchObject({ enabled: true, alert_enabled: false })
    // 문 두드리기 스위치는 화면이 그 칸을 보냈을 때만 저장한다(칸이 없는 DB 에서 저장이 통째로 실패하지 않게)
    expect(state.updates[0]).not.toHaveProperty('probe_enabled')
    await run('saveBotSettings', ev({ bot_enabled: 'on', bot_probe_field: '1', bot_probe: 'on' }))
    expect(state.updates[1]).toMatchObject({ probe_enabled: true })
    await run('saveBotSettings', ev({ bot_enabled: 'on', bot_probe_field: '1' }))
    expect(state.updates[2]).toMatchObject({ probe_enabled: false })
  })
  it('차단 기간 변경 — 지금부터 다시 세고(줄이기도 가능), 지속은 만료 없음, 사유·점수는 그대로 둔다', async () => {
    const before = Date.now()
    expect(await run('changeBlock', ev({ ip: '5.5.5.5', minutes: '60' }))).toMatchObject({ ok: true })
    const { row, filters } = state.blockUpdates[0]
    const ms = Date.parse(String(row.expires_at)) - before
    expect(ms).toBeGreaterThanOrEqual(3_600_000)
    expect(ms).toBeLessThan(3_610_000)
    expect(Object.keys(row).sort()).toEqual(['blocked_by', 'expires_at', 'source'])
    expect(row).toMatchObject({ blocked_by: 'u1', source: 'manual' })
    expect(filters.slice(0, 2)).toEqual(['eq:ip_address,5.5.5.5', 'is:released_at,'])
    await run('changeBlock', ev({ ip: '5.5.5.5', minutes: '0' }))
    expect(state.blockUpdates[1].row.expires_at).toBeNull()
  })
  it('차단 기간 변경 — 잘못된 값은 거절하고, 이미 끝난 차단은 되살리지 않는다', async () => {
    for (const f of [{ ip: '5.5.5.5', minutes: '' }, { ip: '5.5.5.5', minutes: '31' }, { ip: '', minutes: '60' }]) {
      expect(((await run('changeBlock', ev(f))) as { status: number }).status).toBe(400)
    }
    expect(state.blockUpdates).toHaveLength(0)
    state.blockUpdated = []
    expect(((await run('changeBlock', ev({ ip: '5.5.5.5', minutes: '60' }))) as { status: number }).status).toBe(409)
    expect(state.blockUpdates[0].filters[2]).toMatch(/^or:expires_at\.is\.null,expires_at\.gt\./)
  })
  it('콘솔 조치(속도 제한·정상으로 표시·되돌리기·비상 방어·학습 되돌리기)도 마스터만 — 아니면 아무것도 실행하지 않는다', async () => {
    state.denied = '이 작업은 마스터(superadmin) 계정만 실행할 수 있습니다.'
    for (const name of ['ipControl', 'ipControlRelease', 'emergency', 'learnRollback'] as const) {
      const r = (await run(name, ev({ ip: '5.5.5.5', kind: 'throttle', on: '1' }))) as { status: number }
      expect(r.status).toBe(403)
    }
    expect(state.controlCalls).toHaveLength(0)
    expect(state.audits).toHaveLength(0)
  })
  it('필터 칩 상태 변경·자동 스위치도 마스터만 — 아니면 아무것도 실행하지 않는다', async () => {
    state.denied = '이 작업은 마스터(superadmin) 계정만 실행할 수 있습니다.'
    for (const name of ['chipStatus', 'chipAuto'] as const) {
      const r = (await run(name, ev({ id: CHIP_ID, status: 'active', on: '1' }))) as { status: number }
      expect(r.status).toBe(403)
    }
    expect(state.chipCalls).toHaveLength(0)
    expect(state.audits).toHaveLength(0)
  })
  it('필터 칩 상태 변경 — 누가 했는지 함께 넘기고 변경 기록을 남긴다. 잘못된 값은 거절한다', async () => {
    expect(((await run('chipStatus', ev({ id: CHIP_ID, status: 'active' }))) as { ok: boolean }).ok).toBe(true)
    expect(state.chipCalls).toEqual([['status', CHIP_ID, 'active', 'u1']])
    expect(state.audits.map((a) => a.afterValue)).toEqual([{ action: 'chip_status', chip: CHIP_ID, status: 'active' }])
    for (const bad of [{ id: 'not-a-uuid', status: 'active' }, { id: CHIP_ID, status: 'block' }, { id: CHIP_ID }]) {
      expect(((await run('chipStatus', ev(bad as Record<string, string>))) as { status: number }).status).toBe(400)
    }
    expect(state.chipCalls).toHaveLength(1)
  })
  it('필터 칩 적용을 DB 가 거절하면 까닭을 쉬운 말로 알리고 변경 기록은 남기지 않는다', async () => {
    for (const [code, text] of [['GUARDED_HITS', '보호 대상'], ['CHIP_TOO_BROAD', '30%'], ['ACTIVE_LIMIT', '50개']] as const) {
      state.chipError = code
      const r = (await run('chipStatus', ev({ id: CHIP_ID, status: 'active' }))) as { status: number; data: { error: string } }
      expect(r.status).toBe(409)
      expect(r.data.error).toContain(text)
      expect(r.data.error).not.toContain(code)
    }
    expect(state.audits).toHaveLength(0)
  })
  it('필터 칩 자동 스위치 — 켜기·끄기와 변경 기록', async () => {
    await run('chipAuto', ev({ on: '0' }))
    await run('chipAuto', ev({ on: '1' }))
    expect(state.chipCalls).toEqual([['auto', false], ['auto', true]])
    expect(state.audits.map((a) => a.afterValue)).toEqual([{ action: 'chip_auto', on: false }, { action: 'chip_auto', on: true }])
  })
  it('화면은 칩을 적용·시험·꺼짐 순으로, 조건은 쉬운 말로, 걸린 방문자는 수만 받는다 — 못 읽거나 칩 스위치가 꺼져 있으면 구역을 숨긴다', async () => {
    const view = (await load({ parent: async () => ({ cmsRole: 'manager' }), url: new URL('http://x/') } as never)) as { chips: { auto: boolean; rows: Array<Record<string, unknown>> } | null }
    expect(view.chips?.auto).toBe(true)
    expect(view.chips?.rows).toEqual([
      { id: 'c-live', status: 'active', action: 'score', score: 10, source: 'manual', label: '기기 정보에 zgrabber · GET', note: '메모', createdAt: '2026-12-22T00:00:00Z', hits: 12, visitors: 2, guarded: 1 },
      { id: 'c-off', status: 'off', action: 'throttle', score: 0, source: 'auto', label: '/old 로 시작하는 주소', note: null, createdAt: '2026-12-20T00:00:00Z', hits: 0, visitors: 0, guarded: 0 },
    ])
    expect(JSON.stringify(view.chips)).not.toContain('a'.repeat(32))
    for (const sw of ['error', { enabled: false, auto: true }] as const) {
      state.chipSwitches = sw
      expect(((await load({ parent: async () => ({ cmsRole: 'manager' }), url: new URL('http://x/') } as never)) as { chips: unknown }).chips).toBeNull()
    }
  })
  it('속도 제한은 1시간, 정상으로 표시는 30일 — 서버가 기간을 정하고 변경 기록을 남긴다', async () => {
    expect(((await run('ipControl', ev({ ip: '5.5.5.5', kind: 'throttle', minutes: '99999' }))) as { ok: boolean }).ok).toBe(true)
    expect(((await run('ipControl', ev({ ip: '5.5.5.5', kind: 'normal' }))) as { ok: boolean }).ok).toBe(true)
    const sets = state.controlCalls.filter((c) => c[0] === 'set').map((c) => c[1] as Record<string, unknown>)
    expect(sets.map((s) => [s.ip, s.kind, s.minutes, s.by])).toEqual([['5.5.5.5', 'throttle', 60, 'u1'], ['5.5.5.5', 'normal', 43200, 'u1']])
    expect(state.controlCalls.filter((c) => c[0] === 'mark')).toEqual([['mark', '5.5.5.5', 'throttle', 1_900_000_000_000], ['mark', '5.5.5.5', 'normal', 1_900_000_000_000]])
    expect(state.audits.map((a) => a.afterValue)).toEqual([{ action: 'ip_control', ip: '5.5.5.5', kind: 'throttle', minutes: 60 }, { action: 'ip_control', ip: '5.5.5.5', kind: 'normal', minutes: 43200 }])
  })
  it('조치 입력 검증 — 잘못된 주소·종류, 내부 주소, 내 IP 속도 제한은 거절', async () => {
    const cases: Array<[Record<string, string>, string]> = [
      [{ ip: '', kind: 'throttle' }, 'IP'],
      [{ ip: '5.5.5.5', kind: 'block' }, '종류'],
      [{ ip: '10.0.0.5', kind: 'normal' }, '내부'],
      [{ ip: '1.1.1.1', kind: 'throttle' }, '내 IP'],
    ]
    for (const [f, word] of cases) {
      const r = (await run('ipControl', ev(f))) as { status: number; data: { error: string } }
      expect(r.status).toBe(400)
      expect(r.data.error).toContain(word)
    }
    expect(state.controlCalls).toHaveLength(0)
  })
  it('조치 되돌리기·비상 방어 켜기/끄기·학습 되돌리기', async () => {
    expect(((await run('ipControlRelease', ev({ ip: '5.5.5.5' }))) as { ok: boolean }).ok).toBe(true)
    expect(((await run('emergency', ev({ on: '1' }))) as { ok: boolean }).ok).toBe(true)
    expect(((await run('emergency', ev({ on: '0' }))) as { ok: boolean }).ok).toBe(true)
    expect(((await run('learnRollback', ev({}))) as { ok: boolean }).ok).toBe(true)
    expect(state.controlCalls).toEqual([
      ['release', '5.5.5.5', 'u1'], ['mark', '5.5.5.5', null],
      ['emergency', 30, 'u1'], ['emergencyCache', 1_900_000_000_000],
      ['emergency', 0, 'u1'], ['emergencyCache', 0],
      ['rollback', 'u1'],
    ])
    expect(state.audits.map((a) => a.afterValue?.action)).toEqual(['ip_control_release', 'emergency', 'emergency', 'learn_rollback'])
    state.rollback = { error: 'NO_PREVIOUS' }
    const r = (await run('learnRollback', ev({}))) as { status: number }
    expect(r.status).toBe(409)
    expect(state.audits).toHaveLength(4)
  })
  it('콘솔 자료 — 유효한 조치와 비상 방어 시각을 함께 보내고, 새 표가 없는 DB면 조치 기능을 숨긴다', async () => {
    const event = { parent: async () => ({ cmsRole: 'manager' }), url: new URL('http://x/') } as never
    const a = (await load(event)) as { console: { controls: Array<{ ip: string }> | null; emergencyUntil: string | null } | null }
    expect(a.console?.controls?.map((c) => c.ip)).toEqual(['6.6.6.6'])
    expect(a.console?.emergencyUntil).toBe('2099-01-01T00:00:00.000Z')
    state.controlsFail = true
    const b = (await load(event)) as { console: { controls: unknown; emergencyUntil: string | null } | null }
    expect(b.console).toMatchObject({ controls: null, emergencyUntil: null })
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
  it('설정 저장은 학습 자동 대응 스위치도 함께 저장한다 — 체크하면 켜짐, 비우면 꺼짐(학습 설정 표에만)', async () => {
    const base = { block_threshold: '100', window_minutes: '10', block_minutes: '60', allow_ips: '' }
    await run('saveSettings', ev({ ...base, respond_field: '1', respond_enabled: 'on' }))
    await run('saveSettings', ev({ ...base, respond_field: '1' }))
    const learned = state.tableUpdates.filter((u) => u.table === 'security_learning_settings')
    expect(learned.map((u) => u.row.respond_enabled)).toEqual([true, false])
    expect(learned.every((u) => u.row.updated_by === 'u1' && Object.keys(u.row).sort().join() === 'respond_enabled,updated_at,updated_by')).toBe(true)
    expect(state.updates.some((u) => 'respond_enabled' in u)).toBe(false)
  })
  it('스위치 칸이 없는 화면에서 저장하면 학습 자동 대응 스위치를 바꾸지 않는다', async () => {
    await run('saveSettings', ev({ block_threshold: '100', window_minutes: '10', block_minutes: '60', allow_ips: '', respond_enabled: 'on' }))
    expect(state.tableUpdates.some((u) => u.table === 'security_learning_settings')).toBe(false)
  })
  it('학습 자동 대응 스위치 저장에 실패하면 실패로 알린다', async () => {
    state.learningUpdateError = { message: 'x' }
    const r = await run('saveSettings', ev({ block_threshold: '100', window_minutes: '10', block_minutes: '60', allow_ips: '', respond_field: '1' }))
    expect((r as { status?: number }).status).toBe(500)
  })
  it('학습 자동 대응 스위치 저장에 실패해도, 이미 바뀐 방어 설정의 변경 기록은 남긴다(스위치는 저장 안 됨으로 표시)', async () => {
    state.learningUpdateError = { message: 'x' }
    await run('saveSettings', ev({ block_threshold: '100', window_minutes: '10', block_minutes: '60', allow_ips: '', respond_field: '1', respond_enabled: 'on' }))
    expect(state.audits).toHaveLength(1)
    expect(state.audits[0].afterValue).toMatchObject({ action: 'settings', block_threshold: 100, respond_saved: false })
    expect('respond_enabled' in (state.audits[0].afterValue ?? {})).toBe(false)
  })
  it('변경 기록에 학습 자동 대응 스위치의 이전 값과 새 값이 함께 남는다', async () => {
    state.learningRow = { respond_enabled: true }
    await run('saveSettings', ev({ block_threshold: '100', window_minutes: '10', block_minutes: '60', allow_ips: '', respond_field: '1' }))
    expect(state.audits).toHaveLength(1)
    expect(state.audits[0].beforeValue).toMatchObject({ respond_enabled: true })
    expect(state.audits[0].afterValue).toMatchObject({ respond_enabled: false })
  })
  it('학습 자동 대응 스위치도 superadmin 만 바꾼다', async () => {
    state.denied = '권한이 없습니다.'
    await run('saveSettings', ev({ block_threshold: '100', window_minutes: '10', block_minutes: '60', allow_ips: '', respond_field: '1' }))
    expect(state.tableUpdates).toEqual([])
  })
  it('화면은 학습 자동 대응 스위치의 현재 값을 받는다 — 읽지 못하면 null(칸을 숨긴다)', async () => {
    const open = () => load({ parent: async () => ({ cmsRole: 'manager' }), url: new URL('http://x/') } as never) as Promise<{ respondEnabled: boolean | null }>
    expect((await open()).respondEnabled).toBeNull()
    state.learningRow = { respond_enabled: false }
    expect((await open()).respondEnabled).toBe(false)
    state.learningRow = { respond_enabled: true }
    expect((await open()).respondEnabled).toBe(true)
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
  it('매니저도 보안봇 결과 전부를 본다(2026-12-16) — 조회에서 거르지 않고, 조작 권한은 주지 않는다', async () => {
    for (const cmsRole of ['manager', 'superadmin']) {
      state.filters = []
      const r = (await load({ parent: async () => ({ cmsRole }), url: new URL('http://x/') } as never)) as { canManage: boolean; bot: unknown }
      expect(r.bot).not.toBeNull()
      expect(r.canManage).toBe(cmsRole === 'superadmin')
      expect(state.filters.filter((f) => f.startsWith('security_bot_findings'))).toEqual([])
    }
  })
})

describe('보안 관제 자동 갱신 조회(live) — 권한·입력 검증', () => {
  const liveEv = (qs: string) => ({ url: new URL(`http://x/cms/set/security/live?${qs}`), locals }) as never
  it('매니저 미만(파트너·비로그인)은 403, 알 수 없는 블록은 400', async () => {
    for (const role of ['partner', null]) {
      state.role = role
      expect((await liveGet(liveEv('block=summary'))).status).toBe(403)
    }
    state.role = 'manager'
    expect((await liveGet(liveEv('block=nope'))).status).toBe(400)
    expect((await liveGet(liveEv(''))).status).toBe(400)
  })
  it('블록마다 그 블록 데이터만 돌려주고 캐시하지 않는다', async () => {
    state.role = 'manager'
    state.active = []
    state.blockRows = []
    const blocks = await liveGet(liveEv('block=blocks'))
    expect(blocks.headers.get('cache-control')).toBe('no-store')
    expect(await blocks.json()).toEqual({ block: 'blocks', blocks: [] })
    const summary = (await (await liveGet(liveEv('block=summary&hours=168'))).json()) as { block: string; summary: { total: number } }
    expect(summary.block).toBe('summary')
    expect(summary.summary.total).toBe(0)
    expect(state.rpcCalls).toContainEqual(['cms_security_summary', { p_hours: 168 }])
  })
  it('허용 목록 밖 기간은 24시간으로, 같은 블록 요청은 다른 블록을 읽지 않는다', async () => {
    state.rpcCalls = []
    await _loadLiveBlock('summary', new URL('http://x/?hours=9999'))
    expect(state.rpcCalls).toEqual([['cms_security_summary', { p_hours: 24 }]])
  })
})
