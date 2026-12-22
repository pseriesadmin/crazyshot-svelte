// 접속지 출처 — 호스팅사(Vercel)가 요청마다 붙여 주는 나라·지역·도시·통신망 번호를 읽는다.
// 외부로 아무것도 보내지 않는다. 화면 표시용 참고 정보이며 차단·점수 판단에는 쓰지 않는다.
// 호스팅사가 아닌 곳(로컬·다른 호스팅)에서는 방문자가 꾸며 보낼 수 있어 아예 읽지 않는다. 호스팅사 안에서도 형식에 맞는 것만 남긴다.
// 호스팅사가 값을 늘 덮어쓰는지는 확인하지 못했다 — 화면에서는 '추정'으로만 말하고 판단 근거로 쓰지 않는다.
import type { RequestOrigin } from './types'

const CITY_MAX = 60

function cityOf(raw: string | null): string | undefined {
  if (!raw) return undefined
  let v: string
  try { v = decodeURIComponent(raw) } catch { return undefined }
  // 글자·숫자·공백·흔한 지명 부호만 남긴다(꺾쇠·제어문자 제거)
  v = v.replace(/[^\p{L}\p{N} .,'()/-]/gu, '').trim().slice(0, CITY_MAX)
  return v || undefined
}

/** 호스팅사(Vercel)가 실행 환경에 넣어 주는 표식 */
function onHost(): boolean {
  return typeof process !== 'undefined' && process.env.VERCEL === '1'
}

/** 요청 머리말에서 출처를 읽는다 — 호스팅사 환경이 아니거나, 값이 없거나, 읽기에 실패하면 undefined(요청은 그대로 진행) */
export function readOrigin(get: (name: string) => string | null, hosted: boolean = onHost()): RequestOrigin | undefined {
  if (!hosted) return undefined
  try {
    const out: RequestOrigin = {}
    const country = (get('x-vercel-ip-country') ?? '').toUpperCase()
    if (/^[A-Z]{2}$/.test(country)) out.country = country
    const region = get('x-vercel-ip-country-region') ?? ''
    if (/^[A-Za-z0-9]{1,8}$/.test(region)) out.region = region
    const city = cityOf(get('x-vercel-ip-city'))
    if (city) out.city = city
    const asn = get('x-vercel-ip-as-number') ?? ''
    if (/^[1-9][0-9]{0,9}$/.test(asn)) out.asn = Number(asn)
    return Object.keys(out).length > 0 ? out : undefined
  } catch {
    return undefined
  }
}
