import { json } from '@sveltejs/kit'
import { env } from '$env/dynamic/private'
import { getSupabaseUrl } from '$lib/env/supabasePublic'
import { createClient } from '@supabase/supabase-js'
import { fetchCmsProfileByAuthId } from '$lib/server/cmsProfile'
import { hasSettingsAccess } from '$lib/utils/cmsPermissions'
import type { RequestHandler } from './$types'
import { requireMenuAccessApi } from '$lib/server/requireMenuAccess'
import { HISTORY_PAGE_SIZE, mergeHistoryPage } from '$lib/server/cms/pointHistoryPage'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// GET /cms/customers/points?userId=<user_profiles.id>
// CMS 관리자 전용(manager 이상): 고객 포인트 이력 조회 (service_role, RLS 우회)
//   &tab=earn|spend&po=0&co=0 — 포인트 거래 + 쿠폰 발급·사용 누적 이력을 50줄씩 / &couponId=… — 발급 쿠폰 1장의 현재 상태
export const GET: RequestHandler = async ({ locals, url }) => {
  const denied = await requireMenuAccessApi(locals, 'customers.list')
  if (denied) return denied
  const { session } = await locals.safeGetSession()
  if (!session) return json({ error: '인증 필요' }, { status: 403 })

  const profile = await fetchCmsProfileByAuthId(locals.supabase, session.user.id)
  if (!hasSettingsAccess(profile?.cms_role ?? '')) return json({ error: '권한 없음' }, { status: 403 })

  const userId = url.searchParams.get('userId')
  if (!userId) return json({ error: 'userId 필수' }, { status: 400 })

  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY
  if (!serviceRoleKey) return json({ error: '서버 설정 오류' }, { status: 500 })

  const admin = createClient(getSupabaseUrl(), serviceRoleKey)

  // userId = user_profiles.id (PK). point_transactions.user_id → auth.users.id 이므로 변환 필요
  // (rentals/+server.ts와 동일 패턴 — user_subscriptions와 달리 point_transactions는
  //  auth.users.id를 직접 참조하기 때문에 이 변환이 필요함)
  const { data: profileRow, error: profErr } = await admin
    .from('user_profiles')
    .select('user_id')
    .eq('id', userId)
    .single()

  if (profErr || !profileRow) return json({ error: 'profile_not_found' }, { status: 404 })

  const authUserId = profileRow.user_id as string

  const couponColumns = 'id, created_at, used_at, used_count, revoked_at, coupons(display_name, discount_type, discount_value)'

  // 회수 버튼을 누른 뒤 그 한 장의 현재 상태만 다시 읽는다 — 목록 전체를 다시 읽지 않는다
  const couponId = url.searchParams.get('couponId')
  if (couponId) {
    if (!UUID_RE.test(couponId)) return json({ error: '잘못된 요청' }, { status: 400 })
    const { data: one, error: oneErr } = await admin
      .from('user_coupons')
      .select(couponColumns)
      .eq('user_id', authUserId)
      .eq('id', couponId)
      .maybeSingle()
    if (oneErr) return json({ error: oneErr.message }, { status: 500 })
    return json(one)
  }

  // 적립/소진 탭별 누적 이력 — HISTORY_PAGE_SIZE 줄씩. po·co = 지금까지 받은 포인트 거래·쿠폰 줄 수
  const tab = url.searchParams.get('tab') === 'spend' ? 'spend' : 'earn'
  const offset = (key: string) => Math.max(0, Math.floor(Number(url.searchParams.get(key)) || 0))
  const po = offset('po')
  const co = offset('co')

  const pointBase = admin
    .from('point_transactions')
    .select('id, type, amount, balance_after, description, ref_type, ref_id, created_at')
    .eq('user_id', authUserId)
  const couponBase = admin.from('user_coupons').select(couponColumns).eq('user_id', authUserId)
  const couponQuery = tab === 'spend'
    ? couponBase.not('used_at', 'is', null).order('used_at', { ascending: false })
    : couponBase.order('created_at', { ascending: false })

  const [pointRes, couponRes] = await Promise.all([
    (tab === 'spend' ? pointBase.lte('amount', 0) : pointBase.gt('amount', 0))
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(po, po + HISTORY_PAGE_SIZE),
    couponQuery.order('id', { ascending: false }).range(co, co + HISTORY_PAGE_SIZE),
  ])
  if (pointRes.error) return json({ error: pointRes.error.message }, { status: 500 })

  // 쿠폰 조회만 실패하면 포인트 이력은 그대로 보여준다
  const page = mergeHistoryPage(pointRes.data ?? [], couponRes.error ? [] : (couponRes.data ?? []), tab)
  return json({
    items: page.items,
    po: po + page.usedPoints,
    co: co + page.usedCoupons,
    hasMore: page.hasMore,
    couponError: !!couponRes.error,
  })
}

const REVOKE_ERRORS: Record<string, string> = {
  NOT_FOUND: '쿠폰을 찾을 수 없습니다.',
  ALREADY_REVOKED: '이미 회수한 쿠폰입니다.',
  ALREADY_USED: '이미 사용한 쿠폰은 회수할 수 없습니다.',
  IN_ORDER: '진행 중이거나 완료된 주문에 담긴 쿠폰은 회수할 수 없습니다.',
}

// POST /cms/customers/points { userId: <user_profiles.id>, userCouponId } — 미사용 발급 쿠폰 회수(manager 이상, Migration #892)
export const POST: RequestHandler = async ({ locals, request }) => {
  const denied = await requireMenuAccessApi(locals, 'customers.list')
  if (denied) return denied
  const { session } = await locals.safeGetSession()
  if (!session) return json({ error: '인증 필요' }, { status: 403 })

  const profile = await fetchCmsProfileByAuthId(locals.supabase, session.user.id)
  if (!hasSettingsAccess(profile?.cms_role ?? '')) return json({ error: '권한 없음' }, { status: 403 })

  const body = (await request.json().catch(() => null)) as { userId?: unknown; userCouponId?: unknown } | null
  const userId = typeof body?.userId === 'string' ? body.userId : ''
  const userCouponId = typeof body?.userCouponId === 'string' ? body.userCouponId : ''
  if (!userId || !UUID_RE.test(userCouponId)) return json({ error: '잘못된 요청입니다.' }, { status: 400 })

  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY
  if (!serviceRoleKey) return json({ error: '서버 설정 오류' }, { status: 500 })
  const admin = createClient(getSupabaseUrl(), serviceRoleKey)

  const { data: profileRow, error: profErr } = await admin.from('user_profiles').select('user_id').eq('id', userId).single()
  if (profErr || !profileRow) return json({ error: 'profile_not_found' }, { status: 404 })

  const { data, error } = await admin.rpc('cms_revoke_user_coupon', {
    p_user_coupon_id: userCouponId,
    p_user_id: profileRow.user_id as string,
    p_admin_id: session.user.id,
  })
  if (error) {
    console.error('[cms/customers/points] 쿠폰 회수 실패:', error.message)
    return json({ error: '쿠폰을 회수하지 못했습니다.' }, { status: 500 })
  }
  const result = data as { ok: boolean; error?: string } | null
  if (!result?.ok) return json({ error: REVOKE_ERRORS[result?.error ?? ''] ?? '쿠폰을 회수하지 못했습니다.' }, { status: 409 })
  return json({ ok: true })
}
