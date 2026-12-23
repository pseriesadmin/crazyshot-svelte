import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { CHIP_AUTO, classifyVisitor, judgeChip, proposePathChips, proposeUaChips, runChipCycle, type ProbeAgg, type VisitorKind } from '$lib/server/guard/learner/chipCycle'
import type { ChipRecord, ChipScore } from '$lib/server/guard/chipStore'

/**
 * 필터 칩 자가 고도화 주기 (자동 생성 · 자동 적용 · 자동 끄기)
 *
 * 완료기준:
 *   정상동작: 여러 방문자가 두드린 없는 주소는 속도 제한 칩(시험)으로 제안된다. 시험 성적이 조건을 채운 자동 속도 제한 칩만 적용 판정을 받는다.
 *   막아야할것: 손님이 걸린 주소로 칩 만들기, 사이트에 실제로 있는 구역을 통째로 거는 칩, 가산점 칩·사람이 만든 칩의 자동 적용,
 *              보호 대상이 걸린 칩을 그대로 두는 것, 스위치를 껐는데 적용하는 것, 방문자를 가르지 못했거나 다 읽지 못했는데 정하는 것,
 *              실제로 있는 구역 아래 주소를 방문자 확인 없이 거는 것.
 */

const NOW = Date.parse('2026-12-23T12:00:00.000Z')
const H = 3600_000
const D = 86_400_000
const chip = (o: Partial<ChipRecord> = {}): ChipRecord => ({ id: 'c1', status: 'shadow', action: 'throttle', score: 0, category: 'probe', cond: { pathPrefix: '/wp-admin' }, source: 'auto', note: null, createdAt: new Date(NOW - 30 * H).toISOString(), statusChangedAt: new Date(NOW - 30 * H).toISOString(), ...o })
/** 방문자 수(visitorCount)·첫 구간 정상 응답(parentOk)은 따로 주지 않으면 목록·ok 와 같다(= 다 읽었다) */
const score = (o: Partial<ChipScore> = {}): ChipScore => {
  const r = { hits: 20, guarded: 0, recentGuarded: 0, lastDay: '2026-12-23', visitors: ['v1', 'v2', 'v3'], ...o }
  return { ...r, visitorCount: o.visitorCount ?? r.visitors.length }
}
/** v1~v6 은 따로 주지 않으면 '나쁨'으로 갈린 방문자 — Map 에 없는 방문자는 '읽지 못함' */
const kinds = (o: Record<string, VisitorKind> = {}): Map<string, VisitorKind> => new Map(Object.entries({ v1: 'bad', v2: 'bad', v3: 'bad', v4: 'bad', v5: 'bad', v6: 'bad', ...o }))
const probe = (o: Partial<ProbeAgg> = {}): ProbeAgg => {
  const r = { key: '/wp-admin', depth: 1 as const, miss: 12, ok: 0, visitors: ['v1', 'v2', 'v3', 'v4'], ...o }
  return { ...r, parentOk: o.parentOk ?? r.ok, visitorCount: o.visitorCount ?? r.visitors.length }
}

describe('방문자 가르기', () => {
  it('직원·평소처럼 둘러본 방문자는 손님, 징후가 잡힌 방문자는 나쁨, 자동 프로그램, 그 밖은 모름', () => {
    const f = { requests: 10, pages: 5, notFound: 0, flagged: false, automated: false, staff: false, severe: false }
    expect(classifyVisitor(f)).toBe('customer')
    expect(classifyVisitor({ ...f, flagged: true })).toBe('bad')
    expect(classifyVisitor({ ...f, severe: true })).toBe('bad')
    expect(classifyVisitor({ ...f, automated: true })).toBe('auto')
    expect(classifyVisitor({ ...f, flagged: true, staff: true })).toBe('customer')
    expect(classifyVisitor({ ...f, pages: 1 })).toBe('unknown')
    expect(classifyVisitor({ ...f, notFound: 4 })).toBe('unknown')
    // 없는 주소만 두드린 방문자는 나쁨
    expect(classifyVisitor({ ...f, notFound: 6 })).toBe('bad')
    expect(classifyVisitor({ ...f, requests: 4, pages: 0, notFound: 4 })).toBe('unknown')
    expect(classifyVisitor(undefined)).toBe('unknown')
  })
})

