import { afterAll, describe, expect, it } from 'vitest'
import { createClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_ANON_KEY, PUBLIC_SUPABASE_URL } from '$env/static/public'
import { summarizeEvents, trainSignatureModel } from '$lib/server/guard/learner/eventLearning'
import { cleanupLearning, fetchBlocksSince, fetchDailyRows, fetchEventsSince, fetchLatestModel, fetchLearningSettings, mergeVisits, saveModel, upsertDailyRows } from '$lib/server/guard/learner/store'

/**
 * 보안 관제 고도화 1단계 저장소 — Stage DB 라이브 테스트 (Migration #926)
 *
 * 완료기준:
 *   정상동작: 방문 요약은 같은 (방문자, 묶음)에 더해지고, 탐지 기록 요약·학습 결과가 저장·조회된다.
 *   막아야할것: 서버 밖(비로그인 키)에서는 표를 읽거나 함수를 부를 수 없다. 모양이 틀린 줄은 저장되지 않는다.
 * 이 시험이 만든 줄은 끝날 때 모두 지운다(시험용 해시·날짜로만 구분).
 */

const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
const anon = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY)
const HASH = 'f00dfeed'.repeat(4)
const TEST_DAY = '2026-11-30'
const bucket = new Date(Math.floor(Date.now() / 300_000) * 300_000).toISOString()
const visit = (o: Record<string, unknown>) => ({
  visitor: HASH, bucket, requests: 0, pages: 0, data_reqs: 0, api_reqs: 0, not_found: 0, errors: 0, searches: 0, search_variety: 0,
  seq_hits: 0, ua_changes: 0, gap_count: 0, gap_sum_ms: 0, gap_sq_sum: 0, transitions: {}, flagged: false, automated: false, staff: false, ...o,
})

afterAll(async () => {
  await admin.from('security_visit_summaries').delete().eq('visitor_hash', HASH)
  await admin.from('security_learn_daily').delete().eq('visitor_hash', HASH)
  await admin.from('security_learn_models').delete().eq('day', TEST_DAY)
})

