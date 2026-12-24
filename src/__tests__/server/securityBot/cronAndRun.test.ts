import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProbeResult } from '$lib/server/securityBot/probe'

/** 보안봇 정기 점검 — 인증, 꺼짐, 동시 실행, 일부 영역 실패, 알림 스위치, 실패 시 정리, 조치 미실행 */
const envState: { CRON_SECRET?: string } = {}
vi.mock('$env/dynamic/private', () => ({ get env() { return envState } }))
const st = vi.hoisted(() => ({
  settings: { enabled: true, alert_enabled: false, baseline: { definer_public: [] as string[] } },
  runId: 7 as number | null, failArea: '', finishError: false, severe: [] as string[],
  finish: [] as Array<Record<string, unknown>>, runUpdates: [] as Array<Record<string, unknown>>, rpcs: [] as string[], notices: [] as unknown[], sent: true, delivered: 1, summary: false, customerFails: false,
}))
vi.mock('$lib/server/guard/instance', () => {
  const chain = (data: unknown) => {
    const c: Record<string, unknown> = { then: (f: (v: unknown) => unknown) => Promise.resolve({ data, error: null }).then(f) }
    for (const k of ['select', 'eq', 'in', 'gte', 'order', 'limit', 'single', 'maybeSingle']) c[k] = () => c
    return c
  }
  return {
    getGuardAdmin: () => ({
      from: (t: string) => Object.assign(chain(t === 'security_bot_settings' ? st.settings : t === 'security_guard_settings' ? null : []), { update: (r: Record<string, unknown>) => { st.runUpdates.push(r); return chain(null) } }),
      rpc: async (name: string, p: Record<string, unknown>) => {
        st.rpcs.push(name)
        if (name === 'security_bot_maintain') return { data: null, error: null }
        if (name === 'security_bot_customer_guard') return st.customerFails ? { data: null, error: { message: 'x' } } : { data: { customer_open: [], customer_rules: [] }, error: null }
        if (name === 'security_bot_start_run') return { data: st.runId, error: null }
        if (name === 'security_bot_snapshot') {
          if (p.p_area === st.failArea) return { data: null, error: { message: 'x' } }
          return { data: { db: { rls_off: ['orders'], anon_write: [], open_write_policies: [], secret_exposed: [], role_column_writable: false, role_trigger_on: true, definer_public: [], definer_no_path: [], public_buckets: [], public_views: [] }, traffic: { tables: { products: { r: 5, w: 1, q: 1, n: 1 } } }, service: { holds: 2, pii_staff: [] },
            guard: { settings: null, recipients: 1, severe_ips_1h: 0, oldest_event_days: 0, slow_attackers: [], repeat_blocked: [], active_blocks: [], cron_jobs: ['j'], cron_failed: {} } }[p.p_area as string], error: null }
        }
        st.finish.push(p)
        return st.finishError ? { data: null, error: { message: 'boom' } } : { data: { open: 1, new: 1, severe: st.severe.map((title, id) => ({ id, title })) }, error: null }
      },
    }),
    guardAlerter: { notice: async (n: unknown) => { st.notices.push(n); return { sent: st.sent, delivered: st.delivered, summary: st.summary } } },
  }
})
const { GET } = await import('../../../routes/api/cron/security-bot/+server')
const call = (auth?: string) => GET({ request: new Request('https://example.com/', { headers: auth ? { authorization: auth } : {} }) } as unknown as Parameters<typeof GET>[0])

beforeEach(() => { envState.CRON_SECRET = 's3'; Object.assign(st, { settings: { enabled: true, alert_enabled: false, baseline: { definer_public: [] } }, runId: 7, failArea: '', finishError: false, severe: ['위험'], finish: [], runUpdates: [], rpcs: [], notices: [], sent: true, delivered: 1, summary: false, customerFails: false }) })

