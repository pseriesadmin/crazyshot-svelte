import { afterAll, describe, expect, it } from 'vitest'
import { createClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_ANON_KEY, PUBLIC_SUPABASE_URL } from '$env/static/public'

/**
 * 보안봇 DB(#907·#908·#910·#912·#914·#915) — Stage 라이브 시험. 이 시험이 만든 결과 행만 지운다.
 *  정상동작: 네 영역 자료를 읽는다. 승인은 동시에 눌러도 한 번만 잡힌다. 실패하면 사유와 함께 다시 열린다.
 *            사라진 상태는 해결로, 지나간 사건은 확인할 때까지 남고, 무시한 뒤 재발·악화하면 다시 올라온다.
 *  막아야할것: 서버 밖에서 표·함수 접근, 조치가 없는 결과의 승인.
 */
const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })
const anon = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false } })
const BY = '00000000-0000-4000-8000-000000000907'
const tag = `test:907:${Date.now()}`
const runs: number[] = []

async function seed(name: string, action: Record<string, unknown> | null): Promise<number> {
  const { data, error } = await admin.from('security_bot_findings').insert({ fingerprint: `${tag}:${name}`, area: 'guard', severity: 1, title: '시험', action }).select('id').single()
  expect(error).toBeNull()
  const id = (data as { id: number }).id
  return id
}
/** 점검 1회 — traffic 만 읽은 것으로 쳐서 다른 영역의 실제 결과는 건드리지 않는다 */
async function finish(findings: Array<{ name: string; severity?: number; kind?: string; magnitude?: number }>, failed = ['db', 'service', 'guard']) {
  const start = await admin.rpc('security_bot_start_run', { p_trigger: 'manual', p_by: null })
  expect(start.error).toBeNull()
  expect(start.data).not.toBeNull()
  runs.push(start.data as number)
  const { data, error } = await admin.rpc('security_bot_finish_run', {
    p_run: start.data, p_metrics: {}, p_failed: failed, p_baseline: null,
    p_findings: findings.map((f) => ({ fingerprint: `${tag}:${f.name}`, area: 'traffic', severity: f.severity ?? 2, title: '시험', detail: `${f.magnitude ?? 0}`, action: null, kind: f.kind ?? 'state', magnitude: f.magnitude ?? 0 })),
  })
  expect(error).toBeNull()
  return data as { new: number; severe: Array<{ id: number }> }
}
interface Row { id: number; status: string; detail: string; cleared_at: string | null }
async function rows(name: string): Promise<Row[]> {
  const { data } = await admin.from('security_bot_findings').select('id,status,detail,cleared_at').eq('fingerprint', `${tag}:${name}`).order('id')
  return (data ?? []) as Row[]
}
const dismiss = (id: number) => admin.rpc('security_bot_claim', { p_id: id, p_decision: 'dismiss', p_by: BY })

afterAll(async () => {
  await admin.from('security_bot_findings').delete().like('fingerprint', `${tag}:%`)
  if (runs.length > 0) await admin.from('security_bot_runs').delete().in('id', runs)
})