describe('주소 칩 제안', () => {
  it('여러 방문자가 여러 번 두드린 없는 구역은 속도 제한 칩으로 제안한다', () => {
    expect(proposePathChips([probe()], kinds(), [])).toEqual([{ cond: { pathPrefix: '/wp-admin' }, action: 'throttle', score: 0, category: 'probe', note: '자동 생성 — 없는 주소 탐색 4곳·12회' }])
  })
  it('방문자·횟수가 모자라면 제안하지 않는다', () => {
    expect(proposePathChips([probe({ visitors: ['v1', 'v2', 'v3'] })], kinds(), [])).toEqual([])
    expect(proposePathChips([probe({ miss: CHIP_AUTO.minMiss - 1 })], kinds(), [])).toEqual([])
  })
  it('손님이 한 명이라도 두드린 주소는 제안하지 않는다', () => {
    expect(proposePathChips([probe()], kinds({ v3: 'customer' }), [])).toEqual([])
  })
  it('정상 응답이 있는 구역은 첫 구간으로 걸지 않고, 그 아래 없는 주소만 제안한다', () => {
    const rows = [probe({ key: '/products', ok: 50 }), probe({ key: '/products/gone', depth: 2, parentOk: 50 })]
    expect(proposePathChips(rows, kinds(), []).map((p) => p.cond)).toEqual([{ pathPrefix: '/products/gone' }])
  })
  it('실제로 있는 구역 아래 주소는 방문자의 절반 이상이 나쁨·자동 프로그램으로 확인됐을 때만 제안한다 — 없는 구역 아래는 손님만 없으면 된다', () => {
    const real = probe({ key: '/products/gone', depth: 2, parentOk: 50 })
    const mostlyUnknown = kinds({ v1: 'unknown', v2: 'unknown', v3: 'unknown' })
    expect(proposePathChips([real], mostlyUnknown, [])).toEqual([])
    expect(proposePathChips([real], kinds({ v1: 'unknown', v2: 'auto' }), [])).toHaveLength(1)
    expect(proposePathChips([probe({ key: '/zz-none/x', depth: 2, parentOk: 0 })], mostlyUnknown, [])).toHaveLength(1)
  })
  it('방문자를 다 읽지 못한 주소는 제안하지 않는다 — 가르지 못한 방문자가 있거나, 목록이 전체보다 짧을 때', () => {
    expect(proposePathChips([probe()], new Map<string, VisitorKind>([['v1', 'bad'], ['v2', 'bad'], ['v3', 'bad']]), [])).toEqual([])
    expect(proposePathChips([probe({ visitorCount: 900 })], kinds(), [])).toEqual([])
  })
  it('첫 구간 칩을 만들면 그 아래 주소는 따로 만들지 않는다 — 이미 같은 주소를 보는 칩(꺼진 칩 포함)이 있어도 만들지 않는다', () => {
    const rows = [probe(), probe({ key: '/wp-admin/setup.php', depth: 2 })]
    expect(proposePathChips(rows, kinds(), [])).toHaveLength(1)
    expect(proposePathChips(rows, kinds(), [chip({ status: 'off' })])).toEqual([])
    expect(proposePathChips([probe({ key: '/wp-admin/x', depth: 2 })], kinds(), [chip({ status: 'active' })])).toEqual([])
  })
  it('한 번에 만드는 수에는 상한이 있고, 판독기가 받지 않는 주소는 버린다', () => {
    const many = Array.from({ length: 9 }, (_, i) => probe({ key: `/zz-probe-${i}` }))
    expect(proposePathChips(many, kinds(), [])).toHaveLength(CHIP_AUTO.maxNewPaths)
    expect(proposePathChips([probe({ key: '/a' })], kinds(), [])).toEqual([])
  })
})

