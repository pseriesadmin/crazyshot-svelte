import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createGuard } from '$lib/server/guard/guard'
import { fetchActiveControls, fetchEmergencyUntil, fetchNormalMarks, releaseIpControl, rollbackLearning, setEmergency, setIpControl } from '$lib/server/guard/controls'

const NOW = 1_800_000_000_000
const iso = (ms: number): string => new Date(ms).toISOString()

interface Opts {
  controls?: Array<{ ip: string; kind: string; expiresAt: number; releasedAt?: number | null; createdAt?: number }>
  emergencyUntil?: number | null
  recent?: number
  /** 평소 자동 차단 시간(분) — 기본 60 */
  blockMinutes?: number
  /** true 면 새 표·칸이 아직 없는 DB(#928 전)처럼 군다 */
  noControls?: boolean
  rpcError?: string
}

function fakeAdmin(opts: Opts = {}): { admin: SupabaseClient; blocks: Array<Record<string, unknown>>; inserts: Array<Record<string, unknown>>; rpcs: Array<[string, Record<string, unknown>]> } {
  const blocks: Array<Record<string, unknown>> = []
  const inserts: Array<Record<string, unknown>> = []
  const rpcs: Array<[string, Record<string, unknown>]> = []
  const from = (table: string) => {
    if (table === 'security_guard_settings') return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { enabled: true, auto_block: true, block_threshold: 100, window_minutes: 10, block_minutes: opts.blockMinutes ?? 60, allow_ips: [] }, error: null }) }) }) }
    if (table === 'security_blocked_ips') return { select: () => ({ is: () => ({ order: () => ({ limit: async () => ({ data: [], error: null }) }) }) }) }
    if (table === 'security_events') return { insert: async (rows: Array<Record<string, unknown>>) => { inserts.push(...rows); return { error: null } } }
    if (table === 'security_learning_settings') {
      return {
        select: (cols: string) => ({
          eq: () => ({
            maybeSingle: async () =>
              cols.includes('emergency_until') && opts.noControls
                ? { data: null, error: { message: 'column does not exist' } }
                : { data: { decoy_enabled: false, collect_enabled: false, learn_enabled: false, respond_enabled: false, response_mode: 'observe', block_requested_at: null, mode_changed_at: null, mode_reason: null, emergency_until: opts.emergencyUntil ? iso(opts.emergencyUntil) : null }, error: null },
          }),
        }),
      }
    }
    if (table === 'security_ip_controls') {
      const rows = (opts.controls ?? []).map((c) => ({ ip_address: c.ip, kind: c.kind, reason: null, created_at: iso(c.createdAt ?? NOW - 1000), expires_at: iso(c.expiresAt), released_at: c.releasedAt ? iso(c.releasedAt) : null }))
      const f: { live?: boolean; kind?: string } = {}
      const chain: Record<string, unknown> = {
        select: () => chain,
        is: () => { f.live = true; return chain },
        eq: (_c: string, v: string) => { f.kind = v; return chain },
        gte: () => chain,
        order: () => chain,
        limit: async () => (opts.noControls ? { data: null, error: { message: 'relation does not exist' } } : { data: rows.filter((r) => (!f.live || r.released_at === null) && (!f.kind || r.kind === f.kind)), error: null }),
      }
      return chain
    }
    throw new Error('unexpected table ' + table)
  }
  const rpc = async (name: string, args: Record<string, unknown>) => {
    rpcs.push([name, args])
    if (opts.rpcError) return { data: null, error: { message: opts.rpcError } }
    if (name === 'security_recent_score') return { data: opts.recent ?? 0, error: null }
    if (name === 'security_block_ip') { blocks.push(args); return { data: null, error: null } }
    if (name === 'security_ip_control_set') return { data: iso(NOW + Number(args.p_minutes) * 60_000), error: null }
    if (name === 'security_ip_control_release') return { data: 1, error: null }
    if (name === 'security_emergency_set') return { data: args.p_minutes === 0 ? null : iso(NOW + Number(args.p_minutes) * 60_000), error: null }
    if (name === 'security_learning_rollback') return { data: '2026-12-21', error: null }
    return { data: null, error: { message: 'unexpected rpc' } }
  }
  return { admin: { from, rpc } as unknown as SupabaseClient, blocks, inserts, rpcs }
}

const req = (o: Record<string, string> = {}) => ({ ip: '8.8.4.4', method: 'GET', path: '/products', search: '', userAgent: 'Mozilla/5.0 Chrome/120', ...o })

