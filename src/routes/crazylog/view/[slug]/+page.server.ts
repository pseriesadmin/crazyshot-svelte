import type { Actions, PageServerLoad } from './$types'
import { resolveGrade } from '$lib/utils/membership'
import { canManagePost, canDeletePost } from '$lib/utils/crazylogPostPermissions'
import { sanitizeCrazylogBlocks } from '$lib/server/sanitizeCrazylogHtml'
import { canPublishRichCrazylogHtml } from '$lib/utils/crazylogRichHtml'
import { loadAuthorCmsRole } from '$lib/server/crazylogAuthorRole'
import { countPostView, loadTopViewedPosts } from '$lib/server/crazylogViews'

type PostRow = {
	id: string
	title: string
	log_type: string | null
	content_blocks: unknown
	keywords: string[] | null
	created_at: string
	user_id: string
	thumbnail_url: string | null
	status: string
	is_public: boolean | null
	allow_comments: boolean | null
	allow_scrap: boolean | null
	auto_source: boolean | null
	ccl: string | null
}
type ProfileRow = {
	id: string
	full_name: string | null
	cms_role: string | null
}
type CommentRow = {
	id: string
	post_id: string
	user_id: string | null
	author_name: string | null
	content: string
	created_at: string
}

function extractFirstImageUrl(blocks: unknown): string | null {
	if (!Array.isArray(blocks)) return null
	for (const block of blocks) {
		const b = block as Record<string, unknown>
		if (b.type === 'image' && Array.isArray(b.images) && b.images.length > 0) {
			const img = b.images[0] as { url?: string }
			if (img.url) return img.url
		}
	}
	return null
}

