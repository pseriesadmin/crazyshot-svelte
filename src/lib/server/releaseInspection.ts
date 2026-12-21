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

export interface ReleaseMediaEntry { path: string }

export type ReleaseMediaValidation = { ok: true; media: ReleaseMediaEntry[] } | { ok: false; error: string }

export function validateReleaseMedia(reservationId: number, body: unknown): ReleaseMediaValidation {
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
    if (seen.has(path)) continue
    seen.add(path)
    media.push({ path })
  }
  return { ok: true, media }
}

export type ReleaseConfirmKind = 'release' | 'return'
export function parseConfirmBody(body: unknown): { kind: ReleaseConfirmKind; checked: boolean } | null {
  const b = (body ?? {}) as Record<string, unknown>
  if ((b.kind !== 'release' && b.kind !== 'return') || typeof b.checked !== 'boolean') return null
  return { kind: b.kind, checked: b.checked }
}
