import { describe, expect, it, vi } from 'vitest'
import { applySecurityHeaders } from '$lib/server/securityHeaders'

vi.mock('$lib/server/guard/instance', () => ({ getGuardAdmin: () => null }))

describe('보안 헤더(B5)', () => {
  it('모든 응답: 종류 추측 금지·출처만 전달·미사용 기기 기능 차단 — 카메라·위치·결제는 끄지 않는다', () => {
    const h = new Headers({ 'content-type': 'application/json' })
    applySecurityHeaders(h)
    expect(h.get('X-Content-Type-Options')).toBe('nosniff')
    expect(h.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin')
    const pp = h.get('Permissions-Policy') ?? ''
    expect(pp).toContain('usb=()')
    for (const keep of ['camera', 'geolocation', 'payment', 'microphone']) expect(pp).not.toContain(keep)
    expect(h.has('Content-Security-Policy-Report-Only')).toBe(false)
  })
  it('HTML 문서에는 관찰 전용 CSP 만 붙인다(차단 헤더는 만들지 않는다) — 보고 주소 포함', () => {
    const h = new Headers({ 'content-type': 'text/html; charset=utf-8' })
    applySecurityHeaders(h)
    expect(h.has('Content-Security-Policy')).toBe(false)
    const csp = h.get('Content-Security-Policy-Report-Only') ?? ''
    expect(csp).toContain("object-src 'none'")
    expect(csp).toContain("base-uri 'self'")
    expect(csp).toContain('report-uri /api/security/csp-report')
  })
  it('라우트가 이미 준 값은 덮어쓰지 않는다 — 실제 CSP 가 있으면 관찰용을 덧붙이지 않는다', () => {
    const h = new Headers({ 'content-type': 'text/html', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'" })
    applySecurityHeaders(h)
    expect(h.get('Referrer-Policy')).toBe('no-referrer')
    expect(h.has('Content-Security-Policy-Report-Only')).toBe(false)
  })
})

describe('CSP 위반 보고 수신', () => {
  it('항상 204 — 필요한 항목만, 주소의 쿼리(토큰 등)는 남기지 않는다 · 큰 본문·깨진 본문은 버린다', async () => {
    const { POST } = await import('../../routes/api/security/csp-report/+server')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const send = (body: string) => (POST as (e: unknown) => Promise<Response>)({ request: new Request('http://x/api/security/csp-report', { method: 'POST', body }), getClientAddress: () => '1.2.3.4' })
    const ok = await send(JSON.stringify({ 'csp-report': { 'effective-directive': 'script-src', 'blocked-uri': 'https://evil.example/x.js?k=1', 'document-uri': 'https://crazyshot.kr/contract/sign/TOKENINPATH0123456789abcdefXYZ?token=SECRET', 'script-sample': 'alert(1)' } }))
    expect(ok.status).toBe(204)
    const line = String(warn.mock.calls[0][1])
    expect(line).toContain('"blocked":"https://evil.example"')
    expect(line).toContain('"page":"/contract/sign"')
    expect(line).not.toContain('SECRET')
    expect(line).not.toContain('TOKENINPATH')
    expect(line).not.toContain('alert(1)')
    warn.mockClear()
    expect((await send('x'.repeat(9000))).status).toBe(204)
    expect((await send('{not json')).status).toBe(204)
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })
})
