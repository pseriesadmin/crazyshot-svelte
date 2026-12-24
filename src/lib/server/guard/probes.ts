// guard/probes.ts — 없는 주소를 두드린 기록 수집: 필터 칩 자동 생성의 재료 (순수 계산만 — 호스트 의존 없음, 모듈 키트 코어)
//  · 사이트에 없는 주소(404)를 여러 접속지가 두드리면 탐색 시도일 가능성이 높다. 그 "주소 앞부분"과 횟수·방문자만 숫자로 모은다.
//  · 주소는 앞 두 구간까지만 남긴다. 번호·긴 값(일회용 값일 수 있다)이 든 구간과 그 뒤는 버리고, 영문·숫자·기호가 아닌 글자가 든 주소는 모으지 않는다.
//  · 첫 구간은 정상 응답 횟수도 함께 센다 — "이 사이트에 실제로 있는 구역인가"를 가리는 데 쓴다.
//  · 요청마다 지나는 길이라 기다림 없이 메모리에만 더하고, 1분마다 늘어난 만큼만 내보낸다(여러 서버의 값은 DB 가 더한다).

export interface ProbeRow {
  /** UTC 날짜(YYYY-MM-DD) */
  day: string
  /** 주소 앞부분 — '/a' 또는 '/a/b' */
  key: string
  depth: 1 | 2
  /** 없는 주소 응답(404) 횟수 */
  miss: number
  /** 정상 응답(400 미만) 횟수 — 첫 구간(depth 1)만 센다 */
  ok: number
  /** 없는 주소를 두드린 방문자(접속지 해시) — 상한까지만 */
  visitors: string[]
}

export const PROBE_LIMITS = {
  /** 한 번에 기억하는 주소 수 — 넘으면 새 주소는 세지 않는다 */
  maxKeys: 300,
  segmentMax: 40,
  keyMax: 90,
  scanPath: 300,
  visitorsPerFlush: 50,
} as const

const SEGMENT = /^[\x21-\x7e]+$/
/** 번호만 있거나, 길게 이어진 16진수·식별자 모양, 숫자가 6개 이상 든 구간(전화번호·주문번호 모양) — 일회용·개인 값일 수 있어 남기지 않는다 */
const OPAQUE = /^\d+$|^[0-9a-f-]{16,}$|[@=%]/

/** 주소 → 모을 열쇠(첫 구간, 앞 두 구간). 모으지 않는 주소면 빈 배열 */
export function probeKeys(path: string): string[] {
  const parts = path.slice(0, PROBE_LIMITS.scanPath).toLowerCase().split('/').filter(Boolean)
  const out: string[] = []
  let key = ''
  for (const seg of parts.slice(0, 2)) {
    if (!SEGMENT.test(seg) || seg.length > PROBE_LIMITS.segmentMax) return out.length === 0 ? [] : out
    if (OPAQUE.test(seg) || seg.replace(/\D/g, '').length >= 6) break
    key += `/${seg}`
    if (key.length < 3 || key.length > PROBE_LIMITS.keyMax) break
    out.push(key)
  }
  return out
}

export interface ProbeCollector {
  /** 응답이 나간 요청 하나를 센다 — visitor 는 없는 주소일 때만 불린다 */
  note(path: string, status: number, visitor: () => string): void
  /** 저장할 때가 된 기록(1분마다) — 없으면 null */
  takeDue(): ProbeRow[] | null
}

const FLUSH_MS = 60_000
const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

export function createProbeCollector(opts: { now?: () => number } = {}): ProbeCollector {
  const now = opts.now ?? Date.now
  const rows = new Map<string, { day: string; key: string; depth: 1 | 2; miss: number; ok: number; visitors: Set<string> }>()
  let flushedAt = now()

  function slot(day: string, key: string, depth: 1 | 2): { miss: number; ok: number; visitors: Set<string> } | null {
    const id = `${day}|${key}`
    let r = rows.get(id)
    if (!r) {
      if (rows.size >= PROBE_LIMITS.maxKeys) return null
      r = { day, key, depth, miss: 0, ok: 0, visitors: new Set() }
      rows.set(id, r)
    }
    return r
  }

  return {
    note(path, status, visitor) {
      const miss = status === 404
      if (!miss && status >= 400) return
      const keys = probeKeys(path)
      if (keys.length === 0) return
      const day = dayOf(now())
      if (!miss) {
        const r = slot(day, keys[0], 1)
        if (r) r.ok++
        return
      }
      const who = visitor()
      keys.forEach((key, i) => {
        const r = slot(day, key, i === 0 ? 1 : 2)
        if (!r) return
        r.miss++
        if (who && r.visitors.size < PROBE_LIMITS.visitorsPerFlush) r.visitors.add(who)
      })
    },
    takeDue() {
      const t = now()
      if (t - flushedAt < FLUSH_MS) return null
      flushedAt = t
      if (rows.size === 0) return null
      const out: ProbeRow[] = [...rows.values()].map((r) => ({ day: r.day, key: r.key, depth: r.depth, miss: r.miss, ok: r.ok, visitors: [...r.visitors] }))
      rows.clear()
      return out
    },
  }
}
