// 공지배너 '자세히 보기' 링크 검사 — 등록 시(서버)와 이동 직전(팝업) 양쪽에서 같은 함수를 쓴다.
// 허용: ① 사이트 내부 경로('/'로 시작, '//' 아님) ② 소문자 'https://' 외부 주소. 그 외(스킴 변형·제어문자·공백·백슬래시·자격증명 포함)는 전부 거절.
// 브라우저는 '/\x'·'/<탭>/x' 를 'https://x'(외부)로 해석하므로 내부 경로라도 문자 단위로 거르고, URL 파싱 결과의 출처까지 다시 확인한다.

const SITE_ORIGIN = 'https://crazyshot.kr'
const MAX_LEN = 2000

/** 제어문자(0~32·127~159)·백슬래시·유니코드 공백/제로폭/방향 제어 문자가 하나라도 있으면 true */
function hasUnsafeChar(v: string): boolean {
  for (const ch of v) {
    const c = ch.codePointAt(0) ?? 0
    if (c <= 0x20 || (c >= 0x7f && c <= 0x9f) || c === 0x5c) return true
    if (c === 0xa0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200f) || (c >= 0x2028 && c <= 0x202f)) return true
    if (c === 0x205f || (c >= 0x2060 && c <= 0x206f) || c === 0x3000 || c === 0xfeff) return true
  }
  return false
}

/** 안전한 링크면 입력 그대로, 아니면 null */
export function safeNoticeLink(v: unknown): string | null {
  if (typeof v !== 'string' || v.length === 0 || v.length > MAX_LEN || hasUnsafeChar(v)) return null
  const internal = v.startsWith('/') && !v.startsWith('//')
  if (!internal && !v.startsWith('https://')) return null
  let u: URL
  try {
    u = new URL(v, SITE_ORIGIN)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' || u.username || u.password) return null
  if (internal && u.origin !== SITE_ORIGIN) return null
  return v
}
