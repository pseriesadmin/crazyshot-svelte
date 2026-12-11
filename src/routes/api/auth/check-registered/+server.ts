// POST /api/auth/check-registered — 가입 화면의 이메일·휴대폰 "이미 가입됨" 확인 (보안 관제 2차 B1, Migration #809)
// 예전에는 브라우저가 DB 함수(check_email_registered·check_phone_registered)를 직접 불렀다 — 로그인 없이 누구나 무제한으로 가입 여부를 확인할 수 있어
// (피싱·계정 대입의 재료) 서버 경유로 바꾸고 접속지·대상별 횟수를 DB 에서 원자적으로 제한한다. 한도 초과는 보안 관제에 기록된다.
import { json } from '@sveltejs/kit'
import { getGuardAdmin, guard } from '$lib/server/guard/instance'
import { ipRateKey, takeRates } from '$lib/server/guard/rateLimit'
import type { RequestHandler } from './$types'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PHONE_RE = /^010\d{8}$/

export const POST: RequestHandler = async ({ request, getClientAddress }) => {
  const body = (await request.json().catch(() => null)) as { type?: unknown; value?: unknown } | null
  const type = body?.type === 'email' || body?.type === 'phone' ? body.type : null
  const raw = typeof body?.value === 'string' ? body.value.trim() : ''
  const value = type === 'phone' ? raw.replace(/\D/g, '') : raw.toLowerCase()
  if (!type || value.length > 254 || !(type === 'email' ? EMAIL_RE : PHONE_RE).test(value)) {
    return json({ ok: false, error: '올바른 요청 값이 필요합니다.' }, { status: 400 })
  }

  const admin = getGuardAdmin()
  if (!admin) return json({ ok: false, error: '서버 설정 오류입니다.' }, { status: 500 })

  let rawIp = ''
  try { rawIp = getClientAddress() } catch { /* dev·프리렌더 — 공용 키로 제한 */ }
  const ip = ipRateKey(rawIp)
  // 접속지: 분당 20회·시간당 100회(입력 중 자동 확인을 넉넉히 허용) / 같은 대상: 시간당 30회(여러 접속지에서 한 계정을 두드리는 경우)
  const allowed = await takeRates(admin, [
    { bucket: 'signup_check_ip_min', key: ip, windowSeconds: 60, max: 20 },
    { bucket: 'signup_check_ip_hour', key: ip, windowSeconds: 3600, max: 100 },
    { bucket: 'signup_check_target', key: `${type}:${value}`, windowSeconds: 3600, max: 30 },
  ])
  if (!allowed) {
    await guard.report({
      // 관찰 등급(1)·낮은 점수 — 같은 과다 요청에 폭주 감지(burst_auth)도 함께 오르므로, 공유 접속지(사무실·통신사)가 이 신호만으로 자동 차단되지 않게 한다
      ip: rawIp, category: 'abuse', signature: 'signup_check_rate', severity: 1, score: 10,
      method: 'POST', path: '/api/auth/check-registered', userAgent: request.headers.get('user-agent') ?? '',
    })
    return json({ ok: false, error: '확인 요청이 너무 많아요. 잠시 후 다시 시도해 주세요.' }, { status: 429 })
  }

  const { data, error } = type === 'email'
    ? await admin.rpc('check_email_registered', { p_email: value })
    : await admin.rpc('check_phone_registered', { p_phone: value })
  if (error) {
    console.error('[auth/check-registered] 조회 실패:', error.message)
    return json({ ok: false, error: '잠시 후 다시 시도해 주세요.' }, { status: 500 })
  }
  return json({ ok: true, registered: data === true })
}
