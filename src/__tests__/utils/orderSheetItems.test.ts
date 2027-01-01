import { describe, it, expect } from 'vitest'
import { buildOrderSheetItems } from '$lib/utils/orderSheetItems'
import { buildLineItems, type ReservationForLineItems, type ReservationOption } from '$lib/utils/contractLineItems'

// 주문서 인쇄본의 묶음·순서는 계약서·주문정보 탭(buildLineItems)과 같아야 한다 — 다른 점은 상품코드를 싣는 것뿐
const opt = (name: string, code: string | null, extra: Partial<ReservationOption> = {}): ReservationOption =>
  ({ option_name: name, qty: 1, unit_price: 1000, product_code: code, ...extra })

function res(name: string, code: string | null, category: string, extra: Partial<ReservationForLineItems> = {}): ReservationForLineItems {
  return { mainProduct: { name, product_code: code, category, unit_price: 10000 }, options: [], ...extra }
}

const summary = (rs: ReservationForLineItems[]) =>
  buildOrderSheetItems(rs).flatMap((g) => g.rows.map((r) => `${r.kind || g.no} ${r.name} x${r.qty} ${r.codes.join(',')}`))

describe('주문서 품목 묶음', () => {
  it('OS-1 순서는 계약서와 같이 분류 순이고 예약 순서를 따르지 않는다', () => {
    const rs = [res('조명', 'L1', 'LGT'), res('카메라', 'C1', 'CAM')]
    expect(summary(rs)).toEqual(['1 카메라 x1 C1', '2 조명 x1 L1'])
  })

  it('OS-2 옵션을 담은 순서만 다른 같은 상품은 한 묶음이고 코드를 각각 모은다', () => {
    const rs = [
      res('카메라', 'C1', 'CAM', { options: [opt('삼각대', 'T1'), opt('배터리', 'B1')] }),
      res('렌즈', 'Z1', 'OPT'),
      res('카메라', 'C2', 'CAM', { options: [opt('배터리', 'B2'), opt('삼각대', 'T2')] }),
    ]
    expect(summary(rs)).toEqual([
      '1 카메라 x2 C1,C2',
      '옵션 삼각대 x2 T1,T2',
      '옵션 배터리 x2 B1,B2',
      '2 렌즈 x1 Z1',
    ])
  })

  it('OS-3 결합 순서만 다른 세트는 합치고, 이름이 같아도 다른 결합상품이면 나눈다', () => {
    const b = (id: string, name: string, code: string) => ({ bundle_product_id: id, bundle_name: name, product_code: code })
    const same = [
      res('세트', 'S1', 'CAM', { bundles: [b('x', 'X', 'X1'), b('y', 'Y', 'Y1')] }),
      res('세트', 'S2', 'CAM', { bundles: [b('y', 'Y', 'Y2'), b('x', 'X', 'X2')] }),
    ]
    expect(summary(same)).toEqual(['1 세트 x2 S1,S2', '결합 X x2 X1,X2', '결합 Y x2 Y1,Y2'])
    const differ = [
      res('세트', 'S1', 'CAM', { bundles: [b('x', 'X', 'X1')] }),
      res('세트', 'S2', 'CAM', { bundles: [b('x2', 'X', 'X9')] }),
    ]
    expect(buildOrderSheetItems(differ)).toHaveLength(2)
  })

  it('OS-4 패키지 옵션 구성품의 코드를 싣고, 같은 코드는 한 번만 적는다', () => {
    const pkg = (code: string) =>
      opt('패키지', null, { bundles: [{ bundle_product_id: 'p', bundle_name: '구성렌즈', product_code: code }] })
    const rs = [res('카메라', 'C1', 'CAM', { options: [pkg('P1')] }), res('카메라', 'C2', 'CAM', { options: [pkg('P1')] })]
    expect(summary(rs)).toEqual(['1 카메라 x2 C1,C2', '옵션 패키지 x2 ', '구성 구성렌즈 x2 P1'])
  })

  it('OS-5 상품코드를 실어도 계약서 품목에는 코드가 나오지 않는다', () => {
    const rs = [res('카메라', 'C1', 'CAM', { options: [opt('삼각대', 'T1')] })]
    expect(buildLineItems(rs).map((i) => i.상품코드)).toEqual(['', ''])
  })
})
