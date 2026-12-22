import { describe, expect, it } from 'vitest'
import { evaluate, parseAction, type BotContext, type BotSnapshots } from '$lib/server/securityBot/checks'

/**
 * 보안봇 점검 판정 — 자료(스냅샷) → 결과·조치 제안
 *  정상동작: 이상이 있을 때만 결과를 만들고, 화면에서 실행할 수 있는 것에는 조치를 붙인다.
 *  막아야할것: 직원·예외·내부 접속지 차단 제안, 평소 자료가 없을 때의 성급한 급증 판정, 허용 목록 밖 조치.
 */
const HOUR = 3600_000
const NOW = Date.parse('2026-12-15T03:00:00Z')

const clean = (): BotSnapshots => ({
  db: { rls_off: [], anon_write: [], open_write_policies: [], secret_exposed: [], role_column_writable: false, role_trigger_on: true, definer_public: ['fn_a'], definer_no_path: [], public_buckets: ['product-images'], public_views: [], customer_open: [], customer_rules: [] },
  traffic: { tables: { products: { r: 1000, w: 10, q: 1, n: 100 } } },
  service: { anon_signups: 0, signups: 0, otp_sent: 0, holds: 0, chat_messages: 0, payments_failed: 0, webhooks_stuck: 0, pii_staff: [] },
  guard: { settings: { enabled: true, auto_block: true, rate_limit: true, alert: true, threshold: 100, window: 10 }, recipients: 3, events_1h: 0, severe_ips_1h: 0, oldest_event_days: 3, slow_attackers: [], repeat_blocked: [], active_blocks: [], cron_jobs: ['job_a'], cron_failed: {} },
})
const ctx = (over: Partial<BotContext> = {}): BotContext => ({
  now: NOW, history: [], allowIps: [], staffIps: [],
  baseline: { definer_public: ['fn_a'], public_buckets: ['product-images'], cron_jobs: ['job_a'] }, ...over,
})
const history = (service: Record<string, number>, r: (i: number) => number, n = 8): BotContext['history'] =>
  Array.from({ length: n }, (_, i) => ({ at: NOW - (i + 1) * HOUR, service, tables: { products: { r: r(i + 1), w: 10 } } }))
const prints = (s: BotSnapshots, c = ctx()) => evaluate(s, c).findings.map((f) => f.fingerprint)

describe('보안봇 — DB 권한·노출', () => {
  it('이상이 없으면 결과도 없다', () => expect(evaluate(clean(), ctx()).findings).toEqual([]))
  it('행 보호 꺼짐·비밀 표 노출·등급 칸 쓰기·등급 보호 장치 꺼짐은 위험 등급이고 화면 실행 조치가 없다', () => {
    const s = clean()
    Object.assign(s.db!, { rls_off: ['orders'], secret_exposed: ['phone_otps'], role_column_writable: true, role_trigger_on: false, open_write_policies: ['orders.p'] })
    const f = evaluate(s, ctx()).findings
    expect(f).toHaveLength(5)
    expect(f.every((x) => x.severity === 3 && x.action === null && x.area === 'db')).toBe(true)
  })
  it('확인된 적 없는 공개 함수만 알리고, 승인하면 기준에 더하는 조치를 붙인다', () => {
    const s = clean()
    s.db!.definer_public = ['fn_a', 'fn_new']
    const f = evaluate(s, ctx()).findings
    expect(f).toHaveLength(1)
    expect(f[0].action).toEqual({ type: 'accept_baseline', key: 'definer_public', values: ['fn_new'] })
    expect(f[0].detail).toContain('fn_new')
    expect(f[0].detail).not.toContain('fn_a')
  })
  it('새로 열린 함수가 더 생기면 다른 결과로 본다 — 앞의 것을 무시했어도 새것은 다시 올라온다', () => {
    const a = clean(); a.db!.definer_public = ['fn_a', 'x']
    const b = clean(); b.db!.definer_public = ['fn_a', 'x', 'y']
    expect(prints(a)).not.toEqual(prints(b))
  })
  it('개인정보 저장소가 공개되면 기준 승인 대상이 아니라 위험으로 알린다', () => {
    const s = clean(); s.db!.public_buckets = ['product-images', 'user-documents']
    const f = evaluate(s, ctx()).findings
    expect(f).toHaveLength(1)
    expect(f[0]).toMatchObject({ severity: 3, action: null })
  })
})

