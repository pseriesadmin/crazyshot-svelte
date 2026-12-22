// guard/learner/eventLearning.ts — 탐지 기록 → 자동 학습(그림자): 순수 계산만 (호스트 의존 없음, 모듈 키트 코어)
//  ① 하루치 탐지 기록을 접속지별 숫자 요약으로 줄인다(접속지는 해시, 주소·기기 정보 원문은 남기지 않는다).
//     탐지 기록은 14일 뒤 지워지므로, 지워지기 전에 요약해 두어야 더 긴 기간을 배울 수 있다.
//  ② 정답: 차단이 유지된 접속지 = 공격 / 관리자가 차단을 푼 접속지 = 정상 후보 / 나머지 = 미확정(정답으로 쓰지 않는다).
//  ③ 징후(탐지 규칙)마다 "이 징후가 잡힌 접속지가 실제 공격으로 판정된 비율"을 배운다.
//  ④ 결과는 그림자 점수로만 남긴다 — 차단·경보에는 쓰지 않는다.
//  학습 오염 방지: 공격 정답이 적으면 건너뛰고, 하루에 바뀌는 폭을 제한하고, 급변하면 멈추고 이전 값을 유지한다.

export interface LearnEvent {
  ip: string
  createdAt: string
  category: string
  signature: string
  severity: number
  score: number
  userAgent: string | null
  action: string
}

export interface LearnBlock {
  ip: string
  blockedAt: string
  /** 관리자가 직접 풀었으면 그 관리자 — 만료·시스템 정리는 null */
  releasedBy: string | null
}

export type LearnLabel = 'attack' | 'benign' | 'unknown'

export interface DailyRow {
  visitor_hash: string
  /** YYYY-MM-DD (UTC) */
  day: string
  events: number
  score_sum: number
  max_severity: number
  blocked_hits: number
  ua_kinds: number
  mean_gap_sec: number | null
  categories: Record<string, number>
  signatures: Record<string, number>
  label: LearnLabel
  shadow_score: number | null
}

export interface SignatureWeight {
  /** 0~1 — 이 징후가 잡힌 접속지가 공격으로 판정된 비율(보정 포함) */
  w: number
  attack: number
  benign: number
}

export interface SignatureModel {
  version: 1
  weights: Record<string, SignatureWeight>
}

export interface TrainResult {
  status: 'trained' | 'skipped'
  reason: 'ok' | 'too_few_attacks' | 'drift'
  /** 건너뛰면 이전 모델(없으면 null) */
  model: SignatureModel | null
  stats: { rows: number; attack: number; benign: number; unknown: number; signatures: number; clamped: number }
}

export interface TrainOptions {
  /** 공격 정답이 이만큼은 있어야 배운다(기본 5) */
  minAttack?: number
  /** 한 번에 바뀔 수 있는 폭(기본 0.2) */
  maxStep?: number
  /** 이전과 겹치는 징후 중 이 비율 넘게 한계까지 바뀌면 급변으로 본다(기본 0.5, 겹치는 징후 4개 이상일 때) */
  driftRatio?: number
}

/** 이 접속지의 가장 최근 차단으로 정답을 정한다 */
export function labelFor(blocks: LearnBlock[] | undefined): LearnLabel {
  if (!blocks || blocks.length === 0) return 'unknown'
  const last = blocks.reduce((a, b) => (a.blockedAt >= b.blockedAt ? a : b))
  return last.releasedBy ? 'benign' : 'attack'
}

/** 이름 모양(영문·숫자·밑줄)인 것만 센다 — 객체의 내장 이름(__proto__ 등)이 열쇠로 들어오지 않게 */
const SAFE_NAME = /^[a-z][a-z0-9_]{0,79}$/
const bump = (m: Record<string, number>, k: string): void => { if (SAFE_NAME.test(k) && !Object.prototype.hasOwnProperty.call(Object.prototype, k)) m[k] = (Object.prototype.hasOwnProperty.call(m, k) ? m[k] : 0) + 1 }

/** 그림자 점수(0~100) — 배운 징후가 하나도 없으면 null */
export function shadowScore(model: SignatureModel | null, signatures: string[]): number | null {
  if (!model) return null
  let miss = 1
  let known = 0
  for (const s of new Set(signatures)) {
    const x = model.weights[s]
    if (!x) continue
    known++
    // 근거가 적은 징후는 덜 믿는다
    miss *= 1 - x.w * Math.min(1, (x.attack + x.benign) / 5)
  }
  return known === 0 ? null : Math.round(100 * (1 - miss))
}

