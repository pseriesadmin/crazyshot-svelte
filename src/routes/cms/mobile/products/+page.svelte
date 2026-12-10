<script lang="ts">
  import { goto } from '$app/navigation'
  import { csToast } from '$lib/utils/toast'
  import { browser } from '$app/environment'
  import { page } from '$app/state'
  import { matchesSearch } from '$lib/utils/chosungSearch'
  import { identifyQrPayload } from '$lib/utils/qrProductId'
  import { scrollPeek } from '$lib/utils/scrollPeek'
  import { tabScroller } from '$lib/utils/tabScroller'
  import CmsHelpBubble from '$lib/components/cms/CmsHelpBubble.svelte'
  import MobileChatFab from '$lib/components/cms/MobileChatFab.svelte'
  import FabCountBadge from '$lib/components/cms/FabCountBadge.svelte'
  import { mobileNewRentals } from '$lib/stores/mobileNewRentals.svelte'
  import ChevronIcon from '$lib/components/common/ChevronIcon.svelte'
  import QrScannerOverlay from '$lib/components/common/QrScannerOverlay.svelte'
  import type { PageData } from './$types'

  interface Props { data: PageData }
  let { data }: Props = $props()

  // 홈(대시보드)에서 카테고리 버튼·검색을 실행하면 ?category=·?q= 로 넘어와 바로 그 결과가 보인다
  let searchQuery = $state(page.url.searchParams.get('q') ?? '')
  let selectedCategory = $state(page.url.searchParams.get('category') ?? 'all')
  let visibleCount = $state(10)
  let sentinel: HTMLDivElement | null = $state(null)

  // 정렬·보기 옵션 (목록보기 / 썸네일형 병렬보기)
  // 상품 상세로 이동 후 되돌아오면 이 컴포넌트가 재마운트되며 $state 기본값으로 리셋되므로,
  // sessionStorage에 저장해 같은 탭 세션 동안 선택한 보기 방식이 유지되도록 함
  const VIEW_MODE_KEY = 'cms-mobile-view-mode'
  let viewMode = $state<'list' | 'grid'>(
    browser && sessionStorage.getItem(VIEW_MODE_KEY) === 'grid' ? 'grid' : 'list'
  )
  let sortAsc = $state(true)

  $effect(() => {
    if (browser) sessionStorage.setItem(VIEW_MODE_KEY, viewMode)
  })

  // NLSearch(자연어검색엔진) 랭킹 — 필터링 자체는 기존 chosungSearch가 그대로 담당하고,
  // 검색어가 있을 때만 관련도 순으로 재정렬해 검색 기능성을 보강한다 (nlsearch.md §2 정본 재사용).
  let nlRankIds = $state<string[] | null>(null)
  let nlSearchTimer: ReturnType<typeof setTimeout> | undefined

  $effect(() => {
    const q = searchQuery.trim()
    if (!browser) return
    clearTimeout(nlSearchTimer)
    if (!q) {
      nlRankIds = null
      return
    }
    nlSearchTimer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/cms/mobile-search-rank?q=${encodeURIComponent(q)}`)
        if (!res.ok) return
        const body = await res.json()
        nlRankIds = Array.isArray(body.ids) ? body.ids : null
      } catch {
        // 네트워크 실패 시 기존 chosung 필터 결과만 사용 (조용히 무시)
      }
    }, 250)
  })

  const filtered = $derived.by(() => {
    const inCategory = data.products
      .filter(p => selectedCategory === 'all' || p.category === selectedCategory)
    let base = inCategory.filter(p => matchesSearch({ name: p.name, product_code: p.product_code }, searchQuery))
    const q = searchQuery.trim()
    // 글자 일치가 적으면 검색엔진(동의어·키워드·사양)이 찾은 상품도 목록에 포함
    if (q && nlRankIds && base.length <= 3) {
      const found = new Set(nlRankIds)
      const matched = new Set(base.map(p => p.id))
      base = base.concat(inCategory.filter(p => found.has(p.id) && !matched.has(p.id)))
    }

    if (q && nlRankIds && nlRankIds.length > 0) {
      const rankOrder = new Map(nlRankIds.map((id, i) => [id, i]))
      return base.slice().sort((a, b) => {
        const ra = rankOrder.has(a.id) ? rankOrder.get(a.id)! : Infinity
        const rb = rankOrder.has(b.id) ? rankOrder.get(b.id)! : Infinity
        if (ra !== rb) return ra - rb
        return a.name.localeCompare(b.name, 'ko')
      })
    }

    return base.slice().sort((a, b) => sortAsc ? a.name.localeCompare(b.name, 'ko') : b.name.localeCompare(a.name, 'ko'))
  })

  // filtered에서 visibleCount개만 슬라이스해 DOM에 렌더링 (무한스크롤용)
  const visibleProducts = $derived(filtered.slice(0, visibleCount))

  // 검색어·카테고리 변경 시 렌더링 개수를 첫 10개로 리셋
  $effect(() => {
    void (selectedCategory + searchQuery) // 두 필터를 읽어 의존성으로 등록 — visibleCount 쓰기만 하므로 루프 없음
    visibleCount = 10
  })

  // IntersectionObserver: sentinel이 뷰포트에 들어오면 10개씩 추가 렌더링 (cleanup으로 disconnect)
  $effect(() => {
    const el = sentinel
    if (!el || !browser) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          visibleCount = Math.min(visibleCount + 10, filtered.length)
        }
      },
      { rootMargin: '0px 0px 200px 0px' }
    )
    observer.observe(el)
    return () => observer.disconnect()
  })

  function toggleSort(): void {
    sortAsc = !sortAsc
  }

  function thumbUrl(imageUrls: string[]): string {
    const first = imageUrls[0]
    if (!first) return ''
    if (first.includes('/large_')) return first.replace('/large_', '/thumb_')
    return first
  }

  // ── QR 스캐너 ──────────────────────────────────────────
  let showQrScanner = $state(false)

  // 플로팅 메뉴 스크롤 인터랙션 — 업스크롤 시 절반 숨김, 다운스크롤 시 튀어나오며 노출
  let fabPeek = $state(false)

  function handleQrDetected(raw: string): boolean {
    const result = identifyQrPayload(raw)
    if (result.type === 'member') {
      // 회원 QR — 모바일에서는 회원정보를 열지 않고 안내만 한다(회원정보는 PC 관리자에서 확인)
      csToast.warning('회원정보는 PC 관리자에서 확인 가능합니다.')
      return true
    }
    if (result.type === 'reservation') {
      goto(`/cms/mobile/qr/reservation/${encodeURIComponent(result.value)}`)
      return true
    }
    if (result.type === 'product') {
      goto(`/cms/mobile/qr/${result.value}`)
      return true
    }
    return false
  }
</script>

<div class="mob-page">
  <!-- 카테고리 탭 — PC CMS 상품목록과 동일한 카테고리 값(code_mapping_groups.default_category) 재사용 -->
  <div class="cat-tabs" role="tablist" aria-label="상품 카테고리" use:tabScroller={selectedCategory}>
    <button
      role="tab"
      type="button"
      aria-selected={selectedCategory === 'all'}
      class="cat-tab"
      class:active={selectedCategory === 'all'}
      onclick={() => (selectedCategory = 'all')}
    >전체</button>
    {#each data.categories as cat (cat.value)}
      <button
        role="tab"
        type="button"
        aria-selected={selectedCategory === cat.value}
        class="cat-tab"
        class:active={selectedCategory === cat.value}
        onclick={() => (selectedCategory = cat.value)}
      >{cat.label}</button>
    {/each}
  </div>

  <div class="search-wrap">
    <input
      type="search"
      class="search-input"
      placeholder="상품명·자음·품번 검색 (예: 소니, ㅅㄴ, CAM)"
      bind:value={searchQuery}
      aria-label="상품 검색"
    />
  </div>

  <div class="list-toolbar">
    <!-- 정렬 아이콘을 누르면(터치) 현재 적용된 정렬값을 풍선(CmsHelpBubble)으로 보여 준다 -->
    <CmsHelpBubble text={`이름순 · ${sortAsc ? '오름차순' : '내림차순'}`}>
      <button
        type="button"
        class="toolbar-btn"
        onclick={toggleSort}
        aria-label={sortAsc ? '이름순 오름차순 정렬 중 — 클릭 시 내림차순' : '이름순 내림차순 정렬 중 — 클릭 시 오름차순'}
        title="정렬"
      >
        <svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 30 30" fill="none" aria-hidden="true">
          <rect width="30" height="30" rx="15" fill="rgba(59,47,138,0.08)"/>
          <path d="M12.999 12V21L9 16.7651M17 18V9L21 13.2349"
            stroke="#3B2F8A"
            stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </button>
    </CmsHelpBubble>

    <div class="toolbar-view-group" role="group" aria-label="보기 방식 선택">
      <button
        type="button"
        class="toolbar-btn"
        onclick={() => (viewMode = 'list')}
        aria-pressed={viewMode === 'list'}
        aria-label="목록보기"
        title="목록보기"
      >
        <svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 30 30" fill="none" aria-hidden="true">
          <rect x="0" y="0" width="30" height="30" rx="10" fill={viewMode === 'list' ? '#C1BBEC' : '#F6F6F6'}/>
          <path d="M10 12H20.5M10 18.7778H16.5"
            stroke={viewMode === 'list' ? '#3B2F8A' : '#AAAAAA'}
            stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </button>
      <button
        type="button"
        class="toolbar-btn"
        onclick={() => (viewMode = 'grid')}
        aria-pressed={viewMode === 'grid'}
        aria-label="썸네일형 병렬보기"
        title="썸네일형 병렬보기"
      >
        <svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 30 30" fill="none" aria-hidden="true">
          <rect x="0" y="0" width="30" height="30" rx="10" fill={viewMode === 'grid' ? '#C1BBEC' : '#F6F6F6'}/>
          <rect x="6" y="11" width="8" height="8" rx="2.5" fill={viewMode === 'grid' ? '#3B2F8A' : '#AAAAAA'}/>
          <rect x="16" y="11" width="8" height="8" rx="2.5" fill={viewMode === 'grid' ? '#3B2F8A' : '#AAAAAA'}/>
        </svg>
      </button>
    </div>
  </div>

  {#if filtered.length === 0}
    <div class="no-data">검색 결과가 없습니다.</div>
  {:else if viewMode === 'grid'}
    <ul class="product-grid" role="list">
      {#each visibleProducts as product (product.id)}
        <li>
          <button
            type="button"
            class="product-card"
            onclick={() => goto(`/cms/mobile/${product.id}`)}
          >
            <div class="product-card-thumb-wrap">
              {#if thumbUrl(product.image_urls)}
                <img
                  src={thumbUrl(product.image_urls)}
                  alt={product.name}
                  class="product-card-thumb"
                  loading="lazy"
                />
              {:else}
                <div class="product-thumb-placeholder" aria-hidden="true">📦</div>
              {/if}
            </div>
            <div class="product-card-info">
              <span class="product-name">{product.name}</span>
              {#if product.product_code}
                <span class="product-code">{product.product_code}</span>
              {/if}
            </div>
          </button>
        </li>
      {/each}
    </ul>
  {:else}
    <ul class="product-list" role="list">
      {#each visibleProducts as product (product.id)}
        <li>
          <button
            type="button"
            class="product-item"
            onclick={() => goto(`/cms/mobile/${product.id}`)}
          >
            <div class="product-thumb-wrap">
              {#if thumbUrl(product.image_urls)}
                <img
                  src={thumbUrl(product.image_urls)}
                  alt={product.name}
                  class="product-thumb"
                  loading="lazy"
                />
              {:else}
                <div class="product-thumb-placeholder" aria-hidden="true">📦</div>
              {/if}
            </div>
            <div class="product-info">
              <span class="product-name">{product.name}</span>
              {#if product.product_code}
                <!-- products.md §2-1: 부모는 품번이 영구히 없는 게 정상 — 레거시 부모만 자체
                     product_code를 가짐. 없다고 "미발행"으로 표시하지 않음(발행 예정 아님) -->
                <span class="product-code">{product.product_code}</span>
              {/if}
            </div>
            <span class="product-arrow"><ChevronIcon /></span>
          </button>
        </li>
      {/each}
    </ul>
  {/if}

  {#if visibleCount < filtered.length}
    <div bind:this={sentinel} class="scroll-sentinel" aria-hidden="true">불러오는 중...</div>
  {/if}
</div>

<!-- 플로팅 아이콘 메뉴 그룹 (대여목록 + 카메라, 하단 우측 고정) -->
<div class="fab-group" class:peek={fabPeek} use:scrollPeek={(v) => (fabPeek = v)}>
  <MobileChatFab />
  <button
    type="button"
    class="rental-list-fab"
    onclick={() => goto('/cms/mobile/rentals')}
    aria-label="대여 목록"
    title="대여 목록"
  >
    <svg xmlns="http://www.w3.org/2000/svg" width="75" height="75" viewBox="0 0 50 50" fill="none" aria-hidden="true">
      <circle cx="25" cy="25" r="25" fill="#3B2F8A"/>
      <g transform="translate(16.5, 13.5)">
        <path d="M5.50195 0.552734V0H11.4268V0.552734C11.4269 0.0478777 11.4273 0.00376604 11.4277 0H11.4521C11.4617 0.000207732 11.4733 0.000442309 11.4854 0.000976562C11.5102 0.0020945 11.5413 0.00449327 11.5762 0.0078125C11.6461 0.0144915 11.7373 0.0265941 11.8418 0.0498047C12.0492 0.0959336 12.3309 0.18971 12.6162 0.379883C13.0867 0.693805 13.4563 1.19576 13.6133 1.9043C14.1644 1.95503 14.5826 2.04988 14.9473 2.23047C15.6296 2.56854 16.1845 3.10811 16.5322 3.77148C16.9275 4.52581 16.9277 5.51345 16.9277 7.48828V16.5166C16.9277 18.4914 16.9275 19.4791 16.5322 20.2334C16.1845 20.8969 15.6297 21.4363 14.9473 21.7744C14.1714 22.1587 13.1553 22.1592 11.124 22.1592H5.80371C3.77246 22.1592 2.75635 22.1588 1.98047 21.7744C1.29818 21.4363 0.743199 20.8968 0.395508 20.2334C0.000285467 19.4791 7.97912e-10 18.4913 0 16.5166V7.48828C1.06551e-08 5.51345 0.000185887 4.52581 0.395508 3.77148C0.743212 3.10806 1.29813 2.56857 1.98047 2.23047C2.34492 2.04993 2.7628 1.95507 3.31348 1.9043C3.47046 1.19536 3.8417 0.693827 4.3125 0.379883C4.59801 0.189565 4.87948 0.095915 5.08691 0.0498047C5.19155 0.0265825 5.28265 0.0144769 5.35254 0.0078125C5.38751 0.00448526 5.41847 0.00208781 5.44336 0.000976562C5.45551 0.000442312 5.46699 0.000207629 5.47656 0H5.50098C5.50145 0.00462108 5.50179 0.0532855 5.50195 0.552734ZM4.83594 15.6426C4.14581 15.6428 3.58602 16.2024 3.58594 16.8926C3.58595 17.5828 4.14576 18.1424 4.83594 18.1426H8.46289C9.15324 18.1426 9.71288 17.5829 9.71289 16.8926C9.7128 16.2023 9.15319 15.6426 8.46289 15.6426H4.83594ZM4.83594 10.752C4.14597 10.7522 3.58628 11.312 3.58594 12.002C3.58594 12.6922 4.14575 13.2518 4.83594 13.252H12.0908C12.781 13.2518 13.3408 12.6922 13.3408 12.002C13.3405 11.312 12.7808 10.7521 12.0908 10.752H4.83594ZM4.83594 5.8623C4.14581 5.86251 3.58602 6.42215 3.58594 7.1123C3.58594 7.80254 4.14575 8.3621 4.83594 8.3623H12.0908C12.781 8.36214 13.3408 7.80256 13.3408 7.1123C13.3407 6.42212 12.781 5.86247 12.0908 5.8623H4.83594Z" fill="white"/>
      </g>
    </svg>
    <FabCountBadge count={mobileNewRentals.count} />
  </button>

  <button
    type="button"
    class="qr-fab"
    onclick={() => (showQrScanner = true)}
    aria-label="QR 코드 스캔"
    title="상품 QR 스캔"
  >
    <svg xmlns="http://www.w3.org/2000/svg" width="75" height="75" viewBox="0 0 50 50" fill="none" aria-hidden="true">
      <circle cx="25" cy="25" r="25" fill="#3B2F8A"/>
      <g transform="translate(14.6, 17)">
        <path d="M16.8008 0C19.0097 0.000212977 20.8008 1.79099 20.8008 4V12C20.8008 14.209 19.0097 15.9998 16.8008 16H4C1.79104 15.9998 0 14.209 0 12V4C0 1.79099 1.79104 0.000211051 4 0H16.8008ZM10.4004 4C8.19137 4 6.40059 5.79103 6.40039 8C6.4006 10.209 8.19138 12 10.4004 12C12.6094 12 14.4002 10.209 14.4004 8C14.4002 5.79103 12.6094 4 10.4004 4ZM16.8008 2.40039C15.9172 2.40039 15.2004 3.11651 15.2002 4C15.2004 4.88348 15.9173 5.60059 16.8008 5.60059C17.6841 5.60038 18.4002 4.88335 18.4004 4C18.4002 3.11664 17.6841 2.4006 16.8008 2.40039Z" fill="white"/>
      </g>
    </svg>
  </button>
</div>

<QrScannerOverlay
  bind:open={showQrScanner}
  onDetected={handleQrDetected}
  onClose={() => (showQrScanner = false)}
/>

<style>
  .mob-page {
    display: flex;
    flex-direction: column;
    flex: 1;
    background: var(--cs-lilac);
  }

  /* 카테고리 탭 */
  .cat-tabs {
    display: flex;
    gap: 9px; /* 버튼 간격 6→9px(+50%) */
    padding: 0 14px; /* 서브 GNB 아래 공통 여백(20px)만 남기고 위 여백 제거 */
    overflow-x: auto;
    scrollbar-width: none;
    -webkit-overflow-scrolling: touch;
  }
  .cat-tabs::-webkit-scrollbar { display: none; }
  /* 가로 스크롤 인터랙션 — 탭이 눈에 맞게 멈추고(snap), 더 볼 내용이 있는 쪽 가장자리는 흐려진다 */
  .cat-tabs { scroll-snap-type: x proximity; scroll-padding: 0 14px; overscroll-behavior-x: contain; cursor: grab; }
  .cat-tabs:global(.has-left.has-right) { -webkit-mask-image: linear-gradient(90deg, transparent 0, #000 28px, #000 calc(100% - 28px), transparent 100%); mask-image: linear-gradient(90deg, transparent 0, #000 28px, #000 calc(100% - 28px), transparent 100%); }
  .cat-tabs:global(.has-left:not(.has-right)) { -webkit-mask-image: linear-gradient(90deg, transparent 0, #000 28px); mask-image: linear-gradient(90deg, transparent 0, #000 28px); }
  .cat-tabs:global(.has-right:not(.has-left)) { -webkit-mask-image: linear-gradient(270deg, transparent 0, #000 28px); mask-image: linear-gradient(270deg, transparent 0, #000 28px); }
  /* 스크롤 속도에 따라 버튼이 살짝 기울었다가(--tab-skew, tabScroller가 설정) 스프링으로 돌아온다 */
  /* 양끝 고무줄 — 끝에서 더 끌면 버튼이 저항을 받으며 따라 늘어났다가, 놓으면 용수철로 튕겨 돌아온다(--tab-pull, tabScroller가 설정) */
  .cat-tabs { overscroll-behavior-x: none; }
  .cat-tab { translate: calc(var(--tab-pull, 0) * 1px) 0; transition: transform 0.45s cubic-bezier(0.22, 1.5, 0.36, 1), background 0.12s, color 0.12s; }
  .cat-tabs:global(.tabs-release) .cat-tab { transition: translate 0.85s cubic-bezier(0.22, 1.6, 0.36, 1), background 0.12s, color 0.12s, transform 0.45s cubic-bezier(0.22, 1.5, 0.36, 1); }
  .cat-tab { scroll-snap-align: center; transform: skewX(calc(var(--tab-skew, 0) * 1deg)); }
  .cat-tab:active { transform: skewX(calc(var(--tab-skew, 0) * 1deg)) scale(0.92); }
  @media (prefers-reduced-motion: reduce) { .cat-tab { transform: none; } }

  .cat-tab {
    flex-shrink: 0;
    padding: 7px 14px; /* 상하 패딩 축소(11→7px, Stephen 지시 2026-11-25) */
    border: none;
    border-radius: var(--radius-xl);
    background: var(--cs-white);
    color: var(--cs-text-mid);
    font-size: 13px;
    font-weight: 700;
    cursor: pointer;
    min-height: 34px; /* 패딩 축소가 높이에 반영되도록 44→34px */
    white-space: nowrap;
    transition: background 0.12s, color 0.12s, transform 0.45s cubic-bezier(0.22, 1.5, 0.36, 1);
  }
  .cat-tab.active { background: var(--cs-purple); color: var(--cs-white); }

  .search-wrap {
    padding: 0 14px;
    margin: 12px 0 14px; /* 위·아래 간격은 이 블록의 바깥 여백 */
    background: var(--cs-lilac);
  }

  .search-input {
    width: 100%;
    background: var(--cs-white);
    border: none;
    border-radius: var(--radius-lg);
    padding: 15px 16px;
    font-size: 15px;
    color: var(--cs-text);
    height: 50px;
  }
  .search-input::placeholder { color: var(--cs-text-placeholder); }
  .search-input:focus { outline: 2px solid var(--cs-focus-ring); outline-offset: -2px; }

  .no-data {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 14px;
    color: var(--cs-text-light);
    padding: 48px 20px;
  }

  /* 정렬 · 보기방식 툴바 */
  .list-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 21px;
    margin-top: 28px; /* 위 간격은 이 블록의 바깥 여백 */
  }

  .toolbar-btn {
    display: flex;
    align-items: center;
    gap: 4px;
    background: transparent;
    border: none;
    color: var(--cs-text-mid);
    font-size: 13px;
    font-weight: 700;
    padding: 0;
    cursor: pointer;
    line-height: 0;
  }

  .toolbar-view-group {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .product-list {
    list-style: none;
    margin: 44px 0 0;
    padding: 0 12px 54px;
    display: flex;
    flex-direction: column;
    gap: 28px;
  }

  /* 썸네일형 병렬보기 (가로 최대 2개) */
  .product-grid {
    list-style: none;
    margin: 22px 0 0;
    padding: 0 12px 54px;
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 12px;
  }
  .product-grid > li {
    min-width: 0;
  }

  .product-card {
    display: flex;
    flex-direction: column;
    gap: 20px;
    background: var(--cs-white);
    border: none;
    border-radius: var(--radius-lg);
    padding: 20px;
    cursor: pointer;
    text-align: left;
    width: 100%;
    min-width: 0;
    transition: background 0.12s;
  }
  .product-card:active { background: rgba(59,47,138,0.06); }

  .product-card-thumb-wrap {
    width: 100%;
    aspect-ratio: 1 / 1;
    border-radius: 12px;
    overflow: hidden;
    background: var(--cs-surface-gray);
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .product-card-thumb {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .product-card-info {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .product-item {
    display: flex;
    align-items: center;
    gap: 12px;
    background: var(--cs-white);
    border: none;
    border-radius: var(--radius-lg);
    padding: 25px 18px;
    cursor: pointer;
    text-align: left;
    width: 100%;
    min-height: 64px;
    transition: background 0.12s;
  }
  .product-item:active { background: rgba(59,47,138,0.06); }

  .product-thumb-wrap {
    width: 81px;
    height: 81px;
    border-radius: var(--radius-sm);
    overflow: hidden;
    flex-shrink: 0;
    background: var(--cs-surface-gray);
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .product-thumb {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .product-thumb-placeholder {
    font-size: 20px;
  }

  .product-info {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }

  .product-name {
    font-size: 15px;
    font-weight: 600;
    color: var(--cs-text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .product-code {
    font-size: 12px;
    color: var(--cs-text-mid);
  }

  .product-arrow {
    flex-shrink: 0;
  }

  /* ── QR FAB — 아이콘 SVG 자체에 원형 배경(#3B2F8A) 포함, 버튼은 크기·위치만 담당 ── */
  /* ── 플로팅 아이콘 메뉴 그룹 — 흰 캡슐 배경으로 두 FAB을 하나의 레이아웃으로 묶음 ── */
  .fab-group {
    position: fixed;
    bottom: 24px;
    right: 20px;
    z-index: 100;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 11.2px; /* 아이콘 30% 축소에 맞춰 16→11.2px */
    transform: translateX(0);
  }
  /* 업스크롤 → peek(절반 숨김, 미세 감쇠) / 다운스크롤 → expand(팝아웃, 감쇠 스프링)
   * 표본 수치값 정본: .claude/rules/ui-mobile.md "그룹형 플로팅 메뉴(.fab-group) 감쇠
   * 스프링 바운스 표준" 참고 — duration은 기준값 대비 20% 단축(0.62s→0.5s, 0.28s→0.22s) */
  .fab-group:not(.peek) {
    animation: fab-pop-out 0.5s cubic-bezier(0.25, 0.1, 0.25, 1) forwards;
  }
  .fab-group.peek {
    animation: fab-peek-in 0.22s cubic-bezier(0.25, 0.1, 0.25, 1) forwards;
  }
  @keyframes fab-pop-out {
    0%   { transform: translateX(calc(50% + 20px)); }
    28%  { transform: translateX(-16.8px); }
    46%  { transform: translateX(8px); }
    61%  { transform: translateX(-4px); }
    73%  { transform: translateX(2px); }
    83%  { transform: translateX(-1px); }
    91%  { transform: translateX(0.5px); }
    100% { transform: translateX(0); }
  }
  @keyframes fab-peek-in {
    0%   { transform: translateX(0); }
    55%  { transform: translateX(52px); }
    78%  { transform: translateX(42.4px); }
    92%  { transform: translateX(46.8px); }
    100% { transform: translateX(calc(50% + 20px)); }
  }

  .rental-list-fab { position: relative; }
  .qr-fab,
  .rental-list-fab {
    width: 52.5px; /* 75px × 0.7 (Stephen 지시 2026-11-25, 플로팅 아이콘 30% 축소) */
    height: 52.5px;
    padding: 0;
    background: none;
    border: none;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: transform 0.15s;
  }
  .qr-fab svg, .rental-list-fab svg { width: 100%; height: 100%; }
  .qr-fab:hover, .rental-list-fab:hover   { transform: scale(1.06); }
  .qr-fab:active, .rental-list-fab:active { transform: scale(0.96); }

  /* 무한스크롤 sentinel */
  .scroll-sentinel {
    padding: 16px 0 80px;
    text-align: center;
    font-size: 12px;
    color: var(--cs-text-light);
  }
</style>
