/**
 * TDD: searchTrackHardeningDb.test.ts — Migration #929·#930 (Stage 전용 라이브)
 * 대상: public.search_products · get_trending_keywords · track_behavior_event · record_search_click
 * 확인: ① 세 기록 기능은 방문자·로그인 회원이 직접 부를 수 없다(서버 전용)
 *       ② 검색어 100자·한 번 200개 상한, 서버가 넘긴 회원 번호·방문자 키가 기록된다
 *       ③ 인기 검색어 = 결과가 있던 검색어 + 서로 다른 방문자 3명 이상. 한 방문자의 반복·결과 없는 검색어는 빠진다
 *       ④ 조회 기록의 상품 이름은 호출자가 적어 보낸 값이 아니라 실제 상품 이름
 *       ⑤ 개수 20개·기간 30일 상한
 * 자체 자료(고유 꼬리표)만 만들고 지운다.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { createClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_ANON_KEY, PUBLIC_SUPABASE_URL } from '$env/static/public'

const isStage = PUBLIC_SUPABASE_URL.includes('ezyvffjvuwmtuhpxdjrw')
const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })
const anon = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false } })
const tag = `h${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
const sessionPrefix = `tdd-${tag}-`
const productName = `TDD하드닝 ${tag} 카메라`
const productIds: string[] = []
const queries = new Set<string>()
const NIL = '00000000-0000-4000-8000-000000000000'

async function trending(limit = 20, days = 1): Promise<string[]> {
  const { data, error } = await admin.rpc('get_trending_keywords', { p_limit: limit, p_days: days })
  if (error) throw new Error(`get_trending_keywords 실패: ${error.message}`)
  return (data ?? []) as string[]
}

async function addSearchLogs(query: string, actors: number, perActor: number, resultCount: number): Promise<void> {
  queries.add(query)
  const rows = []
  for (let a = 0; a < actors; a++) for (let i = 0; i < perActor; i++) rows.push({ query, session_id: `${sessionPrefix}${query.length}-${a}`, result_count: resultCount })
  const { error } = await admin.from('search_logs').insert(rows as never)
  if (error) throw new Error(`search_logs fixture 실패: ${error.message}`)
}

afterAll(async () => {
  if (!isStage) return
  await admin.from('user_behavior_events').delete().like('session_id', `${sessionPrefix}%`)
  await admin.from('search_logs').delete().like('session_id', `${sessionPrefix}%`)
  for (const q of queries) await admin.from('search_logs').delete().eq('query', q)
  if (productIds.length) await admin.from('products').delete().in('id', productIds)
})

describe.skipIf(!isStage)('기록 기능은 서버 전용 (#930)', () => {
  it('방문자(anon)는 세 기능을 직접 부를 수 없다', async () => {
    const a = await anon.rpc('search_products', { p_query: null, p_limit: 1 })
    const b = await anon.rpc('track_behavior_event', { p_user_id: null, p_session_id: `${sessionPrefix}x`, p_event_type: 'pageview' })
    const c = await anon.rpc('record_search_click', { p_search_log_id: NIL, p_product_id: NIL })
    expect(a.error).not.toBeNull()
    expect(b.error).not.toBeNull()
    expect(c.error).not.toBeNull()
  })
  it('로그인 회원(authenticated)도 직접 부를 수 없다', async () => {
    const c = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false } })
    const { data: sess, error: signErr } = await c.auth.signInAnonymously()
    if (signErr) return // 익명 로그인이 꺼진 환경이면 건너뜀
    try {
      expect((await c.rpc('search_products', { p_query: null, p_limit: 1 })).error).not.toBeNull()
      expect((await c.rpc('track_behavior_event', { p_user_id: null, p_session_id: `${sessionPrefix}y`, p_event_type: 'pageview' })).error).not.toBeNull()
      expect((await c.rpc('record_search_click', { p_search_log_id: NIL, p_product_id: NIL })).error).not.toBeNull()
      // 행동 기록 표에 직접 써넣는 것도 막힌다(함수의 검사·횟수 제한을 건너뛰는 옛 길)
      const direct = await c.from('user_behavior_events').insert({ session_id: `${sessionPrefix}direct`, event_type: 'click', event_data: { action: 'product_view', vk: 'fake' } } as never)
      expect(direct.error).not.toBeNull()
    } finally {
      if (sess.user?.id) await admin.auth.admin.deleteUser(sess.user.id)
    }
  })
  it('인기 검색어 조회는 방문자에게 열려 있다(화면 표시용)', async () => {
    expect((await anon.rpc('get_trending_keywords', { p_limit: 6, p_days: 7 })).error).toBeNull()
  })
})

describe.skipIf(!isStage)('검색 기록 상한·신원 (#929)', () => {
  it('검색어는 100자까지만 기록되고, 서버가 넘긴 방문자 키가 남는다', async () => {
    const long = `${tag} ` + 'ㄱ'.repeat(200)
    const { data, error } = await admin.rpc('search_products', { p_query: long, p_limit: 5, p_session_id: `${sessionPrefix}s1`, p_user_id: null })
    expect(error).toBeNull()
    expect(Array.isArray(data)).toBe(true)
    const { data: logs } = await admin.from('search_logs').select('query, session_id').eq('session_id', `${sessionPrefix}s1`)
    expect(logs?.length).toBe(1)
    expect((logs?.[0] as { query: string }).query.length).toBe(100)
  })
  it('한 번에 200개를 넘겨 받지 못한다', async () => {
    const { data, error } = await admin.rpc('search_products', { p_query: null, p_limit: 100000 })
    expect(error).toBeNull()
    expect((data ?? []).length).toBeLessThanOrEqual(200)
  })
  it('쪽·개수에 음수·NULL 이 와도 오류 없이 동작한다', async () => {
    const r = await admin.rpc('search_products', { p_query: null, p_limit: -5, p_page: -3 })
    expect(r.error).toBeNull()
    expect((r.data ?? []).length).toBeLessThanOrEqual(1)
  })
  it('실행 위치가 고정돼 있다', async () => {
    const { data } = await admin.rpc('search_products', { p_query: null, p_limit: 1 })
    expect(Array.isArray(data)).toBe(true) // 고정 뒤에도 유사도 함수 등을 찾는다
  })
})

describe.skipIf(!isStage)('인기 검색어 (#929)', () => {
  it('개수 20개 상한', async () => {
    expect((await trending(100000, 100000)).length).toBeLessThanOrEqual(20)
  })
  it('한 방문자가 수백 번 검색한 말·결과가 없던 말은 빠지고, 여러 방문자가 검색한 말은 오른다', async () => {
    const spam = `${tag} 도배문구`
    const noResult = `${tag} 결과없음`
    const real = `${tag} 진짜인기`
    await addSearchLogs(spam, 2, 300, 5) // 방문자 2명이 600번
    await addSearchLogs(noResult, 400, 1, 0) // 400명이지만 결과 0건
    await addSearchLogs(real, 400, 1, 3) // 400명·결과 있음
    const top = await trending(20, 1)
    expect(top).toContain(real.toLowerCase())
    expect(top).not.toContain(spam.toLowerCase())
    expect(top).not.toContain(noResult.toLowerCase())
  }, 60000)
  it('조회 기록은 호출자가 적어 보낸 이름이 아니라 실제 상품 이름으로 센다', async () => {
    const { data: p, error: pErr } = await admin.from('products').insert({ name: productName, category: 'camera', is_active: true } as never).select('id').single()
    if (pErr || !p) throw new Error(`상품 fixture 실패: ${pErr?.message}`)
    const pid = (p as { id: string }).id
    productIds.push(pid)
    const fake = `${tag} 가짜이름`
    const rows = Array.from({ length: 500 }, (_, i) => ({
      session_id: `${sessionPrefix}v${i}`, event_type: 'click',
      event_data: { action: 'product_view', product_id: pid, product_name: fake },
    }))
    const { error } = await admin.from('user_behavior_events').insert(rows as never)
    if (error) throw new Error(`조회 기록 fixture 실패: ${error.message}`)
    // 상품과 연결되지 않는 조회 기록(없는 상품 번호)은 세지 않는다
    const ghost = Array.from({ length: 500 }, (_, i) => ({
      session_id: `${sessionPrefix}g${i}`, event_type: 'click',
      event_data: { action: 'product_view', product_id: NIL, product_name: `${tag} 유령상품` },
    }))
    await admin.from('user_behavior_events').insert(ghost as never)
    // 한 방문자(서버가 붙인 방문자 키가 같음)가 접속 번호만 바꿔 가며 다른 상품을 5,000번 본 척해도 1명으로 센다
    const { data: p2 } = await admin.from('products').insert({ name: `${productName} 둘`, category: 'camera', is_active: true } as never).select('id').single()
    const pid2 = (p2 as { id: string }).id
    productIds.push(pid2)
    const oneVisitor = Array.from({ length: 5000 }, (_, i) => ({
      session_id: `${sessionPrefix}w${i}`, event_type: 'click',
      event_data: { action: 'product_view', product_id: pid2, vk: `ip:${tag}` },
    }))
    for (let i = 0; i < oneVisitor.length; i += 1000) await admin.from('user_behavior_events').insert(oneVisitor.slice(i, i + 1000) as never)
    // 조회 기록 6,000건에서도 방문자(anon) 제한 시간 3초 안에 끝난다 — 화면은 방문자 권한으로 부른다
    const t0 = Date.now()
    expect((await anon.rpc('get_trending_keywords', { p_limit: 20, p_days: 1 })).error).toBeNull()
    expect(Date.now() - t0).toBeLessThan(2500)
    const top = await trending(20, 1)
    expect(top).toContain(productName.toLowerCase())
    // 1명으로 세므로 500명이 본 상품보다 뒤(또는 목록 밖)
    const second = top.indexOf(`${productName} 둘`.toLowerCase())
    if (second >= 0) expect(second).toBeGreaterThan(top.indexOf(productName.toLowerCase()))
    expect(top).not.toContain(fake.toLowerCase())
    expect(top).not.toContain(`${tag} 유령상품`.toLowerCase())
  }, 60000)
})

describe.skipIf(!isStage)('행동 기록 (#929)', () => {
  it('서버 호출이면 서버가 넘긴 회원 번호를 저장한다', async () => {
    const c = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false } })
    const { data: sess, error: signErr } = await c.auth.signInAnonymously()
    if (signErr || !sess.user) return
    try {
      const sid = `${sessionPrefix}u1`
      const { data: id, error } = await admin.rpc('track_behavior_event', { p_user_id: sess.user.id, p_session_id: sid, p_event_type: 'pageview', p_event_data: { title: 't' } })
      expect(error).toBeNull()
      expect(typeof id).toBe('string')
      const { data: row } = await admin.from('user_behavior_events').select('user_id').eq('session_id', sid).single()
      expect((row as { user_id: string | null }).user_id).toBe(sess.user.id)
      await admin.from('user_behavior_events').delete().eq('session_id', sid)
    } finally {
      await admin.auth.admin.deleteUser(sess.user.id)
    }
  })
  it('입력 검사는 그대로다 — 허용되지 않은 종류는 저장하지 않는다', async () => {
    const { data, error } = await admin.rpc('track_behavior_event', { p_user_id: null, p_session_id: `${sessionPrefix}u2`, p_event_type: 'admin' })
    expect(error).toBeNull()
    expect(data).toBeNull()
  })
})

describe.skipIf(!isStage)("'많이 본 순'은 서버가 정한 방문자 수로 센다 (#931)", () => {
  async function makeProduct(suffix: string): Promise<string> {
    const { data, error } = await admin.from('products').insert({ name: `${productName} ${suffix}`, category: 'camera', is_active: true } as never).select('id').single()
    if (error || !data) throw new Error(`상품 fixture 실패: ${error?.message}`)
    const id = (data as { id: string }).id
    productIds.push(id)
    return id
  }
  async function insertEvents(rows: unknown[]): Promise<void> {
    for (let i = 0; i < rows.length; i += 1000) {
      const { error } = await admin.from('user_behavior_events').insert(rows.slice(i, i + 1000) as never)
      if (error) throw new Error(`기록 fixture 실패: ${error.message}`)
    }
  }

  it('상품 목록 많이 본 순 — 한 방문자의 5,000번보다 서로 다른 600명이 앞선다', async () => {
    const many = await makeProduct('여럿')
    const one = await makeProduct('혼자')
    await insertEvents(Array.from({ length: 600 }, (_, i) => ({
      session_id: `${sessionPrefix}m${i}`, event_type: 'click', event_data: { action: 'product_view', product_id: many, vk: `ip:${tag}m${i}` },
    })))
    await insertEvents(Array.from({ length: 5000 }, (_, i) => ({
      session_id: `${sessionPrefix}o${i}`, event_type: 'click', event_data: { action: 'product_view', product_id: one, vk: `ip:${tag}one` },
    })))
    for (const fn of ['get_products_sorted', 'get_most_viewed_products'] as const) {
      const args = fn === 'get_products_sorted' ? { p_category: 'camera', p_sort: 'views', p_limit: 200 } : { p_category: 'camera', p_limit: 200 }
      const { data, error } = await anon.rpc(fn, args)
      expect(error).toBeNull()
      const ids = ((data ?? []) as Array<{ product_id: string }>).map((r) => r.product_id)
      const iMany = ids.indexOf(many)
      const iOne = ids.indexOf(one)
      expect(iMany).toBeGreaterThanOrEqual(0)
      if (iOne >= 0) expect(iOne).toBeGreaterThan(iMany)
    }
  }, 90000)

  // 검색 인기 점수 재료(refresh_product_view_stats)는 계산이 40초쯤 걸려(기존부터, API 제한 8초 초과) 여기서 부르지 않는다.
  // 2026-12-22 Stage 수동 확인: 접속 번호만 바꾼 300번 조회 = 방문자 1명, 서로 다른 방문자 키 3개 = 3명.
})
