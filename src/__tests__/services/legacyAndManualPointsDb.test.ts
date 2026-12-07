/**
 * 레거시 적립금 이전(#889)·대여이력 직접 입력(#890·#891) DB 함수의 지급·회수 — Stage 라이브 통합테스트.
 * 임시 사용자는 이 파일이 만들고 반드시 삭제한다. Stage 가 아니면 실행하지 않는다.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY } from '$env/static/public'

const IS_STAGE = PUBLIC_SUPABASE_URL.includes('ezyvffjvuwmtuhpxdjrw')
const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })
const anon = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false } })
const created: string[] = []

async function newUser(): Promise<string> {
  const email = `tdd-legacypts-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`
  const { data, error } = await admin.auth.admin.createUser({ email, password: `T!${Math.random().toString(36).slice(2)}aA1`, email_confirm: true })
  if (error || !data.user) throw new Error(`user 생성 실패: ${error?.message}`)
  created.push(data.user.id)
  return data.user.id
}

async function profile(uid: string) {
  const { data, error } = await admin.from('user_profiles').select('points, rental_count, late_return_count, damage_count').eq('user_id', uid).single()
  if (error) throw new Error(error.message)
  return data as { points: number; rental_count: number; late_return_count: number; damage_count: number }
}

async function txs(uid: string, refType: string) {
  const { data, error } = await admin.from('point_transactions').select('type, amount, balance_after, expires_at').eq('user_id', uid).eq('ref_type', refType).order('created_at')
  if (error) throw new Error(error.message)
  return (data ?? []) as Array<{ type: string; amount: number; balance_after: number; expires_at: string | null }>
}

const grant = (uid: string, amount: number) => admin.rpc('grant_legacy_points', { p_user_id: uid, p_amount: amount })

const addArgs = (uid: string, over: Record<string, unknown> = {}) => ({
  p_user_id: uid, p_product_name: 'TDD 장비', p_start_date: '2026-01-01', p_end_date: '2026-01-02',
  p_rental_fee: 100000, p_is_late: false, p_is_damaged: false, p_memo: null, p_admin_id: null, ...over,
})
async function add(uid: string, over: Record<string, unknown> = {}) {
  const { data, error } = await admin.rpc('cms_add_manual_rental_history', addArgs(uid, over))
  if (error) throw new Error(error.message)
  return data as { ok: boolean; id: number; points: number; error?: string }
}
const del = (id: number) => admin.rpc('cms_delete_manual_rental_history', { p_id: id, p_admin_id: null })

let rate = 0

describe.runIf(IS_STAGE)('레거시 적립금·직접 입력 포인트 (Stage)', () => {
  beforeAll(async () => {
    const { data, error } = await admin.from('point_earn_rules').select('rate').eq('event_type', 'rental_complete').eq('is_active', true).single()
    if (error) throw new Error(error.message)
    rate = Number((data as { rate: number }).rate)
  })

  afterAll(async () => {
    for (const uid of created) {
      await admin.from('point_transactions').delete().eq('user_id', uid)
      const { error } = await admin.auth.admin.deleteUser(uid)
      if (error) console.error('[tdd cleanup] 사용자 삭제 실패:', uid, error.message)
    }
  })

  it('이전 적립금은 한 번만 지급되고 만료일이 없다', async () => {
    const uid = await newUser()
    expect((await grant(uid, 1354)).data).toMatchObject({ ok: true, granted: true, new_balance: 1354 })
    expect((await grant(uid, 1354)).data).toMatchObject({ ok: true, granted: false })
    expect((await grant(uid, 999)).data).toMatchObject({ ok: true, granted: false })
    expect((await profile(uid)).points).toBe(1354)
    expect(await txs(uid, 'legacy_import')).toEqual([{ type: 'admin_grant', amount: 1354, balance_after: 1354, expires_at: null }])
  })

  it('동시에 여러 번 호출해도 한 번만 반영된다', async () => {
    const uid = await newUser()
    await Promise.all([grant(uid, 500), grant(uid, 500), grant(uid, 500), grant(uid, 500)])
    expect((await profile(uid)).points).toBe(500)
    expect(await txs(uid, 'legacy_import')).toHaveLength(1)
  })

  it('0·음수·1억 초과·없는 회원은 거절한다', async () => {
    const uid = await newUser()
    for (const amount of [0, -1, 100_000_001]) expect((await grant(uid, amount)).data).toMatchObject({ ok: false, error: 'INVALID_AMOUNT' })
    expect((await grant('00000000-0000-4000-8000-000000000000', 100)).data).toMatchObject({ ok: false, error: 'USER_NOT_FOUND' })
    expect((await profile(uid)).points).toBe(0)
  })

  it('비로그인 키로는 지급·추가·삭제 함수를 실행할 수 없다', async () => {
    const uid = await newUser()
    const calls = await Promise.all([
      anon.rpc('grant_legacy_points', { p_user_id: uid, p_amount: 100 }),
      anon.rpc('cms_add_manual_rental_history', addArgs(uid)),
      anon.rpc('cms_delete_manual_rental_history', { p_id: 1, p_admin_id: null }),
    ])
    for (const c of calls) expect(c.error?.code).toBe('42501')
    expect((await profile(uid)).points).toBe(0)
  })

  it('직접 입력은 요금×적립률을 적립하고 횟수를 올리며, 삭제하면 음수 내역으로 회수한다', async () => {
    const uid = await newUser()
    const expected = Math.floor(100000 * rate)
    expect(expected).toBeGreaterThan(0)
    const r = await add(uid, { p_is_late: true, p_is_damaged: true })
    expect(r).toMatchObject({ ok: true, points: expected })
    expect(await profile(uid)).toEqual({ points: expected, rental_count: 1, late_return_count: 1, damage_count: 1 })

    expect((await del(r.id)).data).toMatchObject({ ok: true })
    expect(await profile(uid)).toEqual({ points: 0, rental_count: 0, late_return_count: 0, damage_count: 0 })
    expect((await txs(uid, 'manual_rental_history')).map((t) => [t.type, t.amount, t.balance_after])).toEqual([
      ['earn', expected, expected],
      ['admin_deduct', -expected, 0],
    ])
    expect((await del(r.id)).data).toMatchObject({ ok: false, error: 'NOT_FOUND' })
    expect(await txs(uid, 'manual_rental_history')).toHaveLength(2)
  })

  it('이미 써 버린 포인트는 남은 한도까지만 회수해 잔액이 음수가 되지 않는다', async () => {
    const uid = await newUser()
    const r = await add(uid)
    const { error } = await admin.from('user_profiles').update({ points: 10 }).eq('user_id', uid)
    expect(error).toBeNull()
    await del(r.id)
    expect((await profile(uid)).points).toBe(0)
    expect((await txs(uid, 'manual_rental_history')).at(-1)).toMatchObject({ type: 'admin_deduct', amount: -10 })
  })

  it('요금 0원은 횟수만 올리고 포인트 내역을 만들지 않는다', async () => {
    const uid = await newUser()
    expect(await add(uid, { p_rental_fee: 0 })).toMatchObject({ ok: true, points: 0 })
    expect(await profile(uid)).toMatchObject({ points: 0, rental_count: 1 })
    expect(await txs(uid, 'manual_rental_history')).toHaveLength(0)
  })

  it('잘못된 입력은 DB에서도 거절한다', async () => {
    const uid = await newUser()
    const bad = [
      { p_product_name: 'ㄱ'.repeat(101) }, { p_product_name: '  ' }, { p_memo: 'ㄱ'.repeat(501) },
      { p_end_date: '2025-12-31' }, { p_rental_fee: -1 }, { p_rental_fee: 100_000_001 },
    ]
    for (const over of bad) expect(await add(uid, over)).toMatchObject({ ok: false, error: 'INVALID_INPUT' })
    expect(await profile(uid)).toMatchObject({ points: 0, rental_count: 0 })
  })
})