describe('기기 정보 칩 제안', () => {
  const ev = (ip: string, userAgent: string | null) => ({ ip, userAgent })
  it('징후가 잡힌 여러 접속지가 함께 쓴 프로그램 이름은 가산점 칩으로 제안한다', () => {
    const out = proposeUaChips([ev('1.1.1.1', 'zgrabber/2.1'), ev('2.2.2.2', 'Mozilla/5.0 ZGrabber/2.1'), ev('3.3.3.3', 'zgrabber/0.9 x')], [])
    expect(out).toEqual([{ cond: { uaIncludes: 'zgrabber' }, action: 'score', score: CHIP_AUTO.uaScore, category: 'scanner', note: '자동 생성 — 징후가 잡힌 접속지 3곳이 쓴 프로그램' }])
  })
  it('흔한 브라우저 낱말·정상 서비스 이름·접속지가 모자란 이름은 제안하지 않는다', () => {
    const ua = 'Mozilla/5.0 AppleWebKit/537.36 Chrome/120.0 Safari/537.36 Googlebot/2.1 KAKAOTALK/10 Whale/3'
    expect(proposeUaChips([ev('1.1.1.1', ua), ev('2.2.2.2', ua), ev('3.3.3.3', ua)], [])).toEqual([])
    expect(proposeUaChips([ev('1.1.1.1', 'zgrabber/2'), ev('1.1.1.1', 'zgrabber/2'), ev('2.2.2.2', 'zgrabber/2'), ev('9.9.9.9', null)], [])).toEqual([])
  })
  it('이미 같은 낱말을 보는 칩이 있으면 만들지 않는다', () => {
    const events = [ev('1.1.1.1', 'zgrabber/2'), ev('2.2.2.2', 'zgrabber/2'), ev('3.3.3.3', 'zgrabber/2')]
    expect(proposeUaChips(events, [chip({ cond: { uaIncludes: 'zgrabber' }, status: 'off' })])).toEqual([])
  })
})

