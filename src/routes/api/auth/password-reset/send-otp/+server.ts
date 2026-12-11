// POST /api/auth/password-reset/send-otp — 비밀번호 재설정 인증번호 문자 발송 (2026-10-23)
// 로그인 화면 "비밀번호 찾기" 1단계. 이메일 + 휴대폰 번호가 같은 일반 고객 계정과 일치할 때만 그 계정의 휴대폰으로 보낸다.
//   · 로그인 전 호출이라 세션이 없다 → 남용 방지는 번호별 제한(재발송 60초·1시간 5회)과 "일치할 때만 발송"으로 한다.
//   · 일치하지 않으면 문자를 보내지 않는다(비용·스팸 방지). 이메일과 번호를 둘 다 알아야 일치 여부를 알 수 있다.
//   · 인증번호는 해시로만 저장한다(원문은 문자로만 나간다).
//   · 응답 통일(보안 관제 2차 B1, 2026-11-10): 일치·불일치·관리자 계정·번호별 발송 제한을 응답으로 구분하지 않는다 — 형식이 맞으면 항상 같은 응답({ ok: true })을
//     같은 최소 시간 뒤에 돌려준다(가입 여부·관리자 여부 추측 방지). 접속지·번호별 요청 횟수는 일치 여부와 무관하게 먼저 세고, 넘으면 429.
import { json } from '@sveltejs/kit'
import { dev } from '$app/environment'
import { env } from '$env/dynamic/private'
import { createClient } from '@supabase/supabase-js'
import { randomUUID } from 'node:crypto'
import { getSupabaseUrl } from '$lib/env/supabasePublic'
import { sendSms } from '$lib/server/sms'
import { generateOtpCode } from '$lib/server/otpCode'
import { ipRateKey, takeRates } from '$lib/server/guard/rateLimit'
import { runInBackground } from '$lib/server/contractArchive/archiveNow'
import {
  EMAIL_RE, PHONE_RE, OTP_TTL_MS, RESEND_COOLDOWN_MS, MAX_SENDS_PER_HOUR,
  normalizeEmail, normalizePhone, hashOtpCode, findResetTarget,
} from '$lib/server/passwordResetOtp'
import type { RequestHandler } from './$types'

/** 일치 여부와 무관하게 응답이 이 시간보다 빨리 나가지 않게 한다(응답 속도로 일치 여부를 추측하지 못하게) */
const MIN_RESPONSE_MS = 700

