/**
 * 장바구니 예약신청 차단 — 요금 대체 표기·옵션 설정(Migration 874·875).
 * 서버 정본 private.assert_price_display_rules 와 같은 규칙(본상품 단위로 묶어 판정) — 함께 바꿀 것.
 */
import { isBookingBlockedByMode } from '$lib/utils/priceDisplayMode'

export interface PolicyOption {
  optionProductId: string | null
  qty: number
  unitPrice: number
  unitPrice12h: number | null
  isFree?: boolean
  limitToMainQty?: boolean
  singleSelect?: boolean
}

export interface PolicyLine {
  /** 본상품(부모) id */
  mainId: string
  priceDisplayMode: unknown
  qty: number
  options: PolicyOption[]
}

export function hasPaidOption(options: PolicyOption[]): boolean {
  // 24시간 요금 기준 — 12시간 요금만 있는 옵션은 일 단위 계산에서 0원이 되어 서버가 거절한다
  return options.some((o) => o.qty > 0 && !o.isFree && o.unitPrice > 0)
}

export function cartPolicyBlockMessage(lines: PolicyLine[]): string | null {
  const groups = new Map<string, PolicyLine[]>()
  for (const l of lines) groups.set(l.mainId, [...(groups.get(l.mainId) ?? []), l])

  for (const group of groups.values()) {
    const mode = group[0].priceDisplayMode
    if (isBookingBlockedByMode(mode)) return '지금은 예약신청을 받지 않는 상품이 있어요. 해당 상품의 체크를 해제해주세요.'

    const options = group.flatMap((l) => l.options)
    if (mode === 'options_only' && !hasPaidOption(options)) return '옵션상품을 1개 이상 담아야 신청할 수 있어요.'

    const singles = new Set(options.filter((o) => o.singleSelect && o.qty > 0).map((o) => o.optionProductId))
    if (singles.size > 1) return '하나만 선택할 수 있는 옵션이 두 가지 이상 담겨 있어요.'

    const mainQty = group.reduce((sum, l) => sum + l.qty, 0)
    const limited = new Map<string | null, number>()
    for (const o of options) {
      if (o.limitToMainQty) limited.set(o.optionProductId, (limited.get(o.optionProductId) ?? 0) + o.qty)
    }
    if ([...limited.values()].some((n) => n > mainQty)) return '옵션 수량은 상품 수량을 넘을 수 없어요.'
  }
  return null
}
