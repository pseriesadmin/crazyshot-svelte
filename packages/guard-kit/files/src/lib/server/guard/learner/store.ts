// guard/learner/store.ts — 학습 재료·요약·모델의 DB 접근(서버 전용 service_role 클라이언트를 주입받는다)
import type { SupabaseClient } from '@supabase/supabase-js'
import { DEFAULT_LEARNING_SETTINGS, type LearningSettings } from '../types'
import { parseModel, type DailyRow, type LearnBlock, type LearnEvent, type SignatureModel, type TrainResult } from './eventLearning'
import type { VisitRow } from './features'
import { parseBehaviorModel, type BehaviorModel, type BehaviorRow, type BehaviorTrainResult } from './behavior'
import type { ResponseMode } from './response'

const PAGE = 1000

export async function fetchLearningSettings(admin: SupabaseClient): Promise<LearningSettings> {
  const full = await admin.from('security_learning_settings').select('decoy_enabled,collect_enabled,learn_enabled,respond_enabled,response_mode,block_requested_at,mode_changed_at,mode_reason').eq('id', 1).maybeSingle()
  if (!full.error) {
    const r = full.data as { decoy_enabled: boolean; collect_enabled: boolean; learn_enabled: boolean; respond_enabled: boolean; response_mode: string; block_requested_at: string | null; mode_changed_at: string | null; mode_reason: string | null } | null
    if (!r) return { ...DEFAULT_LEARNING_SETTINGS }
    const mode = r.response_mode === 'soft' || r.response_mode === 'block' ? r.response_mode : 'observe'
    // 자동 조정을 끄면 저장된 단계와 무관하게 관찰만 한다
    return { decoy: r.decoy_enabled, collect: r.collect_enabled, learn: r.learn_enabled, respond: r.respond_enabled === true, mode: r.respond_enabled === true ? mode : 'observe', blockRequestedAt: r.block_requested_at ?? null, modeChangedAt: r.mode_changed_at ?? null, modeReason: r.mode_reason ?? null }
  }
  // 대응 단계 칸이 아직 없는 DB(#927 전) — 함정·수집·학습 스위치는 그대로 읽고 대응은 '관찰만'
  const { data, error } = await admin.from('security_learning_settings').select('decoy_enabled,collect_enabled,learn_enabled').eq('id', 1).maybeSingle()
  if (error) throw new Error(error.message)
  const r = data as { decoy_enabled: boolean; collect_enabled: boolean; learn_enabled: boolean } | null
  return r ? { ...DEFAULT_LEARNING_SETTINGS, decoy: r.decoy_enabled, collect: r.collect_enabled, learn: r.learn_enabled } : { ...DEFAULT_LEARNING_SETTINGS }
}

/** 방문 요약을 더한다(같은 방문자·같은 묶음은 DB 가 합산) — 돌려주는 값은 반영된 줄 수 */
export async function mergeVisits(admin: SupabaseClient, rows: VisitRow[]): Promise<number> {
  if (rows.length === 0) return 0
  const { data, error } = await admin.rpc('security_visit_merge', { p_rows: rows })
  if (error) throw new Error(error.message)
  return typeof data === 'number' ? data : 0
}

/** since 이후의 탐지 기록(최신 순) — 최대 maxRows 건. 상한에 닿으면 오래된 쪽이 빠진다(최근 기록이 조용히 빠지지 않게) */
export async function fetchEventsSince(admin: SupabaseClient, sinceIso: string, maxRows = 20000): Promise<LearnEvent[]> {
  const out: LearnEvent[] = []
  for (let from = 0; from < maxRows; from += PAGE) {
    const { data, error } = await admin
      .from('security_events')
      .select('ip_address,created_at,category,signature,severity,score,user_agent,action')
      .gte('created_at', sinceIso)
      .order('id', { ascending: false })
      .range(from, from + PAGE - 1)
    if (error) throw new Error(error.message)
    const rows = (data ?? []) as Array<{ ip_address: string; created_at: string; category: string; signature: string; severity: number; score: number; user_agent: string | null; action: string }>
    for (const r of rows) out.push({ ip: r.ip_address, createdAt: r.created_at, category: r.category, signature: r.signature, severity: r.severity, score: r.score, userAgent: r.user_agent, action: r.action })
    if (rows.length < PAGE) break
  }
  return out
}

