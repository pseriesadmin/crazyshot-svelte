import { requireMenuAccessApi } from '$lib/server/requireMenuAccess'
import { createClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_URL } from '$env/static/public'
import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { getCmsRoleForAction } from '$lib/server/getCmsRoleForAction'
import { RETURN_EVIDENCE_BUCKET } from '$lib/server/returnSubmission'
import { RELEASE_INSPECTION_STATUSES, validateReleaseMedia } from '$lib/server/releaseInspection'

// 출고검수 카드(Migration #923) — 조회(GET) / 사진 목록 저장(PUT, 등록확인 전까지만)
// 보안: 메뉴 rental.reservation + CMS 직원. 저장은 서비스 롤(테이블 RLS 정책 없음). 사진은 파일 존재를 다시 확인한다.
interface Row {
  media: { path: string }[] | null
  confirmed_at: string | null
  return_confirmed_at: string | null
}

export const GET: RequestHandler = async ({ params, locals }) => {
  const denied = await requireMenuAccessApi(locals, 'rental.reservation')
  if (denied) return denied
  if (!(await getCmsRoleForAction(locals))) return json({ error: 'Unauthorized' }, { status: 401 })
  const reservationId = Number(params.id)
  if (!Number.isInteger(reservationId) || reservationId <= 0) return json({ error: '잘못된 예약 ID입니다.' }, { status: 400 })

  const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
  const { data, error } = await admin
    .from('reservation_release_inspections')
    .select('media, confirmed_at, return_confirmed_at')
    .eq('reservation_id', reservationId)
    .maybeSingle()
  if (error) return json({ error: '출고검수 정보를 불러오지 못했어요.' }, { status: 500 })
  const row = (data as Row | null) ?? null
  const paths = (row?.media ?? []).map((m) => m.path)
  const urlByPath = new Map<string, string>()
  if (paths.length > 0) {
    const { data: signed } = await admin.storage.from(RETURN_EVIDENCE_BUCKET).createSignedUrls(paths, 3600)
    for (const e of signed ?? []) if (e.path && e.signedUrl) urlByPath.set(e.path, e.signedUrl)
  }
  return json({
    media: paths.map((p, i) => ({ path: p, name: `출고검수_${i + 1}`, url: urlByPath.get(p) ?? null })),
    confirmed_at: row?.confirmed_at ?? null,
    return_confirmed_at: row?.return_confirmed_at ?? null,
  })
}

export const PUT: RequestHandler = async ({ params, request, locals }) => {
  const denied = await requireMenuAccessApi(locals, 'rental.reservation')
  if (denied) return denied
  if (!(await getCmsRoleForAction(locals))) return json({ error: 'Unauthorized' }, { status: 401 })
  const { session } = await locals.safeGetSession()
  if (!session) return json({ error: 'Unauthorized' }, { status: 401 })
  const reservationId = Number(params.id)
  if (!Number.isInteger(reservationId) || reservationId <= 0) return json({ error: '잘못된 예약 ID입니다.' }, { status: 400 })

  let body: unknown
  try { body = await request.json() } catch { return json({ error: '잘못된 요청입니다.' }, { status: 400 }) }
  const parsed = validateReleaseMedia(reservationId, body)
  if (!parsed.ok) return json({ error: parsed.error }, { status: 400 })

  const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
  const { data: res } = await admin.from('rental_reservations').select('status').eq('id', reservationId).maybeSingle()
  if (!res) return json({ error: '예약을 찾을 수 없습니다.' }, { status: 404 })
  if (!RELEASE_INSPECTION_STATUSES.has((res as { status: string }).status)) return json({ error: '지금은 출고검수를 등록할 수 없는 상태입니다.' }, { status: 409 })

  const { data: cur } = await admin.from('reservation_release_inspections').select('confirmed_at').eq('reservation_id', reservationId).maybeSingle()
  if ((cur as { confirmed_at: string | null } | null)?.confirmed_at) return json({ error: '이미 고객에게 전달한 출고검수는 사진을 바꿀 수 없어요.' }, { status: 409 })

  if (parsed.media.length > 0) {
    const { data: signed, error: existErr } = await admin.storage.from(RETURN_EVIDENCE_BUCKET).createSignedUrls(parsed.media.map((m) => m.path), 60)
    if (existErr || (signed ?? []).some((s) => !s.signedUrl || s.error)) return json({ error: '올린 파일을 확인하지 못했어요. 사진을 다시 올려 주세요.' }, { status: 400 })
  }
  // 저장 직전에 다른 관리자가 등록확인(고객 전달)을 끝냈을 수 있다 — 확인 전 행만 조건부로 갱신하고, 없으면 새로 만든다
  const stamp = new Date().toISOString()
  const { data: updated, error: updErr } = await admin
    .from('reservation_release_inspections')
    .update({ media: parsed.media, registered_by: session.user.id, updated_at: stamp })
    .eq('reservation_id', reservationId)
    .is('confirmed_at', null)
    .select('reservation_id')
  if (updErr) return json({ error: '저장하지 못했어요. 잠시 후 다시 시도해 주세요.' }, { status: 500 })
  if (!updated || updated.length === 0) {
    const { error: insErr } = await admin
      .from('reservation_release_inspections')
      .insert({ reservation_id: reservationId, media: parsed.media, registered_by: session.user.id, updated_at: stamp })
    if (insErr) {
      const { data: again } = await admin.from('reservation_release_inspections').select('confirmed_at').eq('reservation_id', reservationId).maybeSingle()
      if ((again as { confirmed_at: string | null } | null)?.confirmed_at) return json({ error: '이미 고객에게 전달한 출고검수는 사진을 바꿀 수 없어요.' }, { status: 409 })
      return json({ error: '저장하지 못했어요. 잠시 후 다시 시도해 주세요.' }, { status: 500 })
    }
  }
  return json({ ok: true })
}