describe('보안봇 — 트래픽·서비스 흐름', () => {
  it('평소 5배를 넘는 읽기 급증을 알린다', () => {
    const s = clean(); s.traffic!.tables.products.r = 100_000_000
    const c = ctx({ history: history({}, (i) => 1_000_000 * (9 - i)) })
    expect(prints(s, c)).toEqual(['traffic:read:products'])
  })
  it('평소와 같으면 알리지 않고, 통계가 초기화돼 값이 줄어도 알리지 않는다', () => {
    const c = ctx({ history: history({}, (i) => 1_000_000 * (9 - i)) })
    const same = clean(); same.traffic!.tables.products.r = 9_000_000
    expect(prints(same, c)).toEqual([])
    expect(prints(clean(), c)).toEqual([])
  })
  it('앞 점검이 없으면 트래픽 급증을 판정하지 않는다', () => {
    const s = clean(); s.traffic!.tables.products.r = 10 ** 12
    expect(prints(s)).toEqual([])
  })
  it('직전 점검이 트래픽을 못 읽었거나 몇 분 전이면 그 앞 점검과 비교한다', () => {
    const h = history({}, (i) => 1_000_000 * (9 - i))
    const s = clean(); s.traffic!.tables.products.r = 100_000_000
    expect(prints(s, ctx({ history: [{ at: NOW - 60_000, service: {}, tables: { products: { r: 99_999_999, w: 10 } } }, ...h] }))).toEqual(['traffic:read:products'])
    expect(prints(s, ctx({ history: [{ at: NOW - HOUR, service: {}, tables: {} }, ...h.slice(1), { ...h[0], at: NOW - 9 * HOUR, tables: { products: { r: 0, w: 0 } } }] }))).toEqual(['traffic:read:products'])
  })
  it('고객·주문 정보가 본인 확인 없이 열리면 바로 위험, 규칙이 바뀌면 바뀐 것만 알린다', () => {
    const s = clean()
    s.db!.customer_open = ['파일 저장소.chat_attach_select']
    s.db!.customer_rules = ['규칙 orders.a #11111111', '규칙 orders.a #22222222']
    const f = evaluate(s, ctx({ baseline: { ...ctx().baseline, customer_rules: ['규칙 orders.a #11111111'] } })).findings
    expect(f.map((x) => [x.severity, x.action])).toEqual([[3, null], [2, { type: 'accept_baseline', key: 'customer_rules', values: ['규칙 orders.a #22222222'] }]])
  })
  it('미끼 접속지가 많아도 직원·예외를 먼저 빼고 실제 공격지를 제안한다', () => {
    const s = clean()
    s.guard!.slow_attackers = [...Array.from({ length: 60 }, (_, i) => `1.1.1.${i + 1}`), '8.8.8.8'].map((ip) => ({ ip, score: 500, events: 9, paths: 1, rules: [] }))
    expect(prints(s, ctx({ staffIps: Array.from({ length: 60 }, (_, i) => `1.1.1.${i + 1}`) }))).toEqual(['guard:slow:8.8.8.8'])
  })
  it('인증번호 급증은 평소와 비교하고, 평소 자료가 없으면 더 높은 기준을 쓴다', () => {
    const s = clean(); s.service!.otp_sent = 40
    expect(prints(s)).toEqual([])
    expect(prints(s, ctx({ history: history({ otp_sent: 2 }, () => 1000) }))).toEqual(['service:spike:otp_sent'])
    expect(prints(s, ctx({ history: history({ otp_sent: 30 }, () => 1000) }))).toEqual([])
  })
  it('급증 때 횟수 제한이 꺼져 있으면 켜기는 방어 장치 결과로 제안한다', () => {
    const s = clean(); s.guard!.settings!.rate_limit = false
    expect(evaluate(s, ctx()).findings[0].action).toEqual({ type: 'setting_on', key: 'rate_limit_enabled' })
  })
  it('고객정보 대량 열람·밀린 결제 통지를 알린다', () => {
    const s = clean(); Object.assign(s.service!, { pii_staff: [{ id: 'a', name: '김직원', n: 300 }, { id: 'b', name: '이직원', n: 400 }], webhooks_stuck: 5 })
    const f = evaluate(s, ctx()).findings
    expect(f.map((x) => x.kind)).toEqual(['event', 'event', 'state'])
    expect(f[0].fingerprint).not.toBe(f[1].fingerprint) // 한 직원을 무시해도 다른 직원은 올라온다
    expect(f[0].detail).toContain('김직원')
  })
})

