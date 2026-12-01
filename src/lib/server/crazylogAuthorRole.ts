import { env } from '$env/dynamic/private'
import { createClient } from '@supabase/supabase-js'
import { getSupabaseUrl } from '$lib/env/supabasePublic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * 크레이지로그 글 작성자의 cms_role 만 서버(service_role)로 읽는다 (2026-12-01).
 * 이유: user_profiles 의 읽기 정책은 "본인 행 + CMS 직원"뿐이라, 일반 방문자·비로그인 세션으로는 작성자의 역할을 읽을 수 없다 —
 *       읽지 못하면(null) 정화가 조용히 엄격으로 떨어져 "관리자 작성 글만 원본 HTML 표시" 정책이 방문자에게는 동작하지 않는다.
 * 안전: 컬럼은 cms_role 하나만, 조건은 작성자 id(UUID 형식 검사 후) 하나만 조회하고 값은 클라이언트로 내보내지 않는다(호출부가 정화 강도 판정에만 쓴다).
 *       키가 없거나 조회가 실패하거나 값이 문자열이 아니면 null(= 엄격 정화) — 실패할수록 안전한 쪽(fail-closed).
 */
export async function loadAuthorCmsRole(authorId: string): Promise<string | null> {
	const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY
	if (!serviceKey || !UUID.test(authorId)) return null
	try {
		const admin = createClient(getSupabaseUrl(), serviceKey)
		const { data, error } = await admin.from('user_profiles').select('cms_role').eq('id', authorId).maybeSingle()
		if (error) return null
		const role = (data as { cms_role?: unknown } | null)?.cms_role
		return typeof role === 'string' ? role : null
	} catch {
		return null
	}
}
