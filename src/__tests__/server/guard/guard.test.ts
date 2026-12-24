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

  describe('함정 주소 — 즉시 차단', () => {
    it('점수 합계가 기준에 못 미쳐도 접촉한 그 요청부터 차단한다', async () => {
      const { admin, calls } = fakeAdmin({ recent: 0, settings: { block_threshold: 1000 } })
      const alerts: string[] = []
      const g = createGuard({ getAdmin: () => admin, onAlert: async (a) => { alerts.push(`${a.reason}:${a.signature}`) } })
      const v = await g.check(req({ path: '/backup-admin/users.sql' }))
      expect(v.blocked).toBe(true)
      expect(calls.blocks).toHaveLength(1)
      expect(calls.blocks[0]).toMatchObject({ p_ip: '8.8.4.4', p_source: 'auto', p_minutes: 60 })
      expect((calls.inserts[0] as Array<{ signature: string }>).map((r) => r.signature)).toContain('decoy_trap_path')
      expect(alerts).toEqual(['auto_block:decoy_trap_path'])
      expect((await g.check(req({ path: '/products' }))).blocked).toBe(true)
      expect(calls.blocks).toHaveLength(1)
    })
    it('예외 접속지·직원 접속지·자동 차단 꺼짐이면 기록만 하고 막지 않는다', async () => {
      const staff = fakeAdmin()
      const g1 = createGuard({ getAdmin: () => staff.admin, getProtectedIps: async () => ['8.8.4.4'] })
      expect((await g1.check(req({ path: '/internal-api' }))).blocked).toBe(false)
      expect(staff.calls.inserts).toHaveLength(1)
      expect(staff.calls.blocks).toHaveLength(0)

      const off = fakeAdmin({ settings: { auto_block: false } })
      const g2 = createGuard({ getAdmin: () => off.admin })
      expect((await g2.check(req({ path: '/internal-api' }))).blocked).toBe(false)
      expect(off.calls.blocks).toHaveLength(0)

      const allow = fakeAdmin({ settings: { allow_ips: ['8.8.4.4'] } })
      const g3 = createGuard({ getAdmin: () => allow.admin })
      expect((await g3.check(req({ path: '/internal-api' }))).blocked).toBe(false)
      expect(allow.calls.inserts).toHaveLength(0)
    })
    it('함정 스위치를 끄면 함정으로 보지 않는다', async () => {
      const { admin, calls } = fakeAdmin()
      const withSwitch = { ...admin, from: (t: string) => (t === 'security_learning_settings'
        ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { decoy_enabled: false, collect_enabled: true, learn_enabled: true }, error: null }) }) }) }
        : (admin as unknown as { from: (t: string) => unknown }).from(t)) } as unknown as SupabaseClient
      const g = createGuard({ getAdmin: () => withSwitch })
      expect((await g.check(req({ path: '/admin-export' }))).blocked).toBe(false)
      expect(calls.blocks).toHaveLength(0)
      expect(g.getLearningSnapshot()).toMatchObject({ decoy: false, collect: true, learn: true, respond: false, mode: 'observe' })
    })
    it('스위치 표를 읽지 못해도 기존 관제는 그대로 돌고, 함정만 켜진 기본값을 쓴다', async () => {
      const { admin, calls } = fakeAdmin({ recent: 120 })
      const g = createGuard({ getAdmin: () => admin })
      expect((await g.check(req({ path: '/.env' }))).blocked).toBe(true)
      expect(calls.blocks).toHaveLength(1)
      expect(g.getLearningSnapshot()).toMatchObject({ decoy: true, collect: false, learn: false, respond: false, mode: 'observe' })
    })
    it('브라우저가 끌려온 접촉(다른 사이트의 그림·링크)은 몇 번이어도 막지 않고 기록만 한다', async () => {
      const { admin, calls } = fakeAdmin({ recent: 0 })
      const g = createGuard({ getAdmin: () => admin })
      for (let i = 0; i < 30; i++) expect((await g.check({ ...req({ path: `/backup-admin/${i}.png` }), secFetchSite: 'cross-site', hasReferer: true })).blocked).toBe(false)
      expect(calls.blocks).toHaveLength(0)
      const rows = (calls.inserts as Array<Array<{ signature: string; score: number }>>).flat()
      expect(rows.length).toBeGreaterThan(0)
      expect(rows.every((r) => r.signature === 'decoy_trap_referred' && r.score === 0)).toBe(true)
      expect((await g.check(req({ path: '/products' }))).blocked).toBe(false)
    })
    it('꺼 둔 함정 스위치는 스위치 표를 잠깐 못 읽어도 다시 켜지지 않는다', async () => {
      const { admin, calls } = fakeAdmin()
      let fail = false
      let t = 1_700_000_000_000
      const withSwitch = { ...admin, from: (tb: string) => (tb === 'security_learning_settings'
        ? { select: () => ({ eq: () => ({ maybeSingle: async () => (fail ? { data: null, error: { message: 'down' } } : { data: { decoy_enabled: false, collect_enabled: false, learn_enabled: false }, error: null }) }) }) }
        : (admin as unknown as { from: (t: string) => unknown }).from(tb)) } as unknown as SupabaseClient
      const g = createGuard({ getAdmin: () => withSwitch, now: () => t })
      await g.check(req({ path: '/products' }))
      expect(g.getLearningSnapshot().decoy).toBe(false)
      fail = true
      t += 61_000
      expect((await g.check(req({ path: '/admin-export' }))).blocked).toBe(false)
      expect(g.getLearningSnapshot().decoy).toBe(false)
      expect(calls.blocks).toHaveLength(0)
    })
    it('함정 목록을 비우면 쓰지 않는다', async () => {
      const { admin, calls } = fakeAdmin()
      const g = createGuard({ getAdmin: () => admin, decoyPaths: [] })
      expect((await g.check(req({ path: '/backup-admin' }))).blocked).toBe(false)
      expect(calls.inserts).toHaveLength(0)
    })
  })

  describe('방문 요약 수집(observe)', () => {
    const learningOn = (admin: SupabaseClient, collect = true): SupabaseClient => ({ ...admin, from: (t: string) => (t === 'security_learning_settings'
      ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { decoy_enabled: true, collect_enabled: collect, learn_enabled: true }, error: null }) }) }) }
      : (admin as unknown as { from: (t: string) => unknown }).from(t)) } as unknown as SupabaseClient)
    function setup(collect = true, extra: Record<string, unknown> = {}) {
      let t = 1_800_000_000_000
      const flushed: Array<Array<{ visitor: string; requests: number }>> = []
      const { admin } = fakeAdmin(extra)
      const g = createGuard({ getAdmin: () => learningOn(admin, collect), now: () => t, visitHash: (ip) => `h:${ip}`, onVisitFlush: (rows) => { flushed.push(rows) }, getProtectedIps: async () => ['7.7.7.7'] })
      return { g, flushed, tick: (ms: number) => { t += ms } }
    }
    it('손님 요청만 세고, 내보낼 때가 되면 호스트에 넘긴다', async () => {
      const { g, flushed, tick } = setup()
      await g.check(req({}))
      g.observe(req({ path: '/products' }), 200, false)
      g.observe(req({ path: '/cms/set/security' }), 303, false) // 관리자 화면(로그인 전 — 로그인 화면으로 돌려보냄)
      g.observe(req({ path: '/_app/immutable/x.js' }), 200, false) // 정적 파일
      g.observe(req({ path: '/api/webhooks/toss' }), 200, false) // 서버 간 호출
      g.observe(req({ ip: '127.0.0.1', path: '/products' }), 200, false) // 사설 주소
      expect(flushed).toHaveLength(0)
      tick(61_000)
      g.observe(req({ path: '/cart' }), 200, false)
      expect(flushed).toHaveLength(1)
      expect(flushed[0]).toHaveLength(1)
      expect(flushed[0][0]).toMatchObject({ visitor: 'h:8.8.4.4', requests: 2 })
    })
    it('관리 화면·관리 기능을 실제로 연 접속지는 직원으로 표시한다(요청은 그대로 센다)', async () => {
      const { g, flushed, tick } = setup()
      await g.check(req({}))
      g.observe(req({ path: '/products' }), 200, false)
      g.observe(req({ path: '/cms/rental' }), 200, false)
      g.observe(req({ path: '/api/chat/sessions' }), 200, false) // 관리 화면이 부르는 일반 기능 — 세되 직원 표시가 붙는다
      g.observe(req({ ip: '8.8.8.8', path: '/api/cms/customers' }), 200, false)
      g.observe(req({ ip: '9.9.9.9', path: '/products' }), 200, false)
      tick(61_000)
      g.observe(req({ ip: '9.9.9.9', path: '/cart' }), 200, false)
      const rows = flushed.flat() as Array<{ visitor: string; requests: number; staff?: boolean }>
      expect(rows.find((r) => r.visitor === 'h:8.8.4.4')).toMatchObject({ requests: 2, staff: true })
      expect(rows.find((r) => r.visitor === 'h:8.8.8.8')).toMatchObject({ requests: 0, staff: true })
      expect(rows.find((r) => r.visitor === 'h:9.9.9.9')).toMatchObject({ requests: 2, staff: false })
    })
    it('로그인 화면·로그인 전 돌려보냄·거절 응답·화면 데이터 요청은 직원 표시를 만들지 않는다', async () => {
      const { g, flushed, tick } = setup()
      await g.check(req({}))
      g.observe(req({ path: '/cms/login' }), 200, false)
      g.observe(req({ path: '/cms' }), 303, false)
      g.observe(req({ path: '/api/cms/customers' }), 401, false)
      g.observe(req({ path: '/api/cms/customers' }), 403, false)
      g.observe(req({ path: '/cms/rental/__data.json' }), 200, false) // 로그인 전에도 200 으로 '돌려보냄' 내용이 온다
      // 실제 서버에서는 화면 데이터 요청의 주소에서 '/__data.json' 이 떼어져 온다 — 호스트가 알려 주는 표시(dataRequest)로 가린다
      g.observe({ ...req({ path: '/cms/rental' }), dataRequest: true }, 200, false)
      g.observe({ ...req({ path: '/cms/set/security' }), dataRequest: true }, 200, false)
      // 화면을 열지 않고도 정상 응답이 나가는 요청 방식(허용 방식 문의 등)은 '열렸다'로 보지 않는다
      g.observe(req({ path: '/cms', method: 'OPTIONS' }), 204, false)
      g.observe(req({ path: '/cms/set/security', method: 'OPTIONS' }), 200, false)
      g.observe(req({ path: '/cms/rental', method: 'TRACE' }), 200, false)
      g.observe(req({ path: '/cms/rental', method: 'options' }), 204, false)
      g.observe(req({ path: '/cmsx' }), 200, false) // 이름만 비슷한 일반 주소
      tick(61_000)
      g.observe(req({ path: '/cart' }), 200, false)
      const rows = flushed.flat() as Array<{ visitor: string; requests: number; staff?: boolean }>
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ visitor: 'h:8.8.4.4', requests: 2, staff: false })
    })
    it('수집 스위치가 꺼져 있거나(표 없음 포함) 해시가 없으면 세지 않는다', async () => {
      const off = setup(false)
      await off.g.check(req({}))
      off.g.observe(req({}), 200, false)
      off.tick(61_000)
      off.g.observe(req({}), 200, false)
      expect(off.flushed).toHaveLength(0)

      const { admin } = fakeAdmin()
      const noHash = createGuard({ getAdmin: () => learningOn(admin) })
      await noHash.check(req({}))
      expect(() => noHash.observe(req({}), 200, false)).not.toThrow()
    })
    it('직원 접속지는 세지 않는다(차단 판단 때 직원 목록을 읽은 뒤)', async () => {
      const { g, flushed, tick } = setup(true, { recent: 500 })
      await g.check(req({ ip: '7.7.7.7', path: '/.env' })) // 직원 목록을 읽게 한다
      g.observe(req({ ip: '7.7.7.7', path: '/products' }), 200, false)
      tick(61_000)
      g.observe(req({ ip: '7.7.7.7', path: '/products' }), 200, false)
      expect(flushed).toHaveLength(0)
    })
    it('넘기는 쪽이 던져도 요청에는 영향이 없다', async () => {
      let t = 1_800_000_000_000
      const { admin } = fakeAdmin()
      const g = createGuard({ getAdmin: () => learningOn(admin), now: () => t, visitHash: (ip) => ip, onVisitFlush: () => { throw new Error('boom') } })
      vi.spyOn(console, 'error').mockImplementation(() => {})
      await g.check(req({}))
      g.observe(req({}), 200, false)
      t += 61_000
      expect(() => g.observe(req({}), 200, false)).not.toThrow()
    })
  })
})

