/**
 * 옛 결제 함수 process_payment_and_create_order 는 고객이 부를 수 없다 (Migration 866).
 * 본문에 예약 소유자 확인이 없고 주문 항목을 0원으로 넣는 함수라, 실행 권한을 닫아 둔다.
 *
 * Stage DB(ezyvffjvuwmtuhpxdjrw) 라이브 테스트. fixture는 이 파일이 생성·정리한다.
 */
import { describe, it, expect, afterAll, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY } from '$env/static/public'

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 })

if (PUBLIC_SUPABASE_URL.includes('vnbpmvxruyciuuaermyh')) {
  throw new Error('Production DB 에 연결된 환경입니다 — 이 시험은 Stage 전용이라 실행하지 않습니다.')
}

const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
const userIds: string[] = []
const args = { p_payment_key: 'tdd-legacy-pay', p_amount: 0, p_payment_method: 'card', p_reservation_ids: [] as number[] }

afterAll(async () => {
  for (const userId of userIds) await admin.auth.admin.deleteUser(userId)
})

describe('[TDD] 옛 결제 함수 실행 권한', () => {
  it('LPR-1: 로그인한 고객은 부를 수 없다', async () => {
    const email = `tdd-lpr-${Date.now()}@example.com`
    const password = 'Test1234!'
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true })
    if (error || !data.user) throw new Error(`시험 사용자 생성 실패: ${error?.message}`)
    userIds.push(data.user.id)
    const client = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY)
    const { error: signInError } = await client.auth.signInWithPassword({ email, password })
    if (signInError) throw new Error(`시험 사용자 로그인 실패: ${signInError.message}`)

    const res = await client.rpc('process_payment_and_create_order', args)
    expect(res.error?.code).toBe('42501')
  })

  it('LPR-2: 로그인하지 않으면 부를 수 없다', async () => {
    const anon = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY)
    const res = await anon.rpc('process_payment_and_create_order', args)
    expect(res.error?.code).toBe('42501')
  })
})
