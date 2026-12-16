import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createGuard } from '$lib/server/guard/guard'

interface Calls { inserts: unknown[][]; blocks: Array<Record<string, unknown>> }

function fakeAdmin(opts: { blocked?: Array<{ ip: string; expiresAt: string | null }>; recent?: number | 'sum'; settings?: Record<string, unknown> } = {}): { admin: SupabaseClient; calls: Calls } {
  const calls: Calls = { inserts: [], blocks: [] }
  const settingsRow = { enabled: true, auto_block: true, block_threshold: 100, window_minutes: 10, block_minutes: 60, allow_ips: [], ...opts.settings }
  const from = (table: string) => {
    if (table === 'security_guard_settings') return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: settingsRow, error: null }) }) }) }
    if (table === 'security_blocked_ips') {
      const rows = (opts.blocked ?? []).map((b) => ({ ip_address: b.ip, reason: null, source: 'manual', score: 0, blocked_at: new Date().toISOString(), expires_at: b.expiresAt }))
      return { select: () => ({ is: () => ({ order: () => ({ limit: async () => ({ data: rows, error: null }) }) }) }) }
    }
    if (table === 'security_events') return { insert: async (rows: unknown[]) => { calls.inserts.push(rows); return { error: null } } }
    throw new Error('unexpected table ' + table)
  }
  const rpc = async (name: string, args: Record<string, unknown>) => {
    if (name === 'security_recent_score') {
      const sum = (calls.inserts.flat() as Array<{ ip_address: string; score: number }>).filter((r) => r.ip_address === args.p_ip).reduce((s, r) => s + r.score, 0)
      return { data: opts.recent === 'sum' ? sum : opts.recent ?? 0, error: null }
    }
    if (name === 'security_block_ip') { calls.blocks.push(args); return { data: null, error: null } }
    return { data: null, error: { message: 'unexpected rpc' } }
  }
  return { admin: { from, rpc } as unknown as SupabaseClient, calls }
}

const req = (o: Record<string, string>) => ({ ip: '8.8.4.4', method: 'GET', path: '/', search: '', userAgent: 'Mozilla/5.0 Chrome/120', ...o })