async function hit(g: ReturnType<typeof createGuard>, n: number, o: Record<string, string> = {}): Promise<Array<number | null>> {
  const out: Array<number | null> = []
  for (let i = 0; i < n; i += 1) out.push((await g.check(req(o))).throttled?.retryAfterSec ?? null)
  return out
}

describe('접속지 조치 — 속도만 제한', () => {
  it('속도 제한을 건 접속지는 10초에 20번까지 그대로, 그 뒤 읽기 요청만 잠시 뒤 다시 하라고 답한다', async () => {
    const { admin, inserts } = fakeAdmin({ controls: [{ ip: '8.8.4.4', kind: 'throttle', expiresAt: NOW + 3_600_000 }] })
    const g = createGuard({ getAdmin: () => admin, now: () => NOW })
    const seen = await hit(g, 22)
    expect(seen.slice(0, 20).every((v) => v === null)).toBe(true)
    expect(seen.slice(20)).toEqual([10, 10])
    expect((await g.check(req())).blocked).toBe(false)
    // 저장·결제 같은 쓰기 요청과 관리자·결제 주소는 걸지 않는다
    expect((await g.check(req({ method: 'POST' }))).throttled).toBeUndefined()
    expect((await g.check(req({ path: '/cms/set/security' }))).throttled).toBeUndefined()
    // 다른 접속지는 영향 없음
    expect((await hit(g, 25, { ip: '8.8.8.8' })).every((v) => v === null)).toBe(true)
    // 기록은 접속지당 1분에 1건, 주소는 첫 구간만
    const rows = inserts.filter((r) => r.signature === 'manual_throttle')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ ip_address: '8.8.4.4', score: 0, path: '/products/*' })
  })
  it('창(10초)이 지나면 다시 통과한다', async () => {
    let t = NOW
    const { admin } = fakeAdmin({ controls: [{ ip: '8.8.4.4', kind: 'throttle', expiresAt: NOW + 3_600_000 }] })
    const g = createGuard({ getAdmin: () => admin, now: () => t })
    expect((await hit(g, 21))[20]).toBe(10)
    t += 10_000
    expect((await hit(g, 1))[0]).toBeNull()
  })
  it('기간이 끝났거나 해제한 조치는 걸리지 않는다', async () => {
    const { admin } = fakeAdmin({ controls: [{ ip: '8.8.4.4', kind: 'throttle', expiresAt: NOW - 1 }, { ip: '1.1.1.1', kind: 'throttle', expiresAt: NOW + 60_000, releasedAt: NOW - 5 }] })
    const g = createGuard({ getAdmin: () => admin, now: () => NOW })
    expect((await hit(g, 25)).every((v) => v === null)).toBe(true)
    expect((await hit(g, 25, { ip: '1.1.1.1' })).every((v) => v === null)).toBe(true)
  })
  it('직원 접속지에는 걸지 않는다', async () => {
    const { admin } = fakeAdmin({ controls: [{ ip: '8.8.4.4', kind: 'throttle', expiresAt: NOW + 3_600_000 }] })
    const g = createGuard({ getAdmin: () => admin, now: () => NOW, getProtectedIps: async () => ['8.8.4.4'] })
    await g.check(req())
    await new Promise((r) => setTimeout(r, 0))
    expect((await hit(g, 25)).every((v) => v === null)).toBe(true)
  })
  it('정상으로 표시한 접속지는 속도 제한을 받지 않고, 규칙 탐지·점수 차단은 그대로 받는다', async () => {
    const { admin, blocks } = fakeAdmin({ controls: [{ ip: '8.8.4.4', kind: 'normal', expiresAt: NOW + 3_600_000 }], recent: 120 })
    const g = createGuard({ getAdmin: () => admin, now: () => NOW })
    expect((await hit(g, 25)).every((v) => v === null)).toBe(true)
    expect((await g.check(req({ path: '/.env' }))).blocked).toBe(true)
    expect(blocks).toHaveLength(1)
  })
  it('화면에서 건 조치·해제는 다시 읽기 전에도 바로 반영된다', async () => {
    const { admin } = fakeAdmin()
    const g = createGuard({ getAdmin: () => admin, now: () => NOW })
    expect((await hit(g, 25)).every((v) => v === null)).toBe(true)
    g.markControl('8.8.4.4', 'throttle', NOW + 60_000)
    expect((await hit(g, 21, { ip: '8.8.4.4' }))[20]).toBe(10)
    g.markControl('8.8.4.4', null)
    expect((await hit(g, 5)).every((v) => v === null)).toBe(true)
  })
  it('새 표가 아직 없는 DB에서는 조치 없이 기존대로 동작한다', async () => {
    const { admin, blocks } = fakeAdmin({ noControls: true, recent: 120 })
    const g = createGuard({ getAdmin: () => admin, now: () => NOW })
    expect((await hit(g, 25)).every((v) => v === null)).toBe(true)
    expect((await g.check(req({ path: '/.env' }))).blocked).toBe(true)
    expect(blocks[0]).toMatchObject({ p_ip: '8.8.4.4' })
  })
})

