// guard/types.ts — 보안 관제 공용 타입 (호스트 의존 없음, 모듈 키트 코어)

export type GuardCategory =
  | 'probe' // 숨은 경로·설정파일·관리자 주소 탐색
  | 'scanner' // 취약점 스캐너·공격 도구
  | 'ai_agent' // AI 크롤러·자동화 클라이언트
  | 'injection' // SQL·XSS·경로 탈출·SSRF 등 공격 문자열
  | 'login_attack' // 로그인 반복 대입
  | 'prompt_injection' // AI 채팅 조작 시도
  | 'abuse' // 짧은 시간 폭주·기능 남용
  | 'blocked' // 차단된 접속지의 재시도

export const GUARD_CATEGORIES: readonly GuardCategory[] = [
  'probe', 'scanner', 'ai_agent', 'injection', 'login_attack', 'prompt_injection', 'abuse', 'blocked',
]

export type GuardSeverity = 0 | 1 | 2 | 3

export interface RequestInfo {
  ip: string
  method: string
  /** 디코딩 전 원본 경로 */
  path: string
  /** '?' 포함 원본 쿼리 */
  search: string
  userAgent: string
}

export interface Detection {
  category: GuardCategory
  signature: string
  severity: GuardSeverity
  /** 위험 점수 — 같은 IP 의 최근 합계가 임계값을 넘으면 자동 차단 */
  score: number
  detail?: Record<string, unknown>
}

export interface GuardEvent extends Detection {
  ip: string
  method?: string
  path?: string
  userAgent?: string
  userId?: string | null
  action?: 'observed' | 'blocked'
}

/** 긴급 경보 요청 — 위험 등급(3) 징후가 기록됐거나 자동 차단이 발동했을 때 코어가 호스트(onAlert)에 넘긴다 */
export interface GuardAlert {
  ip: string
  reason: 'severe_event' | 'auto_block'
  category: GuardCategory
  signature: string
  /** 자동 차단일 때 최근 위험 점수 합 */
  score?: number
}

export interface GuardSettings {
  enabled: boolean
  autoBlock: boolean
  blockThreshold: number
  windowMinutes: number
  blockMinutes: number
  allowIps: string[]
}

export const DEFAULT_GUARD_SETTINGS: GuardSettings = {
  enabled: true,
  autoBlock: true,
  blockThreshold: 100,
  windowMinutes: 10,
  blockMinutes: 60,
  allowIps: [],
}
