// guard/instance.ts — 크레이지샷 호스트 접점(어댑터): 환경변수·service_role 클라이언트·"보호할 접속지" 조회·긴급 경보 발송 수단(푸시·문자)을 코어에 주입한다.
// 모듈 키트를 옮길 때 호스트가 고칠 곳은 이 파일 하나다(HOST_TODO 참고).
import { createHash, createHmac } from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { env } from '$env/dynamic/private'
import { getSupabaseUrl } from '$lib/env/supabasePublic'
import { runInBackground } from '$lib/server/contractArchive/archiveNow'
import { createAlerter } from './alert'
import { mergeChipStats, mergeProbes } from './chipStore'
import { createGuard } from './guard'
import { normalizeIp } from './ip'
import { mergeVisits } from './learner/store'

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
  const { data, error } = await admin.from('cms_login_logs').select('ip_address').gte('logged_in_at', since).order('logged_in_at', { ascending: false }).limit(1000)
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

/**
 * 학습용 접속지 해시 — 익명이 아니라 가명 정보다. 열쇠를 가진 사람, 또는 같은 기간의 탐지 기록(원본 접속지 보관)과 맞춰 볼 수 있는 사람은
 * 접속지를 다시 알아낼 수 있으므로 보관 기간 동안 개인정보에 준해 다루고 화면·내보내기에 해시를 노출하지 않는다.
 * 열쇠는 GUARD_HASH_KEY(권장), 없으면 CRON_SECRET 에서 만든다. 둘 다 없으면 null — 수집·학습을 하지 않는다.
 * 열쇠가 바뀌면 그 전에 모은 요약과 이어지지 않는다(지워지지는 않고, 보관 기간이 지나면 정리된다).
 */
let cachedHasher: { from: string; fn: (ip: string) => string } | null = null
export function getVisitHasher(): ((ip: string) => string) | null {
  const from = env.GUARD_HASH_KEY || env.CRON_SECRET || ''
  if (!from) return null
  if (cachedHasher?.from !== from) {
    const key = env.GUARD_HASH_KEY || createHash('sha256').update(`guard-visitor:${from}`).digest('hex')
    cachedHasher = { from, fn: (ip) => createHmac('sha256', key).update(ip).digest('hex').slice(0, 32) }
  }
  return cachedHasher.fn
}

export const guard = createGuard({
  getAdmin: getGuardAdmin,
  visitHash: (ip) => getVisitHasher()?.(ip) ?? '',
  // 방문 요약 저장은 응답 뒤에 한다 — 응답 뒤 실행을 보장할 수 없는 환경이면 이번 몫은 버린다(요청을 붙잡지 않는 것이 우선).
  onVisitFlush: (rows) => {
    const admin = getGuardAdmin()
    const usable = rows.filter((r) => r.visitor !== '')
    if (admin && usable.length > 0) runInBackground(() => mergeVisits(admin, usable))
  },
  // 칩 성적 저장도 응답 뒤에 한다 — 응답 뒤 실행을 보장할 수 없으면 이번 몫은 버린다(칩 판정에는 영향 없음).
  onChipFlush: (rows) => {
    const admin = getGuardAdmin()
    if (admin) runInBackground(() => mergeChipStats(admin, rows))
  },
  // 없는 주소 기록 저장도 응답 뒤에 한다(칩 자동 생성 재료) — 저장소가 아직 없으면(#938 전) 조용히 버린다.
  onProbeFlush: (rows) => {
    const admin = getGuardAdmin()
    if (admin) runInBackground(() => mergeProbes(admin, rows).catch(() => 0))
  },
  getProtectedIps: getRecentStaffIps,
  // 행동 판별이 보지 않는 주소 — 관리자 화면·기능과, 속도 제한이 걸리면 안 되는 결제·계약 서명·인증·QR 흐름
  learnedExemptPrefixes: ['/cms', '/api/cms', '/checkout', '/api/checkout', '/pay', '/payment', '/contract', '/contract-verify', '/api/contracts', '/auth', '/api/auth', '/qr', '/issue-report', '/api/issue-report'],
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
