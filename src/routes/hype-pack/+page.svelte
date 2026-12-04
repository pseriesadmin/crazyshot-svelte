<script lang="ts">
  import { priceDisplayLabel } from '$lib/utils/priceDisplayMode'
  import BottomTabBar from '$lib/components/common/BottomTabBar.svelte'
  import HypePackBannerModal from '$lib/components/hype-pack/HypePackBannerModal.svelte'
  import HypePackThemeGroupModal from '$lib/components/hype-pack/HypePackThemeGroupModal.svelte'
  import { truncateKeywordLabel } from '$lib/utils/keywordDisplay'
  import { HYPE_PACK_PAGE_TITLE, HYPE_PACK_META_DESCRIPTION } from '$lib/utils/pageMeta'
  import SeoHead from '$lib/components/common/SeoHead.svelte'
  import type { PageData } from './$types'

  interface Props { data: PageData }
  let { data }: Props = $props()

  let activeModal = $state<'banner' | 'themeGroups' | null>(null)

  // 저장된 키워드 링크는 상품 상세 `/products/{slug}` 한 단계 경로만 허용 — 저장 JSON이 오염돼도
  // javascript:·외부 URL·`..`·하위 경로·쿼리/해시·백슬래시 href 차단(§26)
  const KEYWORD_HREF_PATTERN = /^\/products\/(?!\.{1,2}$)[^/?#\\]+$/
  function safeKeywordHref(href: string | undefined): string | null {
    return href && KEYWORD_HREF_PATTERN.test(href) ? href : null
  }

  // CMS 관리 키워드만 표시 — 모두 제거하면 예시 칩 없이 그대로 비워 둔다(2026-11-03, Stephen 지시)
  const displayKeywords = $derived(data.banner.keywords ?? [])

  // Compute the banner item to display (random or first)
  function getDisplayBannerItem() {
    const items = data.banner.items
    if (!items.length) return null
    if (data.banner.mode === 'random') return items[Math.floor(Math.random() * items.length)]
    return items[0]
  }
  const bannerItem = getDisplayBannerItem()
  const bannerHref = bannerItem ? `/products/${bannerItem.slug ?? bannerItem.product_id}` : null

  function formatWon(n: number): string {
    return `${n.toLocaleString('ko-KR')} 원`
  }

  interface DisplayTheme {
    id: string | null
    name: string
    img: string
    label: string
  }

  const PACK_THEMES_FALLBACK: DisplayTheme[] = [
    { id: null, name: 'Idol Pack',     label: '#7d2e55', img: '/hype-pack/d-pack-idol.png' },
    { id: null, name: 'Creator Pack',  label: '#fa373a', img: '/hype-pack/d-pack-creator-1.png' },
    { id: null, name: 'Activity Pack', label: '#00679f', img: '/hype-pack/d-pack-activity.png' },
    { id: null, name: 'Analog Pack',   label: '#9f6000', img: '/hype-pack/d-pack-analog.png' },
    { id: null, name: 'Traveler Pack', label: '#7b8215', img: '/hype-pack/d-pack-traveler.png' },
  ]

  // CMS 관리 테마그룹이 있으면 우선 사용, 비어있으면 기존 하드코딩 샘플로 폴백
  const displayThemeGroups = $derived<DisplayTheme[]>(
    data.themeGroups && data.themeGroups.length > 0
      ? data.themeGroups.map((g) => ({
          id:    g.id,
          name:  g.title,
          img:   g.image_url || '/hype-pack/d-pack-idol.png',
          label: '#100B32',
        }))
      : PACK_THEMES_FALLBACK
  )

  function relativeTime(iso: string): string {
    const diff = Date.now() - new Date(iso).getTime()
    const mins  = Math.floor(diff / 60000)
    const hours = Math.floor(diff / 3600000)
    const days  = Math.floor(diff / 86400000)
    if (mins  <  1) return '방금 전'
    if (hours <  1) return `${mins}분 전`
    if (days  <  1) return `${hours}시간 전`
    if (days  < 30) return `${days}일 전`
    return new Date(iso).toLocaleDateString('ko-KR')
  }

</script>

<SeoHead title={HYPE_PACK_PAGE_TITLE} description={HYPE_PACK_META_DESCRIPTION} path="/hype-pack" />

<svelte:head>
  <title>{HYPE_PACK_PAGE_TITLE}</title>
  <meta name="description" content={HYPE_PACK_META_DESCRIPTION} />
</svelte:head>

<!-- ─── MOBILE BODY ────────────────────────────────────────────────── -->
<div class="m-body">

  <!-- Pack 테마목록 (모바일) -->
  <div class="m-pack-themes">
    <div class="theme-pick-head">
      <h2 class="m-pack-themes-title">Pack 테마목록</h2>
      {#if data.isCms}
        <button class="theme-cms-btn" onclick={() => { activeModal = 'themeGroups' }}>⚙ 테마그룹 관리</button>
      {/if}
    </div>
    <div class="m-pack-themes-list">
      {#each displayThemeGroups as pack}
        {#if pack.id}
          <a href="/hype-pack/theme/{pack.id}" class="m-pack-theme-card" aria-label="{pack.name} 팩">
            <img src={pack.img} alt={pack.name} class="m-pack-theme-img" />
            <div class="m-pack-theme-badge-wrap">
              <div class="m-pack-theme-badge" style="background-color: {pack.label}; opacity: 0.88;">
                <span class="m-pack-theme-name">{pack.name}</span>
              </div>
            </div>
          </a>
        {:else}
          <article class="m-pack-theme-card" aria-label="{pack.name} 팩">
            <img src={pack.img} alt={pack.name} class="m-pack-theme-img" />
            <div class="m-pack-theme-badge-wrap">
              <div class="m-pack-theme-badge" style="background-color: {pack.label}; opacity: 0.88;">
                <span class="m-pack-theme-name">{pack.name}</span>
              </div>
            </div>
          </article>
        {/if}
      {/each}
    </div>
  </div>

  <!-- 추천 HypePack 그룹 (제목·키워드 칩 + 광고 배너) — Pack 테마목록 아래 배치(2026-11-06) -->
  <div class="m-recommend-group">
  <!-- ScrollMenuBar: 추천 HypePack + 키워드 칩 -->
  <div class="m-scroll-menu">
    <div class="m-scroll-menu-top">
      <h2 class="m-section-title">추천 HypePack</h2>
    </div>
    {#if displayKeywords.length > 0}
    <div class="m-chips-wrap">
      {#each displayKeywords as kw}
        {@const kwHref = safeKeywordHref(data.banner.keyword_links?.[kw])}
        {#if kwHref}
          <a class="m-chip" href={kwHref} title={kw} aria-label={kw}>{truncateKeywordLabel(kw, 20)}</a>
        {:else}
          <span class="m-chip" title={kw}>{truncateKeywordLabel(kw, 20)}</span>
        {/if}
      {/each}
    </div>
    {/if}
  </div>

  <!-- 광고 배너 (AdPack, 모바일) -->
  <div class="m-ad-banner">
    {#if bannerHref}
      <a href={bannerHref} class="m-ad-banner-link" aria-label="{bannerItem?.name} 상품 상세로 이동">
        <img
          src={bannerItem?.mobile_image_url ?? '/hype-pack/d-ad-banner.png'}
          alt=""
          class="m-ad-banner-img"
          aria-hidden="true"
        />
        <div class="m-ad-banner-overlay" aria-hidden="true"></div>
        <div class="m-ad-banner-script">
          <p class="m-ad-banner-category">{bannerItem?.subtitle ?? 'Analog Pack'}</p>
          <h3 class="m-ad-banner-product">{bannerItem?.name ?? 'Sanyo Xacti CG10'}</h3>
          <p class="m-ad-banner-price">
            {#if bannerItem?.sale_only}
              Price / {formatWon(bannerItem.sale_price ?? 0)}
            {:else}
              {bannerItem?.price_display_mode ? priceDisplayLabel(bannerItem.price_display_mode) : bannerItem?.price24h ? `1 day / ${formatWon(bannerItem.price24h)}` : '1 day / 10,000 원'}
            {/if}
          </p>
          {#if bannerItem?.price12h && !bannerItem.price_display_mode}
            <p class="m-ad-banner-price">12H / {formatWon(bannerItem.price12h)}</p>
          {/if}
        </div>
      </a>
    {:else}
      <img src="/hype-pack/d-ad-banner.png" alt="" class="m-ad-banner-img" aria-hidden="true" />
      <div class="m-ad-banner-overlay" aria-hidden="true"></div>
      <div class="m-ad-banner-script">
        <p class="m-ad-banner-category">Analog Pack</p>
        <h3 class="m-ad-banner-product">Sanyo Xacti CG10</h3>
        <p class="m-ad-banner-price">1 day / 10,000 원</p>
      </div>
    {/if}
    {#if data.isCms}
      <button
        class="admin-edit-btn admin-banner-btn"
        onclick={() => { activeModal = 'banner' }}
        aria-label="배너 상품 설정"
      >⚙ 배너 설정</button>
    {/if}
  </div>
  </div>

  <!-- SubView 섹션 (보라 배경) -->
  <div class="m-subview">
    <div class="m-subview-title-wrap">
      <h2 class="m-subview-title">
        <span class="m-subview-title-accent">강렬</span>하게 보기추천!
      </h2>
      <div class="m-section-bar" aria-hidden="true"></div>
      <p class="m-section-sub">대여 예약전에 참고하면 좋은 콘텐츠를 제안해요.</p>
    </div>

    <!-- Shotlog 포스트 카드 — 크레이지로그 '상품리뷰' 콘텐츠 썸네일(m-article-card 스타일) -->
    <div class="m-shotlog-posts">
      {#each data.shotlogPosts as post}
        <a href="/crazylog/view/{post.id}" class="m-shotlog-post" aria-label={post.title}>
          {#if post.img}
            <img src={post.img} alt="" class="m-shotlog-post-bg" aria-hidden="true" />
          {:else}
            <div class="m-shotlog-post-bg m-shotlog-post-bg-empty" aria-hidden="true"></div>
          {/if}
          <div class="m-shotlog-post-overlay" aria-hidden="true"></div>
          <div class="m-shotlog-post-content">
            <span class="m-shotlog-post-date">{relativeTime(post.createdAt)}</span>
            <p class="m-shotlog-post-title">{post.title}</p>
            {#if post.desc}
              <p class="m-shotlog-post-desc">{post.desc}</p>
            {/if}
          </div>
        </a>
      {/each}
    </div>
  </div>

</div><!-- /m-body -->


<!-- ─── DESKTOP BODY ───────────────────────────────────────────────── -->
<div class="d-body">

  <!-- Pack 테마목록 섹션 -->
  <section class="d-section">
    <div class="d-section-inner">
      <div class="d-title-bar theme-pick-head">
        <h2 class="d-section-title">Pack 테마목록</h2>
        {#if data.isCms}
          <button class="theme-cms-btn" onclick={() => { activeModal = 'themeGroups' }}>⚙ 테마그룹 관리</button>
        {/if}
      </div>
      <div class="d-pack-grid">
        {#each displayThemeGroups as pack}
          {#if pack.id}
            <a href="/hype-pack/theme/{pack.id}" class="d-pack-card" aria-label="{pack.name} 팩">
              <img src={pack.img} alt="" class="d-pack-card-bg" aria-hidden="true" />
              <div class="d-pack-card-label" style="background: {pack.label};">
                <span class="d-pack-card-label-text">{pack.name}</span>
              </div>
            </a>
          {:else}
            <article class="d-pack-card" aria-label="{pack.name} 팩">
              <img src={pack.img} alt="" class="d-pack-card-bg" aria-hidden="true" />
              <div class="d-pack-card-label" style="background: {pack.label};">
                <span class="d-pack-card-label-text">{pack.name}</span>
              </div>
            </article>
          {/if}
        {/each}
      </div>
    </div>
  </section>

  <!-- 추천 Package 섹션 -->
  <section class="d-section d-recommend-section">
    <div class="d-section-inner">
      <!-- 광고 배너 (AdPack) -->
      <div class="d-ad-banner">
        {#if bannerHref}
          <a href={bannerHref} class="d-ad-banner-link" aria-label="{bannerItem?.name} 상품 상세로 이동">
            <div class="d-ad-banner-bg" aria-hidden="true">
              <img
                src={bannerItem?.pc_image_url ?? '/hype-pack/d-ad-banner.png'}
                alt=""
                class="d-ad-banner-img"
                aria-hidden="true"
              />
            </div>
            <div class="d-ad-banner-overlay" aria-hidden="true"></div>
            <div class="d-ad-banner-script">
              <p class="d-ad-banner-category">{bannerItem?.subtitle ?? 'Analog Pack'}</p>
              <h3 class="d-ad-banner-product">{bannerItem?.name ?? 'Sanyo Xacti CG10'}</h3>
              <p class="d-ad-banner-price">
                {#if bannerItem?.sale_only}
                  Price / {formatWon(bannerItem.sale_price ?? 0)}
                {:else}
                  {bannerItem?.price_display_mode ? priceDisplayLabel(bannerItem.price_display_mode) : bannerItem?.price24h ? `1 day / ${formatWon(bannerItem.price24h)}` : '1 day / 10,000 원'}
                {/if}
              </p>
              {#if bannerItem?.price12h && !bannerItem.price_display_mode}
                <p class="d-ad-banner-price">12H / {formatWon(bannerItem.price12h)}</p>
              {/if}
            </div>
          </a>
        {:else}
          <div class="d-ad-banner-bg" aria-hidden="true">
            <img
              src="/hype-pack/d-ad-banner.png"
              alt=""
              class="d-ad-banner-img"
              aria-hidden="true"
            />
          </div>
          <div class="d-ad-banner-overlay" aria-hidden="true"></div>
          <div class="d-ad-banner-script">
            <p class="d-ad-banner-category">Analog Pack</p>
            <h3 class="d-ad-banner-product">Sanyo Xacti CG10</h3>
            <p class="d-ad-banner-price">1 day / 10,000 원</p>
          </div>
        {/if}
        {#if data.isCms}
          <button
            class="admin-edit-btn admin-banner-btn"
            onclick={() => { activeModal = 'banner' }}
            aria-label="배너 상품 설정"
          >⚙ 배너 설정</button>
        {/if}
      </div>
    </div>
  </section>

</div><!-- /d-body -->

<BottomTabBar />

{#if data.isCms && activeModal === 'banner'}
  <HypePackBannerModal
    initialSettings={data.bannerRaw}
    packageCategoryKey={data.packageCategoryKey}
    onclose={() => { activeModal = null }}
  />
{:else if data.isCms && activeModal === 'themeGroups'}
  <HypePackThemeGroupModal
    groups={data.themeGroupsAdmin}
    packageCategoryKey={data.packageCategoryKey}
    onclose={() => { activeModal = null }}
  />
{/if}

<style>

  /* ═══════════════════════════════════════════════════════════
     MOBILE LAYOUT  (≤767px)
  ═══════════════════════════════════════════════════════════ */

  .m-body { display: none; }

  @media (max-width: 767px) {
    .m-body  { display: block; }
    .d-body  { display: none; }
  }

  /* 모바일 바디 전체 */
  .m-body {
    background: var(--cs-lilac);
    padding-top: var(--layout-mob-gnb-offset);
    overflow-x: hidden;
  }

  /* ── 추천 HypePack 그룹 (제목·칩 + 배너, 테마목록 아래) ── */
  .m-recommend-group { padding-bottom: 60px; }

  /* ── ScrollMenuBar ── */
  .m-scroll-menu {
    padding: 0 25px;   /* 위 20px 제거(2026-09-29) — GNB 아래 간격은 .m-body padding-top(--layout-mob-gnb-offset)만 담당, 좌우 25px 유지 */
    padding-bottom: 0;
  }
  .m-scroll-menu-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 15px;
  }
  .m-section-title {
    font-family: 'Noto Sans KR', sans-serif;
    font-size: 21px;
    font-weight: 700;
    color: var(--cs-text);
    margin: 0;
    letter-spacing: -0.3px;
    line-height: 1.6;
  }
  .m-chips-wrap { display: flex; flex-wrap: wrap; gap: 10px; }
  .m-chip {
    display: inline-flex; align-items: center;
    /* ALL(/products) 모바일 키워드 pill 규격(.kw-pill)과 동일 — 배경 #e1def3 · 반경 13 · 패딩 8/25 · 14px 500 #444 · 높이 44 */
    background: #e1def3;
    border-radius: 13px;
    padding: 8px 12.5px; /* 가로 패딩 50% 축소(25px → 12.5px) */
    min-height: 44px;
    font-family: 'Noto Sans KR', sans-serif;
    font-size: 14px;
    font-weight: 500;
    color: #444;
    white-space: nowrap;
    letter-spacing: -0.5px;
    text-decoration: none;
  }
  /* 링크가 있는 칩(<a>)에만 hover·active 피드백 — 호버는 BG 색상 변경만 */
  a.m-chip { cursor: pointer; transition: background 0.15s; }
  a.m-chip:hover, a.m-chip:active { background: #d4d0ec; }

  /* ── 광고 배너 (m-ad-banner) ── */
  .m-ad-banner {
    position: relative;
    width: calc(100% - 50px);
    height: 460px;
    margin: 24px auto 0;
    border-radius: var(--radius-xl);
    overflow: hidden;
    background: linear-gradient(99.5deg, rgb(213,199,148) 1.5%, rgb(255,254,240) 98%);
  }
  .m-ad-banner-link { display: block; width: 100%; height: 100%; }
  .m-ad-banner-img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; pointer-events: none; }
  .m-ad-banner-overlay {
    position: absolute;
    inset: 0;
    background: linear-gradient(180deg, rgba(16,11,50,0) 40%, rgba(16,11,50,0.55) 100%);
    pointer-events: none;
  }
  .m-ad-banner-script {
    position: absolute;
    left: 20px;
    right: 20px;
    bottom: 23.4px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .m-ad-banner-category {
    font-family: 'Tilt Warp', sans-serif;
    font-size: 14px;
    color: rgba(255,255,255,0.85);
    margin: 0;
    letter-spacing: -0.3px;
  }
  .m-ad-banner-product {
    font-family: 'Tilt Warp', sans-serif;
    font-size: 24px;
    color: var(--cs-white);
    margin: 0;
    line-height: 1.3;
  }
  .m-ad-banner-price {
    font-family: 'Tilt Warp', sans-serif;
    font-size: 18px;
    color: var(--cs-white);
    margin: 0;
    white-space: nowrap;
  }

  /* ── 섹션 공통: 그라데이션 바 + 서브타이틀 ── */
  .m-section-bar {
    width: 40px;
    height: 8px;
    border-radius: 20px;
    background: linear-gradient(90deg, #FF3535 0%, #3B2F8A 40.865%);
    margin: 15px auto;
  }
  .m-section-sub {
    font-family: 'Noto Sans KR', sans-serif;
    font-size: 14px;
    font-weight: 700;
    color: var(--cs-text-mid);
    margin: 0;
    text-align: center;
    letter-spacing: -0.5px;
    line-height: 2;
  }

  /* ── Pack 테마목록 (모바일 전용) ── */
  .m-pack-themes {
    background: var(--cs-lilac);
    padding: 0 25px 75px; /* 테마목록이 최상단(GNB 아래 간격은 .m-body padding-top) — 아래 추천 HypePack 그룹과의 간격 75px(2026-11-06) */
  }
  .m-pack-themes .theme-pick-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin: 0 0 37.5px; /* 타이틀-목록 사이 여백 50% 증가(25px→37.5px) */
  }
  .m-pack-themes .theme-pick-head .m-pack-themes-title { margin: 0; }
  .m-pack-themes-title {
    font-family: 'Noto Sans KR', sans-serif;
    font-size: 21px;
    font-weight: 700;
    color: var(--cs-text);
    margin: 0 0 25px;
    letter-spacing: -0.3px;
    line-height: 1.6;
  }
  .m-pack-themes-list {
    display: flex;
    flex-direction: column;
    gap: 30px; /* 패키지 그룹 카드 간 여백 100% 증가(15px→30px) */
  }
  .m-pack-theme-card {
    display: block;
    position: relative;
    width: 100%;
    aspect-ratio: 1 / 1;
    border-radius: 20px; /* --radius-lg */
    overflow: hidden;
    cursor: pointer;
    text-decoration: none;
  }
  .m-pack-theme-img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
    pointer-events: none;
    transition: transform 0.3s ease-out;
  }
  .m-pack-theme-card:hover .m-pack-theme-img { transform: scale(1.05); }
  /* 2026-11-03(Stephen 지시): 모바일 가독성 — 테마 타이틀을 하단 가운데로 재배치하고 가로폭·글자 100% 확대(2배) */
  .m-pack-theme-badge-wrap {
    position: absolute;
    bottom: 16px;
    left: 16px;
    right: 16px;
    display: flex;
    justify-content: center;
  }
  .m-pack-theme-badge {
    padding: 14px 54px;   /* 좌우 36→54px: 버튼 영역 가로폭 약 20% 확대(Stephen 지시) */
    border-radius: 9999px;
    max-width: 100%;
    box-sizing: border-box;
    text-align: center;
    /* 터치·호버 모션(Stephen 지시, 2026-11-03) — 하단 탭바 아이콘과 같은 스프링 곡선. 터치는 :active, 마우스 호버는 hover 기기에서만
       (iOS는 탭 뒤 :hover가 남아 떠 있는 채로 굳는다) */
    transition: transform 0.24s cubic-bezier(0.34, 1.28, 0.64, 1);
    position: relative;
  }
  /* 배경색은 팩마다 인라인 값이라 흰색 반투명 막(::before)을 덧입혀 살짝 밝힌다 — 어두운 색에서도 보이도록 brightness 필터 대신 사용.
     테두리·그림자 추가 없이 면 색만 반응 */
  .m-pack-theme-badge::before {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: rgba(255, 255, 255, 0.22);
    opacity: 0;
    transition: opacity 0.24s ease;
    pointer-events: none;
  }
  .m-pack-theme-card:active .m-pack-theme-badge {
    transform: translateY(-3px) scale(1.1);
  }
  .m-pack-theme-card:active .m-pack-theme-badge::before { opacity: 1; }
  @media (hover: hover) {
    .m-pack-theme-card:hover .m-pack-theme-badge {
      transform: translateY(-3px) scale(1.1);
    }
    .m-pack-theme-card:hover .m-pack-theme-badge::before { opacity: 1; }
  }
  @media (prefers-reduced-motion: reduce) {
    .m-pack-theme-badge,
    .m-pack-theme-badge::before { transition-duration: 0.01ms; }
  }
  .m-pack-theme-name {
    position: relative;   /* 호버 막(::before) 위에 글자가 오도록 */
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    /* 30px(--text-m-ad-en-30) 한 단계 아래 영문 디스플레이 토큰 — 400 24px (Stephen 지시, 2026-11-03) */
    font: var(--text-m-menu-en-24);
    color: var(--cs-white);
    line-height: 1.3;
    white-space: nowrap;
  }

  /* ── SubView 섹션 ── */
  .m-subview {
    background: var(--cs-purple-op10); /* #E1DEF3 */
    border-radius: 0 50px 0 0;
    padding: 50px 25px 100px;
  }
  .m-subview-title-wrap {
    text-align: center;
    margin-bottom: 50px;
  }
  .m-subview-title {
    font-family: 'Noto Sans KR', sans-serif;
    font-size: 24px;
    font-weight: 500; /* Medium — Figma: font-medium */
    color: var(--cs-text);
    margin: 0;
    letter-spacing: -0.5px;
    line-height: 1.6;
    display: inline-block;
  }
  .m-subview-title-accent {
    color: var(--cs-red); /* #CF0000 — Figma: #cf0000 */
  }

  /* ── Shotlog 포스트 카드 — 크레이지로그 m-article-card 썸네일 스타일 동일 적용 ── */
  .m-shotlog-posts {
    display: flex;
    flex-direction: column;
    gap: 50px;
    max-width: 340px;
  }
  .m-shotlog-post {
    position: relative;
    display: block;
    width: 100%;
    height: 264px;
    border-radius: var(--radius-xl); /* 30px */
    overflow: hidden;
    text-decoration: none;
  }
  .m-shotlog-post-bg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    pointer-events: none;
  }
  .m-shotlog-post-bg-empty {
    background: var(--cs-dark);
  }
  .m-shotlog-post-overlay {
    position: absolute;
    inset: 0;
    background: linear-gradient(
      to top,
      rgba(16, 11, 50, 0.82) 0%,
      rgba(16, 11, 50, 0.30) 60%,
      rgba(16, 11, 50, 0.05) 100%
    );
  }
  .m-shotlog-post-content {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    padding: 18px 22px 28px;
    gap: 4px;
  }
  .m-shotlog-post-date {
    font: var(--text-m-script-12);
    color: rgba(255, 255, 255, 0.65);
    letter-spacing: 0.2px;
  }
  .m-shotlog-post-title {
    font: var(--text-m-ad-kr-20);
    color: #ffffff;
    margin: 0;
    line-height: 1.4;
    letter-spacing: -0.3px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .m-shotlog-post-desc {
    font: var(--text-m-script-14B);
    color: rgba(255, 255, 255, 0.70);
    margin: 0;
    line-height: 1.5;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }


  /* ═══════════════════════════════════════════════════════════
     DESKTOP LAYOUT  (≥768px)
  ═══════════════════════════════════════════════════════════ */

  .d-body { display: none; }
  @media (min-width: 768px) {
    .d-body {
      display: flex;
      flex-direction: column;
      gap: 80px;
    }
  }

  .d-body {
    padding-top: var(--layout-pc-gnb-offset);
    padding-bottom: 100px;
  }

  .d-section { width: 100%; }
  .d-recommend-section { margin-top: var(--layout-section-gap); } /* 테마목록 아래로 이동(2026-11-06) — 위 섹션과 간격 */
  .d-section-inner {
    max-width: 1240px;
    margin: 0 auto;
    padding: 0 20px;
    display: flex;
    flex-direction: column;
    gap: 30px;
  }

  .d-title-bar {
    padding: 20px 40px;
    max-width: 1240px;
    border-radius: var(--radius-xl);
  }
  .d-title-bar.theme-pick-head {
    display: flex;
    align-items: center;
    justify-content: center;
    position: relative;
  }
  .d-title-bar.theme-pick-head .theme-cms-btn {
    position: absolute;
    right: 40px;
    top: 50%;
    transform: translateY(-50%);
  }
  .d-section-title {
    font-family: 'Noto Sans KR', sans-serif;
    font-size: 25px;
    font-weight: 900;
    color: var(--cs-text);
    margin: 0;
    letter-spacing: -0.5px;
    line-height: 2;
    text-align: center;
  }
  .d-ad-banner {
    position: relative;
    width: 100%;
    height: 450px;
    border-radius: var(--radius-2xl);
    overflow: hidden;
    background: linear-gradient(99.5deg, rgb(213,199,148) 1.5%, rgb(255,254,240) 98%);
  }
  .d-ad-banner-link { display: block; width: 100%; height: 100%; }
  .d-ad-banner-bg { position: absolute; inset: 0; }
  .d-ad-banner-img { width: 100%; height: 100%; object-fit: cover; display: block; pointer-events: none; }
  .d-ad-banner-overlay {
    position: absolute;
    inset: 0;
    background: linear-gradient(180deg, rgba(16,11,50,0) 40%, rgba(16,11,50,0.55) 100%);
    pointer-events: none;
  }
  .d-ad-banner-script {
    position: absolute;
    left: 70px;
    right: 70px;
    bottom: 35px;
    text-align: left;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .d-ad-banner-category {
    font-family: 'Tilt Warp', sans-serif;
    font-size: 20px;
    color: var(--cs-white);
    text-align: left;
    margin: 0;
    letter-spacing: -0.5px;
    line-height: 1.6;
  }
  .d-ad-banner-product {
    font-family: 'Tilt Warp', sans-serif;
    font-size: 35px;
    color: var(--cs-white);
    text-align: left;
    margin: 0;
    line-height: 1.3;
  }
  .d-ad-banner-price {
    font-family: 'Tilt Warp', sans-serif;
    font-size: 35px;
    color: var(--cs-red-badge);
    text-align: left;
    margin: 0;
    white-space: nowrap;
    line-height: 1.3;
  }

  .d-pack-grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 50px;
  }
  .d-pack-card {
    display: block;
    position: relative;
    height: 520px;
    border-radius: var(--radius-2xl);
    overflow: hidden;
    cursor: pointer;
    text-decoration: none;
  }
  .d-pack-card-bg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    pointer-events: none;
    transition: transform 0.3s ease;
  }
  .d-pack-card:hover .d-pack-card-bg { transform: scale(1.03); }
  .d-pack-card-label {
    position: absolute;
    bottom: 55px;
    left: 55px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 65px;
    width: 270px;
    border-radius: var(--radius-2xl);
    border: 1px solid rgba(255,255,255,0.7);
    opacity: 0.8;
  }
  .d-pack-card-label-text {
    font-family: 'Tilt Warp', sans-serif;
    font-size: 32px;
    color: var(--cs-white);
    text-align: center;
    line-height: 1.3;
  }

  /* 1025~1239px: 3열 카드 폭이 레이블(325px)보다 좁아지는 구간 → 2열로 전환 */
  @media (min-width: 1025px) and (max-width: 1239px) {
    .d-pack-grid { grid-template-columns: repeat(2, 1fr); gap: 30px; }
    .d-pack-card-label { left: 30px; }
  }

  /* 태블릿 반응형 */
  @media (min-width: 768px) and (max-width: 1024px) {
    .d-pack-grid { grid-template-columns: repeat(2, 1fr); gap: 30px; }
    .d-pack-card-label { left: 30px; }
    .d-ad-banner-product, .d-ad-banner-price { font-size: 28px; }
  }

  /* 관리자 배너 편집 버튼 */
  .admin-edit-btn {
    position: absolute;
    z-index: 10;
    color: #fff;
    cursor: pointer;
    transition: background 0.15s;
    width: 200px;
    height: 50px;
    padding: 0 20px;
    border: none;
    border-radius: var(--radius-lg);
    background: rgba(16, 11, 50, 0.4);
    font: var(--text-pc-body-14);
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .admin-edit-btn:hover { background: rgba(16, 11, 50, 0.6); }
  .admin-banner-btn {
    top: 16px;
    right: 16px;
    padding: 8px 14px;
  }

  /* 관리자 테마그룹 관리 버튼 — admin-edit-btn과 동일 톤(비-absolute, 인라인 배치) */
  .theme-cms-btn {
    z-index: 10;
    color: #fff;
    cursor: pointer;
    transition: background 0.15s;
    white-space: nowrap;
    flex-shrink: 0;
    width: 200px;
    height: 50px;
    padding: 0 20px;
    border: none;
    border-radius: var(--radius-lg);
    background: rgba(16, 11, 50, 0.4);
    font: var(--text-pc-body-14);
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .theme-cms-btn:hover { background: rgba(16, 11, 50, 0.6); }

</style>
