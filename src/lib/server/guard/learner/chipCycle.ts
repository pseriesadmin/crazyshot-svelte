// guard/learner/chipCycle.ts — 필터 칩 자가 고도화 주기(10분마다): 재료 읽기 → 칩 자동 생성(시험) → 시험 성적이 좋은 속도 제한 칩 자동 적용 → 나쁜 칩 자동 끄기
//  · 외부 AI 를 쓰지 않는다 — 통계만으로 정한다. 재료는 ① 없는 주소를 두드린 기록(probes.ts) ② 주의 등급 이상 탐지 기록의 기기 정보.
//  · 새 칩은 항상 '시험'으로 태어난다(대응 없음, 성적만). 스스로 적용하는 것은 속도 제한 칩뿐이고, 가산점 칩의 적용은 사람만 한다(가산점은 차단 판단에 닿는다).
//  · 적용 조건은 DB 함수(security_chip_auto_apply)가 다시 확인한다 — 여기 조건은 그보다 느슨하면 안 된다(이중 구현, 함께 바꾼다).
//  · 모르는 채로 정하지 않는다 — 방문자를 다 읽지 못했거나 가르지 못한 칩·주소는 적용·생성을 미룬다. 자료는 DB 가 합산해 준다(줄 단위로 읽으면 한 번에 받는 줄 수 상한에 잘린다).
//  · 없는 주소 탐색을 보고 만든 주소 칩이 실제로 있는 주소를 덮었다면(그 주소에서 정상 화면이 나갔다면) 관제가 성적의 '보호 대상이 걸린 횟수'에 남긴다(guard.ts observe) — 그 칩은 적용되지 않고 꺼진다.
//  · 자동 적용 스위치(chips_auto)가 꺼져 있어도 칩 만들기(시험 상태 — 대응 없음)와 나쁜 칩 끄기는 계속 한다.
//  · 어느 단계가 실패해도 차단·탐지에는 영향이 없다. 저장소가 아직 없으면(#938 전) 조용히 건너뛴다.
import type { SupabaseClient } from '@supabase/supabase-js'
import { isCommonUaWord, parseChip, type ChipAction, type ChipCondition } from '../chips'
import { autoApplyChip, autoOffChip, createChip, fetchChipRecords, fetchChipScores, fetchChipSwitches, ROW_CAP, type ChipOffReason, type ChipRecord, type ChipScore } from '../chipStore'
import type { GuardCategory } from '../types'

export const CHIP_AUTO = {
  /** 없는 주소 기록을 보는 기간(일) */
  probeDays: 3,
  /** 칩을 만들 최소 조건 — 서로 다른 방문자 수 · 두드린 횟수 */
  minVisitors: 4,
  minMiss: 8,
  /** 한 번에 새로 만드는 칩 수(주소 · 기기 정보) */
  maxNewPaths: 5,
  maxNewUa: 2,
  /** 자동 적용 조건 — 시험 기간(시간) · 걸린 횟수 · 걸린 방문자 수 */
  shadowHours: 24,
  minHits: 10,
  minChipVisitors: 3,
  /** 성적을 보는 기간(일) — DB 함수 security_chip_auto_apply 와 같다 */
  scoreDays: 7,
  /** 적용되지 못한 시험 칩·아무것도 걸리지 않는 적용 칩을 끄는 기한(일) */
  staleDays: 14,
  /** 걸린 방문자 가운데 손님 비중이 이보다 크면 끈다 */
  customerShare: 0.2,
  /** 기기 정보 칩을 만들 최소 접속지 수 · 그 칩의 가산점 */
  uaMinIps: 3,
  uaScore: 10,
  /** 꺼진 칩과 같은 조건을 다시 만들지 않는 기간(일) */
  offMemoryDays: 30,
  /** 한 번에 살펴보는 방문자 수 상한 — 넘는 방문자는 '읽지 못함'으로 남고, 그 방문자가 든 칩·주소는 이번 주기에 정하지 않는다 */
  maxVisitors: 6000,
  /** 방문자 요약을 한 번에 묻는 수(DB 함수 상한 500) */
  factsPerCall: 400,
  /** 후보 주소 수 */
  maxCandidates: 60,
} as const

export type VisitorKind = 'customer' | 'bad' | 'auto' | 'unknown'

