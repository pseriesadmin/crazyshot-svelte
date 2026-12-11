// securityHeaders.ts — 모든 응답에 붙이는 보안 헤더 (보안 관제 2차 B5, 2026-11-10)
//
// · X-Content-Type-Options: 브라우저가 파일 종류를 추측해 스크립트로 실행하는 것을 막는다.
// · Referrer-Policy: 다른 사이트로 이동할 때 우리 주소의 경로·쿼리(예약 코드·토큰 등)를 넘기지 않는다(출처만).
// · Permissions-Policy: 이 서비스가 쓰지 않는 기기 기능만 끈다(카메라·위치·결제는 QR·지도·결제창이 쓰므로 건드리지 않는다).
// · Content-Security-Policy-Report-Only: "관찰 전용" — 아무것도 막지 않고, 허용 목록 밖에서 불러온 스크립트·프레임 등을 /api/security/csp-report 로 보고만 받는다.
//   화면에 `{@html}` 이 많아(약 45곳) 삽입 공격의 2차 방어선이 필요하지만, 바로 차단하면 결제창·지도·푸시·이미지가 깨질 수 있어 먼저 관찰한다.
//   차단 전환(Report-Only → 실제 CSP)은 보고 내용을 본 뒤 별도 결정.
const CSP_REPORT_ONLY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https:",
  "style-src 'self' 'unsafe-inline' https:",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data: https:",
  "connect-src 'self' https: wss:",
  "frame-src 'self' https: blob: data:",
  "media-src 'self' https: blob: data:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https:",
  'report-uri /api/security/csp-report',
].join('; ')

const PERMISSIONS_POLICY = 'usb=(), serial=(), bluetooth=(), midi=(), magnetometer=(), gyroscope=(), accelerometer=()'

/** 이미 값이 있는 헤더는 덮어쓰지 않는다(개별 라우트가 더 엄격한 값을 줄 수 있다 — 예: 계약서 PDF 의 잠금 CSP) */
export function applySecurityHeaders(headers: Headers): void {
  const setIfAbsent = (name: string, value: string): void => {
    if (!headers.has(name)) headers.set(name, value)
  }
  setIfAbsent('X-Content-Type-Options', 'nosniff')
  setIfAbsent('Referrer-Policy', 'strict-origin-when-cross-origin')
  setIfAbsent('Permissions-Policy', PERMISSIONS_POLICY)
  // 문서(HTML) 응답에만 의미가 있다 — 실제 CSP 가 이미 있는 응답에는 관찰용을 덧붙이지 않는다
  const type = headers.get('content-type') ?? ''
  if (type.includes('text/html') && !headers.has('Content-Security-Policy')) setIfAbsent('Content-Security-Policy-Report-Only', CSP_REPORT_ONLY)
}