describe('비상 방어', () => {
  it('켜져 있는 동안 자동 차단 기준 점수가 절반이 된다', async () => {
    const calm = fakeAdmin({ recent: 60 })
    expect((await createGuard({ getAdmin: () => calm.admin, now: () => NOW }).check(req({ path: '/.env' }))).blocked).toBe(false)
    const hot = fakeAdmin({ recent: 60, emergencyUntil: NOW + 30 * 60_000 })
    expect((await createGuard({ getAdmin: () => hot.admin, now: () => NOW }).check(req({ path: '/.env' }))).blocked).toBe(true)
    expect(String(hot.blocks[0].p_reason)).toContain('비상 방어')
    const low = fakeAdmin({ recent: 49, emergencyUntil: NOW + 30 * 60_000 })
    expect((await createGuard({ getAdmin: () => low.admin, now: () => NOW }).check(req({ path: '/.env' }))).blocked).toBe(false)
  })
  it('비상 방어 중 낮춘 기준으로 건 자동 차단은 60분을 넘지 않는다(평소 기준을 넘긴 차단은 평소 시간 그대로)', async () => {
    const half = fakeAdmin({ recent: 60, blockMinutes: 1440, emergencyUntil: NOW + 30 * 60_000 })
    await createGuard({ getAdmin: () => half.admin, now: () => NOW }).check(req({ path: '/.env' }))
    expect(half.blocks[0].p_minutes).toBe(60)
    const full = fakeAdmin({ recent: 120, blockMinutes: 1440, emergencyUntil: NOW + 30 * 60_000 })
    await createGuard({ getAdmin: () => full.admin, now: () => NOW }).check(req({ path: '/.env' }))
    expect(full.blocks[0].p_minutes).toBe(1440)
    expect(String(full.blocks[0].p_reason)).not.toContain('비상 방어')
    const short = fakeAdmin({ recent: 60, blockMinutes: 30, emergencyUntil: NOW + 30 * 60_000 })
    await createGuard({ getAdmin: () => short.admin, now: () => NOW }).check(req({ path: '/.env' }))
    expect(short.blocks[0].p_minutes).toBe(30)
  })
  it('켜져 있는 동안 징후가 잡힌 접속지는 속도 제한을 받고, 징후 없는 손님은 그대로 통과한다', async () => {
    const { admin } = fakeAdmin({ recent: 10, emergencyUntil: NOW + 30 * 60_000 })
    const g = createGuard({ getAdmin: () => admin, now: () => NOW })
    await g.check(req({ path: '/.env' }))
    const seen = await hit(g, 21)
    expect(seen[19]).toBeNull()
    expect(seen[20]).toBe(10)
    expect((await hit(g, 25, { ip: '8.8.8.8' })).every((v) => v === null)).toBe(true)
  })
  it('시간이 지나면 저절로 꺼진다', async () => {
    let t = NOW
    const { admin, blocks } = fakeAdmin({ recent: 60, emergencyUntil: NOW + 30 * 60_000 })
    const g = createGuard({ getAdmin: () => admin, now: () => t, stateTtlMs: 365 * 86_400_000 })
    await g.check(req({ ip: '8.8.8.8', path: '/wp-login.php' }))
    expect(blocks).toHaveLength(1)
    t = NOW + 31 * 60_000
    expect((await g.check(req({ path: '/.env' }))).blocked).toBe(false)
    expect((await hit(g, 25)).every((v) => v === null)).toBe(true)
  })
  it('화면에서 켜고 끄면 바로 반영된다', async () => {
    const { admin } = fakeAdmin({ recent: 60 })
    const g = createGuard({ getAdmin: () => admin, now: () => NOW })
    await g.check(req({ ip: '9.9.9.9' }))
    g.setEmergencyUntil(NOW + 60_000)
    expect((await g.check(req({ path: '/.env' }))).blocked).toBe(true)
    g.setEmergencyUntil(0)
    expect((await g.check(req({ ip: '8.8.8.8', path: '/.env' }))).blocked).toBe(false)
  })
})