describe('/api/cron/security-bot', () => {
  it('비밀값이 없거나 틀리면 401, 점검하지 않는다', async () => {
    expect((await call()).status).toBe(401)
    expect((await call('Bearer no')).status).toBe(401)
    envState.CRON_SECRET = undefined
    expect((await call('Bearer undefined')).status).toBe(401)
    expect(st.rpcs).toEqual([])
  })
  it('정상 점검은 결과와 비교용 숫자를 저장하고, 조치는 실행하지 않는다', async () => {
    expect(await (await call('Bearer s3')).json()).toMatchObject({ ok: true, status: 'done', open: 1 })
    expect(st.finish[0]).toMatchObject({ p_run: 7, p_failed: [], p_metrics: { service: { holds: 2 }, tables: { products: { r: 5, w: 1 } } }, p_baseline: { cron_jobs: ['j'] } })
    expect((st.finish[0].p_findings as Array<{ area: string }>).map((f) => f.area)).toEqual(['db'])
    expect(new Set(st.rpcs)).toEqual(new Set(['security_bot_maintain', 'security_bot_customer_guard', 'security_bot_start_run', 'security_bot_snapshot', 'security_bot_finish_run']))
    expect(st.runUpdates).toEqual([])
  })
  it('고객정보 접근 규칙을 못 읽으면 DB 점검을 읽지 못한 것으로 둔다 — 기존 위험을 해결로 닫지 않는다', async () => {
    st.customerFails = true
    expect((await call('Bearer s3')).status).toBe(200)
    expect(st.finish[0]).toMatchObject({ p_failed: ['db'] })
  })
  it('점검 이력에 직원 이름을, 알림 문구에 약점 내용을 넣지 않는다', async () => {
    st.settings.alert_enabled = true
    st.severe = ['관리자 등급을 바꿀 수 있는 상태']
    await call('Bearer s3')
    expect((st.finish[0].p_metrics as { service: object }).service).toEqual({ holds: 2 })
    expect(JSON.stringify(st.notices)).not.toContain('관리자 등급')
  })
  it('알림은 스위치가 켜져 있고 새 위험 결과가 있을 때만', async () => {
    await call('Bearer s3')
    expect(st.notices).toHaveLength(0)
    st.settings.alert_enabled = true
    await call('Bearer s3')
    expect(st.notices).toHaveLength(1)
    st.severe = []
    await call('Bearer s3')
    expect(st.notices).toHaveLength(1)
  })
  it('알림이 실제로 나갔을 때만 알림 기록을 남긴다 — 막히면 다음 점검이 다시 보낸다', async () => {
    st.settings.alert_enabled = true
    st.sent = false
    expect((await call('Bearer s3')).status).toBe(200)
    expect(st.runUpdates).toEqual([])
    st.sent = true
    await call('Bearer s3')
    expect(st.runUpdates[0]).toHaveProperty('alerted_at')
  })
  it('아무에게도 도착하지 않았거나 다른 경보 요약으로 바뀌어 나갔으면 알림 기록을 남기지 않는다', async () => {
    st.settings.alert_enabled = true
    st.delivered = 0
    await call('Bearer s3')
    Object.assign(st, { delivered: 3, summary: true })
    await call('Bearer s3')
    expect(st.notices).toHaveLength(2)
    expect(st.runUpdates).toEqual([])
  })
  it('꺼져 있거나 이미 도는 중이면 건너뛴다', async () => {
    st.runId = null
    expect(await (await call('Bearer s3')).json()).toMatchObject({ status: 'busy' })
    st.settings.enabled = false
    expect(await (await call('Bearer s3')).json()).toMatchObject({ status: 'disabled' })
    expect(st.finish).toEqual([])
  })
  it('한 영역을 못 읽어도 나머지는 저장하고 실패 영역을 남긴다', async () => {
    st.failArea = 'traffic'
    expect((await call('Bearer s3')).status).toBe(200)
    expect(st.finish[0].p_failed).toEqual(['traffic'])
  })
  it('저장에 실패하면 500, 점검을 실패로 닫는다', async () => {
    st.finishError = true
    expect((await call('Bearer s3')).status).toBe(500)
    expect(st.runUpdates[0]).toMatchObject({ status: 'failed' })
  })
})

