import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// 모바일 '주문정보' 탭 상단 — 회원 계정·회원코드, 수령·반납 방식 배지, 배송형이면 주소
const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8')
const items = read('src/lib/components/cms/RentalOrderItems.svelte')
const panel = read('src/lib/components/cms/RentalDetailPanel.svelte')

describe('주문정보 탭 — 회원·수령/반납 정보', () => {
  it('패널이 계정·고객 id·방식 이름·주소 필요 여부를 넘긴다', () => {
    const mount = panel.slice(panel.indexOf('<RentalOrderItems'), panel.indexOf('/>', panel.indexOf('<RentalOrderItems')))
    expect(mount).toContain('account={row.customer_email}')
    expect(mount).toContain('userId={row.user_id}')
    expect(mount).toContain('pickup={methodInfo(row.pickup_method, row.pickup_point_name)}')
    expect(mount).toContain('dropoff={methodInfo(row.return_method, row.return_point_name)}')
    expect(panel).toContain('needsAddress: ADDRESS_METHODS.has(method)') // 대여정보 탭과 같은 배송형 기준
  })

  it('회원코드·주소·요청사항은 기존 API 로 받는다 — 방문 방식의 요청사항도 조회한다', () => {
    expect(items).toContain('/api/cms/customers/${uid}/summary')
    expect(items).toContain('/api/cms/reservations/${id}/request-notes')
    expect(items).not.toContain('if (!pickup?.needsAddress && !dropoff?.needsAddress) return')
  })

  it('주문서 인쇄는 상품 정보·주소/요청사항·QR 이 모두 준비된 뒤에만 눌린다', () => {
    expect(items).toContain("status === 'ready' && notesStatus === 'ready' && qrSettled")
    expect(items).toContain('disabled={!canPrint}')
    expect(items).toContain("notesStatus === 'error'") // 실패하면 다시 시도 안내
  })

  it('주문 내역 표·특약·상태 표시의 스타일 규칙이 남아 있다', () => {
    const style = items.slice(items.indexOf('<style>'))
    for (const rule of ['.order-items {', 'th {', 'td {', 'tbody {', '.col-price {', '.name {', '.note td {', '.specs {', '.state {', '.retry {']) {
      expect(style).toContain(rule)
    }
  })

  it('주문서 인쇄본의 배송 정보는 배송 방식인 쪽만 싣는다', () => {
    const sheet = readFileSync('src/lib/components/cms/RentalOrderSheet.svelte', 'utf-8')
    expect(sheet).toContain('{#if pickupDelivery || returnDelivery}')
    expect(sheet).toContain('{#if pickupDelivery}')
    expect(sheet).toContain('{#if returnDelivery}')
    expect(items).toContain('pickupDelivery={pickup?.needsAddress ?? false}')
    expect(items).toContain('returnDelivery={dropoff?.needsAddress ?? false}')
  })
})

