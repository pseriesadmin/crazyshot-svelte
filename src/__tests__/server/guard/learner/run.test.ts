import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { runDailyLearning } from '$lib/server/guard/learner/run'

const NOW = Date.UTC(2026, 11, 21, 18, 20, 0)

interface Db {
  settings: Record<string, unknown> | null
  visits?: Array<Record<string, unknown>>
  /** true 면 행동 판별 칸이 아직 없는 DB(#927 전)처럼 군다 */
  noBehavior?: boolean
  events: Array<Record<string, unknown>>
  blocks: Array<Record<string, unknown>>
  daily: Map<string, Record<string, unknown>>
  models: Map<string, Record<string, unknown>>
  rpcs: Array<[string, Record<string, unknown>]>
  gtes?: Array<[string, string]>
  settingsError?: boolean
  /** 관리자가 '정상으로 표시'한 기록 */
  marks?: Array<Record<string, unknown>>
  /** true 면 되돌리기 칸·조치 표가 아직 없는 DB(#928 전)처럼 군다 */
  noControls?: boolean
}

/** 필요한 호출만 흉내 내는 가짜 DB — 체인 끝에서 await 하면 결과가 나온다 */
function fakeAdmin(db: Db): SupabaseClient {
  const result = (table: string, f: { status?: string; bstatus?: string; lt?: string; live?: boolean }) => {
    if (table === 'security_ip_controls') return db.marks ?? []
    if (table === 'security_visit_summaries') return db.visits ?? []
    if (table === 'security_events') return db.events
    if (table === 'security_blocked_ips') return db.blocks
    if (table === 'security_learn_daily') return [...db.daily.values()]
    if (table === 'security_learn_models') return [...db.models.values()].filter((m) => (!f.status || m.status === f.status) && (!f.bstatus || m.behavior_status === f.bstatus) && (!f.lt || String(m.day) < f.lt) && (!f.live || !m.retired_at)).sort((a, b) => String(b.day).localeCompare(String(a.day)))
    return []
  }
  const from = (table: string) => {
    const f: { status?: string; bstatus?: string; lt?: string; live?: boolean; from?: number; to?: number; patch?: Record<string, unknown> } = {}
    const chain: Record<string, unknown> = {
      select: () => chain,
      gte: (_c: string, v: string) => { db.gtes?.push([table, v]); return chain },
      order: () => chain,
      limit: () => chain,
      is: () => { f.live = true; return chain },
      eq: (col: string, v: string) => {
        if (col === 'status') f.status = v
        if (col === 'behavior_status') f.bstatus = v
        if (col === 'day' && f.patch) { const row = db.models.get(v); if (row) Object.assign(row, f.patch); return Promise.resolve({ error: db.noBehavior ? { message: 'column does not exist' } : null }) }
        return chain
      },
      lt: (_c: string, v: string) => { f.lt = v; return chain },
      update: (patch: Record<string, unknown>) => { f.patch = patch; return chain },
      range: (a: number, b: number) => { f.from = a; f.to = b; return chain },
      maybeSingle: async () => (f.live && db.noControls ? { data: null, error: { message: 'column retired_at does not exist' } } : table === 'security_learning_settings' && db.settingsError ? { data: null, error: { message: 'relation does not exist' } } : f.bstatus && db.noBehavior ? { data: null, error: { message: 'column does not exist' } } : { data: table === 'security_learning_settings' ? db.settings : (result(table, f)[0] ?? null), error: null }),
      upsert: async (rows: Record<string, unknown> | Array<Record<string, unknown>>) => {
        for (const r of Array.isArray(rows) ? rows : [rows]) {
          if (table === 'security_learn_daily') db.daily.set(`${r.visitor_hash}|${r.day}`, r)
          else if (table === 'security_learn_models') db.models.set(String(r.day), r)
        }
        return { error: null }
      },
      then: (ok: (v: { data: unknown[] | null; error: { message: string } | null }) => unknown) => {
        if (table === 'security_ip_controls' && db.noControls) return Promise.resolve({ data: null, error: { message: 'relation does not exist' } }).then(ok)
        const all = result(table, f)
        return Promise.resolve({ data: f.from === undefined ? all : all.slice(f.from, (f.to ?? 0) + 1), error: null as null }).then(ok)
      },
    }
    return chain
  }
  const rpc = async (name: string, args: Record<string, unknown>) => {
    db.rpcs.push([name, args])
    if (name === 'security_learning_set_mode') {
      if (db.settings && !args.p_request_block) db.settings.response_mode = args.p_mode
      if (db.settings && args.p_request_block) db.settings.block_requested_at = 'now'
      return { data: db.settings?.response_mode ?? 'observe', error: null }
    }
    return { data: 3, error: null }
  }
  return { from, rpc } as unknown as SupabaseClient
}