export const POST: RequestHandler = async ({ request, getClientAddress }) => {
  const startedAt = Date.now()
  /** 형식이 맞는 요청의 공통 응답 — 일치·불일치·관리자·발송 제한 모두 같은 모양 */
  const uniform = async (extra?: { devCode: string }): Promise<Response> => {
    const wait = MIN_RESPONSE_MS - (Date.now() - startedAt)
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
    return json({ ok: true, ...extra })
  }
  const body = await request.json().catch(() => null)
  const email = normalizeEmail(body?.email)
  const phone = normalizePhone(body?.phone)

  if (!EMAIL_RE.test(email)) return json({ ok: false, error: '올바른 이메일 주소를 입력해 주세요.' }, { status: 400 })
  if (!PHONE_RE.test(phone)) return json({ ok: false, error: '올바른 휴대폰 번호를 입력해 주세요. (예: 01012345678)' }, { status: 400 })

  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY
  if (!serviceRoleKey) return json({ ok: false, error: '서버 설정 오류입니다.' }, { status: 500 })
  const admin = createClient(getSupabaseUrl(), serviceRoleKey)

  // 요청 횟수 제한 — 일치 여부를 보기 전에 센다(응답으로 일치 여부가 드러나지 않게). 접속지 시간당 10회 · 같은 접속지+번호 60초 1회·시간당 5회.
  // 번호 "단독" 한도는 여기서 세지 않는다 — 남이 내 번호로 요청을 쏟아 내 재설정을 막지 못하게(번호 단독 한도는 아래 발송 기록 기준 2차 방어가 맡는다).
  let rawIp = ''
  try { rawIp = getClientAddress() } catch { /* dev */ }
  const ip = ipRateKey(rawIp)
  const allowed = await takeRates(admin, [
    { bucket: 'pw_reset_ip_hour', key: ip, windowSeconds: 3600, max: 10 },
    { bucket: 'pw_reset_ip_phone_min', key: `${ip}|${phone}`, windowSeconds: RESEND_COOLDOWN_MS / 1000, max: 1 },
    { bucket: 'pw_reset_ip_phone_hour', key: `${ip}|${phone}`, windowSeconds: 3600, max: MAX_SENDS_PER_HOUR },
  ])
  if (!allowed) return json({ ok: false, error: '인증번호 요청이 너무 많아요. 잠시 후 다시 시도해 주세요.' }, { status: 429 })

  const target = await findResetTarget(admin, email, phone)
  // 일치하는 일반 고객 계정이 없으면(관리자 계정 포함 — 관리자는 CMS 에서만 바꾼다) 문자를 보내지 않고 같은 응답을 돌려준다
  if (!target) return uniform()

  // 번호별 발송 제한 — 최근 1시간 발송 기록으로 판단(조회 실패 시에는 안전하게 막는다: 문자 비용·스팸 방지)
  const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString()
  const { data: recent, error: recentErr } = await admin
    .from('password_reset_otps')
    .select('created_at')
    .eq('phone', phone)
    .gt('created_at', hourAgo)
    .order('created_at', { ascending: false })
  if (recentErr) {
    // 조회 실패 시에는 발송하지 않는다(문자 비용·스팸 방지) — 이 경로는 일치한 계정에서만 지나므로 응답은 구분하지 않는다
    console.error('[password-reset/send-otp] 발송 기록 조회 실패:', recentErr.message)
    return uniform()
  }
  const recentRows = (recent ?? []) as { created_at: string }[]
  // 발송 기록 기준 제한(위 요청 횟수 제한의 2차 방어) — 일치한 계정에만 걸리므로 응답은 구분하지 않고 조용히 발송만 생략한다
  if (recentRows.length >= MAX_SENDS_PER_HOUR) return uniform()
  if (recentRows[0] && RESEND_COOLDOWN_MS - (Date.now() - new Date(recentRows[0].created_at).getTime()) > 0) return uniform()

  // 이 계정의 이전 미사용 인증번호는 모두 무효화(동시에 여러 개가 살아 있지 않게)
  await admin
    .from('password_reset_otps')
    .update({ expires_at: new Date().toISOString() })
    .eq('user_id', target.userId)
    .is('used_at', null)

  const id = randomUUID()
  const code = generateOtpCode()
  const { error: insertErr } = await admin.from('password_reset_otps').insert({
    id,
    user_id: target.userId,
    phone,
    code_hash: hashOtpCode(id, code),
    expires_at: new Date(Date.now() + OTP_TTL_MS).toISOString(),
  })
  if (insertErr) {
    console.error('[password-reset/send-otp] 저장 실패:', insertErr.message)
    return uniform()
  }

  // 개발 환경은 문자를 보내지 않고 화면에 돌려준다(아이디 찾기 인증과 같은 방식)
  if (dev) {
    console.log(`\n[password-reset:DEV] 📱 ${phone} 인증번호: ${code}\n`)
    return uniform({ devCode: code })
  }

  // 문자는 응답 뒤에 보낸다 — 발송에 걸리는 시간·실패 여부가 응답(시간·상태)에 드러나지 않게. 실패는 서버 로그로만 남고, 고객은 60초 뒤 다시 요청할 수 있다.
  const send = async (): Promise<void> => {
    try {
      await sendSms(phone, `[CRAZYSHOT.KR] 비밀번호 재설정 인증번호 [${code}]을 화면에 입력해주세요. (유효시간 3분)`)
    } catch (err) {
      console.error('[password-reset/send-otp] 문자 발송 실패:', err instanceof Error ? err.message : 'unknown')
    }
  }
  if (!runInBackground(send)) await send()
  return uniform()
}