describe('createGuard', () => {
  it('차단 목록에 있는 IP 는 차단, 만료된 항목은 통과', async () => {
    const { admin } = fakeAdmin({ blocked: [{ ip: '9.9.9.9', expiresAt: null }, { ip: '7.7.7.7', expiresAt: new Date(Date.now() - 1000).toISOString() }] })
    const g = createGuard({ getAdmin: () => admin })
    expect((await g.check(req({ ip: '9.9.9.9' }))).blocked).toBe(true)
    expect((await g.check(req({ ip: '7.7.7.7' }))).blocked).toBe(false)
    expect((await g.check(req({ ip: '8.8.8.8' }))).blocked).toBe(false)
  })
  it('사설 주소·예외 IP 는 검사하지 않는다', async () => {
    const { admin, calls } = fakeAdmin({ settings: { allow_ips: ['5.5.5.5'] } })
    const g = createGuard({ getAdmin: () => admin })
    await g.check(req({ ip: '127.0.0.1', path: '/.env' }))
    await g.check(req({ ip: '5.5.5.5', path: '/.env' }))
    expect(calls.inserts).toHaveLength(0)
  })
  it('탐지 시 기록하고, 점수가 임계값 이상이면 자동 차단', async () => {
    const { admin, calls } = fakeAdmin({ recent: 120 })
    const g = createGuard({ getAdmin: () => admin })
    const v = await g.check(req({ path: '/.env' }))
    expect(calls.inserts).toHaveLength(1)
    expect(calls.blocks).toHaveLength(1)
    expect(calls.blocks[0]).toMatchObject({ p_ip: '8.8.4.4', p_source: 'auto', p_minutes: 60 })
    expect(v.blocked).toBe(true)
    expect((await g.check(req({ path: '/' }))).blocked).toBe(true)
  })
  it('몇 초 안에 몰아친 탐색도 점수가 기준에 닿는 순간 차단한다 — 차례로 오든 한꺼번에 오든', async () => {
    const paths = ['/.env', '/.git/config', '/wp-login.php', '/phpmyadmin/', '/x.php', '/backup.sql']
    const one = fakeAdmin({ recent: 'sum' })
    const g = createGuard({ getAdmin: () => one.admin, now: () => 1_800_000_000_000 })
    const seen: boolean[] = []
    for (const path of paths) seen.push((await g.check(req({ path }))).blocked)
    expect(seen).toEqual([false, false, false, true, true, true])
    expect(one.calls.blocks).toHaveLength(1)
    expect((await g.check(req({ ip: '8.8.8.8' }))).blocked).toBe(false)

    const many = fakeAdmin({ recent: 'sum' })
    const alerts: string[] = []
    const h = createGuard({ getAdmin: () => many.admin, onAlert: async (a) => { alerts.push(a.reason) } })
    await Promise.all(paths.map((path) => h.check(req({ path }))))
    expect((await h.check(req({}))).blocked).toBe(true)
    expect(alerts).toEqual(['auto_block'])
  })
  it('점수가 모자라면 기록만', async () => {
    const { admin, calls } = fakeAdmin({ recent: 30 })
    const g = createGuard({ getAdmin: () => admin })
    const v = await g.check(req({ path: '/wp-login.php' }))
    expect(calls.inserts).toHaveLength(1)
    expect(calls.blocks).toHaveLength(0)
    expect(v.blocked).toBe(false)
  })
  it('최근 CMS 직원 접속지는 자동 차단하지 않는다', async () => {
    const { admin, calls } = fakeAdmin({ recent: 500 })
    const g = createGuard({ getAdmin: () => admin, getProtectedIps: async () => ['8.8.4.4'] })
    const v = await g.check(req({ path: '/.env' }))
    expect(calls.blocks).toHaveLength(0)
    expect(v.blocked).toBe(false)
  })
  it('자동 차단 스위치가 꺼져 있으면 차단하지 않는다', async () => {
    const { admin, calls } = fakeAdmin({ recent: 500, settings: { auto_block: false } })
    const g = createGuard({ getAdmin: () => admin })
    expect((await g.check(req({ path: '/.env' }))).blocked).toBe(false)
    expect(calls.blocks).toHaveLength(0)
  })
  it('제어문자·반쪽 이모지가 섞인 공격도 저장 가능한 글자로 기록한다', async () => {
    const { admin, calls } = fakeAdmin()
    const g = createGuard({ getAdmin: () => admin })
    await g.check(req({ search: '?q=<script>alert(1)</script>&z=%00', userAgent: 'sqlmap\u0000\ud83d' }))
    await g.report({ ip: '8.8.4.4', category: 'injection', signature: 'x', severity: 2, score: 1, detail: { a: { b: 'v\u0000' } } })
    expect(calls.inserts.length).toBe(2)
    expect(JSON.stringify(calls.inserts)).not.toMatch(/\\u0000|\\ud83d/)
    expect(JSON.stringify(calls.inserts)).toContain('<script>')
  })
  it('계약서·점검표 링크 값은 경로에서 가리고 기록한다', async () => {
    const { admin, calls } = fakeAdmin()
    const g = createGuard({ getAdmin: () => admin })
    const token = '0f8fad5b-d9cb-469f-a165-70867728950e'
    const paths = [`/contract/${token}`, `/api/contracts/${token}/sign`, `/issue-report/${token}`, `/%63ontract/${token}`, `/contract/signed`, `/products/${token}`]
    for (let i = 0; i < paths.length; i++) await g.check(req({ ip: `8.8.5.${i + 1}`, path: paths[i], userAgent: 'GPTBot' }))
    await vi.waitFor(() => expect(calls.inserts).toHaveLength(paths.length))
    expect(calls.inserts.map((r) => (r[0] as { path: string }).path)).toEqual(['/contract/***', '/api/contracts/***/sign', '/issue-report/***', '/contract/***', '/contract/signed', `/products/${token}`])
  })
  it('차단된 접속지의 평범한 요청은 주소 뒤쪽 내용을 남기지 않는다', async () => {
    const { admin, calls } = fakeAdmin({ blocked: [{ ip: '9.9.9.9', expiresAt: null }, { ip: '9.9.9.8', expiresAt: null }] })
    const g = createGuard({ getAdmin: () => admin })
    await g.check(req({ ip: '9.9.9.9', search: '?q=카메라' }))
    await g.check(req({ ip: '9.9.9.8', search: '?q=<script>alert(1)</script>' }))
    expect(JSON.stringify(calls.inserts[0])).not.toContain('카메라')
    expect(JSON.stringify(calls.inserts[1])).toContain('<script>')
  })
  it('전체 스위치가 꺼져 있으면 통과', async () => {
    const { admin, calls } = fakeAdmin({ blocked: [{ ip: '9.9.9.9', expiresAt: null }], settings: { enabled: false } })
    const g = createGuard({ getAdmin: () => admin })
    expect((await g.check(req({ ip: '9.9.9.9', path: '/.env' }))).blocked).toBe(false)
    expect(calls.inserts).toHaveLength(0)
  })
  it('DB 오류·관리자 클라이언트 없음은 통과(fail-open)', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const broken = { from: () => { throw new Error('db down') }, rpc: async () => ({ data: null, error: { message: 'x' } }) } as unknown as SupabaseClient
    expect((await createGuard({ getAdmin: () => broken }).check(req({ path: '/.env' }))).blocked).toBe(false)
    expect((await createGuard({ getAdmin: () => null }).check(req({ path: '/.env' }))).blocked).toBe(false)
    err.mockRestore()
  })
  it('같은 징후는 1분에 한 번만 기록', async () => {
    const { admin, calls } = fakeAdmin()
    const g = createGuard({ getAdmin: () => admin })
    await g.check(req({ path: '/.env' }))
    await g.check(req({ path: '/.env' }))
    expect(calls.inserts).toHaveLength(1)
  })
  it('report: 로그인 공격 이벤트 기록', async () => {
    const { admin, calls } = fakeAdmin({ recent: 0 })
    const g = createGuard({ getAdmin: () => admin })
    await g.report({ ip: '8.8.4.4', category: 'login_attack', signature: 'cms_login_failed', severity: 1, score: 8 })
    expect(calls.inserts).toHaveLength(1)
  })
  it('상태 조회가 멈춰도 요청을 오래 붙잡지 않는다(fail-open)', async () => {
    const hung = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: () => new Promise(() => {}) }) }) }), rpc: async () => ({ data: null, error: null }) } as unknown as SupabaseClient
    const g = createGuard({ getAdmin: () => hung, stateWaitMs: 50 })
    const t0 = Date.now()
    const v = await g.check(req({ path: '/' }))
    expect(v.blocked).toBe(false)
    expect(Date.now() - t0).toBeLessThan(1000)
  })
  it('서로 다른 IP 로 폭주해도 분당 DB 기록은 상한 이내', async () => {
    const { admin, calls } = fakeAdmin()
    const g = createGuard({ getAdmin: () => admin, maxPersistPerMin: 5 })
    for (let i = 0; i < 50; i++) await g.check(req({ ip: `8.8.${i}.1`, path: '/.env' }))
    expect(calls.inserts.length).toBeLessThanOrEqual(5)
  })
  it('IPv6 주소를 바꿔도 같은 /64 는 같은 접속지로 본다', async () => {
    const { admin, calls } = fakeAdmin({ recent: 500 })
    const g = createGuard({ getAdmin: () => admin })
    await g.check(req({ ip: '2001:db8:1:2::1', path: '/.env' }))
    expect((await g.check(req({ ip: '2001:db8:1:2:ffff::9', path: '/' }))).blocked).toBe(true)
    expect(calls.blocks[0]).toMatchObject({ p_ip: '2001:db8:1:2::' })
  })
  it('웹훅·크론 경로는 차단된 IP 라도 통과(서버 간 호출 보호)', async () => {
    const { admin } = fakeAdmin({ blocked: [{ ip: '9.9.9.9', expiresAt: null }] })
    const g = createGuard({ getAdmin: () => admin })
    expect((await g.check(req({ ip: '9.9.9.9', path: '/api/webhooks/toss' }))).blocked).toBe(false)
    expect((await g.check(req({ ip: '9.9.9.9', path: '/api/cron/dhero-sync' }))).blocked).toBe(false)
    expect((await g.check(req({ ip: '9.9.9.9', path: '/products' }))).blocked).toBe(true)
  })
  it('정적 파일을 많이 받아도 폭주로 보지 않는다(공유 IP·페이지당 다수 요청)', async () => {
    const { admin, calls } = fakeAdmin()
    const g = createGuard({ getAdmin: () => admin })
    for (let i = 0; i < 600; i++) await g.check(req({ path: `/_app/immutable/chunk-${i}.js` }))
    expect(calls.inserts).toHaveLength(0)
  })
  it('전체 요청 폭주는 관찰만(점수 5) — 단독으로 자동 차단되지 않는다', async () => {
    const { admin, calls } = fakeAdmin({ recent: 5 })
    const g = createGuard({ getAdmin: () => admin })
    let blocked = false
    for (let i = 0; i < 300; i++) blocked = (await g.check(req({ path: `/products/${i}` }))).blocked || blocked
    expect(blocked).toBe(false)
    expect(calls.blocks).toHaveLength(0)
  })
})

