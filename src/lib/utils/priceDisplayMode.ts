/**
 * 요금 대체 표기(products.price_display_mode, Migration 874·875).
 * 서버 집행: private.assert_price_display_rules — 규칙을 바꾸면 함께 바꾼다.
 */
export const PRICE_DISPLAY_MODES = ['coming_soon', 'inquiry', 'options_only'] as const

export type PriceDisplayMode = (typeof PRICE_DISPLAY_MODES)[number]

export const PRICE_DISPLAY_MODE_OPTIONS: ReadonlyArray<{ value: PriceDisplayMode; label: string }> = [
  { value: 'coming_soon', label: '입고예정' },
  { value: 'inquiry', label: '가격문의' },
  { value: 'options_only', label: '옵션상품담기' },
]

export function parsePriceDisplayMode(value: unknown): PriceDisplayMode | null {
  return PRICE_DISPLAY_MODES.find((m) => m === value) ?? null
}

export function isBookingBlockedByMode(mode: unknown): boolean {
  return mode === 'coming_soon' || mode === 'inquiry'
}

/** 요금 자리에 보여줄 문구. 옵션상품담기는 본상품 요금 자리를 비운다 */
export function priceDisplayLabel(mode: unknown): string {
  if (mode === 'coming_soon') return '입고예정'
  if (mode === 'inquiry') return '가격문의'
  return ''
}

/** 배지 문구(상품상세 요금 자리) — 입고예정·가격문의 + 옵션상품담기('옵션상품담기'). 목록 카드는 priceDisplayLabel(옵션상품담기=빈 문구) 그대로 쓴다. */
export function priceDisplayBadgeLabel(mode: unknown): string {
  return mode === 'options_only' ? '옵션상품담기' : priceDisplayLabel(mode)
}

export function priceDisplayModeError(
  mode: PriceDisplayMode | null,
  input: { price12h: number | null; price24h: number | null; saleOnly: boolean },
): string | null {
  if (!mode) return null
  if (input.saleOnly) return '판매전용 상품에는 요금 대체 표기를 설정할 수 없습니다.'
  if (mode === 'options_only' && ((input.price12h ?? 0) > 0 || (input.price24h ?? 0) > 0)) {
    return '옵션상품담기는 12시간·24시간 요금을 비워야 설정할 수 있습니다.'
  }
  return null
}

/** 목록 카드용: 상품 id → 요금 대체 표기. 조회에 실패하면 빈 목록(서버 신청 단계에서 다시 막는다) */
export async function loadPriceModeMap(
  client: { from(table: string): unknown },
  ids: string[],
): Promise<Record<string, PriceDisplayMode>> {
  const uniq = [...new Set(ids.filter(Boolean))]
  const out: Record<string, PriceDisplayMode> = {}
  if (uniq.length === 0) return out
  const query = client.from('products') as {
    select(columns: string): { in(column: string, values: string[]): PromiseLike<{ data: unknown }> }
  }
  const { data } = await query.select('id, price_display_mode').in('id', uniq)
  for (const row of (data ?? []) as Array<{ id: string; price_display_mode: unknown }>) {
    const mode = parsePriceDisplayMode(row.price_display_mode)
    if (mode) out[row.id] = mode
  }
  return out
}
