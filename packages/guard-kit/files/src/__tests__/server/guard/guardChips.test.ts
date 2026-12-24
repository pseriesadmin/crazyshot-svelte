import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createGuard } from '$lib/server/guard/guard'
import type { ChipStatRow } from '$lib/server/guard/chips'

/**
 * 관제 ↔ 필터 칩 연결 (자가 고도화 1단계)
 *
 * 완료기준:
 *   정상동작: 시험 칩은 걸린 횟수만 모으고, 적용 칩은 점수 기록 또는 속도 제한으로 반영된다. 스위치를 끄면 전부 무시한다.
 *   막아야할것: 칩으로 직접 차단, 보호 대상(직원·결제·서명·인증·관리자 주소·남이 유도한 요청·정상 표시 접속지)에 칩 대응,
 *              칩 읽기 실패로 요청이 실패하거나 기존 탐지가 멈추는 것.
 */

const CHIP = '11111111-2222-4333-8444-555555555555'
const chipRow = (o: Record<string, unknown> = {}) => ({ id: CHIP, status: 'active', action: 'score', score: 10, category: 'probe', cond: { pathPrefix: '/old-admin' }, ...o })

interface Opts { chips?: unknown[] | 'error'; chipsEnabled?: boolean | 'error'; normalIps?: string[]; recent?: number | 'sum'; blockedIps?: string[]; emergency?: boolean; settingsError?: boolean; collect?: boolean }
interface Calls { inserts: Array<Array<Record<string, unknown>>>; blocks: Array<Record<string, unknown>>; chipReads: number; offs: Array<Record<string, unknown>> }

function fakeAdmin(opts: Opts = {}): { admin: SupabaseClient; calls: Calls } {
  const calls: Calls = { inserts: [], blocks: [], chipReads: 0, offs: [] }
  const learningRow = { decoy_enabled: false, collect_enabled: opts.collect ?? false, learn_enabled: false, respond_enabled: false, response_mode: 'observe', block_requested_at: null, mode_changed_at: null, mode_reason: null, emergency_until: opts.emergency ? '2099-01-01T00:00:00.000Z' : null, chips_enabled: opts.chipsEnabled ?? true }
  const from = (table: string) => {
    if (table === 'security_guard_settings') return { select: () => ({ eq: () => ({ maybeSingle: async () => (opts.settingsError ? { data: null, error: { message: 'down' } } : { data: { enabled: true, auto_block: true, block_threshold: 100, window_minutes: 10, block_minutes: 60, allow_ips: [] }, error: null }) }) }) }
    if (table === 'security_blocked_ips') return { select: () => ({ is: () => ({ order: () => ({ limit: async () => ({ data: (opts.blockedIps ?? []).map((ip) => ({ ip_address: ip, expires_at: null })), error: null }) }) }) }) }
    if (table === 'security_events') return { insert: async (rows: Array<Record<string, unknown>>) => { calls.inserts.push(rows); return { error: null } } }
    if (table === 'security_learning_settings') {
      return { select: (cols: string) => ({ eq: () => ({ maybeSingle: async () => (cols === 'chips_enabled' && opts.chipsEnabled === 'error' ? { data: null, error: { message: 'column does not exist' } } : { data: { ...learningRow, chips_enabled: opts.chipsEnabled ?? true }, error: null }) }) }) }
    }
    if (table === 'security_ip_controls') {
      const rows = (opts.normalIps ?? []).map((ip) => ({ ip_address: ip, kind: 'normal', reason: null, created_at: '2026-12-23T00:00:00.000Z', expires_at: '2099-01-01T00:00:00.000Z' }))
      return { select: () => ({ is: () => ({ order: () => ({ limit: async () => ({ data: rows, error: null }) }) }) }) }
    }
    if (table === 'security_filter_chips') {
      // 실제 DB 처럼 요청한 칸만 돌려준다 — 조회에서 칸을 빼먹으면 시험이 잡는다
      const pick = (cols: string) => (opts.chips === 'error' ? [] : opts.chips ?? []).map((r) => (r && typeof r === 'object' ? Object.fromEntries(Object.entries(r).filter(([k]) => cols.split(',').includes(k))) : r))
      return { select: (cols: string) => ({ in: () => ({ order: () => ({ limit: async () => { calls.chipReads++; return opts.chips === 'error' ? { data: null, error: { message: 'relation does not exist' } } : { data: pick(cols), error: null } } }) }) }) }
    }
    throw new Error('unexpected table ' + table)
  }
  const rpc = async (name: string, args: Record<string, unknown>) => {
    if (name === 'security_recent_score') {
      const sum = calls.inserts.flat().filter((r) => r.ip_address === args.p_ip).reduce((s, r) => s + Number(r.score), 0)
      return { data: opts.recent === 'sum' ? sum : opts.recent ?? 0, error: null }
    }
    if (name === 'security_block_ip') { calls.blocks.push(args); return { data: null, error: null } }
    if (name === 'security_chip_auto_off') { calls.offs.push(args); return { data: 'off', error: null } }
    return { data: null, error: { message: 'unexpected rpc' } }
  }
  return { admin: { from, rpc } as unknown as SupabaseClient, calls }
}

