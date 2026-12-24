// guard/chipStore.ts — 필터 칩의 DB 접근(서버 전용 service_role 클라이언트를 주입받는다, Migration #935·#938). 쓰기는 모두 서버 전용 DB 함수를 거친다(호스트 의존 없음, 모듈 키트 코어).
import type { SupabaseClient } from '@supabase/supabase-js'
import { CHIP_LIMITS, type ChipAction, type ChipCondition, type ChipStatRow } from './chips'
import type { ProbeRow } from './probes'
import type { GuardCategory } from './types'

/**
 * 지금 살아 있는(시험·적용) 칩 줄 — 전체 스위치가 꺼져 있으면 빈 목록.
 * 스위치 칸이나 칩 표를 읽지 못하면(#935 전 DB 포함) 오류를 던진다 — 부르는 쪽은 직전 목록을 그대로 둔다.
 * 줄의 형식 검증은 판독기(chips.ts parseChip)가 한다.
 */
export async function fetchLiveChipRows(admin: SupabaseClient): Promise<unknown[]> {
  const sw = await admin.from('security_learning_settings').select('chips_enabled').eq('id', 1).maybeSingle()
  if (sw.error) throw new Error(sw.error.message)
  if ((sw.data as { chips_enabled: boolean } | null)?.chips_enabled !== true) return []
  const { data, error } = await admin.from('security_filter_chips').select('id,status,action,score,category,cond,source').in('status', ['shadow', 'active']).order('created_at', { ascending: false }).limit(CHIP_LIMITS.maxChips)
  if (error) throw new Error(error.message)
  return (data ?? []) as unknown[]
}

/** 칩 성적 증가분을 더한다(같은 칩·같은 날짜는 DB 가 합산) — 돌려주는 값은 반영된 줄 수 */
export async function mergeChipStats(admin: SupabaseClient, rows: ChipStatRow[]): Promise<number> {
  if (rows.length === 0) return 0
  const { data, error } = await admin.rpc('security_chip_stats_merge', { p_rows: rows })
  if (error) throw new Error(error.message)
  return typeof data === 'number' ? data : 0
}

/** 칩 등록 — 항상 '시험' 상태로 만들어진다. 돌려주는 값은 칩 id. 사람이 등록하면(source manual) by 가 있어야 한다 */
export async function createChip(admin: SupabaseClient, args: { cond: ChipCondition; action: ChipAction; score: number; category: GuardCategory; source: 'manual' | 'auto'; note?: string | null; by?: string | null }): Promise<string> {
  const { data, error } = await admin.rpc('security_chip_create', { p_cond: args.cond, p_action: args.action, p_score: args.score, p_category: args.category, p_source: args.source, p_note: args.note ?? null, p_by: args.by ?? null })
  if (error) throw new Error(error.message)
  if (typeof data !== 'string' || data === '') throw new Error('INVALID_RESULT')
  return data
}

/** 칩 상태 바꾸기(시험·적용·꺼짐) — 적용은 by 가 있어야 한다. 돌려주는 값은 바뀐 뒤의 상태 */
export async function setChipStatus(admin: SupabaseClient, id: string, status: 'shadow' | 'active' | 'off', by?: string | null): Promise<string> {
  const { data, error } = await admin.rpc('security_chip_set_status', { p_id: id, p_status: status, p_by: by ?? null })
  if (error) throw new Error(error.message)
  return String(data ?? '')
}

/** 오래된 칩 성적 정리 — 돌려주는 값은 지운 줄 수 */
export async function cleanupChips(admin: SupabaseClient, days: number): Promise<number> {
  const { data, error } = await admin.rpc('security_chip_cleanup', { p_days: days })
  if (error) throw new Error(error.message)
  return typeof data === 'number' ? data : 0
}

/** 없는 주소 기록 증가분을 더한다(자동 생성 재료, #938) — 돌려주는 값은 반영된 줄 수 */
export async function mergeProbes(admin: SupabaseClient, rows: ProbeRow[]): Promise<number> {
  if (rows.length === 0) return 0
  const { data, error } = await admin.rpc('security_probe_merge', { p_rows: rows })
  if (error) throw new Error(error.message)
  return typeof data === 'number' ? data : 0
}

/** 자동 적용 — 자동 생성된 속도 제한 칩만, DB 가 시험 성적 조건을 다시 확인한다. 조건이 안 맞으면 오류 */
export async function autoApplyChip(admin: SupabaseClient, id: string, evidence: Record<string, number>): Promise<void> {
  const { error } = await admin.rpc('security_chip_auto_apply', { p_id: id, p_evidence: evidence })
  if (error) throw new Error(error.message)
}

export type ChipOffReason = 'breaker' | 'guarded' | 'customers' | 'stale'