const emptyDb = (): Db => ({ settings: { decoy_enabled: true, collect_enabled: true, learn_enabled: true }, events: [], blocks: [], daily: new Map(), models: new Map(), rpcs: [] })
const event = (ip: string, signature: string, at = '2026-12-20T01:00:00Z') => ({ ip_address: ip, created_at: at, category: 'probe', signature, severity: 2, score: 30, user_agent: 'x', action: 'observed' })
const hash = (ip: string) => `hash-${ip}`

describe('매일 학습 실행', () => {
  it('스위치가 꺼져 있으면 정리만 하고 배우지 않는다', async () => {
    const db = emptyDb()
    db.settings = { decoy_enabled: true, collect_enabled: true, learn_enabled: false }
    db.events = [event('1.1.1.1', 'probe_env_file')]
    expect(await runDailyLearning(fakeAdmin(db), { hash, now: () => NOW })).toEqual({ ran: false, skipped: 'off', cleaned: 3 })
    expect(db.daily.size).toBe(0)
    expect(db.rpcs[0]).toEqual(['security_learning_cleanup', { p_visit_days: 14, p_daily_days: 90, p_model_days: 180 }])
  })
  it('스위치 표를 읽지 못하면(DB 준비 전) 아무것도 하지 않고 조용히 건너뛴다', async () => {
    const db = emptyDb()
    db.settingsError = true
    db.events = [event('1.1.1.1', 'probe_env_file')]
    expect(await runDailyLearning(fakeAdmin(db), { hash, now: () => NOW })).toEqual({ ran: false, skipped: 'not_ready' })
    expect(db.rpcs).toHaveLength(0)
    expect(db.daily.size).toBe(0)
  })
  it('탐지 기록은 날짜 시작부터 읽는다(가장 오래된 날짜의 요약이 일부 시간대 값으로 덮이지 않게)', async () => {
    const db = emptyDb()
    db.gtes = []
    await runDailyLearning(fakeAdmin(db), { hash, now: () => NOW })
    expect(db.gtes.find(([t]) => t === 'security_events')?.[1]).toBe('2026-12-07T00:00:00.000Z')
  })
  it('해시 열쇠가 없으면 배우지 않는다(접속지를 그대로 남기지 않기 위해)', async () => {
    const db = emptyDb()
    db.events = [event('1.1.1.1', 'probe_env_file')]
    expect(await runDailyLearning(fakeAdmin(db), { hash: null, now: () => NOW })).toMatchObject({ ran: false, skipped: 'no_hash_key' })
    expect(db.daily.size).toBe(0)
  })
  it('공격 정답이 적으면 요약만 남기고 학습은 건너뛴다', async () => {
    const db = emptyDb()
    db.events = [event('1.1.1.1', 'probe_env_file'), event('2.2.2.2', 'ai_gptbot')]
    db.blocks = [{ ip_address: '1.1.1.1', blocked_at: '2026-12-20T01:01:00Z', released_by: null }]
    const r = await runDailyLearning(fakeAdmin(db), { hash, now: () => NOW })
    expect(r).toMatchObject({ ran: true, events: 2, summarized: 2, status: 'skipped', reason: 'too_few_attacks' })
    expect(db.daily.get('hash-1.1.1.1|2026-12-20')).toMatchObject({ label: 'attack' })
    expect(db.daily.get('hash-2.2.2.2|2026-12-20')).toMatchObject({ label: 'unknown' })
    expect(db.models.get('2026-12-21')).toMatchObject({ status: 'skipped', model: null })
    expect(JSON.stringify([...db.daily.values()])).not.toContain('"1.1.1.1"')
  })
  it('정답이 충분하면 배우고, 다음 날에는 그 값으로 그림자 점수를 붙인다', async () => {
    const db = emptyDb()
    const ips = ['1.1.1.1', '1.1.1.2', '1.1.1.3', '1.1.1.4', '1.1.1.5', '1.1.1.6']
    db.events = ips.map((ip) => event(ip, 'probe_env_file'))
    db.blocks = ips.map((ip) => ({ ip_address: ip, blocked_at: '2026-12-20T01:01:00Z', released_by: null }))
    const first = await runDailyLearning(fakeAdmin(db), { hash, now: () => NOW })
    expect(first).toMatchObject({ ran: true, status: 'trained', reason: 'ok' })
    expect(db.models.get('2026-12-21')?.model).toMatchObject({ version: 1, weights: { probe_env_file: { attack: 6, benign: 0 } } })
    expect(db.daily.get('hash-1.1.1.1|2026-12-20')?.shadow_score).toBeNull() // 처음에는 배운 값이 없다

    db.events.push(event('9.9.9.9', 'probe_env_file', '2026-12-21T05:00:00Z'))
    await runDailyLearning(fakeAdmin(db), { hash, now: () => NOW + 86_400_000 })
    expect(db.daily.get('hash-9.9.9.9|2026-12-21')).toMatchObject({ label: 'unknown', shadow_score: 88 })
  })
})

