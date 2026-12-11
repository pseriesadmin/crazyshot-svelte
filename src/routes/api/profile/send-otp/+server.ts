import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_URL } from '$env/static/public'
import { createClient } from '@supabase/supabase-js'
import { sendSms } from '$lib/server/sms'
import { dev } from '$app/environment'
import { generateOtpCode } from '$lib/server/otpCode'
import { hashOtpCode } from '$lib/server/secretHash'
import { randomUUID } from 'node:crypto'
import { ipRateKey, takeRates } from '$lib/server/guard/rateLimit'

export const POST: RequestHandler = async ({ request, locals, getClientAddress }) => {
  const { session } = await locals.safeGetSession()
  if (!session) return json({ ok: false, error: '로그인이 필요합니다.' }, { status: 401 })

  let phone: string
  let context: string | undefined
  try {
    const body = await request.json() as { phone?: string; context?: string }
    phone = (body.phone ?? '').replace(/[^0-9]/g, '')
    context = body.context
  } catch {
    return json({ ok: false, error: '잘못된 요청입니다.' }, { status: 400 })
  }

  if (!/^010\d{8}$/.test(phone)) {
    return json({ ok: false, error: '올바른 휴대폰 번호를 입력해 주세요. (010-XXXX-XXXX)' }, { status: 400 })
  }

  const code = generateOtpCode()
  const expiresAt = new Date(Date.now() + 3 * 60 * 1000).toISOString()
  /** 같은 사용자·번호로 다시 보낼 수 있는 최소 간격(인증번호 유효시간과 같다) */
  const RESEND_INTERVAL_MS = 3 * 60 * 1000

  // service_role 클라이언트로 phone_otps 삽입 (RLS bypass)
  const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

  // 서버측 재발송 최소 간격 — 최근 3분 안에 보낸 미인증 OTP가 있으면 재발송 차단.
  // 클라이언트 카운트다운(3분, ProfileTabContent.svelte startCountdown())과 동일 기준을
  // 서버에서도 강제 — API를 직접 호출해 우회하는 SMS 스팸/과금 남용 방지.
  // ⛔ "만료 전인가"가 아니라 "보낸 지 3분이 지났는가"로 판정한다(2026-11-29) — 틀린 입력 5회면 인증번호가 즉시 만료되므로(Migration #861),
  //    만료 여부로 판정하면 일부러 5번 틀려 간격을 없애고 문자를 계속 보내게 할 수 있다.
  const { data: activeOtp, error: activeOtpErr } = await admin
    .from('phone_otps')
    .select('created_at')
    .eq('user_id', session.user.id)
    .eq('phone', phone)
    .is('verified_at', null)
    .gt('created_at', new Date(Date.now() - RESEND_INTERVAL_MS).toISOString())
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  // 조회 실패 시 재발송 제한만 건너뛰고 정상 발송은 계속 진행(fail-open) — 이 조회는
  // 과금 남용 방지용 보조 체크일 뿐, 실패했다고 정상 사용자의 발송 자체를 막을 이유는 없다.
  if (activeOtpErr) console.error('[send-otp] active-otp check error:', activeOtpErr)

  if (activeOtp) {
    const remainingSec = Math.max(1, Math.ceil((new Date((activeOtp as { created_at: string }).created_at).getTime() + RESEND_INTERVAL_MS - Date.now()) / 1000))
    return json(
      { ok: false, error: `이미 발송된 인증번호가 있어요. ${remainingSec}초 후 다시 시도해 주세요.` },
      { status: 429 },
    )
  }

  // 발송 상한(보안 관제 2차 B2, 2026-11-10) — 위 재발송 간격은 "같은 번호"에만 걸려, 번호를 바꿔 가며 무제한 발송(문자 비용·타인 번호 스팸)이 가능했다.
  // 실제로 보내기 직전에만 센다 — 위에서 거절된 재요청(이미 발송됨)이 상한을 깎아 정상 고객이 잠기지 않게.
  // 사용자(익명 세션 포함): 시간당 5회·하루 10회 / 같은 번호: 시간당 5회·하루 10회 / 접속지: 시간당 10회·하루 30회(익명 세션을 새로 만들어 사용자 한도를 피하는 경우).
  let rawIp = ''
  try { rawIp = getClientAddress() } catch { /* dev */ }
  const ip = ipRateKey(rawIp)
  const allowed = await takeRates(admin, [
    { bucket: 'profile_otp_user_hour', key: session.user.id, windowSeconds: 3600, max: 5 },
    { bucket: 'profile_otp_user_day', key: session.user.id, windowSeconds: 86400, max: 10 },
    { bucket: 'profile_otp_phone_hour', key: phone, windowSeconds: 3600, max: 5 },
    { bucket: 'profile_otp_phone_day', key: phone, windowSeconds: 86400, max: 10 },
    { bucket: 'profile_otp_ip_hour', key: ip, windowSeconds: 3600, max: 10 },
    { bucket: 'profile_otp_ip_day', key: ip, windowSeconds: 86400, max: 30 },
  ])
  if (!allowed) return json({ ok: false, error: '인증번호 요청이 너무 많아요. 잠시 후 다시 시도해 주세요.' }, { status: 429 })

  // 기존 미인증 OTP 만료 처리 (동일 user+phone)
  await admin
    .from('phone_otps')
    .update({ expires_at: new Date().toISOString() })
    .eq('user_id', session.user.id)
    .eq('phone', phone)
    .is('verified_at', null)

  const otpId = randomUUID()
  const { error: insertErr } = await admin.from('phone_otps').insert({
    id: otpId,
    user_id: session.user.id,
    phone,
    code_hash: hashOtpCode(otpId, code), // 원문은 저장하지 않는다(Migration #833)
    expires_at: expiresAt,
  })

  if (insertErr) {
    console.error('[send-otp] insert error:', insertErr)
    return json({ ok: false, error: '인증번호 생성 실패' }, { status: 500 })
  }

  // 개발 환경 SMS 미발송 우회 — context를 명시적으로 보내는 호출부는 전부 제외한다
  // (Stephen 지시, 2026-09-11: 회원가입('signup')·내정보('profile') 둘 다 로컬에서도
  // 실제 문자 발송으로 검증해야 함). context 없이 호출하는 곳(예: 아이디 찾기 인증발송)만
  // 계속 무료로 우회된다 — 여러 화면이 이 엔드포인트를 공유하므로 dev 전체를 끄지 않고
  // 호출부가 명시적으로 opt-out(context 지정)한 경우에만 실발송으로 전환.
  if (dev && !context) {
    console.log(`\n[send-otp:DEV] 📱 ${phone} 인증번호: ${code}\n`)
    return json({ ok: true, devCode: code })
  }

  try {
    await sendSms(phone, `[CRAZYSHOT.KR] 본인확인 인증번호 [${code}]을 화면에 입력해주세요. (유효시간 3분)`)
  } catch (err) {
    console.error('[send-otp] sms error:', err)
    return json({ ok: false, error: 'SMS 발송에 실패했습니다. 잠시 후 다시 시도해 주세요.' }, { status: 500 })
  }

  return json({ ok: true })
}