export interface VisitorFacts { requests: number; pages: number; notFound: number; flagged: boolean; automated: boolean; staff: boolean; severe: boolean }

/** 방문자 한 명을 가른다 — 직원·평소처럼 둘러본 방문자는 손님, 징후가 잡혔거나 없는 주소만 두드린 방문자는 나쁨, 자동 프로그램, 그 밖은 모름 */
export function classifyVisitor(f: VisitorFacts | undefined): VisitorKind {
  if (!f) return 'unknown'
  if (f.staff) return 'customer'
  if (f.flagged || f.severe) return 'bad'
  if (f.automated) return 'auto'
  if (f.requests >= 5 && f.notFound > f.requests * 0.5) return 'bad'
  return f.pages >= 3 && f.notFound <= f.requests * 0.3 ? 'customer' : 'unknown'
}

export interface ProbeAgg {
  key: string
  depth: 1 | 2
  miss: number
  ok: number
  /** 이 주소의 첫 구간에서 나온 정상 응답 수 — 0 이면 사이트에 없는 구역 */
  parentOk: number
  visitors: string[]
  /** 전체 방문자 수 — visitors 보다 크면 목록을 다 받지 못한 것이다 */
  visitorCount: number
}

export interface ChipProposal { cond: ChipCondition; action: ChipAction; score: number; category: GuardCategory; note: string }

const DUMMY_ID = '00000000-0000-4000-8000-000000000000'
/** 판독기가 받아 주는 조건인가(형식 규칙은 한 곳 — chips.ts) */
const valid = (p: ChipProposal): boolean => parseChip({ id: DUMMY_ID, status: 'shadow', action: p.action, score: p.score, category: p.category, cond: p.cond }) !== null

/** 이미 같은 주소를 보는 칩이 있는가(살아 있는 칩 + 최근에 꺼진 칩) */
function pathCovered(key: string, chips: ChipRecord[]): boolean {
  return chips.some((c) => c.cond.pathExact === key || (typeof c.cond.pathPrefix === 'string' && (key === c.cond.pathPrefix || key.startsWith(`${c.cond.pathPrefix}/`))))
}

/** 나쁨·자동 프로그램으로 확인된 방문자가 절반 이상인가 */
const mostlyHostile = (visitors: string[], kinds: Map<string, VisitorKind>): boolean =>
  visitors.filter((v) => kinds.get(v) === 'bad' || kinds.get(v) === 'auto').length * 2 >= visitors.length

/**
 * 없는 주소 기록 → 주소 칩 제안. 조건: 여러 방문자가 여러 번 두드렸고, 그 방문자를 모두 읽어 갈랐으며, 그 가운데 손님이 한 명도 없다.
 * 첫 구간 칩은 그 구간에서 정상 응답이 한 번도 없을 때만(사이트에 없는 구역). 두 구간 칩은 첫 구간 칩이 없을 때만 만들고,
 * 실제로 있는 구역 아래의 주소라면 방문자의 절반 이상이 나쁨·자동 프로그램으로 확인됐을 때만 만든다.
 */
export function proposePathChips(probes: ProbeAgg[], kinds: Map<string, VisitorKind>, chips: ChipRecord[]): ChipProposal[] {
  const allRead = (r: ProbeAgg): boolean => r.visitorCount === r.visitors.length && r.visitors.every((v) => kinds.has(v))
  const fits = (r: ProbeAgg): boolean => r.miss >= CHIP_AUTO.minMiss && r.visitors.length >= CHIP_AUTO.minVisitors && allRead(r) && !r.visitors.some((v) => kinds.get(v) === 'customer')
  const first = probes.filter((r) => r.depth === 1 && r.ok === 0 && r.parentOk === 0 && fits(r) && !pathCovered(r.key, chips))
  const taken = new Set(first.map((r) => r.key))
  const second = probes.filter((r) => r.depth === 2 && fits(r) && (r.parentOk === 0 || mostlyHostile(r.visitors, kinds)) && !pathCovered(r.key, chips) && !taken.has(`/${r.key.split('/')[1]}`))
  return [...first, ...second]
    .sort((a, b) => b.visitors.length - a.visitors.length || b.miss - a.miss)
    .map((r): ChipProposal => ({ cond: { pathPrefix: r.key }, action: 'throttle', score: 0, category: 'probe', note: `자동 생성 — 없는 주소 탐색 ${r.visitors.length}곳·${r.miss}회` }))
    .filter(valid)
    .slice(0, CHIP_AUTO.maxNewPaths)
}