describe('보안 학습 저장소 (#926)', () => {
  it('스위치와 대응 단계를 읽는다', async () => {
    const s = await fetchLearningSettings(admin)
    expect(Object.keys(s).sort()).toEqual(['blockRequestedAt', 'collect', 'decoy', 'learn', 'mode', 'modeChangedAt', 'modeReason', 'respond'])
    expect(['observe', 'soft', 'block']).toContain(s.mode)
  })

  it('방문 요약은 같은 방문자·같은 묶음에 더해진다', async () => {
    expect(await mergeVisits(admin, [visit({ requests: 3, pages: 2, api_reqs: 1, gap_count: 2, gap_sum_ms: 3000, transitions: { 'page>api': 1 } })])).toBe(1)
    expect(await mergeVisits(admin, [visit({ requests: 2, pages: 2, not_found: 1, transitions: { 'page>api': 2, 'page>page': 1 }, flagged: true, automated: true })])).toBe(1)
    const { data } = await admin.from('security_visit_summaries').select('requests,pages,api_reqs,not_found,gap_sum_ms,transitions,flagged').eq('visitor_hash', HASH)
    expect(data).toEqual([{ requests: 5, pages: 4, api_reqs: 1, not_found: 1, gap_sum_ms: 3000, transitions: { 'page>api': 3, 'page>page': 1 }, flagged: true }])
    // 자동 프로그램 표시(#932) — 한 번이라도 참이면 참으로 남는다
    expect(await mergeVisits(admin, [visit({ requests: 1 })])).toBe(1)
    const { data: auto } = await admin.from('security_visit_summaries').select('requests,automated').eq('visitor_hash', HASH)
    expect(auto).toEqual([{ requests: 6, automated: true }])
    // 직원 접속 표시(#933) — 요청이 없는 '표시만 있는 줄'도 받고, 한 번이라도 참이면 참으로 남는다
    expect(await mergeVisits(admin, [visit({ staff: true })])).toBe(1)
    expect(await mergeVisits(admin, [visit({ requests: 1 })])).toBe(1)
    const { data: staff } = await admin.from('security_visit_summaries').select('requests,automated,staff').eq('visitor_hash', HASH)
    expect(staff).toEqual([{ requests: 7, automated: true, staff: true }])
  })

  it('해시 모양이 아니거나 시각이 오래된 줄은 저장하지 않는다', async () => {
    const old = new Date(Date.now() - 3 * 86_400_000).toISOString()
    expect(await mergeVisits(admin, [visit({ visitor: '203.0.113.7', requests: 1 }), visit({ visitor: 'e'.repeat(32), bucket: old, requests: 1 })] as never)).toBe(0)
  })

  it('실제 탐지 기록을 읽어 요약으로 줄일 수 있다(조회만)', async () => {
    const since = new Date(Date.now() - 14 * 86_400_000).toISOString()
    const [events, blocks] = await Promise.all([fetchEventsSince(admin, since, 2000), fetchBlocksSince(admin, since)])
    const rows = summarizeEvents(events, blocks, () => HASH, null)
    expect(rows.reduce((n, r) => n + r.events, 0)).toBe(events.length)
    for (const r of rows) expect(['attack', 'benign', 'unknown']).toContain(r.label)
  })

  it('탐지 기록 요약과 학습 결과를 저장하고 다시 읽는다', async () => {
    const rows = Array.from({ length: 6 }, (_, i) => ({
      visitor_hash: HASH, day: `2026-11-${String(20 + i).padStart(2, '0')}`, events: 2, score_sum: 60, max_severity: 2, blocked_hits: 0, ua_kinds: 1, mean_gap_sec: 1.5,
      categories: { probe: 2 }, signatures: { probe_env_file: 2 }, label: 'attack' as const, shadow_score: null,
    }))
    await upsertDailyRows(admin, rows)
    await upsertDailyRows(admin, rows) // 다시 돌려도 줄이 늘지 않는다
    const back = (await fetchDailyRows(admin, '2026-11-01')).filter((r) => r.visitor_hash === HASH)
    expect(back).toHaveLength(6)
    expect(back[0]).toMatchObject({ label: 'attack', signatures: { probe_env_file: 2 } })

    // 같은 접속지가 여러 날 잡혀도 접속지 1곳으로 센다(기본 기준 5곳에는 모자라 배우지 않는다)
    expect(trainSignatureModel(back, null).status).toBe('skipped')
    const result = trainSignatureModel(back, null, { minAttack: 1 })
    expect(result.status).toBe('trained')
    await saveModel(admin, TEST_DAY, result)
    const { data } = await admin.from('security_learn_models').select('status,reason,model').eq('day', TEST_DAY).single()
    expect(data).toMatchObject({ status: 'trained', reason: 'ok', model: { version: 1, weights: { probe_env_file: { attack: 1, benign: 0 } } } })
    // 더 최근에 배운 값이 없으면 이 값이 읽힌다(있으면 그쪽이 우선)
    expect((await fetchLatestModel(admin))?.version).toBe(1)
  })

  it('보관 기간 정리는 기간 안의 줄을 지우지 않는다', async () => {
    await cleanupLearning(admin, 14, 90, 180)
    const { count } = await admin.from('security_learn_daily').select('*', { count: 'exact', head: true }).eq('visitor_hash', HASH)
    expect(count).toBe(6)
  })

  it('서버 밖에서는 표를 읽거나 함수를 부를 수 없다', async () => {
    for (const t of ['security_learning_settings', 'security_visit_summaries', 'security_learn_daily', 'security_learn_models']) {
      const { data, error } = await anon.from(t).select('*').limit(1)
      expect(error !== null || (data ?? []).length === 0, t).toBe(true)
    }
    expect((await anon.rpc('security_visit_merge', { p_rows: [visit({ requests: 1 })] })).error).not.toBeNull()
    expect((await anon.rpc('security_learning_cleanup')).error).not.toBeNull()
    expect((await anon.rpc('security_learning_set_mode', { p_mode: 'observe' })).error).not.toBeNull()
  })

  it('차단 단계는 승인자 없이 올릴 수 없고, 승인 요청이 서 있지 않으면 승인자가 있어도 올릴 수 없다(#927)', async () => {
    const { data: before } = await admin.from('security_learning_settings').select('response_mode,block_requested_at').eq('id', 1).single()
    expect((await admin.rpc('security_learning_set_mode', { p_mode: 'block' })).error?.message).toContain('APPROVAL_REQUIRED')
    expect((await admin.rpc('security_learning_set_mode', { p_mode: 'nuke' })).error?.message).toContain('INVALID_MODE')
    if (before?.response_mode !== 'soft' || !before.block_requested_at) {
      expect((await admin.rpc('security_learning_set_mode', { p_mode: 'block', p_by: '00000000-0000-4000-8000-000000000001' })).error?.message).toContain('NOT_READY')
    }
    // 승인 기록 없이 표를 직접 고쳐 차단 단계로 만들 수도 없다
    expect((await admin.from('security_learning_settings').update({ response_mode: 'block' }).eq('id', 1).is('block_approved_by', null)).error).not.toBeNull()
    const { data: after } = await admin.from('security_learning_settings').select('response_mode,block_requested_at').eq('id', 1).single()
    expect(after).toEqual(before)
  })
})
