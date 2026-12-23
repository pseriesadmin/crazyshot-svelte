// 출고검수(대여 수령 전 상품 사진 등록) 서버 규칙 — 순수 검증 함수 (Migration #923, 2026-12-18)
// 사진은 비공개 버킷 return-evidence 의 {예약}/release/ 폴더만 인정한다(다른 예약·폴더 경로를 섞어 넣지 못하게).
import { isOwnedEvidencePath } from '$lib/server/returnSubmission'

export const RELEASE_FOLDER = 'release'
/** 사진 등록·확인이 가능한 예약 상태 — 취소·만료·완료 등 끝난 예약은 제외 */
export const RELEASE_INSPECTION_STATUSES: ReadonlySet<string> = new Set([
  'pending', 'hold', 'confirmed', 'shipped', 'in_use', 'return_requested', 'returned',
])
/** 화면은 '무제한'으로 안내하지만 비정상 요청을 막는 내부 안전 상한 */
export const RELEASE_MEDIA_SAFETY_MAX = 300

/** 묶음(block) = 화면의 출고검수 한 칸(사진 + 체크리스트). 상품별로 여러 칸을 등록한다(2026-12-23, Stephen 지시) */
export interface ReleaseMediaEntry { path: string; block: number; reservation_id: number }
export interface ReleaseBlockCheck { block: number; items: string[] }

const isBlock = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < RELEASE_MEDIA_SAFETY_MAX

/** 저장된 사진 목록을 묶음 순서로. 묶음이 생기기 전 기록은 첫 묶음·그 예약의 상품으로 읽는다 */
export function readReleaseMedia(reservationId: number, raw: unknown): ReleaseMediaEntry[] {
  return (Array.isArray(raw) ? (raw as Partial<ReleaseMediaEntry>[]) : [])
    .filter((m): m is Partial<ReleaseMediaEntry> & { path: string } => typeof m?.path === 'string')
    .map((m) => ({ path: m.path, block: m.block ?? 0, reservation_id: m.reservation_id ?? reservationId }))
    .sort((a, b) => a.block - b.block)
}

/** 저장·등록확인 직전에 다른 화면이 먼저 바꿨을 때의 안내 — 화면은 stale 표시를 보고 최신 내용을 다시 불러온다 */
export const RELEASE_STALE = { error: '다른 화면에서 출고검수가 먼저 바뀌었어요. 최신 내용을 확인한 뒤 다시 시도해 주세요.', stale: true }

/** 화면에서 보고 있던 사진·묶음·상품이 저장된 내용과 같은가(순서 무관). 값을 보내지 않는 옛 화면은 비교하지 않는다 */
export function isReleaseMediaCurrent(reservationId: number, stored: unknown, seen: unknown): boolean {
  if (!Array.isArray(seen)) return true
  const key = (raw: unknown): string => JSON.stringify(readReleaseMedia(reservationId, raw).map((m) => `${m.path}|${m.block}|${m.reservation_id}`).sort())
  return key(stored) === key(seen)
}

export type ReleaseMediaValidation = { ok: true; media: ReleaseMediaEntry[] } | { ok: false; error: string }

/** @param orderIds 같은 주문의 예약 id — 사진의 상품은 이 안에서만 고를 수 있다 */
export function validateReleaseMedia(reservationId: number, body: unknown, orderIds: number[] = [reservationId]): ReleaseMediaValidation {
  const raw = (body as { media?: unknown } | null)?.media
  if (!Array.isArray(raw)) return { ok: false, error: '잘못된 요청입니다.' }
  if (raw.length > RELEASE_MEDIA_SAFETY_MAX) return { ok: false, error: '한 번에 등록할 수 있는 사진 수를 넘었어요.' }
  const seen = new Set<string>()
  const media: ReleaseMediaEntry[] = []
  for (const m of raw) {
    const path = typeof (m as { path?: unknown })?.path === 'string' ? (m as { path: string }).path : ''
    if (!isOwnedEvidencePath(path, reservationId) || !path.startsWith(`${reservationId}/${RELEASE_FOLDER}/`)) {
      return { ok: false, error: '업로드한 파일 정보가 올바르지 않아요. 다시 올려 주세요.' }
    }
    const { block = 0, reservation_id = reservationId } = m as { block?: unknown; reservation_id?: unknown }
    if (!isBlock(block) || typeof reservation_id !== 'number' || !orderIds.includes(reservation_id)) return { ok: false, error: '상품 정보가 올바르지 않아요. 화면을 새로고침한 뒤 다시 시도해 주세요.' }
    if (seen.has(path)) continue
    seen.add(path)
    media.push({ path, block, reservation_id })
  }
  return { ok: true, media }
}

/**
 * 출고검수 체크리스트(#934) — 묶음마다 체크한 항목의 키를 중복 없이. 반납검수와 같이 선택 사항이라 비어 있어도 된다.
 * items 를 주면 대여관리에 등록된 항목만 남긴다(저장할 때). 묶음이 생기기 전에 저장된 키 목록은 첫 묶음으로 읽는다.
 */
export function parseReleaseChecklist(raw: unknown, items?: { key: string }[]): ReleaseBlockCheck[] {
  if (!Array.isArray(raw)) return []
  const valid = items && new Set(items.map((i) => i.key))
  const rows: unknown[] = typeof raw[0] === 'string' ? [{ block: 0, items: raw }] : raw
  return rows.flatMap((r) => {
    const { block, items: keys } = (r ?? {}) as { block?: unknown; items?: unknown }
    if (!isBlock(block) || !Array.isArray(keys)) return []
    const checked = [...new Set(keys.filter((k): k is string => typeof k === 'string' && (!valid || valid.has(k))))]
    return checked.length > 0 ? [{ block, items: checked }] : []
  })
}

export type ReleaseConfirmKind = 'release' | 'return'
export function parseConfirmBody(body: unknown): { kind: ReleaseConfirmKind; checked: boolean } | null {
  const b = (body ?? {}) as Record<string, unknown>
  if ((b.kind !== 'release' && b.kind !== 'return') || typeof b.checked !== 'boolean') return null
  return { kind: b.kind, checked: b.checked }
}
