/**
 * Stage DB 라이브 시험 — 비밀값 해시 저장·대여 종료 시 폐기 (Migration #833·#834, 2026-11-16)
 *
 * SH-1 대여 완료(completed) 시 무인보관함 번호·비밀번호(예약 + 고객 반납 제출)를 지운다. 진행 중 상태에서는 남는다
 * SH-2 관리자 초대 링크: DB 에는 해시만 남고, 돌려받은 링크 값의 해시와 일치한다
 * SH-3 원문 저장은 DB 가 거절한다(인증번호·초대 링크·복구 링크)
 * SH-4 verify_and_update_phone: 해시가 맞는 번호만 통과(틀린 번호·남의 행 id 로 만든 해시는 거절)
 * SH-5·6 verify_and_update_phone: 틀린 입력 5회면 폐기(동시 요청 포함), 4회까지는 맞는 번호 통과 (Migration #861)
 */
import { describe, it, expect, afterEach } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY } from '$env/static/public'
import { approveTestCustomer } from '../helpers/approveTestCustomer'

const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
const FIXTURE_PARENT_ID = '955238da-5440-47b1-906d-4865232f3a6c'
const sha = (v: string): string => createHash('sha256').update(v).digest('hex')

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  while (cleanups.length) {
    const fn = cleanups.pop()
    if (fn) await fn().catch(() => undefined)
  }
})

async function createSession(): Promise<{ client: SupabaseClient; userId: string }> {
  const email = `tdd-secrethash-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`
  const password = 'Test1234!'
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true })
  if (error || !data.user) throw new Error(`ephemeral user 생성 실패: ${error?.message}`)
  const userId = data.user.id
  await approveTestCustomer(admin, userId)
  const asUser = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY)
  const { error: signInErr } = await asUser.auth.signInWithPassword({ email, password })
  if (signInErr) throw new Error(`로그인 실패: ${signInErr.message}`)
  cleanups.push(async () => { await admin.auth.admin.deleteUser(userId) })
  return { client: asUser, userId }
}

async function createHold(client: SupabaseClient): Promise<number> {
  // 다른 시험과 날짜가 겹치지 않게 넓은 범위에서 고르고, 재고가 없으면 다른 날짜로 다시 시도한다
  for (let i = 0; i < 5; i++) {
    const base = new Date(Date.UTC(2033, 0, 1))
    base.setUTCDate(base.getUTCDate() + Math.floor(Math.random() * 700))
    const start = base.toISOString().slice(0, 10)
    const end = new Date(base.getTime() + 2 * 86400000).toISOString().slice(0, 10)
    const { data } = await client.rpc('create_hold_reservation', { p_product_id: FIXTURE_PARENT_ID, p_start_date: start, p_end_date: end })
    const row = Array.isArray(data) ? data[0] : data
    if (row?.success) return row.reservation_id as number
  }
  throw new Error('create_hold_reservation 실패(재고)')
}

async function lockerOf(id: number): Promise<{ locker_number: string | null; locker_password: string | null }> {
  const { data } = await admin.from('rental_reservations').select('locker_number, locker_password').eq('id', id).single()
  return data as { locker_number: string | null; locker_password: string | null }
}

