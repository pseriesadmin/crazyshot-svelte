// guard/instance.ts — 크레이지샷 호스트 접점(어댑터): 환경변수·service_role 클라이언트·"보호할 접속지" 조회·긴급 경보 발송 수단(푸시·문자)을 코어에 주입한다.
// 모듈 키트를 옮길 때 호스트가 고칠 곳은 이 파일 하나다(HOST_TODO 참고).
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { env } from '$env/dynamic/private'
import { getSupabaseUrl } from '$lib/env/supabasePublic'
import { runInBackground } from '$lib/server/contractArchive/archiveNow'
import { createAlerter } from './alert'
import { createGuard } from './guard'
import { normalizeIp } from './ip'

let cachedAdmin: SupabaseClient | null = null

/** 서버 전용 service_role 클라이언트(없으면 null — 보안 관제는 조용히 꺼진다) */
export function getGuardAdmin(): SupabaseClient | null {
  const key = env.SUPABASE_SERVICE_ROLE_KEY
  const url = getSupabaseUrl()
  if (!key || !url) return null
  cachedAdmin ??= createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
  return cachedAdmin
}

/** 최근 7일 안에 CMS 에 로그인한 직원의 접속지 — 자동 차단에서 제외해 관리자가 스스로 막히는 것을 방지 */
async function getRecentStaffIps(admin: SupabaseClient): Promise<string[]> {
  const since = new Date(Date.now() - 7 * 86400000).toISOString()
  const { data, error } = await admin.from('cms_login_logs').select('ip_address').gte('logged_in_at', since).limit(500)
  if (error) throw new Error(error.message)
  return [...new Set(((data ?? []) as Array<{ ip_address: string | null }>).map((r) => normalizeIp(r.ip_address)).filter(Boolean))]
}

/**
 * 긴급 경보 발송 수단 — 푸시(push.ts 보안 알림 경로: 수신 설정 무시)와 문자(sms.ts Solapi).
 * 두 모듈은 실제 경보가 날 때만 불러온다(요청마다 지나는 hooks 경로에 Firebase·Solapi 초기화를 얹지 않기 위해).
 */
export const guardAlerter = createAlerter({
  getAdmin: getGuardAdmin,
  sendPush: async (userIds, payload) => {
    const { sendSecurityPushToUsers } = await import('$lib/server/push')
    return sendSecurityPushToUsers(userIds, 'security_alert', payload)
  },
  sendSms: async (phone, text) => {
    const { sendSms } = await import('$lib/server/sms')
    await sendSms(phone, text, { notifyType: 'security_alert' })
  },
  isSmsConfigured: () => Boolean(env.SOLAPI_API_KEY && env.SOLAPI_API_SECRET && env.SMS_SENDER_PHONE),
})

export const guard = createGuard({
  getAdmin: getGuardAdmin,
  getProtectedIps: getRecentStaffIps,
  // 경보 발송은 응답 뒤에도 끝까지 실행되게 맡긴다(Vercel waitUntil) — 요청을 붙잡지 않고, 중간에 끊겨 "자리만 차지하고 발송은 안 된" 경보가 생기지 않게.
  // 응답 후 실행을 보장할 수 없는 환경이면 코어의 대기 상한(2초) 안에서 직접 기다린다.
  onAlert: async (alert) => {
    if (!runInBackground(() => guardAlerter.handle(alert))) await guardAlerter.handle(alert)
  },
  // 관제가 설정을 읽지 못하는 상태가 이어지면 알린다 — DB 가 통째로 안 되면 회사 번호(SMS_TEST_PHONE, 없으면 발신번호)로 문자 1통.
  onHealthAlert: async () => {
    const work = () => guardAlerter.guardDown(env.SMS_TEST_PHONE || env.SMS_SENDER_PHONE)
    if (!runInBackground(work)) await work()
  },
  get envAllowIps() {
    return env.GUARD_ALLOW_IPS
  },
})
