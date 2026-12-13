// guard/instance.ts — 호스트 접점(어댑터). guard-kit 의 "호스트 중립" 템플릿이다.
//
// 이 파일 하나가 코어(guard.ts·alert.ts)에 호스트의 환경변수·service_role 클라이언트·"보호할 접속지"·경보 발송 수단을 주입한다.
// 그대로 두어도 빌드되고 동작한다(탐지·기록·자동 차단·횟수 제한). 아래 GUARD_KIT_TODO 4곳을 채우면 긴급 경보(푸시·문자)까지 켜진다.
//   GUARD_KIT_TODO(1) 최근 로그인한 관리자 접속지 — 자동 차단에서 제외(관리자가 스스로 막히는 것 방지)
//   GUARD_KIT_TODO(2) 푸시 발송
//   GUARD_KIT_TODO(3) 문자 발송 + 문자 설정 여부
//   GUARD_KIT_TODO(4) 환경변수 이름(호스트가 다른 이름을 쓰면)
// 채운 뒤에는 `GUARD_KIT_TODO` 주석을 지운다 — doctor.mjs 가 남은 표시를 알려준다.
// 원본(크레이지샷)의 실제 연결 예시는 키트의 files/src/lib/server/guard/instance.ts 를 본다.
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { env } from '$env/dynamic/private'
import { env as publicEnv } from '$env/dynamic/public'
import { createAlerter, type AlertPushPayload } from './alert'
import { runInBackground } from './background'
import { createGuard } from './guard'

// ── 환경변수 ─────────────────────────────────────────────────────────────────────────────────────────────
// GUARD_KIT_TODO(4): 호스트가 다른 이름을 쓰면 여기만 고친다. 값은 코드·문서·로그 어디에도 적지 않는다.
const readEnv = {
  /** Supabase 프로젝트 주소 */
  supabaseUrl: (): string | undefined => publicEnv.PUBLIC_SUPABASE_URL || env.SUPABASE_URL,
  /** service_role 키 — 서버 전용. 없으면 보안 관제는 조용히 꺼진다(요청은 모두 통과) */
  serviceRoleKey: (): string | undefined => env.SUPABASE_SERVICE_ROLE_KEY,
  /** 쉼표로 구분한 예외 IP(선택) */
  allowIps: (): string | undefined => env.GUARD_ALLOW_IPS,
  /** 관제 작동 이상 때 문자를 받을 운영 담당 휴대폰(선택) */
  emergencyPhone: (): string | undefined => env.GUARD_EMERGENCY_PHONE,
}

/** 관제 화면 주소 — 푸시 알림을 눌렀을 때 열리는 곳 */
const DASHBOARD_PATH = '/cms/set/security'

let cachedAdmin: SupabaseClient | null = null

/** 서버 전용 service_role 클라이언트(없으면 null — 보안 관제는 조용히 꺼진다) */
export function getGuardAdmin(): SupabaseClient | null {
  const key = readEnv.serviceRoleKey()
  const url = readEnv.supabaseUrl()
  if (!key || !url) return null
  cachedAdmin ??= createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
  return cachedAdmin
}

/**
 * 자동 차단에서 제외할 접속지 — 보통 "최근 7일 안에 관리자 화면에 로그인한 직원의 접속지".
 * GUARD_KIT_TODO(1): 호스트의 관리자 접속 기록 표에 맞게 구현한다. 기록이 없으면 빈 배열 그대로 둔다
 *   (그 경우 관리자 사무실 IP 는 GUARD_ALLOW_IPS 또는 관제 화면의 예외 IP 로 보호한다).
 * 예)
 *   const since = new Date(Date.now() - 7 * 86400000).toISOString()
 *   const { data, error } = await admin.from('admin_login_logs').select('ip_address').gte('logged_in_at', since).limit(500)
 *   if (error) throw new Error(error.message)
 *   return [...new Set((data ?? []).map((r) => r.ip_address).filter(Boolean))]
 */
async function getProtectedIps(_admin: SupabaseClient): Promise<string[]> {
  return []
}

/**
 * 푸시 발송 — 실제로 전달된 사용자 id 집합을 돌려준다.
 * GUARD_KIT_TODO(2): 호스트의 푸시 발송 함수로 바꾼다. 보안 경보는 개인의 알림 수신 설정과 무관하게 보내는 경로여야 한다.
 *   발송 모듈은 여기서 동적 import 한다(요청마다 지나는 hooks 경로에 푸시 SDK 초기화를 얹지 않기 위해).
 * 예)
 *   const { sendPushToUsers } = await import('$lib/server/push')
 *   return sendPushToUsers(userIds, payload)   // Promise<Set<string>>
 */
async function sendPush(_userIds: string[], _payload: AlertPushPayload): Promise<Set<string>> {
  return new Set<string>() // 미연결 — 전달 결과에 'no_token_or_failed' 로 기록된다
}

/**
 * 문자 1통 발송 — 실패하면 throw 한다.
 * GUARD_KIT_TODO(3): 호스트의 문자 발송 함수로 바꾸고, isSmsConfigured 가 발송 키 존재 여부를 돌려주게 한다.
 * 예)
 *   const { sendSms } = await import('$lib/server/sms')
 *   await sendSms(phone, text)
 */
async function sendSms(_phone: string, _text: string): Promise<void> {
  throw new Error('sms_not_wired')
}

/** 문자 발송 키가 설정돼 있는가 — false 면 문자는 건너뛰고 그 사실('no_config')을 기록한다 */
function isSmsConfigured(): boolean {
  return false // GUARD_KIT_TODO(3): 예) Boolean(env.SMS_API_KEY && env.SMS_API_SECRET && env.SMS_SENDER_PHONE)
}

export const guardAlerter = createAlerter({
  getAdmin: getGuardAdmin,
  sendPush,
  sendSms,
  isSmsConfigured,
  dashboardPath: DASHBOARD_PATH,
})

export const guard = createGuard({
  getAdmin: getGuardAdmin,
  getProtectedIps,
  // 경보 발송은 응답 뒤에도 끝까지 실행되게 맡긴다(Vercel waitUntil). 보장할 수 없는 환경이면 코어의 대기 상한(2초) 안에서 직접 기다린다.
  onAlert: async (alert) => {
    if (!runInBackground(() => guardAlerter.handle(alert))) await guardAlerter.handle(alert)
  },
  // 관제가 설정·차단 목록을 읽지 못하는 상태가 이어지면(연속 3회 이상 + 3분 이상) 알린다 — 일반 경보 경로로 못 보내면 비상 번호로 문자 1통.
  onHealthAlert: async () => {
    const work = (): Promise<unknown> => guardAlerter.guardDown(readEnv.emergencyPhone())
    if (!runInBackground(work)) await work()
  },
  get envAllowIps() {
    return readEnv.allowIps()
  },
})
