/**
 * 반납 방법을 저장하기 전에 보여줄 배송 반납 안내.
 * 정책(#870): 신청대기(결제·계약 전)면 배송비가 총액에 반영되고, 그 뒤에는 배송 반납으로 바꿀 수 없다.
 * 최종 판정과 금액은 change_reservation_return_method(DB)가 한다 — 여기는 안내 문구만 고른다.
 */
interface Input {
  status: string
  pickupMethod: string | null
  currentReturnMethod: string | null
  selectedMethod: string
  /** 배송비 대상 방식(rental_method_options.is_delivery_type, 퀵 제외) */
  deliveryMethods: string[]
}

export function returnDeliveryNotice(input: Input): string | null {
  const isDelivery = (method: string | null): boolean => !!method && input.deliveryMethods.includes(method)
  // 수령이 배송이 아니면 배송 반납 자체를 고를 수 없다(return_delivery_restricted)
  if (!isDelivery(input.pickupMethod)) return null
  if (!isDelivery(input.selectedMethod) || isDelivery(input.currentReturnMethod)) return null
  return input.status === 'hold'
    ? '배송 반납으로 바꾸면 배송비가 추가될 수 있어요.'
    : '계약·결제 뒤에는 배송 반납으로 바꿀 수 없어요. 상담채팅으로 문의해 주세요.'
}