/** since 이후에 걸린 차단(풀린 것 포함)을 접속지별로 */
export async function fetchBlocksSince(admin: SupabaseClient, sinceIso: string): Promise<Map<string, LearnBlock[]>> {
  const { data, error } = await admin.from('security_blocked_ips').select('ip_address,blocked_at,released_by').gte('blocked_at', sinceIso).order('blocked_at', { ascending: false }).limit(5000)
  if (error) throw new Error(error.message)
  const map = new Map<string, LearnBlock[]>()
  for (const r of (data ?? []) as Array<{ ip_address: string; blocked_at: string; released_by: string | null }>) {
    const list = map.get(r.ip_address) ?? []
    list.push({ ip: r.ip_address, blockedAt: r.blocked_at, releasedBy: r.released_by })
    map.set(r.ip_address, list)
  }
  return map
}

export async function upsertDailyRows(admin: SupabaseClient, rows: DailyRow[]): Promise<void> {
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await admin.from('security_learn_daily').upsert(rows.slice(i, i + 500).map((r) => ({ ...r, updated_at: new Date().toISOString() })), { onConflict: 'visitor_hash,day' })
    if (error) throw new Error(error.message)
  }
}

/** since(YYYY-MM-DD) 이후의 요약 — 학습에 필요한 칸만 */
export async function fetchDailyRows(admin: SupabaseClient, sinceDay: string, maxRows = 20000): Promise<DailyRow[]> {
  const out: DailyRow[] = []
  for (let from = 0; from < maxRows; from += PAGE) {
    const { data, error } = await admin
      .from('security_learn_daily')
      .select('visitor_hash,day,events,score_sum,max_severity,blocked_hits,ua_kinds,mean_gap_sec,categories,signatures,label,shadow_score')
      .gte('day', sinceDay)
      .order('day', { ascending: false })
      .order('visitor_hash', { ascending: true })
      .range(from, from + PAGE - 1)
    if (error) throw new Error(error.message)
    const rows = (data ?? []) as DailyRow[]
    out.push(...rows)
    if (rows.length < PAGE) break
  }
  return out
}

/** 가장 최근에 실제로 배운 모델 — beforeDay 를 주면 그 날짜보다 앞의 것만(같은 날 다시 돌려도 하루 변화 폭의 기준이 움직이지 않게) */
export async function fetchLatestModel(admin: SupabaseClient, beforeDay?: string): Promise<SignatureModel | null> {
  // 되돌린(내려놓은) 결과는 쓰지 않는다 — 그 칸이 아직 없는 DB(#928 전)에서는 표시 없이 읽는다
  const read = (live: boolean) => {
    let q = admin.from('security_learn_models').select('model').eq('status', 'trained')
    if (live) q = q.is('retired_at', null)
    if (beforeDay) q = q.lt('day', beforeDay)
    return q.order('day', { ascending: false }).limit(1).maybeSingle()
  }
  let res = await read(true)
  if (res.error) res = await read(false)
  const { data, error } = res
  if (error) throw new Error(error.message)
  return parseModel((data as { model: unknown } | null)?.model)
}

/** 가장 최근에 배운 행동 범위와 그 날짜 — 칸이 아직 없거나(#927 전) 배운 적이 없으면 null */
export async function fetchLatestBehavior(admin: SupabaseClient, beforeDay?: string): Promise<{ model: BehaviorModel; day: string } | null> {
  const read = (live: boolean) => {
    let q = admin.from('security_learn_models').select('day,behavior').eq('behavior_status', 'trained')
    if (live) q = q.is('retired_at', null)
    if (beforeDay) q = q.lt('day', beforeDay)
    return q.order('day', { ascending: false }).limit(1).maybeSingle()
  }
  let res = await read(true)
  if (res.error) res = await read(false)
  const { data, error } = res
  if (error) throw new Error(error.message)
  const row = data as { day: string; behavior: unknown } | null
  const model = parseBehaviorModel(row?.behavior)
  return row && model ? { model, day: row.day } : null
}

/** 한 번에 읽는 방문 요약 줄 수 상한 — 닿으면 오래된 날짜가 빠진다(매일 작업이 결과에 표시한다) */
export const VISIT_ROWS_MAX = 40000

