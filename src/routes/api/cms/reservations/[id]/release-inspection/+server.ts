import { requireMenuAccessApi } from '$lib/server/requireMenuAccess'
import { createClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_URL } from '$env/static/public'
import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { getCmsRoleForAction } from '$lib/server/getCmsRoleForAction'
import { RETURN_EVIDENCE_BUCKET } from '$lib/server/returnSubmission'
import { loadReturnInspectionItems } from '$lib/server/returnInspectionItems'
import { RELEASE_INSPECTION_STATUSES, RELEASE_STALE, isReleaseMediaCurrent, parseReleaseChecklist, readReleaseMedia, validateReleaseMedia } from '$lib/server/releaseInspection'
import { listOrderReservationIds } from '$lib/server/dheroOrderUnits'

// 출고검수 카드(Migration #923) — 조회(GET) / 사진 목록 저장(PUT, 등록확인 전까지만)
// 보안: 메뉴 rental.reservation + CMS 직원. 저장은 서비스 롤(테이블 RLS 정책 없음). 사진은 파일 존재를 다시 확인한다.
interface Row {
  media: unknown
  checklist: unknown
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
    .select('media, checklist, confirmed_at, return_confirmed_at')
    .eq('reservation_id', reservationId)
    .maybeSingle()
  if (error) return json({ error: '출고검수 정보를 불러오지 못했어요.' }, { status: 500 })
  const row = (data as Row | null) ?? null
  const media = readReleaseMedia(reservationId, row?.media)
  const paths = media.map((m) => m.path)
  const urlByPath = new Map<string, string>()
  if (paths.length > 0) {
    const { data: signed } = await admin.storage.from(RETURN_EVIDENCE_BUCKET).createSignedUrls(paths, 3600)
    for (const e of signed ?? []) if (e.path && e.signedUrl) urlByPath.set(e.path, e.signedUrl)
  }
  // 사진별 올린 시각 — 등록확인 창에서 예전에 저장해 둔 사진인지 알아보게 한다. 조회 실패는 시각만 비운다.
  const uploadedByPath = new Map<string, string>()
  if (paths.length > 0) {
    try {
      const folder = `${reservationId}/release`
      const { data: files } = await admin.storage.from(RETURN_EVIDENCE_BUCKET).list(folder, { limit: 100 })
      for (const f of files ?? []) if (f.created_at) uploadedByPath.set(`${folder}/${f.name}`, f.created_at)
    } catch { /* 시각 표시만 생략 */ }
  }
  // 체크한 항목은 문구로 풀어 내려준다(삭제된 항목도 그때 문구로 — 반납검수와 동일)
  const checked = parseReleaseChecklist(row?.checklist)
  const labelByKey = checked.length > 0 ? (await loadReturnInspectionItems(admin)).labelByKey : new Map<string, string>()
  return json({
    checklist: checked.map((c) => ({ block: c.block, labels: c.items.map((k) => labelByKey.get(k)).filter((l): l is string => !!l) })),
    media: media.map((m, i) => ({ ...m, name: `출고검수_${i + 1}`, url: urlByPath.get(m.path) ?? null, uploaded_at: uploadedByPath.get(m.path) ?? null })),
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
  const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
  const parsed = validateReleaseMedia(reservationId, body, await listOrderReservationIds(admin, reservationId))
  if (!parsed.ok) return json({ error: parsed.error }, { status: 400 })

  const { data: res } = await admin.from('rental_reservations').select('status').eq('id', reservationId).maybeSingle()
  if (!res) return json({ error: '예약을 찾을 수 없습니다.' }, { status: 404 })
  if (!RELEASE_INSPECTION_STATUSES.has((res as { status: string }).status)) return json({ error: '지금은 출고검수를 등록할 수 없는 상태입니다.' }, { status: 409 })

  const { data: curData, error: curErr } = await admin.from('reservation_release_inspections').select('media, confirmed_at, updated_at').eq('reservation_id', reservationId).maybeSingle()
  if (curErr) return json({ error: '저장하지 못했어요. 잠시 후 다시 시도해 주세요.' }, { status: 500 })
  const cur = curData as { media: unknown; confirmed_at: string | null; updated_at: string } | null
  if (cur?.confirmed_at) return json({ error: '이미 고객에게 전달한 출고검수는 사진을 바꿀 수 없어요.' }, { status: 409 })
  // 목록 전체를 바꿔 쓰므로, 화면이 본 목록(base)이 저장된 것과 다르면 다른 화면이 올린 사진을 지우게 된다
  if (!isReleaseMediaCurrent(reservationId, cur?.media ?? [], (body as { base?: unknown }).base)) return json(RELEASE_STALE, { status: 409 })

  if (parsed.media.length > 0) {
    const { data: signed, error: existErr } = await admin.storage.from(RETURN_EVIDENCE_BUCKET).createSignedUrls(parsed.media.map((m) => m.path), 60)
    if (existErr || (signed ?? []).some((s) => !s.signedUrl || s.error)) return json({ error: '올린 파일을 확인하지 못했어요. 사진을 다시 올려 주세요.' }, { status: 400 })
  }
  // 위에서 읽은 행 그대로일 때만 저장한다 — 그사이 다른 화면이 저장하거나 등록확인(고객 전달)했으면 덮어쓰지 않는다
  const values = { media: parsed.media, registered_by: session.user.id, updated_at: new Date().toISOString() }
  if (cur) {
    const { data: updated, error: updErr } = await admin
      .from('reservation_release_inspections')
      .update(values)
      .eq('reservation_id', reservationId)
      .eq('updated_at', cur.updated_at)
      .is('confirmed_at', null)
      .select('reservation_id')
    if (updErr) return json({ error: '저장하지 못했어요. 잠시 후 다시 시도해 주세요.' }, { status: 500 })
    if (!updated || updated.length === 0) return json(RELEASE_STALE, { status: 409 })
  } else {
    const { error: insErr } = await admin.from('reservation_release_inspections').insert({ reservation_id: reservationId, ...values })
    if (insErr?.code === '23505') return json(RELEASE_STALE, { status: 409 })
    if (insErr) return json({ error: '저장하지 못했어요. 잠시 후 다시 시도해 주세요.' }, { status: 500 })
  }
  return json({ ok: true })
}
