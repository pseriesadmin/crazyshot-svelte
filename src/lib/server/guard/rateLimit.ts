// guard/rateLimit.ts — DB 원자 속도 제한(여러 서버 인스턴스 공통). 호스트 의존은 없지만 DB 함수가 크레이지샷 마이그레이션(#809)에 있어 이식 키트(guard-kit)에는 아직 싣지 않는다.
//
// security_rate_take(Migration #809)가 고정 구간(창)마다 한 번에 세고 허용 여부를 돌려준다. 키(IP·전화·이메일·사용자 id)는 해시로만 저장한다.
// 원칙: 제한 조회가 실패하면 허용(fail-open) — 이 장치의 고장이 정상 고객의 가입·인증·상담을 막지 않게 한다(실패는 로그로 남긴다).
import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { normalizeIp } from './ip'

export interface RateRule {
  /** 제한 종류 이름(40자 이하) — 예: 'signup_check_ip' */
  bucket: string
  /** 대상(IP·전화·이메일·사용자 id 등 원문) — 저장 전에 해시한다 */
  key: string
  windowSeconds: number
  max: number
}

/** 접속지 제한용 키 — 관제 코어와 같은 정규화(IPv6 는 /64 묶음)를 써서 주소만 바꿔 한도를 피하지 못하게 한다 */
export function ipRateKey(raw: string | null | undefined): string {
  return normalizeIp(raw) || 'unknown'
}

export function hashRateKey(raw: string): string {
  return createHash('sha256').update(raw.trim().toLowerCase()).digest('hex').slice(0, 40)
}

/** 한 번 세고 허용 여부를 돌려준다. 오류는 허용(true) */
export async function takeRate(admin: SupabaseClient, rule: RateRule): Promise<boolean> {
  try {
    const { data, error } = await admin.rpc('security_rate_take', {
      p_bucket: rule.bucket,
      p_key_hash: hashRateKey(rule.key || 'unknown'),
      p_window_seconds: rule.windowSeconds,
      p_max: rule.max,
    })
    if (error) {
      console.error(`[rate-limit] ${rule.bucket} 조회 실패(허용 처리):`, error.message)
      return true
    }
    return data !== false
  } catch (err) {
    console.error(`[rate-limit] ${rule.bucket} 오류(허용 처리):`, err instanceof Error ? err.message : 'unknown')
    return true
  }
}

/** 여러 제한을 모두 센다 — 하나라도 넘으면 false. (모두 세는 이유: 한 제한에 걸린 요청도 다른 제한의 횟수에 잡혀야 우회가 안 된다) */
export async function takeRates(admin: SupabaseClient, rules: RateRule[]): Promise<boolean> {
  const results = await Promise.all(rules.map((r) => takeRate(admin, r)))
  return results.every(Boolean)
}
