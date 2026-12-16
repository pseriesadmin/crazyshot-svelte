import { beforeEach, describe, expect, it, vi } from 'vitest'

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
