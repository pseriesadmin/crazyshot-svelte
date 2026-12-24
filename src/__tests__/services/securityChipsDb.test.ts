import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_ANON_KEY, PUBLIC_SUPABASE_URL } from '$env/static/public'
import { parseChip } from '$lib/server/guard/chips'
import { autoApplyChip, autoOffChip, cleanupChips, createChip, fetchChipRecords, fetchChipScores, fetchChipSwitches, fetchLiveChipRows, mergeChipStats, mergeProbes, setChipAuto, setChipStatus } from '$lib/server/guard/chipStore'
import { fetchVisitorKinds } from '$lib/server/guard/learner/chipCycle'

/**
 * 필터 칩 저장소 — Stage DB 라이브 테스트 (Migration #935)
 *
 * 완료기준:
 *   정상동작: 칩은 '시험' 상태로 등록되고, 상태를 바꾸면 서버가 싣는 목록에 반영된다. 성적은 같은 칩·같은 날짜에 더해진다.
 *   막아야할것: 서버 밖(비로그인 키)에서 표를 읽거나 함수를 부르는 것, 형식이 틀리거나 너무 넓은 칩·차단 대응 칩의 등록,
 *              등록자 없는 수동 등록·적용, 없는 칩·어긋난 날짜의 성적 저장.
 * 이 시험이 만든 칩은 끝날 때 모두 지운다(note 표식으로만 구분).
 */

const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
const anon = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY)
const NOTE = 'TEST-chip-db-935'
const BY = '00000000-0000-4000-8000-000000000935'
const today = new Date().toISOString().slice(0, 10)
const hash = (n: number) => n.toString(16).padStart(32, '0')
const make = (cond: Record<string, unknown>, o: Record<string, unknown> = {}) =>
  createChip(admin, { cond, action: 'score', score: 10, category: 'probe', source: 'manual', note: NOTE, by: BY, ...o } as Parameters<typeof createChip>[1])

afterAll(async () => {
  await admin.from('security_filter_chips').delete().eq('note', NOTE)
})

