/**
 * POST /api/auth/legacy-claim/verify-otp
 *
 * 레거시 회원 OTP 검증 엔드포인트
 *
 * 성공 시: { ok: true, token: '<verify_token>' } 반환
 *   → 클라이언트는 이 token을 complete 엔드포인트에 전달
 *   → token은 legacy_claim_otps.id (UUID) — 서버 간 state 전달용, 노출되어도 complete에서 재검증
 *
 * 실패 응답 문구:
 *   - 코드 불일치, 만료(3분), 5회 초과 — 모두 동일한 일반 오류 문구
 *   - 남은 시도횟수 노출 금지 (EC-4 TASK.md 요건)
 */

import { json } from '@sveltejs/kit'
import { env } from '$env/dynamic/private'
import { getSupabaseUrl } from '$lib/env/supabasePublic'
import { createClient } from '@supabase/supabase-js'
import type { RequestHandler } from './$types'
import { storedOtpMatches, type StoredOtp } from '$lib/server/secretHash'
import { ipRateKey, takeRates } from '$lib/server/guard/rateLimit'

const MAX_ATTEMPTS = 5
const ERROR_MSG = '인증번호가 올바르지 않거나 만료되었습니다.'

export const POST: RequestHandler = async ({ request, getClientAddress }) => {
  const body = await request.json().catch(() => null)
  const phone = typeof body?.phone === 'string' ? body.phone.trim() : ''
  const code  = typeof body?.code  === 'string' ? body.code.trim()  : ''

  if (!phone || !code) {
    return json({ ok: false, error: ERROR_MSG }, { status: 400 })
  }

  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY
  if (!serviceRoleKey) return json({ ok: false, error: ERROR_MSG }, { status: 500 })

  const admin = createClient(getSupabaseUrl(), serviceRoleKey)
  const now = new Date().toISOString()

  // 접속지별 확인 횟수 상한 — 인증번호 한 건당 5회 제한과 별개로, 번호를 바꿔 가며 계속 넣어 보는 시도를 막는다(조회 실패 시 통과)
  let rawIp = ''
  try { rawIp = getClientAddress() } catch { /* dev */ }
  const allowed = await takeRates(admin, [{ bucket: 'legacy_claim_verify_ip_hour', key: ipRateKey(rawIp), windowSeconds: 3600, max: 30 }])
  if (!allowed) return json({ ok: false, error: '인증 요청이 너무 많아요. 잠시 후 다시 시도해 주세요.' }, { status: 429 })

  // 유효한 OTP 행 조회 (만료 안 됨 + 미검증 + 미클레임)
  const { data: otpRow } = await admin
    .from('legacy_claim_otps')
    .select('id, code, code_hash, attempt_count')
    .eq('phone', phone)
    .is('verified_at', null)
    .is('claimed_at', null)
    .gt('expires_at', now)  // 만료 안 됨
    .order('created_at', { ascending: false })
    .limit(1)
    .single()

  if (!otpRow) {
    return json({ ok: false, error: ERROR_MSG }, { status: 400 })
  }

  // 시도 횟수 초과 (EC-4)
  if (otpRow.attempt_count >= MAX_ATTEMPTS) {
    return json({ ok: false, error: ERROR_MSG }, { status: 400 })
  }

  // 시도 횟수를 먼저 올린다(맞든 틀리든). 읽은 값이 그대로일 때만 올려, 동시에 보낸 요청들이 같은 값을 읽고 모두 통과하는 일을 막는다 —
  // 올리지 못한 요청(다른 요청이 먼저 올림·DB 오류)은 번호를 비교하지 않고 거절한다(2026-11-29, 보안 검수 SEC-03).
  const { data: bumped, error: bumpErr } = await admin
    .from('legacy_claim_otps')
    .update({ attempt_count: otpRow.attempt_count + 1 })
    .eq('id', otpRow.id)
    .eq('attempt_count', otpRow.attempt_count)
    .select('id')
  if (bumpErr || !bumped || bumped.length === 0) {
    return json({ ok: false, error: ERROR_MSG }, { status: 400 })
  }

  // 코드 비교
  if (!storedOtpMatches(otpRow as StoredOtp, code)) {
    return json({ ok: false, error: ERROR_MSG }, { status: 400 })
  }

  // 검증 완료 표시
  await admin
    .from('legacy_claim_otps')
    .update({ verified_at: now })
    .eq('id', otpRow.id)

  // 성공: OTP 행 ID를 token으로 반환 (complete에서 재확인용)
  return json({ ok: true, token: otpRow.id })
}
