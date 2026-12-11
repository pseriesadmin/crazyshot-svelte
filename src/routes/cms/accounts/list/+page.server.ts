import { fail, redirect } from '@sveltejs/kit'
import { env } from '$env/dynamic/private'
import { getSupabaseUrl } from '$lib/env/supabasePublic'
import { createClient } from '@supabase/supabase-js'
import { hasSettingsAccess } from '$lib/utils/cmsPermissions'
import { requireAccountMutationAccess, requireNotLastSuperadmin } from '$lib/server/requireTrueSuperadmin'
import { insertCmsAdminAuditLog } from '$lib/server/cmsAdminAuditLog'
import { hasDbErrorMessage, isAuthDbDeleteError, retireAdminAccount } from '$lib/server/retireAdminAccount'
import { fetchCmsProfileByAuthId } from '$lib/server/cmsProfile'
import { hashLinkToken, newLinkToken } from '$lib/server/secretHash'
import type { Actions, PageServerLoad } from './$types'
import type { SupabaseClient } from '@supabase/supabase-js'

interface ProfileRow {
  id: string
  full_name: string | null
  email: string
  phone: string | null
  cms_role: string | null
  cms_allow_concurrent_login: boolean
  cms_session_timeout_hours: number | null
}

export const load: PageServerLoad = async ({ parent }) => {
  const { cmsRole, session } = await parent()
  if (!hasSettingsAccess(cmsRole ?? '')) throw redirect(303, '/cms?notice=access_denied')

  const callerId = session?.user.id ?? null

  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY
  if (!serviceRoleKey) return { accounts: [] as AccountRow[], callerId }

  const admin = createClient(getSupabaseUrl(), serviceRoleKey)

  const [profilesRes, authRes] = await Promise.all([
    admin
      .from('user_profiles')
      .select('id, full_name, email, phone, cms_role, cms_allow_concurrent_login, cms_session_timeout_hours')
      .not('cms_role', 'is', null)
      .order('created_at', { ascending: true }),
    admin.auth.admin.listUsers({ perPage: 1000 }),
  ])

  const profiles = (profilesRes.data as ProfileRow[]) ?? []

  const bannedMap: Record<string, boolean> = {}
  for (const u of authRes.data?.users ?? []) {
    bannedMap[u.id] = !!u.banned_until && new Date(u.banned_until) > new Date()
  }

  const accounts: AccountRow[] = profiles.map((p, i) => ({
    no: i + 1,
    id: p.id,
    name: p.full_name ?? '',
    email: p.email,
    phone: p.phone ?? '',
    cms_role: p.cms_role ?? '',
    cms_allow_concurrent_login: p.cms_allow_concurrent_login,
    cms_session_timeout_hours: p.cms_session_timeout_hours,
    is_suspended: bannedMap[p.id] ?? false,
  }))

  return { accounts, callerId }
}

export interface AccountRow {
  no: number
  id: string
  name: string
  email: string
  phone: string
  cms_role: string
  cms_allow_concurrent_login: boolean
  cms_session_timeout_hours: number | null
  is_suspended: boolean
}

/** 계정 삭제·복구 링크는 관리자(cms_role 보유) 계정에만 — 고객 uuid를 직접 보내 고객을 익명화·차단하는 것을 막는다(보안 검수 SEC-A2) */
async function requireAdminTarget(admin: SupabaseClient, userId: string): Promise<string | null> {
  const target = await fetchCmsProfileByAuthId(admin, userId)
  return target?.cms_role ? null : '관리자 계정만 처리할 수 있습니다.'
}

function makeAdmin(): SupabaseClient | null {
  const key = env.SUPABASE_SERVICE_ROLE_KEY
  if (!key) return null
  return createClient(getSupabaseUrl(), key)
}

