import { requireMenuAccessApi } from '$lib/server/requireMenuAccess'
import { createClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_URL } from '$env/static/public'
import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { getCmsRoleForAction } from '$lib/server/getCmsRoleForAction'
import { loadReturnInspectionItems } from '$lib/server/returnInspectionItems'
import { RELEASE_INSPECTION_STATUSES, RELEASE_STALE, isReleaseMediaCurrent, parseConfirmBody, parseReleaseChecklist, readReleaseMedia } from '$lib/server/releaseInspection'
import { readOrderUnits } from '$lib/server/cancelLockGuard'
import { needsReleasePhoto } from '$lib/utils/rentalTransition'
import { postReleaseInspectionCard } from '$lib/server/releaseInspectionCard'

const SENDING = '출고검수를 고객에게 전달하는 중이에요. 잠시 후 다시 눌러 주세요.'

// 등록확인 체크 (Migration #923)
//  · kind='release' checked=true : 사진이 1장 이상일 때만 — 고객 채팅으로 '대여상품 출고검수' 카드를 보내고 확인 시각과 체크리스트(#934)를 기록(되돌릴 수 없음: 카드가 이미 나감)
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
  // 반납검수 표시는 대표 상품만 먼저 완료된 주문에서도 남길 수 있다 — 같은 주문에 진행 중인 상품이 있으면 허용
  const allowed = RELEASE_INSPECTION_STATUSES.has(r.status) || (cmd.kind === 'return' && ((await readOrderUnits(admin, reservationId)) ?? []).some((u) => RELEASE_INSPECTION_STATUSES.has(u.status)))
  if (!allowed) return json({ error: '지금은 등록확인을 할 수 없는 상태입니다.' }, { status: 409 })

  const { data: cur, error: curErr } = await admin
    .from('reservation_release_inspections')
    .select('media, confirmed_at, chat_message_id, return_confirmed_at, updated_at')
    .eq('reservation_id', reservationId)
    .maybeSingle()
  if (curErr) return json({ error: '출고검수 정보를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.' }, { status: 500 })
  const row = cur as { media: unknown; confirmed_at: string | null; chat_message_id: string | null; return_confirmed_at: string | null; updated_at: string } | null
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
  if (row?.confirmed_at) {
    // 다른 사람이 누른 카드 발송이 아직 끝나지 않았으면 '전달됨'으로 보지 않는다 — 화면이 이 응답을 받고 바로 출고하므로, 카드가 실패하면 전달 없이 출고된다.
    // 카드 연결 기록만 빠진 건이 영영 막히지 않도록 5분(서버 실행 한도)이 지나면 전달된 것으로 본다.
    if (!row.chat_message_id && Date.now() - new Date(row.confirmed_at).getTime() < 5 * 60_000) return json({ error: SENDING }, { status: 409 })
    return json({ ok: true, confirmed_at: row.confirmed_at, duplicate: true })
  }
  // 카드는 되돌릴 수 없다 — 누른 사람이 화면에서 본 것과 저장된 내용이 다르면 보내지 않는다
  if (!isReleaseMediaCurrent(reservationId, row?.media ?? [], (body as { media?: unknown }).media)) return json(RELEASE_STALE, { status: 409 })
  const media = readReleaseMedia(reservationId, row?.media)
  if (!row || media.length === 0) return json({ error: '사진을 먼저 등록해 주세요.' }, { status: 400 })
  if (!r.user_id) return json({ error: '고객 정보를 찾을 수 없어요.' }, { status: 409 })

  const checklist = parseReleaseChecklist((body as { checklist?: unknown }).checklist, (await loadReturnInspectionItems(admin)).active)
  if (checklist.some((c) => !media.some((m) => m.block === c.block))) return json({ error: '사진이 없는 출고검수가 있어요. 사진을 먼저 등록해 주세요.' }, { status: 400 })

  // 등록확인은 주문 전체를 출고한다 — 아직 나가지 않은 상품마다 사진이 있어야 한다
  const units = await readOrderUnits(admin, reservationId)
  if (!units) return json({ error: '주문의 상품을 확인하지 못했어요. 잠시 후 다시 시도해 주세요.' }, { status: 500 })
  if (units.some((u) => needsReleasePhoto(u.status) && !media.some((m) => m.reservation_id === u.id))) return json({ error: '출고검수 사진이 없는 상품이 있어요. 상품마다 사진을 등록해 주세요.' }, { status: 400 })

  // 동시 클릭 방지 — 확인 시각을 먼저 선점(조건부 갱신)하고, 카드 발송이 실패하면 되돌린다. updated_at 비교로 읽은 뒤 바뀐 사진 목록도 걸러낸다
  const { data: claimed, error: claimErr } = await admin
    .from('reservation_release_inspections')
    .update({ confirmed_at: now, confirmed_by: session.user.id, checklist, updated_at: now })
    .eq('reservation_id', reservationId)
    .eq('updated_at', row.updated_at)
    .is('confirmed_at', null)
    .select('reservation_id')
  if (claimErr) return json({ error: '저장하지 못했어요. 잠시 후 다시 시도해 주세요.' }, { status: 500 })
  if (!claimed || claimed.length === 0) return json({ error: SENDING }, { status: 409 })

  const card = await postReleaseInspectionCard(admin, r.user_id, reservationId, media)
  if (!card.ok) {
    await admin.from('reservation_release_inspections').update({ confirmed_at: null, confirmed_by: null, checklist: [] }).eq('reservation_id', reservationId)
    return json({ error: card.error }, { status: 500 })
  }
  const { error: linkErr } = await admin.from('reservation_release_inspections').update({ chat_message_id: card.messageId }).eq('reservation_id', reservationId)
  if (linkErr) console.error('[release-inspection] 카드 연결 기록 실패:', linkErr.message)
  return json({ ok: true, confirmed_at: now })
}