describe('매일 학습 실행 — 관리자 조치 반영(#928)', () => {
  it("'정상으로 표시'한 접속지는 정상 정답으로 배운다 — 그 뒤에 다시 차단됐으면 차단이 우선한다", async () => {
    const db = emptyDb()
    db.events = [event('1.1.1.1', 'probe_env_file'), event('2.2.2.2', 'probe_env_file'), event('3.3.3.3', 'probe_env_file')]
    db.blocks = [{ ip_address: '2.2.2.2', blocked_at: '2026-12-20T03:00:00Z', released_by: null }]
    db.marks = [{ ip_address: '1.1.1.1', kind: 'normal', created_at: '2026-12-20T02:00:00Z' }, { ip_address: '2.2.2.2', kind: 'normal', created_at: '2026-12-20T02:00:00Z' }]
    await runDailyLearning(fakeAdmin(db), { hash, now: () => NOW })
    expect(db.daily.get('hash-1.1.1.1|2026-12-20')).toMatchObject({ label: 'benign' })
    expect(db.daily.get('hash-2.2.2.2|2026-12-20')).toMatchObject({ label: 'attack' })
    expect(db.daily.get('hash-3.3.3.3|2026-12-20')).toMatchObject({ label: 'unknown' })
  })
  it('되돌린(내려놓은) 학습 결과는 다음 학습의 기준으로 쓰지 않는다', async () => {
    const db = emptyDb()
    const weights = (w: number) => ({ version: 1, weights: { probe_env_file: { w, attack: 6, benign: 0 } } })
    db.models.set('2026-12-19', { day: '2026-12-19', status: 'trained', model: weights(0.6) })
    db.models.set('2026-12-20', { day: '2026-12-20', status: 'trained', model: weights(0.9), retired_at: '2026-12-21T00:00:00Z' })
    db.events = [event('9.9.9.9', 'probe_env_file')]
    await runDailyLearning(fakeAdmin(db), { hash, now: () => NOW })
    const kept = Number(db.daily.get('hash-9.9.9.9|2026-12-20')?.shadow_score)
    db.models.get('2026-12-20')!.retired_at = null
    await runDailyLearning(fakeAdmin(db), { hash, now: () => NOW })
    expect(Number(db.daily.get('hash-9.9.9.9|2026-12-20')?.shadow_score)).toBeGreaterThan(kept)
  })
  it('새 표·칸이 아직 없는 DB에서도 기존대로 배운다', async () => {
    const db = emptyDb()
    db.noControls = true
    db.models.set('2026-12-20', { day: '2026-12-20', status: 'trained', model: { version: 1, weights: { probe_env_file: { w: 0.9, attack: 6, benign: 0 } } } })
    db.events = [event('9.9.9.9', 'probe_env_file')]
    const r = await runDailyLearning(fakeAdmin(db), { hash, now: () => NOW })
    expect(r.ran).toBe(true)
    expect(db.daily.get('hash-9.9.9.9|2026-12-20')?.shadow_score).toBeGreaterThan(0)
  })
})