describe('조치 저장·조회', () => {
  it('유효한 조치만 읽는다(해제·만료 제외)', async () => {
    const { admin } = fakeAdmin({ controls: [{ ip: '1.1.1.1', kind: 'throttle', expiresAt: NOW + 1000 }, { ip: '2.2.2.2', kind: 'normal', expiresAt: NOW - 1 }, { ip: '3.3.3.3', kind: 'normal', expiresAt: NOW + 1000, releasedAt: NOW - 1 }] })
    const list = await fetchActiveControls(admin, NOW)
    expect(list.map((c) => [c.ip, c.kind])).toEqual([['1.1.1.1', 'throttle']])
  })
  it('비상 방어가 꺼지는 시각을 읽는다 — 없거나 지났으면 0', async () => {
    expect(await fetchEmergencyUntil(fakeAdmin({ emergencyUntil: NOW + 5000 }).admin, NOW)).toBe(NOW + 5000)
    expect(await fetchEmergencyUntil(fakeAdmin({ emergencyUntil: NOW - 1 }).admin, NOW)).toBe(0)
    expect(await fetchEmergencyUntil(fakeAdmin().admin, NOW)).toBe(0)
    await expect(fetchEmergencyUntil(fakeAdmin({ noControls: true }).admin, NOW)).rejects.toThrow()
  })
  it('조치 걸기·해제·비상 방어는 서버 함수로만 저장한다', async () => {
    const { admin, rpcs } = fakeAdmin()
    expect(await setIpControl(admin, { ip: '1.1.1.1', kind: 'throttle', minutes: 60, reason: 'r', by: 'u1' })).toBe(NOW + 3_600_000)
    expect(await releaseIpControl(admin, '1.1.1.1', 'u1')).toBe(1)
    expect(await setEmergency(admin, 30, 'u1')).toBe(NOW + 30 * 60_000)
    expect(await setEmergency(admin, 0, 'u1')).toBe(0)
    expect(rpcs.map(([n]) => n)).toEqual(['security_ip_control_set', 'security_ip_control_release', 'security_emergency_set', 'security_emergency_set'])
    expect(rpcs[0][1]).toEqual({ p_ip: '1.1.1.1', p_kind: 'throttle', p_minutes: 60, p_reason: 'r', p_by: 'u1' })
  })
  it('이전 학습으로 되돌리기 — 되돌릴 것이 없으면 이유를 돌려준다', async () => {
    expect(await rollbackLearning(fakeAdmin().admin, 'u1')).toEqual({ day: '2026-12-21' })
    expect(await rollbackLearning(fakeAdmin({ rpcError: 'NO_PREVIOUS' }).admin, 'u1')).toEqual({ error: 'NO_PREVIOUS' })
    expect(await rollbackLearning(fakeAdmin({ rpcError: 'NO_MODEL' }).admin, 'u1')).toEqual({ error: 'NO_MODEL' })
    await expect(rollbackLearning(fakeAdmin({ rpcError: 'boom' }).admin, 'u1')).rejects.toThrow()
  })
  it('정상으로 표시한 기록을 읽는다(해제한 것은 제외)', async () => {
    const { admin } = fakeAdmin({ controls: [{ ip: '1.1.1.1', kind: 'normal', expiresAt: NOW - 1, createdAt: NOW - 5000 }, { ip: '2.2.2.2', kind: 'throttle', expiresAt: NOW + 1 }, { ip: '3.3.3.3', kind: 'normal', expiresAt: NOW + 1, releasedAt: NOW - 1 }] })
    expect(await fetchNormalMarks(admin, iso(NOW - 86_400_000))).toEqual([{ ip: '1.1.1.1', at: iso(NOW - 5000) }])
  })
})

describe('탐지 기록에 접속지 출처를 함께 남긴다', () => {
  it('출처가 온 요청의 탐지 기록에는 출처가 담기고, 없는 요청에는 담기지 않는다', async () => {
    const { admin, inserts } = fakeAdmin()
    const g = createGuard({ getAdmin: () => admin, now: () => NOW })
    await g.check({ ip: '8.8.4.4', method: 'GET', path: '/.env', search: '', userAgent: 'curl/8', origin: { country: 'US', asn: 14061 } })
    await g.check({ ip: '8.8.8.8', method: 'GET', path: '/.env', search: '', userAgent: 'curl/8' })
    const a = inserts.filter((r) => r.ip_address === '8.8.4.4')
    const b = inserts.filter((r) => r.ip_address === '8.8.8.8')
    expect(a.length).toBeGreaterThan(0)
    expect(a.every((r) => JSON.stringify((r.detail as Record<string, unknown>).origin) === JSON.stringify({ country: 'US', asn: 14061 }))).toBe(true)
    expect(b.length).toBeGreaterThan(0)
    expect(b.every((r) => !('origin' in (r.detail as Record<string, unknown>)))).toBe(true)
  })
})
