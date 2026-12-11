// POST /api/security/csp-report — 브라우저가 보내는 CSP 위반 보고 수신(관찰 전용, 보안 관제 2차 B5)
// 누구나 보낼 수 있는 주소라 내용을 믿지 않는다: 크기 제한 · 접속지별 횟수 제한 · 필요한 3개 항목만 잘라 서버 로그에 한 줄로 남긴다(DB 저장 없음).
// 보고 주소(document-uri)는 쿼리를 떼고 경로만 남긴다 — 예약 코드·토큰이 로그에 남지 않게.
import { getGuardAdmin } from '$lib/server/guard/instance'
import { ipRateKey, takeRate } from '$lib/server/guard/rateLimit'
import type { RequestHandler } from './$types'

const MAX_BYTES = 8 * 1024
const clip = (v: unknown, n: number): string => (typeof v === 'string' ? v.replace(/[\r\n\t]/g, ' ').slice(0, n) : '')
const pathOnly = (v: unknown): string => {
  // 앞 두 구간만 남긴다 — /contract/<토큰> 처럼 경로 자체에 토큰이 들어가는 화면이 있다
  try { return `/${new URL(String(v)).pathname.split('/').filter(Boolean).slice(0, 2).map((seg) => (seg.length > 24 ? '…' : seg)).join('/')}`.slice(0, 80) } catch { return '' }
}
const originOnly = (v: unknown): string => {
  try { return new URL(String(v)).origin.slice(0, 120) } catch { return clip(v, 40) } // 'inline'·'eval'·'data' 같은 키워드는 그대로
}

export const POST: RequestHandler = async ({ request, getClientAddress }) => {
  const done = new Response(null, { status: 204 })
  try {
    if (Number(request.headers.get('content-length') ?? '0') > MAX_BYTES) return done
    const admin = getGuardAdmin()
    let rawIp = ''
    try { rawIp = getClientAddress() } catch { /* dev */ }
    if (admin && !(await takeRate(admin, { bucket: 'csp_report_ip_min', key: ipRateKey(rawIp), windowSeconds: 60, max: 20 }))) return done
    const text = await request.text()
    if (text.length === 0 || text.length > MAX_BYTES) return done
    const parsed = JSON.parse(text) as Record<string, unknown>
    const r = (parsed['csp-report'] ?? parsed) as Record<string, unknown>
    console.warn('[csp-report]', JSON.stringify({
      directive: clip(r['effective-directive'] ?? r['violated-directive'], 60),
      blocked: originOnly(r['blocked-uri']),
      page: pathOnly(r['document-uri']),
    }))
  } catch {
    /* 형식이 틀린 보고는 버린다 */
  }
  return done
}