export const actions: Actions = {
  // ── 이름 수정 (Stage 4 신규) ──────────────────────────
  updateName: async ({ request, locals }) => {
    const admin = makeAdmin()
    if (!admin) return fail(500, { error: '서버 설정 오류입니다.' })

    const form = await request.formData()
    const userId = (form.get('user_id') as string | null)?.trim()
    const fullName = (form.get('full_name') as string | null)?.trim() ?? ''
    if (!userId) return fail(400, { error: '잘못된 요청입니다.' })
    if (!fullName) return fail(400, { error: '이름을 입력해주세요.' })

    // 대상 계정이 superadmin이면 호출자도 실제 superadmin이어야 통과
    const accessErr = await requireAccountMutationAccess(locals, admin, userId)
    if (accessErr) return fail(403, { error: accessErr })

    // 관리자(cms_role 보유) 계정만 — 고객 uuid를 직접 보내 고객을 관리자로 만들거나 정보를 바꾸는 것을 막는다(2026-11-11 전수 점검 MAJOR-7, 삭제·복구링크와 같은 검사)
    const targetErr = await requireAdminTarget(admin, userId)
    if (targetErr) return fail(400, { error: targetErr })

    const { error } = await admin.rpc('cms_update_admin_name', {
      p_user_id: userId,
      p_full_name: fullName,
    })
    if (error) return fail(500, { error: error.message })

    const { session } = await locals.safeGetSession()
    await insertCmsAdminAuditLog(admin, {
      actorId: session?.user.id ?? null,
      actionType: 'name_change',
      targetUserId: userId,
      afterValue: { full_name: fullName },
    })

    return { success: true }
  },

  // ── 휴대번호 수정 ────────────────────────────────────
  updatePhone: async ({ request, locals }) => {
    const admin = makeAdmin()
    if (!admin) return fail(500, { error: '서버 설정 오류입니다.' })

    const form = await request.formData()
    const userId = (form.get('user_id') as string | null)?.trim()
    const phone = (form.get('phone') as string | null)?.trim() ?? ''
    if (!userId) return fail(400, { error: '잘못된 요청입니다.' })

    // 대상 계정이 superadmin이면 호출자도 실제 superadmin이어야 통과(EC-1과 동일 클래스)
    const accessErr = await requireAccountMutationAccess(locals, admin, userId)
    if (accessErr) return fail(403, { error: accessErr })

    // 관리자(cms_role 보유) 계정만 — 고객 uuid를 직접 보내 고객을 관리자로 만들거나 정보를 바꾸는 것을 막는다(2026-11-11 전수 점검 MAJOR-7, 삭제·복구링크와 같은 검사)
    const targetErr = await requireAdminTarget(admin, userId)
    if (targetErr) return fail(400, { error: targetErr })

    const { error } = await admin.rpc('cms_update_admin_phone', {
      p_user_id: userId,
      p_phone: phone,
    })
    if (error) return fail(500, { error: error.message })
    return { success: true }
  },

  // ── 접근권한 수정 ────────────────────────────────────
  updateRole: async ({ request, locals }) => {
    const admin = makeAdmin()
    if (!admin) return fail(500, { error: '서버 설정 오류입니다.' })

    const form = await request.formData()
    const userId = (form.get('user_id') as string | null)?.trim()
    const cmsRole = (form.get('cms_role') as string | null)?.trim()
    if (!userId || !cmsRole) return fail(400, { error: '잘못된 요청입니다.' })
    if (!['manager', 'partner'].includes(cmsRole)) return fail(400, { error: '유효하지 않은 권한입니다.' })

    // 대상 계정이 superadmin이면 호출자도 실제 superadmin이어야 통과(EC-1)
    const accessErr = await requireAccountMutationAccess(locals, admin, userId)
    if (accessErr) return fail(403, { error: accessErr })

    // 관리자(cms_role 보유) 계정만 — 고객 uuid를 직접 보내 고객을 관리자로 만들거나 정보를 바꾸는 것을 막는다(2026-11-11 전수 점검 MAJOR-7, 삭제·복구링크와 같은 검사)
    const targetErr = await requireAdminTarget(admin, userId)
    if (targetErr) return fail(400, { error: targetErr })

    // 마지막 남은 마스터(superadmin) 강등 차단(Q4 확정, EC-3)
    const lastMasterErr = await requireNotLastSuperadmin(admin, userId)
    if (lastMasterErr) return fail(403, { error: lastMasterErr })

    const { error } = await admin.rpc('cms_update_admin_role', {
      p_user_id: userId,
      p_cms_role: cmsRole,
    })
    if (error) return fail(500, { error: error.message })

    const { session } = await locals.safeGetSession()
    await insertCmsAdminAuditLog(admin, {
      actorId: session?.user.id ?? null,
      actionType: 'role_change',
      targetUserId: userId,
      afterValue: { cms_role: cmsRole },
    })

    return { success: true }
  },

  // ── 중복허용 토글 ────────────────────────────────────
  toggleConcurrent: async ({ request, locals }) => {
    const admin = makeAdmin()
    if (!admin) return fail(500, { error: '서버 설정 오류입니다.' })

    const form = await request.formData()
    const userId = (form.get('user_id') as string | null)?.trim()
    const current = form.get('current') === 'true'
    if (!userId) return fail(400, { error: '잘못된 요청입니다.' })

    // 대상 계정이 superadmin이면 호출자도 실제 superadmin이어야 통과(EC-1)
    const accessErr = await requireAccountMutationAccess(locals, admin, userId)
    if (accessErr) return fail(403, { error: accessErr })

    // 관리자(cms_role 보유) 계정만 — 고객 uuid를 직접 보내 고객을 관리자로 만들거나 정보를 바꾸는 것을 막는다(2026-11-11 전수 점검 MAJOR-7, 삭제·복구링크와 같은 검사)
    const targetErr = await requireAdminTarget(admin, userId)
    if (targetErr) return fail(400, { error: targetErr })

    const { error } = await admin.rpc('cms_toggle_concurrent_login', {
      p_user_id: userId,
      p_current: current,
    })
    if (error) return fail(500, { error: error.message })

    const { session } = await locals.safeGetSession()
    await insertCmsAdminAuditLog(admin, {
      actorId: session?.user.id ?? null,
      actionType: 'concurrent_login_change',
      targetUserId: userId,
      beforeValue: { cms_allow_concurrent_login: current },
      afterValue: { cms_allow_concurrent_login: !current },
    })

    return { success: true }
  },

  // ── 세션제한 토글 (null ↔ 24h) ───────────────────────
  toggleSession: async ({ request, locals }) => {
    const admin = makeAdmin()
    if (!admin) return fail(500, { error: '서버 설정 오류입니다.' })

    const form = await request.formData()
    const userId = (form.get('user_id') as string | null)?.trim()
    const hasLimit = form.get('has_limit') === 'true'
    if (!userId) return fail(400, { error: '잘못된 요청입니다.' })

    // 대상 계정이 superadmin이면 호출자도 실제 superadmin이어야 통과(EC-1)
    const accessErr = await requireAccountMutationAccess(locals, admin, userId)
    if (accessErr) return fail(403, { error: accessErr })

    // 관리자(cms_role 보유) 계정만 — 고객 uuid를 직접 보내 고객을 관리자로 만들거나 정보를 바꾸는 것을 막는다(2026-11-11 전수 점검 MAJOR-7, 삭제·복구링크와 같은 검사)
    const targetErr = await requireAdminTarget(admin, userId)
    if (targetErr) return fail(400, { error: targetErr })

    const { error } = await admin.rpc('cms_toggle_session_limit', {
      p_user_id: userId,
      p_has_limit: hasLimit,
    })
    if (error) return fail(500, { error: error.message })

    const { session } = await locals.safeGetSession()
    await insertCmsAdminAuditLog(admin, {
      actorId: session?.user.id ?? null,
      actionType: 'session_limit_change',
      targetUserId: userId,
      afterValue: { has_limit: hasLimit },
    })

    return { success: true }
  },

  // ── 중지/사용 토글 ────────────────────────────────────
  toggleSuspend: async ({ request, locals }) => {
    const admin = makeAdmin()
    if (!admin) return fail(500, { error: '서버 설정 오류입니다.' })

    const form = await request.formData()
    const userId = (form.get('user_id') as string | null)?.trim()
    const isSuspended = form.get('is_suspended') === 'true'
    if (!userId) return fail(400, { error: '잘못된 요청입니다.' })

    // 대상 계정이 superadmin이면 호출자도 실제 superadmin이어야 통과(EC-2)
    const accessErr = await requireAccountMutationAccess(locals, admin, userId)
    if (accessErr) return fail(403, { error: accessErr })

    // 관리자(cms_role 보유) 계정만 — 고객 uuid를 직접 보내 고객을 관리자로 만들거나 정보를 바꾸는 것을 막는다(2026-11-11 전수 점검 MAJOR-7, 삭제·복구링크와 같은 검사)
    const targetErr = await requireAdminTarget(admin, userId)
    if (targetErr) return fail(400, { error: targetErr })

    const { error } = await admin.auth.admin.updateUserById(userId, {
      ban_duration: isSuspended ? 'none' : 'infinite',
    })
    if (error) return fail(500, { error: error.message })

    const { session } = await locals.safeGetSession()
    await insertCmsAdminAuditLog(admin, {
      actorId: session?.user.id ?? null,
      actionType: 'suspend',
      targetUserId: userId,
      beforeValue: { is_suspended: isSuspended },
      afterValue: { is_suspended: !isSuspended },
    })

    return { success: true }
  },

  // ── 비밀번호 재설정 링크 발급 (2026-09-15 신설) ───────
  // admin_invite_tokens(신규 계정 최초 설정용, 본인확인 없음)를 비밀번호 분실 복구에
  // 재사용하면 링크 유출 시 계정 탈취로 이어지는 취약점이 된다 — 별도 전용 테이블
  // (admin_password_recovery_tokens, 이메일+휴대폰 OTP 2단계 본인확인 필수, 30분 고정
  // 만료)로 분리했다. 발급 권한은 다른 계정 관리 액션과 동일하게
  // requireAccountMutationAccess로 통일(대상이 superadmin이면 호출자도 진짜
  // superadmin이어야 함).
  issueRecoveryLink: async ({ request, locals }) => {
    const admin = makeAdmin()
    if (!admin) return fail(500, { error: '서버 설정 오류입니다.' })

    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증이 필요합니다.' })

    const form = await request.formData()
    const userId = (form.get('user_id') as string | null)?.trim()
    if (!userId) return fail(400, { error: '잘못된 요청입니다.' })

    const accessErr = await requireAccountMutationAccess(locals, admin, userId)
    if (accessErr) return fail(403, { error: accessErr })

    const targetErr = await requireAdminTarget(admin, userId)
    if (targetErr) return fail(400, { error: targetErr })

    // 이 계정에 남아있는 미사용 링크는 신규 발급과 동시에 무효화(동시에 여러 유효
    // 링크가 떠도는 것 방지 — 유출 경로를 하나로 줄임)
    await admin
      .from('admin_password_recovery_tokens')
      .update({ locked_at: new Date().toISOString() })
      .eq('target_user_id', userId)
      .is('used_at', null)
      .is('locked_at', null)

    // 링크 값은 서버가 만들고 DB 에는 해시만 저장한다(Migration #833) — 원문은 이 응답으로 한 번만 나간다
    const recoveryToken = newLinkToken()
    const { data: inserted, error } = await admin
      .from('admin_password_recovery_tokens')
      .insert({ target_user_id: userId, issued_by: session.user.id, token: null, token_hash: hashLinkToken(recoveryToken) })
      .select('expires_at')
      .single()
    if (error || !inserted) return fail(500, { error: '링크 발급에 실패했습니다.' })

    await insertCmsAdminAuditLog(admin, {
      actorId: session.user.id,
      actionType: 'password_recovery_issued',
      targetUserId: userId,
    })

    return {
      success: true,
      recoveryToken,
      recoveryExpiresAt: (inserted as { expires_at: string }).expires_at,
    }
  },

  // ── 삭제 ─────────────────────────────────────────────
  delete: async ({ request, locals }) => {
    const admin = makeAdmin()
    if (!admin) return fail(500, { error: '서버 설정 오류입니다.' })

    const { session } = await locals.safeGetSession()
    if (!session) return fail(401, { error: '인증이 필요합니다.' })

    const form = await request.formData()
    const userId = (form.get('user_id') as string | null)?.trim()
    if (!userId) return fail(400, { error: '잘못된 요청입니다.' })
    if (userId === session.user.id) return fail(400, { error: '본인 계정은 삭제할 수 없습니다.' })

    // 대상 계정이 superadmin이면 호출자도 실제 superadmin이어야 통과(EC-2)
    const accessErr = await requireAccountMutationAccess(locals, admin, userId)
    if (accessErr) return fail(403, { error: accessErr })

    // 마지막 남은 마스터(superadmin) 삭제 차단(Q4 확정, EC-3)
    const lastMasterErr = await requireNotLastSuperadmin(admin, userId)
    if (lastMasterErr) return fail(403, { error: lastMasterErr })

    const targetErr = await requireAdminTarget(admin, userId)
    if (targetErr) return fail(400, { error: targetErr })

    // auth.users 먼저 삭제 (실패 시 user_profiles 상태 변경 없이 롤백)
    let { error: deleteErr } = await admin.auth.admin.deleteUser(userId)
    // 문구 없는 500은 일시 장애일 수 있다 — 한 번 더 시도해서 성공하면 이력이 없던 계정이므로 그대로 완전 삭제로 진행한다
    if (deleteErr && !hasDbErrorMessage(deleteErr) && deleteErr.status === 500) {
      ;({ error: deleteErr } = await admin.auth.admin.deleteUser(userId))
    }
    if (deleteErr) {
      // 업무 이력(계약서 양식·대여 처리·쿠폰 배포·상담 답변 등)이 이 계정을 참조하면 DB가 삭제를 막는다 —
      // 이력은 그대로 보존하고 계정만 퇴직 처리(로그인 차단·역할 제거·익명화)한다. 그 밖의 오류(네트워크 등)는 기존처럼 실패.
      if (!isAuthDbDeleteError(deleteErr)) return fail(500, { error: deleteErr.message || 'auth 삭제 실패' })
      const retired = await retireAdminAccount(admin, userId)
      if (!retired.ok) return fail(500, { error: retired.error })
      await insertCmsAdminAuditLog(admin, {
        actorId: session.user.id,
        actionType: 'delete',
        targetUserId: userId,
        afterValue: { mode: 'retired', reason: 'history_preserved' },
      })
      return { success: true, retired: true }
    }

    // auth 삭제 성공 후 user_profiles 정리 (FK ON DELETE SET NULL이므로 admin_invite_tokens는 자동 처리)
    await admin.from('user_profiles').delete().eq('id', userId)

    await insertCmsAdminAuditLog(admin, {
      actorId: session.user.id,
      actionType: 'delete',
      targetUserId: userId,
    })

    return { success: true }
  },
}