describe('createGuard — 행동 판별 대응(관찰만 → 속도 제한 → 승인 뒤 차단)', () => {
  const range = (p50: number, p99: number) => ({ p50, p99 })
  const BEHAVIOR = { v: 1, buckets: 3000, visitors: 400, days: 14, ranges: {
    requests: range(20, 60), no_page_ratio: range(0.3, 0.5), not_found_ratio: range(0, 0.05), seq_ratio: range(0, 0.05), search_variety: range(1, 6), ua_changes: range(0, 1), steadiness: range(0, 0.4),
  } }
  const T0 = Date.UTC(2026, 11, 21, 3, 0, 0)

  function setup(mode: 'observe' | 'soft' | 'block', over: { respond?: boolean; staff?: string[]; modelDay?: string; autoBlock?: boolean; exempt?: string[] } = {}) {
    const base = fakeAdmin({ settings: { auto_block: over.autoBlock ?? true } })
    const modeCalls: Array<Record<string, unknown>> = []
    let t = T0
    const admin = {
      from: (table: string) => {
        if (table === 'security_learning_settings') return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { decoy_enabled: true, collect_enabled: true, learn_enabled: true, respond_enabled: over.respond ?? true, response_mode: mode, block_requested_at: null, mode_changed_at: null, mode_reason: null }, error: null }) }) }) }
        if (table === 'security_learn_models') return { select: () => ({ eq: () => ({ is: () => ({ order: () => ({ limit: () => ({ maybeSingle: async () => ({ data: { day: over.modelDay ?? '2026-12-20', behavior: BEHAVIOR }, error: null }) }) }) }) }) }) }
        return (base.admin as unknown as { from: (t: string) => unknown }).from(table)
      },
      rpc: async (name: string, args: Record<string, unknown>) => {
        if (name === 'security_learning_set_mode') { modeCalls.push(args); return { data: args.p_mode, error: null } }
        return (base.admin as unknown as { rpc: (n: string, a: Record<string, unknown>) => Promise<unknown> }).rpc(name, args)
      },
    } as unknown as SupabaseClient
    const g = createGuard({ getAdmin: () => admin, now: () => t, visitHash: (ip) => `h-${ip}`, onVisitFlush: () => undefined, getProtectedIps: async () => over.staff ?? [], learnedExemptPrefixes: over.exempt })
    /** 화면 없이 기능 주소를 번호 순서대로 0.2초마다 부르는 자동화 방문 */
    const crawl = async (ip: string, n: number): Promise<void> => {
      for (let i = 0; i < n; i++) {
        t += 200
        g.observe(req({ ip, path: `/api/products/${1000 + i}` }), 200, false)
      }
    }
    const ready = async (): Promise<void> => {
      await g.check(req({ ip: '8.8.8.8', path: '/products' }))
      await new Promise((r) => setTimeout(r, 0))
    }
    const signatures = (): string[] => (base.calls.inserts.flat() as Array<{ signature: string }>).map((r) => r.signature)
    return { g, crawl, ready, calls: base.calls, modeCalls, signatures, tick: (ms: number) => { t += ms } }
  }

  it('관찰만 단계 — 의심 접속지를 기록만 하고 요청은 그대로 통과한다', async () => {
    const s = setup('observe')
    await s.ready()
    await s.crawl('8.8.4.4', 200)
    const v = await s.g.check(req({ path: '/api/products/1' }))
    expect(v).toMatchObject({ blocked: false })
    expect(v.throttled).toBeUndefined()
    expect(v.detections.map((d) => d.signature)).toEqual(['learned_suspect'])
    expect(v.detections[0]).toMatchObject({ score: 0, severity: 1 })
    for (let i = 0; i < 100; i++) expect((await s.g.check(req({ path: '/api/products/1' }))).throttled).toBeUndefined()
    expect(s.calls.blocks).toHaveLength(0)
  })
  it('평범한 방문은 어느 단계에서도 걸리지 않는다', async () => {
    const s = setup('block')
    await s.ready()
    for (let i = 0; i < 30; i++) { s.tick(7000 + (i % 5) * 3000); s.g.observe(req({ path: i % 3 === 0 ? '/products' : `/products/item-${i % 4}` }), 200, false) }
    const v = await s.g.check(req({ path: '/products' }))
    expect(v).toEqual({ blocked: false, detections: [] })
  })
  it('속도 제한 단계 — 10초에 정해진 수까지는 통과, 넘으면 429 대상이 되고 시간이 지나면 다시 통과한다(차단 없음)', async () => {
    const s = setup('soft')
    await s.ready()
    await s.crawl('8.8.4.4', 200)
    const verdicts = []
    for (let i = 0; i < 25; i++) verdicts.push(await s.g.check(req({ path: '/api/products/1' })))
    expect(verdicts.slice(0, 20).every((v) => !v.blocked && !v.throttled)).toBe(true)
    // 다시 시도할 시각은 늘 같은 값(남은 창 길이를 알려 주지 않는다)
    expect(verdicts.slice(20).every((v) => !v.blocked && v.throttled?.retryAfterSec === 10)).toBe(true)
    expect(verdicts[24].detections.map((d) => d.signature)).toEqual(['learned_throttle'])
    s.tick(11_000)
    expect((await s.g.check(req({ path: '/api/products/1' }))).throttled).toBeUndefined()
    expect(s.calls.blocks).toHaveLength(0)
    // 다른 접속지는 영향받지 않는다
    expect((await s.g.check(req({ ip: '8.8.8.8', path: '/products' }))).detections).toHaveLength(0)
  })
  it('속도 제한 단계 — 공격 징후가 함께 잡혀도 학습 점수로는 즉시 차단하지 않는다', async () => {
    const s = setup('soft')
    await s.ready()
    await s.crawl('8.8.4.4', 200)
    const v = await s.g.check(req({ path: '/.env' }))
    expect(v.blocked).toBe(false)
    expect(s.signatures()).not.toContain('learned_block')
  })
  it('자동 차단 단계(승인 뒤) — 의심 접속지에서 공격 징후가 함께 잡힐 때만 차단한다', async () => {
    const s = setup('block')
    await s.ready()
    await s.crawl('8.8.4.4', 200)
    // 학습 점수만으로는 차단하지 않는다
    expect((await s.g.check(req({ path: '/api/products/1' }))).blocked).toBe(false)
    expect(s.calls.blocks).toHaveLength(0)
    const v = await s.g.check(req({ path: '/.env' }))
    expect(v.blocked).toBe(true)
    expect(s.calls.blocks).toHaveLength(1)
    expect(s.calls.blocks[0]).toMatchObject({ p_ip: '8.8.4.4', p_source: 'auto', p_minutes: 60 })
    expect(String(s.calls.blocks[0].p_reason)).toContain('자동화 행동 의심')
  })
  it('자동 차단 단계 — 다른 사이트가 유도한 요청·의심 없는 접속지의 징후·자동 차단 스위치 꺼짐은 즉시 차단하지 않는다', async () => {
    const s = setup('block')
    await s.ready()
    await s.crawl('8.8.4.4', 200)
    expect((await s.g.check({ ...req({ path: '/.env' }), secFetchSite: 'cross-site' })).blocked).toBe(false)
    expect((await s.g.check(req({ ip: '8.8.8.8', path: '/.env' }))).blocked).toBe(false)
    expect(s.calls.blocks).toHaveLength(0)
    const off = setup('block', { autoBlock: false })
    await off.ready()
    await off.crawl('8.8.4.4', 200)
    expect((await off.g.check(req({ path: '/.env' }))).blocked).toBe(false)
    expect(off.calls.blocks).toHaveLength(0)
  })
  it('직원 접속지는 수집·속도 제한·차단 대상에서 빠진다', async () => {
    const s = setup('soft', { staff: ['8.8.4.4'] })
    await s.ready()
    await s.crawl('8.8.4.4', 200)
    for (let i = 0; i < 40; i++) expect(await s.g.check(req({ path: '/api/products/1' }))).toEqual({ blocked: false, detections: [] })
  })
  it('자동 조정 스위치가 꺼져 있거나 배운 범위가 오래됐으면 대응하지 않는다', async () => {
    const off = setup('soft', { respond: false })
    await off.ready()
    await off.crawl('8.8.4.4', 200)
    for (let i = 0; i < 40; i++) expect((await off.g.check(req({ path: '/api/products/1' }))).throttled).toBeUndefined()
    const stale = setup('soft', { modelDay: '2026-12-10' })
    await stale.ready()
    await stale.crawl('8.8.4.4', 200)
    for (let i = 0; i < 40; i++) expect(await stale.g.check(req({ path: '/api/products/1' }))).toEqual({ blocked: false, detections: [] })
  })
  it('비상 방어 — 학습 자동 대응을 꺼 두었으면 비상 방어 중에도 학습 의심만으로 속도 제한을 걸지 않는다', async () => {
    const off = setup('soft', { respond: false })
    await off.ready()
    await off.crawl('8.8.4.4', 200)
    await off.ready() // 상태를 다시 읽힌 뒤에 켠다(다시 읽으면 화면에서 켠 값이 DB 값으로 바뀐다)
    off.g.setEmergencyUntil(T0 + 60 * 60_000)
    for (let i = 0; i < 40; i++) expect((await off.g.check(req({ path: '/api/products/1' }))).throttled).toBeUndefined()
    // 스위치를 켜 둔 '관찰만' 단계는 비상 방어 중 속도 제한까지 올라간다
    const on = setup('observe')
    await on.ready()
    await on.crawl('8.8.4.4', 200)
    await on.ready() // 상태를 다시 읽힌 뒤에 켠다(다시 읽으면 화면에서 켠 값이 DB 값으로 바뀐다)
    on.g.setEmergencyUntil(T0 + 60 * 60_000)
    const seen = []
    for (let i = 0; i < 25; i++) seen.push(await on.g.check(req({ path: '/api/products/1' })))
    expect(seen[24].throttled?.retryAfterSec).toBe(10)
  })
  it('다른 사이트가 불러온 요청은 손님 행동으로 세지 않고, 속도 제한도 걸지 않는다(남이 유도해 손님을 걸리게 만들 수 없다)', async () => {
    const s = setup('soft')
    await s.ready()
    // 남의 페이지가 손님 브라우저로 우리 주소를 번호 순서대로 200번 부르게 해도
    for (let i = 0; i < 200; i++) { s.tick(200); s.g.observe({ ...req({ path: `/api/products/${1000 + i}` }), secFetchSite: 'cross-site' }, 200, false) }
    for (let i = 0; i < 40; i++) expect(await s.g.check(req({ path: '/products' }))).toEqual({ blocked: false, detections: [] })
    // 이미 의심인 접속지여도 다른 사이트가 불러온 요청은 한도에 세지 않는다
    await s.crawl('8.8.4.4', 200)
    for (let i = 0; i < 60; i++) expect((await s.g.check({ ...req({ path: '/api/products/1' }), secFetchSite: 'cross-site' })).throttled).toBeUndefined()
    for (let i = 0; i < 20; i++) expect((await s.g.check(req({ path: '/api/products/1' }))).throttled).toBeUndefined()
  })
  it('정해 둔 주소(관리자 화면·기능, 결제·서명 등)는 배우지도 않고 의심 접속지여도 막지 않는다', async () => {
    const s = setup('soft', { exempt: ['/cms', '/api/cms', '/checkout', '/api/checkout'] })
    await s.ready()
    // 직원이 관리자 기능을 아무리 많이 불러도 의심이 되지 않는다
    for (let i = 0; i < 300; i++) { s.tick(200); s.g.observe(req({ ip: '7.7.7.7', path: `/api/cms/rentals/${1000 + i}` }), 200, false) }
    for (let i = 0; i < 40; i++) expect(await s.g.check(req({ ip: '7.7.7.7', path: '/api/cms/rentals/1' }))).toEqual({ blocked: false, detections: [] })
    // 의심 접속지가 한도를 다 쓴 뒤에도 결제 주소는 통과한다
    await s.crawl('8.8.4.4', 200)
    for (let i = 0; i < 30; i++) await s.g.check(req({ path: '/api/products/1' }))
    expect((await s.g.check(req({ path: '/api/products/1' }))).throttled).toBeDefined()
    expect(await s.g.check(req({ path: '/checkout/pay/abc/result' }))).toEqual({ blocked: false, detections: [] })
    expect(await s.g.check(req({ path: '/api/checkout/pay-start' }))).toEqual({ blocked: false, detections: [] })
    // 앞머리만 같은 다른 주소는 해당하지 않는다
    expect((await s.g.check(req({ path: '/checkout-guide' }))).throttled).toBeDefined()
  })
  it('속도 제한은 읽기 요청에만 건다 — 저장·결제처럼 한 번에 끝나야 하는 요청은 막지 않는다', async () => {
    const s = setup('soft')
    await s.ready()
    await s.crawl('8.8.4.4', 200)
    for (let i = 0; i < 30; i++) await s.g.check(req({ path: '/api/products/1' }))
    expect((await s.g.check(req({ path: '/api/products/1' }))).throttled).toBeDefined()
    const post = await s.g.check(req({ method: 'POST', path: '/api/cart' }))
    expect(post.throttled).toBeUndefined()
    expect(post.blocked).toBe(false)
  })
  it('자동 차단 단계 — 요청량 징후(폭주)는 차단 근거가 아니다', async () => {
    const s = setup('block')
    await s.ready()
    await s.crawl('8.8.4.4', 200)
    // 검색을 한도 넘게 불러 폭주 징후가 붙어도 학습 차단은 일어나지 않는다
    let burst = false
    for (let i = 0; i < 130; i++) {
      const v = await s.g.check(req({ path: '/api/search', search: `?q=k${i}` }))
      if (v.detections.some((d) => d.signature.startsWith('burst_'))) burst = true
      expect(v.detections.map((d) => d.signature)).not.toContain('learned_block')
    }
    expect(burst).toBe(true)
    expect(s.signatures()).not.toContain('learned_block')
  })
  it('자동 차단 단계 — 다른 페이지에서 넘어온 표식 없는 요청(옛 브라우저의 끼워 넣은 이미지 등)은 근거가 아니다', async () => {
    const s = setup('block')
    await s.ready()
    await s.crawl('8.8.4.4', 200)
    expect((await s.g.check({ ...req({ path: '/.env' }), hasReferer: true })).blocked).toBe(false)
    expect((await s.g.check({ ...req({ path: '/.env' }), secFetchSite: 'same-site' })).blocked).toBe(false)
    expect(s.signatures()).not.toContain('learned_block')
    // 브라우저가 스스로 보낸 요청은 근거가 된다
    expect((await s.g.check({ ...req({ path: '/.env' }), secFetchSite: 'none' })).blocked).toBe(true)
  })
  it('학습 대응 기록에는 주소를 첫 구간만 남긴다(뒤쪽의 일회용 값을 남기지 않는다)', async () => {
    const s = setup('observe')
    await s.ready()
    await s.crawl('8.8.4.4', 200)
    await s.g.check(req({ path: '/issue-report/secret-token-123' }))
    await new Promise((r) => setTimeout(r, 0))
    const rows = (s.calls.inserts.flat() as Array<{ signature: string; path: string }>).filter((r) => r.signature === 'learned_suspect')
    expect(rows.length).toBeGreaterThan(0)
    for (const r of rows) expect(r.path).toBe('/issue-report/*')
  })
  it('안전 차단기 — 한꺼번에 너무 많은 접속지가 걸리면 스스로 관찰만으로 내리고 저장된 단계도 내린다', async () => {
    const s = setup('soft')
    await s.ready()
    const ips = Array.from({ length: 17 }, (_, i) => `9.9.${i}.1`)
    for (const ip of ips) await s.crawl(ip, 60)
    let throttled = 0
    for (const ip of ips) for (let i = 0; i < 22; i++) if ((await s.g.check(req({ ip, path: '/api/products/1' }))).throttled) throttled++
    expect(throttled).toBeLessThanOrEqual(15 * 2)
    expect(s.modeCalls).toEqual([{ p_mode: 'observe', p_reason: 'breaker', p_by: null, p_request_block: false }])
    expect(s.signatures()).toContain('learned_breaker')
    // 차단기가 내려간 뒤에는 기록만
    for (let i = 0; i < 30; i++) expect((await s.g.check(req({ ip: ips[0], path: '/api/products/1' }))).throttled).toBeUndefined()
  })
})