/** 문 두드리기 — 스위치·하루 1회·로그인 정보 없이·끝내지 못하면 정상으로 치지 않음 */
describe('/api/cron/security-bot — 문 두드리기', () => {
  type Seen = { path: string; credentials: unknown; redirect: unknown; auth: boolean }
  const closed = (path: string): Response => (path.includes('/__data.json') ? new Response(JSON.stringify({ type: 'redirect', location: '/cms/login' })) : new Response('{}', { status: 401 }))
  const callWith = async (respond: (path: string) => Response | Promise<Response>): Promise<Seen[]> => {
    const seen: Seen[] = []
    const fetch = async (path: string, init: RequestInit): Promise<Response> => {
      seen.push({ path, credentials: init.credentials, redirect: init.redirect, auth: new Headers(init.headers).has('authorization') || new Headers(init.headers).has('cookie') })
      return respond(path)
    }
    const res = await GET({ request: new Request('https://example.com/', { headers: { authorization: 'Bearer s3' } }), fetch } as unknown as Parameters<typeof GET>[0])
    expect(res.status).toBe(200)
    return seen
  }
  const withProbe = (probe_enabled: boolean, probe_last_at: string | null = null): void => { Object.assign(st.settings, { probe_enabled, probe_last_at }) }

  it('DB 에 스위치 칸이 없으면(적용 전) 두드리지 않고 옛 방식 그대로 저장한다', async () => {
    expect(await callWith(closed)).toEqual([])
    expect(st.finish[0]).not.toHaveProperty('p_skipped')
  })
  it('스위치가 꺼져 있으면 두드리지 않고, 이번 차례가 아니라고 알린다(기존 결과를 닫지 않게)', async () => {
    withProbe(false)
    expect(await callWith(closed)).toEqual([])
    expect(st.finish[0]).toMatchObject({ p_skipped: ['probe'], p_failed: [] })
  })
  it('켜져 있어도 마지막으로 두드린 지 하루가 안 됐으면 건너뛴다', async () => {
    withProbe(true, new Date(Date.now() - 3 * 3_600_000).toISOString())
    expect(await callWith(closed)).toEqual([])
    expect(st.finish[0]).toMatchObject({ p_skipped: ['probe'] })
  })
  it('차례가 되면 로그인 정보 없이 관리 화면·관리 기능을 두드리고, 닫혀 있으면 결과가 없다', async () => {
    withProbe(true, new Date(Date.now() - 25 * 3_600_000).toISOString())
    const seen = await callWith(closed)
    expect(seen.length).toBeGreaterThan(50)
    expect(seen.every((s) => s.credentials === 'omit' && s.redirect === 'manual' && !s.auth)).toBe(true)
    expect(seen.every((s) => s.path.startsWith('/cms') || s.path.startsWith('/api/cms/'))).toBe(true)
    expect(seen.some((s) => s.path.includes('/__data.json?x-sveltekit-invalidated=0011'))).toBe(true)
    expect(seen.some((s) => s.path.startsWith('/cms/login'))).toBe(false)
    expect(st.finish[0]).toMatchObject({ p_skipped: [], p_failed: [] })
    expect((st.finish[0].p_findings as Array<{ area: string }>).some((f) => f.area === 'probe')).toBe(false)
    // 수를 남긴 곳의 주소와 걸린 시간도 점검 기록에 남긴다
    expect((st.finish[0].p_metrics as { probe: { open: number; pages: number } }).probe).toMatchObject({ open: 0, unclear: 0, unclearAt: [], ms: expect.any(Number) })
  })
  it('내용이 나가는 화면이 있으면 위험 결과로 저장한다', async () => {
    withProbe(true)
    await callWith((path) => (path.startsWith('/cms/mobile/__data.json?x-sveltekit-invalidated=0011') ? new Response(JSON.stringify({ type: 'data', nodes: [{ type: 'skip' }, { type: 'skip' }, { type: 'data', data: [{ a: 1 }, 2] }] })) : closed(path)))
    const probe = (st.finish[0].p_findings as Array<{ area: string; severity: number; fingerprint: string }>).filter((f) => f.area === 'probe')
    expect(probe).toEqual([expect.objectContaining({ severity: 3, fingerprint: 'probe:page:/cms/mobile' })])
  })
  it('끝까지 두드리지 못하면 읽지 못한 영역으로 남긴다 — 열린 곳이 없다고 저장하지 않는다', async () => {
    withProbe(true)
    await callWith(() => { throw new Error('down') })
    expect(st.finish[0]).toMatchObject({ p_failed: ['probe'], p_skipped: [] })
    expect(st.finish[0].p_metrics).not.toHaveProperty('probe')
  })
  it('끝내지 못하면 몇 곳에서 막혔는지 서버 기록에 남긴다 — 같은 곳에서 계속 막힐 때 원인을 찾을 수 있게', async () => {
    withProbe(true)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await callWith((path) => (path === '/api/cms/coupons/available' ? new Response('x', { status: 500 }) : closed(path)))
      const line = logged.mock.calls.map((c) => c.join(' ')).find((l) => l.includes('문 두드리기'))
      expect(line).toContain('1곳')
      expect(line).toContain('/api/cms/coupons/available')
    } finally {
      logged.mockRestore()
    }
  })
  it('끝내지 못했어도 그때까지 확인된 열린 곳은 저장한다 — 닫는 판단만 미룬다(읽지 못한 영역으로 둔다)', async () => {
    withProbe(true)
    await callWith((path) => {
      if (path.startsWith('/api/cms/')) throw new Error('down')
      return path.startsWith('/cms/mobile/__data.json?x-sveltekit-invalidated=0011') ? new Response(JSON.stringify({ type: 'data', nodes: [{ type: 'skip' }, { type: 'skip' }, { type: 'data', data: [{ a: 1 }, 2] }] })) : closed(path)
    })
    expect(st.finish[0]).toMatchObject({ p_failed: ['probe'], p_skipped: [] })
    const probe = (st.finish[0].p_findings as Array<{ area: string; fingerprint: string }>).filter((f) => f.area === 'probe')
    expect(probe).toEqual([expect.objectContaining({ fingerprint: 'probe:page:/cms/mobile' })])
    expect(st.finish[0].p_metrics).not.toHaveProperty('probe')
  })
  it('하루 한 번의 경계 — 마지막으로 두드린 지 23시간이 되는 순간부터 다시 두드린다', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const now = new Date('2026-12-24T03:05:00Z').getTime()
      vi.setSystemTime(now)
      withProbe(true, new Date(now - 23 * 3_600_000 + 1000).toISOString())
      expect(await callWith(closed)).toEqual([])
      expect(st.finish[0]).toMatchObject({ p_skipped: ['probe'] })
      withProbe(true, new Date(now - 23 * 3_600_000).toISOString())
      expect((await callWith(closed)).length).toBeGreaterThan(50)
      expect(st.finish[1]).toMatchObject({ p_skipped: [], p_failed: [] })
    } finally {
      vi.useRealTimers()
    }
  })
  it("'지금 점검'은 하루가 안 됐어도 두드린다 — 스위치가 꺼져 있으면 '지금 점검'도 두드리지 않는다", async () => {
    const { runSecurityBot } = await import('$lib/server/securityBot/run')
    const { getGuardAdmin } = await import('$lib/server/guard/instance')
    const admin = getGuardAdmin() as unknown as Parameters<typeof runSecurityBot>[0]
    let calls = 0
    const probe = async (): Promise<ProbeResult> => { calls++; return { complete: true, pages: 1, apis: 1, open: [], unclear: 1, unclearAt: ['/cms/q'], missed: 0, missedLate: 0, missedAt: [], ms: 12 } }
    withProbe(true, new Date(Date.now() - 3_600_000).toISOString())
    await runSecurityBot(admin, { trigger: 'cron', by: null, probe })
    expect(calls).toBe(0)
    await runSecurityBot(admin, { trigger: 'manual', by: 'u1', probe })
    expect(calls).toBe(1)
    expect(st.finish[1]).toMatchObject({ p_skipped: [], p_failed: [], p_metrics: { probe: { pages: 1, apis: 1, open: 0, unclear: 1, unclearAt: ['/cms/q'], ms: 12 } } })
    withProbe(false)
    await runSecurityBot(admin, { trigger: 'manual', by: 'u1', probe })
    expect(calls).toBe(1)
    expect(st.finish[2]).toMatchObject({ p_skipped: ['probe'] })
  })
  it('끝내지 못한 이유를 서버 기록에 남긴다 — 시간이 끝나 두드리지 못한 곳은 따로, 문 두드리기 자체가 실패해도 점검은 끝난다', async () => {
    const { runSecurityBot } = await import('$lib/server/securityBot/run')
    const { getGuardAdmin } = await import('$lib/server/guard/instance')
    const admin = getGuardAdmin() as unknown as Parameters<typeof runSecurityBot>[0]
    withProbe(true)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const lines = (): string[] => logged.mock.calls.map((c) => c.join(' ')).filter((l) => l.includes('문 두드리기'))
    try {
      const late: ProbeResult = { complete: false, pages: 1, apis: 5, open: [], unclear: 0, unclearAt: [], missed: 3, missedLate: 2, missedAt: ['/api/cms/z', '/api/cms/e'], ms: 25_000 }
      await runSecurityBot(admin, { trigger: 'manual', by: 'u1', probe: async () => late })
      expect(lines().some((l) => l.includes('3곳') && l.includes('시간이 끝나 두드리지 못한 곳 2') && l.includes('/api/cms/z'))).toBe(true)
      expect(st.finish[0]).toMatchObject({ p_failed: ['probe'] })
      logged.mockClear()
      await runSecurityBot(admin, { trigger: 'manual', by: 'u1', probe: async () => { throw new Error('boom') } })
      expect(lines().some((l) => l.includes('실행 오류') && l.includes('boom'))).toBe(true)
      expect(st.finish[1]).toMatchObject({ p_failed: ['probe'], p_skipped: [] })
      expect(st.finish[1].p_metrics).not.toHaveProperty('probe')
    } finally {
      logged.mockRestore()
    }
  })
})
