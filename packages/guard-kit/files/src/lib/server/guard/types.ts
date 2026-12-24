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
  /** 브라우저가 붙이는 Sec-Fetch-Site 값(없으면 빈 문자열·생략) — 함정 주소 판단에만 쓴다 */
  secFetchSite?: string
  /** Referer 가 붙어 왔는지 — 함정 주소 판단에만 쓴다(값은 받지 않는다) */
  hasReferer?: boolean
  /** 호스팅사가 알려 준 접속지 출처 — 탐지 기록에 참고용으로만 남긴다(판단에는 쓰지 않는다) */
  origin?: RequestOrigin
  /**
   * 화면 데이터 요청인가(SvelteKit 의 event.isDataRequest) — 호스트가 알려 준다. 이런 요청은 주소에서 '/__data.json' 이 떼어진 채로 오고,
   * 로그인 전에도 200 으로 '돌려보냄' 내용이 나가므로 '화면이 실제로 열렸다'는 판단(직원 표시)에 쓰지 않는다.
   */
  dataRequest?: boolean
}

/** 접속지 출처(나라 2글자·지역·도시·통신망 번호) — 있는 것만 */
export interface RequestOrigin {
  country?: string
  region?: string
  city?: string
  asn?: number
}

export interface Detection {
  category: GuardCategory
  signature: string
  severity: GuardSeverity
  /** 위험 점수 — 같은 IP 의 최근 합계가 임계값을 넘으면 자동 차단 */
  score: number
  detail?: Record<string, unknown>
  /** 점수 합계를 기다리지 않고 바로 차단할 만큼 확실한 근거(함정 접촉) — 예외·직원 접속지·자동 차단 스위치는 그대로 따른다 */
  instantBlock?: boolean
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

/** 고도화 기능 스위치 — 각각 따로 끈다. 끄면 기존 방식(규칙 탐지·점수 합계 차단)만 남는다 */
export interface LearningSettings {
  /** 함정 주소 접촉 즉시 차단 */
  decoy: boolean
  /** 학습 재료(방문 요약 숫자) 수집 */
  collect: boolean
  /** 탐지 기록 매일 요약·학습(그림자 — 차단에 쓰지 않는다) */
  learn: boolean
  /** 대응 단계 자동 조정(끄면 항상 '관찰만') */
  respond: boolean
  /** 학습 점수의 쓰임 — observe 기록만 · soft 속도 제한 · block 다른 근거가 함께 있으면 자동 차단(승인 뒤에만) */
  mode: 'observe' | 'soft' | 'block'
  /** 차단 단계 승인 요청이 서 있는 시각(ISO) — 없으면 null */
  blockRequestedAt: string | null
  /** 지금 단계가 된 시각(ISO) */
  modeChangedAt: string | null
  /** 지금 단계가 된 이유(짧은 코드) */
  modeReason: string | null
}

/** 스위치 표를 읽지 못했을 때(마이그레이션 전·DB 오류) — 새 표가 필요 없는 함정만 켠다 */
export const DEFAULT_LEARNING_SETTINGS: LearningSettings = { decoy: true, collect: false, learn: false, respond: false, mode: 'observe', blockRequestedAt: null, modeChangedAt: null, modeReason: null }
