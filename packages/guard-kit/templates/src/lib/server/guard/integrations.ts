// guard/integrations.ts — 라우트(로그인·AI 채팅·인증번호 발송 등)에서 한 줄로 부르는 연결 헬퍼(guard-kit 템플릿).
//
// 세 가지 연결을 표준화한다. 모두 실패해도 요청을 막지 않는다(fail-open) — 이 장치의 고장이 정상 고객을 막지 않게 한다.
//   ① reportLoginFailure  — 로그인 실패·잠금을 보안 이벤트로 보고(로그인 공격 탐지·자동 차단의 재료)
//   ② inspectChatMessage  — AI 채팅 입력의 조작(프롬프트 인젝션) 시도 점수화 + 보고 + "AI 호출 건너뛰기" 권고
//   ③ allowRequest        — DB 원자 횟수 제한(여러 서버 인스턴스 공통). false 면 호출한 라우트가 429 로 거절한다
import { getGuardAdmin, guard } from './instance'
import { PROMPT_INJECTION_BLOCK_AI_SCORE, PROMPT_INJECTION_RECORD_SCORE, scorePromptInjection } from './promptInjection'
import { ipRateKey, takeRates, type RateRule } from './rateLimit'

export { ipRateKey, type RateRule }

export interface LoginFailureInfo {
  /** true = 반복 실패로 계정·접속지가 잠긴 상태에서 또 시도(점수 40·주의 등급), false = 단순 실패(점수 8·관찰 등급) */
  locked?: boolean
  /** 로그인 경로(기록용, 기본 '/login') */
  path?: string
  userAgent?: string
  /** 이벤트 이름 접두사(기본 'login') — 'cms_login' 처럼 화면을 구분하고 싶을 때 */
  signaturePrefix?: string
}

/**
 * ① 로그인 실패 보고. 이메일·비밀번호는 넘기지 않는다(저장하지 않는다).
 *    사용: 비밀번호 확인이 실패한 직후 `await reportLoginFailure(ip)` / 잠금 상태에서 거절할 때 `await reportLoginFailure(ip, { locked: true })`
 */
export async function reportLoginFailure(ip: string, info: LoginFailureInfo = {}): Promise<void> {
  const prefix = info.signaturePrefix ?? 'login'
  await guard.report({
    ip,
    category: 'login_attack',
    signature: info.locked ? `${prefix}_blocked` : `${prefix}_failed`,
    severity: info.locked ? 2 : 1,
    score: info.locked ? 40 : 8,
    method: 'POST',
    path: info.path ?? '/login',
    userAgent: info.userAgent ?? '',
  })
}

export interface ChatInspection {
  /** 0~100 */
  score: number
  /** 일치한 규칙 이름(원문 아님) */
  matched: string[]
  /** true 면 AI 를 호출하지 말고 사람 상담·고정 안내로 돌리는 것을 권한다 */
  skipAi: boolean
}

/**
 * ② AI 채팅 입력 검사. 메시지 원문은 저장하지 않는다 — 일치한 규칙 이름과 점수만 기록한다.
 *    사용: AI 에 넘기기 전에 `const r = await inspectChatMessage(ip, text)` → `if (r.skipAi) { 사람 상담으로 }`.
 */
export async function inspectChatMessage(ip: string, text: string, info: { path?: string; userAgent?: string; userId?: string | null } = {}): Promise<ChatInspection> {
  try {
    const r = scorePromptInjection(text)
    const skipAi = r.score >= PROMPT_INJECTION_BLOCK_AI_SCORE
    if (r.score >= PROMPT_INJECTION_RECORD_SCORE) {
      await guard.report({
        ip,
        category: 'prompt_injection',
        signature: r.matched[0] ?? 'prompt_injection',
        severity: skipAi ? 3 : 2,
        score: skipAi ? 25 : 12,
        method: 'POST',
        path: info.path ?? '/api/chat/message',
        userAgent: info.userAgent ?? '',
        userId: info.userId ?? null,
        detail: { matched: r.matched },
      })
    }
    return { score: r.score, matched: r.matched, skipAi }
  } catch (err) {
    console.error('[guard] 채팅 검사 오류(통과 처리):', err instanceof Error ? err.message : 'unknown')
    return { score: 0, matched: [], skipAi: false }
  }
}

/**
 * ③ 횟수 제한. 넘긴 제한을 모두 세고, 하나라도 한도를 넘으면 false.
 *    service_role 키가 없거나 DB 가 응답하지 않으면 true(허용).
 *    사용:
 *      const ip = ipRateKey(clientIp)
 *      if (!(await allowRequest([
 *        { bucket: 'otp_send_ip_hour',    key: ip,    windowSeconds: 3600, max: 10 },
 *        { bucket: 'otp_send_phone_hour', key: phone, windowSeconds: 3600, max: 5 },
 *      ]))) return json({ ok: false, error: '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.' }, { status: 429 })
 *    규칙: bucket 이름은 40자 이하·기능별로 고유하게. 한 요청에 "접속지 기준"과 "대상(전화·계정) 기준"을 함께 건다.
 */
export async function allowRequest(rules: RateRule[]): Promise<boolean> {
  try {
    const admin = getGuardAdmin()
    if (!admin || rules.length === 0) return true
    return await takeRates(admin, rules)
  } catch (err) {
    console.error('[guard] 횟수 제한 오류(허용 처리):', err instanceof Error ? err.message : 'unknown')
    return true
  }
}
