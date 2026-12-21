import { requireMenuAccessApi } from '$lib/server/requireMenuAccess'
import { createClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_URL } from '$env/static/public'
import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { getCmsRoleForAction } from '$lib/server/getCmsRoleForAction'
import { RELEASE_INSPECTION_STATUSES, parseConfirmBody } from '$lib/server/releaseInspection'
import { postReleaseInspectionCard } from '$lib/server/releaseInspectionCard'

// 등록확인 체크 (Migration #923)
//  · kind='release' checked=true : 사진이 1장 이상일 때만 — 고객 채팅으로 '대여상품 출고검수' 카드를 보내고 확인 시각을 기록(되돌릴 수 없음: 카드가 이미 나감)
//  · kind='return'  checked=true/false : 반납검수 카드의 등록확인 표시(고객 발송 없음)
export const POST: RequestHandler = async ({ params, request, locals }) => {
  const denied = await requireMenuAccessApi(locals, 'rental.reservation')
  if (denied) return denied
  if (!(await getCmsRoleForAction(locals))) return json({ error: 'Unauthorized' }, { status: 401 })
  const { session } = await locals.safeGetSession()
  if (!session) return json({ error: 'Unauthorized' }, { status: 401 })
  const reservationId = Number(params.id)
  if (!Number.isInteger(reservationId) || reservationId <= 0) return json({ error: '잘못된 예약 ID입니다.' }, { status: 400 })

  let body: unknown
  try { body = await request.json() } catch { return json({ error: '잘못된 요청입니다.' }, { status: 400 }) }
  const cmd = parseConfirmBody(body)
  if (!cmd) return json({ error: '잘못된 요청입니다.' }, { status: 400 })

  const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
  const { data: res } = await admin.from('rental_reservations').select('status, user_id').eq('id', reservationId).maybeSingle()
  if (!res) return json({ error: '예약을 찾을 수 없습니다.' }, { status: 404 })
  const r = res as { status: string; user_id: string | null }
  if (!RELEASE_INSPECTION_STATUSES.has(r.status)) return json({ error: '지금은 등록확인을 할 수 없는 상태입니다.' }, { status: 409 })

  const { data: cur } = await admin
    .from('reservation_release_inspections')
    .select('media, confirmed_at, return_confirmed_at')
    .eq('reservation_id', reservationId)
    .maybeSingle()
  const row = cur as { media: { path: string }[] | null; confirmed_at: string | null; return_confirmed_at: string | null } | null
  const now = new Date().toISOString()

  if (cmd.kind === 'return') {
    const { error } = await admin.from('reservation_release_inspections').upsert(
      { reservation_id: reservationId, return_confirmed_at: cmd.checked ? now : null, return_confirmed_by: cmd.checked ? session.user.id : null, updated_at: now },
      { onConflict: 'reservation_id' },
    )
    if (error) return json({ error: '저장하지 못했어요. 잠시 후 다시 시도해 주세요.' }, { status: 500 })
    return json({ ok: true, return_confirmed_at: cmd.checked ? now : null })
  }

  // 출고검수
  if (!cmd.checked) return json({ error: '고객에게 전달한 출고검수는 확인을 해제할 수 없어요.' }, { status: 409 })
  if (row?.confirmed_at) return json({ ok: true, confirmed_at: row.confirmed_at, duplicate: true })
  const paths = (row?.media ?? []).map((m) => m.path)
  if (paths.length === 0) return json({ error: '사진을 먼저 등록해 주세요.' }, { status: 400 })
  if (!r.user_id) return json({ error: '고객 정보를 찾을 수 없어요.' }, { status: 409 })

  // 동시 클릭 방지 — 확인 시각을 먼저 선점(조건부 갱신)하고, 카드 발송이 실패하면 되돌린다
  const { data: claimed, error: claimErr } = await admin
    .from('reservation_release_inspections')
    .update({ confirmed_at: now, confirmed_by: session.user.id, updated_at: now })
    .eq('reservation_id', reservationId)
    .is('confirmed_at', null)
    .select('reservation_id')
  if (claimErr) return json({ error: '저장하지 못했어요. 잠시 후 다시 시도해 주세요.' }, { status: 500 })
  if (!claimed || claimed.length === 0) return json({ ok: true, duplicate: true })

  const card = await postReleaseInspectionCard(admin, r.user_id, reservationId, paths)
  if (!card.ok) {
    await admin.from('reservation_release_inspections').update({ confirmed_at: null, confirmed_by: null }).eq('reservation_id', reservationId)
    return json({ error: card.error }, { status: 500 })
  }
  const { error: linkErr } = await admin.from('reservation_release_inspections').update({ chat_message_id: card.messageId }).eq('reservation_id', reservationId)
  if (linkErr) console.error('[release-inspection] 카드 연결 기록 실패:', linkErr.message)
  return json({ ok: true, confirmed_at: now })
}