describe('칩 성적 판정', () => {
  it('시험 24시간·10회·3곳 이상·보호 대상 0회·손님 0명인 자동 속도 제한 칩만 적용 판정', () => {
    expect(judgeChip(chip(), score(), kinds({ v2: 'auto', v3: 'unknown' }), NOW)).toEqual({ do: 'apply', evidence: { hits: 20, visitors: 3, bad: 1, auto: 1, unknown: 1 } })
    expect(judgeChip(chip({ createdAt: new Date(NOW - 23 * H).toISOString(), statusChangedAt: new Date(NOW - 23 * H).toISOString() }), score(), kinds(), NOW)).toBeNull()
    expect(judgeChip(chip(), score({ hits: 9 }), kinds(), NOW)).toBeNull()
    expect(judgeChip(chip(), score({ visitors: ['v1', 'v2'] }), kinds(), NOW)).toBeNull()
    expect(judgeChip(chip(), score({ guarded: 1 }), kinds(), NOW)).toBeNull()
    expect(judgeChip(chip(), undefined, kinds(), NOW)).toBeNull()
  })
  it('걸린 방문자를 다 읽어 가르지 못한 칩은 적용하지 않는다 — 읽지 못한 방문자가 있거나, 목록이 전체보다 짧을 때', () => {
    const unread = new Map<string, VisitorKind>([['v1', 'bad'], ['v2', 'bad']])
    expect(judgeChip(chip(), score(), unread, NOW)).toBeNull()
    expect(judgeChip(chip(), score({ visitorCount: 3001 }), kinds(), NOW)).toBeNull()
    // 읽은 방문자 가운데 손님이 많으면 끄기는 한다(끄는 쪽은 안전하다)
    expect(judgeChip(chip(), score({ visitorCount: 3001 }), kinds({ v1: 'customer' }), NOW)).toEqual({ do: 'off', reason: 'customers' })
    // 손님 비중은 읽은 방문자 가운데서 센다 — 읽지 못한 방문자가 많아도 읽은 6명 중 2명이 손님이면 끈다
    const many = Array.from({ length: 30 }, (_, i) => `v${i + 1}`)
    expect(judgeChip(chip({ status: 'active' }), score({ visitors: many, visitorCount: 30 }), kinds({ v1: 'customer', v2: 'customer' }), NOW)).toEqual({ do: 'off', reason: 'customers' })
  })
  it('걸린 방문자의 절반 이상이 나쁨·자동 프로그램으로 확인돼야 적용한다 — 손님이 없다는 것만으로는 모자라다', () => {
    expect(judgeChip(chip(), score(), kinds({ v1: 'unknown', v2: 'unknown' }), NOW)).toBeNull()
    expect(judgeChip(chip(), score({ visitors: ['v1', 'v2', 'v3', 'v4'] }), kinds({ v1: 'unknown', v2: 'unknown' }), NOW)).toMatchObject({ do: 'apply' })
  })
  it('사람이 다시 시험으로 돌린 칩은 그때부터 시험 기간을 다시 센다 — 옛 성적으로 곧바로 적용되거나 방치 칩으로 꺼지지 않는다', () => {
    const back = chip({ createdAt: new Date(NOW - 20 * D).toISOString(), statusChangedAt: new Date(NOW - H).toISOString() })
    expect(judgeChip(back, score(), kinds(), NOW)).toBeNull()
    expect(judgeChip({ ...back, statusChangedAt: new Date(NOW - 25 * H).toISOString() }, score(), kinds(), NOW)).toMatchObject({ do: 'apply' })
  })
  it('가산점 칩과 사람이 만든 칩은 적용 판정을 받지 않는다', () => {
    expect(judgeChip(chip({ action: 'score', score: 10 }), score(), kinds(), NOW)).toBeNull()
    expect(judgeChip(chip({ source: 'manual' }), score({ recentGuarded: 5 }), kinds(), NOW)).toBeNull()
  })
  it('보호 대상이 최근에 걸렸거나 손님 비중이 크면 끈다 — 적용 칩도 마찬가지', () => {
    expect(judgeChip(chip(), score({ guarded: 2, recentGuarded: 2 }), kinds(), NOW)).toEqual({ do: 'off', reason: 'guarded' })
    expect(judgeChip(chip({ status: 'active' }), score({ recentGuarded: 1 }), kinds(), NOW)).toEqual({ do: 'off', reason: 'guarded' })
    expect(judgeChip(chip({ status: 'active' }), score(), kinds({ v1: 'customer' }), NOW)).toEqual({ do: 'off', reason: 'customers' })
    // 손님이 섞였지만 비중이 작으면(20% 이하) 끄지는 않는다 — 시험 칩이면 적용도 하지 않는다
    const wide = score({ visitors: ['v1', 'v2', 'v3', 'v4', 'v5', 'v6'] })
    expect(judgeChip(chip({ status: 'active' }), wide, kinds({ v1: 'customer' }), NOW)).toBeNull()
    expect(judgeChip(chip(), wide, kinds({ v1: 'customer' }), NOW)).toBeNull()
  })
  it('오래 적용되지 못한 시험 칩·아무것도 걸리지 않는 적용 칩은 끈다', () => {
    const old = new Date(NOW - 15 * D).toISOString()
    expect(judgeChip(chip({ createdAt: old, statusChangedAt: old }), score({ hits: 2 }), kinds(), NOW)).toEqual({ do: 'off', reason: 'stale' })
    expect(judgeChip(chip({ status: 'active', statusChangedAt: old }), undefined, kinds(), NOW)).toEqual({ do: 'off', reason: 'stale' })
    expect(judgeChip(chip({ status: 'active', statusChangedAt: old }), score(), kinds(), NOW)).toBeNull()
    expect(judgeChip(chip({ status: 'off' }), score({ recentGuarded: 1 }), kinds(), NOW)).toBeNull()
  })
})