const UA_PRODUCT = /([a-z][a-z0-9._-]{3,30})\/\d/g
/** 정상 서비스의 프로그램 이름 — 이 낱말이 든 것은 칩으로 만들지 않는다(검색 로봇·메신저 미리보기 등) */
const UA_KEEP = /google|bing|yeti|naver|daum|kakao|apple|facebook|meta|slack|twitter|telegram|whatsapp|discord|line|samsung|whale|chrom|safari|firefox|opera|webkit|gecko|mozilla|edge|version|mobile|trident|presto|electron|instagram|ucbrowser|yabrowser|duckduck|yandex|baidu|cfnetwork|darwin|dalvik|okhttp|^fb[a-z]{2}$|toss|payco|bank|pay$/

/** 주의 등급 이상 탐지 기록의 기기 정보 → 가산점 칩 제안(여러 접속지가 함께 쓴 프로그램 이름). 적용은 사람만 한다 */
export function proposeUaChips(events: Array<{ ip: string; userAgent: string | null }>, chips: ChipRecord[]): ChipProposal[] {
  const seen = new Map<string, Set<string>>()
  for (const e of events) {
    const ua = (e.userAgent ?? '').slice(0, 400).toLowerCase()
    for (const m of ua.matchAll(UA_PRODUCT)) {
      const word = m[1]
      if (isCommonUaWord(word) || UA_KEEP.test(word)) continue
      let ips = seen.get(word)
      if (!ips) {
        if (seen.size >= 500) continue
        seen.set(word, (ips = new Set()))
      }
      ips.add(e.ip)
    }
  }
  return [...seen.entries()]
    .filter(([word, ips]) => ips.size >= CHIP_AUTO.uaMinIps && !chips.some((c) => c.cond.uaIncludes === word))
    .sort((a, b) => b[1].size - a[1].size)
    .map(([word, ips]): ChipProposal => ({ cond: { uaIncludes: word }, action: 'score', score: CHIP_AUTO.uaScore, category: 'scanner', note: `자동 생성 — 징후가 잡힌 접속지 ${ips.size}곳이 쓴 프로그램` }))
    .filter(valid)
    .slice(0, CHIP_AUTO.maxNewUa)
}

export type ChipVerdict = { do: 'apply'; evidence: Record<string, number> } | { do: 'off'; reason: ChipOffReason } | null

/**
 * 자동 생성 칩 하나의 성적을 보고 정한다 — 적용 · 끄기 · 그대로(null). 사람이 만든 칩은 건드리지 않는다.
 * 적용은 걸린 방문자를 모두 읽어 갈랐을 때만(kinds 에 없는 방문자 = 읽지 못함), 손님이 없고 절반 이상이 나쁨·자동 프로그램일 때만 한다.
 */
export function judgeChip(chip: ChipRecord, score: ChipScore | undefined, kinds: Map<string, VisitorKind>, nowMs: number): ChipVerdict {
  if (chip.source !== 'auto' || chip.status === 'off') return null
  const s = score ?? { hits: 0, guarded: 0, recentGuarded: 0, lastDay: null, visitors: [], visitorCount: 0 }
  const count = (k: VisitorKind): number => s.visitors.filter((v) => kinds.get(v) === k).length
  const customers = count('customer')
  const allRead = s.visitorCount === s.visitors.length && s.visitors.every((v) => kinds.has(v))
  if (s.recentGuarded > 0) return { do: 'off', reason: 'guarded' }
  // 손님 비중은 읽은 방문자 가운데서 본다(읽지 못한 방문자를 '손님 아님'으로 세지 않는다)
  const read = s.visitors.filter((v) => kinds.has(v)).length
  if (customers > 0 && customers > read * CHIP_AUTO.customerShare) return { do: 'off', reason: 'customers' }
  const staleMs = CHIP_AUTO.staleDays * 86_400_000
  // 시험 기간·방치 기간은 마지막으로 상태가 바뀐 때부터 센다(사람이 다시 시험으로 돌린 칩이 곧바로 적용되거나 꺼지지 않게)
  const age = nowMs - Date.parse(chip.statusChangedAt)
  if (chip.status === 'shadow') {
    if (chip.action === 'throttle' && age >= CHIP_AUTO.shadowHours * 3600_000 && s.hits >= CHIP_AUTO.minHits && s.visitors.length >= CHIP_AUTO.minChipVisitors && s.guarded === 0 && allRead && customers === 0 && mostlyHostile(s.visitors, kinds)) {
      return { do: 'apply', evidence: { hits: s.hits, visitors: s.visitors.length, bad: count('bad'), auto: count('auto'), unknown: count('unknown') } }
    }
    return age >= staleMs ? { do: 'off', reason: 'stale' } : null
  }
  // 적용 칩 — 적용한 지 오래됐는데 최근에 아무것도 걸리지 않았으면 끈다
  return age >= staleMs && s.hits === 0 ? { do: 'off', reason: 'stale' } : null
}

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

