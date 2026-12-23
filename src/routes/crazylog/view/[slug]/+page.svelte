<script lang="ts">
  import ImageLink from '$lib/components/common/ImageLink.svelte'
  import { buildPageTitle, buildPostMetaDescription } from '$lib/utils/pageMeta'
  import JsonLd from '$lib/components/common/JsonLd.svelte'
  import { buildArticleJsonLd, buildBreadcrumbJsonLd } from '$lib/utils/jsonLd'
  import { createDeleteSafetyToast } from '$lib/utils/deleteSafetyToast.svelte'
  import DeleteIconButton from '$lib/components/common/DeleteIconButton.svelte'
  import { supabase } from '$lib/services/supabase'
  import { csToast } from '$lib/utils/toast'
  import type { SupabaseClient } from '@supabase/supabase-js'
  import SeoHead from '$lib/components/common/SeoHead.svelte'
  import type { PageData } from './$types'
  import CrazylogWriteCard from '$lib/components/common/CrazylogWriteCard.svelte'
  import SubGnb from '$lib/components/common/SubGnb.svelte'
  import TopViewedLogs from '$lib/components/crazylog/TopViewedLogs.svelte'
  import { describePostActionError } from '$lib/utils/crazylogPostPermissions'
  import '$lib/styles/rich-content.css'
  import { imageBlockStyle } from '$lib/types/content-editor'

  interface Props { data: PageData }
  let { data }: Props = $props()

  // ⚠️ core-rules.md: $state(prop) 초기화 금지 — 이 라우트는 다른 /crazylog/view/[slug]로
  // SvelteKit 클라이언트 네비게이션(같은 라우트, 다른 slug)이 가능해 컴포넌트가 재마운트되지
  // 않고 data만 갱신될 수 있다. $derived로 매번 최신 data.post를 반영한다.
  const post = $derived(data.post)
  const YOUTUBE_VIDEO_ID = $derived(post?.youtubeVideoId ?? null)

  // 조회수 +1 — 화면이 실제로 열린 뒤(브라우저에서만) 서버 form action 에 글마다 1회 알린다. 마우스를 올려 미리 받아 둔 데이터(load)로는 올라가지 않는다.
  // 글 id 만 따로 뽑아($derived는 같은 값이면 알리지 않음) 댓글 등록·삭제 뒤 data 가 갱신돼도 같은 글에는 다시 보내지 않는다. 쿠키 중복 제외는 서버가 처리.
  const viewedPostId = $derived(data.postStatus === 'published' ? (data.post?.id ?? null) : null)
  let lastCountedId: string | null = null
  $effect(() => {
    const id = viewedPostId
    if (!id || id === lastCountedId) return
    lastCountedId = id
    void fetch(`/crazylog/view/${id}?/view`, {
      method: 'POST',
      body: new FormData(),
      headers: { 'x-sveltekit-action': 'true' },
    }).catch(() => { /* 조회수 집계 실패는 화면에 영향 없음 */ })
  })

  // ── 작성자 옵션 연결(2026-10-06) ───────────────────────────────────────────
  // 스크랩 허용 꺼짐 → 본문 복사·잘라내기·드래그 선택·우클릭(이미지 저장)을 막는다. 작성자·관리자(canManage)는 예외.
  //   ※ 화면 차원의 억제 장치라 소스 보기 등으로는 우회할 수 있다(본문은 공개 글이라 서버가 숨길 수 없음).
  // 자동출처 켜짐 → 본문을 복사하면 "출처: 작성자 · 글 주소"를 끝에 붙이고, 본문 아래에 출처 문구를 표시한다.
  const copyBlocked = $derived(!!post && post.allowScrap === false && !data.canManage)

  function blockWhenCopyDisabled(e: Event) {
    if (copyBlocked) e.preventDefault()
  }

  function onArticleCopy(e: ClipboardEvent) {
    if (copyBlocked) { e.preventDefault(); return }
    if (!post?.autoSource) return
    const text = window.getSelection()?.toString() ?? ''
    if (!text.trim()) return
    e.clipboardData?.setData('text/plain', `${text}\n\n출처: ${post.author} · ${window.location.href}`)
    e.preventDefault()
  }

  let showModal = $state(false)
  let liked    = $state(false)
  let showDeleteConfirm = $state(false)
  let adminBusy = $state(false)
  let adminError = $state<string | null>(null)

  // ── 작성자 '비공개' 콤보 버튼(2026-10-05): 켜짐=비공개(is_public=false) — 공개 목록·메인·검색에서 빠지고 본인·관리자만 봄.
  // 서버 data를 덮어쓰지 않고 글 id별 변경값만 따로 들고 있다($state(prop) 초기화 금지 규칙).
  let publicOverride = $state<Record<string, boolean>>({})
  let privacyBusy = $state(false)
  const isPublicNow = $derived(post ? (publicOverride[post.id] ?? post.isPublic) : true)

  async function togglePrivacy() {
    if (!post || privacyBusy) return
    privacyBusy = true
    const next = !isPublicNow
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { error } = await (supabase.rpc as any)('set_post_public', { p_id: post.id, p_public: next })
      if (error) throw new Error(error.message)
      publicOverride = { ...publicOverride, [post.id]: next }
      csToast.success(next ? '공개로 전환했습니다.' : '비공개로 전환했습니다.')
    } catch (e) {
      csToast.error(`처리하지 못했습니다.${e instanceof Error && e.message ? ` (${e.message})` : ''}`)
    } finally {
      privacyBusy = false
    }
  }

  function formatDate(iso: string): string {
    const d = new Date(iso)
    return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}`
  }

  function formatCommentDate(iso: string): string {
    const d = new Date(iso)
    const now = new Date()
    const diffMs = now.getTime() - d.getTime()
    const diffMin = Math.floor(diffMs / 60000)
    const month = d.getMonth() + 1
    const day = d.getDate()
    let rel: string
    if (diffMin < 1) {
      rel = '지금'
    } else if (diffMin < 60) {
      rel = `${diffMin}분전`
    } else if (diffMin < 60 * 24 * 30) {
      rel = `${Math.floor(diffMin / (60 * 24))}일전`
    } else {
      rel = `${Math.floor(diffMin / (60 * 24 * 30))}달전`
    }
    return `${month}/${day} ${rel}`
  }

  type TextBlock  = { type: 'text';  html: string }
  type ImageItem  = { url: string;   alt: string; isHead?: boolean; href?: string }
  type ImageBlock = { type: 'image'; layout: string; images: ImageItem[]; width?: number; align?: string }
  type YoutubeBlock = { type: 'youtube'; videoId: string; url?: string; width?: number; align?: string }
  type DividerBlock = { type: 'divider' }
  type Block = TextBlock | ImageBlock | YoutubeBlock | DividerBlock

  /** 유튜브 영상 ID는 11자 영숫자·-·_ 만 허용(DB 값이 임의 문자열이어도 iframe 주소가 바뀌지 않게). */
  function safeYoutubeId(id: unknown): string | null {
    return typeof id === 'string' && /^[\w-]{11}$/.test(id) ? id : null
  }

  function getBlocks(): Block[] {
    if (!post?.contentBlocks) return []
    return post.contentBlocks as Block[]
  }

  async function handleAdminStatus(status: string) {
    if (!data?.postId) return
    adminBusy = true
    adminError = null
    try {
      if (status === 'deleted' && data?.isOwner && !data?.isAdmin) {
        // 작성자 본인 삭제 — delete_own_post RPC
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { error } = await (supabase.rpc as any)('delete_own_post', { p_id: data.postId })
        if (error) throw new Error(error.message)
      } else {
        // 관리자 상태 변경 (보류/공개/삭제) — is_cms_user() 필요
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { error } = await (supabase.rpc as any)('update_post_status', {
          p_id: data.postId,
          p_status: status,
        })
        if (error) throw new Error(error.message)
      }

      showDeleteConfirm = false
      history.back()
    } catch (e) {
      adminError = describePostActionError(e instanceof Error ? e.message : undefined)
    } finally {
      adminBusy = false
    }
  }

  const PC_SVG = {
    backArrow:  'M19.8844 8.5707L1.5 8.57107M8.57107 1.5L1.5 8.57107L8.57107 15.6421',
    goArrow:    'M14.4996 0C15.3281 1.64973e-05 15.9996 0.671583 15.9996 1.5V11.5C15.9992 12.328 15.3278 13 14.4996 13C13.6717 12.9998 13.0001 12.3279 12.9996 11.5V5.12109L10.5602 7.56055L2.5602 15.5596C1.97438 16.1449 1.02473 16.1451 0.439102 15.5596C-0.146507 14.9739 -0.146228 14.0243 0.439102 13.4385L10.8776 3H4.49965C3.67171 2.99979 3.00014 2.32788 2.99965 1.5C2.99965 0.671704 3.6714 0.000212116 4.49965 0H14.4996Z',
    dots:       'M5.5 9.5C6.32843 9.5 7 10.1716 7 11C7 11.8284 6.32843 12.5 5.5 12.5C4.67157 12.5 4 11.8284 4 11C4 10.1716 4.67157 9.5 5.5 9.5ZM11 9.5C11.8284 9.5 12.5 10.1716 12.5 11C12.5 11.8284 11.8284 12.5 11 12.5C10.1716 12.5 9.5 11.8284 9.5 11C9.5 10.1716 10.1716 9.5 11 9.5ZM16.5 9.5C17.3284 9.5 18 10.1716 18 11C18 11.8284 17.3284 12.5 16.5 12.5C15.6716 12.5 15 11.8284 15 11C15 10.1716 15.6716 9.5 16.5 9.5Z',
    playTri:    'M65.6185 44.2601C69.7337 46.636 69.7337 52.5758 65.6185 54.9517L46.23 66.1457C42.1148 68.5216 36.9708 65.5517 36.9708 60.7999L36.9708 38.412C36.9708 33.6602 42.1148 30.6903 46.23 33.0662L65.6185 44.2601Z',
    playCircle: 'M100 50C100 94.1177 95.4249 100 50 100C5.88235 100 0 94.1177 0 50C0 4.57516 5.88235 0 50 0C95.4249 0 100 4.57516 100 50Z',
  }

  const MOB_SVG = {
    back:       'M16 6.00001H1M5.61549 1.00001L1 6.00001L5.61549 11',
    heart:      'M19.7556 0C24.6867 0 28 4.56312 28 8.82C28 17.4409 14.2489 24.5 14 24.5C13.7511 24.5 0 17.4409 0 8.82C0 4.56312 3.31333 0 8.24444 0C11.0756 0 12.9267 1.39344 14 2.61844C15.0733 1.39344 16.9244 0 19.7556 0Z',
    burgerTop:  'M18.5 14C19.1904 14 19.75 14.5596 19.75 15.25C19.75 15.9404 19.1904 16.5 18.5 16.5H1.5C0.809644 16.5 0.25 15.9404 0.25 15.25C0.25 14.5596 0.809644 14 1.5 14H18.5ZM18.5 0C19.1904 0 19.75 0.559644 19.75 1.25C19.75 1.94036 19.1904 2.5 18.5 2.5H1.5C0.809644 2.5 0.25 1.94036 0.25 1.25C0.25 0.559644 0.809644 0 1.5 0H18.5Z',
    burgerMid:  'M18.5 6.75C19.3284 6.75 20 7.42157 20 8.25C20 9.07843 19.3284 9.75 18.5 9.75H1.5C0.671573 9.75 0 9.07843 0 8.25C0 7.42157 0.671573 6.75 1.5 6.75H18.5Z',
    dots:       'M5.5 9.5C6.32843 9.5 7 10.1716 7 11C7 11.8284 6.32843 12.5 5.5 12.5C4.67157 12.5 4 11.8284 4 11C4 10.1716 4.67157 9.5 5.5 9.5ZM11 9.5C11.8284 9.5 12.5 10.1716 12.5 11C12.5 11.8284 11.8284 12.5 11 12.5C10.1716 12.5 9.5 11.8284 9.5 11C9.5 10.1716 10.1716 9.5 11 9.5ZM16.5 9.5C17.3284 9.5 18 10.1716 18 11C18 11.8284 17.3284 12.5 16.5 12.5C15.6716 12.5 15 11.8284 15 11C15 10.1716 15.6716 9.5 16.5 9.5Z',
    playTri:    'M65.6185 44.2601C69.7337 46.636 69.7337 52.5758 65.6185 54.9517L46.23 66.1457C42.1148 68.5216 36.9708 65.5517 36.9708 60.7999L36.9708 38.412C36.9708 33.6602 42.1148 30.6903 46.23 33.0662L65.6185 44.2601Z',
    playCircle: 'M100 50C100 94.1177 95.4249 100 50 100C5.88235 100 0 94.1177 0 50C0 4.57516 5.88235 0 50 0C95.4249 0 100 4.57516 100 50Z',
  }

  let writeCardVisible = $state(true)

  // ── 댓글 상태 ─────────────────────────────────────────
  type Comment = { id: string; authorName: string; content: string; createdAt: string; isMine?: boolean }
  let comments    = $state<Comment[]>((data.comments ?? []) as Comment[])
  // ⚠️ core-rules.md: $state(prop) 초기화 금지 — post와 동일한 이유(같은 라우트 내 다른
  // slug로 재마운트 없이 이동 가능)로 다른 글로 이동 시 댓글목록도 새로 반영되도록 동기화
  $effect(() => {
    comments = (data.comments ?? []) as Comment[]
  })
  let commentText = $state('')
  let commentBusy = $state(false)
  let commentError = $state<string | null>(null)

  // 본인 댓글 영구 삭제 — CMS "삭제 안전 토스트"(cms-uiux.md §0-10-B) 표준 재사용:
  // 1차 클릭 경고 토스트 + 무장 / 2차 클릭 삭제(delete_own_post_comment RPC, #580) → 성공·실패 토스트
  const commentDeleteSafety = createDeleteSafetyToast({
    successMessage: '댓글이 삭제됐습니다.',
    errorMessage: '댓글 삭제에 실패했습니다.',
  })
  function handleCommentDelete(id: string) {
    return commentDeleteSafety.handleAction(id, async () => {
      const { data: ok, error } = await (supabase as SupabaseClient).rpc('delete_own_post_comment', { p_comment_id: id })
      if (error) throw new Error(error.message)
      if (!ok) throw new Error('본인 댓글이 아니거나 이미 삭제된 댓글입니다.')
      comments = comments.filter((c) => c.id !== id)
      return true
    })
  }

  // 작성자가 댓글을 막은 글이면 입력·등록을 비활성화(2026-10-05) — 데이터가 없는 경우(글 없음 등)는 기존처럼 열림으로 취급
  const commentsOpen = $derived(data.allowComments !== false)

  async function handleCommentSubmit() {
    const content = commentText.trim()
    if (!content || commentBusy || !commentsOpen) return
    if (!data.isLoggedIn) { commentError = '댓글은 로그인 후 작성할 수 있습니다.'; return }
    commentBusy = true
    commentError = null
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: newId, error } = await (supabase as any).rpc('create_post_comment', {
        p_post_id: data.postId,
        p_content: content,
      })
      if (error) throw new Error(error.message)
      if (newId) {
        const now = new Date().toISOString()
        comments = [...comments, { id: newId, authorName: '나', content, createdAt: now, isMine: true }]
        commentText = ''
      }
    } catch (e) {
      commentError = e instanceof Error ? e.message : '댓글 등록 중 오류가 발생했습니다.'
    } finally {
      commentBusy = false
    }
  }

  function onCommentKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleCommentSubmit() }
  }
  // ─────────────────────────────────────────────────────

  $effect(() => {
    document.body.classList.add('crazylog-view')
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') showModal = false }
    document.addEventListener('keydown', onKey)

    let lastY = window.scrollY
    function onScroll() {
      const currentY = window.scrollY
      writeCardVisible = currentY <= lastY  // 다운스크롤(올라갈 때) = 노출, 업스크롤 = 숨김
      lastY = currentY
    }
    window.addEventListener('scroll', onScroll, { passive: true })

    return () => {
      document.body.classList.remove('crazylog-view')
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onScroll)
    }
  })
</script>

<!-- 구조화 데이터는 공개 발행 글에만 — 비공개·임시저장 글 제목이 검색용 데이터로 새지 않게 한다 -->
{#if post && data.postStatus === 'published' && post.isPublic}
  <SeoHead
    title={buildPageTitle(post.title, '크레이지로그')}
    description={buildPostMetaDescription(post.title, post.contentBlocks)}
    path={`/crazylog/view/${data.postId}`}
    image={post.thumbnailUrl}
    type="article"
  />
  <JsonLd
    data={[
      buildArticleJsonLd({
        title: post.title,
        path: `/crazylog/view/${data.postId}`,
        image: post.thumbnailUrl,
        datePublished: post.createdAt,
        keywords: post.keywords,
      }),
      buildBreadcrumbJsonLd([
        { name: '홈', path: '/' },
        { name: '크레이지로그', path: '/crazylog' },
        { name: post.title, path: `/crazylog/view/${data.postId}` },
      ]),
    ]}
  />
{/if}

<svelte:head>
  <title>{buildPageTitle(post?.title, '크레이지로그')}</title>
  {#if post && data.postStatus === 'published' && post.isPublic}
    <meta name="description" content={buildPostMetaDescription(post.title, post.contentBlocks)} />
  {/if}
  <style>
    body.crazylog-view .gnb-mobile-wrap { display: none !important; }
    @media (max-width: 1023px) {
      body.crazylog-view .site-footer { display: none !important; }
    }

    /* YouTube 영상 있을 때만 클릭 커서 */
    [data-name="Posts-eng"] [data-name="img"].d-hero--clickable,
    [data-name="Posts-eng"] [data-name="img"].m-hero--clickable { cursor: pointer; }

    /* 호버 다크 오버레이 — YouTube 있을 때만 */
    [data-name="Posts-eng"] [data-name="img"].d-hero--clickable::after,
    [data-name="Posts-eng"] [data-name="img"].m-hero--clickable::after {
      content: '';
      position: absolute;
      inset: 0;
      background: rgba(16,11,50,0);
      transition: background 0.4s ease;
      z-index: 1;
      pointer-events: none;
      border-radius: inherit;
    }
    [data-name="Posts-eng"] [data-name="img"].d-hero--clickable:hover::after,
    [data-name="Posts-eng"] [data-name="img"].m-hero--clickable:hover::after {
      background: rgba(16,11,50,0.35);
    }

    /* 호버 "▶ 영상 재생" 레이블 — YouTube 있을 때만 */
    [data-name="Posts-eng"] [data-name="img"].d-hero--clickable::before,
    [data-name="Posts-eng"] [data-name="img"].m-hero--clickable::before {
      content: '▶  영상 재생';
      position: absolute;
      bottom: 36px;
      left: 50%;
      transform: translateX(-50%) translateY(14px);
      background: rgba(16,11,50,0.76);
      backdrop-filter: blur(8px);
      -webkit-backdrop-filter: blur(8px);
      color: var(--cs-white);
      padding: 9px 26px;
      border-radius: 99px;
      border: 1px solid rgba(255,255,255,0.14);
      font-size: 13px;
      font-weight: 700;
      font-family: 'Noto Sans KR', sans-serif;
      letter-spacing: -0.3px;
      opacity: 0;
      transition: opacity 0.3s ease, transform 0.4s cubic-bezier(0.34,1.3,0.64,1);
      z-index: 3;
      white-space: nowrap;
      pointer-events: none;
    }
    [data-name="Posts-eng"] [data-name="img"].d-hero--clickable:hover::before,
    [data-name="Posts-eng"] [data-name="img"].m-hero--clickable:hover::before {
      opacity: 1;
      transform: translateX(-50%) translateY(0);
    }

    /* play 버튼 위치 · hover 애니메이션 */
    [data-name="Posts-eng"] [data-name="img"] .d-play-btn,
    [data-name="Posts-eng"] [data-name="img"] .m-play-btn {
      position: absolute;
      top: 50%;
      left: 50%;
      z-index: 2;
      transform: translate(-50%, -50%) scale(1);
      transition: transform 0.4s cubic-bezier(0.34,1.56,0.64,1), filter 0.4s ease;
    }
    [data-name="Posts-eng"] [data-name="img"].d-hero--clickable:hover .d-play-btn,
    [data-name="Posts-eng"] [data-name="img"].m-hero--clickable:hover .m-play-btn {
      transform: translate(-50%, -50%) scale(1.4);
      filter: drop-shadow(0 0 32px rgba(255,53,53,0.9)) drop-shadow(0 0 12px rgba(59,47,138,0.55));
    }

    /* play 버튼 펄스 애니메이션 */
    [data-name="Posts-eng"] [data-name="img"] .d-play-btn::after,
    [data-name="Posts-eng"] [data-name="img"] .m-play-btn::after {
      content: '';
      position: absolute;
      inset: -10px;
      border-radius: 50%;
      border: 2px solid rgba(255,53,53,0.38);
      animation: cs-hero-pulse 2.8s ease-in-out infinite;
      pointer-events: none;
    }
    @keyframes cs-hero-pulse {
      0%, 100% { transform: scale(0.86); opacity: 0; }
      50%       { transform: scale(1.12); opacity: 1; }
    }
    [data-name="Posts-eng"] [data-name="img"].d-hero--clickable:hover .d-play-btn::after,
    [data-name="Posts-eng"] [data-name="img"].m-hero--clickable:hover .m-play-btn::after {
      animation: none;
      opacity: 0;
    }

    /* YouTube 배지 — YouTube 있을 때만 */
    [data-name="Posts-eng"] [data-name="img"].d-hero--clickable > div:first-child::after,
    [data-name="Posts-eng"] [data-name="img"].m-hero--clickable > div:first-child::after {
      content: 'YouTube';
      position: absolute;
      top: 16px;
      right: 16px;
      display: flex;
      align-items: center;
      gap: 5px;
      background: rgba(16,11,50,0.72);
      backdrop-filter: blur(6px);
      -webkit-backdrop-filter: blur(6px);
      color: #fff;
      font-size: 11px;
      font-weight: 700;
      font-family: 'Noto Sans KR', sans-serif;
      letter-spacing: 0.3px;
      padding: 5px 10px 5px 8px;
      border-radius: 99px;
      border: 1px solid rgba(255,255,255,0.12);
      opacity: 0;
      transform: translateY(-4px);
      transition: opacity 0.3s ease, transform 0.3s ease;
      z-index: 3;
      pointer-events: none;
    }
    [data-name="Posts-eng"] [data-name="img"].d-hero--clickable:hover > div:first-child::after,
    [data-name="Posts-eng"] [data-name="img"].m-hero--clickable:hover > div:first-child::after {
      opacity: 1;
      transform: translateY(0);
    }
  </style>
</svelte:head>

<!-- ══════════════════════════════════
     PC LAYOUT (≥ 1024px)
══════════════════════════════════ -->
<div class="d-view">
  <!-- PC sub-GNB — §13-2 sub-gnb_navi_b (cart 정본, GNB 있음 → sticky top GNB 높이) -->
  <header class="sub-gnb-b">
    <div class="sub-gnb-b-inner">
      <button type="button" class="sub-gnb-b-pill" onclick={() => history.back()} aria-label="뒤로 가기">
        <div class="sub-gnb-b-pill-left">
          <svg class="sub-gnb-b-arrow" viewBox="0 0 21.3844 17.1421" fill="none" aria-hidden="true">
            <path d={PC_SVG.backArrow} stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          <span class="sub-gnb-b-back">Back</span>
        </div>
        <span class="sub-gnb-b-title sub-gnb-b-title--kr">{post?.logType ?? ''}</span>
      </button>
    </div>
  </header>

  <div class="d-body">

    <!-- PostsEng (본문 카드) -->
    <div class="d-posts-eng" data-name="Posts-eng">
      <!-- Img() -->
      <div
        class="d-hero"
        class:d-hero--clickable={!!YOUTUBE_VIDEO_ID}
        data-name="img"
        onclick={() => YOUTUBE_VIDEO_ID && (showModal = true)}
        role={YOUTUBE_VIDEO_ID ? 'button' : undefined}
        tabindex={YOUTUBE_VIDEO_ID ? 0 : undefined}
        onkeydown={(e) => YOUTUBE_VIDEO_ID && e.key === 'Enter' && (showModal = true)}
        aria-label={YOUTUBE_VIDEO_ID ? '영상 재생' : undefined}
      >
        <!-- first child (background layer) — YouTube badge target -->
        <div class="d-hero-img-wrap">
          <img
            src={post?.thumbnailUrl ?? '/crazylog/content-hero-desktop.png'}
            alt={post?.title ?? '포스트 썸네일'}
            loading="eager"
            class="d-hero-img"
          />
        </div>
        <!-- last child (play button) — YouTube 영상 있을 때만 표시 -->
        {#if YOUTUBE_VIDEO_ID}
          <div class="d-play-btn" aria-hidden="true">
            <svg width="100" height="100" viewBox="0 0 100 100" fill="none">
              <defs>
                <linearGradient id="d-play-grad" x1="0" y1="0" x2="100" y2="100" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stop-color="#3B2F8A"/>
                  <stop offset="100%" stop-color="#FF3535"/>
                </linearGradient>
              </defs>
              <path d={PC_SVG.playCircle} fill="url(#d-play-grad)"/>
              <path d={PC_SVG.playTri} fill="white"/>
            </svg>
          </div>
        {/if}
      </div>

      <!-- Writing() -->
      <div class="d-writing">
        <div class="d-author-row">
          <p class="d-author">{post?.author ?? ''} • {post ? formatDate(post.createdAt) : ''}</p>
          {#if data.canManage}
            <button type="button" class="priv-btn" class:priv-btn-on={!isPublicNow} aria-pressed={!isPublicNow}
              disabled={privacyBusy} onclick={togglePrivacy}>비공개</button>
          {/if}
        </div>
        <h1 class="d-title">{post?.title ?? ''}</h1>

        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div class="d-article rc-content" class:no-copy={copyBlocked} oncopy={onArticleCopy} oncut={blockWhenCopyDisabled} oncontextmenu={blockWhenCopyDisabled} ondragstart={blockWhenCopyDisabled}>
          {#each getBlocks() as block}
            {#if block.type === 'text'}
              <!-- eslint-disable-next-line svelte/no-at-html-tags -->
              {@html block.html}
            {:else if block.type === 'image'}
              <div class="d-content-images d-content-images--{block.layout}" style={imageBlockStyle(block.width, block.align)}>
                {#each block.images.filter(img => !img.isHead && img.url !== post?.heroFromBody) as img}
                  <ImageLink href={img.href} label={img.alt}><img src={img.url} alt={img.alt} loading="lazy" class="d-content-img" /></ImageLink>
                {/each}
              </div>
            {:else if block.type === 'youtube' && safeYoutubeId(block.videoId)}
              <div class="rc-youtube" style={imageBlockStyle(block.width, block.align)}>
                <iframe src="https://www.youtube.com/embed/{safeYoutubeId(block.videoId)}?rel=0" title="유튜브 동영상" loading="lazy" allow="encrypted-media; picture-in-picture" allowfullscreen></iframe>
              </div>
            {:else if block.type === 'divider'}
              <hr />
            {/if}
          {/each}
          {#if !post}
            <p class="d-article-empty">포스트를 불러올 수 없습니다.</p>
          {/if}
        </div>

        {#if post?.keywords && post.keywords.length > 0}
          <div class="d-tags">
            {#each post.keywords as kw}
              <span class="d-tag">#{kw}</span>
            {/each}
          </div>
        {/if}

        {#if post?.autoSource || post?.ccl}
          <div class="d-license">
            {#if post.autoSource}
              <p>출처: {post.author} · 크레이지샷 크레이지로그</p>
            {/if}
            {#if post.ccl}
              <p>CC BY(저작자표시) — 출처를 밝히면 자유롭게 이용할 수 있어요. <a href="https://creativecommons.org/licenses/by/4.0/deed.ko" target="_blank" rel="noopener noreferrer">라이선스 보기</a></p>
            {/if}
          </div>
        {/if}
      </div>
    </div>

    <!-- 3. Comments -->
    <div class="d-comments">

      <!-- Title bar -->
      <div class="d-comments-bar">
        <span class="d-comments-label">댓글</span>
        <span class="d-comments-count">{String(comments.length).padStart(2, '0')}</span>
      </div>

      <!-- 댓글 목록 -->
      <div class="d-comments-list">
        {#each comments as c (c.id)}
          <div class="d-comment-item">
            <div class="d-comment-meta">
              <span class="d-comment-author">{c.authorName}</span>
              <span class="d-comment-date">{formatCommentDate(c.createdAt)}</span>
              {#if c.isMine}
                <DeleteIconButton
                  ariaLabel="내 댓글 삭제"
                  confirming={commentDeleteSafety.pendingKey === c.id}
                  disabled={commentDeleteSafety.busyKey === c.id}
                  onclick={() => handleCommentDelete(c.id)}
                />
              {/if}
            </div>
            <span class="d-comment-content">{c.content}</span>
          </div>
        {/each}
        {#if commentError}
          <p class="d-comment-error" role="alert">{commentError}</p>
        {/if}
      </div><!-- /d-comments-list -->

      <!-- Comment input form -->
      <div class="d-comment-form">
        <input
          class="d-comment-input"
          type="text"
          placeholder={!commentsOpen ? '작성자가 댓글을 허용하지 않은 글입니다.' : data.isLoggedIn ? '후기 입력...' : '로그인 후 댓글을 작성할 수 있습니다.'}
          aria-label="후기 입력"
          value={commentText}
          oninput={(e) => { commentText = (e.target as HTMLInputElement).value }}
          onkeydown={onCommentKeydown}
          disabled={commentBusy || !data.isLoggedIn || !commentsOpen}
        />
        <button class="d-comment-send" aria-label="등록"
          onclick={handleCommentSubmit}
          disabled={commentBusy || !data.isLoggedIn || !commentsOpen}>
          <svg width="17" height="12" viewBox="0 0 17 12" fill="none">
            <path d="M16 6.00001H1M5.61549 1.00001L1 6.00001L5.61549 11" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>
      </div>

    </div><!-- /d-comments -->

    <!-- 같은 분류에서 많이 본 로그(최대 10개) — PC -->
    <div class="d-top-viewed"><TopViewedLogs posts={data.topViewed ?? []} /></div>

  </div>
</div>

<!-- ══════════════════════════════════
     MOBILE LAYOUT (< 1024px)
══════════════════════════════════ -->
<div class="m-view">

  <!-- sub-GNB — SubGnb.svelte 표준(cart·search와 동일, noGnbOffset). 768px 미만은 모바일 알약, 768~1023px은 PC 알약(1024px 이상은 위 d-view의 sub-gnb-b) -->
  <SubGnb title={post?.logType ?? ''} titleLocale="kr" noGnbOffset />

  <!-- 2. Body: pt-[50px] -->
  <div class="m-body">

    <!-- PostsEng — bg-white rounded-tl-[50px] rounded-tr-[50px] -->
    <div class="m-posts-eng" data-name="Posts-eng">

      <!-- Img() — h-[450px], play button centered -->
      <div
        class="m-hero"
        class:m-hero--clickable={!!YOUTUBE_VIDEO_ID}
        data-name="img"
        onclick={() => YOUTUBE_VIDEO_ID && (showModal = true)}
        role={YOUTUBE_VIDEO_ID ? 'button' : undefined}
        tabindex={YOUTUBE_VIDEO_ID ? 0 : undefined}
        onkeydown={(e) => YOUTUBE_VIDEO_ID && e.key === 'Enter' && (showModal = true)}
        aria-label={YOUTUBE_VIDEO_ID ? '영상 재생' : undefined}
      >
        <!-- first child: image wrapper (YouTube badge target) -->
        <div class="m-hero-img-wrap">
          <img
            src={post?.thumbnailUrl ?? '/crazylog/content-hero.png'}
            alt={post?.title ?? '포스트 썸네일'}
            loading="eager"
            class="m-hero-img"
          />
        </div>
        <!-- last child: play button — YouTube 영상 있을 때만 표시 -->
        {#if YOUTUBE_VIDEO_ID}
          <div class="m-play-btn" aria-hidden="true">
            <svg width="100" height="100" viewBox="0 0 100 100" fill="none">
              <defs>
                <linearGradient id="m-play-grad" x1="0" y1="0" x2="100" y2="100" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stop-color="#3B2F8A"/>
                  <stop offset="100%" stop-color="#FF3535"/>
                </linearGradient>
              </defs>
              <path d={MOB_SVG.playCircle} fill="url(#m-play-grad)"/>
              <path d={MOB_SVG.playTri} fill="white"/>
            </svg>
          </div>
        {/if}
      </div>

      <!-- Writing(): pb-[100px] pt-[50px] px-[25px] gap-[30px] -->
      <div class="m-writing">

        <!-- Frame2: author + wish -->
        <div class="m-frame2">
          <div class="m-author">
            <span>{post?.author ?? ''} </span><span>• {post ? formatDate(post.createdAt) : ''}</span>
          </div>
          {#if data.canManage}
            <button type="button" class="priv-btn priv-btn-m" class:priv-btn-on={!isPublicNow} aria-pressed={!isPublicNow}
              disabled={privacyBusy} onclick={togglePrivacy}>비공개</button>
          {/if}
          <button
            class="m-wish"
            onclick={() => liked = !liked}
            aria-label={liked ? '좋아요 취소' : '좋아요'}
            aria-pressed={liked}
          >
            <div class="m-wish-icon" aria-hidden="true">
              {#if !liked}
                <svg class="m-wish-svg" fill="none" viewBox="0 0 28 24.5" preserveAspectRatio="none">
                  <path d={MOB_SVG.heart} fill="#AAAAAA"/>
                </svg>
                <span class="m-wish-count m-wish-count-off">0</span>
              {:else}
                <svg class="m-wish-svg" fill="none" viewBox="0 0 28 24.5" preserveAspectRatio="none">
                  <path d={MOB_SVG.heart} fill="#553FE0"/>
                </svg>
                <span class="m-wish-count m-wish-count-on">3</span>
              {/if}
            </div>
          </button>
        </div>

        <!-- Title -->
        <h1 class="m-title">{post?.title ?? ''}</h1>

        <!-- Body -->
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div class="m-article rc-content" class:no-copy={copyBlocked} oncopy={onArticleCopy} oncut={blockWhenCopyDisabled} oncontextmenu={blockWhenCopyDisabled} ondragstart={blockWhenCopyDisabled}>
          {#each getBlocks() as block}
            {#if block.type === 'text'}
              {@html block.html}
            {:else if block.type === 'image'}
              <div class="article-images article-images--{block.layout}" style={imageBlockStyle(block.width, block.align)}>
                {#each block.images.filter(img => !img.isHead && img.url !== post?.heroFromBody) as img}
                  <ImageLink href={img.href} label={img.alt}><img src={img.url} alt={img.alt} loading="lazy" class="m-article-img" /></ImageLink>
                {/each}
              </div>
            {:else if block.type === 'youtube' && safeYoutubeId(block.videoId)}
              <div class="rc-youtube" style={imageBlockStyle(block.width, block.align)}>
                <iframe src="https://www.youtube.com/embed/{safeYoutubeId(block.videoId)}?rel=0" title="유튜브 동영상" loading="lazy" allow="encrypted-media; picture-in-picture" allowfullscreen></iframe>
              </div>
            {:else if block.type === 'divider'}
              <hr />
            {/if}
          {/each}
        </div>

        {#if post?.keywords && post.keywords.length > 0}
          <div class="m-tags">
            {#each post.keywords as kw}
              <span class="m-tag">#{kw}</span>
            {/each}
          </div>
        {/if}

        {#if post?.autoSource || post?.ccl}
          <div class="m-license">
            {#if post.autoSource}
              <p>출처: {post.author} · 크레이지샷 크레이지로그</p>
            {/if}
            {#if post.ccl}
              <p>CC BY(저작자표시) — 출처를 밝히면 자유롭게 이용할 수 있어요. <a href="https://creativecommons.org/licenses/by/4.0/deed.ko" target="_blank" rel="noopener noreferrer">라이선스 보기</a></p>
            {/if}
          </div>
        {/if}

      </div>

    </div><!-- /m-posts-eng -->

    <!-- 후기 div — w-[390px] px-[25px] pb-[100px] on #ecebf4 background -->
    <div class="m-huri">

      <!-- 댓글 title bar: flex justify-between -->
      <div class="m-huri-bar">
        <span class="m-huri-label">댓글</span>
        <span class="m-huri-count">{String(comments.length).padStart(2, '0')}</span>
      </div>

      <!-- Frame1: gap-[30px] pb-[50px] -->
      <div class="m-frame1">
        {#each comments as c (c.id)}
          <div class="m-comment-item">
            <div class="m-comment-meta">
              <span class="m-comment-author">{c.authorName}</span>
              <span class="m-comment-date">{formatCommentDate(c.createdAt)}</span>
              {#if c.isMine}
                <DeleteIconButton
                  ariaLabel="내 댓글 삭제"
                  confirming={commentDeleteSafety.pendingKey === c.id}
                  disabled={commentDeleteSafety.busyKey === c.id}
                  onclick={() => handleCommentDelete(c.id)}
                />
              {/if}
            </div>
            <span class="m-comment-content">{c.content}</span>
          </div>
        {/each}
        {#if commentError}
          <p class="m-comment-error" role="alert">{commentError}</p>
        {/if}
      </div><!-- /m-frame1 -->

      <!-- Component: comment input form -->
      <div class="m-comment-form">
        <input
          class="m-comment-input"
          type="text"
          placeholder={commentsOpen ? '후기를 등록해 주세요.' : '작성자가 댓글을 허용하지 않은 글입니다.'}
          aria-label="후기 입력"
          value={commentText}
          oninput={(e) => { commentText = (e.target as HTMLInputElement).value }}
          onkeydown={onCommentKeydown}
          disabled={commentBusy || !data.isLoggedIn || !commentsOpen}
        />
        <button class="m-send-btn" aria-label="등록"
          onclick={handleCommentSubmit}
          disabled={commentBusy || !data.isLoggedIn || !commentsOpen}>
          <div style="transform: rotate(90deg); display:flex; align-items:center; justify-content:center; width:15px; height:10px;">
            <svg width="17" height="12" viewBox="0 0 17 12" fill="none" style="width:17px;height:12px;">
              <path d={MOB_SVG.back} stroke="#100B32" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </div>
        </button>
      </div>

    </div><!-- /m-huri -->

    <!-- 같은 분류에서 많이 본 로그(최대 10개) — 모바일 -->
    <div class="m-top-viewed"><TopViewedLogs posts={data.topViewed ?? []} /></div>

  </div><!-- /m-body -->

</div><!-- /m-view -->

<!-- ══════════════════════════════════
     ADMIN: 삭제 확인 모달
══════════════════════════════════ -->
{#if showDeleteConfirm}
  <div class="yt-overlay" onclick={() => showDeleteConfirm = false} role="presentation">
    <div class="admin-confirm-dialog" onclick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="포스트 삭제 확인">
      <p class="admin-confirm-msg">이 포스트를 삭제하시겠습니까?</p>
      <p class="admin-confirm-sub">삭제된 포스트는 복구할 수 없습니다.</p>
      {#if adminError}
        <p class="admin-confirm-error" role="alert">{adminError}</p>
      {/if}
      <div class="admin-confirm-actions">
        <button class="admin-btn admin-btn-hold" onclick={() => showDeleteConfirm = false} disabled={adminBusy}>취소</button>
        <button class="admin-btn admin-btn-delete" onclick={() => handleAdminStatus('deleted')} disabled={adminBusy}>
          {adminBusy ? '처리 중...' : '삭제'}
        </button>
      </div>
    </div>
  </div>
{/if}

<!-- ══════════════════════════════════
     YOUTUBE MODAL
══════════════════════════════════ -->
{#if showModal}
  <div class="yt-overlay" onclick={() => showModal = false} role="presentation">
    <div class="yt-dialog" onclick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="경복궁 한복 체험 영상">
      <button class="yt-close" onclick={() => showModal = false}>
        <span>닫기</span>
        <span class="yt-close-x">✕</span>
      </button>
      <div class="yt-player">
        <iframe
          src="https://www.youtube.com/embed/{YOUTUBE_VIDEO_ID}?autoplay=1&rel=0&modestbranding=1&color=white"
          title="Gyeongbokgung Hanbok Experience · K-Trail log"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
          allowfullscreen
        ></iframe>
      </div>
      <div class="yt-caption">
        <svg width="16" height="11" viewBox="0 0 16 11" fill="none">
          <rect width="16" height="11" rx="2.5" fill="#FF3535"/>
          <path d="M6.5 3L10.5 5.5L6.5 8V3Z" fill="white"/>
        </svg>
        <p>경복궁 한복 체험 · K-Trail log</p>
      </div>
    </div>
  </div>
{/if}

<!-- ══════════════════════════════════
     FLOATING WRITE CARD
══════════════════════════════════ -->
<CrazylogWriteCard
  currentUser={data.currentUser}
  isLoggedIn={data.isLoggedIn}
  visible={writeCardVisible}
  postId={data.postId}
  canEdit={data.canManage ?? false}
  canDelete={data.canDelete ?? false}
  deleteBusy={adminBusy}
  onDelete={() => showDeleteConfirm = true}
/>

<style>
  /* ══ 레이아웃 분기 (1024px) ════════════════════════ */
  .d-view { display: none; }
  .m-view { display: block; }
  @media (min-width: 1024px) {
    .d-view { display: block; }
    .m-view { display: none; }
  }

  /* ══════════════════════════════════
     PC
  ══════════════════════════════════ */
  .d-view {
    background: var(--cs-lilac);
    min-height: 100dvh; /* 100vh 툴바 재계산 잔떨림 방지 — 되돌리지 말 것(front-uiux §19) */
  }

  /* §13-2 sub-gnb_navi_b — cart/+page.svelte 정본 (sub-only: main GNB 미렌더) */
  .sub-gnb-b {
    position: sticky;
    top: 0;
    z-index: 50;
    background: transparent;
    border-bottom: none;
    width: 100%;
  }
  .sub-gnb-b-inner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 30px;
    width: 100%;
    max-width: var(--layout-pc-max);
    margin: 0 auto;
    padding: 20px var(--layout-pc-pad);
    flex-wrap: nowrap;
    box-sizing: border-box;
  }
  .sub-gnb-b-pill {
    background: rgba(225, 222, 243, 0.4);
    border: none;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 14px 40px;
    border-radius: var(--radius-lg);
    width: 100%;
    max-width: none;
    min-width: 0;
    min-height: 43px;
    flex: 1 1 auto;
    box-sizing: border-box;
    color: var(--cs-text);
    transition: background 0.2s;
  }
  .sub-gnb-b-pill:hover { background: rgba(225, 222, 243, 0.85); }
  .sub-gnb-b-pill-left {
    display: flex;
    align-items: center;
    gap: 9px;
    min-width: 0;
  }
  .sub-gnb-b-arrow {
    width: 11px;
    height: 9px;
    flex-shrink: 0;
  }
  .sub-gnb-b-back {
    font: var(--text-pc-body-14);
    color: var(--cs-text);
    white-space: nowrap;
  }
  .sub-gnb-b-title {
    font: var(--text-pc-menu-en-20);
    font-size: 18px;
    color: var(--cs-text);
    flex-shrink: 0;
    white-space: nowrap;
  }
  .sub-gnb-b-title--kr {
    font: var(--text-pc-menu-kr-20);
    font-size: 18px;
  }

  @media (max-width: 1024px) {
    .sub-gnb-b-inner {
      padding: 16px var(--layout-tab-pad);
      gap: 20px;
    }
    .sub-gnb-b-pill {
      padding: 14px 28px;
      min-height: 56px;
    }
  }

  .d-body {
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 50px 40px;
    gap: 50px;
  }

  /* PostsEng */
  .d-posts-eng {
    background: var(--cs-white);
    border-radius: 30px;
    overflow: hidden;
    width: 100%;
    max-width: 1240px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .d-hero {
    position: relative;
    aspect-ratio: 5 / 3;
    min-height: 480px;
    max-height: 960px;
    width: 100%;
    overflow: hidden;
    cursor: pointer;
  }
  .d-hero-img-wrap {
    position: absolute;
    inset: 0;
    overflow: hidden;
  }
  .d-hero-img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    object-position: center;
    display: block;
  }
  .d-play-btn {
    width: 100px;
    height: 100px;
    flex-shrink: 0;
  }

  .d-writing {
    padding: 50px;
    display: flex;
    flex-direction: column;
    gap: 30px;
  }
  /* 글꼴 토큰 PC↔모바일 짝 (2026-09-29, 기준 비율 ≈0.88 · 제목은 app.css 문서화된 짝 pc-ad-kr-35↔m-ad-kr-24):
       제목 35↔24 · 작성자·날짜 16↔14(700) · 본문 16↔14(500) · 태그 14↔11 · 댓글 작성자 14↔12 · 댓글 날짜 12↔11 · 댓글 내용 16↔14 */
  /* 작성자 줄 + 비공개 콤보 버튼(우측 끝, 2026-10-05) — front-uiux §16 (비선택=lilac 면 / 선택=purple 채움, 터치 타겟 44px) */
  .d-author-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .priv-btn {
    padding: 9px 16px;
    border: none;
    border-radius: var(--radius-xl, 30px);
    background: var(--cs-lilac);
    color: var(--cs-text);
    font-size: 13px;
    font-weight: 700;
    min-height: 44px;
    flex-shrink: 0;
    cursor: pointer;
    transition: background 0.15s;
  }
  .priv-btn:hover:not(:disabled) { background: var(--cs-purple-op10); }
  .priv-btn-on { background: var(--cs-purple); color: #fff; }
  .priv-btn-on:hover:not(:disabled) { background: var(--cs-purple-light, #553FE0); }
  .priv-btn:disabled { opacity: 0.5; cursor: not-allowed; }
  .priv-btn-m { padding: 8px 12px; font-size: 12px; margin-left: auto; margin-right: 12px; }
  .d-author {
    font: var(--text-pc-title-16);   /* 16px / 700 (모바일 --text-m-script-14B 짝) */
    color: var(--cs-text-mid);
    margin: 0;
  }
  .d-title {
    font: var(--text-pc-ad-kr-35);   /* 35px / 700 (모바일 --text-m-ad-kr-24 짝) */
    color: var(--cs-text);
    margin: 0;
  }
  /* 본문 글꼴은 컨테이너에 직접 지정(2026-09-29, B안: 본문 보통 굵기 · 강조만 굵게) — 모바일 .m-article와 같은 이유로
     {@html} 주입 본문에는 스코프된 `.d-article p` 규칙이 적용되지 않았다 → 컨테이너 상속 + :global 보강 */
  .d-article {
    display: flex;
    flex-direction: column;
    gap: 16px;
    font: var(--text-m-body-16L);    /* 16px / 500 */
    line-height: 1.8;
    color: var(--cs-text-dark);
  }
  .d-article :global(p),
  .d-article :global(li),
  .d-article :global(span) {
    margin: 0;
    font: inherit;
    line-height: inherit;
    color: inherit;
  }
  .d-article :global(strong),
  .d-article :global(b) { font-weight: 700; }
  .d-section-title {
    font-size: 25px;
    font-weight: 900;
    font-family: 'Noto Sans KR', sans-serif;
    color: var(--cs-text);
    margin: 8px 0 0;
  }

  /* 이미지 블록 */
  .d-content-images {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    justify-content: center;
    width: 100%;
  }
  .d-content-img {
    max-width: 100%;
    height: auto;
    border-radius: var(--radius-md);
    display: block;
  }
  .d-content-images--individual .d-content-img {
    width: 100%;
  }
  .d-content-images--collage .d-content-img {
    flex: 1 1 45%;
    object-fit: cover;
    max-height: 400px;
  }
  /* 슬라이드: 편집 화면(.rc-images--slide)과 같은 가로 스크롤 스트립 */
  .d-content-images--slide {
    flex-wrap: nowrap;
    overflow-x: auto;
    justify-content: flex-start;
    scroll-snap-type: x mandatory;
  }
  .d-content-images--slide .d-content-img {
    flex: 0 0 85%;
    width: 85%;
    scroll-snap-align: center;
  }

  /* 태그 */
  .d-tags {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    padding-top: 8px;
  }
  .d-tag {
    font: var(--text-pc-body-14);
    font-weight: 700;
    color: var(--cs-purple);
    background: var(--cs-purple-op10);
    padding: 4px 12px;
    border-radius: var(--radius-full);
  }

  /* 출처·CCL 표기 */
  .d-license { display: flex; flex-direction: column; gap: 4px; padding-top: 12px; }
  .d-license p { margin: 0; font: var(--text-pc-script-12); color: var(--cs-text-mid); }
  .d-license a { color: var(--cs-purple); text-decoration: underline; }

  /* 스크랩 허용 꺼짐 — 본문 선택·복사·이미지 저장 억제(작성자·관리자는 적용 안 됨) */
  .no-copy { user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
  .no-copy :global(img) { -webkit-user-drag: none; user-drag: none; }

  /* 3. Comments */
  .d-comments {
    display: flex;
    flex-direction: column;
    gap: 20px;
    width: 100%;
    max-width: 1240px;
  }
  .d-comments-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 20px 40px;
  }
  .d-comments-label,
  .d-comments-count {
    font: var(--text-pc-title-18);
    color: var(--cs-text);
  }
  .d-comments-list {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .d-review-card {
    background: var(--cs-white);
    border-radius: 20px;
    overflow: hidden;
  }
  .d-review-header {
    background: var(--cs-purple-op10);
    padding: 16px 40px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 20px;
  }
  .d-review-title {
    font: var(--text-pc-body-14);
    color: var(--cs-text);
    margin: 0;
  }
  .d-review-date {
    font: var(--text-pc-script-12);
    color: var(--cs-text-mid);
    margin: 0;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .d-review-body {
    padding: 20px 40px;
  }
  .d-review-body p {
    font: var(--text-pc-body-14);
    font-weight: 400;
    color: var(--cs-text-dark);
    margin: 0;
    line-height: 1.7;
  }
  .d-comment-form {
    display: flex;
    align-items: center;
    gap: 12px;
    background: var(--cs-white);
    border-radius: 20px;
    padding: 16px 20px 16px 40px;
  }
  .d-comment-input {
    flex: 1;
    background: transparent;
    border: none;
    outline: none;
    font: var(--text-pc-body-14);
    font-weight: 400;
    color: var(--cs-text);
  }
  .d-comment-input::placeholder {
    color: var(--cs-text-light);
  }
  .d-comment-send {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    height: 44px;
    flex-shrink: 0;
    background: var(--cs-purple-op10);
    border: none;
    border-radius: 50%;
    cursor: pointer;
    transition: background 0.15s;
    transform: rotate(-45deg);
  }
  .d-comment-send:hover {
    background: var(--cs-purple);
  }
  .d-comment-send:disabled { opacity: 0.45; cursor: not-allowed; }
  .d-comment-input:disabled { opacity: 0.6; cursor: not-allowed; }

  .d-comment-item {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 16px 24px;
    /* 댓글 항목 하단 구분선 제거(요청 2026-09-29) → 카드형 배경: purple-10(--cs-purple-op10), 반경 = 지침 card 중 PC 30px */
    background: color-mix(in srgb, var(--cs-purple-op10) 50%, transparent);   /* purple-10 알파 50% */
    border-radius: var(--radius-xl);
  }
  .d-comment-meta {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .d-comment-author {
    font-size: 14px;   /* 모바일 12px 짝 */
    font-weight: 700;
    color: var(--cs-purple);
  }
  .d-comment-date {
    font-size: 12px;   /* 모바일 11px 짝 */
    color: var(--cs-text-light);
  }
  .d-comment-content {
    font-size: 16px;   /* 모바일 14px 짝 */
    color: var(--cs-text);
    white-space: pre-wrap;
    word-break: break-word;
  }
  .d-comment-error {
    font-size: 12px;
    color: var(--cs-error);
    margin: 6px 0 0;
  }

  /* ══════════════════════════════════
     MOBILE
  ══════════════════════════════════ */
  .m-view {
    background: var(--cs-lilac);
    flex-direction: column;
    align-items: center;
    width: 100%;
  }
  @media (max-width: 1023px) {
    .m-view { display: flex; }
  }

  /* 768~1023px: 공통 SubGnb의 PC 알약이 이 화면의 가운데 정렬 flex 부모 안에서 내용 폭으로 줄어들지 않게 가로 전체로 늘린다(front-uiux §13-1 SubGnb CSS 패턴 주의) */
  @media (min-width: 768px) {
    .m-view :global(.sub-gnb-pc) { align-self: stretch; width: 100%; }
  }

  /* 2. Body: pt-[50px] */
  .m-body {
    width: 100%;
    padding-top: 50px;
    display: flex;
    flex-direction: column;
    align-items: center;
  }

  /* PostsEng — bg-white rounded-tl-[50px] rounded-tr-[50px] */
  .m-posts-eng {
    background: var(--cs-white);
    border-radius: 50px 50px 0 0;
    overflow: hidden;
    width: 100%;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
  }
  /* 모바일 카드 반경 "대"(최상위 컨테이너) 30px — front-uiux.md §4 표(card 대 Mobile 30px, PC 50px × 0.60) */
  @media (max-width: 640px) {
    .m-posts-eng { border-radius: 30px 30px 0 0; }
  }

  /* Img(): h-[450px] */
  .m-hero {
    position: relative;
    aspect-ratio: 9 / 15;
    min-height: 480px;
    max-height: 900px;
    width: 100%;
    overflow: hidden;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .m-hero-img-wrap {
    position: absolute;
    inset: 0;
    overflow: hidden;
    pointer-events: none;
  }
  .m-hero-img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    object-position: center;
    display: block;
  }
  .m-play-btn {
    width: 100px;
    height: 100px;
    flex-shrink: 0;
  }

  /* Writing(): pb-[100px] pt-[50px] px-[25px] gap-[30px] */
  .m-writing {
    width: 100%;
    padding: 50px 25px 100px;
    display: flex;
    flex-direction: column;
    gap: 30px;
    align-items: flex-start;
    flex-shrink: 0;
  }

  /* Frame2: author + wish */
  .m-frame2 {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    flex-shrink: 0;
  }
  .m-author {
    font: var(--text-m-script-14B);   /* 14px / 700 (PC --text-pc-title-16 짝) */
    color: var(--cs-text-dark);
    letter-spacing: -0.5px;
  }
  .m-author span:last-child { color: var(--cs-text-dark); }

  /* Wish: h-[25px] w-[28px] + count overlay */
  .m-wish {
    background: none;
    border: none;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    min-width: 44px;
    min-height: 44px;
    padding: 0;
    flex-shrink: 0;
    transition: transform 0.15s;
  }
  .m-wish:hover { transform: scale(1.1); }
  .m-wish-icon {
    position: relative;
    width: 28px;
    height: 24.5px;
  }
  .m-wish-svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }
  .m-wish-count {
    position: absolute;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 12px;
    font-weight: 500;
    font-family: 'Noto Sans KR', sans-serif;
    white-space: nowrap;
    pointer-events: none;
    letter-spacing: -0.5px;
    line-height: 1.6;
  }
  .m-wish-count-off {
    top: 6.86%;
    right: 35%;
    bottom: 17.14%;
    left: 40%;
    color: var(--cs-text-mid);
  }
  .m-wish-count-on {
    top: 9.43%;
    right: 35%;
    bottom: 14.57%;
    left: 40%;
    color: var(--cs-white);
  }

  /* Title */
  .m-title {
    font: var(--text-m-ad-kr-18);   /* 두 단계 작게: ad-kr-24 → ad-kr-20 → ad-kr-18 (18px / 700, 요청 2026-09-29) */
    color: var(--cs-text);
    margin: 0;
    letter-spacing: -0.5px;
    word-break: keep-all;
    flex-shrink: 0;
  }

  /* Article body */
  /* 본문 글꼴은 컨테이너에 직접 지정(2026-09-29, B안: 본문 보통 굵기 · 강조만 굵게).
     본문은 {@html}로 주입돼 컴포넌트 스코프 스타일이 닿지 않고 <p> 없이 글자+<br>만 오는 경우도 있어,
     기존 `.m-article p, li` 규칙은 한 번도 적용되지 않았다 → 컨테이너 상속 + 주입 요소는 :global로 보강 */
  .m-article {
    display: flex;
    flex-direction: column;
    gap: 0;
    width: 100%;
    min-width: 100%;
    font: var(--text-m-script-14);   /* 14px / 500 (PC 16px의 한 단계 아래) */
    line-height: 2;
    letter-spacing: -0.5px;
    color: var(--cs-text-dark);
  }
  .m-article :global(p),
  .m-article :global(li),
  .m-article :global(span) {
    margin: 0;
    font: inherit;
    line-height: inherit;
    letter-spacing: inherit;
    color: inherit;
  }
  .m-article :global(strong),
  .m-article :global(b) { font-weight: 700; }
  .m-article :global(ul) {
    margin: 0;
    padding-left: 21px;
    list-style: disc;
  }
  .m-article :global(li) { margin-bottom: 0; }
  /* 본문 이미지 모바일 리사이징 */
  .article-images {
    width: 100%;
    max-width: 100%;
    overflow: hidden;
  }
  .m-article-img {
    width: 100%;
    max-width: 100%;
    height: auto;
    display: block;
    object-fit: contain;
  }
  /* 콜라주·슬라이드: 편집 화면(.rc-images--collage/--slide)과 같은 배치(WYSIWYG) */
  .article-images--collage {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .article-images--collage .m-article-img {
    flex: 1 1 45%;
    width: auto;
    max-height: 240px;
    object-fit: cover;
  }
  .article-images--slide {
    display: flex;
    gap: 8px;
    overflow-x: auto;
    scroll-snap-type: x mandatory;
  }
  .article-images--slide .m-article-img {
    flex: 0 0 85%;
    width: 85%;
    scroll-snap-align: center;
  }

  .m-tags {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    padding-top: 8px;
  }
  .m-tag {
    font: var(--text-m-tag-11);   /* 11px / 700 (PC --text-pc-body-14 짝) */
    color: var(--cs-purple);
    background: var(--cs-purple-op10);
    padding: 4px 12px;
    border-radius: var(--radius-full);
  }

  /* 출처·CCL 표기 */
  .m-license { display: flex; flex-direction: column; gap: 4px; padding-top: 12px; }
  .m-license p { margin: 0; font: var(--text-m-script-12); color: var(--cs-text-mid); }
  .m-license a { color: var(--cs-purple); text-decoration: underline; }

  /* 후기 div: px-[25px] pb-[100px] on #ecebf4 bg */
  .m-top-viewed { width: 100%; padding: 0 25px 100px; }
  .d-top-viewed { width: 100%; max-width: 1240px; }

  .m-huri {
    width: 100%;
    padding: 0 25px 100px;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    flex-shrink: 0;
  }

  /* 댓글 title bar: py-[40px] flex justify-between */
  .m-huri-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 40px 0;
    width: 100%;
    font-family: 'Noto Sans KR', sans-serif;
    font-weight: 700;
    color: var(--cs-text);
    text-align: center;
    letter-spacing: -0.3px;
    line-height: 1.6;
    white-space: nowrap;
    flex-shrink: 0;
  }
  /* 한 사이즈씩 작게(요청 2026-09-29, 2회): 라벨 21 → 18 → 16px(--text-m-body-16B), 개수 18 → 16 → 14px(--text-m-script-14B, 줄 높이는 제목 줄 높이가 흔들리지 않게 1.6 유지) */
  .m-huri-label { font: var(--text-m-body-16B); }
  .m-huri-count { font: var(--text-m-script-14B); line-height: 1.6; }

  /* Frame1: gap-[30px] pb-[50px] */
  .m-frame1 {
    display: flex;
    flex-direction: column;
    gap: 15px;   /* 댓글 카드 사이 세로 간격 30px → 15px (50% 축소, 요청 2026-09-29) */
    padding-bottom: 50px;
    width: 100%;
    align-items: flex-start;
    flex-shrink: 0;
  }

  /* Review card: bg-white rounded-[30px] */
  .m-review-card {
    background: var(--cs-white);
    border-radius: 30px;
    overflow: hidden;
    width: 100%;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    flex-shrink: 0;
  }
  /* Title area: bg-[#e1def3] gap-[5px] flex-col px-[20px] py-[15px] */
  .m-review-header {
    background: var(--cs-purple-op10);
    padding: 15px 20px;
    display: flex;
    flex-direction: column;
    gap: 5px;
    width: 100%;
  }
  .m-review-title {
    font-size: 16px;
    font-weight: 500;
    font-family: 'Noto Sans KR', sans-serif;
    color: var(--cs-text-dark);
    margin: 0;
    line-height: 1.6;
    letter-spacing: -0.5px;
  }
  .m-review-date {
    font-size: 12px;
    font-weight: 400;
    font-family: 'Noto Sans KR', sans-serif;
    color: var(--cs-text-dark);
    margin: 0;
    line-height: normal;
    white-space: pre;
  }
  /* Body: bg-white rounded-bl-[30px] rounded-br-[30px] px-[20px] py-[15px] */
  .m-review-body {
    background: var(--cs-white);
    padding: 15px 20px;
    width: 100%;
  }
  .m-review-body p {
    font-size: 14px;
    font-weight: 500;
    font-family: 'Noto Sans KR', sans-serif;
    color: var(--cs-text-dark);
    margin: 0;
    line-height: 1.6;
    letter-spacing: -0.5px;
  }

  /* Comment form: bg-white h-[70px] rounded-[25px] */
  .m-comment-form {
    background: var(--cs-white);
    height: 70px;
    border-radius: 25px;
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 15px 20px;
    flex-shrink: 0;
    gap: 10px;
  }
  .m-comment-input {
    flex: 1;
    background: transparent;
    border: none;
    outline: none;
    font-size: 14px;
    font-weight: 700;
    font-family: 'Noto Sans KR', sans-serif;
    color: var(--cs-text-dark);
    letter-spacing: -0.5px;
  }
  .m-comment-input::placeholder {
    color: var(--cs-text-mid);
    opacity: 0.6;
    text-align: left;
  }
  /* Send button: bg-[#e1def3] rounded-[30px] size-[35px] */
  .m-send-btn {
    flex-shrink: 0;
    width: 44px;
    height: 44px;
    border-radius: 30px;
    background: var(--cs-purple-op10);
    border: none;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    min-width: 44px;
    min-height: 44px;
    transition: background 0.15s;
  }
  .m-send-btn:hover { background: var(--cs-purple-pale); }
  .m-send-btn:disabled { opacity: 0.45; cursor: not-allowed; }
  .m-comment-input:disabled { opacity: 0.6; cursor: not-allowed; }

  .m-comment-item {
    display: flex;
    flex-direction: column;
    gap: 2px;
    width: 100%;   /* 부모(.m-frame1)가 align-items:flex-start라 내용 폭으로 줄어들던 것을 카드 전체 폭으로 */
    box-sizing: border-box;
    padding: 14px 20px;
    /* 댓글 항목 하단 구분선 제거(요청 2026-09-29) → 카드형 배경: purple-10(--cs-purple-op10), 반경 = 지침 card 중 Mobile 20px(하드코딩) */
    background: color-mix(in srgb, var(--cs-purple-op10) 50%, transparent);   /* purple-10 알파 50% */
    border-radius: 20px;
  }
  .m-comment-meta {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .m-comment-author {
    font-size: 12px;
    font-weight: 700;
    color: var(--cs-purple);
  }
  .m-comment-date {
    font-size: 11px;
    color: var(--cs-text-light);
  }
  .m-comment-content {
    font-size: 14px;
    color: var(--cs-text);
    white-space: pre-wrap;
    word-break: break-word;
  }
  .m-comment-error {
    font-size: 12px;
    color: var(--cs-error);
    margin: 6px 0 0;
  }

  /* ══ YouTube Modal ════════════════════════════════ */
  .yt-overlay {
    position: fixed;
    inset: 0;
    z-index: 100;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    background: rgba(16,11,50,0.93);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
  }
  @media (min-width: 1024px) {
    .yt-overlay { padding: 40px; }
  }
  .yt-dialog {
    position: relative;
    width: 100%;
    max-width: 900px;
  }
  .yt-close {
    position: absolute;
    top: -44px;
    right: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    background: none;
    border: none;
    cursor: pointer;
    color: rgba(255,255,255,0.5);
    font-size: 12px;
    font-family: 'Noto Sans KR', sans-serif;
    transition: color 0.2s;
    min-height: 44px;
    padding: 0;
  }
  .yt-close:hover { color: var(--cs-white); }
  .yt-close-x { font-size: 20px; line-height: 1; }
  .yt-player {
    aspect-ratio: 16 / 9;
    width: 100%;
    overflow: hidden;
    border-radius: 16px;
    box-shadow:
      0 0 0 1px rgba(255,255,255,0.08),
      0 0 80px rgba(255,53,53,0.22),
      0 40px 80px rgba(0,0,0,0.6);
  }
  .yt-player iframe {
    width: 100%;
    height: 100%;
    border: none;
    display: block;
  }
  .yt-caption {
    margin-top: 12px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    opacity: 0.4;
  }
  .yt-caption p {
    color: var(--cs-white);
    font-size: 12px;
    font-family: 'Noto Sans KR', sans-serif;
    margin: 0;
  }

  /* ══════════════════════════════════
     ADMIN BUTTONS
  ══════════════════════════════════ */
  .d-navi-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 80px;
    justify-content: flex-end;
  }

  .admin-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 40px;
    padding: 0 20px;
    border-radius: var(--radius-xl);
    font-size: 13px;
    font-weight: 700;
    font-family: 'Noto Sans KR', sans-serif;
    letter-spacing: -0.3px;
    white-space: nowrap;
    cursor: pointer;
    border: none;
    transition: opacity 0.15s, background 0.15s;
    min-height: 44px;
  }
  .admin-btn:disabled { opacity: 0.5; cursor: not-allowed; }

  /* 공개: primary (보라) */
  .admin-btn-publish {
    background: var(--cs-purple);
    color: var(--cs-white);
  }
  .admin-btn-publish:hover:not(:disabled) { background: var(--cs-purple-hover); }

  /* 보류 처리: ghost (보라 테두리) */
  .admin-btn-hold {
    background: transparent;
    color: var(--cs-purple);
    border: 2px solid var(--cs-purple);
  }
  .admin-btn-hold:hover:not(:disabled) { background: var(--cs-purple); color: var(--cs-white); }

  /* 삭제: 위험 (빨강) */
  .admin-btn-delete {
    background: var(--cs-chat-in-bg);
    color: var(--cs-red-badge);
  }
  .admin-btn-delete:hover:not(:disabled) { background: var(--cs-red-light); }

  /* 수정: 본인 소유 편집 링크 */
  .admin-btn-edit {
    background: var(--cs-purple-op10);
    color: var(--cs-purple);
    text-decoration: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .admin-btn-edit:hover { background: var(--cs-purple); color: var(--cs-white); }

  /* 관리자 모바일 바 */
  .m-admin-bar {
    width: 100%;
    padding: 0 25px 30px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .m-admin-btns {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .m-admin-error {
    font-size: 12px;
    color: var(--cs-red-badge);
    margin: 0;
    font-family: 'Noto Sans KR', sans-serif;
  }

  /* 삭제 확인 모달 */
  .admin-confirm-dialog {
    background: var(--cs-white);
    border-radius: var(--radius-2xl);
    padding: 32px 36px;
    min-width: 300px;
    max-width: 420px;
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: 12px;
    text-align: center;
  }
  .admin-confirm-msg {
    font-size: 18px;
    font-weight: 700;
    font-family: 'Noto Sans KR', sans-serif;
    color: var(--cs-text);
    margin: 0;
  }
  .admin-confirm-sub {
    font-size: 14px;
    font-weight: 400;
    font-family: 'Noto Sans KR', sans-serif;
    color: var(--cs-text-mid);
    margin: 0;
  }
  .admin-confirm-error {
    font-size: 12px;
    color: var(--cs-red-badge);
    margin: 0;
    font-family: 'Noto Sans KR', sans-serif;
  }
  .admin-confirm-actions {
    display: flex;
    gap: 10px;
    justify-content: center;
    margin-top: 8px;
  }
</style>