describe('필터 칩 저장소 (#935)', () => {
  let id = ''

  it('칩은 시험 상태로 등록되고, 서버가 싣는 목록에서 판독기가 그대로 읽는다', async () => {
    id = await make({ pathPrefix: '/Zz-Test-Chip-935/', uaIncludes: 'zzchipbot', rate: { count: 5, windowSec: 60 } })
    const { data } = await admin.from('security_filter_chips').select('status,source,created_by').eq('id', id).single()
    expect(data).toEqual({ status: 'shadow', source: 'manual', created_by: BY })
    const row = (await fetchLiveChipRows(admin)).find((r) => (r as { id: string }).id === id)
    expect(parseChip(row)).toEqual({ id, status: 'shadow', action: 'score', score: 10, category: 'probe', cond: { pathPrefix: '/zz-test-chip-935', uaIncludes: 'zzchipbot', rate: { count: 5, windowSec: 60 } } })
  })

  it('형식이 틀리거나 너무 넓은 칩·차단 대응 칩은 등록되지 않는다', async () => {
    const bad: Array<[Record<string, unknown>, Record<string, unknown>?]> = [
      [{}], [{ method: 'GET' }], [{ browserMarks: 'absent', rate: { count: 5, windowSec: 10 } }],
      [{ pathPrefix: '/' }], [{ pathExact: '/a' }], [{ pathPrefix: 'admin' }], [{ pathSegment: 'a/b' }], [{ uaIncludes: 'Chrome' }], [{ uaIncludes: 'ab' }],
      [{ pathPrefix: '/zz-x', regex: '.*' }], [{ pathPrefix: 5 }], [{ pathPrefix: '/zz-x', method: 'FETCH' }], [{ pathPrefix: '/zz-x', browserMarks: 'maybe' }],
      [{ pathPrefix: '/zz-x', rate: { count: 1, windowSec: 60 } }], [{ pathPrefix: '/zz-x', rate: { count: 30, windowSec: 99999 } }], [{ pathPrefix: '/zz-x', rate: { count: 30 } }],
      [{ pathPrefix: '/zz-x', rate: { count: 30.5, windowSec: 60 } }],
      [{ pathPrefix: '/zz-x' }, { score: 31 }], [{ pathPrefix: '/zz-x' }, { action: 'block' }], [{ pathPrefix: '/zz-x' }, { category: 'blocked' }], [{ pathPrefix: '/zz-x' }, { source: 'robot' }],
    ]
    for (const [cond, o] of bad) await expect(make(cond, o), JSON.stringify([cond, o])).rejects.toThrow()
    // DB 가 받은 것은 판독기도 읽어야 한다(이중 구현 일치) — 받아들여지는 경계값
    const edge = await make({ pathExact: '/zz', method: 'post', browserMarks: 'present', rate: { count: 2, windowSec: 1 } }, { score: 30, action: 'throttle' })
    const row = (await fetchLiveChipRows(admin)).find((r) => (r as { id: string }).id === edge)
    expect(parseChip(row)).toMatchObject({ action: 'throttle', score: 30, cond: { pathExact: '/zz', method: 'POST' } })
  })

  it('사람이 등록·적용할 때는 등록자가 있어야 한다 — 자동 생성 칩은 등록자 없이 시험 상태까지만', async () => {
    await expect(make({ pathPrefix: '/zz-x' }, { by: null })).rejects.toThrow(/ACTOR_REQUIRED/)
    const auto = await make({ pathPrefix: '/zz-auto-935' }, { source: 'auto', by: null })
    await expect(setChipStatus(admin, auto, 'active')).rejects.toThrow(/ACTOR_REQUIRED/)
    expect(await setChipStatus(admin, auto, 'off')).toBe('off')
  })

  it('상태를 바꾸면 싣는 목록에 반영된다 — 꺼진 칩은 빠진다', async () => {
    expect(await setChipStatus(admin, id, 'active', BY)).toBe('active')
    expect(parseChip((await fetchLiveChipRows(admin)).find((r) => (r as { id: string }).id === id))?.status).toBe('active')
    expect(await setChipStatus(admin, id, 'off', BY)).toBe('off')
    expect((await fetchLiveChipRows(admin)).some((r) => (r as { id: string }).id === id)).toBe(false)
    expect(await setChipStatus(admin, id, 'shadow', BY)).toBe('shadow')
    await expect(setChipStatus(admin, id, 'block' as 'off', BY)).rejects.toThrow(/INVALID_STATUS/)
    await expect(setChipStatus(admin, '00000000-0000-4000-8000-000000000000', 'off', BY)).rejects.toThrow(/CHIP_NOT_FOUND/)
  })

  it('성적은 같은 칩·같은 날짜에 더해지고, 방문자는 겹치지 않게 센다', async () => {
    expect(await mergeChipStats(admin, [{ chip_id: id, day: today, hits: 3, guarded_hits: 1, visitors: [hash(1), hash(2)] }])).toBe(1)
    expect(await mergeChipStats(admin, [{ chip_id: id, day: today, hits: 2, guarded_hits: 0, visitors: [hash(2), hash(3), 'not-a-hash'] }])).toBe(1)
    const { data } = await admin.from('security_chip_stats').select('hits,guarded_hits').eq('chip_id', id)
    expect(data).toEqual([{ hits: 5, guarded_hits: 1 }])
    const { count } = await admin.from('security_chip_visitors').select('*', { count: 'exact', head: true }).eq('chip_id', id)
    expect(count).toBe(3)
  })

  it('없는 칩·어긋난 날짜·모양이 틀린 줄의 성적은 저장하지 않는다', async () => {
    const rows = [
      { chip_id: '00000000-0000-4000-8000-000000000000', day: today, hits: 1, guarded_hits: 0, visitors: [] },
      { chip_id: id, day: '2020-01-01', hits: 1, guarded_hits: 0, visitors: [] },
      { chip_id: id, day: today, hits: -1, guarded_hits: 0, visitors: [] },
      { chip_id: 'x', day: today, hits: 1, guarded_hits: 0, visitors: [] },
    ]
    expect(await mergeChipStats(admin, rows as Parameters<typeof mergeChipStats>[1])).toBe(0)
    const { data } = await admin.from('security_chip_stats').select('hits').eq('chip_id', id)
    expect(data).toEqual([{ hits: 5 }])
  })

  it('정리는 오래된 줄만 지운다(방금 만든 성적은 남는다)', async () => {
    expect(await cleanupChips(admin, 30)).toBeGreaterThanOrEqual(0)
    const { data } = await admin.from('security_chip_stats').select('hits').eq('chip_id', id)
    expect(data).toEqual([{ hits: 5 }])
  })

  it('서버 밖에서는 표를 읽거나 함수를 부를 수 없다', async () => {
    for (const table of ['security_filter_chips', 'security_chip_stats', 'security_chip_visitors']) {
      const r = await anon.from(table).select('*').limit(1)
      expect(r.error !== null || (r.data ?? []).length === 0, table).toBe(true)
    }
    expect((await anon.rpc('security_chip_create', { p_cond: { pathPrefix: '/zz-anon' }, p_source: 'auto' })).error).not.toBeNull()
    expect((await anon.rpc('security_chip_set_status', { p_id: id, p_status: 'active', p_by: BY })).error).not.toBeNull()
    expect((await anon.rpc('security_chip_stats_merge', { p_rows: [] })).error).not.toBeNull()
    expect((await anon.rpc('security_chip_cleanup', { p_days: 30 })).error).not.toBeNull()
    expect((await anon.from('security_filter_chips').insert({ cond: { pathPrefix: '/zz-anon' }, note: NOTE })).error).not.toBeNull()
    const { data } = await admin.from('security_filter_chips').select('status').eq('id', id).single()
    expect(data).toEqual({ status: 'shadow' })
  })
})