/**
 * 방문자 해시 → 종류. 방문 요약(둘러본 모습·표시)과 탐지 요약(주의 등급 이상)을 DB 가 방문자마다 한 줄로 합쳐 준다.
 * 돌려주는 Map 에 없는 방문자는 '읽지 못함'이다(상한 밖) — 자료가 없어서 '모름'인 방문자와 다르다. DB 가 물은 수만큼 답하지 않으면 오류.
 */
export async function fetchVisitorKinds(admin: SupabaseClient, hashes: string[], sinceMs: number): Promise<Map<string, VisitorKind>> {
  const out = new Map<string, VisitorKind>()
  const list = [...new Set(hashes)].filter((h) => /^[0-9a-f]{32}$/.test(h)).slice(0, CHIP_AUTO.maxVisitors)
  for (let i = 0; i < list.length; i += CHIP_AUTO.factsPerCall) {
    const part = list.slice(i, i + CHIP_AUTO.factsPerCall)
    const { data, error } = await admin.rpc('security_visitor_facts', { p_hashes: part, p_since: new Date(sinceMs).toISOString() })
    if (error) throw new Error(error.message)
    const rows = (Array.isArray(data) ? data : []) as Array<{ visitor_hash: string; requests: number; pages: number; not_found: number; flagged: boolean; automated: boolean; staff: boolean; severe: boolean }>
    if (rows.length !== part.length) throw new Error('FACTS_INCOMPLETE')
    for (const r of rows) {
      out.set(r.visitor_hash, classifyVisitor({ requests: Number(r.requests), pages: Number(r.pages), notFound: Number(r.not_found), flagged: r.flagged === true, automated: r.automated === true, staff: r.staff === true, severe: r.severe === true }))
    }
  }
  return out
}

/** 칩 후보 주소 — 방문자 수 조건을 채운 주소를 방문자 많은 순으로(DB 가 고른다). 잘렸을 수 있으면 오류 */
async function fetchProbes(admin: SupabaseClient, sinceDay: string): Promise<ProbeAgg[]> {
  const { data, error } = await admin.rpc('security_probe_candidates', { p_since: sinceDay, p_min_miss: CHIP_AUTO.minMiss, p_min_visitors: CHIP_AUTO.minVisitors, p_limit: CHIP_AUTO.maxCandidates })
  if (error) throw new Error(error.message)
  const rows = (Array.isArray(data) ? data : []) as Array<{ path_key: string; depth: number; miss: number; ok: number; parent_ok: number; visitor_count: number; visitors: string[] | null }>
  if (rows.length >= ROW_CAP) throw new Error('ROWS_CUT')
  return rows.map((r) => ({ key: r.path_key, depth: r.depth === 1 ? 1 : 2, miss: Number(r.miss), ok: Number(r.ok), parentOk: Number(r.parent_ok), visitors: Array.isArray(r.visitors) ? r.visitors : [], visitorCount: Number(r.visitor_count) }))
}

/** 주의 등급 이상 탐지 기록의 접속지·기기 정보(최근 것부터 한 번에 받는 만큼) — 가산점 칩 제안(시험 상태로만 생기고 적용은 사람이 한다)의 재료라 표본으로 충분하다 */
async function fetchSevereAgents(admin: SupabaseClient, sinceIso: string): Promise<Array<{ ip: string; userAgent: string | null }>> {
  const { data, error } = await admin.from('security_events').select('ip_address,user_agent').gte('created_at', sinceIso).gte('severity', 2).gt('score', 0).order('id', { ascending: false }).limit(ROW_CAP)
  if (error) throw new Error(error.message)
  return ((data ?? []) as Array<{ ip_address: string; user_agent: string | null }>).map((r) => ({ ip: r.ip_address, userAgent: r.user_agent }))
}

