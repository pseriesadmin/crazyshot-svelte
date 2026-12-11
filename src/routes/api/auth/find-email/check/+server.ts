import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_URL } from '$env/static/public'
import { createClient } from '@supabase/supabase-js'
import { pickFindableProfile, type FindEmailProfileRow } from '$lib/server/findEmailMatch'
import { normalizePhone, PHONE_RE } from '$lib/server/passwordResetOtp'
import { guard } from '$lib/server/guard/instance'
import { ipRateKey, takeRates } from '$lib/server/guard/rateLimit'

// 아이디 찾기 — 이름·휴대폰 입력 직후 "일치 계정 있음/없음"만 알려주는 사전 확인(문자 발송 없음).
// 가입 여부를 알려주는 경로라 요청자(접속지) 기준으로 횟수를 제한한다 — 분당 10회·시간당 60회.
// 2026-11-11: 서버 인스턴스별 메모리 제한 → DB 원자 제한(Migration #809)으로 이전(인스턴스가 여러 개여도 합산, IPv6 는 /64 묶음). 초과는 보안 관제에 기록.
export const POST: RequestHandler = async ({ request, getClientAddress }) => {
  let rawIp = ''
  try { rawIp = getClientAddress() } catch { /* 주소를 못 얻으면 공용 키로 제한 */ }
  const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
  const ip = ipRateKey(rawIp)
  const allowed = await takeRates(admin, [
    { bucket: 'find_email_check_ip_min', key: ip, windowSeconds: 60, max: 10 },
    { bucket: 'find_email_check_ip_hour', key: ip, windowSeconds: 3600, max: 60 },
  ])
  if (!allowed) {
    await guard.report({ ip: rawIp, category: 'abuse', signature: 'find_email_check_rate', severity: 1, score: 10, method: 'POST', path: '/api/auth/find-email/check', userAgent: request.headers.get('user-agent') ?? '' })
    return json({ ok: false, error: '확인 요청이 너무 많아요. 잠시 후 다시 시도해 주세요.' }, { status: 429 })
  }

  let phone: string
  let name: string
  try {
    const body = await request.json() as { phone?: string; name?: string }
    phone = normalizePhone(body.phone)
    name = (typeof body.name === 'string' ? body.name : '').trim()
  } catch {
    return json({ ok: false, error: '잘못된 요청입니다.' }, { status: 400 })
  }
  if (!PHONE_RE.test(phone) || name.length < 2 || name.length > 50) {
    return json({ ok: false, error: '올바른 요청 값이 필요합니다.' }, { status: 400 })
  }

  const hyphenated = `${phone.slice(0, 3)}-${phone.slice(3, 7)}-${phone.slice(7)}`
  const { data, error } = await admin
    .from('user_profiles')
    .select('user_id, full_name, cms_role, withdrawal_status, email')
    .in('phone', [phone, hyphenated])
    .is('deleted_at', null)
    .limit(2)
  if (error) {
    console.error('[find-email/check] 조회 실패:', error.message)
    return json({ ok: false, error: '잠시 후 다시 시도해 주세요.' }, { status: 500 })
  }
  const matched = !!pickFindableProfile((data ?? []) as FindEmailProfileRow[], name)
  return json({ ok: true, matched })
}