/**
 * 필터 칩 자가 고도화 저장소 — Stage DB 라이브 테스트 (Migration #938)
 *
 * 완료기준:
 *   정상동작: 등록·상태 변경·자동 적용·자동 끄기가 기록으로 남는다. 시험 성적이 찬 자동 속도 제한 칩은 자동 적용된다. 없는 주소 기록은 같은 날짜·주소에 더해진다.
 *   막아야할것: 같은 조건의 칩 중복, 짧은 낱말 칩, 보호 대상이 걸린 칩의 적용, 사람이 만든 칩·가산점 칩·갓 만든 칩의 자동 적용,
 *              사람이 만든 칩을 성적 이유로 자동으로 끄는 것, 서버 밖에서 새 표·함수에 닿는 것.
 * 이 시험이 만든 없는 주소 기록(표식 주소 /zz-test-938)은 끝날 때 지운다. 칩 기록은 칩을 지울 때 함께 지워진다.
 */
describe('필터 칩 자가 고도화 저장소 (#938)', () => {
  const logOf = async (chipId: string) => (await admin.from('security_chip_log').select('event,from_status,to_status,by_user,reason,detail').eq('chip_id', chipId).order('id')).data ?? []
  afterAll(async () => {
    await admin.from('security_probe_visitors').delete().eq('path_key', '/zz-test-938')
    await admin.from('security_probe_paths').delete().eq('path_key', '/zz-test-938')
  })
  const age = async (chipId: string) => { await admin.from('security_filter_chips').update({ created_at: new Date(Date.now() - 2 * 86_400_000).toISOString(), status_changed_at: new Date(Date.now() - 2 * 86_400_000).toISOString() }).eq('id', chipId) }

  it('같은 조건의 살아 있는 칩·짧은 낱말 칩은 등록되지 않는다', async () => {
    const first = await make({ pathPrefix: '/zz-dup-938' })
    await expect(make({ pathPrefix: '/zz-dup-938' })).rejects.toThrow(/CHIP_DUPLICATE/)
    await expect(make({ uaIncludes: 'zzb' })).rejects.toThrow(/COND_TOO_BROAD/)
    await expect(make({ pathSegment: 'zz' })).rejects.toThrow(/COND_TOO_BROAD/)
    await expect(make({ uaIncludes: 'Like Gecko' })).rejects.toThrow(/COND_TOO_BROAD/)
    // 끈 칩과 같은 조건은 다시 만들 수 있다(다시 만들지 말지는 생성기가 정한다)
    await setChipStatus(admin, first, 'off', BY)
    expect(await make({ pathPrefix: '/zz-dup-938' })).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('등록·상태 변경은 누가 했는지와 함께 기록된다', async () => {
    const id = await make({ pathPrefix: '/zz-log-938' })
    await setChipStatus(admin, id, 'active', BY)
    await setChipStatus(admin, id, 'active', BY)
    await setChipStatus(admin, id, 'off', BY)
    expect(await logOf(id)).toEqual([
      { event: 'create', from_status: null, to_status: 'shadow', by_user: BY, reason: 'manual', detail: null },
      { event: 'status', from_status: 'shadow', to_status: 'active', by_user: BY, reason: null, detail: null },
      { event: 'status', from_status: 'active', to_status: 'off', by_user: BY, reason: null, detail: null },
    ])
  })

  it('보호 대상이 최근에 걸린 칩은 사람도 적용할 수 없다', async () => {
    const id = await make({ pathPrefix: '/zz-guarded-938' })
    await mergeChipStats(admin, [{ chip_id: id, day: today, hits: 4, guarded_hits: 1, visitors: [hash(31)] }])
    await expect(setChipStatus(admin, id, 'active', BY)).rejects.toThrow(/GUARDED_HITS/)
    expect((await admin.from('security_filter_chips').select('status').eq('id', id).single()).data).toEqual({ status: 'shadow' })
  })

  // 자동 적용 스위치는 기본이 꺼짐이다 — 이 묶음에서만 켜고, 끝나면 원래 값으로 돌려놓는다
  let autoWas = false
  beforeAll(async () => { autoWas = (await fetchChipSwitches(admin)).auto })
  afterAll(async () => { await setChipAuto(admin, autoWas) })

  it('자동 적용 스위치가 꺼져 있으면 성적이 찬 칩도 자동 적용되지 않는다', async () => {
    await setChipAuto(admin, false)
    const id = await make({ pathPrefix: '/zz-apply-switch-938' }, { source: 'auto', by: null, action: 'throttle', score: 0 })
    await age(id)
    await mergeChipStats(admin, [{ chip_id: id, day: today, hits: 12, guarded_hits: 0, visitors: [hash(61), hash(62), hash(63)] }])
    await expect(autoApplyChip(admin, id, {})).rejects.toThrow(/AUTO_OFF/)
    expect((await fetchChipSwitches(admin)).auto).toBe(false)
  })

  it('자동 적용은 시험 성적이 찬 자동 속도 제한 칩에만 — 사람이 만든 칩·가산점 칩·갓 만든 칩·성적이 모자란 칩은 거절', async () => {
    await setChipAuto(admin, true)
    const manual = await make({ pathPrefix: '/zz-apply-manual-938' }, { action: 'throttle', score: 0 })
    await expect(autoApplyChip(admin, manual, {})).rejects.toThrow(/NOT_ELIGIBLE/)
    const scoreChip = await make({ pathPrefix: '/zz-apply-score-938' }, { source: 'auto', by: null })
    await expect(autoApplyChip(admin, scoreChip, {})).rejects.toThrow(/NOT_ELIGIBLE/)
    const id = await make({ pathPrefix: '/zz-apply-938' }, { source: 'auto', by: null, action: 'throttle', score: 0 })
    await expect(autoApplyChip(admin, id, {})).rejects.toThrow(/TOO_YOUNG/)
    // 만든 지 오래됐어도 방금 '시험'이 된 칩은 시험 기간을 다시 채워야 한다
    await admin.from('security_filter_chips').update({ created_at: new Date(Date.now() - 2 * 86_400_000).toISOString() }).eq('id', id)
    await expect(autoApplyChip(admin, id, {})).rejects.toThrow(/TOO_YOUNG/)
    await age(id)
    await expect(autoApplyChip(admin, id, {})).rejects.toThrow(/NOT_ENOUGH/)
    await mergeChipStats(admin, [{ chip_id: id, day: today, hits: 12, guarded_hits: 0, visitors: [hash(41), hash(42), hash(43)] }])
    expect((await fetchChipSwitches(admin)).enabled).toBe(true)
    await autoApplyChip(admin, id, { bad: 2, auto: 1, unknown: 0 })
    expect((await admin.from('security_filter_chips').select('status,status_changed_by').eq('id', id).single()).data).toEqual({ status: 'active', status_changed_by: null })
    expect((await logOf(id)).at(-1)).toEqual({ event: 'auto_apply', from_status: 'shadow', to_status: 'active', by_user: null, reason: 'passed', detail: { hits: 12, visitors: 3, seen: { bad: 2, auto: 1, unknown: 0 } } })
    // 성적 조회 — 화면·판정이 읽는 모양
    const scores = await fetchChipScores(admin, today, today)
    expect(scores.get(id)).toMatchObject({ hits: 12, guarded: 0, recentGuarded: 0, lastDay: today, visitorCount: 3 })
    // 목록 상한보다 방문자가 많으면 전체 수는 그대로, 목록만 짧다(다 받지 못했음을 알 수 있다)
    expect((await fetchChipScores(admin, today, today, 2)).get(id)).toMatchObject({ visitorCount: 3, visitors: [hash(41), hash(42)] })
    expect([...(scores.get(id)?.visitors ?? [])].sort()).toEqual([hash(41), hash(42), hash(43)])
    const rec = (await fetchChipRecords(admin, new Date(Date.now() - 86_400_000).toISOString())).find((c) => c.id === id)
    expect(rec).toMatchObject({ status: 'active', action: 'throttle', source: 'auto', cond: { pathPrefix: '/zz-apply-938' } })
    // 보호 대상이 걸린 자동 칩은 적용되지 않는다
    const g = await make({ pathPrefix: '/zz-apply-guarded-938' }, { source: 'auto', by: null, action: 'throttle', score: 0 })
    await age(g)
    await mergeChipStats(admin, [{ chip_id: g, day: today, hits: 12, guarded_hits: 1, visitors: [hash(41), hash(42), hash(43)] }])
    await expect(autoApplyChip(admin, g, {})).rejects.toThrow(/GUARDED_HITS/)
  })

  it('자동 끄기 — 성적 이유로는 자동 생성 칩만, 안전 차단기는 어떤 칩이든 끈다', async () => {
    const manual = await make({ pathPrefix: '/zz-off-manual-938' })
    for (const reason of ['guarded', 'customers', 'stale'] as const) await expect(autoOffChip(admin, manual, reason)).rejects.toThrow(/NOT_ELIGIBLE/)
    await expect(autoOffChip(admin, manual, 'whatever' as 'stale')).rejects.toThrow(/INVALID_REASON/)
    await autoOffChip(admin, manual, 'breaker')
    const auto = await make({ pathPrefix: '/zz-off-auto-938' }, { source: 'auto', by: null, action: 'throttle', score: 0 })
    await autoOffChip(admin, auto, 'customers')
    await autoOffChip(admin, auto, 'customers')
    expect((await logOf(manual)).at(-1)).toMatchObject({ event: 'auto_off', from_status: 'shadow', to_status: 'off', reason: 'breaker' })
    expect((await logOf(auto)).filter((r) => r.event === 'auto_off')).toHaveLength(1)
    expect((await fetchLiveChipRows(admin)).some((r) => [manual, auto].includes((r as { id: string }).id))).toBe(false)
  })

  it('없는 주소 기록은 같은 날짜·주소에 더해지고, 모양이 틀린 줄은 저장하지 않는다', async () => {
    const key = '/zz-test-938'
    const read = async () => (await admin.from('security_probe_paths').select('miss,ok,depth').eq('day', today).eq('path_key', key).maybeSingle()).data ?? { miss: 0, ok: 0, depth: 1 }
    const before = await read()
    const row = { day: today, key, depth: 1 as const, miss: 2, ok: 1, visitors: [hash(51), hash(52)] }
    expect(await mergeProbes(admin, [row, { ...row, key: '/한글', miss: 9 }, { ...row, key: 'no-slash' }, { ...row, day: '2020-01-01' }, { ...row, key: '/zz-test-938-bad', depth: 3 as 1 }])).toBe(1)
    await mergeProbes(admin, [{ ...row, miss: 1, ok: 0, visitors: [hash(52), 'not-a-hash'] }])
    expect(await read()).toEqual({ miss: Number(before.miss) + 3, ok: Number(before.ok) + 1, depth: 1 })
    const seen = (await admin.from('security_probe_visitors').select('visitor_hash').eq('day', today).eq('path_key', key)).data ?? []
    expect(seen.map((r) => r.visitor_hash).sort()).toEqual([hash(51), hash(52)])
    expect((await admin.from('security_probe_paths').select('path_key').in('path_key', ['/한글', 'no-slash', '/zz-test-938-bad'])).data).toEqual([])
    // 칩 후보 주소 — 방문자 수 조건을 채운 주소만, 전체 방문자 수·첫 구간 정상 응답 수와 함께
    const cand = async (minVisitors: number) => ((await admin.rpc('security_probe_candidates', { p_since: today, p_min_miss: 1, p_min_visitors: minVisitors, p_limit: 100 })).data ?? []) as Array<{ path_key: string; depth: number; visitor_count: number; visitors: string[]; parent_ok: number }>
    const mine = (await cand(2)).find((r) => r.path_key === key)
    expect(mine).toMatchObject({ depth: 1, visitor_count: 2, visitors: [hash(51), hash(52)] })
    expect(Number(mine?.parent_ok)).toBe(Number(before.ok) + 1)
    expect((await cand(3)).some((r) => r.path_key === key)).toBe(false)
    // 서버 권한으로도 직접 더하거나 고칠 수 없다(함수로만) — 칩 기록은 지울 수도 없다
    expect((await admin.from('security_probe_paths').insert({ day: today, path_key: '/zz-test-938-direct', depth: 1 })).error).not.toBeNull()
    expect((await admin.from('security_probe_paths').update({ miss: 0 }).eq('day', today).eq('path_key', key)).error).not.toBeNull()
    const none = '00000000-0000-4000-8000-00000000dead'
    expect((await admin.from('security_chip_log').insert({ chip_id: none, event: 'create' })).error).not.toBeNull()
    expect((await admin.from('security_chip_log').delete().eq('chip_id', none)).error).not.toBeNull()
    expect((await admin.from('security_chip_log').update({ reason: 'x' }).eq('chip_id', none)).error).not.toBeNull()
  })

  it('방문자 요약은 물은 방문자마다 한 줄씩 돌아온다 — 자료가 없는 방문자는 모름, 모양이 틀린 값은 묻지 않는다', async () => {
    const asked = [hash(71), hash(72), hash(71), 'not-a-hash']
    const kinds = await fetchVisitorKinds(admin, asked, Date.now() - 7 * 86_400_000)
    expect([...kinds.entries()].sort()).toEqual([[hash(71), 'unknown'], [hash(72), 'unknown']])
    const raw = await admin.rpc('security_visitor_facts', { p_hashes: [hash(71), 'x', hash(71)], p_since: new Date().toISOString() })
    expect(raw.data).toEqual([{ visitor_hash: hash(71), requests: 0, pages: 0, not_found: 0, flagged: false, automated: false, staff: false, severe: false }])
  })

  it('서버 밖에서는 새 표를 읽거나 새 함수를 부를 수 없다', async () => {
    for (const table of ['security_chip_log', 'security_probe_paths', 'security_probe_visitors']) {
      const r = await anon.from(table).select('*').limit(1)
      expect(r.error !== null || (r.data ?? []).length === 0, table).toBe(true)
    }
    const some = '00000000-0000-4000-8000-000000000001'
    expect((await anon.rpc('security_probe_merge', { p_rows: [] })).error).not.toBeNull()
    expect((await anon.rpc('security_chip_too_broad', { p_id: some })).error).not.toBeNull()
    expect((await anon.rpc('security_chip_auto_apply', { p_id: some, p_evidence: {} })).error).not.toBeNull()
    expect((await anon.rpc('security_chip_auto_off', { p_id: some, p_reason: 'breaker' })).error).not.toBeNull()
    expect((await anon.rpc('security_visitor_facts', { p_hashes: [], p_since: new Date().toISOString() })).error).not.toBeNull()
    expect((await anon.rpc('security_chip_scores', { p_since: today, p_recent: today, p_cap: 10 })).error).not.toBeNull()
    expect((await anon.rpc('security_probe_candidates', { p_since: today })).error).not.toBeNull()
  })
})
