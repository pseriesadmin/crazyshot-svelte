// guard/ip.ts — 접속지(IP) 정규화·판정 (호스트 의존 없음)

/** IPv6 를 8개 그룹으로 펼친다(실패하면 null) */
function expandIpv6(v: string): string[] | null {
  if (!v.includes(':') || v.includes('.') ) return null
  const halves = v.split('::')
  if (halves.length > 2) return null
  const head = halves[0] === '' ? [] : halves[0].split(':')
  const tail = halves.length === 2 ? (halves[1] === '' ? [] : halves[1].split(':')) : []
  const fill = 8 - head.length - tail.length
  if ((halves.length === 1 && head.length !== 8) || fill < 0 || (halves.length === 2 && fill < 1)) return null
  const groups = [...head, ...Array<string>(halves.length === 2 ? fill : 0).fill('0'), ...tail]
  return groups.every((g) => /^[0-9a-f]{1,4}$/.test(g)) ? groups.map((g) => g.replace(/^0+(?=.)/, '')) : null
}

/**
 * 접속지 정규화 — 프록시 목록은 첫 값만, IPv4-매핑 IPv6 는 IPv4 로, 허용 문자 밖이면 빈 문자열.
 * IPv6 는 /64 단위(앞 4그룹)로 묶어 "a:b:c:d::" 형태로 돌려준다 — 한 회선이 주소만 바꿔 차단을 우회하거나 기록을 부풀리는 것을 막는다.
 */
export function normalizeIp(raw: string | null | undefined): string {
  let v = (raw ?? '').split(',')[0].trim().toLowerCase()
  if (v.startsWith('::ffff:') && v.includes('.')) v = v.slice(7)
  if (v.length === 0 || v.length > 64) return ''
  if (!/^[0-9a-f:.]+$/.test(v)) return ''
  if (v.includes(':') && !v.includes('.')) {
    const g = expandIpv6(v)
    if (!g) return ''
    if (g.slice(0, 7).every((x) => x === '0') && (g[7] === '1' || g[7] === '0')) return '::1' // 루프백·미지정
    return `${g.slice(0, 4).join(':')}::`
  }
  return v
}

/** 사설·루프백 주소 — 개발 환경·내부망이라 차단 대상에서 제외 */
export function isPrivateIp(ip: string): boolean {
  if (!ip) return true
  if (ip === '::1' || ip === '127.0.0.1' || ip.startsWith('127.')) return true
  if (ip.startsWith('10.') || ip.startsWith('192.168.') || ip.startsWith('169.254.')) return true
  const m = /^172\.(\d+)\./.exec(ip)
  if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true
  return ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80:')
}

/** 쉼표·공백으로 구분된 예외 IP 목록 파싱 */
export function parseIpList(raw: string | null | undefined): string[] {
  return (raw ?? '')
    .split(/[\s,]+/)
    .map((s) => normalizeIp(s))
    .filter((s) => s.length > 0)
}

/** 알림·경보 표시용 마스킹 — IPv4 는 마지막 구간, IPv6(/64 묶음 "a:b:c:d::")는 뒤 구간을 가린다. 전체 주소는 관제 화면에서만 본다 */
export function maskIp(ip: string | null | undefined): string {
  const v = (ip ?? '').trim()
  if (!v) return ''
  if (v.includes(':')) {
    const groups = v.replace(/::$/, '').split(':').filter(Boolean)
    return groups.length <= 1 ? '*' : `${groups.slice(0, Math.min(3, groups.length - 1)).join(':')}:*`
  }
  const parts = v.split('.')
  return parts.length === 4 ? `${parts.slice(0, 3).join('.')}.*` : '*'
}