/** 칩 끄기(자동) — 안전 차단기는 모든 칩, 그 밖의 이유는 자동 생성 칩만 */
export async function autoOffChip(admin: SupabaseClient, id: string, reason: ChipOffReason): Promise<void> {
  const { error } = await admin.rpc('security_chip_auto_off', { p_id: id, p_reason: reason })
  if (error) throw new Error(error.message)
}

/** 칩 스위치 — 못 읽으면(#938 전 DB 포함) 오류 */
export async function fetchChipSwitches(admin: SupabaseClient): Promise<{ enabled: boolean; auto: boolean }> {
  const { data, error } = await admin.from('security_learning_settings').select('chips_enabled,chips_auto').eq('id', 1).maybeSingle()
  if (error) throw new Error(error.message)
  const r = data as { chips_enabled: boolean; chips_auto: boolean } | null
  return { enabled: r?.chips_enabled === true, auto: r?.chips_auto === true }
}

/** 자동 적용 스위치 바꾸기 — 바뀐 줄이 없으면(설정 줄이 없는 DB) 오류 */
export async function setChipAuto(admin: SupabaseClient, on: boolean): Promise<void> {
  const { data, error } = await admin.from('security_learning_settings').update({ chips_auto: on }).eq('id', 1).select('id')
  if (error) throw new Error(error.message)
  if (!Array.isArray(data) || data.length === 0) throw new Error('SETTINGS_ROW_MISSING')
}

export interface ChipRecord {
  id: string
  status: 'shadow' | 'active' | 'off'
  action: ChipAction
  score: number
  category: string
  cond: ChipCondition
  source: 'manual' | 'auto'
  note: string | null
  createdAt: string
  statusChangedAt: string
}

/** 살아 있는 칩 전부 + sinceIso 뒤에 꺼진 칩(같은 칩을 곧바로 다시 만들지 않게, 화면에 최근 꺼진 칩을 보이게) */
export async function fetchChipRecords(admin: SupabaseClient, offSinceIso: string): Promise<ChipRecord[]> {
  const cols = 'id,status,action,score,category,cond,source,note,created_at,status_changed_at'
  const [live, off] = await Promise.all([
    admin.from('security_filter_chips').select(cols).in('status', ['shadow', 'active']).order('created_at', { ascending: false }).limit(200),
    admin.from('security_filter_chips').select(cols).eq('status', 'off').gte('status_changed_at', offSinceIso).order('status_changed_at', { ascending: false }).limit(ROW_CAP),
  ])
  if (live.error) throw new Error(live.error.message)
  if (off.error) throw new Error(off.error.message)
  return ([...(live.data ?? []), ...(off.data ?? [])] as Array<{ id: string; status: ChipRecord['status']; action: ChipAction; score: number; category: string; cond: ChipCondition; source: ChipRecord['source']; note: string | null; created_at: string; status_changed_at: string }>)
    .map((r) => ({ id: r.id, status: r.status, action: r.action, score: r.score, category: r.category, cond: r.cond ?? {}, source: r.source, note: r.note, createdAt: r.created_at, statusChangedAt: r.status_changed_at }))
}

export interface ChipScore {
  hits: number
  guarded: number
  recentGuarded: number
  lastDay: string | null
  /** 걸린 방문자 — 칩마다 상한까지만. 전체 수는 visitorCount (목록이 더 짧으면 다 읽지 못한 것이다) */
  visitors: string[]
  visitorCount: number
}

/** 한 번에 받는 줄 수가 이 수에 닿으면 잘렸을 수 있다 — 잘린 자료로 정하지 않도록 오류로 돌린다 */
export const ROW_CAP = 1000

/**
 * 칩별 성적(sinceDay 부터) — recentGuarded 는 recentDay 부터의 보호 대상 횟수.
 * 합산은 DB 가 한다(칩마다 한 줄) — 줄 단위로 읽으면 한 번에 받는 줄 수 상한에 잘려 방문자가 빠진다.
 */
export async function fetchChipScores(admin: SupabaseClient, sinceDay: string, recentDay: string, visitorsPerChip = 300): Promise<Map<string, ChipScore>> {
  const { data, error } = await admin.rpc('security_chip_scores', { p_since: sinceDay, p_recent: recentDay, p_cap: visitorsPerChip })
  if (error) throw new Error(error.message)
  const rows = (Array.isArray(data) ? data : []) as Array<{ chip_id: string; hits: number; guarded: number; recent_guarded: number; last_day: string | null; visitor_count: number; visitors: string[] | null }>
  if (rows.length >= ROW_CAP) throw new Error('ROWS_CUT')
  return new Map(rows.map((r) => [r.chip_id, { hits: Number(r.hits), guarded: Number(r.guarded), recentGuarded: Number(r.recent_guarded), lastDay: r.last_day, visitors: Array.isArray(r.visitors) ? r.visitors : [], visitorCount: Number(r.visitor_count) }]))
}