function extractYoutubeVideoId(blocks: unknown): string | null {
	if (!Array.isArray(blocks)) return null
	for (const block of blocks) {
		const b = block as Record<string, unknown>
		if (b.type === 'youtube' && typeof b.videoId === 'string' && b.videoId.trim()) {
			return b.videoId.trim()
		}
	}
	return null
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const load: PageServerLoad = async ({ locals, params }) => {
	const { session } = await locals.safeGetSession()

	let isAdmin = false
	let viewerRole: string | null = null
	let isLoggedIn = !!session
	let currentUser: { displayName: string; avatarUrl: string | null; membershipGrade: string | null; level: string } | null = null

	if (session) {
		const { data: profile } = await locals.supabase
			.from('user_profiles')
			.select('cms_role, full_name, membership_grade, credit_score, avatar_url')
			.eq('id', session.user.id)
			.maybeSingle()
		const profileData = profile as {
			cms_role: string | null
			full_name: string | null
			membership_grade: string | null
			credit_score: number | null
			avatar_url: string | null
		} | null
		isAdmin = !!profileData?.cms_role
		viewerRole = profileData?.cms_role ?? null

		const score = profileData?.credit_score ?? 0
		const level = score >= 85 ? 'LV.5' : score >= 70 ? 'LV.4' : score >= 50 ? 'LV.3' : score >= 30 ? 'LV.2' : 'LV.1'
		currentUser = {
			displayName: profileData?.full_name ?? '익명',
			avatarUrl:   profileData?.avatar_url ?? null, // 개인정보 화면 프로필 사진과 연동
			membershipGrade: resolveGrade(profileData?.membership_grade),
			level,
		}
	}

	const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
	if (!uuidPattern.test(params.slug)) {
		return { isAdmin, isLoggedIn, currentUser, postId: params.slug, postStatus: null, post: null, comments: [] }
	}

	const { data: rawPost } = await locals.supabase
		.from('user_posts')
		.select('id, title, log_type, content_blocks, keywords, created_at, user_id, thumbnail_url, status, is_public, allow_comments, allow_scrap, auto_source, ccl')
		.eq('id', params.slug)
		.maybeSingle()

	const postData = rawPost as PostRow | null
	if (!postData) {
		return { isAdmin, isLoggedIn, currentUser, postId: params.slug, postStatus: null, post: null, comments: [] }
	}

	// 작성자 이름 + 댓글 목록 병렬 조회
	const [profileResult, commentsResult, authorCmsRole] = await Promise.all([
		locals.supabase
			.from('user_profiles')
			.select('id, full_name, cms_role')
			.eq('id', postData.user_id)
			.maybeSingle(),
		locals.supabase
			.from('post_comments')
			.select('id, post_id, user_id, author_name, content, created_at')
			.eq('post_id', params.slug)
			.eq('is_public', true)
			.order('created_at', { ascending: true }),
		// 작성자의 cms_role — 방문자 세션으로는 RLS 때문에 읽을 수 없어 서버 전용 조회(컬럼 1개). 정화 강도 판정에만 쓰고 내보내지 않는다.
		loadAuthorCmsRole(postData.user_id),
	])

	const profileData = profileResult.data as ProfileRow | null
	const authorName = profileData?.full_name ?? '익명'

	const comments = ((commentsResult.data ?? []) as CommentRow[]).map(c => ({
		id:         c.id,
		authorName: c.author_name ?? '익명',
		content:    c.content,
		createdAt:  c.created_at,
		// 본인 댓글 여부(삭제 버튼 노출용) — user_id 자체는 클라이언트로 내려보내지 않는다
		isMine:     !!session && !!c.user_id && c.user_id === session.user.id,
	}))

	// YouTube videoId 파생
	const youtubeVideoId = extractYoutubeVideoId(postData.content_blocks)

	// thumbnail_url이 없으면: content_blocks 첫 이미지 → 유튜브 기본 썸네일 순으로 파생
	// 히어로가 본문 첫 이미지로 대체된 경우에만 그 URL을 알려 본문에서 중복 표시를 막는다
	const heroFromBody = postData.thumbnail_url ? null : extractFirstImageUrl(postData.content_blocks)
	const derivedThumbnail =
		postData.thumbnail_url ??
		heroFromBody ??
		(youtubeVideoId ? `https://img.youtube.com/vi/${youtubeVideoId}/maxresdefault.jpg` : null) ??
		null

	const post = {
		id:            postData.id,
		title:         postData.title,
		logType:       postData.log_type ?? '',
		// 본문 HTML은 {@html}로 출력되므로 허용 목록 기준으로 정화해서 내려보낸다(저장형 XSS 방지, 저장값은 그대로)
		// 작성자가 CMS 관리자(manager 이상)인 글만 이미지·배치·글자 스타일이 있는 확장 정화를 적용한다 — 작성자의 현재 역할 기준(강등되면 즉시 엄격 정화)
		contentBlocks: sanitizeCrazylogBlocks(postData.content_blocks, { rich: canPublishRichCrazylogHtml(authorCmsRole) }) as unknown[],
		keywords:      (postData.keywords ?? []) as string[],
		createdAt:     postData.created_at,
		author:        authorName,
		thumbnailUrl:  derivedThumbnail,
		heroFromBody,
		youtubeVideoId,
		status:        postData.status,
		isPublic:      postData.is_public !== false,
		// 작성자 옵션(2026-10-06): 스크랩 허용(꺼지면 본문 복사 방지)·자동출처(복사 시 출처 첨부+하단 출처 표시)·CCL(CC BY 표기)
		allowScrap:    postData.allow_scrap !== false,
		autoSource:    postData.auto_source === true,
		ccl:           postData.ccl ?? null,
		userId:        postData.user_id,
	}

	const currentUserId = session?.user.id ?? null
	const isOwner = !!currentUserId && currentUserId === postData.user_id

	// 글 관리 권한(2026-10-05): 수정·비공개 = 작성자 또는 모든 관리자 / 삭제 = 작성자 · 관리자 글은 모든 관리자 · 사용자 글은 매니저 이상.
	// 작성자 계정의 관리자 여부·역할값은 클라이언트로 내리지 않고 결과 플래그만 전달한다. 집행은 DB(RPC·트리거 #647).
	const permInput = { isOwner, viewerRole, authorIsAdmin: !!profileData?.cms_role }
	const canManage = canManagePost(permInput)
	const canDelete = canDeletePost(permInput)

	// 같은 분류에서 많이 본 로그 최대 10개(현재 글 제외).
	// ⛔ 조회수 +1 은 load 에서 하지 않는다 — 전역 data-sveltekit-preload-data="hover" 때문에 링크에 마우스만 올려도(봇·프리페치 포함) load 가 실행된다.
	//   집계는 화면이 실제로 열린 뒤 클라이언트가 보내는 form action(?/view)에서만 한다(아래 actions.view).
	const topViewed = await loadTopViewedPosts(locals.supabase, postData.log_type ?? '', postData.id)

	// 작성자가 댓글을 막은 글(allow_comments=false)이면 새 댓글 입력을 막는다(기존 댓글은 그대로 표시) — 집행은 DB 트리거 #648
	const allowComments = postData.allow_comments !== false

	return { isAdmin, isLoggedIn, isOwner, canManage, canDelete, allowComments, currentUser, postId: params.slug, postStatus: postData.status, post, comments, topViewed }
}


export const actions: Actions = {
	/** 상세 화면이 실제로 열린 뒤 클라이언트가 1회 호출 — 조회수 +1(게시·공개 글, 브라우저당 24시간 1회) */
	view: async ({ params, cookies, url }) => {
		if (!UUID_PATTERN.test(params.slug)) return { counted: false }
		await countPostView(cookies, params.slug, url.protocol === 'https:')
		return { counted: true }
	},
}