const hx = (n: number): string => n.toString(16).padStart(32, '0')
const READS = ['security_chip_scores', 'security_probe_candidates', 'security_visitor_facts']
interface Tables { [name: string]: unknown[] | 'error' }
/**
 * 가짜 DB — 표 조회는 그 표의 줄을, 읽기 함수(성적·후보 주소·방문자 요약)는 같은 이름으로 넣어 둔 줄을 돌려준다.
 * 방문자 요약은 실제 DB 처럼 물은 해시마다 한 줄(자료가 없으면 0·false). facts.drop 에 든 해시는 답에서 빠뜨린다(잘린 답 흉내).
 * 부른 쓰기 함수만 기록한다. asked 는 방문자 요약을 물은 해시 수.
 */
function fakeAdmin(tables: Tables, rpcError: Record<string, string> = {}, facts: { drop?: string[] } = {}): { admin: SupabaseClient; rpcs: Array<{ name: string; args: Record<string, unknown> }>; asked: string[] } {
  const rpcs: Array<{ name: string; args: Record<string, unknown> }> = []
  const asked: string[] = []
  const chain = (table: string, filters: Array<[string, unknown]> = []): unknown => new Proxy({}, {
    get: (_t, prop: string) => {
      const rows = tables[table]
      const result = (): { data: unknown; error: { message: string } | null } => {
        if (rows === 'error' || rows === undefined) return { data: null, error: { message: 'relation does not exist' } }
        const status = filters.find(([k]) => k === 'status')?.[1]
        const list = table === 'security_filter_chips' && status !== undefined ? rows.filter((r) => (Array.isArray(status) ? status.includes((r as { status: string }).status) : (r as { status: string }).status === status)) : rows
        return { data: list, error: null }
      }
      if (prop === 'then') return (ok: (v: unknown) => unknown) => Promise.resolve(result()).then(ok)
      if (prop === 'maybeSingle') return async () => { const r = result(); return { data: Array.isArray(r.data) ? r.data[0] ?? null : null, error: r.error } }
      return (...args: unknown[]) => chain(table, prop === 'in' || prop === 'eq' ? [...filters, [String(args[0]), args[1]]] : filters)
    },
  })
  const admin = {
    from: (table: string) => chain(table),
    rpc: async (name: string, args: Record<string, unknown>) => {
      if (READS.includes(name)) {
        const rows = tables[name]
        if (rows === 'error' || rows === undefined) return { data: null, error: { message: 'function does not exist' } }
        if (name !== 'security_visitor_facts') return { data: rows, error: null }
        const want = args.p_hashes as string[]
        asked.push(...want)
        const known = new Map((rows as Array<{ visitor_hash: string }>).map((r) => [r.visitor_hash, r]))
        return { data: want.filter((h) => !facts.drop?.includes(h)).map((h) => ({ visitor_hash: h, requests: 0, pages: 0, not_found: 0, flagged: false, automated: false, staff: false, severe: false, ...known.get(h) })), error: null }
      }
      rpcs.push({ name, args })
      return rpcError[name] ? { data: null, error: { message: rpcError[name] } } : { data: name === 'security_chip_create' ? '99999999-9999-4999-8999-999999999999' : 'ok', error: null }
    },
  }
  return { admin: admin as unknown as SupabaseClient, rpcs, asked }
}