/** 탐지 기록(여러 날 섞여 있어도 됨)을 (접속지, 날짜)별 요약으로 — 차단 재시도 기록은 건수만 센다 */
export function summarizeEvents(
  events: LearnEvent[],
  blocksByIp: Map<string, LearnBlock[]>,
  hash: (ip: string) => string,
  model: SignatureModel | null,
): DailyRow[] {
  const groups = new Map<string, { ip: string; day: string; list: LearnEvent[] }>()
  for (const e of events) {
    const day = e.createdAt.slice(0, 10)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !e.ip) continue
    const key = `${e.ip}|${day}`
    const g = groups.get(key) ?? { ip: e.ip, day, list: [] }
    g.list.push(e)
    groups.set(key, g)
  }
  const out: DailyRow[] = []
  for (const g of groups.values()) {
    const acts = g.list.filter((e) => e.category !== 'blocked')
    const categories: Record<string, number> = {}
    const signatures: Record<string, number> = {}
    for (const e of acts) {
      bump(categories, e.category)
      bump(signatures, e.signature)
    }
    const times = g.list.map((e) => Date.parse(e.createdAt)).filter((t) => Number.isFinite(t)).sort((a, b) => a - b)
    const span = times.length > 1 ? (times[times.length - 1] - times[0]) / 1000 : null
    out.push({
      visitor_hash: hash(g.ip),
      day: g.day,
      events: g.list.length,
      score_sum: Math.min(1_000_000, acts.reduce((s, e) => s + Math.max(0, e.score), 0)),
      max_severity: acts.reduce((s, e) => Math.max(s, e.severity), 0),
      blocked_hits: g.list.length - acts.length,
      ua_kinds: new Set(g.list.map((e) => e.userAgent ?? '')).size,
      mean_gap_sec: span === null ? null : Math.round((span / (times.length - 1)) * 10) / 10,
      categories,
      signatures,
      label: labelFor(blocksByIp.get(g.ip)),
      shadow_score: shadowScore(model, Object.keys(signatures)),
    })
  }
  return out
}

/** 배우지 않는 징후 — 남이 유도할 수 있는 접촉 기록과, 학습 결과가 스스로 남긴 기록(자기 결과를 다시 배우지 않게) */
const NOT_LEARNED = new Set(['decoy_trap_referred', 'learned_suspect', 'learned_throttle', 'learned_block', 'learned_breaker'])

/** 요약(여러 날)으로 징후별 비중을 배운다 */
export function trainSignatureModel(rows: DailyRow[], prev: SignatureModel | null, opts: TrainOptions = {}): TrainResult {
  const minAttack = opts.minAttack ?? 5
  const maxStep = opts.maxStep ?? 0.2
  const driftRatio = opts.driftRatio ?? 0.5
  const count = { attack: 0, benign: 0, unknown: 0 }
  const seen = new Map<string, { attack: number; benign: number }>()
  // 한 접속지는 징후 하나에 한 번만 센다 — 한 곳이 여러 날 반복해 비중을 끌고 가지 못하게(날짜가 아니라 접속지 수가 근거다)
  const counted = new Set<string>()
  const attackers = new Set<string>()
  for (const r of rows) {
    count[r.label]++
    if (r.label === 'unknown') continue
    if (r.label === 'attack') attackers.add(r.visitor_hash)
    for (const s of Object.keys(r.signatures)) {
      if (NOT_LEARNED.has(s)) continue
      const key = `${r.visitor_hash}|${s}|${r.label}`
      if (counted.has(key)) continue
      counted.add(key)
      const x = seen.get(s) ?? { attack: 0, benign: 0 }
      x[r.label]++
      seen.set(s, x)
    }
  }
  const base = { rows: rows.length, ...count, attackers: attackers.size, signatures: seen.size, clamped: 0 }
  if (attackers.size < minAttack) return { status: 'skipped', reason: 'too_few_attacks', model: prev, stats: base }

  const weights: Record<string, SignatureWeight> = {}
  let shared = 0
  let clamped = 0
  for (const [s, x] of seen) {
    let w = (x.attack + 1) / (x.attack + x.benign + 2)
    const before = prev?.weights[s]?.w
    if (before !== undefined) {
      shared++
      if (Math.abs(w - before) > maxStep) {
        clamped++
        w = before + Math.sign(w - before) * maxStep
      }
    }
    weights[s] = { w: Math.round(w * 1000) / 1000, attack: x.attack, benign: x.benign }
  }
  const stats = { ...base, clamped }
  if (shared >= 4 && clamped / shared > driftRatio) return { status: 'skipped', reason: 'drift', model: prev, stats }
  return { status: 'trained', reason: 'ok', model: { version: 1, weights }, stats }
}

/** 저장돼 있던 모델을 다시 읽을 때 — 모양이 다르면 없는 것으로 본다 */
export function parseModel(v: unknown): SignatureModel | null {
  if (!v || typeof v !== 'object') return null
  const m = v as { version?: unknown; weights?: unknown }
  if (m.version !== 1 || !m.weights || typeof m.weights !== 'object') return null
  const weights: Record<string, SignatureWeight> = {}
  for (const [k, x] of Object.entries(m.weights as Record<string, unknown>)) {
    const y = x as { w?: unknown; attack?: unknown; benign?: unknown } | null
    if (SAFE_NAME.test(k) && y && typeof y.w === 'number' && y.w >= 0 && y.w <= 1 && typeof y.attack === 'number' && typeof y.benign === 'number') weights[k] = { w: y.w, attack: y.attack, benign: y.benign }
  }
  return { version: 1, weights }
}
