// guard/burst.ts — 접속지별 짧은 시간 폭주 감지 (인스턴스 메모리, 최선 노력 — simpleRateLimit 과 같은 한계)
// 서버리스는 인스턴스가 여러 개라 전역 수치는 아니다. 한 인스턴스에 몰리는 자동화 폭주를 잡는 용도다.
import type { Detection } from './types'

export interface BurstRule {
  group: string
  /** 이 경로 접두사에 해당하면 그룹에 센다 ('' = 전체) */
  prefixes: string[]
  limit: number
  windowMs: number
  signature: string
  /** 기본 2 */
  severity?: 1 | 2 | 3
  /** 기본 30 */
  score?: number
}

export const DEFAULT_BURST_RULES: BurstRule[] = [
  { group: 'all', prefixes: [''], limit: 240, windowMs: 60_000, signature: 'burst_all_requests', severity: 1, score: 5 }, // 공유 IP·페이지당 요청이 많은 정상 사용 오탐을 피하려고 관찰 위주(자동 차단 점수 거의 없음)
  { group: 'search', prefixes: ['/api/search'], limit: 90, windowMs: 60_000, signature: 'burst_search' },
  { group: 'auth', prefixes: ['/api/auth', '/cms/login'], limit: 20, windowMs: 60_000, signature: 'burst_auth' },
  { group: 'checkout', prefixes: ['/api/checkout', '/api/reservations', '/api/cart'], limit: 40, windowMs: 60_000, signature: 'burst_checkout' },
  { group: 'chat', prefixes: ['/api/chat/message'], limit: 30, windowMs: 60_000, signature: 'burst_chat' },
]

export function createBurstDetector(rules: BurstRule[] = DEFAULT_BURST_RULES, now: () => number = Date.now) {
  const hits = new Map<string, number[]>()
  const lastFlag = new Map<string, number>()

  function sweep(t: number): void {
    if (hits.size > 20000) { hits.clear(); lastFlag.clear(); return } // 하드 상한
    if (hits.size <= 5000) return
    for (const [k, v] of hits) if (v.every((x) => t - x >= 120_000)) hits.delete(k)
    for (const [k, v] of lastFlag) if (t - v >= 120_000) lastFlag.delete(k)
  }

  return {
    /** 이 요청이 어떤 폭주 한도를 넘겼는지 — 같은 (IP, 그룹)은 창당 한 번만 알린다 */
    check(ip: string, path: string): Detection[] {
      const t = now()
      const p = path.toLowerCase()
      const out: Detection[] = []
      for (const rule of rules) {
        if (!rule.prefixes.some((x) => x === '' || p.startsWith(x))) continue
        const key = `${rule.group}|${ip}`
        const recent = (hits.get(key) ?? []).filter((x) => t - x < rule.windowMs)
        recent.push(t)
        hits.set(key, recent)
        if (recent.length > rule.limit) {
          const last = lastFlag.get(key)
          if (last === undefined || t - last >= rule.windowMs) {
            lastFlag.set(key, t)
            out.push({ category: 'abuse', signature: rule.signature, severity: rule.severity ?? 2, score: rule.score ?? 30, detail: { count: recent.length, windowSec: rule.windowMs / 1000 } })
          }
        }
      }
      sweep(t)
      return out
    },
  }
}