const dbChip = (o: Record<string, unknown> = {}) => ({ id: 'c1', status: 'shadow', action: 'throttle', score: 0, category: 'probe', cond: { pathPrefix: '/old-probe' }, source: 'auto', note: null, created_at: new Date(NOW - 30 * H).toISOString(), status_changed_at: new Date(NOW - 30 * H).toISOString(), ...o })
const scoreRow = (o: Record<string, unknown> = {}) => ({ chip_id: 'c1', hits: 20, guarded: 0, recent_guarded: 0, last_day: '2026-12-23', visitor_count: 3, visitors: [hx(1), hx(2), hx(3)], ...o })
const candRow = (o: Record<string, unknown> = {}) => ({ path_key: '/wp-admin', depth: 1, miss: 12, ok: 0, parent_ok: 0, visitor_count: 4, visitors: [hx(11), hx(12), hx(13), hx(14)], ...o })
/** 징후가 잡힌 방문자 · 평소처럼 둘러본 손님 */
const badFact = (n: number) => ({ visitor_hash: hx(n), requests: 9, pages: 0, not_found: 9, flagged: true })
const customerFact = (n: number) => ({ visitor_hash: hx(n), requests: 20, pages: 8, not_found: 1 })
const base = (o: Tables = {}): Tables => ({
  security_learning_settings: [{ chips_enabled: true, chips_auto: true }],
  security_filter_chips: [dbChip()],
  security_chip_scores: [scoreRow()],
  security_probe_candidates: [candRow()],
  security_visitor_facts: [1, 2, 3, 11, 12, 13, 14].map(badFact),
  security_events: [],
  ...o,
})
const CREATE = { name: 'security_chip_create', args: { p_cond: { pathPrefix: '/wp-admin' }, p_action: 'throttle', p_score: 0, p_category: 'probe', p_source: 'auto', p_note: '자동 생성 — 없는 주소 탐색 4곳·12회', p_by: null } }

