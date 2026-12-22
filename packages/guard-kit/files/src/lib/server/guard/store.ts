// guard/store.ts — 보안 관제 DB 접근(서버 전용 service_role 클라이언트를 주입받는다). 모든 조회·기록은 실패해도 요청을 막지 않는다(fail-open).
import type { SupabaseClient } from '@supabase/supabase-js'
import { pathForRecord, storableText } from './signatures'
import { DEFAULT_GUARD_SETTINGS, type GuardEvent, type GuardSettings } from './types'

export interface BlockedEntry {
  ip: string
  reason: string | null
  source: 'auto' | 'manual'
  score: number
  blockedAt: string
  /** null = 해제할 때까지 */
  expiresAt: string | null
}

interface SettingsRow {
  enabled: boolean
  auto_block: boolean
  block_threshold: number
  window_minutes: number
  block_minutes: number
  allow_ips: string[] | null
}

export function rowToSettings(r: SettingsRow | null | undefined): GuardSettings {
  if (!r) return { ...DEFAULT_GUARD_SETTINGS }
  return {
    enabled: r.enabled,
    autoBlock: r.auto_block,
    blockThreshold: r.block_threshold,
    windowMinutes: r.window_minutes,
    blockMinutes: r.block_minutes,
    allowIps: r.allow_ips ?? [],
  }
}

export async function fetchSettings(admin: SupabaseClient): Promise<GuardSettings> {
  const { data, error } = await admin
    .from('security_guard_settings')
    .select('enabled,auto_block,block_threshold,window_minutes,block_minutes,allow_ips')
    .eq('id', 1)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return rowToSettings(data as SettingsRow | null)
}

/** 지금 유효한(해제 안 됨 + 만료 안 됨) 차단 목록 */
export async function fetchActiveBlocks(admin: SupabaseClient): Promise<BlockedEntry[]> {
  const { data, error } = await admin
    .from('security_blocked_ips')
    .select('ip_address,reason,source,score,blocked_at,expires_at')
    .is('released_at', null)
    .order('blocked_at', { ascending: false })
    .limit(500)
  if (error) throw new Error(error.message)
  const now = Date.now()
  return ((data ?? []) as Array<{ ip_address: string; reason: string | null; source: 'auto' | 'manual'; score: number; blocked_at: string; expires_at: string | null }>)
    .filter((r) => r.expires_at === null || new Date(r.expires_at).getTime() > now)
    .map((r) => ({ ip: r.ip_address, reason: r.reason, source: r.source, score: r.score, blockedAt: r.blocked_at, expiresAt: r.expires_at }))
}

const clip = (v: string | undefined, n: number): string | null => (v ? storableText(v.slice(0, n)) : null)
/** 기록할 부가 정보 — 안에 든 글자까지 저장 가능한 것만 남긴다 */
const cleanDetail = (v: Record<string, unknown> | undefined): Record<string, unknown> =>
  v ? (JSON.parse(JSON.stringify(v, (_, x: unknown) => (typeof x === 'string' ? storableText(x) : x))) as Record<string, unknown>) : {}

export async function insertEvents(admin: SupabaseClient, events: GuardEvent[]): Promise<void> {
  if (events.length === 0) return
  const rows = events.map((e) => ({
    ip_address: e.ip.slice(0, 64),
    category: e.category,
    signature: e.signature.slice(0, 80),
    severity: e.severity,
    score: Math.max(0, Math.min(1000, Math.round(e.score))),
    method: clip(e.method, 10),
    path: clip(e.path && pathForRecord(e.path), 500),
    user_agent: clip(e.userAgent, 300),
    user_id: e.userId ?? null,
    detail: cleanDetail(e.detail),
    action: e.action ?? 'observed',
  }))
  const { error } = await admin.from('security_events').insert(rows)
  if (error) throw new Error(error.message)
}

export async function recentScore(admin: SupabaseClient, ip: string, minutes: number): Promise<number> {
  const { data, error } = await admin.rpc('security_recent_score', { p_ip: ip, p_minutes: minutes })
  if (error) throw new Error(error.message)
  return typeof data === 'number' ? data : 0
}

export async function blockIp(
  admin: SupabaseClient,
  args: { ip: string; reason: string; source: 'auto' | 'manual'; score: number; minutes: number | null; by?: string | null },
): Promise<void> {
  const { error } = await admin.rpc('security_block_ip', {
    p_ip: args.ip,
    p_reason: args.reason,
    p_source: args.source,
    p_score: args.score,
    p_minutes: args.minutes ?? 0,
    p_by: args.by ?? null,
  })
  if (error) throw new Error(error.message)
}

export async function unblockIp(admin: SupabaseClient, ip: string, by?: string | null): Promise<number> {
  const { data, error } = await admin.rpc('security_unblock_ip', { p_ip: ip, p_by: by ?? null })
  if (error) throw new Error(error.message)
  return typeof data === 'number' ? data : 0
}
