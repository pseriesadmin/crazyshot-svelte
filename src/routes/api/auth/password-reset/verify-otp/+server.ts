// POST /api/auth/password-reset/verify-otp — 비밀번호 재설정 인증번호 확인 (2026-10-23)
// 2단계. 이메일 + 휴대폰 번호 + 인증번호가 모두 맞으면 비밀번호 설정용 토큰(인증번호 기록 id)을 돌려준다.
//   · 인증번호 한 건당 틀린 입력 5회까지 — 초과하면 그 인증번호는 못 쓴다(새로 요청해야 함).
//   · 시도 횟수는 비교 전에 먼저 올린다(동시에 여러 번 보내 우회하는 것을 막기 위해 조건부 갱신).
//   · 응답 통일(보안 관제 2차, 2026-11-11): 계정 불일치·인증번호 없음·틀림·시도 초과·조회 오류를 모두 같은 문구·같은 상태(400)로 돌려준다 —
//     "시도 초과"만 다른 응답이면 이메일+번호가 실제 계정과 일치하는지 추측할 수 있었다. 실패 응답은 최소 시간(400ms) 뒤에 나간다. 접속지 시간당 30회 초과는 429.
import { json } from '@sveltejs/kit'
import { env } from '$env/dynamic/private'
import { createClient } from '@supabase/supabase-js'
import { getSupabaseUrl } from '$lib/env/supabasePublic'
import {
  EMAIL_RE, PHONE_RE, MAX_ATTEMPTS,
  normalizeEmail, normalizePhone, otpCodeMatches, findResetTarget,
} from '$lib/server/passwordResetOtp'
import { ipRateKey, takeRates } from '$lib/server/guard/rateLimit'
import type { RequestHandler } from './$types'

const GENERIC_FAIL = '인증번호가 올바르지 않거나 만료됐어요. 다시 확인하거나 인증번호를 다시 요청해 주세요.'
const MIN_FAIL_MS = 400

export const POST: RequestHandler = async ({ request, getClientAddress }) => {
  const startedAt = Date.now()
  /** 형식이 맞는 요청의 공통 실패 응답 — 사유를 구분하지 않는다 */
  const fail = async (): Promise<Response> => {
    const wait = MIN_FAIL_MS - (Date.now() - startedAt)
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
    return json({ ok: false, error: GENERIC_FAIL }, { status: 400 })
  }
  const body = await request.json().catch(() => null)
  const email = normalizeEmail(body?.email)
  const phone = normalizePhone(body?.phone)
  const code = typeof body?.code === 'string' ? body.code.trim() : ''

  if (!EMAIL_RE.test(email) || !PHONE_RE.test(phone) || !/^\d{6}$/.test(code)) {
    return json({ ok: false, error: GENERIC_FAIL }, { status: 400 })
  }

  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY
  if (!serviceRoleKey) return json({ ok: false, error: '서버 설정 오류입니다.' }, { status: 500 })
  const admin = createClient(getSupabaseUrl(), serviceRoleKey)

  // 접속지별 시도 제한 — 일치 여부를 보기 전에 센다
  let rawIp = ''
  try { rawIp = getClientAddress() } catch { /* dev */ }
  if (!(await takeRates(admin, [{ bucket: 'pw_reset_verify_ip_hour', key: ipRateKey(rawIp), windowSeconds: 3600, max: 30 }]))) {
    return json({ ok: false, error: '확인 요청이 너무 많아요. 잠시 후 다시 시도해 주세요.' }, { status: 429 })
  }

  const target = await findResetTarget(admin, email, phone)
  if (!target) return fail()

  const { data: row, error } = await admin
    .from('password_reset_otps')
    .select('id, code_hash, attempt_count')
    .eq('user_id', target.userId)
    .eq('phone', phone)
    .is('verified_at', null)
    .is('used_at', null)
    .gt('expires_at', new Date().toISOString())
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) {
    console.error('[password-reset/verify-otp] 조회 실패:', error.message)
    return fail()
  }
  const otp = row as { id: string; code_hash: string; attempt_count: number } | null
  // 시도 초과(틀린 입력 5회)도 같은 응답 — 그 인증번호는 더 쓸 수 없고, 새로 요청해야 한다
  if (!otp || otp.attempt_count >= MAX_ATTEMPTS) return fail()

  // 시도 횟수 먼저 +1 (조건부 갱신 — 같은 값을 본 다른 요청이 먼저 올렸다면 이 요청은 실패 처리)
  const { data: bumped, error: bumpErr } = await admin
    .from('password_reset_otps')
    .update({ attempt_count: otp.attempt_count + 1 })
    .eq('id', otp.id)
    .eq('attempt_count', otp.attempt_count)
    .select('id')
  if (bumpErr || !bumped || bumped.length === 0) {
    return fail()
  }

  if (!otpCodeMatches(otp.id, code, otp.code_hash)) {
    return fail()
  }

  const { data: verified, error: verifyErr } = await admin
    .from('password_reset_otps')
    .update({ verified_at: new Date().toISOString() })
    .eq('id', otp.id)
    .is('verified_at', null)
    .select('id')
  if (verifyErr || !verified || verified.length === 0) {
    return fail()
  }
  return json({ ok: true, token: otp.id })
}
