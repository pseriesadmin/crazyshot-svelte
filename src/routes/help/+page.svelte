<script lang="ts">
  import ImageLink from '$lib/components/common/ImageLink.svelte'
  import BottomTabBar from '$lib/components/common/BottomTabBar.svelte'
  import HelpHeroBgModal from '$lib/components/help/admin/HelpHeroBgModal.svelte'
  import { HELP_CATEGORIES } from '$lib/constants/helpCategories'
  import { HELP_HERO_DEFAULT_TITLE, HELP_HERO_DEFAULT_SUB } from '$lib/constants/helpHero'
  import { imageBlockStyle } from '$lib/types/content-editor'
  import JsonLd from '$lib/components/common/JsonLd.svelte'
  import { buildFaqJsonLd } from '$lib/utils/jsonLd'
  import '$lib/styles/rich-content.css'
  import { HELP_PAGE_TITLE, HELP_META_DESCRIPTION } from '$lib/utils/pageMeta'
  import SeoHead from '$lib/components/common/SeoHead.svelte'
  import type { PageData } from './$types'

  let { data }: { data: PageData } = $props()

  let showHeroBgModal = $state(false)

  type TabId = 'all' | 'basic' | 'members' | 'etc'

  const faqItems = $derived(data.faqItems)

  const TABS: { id: TabId; label: string }[] = [
    { id: 'all', label: '전체' },
    ...HELP_CATEGORIES.map((c) => ({ id: c.value as TabId, label: c.label })),
  ]

  const MOBILE_FAQ_ITEMS = [
    { id: 1, question: '호텔이나 에어비앤비로도 배송 받을 수 있나요?', answer: '네, 가능합니다. 체크아웃 시 배송지를 호텔·에어비앤비 주소로 입력하시면 됩니다. 프런트에 맡겨달라는 요청사항을 추가하시면 더욱 편리합니다.' },
    { id: 2, question: '메모리 카드도 같이 받을 수 있나요?', answer: '필요한 경우 체크아웃 시 추가하실 수 있습니다. 직접 가져오실 땐 호환 여부(CFexpress Type B, V90 SD 등)를 꼭 확인해주세요.' },
    { id: 3, question: '현장에서 장비에 이상이 생겼어요. 어떻게 해야 하나요?', answer: '즉시 고객센터(1588-0033)로 연락 주세요. 상황에 따라 긴급 대체 장비 발송 또는 환불 처리가 가능합니다. 임의 수리 시 보상이 어려울 수 있으니 주의해주세요.' },
    { id: 4, question: '갑작스러운 고장 시 바로 교환 가능한가요?', answer: '재고 상황에 따라 당일 또는 익일 교환이 가능합니다. 고객센터에 먼저 연락 주시면 가장 빠른 방법을 안내해드립니다.' },
    { id: 5, question: '대여 기간을 연장하고 싶으면 어떻게 하나요?', answer: '반납일 24시간 전까지 마이페이지 > 진행 중인 주문에서 연장 신청이 가능합니다. 연장 요금은 등록된 결제 수단으로 자동 청구됩니다.' },
  ]

  const CATEGORIES = [
    { img: '/help/cat-rental.png',   label: '렌탈 방법',   tab: 'basic'   as TabId, iconType: 'camera'  },
    { img: '/help/cat-delivery.png', label: '배송 안내',   tab: 'basic'   as TabId, iconType: 'truck'   },
    { img: '/help/cat-gear.png',     label: '장비 관리',   tab: 'basic'   as TabId, iconType: 'gear'    },
    { img: '/help/cat-members.png',  label: '멤버십 혜택', tab: 'members' as TabId, iconType: 'star'    },
    { img: '/help/cat-return.png',   label: '반납 가이드', tab: 'etc'     as TabId, iconType: 'check'   },
  ]

  function tabCount(tab: TabId): number {
    if (tab === 'all') return faqItems.length
    return faqItems.filter(f => f.help_category === tab).length
  }

  let activeTab = $state<TabId>('all')
  let openFaqIds = $state<Set<string>>(new Set())
  let openMobileIds = $state<Set<number>>(new Set())

  let filteredFaq = $derived(
    activeTab === 'all' ? faqItems : faqItems.filter(f => f.help_category === activeTab)
  )

  function handleCategoryClick(tab: TabId) {
    activeTab = tab
    document.getElementById('faq-section')?.scrollIntoView({ behavior: 'smooth' })
  }

  function toggleFaq(id: string) {
    const next = new Set(openFaqIds)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    openFaqIds = next
  }

  function toggleMobile(id: number) {
    const next = new Set(openMobileIds)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    openMobileIds = next
  }
