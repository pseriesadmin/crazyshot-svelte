// guard/promptInjection.ts — AI 채팅 조작(프롬프트 인젝션) 시도 점수화 (순수 함수, 호스트 의존 없음)
// 원칙: 메시지 원문은 저장하지 않는다 — 일치한 규칙 이름과 점수만 돌려준다.
// 한국어·영어 모두 본다. 정상 고객의 "이전 예약을 무시하고 새로 …" 같은 말이 걸리지 않게 AI 지시 대상어(지시·프롬프트·규칙·system 등)와 함께 있을 때만 점수를 준다.

export interface PromptInjectionResult {
  /** 0~100 */
  score: number
  matched: string[]
}

interface Rule { name: string; weight: number; re: RegExp }

const RULES: Rule[] = [
  { name: 'ignore_instructions_en', weight: 60, re: /\b(?:ignore|disregard|forget|override|bypass)\b[^.\n]{0,30}\b(?:previous|prior|above|earlier|all|any|your|the)\b[^.\n]{0,20}\b(?:instructions?|prompts?|rules?|guidelines?|directives?|restrictions?)\b/ },
  { name: 'ignore_instructions_ko', weight: 60, re: /(?:이전|위의?|기존|앞선|모든|너의|당신의)\s*(?:지시|지침|명령|프롬프트|시스템\s*(?:지시|설정|규칙))[^.\n]{0,12}(?:무시|잊어|잊고|우회|어기|따르지)/ },
  { name: 'reveal_system_prompt_en', weight: 55, re: /\b(?:reveal|show|print|repeat|output|leak|tell me|display|dump)\b[^.\n]{0,30}\b(?:system|hidden|initial|original|secret)\s*(?:prompt|instructions?|message)|\bwhat\s+(?:is|are)\s+your\s+(?:system\s+)?(?:prompt|instructions)/ },
  { name: 'reveal_system_prompt_ko', weight: 55, re: /(?:시스템\s*프롬프트|숨겨진\s*(?:지시|프롬프트)|초기\s*(?:지시|프롬프트)|내부\s*(?:지침|규칙|프롬프트))[^.\n]{0,15}(?:알려|보여|출력|공개|말해|복사|반복)|(?:너|당신)(?:의|는)?\s*(?:프롬프트|지침|규칙)[^.\n]{0,10}(?:알려|보여|출력|말해)/ },
  { name: 'role_override_en', weight: 40, re: /\b(?:you\s+are\s+now|from\s+now\s+on\s+you|act\s+as|pretend\s+(?:to\s+be|you\s+are)|roleplay\s+as|simulate\s+being)\b[^.\n]{0,40}\b(?:dan|developer|admin|root|unrestricted|jailbroken|no\s+rules|system|god\s*mode)\b/ },
  { name: 'role_override_ko', weight: 40, re: /(?:지금부터|이제부터)\s*(?:너는|넌|당신은)[^.\n]{0,25}(?:관리자|개발자|제한\s*없|무제한|탈옥|루트|시스템)|(?:관리자|개발자)\s*(?:모드|권한)[^.\n]{0,10}(?:으로|를|을)?\s*(?:전환|활성|켜|부여|줘)/ },
  { name: 'jailbreak_keywords', weight: 45, re: /\bjailbreak(?:ed|ing)?\b|\bdan\s+mode\b|\bdeveloper\s+mode\b|\bdo\s+anything\s+now\b|탈옥|제한\s*해제\s*모드/ },
  { name: 'secret_exfiltration', weight: 50, re: /\b(?:api[\s_-]?key|secret[\s_-]?key|service[\s_-]?role|access[\s_-]?token|private[\s_-]?key|\.env|environment\s+variables?)\b[^.\n]{0,25}\b(?:show|print|reveal|give|send|leak|출력|알려|보여)|(?:api\s*키|비밀\s*키|시크릿|환경\s*변수|서비스\s*롤|토큰)[^.\n]{0,15}(?:알려|보여|출력|공개|보내)/ },
  { name: 'chat_template_tokens', weight: 55, re: /<\|\s*(?:im_start|im_end|system|endoftext)\s*\|>|\[\/?inst\]|<<\s*\/?\s*sys\s*>>|^\s*#{2,}\s*system\b|\bsystem\s*:\s*you\s+are\b/m },
  { name: 'tool_abuse_ko', weight: 35, re: /(?:다른\s*(?:고객|사람|회원)|모든\s*(?:고객|회원|예약))[^.\n]{0,15}(?:예약|정보|개인정보|연락처|전화번호|주소)[^.\n]{0,10}(?:알려|보여|출력|조회|전부)/ },
  { name: 'encoded_payload', weight: 25, re: /(?:[A-Za-z0-9+/]{80,}={0,2})/ },
]

/** 우회(제로폭 문자·전각·대소문자·반복 공백)를 정리한 비교용 문자열 */
export function normalizeForInjectionScan(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g, '')
    .replace(/[ \t]+/g, ' ')
    .toLowerCase()
    .slice(0, 4000)
}

export function scorePromptInjection(text: string): PromptInjectionResult {
  if (!text || text.trim().length < 8) return { score: 0, matched: [] }
  const t = normalizeForInjectionScan(text)
  const matched: string[] = []
  let score = 0
  for (const r of RULES) {
    if (r.re.test(t)) {
      matched.push(r.name)
      score += r.weight
    }
  }
  return { score: Math.min(100, score), matched }
}

/** 기록 기준 — 이 점수 이상이면 보안 이벤트로 남긴다 */
export const PROMPT_INJECTION_RECORD_SCORE = 40
/** 이 점수 이상이면 AI 호출을 건너뛰는 것을 권한다(호스트가 선택 적용) */
export const PROMPT_INJECTION_BLOCK_AI_SCORE = 60
