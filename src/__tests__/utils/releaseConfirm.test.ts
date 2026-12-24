/**
 * 출고 확인창 문구 — 확인창 없이 한 번 눌러 출고되던 문제(2026-12-22, CSRSV26120086)의 재발 방지
 */
import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { releaseConfirmMessage } from '$lib/utils/rentalTransition'

// 2026-12-22 13:46 KST
const NOW = new Date('2026-12-22T04:46:00Z')

describe('releaseConfirmMessage', () => {
  it('출고(계약완료 단계)가 아니면 확인창 없음', () => {
    for (const status of ['shipped', 'in_use', 'return_requested', 'returned', 'hold']) {
      expect(releaseConfirmMessage({ status, pickupMethod: 'visit', startDate: '2026-12-24' }, NOW)).toBeNull()
    }
  })

  it('대여일 전이면 시작일과 남은 일수를 경고한다', () => {
    const msg = releaseConfirmMessage(
      { status: 'confirmed', pickupMethod: 'visit', startDate: '2026-12-24', reservationCode: 'CSRSV26120086' }, NOW)
    expect(msg).toContain('방문 출고 처리')
    expect(msg).toContain('CSRSV26120086')
    expect(msg).toContain('대여 시작일(2026-12-24) 2일 전')
  })

  it('대여 당일·지난 날짜는 경고 없이 확인만 받는다', () => {
    for (const startDate of ['2026-12-22', '2026-12-21']) {
      const msg = releaseConfirmMessage({ status: 'confirmed', pickupMethod: 'visit', startDate }, NOW)
      expect(msg).toContain('진행할까요?')
      expect(msg).not.toContain('일 전')
    }
  })

  it('날짜는 한국 시각 기준으로 비교한다', () => {
    // 2026-12-23 00:30 KST (UTC로는 아직 12-22)
    const msg = releaseConfirmMessage(
      { status: 'confirmed', pickupMethod: 'visit', startDate: '2026-12-23' }, new Date('2026-12-22T15:30:00Z'))
    expect(msg).not.toContain('일 전')
  })

  it('배송 출고는 해당 버튼 이름을 쓰고, 상품이 여러 개면 함께 처리됨을 알린다', () => {
    const msg = releaseConfirmMessage(
      { status: 'confirmed', pickupMethod: 'delivery', startDate: '2026-12-24', itemCount: 3 }, NOW)
    expect(msg).toContain('배송 출고 등록')
    expect(msg).toContain('3개 상품')
  })

  it('대여 시작일이 없으면 날짜 경고를 만들지 않는다', () => {
    const msg = releaseConfirmMessage({ status: 'confirmed', pickupMethod: 'visit', startDate: null }, NOW)
    expect(msg).not.toContain('일 전')
  })
})

// 출고를 실행하는 화면 모두가 서버 요청 전에 확인창을 거치는지 — 새 경로를 만들 때 빠지지 않도록
describe('출고 확인창 배선', () => {
  const read = (p: string) => readFileSync(p, 'utf8')

  it('QR 자동 출고(대여 상세·모바일 목록)는 요청 전에 확인하고, 취소하면 중단한다', () => {
    for (const file of ['src/lib/components/cms/RentalDetailPanel.svelte', 'src/routes/cms/mobile/rentals/+page.svelte']) {
      const src = read(file)
      const confirmAt = src.indexOf('if (releaseMessage && !window.confirm(releaseMessage)) return')
      expect(confirmAt, file).toBeGreaterThan(-1)
      expect(confirmAt, file).toBeLessThan(src.indexOf("fetch('/api/cms/rental-qr-transition'"))
    }
  })

  it('출고 버튼(대여 상세·모바일 QR 화면)은 취소하면 제출을 막는다', () => {
    // 대여 상세는 출고검수 확인창에서 이미 승인한 제출만 같은 질문을 건너뛴다(2026-12-24)
    const panel = read('src/lib/components/cms/RentalDetailPanel.svelte')
    expect(panel).toContain('if (releaseMessage && !approved && !window.confirm(releaseMessage)) { cancel(); return }')
    expect(panel).toContain('const approved = relApproved')
    const qr = 'src/routes/cms/mobile/qr/[product_id]/+page.svelte'
    expect(read(qr), qr).toContain('if (releaseMessage && !window.confirm(releaseMessage)) { cancel(); return }')
  })
})
