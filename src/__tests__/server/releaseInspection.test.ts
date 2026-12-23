import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { validateReleaseMedia, parseConfirmBody, RELEASE_INSPECTION_STATUSES } from '$lib/server/releaseInspection'

const UUID = '123e4567-e89b-12d3-a456-426614174000'
const UUID2 = '123e4567-e89b-12d3-a456-426614174001'

describe('출고검수 서버 규칙', () => {
  it('release 폴더의 자기 예약 사진만 받는다', () => {
    const ok = validateReleaseMedia(7, { media: [{ path: `7/release/${UUID}.jpg` }] })
    expect(ok.ok).toBe(true)
    expect(validateReleaseMedia(7, { media: [{ path: `8/release/${UUID}.jpg` }] }).ok).toBe(false)
    expect(validateReleaseMedia(7, { media: [{ path: `7/admin/${UUID}.jpg` }] }).ok).toBe(false)
    expect(validateReleaseMedia(7, { media: 'x' }).ok).toBe(false)
  })
  it('같은 경로는 한 번만, 사진 수는 사실상 무제한(안전 상한만)', () => {
    const r = validateReleaseMedia(7, { media: [{ path: `7/release/${UUID}.jpg` }, { path: `7/release/${UUID}.jpg` }, { path: `7/release/${UUID2}.png` }] })
    expect(r.ok && r.media.length).toBe(2)
    const many = Array.from({ length: 50 }, (_, i) => ({ path: `7/release/123e4567-e89b-12d3-a456-4266141740${String(i).padStart(2, '0')}.jpg` }))
    expect(validateReleaseMedia(7, { media: many }).ok).toBe(true)
  })
  it('사진마다 묶음 번호와 상품(예약)을 받고, 같은 주문의 상품만 인정한다', () => {
    const at = (extra: object) => validateReleaseMedia(7, { media: [{ path: `7/release/${UUID}.jpg`, ...extra }] }, [7, 8])
    expect(at({ block: 1, reservation_id: 8 })).toEqual({ ok: true, media: [{ path: `7/release/${UUID}.jpg`, block: 1, reservation_id: 8 }] })
    expect(at({})).toEqual({ ok: true, media: [{ path: `7/release/${UUID}.jpg`, block: 0, reservation_id: 7 }] })
    expect(at({ reservation_id: 9 }).ok).toBe(false)
    for (const block of [-1, 1.5, '1', 100000]) expect(at({ block }).ok).toBe(false)
  })
  it('등록확인 요청 형식', () => {
    expect(parseConfirmBody({ kind: 'release', checked: true })).toEqual({ kind: 'release', checked: true })
    expect(parseConfirmBody({ kind: 'x', checked: true })).toBeNull()
    expect(parseConfirmBody({ kind: 'return' })).toBeNull()
  })
  it('취소·만료 예약은 등록 불가', () => {
    expect(RELEASE_INSPECTION_STATUSES.has('cancelled')).toBe(false)
    expect(RELEASE_INSPECTION_STATUSES.has('confirmed')).toBe(true)
  })
  it('연결: 공용 이미지 묶음 컴포넌트를 채팅·검수 탭·출고검수 카드가 함께 쓴다', () => {
    for (const f of ['src/lib/components/chat/MessageBubble.svelte', 'src/lib/components/chat/ActionCard.svelte', 'src/lib/components/cms/RentalDetailPanel.svelte']) {
      expect(readFileSync(f, 'utf8')).toContain('ImageGroupCard')
    }
    expect(readFileSync('src/lib/server/menuAccessMap.ts', 'utf8')).toContain('release-inspection/confirm')
  })
})
