/**
 * postReleaseInspectionCard — 출고검수 '등록확인' 시 고객 채팅 세션에 '대여상품 출고검수' 대화카드를 보낸다 (2026-12-18, Stephen 지시)
 * 사진은 비공개 버킷 return-evidence → chat-attachments/{세션}/ 으로 복사해 카드에 싣는다(고객 채팅 화면이 기존 이미지와 같은 방식으로 서명 URL 을 받음).
 * 세션은 공유 RPC(find_or_create_general_chat_session)로 확보 — service-operations.md §11.
 * ⛔ 권한·상태 검증은 호출부 책임. 푸시는 보내지 않는다(카드만, 요청 범위).
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { RETURN_EVIDENCE_BUCKET } from '$lib/server/returnSubmission'
import { applyParentFieldsToRowProducts } from '$lib/server/products/resolveParentProductFields'

export type ReleaseCardResult = { ok: true; messageId: string } | { ok: false; error: string }

export async function postReleaseInspectionCard(
  admin: SupabaseClient,
  userId: string,
  reservationId: number,
  mediaPaths: string[],
): Promise<ReleaseCardResult> {
  const { data: chatSessionId, error: sessionErr } = await admin.rpc('find_or_create_general_chat_session', {
    p_user_id: userId,
    p_reservation_id: reservationId,
  })
  if (sessionErr || !chatSessionId) {
    console.error('[release-inspection] find_or_create_general_chat_session 실패:', sessionErr?.message)
    return { ok: false, error: '고객 채팅방을 열지 못했어요. 잠시 후 다시 시도해 주세요.' }
  }

  // 사진 복사 — 하나라도 실패하면 카드를 보내지 않는다(빠진 사진이 있는 채로 확인됐다고 알리지 않게)
  const images: { path: string; name: string }[] = []
  for (let i = 0; i < mediaPaths.length; i++) {
    const src = mediaPaths[i]
    const { data: blob, error: dlErr } = await admin.storage.from(RETURN_EVIDENCE_BUCKET).download(src)
    if (dlErr || !blob) return { ok: false, error: '사진을 불러오지 못했어요. 다시 시도해 주세요.' }
    const ext = src.split('.').pop() ?? 'jpg'
    const dest = `${chatSessionId}/release_${Date.now()}_${i + 1}.${ext}`
    const { error: upErr } = await admin.storage.from('chat-attachments').upload(dest, blob, { contentType: blob.type || undefined, upsert: false })
    if (upErr) return { ok: false, error: '사진을 고객 채팅으로 옮기지 못했어요. 다시 시도해 주세요.' }
    images.push({ path: dest, name: `출고검수_${i + 1}.${ext}` })
  }

  const { data: resv } = await admin
    .from('rental_reservations')
    .select('reservation_code, start_date, end_date, product_id, products!rental_reservations_product_id_fkey(name, parent_product_id)')
    .eq('id', reservationId)
    .maybeSingle()
  const rows = resv ? [resv as Record<string, unknown>] : []
  await applyParentFieldsToRowProducts(rows, ['name'])
  const r = rows[0] as { reservation_code?: string | null; start_date?: string | null; end_date?: string | null; products?: { name?: string | null } | { name?: string | null }[] | null } | undefined
  const prod = Array.isArray(r?.products) ? r?.products[0] : r?.products
  const productName = prod?.name ?? '예약 상품'
  const period = r?.start_date && r?.end_date ? `${r.start_date.slice(0, 10)} ~ ${r.end_date.slice(0, 10)}` : undefined

  const { data: inserted, error: insertErr } = await admin
    .from('chat_messages')
    .insert({
      session_id: chatSessionId,
      sender_type: 'admin',
      message_type: 'action_card',
      content: `[대여상품 출고검수] ${productName}`,
      action_payload: {
        type: 'release_inspection',
        reservation_id: String(reservationId),
        reservation_no: r?.reservation_code ?? undefined,
        product_name: productName,
        rental_period: period,
        release_images: images,
      },
      is_read: false,
    })
    .select('id')
    .single()
  if (insertErr || !inserted) {
    console.error('[release-inspection] 카드 저장 실패:', insertErr?.message)
    return { ok: false, error: '고객 채팅 카드를 보내지 못했어요. 다시 시도해 주세요.' }
  }
  await admin.from('chat_sessions').update({ updated_at: new Date().toISOString() }).eq('id', chatSessionId)
  return { ok: true, messageId: (inserted as { id: string }).id }
}