describe('비밀값 해시 저장·폐기 (Migration #833·#834, Stage 라이브)', () => {
  it('SH-1: 대여 완료 시 무인보관함 번호·비밀번호를 지운다(예약 + 반납 제출). 진행 중에는 남는다', async () => {
    const { client, userId } = await createSession()
    const id = await createHold(client)
    await admin.from('rental_reservations').update({ status: 'in_use', locker_number: '12', locker_password: '4321' }).eq('id', id)
    const { error: subErr } = await admin.from('reservation_return_submissions').insert({
      reservation_id: id, method: 'locker', checklist: {}, locker_number: '7', locker_password: '9876', submitted_by: userId,
    })
    expect(subErr, subErr?.message).toBeNull()

    for (const status of ['return_requested', 'returned']) {
      await admin.from('rental_reservations').update({ status }).eq('id', id)
      expect(await lockerOf(id), status).toEqual({ locker_number: '12', locker_password: '4321' })
    }
    // 반납완료 → 완료는 검수 승인이 있어야 한다(별도 규칙) — 폐기 규칙만 보려고 대여중에서 바로 완료로 바꾼다
    await admin.from('rental_reservations').update({ status: 'in_use' }).eq('id', id)
    const done = await admin.from('rental_reservations').update({ status: 'completed' }).eq('id', id)
    expect(done.error, done.error?.message).toBeNull()
    expect(await lockerOf(id)).toEqual({ locker_number: null, locker_password: null })
    const { data: subs } = await admin.from('reservation_return_submissions').select('locker_number, locker_password, method').eq('reservation_id', id)
    expect(subs).toEqual([{ locker_number: null, locker_password: null, method: 'locker' }])
  }, 90000)

  it('SH-2: 관리자 초대 링크는 해시만 저장되고, 돌려받은 값의 해시와 일치한다', async () => {
    const { userId } = await createSession()
    const { data: token, error } = await admin.rpc('cms_create_invite_token', { p_created_by: userId })
    expect(error).toBeNull()
    expect(typeof token === 'string' && /^[0-9a-f]{64}$/.test(token)).toBe(true)
    const { data: rows } = await admin.from('admin_invite_tokens').select('id, token, token_hash').eq('created_by', userId)
    cleanups.push(async () => { await admin.from('admin_invite_tokens').delete().eq('created_by', userId) })
    expect(rows).toHaveLength(1)
    expect(rows?.[0].token).toBeNull()
    expect(rows?.[0].token_hash).toBe(sha(token as string))
  }, 60000)

  it('SH-3: 원문 저장은 DB 가 거절한다', async () => {
    const { userId } = await createSession()
    const exp = new Date(Date.now() + 60000).toISOString()
    const otp = await admin.from('phone_otps').insert({ user_id: userId, phone: '01055557001', code: '123456', expires_at: exp })
    expect(otp.error).not.toBeNull()
    const legacy = await admin.from('legacy_claim_otps').insert({ phone: '01055557002', code: '123456', expires_at: exp })
    expect(legacy.error).not.toBeNull()
    const invite = await admin.from('admin_invite_tokens').insert({ created_by: userId, token: 'plain-token-value', token_hash: sha('plain-token-value') })
    expect(invite.error).not.toBeNull()
    const inviteNoHash = await admin.from('admin_invite_tokens').insert({ created_by: userId })
    expect(inviteNoHash.error).not.toBeNull()
    const recovery = await admin.from('admin_password_recovery_tokens').insert({ target_user_id: userId, token: 'plain-token-value', token_hash: sha('plain-token-value') })
    expect(recovery.error).not.toBeNull()
  }, 60000)

  it('SH-4: verify_and_update_phone 은 해시가 맞는 번호만 통과시킨다', async () => {
    const { client, userId } = await createSession()
    const phone = `0105555${Math.floor(7100 + Math.random() * 800)}`
    const id = randomUUID()
    const exp = new Date(Date.now() + 5 * 60000).toISOString()
    // 다른 id 로 만든 해시(= 다른 행의 해시를 옮겨 붙인 경우)는 맞는 번호여도 거절
    const wrongId = randomUUID()
    await admin.from('phone_otps').insert({ id: wrongId, user_id: userId, phone, code_hash: sha(`${id}:111111`), expires_at: exp })
    const moved = await client.rpc('verify_and_update_phone', { p_phone: phone, p_code: '111111' })
    expect((moved.data as { ok: boolean }).ok).toBe(false)
    await admin.from('phone_otps').delete().eq('id', wrongId)

    await admin.from('phone_otps').insert({ id, user_id: userId, phone, code_hash: sha(`${id}:111111`), expires_at: exp })
    for (const bad of ['111112', '', sha(`${id}:111111`)]) {
      const r = await client.rpc('verify_and_update_phone', { p_phone: phone, p_code: bad })
      expect((r.data as { ok: boolean }).ok, `입력 "${bad.slice(0, 8)}"`).toBe(false)
    }
    const good = await client.rpc('verify_and_update_phone', { p_phone: phone, p_code: '111111' })
    expect(good.data).toEqual({ ok: true })
    // 한 번 쓴 번호는 다시 쓸 수 없다
    const again = await client.rpc('verify_and_update_phone', { p_phone: phone, p_code: '111111' })
    expect((again.data as { ok: boolean }).ok).toBe(false)
  }, 60000)
  it('SH-5: 틀린 번호 5회면 인증번호가 폐기된다 — 그 뒤에는 맞는 번호도 거절(Migration #861)', async () => {
    const { client, userId } = await createSession()
    const phone = `0105555${Math.floor(8000 + Math.random() * 900)}`
    const id = randomUUID()
    await admin.from('phone_otps').insert({ id, user_id: userId, phone, code_hash: sha(`${id}:222222`), expires_at: new Date(Date.now() + 5 * 60000).toISOString() })
    for (let i = 1; i <= 4; i++) {
      const r = await client.rpc('verify_and_update_phone', { p_phone: phone, p_code: '000000' })
      expect((r.data as { ok: boolean }).ok, `${i}회차`).toBe(false)
    }
    const { data: mid } = await admin.from('phone_otps').select('attempt_count, expires_at').eq('id', id).single()
    expect(mid?.attempt_count).toBe(4)
    expect(new Date(mid?.expires_at as string).getTime()).toBeGreaterThan(Date.now())
    const fifth = await client.rpc('verify_and_update_phone', { p_phone: phone, p_code: '000000' })
    expect((fifth.data as { ok: boolean; error_code?: string })).toMatchObject({ ok: false, error_code: 'otp_attempts_exceeded' })
    const good = await client.rpc('verify_and_update_phone', { p_phone: phone, p_code: '222222' })
    expect((good.data as { ok: boolean }).ok).toBe(false)
    const { data: prof } = await admin.from('user_profiles').select('phone').eq('id', userId).single()
    expect(prof?.phone ?? null).not.toBe(phone)
  }, 60000)

  it('SH-6: 4회까지 틀려도 맞는 번호는 통과하고, 동시에 몰아 보낸 틀린 시도도 5회를 넘겨 세지 않는다', async () => {
    const { client, userId } = await createSession()
    const exp = new Date(Date.now() + 5 * 60000).toISOString()
    const phoneA = `0105555${Math.floor(8000 + Math.random() * 900)}`
    const a = randomUUID()
    await admin.from('phone_otps').insert({ id: a, user_id: userId, phone: phoneA, code_hash: sha(`${a}:333333`), expires_at: exp })
    for (let i = 0; i < 4; i++) await client.rpc('verify_and_update_phone', { p_phone: phoneA, p_code: '000000' })
    expect((await client.rpc('verify_and_update_phone', { p_phone: phoneA, p_code: '333333' })).data).toEqual({ ok: true })

    const phoneB = `0105555${Math.floor(9000 + Math.random() * 900)}`
    const b = randomUUID()
    await admin.from('phone_otps').insert({ id: b, user_id: userId, phone: phoneB, code_hash: sha(`${b}:444444`), expires_at: exp })
    await Promise.all(Array.from({ length: 20 }, (_, i) => client.rpc('verify_and_update_phone', { p_phone: phoneB, p_code: String(100000 + i) })))
    const { data: row } = await admin.from('phone_otps').select('attempt_count, expires_at').eq('id', b).single()
    expect(row?.attempt_count).toBe(5)
    expect(new Date(row?.expires_at as string).getTime()).toBeLessThanOrEqual(Date.now() + 1000)
    expect(((await client.rpc('verify_and_update_phone', { p_phone: phoneB, p_code: '444444' })).data as { ok: boolean }).ok).toBe(false)
  }, 90000)
})