const req = (o: Record<string, unknown> = {}) => ({ ip: '8.8.4.4', method: 'GET', path: '/old-admin', search: '', userAgent: 'Mozilla/5.0 Chrome/120', ...o })
const settle = () => new Promise<void>((r) => setTimeout(r, 0))
const signatures = (calls: Calls): string[] => calls.inserts.flat().map((r) => String(r.signature))

function setup(opts: Opts = {}, extra: Record<string, unknown> = {}) {
  const { admin, calls } = fakeAdmin(opts)
  let t = 1_800_000_000_000
  const flushed: ChipStatRow[][] = []
  const g = createGuard({ getAdmin: () => admin, now: () => t, visitHash: (ip) => `hash-${ip}`, onChipFlush: (rows) => flushed.push(rows), ...extra })
  return { g, calls, flushed, tick: (ms: number) => { t += ms } }
}

describe('관제 ↔ 필터 칩', () => {
  it('적용 칩(점수)에 걸리면 칩 이름의 가벼운 징후로 기록한다 — 기록 점수는 0, 차단하지 않는다', async () => {
    const { g, calls } = setup({ chips: [chipRow({ score: 30 })], recent: 'sum' })
    const v = await g.check(req())
    await settle()
    expect(v.blocked).toBe(false)
    expect(v.throttled).toBeUndefined()
    expect(v.detections).toEqual([{ category: 'probe', signature: `chip_${CHIP}`, severity: 1, score: 0, detail: { chip: CHIP, points: 30 } }])
    expect(signatures(calls)).toEqual([`chip_${CHIP}`])
    // 칩 기록은 평범한 손님 요청에도 남는다 — 주소는 첫 구간만
    expect(calls.inserts.flat()[0]).toMatchObject({ score: 0, severity: 1 })
    expect(JSON.stringify(calls.inserts.flat()[0])).not.toContain('/old-admin/secret')
    expect(calls.blocks).toHaveLength(0)
    expect((await g.check(req({ path: '/shop' }))).detections).toEqual([])
  })
  it('칩 기록의 주소는 첫 구간만 남긴다', async () => {
    const { g, calls } = setup({ chips: [chipRow({ score: 5 })] })
    expect((await g.check(req({ path: '/old-admin/secret/abc123' }))).detections[0]).toMatchObject({ severity: 1, score: 0, detail: { points: 5 } })
    await settle()
    expect(JSON.stringify(calls.inserts)).not.toContain('abc123')
  })
  it('시험 칩은 기록·대응 없이 성적만 모은다', async () => {
    const { g, calls, flushed, tick } = setup({ chips: [chipRow({ status: 'shadow' })] })
    expect(await g.check(req())).toEqual({ blocked: false, detections: [] })
    await g.check(req({ ip: '9.9.9.9' }))
    tick(61_000)
    await g.check(req({ path: '/shop' }))
    await settle()
    expect(calls.inserts).toHaveLength(0)
    expect(flushed).toEqual([[{ chip_id: CHIP, day: '2027-01-15', hits: 2, guarded_hits: 0, visitors: ['hash-8.8.4.4', 'hash-9.9.9.9'] }]])
  })
  it('적용 칩(속도 제한)은 읽기 요청이 10초에 20번을 넘을 때만 건다', async () => {
    const { g } = setup({ chips: [chipRow({ action: 'throttle', score: 0 })] })
    for (let i = 0; i < 20; i++) expect((await g.check(req())).throttled).toBeUndefined()
    const over = await g.check(req())
    expect(over.throttled).toEqual({ retryAfterSec: 10 })
    expect(over.blocked).toBe(false)
    expect(over.detections.map((d) => d.signature)).toEqual(['chip_throttle'])
    expect((await g.check(req({ method: 'POST' }))).throttled).toBeUndefined()
    expect((await g.check(req({ ip: '9.9.9.9' }))).throttled).toBeUndefined()
  })
  it('보호 대상에는 대응하지 않고 성적에 따로 센다 — 직원 접속지 · 예외 주소 · 정상으로 표시한 접속지. 남이 유도한 요청(꾸밀 수 있는 표시)에는 대응도 집계도 하지 않는다', async () => {
    const { g, calls, flushed, tick } = setup(
      { chips: [chipRow({ cond: { uaIncludes: 'evilbot' }, score: 30 })], normalIps: ['6.6.6.6'] },
      { getProtectedIps: async () => ['7.7.7.7'], learnedExemptPrefixes: ['/cms', '/checkout'] },
    )
    await g.check(req({ ip: '1.1.1.1', path: '/' }))
    await settle()
    const bot = { userAgent: 'EvilBot/1.0', path: '/shop' }
    expect((await g.check(req({ ...bot, ip: '7.7.7.7' }))).detections).toEqual([])
    expect((await g.check(req({ ...bot, path: '/checkout/pay' }))).detections).toEqual([])
    expect((await g.check(req({ ...bot, secFetchSite: 'cross-site' }))).detections).toEqual([])
    // 주소 끝에 파일 확장자를 붙인 요청도 보내는 쪽이 꾸밀 수 있다 — 대응도 집계도 하지 않는다
    expect((await g.check(req({ ...bot, path: '/shop/a.js' }))).detections).toEqual([])
    expect((await g.check(req({ ...bot, ip: '6.6.6.6' }))).detections).toEqual([])
    expect((await g.check(req(bot))).detections).toHaveLength(1)
    tick(61_000)
    await g.check(req({ path: '/' }))
    await settle()
    expect(signatures(calls)).toEqual([`chip_${CHIP}`])
    // 꾸민 표시 하나로 '보호 대상이 걸린 칩'이 되지 않는다 — 보호 대상 3건(직원·예외 주소·정상 표시)만 센다
    expect(flushed[0][0]).toMatchObject({ hits: 4, guarded_hits: 3 })
  })
  it('스위치를 끄면 칩을 싣지 않는다', async () => {
    const { g, calls } = setup({ chips: [chipRow()], chipsEnabled: false })
    expect((await g.check(req())).detections).toEqual([])
    expect(calls.chipReads).toBe(0)
  })
  it('칩 표나 스위치를 읽지 못해도 요청은 통과하고 기존 탐지·차단 목록·건강 상태는 그대로다', async () => {
    for (const opts of [{ chips: 'error' as const }, { chipsEnabled: 'error' as const, chips: [chipRow()] }]) {
      let health = 0
      const { g, calls, tick } = setup({ ...opts, blockedIps: ['7.7.7.7'] }, { onHealthAlert: () => { health++ } })
      expect(await g.check(req())).toEqual({ blocked: false, detections: [] })
      // 칩을 못 읽어도 차단 목록은 실려 있어야 하고, 오래 이어져도 '관제 작동 이상'으로 세지 않는다
      expect((await g.check(req({ ip: '7.7.7.7' }))).blocked).toBe(true)
      for (let i = 0; i < 8; i++) { tick(61_000); await g.check(req({ path: '/shop' })) }
      expect((await g.check(req({ ip: '7.7.7.7' }))).blocked).toBe(true)
      expect(health).toBe(0)
      const v = await g.check(req({ path: '/.env' }))
      await settle()
      expect(v.detections.map((d) => d.signature)).toEqual(['probe_env_file'])
      expect(signatures(calls)).toContain('probe_env_file')
    }
  })
  it('형식이 틀린 칩은 건너뛰고 나머지만 쓴다', async () => {
    const { g } = setup({ chips: [chipRow({ id: '99999999-2222-4333-8444-555555555555', action: 'block' }), { id: 'x' }, null, chipRow()] })
    expect((await g.check(req())).detections.map((d) => d.signature)).toEqual([`chip_${CHIP}`])
  })
  it('칩만으로는 차단되지 않는다 — 30점 칩 여러 개가 겹치고 몇 분을 이어 걸려도, 비상 방어 중이어도', async () => {
    const many = [1, 2, 3, 4, 5].map((n) => chipRow({ id: `${n}${n}${n}${n}${n}${n}${n}${n}-2222-4333-8444-555555555555`, score: 30 }))
    for (const emergency of [false, true]) {
      // 합계가 이미 기준을 넘어 있어도(다른 서버가 남긴 기록 등) 칩은 차단 판단을 열지 않는다
      for (const recent of ['sum' as const, 500]) {
        const { g, calls, tick } = setup({ chips: many, recent, emergency })
        for (let i = 0; i < 8; i++) {
          const v = await g.check(req())
          await settle()
          expect(v.blocked).toBe(false)
          expect(v.detections).toHaveLength(5)
          tick(61_000)
        }
        expect(calls.blocks).toHaveLength(0)
        expect(calls.inserts.flat().every((r) => r.score === 0 && r.severity === 1)).toBe(true)
      }
    }
  })
  it('칩 가산점은 다른 징후로 차단 판단이 열릴 때 한 번만 더해진다 — 가장 높은 칩 하나 몫(최대 30)', async () => {
    const two = [chipRow({ score: 30 }), chipRow({ id: '22222222-2222-4333-8444-555555555555', score: 30 })]
    // 칩 없이: 기존 합계 80 은 기준(100) 미만 → 차단 없음
    const plain = setup({ chips: [], recent: 80 })
    expect((await plain.g.check(req({ path: '/.env' }))).blocked).toBe(false)
    // 칩 2개(각 30)에 걸린 접속지: 80 + 30 = 110 → 기존 방식으로 차단(60 이 아니라 30 만 더한다)
    const hit = setup({ chips: two, recent: 80 })
    expect((await hit.g.check(req())).blocked).toBe(false)
    expect((await hit.g.check(req({ path: '/.env' }))).blocked).toBe(true)
    expect(hit.calls.blocks[0]).toMatchObject({ p_source: 'auto', p_score: 110 })
    // 합계 45 + 칩 2개: 30 만 더하면 75(차단 없음) — 60 을 더했다면 105 로 차단됐을 것
    const capped = setup({ chips: two, recent: 45 })
    await capped.g.check(req())
    expect((await capped.g.check(req({ path: '/.env' }))).blocked).toBe(false)
    // 칩에 걸린 적 없는 다른 접속지에는 더해지지 않는다
    expect((await hit.g.check(req({ ip: '9.9.9.9', path: '/.env' }))).blocked).toBe(false)
    // 가산점은 차단 판단 창(10분)이 지나면 사라진다
    const old = setup({ chips: two, recent: 80 })
    await old.g.check(req())
    old.tick(11 * 60_000)
    expect((await old.g.check(req({ path: '/.env' }))).blocked).toBe(false)
  })
  it('칩 목록을 오래 읽지 못하면 내려놓는다 — 꺼 둔 칩이 읽기 오류로 계속 돌지 않게', async () => {
    const opts: Opts = { chips: [chipRow()] }
    const { g, tick } = setup(opts)
    expect((await g.check(req())).detections).toHaveLength(1)
    opts.chips = 'error'
    tick(5 * 60_000)
    expect((await g.check(req({ ip: '9.9.9.1' }))).detections).toHaveLength(1)
    tick(6 * 60_000)
    await g.check(req({ ip: '9.9.9.2' }))
    tick(61_000)
    expect((await g.check(req({ ip: '9.9.9.3' }))).detections).toEqual([])
  })
  it('칩을 끄거나 전체 스위치를 끄면 그때까지의 가산점도 바로 사라진다', async () => {
    for (const off of [(o: Opts) => { o.chips = [] }, (o: Opts) => { o.chipsEnabled = false }]) {
      const opts: Opts = { chips: [chipRow({ score: 30 })], recent: 80 }
      const { g, calls, tick } = setup(opts)
      await g.check(req())
      off(opts)
      tick(31_000)
      // 목록은 다음 요청 때 뒤에서 다시 읽는다 — 그 요청 하나를 흘려보낸 뒤 확인
      await g.check(req({ ip: '9.9.9.9', path: '/shop' }))
      await settle()
      expect((await g.check(req({ path: '/.env' }))).blocked).toBe(false)
      expect(calls.blocks).toHaveLength(0)
    }
  })
  it('설정까지 읽지 못하는 장애 중에도 칩 목록은 10분 뒤 내려놓는다', async () => {
    const opts: Opts = { chips: [chipRow({ action: 'throttle', score: 0 })] }
    const { g, tick } = setup(opts)
    const hammer = async (ip: string) => {
      let last = await g.check(req({ ip }))
      for (let i = 0; i < 21; i++) last = await g.check(req({ ip }))
      return last
    }
    expect((await hammer('30.0.0.1')).throttled).toBeDefined()
    opts.chips = 'error'
    opts.settingsError = true
    tick(11 * 60_000)
    await g.check(req({ ip: '30.0.0.2' }))
    tick(61_000)
    expect((await hammer('30.0.0.3')).throttled).toBeUndefined()
  })
  it('가산점이 섞인 자동 차단은 사유에 그 몫을 적는다 — 안전 차단기가 작동하면 가산점도 비운다', async () => {
    const hit = setup({ chips: [chipRow({ score: 30 })], recent: 80 })
    await hit.g.check(req())
    await hit.g.check(req({ path: '/.env' }))
    expect(String(hit.calls.blocks[0].p_reason)).toContain('필터 칩 가산 30 포함')
    const both = [chipRow({ score: 30 }), chipRow({ id: '22222222-2222-4333-8444-555555555555', action: 'throttle', score: 0 })]
    const br = setup({ chips: both, recent: 80 })
    await br.g.check(req({ ip: '40.0.9.9' }))
    for (let n = 0; n < 16; n++) for (let i = 0; i < 22; i++) await br.g.check(req({ ip: `40.0.0.${n + 1}` }))
    await settle()
    expect(signatures(br.calls)).toContain('chip_breaker')
    expect((await br.g.check(req({ ip: '40.0.9.9', path: '/.env' }))).blocked).toBe(false)
  })
  it('안전 차단기 — 짧은 시간에 너무 많은 접속지가 한 칩의 속도 제한에 걸리면 그 칩만 끄고 위험 등급으로 알린다', async () => {
    const OTHER = '22222222-2222-4333-8444-555555555555'
    const { g, calls } = setup({ chips: [chipRow({ action: 'throttle', score: 0 }), chipRow({ id: OTHER, action: 'throttle', score: 0, cond: { pathPrefix: '/zz-other' } })] })
    const hammer = async (ip: string) => {
      let last = await g.check(req({ ip }))
      for (let i = 0; i < 21; i++) last = await g.check(req({ ip }))
      return last
    }
    for (let i = 0; i < 15; i++) expect((await hammer(`20.0.0.${i + 1}`)).throttled).toBeDefined()
    const tripped = await hammer('20.0.1.1')
    expect(tripped.throttled).toBeUndefined()
    await settle()
    expect(signatures(calls)).toContain('chip_breaker')
    expect(calls.inserts.flat().find((r) => r.signature === 'chip_breaker')).toMatchObject({ severity: 3, score: 0 })
    expect((await hammer('20.0.2.1')).throttled).toBeUndefined()
    // 끈 것은 문제의 칩 하나 — DB 에서도 꺼 다른 서버가 함께 내려놓게 한다
    expect(calls.offs).toEqual([{ p_id: CHIP, p_reason: 'breaker' }])
    // 다른 칩은 계속 일한다
    let other = await g.check(req({ ip: '20.0.3.1', path: '/zz-other' }))
    for (let i = 0; i < 21; i++) other = await g.check(req({ ip: '20.0.3.1', path: '/zz-other' }))
    expect(other.throttled).toBeDefined()
  })
  it('가산점은 그때의 차단 기준의 30% 까지만 더한다 — 비상 방어로 기준이 낮아져도 칩의 비중이 커지지 않는다', async () => {
    // 비상 방어: 기준 50 → 가산점 상한 15. 합계 30 + 15 = 45(차단 없음) — 30 을 다 더했다면 60 으로 차단됐을 것
    const low = setup({ chips: [chipRow({ score: 30 })], recent: 30, emergency: true })
    await low.g.check(req())
    expect((await low.g.check(req({ path: '/.env' }))).blocked).toBe(false)
    expect(low.calls.blocks).toHaveLength(0)
    const over = setup({ chips: [chipRow({ score: 30 })], recent: 36, emergency: true })
    await over.g.check(req())
    expect((await over.g.check(req({ path: '/.env' }))).blocked).toBe(true)
    expect(String(over.calls.blocks[0].p_reason)).toContain('필터 칩 가산 15 포함')
  })
  it('더 낮은 칩에 다시 걸려도 높은 가산점의 기한은 늘어나지 않는다', async () => {
    const two = [chipRow({ score: 30 }), chipRow({ id: '22222222-2222-4333-8444-555555555555', score: 5, cond: { pathPrefix: '/zz-low' } })]
    const { g, calls, tick } = setup({ chips: two, recent: 80 })
    await g.check(req())
    tick(8 * 60_000)
    await g.check(req({ path: '/zz-low' }))
    tick(3 * 60_000)
    expect((await g.check(req({ path: '/.env' }))).blocked).toBe(false)
    expect(calls.blocks).toHaveLength(0)
  })
  it('없는 주소를 두드린 기록은 응답 뒤에 주소 앞 두 구간·방문자만 모아 1분마다 내보낸다 — 보호 대상 주소는 모으지 않는다', async () => {
    const probes: unknown[] = []
    const { g, tick } = setup({ chips: [], collect: true }, { onVisitFlush: () => undefined, onProbeFlush: (rows: unknown) => probes.push(rows) })
    await g.check(req({ path: '/shop' }))
    await settle()
    g.observe(req({ path: '/wp-admin/setup.php?x=1' }), 404, false)
    g.observe(req({ ip: '9.9.9.9', path: '/WP-Admin/other/deep' }), 404, false)
    g.observe(req({ path: '/cms/nothing' }), 404, false)
    g.observe(req({ path: '/shop/camera' }), 200, false)
    tick(61_000)
    g.observe(req({ path: '/shop' }), 200, false)
    expect(probes).toEqual([[
      { day: '2027-01-15', key: '/wp-admin', depth: 1, miss: 2, ok: 0, visitors: ['hash-8.8.4.4', 'hash-9.9.9.9'] },
      { day: '2027-01-15', key: '/wp-admin/setup.php', depth: 2, miss: 1, ok: 0, visitors: ['hash-8.8.4.4'] },
      { day: '2027-01-15', key: '/wp-admin/other', depth: 2, miss: 1, ok: 0, visitors: ['hash-9.9.9.9'] },
      { day: '2027-01-15', key: '/shop', depth: 1, miss: 0, ok: 2, visitors: [] },
    ]])
  })
  it('기록 수집 스위치가 꺼져 있으면 없는 주소도 모으지 않는다', async () => {
    const probes: unknown[] = []
    const { g, tick } = setup({ chips: [] }, { onVisitFlush: () => undefined, onProbeFlush: (rows: unknown) => probes.push(rows) })
    await g.check(req({ path: '/shop' }))
    await settle()
    g.observe(req({ path: '/wp-admin' }), 404, false)
    tick(61_000)
    g.observe(req({ path: '/wp-admin' }), 404, false)
    expect(probes).toEqual([])
  })
  it('칩이 없으면 접속지 해시를 만들지 않는다(요청마다 계산하지 않는다)', async () => {
    let hashed = 0
    const { g } = setup({ chips: [] }, { visitHash: () => { hashed++; return 'h' } })
    await g.check(req())
    await g.check(req({ path: '/shop' }))
    expect(hashed).toBe(0)
  })
  it('자동으로 생긴 주소 칩이 실제로 있는 주소를 보면 성적에 남긴다 — 정상 화면(읽기 요청·2xx)이 나간 때만, 기록 수집 스위치와 무관하게', async () => {
    const auto = chipRow({ status: 'shadow', action: 'throttle', score: 0, source: 'auto', cond: { pathPrefix: '/account/rental' } })
    const { g, flushed, tick } = setup({ chips: [auto], collect: false })
    await g.check(req({ path: '/shop' }))
    g.observe(req({ path: '/account/rental' }), 200, false)
    g.observe(req({ path: '/account/rental/zzz' }), 404, false)
    g.observe(req({ path: '/account/rental' }), 303, false)
    g.observe(req({ path: '/account/rental', method: 'POST' }), 200, false)
    g.observe(req({ path: '/account/rental?tab=1' }), 204, false)
    g.observe(req({ path: '/account/rental' }), 199, false)
    g.observe(req({ path: '/account/rental' }), 300, false)
    g.observe(req({ path: '/account/rental', method: 'HEAD' }), 200, false)
    g.observe(req({ path: '/account/rental' }), 299, false)
    tick(61_000)
    await g.check(req({ path: '/shop' }))
    expect(flushed).toEqual([[{ chip_id: CHIP, day: '2027-01-15', hits: 3, guarded_hits: 3, visitors: [] }]])
  })
  it('주소가 정확히 일치하는 자동 칩도 같은 방식으로 센다', async () => {
    const { g, flushed, tick } = setup({ chips: [chipRow({ status: 'shadow', action: 'throttle', score: 0, source: 'auto', cond: { pathExact: '/account/rental' } })] })
    await g.check(req({ path: '/shop' }))
    g.observe(req({ path: '/account/rental/' }), 200, false)
    g.observe(req({ path: '/account/rental/x' }), 200, false)
    tick(61_000)
    await g.check(req({ path: '/shop' }))
    expect(flushed).toEqual([[{ chip_id: CHIP, day: '2027-01-15', hits: 1, guarded_hits: 1, visitors: [] }]])
  })
  it('사람이 만든 칩은 정상 화면이 나가도 보호 대상으로 세지 않는다', async () => {
    const { g, flushed, tick } = setup({ chips: [chipRow({ status: 'shadow', source: 'manual', cond: { pathPrefix: '/account/rental' } })] })
    await g.check(req({ path: '/shop' }))
    g.observe(req({ path: '/account/rental' }), 200, false)
    tick(61_000)
    await g.check(req({ path: '/shop' }))
    expect(flushed).toEqual([])
  })
  it('성적은 응답 뒤에도 저장 시점을 본다 — 다음 검사 요청을 기다리지 않는다', async () => {
    const { g, flushed, tick } = setup({ chips: [chipRow({ status: 'shadow', action: 'throttle', score: 0, source: 'auto', cond: { pathPrefix: '/account/rental' } })] })
    await g.check(req({ path: '/shop' }))
    g.observe(req({ path: '/account/rental' }), 200, false)
    expect(flushed).toEqual([])
    tick(61_000)
    g.observe(req({ path: '/shop' }), 404, false)
    expect(flushed).toEqual([[{ chip_id: CHIP, day: '2027-01-15', hits: 1, guarded_hits: 1, visitors: [] }]])
  })
})
