// guard/controls.ts — 관리자 조치의 DB 접근: 접속지별 조치(속도만 제한 · 정상으로 표시) · 비상 방어 · 이전 학습으로 되돌리기 (Migration #928)
// 서버 전용 service_role 클라이언트를 주입받는다. 쓰기는 모두 서버 전용 DB 함수를 거친다(호스트 의존 없음, 모듈 키트 코어).
import type { SupabaseClient } from '@supabase/supabase-js'

/** throttle = 차단하지 않고 속도만 제한 · normal = 정상으로 표시(학습 대응에서 빼고, 매일 학습에 '정상'으로 반영) */
export type IpControlKind = 'throttle' | 'normal'

export interface IpControl {
  ip: string
  kind: IpControlKind
  reason: string | null
  createdAt: string
  expiresAt: string
}

interface ControlRow { ip_address: string; kind: string; reason: string | null; created_at: string; expires_at: string }

/** 지금 유효한(해제 안 됨 + 기간 남음) 조치 목록 */
export async function fetchActiveControls(admin: SupabaseClient, nowMs: number = Date.now()): Promise<IpControl[]> {
  const { data, error } = await admin.from('security_ip_controls').select('ip_address,kind,reason,created_at,expires_at').is('released_at', null).order('created_at', { ascending: false }).limit(1000)
  if (error) throw new Error(error.message)
  const out: IpControl[] = []
  for (const r of (data ?? []) as ControlRow[]) {
    if ((r.kind !== 'throttle' && r.kind !== 'normal') || !(Date.parse(r.expires_at) > nowMs)) continue
    out.push({ ip: r.ip_address, kind: r.kind, reason: r.reason, createdAt: r.created_at, expiresAt: r.expires_at })
  }
  return out
}

/** 비상 방어가 꺼지는 시각(ms) — 꺼져 있거나 이미 지났으면 0. 칸이 아직 없으면(#928 전) 오류 */
export async function fetchEmergencyUntil(admin: SupabaseClient, nowMs: number = Date.now()): Promise<number> {
  const { data, error } = await admin.from('security_learning_settings').select('emergency_until').eq('id', 1).maybeSingle()
  if (error) throw new Error(error.message)
  const until = Date.parse(String((data as { emergency_until: string | null } | null)?.emergency_until ?? ''))
  return Number.isFinite(until) && until > nowMs ? until : 0
}

/** 접속지에 조치를 건다(같은 접속지의 이전 조치는 해제 처리) — 돌려주는 값은 끝나는 시각(ms) */
export async function setIpControl(admin: SupabaseClient, args: { ip: string; kind: IpControlKind; minutes: number; reason?: string | null; by: string }): Promise<number> {
  const { data, error } = await admin.rpc('security_ip_control_set', { p_ip: args.ip, p_kind: args.kind, p_minutes: args.minutes, p_reason: args.reason ?? null, p_by: args.by })
  if (error) throw new Error(error.message)
  const until = Date.parse(String(data ?? ''))
  if (!Number.isFinite(until)) throw new Error('INVALID_RESULT')
  return until
}

/** 접속지의 조치를 해제한다 — 돌려주는 값은 해제한 건수 */
export async function releaseIpControl(admin: SupabaseClient, ip: string, by: string): Promise<number> {
  const { data, error } = await admin.rpc('security_ip_control_release', { p_ip: ip, p_by: by })
  if (error) throw new Error(error.message)
  return typeof data === 'number' ? data : 0
}

/** 비상 방어를 켠다(minutes 0 이면 끈다) — 돌려주는 값은 꺼지는 시각(ms), 껐으면 0 */
export async function setEmergency(admin: SupabaseClient, minutes: number, by: string): Promise<number> {
  const { data, error } = await admin.rpc('security_emergency_set', { p_minutes: minutes, p_by: by })
  if (error) throw new Error(error.message)
  const until = Date.parse(String(data ?? ''))
  return Number.isFinite(until) ? until : 0
}

/** 가장 최근 학습 결과를 내려놓고 그 앞의 결과로 되돌린다 — 되돌릴 것이 없으면 이유를 돌려준다 */
export async function rollbackLearning(admin: SupabaseClient, by: string): Promise<{ day: string } | { error: 'NO_MODEL' | 'NO_PREVIOUS' }> {
  const { data, error } = await admin.rpc('security_learning_rollback', { p_by: by })
  if (error) {
    if (error.message.includes('NO_PREVIOUS')) return { error: 'NO_PREVIOUS' }
    if (error.message.includes('NO_MODEL')) return { error: 'NO_MODEL' }
    throw new Error(error.message)
  }
  return { day: String(data ?? '') }
}

/** since 이후 관리자가 '정상으로 표시'한 접속지와 그 시각 — 해제한 표시는 뺀다(기간이 끝난 표시는 사람의 판단으로 남긴다) */
export async function fetchNormalMarks(admin: SupabaseClient, sinceIso: string): Promise<Array<{ ip: string; at: string }>> {
  const { data, error } = await admin.from('security_ip_controls').select('ip_address,kind,reason,created_at,expires_at').eq('kind', 'normal').is('released_at', null).gte('created_at', sinceIso).order('created_at', { ascending: false }).limit(1000)
  if (error) throw new Error(error.message)
  return ((data ?? []) as ControlRow[]).map((r) => ({ ip: r.ip_address, at: r.created_at }))
}