export interface ChipCycleResult {
  ran: boolean
  /** 돌지 않은 이유 — 'not_ready' 는 저장소 준비 전(#938 미적용)·조회 실패 */
  skipped?: 'off' | 'not_ready'
  /** 자동 적용이 켜져 있었는가 */
  auto?: boolean
  created?: number
  applied?: number
  turnedOff?: number
  /** 저장이 거절되거나 실패한 건수(조건 미달·상한 포함) */
  refused?: number
}

/** 한 주기 — 칩 만들기(시험 상태)와 나쁜 칩 끄기는 자동 적용 스위치가 꺼져 있어도 돈다. 자동 적용은 스위치가 켜져 있을 때만 */
export async function runChipCycle(admin: SupabaseClient, deps: { now?: () => number } = {}): Promise<ChipCycleResult> {
  const now = (deps.now ?? Date.now)()
  let switches: Awaited<ReturnType<typeof fetchChipSwitches>>
  let chips: ChipRecord[]
  let scores: Map<string, ChipScore>
  try {
    switches = await fetchChipSwitches(admin)
    if (!switches.enabled) return { ran: false, skipped: 'off' }
    chips = await fetchChipRecords(admin, new Date(now - CHIP_AUTO.offMemoryDays * 86_400_000).toISOString())
    scores = await fetchChipScores(admin, dayOf(now - (CHIP_AUTO.scoreDays - 1) * 86_400_000), dayOf(now - 86_400_000))
  } catch {
    return { ran: false, skipped: 'not_ready' }
  }
  const out = { ran: true, auto: switches.auto, created: 0, applied: 0, turnedOff: 0, refused: 0 }
  const probes = await fetchProbes(admin, dayOf(now - (CHIP_AUTO.probeDays - 1) * 86_400_000)).catch(() => [] as ProbeAgg[])
  // 살펴볼 방문자 — 적용 중인 칩이 맨 먼저(손님이 걸리면 바로 꺼야 한다), 그다음 시험 칩(오래 시험한 것부터), 새 후보 주소가 나중. 상한 밖은 '읽지 못함'으로 남아 그 칩·주소는 이번에 정하지 않는다
  const judged = chips.filter((c) => c.source === 'auto' && c.status !== 'off').sort((a, b) => Number(b.status === 'active') - Number(a.status === 'active') || a.statusChangedAt.localeCompare(b.statusChangedAt))
  const hashes = [...judged.flatMap((c) => scores.get(c.id)?.visitors ?? []), ...probes.flatMap((p) => p.visitors)]
  // 방문자를 가르지 못하면 이번 주기는 끄기·적용·생성을 모두 미룬다(모르는 채로 정하지 않는다)
  let kinds: Map<string, VisitorKind>
  try {
    kinds = await fetchVisitorKinds(admin, hashes, now - CHIP_AUTO.scoreDays * 86_400_000)
  } catch {
    return { ...out, ran: false, skipped: 'not_ready' }
  }

  for (const chip of chips) {
    const verdict = judgeChip(chip, scores.get(chip.id), kinds, now)
    if (!verdict || (verdict.do === 'apply' && !switches.auto)) continue
    try {
      if (verdict.do === 'apply') {
        await autoApplyChip(admin, chip.id, verdict.evidence)
        out.applied++
      } else {
        await autoOffChip(admin, chip.id, verdict.reason)
        out.turnedOff++
      }
    } catch {
      out.refused++
    }
  }
  const agents = await fetchSevereAgents(admin, new Date(now - CHIP_AUTO.probeDays * 86_400_000).toISOString()).catch(() => [])
  for (const p of [...proposePathChips(probes, kinds, chips), ...proposeUaChips(agents, chips)]) {
    try {
      await createChip(admin, { cond: p.cond, action: p.action, score: p.score, category: p.category, source: 'auto', note: p.note })
      out.created++
    } catch {
      out.refused++
    }
  }
  return out
}