describe('매일 학습 실행 — 행동 판별·대응 단계', () => {
  const hex = (i: number): string => i.toString(16).padStart(32, '0')
  /** 평범한 손님 묶음 — 채점할 만큼 요청이 있는 것과 적은 것이 섞여 있다 */
  const visits = (n: number): Array<Record<string, unknown>> => Array.from({ length: n }, (_, i) => ({
    visitor_hash: hex(i % 600), bucket_start: `2026-12-${String(8 + (i % 14)).padStart(2, '0')}T0${i % 10}:00:00.000Z`,
    requests: 10 + (i % 30), pages: 3 + (i % 8), data_reqs: 4 + (i % 15), api_reqs: i % 6, not_found: 0, searches: 1, search_variety: 1, seq_hits: 0, ua_changes: 0,
    gap_count: 9 + (i % 30), gap_sum_ms: 90_000, gap_sq_sum: 5e9, flagged: false,
  }))
  const settings = (o: Record<string, unknown> = {}) => ({ decoy_enabled: true, collect_enabled: true, learn_enabled: true, respond_enabled: true, response_mode: 'observe', block_requested_at: null, mode_changed_at: null, mode_reason: null, ...o })
  const modeCalls = (db: Db) => db.rpcs.filter(([n]) => n === 'security_learning_set_mode').map(([, a]) => a)

  it('방문 자료가 모자라면 관찰만으로 둔다', async () => {
    const db = emptyDb()
    db.settings = settings()
    db.visits = visits(50)
    const r = await runDailyLearning(fakeAdmin(db), { hash, now: () => NOW })
    expect(r).toMatchObject({ ran: true, behavior: 'skipped', mode: 'observe', modeReason: 'no_model' })
    expect(db.models.get('2026-12-21')).toMatchObject({ behavior: null, behavior_status: 'skipped' })
  })
  it('자료가 충분하고 잘못 본 비율이 기준 안이면 스스로 속도 제한 단계로 올린다', async () => {
    const db = emptyDb()
    db.settings = settings()
    db.visits = visits(3000)
    const r = await runDailyLearning(fakeAdmin(db), { hash, now: () => NOW })
    expect(r).toMatchObject({ behavior: 'trained', mode: 'soft', modeReason: 'ready' })
    expect(modeCalls(db)).toEqual([{ p_mode: 'soft', p_reason: 'ready', p_by: null, p_request_block: false }])
    expect(db.models.get('2026-12-21')).toMatchObject({ behavior_status: 'trained', readiness: { decision: { mode: 'soft' }, was: 'observe' } })
  })
  it('속도 제한 단계가 충분히 지나면 승인 요청만 세운다 — 차단 단계로는 절대 스스로 올리지 않는다', async () => {
    const db = emptyDb()
    db.settings = settings({ response_mode: 'soft', mode_changed_at: new Date(NOW - 8 * 86_400_000).toISOString() })
    db.visits = visits(3000)
    const r = await runDailyLearning(fakeAdmin(db), { hash, now: () => NOW })
    expect(r).toMatchObject({ mode: 'soft', blockRequested: true })
    expect(modeCalls(db).every((a) => a.p_mode !== 'block' && a.p_by === null)).toBe(true)
    expect(modeCalls(db).at(-1)).toMatchObject({ p_request_block: true })
    // 이미 요청이 서 있으면 다시 세우지 않는다
    db.rpcs.length = 0
    db.settings = settings({ response_mode: 'soft', mode_changed_at: new Date(NOW - 8 * 86_400_000).toISOString(), block_requested_at: '2026-12-20T00:00:00Z' })
    expect((await runDailyLearning(fakeAdmin(db), { hash, now: () => NOW })).blockRequested).toBeUndefined()
    expect(modeCalls(db).some((a) => a.p_request_block)).toBe(false)
  })
  it('승인된 차단 단계는 기준 안이면 건드리지 않고, 자료가 끊기면 관찰만으로 내린다', async () => {
    const db = emptyDb()
    db.settings = settings({ response_mode: 'block', mode_changed_at: new Date(NOW - 86_400_000).toISOString() })
    db.visits = visits(3000)
    expect(await runDailyLearning(fakeAdmin(db), { hash, now: () => NOW })).toMatchObject({ mode: 'block' })
    expect(modeCalls(db)).toHaveLength(0)
    db.visits = []
    db.models.clear()
    expect(await runDailyLearning(fakeAdmin(db), { hash, now: () => NOW })).toMatchObject({ mode: 'observe', modeReason: 'no_model' })
    expect(modeCalls(db)).toEqual([{ p_mode: 'observe', p_reason: 'no_model', p_by: null, p_request_block: false }])
  })
  it('자동 조정 스위치가 꺼져 있으면 배우기만 하고 관찰만으로 둔다', async () => {
    const db = emptyDb()
    db.settings = settings({ respond_enabled: false, response_mode: 'soft' })
    db.visits = visits(3000)
    expect(await runDailyLearning(fakeAdmin(db), { hash, now: () => NOW })).toMatchObject({ behavior: 'trained', mode: 'observe', modeReason: 'respond_off' })
  })
  it('행동 판별 칸이 아직 없는 DB 에서도 징후 학습은 그대로 끝난다', async () => {
    const db = emptyDb()
    db.noBehavior = true
    db.visits = visits(3000)
    const r = await runDailyLearning(fakeAdmin(db), { hash, now: () => NOW })
    expect(r).toMatchObject({ ran: true, status: 'skipped', behavior: 'not_ready' })
    expect(modeCalls(db)).toHaveLength(0)
  })
})
