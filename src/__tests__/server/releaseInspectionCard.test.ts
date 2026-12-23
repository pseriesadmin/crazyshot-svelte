/**
 * 출고검수 고객 카드 — 상품이 여러 개여도 카드는 한 장이고, 사진 이름으로 어느 상품인지 알 수 있다 (2026-12-23)
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

vi.mock('$lib/server/products/resolveParentProductFields', () => ({ applyParentFieldsToRowProducts: async () => undefined }))
import { postReleaseInspectionCard } from '$lib/server/releaseInspectionCard'

const inserted: Record<string, unknown>[] = []
let names: Record<number, string>
let readError: { message: string } | null = null
const admin = {
  rpc: async () => ({ data: 's1', error: null }),
  storage: { from: () => ({ download: async () => ({ data: new Blob(['x']), error: null }), upload: async () => ({ error: null }) }) },
  from: (table: string) => {
    let ids: number[] = []
    const c = {
      select: () => c, update: () => c, eq: () => c,
      in: (_k: string, v: number[]) => { ids = v; return c },
      insert: (v: Record<string, unknown>) => { inserted.push(v); return c },
      single: async () => ({ data: { id: 'm1' }, error: null }),
      then: (ok: (v: unknown) => void) => ok({ data: table === 'rental_reservations' ? ids.filter((id) => names[id]).map((id) => ({ id, reservation_code: 'CS1', start_date: '2026-12-24', end_date: '2026-12-25', products: { name: names[id] } })) : null, error: table === 'rental_reservations' ? readError : null }),
    }
    return c
  },
} as unknown as SupabaseClient
const payload = () => inserted[0].action_payload as { product_name: string; release_images: { name: string }[] }

beforeEach(() => { inserted.length = 0; readError = null; names = { 7: '카메라', 8: '렌즈' } })

describe('출고검수 고객 카드', () => {
  it('상품이 하나면 기존 이름 그대로', async () => {
    expect(await postReleaseInspectionCard(admin, 'u', 7, [{ path: 'a.jpg', block: 0, reservation_id: 7 }, { path: 'b.jpg', block: 1, reservation_id: 7 }])).toEqual({ ok: true, messageId: 'm1' })
    expect(payload().product_name).toBe('카메라')
    expect(payload().release_images.map((i) => i.name)).toEqual(['출고검수_1.jpg', '출고검수_2.jpg'])
  })
  it('상품이 여럿이면 카드 한 장에 대표 상품명 외 N개, 사진 이름은 상품명', async () => {
    await postReleaseInspectionCard(admin, 'u', 7, [{ path: 'a.jpg', block: 0, reservation_id: 7 }, { path: 'b.jpg', block: 1, reservation_id: 8 }, { path: 'c.jpg', block: 1, reservation_id: 8 }])
    expect(inserted).toHaveLength(1)
    expect(payload().product_name).toBe('카메라 외 1개 상품')
    expect(payload().release_images.map((i) => i.name)).toEqual(['카메라_1.jpg', '렌즈_1.jpg', '렌즈_2.jpg'])
  })
  it('상품 정보를 읽지 못하면 상품 구분 없는 카드를 보내지 않는다', async () => {
    const media = [{ path: 'a.jpg', block: 0, reservation_id: 7 }, { path: 'b.jpg', block: 1, reservation_id: 8 }]
    readError = { message: 'x' }
    expect((await postReleaseInspectionCard(admin, 'u', 7, media)).ok).toBe(false)
    readError = null; names = { 7: '카메라' }
    expect((await postReleaseInspectionCard(admin, 'u', 7, media)).ok).toBe(false)
    expect(inserted).toHaveLength(0)
  })
  it('같은 상품 여러 대는 상품 하나로 센다', async () => {
    names = { 7: '카메라', 8: '카메라' }
    await postReleaseInspectionCard(admin, 'u', 7, [{ path: 'a.jpg', block: 0, reservation_id: 7 }, { path: 'b.jpg', block: 1, reservation_id: 8 }])
    expect(payload().product_name).toBe('카메라')
  })
})