describe('보안봇 — 방어 장치·접속지', () => {
  it('꺼진 방어 장치마다 켜기를 제안한다', () => {
    const s = clean(); Object.assign(s.guard!.settings!, { enabled: false, auto_block: false, rate_limit: false, alert: false })
    expect(evaluate(s, ctx()).findings.map((f) => f.action)).toEqual(['enabled', 'auto_block', 'rate_limit_enabled', 'alert_enabled'].map((key) => ({ type: 'setting_on', key })))
  })
  it('천천히 이어진 공격은 기준 점수를 넘을 때만 차단을 제안한다', () => {
    const s = clean(); s.guard!.slow_attackers = [{ ip: '8.8.8.8', score: 120, events: 4, paths: 3, rules: ['probe'] }, { ip: '8.8.4.4', score: 60, events: 2, paths: 1, rules: [] }]
    expect(evaluate(s, ctx()).findings[0].detail).toContain('숨은 경로 탐색')
    expect(evaluate(s, ctx()).findings.map((f) => f.action)).toEqual([{ type: 'block_ip', ip: '8.8.8.8', minutes: 1440 }])
  })
  it('직원·예외·내부·형식이 틀린 접속지는 차단을 제안하지 않는다', () => {
    const s = clean()
    s.guard!.slow_attackers = ['1.1.1.1', '2.2.2.2', '10.0.0.1', '<script>'].map((ip) => ({ ip, score: 500, events: 9, paths: 1, rules: [] }))
    expect(prints(s, ctx({ staffIps: ['1.1.1.1'], allowIps: ['2.2.2.2'] }))).toEqual([])
  })
  it('되풀이 차단된 접속지는 7일 차단 하나로만 제안한다', () => {
    const s = clean()
    s.guard!.slow_attackers = [{ ip: '8.8.8.8', score: 500, events: 9, paths: 1, rules: [] }]
    s.guard!.repeat_blocked = [{ ip: '8.8.8.8', times: 4 }]
    expect(evaluate(s, ctx()).findings.map((f) => f.action)).toEqual([{ type: 'block_ip', ip: '8.8.8.8', minutes: 10080 }])
  })
  it('차단된 직원 접속지는 해제를 제안한다', () => {
    const s = clean(); s.guard!.active_blocks = ['1.1.1.1', '9.9.9.9']
    expect(evaluate(s, ctx({ staffIps: ['1.1.1.1'] })).findings.map((f) => f.action)).toEqual([{ type: 'unblock_ip', ip: '1.1.1.1' }])
  })
  it('여러 곳에서 동시에 공격하면 차단 기준을 낮추자고 제안하고, 이미 낮으면 조치 없이 알린다', () => {
    const s = clean(); s.guard!.severe_ips_1h = 12
    expect(evaluate(s, ctx()).findings[0]).toMatchObject({ severity: 3, action: { type: 'block_threshold', value: 50 } })
    s.guard!.settings!.threshold = 50
    expect(evaluate(s, ctx()).findings[0].action).toBeNull()
  })
  it('예약작업이 사라지거나 되풀이 실패하면 알리고, 새 작업은 기준에 더한다', () => {
    const s = clean(); s.guard!.cron_jobs = ['job_b']; s.guard!.cron_failed = { job_b: 3 }
    const r = evaluate(s, ctx())
    expect(r.findings.map((f) => f.fingerprint)).toEqual(['guard:cron_missing:job_a', 'guard:cron_failed:job_b'])
    expect(r.baseline).toEqual({ cron_jobs: ['job_b'] })
  })
  it('읽지 못한 영역은 판정하지 않는다', () => {
    expect(evaluate({ db: null, traffic: null, service: null, guard: null }, ctx())).toMatchObject({ findings: [], baseline: null })
  })
})

describe('보안봇 — 조치 허용 목록', () => {
  it('정해진 조치만 통과한다', () => {
    expect(parseAction({ type: 'block_ip', ip: '8.8.8.8', minutes: 1440 })).not.toBeNull()
    for (const bad of [null, 'x', {}, { type: 'drop_table' }, { type: 'block_ip', ip: 'x', minutes: 1440 }, { type: 'block_ip', ip: '8.8.8.8', minutes: 0 }, { type: 'setting_on', key: 'allow_ips' },
      { type: 'block_threshold', value: 5 }, { type: 'block_threshold', value: 1000 }, { type: 'accept_baseline', key: 'other', values: ['a'] }, { type: 'accept_baseline', key: 'definer_public', values: [1] }]) {
      expect(parseAction(bad)).toBeNull()
    }
  })
})

describe('보안봇 — 행동 판별 차단 단계 승인 제안', () => {
  it('속도 제한 단계에서 승인 요청이 서 있을 때만 제안한다', () => {
    const find = (learning: BotContext['learning']) => evaluate(clean(), ctx({ learning })).findings.find((f) => f.fingerprint === 'guard:learned_block_ready')
    expect(find({ mode: 'soft', blockRequestedAt: '2026-12-20T00:00:00Z', ready: true })).toMatchObject({ severity: 2, kind: 'state', action: { type: 'learned_block_on' } })
    // 승인 요청이 서 있어도 가장 최근 매일 판단에서 조건이 깨졌으면 제안하지 않는다
    expect(find({ mode: 'soft', blockRequestedAt: '2026-12-20T00:00:00Z', ready: false })).toBeUndefined()
    expect(find({ mode: 'soft', blockRequestedAt: null, ready: true })).toBeUndefined()
    expect(find({ mode: 'observe', blockRequestedAt: '2026-12-20T00:00:00Z', ready: true })).toBeUndefined()
    expect(find({ mode: 'block', blockRequestedAt: null, ready: true })).toBeUndefined()
    expect(find(null)).toBeUndefined()
    expect(find(undefined)).toBeUndefined()
  })
  it('저장된 조치는 덧붙은 값을 버리고 형식만 남긴다', () => {
    expect(parseAction({ type: 'learned_block_on', mode: 'block', by: 'x' })).toEqual({ type: 'learned_block_on' })
  })
})

