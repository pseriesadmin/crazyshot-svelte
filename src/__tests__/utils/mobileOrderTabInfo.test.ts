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

  it('회원코드·주소는 기존 API 로 받고, 배송형이 아니면 주소를 조회하지 않는다', () => {
    expect(items).toContain('/api/cms/customers/${uid}/summary')
    expect(items).toContain('/api/cms/reservations/${id}/request-notes')
    expect(items).toContain('if (!pickup?.needsAddress && !dropoff?.needsAddress) return')
  })
})