/** 최근 방문 요약(최신 순) — 행동 범위 학습·채점용. 학습에 쓰지 않는 요청 3건 미만 묶음은 읽지 않는다 */
export async function fetchVisitRows(admin: SupabaseClient, sinceIso: string, maxRows = VISIT_ROWS_MAX): Promise<BehaviorRow[]> {
  const out: BehaviorRow[] = []
  for (let from = 0; from < maxRows; from += PAGE) {
    const { data, error } = await admin
      .from('security_visit_summaries')
      .select('visitor_hash,bucket_start,requests,pages,data_reqs,api_reqs,not_found,searches,search_variety,seq_hits,ua_changes,gap_count,gap_sum_ms,gap_sq_sum,flagged')
      .gte('bucket_start', sinceIso)
      .gte('requests', 3)
      .order('bucket_start', { ascending: false })
      .order('visitor_hash', { ascending: true })
      .range(from, from + PAGE - 1)
    if (error) throw new Error(error.message)
    const rows = (data ?? []) as Array<Omit<BehaviorRow, 'visitor' | 'bucket'> & { visitor_hash: string; bucket_start: string }>
    for (const { visitor_hash, bucket_start, ...c } of rows) out.push({ ...c, visitor: visitor_hash, bucket: bucket_start })
    if (rows.length < PAGE) break
  }
  return out
}

/** 그날의 행동 판별 결과와 준비 상태를 남긴다 — 징후 학습 결과 줄(saveModel)이 먼저 있어야 한다 */
export async function saveBehavior(admin: SupabaseClient, day: string, result: BehaviorTrainResult, readiness: Record<string, unknown>): Promise<void> {
  const { error } = await admin.from('security_learn_models').update({ behavior: result.status === 'trained' ? result.model : null, behavior_status: result.status, readiness }).eq('day', day)
  if (error) throw new Error(error.message)
}

/** 가장 최근 매일 작업이 남긴 판단 — 차단 단계 승인 요청 조건이 '지금도' 맞는지 확인하는 데 쓴다. 없거나 못 읽으면 null */
export async function fetchLatestReadiness(admin: SupabaseClient): Promise<{ day: string; requestBlock: boolean } | null> {
  const { data, error } = await admin.from('security_learn_models').select('day,readiness').not('behavior_status', 'is', null).order('day', { ascending: false }).limit(1).maybeSingle()
  if (error) throw new Error(error.message)
  const row = data as { day: string; readiness: { decision?: { requestBlock?: unknown } } | null } | null
  return row ? { day: row.day, requestBlock: row.readiness?.decision?.requestBlock === true } : null
}

/** 대응 단계를 바꾼다(유일한 길). by 없이 부르면 관찰만 ↔ 속도 제한과 승인 요청 표시만 된다 — 차단 단계는 승인자가 있어야 한다 */
export async function setResponseMode(admin: SupabaseClient, args: { mode: ResponseMode; reason?: string; by?: string | null; requestBlock?: boolean }): Promise<ResponseMode> {
  const { data, error } = await admin.rpc('security_learning_set_mode', { p_mode: args.mode, p_reason: args.reason ?? null, p_by: args.by ?? null, p_request_block: args.requestBlock ?? false })
  if (error) throw new Error(error.message)
  return data === 'soft' || data === 'block' ? data : 'observe'
}

/** 그날의 학습 결과를 남긴다(같은 날 다시 돌리면 덮어쓴다) — 건너뛴 날은 모델을 비워 둔다 */
export async function saveModel(admin: SupabaseClient, day: string, result: TrainResult): Promise<void> {
  const { error } = await admin.from('security_learn_models').upsert(
    { day, status: result.status, reason: result.reason, stats: result.stats, model: result.status === 'trained' ? result.model : null, created_at: new Date().toISOString() },
    { onConflict: 'day' },
  )
  if (error) throw new Error(error.message)
}

export async function cleanupLearning(admin: SupabaseClient, visitDays: number, dailyDays: number, modelDays: number): Promise<number> {
  const { data, error } = await admin.rpc('security_learning_cleanup', { p_visit_days: visitDays, p_daily_days: dailyDays, p_model_days: modelDays })
  if (error) throw new Error(error.message)
  return typeof data === 'number' ? data : 0
}
