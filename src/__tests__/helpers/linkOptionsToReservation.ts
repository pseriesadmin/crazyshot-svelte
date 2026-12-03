import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * set_reservation_options 는 본상품(부모)에 연결된 옵션만 새로 저장한다(Migration #862).
 * 시험에서 옵션을 담기 전에 그 예약의 본상품에 연결을 만들어 둔다. 상품을 지우면 연결도 함께 지워진다(FK CASCADE).
 */
export async function linkOptionsToReservation(
  admin: SupabaseClient,
  reservationId: number,
  optionProductIds: Array<string | null>,
): Promise<void> {
  const ids = optionProductIds.filter((id): id is string => !!id)
  if (ids.length === 0) return

  const { data: reservation, error } = await admin
    .from('rental_reservations')
    .select('product_id, product:products!rental_reservations_product_id_fkey(parent_product_id)')
    .eq('id', reservationId)
    .single()
  if (error || !reservation) throw new Error(`예약 조회 실패: ${error?.message}`)

  const row = reservation as unknown as { product_id: string; product: { parent_product_id: string | null } | null }
  const mainId = row.product?.parent_product_id ?? row.product_id

  const { error: linkError } = await admin.from('product_option_links').upsert(
    ids.map((id) => ({ product_id: mainId, option_product_id: id, display_order: 0 })),
    { onConflict: 'product_id,option_product_id', ignoreDuplicates: true },
  )
  if (linkError) throw new Error(`옵션 연결 실패: ${linkError.message}`)
}