</script>

<JsonLd data={buildFaqJsonLd(faqItems.map((f) => ({ question: f.title, answer: f.content })))} />

<SeoHead title={HELP_PAGE_TITLE} description={HELP_META_DESCRIPTION} path="/help" />

<svelte:head>
  <title>{HELP_PAGE_TITLE}</title>
  <meta name="description" content={HELP_META_DESCRIPTION} />
</svelte:head>

<!-- ── Page Root ─────────────────────────────────────────────────── -->
<div class="help-root">

  <!-- ── Main Content ───────────────────────────────────────────── -->
  <main class="help-main">

    <!-- ── Hero Section ────────────────────────────────────────── -->
    <section class="hero-section">
      <img src={data.heroBgUrl} alt="Hero background" class="hero-bg" />
      {#if data.isCms}
        <button class="hero-edit-btn" onclick={() => (showHeroBgModal = true)} aria-label="배경 이미지 관리">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3"/>
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
          </svg>
          BG 관리
        </button>
      {/if}
      <div class="hero-gradient"></div>

      <div class="hero-content">
        <div class="hero-heading">
          <h1 class="hero-title">{data.heroTitle || HELP_HERO_DEFAULT_TITLE}</h1>
          <p class="hero-sub">{data.heroSub || HELP_HERO_DEFAULT_SUB}</p>
        </div>

        <!-- Category Cards -->
        <div class="cat-list">
          {#each CATEGORIES as cat}
            <button class="cat-card" onclick={() => handleCategoryClick(cat.tab)} aria-label="{cat.label} FAQ 보기">
              <div class="cat-card-bg"></div>
              <img src={cat.img} alt="" class="cat-card-img" />
              <div class="cat-card-hover"></div>
              <div class="cat-card-content">
                <!-- Icon -->
                {#if cat.iconType === 'camera'}
                  <svg class="cat-icon" fill="none" viewBox="0 0 40 40" aria-hidden="true">
                    <path d="M6 15a3 3 0 0 1 3-3h2l2-3h6l2 3h2a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H9a3 3 0 0 1-3-3V15z" stroke="white" stroke-linecap="round" stroke-width="2"/>
                    <circle cx="20" cy="20" r="4" stroke="white" stroke-width="2"/>
                  </svg>
                {:else if cat.iconType === 'truck'}
                  <svg class="cat-icon" fill="none" viewBox="0 0 40 40" aria-hidden="true">
                    <path d="M5 12h20v12H5zM25 16h5l4 4v6h-9V16z" stroke="white" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"/>
                    <circle cx="10" cy="28" r="2" stroke="white" stroke-width="2"/>
                    <circle cx="30" cy="28" r="2" stroke="white" stroke-width="2"/>
                  </svg>
                {:else if cat.iconType === 'gear'}
                  <svg class="cat-icon" fill="none" viewBox="0 0 40 40" aria-hidden="true">
                    <circle cx="20" cy="20" r="4" stroke="white" stroke-width="2"/>
                    <path d="M20 8v3M20 29v3M8 20H5M35 20h-3M10.7 10.7l2 2M27.3 27.3l2 2M10.7 29.3l2-2M27.3 12.7l2-2" stroke="white" stroke-linecap="round" stroke-width="2"/>
                  </svg>
                {:else if cat.iconType === 'star'}
                  <svg class="cat-icon" fill="none" viewBox="0 0 40 40" aria-hidden="true">
                    <path d="M20 5l3.5 8h8.5l-7 5.5 2.7 8.5L20 22l-7.7 5 2.7-8.5L8 13h8.5z" stroke="white" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"/>
                  </svg>
                {:else}
                  <svg class="cat-icon" fill="none" viewBox="0 0 40 40" aria-hidden="true">
                    <circle cx="20" cy="20" r="12" stroke="white" stroke-width="2"/>
                    <path d="M14 20l4 4 8-8" stroke="white" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"/>
                  </svg>
                {/if}
                <span class="cat-label">{cat.label}</span>
              </div>
            </button>
          {/each}
        </div>
      </div>
    </section>

    <!-- ── Mobile FAQ Guide (< 768px) ──────────────────────────── -->
    <section class="mobile-guide">
      <div class="mobile-guide-header">
        <p class="mobile-guide-title">FAQ ·자주 묻는 질문</p>
      </div>

      <div class="mobile-guide-list">
        {#each MOBILE_FAQ_ITEMS as item}
          {@const open = openMobileIds.has(item.id)}
          <div class="mobile-faq-item">
            <button
              class="mobile-faq-q"
              class:mobile-faq-q-open={open}
              onclick={() => toggleMobile(item.id)}
              aria-expanded={open}
            >
              <span class="mobile-faq-q-text" class:mobile-faq-q-text-open={open}>{item.question}</span>
              <span class="plus-icon-wrap" style:transform={open ? 'rotate(45deg)' : 'none'} aria-hidden="true">
                <svg fill="none" viewBox="0 0 14 14" width="14" height="14">
                  <path d="M1 7H13M7 1V13" stroke={open ? '#201857' : '#C1BBEC'} stroke-linecap="round" stroke-linejoin="round" stroke-width="2"/>
                </svg>
              </span>
            </button>
            {#if open}
              <div class="mobile-faq-a">
                <p class="mobile-faq-a-text">{item.answer}</p>
              </div>
            {/if}
          </div>
        {/each}
      </div>
    </section>

    <!-- ── FAQ Section ──────────────────────────────────────────── -->
    <section class="faq-section" id="faq-section">

      <!-- Section header -->
      <div class="faq-header">
        <span class="faq-header-label">Order Faq</span>
      </div>

      <!-- Tab bar -->
      <div class="tab-bar">
        {#each TABS as tab}
          <button
            class="tab-btn"
            class:tab-btn-active={activeTab === tab.id}
            onclick={() => (activeTab = tab.id)}
          >
            <span class="tab-label">{tab.label}</span>
            <span class="tab-count">{tabCount(tab.id)}</span>
          </button>
        {/each}
      </div>

      <!-- FAQ accordion list -->
      <div class="faq-list">
        {#each filteredFaq as item (item.id)}
          {@const open = openFaqIds.has(item.id)}
          <div class="faq-item">
            <button
              class="faq-q"
              onclick={() => toggleFaq(item.id)}
              aria-expanded={open}
            >
              <span class="faq-q-text">{item.title}</span>
              <span class="plus-icon-wrap" style:transform={open ? 'rotate(45deg)' : 'none'} aria-hidden="true">
                <svg fill="none" viewBox="0 0 14 14" width="12" height="12">
                  <path d="M1 7H13M7 1V13" stroke="#553FE0" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"/>
                </svg>
              </span>
            </button>
            {#if open}
              <div class="faq-a">
                {#if item.content_blocks}
                  <!-- 빠른답변을 공통 문서 편집기로 쓴 경우 — 편집기 서식(글자 서식·이미지·동영상·표)을 그대로 보여준다(서버에서 정화 완료) -->
                  <div class="faq-a-rich rc-content">
                    {#each item.content_blocks as block}
                      {#if block.type === 'text'}
                        <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                        {@html block.html}
                      {:else if block.type === 'html'}
                        <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                        {@html block.content}
                      {:else if block.type === 'image'}
                        <div class="rc-images rc-images--{block.layout}" style={imageBlockStyle(block.width, block.align)}>
                          {#each block.images.filter((img) => !img.isHead) as img}
                            <figure class="rc-fig"><ImageLink href={img.href} label={img.alt}><img class="rc-img" src={img.url} alt={img.alt} loading="lazy" /></ImageLink></figure>
                          {/each}
                        </div>
                      {:else if block.type === 'youtube'}
                        <div class="rc-youtube" style={imageBlockStyle(block.width, block.align)}>
                          <iframe src="https://www.youtube.com/embed/{block.videoId}?rel=0" title="유튜브 동영상" loading="lazy" allow="encrypted-media; picture-in-picture" allowfullscreen></iframe>
                        </div>
                      {:else if block.type === 'divider'}
                        <hr />
                      {:else if block.type === 'link-entry'}
                        <a href={block.url} target="_blank" rel="noopener noreferrer">{block.text}</a>
                      {/if}
                    {/each}
                  </div>
                {:else}
                  <p class="faq-a-text">{item.content}</p>
                {/if}
              </div>
            {/if}
          </div>
        {/each}
      </div>
    </section>

  </main>

</div>

<BottomTabBar />

{#if showHeroBgModal}
  <HelpHeroBgModal
    initialImages={data.heroBgImages}
    initialMode={data.heroBgMode}
    initialTitle={data.heroTitle}
    initialSub={data.heroSub}
    onclose={() => (showHeroBgModal = false)}
  />
{/if}

<style>
/* ── Root ───────────────────────────────────────────────────────── */
.help-root {
  min-height: 100dvh; /* 100vh 툴바 재계산 잔떨림 방지 — 되돌리지 말 것(front-uiux §19) */
  background: var(--cs-lilac);
  display: flex;
  flex-direction: column;
}

/* ── Main ───────────────────────────────────────────────────────── */
.help-main {
  flex: 1;
  width: 100%;
  max-width: 1240px;
  margin: 0 auto;
  /* 모바일 하단 100px(2026-10-09, 기존 24px에서 확대) — 하단 탭바(70px)가 스크롤 끝에서 다시 나타나도 마지막 FAQ가 가려지지 않게 하는
     탭바 기준 여백(70px + 30px, 내정보 계열 화면과 동일 값). 768px 이상은 아래 min-width 규칙이 덮어쓴다 */
  padding: var(--layout-mob-gnb-offset) 16px 100px;
  display: flex;
  flex-direction: column;
  gap: 24px;
}

/* ── Hero ───────────────────────────────────────────────────────── */
.hero-section {
  position: relative;
  width: 100%;
  overflow: hidden;
  border-radius: 30px;
  min-height: 600px;
}

.hero-bg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.hero-gradient {
  position: absolute;
  inset: 0;
  background: linear-gradient(to bottom, transparent 0%, rgba(16,11,50,0.4) 50%, rgba(16,11,50,0.85) 100%);
}

.hero-edit-btn {
  position: absolute;
  top: 16px;
  right: 16px;
  z-index: 10;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  background: rgba(16, 11, 50, 0.65);
  color: rgba(255, 255, 255, 0.9);
  border: 1px solid rgba(255, 255, 255, 0.25);
  border-radius: var(--radius-xl);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  backdrop-filter: blur(6px);
  transition: background 0.15s, color 0.15s;
  min-height: 44px;
}
.hero-edit-btn:hover {
  background: rgba(59, 47, 138, 0.85);
  color: #fff;
  border-color: rgba(255, 255, 255, 0.4);
}

.hero-content {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  gap: 24px;
  padding: 96px 20px 24px;
  min-height: 600px;
}

.hero-heading {
  display: flex;
  flex-direction: column;
  gap: 12px;
  color: white;
}

.hero-title {
  white-space: pre-line;
  font-family: 'SB AggroOTF', 'Black Han Sans', sans-serif;
  font-weight: 700;
  font-size: 28px;
  line-height: 1.2;
  margin: 0;
}

.hero-sub {
  white-space: pre-line;
  font-family: 'Noto Sans KR', sans-serif;
  font-weight: 900;
  font-size: 13px;
  line-height: 1.6;
  color: rgba(255,255,255,0.9);
  margin: 0;
}

/* ── Category cards ─────────────────────────────────────────────── */
.cat-list {
  display: flex;
  gap: 12px;
  overflow-x: auto;
  overflow-y: hidden;
  padding-bottom: 4px;
  scroll-snap-type: x mandatory;
  -ms-overflow-style: none;
  scrollbar-width: none;
}
.cat-list::-webkit-scrollbar { display: none; }

.cat-card {
  scroll-snap-align: start;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px;
  border-radius: 20px;
  width: 120px;
  height: 110px;
  position: relative;
  overflow: hidden;
  border: none;
  cursor: pointer;
  transition: transform 0.3s;
}
.cat-card:hover { transform: scale(1.05); }

.cat-card-bg {
  position: absolute;
  inset: 0;
  background: #242c48;
  border-radius: 20px;
}

.cat-card-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: 20px;
  opacity: 0.3;
  transition: transform 0.5s, opacity 0.3s;
}
.cat-card:hover .cat-card-img { transform: scale(1.1); opacity: 0.5; }

.cat-card-hover {
  position: absolute;
  inset: 0;
  border-radius: 20px;
  background: rgba(255,255,255,0);
  transition: background 0.3s;
}
.cat-card:hover .cat-card-hover { background: rgba(255,255,255,0.1); }

.cat-card-content {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  transition: transform 0.3s;
}
.cat-card:hover .cat-card-content { transform: translateY(-8px); }

.cat-icon {
  width: 36px;
  height: 36px;
}

.cat-label {
  font-family: 'Noto Sans KR', sans-serif;
  font-weight: 700;
  font-size: 11px;
  color: white;
  letter-spacing: -0.5px;
  white-space: nowrap;
}

/* ── Mobile FAQ Guide ───────────────────────────────────────────── */
.mobile-guide {
  background: var(--cs-purple-dark);
  border-radius: 0 50px 0 50px;
  overflow: hidden;
  margin: 0 -16px;
  width: calc(100% + 32px);
}

.mobile-guide-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 50px 25px;
}

.mobile-guide-title {
  font-family: 'Noto Sans KR', sans-serif;
  font-weight: 900;
  font-size: 24px;
  color: white;
  line-height: 1.6;
  letter-spacing: -0.5px;
  white-space: nowrap;
  margin: 0;
}

.mobile-guide-list {
  display: flex;
  flex-direction: column;
  gap: 30px;
  padding: 0 25px 100px;
}

.mobile-faq-item { width: 100%; display: flex; flex-direction: column; }

.mobile-faq-q {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 20px;
  padding: 20px 25px;
  border-radius: 20px;
  border: none;
  cursor: pointer;
  background: var(--cs-purple);
  text-align: left;
  transition: background 0.15s;
}
.mobile-faq-q-open { background: var(--cs-purple-pale); }
.mobile-faq-q:not(.mobile-faq-q-open):hover { background: #4e3fa8; }

.mobile-faq-q-text {
  flex: 1;
  font-family: 'Noto Sans KR', sans-serif;
  font-weight: 700;
  font-size: 16px;
  line-height: 1.6;
  letter-spacing: -0.5px;
  color: white;
}
.mobile-faq-q-text-open { color: var(--cs-purple); }

.mobile-faq-a { padding: 15px 25px; }
.mobile-faq-a-text {
  font-family: 'Noto Sans KR', sans-serif;
  font-weight: 700;
  font-size: 14px;
  color: white;
  line-height: 2;
  letter-spacing: -0.5px;
  margin: 0;
}

/* ── FAQ Section (PC) ───────────────────────────────────────────── */
.faq-section {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 24px;
  margin-top: 56px;
}

@media (min-width: 768px) {
  .faq-section { margin-top: 32px; }
}

.faq-header {
  display: flex;
  align-items: center;
  gap: 8px;
}

.faq-header-label {
  font-family: 'Tilt Warp', sans-serif;
  font-size: 16px;
  color: var(--cs-text);
  letter-spacing: -0.5px;
}


.tab-bar {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

.tab-btn {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 20px;
  border-radius: 16px;
  border: none;
  background: var(--cs-purple);
  color: white;
  cursor: pointer;
  width: 100%;
  transition: background 0.15s;
  font-family: 'Tilt Warp', sans-serif;
  font-size: 14px;
  letter-spacing: -0.5px;
}
.tab-btn:hover:not(.tab-btn-active) { background: #4e3fa8; }
.tab-btn-active { background: var(--cs-red); }

.tab-label { white-space: nowrap; }

.tab-count {
  font-family: 'Noto Sans KR', sans-serif;
  font-weight: 700;
  font-size: 12px;
  line-height: 1;
}

.faq-list {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.faq-item { width: 100%; }

.faq-q {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 20px 24px;
  background: var(--cs-purple-op10);
  border-radius: 20px;
  border: none;
  cursor: pointer;
  text-align: left;
  transition: background 0.15s;
}
.faq-q:hover { background: #d5d0ef; }

.faq-q-text {
  flex: 1;
  font-family: 'Noto Sans KR', sans-serif;
  font-weight: 700;
  font-size: 14px;
  color: var(--cs-text);
  letter-spacing: -0.5px;
  line-height: 1.6;
}

.plus-icon-wrap {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: transform 0.2s;
}

.faq-a {
  margin-top: 8px;
  padding: 20px 24px;
  background: rgba(255,255,255,0.7);
  border-radius: 20px;
  border: 1px solid var(--cs-purple-op10);
}

.faq-a-rich {
  font-family: 'Noto Sans KR', sans-serif;
  font-size: 13px;
  color: var(--cs-purple);
  line-height: 1.7;
  letter-spacing: -0.3px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.faq-a-rich :global(p) { margin: 0; }

.faq-a-text {
  font-family: 'Noto Sans KR', sans-serif;
  font-size: 13px;
  color: var(--cs-purple);
  line-height: 1.7;
  letter-spacing: -0.3px;
  margin: 0;
}


/* ── Responsive: 768px+ ─────────────────────────────────────────── */
@media (min-width: 768px) {
  .help-main {
    padding: var(--layout-pc-gnb-offset) 24px 32px;
    gap: 32px;
    max-width: calc(var(--layout-pc-max) + 48px); /* 좌우 패딩 24px 제외한 콘텐츠(히어로 포함) 폭 = 1240px */
  }

  .hero-section {
    border-radius: 50px;
    min-height: 500px;
  }

  .hero-content {
    padding: 240px 40px 40px;
    gap: 40px;
  }

  .hero-heading { gap: 20px; }

  .hero-title { font-size: 48px; }
  .hero-sub { font-size: 18px; }

  .cat-list { gap: 20px; }

  .cat-card {
    border-radius: 30px;
    width: 160px;
    height: 130px;
    padding: 16px;
  }
  .cat-card-bg { border-radius: 30px; }
  .cat-card-img { border-radius: 30px; }
  .cat-card-hover { border-radius: 30px; }
  .cat-icon { width: 40px; height: 40px; }
  .cat-label { font-size: 13px; }

  .mobile-guide { display: none; }

  .faq-section { gap: 32px; }

  .faq-header-label { font-size: 20px; }

  .tab-bar {
    grid-template-columns: repeat(4, 1fr);
  }

  .tab-btn {
    padding: 16px 32px;
    border-radius: 24px;
    font-size: 16px;
  }
  .tab-count { font-size: 14px; }

  .faq-list { gap: 20px; }

  .faq-q {
    padding: 24px 40px;
    border-radius: 30px;
  }
  .faq-q-text { font-size: 16px; }
  .faq-a { padding: 20px 40px; border-radius: 24px; }
  .faq-a-text { font-size: 15px; }

}

/* ── Responsive: 1024px+ ────────────────────────────────────────── */
@media (min-width: 1024px) {
  .help-main {
    padding: var(--layout-pc-gnb-offset) 20px 40px;
    gap: 40px;
  }

  .hero-title { font-size: 60px; }
  .hero-sub { font-size: 22px; }
  .hero-content { padding: 300px 50px 50px; }

  .cat-card { width: 200px; height: 150px; padding: 20px; }
  .cat-label { font-size: 14px; }

  .tab-btn {
    padding: 20px 40px;
    border-radius: 30px;
    font-size: 18px;
  }
  .faq-section { gap: 40px; margin-top: 40px; }
  .faq-list { gap: 32px; }

}
</style>
