import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { isProductMatch } from '$lib/utils/qrProductId'

// 같은 주문의 형제 장비도 옛 방식 QR(/qr/product/{상품 id})로 인식돼야 한다 — 응답에 상품 id 가 있어야 한다
const SIBLING = { id: 2, product_id: '11111111-2222-3333-4444-555555555555', status: 'confirmed', products: { name: '렌즈', product_code: 'LS-1', category: 'lens', image_urls: null, parent_product_id: null } }

function table(name: string) {
  let selected = ''
  const q: Record<string, unknown> = {}
  const result = () => {
    if (name === 'order_items') return { data: selected === 'order_id' ? { order_id: 7 } : [{ reservation_id: 2 }], error: null }
    if (selected.includes('payment_confirmed_at')) {
      const { product_id, ...rest } = SIBLING
      return { data: [selected.includes('product_id,') ? { ...rest, product_id } : rest], error: null }
    }
    return { data: { products: null }, error: null }
  }
  Object.assign(q, {
    select: (s: string) => { selected = s.trim(); return q },
    eq: () => q, neq: () => q, in: () => q,
    maybeSingle: async () => result(),
    then: (ok: (v: unknown) => unknown) => Promise.resolve(result()).then(ok),
  })
  return q
}

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: table }) }))
vi.mock('$lib/server/requireMenuAccess', () => ({ requireMenuAccessApi: async () => null }))
vi.mock('$lib/server/getCmsRoleForAction', () => ({ getCmsRoleForAction: async () => 'manager' }))
vi.mock('$lib/server/products/resolveParentProductFields', () => ({ applyParentFieldsToRowProducts: async () => {} }))

describe('rental-siblings — 형제 장비의 상품 id', () => {
  it('응답의 productId 로 옛 방식 QR 이 일치한다', async () => {
    const { GET } = await import('../../routes/api/cms/reservations/[id]/rental-siblings/+server')
    const res = await GET({ params: { id: '1' }, locals: {} } as never)
    const { siblings } = await res.json() as { siblings: Array<{ productId: string; productCode: string }> }
    expect(isProductMatch(SIBLING.product_id, { product_id: siblings[0].productId, product_code: siblings[0].productCode })).toBe(true)
  })

  it('모바일 카드의 형제 매칭이 productId 를 넘긴다', () => {
    const page = readFileSync('src/routes/cms/mobile/rentals/+page.svelte', 'utf-8')
    expect(page).toContain("isProductMatch(scannedId, { product_id: sb.productId ?? '', product_code: sb.productCode })")
  })
})