describe('한 주기', () => {
  it('성적이 찬 자동 칩을 적용하고, 새 주소 칩을 시험으로 만든다', async () => {
    const { admin, rpcs } = fakeAdmin(base())
    expect(await runChipCycle(admin, { now: () => NOW })).toEqual({ ran: true, auto: true, created: 1, applied: 1, turnedOff: 0, refused: 0 })
    expect(rpcs).toEqual([{ name: 'security_chip_auto_apply', args: { p_id: 'c1', p_evidence: { hits: 20, visitors: 3, bad: 3, auto: 0, unknown: 0 } } }, CREATE])
  })
  it('자동 적용 스위치를 끄면 적용하지 않는다 — 칩 만들기(시험 상태)와 나쁜 칩 끄기는 계속 한다', async () => {
    const off = base({ security_learning_settings: [{ chips_enabled: true, chips_auto: false }] })
    const a = fakeAdmin(off)
    expect(await runChipCycle(a.admin, { now: () => NOW })).toMatchObject({ ran: true, auto: false, created: 1, applied: 0 })
    expect(a.rpcs).toEqual([CREATE])
    const b = fakeAdmin({ ...off, security_chip_scores: [scoreRow({ guarded: 3, recent_guarded: 3 })], security_probe_candidates: [] })
    expect(await runChipCycle(b.admin, { now: () => NOW })).toMatchObject({ turnedOff: 1 })
    expect(b.rpcs).toEqual([{ name: 'security_chip_auto_off', args: { p_id: 'c1', p_reason: 'guarded' } }])
  })
  it('칩 전체 스위치가 꺼져 있거나 저장소를 읽지 못하면 아무것도 하지 않는다', async () => {
    const a = fakeAdmin(base({ security_learning_settings: [{ chips_enabled: false, chips_auto: true }] }))
    expect(await runChipCycle(a.admin, { now: () => NOW })).toEqual({ ran: false, skipped: 'off' })
    const b = fakeAdmin(base({ security_learning_settings: 'error' }))
    expect(await runChipCycle(b.admin, { now: () => NOW })).toEqual({ ran: false, skipped: 'not_ready' })
    const c = fakeAdmin(base({ security_chip_scores: 'error' }))
    expect(await runChipCycle(c.admin, { now: () => NOW })).toEqual({ ran: false, skipped: 'not_ready' })
    expect([...a.rpcs, ...b.rpcs, ...c.rpcs]).toEqual([])
  })
  it('방문자를 가르지 못하면 그 주기는 끄기·적용·생성을 모두 미룬다 — 조회 실패, 그리고 DB 가 물은 수만큼 답하지 않을 때(잘린 답)', async () => {
    const a = fakeAdmin(base({ security_visitor_facts: 'error' }))
    expect(await runChipCycle(a.admin, { now: () => NOW })).toMatchObject({ ran: false, skipped: 'not_ready' })
    const b = fakeAdmin(base(), {}, { drop: [hx(2)] })
    expect(await runChipCycle(b.admin, { now: () => NOW })).toMatchObject({ ran: false, skipped: 'not_ready' })
    expect([...a.rpcs, ...b.rpcs]).toEqual([])
  })
  it('성적 줄 수가 한 번에 받는 상한에 닿으면(잘렸을 수 있다) 그 주기는 정하지 않는다', async () => {
    const { admin, rpcs } = fakeAdmin(base({ security_chip_scores: Array.from({ length: 1000 }, (_, i) => scoreRow({ chip_id: `c${i}` })) }))
    expect(await runChipCycle(admin, { now: () => NOW })).toEqual({ ran: false, skipped: 'not_ready' })
    expect(rpcs).toEqual([])
  })
  it('손님이 걸린 칩은 적용하지 않고 끄며, 손님이 두드린 주소로는 칩을 만들지 않는다', async () => {
    const { admin, rpcs } = fakeAdmin(base({ security_visitor_facts: [customerFact(1), customerFact(11), ...[2, 3, 12, 13, 14].map(badFact)] }))
    expect(await runChipCycle(admin, { now: () => NOW })).toMatchObject({ created: 0, applied: 0, turnedOff: 1 })
    expect(rpcs).toEqual([{ name: 'security_chip_auto_off', args: { p_id: 'c1', p_reason: 'customers' } }])
  })
  it('방문자가 상한보다 많으면 상한 밖 방문자가 든 칩·주소는 정하지 않는다 — 오래 시험한 칩부터 읽는다', async () => {
    // 오래된 칩 c-old(방문자 3명) · 새 칩 c-new(방문자가 상한을 가득 채움) · 후보 주소(방문자 4명)
    const many = Array.from({ length: CHIP_AUTO.maxVisitors }, (_, i) => hx(100_000 + i))
    const tables = base({
      security_filter_chips: [dbChip({ id: 'c-new', cond: { pathPrefix: '/zz-new' }, status_changed_at: new Date(NOW - 26 * H).toISOString() }), dbChip({ id: 'c-old' })],
      security_chip_scores: [scoreRow({ chip_id: 'c-new', visitor_count: many.length, visitors: many }), scoreRow({ chip_id: 'c-old' })],
    })
    const { admin, rpcs, asked } = fakeAdmin(tables)
    expect(await runChipCycle(admin, { now: () => NOW })).toMatchObject({ applied: 1, created: 0 })
    expect(rpcs.map((r) => [r.name, r.args.p_id])).toEqual([['security_chip_auto_apply', 'c-old']])
    expect(asked).toHaveLength(CHIP_AUTO.maxVisitors)
    expect(asked.slice(0, 3)).toEqual([hx(1), hx(2), hx(3)])
  })
  it('걸린 방문자 목록이 전체보다 짧은 칩(다 받지 못함)은 적용하지 않는다', async () => {
    const { admin, rpcs } = fakeAdmin(base({ security_chip_scores: [scoreRow({ visitor_count: 800 })], security_probe_candidates: [] }))
    expect(await runChipCycle(admin, { now: () => NOW })).toMatchObject({ applied: 0 })
    expect(rpcs).toEqual([])
  })
  it('DB 가 거절하면(조건 미달·상한) 세기만 하고 이어서 진행한다', async () => {
    const { admin } = fakeAdmin(base(), { security_chip_auto_apply: 'TOO_YOUNG', security_chip_create: 'AUTO_DAILY_LIMIT' })
    expect(await runChipCycle(admin, { now: () => NOW })).toEqual({ ran: true, auto: true, created: 0, applied: 0, turnedOff: 0, refused: 2 })
  })
})