describe('createGuard — 긴급 경보 연결(onAlert)', () => {
  it('위험 등급(3) 징후는 경보를 부른다 — 접속지·유형 전달', async () => {
    const { admin } = fakeAdmin({ recent: 0 })
    const alerts: Array<Record<string, unknown>> = []
    const g = createGuard({ getAdmin: () => admin, onAlert: async (a) => { alerts.push({ ...a }) } })
    await g.check(req({ userAgent: 'sqlmap/1.7' }))
    expect(alerts).toHaveLength(1)
    expect(alerts[0]).toMatchObject({ ip: '8.8.4.4', reason: 'severe_event', category: 'scanner', signature: 'scanner_tool_ua' })
  })
  it('자동 차단이 발동하면 경보를 부른다(사유 auto_block), 점수가 모자란 주의 등급(2)은 부르지 않는다', async () => {
    const a = fakeAdmin({ recent: 120 })
    const alerts: Array<Record<string, unknown>> = []
    const g = createGuard({ getAdmin: () => a.admin, onAlert: async (x) => { alerts.push({ ...x }) } })
    await g.check(req({ path: '/.env' }))
    expect(alerts).toHaveLength(1)
    expect(alerts[0]).toMatchObject({ reason: 'auto_block', score: 120 })

    const b = fakeAdmin({ recent: 30 })
    const quiet: unknown[] = []
    const g2 = createGuard({ getAdmin: () => b.admin, onAlert: async (x) => { quiet.push(x) } })
    await g2.check(req({ path: '/wp-login.php' }))
    await g2.check(req({ userAgent: 'GPTBot/1.0' }))
    expect(quiet).toHaveLength(0)
  })
  it('같은 접속지는 1분 안에 경보 처리를 다시 부르지 않는다', async () => {
    const { admin } = fakeAdmin({ recent: 0 })
    let n = 0
    const g = createGuard({ getAdmin: () => admin, onAlert: async () => { n++ } })
    await g.check(req({ userAgent: 'sqlmap/1.7' }))
    await g.check(req({ path: '/x', search: '?q=1 union select 1,2' }))
    expect(n).toBe(1)
  })
  it('report(채팅 조작 위험 등급)도 경보를 부른다', async () => {
    const { admin } = fakeAdmin({ recent: 0 })
    const alerts: unknown[] = []
    const g = createGuard({ getAdmin: () => admin, onAlert: async (a) => { alerts.push(a) } })
    await g.report({ ip: '8.8.4.4', category: 'prompt_injection', signature: 'prompt_injection_high', severity: 3, score: 25 })
    expect(alerts).toHaveLength(1)
  })
  it('경보 처리가 실패하거나 멈춰도 검사 결과·응답 시간에 영향이 없다(fail-open)', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const a = fakeAdmin({ recent: 0 })
    const g = createGuard({ getAdmin: () => a.admin, onAlert: async () => { throw new Error('boom') } })
    expect((await g.check(req({ userAgent: 'sqlmap/1.7' }))).blocked).toBe(false)
    const b = fakeAdmin({ recent: 0 })
    const g2 = createGuard({ getAdmin: () => b.admin, onAlert: () => new Promise(() => {}), alertWaitMs: 50, recordWaitMs: 50 })
    const t0 = Date.now()
    expect((await g2.check(req({ userAgent: 'nikto/2.5' }))).blocked).toBe(false)
    expect(Date.now() - t0).toBeLessThan(1000)
    expect(b.calls.inserts).toHaveLength(1)
    err.mockRestore()
  })
  it('가벼운 징후 폭주로 기록 예산을 다 써도 위험 징후는 기록·자동 차단·경보된다(침묵 공격 방지)', async () => {
    const { admin, calls } = fakeAdmin({ recent: 0 })
    const alerts: unknown[] = []
    const g = createGuard({ getAdmin: () => admin, maxPersistPerMin: 5, onAlert: async (a) => { alerts.push(a) } })
    for (let i = 0; i < 30; i++) await g.check(req({ ip: `8.9.${i}.1`, path: '/api/x', userAgent: '' }))
    const before = calls.inserts.length
    expect(before).toBeLessThanOrEqual(5)
    await g.check(req({ ip: '8.8.4.4', userAgent: 'sqlmap/1.7' }))
    expect(calls.inserts.length).toBe(before + 1)
    expect(alerts).toHaveLength(1)
  })
})