describe('보안봇 DB (#907·#908)', () => {
  it('서버 밖에서는 표도 함수도 쓸 수 없다', async () => {
    for (const t of ['security_bot_settings', 'security_bot_runs', 'security_bot_findings']) expect((await anon.from(t).select('id').limit(1)).error).not.toBeNull()
    expect((await anon.rpc('security_bot_snapshot', { p_area: 'db' })).error).not.toBeNull()
    expect((await anon.rpc('security_bot_start_run', { p_trigger: 'manual', p_by: null })).error).not.toBeNull()
    expect((await anon.rpc('security_bot_claim', { p_id: 1, p_decision: 'approve', p_by: BY })).error).not.toBeNull()
  })
  it('네 영역 자료가 판정 코드가 읽는 이름·형식 그대로 온다', async () => {
    const snap = async (a: string) => {
      const { data, error } = await admin.rpc('security_bot_snapshot', { p_area: a })
      expect(error).toBeNull()
      return data as Record<string, unknown>
    }
    const [db, traffic, service, guard] = await Promise.all(['db', 'traffic', 'service', 'guard'].map(snap))
    for (const k of ['rls_off', 'anon_write', 'open_write_policies', 'secret_exposed', 'definer_public', 'definer_no_path', 'public_buckets', 'public_views']) expect(Array.isArray(db[k]), k).toBe(true)
    for (const k of ['role_column_writable', 'role_trigger_on']) expect(typeof db[k], k).toBe('boolean')
    expect((db.definer_public as string[]).every((x) => x.endsWith(')'))).toBe(true)
    expect(Object.values(traffic.tables as Record<string, { r: number; w: number }>).every((t) => typeof t.r === 'number' && typeof t.w === 'number')).toBe(true)
    for (const k of ['anon_signups', 'signups', 'otp_sent', 'holds', 'chat_messages', 'payments_failed', 'webhooks_stuck']) expect(typeof service[k], k).toBe('number')
    expect(Array.isArray(service.pii_staff)).toBe(true)
    for (const k of ['recipients', 'events_1h', 'severe_ips_1h', 'oldest_event_days']) expect(typeof guard[k], k).toBe('number')
    for (const k of ['slow_attackers', 'repeat_blocked', 'active_blocks', 'cron_jobs']) expect(Array.isArray(guard[k]), k).toBe(true)
    expect(Object.keys(guard.settings as object).sort()).toEqual(['alert', 'auto_block', 'enabled', 'rate_limit', 'threshold', 'window'])
    expect(guard.cron_failed).toBeTypeOf('object')
    expect((await admin.rpc('security_bot_snapshot', { p_area: 'x' })).error).not.toBeNull()
  })
  it('고객·주문 정보가 본인·직원 아닌 사람에게 열린 곳이 없고, 감시 목록을 읽는다 (#910)', async () => {
    const { data, error } = await admin.rpc('security_bot_customer_guard')
    expect(error).toBeNull()
    const g = data as { customer_open: string[]; customer_rules: string[] }
    expect(g.customer_open).toEqual([])
    expect(g.customer_rules.some((x) => x.startsWith('규칙 rental_reservations.'))).toBe(true)
    expect(g.customer_rules.some((x) => x.startsWith('규칙 파일 저장소.chat_attach_select #'))).toBe(true)
    // #914: 첨부 올리기 규칙, 제한용 규칙, 예약 연결 보호도 지켜본다
    for (const re of [/^규칙 파일 저장소 올리기\.chat_attach_upload #/, /^제한용 규칙 \[\d+개\] #/, /^기능 guard_chat_session_reservation_owner\(\) \[자동\] #/]) expect(g.customer_rules.filter((x) => re.test(x)), String(re)).toHaveLength(1)
    expect((await anon.rpc('security_bot_customer_guard')).error).not.toBeNull()
  })
  it('바뀐 규칙을 확인하면 옛 지문은 기준에서 빠진다 — 옛 상태로 되돌아가도 다시 알린다 (#912)', async () => {
    const name = `기능 ${tag}()`
    const list = async (): Promise<string[]> => {
      const { data } = await admin.from('security_bot_settings').select('baseline').eq('id', 1).single()
      return ((data as { baseline: { customer_rules: string[] } }).baseline.customer_rules).filter((x) => x.includes(tag))
    }
    const set = (v: string, remove: boolean) => admin.rpc('security_bot_baseline', { p_key: 'customer_rules', p_values: [v], p_remove: remove, p_by: BY })
    expect((await set(`${name} [로그인] #11111111`, false)).error).toBeNull()
    expect((await set(`${name} [로그인 없이] #22222222`, false)).error).toBeNull()
    expect(await list()).toEqual([`${name} [로그인 없이] #22222222`])
    await set(`${name} [로그인 없이] #22222222`, true)
    // #915: 읽기 규칙과 올리기 규칙은 이름이 같아도 서로를 지우지 않는다
    const both = [`규칙 파일 저장소 올리기.${tag} #33333333`, `규칙 파일 저장소.${tag} #44444444`]
    for (const v of both) await set(v, false)
    expect((await list()).sort()).toEqual([...both].sort())
    for (const v of both) await set(v, true)
    expect(await list()).toEqual([])
  })
  it('확인하지 않은 사건은 작게 다시 생겨도 가장 컸던 내용을 지킨다 (#910)', async () => {
    await finish([{ name: 'max', kind: 'event', magnitude: 2000 }])
    await finish([])
    await finish([{ name: 'max', kind: 'event', magnitude: 300 }])
    expect((await rows('max'))[0].detail).toBe('2000')
  }, 20_000)
  it('동시에 승인해도 한 번만 잡히고, 실패하면 다시 열린다', async () => {
    const id = await seed('claim', { type: 'setting_on', key: 'enabled' })
    const claim = () => admin.rpc('security_bot_claim', { p_id: id, p_decision: 'approve', p_by: BY })
    const rs = await Promise.all([claim(), claim(), claim()])
    expect(rs.filter((r) => r.data !== null)).toHaveLength(1)
    await admin.rpc('security_bot_settle', { p_id: id, p_ok: false, p_error: '사유' })
    const { data } = await admin.from('security_bot_findings').select('status,error').eq('id', id).single()
    expect(data).toEqual({ status: 'open', error: '사유' })
  })
  it('조치가 없는 결과는 승인할 수 없고 무시만 된다', async () => {
    const id = await seed('noaction', null)
    expect((await admin.rpc('security_bot_claim', { p_id: id, p_decision: 'approve', p_by: BY })).data).toBeNull()
    expect((await admin.rpc('security_bot_claim', { p_id: id, p_decision: 'dismiss', p_by: BY })).data).not.toBeNull()
  })
  it('이미 지나간 사건은 승인할 수 없고 무시만 된다 (#914)', async () => {
    const id = await seed('gone', { type: 'setting_on', key: 'enabled' })
    await admin.from('security_bot_findings').update({ kind: 'event', cleared_at: new Date().toISOString() }).eq('id', id)
    expect((await admin.rpc('security_bot_claim', { p_id: id, p_decision: 'approve', p_by: BY })).data).toBeNull()
    expect((await dismiss(id)).data).not.toBeNull()
  })
  it('사라진 상태는 해결로 닫고, 지나간 사건은 확인할 때까지 남긴다. 못 읽은 영역은 그대로 둔다', async () => {
    await finish([{ name: 's' }, { name: 'e', kind: 'event', magnitude: 50 }])
    await finish([], ['db', 'traffic', 'service', 'guard'])
    expect((await rows('s'))[0].status).toBe('open')
    await finish([{ name: 'e', kind: 'event', magnitude: 10 }])
    expect((await rows('s'))[0].status).toBe('resolved')
    expect((await rows('e'))[0].detail).toBe('50') // 가장 컸던 때의 내용
    await finish([])
    const [e] = await rows('e')
    expect(e.status).toBe('open')
    expect(e.cleared_at).not.toBeNull()
  }, 20_000)
  it('무시한 결과는 그대로면 숨기고, 2배 넘게 커지거나 사라졌다 다시 생기거나 기간이 지나면 다시 올린다', async () => {
    const hit = (name: string, magnitude: number, severity = 2) => finish([{ name, kind: 'event', magnitude, severity }])
    await hit('d', 40)
    await dismiss((await rows('d'))[0].id)
    expect((await hit('d', 80)).new).toBe(0)
    expect((await hit('d', 81)).new).toBe(1) // 악화
    await dismiss((await rows('d'))[1].id)
    await finish([])
    expect((await hit('d', 40)).new).toBe(1) // 재발
    await hit('old', 40, 3)
    const [o] = await rows('old')
    await dismiss(o.id)
    expect((await hit('old', 40, 3)).new).toBe(0)
    await admin.from('security_bot_findings').update({ decided_at: new Date(Date.now() - 25 * 3600_000).toISOString() }).eq('id', o.id)
    expect((await hit('old', 40, 3)).new).toBe(1) // 위험 등급은 하루
  }, 20_000)
  it('위험 결과는 알림 기록이 남을 때까지 계속 넘어오고, 커지면 다시 넘어온다', async () => {
    const hit = async (magnitude: number) => (await finish([{ name: 'a', kind: 'event', severity: 3, magnitude }])).severe.map((x) => x.id)
    await hit(10)
    const [{ id }] = await rows('a')
    expect(await hit(10)).toContain(id)
    await admin.from('security_bot_findings').update({ alerted_at: new Date().toISOString() }).eq('id', id)
    expect(await hit(15)).not.toContain(id)
    expect(await hit(31)).toContain(id)
  }, 20_000)
  it('점검은 동시에 하나만 돌고, 끊긴 승인은 정리 때 다시 열린다', async () => {
    const start = () => admin.rpc('security_bot_start_run', { p_trigger: 'manual', p_by: null })
    const ids = (await Promise.all([start(), start(), start()])).map((r) => r.data as number | null).filter((x): x is number => x !== null)
    runs.push(...ids)
    expect(ids).toHaveLength(1)
    await admin.from('security_bot_runs').update({ status: 'failed' }).eq('id', ids[0])
    const id = await seed('stuck', { type: 'setting_on', key: 'enabled' })
    await admin.from('security_bot_findings').update({ status: 'executing', decided_at: new Date(Date.now() - 11 * 60_000).toISOString() }).eq('id', id)
    expect((await admin.rpc('security_bot_maintain')).error).toBeNull()
    expect((await admin.from('security_bot_findings').select('status').eq('id', id).single()).data).toEqual({ status: 'open' })
  }, 20_000)
  it('정상 기준은 동시에 더해도 하나도 잃지 않고, 모르는 항목은 거절한다', async () => {
    const vals = [1, 2, 3].map((n) => `${tag}:${n}`)
    const call = (p_values: string[], p_remove: boolean, p_key = 'public_views') => admin.rpc('security_bot_baseline', { p_key, p_values, p_remove, p_by: BY })
    const read = async () => ((await admin.from('security_bot_settings').select('baseline').eq('id', 1).single()).data as { baseline: Record<string, string[]> | null }).baseline
    const before = await read()
    await Promise.all(vals.map((v) => call([v], false)))
    expect((await read())?.public_views).toEqual(expect.arrayContaining(vals))
    await call(vals, true)
    expect(((await read())?.public_views ?? []).filter((v) => vals.includes(v))).toEqual([])
    expect((await call(['x'], false, 'other')).error).not.toBeNull()
    await admin.from('security_bot_settings').update({ baseline: before, updated_by: null }).eq('id', 1)
  }, 20_000)
})
