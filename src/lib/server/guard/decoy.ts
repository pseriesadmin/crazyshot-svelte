// guard/decoy.ts — 함정 주소: 화면 어디에도 연결돼 있지 않아 정상 방문자는 올 수 없는 가짜 주소 (호스트 의존 없음, 모듈 키트 코어)
//  · 검색 로봇에게는 robots.txt 에 접근 금지로 적어 둔다 — 규칙을 지키는 로봇은 오지 않고, 금지 목록을 훑어 숨은 곳을 찾는 자동 공격 도구만 걸린다.
//  · 접촉은 거의 확실한 공격이라 점수 합계를 기다리지 않고 바로 차단한다(예외·직원 접속지·자동 차단 스위치는 그대로 따른다).
//  · 단, 사람의 브라우저나 알려진 검색·미리보기 로봇이 보낸 요청은 '기록만' 한다 — 다른 사이트·메신저에 함정 주소가 든 그림·링크를 심어
//    그것을 본 손님을 막히게 하는 악용을 막기 위해서다. 표식은 없지만 기기 정보가 브라우저 모양이면 점수(30)만 준다.
//    즉시 차단은 브라우저 표식도 없고 기기 정보도 브라우저 모양이 아닌 자동 도구에만 건다.
//  ⚠ 이 주소로 실제 화면·기능을 만들면 안 된다(decoy.test.ts 가 지킨다). 목록을 바꾸면 robots.txt 도 함께 바꾼다.
import { AI_AGENT_UA, normalizePathForMatch } from './signatures'
import type { Detection } from './types'

export const DEFAULT_DECOY_PATHS: readonly string[] = ['/backup-admin', '/admin-export', '/internal-api']

export const DECOY_SIGNATURE = 'decoy_trap_path'
/** 브라우저·로봇이 끌려온 것으로 보이는 접촉 — 기록만 하고 막지 않는다 */
export const DECOY_REFERRED_SIGNATURE = 'decoy_trap_referred'
/** 끌려온 접촉은 0점 — 그림 여러 장을 심어 반복시켜도 점수가 쌓여 차단되는 일이 없게 한다 */
const REFERRED_SCORE = 0

/** 알려진 검색·미리보기 로봇 — 누가 링크를 퍼뜨리면 규칙을 지키는 로봇도 받아 갈 수 있어 즉시 차단에서 뺀다 */
const KNOWN_FETCHER = /bot\b|bot\/|crawler|spider|slurp|yeti|daum|kakaotalk-scrap|facebookexternalhit|preview|whatsapp|telegram|discord|slack|embedly|line-poker|google-inspectiontool|bingpreview/i

export interface DecoyContext {
  userAgent?: string
  secFetchSite?: string
  hasReferer?: boolean
}

/** 사람의 브라우저(또는 알려진 로봇)가 보낸 요청인가 — 브라우저는 Sec-Fetch-Site 를 항상 붙이고, 그림·링크로 끌려오면 대개 Referer 도 붙는다 */
export function looksReferred(ctx: DecoyContext | undefined): boolean {
  if (!ctx) return false
  const ua = (ctx.userAgent ?? '').slice(0, 300)
  return !!ctx.secFetchSite || ctx.hasReferer === true || KNOWN_FETCHER.test(ua) || AI_AGENT_UA.some(([, re]) => re.test(ua))
}

/** 브라우저 모양의 기기 정보 — 표식을 보내지 않는 구형 브라우저·헤더를 지우는 회사 보안 장비 뒤의 손님일 수 있다 */
const BROWSER_UA = /^Mozilla\/5\.0 \(/
/** 그런 접촉의 점수 — 다른 탐색 징후와 같은 수준. 한 번으로는 막지 않는다 */
const BROWSER_SCORE = 30

/** 함정 목록 정리 — '/' 로 시작하는 두 글자 이상만, 소문자, 끝의 '/' 제거. 홈('/')이 함정이 되는 실수를 막는다 */
export function cleanDecoyPaths(paths: readonly string[] | undefined): string[] {
  return [...new Set((paths ?? DEFAULT_DECOY_PATHS).map((p) => p.trim().toLowerCase().replace(/\/+$/, '')).filter((p) => /^\/[a-z0-9][a-z0-9._/-]{2,80}$/.test(p)))]
}

/** 함정 주소 자체이거나 그 아래 주소면 탐지 — 주소 꾸밈(인코딩·겹친 '/'·대소문자)은 풀어서 본다 */
export function detectDecoy(path: string, decoyPaths: readonly string[], ctx?: DecoyContext): Detection | null {
  if (decoyPaths.length === 0) return null
  const p = normalizePathForMatch(path.slice(0, 2000))
  const hit = decoyPaths.some((d) => p === d || p.startsWith(`${d}/`))
  if (!hit) return null
  if (looksReferred(ctx)) return { category: 'probe', signature: DECOY_REFERRED_SIGNATURE, severity: 1, score: REFERRED_SCORE }
  if (BROWSER_UA.test(ctx?.userAgent ?? '')) return { category: 'probe', signature: DECOY_SIGNATURE, severity: 2, score: BROWSER_SCORE }
  return { category: 'probe', signature: DECOY_SIGNATURE, severity: 3, score: 100, instantBlock: true }
}