describe('createGuard — 관제 작동 이상 알림(onHealthAlert)', () => {
  /** 설정 조회가 켜고 끌 수 있게 실패하는 가짜 DB */
  function flakyAdmin(state: { down: boolean }): SupabaseClient {
    const { admin } = fakeAdmin()
    const ok = admin as unknown as { from: (t: string) => unknown; rpc: unknown }
    return { from: (t: string) => { if (state.down) throw new Error('db down'); return ok.from(t) }, rpc: ok.rpc } as unknown as SupabaseClient
  }
  const setupHealth = (state: { down: boolean }) => {
    let t = 1_000_000
    const alerts: Array<{ failures: number; failingForMs: number }> = []
    const g = createGuard({ getAdmin: () => flakyAdmin(state), now: () => t, onHealthAlert: async (i) => { alerts.push(i) } })
    /** 상태 캐시(30초)가 지난 뒤 요청 1건 */
    const tick = async (ms = 31_000) => { t += ms; await g.check(req({})) }
    return { alerts, tick }
  }

  it('상태 조회 실패가 3분 넘게 이어지면 한 번 알린다 — 그 전에는 알리지 않는다', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const h = setupHealth({ down: true })
    for (let i = 0; i < 5; i++) await h.tick() // 첫 실패 뒤 124초
    expect(h.alerts).toHaveLength(0)
    await h.tick(); await h.tick() // 186초
    expect(h.alerts).toHaveLength(1)
    expect(h.alerts[0].failures).toBeGreaterThanOrEqual(3)
    expect(h.alerts[0].failingForMs).toBeGreaterThanOrEqual(180_000)
    for (let i = 0; i < 10; i++) await h.tick() // 계속 실패해도 1시간 안에는 다시 알리지 않는다
    expect(h.alerts).toHaveLength(1)
    err.mockRestore()
  })
  it('중간에 한 번이라도 성공하면 처음부터 다시 센다(일시 오류로는 알리지 않는다)', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const state = { down: true }
    const h = setupHealth(state)
    for (let i = 0; i < 5; i++) await h.tick()
    state.down = false
    await h.tick()
    state.down = true
    for (let i = 0; i < 5; i++) await h.tick()
    expect(h.alerts).toHaveLength(0)
    err.mockRestore()
  })
  it('실패가 1시간 넘게 이어지면 다시 알린다', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const h = setupHealth({ down: true })
    for (let i = 0; i < 7; i++) await h.tick()
    expect(h.alerts).toHaveLength(1)
    await h.tick(60 * 60_000)
    expect(h.alerts).toHaveLength(2)
    err.mockRestore()
  })
  it('알림 처리가 실패해도 요청은 통과한다(fail-open)', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    let t = 1_000_000
    let called = 0
    const g = createGuard({ getAdmin: () => flakyAdmin({ down: true }), now: () => t, onHealthAlert: async () => { called++; throw new Error('sms down') } })
    for (let i = 0; i < 8; i++) { t += 31_000; expect((await g.check(req({ path: '/.env' }))).blocked).toBe(false) }
    expect(called).toBe(1)
    err.mockRestore()
  })
  it('시간 기준을 넘겨도 연속 3회 실패 전에는 알리지 않는다', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    let t = 1_000_000
    let called = 0
    const g = createGuard({ getAdmin: () => flakyAdmin({ down: true }), now: () => t, healthAlertAfterMs: 0, onHealthAlert: async () => { called++ } })
    for (const want of [0, 0, 1]) { t += 31_000; await g.check(req({})); expect(called).toBe(want) }
    err.mockRestore()
  })
})
