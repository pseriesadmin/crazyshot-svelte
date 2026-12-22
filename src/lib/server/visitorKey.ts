// visitorKey.ts — 검색·행동 기록에 남기는 "방문자 키" (Migration #929·#930, 2026-12-22)
// 로그인 회원은 회원 번호, 비로그인은 접속지 해시(원문 주소는 저장하지 않는다). 브라우저가 스스로 정한 값을 쓰지 않으므로
// 한 접속지가 여러 방문자인 척해 인기 검색어·검색 클릭 학습(서로 다른 방문자 수 기준)을 부풀리지 못한다.
// 접속지 정규화는 속도 제한과 같은 규칙(IPv6 는 /64 묶음)을 쓴다.
// 해시에는 서버 비밀값을 섞는다(HMAC) — 기록을 읽은 사람이 주소를 하나씩 대입해 원래 접속지를 알아내지 못하게 한다.
// 비밀값이 바뀌면 그 뒤의 키는 이전 기록과 이어지지 않는다(같은 방문자가 한 번 둘로 세어진다. 기록은 지워지지 않는다).
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { env } from '$env/dynamic/private'
import { ipRateKey } from '$lib/server/guard/rateLimit'

/**
 * 기록에 남길 회원 번호 — 임시(익명 로그인) 계정은 회원으로 세지 않는다.
 * 임시 계정은 누구나 몇 개든 만들 수 있어, 회원으로 세면 한 사람이 "서로 다른 방문자 여러 명"이 된다. null 을 돌려주면 접속지 기준으로 센다.
 */
export function countableUserId(user: { id?: string | null; is_anonymous?: boolean | null } | null | undefined): string | null {
  if (!user?.id || user.is_anonymous === true) return null
  return user.id
}

/** 비밀값이 하나도 없는 환경용 — 서버가 켜져 있는 동안만 쓰는 임시 열쇠(주소만으로 만든 해시는 어떤 경우에도 쓰지 않는다) */
const processKey = randomBytes(32).toString('hex')
let cachedKey: { from: string; key: string } | null = null

/** 열쇠 재료: 전용 값(GUARD_HASH_KEY) → 예약 작업 값(CRON_SECRET) → 서버 DB 값. 어느 것이든 용도 이름을 붙여 한 번 더 해시해 쓴다(원래 값을 그대로 쓰지 않는다) */
function visitorHashKey(): string {
  const from = env.GUARD_HASH_KEY ? `g:${env.GUARD_HASH_KEY}` : env.CRON_SECRET ? `c:${env.CRON_SECRET}` : env.SUPABASE_SERVICE_ROLE_KEY ? `s:${env.SUPABASE_SERVICE_ROLE_KEY}` : ''
  if (!from) return processKey
  if (cachedKey?.from !== from) cachedKey = { from, key: createHash('sha256').update(`visitor-key:${from}`).digest('hex') }
  return cachedKey.key
}

export function visitorKey(userId: string | null | undefined, rawIp: string | null | undefined): string {
  return userId || `ip:${createHmac('sha256', visitorHashKey()).update(ipRateKey(rawIp).trim().toLowerCase()).digest('hex').slice(0, 40)}`
}
