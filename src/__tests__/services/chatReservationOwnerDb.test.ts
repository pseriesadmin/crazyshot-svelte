import { afterAll, describe, expect, it } from 'vitest'
import { createClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_ANON_KEY, PUBLIC_SUPABASE_URL } from '$env/static/public'

/**
 * 상담 대화 ↔ 예약 주인 확인(#911) — Stage 라이브 시험. 이 시험이 만든 계정·대화만 지운다.
 *  정상동작: 본인 예약은 대화에 연결된다. 남의 번호를 넣어도 상담 자체는 열린다. 로그인한 본인의 대여 횟수는 조회된다.
 *  막아야할것: 남의 예약번호가 대화에 남는 것(예약 카드로 내용이 보임), 로그인 없는 대여 횟수 조회.
 */
const opts = { auth: { persistSession: false, autoRefreshToken: false } }
const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, opts)
const anon = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY, opts)
const visitor = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY, opts)
const sessions: string[] = []
let visitorId = ''

afterAll(async () => {
  if (sessions.length > 0) await admin.from('chat_sessions').delete().in('id', sessions)
  if (visitorId) await admin.auth.admin.deleteUser(visitorId)
})

describe('상담 대화의 예약 주인 확인 (#911)', () => {
  it('남의 예약번호는 비워지고 상담은 열린다, 본인 예약은 그대로 연결된다', async () => {
    const { data: r } = await admin.from('rental_reservations').select('id,user_id').not('user_id', 'is', null).order('id', { ascending: false }).limit(1).single()
    const reservation = r as { id: number; user_id: string }
    const login = await visitor.auth.signInAnonymously()
    visitorId = login.data.user?.id ?? ''
    const mine = await visitor.from('chat_sessions').insert({ user_id: visitorId, context_type: 'reservation', context_reservation_id: reservation.id }).select('id,context_reservation_id').single()
    expect(mine.error).toBeNull()
    sessions.push((mine.data as { id: string }).id)
    expect(mine.data?.context_reservation_id).toBeNull()

    const owner = await admin.from('chat_sessions').insert({ user_id: reservation.user_id, context_type: 'reservation', context_reservation_id: reservation.id, status: 'closed' }).select('id,context_reservation_id').single()
    expect(owner.error).toBeNull()
    sessions.push((owner.data as { id: string }).id)
    expect(owner.data?.context_reservation_id).toBe(reservation.id)

    expect((await visitor.rpc('get_user_rental_stats', { p_user_id: visitorId })).error).toBeNull()
    expect((await visitor.rpc('get_user_rental_stats', { p_user_id: reservation.user_id })).error).not.toBeNull()
    expect((await anon.rpc('get_user_rental_stats', { p_user_id: reservation.user_id })).error).not.toBeNull()
  }, 20_000)
})
