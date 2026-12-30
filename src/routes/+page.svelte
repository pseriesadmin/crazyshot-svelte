<script lang="ts">
  import { priceDisplayBadgeLabel } from '$lib/utils/priceDisplayMode'
  import PriceModeBadge from '$lib/components/products/PriceModeBadge.svelte'
  import { resolveWished } from '$lib/stores/wishState.svelte'
  import { goto } from '$app/navigation'
  import NoticeBannerPopup from '$lib/components/home/NoticeBannerPopup.svelte'

  /** 스크롤해서 화면 안쪽에 충분히 들어올 때 한 번만 '팍' 터지듯 튀어나오는 모션(data-burst=in) — 보이기 전에는 숨겨 두었다가(data-burst=wait) 진입 시 재생. 모션 줄이기 설정이면 바로 표시 */
  function burstIn(node: SVGElement): { destroy: () => void } {
    if (typeof IntersectionObserver === 'undefined' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return { destroy: () => {} }
    }
    node.dataset.burst = 'wait'
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return
      node.dataset.burst = 'in'
      io.disconnect()
    }, { threshold: 0.9, rootMargin: '0px 0px -12% 0px' })   // 화면 아래쪽 12% 띠를 뺀 안쪽에 충분히 들어왔을 때만 — 첫 화면 가장자리에 걸쳐 로딩 중 미리 재생되는 것 방지
    io.observe(node)
    return { destroy: () => io.disconnect() }
  }

  /** PC 마우스로 잡아끌어 좌우 슬라이드 — 마우스에만 적용(터치는 기본 스크롤 그대로). 6px 넘게 끌었을 때만 드래그로 보고, 그 직후 한 번의 클릭(상품 이동)은 막는다 */
  function dragScroll(node: HTMLElement): { destroy: () => void } {
    let startX = 0
    let startLeft = 0
    let pressed = false
    let dragged = false

    const onDown = (e: PointerEvent): void => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return
      pressed = true
      dragged = false
      startX = e.clientX
      startLeft = node.scrollLeft
    }
    const onMove = (e: PointerEvent): void => {
      if (!pressed) return
      const dx = e.clientX - startX
      if (!dragged && Math.abs(dx) > 6) {
        dragged = true
        node.classList.add('is-dragging')
        node.setPointerCapture(e.pointerId)
      }
      if (dragged) node.scrollLeft = startLeft - dx
    }
    const onUp = (e: PointerEvent): void => {
      if (!pressed) return
      pressed = false
      node.classList.remove('is-dragging')
      if (node.hasPointerCapture(e.pointerId)) node.releasePointerCapture(e.pointerId)
    }
    const onClickCapture = (e: MouseEvent): void => {
      if (!dragged) return
      e.preventDefault()
      e.stopPropagation()
      dragged = false
    }
    const onDragStart = (e: Event): void => e.preventDefault()   // 이미지가 브라우저 기본 끌기로 따라오는 것 방지

    node.addEventListener('pointerdown', onDown)
    node.addEventListener('pointermove', onMove)
    node.addEventListener('pointerup', onUp)
    node.addEventListener('pointercancel', onUp)
    node.addEventListener('click', onClickCapture, true)
    node.addEventListener('dragstart', onDragStart)
    return {
      destroy: () => {
        node.removeEventListener('pointerdown', onDown)
        node.removeEventListener('pointermove', onMove)
        node.removeEventListener('pointerup', onUp)
        node.removeEventListener('pointercancel', onUp)
        node.removeEventListener('click', onClickCapture, true)
        node.removeEventListener('dragstart', onDragStart)
      },
    }
  }
  import { HOME_META_DESCRIPTION, HOME_PAGE_TITLE } from '$lib/utils/pageMeta'
  import SeoHead from '$lib/components/common/SeoHead.svelte'
  import JsonLd from '$lib/components/common/JsonLd.svelte'
  import { buildHomeJsonLd } from '$lib/utils/jsonLd'
  import { untrack } from 'svelte'
  import BottomTabBar from '$lib/components/common/BottomTabBar.svelte'
  import HeroMedia from '$lib/components/home/HeroMedia.svelte'
  import { heroBannerMediaKind } from '$lib/utils/heroBannerMedia'
  import BrandMarquee from '$lib/components/products/BrandMarquee.svelte'
  import ProductDPCard from '$lib/components/products/ProductDPCard.svelte'
  import HomeSettingsModal, { type HomeSettingsSection } from '$lib/components/home/admin/HomeSettingsModal.svelte'
  import { toggleWish } from '$lib/utils/wishlist'
  import {
    HELP_HERO_DEFAULT_TITLE, HELP_HERO_DEFAULT_SUB, HELP_HERO_DEFAULT_BG,
  } from '$lib/constants/helpHero'
  import type { PageData } from './$types'

  interface Props { data: PageData }
  let { data }: Props = $props()

  // MD 추천 카드 찜 — /products 와 같은 방식(서버가 내려준 찜 id 로 시작, 토글 성공 시 화면 상태 갱신)
  let wishedSet = $state(new Set<string>(data.wishedIds))
  $effect(() => { wishedSet = new Set<string>(data.wishedIds) })

  async function handleWishToggle(id: string | undefined): Promise<void> {
    if (!id) return
    const action = await toggleWish(id)
    if (!action) return
    const next = new Set(wishedSet)
    if (action === 'added') next.add(id); else next.delete(id)
    wishedSet = next
  }

  // DB 배너 (마이그레이션 #45 적용 후 활성화) — 표시용 (is_active + 날짜 필터)
  const heroPC     = $derived(data.bannerMap?.['hero_pc']     ?? [])
  const heroMobile = $derived(data.bannerMap?.['hero_mobile'] ?? [])
  // 초기화면 공지배너 — 노출 중인 것 중 첫 번째 1건(CMS 배너 및 배지 관리 > 배너 등록 > 공지배너)
  const noticeBanner = $derived(data.bannerMap?.['notice_popup']?.[0] ?? null)

  // ── 캐러셀 상태 ───────────────────────────────────────────────────
  // PC 히어로 위치(확장 트랙 기준) — 모바일(heroPos)과 같은 방식: [마지막 복제, 1…N장, 첫 장 복제]
  let pcPos    = $state(0)
  // 모바일 히어로 위치(확장 트랙 기준): 2장 이상이면 [마지막 복제, 1…N장, 첫 장 복제] 로 이어 붙여 좌우 무한 슬라이드. 1~N 이 실제 장, 0·N+1 은 복제 구간
  let heroPos = $state(0)
  // 캐러셀 배열 — 랜덤 모드 셔플은 서버(+page.server.ts)에서 끝낸 상태로 내려온다.
  // $state+$effect로 클라이언트에서 채우면 SSR 첫 HTML엔 빈 배열이라 기본 배경이 잠깐 보였다가 교체되는 깜빡임이 생김
  const pcCarousel     = $derived(heroPC)
  const mobileCarousel = $derived(heroMobile)

  // 배너 목록이 바뀌면(재조회 등) 첫 장부터 다시 시작
  $effect(() => { void pcCarousel; pcPos = pcCarousel.length > 1 ? 1 : 0 })
  $effect(() => { void mobileCarousel; heroPos = mobileCarousel.length > 1 ? 1 : 0 })

  // PC 히어로 좌우 슬라이드 — 모바일과 같은 동작(손가락·마우스 드래그를 따라가다 놓으면 자석처럼 스냅, 양방향 무한 순환, 자동 슬라이드는 항상 왼쪽으로)
  // 무한 순환용 앞뒤 복제 칸의 영상·HTML 은 화면에 들어올 때만 재생한다(같은 배너가 동시에 2~3개 돌지 않도록)
  function slotActive(i: number, total: number, realCount: number, pos: number): boolean {
    if (realCount <= 1) return true
    const isClone = i === 0 || i === total - 1
    return !isClone || pos === i
  }
  // 이 칸이 지금 보이는(또는 막 들어오는) 칸인지 — 복제 칸이 보일 때는 그 원본 칸도 같은 순간에 시작해 점프 후에도 이어지게 한다
  function slotCurrent(i: number, realCount: number, pos: number): boolean {
    if (realCount <= 1) return true
    return pos === i || (i === realCount && pos === 0) || (i === 1 && pos === realCount + 1)
  }
  const pcSlides = $derived(
    pcCarousel.length > 1
      ? [pcCarousel[pcCarousel.length - 1], ...pcCarousel, pcCarousel[0]]
      : pcCarousel
  )
  /** 보고 있는 PC 히어로 실제 장 번호(0부터) — 복제 구간은 실제 장으로 환산 */
  const pcActive = $derived.by(() => {
    const n = pcCarousel.length
    if (n <= 1) return 0
    return pcPos === 0 ? n - 1 : pcPos === n + 1 ? 0 : pcPos - 1
  })
  let pcDragX    = $state(0)
  let pcDragging = $state(false)
  let pcJump     = $state(false)
  let pcStartX   = 0
  let pcMoved    = false
  let pcPointer  = -1
  let pcCaptureEl: HTMLElement | null = null
  let pcPausedUntil = 0
  let pcSettleTimer: ReturnType<typeof setTimeout> | undefined

  function pcSettle(): void {
    const n = pcCarousel.length
    if (n <= 1) return
    if (pcPos === 0 || pcPos === n + 1) {
      pcJump = true
      pcPos = pcPos === 0 ? n : 1
      requestAnimationFrame(() => requestAnimationFrame(() => { pcJump = false }))
    }
  }
  function pcGo(delta: number): void {
    const n = pcCarousel.length
    if (n <= 1) return
    if (pcPos === 0 || pcPos === n + 1) return
    pcPos += delta
    clearTimeout(pcSettleTimer)
    pcSettleTimer = setTimeout(pcSettle, HERO_ANIM_MS + 30)
  }
  /** 위치 표시를 누르면 그 장으로 이동 — 자동 넘김은 잠시 멈춘다(모바일 heroGoTo 와 동일) */
  function pcGoTo(i: number): void {
    const n = pcCarousel.length
    if (n <= 1 || i === pcActive) return
    if (pcPos === 0 || pcPos === n + 1) return
    pcPos = i + 1
    pcPausedUntil = Date.now() + HERO_PAUSE_MS
  }
  function pcDown(e: PointerEvent): void {
    if (pcCarousel.length <= 1 || pcPointer !== -1) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    // 배너 관리 버튼 등 위에 얹힌 컨트롤의 클릭은 가로채지 않는다
    if ((e.target as HTMLElement).closest('button')) return
    pcPointer = e.pointerId
    pcStartX = e.clientX
    pcMoved = false
    pcDragging = true
    pcDragX = 0
    // 포인터 캡처는 실제로 끌기 시작한 뒤(pcMove)에만 — 누르자마자 잡으면 마우스 클릭이 배너 링크(<a>)가 아니라 이 영역으로 전달돼 링크가 열리지 않는다
    pcCaptureEl = e.currentTarget as HTMLElement
  }
  function pcMove(e: PointerEvent): void {
    if (e.pointerId !== pcPointer) return
    const dx = e.clientX - pcStartX
    if (Math.abs(dx) > 6) {
      pcMoved = true
      if (pcCaptureEl && !pcCaptureEl.hasPointerCapture(e.pointerId)) pcCaptureEl.setPointerCapture(e.pointerId)
    }
    pcDragX = dx
  }
  function pcUp(e: PointerEvent): void {
    if (e.pointerId !== pcPointer) return
    const w = (e.currentTarget as HTMLElement).clientWidth || 1280
    const dx = e.clientX - pcStartX
    const limit = Math.max(HERO_SWIPE_MIN_PX, w * HERO_SWIPE_RATIO)
    pcPointer = -1
    pcCaptureEl = null
    pcDragging = false
    pcDragX = 0
    if (e.type === 'pointerup' && dx <= -limit) pcGo(1)
    else if (e.type === 'pointerup' && dx >= limit) pcGo(-1)
    pcPausedUntil = Date.now() + HERO_PAUSE_MS
  }
  function pcClickCapture(e: MouseEvent): void {
    if (!pcMoved) return
    e.preventDefault()
    e.stopPropagation()
    pcMoved = false
  }

  // 자동 슬라이드 — 기본 4초. 현재 칸이 모션 HTML·영상이면 그 재생이 끝날 때까지 기다렸다가(끝난 뒤 1.5초 머문 뒤) 넘어간다
  // (HeroMedia 의 onhold 로 재생 중 개수를 받는다 — 최대 대기 시간은 HeroMedia 에 있음)
  const HERO_AUTO_MS       = 4000
  const HERO_AFTER_MEDIA_MS = 1500
  let pcHoldN = 0                 // 일반 변수로 세고(읽기와 쓰기가 같은 효과 안에서 섞이지 않게) 화면 갱신용 상태에는 값만 복사
  let pcHolds = $state(0)
  let pcAfterMedia = false
  function pcHold(d: 1 | -1): void {
    pcHoldN = Math.max(0, pcHoldN + d)
    pcHolds = pcHoldN
    if (d === -1 && pcHoldN === 0) pcAfterMedia = true
  }
  $effect(() => {
    if (pcCarousel.length <= 1) return
    void pcPos
    if (pcHolds > 0) return
    let id: ReturnType<typeof setTimeout> | undefined
    const arm = (ms: number): void => {
      id = setTimeout(() => {
        if (pcDragging || Date.now() < pcPausedUntil) { arm(1000); return }
        pcAfterMedia = false
        const before = pcPos
        pcGo(1)
        if (pcPos === before) arm(500)   // 직전 이동의 복제 구간 정리 중이면 곧 다시 시도
      }, ms)
    }
    arm(pcAfterMedia ? HERO_AFTER_MEDIA_MS : HERO_AUTO_MS)
    return () => clearTimeout(id)
  })
  $effect(() => () => clearTimeout(pcSettleTimer))   // 복제 구간 정리 타이머는 이동마다 지우면 안 되므로 언마운트 때만 정리

  // 모바일 히어로 좌우 터치 슬라이드 — 손가락을 따라 이동하다 놓으면 이전/다음 장으로 스냅. 양쪽 끝 없이 계속 같은 방향으로 이어진다
  // (세로 스크롤은 touch-action: pan-y 로 브라우저에 맡김)
  const HERO_SWIPE_MIN_PX = 12        // 살짝만 밀어도 자석처럼 넘어가도록 최소 이동 거리를 작게
  const HERO_SWIPE_RATIO  = 0.03      // 화면 너비의 3% (375px 기준 약 11px → 위 12px 적용)
  const HERO_PAUSE_MS     = 6000      // 터치 후 자동 슬라이드 재개까지 대기
  const HERO_ANIM_MS      = 400       // CSS transition(.m-hero-track)과 동일하게 유지
  const heroSlides = $derived(
    mobileCarousel.length > 1
      ? [mobileCarousel[mobileCarousel.length - 1], ...mobileCarousel, mobileCarousel[0]]
      : mobileCarousel
  )
  /** 보고 있는 실제 장 번호(0부터) — 앞뒤 복제 구간(0, N+1)은 같은 그림의 실제 장으로 환산 */
  const heroActive = $derived.by(() => {
    const n = mobileCarousel.length
    if (n <= 1) return 0
    return heroPos === 0 ? n - 1 : heroPos === n + 1 ? 0 : heroPos - 1
  })
  let heroDragX    = $state(0)
  let heroDragging = $state(false)
  let heroJump     = $state(false)    // 복제 구간 → 실제 장으로 되돌릴 때 전환 없이 즉시 이동
  let heroStartX   = 0
  let heroMoved    = false
  let heroPointer  = -1
  let heroPausedUntil = 0
  let heroSettleTimer: ReturnType<typeof setTimeout> | undefined

  // 복제 구간(0 또는 N+1)에 도착했으면 같은 그림의 실제 장으로 눈에 띄지 않게 옮긴다
  function heroSettle(): void {
    const n = mobileCarousel.length
    if (n <= 1) return
    if (heroPos === 0 || heroPos === n + 1) {
      heroJump = true
      heroPos = heroPos === 0 ? n : 1
      requestAnimationFrame(() => requestAnimationFrame(() => { heroJump = false }))
    }
  }
  function heroGo(delta: number): void {
    const n = mobileCarousel.length
    if (n <= 1) return
    if (heroPos === 0 || heroPos === n + 1) return   // 직전 이동의 복제 구간 정리 전에는 다음 이동 보류(0.4초 이내)
    heroPos += delta
    clearTimeout(heroSettleTimer)
    heroSettleTimer = setTimeout(heroSettle, HERO_ANIM_MS + 30)
  }

  /** 위치 표시를 터치하면 그 장으로 바로 이동(애니메이션) — 자동 넘김은 잠시 멈춘다 */
  function heroGoTo(i: number): void {
    const n = mobileCarousel.length
    if (n <= 1 || i === heroActive) return
    if (heroPos === 0 || heroPos === n + 1) return   // 복제 구간 정리 중(0.4초 이내)에는 보류
    heroPos = i + 1
    heroPausedUntil = Date.now() + HERO_PAUSE_MS
  }

  function heroDown(e: PointerEvent): void {
    if (mobileCarousel.length <= 1 || heroPointer !== -1) return
    heroPointer = e.pointerId
    heroStartX = e.clientX
    heroMoved = false
    heroDragging = true
    heroDragX = 0
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  function heroMove(e: PointerEvent): void {
    if (e.pointerId !== heroPointer) return
    const dx = e.clientX - heroStartX
    if (Math.abs(dx) > 6) heroMoved = true
    heroDragX = dx
  }
  function heroUp(e: PointerEvent): void {
    if (e.pointerId !== heroPointer) return
    const w = (e.currentTarget as HTMLElement).clientWidth || 375
    const dx = e.clientX - heroStartX
    const limit = Math.max(HERO_SWIPE_MIN_PX, w * HERO_SWIPE_RATIO)
    heroPointer = -1
    heroDragging = false
    heroDragX = 0
    if (e.type === 'pointerup' && dx <= -limit) heroGo(1)
    else if (e.type === 'pointerup' && dx >= limit) heroGo(-1)
    heroPausedUntil = Date.now() + HERO_PAUSE_MS
  }
  // 드래그로 넘긴 직후에는 배너 링크 이동을 막는다
  function heroClickCapture(e: MouseEvent): void {
    if (!heroMoved) return
    e.preventDefault()
    e.stopPropagation()
    heroMoved = false
  }

  let heroHoldN = 0
  let heroHolds = $state(0)
  let heroAfterMedia = false
  function heroHold(d: 1 | -1): void {
    heroHoldN = Math.max(0, heroHoldN + d)
    heroHolds = heroHoldN
    if (d === -1 && heroHoldN === 0) heroAfterMedia = true
  }
  $effect(() => {
    if (mobileCarousel.length <= 1) return
    void heroPos
    if (heroHolds > 0) return
    let id: ReturnType<typeof setTimeout> | undefined
    const arm = (ms: number): void => {
      id = setTimeout(() => {
        if (heroDragging || Date.now() < heroPausedUntil) { arm(1000); return }
        heroAfterMedia = false
        const before = heroPos
        heroGo(1)   // 항상 왼쪽으로 밀려 다음 장이 들어온다(마지막 → 첫 장도 같은 방향)
        if (heroPos === before) arm(500)
      }, ms)
    }
    arm(heroAfterMedia ? HERO_AFTER_MEDIA_MS : HERO_AUTO_MS)
    return () => clearTimeout(id)
  })
  $effect(() => () => clearTimeout(heroSettleTimer))

  // ── CMS 배너 관리 모달 ──────────────────────────────────────────────
  // 홈 화면 설정 통합 모달 — 열린 섹션(null = 닫힘). 각 관리 버튼은 이 모달의 해당 섹션으로 연다
  let homeSettingsSection     = $state<HomeSettingsSection | null>(null)
  let catProductsTabId        = $state('')
  let catProductsTabName      = $state('')

  // 통합 모달에서 보고 있는 설정이 홈 화면에서 적용되는 실제 위치 — 화면 폭에 따라 PC·모바일 중 보이는 쪽으로 이동
  const HOME_LAND_SELECTORS: Record<HomeSettingsSection, string[]> = {
    banner: ['.desktop-wrap .d-hero', '.mobile-wrap .m-hero'],
    theme: ['.desktop-wrap .d-theme-section', '.mobile-wrap .m-theme-section'],
    category: ['.desktop-wrap .cat-tabs'],
    catproducts: ['.desktop-wrap .prod-area'],
    md: ['.mobile-wrap .md-picks-section'],
    helphero: ['.mh-hero'],
    gnbbadge: ['.gnb-mobile-nav'],   // 고정 GNB — 화면 맨 위로 이동(모바일 폭에서만 보임)
    notice: [],                      // 팝업이라 홈 안에 대응 위치가 없음
  }
  function landHome(section: HomeSettingsSection): void {
    for (const sel of HOME_LAND_SELECTORS[section]) {
      const el = Array.from(document.querySelectorAll<HTMLElement>(sel)).find((e) => e.getClientRects().length > 0)
      if (!el) continue
      const top = el.getBoundingClientRect().top + window.scrollY - 100 // 고정 GNB 높이만큼 여유
      window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
      return
    }
  }
  function openHomeSettings(section: HomeSettingsSection): void {
    // 어느 버튼으로 열든 '카테고리 상품 슬라이드' 섹션이 지금 선택된 카테고리 탭 기준이 되도록 항상 갱신
    catProductsTabId = activeTab
    catProductsTabName = CATEGORY_TABS.find((t) => t.id === activeTab)?.label ?? activeTab
    homeSettingsSection = section
  }
  // ── 로컬 컬러 (app.css 토큰에 없는 값) ──────────────────────────
  const navy     = '#100b32'
  const navyDeep = '#201857'
  const purple   = '#3b2f8a'
  const purpleLight = '#553fe0'
  const purplePale  = '#e1def3'
  const red      = '#ff3535'
  const redDeep  = '#cf0000'
  const muted    = '#c1bbec'

  // ── 더미 데이터 (PICKS_DESKTOP/PICKS_MOBILE 제거 — DB 테마그룹으로 대체) ──
  // HL_CARDS(하이라이트 카드) 제거 — 테마그룹과 무관한 순수 하드코딩이었음 (Stephen 확인 후 제거)

  // PRODUCTS 하드코딩 제거 — Phase 4에서 data.categoryProducts[activeTab](DB)으로 교체됨

  const PACKAGES = [
    { img:'/home/mobile/8c932c01a63712857026f826beb90a3293b5f28f.png', cat:'Casual log',  name:'소니 FX3 완전체 패키지',       price:'80,000원 / 1일' },
    { img:'/home/mobile/417c117d76ed4fe8925192eaadd1583287f78d2f.png', cat:'Casual log',  name:'Sony Alpha 7 Pack',             price:'80,000원 / 1일' },
    { img:'/home/mobile/fd32b27c7dfc24baba6f46b438189955d0192da8.png', cat:'Casual log',  name:'CANON 100mm F2.8 L IS USM',     price:'80,000원 / 1일' },
    { img:'/home/mobile/8a3ac2d8f7bcace345136452001ed2288550d883.png', cat:'Starter kit', name:'Sony FDR-AX43A 4K',             price:'$ 350 / 1w'     },
  ]

  // M_PRODUCTS 하드코딩 제거 — Phase 4에서 activeCatProds(DB)으로 교체됨

  // /crazylog 헤더 카드 슬롯별 헤더색·빈 슬롯 대체 문구(/crazylog/+page.svelte와 동일 값)
  const CL_FALLBACKS = [
    { color: '#201857', img: '/crazylog/hero-shotlog1.png', title: 'From Portraits to Panoramas-One Lens to Rule Them All', sub: '올어라운드 렌즈의 끝판왕' },
    { color: '#cf0000', img: '/crazylog/hero-shotlog.png',  title: '경복궁 한복 체험', sub: 'K-트레일 나들이 완벽 가이드' },
    { color: '#3b2f8a', img: '/crazylog/hero-shotlog2.png', title: 'DJI Mini2se Aerial Drone', sub: '드론시장에서 품질은 없다.' },
  ]

  // BLOG_M 제거 — data.crazylogPosts(DB 동기화)로 교체됨 (Phase 1-A)

  // ARTICLES 하드코딩 제거 — data.recentLogPosts(DB 동기화, /crazylog/list와 동일 소스)로 교체됨

  // /crazylog/list relativeTime()과 동일 로직 — "더 다양한 로그 둘러보기" 카드 시각 표시용
  function logRelativeTime(iso: string): string {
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

  // FAQ_DESKTOP / FAQ_MOBILE 제거 — data.topFaqs(DB 동기화, canned_responses 상위5)로 교체됨 (Phase 1-B)

  const CATEGORY_ICON_BY_CODE: Record<string, string> = {
    hypepack:   'package',
    camera:     'camera',
    lens:       'aperture',
    phone:      'phone',
    light:      'zap',
    dronegim:   'plane',
    actcam:     'video',
    accessorie: 'wrench',
  }
  // /products의 카테고리 설정(product_page_categories)을 완전 공유 — displayCats 패턴 그대로
  // (src/routes/products/+page.svelte 정본): 저장된 항목만, sort_order 순, 커스텀 icon_url 반영.
  // 저장값이 없으면 /products와 동일하게 빈 배열(전체 code_mapping_groups를 임의 노출하지 않음).
  const CATEGORY_TABS = $derived((() => {
    const savedItems = data.categoryPageSettings?.items ?? []
    if (savedItems.length === 0) return []
    return [...savedItems]
      .sort((a, b) => a.sort_order - b.sort_order)
      .flatMap((item) => {
        const cat = data.categories.find((c) => c.id === item.code_id)
        if (!cat) return []
        return [{
          id:       cat.id,
          label:    (item as { name?: string | null }).name?.trim() || cat.name,
          icon:     CATEGORY_ICON_BY_CODE[cat.code] ?? 'wrench',
          icon_url: (item as { icon_url?: string | null }).icon_url ?? null,
          icon_active_url: (item as { icon_active_url?: string | null }).icon_active_url ?? null,
        }]
      })
  })())

  // ── 상태 ──────────────────────────────────────────────────────────
  let activeTab = $state('camera')

  // 취향직격 테마 원형 탭(PC, Figma node 2072:5988 구조) — 원형 선택 시 그 테마의
  // 상품 하이라이트 슬라이드 1개만 아래에 표시(테마마다 개별 슬라이드 반복 아님)
  let activeThemeId = $state<string | null>(null)
  const activeThemeProducts = $derived(
    (data.themeGroups ?? []).find((g) => g.id === (activeThemeId ?? data.themeGroups?.[0]?.id))?.products ?? []
  )

  // Phase 4: 현재 탭의 큐레이션 상품 (categoryProducts[activeTab])
  const activeCatProds = $derived(
    (data.categoryProducts ?? {})[activeTab] ?? []
  )
  let openFaqId = $state<string | null>(null)
  let pkgIdx = $state(0)

  // 취향직격 테마 원형탭(PC) — 좌우 화살표 제거(2026-09-30), 가로 스크롤(드래그·트랙패드)만 유지
  let themeTabsEl: HTMLDivElement | undefined = $state()

  // 취향직격 테마 원형탭(Mobile) — PC와 동일 구조(activeThemeId 공유)
  let mThemeTabsEl: HTMLDivElement | undefined = $state()

  // 모바일 원형탭 무한 슬라이드(2026-10-20) — 테마 목록을 3벌 이어 붙이고(앞·뒤는 복제), 스크롤이 가운데 벌을
  // 벗어나면 한 벌 폭만큼 소리 없이 되돌려 시작·끝이 없는 것처럼 보이게 한다. 2개 미만이면 반복하지 않는다.
  const mLoopTabs = $derived.by(() => {
    const g = data.themeGroups ?? []
    if (g.length < 2) return g.map((tg) => ({ tg, key: tg.id, clone: false }))
    return [0, 1, 2].flatMap((c) => g.map((tg) => ({ tg, key: `${c}-${tg.id}`, clone: c !== 1 })))
  })
  let mLoopTimer: ReturnType<typeof setTimeout> | undefined
  let mTouching = false

  function mNormalizeLoop() {
    const c = mThemeTabsEl
    const n = data.themeGroups?.length ?? 0
    if (!c || n < 2 || mTouching || c.children.length < n * 3) return
    const cr = c.getBoundingClientRect()
    const left = (i: number) => c.children[i].getBoundingClientRect().left - cr.left + c.scrollLeft
    const setW = left(n) - left(0)
    if (setW <= 0) return
    const mid = c.scrollLeft + c.clientWidth / 2
    const shift = Math.floor((mid - left(n)) / setW)
    if (shift !== 0) c.scrollTo({ left: c.scrollLeft - shift * setW, behavior: 'instant' })
  }
  // 스크롤이 멈춘 뒤(손가락을 떼고 150ms)에만 되돌린다 — 스크롤 도중 위치를 바꾸면 모션이 끊긴다
  function mScheduleNormalize() {
    clearTimeout(mLoopTimer)
    mLoopTimer = setTimeout(mNormalizeLoop, 150)
  }

  // 첫 진입·테마 목록 변경 시 선택된 테마(가운데 벌)를 정중앙에 놓고 시작
  $effect(() => {
    const c = mThemeTabsEl
    const n = data.themeGroups?.length ?? 0
    if (!c || n < 2) return
    const recenter = () => untrack(() => {
      const groups = data.themeGroups ?? []
      const idx = Math.max(0, groups.findIndex((g) => g.id === (activeThemeId ?? groups[0].id)))
      const el = c.children[n + idx] as HTMLElement | undefined
      if (!el) return
      const cr = c.getBoundingClientRect()
      const er = el.getBoundingClientRect()
      c.scrollTo({ left: c.scrollLeft + (er.left + er.width / 2) - (cr.left + cr.width / 2), behavior: 'instant' })
    })
    recenter()
    document.fonts?.ready.then(recenter)
    return () => clearTimeout(mLoopTimer)
  })

  // 선택한 원형 탭을 스크롤 트랙 중앙으로 부드럽게 이동 — PC·모바일 동일 동작
  // scrollIntoView({inline:'center'})는 브라우저별 편차가 있어(특히 Safari), 컨테이너·타겟의
  // 현재 위치를 직접 계산해 scrollBy로 이동 — 가장자리 항목은 스크롤 한계까지만 이동(자연스러운 clamping).
  function selectTheme(id: string, target: HTMLElement) {
    activeThemeId = id
    const container = target.closest<HTMLElement>('.theme-circle-tabs, .m-theme-circle-tabs')
    if (!container) return
    const containerRect = container.getBoundingClientRect()
    const targetRect = target.getBoundingClientRect()
    const delta = (targetRect.left + targetRect.width / 2) - (containerRect.left + containerRect.width / 2)
    container.scrollBy({ left: delta, behavior: 'smooth' })

    // 모바일(2026-11-03, Stephen 지시): 어중간한 화면 위치에서 탭을 누르면 탭 영역을 화면 상단으로 부드럽게 올려
    // 아래에 바뀌는 상품 슬라이드가 하단 탭바에 가려진 채 노출되지 않게 한다. PC(.theme-circle-tabs)는 해당 없음.
    if (!container.classList.contains('m-theme-circle-tabs')) return
    const wrap = container.closest<HTMLElement>('.m-theme-circle-tabs-wrap') ?? container
    const top = wrap.getBoundingClientRect().top
    // 섹션 제목(취·향·직·격 PICK!)은 화면 밖으로 올리고 원형 탭(슬라이드 타이틀)부터 노출(2026-11-04, Stephen 지시).
    // 아래로 내려가는 경우 GNB 가 숨겨지므로 맨 위(0)에 붙이고, 위로 올라가는 경우엔 GNB 가 나타나 가리므로 그 아래(40)에 둔다
    const dy = top - (top < 0 ? M_THEME_TOP_OFFSET_UP : M_THEME_TOP_OFFSET)
    if (Math.abs(dy) < 8) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    window.scrollBy({ top: dy, behavior: reduce ? 'auto' : 'smooth' })
  }

  /** 모바일 테마 탭 선택 시 탭 영역 상단 여백(px) — 섹션 제목(취·향·직·격 PICK!)은 화면 밖으로 넘기고 원형 탭부터 보이게 함.
   *  OFFSET: 아래로 스크롤해 이동할 때(GNB 숨김) / OFFSET_UP: 위로 스크롤해 이동할 때(GNB 필 61px 등장) */
  const M_THEME_TOP_OFFSET = 0
  const M_THEME_TOP_OFFSET_UP = 40

  let pkgSliderEl: { scrollLeft: number } | undefined
  function onPkgScroll() {
    if (!pkgSliderEl) return
    pkgIdx = Math.round(pkgSliderEl.scrollLeft / 316)
  }
</script>

<SeoHead title={HOME_PAGE_TITLE} description={HOME_META_DESCRIPTION} path="/" />
<JsonLd data={buildHomeJsonLd({ description: HOME_META_DESCRIPTION, company: data.serviceInfo })} />

<svelte:head>
  <title>{HOME_PAGE_TITLE}</title>
  <meta name="description" content={HOME_META_DESCRIPTION} />
  <!-- 홈 모바일(≤640px)에서만 전역 푸터(+layout.svelte .site-footer, 전역 규칙으로 모바일 숨김)를 다시 노출(2026-09-29).
       <svelte:head> 스타일은 홈 화면을 벗어나면 제거되므로 다른 화면의 모바일 푸터 숨김에는 영향 없음.
       하단 고정 탭바(70px)에 푸터 끝이 가리지 않도록 하단 패딩 확보 -->
  <style>
    @media (max-width: 640px) {
      .site-footer { display: block !important; padding-bottom: 70px; }
    }
  </style>
</svelte:head>

{#snippet faqHero(extra: string)}
  <section class="mh-hero {extra}">
    <img src={data.faqHeroBgUrl || HELP_HERO_DEFAULT_BG} alt="" class="mh-hero-bg" />
    {#if data.isCms}
      <button class="mh-hero-edit-btn" onclick={() => openHomeSettings('helphero')} aria-label="헬프 히어로 배경·문구 관리">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="3"/>
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
        </svg>
        BG 관리
      </button>
    {/if}
    <div class="mh-hero-gradient"></div>
    <div class="mh-hero-content">
      <div class="mh-hero-heading">
        <img src="/logo-bi-hero.svg" alt="크레이지샷" class="mh-hero-logo" width="109" height="72" />
        <h2 class="mh-hero-title">{data.faqHeroTitle || HELP_HERO_DEFAULT_TITLE}</h2>
        <p class="mh-hero-sub">{data.faqHeroSub || HELP_HERO_DEFAULT_SUB}</p>
      </div>
    </div>
  </section>
{/snippet}

<!-- ═══════════════════════════════════════════════════════════════
     DESKTOP (md↑)
════════════════════════════════════════════════════════════════ -->
<div class="desktop-wrap">

  <!-- ① Hero -->
  <div
    class="d-hero"
    class:swipeable={pcCarousel.length > 1}
    class:grabbing={pcDragging}
    onpointerdown={pcDown}
    onpointermove={pcMove}
    onpointerup={pcUp}
    onpointercancel={pcUp}
    onclickcapture={pcClickCapture}
  >
    {#if data.isCms}
      <button class="hero-cms-btn" onclick={() => openHomeSettings('banner')}>⚙ 배너 관리</button>
    {/if}
    {#if pcCarousel.length > 0}
      <div
        class="d-hero-track"
        class:dragging={pcDragging || pcJump}
        style="transform: translate3d(calc({-pcPos * 100}% + {pcDragX}px), 0, 0)"
      >
        {#each pcSlides as b, i}
          <div class="d-hero-slide">
            {#if b.link_url}
              <a href={b.link_url} class="d-hero-banner-link" draggable="false">
                {#if heroBannerMediaKind(b.image_url) === 'image'}
                  <img src={b.image_url} alt={b.title ?? ''} class="d-hero-banner-img" draggable="false" />
                {:else}
                  <HeroMedia kind={heroBannerMediaKind(b.image_url) as 'video' | 'html'} src={b.image_url} alt={b.title ?? ''} active={slotActive(i, pcSlides.length, pcCarousel.length, pcPos)} current={slotCurrent(i, pcCarousel.length, pcPos)} loop={pcCarousel.length <= 1} onhold={pcHold} />
                {/if}
              </a>
            {:else if heroBannerMediaKind(b.image_url) === 'image'}
              <img src={b.image_url} alt={b.title ?? ''} class="d-hero-banner-img" draggable="false" />
            {:else}
              <HeroMedia kind={heroBannerMediaKind(b.image_url) as 'video' | 'html'} src={b.image_url} alt={b.title ?? ''} active={slotActive(i, pcSlides.length, pcCarousel.length, pcPos)} current={slotCurrent(i, pcCarousel.length, pcPos)} loop={pcCarousel.length <= 1} onhold={pcHold} />
            {/if}
            {#if b.sub_copy}
              <div class="d-hero-sub-copy">{b.sub_copy}</div>
            {/if}
          </div>
        {/each}
      </div>
    {:else}
      <img src="/home/desktop/1fbafe64eb226e679021660588c1e5d840401f59.png" alt="" class="d-hero-left" aria-hidden="true"/>
      <img src="/home/desktop/1bbde5f74b1d99829b62da01db4cd68c18c25510.png" alt="" class="d-hero-right" aria-hidden="true"/>
    {/if}

    <!-- 슬라이드 위치 표시(PC) — 모바일과 같은 스타일, 크기만 모바일의 60%(40% 축소, 2026-11-18 Stephen 지시) -->
    {#if pcCarousel.length > 1}
      <div class="m-hero-dots m-hero-dots--pc" role="group" aria-label="슬라이드 위치" onpointerdown={(e) => e.stopPropagation()} onpointerup={(e) => e.stopPropagation()}>
        {#each pcCarousel as _, i}
          <button
            type="button"
            class="m-hero-dot-btn"
            class:active={i === pcActive}
            aria-label={`${i + 1}번째 슬라이드`}
            aria-current={i === pcActive ? 'true' : undefined}
            onclick={() => pcGoTo(i)}
          ><span class="m-hero-dot" class:active={i === pcActive}></span></button>
        {/each}
      </div>
    {/if}
  </div>

  <!-- ② 취향직격 PICK (PC) — Figma node 2072:5988 구조 그대로:
       [제목·부제(좌) + 원형 테마 탭(우)] 헤더 1줄 → 선택된 테마의 상품 하이라이트 슬라이드 1개.
       테마마다 개별 슬라이드를 반복하지 않고, 원형 탭 클릭 시 슬라이드 내용만 전환된다. -->
  <div class="d-section d-theme-section">
    <div class="theme-pick-row">
      <div class="theme-pick-head">
        <div class="theme-pick-title-wrap">
          <svg width="38" height="21" viewBox="0 0 38 21" fill="none" aria-hidden="true">
            <path d="M17.8899 0.218353C18.6016 -0.0728023 19.3988 -0.072768 20.1106 0.218353L20.262 0.28476L20.387 0.349213C20.995 0.681504 21.3406 1.19289 21.5178 1.47714C21.7224 1.80539 21.9327 2.22721 22.1321 2.62265L24.2747 6.87363L28.9592 5.30624C29.4012 5.15823 29.8653 5.00075 30.2551 4.90878C30.6075 4.8257 31.3078 4.68499 32.052 4.96542C32.9 5.28515 33.5462 5.97536 33.8196 6.82675C34.058 7.57012 33.8969 8.25404 33.801 8.60507C33.6952 8.99225 33.5215 9.45227 33.3567 9.89511L31.8293 13.9967L36.8264 16.2633C37.8322 16.7196 38.2776 17.9049 37.8215 18.9107C37.3651 19.9163 36.1798 20.3621 35.1741 19.9059L29.7776 17.4586C29.5783 17.3682 29.3209 17.2523 29.1028 17.1314C28.8626 16.9983 28.5301 16.7857 28.2366 16.4303C27.8561 15.9694 27.6248 15.4047 27.5706 14.8131C27.5289 14.3582 27.6129 13.9752 27.6877 13.7125C27.756 13.4731 27.8555 13.2084 27.9329 13.0006L29.2639 9.42148L25.134 10.8053C24.9449 10.8686 24.6962 10.9535 24.47 11.0103C24.2191 11.0734 23.8562 11.1416 23.427 11.0953C22.8646 11.0345 22.3332 10.8121 21.8958 10.4586C21.5626 10.1893 21.3547 9.88693 21.2219 9.6666C21.1019 9.46734 20.9848 9.23285 20.8938 9.05234L18.9993 5.2955L17.1067 9.05136V9.05234C17.0157 9.23282 16.8986 9.46742 16.7786 9.6666C16.6458 9.8869 16.4377 10.1894 16.1047 10.4586C15.6673 10.8119 15.1358 11.0346 14.5735 11.0953C14.1442 11.1415 13.7813 11.0734 13.5305 11.0103C13.3042 10.9534 13.0556 10.8686 12.8665 10.8053L8.7356 9.42148L10.0676 13.0006C10.145 13.2085 10.2445 13.4731 10.3127 13.7125C10.3876 13.9752 10.4716 14.3581 10.4299 14.8131C10.3757 15.4046 10.1444 15.9694 9.76392 16.4303C9.47044 16.7855 9.13786 16.9983 8.89771 17.1314C8.67964 17.2522 8.42204 17.3683 8.2229 17.4586L2.82642 19.9059C1.82066 20.3619 0.635292 19.9164 0.178955 18.9107C-0.277049 17.905 0.168563 16.7197 1.17407 16.2633L6.17017 13.9967L4.6438 9.89511C4.479 9.45221 4.30527 8.99228 4.19946 8.60507C4.10357 8.25406 3.94252 7.57005 4.18091 6.82675L4.23657 6.66953C4.53582 5.89099 5.15351 5.26527 5.94849 4.96542L6.08716 4.91757C6.77856 4.70212 7.41493 4.83087 7.74536 4.90878C8.13518 5.00072 8.59918 5.1582 9.04126 5.30624L13.7249 6.87363L15.8684 2.62265C16.0677 2.22732 16.2781 1.80535 16.4827 1.47714C16.6716 1.17402 17.0524 0.611777 17.7385 0.28476L17.8899 0.218353Z" fill="#FF3535"/>
          </svg>
          <span class="section-title" style="color:{redDeep}">취·향·직·격 PICK!</span>
        </div>
        <p class="theme-pick-desc">취향에 따라 상황에 맞춘 고민 따위 필요없이<br/>찰떡궁합 촬영 패키지 추천 받으세요.</p>
        {#if data.isCms}
          <button class="theme-cms-btn" onclick={() => openHomeSettings('theme')}>⚙ 테마그룹 관리</button>
        {/if}
      </div>

      {#if data.themeGroups && data.themeGroups.length > 0}
        <div class="theme-circle-tabs-wrap">
          <div class="theme-circle-tabs" class:theme-circle-tabs--capped={data.themeGroups.length > 3} bind:this={themeTabsEl}>
            {#each data.themeGroups as tg, i}
              {@const isActive = (activeThemeId ?? data.themeGroups[0].id) === tg.id}
              <button class="theme-circle-tab" onclick={(e) => selectTheme(tg.id, e.currentTarget as HTMLElement)} type="button" aria-pressed={isActive}>
                <div class="theme-hl-card theme-hl-card--circle" class:is-active={isActive}>
                  {#if tg.image_url}
                    <img src={tg.image_url} alt={tg.title} class="theme-hl-card-img"/>
                  {:else}
                    <div class="theme-group-img-ph" aria-hidden="true"></div>
                  {/if}
                </div>
                <div class="theme-circle-info">
                  <span class="theme-circle-name">{tg.title}</span>
                  {#if tg.sub_copy}
                    <span class="theme-circle-sub">{tg.sub_copy}</span>
                  {/if}
                </div>
                <!-- Figma node 2072:5959 Polygon6 실벡터 그대로 반영(채워진 삼각형, ChevronIcon과 다른 형태) -->
                <svg class="theme-tab-polygon" width="21" height="19" viewBox="0 0 21.1583 18.5113" fill="none" aria-hidden="true">
                  <path d="M8.8573 0.982543C9.63142 -0.327512 11.5269 -0.327516 12.301 0.982539L20.8727 15.4885C21.812 17.0781 20.2796 18.9829 18.5257 18.4057L11.2043 15.9966C10.7982 15.8629 10.3601 15.8629 9.95401 15.9966L2.63259 18.4057C0.878729 18.9829 -0.653715 17.0781 0.285591 15.4885L8.8573 0.982543Z" fill={isActive ? '#3b2f8a' : '#c1bbec'}/>
                </svg>
              </button>
            {/each}
          </div>
        </div>
      {:else}
        <!-- 테마그룹 0개 — 레이아웃 자리 유지용 샘플 원형탭(모든 방문자에게 노출, 신규 등록 시 가려짐) -->
        <div class="theme-circle-tabs theme-circle-tabs--sample">
          <div class="theme-circle-tab">
            <div class="theme-hl-card theme-hl-card--circle">
              <img src="/home/desktop/571a11c577774467d3b4cfa10fb7ea6ba6f178ba.png" alt="샘플 테마 배너" class="theme-hl-card-img"/>
            </div>
            <div class="theme-circle-info">
              <span class="theme-circle-name">Sample Theme</span>
              <span class="theme-circle-sub">테마그룹 등록 시 실제 콘텐츠가 표시됩니다</span>
            </div>
            <svg class="theme-tab-polygon" width="21" height="19" viewBox="0 0 21.1583 18.5113" fill="none" aria-hidden="true">
              <path d="M8.8573 0.982543C9.63142 -0.327512 11.5269 -0.327516 12.301 0.982539L20.8727 15.4885C21.812 17.0781 20.2796 18.9829 18.5257 18.4057L11.2043 15.9966C10.7982 15.8629 10.3601 15.8629 9.95401 15.9966L2.63259 18.4057C0.878729 18.9829 -0.653715 17.0781 0.285591 15.4885L8.8573 0.982543Z" fill="#3b2f8a"/>
            </svg>
          </div>
        </div>
      {/if}
    </div>

    {#if data.themeGroups && data.themeGroups.length > 0}
      {#if activeThemeProducts.length > 0}
        <!-- 표준 상품슬라이드 디자인(prod-card, "미칠 PICK"과 동일 규격) 재사용 -->
        <div class="prod-slider theme-prod-slider" use:dragScroll>
          {#each activeThemeProducts as prod}
            <div
              class="prod-card"
              class:tone-white={prod.card_tone === 'white'}
              class:tone-lilac={prod.card_tone === 'lilac'}
              onclick={() => goto('/products/' + (prod.slug || prod.id))}
              role="button"
              tabindex={0}
              onkeydown={(e) => e.key === 'Enter' && goto('/products/' + (prod.slug || prod.id))}
            >
              <img src={prod.image_urls?.[0] ?? '/favicon.png'} alt={prod.name} class="prod-card-img" loading="lazy" />
              <div class="prod-card-info">
                <div class="prod-card-price">
                  {#if prod.sale_only}
                    <span class="price-label">Price</span><span class="price-num">{(prod.sale_price ?? 0).toLocaleString('ko-KR')}</span>
                  {:else if priceDisplayBadgeLabel(prod.price_display_mode)}
                    <PriceModeBadge label={priceDisplayBadgeLabel(prod.price_display_mode)} />
                  {:else if prod.price_display_mode !== 'options_only'}
                    {#if prod.price_24h}<span class="price-label">Day</span><span class="price-num">{prod.price_24h.toLocaleString('ko-KR')}</span>{/if}
                    {#if prod.price_24h && prod.price_12h}<span class="price-sep">/</span>{/if}
                    {#if prod.price_12h}<span class="price-label">12H</span><span class="price-num">{prod.price_12h.toLocaleString('ko-KR')}</span>{/if}
                  {/if}
                </div>
                <div class="prod-card-headline">
                  <span class="prod-card-name">{prod.name}</span>
                </div>
              </div>
            </div>
          {/each}
        </div>
      {/if}
    {:else}
      <!-- 상품 슬라이드 샘플 더미 — 표준 상품슬라이드 디자인(prod-card)과 동일하게 구현,
           테마그룹 등록 시 이 자리에 실제 상품이 동일한 모습으로 노출됨 -->
      <div class="prod-slider theme-prod-slider">
        {#each [
          { img: '/home/desktop/0e5cfa4b24ea4086c4f8a27ab299ce413ce61789.png', cat: 'Starter kit', name: 'GOPRO HERO11', day: '35,000', h12: '25,000', desc: 'Ultra Compact Design Weighs Only' },
          { img: '/home/desktop/0f6bb06ce53ce5862f01e33b020560170e675963.png', cat: 'Starter kit', name: 'SONY ZV-E10', day: '42,000', h12: '28,000', desc: 'All-round Vlogging Camera' },
          { img: '/home/desktop/1bbde5f74b1d99829b62da01db4cd68c18c25510.png', cat: 'Starter kit', name: 'DJI OSMO POCKET', day: '28,000', h12: '19,000', desc: 'Pocket-size Stabilized Gimbal' },
        ] as sample}
          <div class="prod-card prod-card--sample">
            <img src={sample.img} alt={sample.name} class="prod-card-img"/>
            <div class="prod-card-info">
              <div class="prod-card-headline">
                <span class="prod-card-cat">{sample.cat}</span>
                <span class="prod-card-name">{sample.name}</span>
              </div>
              <div class="prod-card-price">
                <span class="price-label">Day</span><span class="price-num">{sample.day}</span>
                <span class="price-sep">/</span>
                <span class="price-label">12H</span><span class="price-num">{sample.h12}</span>
              </div>
              <div class="prod-card-desc">{sample.desc}</div>
            </div>
          </div>
        {/each}
      </div>
      {#if data.isCms}
        <p class="theme-empty-notice">테마그룹을 추가해 취향직격 섹션을 구성하세요.</p>
      {/if}
    {/if}
  </div>

  <!-- ④ 카테고리 탭 + 슬라이더 -->
  <div class="d-section d-cat-section">
    <!-- 카테고리 아이콘 탭 -->
    <div class="cat-tabs">
      {#each CATEGORY_TABS as tab}
        <button class="cat-tab" class:active={activeTab === tab.id} onclick={() => activeTab = tab.id}>
          <div class="cat-tab-icon" class:has-on={!!(tab.icon_url && tab.icon_active_url)} style={tab.icon_url && tab.icon_active_url ? '' : `background:${activeTab === tab.id ? purple : purplePale}`}>
            {#if tab.icon_url && tab.icon_active_url}
              <!-- ON 이미지(호버·선택 공용, 상자 배경 포함 SVG) — OFF 위에 겹쳐 교차 전환. /products 카테고리 메뉴와 동일 설정 공유 -->
              <img src={tab.icon_url} alt={tab.label} class="cat-tab-custom-icon cat-tab-icon-off" />
              <img src={tab.icon_active_url} alt="" aria-hidden="true" class="cat-tab-custom-icon cat-tab-icon-on" />
            {:else if tab.icon_url}
              <img src={tab.icon_url} alt={tab.label} class="cat-tab-custom-icon" />
            {:else if tab.icon === 'package'}
              <svg width="40" height="40" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="2" y="7" width="20" height="14" rx="2" stroke={activeTab === tab.id ? red : purple} stroke-width="1.8"/><path d="M16 7V5a2 2 0 00-8 0v2" stroke={activeTab === tab.id ? red : purple} stroke-width="1.8"/></svg>
            {:else if tab.icon === 'camera'}
              <svg width="40" height="40" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M23 19a2 2 0 01-2 2H3a2 2 0 01-2-2V8a2 2 0 012-2h4l2-3h6l2 3h4a2 2 0 012 2z" stroke={activeTab === tab.id ? red : purple} stroke-width="1.8"/><circle cx="12" cy="13" r="4" stroke={activeTab === tab.id ? red : purple} stroke-width="1.8"/></svg>
            {:else if tab.icon === 'aperture'}
              <svg width="40" height="40" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="9" stroke={activeTab === tab.id ? red : purple} stroke-width="1.8"/><line x1="12" y1="3" x2="12" y2="21" stroke={activeTab === tab.id ? red : purple} stroke-width="1.8"/><line x1="3" y1="12" x2="21" y2="12" stroke={activeTab === tab.id ? red : purple} stroke-width="1.8"/></svg>
            {:else if tab.icon === 'phone'}
              <svg width="40" height="40" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="5" y="2" width="14" height="20" rx="2" stroke={activeTab === tab.id ? red : purple} stroke-width="1.8"/><line x1="12" y1="18" x2="12.01" y2="18" stroke={activeTab === tab.id ? red : purple} stroke-width="2" stroke-linecap="round"/></svg>
            {:else if tab.icon === 'zap'}
              <svg width="40" height="40" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z" stroke={activeTab === tab.id ? red : purple} stroke-width="1.8" stroke-linejoin="round"/></svg>
            {:else if tab.icon === 'plane'}
              <svg width="40" height="40" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M21 16v-2l-8-5V3.5a1.5 1.5 0 00-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z" stroke={activeTab === tab.id ? red : purple} stroke-width="1.8"/></svg>
            {:else if tab.icon === 'video'}
              <svg width="40" height="40" viewBox="0 0 24 24" fill="none" aria-hidden="true"><polygon points="23 7 16 12 23 17 23 7" stroke={activeTab === tab.id ? red : purple} stroke-width="1.8" stroke-linejoin="round"/><rect x="1" y="5" width="15" height="14" rx="2" stroke={activeTab === tab.id ? red : purple} stroke-width="1.8"/></svg>
            {:else}
              <svg width="40" height="40" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M14.7 6.3a1 1 0 000 1.4l1.6 1.6a1 1 0 001.4 0l3.77-3.77a6 6 0 01-7.94 7.94l-6.91 6.91a2.12 2.12 0 01-3-3l6.91-6.91a6 6 0 017.94-7.94l-3.76 3.76z" stroke={activeTab === tab.id ? red : purple} stroke-width="1.8"/></svg>
            {/if}
          </div>
          <span class="cat-tab-label">{tab.label}</span>
        </button>
      {/each}
    </div>

    <!-- 활성 카테고리 타이틀 바 -->
    <div class="pkg-bar">
      <span class="pkg-bar-label">{CATEGORY_TABS.find((t) => t.id === activeTab)?.label ?? 'Category'}</span>
    </div>

    {#if data.isCms}
      <div class="cat-cms-btns cat-cms-btns-edge">
        <button class="cat-cms-btn cat-cms-btn-std" onclick={() => openHomeSettings('category')}>⚙ 카테고리 메뉴 설정</button>
      </div>
    {/if}

    <div class="prod-area">
    {#if data.isCms}
      <div class="cat-cms-btns cat-cms-btns-slider">
        <button class="cat-cms-btn" onclick={() => openHomeSettings('catproducts')}>
          ⚙ {CATEGORY_TABS.find((t) => t.id === activeTab)?.label ?? ''} 상품 슬라이드 설정
        </button>
        <button class="cat-cms-btn cat-cms-btn-wide" onclick={() => openHomeSettings('md')}>✦ 모바일 초기 추천 설정</button>
      </div>
    {/if}

    <!-- 상품 슬라이더 (Phase 4: DB 큐레이션 데이터) -->
    {#if activeCatProds.length > 0}
      <div class="prod-slider-wrap">
        <div class="prod-slider">
          {#each activeCatProds as p}
            <div
              class="prod-card"
              class:tone-white={p.card_tone === 'white'}
              class:tone-lilac={p.card_tone === 'lilac'}
              onclick={() => goto('/products/' + (p.slug || p.id))}
              role="button"
              tabindex={0}
              onkeydown={(e) => e.key === 'Enter' && goto('/products/' + (p.slug || p.id))}
            >
              <img src={data.categoryMobileImages?.[p.id] ?? p.image_urls?.[0] ?? '/favicon.png'} alt={p.name} class="prod-card-img" loading="lazy"/>
              <div class="prod-card-info">
                <div class="prod-card-price">
                  {#if p.sale_only}
                    <span class="price-label">Price</span><span class="price-num">{(p.sale_price ?? 0).toLocaleString('ko-KR')}</span>
                  {:else if priceDisplayBadgeLabel(p.price_display_mode)}
                    <PriceModeBadge label={priceDisplayBadgeLabel(p.price_display_mode)} />
                  {:else if p.price_display_mode !== 'options_only'}
                    {#if p.price_24h}<span class="price-label">Day</span><span class="price-num">{p.price_24h.toLocaleString('ko-KR')}</span>{/if}
                    {#if p.price_24h && p.price_12h}<span class="price-sep">/</span>{/if}
                    {#if p.price_12h}<span class="price-label">12H</span><span class="price-num">{p.price_12h.toLocaleString('ko-KR')}</span>{/if}
                  {/if}
                </div>
                <div class="prod-card-headline">
                  {#if p.category}<span class="prod-card-cat">{p.category}</span>{/if}
                  <span class="prod-card-name">{p.name}</span>
                </div>
                {#if p.product_caption}<div class="prod-card-desc">{p.product_caption}</div>{/if}
              </div>
            </div>
          {/each}
        </div>
      </div>
    {:else if data.isCms}
      <p class="cat-empty-notice">⚙ 상품 큐레이션에서 이 카테고리의 상품을 추가하세요.</p>
    {/if}
    </div>
  </div>

  <!-- ⑤ 크레이지로그 -->
  <div class="d-section d-blog-section">
    <div class="section-head">
      <svg width="34" height="19" viewBox="0 0 38 21" fill="none" aria-hidden="true">
        <path d="M17.8899 0.218353C18.6016 -0.0728023 19.3988 -0.072768 20.1106 0.218353L20.262 0.28476L20.387 0.349213C20.995 0.681504 21.3406 1.19289 21.5178 1.47714C21.7224 1.80539 21.9327 2.22721 22.1321 2.62265L24.2747 6.87363L28.9592 5.30624C29.4012 5.15823 29.8653 5.00075 30.2551 4.90878C30.6075 4.8257 31.3078 4.68499 32.052 4.96542C32.9 5.28515 33.5462 5.97536 33.8196 6.82675C34.058 7.57012 33.8969 8.25404 33.801 8.60507C33.6952 8.99225 33.5215 9.45227 33.3567 9.89511L31.8293 13.9967L36.8264 16.2633C37.8322 16.7196 38.2776 17.9049 37.8215 18.9107C37.3651 19.9163 36.1798 20.3621 35.1741 19.9059L29.7776 17.4586C29.5783 17.3682 29.3209 17.2523 29.1028 17.1314C28.8626 16.9983 28.5301 16.7857 28.2366 16.4303C27.8561 15.9694 27.6248 15.4047 27.5706 14.8131C27.5289 14.3582 27.6129 13.9752 27.6877 13.7125C27.756 13.4731 27.8555 13.2084 27.9329 13.0006L29.2639 9.42148L25.134 10.8053C24.9449 10.8686 24.6962 10.9535 24.47 11.0103C24.2191 11.0734 23.8562 11.1416 23.427 11.0953C22.8646 11.0345 22.3332 10.8121 21.8958 10.4586C21.5626 10.1893 21.3547 9.88693 21.2219 9.6666C21.1019 9.46734 20.9848 9.23285 20.8938 9.05234L18.9993 5.2955L17.1067 9.05136V9.05234C17.0157 9.23282 16.8986 9.46742 16.7786 9.6666C16.6458 9.8869 16.4377 10.1894 16.1047 10.4586C15.6673 10.8119 15.1358 11.0346 14.5735 11.0953C14.1442 11.1415 13.7813 11.0734 13.5305 11.0103C13.3042 10.9534 13.0556 10.8686 12.8665 10.8053L8.7356 9.42148L10.0676 13.0006C10.145 13.2085 10.2445 13.4731 10.3127 13.7125C10.3876 13.9752 10.4716 14.3581 10.4299 14.8131C10.3757 15.4046 10.1444 15.9694 9.76392 16.4303C9.47044 16.7855 9.13786 16.9983 8.89771 17.1314C8.67964 17.2522 8.42204 17.3683 8.2229 17.4586L2.82642 19.9059C1.82066 20.3619 0.635292 19.9164 0.178955 18.9107C-0.277049 17.905 0.168563 16.7197 1.17407 16.2633L6.17017 13.9967L4.6438 9.89511C4.479 9.45221 4.30527 8.99228 4.19946 8.60507C4.10357 8.25406 3.94252 7.57005 4.18091 6.82675L4.23657 6.66953C4.53582 5.89099 5.15351 5.26527 5.94849 4.96542L6.08716 4.91757C6.77856 4.70212 7.41493 4.83087 7.74536 4.90878C8.13518 5.00072 8.59918 5.1582 9.04126 5.30624L13.7249 6.87363L15.8684 2.62265C16.0677 2.22732 16.2781 1.80535 16.4827 1.47714C16.6716 1.17402 17.0524 0.611777 17.7385 0.28476L17.8899 0.218353Z" fill="#FF3535"/>
      </svg>
      <span class="section-title" style="color:{redDeep}">요즘 크레이지·로그</span>
    </div>
    <p class="section-sub" style="color:{navyDeep}">신상 리뷰도, 내 유튜브채널 홍보도 크레이지로그로!</p>

    {#if data.isCms}
      <a href="/crazylog" class="cms-section-link cms-section-link--edge" aria-label="크레이지로그 설정 페이지로 이동">✦ 크레이지로그 설정</a>
    {/if}

    <!-- /crazylog 헤더 카드 3장과 동일 구조·동일 데이터(data.bannerSlots, 같은 로더) — 카드 전체가 상세 링크(<a>) -->
    <div class="blog-grid">
      {#each data.bannerSlots as slot, si}
        {@const lead = slot.items[0]}
        {@const fb = CL_FALLBACKS[si]}
        <a href={lead ? `/crazylog/view/${lead.id}` : '/crazylog'} class="cl-card cl-card--{si}">
          <div class="cl-card-bg">
            <img src={lead?.img ?? fb.img} alt="" class="cl-card-bg-img" />
          </div>
          <div class="cl-card-header" style="background:{fb.color}">
            <span class="cl-card-label">{slot.badgeLabel}</span>
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" style="transform: scaleY(-1)" aria-hidden="true">
              <path d="M2 5L8 11L14 5" stroke="white" stroke-linecap="round" stroke-linejoin="round" stroke-width="3"/>
            </svg>
          </div>
          <div class="cl-card-writing">
            <p class="cl-card-title">{lead?.title ?? fb.title}</p>
            <p class="cl-card-sub">{lead ? (lead.desc ?? '') : fb.sub}</p>
          </div>
        </a>
      {/each}
    </div>
  </div>

  <!-- ⑥ FAQ -->
  <div class="d-section d-faq-section">
    <!-- PC도 모바일과 동일한 히어로(BG 이미지+로고+문구, CMS BG 관리) — 가로폭 480px 유지, 세로만 약간 확대(2026-09-29) -->
    {@render faqHero('mh-hero--pc')}
    <div class="faq-col">
      {#if data.isCms}
        <a href="/help" class="cms-section-link cms-section-link--edge" aria-label="헬프 설정 페이지로 이동">✦ 헬프 설정</a>
      {/if}
      <p class="faq-intro">FAQ ·자주 묻는 질문</p>
      <div class="faq-list">
        {#each data.topFaqs as item}
          <div class="faq-item">
            <button
              class="faq-q"
              onclick={() => openFaqId = openFaqId === item.id ? null : item.id}
              aria-expanded={openFaqId === item.id}
            >
              <span class="faq-q-text">{item.title}</span>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true"
                style="transform:{openFaqId === item.id ? 'rotate(180deg)' : 'rotate(0deg)'};transition:transform 0.22s;flex-shrink:0">
                <path d="M6 9l6 6 6-6" stroke="{muted}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
              </svg>
            </button>
            {#if openFaqId === item.id}
              <div class="faq-a"><p>{item.content}</p></div>
            {/if}
          </div>
        {/each}
      </div>
    </div>
  </div>

  <!-- ⑦ 브랜드 마퀴 — BrandMarquee(/products 정본 SSOT) -->
  <BrandMarquee surface="home" />

</div><!-- /desktop-wrap -->


<!-- ═══════════════════════════════════════════════════════════════
     MOBILE (md 미만)
════════════════════════════════════════════════════════════════ -->
<div class="mobile-wrap">

  <!-- ① 모바일 히어로 -->
  <!-- 관리자 전용 버튼 게이팅은 PC 반응형 전용 노출 기능 — 모바일에는 노출하지 않음 -->
  <div
    class="m-hero"
    class:swipeable={mobileCarousel.length > 1}
    onpointerdown={heroDown}
    onpointermove={heroMove}
    onpointerup={heroUp}
    onpointercancel={heroUp}
    onclickcapture={heroClickCapture}
  >
    {#if mobileCarousel.length > 0}
      <div
        class="m-hero-track"
        class:dragging={heroDragging || heroJump}
        style="transform: translate3d(calc({-heroPos * 100}% + {heroDragX}px), 0, 0)"
      >
        {#each heroSlides as b, i}
          <div class="m-hero-slide">
            {#if b.link_url}
              <a href={b.link_url} class="m-hero-banner-link" draggable="false">
                {#if heroBannerMediaKind(b.image_url) === 'image'}
                  <img src={b.image_url} alt={b.title ?? ''} class="m-hero-bg" draggable="false" />
                {:else}
                  <HeroMedia kind={heroBannerMediaKind(b.image_url) as 'video' | 'html'} src={b.image_url} alt={b.title ?? ''} active={slotActive(i, heroSlides.length, mobileCarousel.length, heroPos)} current={slotCurrent(i, mobileCarousel.length, heroPos)} loop={mobileCarousel.length <= 1} onhold={heroHold} />
                {/if}
              </a>
            {:else if heroBannerMediaKind(b.image_url) === 'image'}
              <img src={b.image_url} alt={b.title ?? ''} class="m-hero-bg" draggable="false" />
            {:else}
              <HeroMedia kind={heroBannerMediaKind(b.image_url) as 'video' | 'html'} src={b.image_url} alt={b.title ?? ''} active={slotActive(i, heroSlides.length, mobileCarousel.length, heroPos)} current={slotCurrent(i, mobileCarousel.length, heroPos)} loop={mobileCarousel.length <= 1} onhold={heroHold} />
            {/if}
            {#if b.sub_copy}
              <div class="m-hero-sub-copy">{b.sub_copy}</div>
            {/if}
          </div>
        {/each}
      </div>
    {:else}
      <img src="/home/mobile/ac4438597a6842bccc5d44da173a03a9f3614d50.png" alt="" class="m-hero-bg" aria-hidden="true"/>
    {/if}

    <!-- 슬라이드 위치 표시: 장 수만큼 원형 점, 보고 있는 장은 짧은 라운드 바로 펼쳐짐(2026-11-18 Stephen 지시) -->
    {#if mobileCarousel.length > 1}
      <div class="m-hero-dots" role="group" aria-label="슬라이드 위치" onpointerdown={(e) => e.stopPropagation()} onpointerup={(e) => e.stopPropagation()}>
        {#each mobileCarousel as _, i}
          <button
            type="button"
            class="m-hero-dot-btn"
            class:active={i === heroActive}
            aria-label={`${i + 1}번째 슬라이드`}
            aria-current={i === heroActive ? 'true' : undefined}
            onclick={() => heroGoTo(i)}
          ><span class="m-hero-dot" class:active={i === heroActive}></span></button>
        {/each}
      </div>
    {/if}
  </div>

  <!-- ② 취향직격 테마그룹 (Mobile) -->
  <div class="m-section m-theme-section">
    <div class="section-head">
      <!-- PC(.theme-pick-title-wrap)와 동일한 스파클 아이콘을 모바일 비율로 축소 반영
           (2026-08-26, Stephen 지적 — 기존엔 다른 섹션과 공용인 일반 물결 아이콘을 오용) -->
      <svg width="34" height="19" viewBox="0 0 38 21" fill="none" aria-hidden="true" use:burstIn class="burst-icon">
        <path d="M17.8899 0.218353C18.6016 -0.0728023 19.3988 -0.072768 20.1106 0.218353L20.262 0.28476L20.387 0.349213C20.995 0.681504 21.3406 1.19289 21.5178 1.47714C21.7224 1.80539 21.9327 2.22721 22.1321 2.62265L24.2747 6.87363L28.9592 5.30624C29.4012 5.15823 29.8653 5.00075 30.2551 4.90878C30.6075 4.8257 31.3078 4.68499 32.052 4.96542C32.9 5.28515 33.5462 5.97536 33.8196 6.82675C34.058 7.57012 33.8969 8.25404 33.801 8.60507C33.6952 8.99225 33.5215 9.45227 33.3567 9.89511L31.8293 13.9967L36.8264 16.2633C37.8322 16.7196 38.2776 17.9049 37.8215 18.9107C37.3651 19.9163 36.1798 20.3621 35.1741 19.9059L29.7776 17.4586C29.5783 17.3682 29.3209 17.2523 29.1028 17.1314C28.8626 16.9983 28.5301 16.7857 28.2366 16.4303C27.8561 15.9694 27.6248 15.4047 27.5706 14.8131C27.5289 14.3582 27.6129 13.9752 27.6877 13.7125C27.756 13.4731 27.8555 13.2084 27.9329 13.0006L29.2639 9.42148L25.134 10.8053C24.9449 10.8686 24.6962 10.9535 24.47 11.0103C24.2191 11.0734 23.8562 11.1416 23.427 11.0953C22.8646 11.0345 22.3332 10.8121 21.8958 10.4586C21.5626 10.1893 21.3547 9.88693 21.2219 9.6666C21.1019 9.46734 20.9848 9.23285 20.8938 9.05234L18.9993 5.2955L17.1067 9.05136V9.05234C17.0157 9.23282 16.8986 9.46742 16.7786 9.6666C16.6458 9.8869 16.4377 10.1894 16.1047 10.4586C15.6673 10.8119 15.1358 11.0346 14.5735 11.0953C14.1442 11.1415 13.7813 11.0734 13.5305 11.0103C13.3042 10.9534 13.0556 10.8686 12.8665 10.8053L8.7356 9.42148L10.0676 13.0006C10.145 13.2085 10.2445 13.4731 10.3127 13.7125C10.3876 13.9752 10.4716 14.3581 10.4299 14.8131C10.3757 15.4046 10.1444 15.9694 9.76392 16.4303C9.47044 16.7855 9.13786 16.9983 8.89771 17.1314C8.67964 17.2522 8.42204 17.3683 8.2229 17.4586L2.82642 19.9059C1.82066 20.3619 0.635292 19.9164 0.178955 18.9107C-0.277049 17.905 0.168563 16.7197 1.17407 16.2633L6.17017 13.9967L4.6438 9.89511C4.479 9.45221 4.30527 8.99228 4.19946 8.60507C4.10357 8.25406 3.94252 7.57005 4.18091 6.82675L4.23657 6.66953C4.53582 5.89099 5.15351 5.26527 5.94849 4.96542L6.08716 4.91757C6.77856 4.70212 7.41493 4.83087 7.74536 4.90878C8.13518 5.00072 8.59918 5.1582 9.04126 5.30624L13.7249 6.87363L15.8684 2.62265C16.0677 2.22732 16.2781 1.80535 16.4827 1.47714C16.6716 1.17402 17.0524 0.611777 17.7385 0.28476L17.8899 0.218353Z" fill="#FF3535"/>
      </svg>
      <span class="section-title" style="color:{redDeep}">취·향·직·격 PICK!</span>
      <!-- 관리자 전용 버튼 게이팅은 PC 반응형 전용 노출 기능 — 모바일에는 노출하지 않음 -->
    </div>
    {#if data.themeGroups && data.themeGroups.length > 0}
      <!-- PC와 동일 구조: 원형 탭 선택 시 하나의 상품슬라이드만 전환(그룹마다 반복 아님) -->
      <div class="m-theme-circle-tabs-wrap">
        <!-- 터치 중 무한 슬라이드 위치 되돌리기를 보류하기 위한 터치 상태 추적용 — 실제 조작은 내부 button이 담당 -->
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div
          class="m-theme-circle-tabs"
          class:m-theme-circle-tabs--capped={data.themeGroups.length > 1}
          bind:this={mThemeTabsEl}
          onscroll={mScheduleNormalize}
          ontouchstart={() => { mTouching = true }}
          ontouchend={() => { mTouching = false; mScheduleNormalize() }}
          ontouchcancel={() => { mTouching = false; mScheduleNormalize() }}
        >
          {#each mLoopTabs as item (item.key)}
            {@const tg = item.tg}
            {@const isActive = (activeThemeId ?? data.themeGroups[0].id) === tg.id}
            <button
              class="theme-circle-tab"
              onclick={(e) => selectTheme(tg.id, e.currentTarget as HTMLElement)}
              type="button"
              aria-pressed={isActive}
              aria-hidden={item.clone ? 'true' : undefined}
              tabindex={item.clone ? -1 : undefined}
            >
              <div class="theme-hl-card theme-hl-card--m theme-hl-card--circle" class:is-active={isActive}>
                {#if tg.image_url}
                  <img src={tg.image_url} alt={tg.title} class="theme-hl-card-img"/>
                {:else}
                  <div class="m-theme-img-ph" aria-hidden="true"></div>
                {/if}
              </div>
              <div class="theme-circle-info">
                <span class="theme-circle-name">{tg.title}</span>
                {#if tg.sub_copy}
                  <span class="theme-circle-sub">{tg.sub_copy}</span>
                {/if}
              </div>
              <svg class="theme-tab-polygon" width="21" height="19" viewBox="0 0 21.1583 18.5113" fill="none" aria-hidden="true">
                <path d="M8.8573 0.982543C9.63142 -0.327512 11.5269 -0.327516 12.301 0.982539L20.8727 15.4885C21.812 17.0781 20.2796 18.9829 18.5257 18.4057L11.2043 15.9966C10.7982 15.8629 10.3601 15.8629 9.95401 15.9966L2.63259 18.4057C0.878729 18.9829 -0.653715 17.0781 0.285591 15.4885L8.8573 0.982543Z" fill={isActive ? '#3b2f8a' : '#c1bbec'}/>
              </svg>
            </button>
          {/each}
        </div>
      </div>

      {#if activeThemeProducts.length > 0}
        <!-- 표준 상품슬라이드 디자인(m-prod-card, "미칠 PICK"과 동일 규격) 재사용 -->
        <div class="m-snap-slider theme-m-prod-slider" class:m-slider-static={activeThemeProducts.length <= 1}>
          {#each activeThemeProducts as prod}
            <div
              class="m-prod-card"
              class:tone-white={prod.card_tone === 'white'}
              class:tone-lilac={prod.card_tone === 'lilac'}
              onclick={() => goto('/products/' + (prod.slug || prod.id))}
              role="button"
              tabindex={0}
              onkeydown={(e) => e.key === 'Enter' && goto('/products/' + (prod.slug || prod.id))}
            >
              <img src={prod.image_urls?.[0] ?? '/favicon.png'} alt={prod.name} class="m-prod-img" loading="lazy" />
              <div class="m-prod-info">
                <div class="m-prod-price">
                  {#if prod.sale_only}
                    <span class="price-label">Price</span><span class="price-num">{(prod.sale_price ?? 0).toLocaleString('ko-KR')}</span>
                  {:else if priceDisplayBadgeLabel(prod.price_display_mode)}
                    <PriceModeBadge label={priceDisplayBadgeLabel(prod.price_display_mode)} />
                  {:else if prod.price_display_mode !== 'options_only'}
                    {#if prod.price_24h}<span class="price-label">Day</span><span class="price-num">{prod.price_24h.toLocaleString('ko-KR')}</span>{/if}
                    {#if prod.price_24h && prod.price_12h}<span class="price-sep">/</span>{/if}
                    {#if prod.price_12h}<span class="price-label">12H</span><span class="price-num">{prod.price_12h.toLocaleString('ko-KR')}</span>{/if}
                  {/if}
                </div>
                <div class="m-prod-headline">
                  <span class="m-prod-name">{prod.name}</span>
                </div>
              </div>
            </div>
          {/each}
        </div>
      {/if}
    {:else}
      <!-- 테마그룹 0개 — 레이아웃 자리 유지용 샘플 배너(모든 방문자에게 노출, 신규 상품슬라이드
           등록 시 위 {#if} 분기로 자동 전환되어 샘플은 가려짐) -->
      <div class="m-theme-groups m-theme-groups--sample">
        <div class="m-theme-row">
          <div class="m-theme-header">
            <div class="theme-hl-card theme-hl-card--m theme-hl-card--circle">
              <img src="/home/desktop/571a11c577774467d3b4cfa10fb7ea6ba6f178ba.png" alt="샘플 테마 배너" class="theme-hl-card-img"/>
            </div>
            <div class="theme-circle-info">
              <span class="theme-circle-name">Sample Theme</span>
              <span class="theme-circle-sub">테마그룹 등록 시 실제 콘텐츠가 표시됩니다</span>
            </div>
          </div>
          <!-- 상품 슬라이드 샘플 더미 — 표준 상품슬라이드 디자인(m-prod-card)과 동일하게 구현 -->
          <div class="m-snap-slider theme-m-prod-slider">
            {#each [
              { img: '/home/desktop/0e5cfa4b24ea4086c4f8a27ab299ce413ce61789.png', cat: 'Starter kit', name: 'GOPRO HERO11', day: '35,000', h12: '25,000', desc: 'Ultra Compact Design Weighs Only' },
              { img: '/home/desktop/0f6bb06ce53ce5862f01e33b020560170e675963.png', cat: 'Starter kit', name: 'SONY ZV-E10', day: '42,000', h12: '28,000', desc: 'All-round Vlogging Camera' },
              { img: '/home/desktop/1bbde5f74b1d99829b62da01db4cd68c18c25510.png', cat: 'Starter kit', name: 'DJI OSMO POCKET', day: '28,000', h12: '19,000', desc: 'Pocket-size Stabilized Gimbal' },
            ] as sample}
              <div class="m-prod-card m-prod-card--sample">
                <img src={sample.img} alt={sample.name} class="m-prod-img"/>
                <div class="m-prod-info">
                  <div class="m-prod-headline">
                    <span class="m-prod-cat">{sample.cat}</span>
                    <span class="m-prod-name">{sample.name}</span>
                  </div>
                  <div class="m-prod-price">
                    <span class="price-label">Day</span><span class="price-num">{sample.day}</span>
                    <span class="price-sep">/</span>
                    <span class="price-label">12H</span><span class="price-num">{sample.h12}</span>
                  </div>
                  <div class="m-prod-desc">{sample.desc}</div>
                </div>
              </div>
            {/each}
          </div>
        </div>
      </div>
      {#if data.isCms}
        <p class="theme-empty-notice">테마그룹을 추가해 취향직격 섹션을 구성하세요.</p>
      {/if}
    {/if}
  </div>

  <!-- ③ MD 추천 (모바일 초기화면 — /products의 "MD 추천"과 동일한 cms_settings 키
       (product_page_md_picks) 공유, Stephen 확정: 카테고리 슬라이드 메뉴 영역을 대체 -->
  {#if data.mdProducts && data.mdProducts.length > 0}
    <div class="m-section md-picks-section" style="position:relative">
      {#if data.isCms}
        <button class="md-picks-cms-btn" onclick={() => openHomeSettings('md')} aria-label="모바일 초기 추천 설정">
          ✦ 모바일 초기 추천
        </button>
      {/if}
      <!-- 미칠 PICK 헤딩 — 모바일 전용 노출(PC 홈에서는 제거, 2026-09-29) -->
      <div class="michil-heading">
        <img src="/logo-bi-shadow.svg" alt="크레이지샷" class="michil-logo" width="103" height="68" />
        <h2 class="michil-title"><span style="color:{redDeep}">미·칠</span> PICK!</h2>
      </div>
      <div class="md-picks-track">
        {#each data.mdProducts as prod}
          <!-- 표준 ProductDPCard 의 pick-home 변형 — 기존 홈 .md-pick-card 이식(카테고리 없음·상품명이 가격 위·상품명 purple Bold, 2026-11-04 Stephen 지시 값 유지) -->
          <ProductDPCard
            variant="pick-home"
            subCopy={prod.product_caption}
            id={prod.id}
            name={prod.name}
            imageUrl={data.mdMobileImages?.[prod.id] ?? prod.image_urls?.[0] ?? '/favicon.png'}
            price24h={prod.price_24h || null}
            price12h={prod.price_12h || null}
            isSaleOnly={prod.sale_only}
            salePrice={prod.sale_price}
            priceMode={prod.price_display_mode}
            href={'/products/' + (prod.slug || prod.id)}
            wished={resolveWished(prod.id, wishedSet.has(prod.id))}
            onWishToggle={data.isLoggedIn ? handleWishToggle : undefined}
            badges={data.productBadges?.[prod.id] ?? []}
            cardKeywords={data.productCardKeywords?.[prod.id] ?? []}
          />
        {/each}
      </div>
    </div>
  {:else if data.isCms}
    <div class="m-section md-picks-section md-picks-empty">
      <button class="md-picks-cms-btn md-picks-cms-btn--empty" onclick={() => openHomeSettings('md')}>
        ✦ MD 추천 상품 설정하기
      </button>
    </div>
  {/if}

  <!-- ④ 요즘 크레이지로그 -->
  <div class="m-blog-section">
    <div class="section-head">
      <svg width="34" height="19" viewBox="0 0 38 21" fill="none" aria-hidden="true">
        <path d="M17.8899 0.218353C18.6016 -0.0728023 19.3988 -0.072768 20.1106 0.218353L20.262 0.28476L20.387 0.349213C20.995 0.681504 21.3406 1.19289 21.5178 1.47714C21.7224 1.80539 21.9327 2.22721 22.1321 2.62265L24.2747 6.87363L28.9592 5.30624C29.4012 5.15823 29.8653 5.00075 30.2551 4.90878C30.6075 4.8257 31.3078 4.68499 32.052 4.96542C32.9 5.28515 33.5462 5.97536 33.8196 6.82675C34.058 7.57012 33.8969 8.25404 33.801 8.60507C33.6952 8.99225 33.5215 9.45227 33.3567 9.89511L31.8293 13.9967L36.8264 16.2633C37.8322 16.7196 38.2776 17.9049 37.8215 18.9107C37.3651 19.9163 36.1798 20.3621 35.1741 19.9059L29.7776 17.4586C29.5783 17.3682 29.3209 17.2523 29.1028 17.1314C28.8626 16.9983 28.5301 16.7857 28.2366 16.4303C27.8561 15.9694 27.6248 15.4047 27.5706 14.8131C27.5289 14.3582 27.6129 13.9752 27.6877 13.7125C27.756 13.4731 27.8555 13.2084 27.9329 13.0006L29.2639 9.42148L25.134 10.8053C24.9449 10.8686 24.6962 10.9535 24.47 11.0103C24.2191 11.0734 23.8562 11.1416 23.427 11.0953C22.8646 11.0345 22.3332 10.8121 21.8958 10.4586C21.5626 10.1893 21.3547 9.88693 21.2219 9.6666C21.1019 9.46734 20.9848 9.23285 20.8938 9.05234L18.9993 5.2955L17.1067 9.05136V9.05234C17.0157 9.23282 16.8986 9.46742 16.7786 9.6666C16.6458 9.8869 16.4377 10.1894 16.1047 10.4586C15.6673 10.8119 15.1358 11.0346 14.5735 11.0953C14.1442 11.1415 13.7813 11.0734 13.5305 11.0103C13.3042 10.9534 13.0556 10.8686 12.8665 10.8053L8.7356 9.42148L10.0676 13.0006C10.145 13.2085 10.2445 13.4731 10.3127 13.7125C10.3876 13.9752 10.4716 14.3581 10.4299 14.8131C10.3757 15.4046 10.1444 15.9694 9.76392 16.4303C9.47044 16.7855 9.13786 16.9983 8.89771 17.1314C8.67964 17.2522 8.42204 17.3683 8.2229 17.4586L2.82642 19.9059C1.82066 20.3619 0.635292 19.9164 0.178955 18.9107C-0.277049 17.905 0.168563 16.7197 1.17407 16.2633L6.17017 13.9967L4.6438 9.89511C4.479 9.45221 4.30527 8.99228 4.19946 8.60507C4.10357 8.25406 3.94252 7.57005 4.18091 6.82675L4.23657 6.66953C4.53582 5.89099 5.15351 5.26527 5.94849 4.96542L6.08716 4.91757C6.77856 4.70212 7.41493 4.83087 7.74536 4.90878C8.13518 5.00072 8.59918 5.1582 9.04126 5.30624L13.7249 6.87363L15.8684 2.62265C16.0677 2.22732 16.2781 1.80535 16.4827 1.47714C16.6716 1.17402 17.0524 0.611777 17.7385 0.28476L17.8899 0.218353Z" fill="#FF3535"/>
      </svg>
      <span class="section-title" style="color:white">요즘 크레이지로그!</span>
    </div>
    <p class="section-sub" style="color:white">신상 리뷰도, 내 유튜브채널 홍보도 크레이지로그로!</p>
    {#if data.isCms}
      <a href="/crazylog" class="cms-section-link cms-section-link--light" aria-label="크레이지로그 설정 페이지로 이동">✦ 크레이지로그 설정</a>
    {/if}
    <!-- /crazylog(m-list) m-carousel/m-card 슬라이드 구조 그대로 반영 — 카테고리 헤더색은
         기존 data.crazylogPosts의 catBg(§ +page.server.ts LOG_TYPE_COLORS/SLOT_FALLBACK_COLORS)
         값을 그대로 사용, 3개 슬롯 분리 없이 단일 슬라이드로 구성 -->
    {#if data.crazylogPosts.length > 0}
      <div class="m-blog-carousel" class:m-slider-static={data.crazylogPosts.length <= 1}>
        {#each data.crazylogPosts as post, ci}
          <a href={'/crazylog/view/' + post.id} class="m-blog-card">
            <div class="m-blog-card-bg">
              {#if post.img}<img src={post.img} alt="" class="m-blog-card-bg-img"/>{/if}
            </div>
            <div class="m-blog-card-header" style="background:{post.catBg}">
              <span class="m-blog-card-category">{post.cat}</span>
              <button class="m-blog-card-more" aria-label="더보기" type="button">
                <svg width="22" height="22" viewBox="0 0 22 22" fill="none" aria-hidden="true">
                  <rect width="22" height="22" rx="7" fill="rgba(225,222,243,0.9)"/>
                  <path d="M6 11h10M11 6v10" stroke="#553FE0" stroke-width="2.5" stroke-linecap="round"/>
                </svg>
              </button>
            </div>
            <div class="m-blog-card-script">
              <div class="m-blog-card-writing">
                <p class="m-blog-card-title">{post.title}</p>
                {#if post.desc}<p class="m-blog-card-sub">{post.desc}</p>{/if}
              </div>
              {#if data.crazylogPosts.length > 1}
                <div class="m-blog-card-dots">
                  {#each data.crazylogPosts as _, di}
                    <span class="m-dot" class:m-dot-active={di === ci}></span>
                  {/each}
                </div>
              {/if}
            </div>
          </a>
        {/each}
      </div>
    {/if}
  </div>

  <!-- ⑤ 아티클 목록 — /crazylog "K-Trend Log" 섹션(m-article-card: bg 이미지+그라디언트
       오버레이+날짜·제목·본문 미리보기)과 동일 카드 UI 구조 반영 -->
  <div class="m-section m-articles-section">
    <a href="/crazylog/list" class="m-articles-head">
      <span class="m-articles-heading">더 다양한 로그 둘러보기</span>
      <div class="m-articles-more-btn">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M9 18l6-6-6-6" stroke="{purpleLight}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </div>
    </a>
    {#if data.recentLogPosts && data.recentLogPosts.length > 0}
      {#each data.recentLogPosts as post}
        <a href={'/crazylog/view/' + post.id} class="m-article-card" aria-label={post.title}>
          {#if post.img}
            <img src={post.img} alt="" class="m-article-card-bg" aria-hidden="true"/>
          {:else}
            <div class="m-article-card-bg m-article-card-bg-empty" aria-hidden="true"></div>
          {/if}
          <div class="m-article-card-overlay" aria-hidden="true"></div>
          <div class="m-article-card-content">
            <span class="m-article-card-date">{logRelativeTime(post.createdAt)}</span>
            <p class="m-article-card-title">{post.title}</p>
            {#if post.desc}<p class="m-article-card-desc">{post.desc}</p>{/if}
          </div>
        </a>
      {/each}
    {:else}
      <p class="m-articles-empty">아직 등록된 로그가 없습니다.</p>
    {/if}
  </div>

  <!-- ⑥ FAQ -->
  <div class="m-section m-faq-section">
    <!-- 모바일 FAQ 헤더 — /help 히어로(BG 이미지 + 메인·서브 문구 + 카테고리 카드) 구조 그대로, CMS "BG 관리"로 배경·문구 관리 -->
    {@render faqHero('')}
    <div class="faq-list">
      {#each data.topFaqs as item}
        <div class="faq-item">
          <button
            class="faq-q"
            onclick={() => openFaqId = openFaqId === item.id ? null : item.id}
            aria-expanded={openFaqId === item.id}
          >
            <span class="faq-q-text">{item.title}</span>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true"
              style="transform:{openFaqId === item.id ? 'rotate(180deg)' : 'rotate(0deg)'};transition:transform 0.22s;flex-shrink:0">
              <path d="M6 9l6 6 6-6" stroke="{muted}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </button>
          {#if openFaqId === item.id}
            <div class="faq-a"><p>{item.content}</p></div>
          {/if}
        </div>
      {/each}
    </div>
  </div>

  <!-- ⑦ 브랜드 마퀴 — 초기화면 전용 surface(home) -->
  <BrandMarquee surface="home" />

  <!-- ⑧ 모바일 하단 탭바 — 공용 BottomTabBar(스크롤 숨김·표시, iOS 하단 영역 처리 포함). 홈 전용 복제본은 제거했다 -->
  <BottomTabBar />
</div><!-- /mobile-wrap -->

{#if noticeBanner}
  {#key noticeBanner.id}<NoticeBannerPopup banner={noticeBanner} />{/key}
{/if}

{#if data.isCms && homeSettingsSection}
  <HomeSettingsModal
    banner={{
      pcBanners: data.heroBannerRowsRaw?.hero_pc ?? [],
      mobileBanners: data.heroBannerRowsRaw?.hero_mobile ?? [],
      pcMode: data.heroBannerSettings?.pc_mode ?? 'fixed',
      mobileMode: data.heroBannerSettings?.mobile_mode ?? 'fixed',
      pcFirstId: data.heroBannerSettings?.pc_first_id ?? null,
      mobileFirstId: data.heroBannerSettings?.mobile_first_id ?? null,
    }}
    theme={{ groups: data.themeGroupsAdmin ?? [], firstId: data.themeGroupSettings?.first_id ?? null }}
    category={{
      categories: data.categories,
      initialSettings: data.categoryPageSettings,
      initialKeywordsSettings: data.keywordsPageSettings,
    }}
    catProducts={{
      categoryId: catProductsTabId,
      categoryName: catProductsTabName,
      allSettings: data.homeCategoryProductsRaw,
    }}
    md={{ initialSettings: data.mdPicksRaw ?? { products: [], mode: 'fixed' } }}
    helpHero={{
      initialImages: data.faqHeroBgImages,
      initialMode: data.faqHeroBgMode,
      initialTitle: data.faqHeroTitle,
      initialSub: data.faqHeroSub,
    }}
    gnbBadge={{
      initialItems: data.gnbBadge?.items ?? [],
      initialMode: data.gnbBadge?.mode ?? 'random',
    }}
    initialSection={homeSettingsSection}
    onclose={() => (homeSettingsSection = null)}
    onland={landHome}
  />
{/if}

<style>
  /* ── CMS 배너 관리 버튼 ───────────────────────────── */
  /* /products의 admin-edit-btn + admin-float-btn 위치·스타일 규칙과 통일 */
  .hero-cms-btn {
    position: absolute;
    /* GNB(position:fixed, --layout-header-h)에 가려지지 않도록 헤더 높이 아래로 배치 */
    top: calc(var(--layout-header-h) + 40px);
    /* 표준 위치(front-uiux.md §9-1-B): 레이아웃 컨테이너(max-width·좌우 40px) 콘텐츠 우측 끝 */
    right: max(40px, calc((100% - var(--layout-pc-max)) / 2 + 40px));
    z-index: 20;
    color: var(--cs-white);
    cursor: pointer;
    white-space: nowrap;
    transition: background 0.12s;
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
  .hero-cms-btn:hover { background: rgba(16, 11, 50, 0.6); }

  /* /products의 admin-edit-btn + admin-float-btn 위치·스타일 규칙과 통일 */
  .prod-area { position: relative; }
  .cat-cms-btns {
    position: absolute;
    top: 10px;
    right: 10px;
    z-index: 20;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 6px;
  }
  .cat-cms-btn {
    color: var(--cs-white, #fff);
    cursor: pointer;
    white-space: nowrap;
    transition: background 0.12s;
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
  .cat-cms-btn:hover { background: rgba(16, 11, 50, 0.6); }
  .cat-cms-btn-wide { width: 260px; } /* 가로폭 30% 확대(200→260px) — '모바일 초기 추천 설정' 버튼 */
  /* front 설정버튼 표준(front-uiux.md §9-1-B): 200×50 고정 · BG 40% · 한 단계 큰 폰트 */
  .cat-cms-btn-std {
    width: 200px;
    height: 50px;
    padding: 0 20px;
    text-align: left;
    border-radius: var(--radius-lg);
    background: rgba(16, 11, 50, 0.4);
    font: var(--text-pc-body-14);
  }
  /* 레이아웃 컨테이너(.d-section, 좌우 padding 40px) 콘텐츠 우측 끝에 정렬 */
  .cat-cms-btns-edge { right: 40px; }
  /* .prod-area(=콘텐츠 폭) 기준 우측 끝 */
  .cat-cms-btns-slider { right: 0; top: -106px; } /* 버튼 2개(50px×2+간격 6px)의 하단이 슬라이더 시작선에 닿도록 위로 올림 */
  .cat-cms-btn-std:hover { background: rgba(16, 11, 50, 0.6); }
  .cat-empty-notice {
    font-size: 12px;
    color: var(--cs-text-light);
    text-align: center;
    padding: 24px 0;
    margin: 0;
  }

  /* ── 히어로 배너 서브카피 ─────────────────────────── */
  .d-hero-sub-copy {
    position: absolute;
    bottom: 80px;
    left: 50%;
    transform: translateX(-50%);
    max-width: 600px;
    text-align: center;
    color: rgba(255, 255, 255, 0.85);
    font: var(--text-pc-body-14);
    text-shadow: 0 1px 4px rgba(0, 0, 0, 0.5);
    pointer-events: none;
  }
  .m-hero-sub-copy {
    position: absolute;
    bottom: 100px;
    left: 20px;
    right: 20px;
    text-align: center;
    color: rgba(255, 255, 255, 0.85);
    font: var(--text-m-script-14B);
    text-shadow: 0 1px 4px rgba(0, 0, 0, 0.5);
    pointer-events: none;
  }

  /* ── 반응형 래퍼 ── */
  .desktop-wrap { display: none; background: var(--cs-lilac); overflow-x: hidden; }
  /* 하단 탭바 완충 여백(padding-bottom 80px)에만 purple-20 배경 — 위 브랜드 마퀴 그라데이션 끝색(--cs-purple-pale)과 이어지게 함(2026-09-29) */
  .mobile-wrap  {
    display: block;
    background: linear-gradient(to bottom, var(--cs-lilac) calc(100% - 80px), var(--cs-purple-pale) calc(100% - 80px));
    padding-bottom: 80px;
    overflow-x: hidden;
  }
  /* 모바일 홈 마퀴 좌우 페이드 — 공용 컴포넌트는 단색 라일락이라 마퀴 배경(라일락→purple-20 세로 그라데이션) 위에서 좌우가 띠처럼 떠 보임.
     페이드에 같은 세로 그라데이션을 깔고 가로 방향은 마스크로 투명 처리해 배경과 이어지게 함(2026-09-29). 공용 컴포넌트·PC·/products는 그대로 */
  .mobile-wrap :global(.brand-marquee-wrap.surface-home .marquee-fade-left),
  .mobile-wrap :global(.brand-marquee-wrap.surface-home .marquee-fade-right) {
    background: linear-gradient(to bottom, var(--cs-lilac), var(--cs-purple-pale));
  }
  .mobile-wrap :global(.brand-marquee-wrap.surface-home .marquee-fade-left) {
    -webkit-mask-image: linear-gradient(to right, #000, transparent);
    mask-image: linear-gradient(to right, #000, transparent);
  }
  .mobile-wrap :global(.brand-marquee-wrap.surface-home .marquee-fade-right) {
    -webkit-mask-image: linear-gradient(to left, #000, transparent);
    mask-image: linear-gradient(to left, #000, transparent);
  }
  @media (min-width: 768px) {
    .desktop-wrap { display: block; }
    .mobile-wrap  { display: none; }
  }

  /* ── 공통 섹션 패턴 ── */
  .d-section {
    max-width: var(--layout-pc-max);
    margin: 0 auto;
    padding: 80px 40px;
    display: flex;
    flex-direction: column;
    gap: 40px;
  }
  .m-section {
    padding: 40px 20px;
    display: flex;
    flex-direction: column;
    gap: 24px;
  }
  /* 화면 진입 시 '팍' 터지듯 튀어나오는 아이콘 모션(2026-11-18 Stephen 지시): 뒤(작고 흐릿)에서 앞으로 빠르게 튀어나와 크게 오버슈트 → 눌렸다가 정착. 보이기 전엔 숨김(.burst-wait), 진입 시 1회 재생(.burst-in) */
  .burst-icon { transform-origin: 50% 70%; }
  .burst-icon:global([data-burst='wait']) { opacity: 0; transform: scale(0.1); }
  .burst-icon:global([data-burst='in']) { animation: burst-pop 0.55s cubic-bezier(0.2, 0.9, 0.3, 1) both; }
  @keyframes burst-pop {
    0%   { opacity: 0; transform: scale(0.1) rotate(-14deg); filter: drop-shadow(0 0 0 rgba(255,53,53,0)); }
    35%  { opacity: 1; transform: scale(1.75) rotate(7deg); filter: drop-shadow(0 0 8px rgba(255,53,53,0.9)); }   /* 팍 — 크게 터지며 번쩍 */
    55%  { transform: scale(0.82) rotate(-3deg); filter: drop-shadow(0 0 4px rgba(255,53,53,0.5)); }              /* 눌림 */
    75%  { transform: scale(1.14) rotate(1deg); }
    100% { opacity: 1; transform: scale(1) rotate(0); filter: drop-shadow(0 0 0 rgba(255,53,53,0)); }
  }

  .section-head {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
  }
  .section-title {
    font-family: var(--font-kr-heading);
    font-size: 28px;
    font-weight: 900;
  }
  .section-sub {
    font-family: var(--font-kr);
    font-size: 15px;
    font-weight: 700;
    text-align: center;
    color: #444;
    line-height: 1.7;
  }

  /* ── DESKTOP HERO ── */
  .d-hero {
    position: relative;
    width: 100%;
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
    height: 936px;
    background: linear-gradient(252deg, rgb(229,193,109) 2%, rgb(164,233,225) 98%);
  }
  /* 좌우 슬라이드(터치·마우스 드래그): 세로 스크롤은 브라우저가, 가로 드래그는 JS가 처리 */
  .d-hero.swipeable { touch-action: pan-y; user-select: none; -webkit-user-select: none; cursor: grab; }
  .d-hero.swipeable.grabbing { cursor: grabbing; }
  .d-hero-track {
    position: absolute;
    inset: 0;
    display: flex;
    /* 자석처럼 끌려가 착 붙는 느낌 — 모바일(.m-hero-track)과 동일 곡선·시간(HERO_ANIM_MS 와 맞출 것) */
    transition: transform 0.4s cubic-bezier(0.2, 0.9, 0.3, 1.08);
    will-change: transform;
  }
  .d-hero-track.dragging { transition: none; }
  .d-hero-slide {
    position: relative;
    flex: 0 0 100%;
    height: 100%;
  }
  @media (prefers-reduced-motion: reduce) {
    .d-hero-track { transition: none; }
  }
  /* DB 배너 오버레이 (마이그레이션 #45 이후) */
  .d-hero-banner-link {
    position: absolute;
    inset: 0;
    display: block;
  }
  .d-hero-banner-img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .m-hero-banner-link {
    position: absolute;
    inset: 0;
    display: block;
  }
  .d-hero-left {
    position: absolute;
    bottom: 0;
    left: 4%;
    height: 96%;
    object-fit: contain;
    object-position: bottom;
    pointer-events: none;
  }
  .d-hero-right {
    position: absolute;
    bottom: 0;
    right: 2%;
    height: 100%;
    object-fit: contain;
    object-position: bottom;
    pointer-events: none;
  }

  /* ── THEME GROUPS (취향직격 테마그룹) — PC ── */
  /* 다른 섹션과 동일하게 기본 중앙정렬(.section-head align-items:center) 유지 —
     이전 flex-start 오버라이드는 제목행이 좌측으로 쏠리는 원인이었음(그리드 자체는
     .theme-groups가 이미 width:100%라 정렬값과 무관하게 정상 렌더링됨) */
  .d-theme-section { position: relative; }
  /* /products의 admin-edit-btn + admin-float-btn 위치·스타일 규칙과 통일 */
  .theme-cms-btn {
    position: absolute;
    top: 10px;
    right: 10px;
    z-index: 20;
    color: var(--cs-white, #fff);
    cursor: pointer;
    white-space: nowrap;
    transition: background 0.12s;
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
  /* 기준 박스 = .d-theme-section(padding 80px 40px) — 버튼 하단이 콘텐츠 상단(80px)에 닿도록 내리고 콘텐츠 우측 끝(40px)에 정렬 */
  .d-theme-section .theme-cms-btn { top: 30px; right: 40px; }

  /* ── 취향직격 PICK 헤더행 (Figma node 2072:5988) — 제목/부제(좌) + 원형 테마탭(우) ── */
  .theme-pick-row {
    display: flex;
    gap: 40px;
    align-items: center;
    justify-content: center;
    width: 100%;
  }
  /* 헤드 영역을 남은 공간에 억지로 늘리지 않고(flex:1 0 0 제거) 콘텐츠 크기만큼만 차지 —
     원형탭과 더 붙어 보이도록 함 */
  .theme-pick-head {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 20px;
    flex: 0 1 auto;
  }
  .theme-pick-title-wrap {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 5px;
  }
  .theme-pick-desc {
    font-family: var(--font-kr);
    font-size: 16px;
    font-weight: 700;
    color: #444;
    text-align: center;
    line-height: 1.6;
  }
  /* 원형탭 슬라이드 — 3개 초과 시 가로 스크롤(드래그·트랙패드)로 이동(.theme-circle-tabs--capped) */
  /* 탭 그룹(.theme-circle-tabs)을 래퍼 폭 안에서 중앙 정렬 — 모바일(.m-theme-circle-tabs-wrap)과
     동일한 좌측 쏠림 문제가 PC에도 동일하게 있어 동일 처리(2026-08-26) */
  .theme-circle-tabs-wrap { position: relative; display: flex; justify-content: center; }
  .theme-circle-tabs {
    display: flex;
    gap: 30px;
    align-items: center;
    overflow-x: auto;
    /* overflow-x:auto가 지정되면 overflow-y도 자동으로 auto가 되어(CSS 스펙),
       선택 시 스프링 바운스가 정점에서 1.32배까지 커지는 만큼(180px×0.32÷2=28.8px) 위아래
       여백이 없으면 상단이 스크롤 컨테이너에 잘려 보인다 — 그만큼 패딩 확보
       (2026-09-30, 2026-10-01 바운스 정점 1.32배 기준으로 재조정) */
    /* 좌우 여유 패딩(2026-09-30) — 맨 앞·맨 뒤 항목을 선택해 중앙으로 이동시키려 해도
       스크롤 가능 범위가 부족해 0(또는 최대치)에서 클램핑돼 중앙에 못 미치던 문제 보정.
       선택 시 중앙 정렬이 가능하도록 양옆에 미리 스크롤 여유 공간을 확보한다.
       box-sizing:border-box 필수 — 아니면 .theme-circle-tabs--capped의 max-width(600px)에
       이 패딩(400px)이 더해져 캡 자체가 무력화된다. */
    padding: 29px 200px;
    box-sizing: border-box;
  }
  .theme-circle-tabs::-webkit-scrollbar { display: none; }
  /* 테마 3개 초과 시 한 화면에 3개만 노출(180px 원형×3 + gap 30px×2) */
  .theme-circle-tabs--capped {
    max-width: 600px;
    /* 캡(3개만 노출) 모드에서는 좌우 200px 센터링 여유 패딩을 그대로 두면 max-width(600px)
       안에서 실제 보이는 영역이 200px로 줄어 "3개만 노출" 의도가 깨진다 — 이 모드에서는
       기존 마스크 페이드 폭(30px)만큼만 여유를 둬 3개 노출 폭을 그대로 유지한다.
       2026-09-30 Stephen 확정(1번 안): 그 결과 가장자리(맨 앞·맨 뒤) 항목 선택 시 완전한
       중앙 이동은 스크롤 한계에서 자연 클램핑돼 제한될 수 있음 — "3개만 노출" 디자인
       유지를 우선한 의도된 절충이며, 추후 세션에서 재차 "중앙 이동이 안 된다"며 패딩을
       늘리는 시도를 반복하지 말 것(2번 안·완전 중앙 이동 우선은 이미 검토 후 폐기됨). */
    padding-left: 30px;
    padding-right: 30px;
    scroll-snap-type: x proximity;
    /* 좌우 끝을 투명하게 페이드 — 스크롤 중 카드가 컨테이너 경계에서 뚝 잘려나가는
       느낌 대신 배경으로 부드럽게 스며드는 것처럼 보이게 함 */
    mask-image: linear-gradient(to right, transparent 0, black 30px, black calc(100% - 30px), transparent 100%);
    -webkit-mask-image: linear-gradient(to right, transparent 0, black 30px, black calc(100% - 30px), transparent 100%);
  }
  .theme-circle-tabs--capped .theme-circle-tab { scroll-snap-align: start; }
  .theme-circle-tab {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 15px;
    flex-shrink: 0;
    background: none;
    border: none;
    padding: 0;
    cursor: pointer;
    font: inherit;
    /* 터치 시 브라우저 기본 하이라이트(iOS 회색 사각형 등)·길게 누르기 메뉴·텍스트 선택 방지 — 브라우저별 편차 제거 */
    -webkit-tap-highlight-color: transparent;
    -webkit-touch-callout: none;
    user-select: none;
  }
  /* ── hl-card(하이라이트 카드) 스타일·인터랙션 그대로 차용 — 원형은 Figma node 2072:5953 기준 180x180 ── */
  /* 카드 자체는 고정 — hover 시 내부 이미지만 부드럽게 확대(잘림 없는 줌 효과) */
  .theme-hl-card {
    position: relative;
    overflow: hidden;
    cursor: pointer;
    width: 180px;
    height: 180px;
    border-radius: 40px;
    flex-shrink: 0;
    /* 원 전체를 통째로 확대 — 이미지만 확대하면 object-fit:cover 특성상 중심에서 먼
       가장자리(얼굴·손 등)가 원 밖으로 밀려나 잘려나감. 원(컨테이너) 자체를 키우면
       이미지도 함께 그대로 커져서 잘림 없이 확대된다. 2026-09-30.
       텐션감 있는 스프링 이징(빠르게 튀어나왔다 살짝 안착) — PC·모바일 공용(동일 클래스). */
    transition: transform 0.32s cubic-bezier(0.34, 1.56, 0.64, 1);
  }
  .theme-hl-card-img {
    position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover;
  }
  /* 선택된 원형이 있으면 나머지 원형은 10% 축소 — 선택된 것이 상대적으로 더 크게
     주목되도록 함(PC .theme-circle-tabs / 모바일 .m-theme-circle-tabs 공용 규칙) */
  .theme-circle-tabs:has(.theme-hl-card.is-active) .theme-hl-card:not(.is-active),
  .m-theme-circle-tabs:has(.theme-hl-card.is-active) .theme-hl-card:not(.is-active) {
    transform: scale(0.9);
  }
  .theme-hl-card:hover,
  .theme-hl-card.is-active {
    transform: scale(1.2);
    z-index: 1;
  }
  /* 선택 시 탱탱볼처럼 한 번 튕겨 올랐다 안착하는 스프링 바운스 — 목표(1.2배)를 살짝
     넘겼다 되돌아오며 정착(2026-10-01). forwards 없이도 애니메이션 종료 시 위 규칙의
     scale(1.2)로 자연 복귀돼 끊김이 없다. */
  @keyframes theme-circle-bounce {
    0%   { transform: scale(1); }
    45%  { transform: scale(1.32); }
    65%  { transform: scale(1.12); }
    85%  { transform: scale(1.23); }
    100% { transform: scale(1.2); }
  }
  .theme-hl-card.is-active {
    animation: theme-circle-bounce 0.45s cubic-bezier(0.34, 0.8, 0.64, 1);
  }
  .theme-group-img-ph { width: 100%; height: 100%; background: #ebe9f5; }
  /* 테마 대표이미지 원형 아바타 변형(관리모달 등록 형태와 통일) — 텍스트는 카드 밖 아래에 별도 표시 */
  .theme-hl-card--circle { border-radius: 50%; }
  .theme-circle-info {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 5px;
    text-align: center;
    line-height: 1.6;
    transition: transform 0.32s cubic-bezier(0.34, 1.56, 0.64, 1);
  }
  .theme-circle-name { font-family: var(--font-kr); font-size: 16px; font-weight: 700; color: #201857; letter-spacing: -0.5px; }
  .theme-circle-sub  { font-family: var(--font-kr); font-size: 14px; font-weight: 500; color: #201857; letter-spacing: -0.5px; }
  /* Figma가 원본 Polygon6 경로에 적용한 rotate-180과 동일 — 경로 자체는 원본 그대로 유지 */
  .theme-tab-polygon {
    flex-shrink: 0;
    transform: rotate(180deg);
    transition: transform 0.32s cubic-bezier(0.34, 1.56, 0.64, 1);
  }
  /* 선택된 원형이 1.2배로 커지는 만큼(반지름 증가분) 아래 텍스트·폴리곤도 함께 내려가
     확대와 동시에 자연스럽게 간격이 벌어지도록 함 — PC 180px 기준 18px, 모바일 140px 기준 14px */
  .theme-circle-tab:has(.theme-hl-card.is-active) .theme-circle-info { transform: translateY(18px); }
  /* ⚠️ translateY를 rotate보다 앞(바깥쪽)에 둬야 함 — rotate(180deg) translateY(...) 순서로
     쓰면 이동이 회전 이전 좌표계에서 계산된 뒤 180도째 뒤집혀 방향이 반전된다(아래로 이동
     시키려다 위로 튀어오르는 결함, 2026-09-30 실사용 중 발견). */
  .theme-circle-tab:has(.theme-hl-card.is-active) .theme-tab-polygon { transform: translateY(18px) rotate(180deg); }
  .theme-circle-tab:has(.theme-hl-card--m.is-active) .theme-circle-info { transform: translateY(14px); }
  .theme-circle-tab:has(.theme-hl-card--m.is-active) .theme-tab-polygon { transform: translateY(14px) rotate(180deg); }
  /* 상품슬라이드는 "미칠 PICK"과 동일한 표준 prod-card를 재사용(.prod-slider/.prod-card) —
     그룹별로 독립적인 가로 스크롤 슬라이드 */
  .theme-prod-slider { padding-left: 0; }
  /* 샘플 더미 상품 — 실제 상품과 구분되도록 살짝 흐리게 표시(클릭 불가) */
  .prod-card--sample { opacity: 0.6; cursor: default; }

  .theme-empty-notice {
    font-size: 13px;
    color: #9b99bb;
    padding: 12px 0;
    text-align: center;
  }

  /* ── THEME GROUPS — Mobile ── */
  .m-theme-groups {
    display: flex;
    flex-direction: column;
    gap: 28px;
    width: 100%;
  }
  .m-theme-row {
    display: flex;
    flex-direction: column;
    gap: 12px;
    width: 100%;
  }
  .m-theme-header {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
  }
  /* ── hl-card 스타일을 모바일 크기로 축소 적용 ── */
  .theme-hl-card--m {
    width: 140px;
    height: 140px;
    border-radius: 28px;
  }
  /* 복합 선택자로 명시적 우선순위 확보 — 단일클래스끼리는 소스 순서로 승패가 갈려
     위 .theme-hl-card--m의 28px가 .theme-hl-card--circle(50%)보다 나중에 선언되면
     원형이 깨짐(실사용 중 발견: 모바일 테마 아바타가 완전한 원이 아닌 둥근 사각형으로 렌더링) */
  .theme-hl-card--m.theme-hl-card--circle { border-radius: 50%; }

  /* 원형탭 슬라이드(Mobile) — PC(.theme-circle-tabs)와 동일 구조, 원형 크기(140px)만
     모바일 규격으로 축소. 좌우 화살표 제거(2026-09-30) — 가로 스크롤(터치)만으로 이동 */
  /* 좌측으로 쏠려 보이던 문제 해소 — 탭 그룹(.m-theme-circle-tabs)을 래퍼 폭 안에서 중앙
     정렬(2026-08-26 실사용 중 발견) */
  .m-theme-circle-tabs-wrap { position: relative; width: 100%; display: flex; justify-content: center; }
  .m-theme-circle-tabs {
    display: flex;
    gap: 20px;
    align-items: center;
    overflow-x: auto;
    /* 선택 시 스프링 바운스 정점(1.32배) 기준(140px×0.32÷2=22.4px) — hover/active 확대 시
       상단 잘림 방지(2026-09-30, 2026-10-01 바운스 정점 기준으로 재조정) */
    /* 좌우 여유 패딩(2026-10-01) — 맨 앞·맨 뒤 항목 선택 시 화면 정중앙까지 이동 가능하도록
       확보(모바일 실사용 폭 ~365px 기준 필요치 ~113px + 여유). max-width로 패딩만큼 폭을
       늘려 "따라잡으려는" 방식은 패딩을 늘릴수록 필요 패딩도 함께 커지는 자기모순이라
       성립하지 않음(2026-10-01 실측 확인) — 그래서 .m-theme-circle-tabs--capped는 별도
       max-width 없이 이 자연폭 그대로를 사용한다. */
    /* 무한 슬라이드(2026-10-20) — 좌우 여백 불필요(앞뒤로 복제 탭이 이어져 항상 가운데 정렬 가능). 세로 23px만 유지 */
    padding: 23px 0;
    box-sizing: border-box;
    overscroll-behavior-x: contain;
  }
  .m-theme-circle-tabs::-webkit-scrollbar { display: none; }
  /* 테마 2개 이상이면 무한 루프 — 스냅은 가운데 정렬·위치 되돌리기와 충돌하므로 쓰지 않는다 */
  .m-theme-circle-tabs--capped {
    /* 좌우 끝을 투명하게 페이드 — PC(.theme-circle-tabs--capped)와 동일 원리, 모바일 규격만 축소 */
    mask-image: linear-gradient(to right, transparent 0, black 24px, black calc(100% - 24px), transparent 100%);
    -webkit-mask-image: linear-gradient(to right, transparent 0, black 24px, black calc(100% - 24px), transparent 100%);
  }
  .m-theme-img-ph { width: 100%; height: 100%; background: #ebe9f5; }
  /* 상품슬라이드는 "미칠 PICK"과 동일한 표준 m-prod-card를 재사용(.m-snap-slider/.m-prod-card) */
  /* /crazylog(m-carousel) 슬라이드 좌우 구조 반영(2026-09-29) — 전폭 스크롤 + 좌우 25px 패딩 + scroll-padding + snap start
     (섹션 좌우 패딩 20px를 음수 마진으로 상쇄해 뷰포트 끝까지 스크롤). 카드 1개면 스크롤 잠금(.m-slider-static) */
  .theme-m-prod-slider {
    margin: 0 -20px;
    padding: 0 25px 8px;
    scroll-padding: 0 25px;
  }
  .theme-m-prod-slider .m-prod-card { scroll-snap-align: start; }
  .m-slider-static { overflow-x: hidden; }
  .m-prod-card--sample { opacity: 0.6; cursor: default; }

  /* ── CATEGORY + SLIDER ── */
  .d-cat-section { position: relative; gap: 32px; }
  .pkg-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 16px 40px;
    background: var(--cs-lilac);
  }
  .pkg-bar-label { font-family: var(--font-en-display); font-size: 18px; color: var(--cs-dark); }
  .cat-tabs {
    display: flex;
    flex-wrap: wrap;
    gap: 40px;
    justify-content: center;
    padding: 0 20px;
  }
  .cat-tab {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    background: none;
    border: none;
    cursor: pointer;
    width: 88px;   /* PC 카테고리 버튼: 100→80px 축소 후 88px로 10% 확대(2026-09-29, /products와 동기화) */
    min-height: 44px;
  }
  .cat-tab-icon {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 88px; height: 88px;
    border-radius: 26px;
    transition: background 0.18s, filter 0.18s;
  }
  /* 호버·선택 인터랙션 — 테두리(box-shadow 링) 대신 filter(밝기·채도) 컬러 톤 변화로 표현.
     parent(.cat-tab-icon)에 filter를 걸면 내장 SVG 아이콘·커스텀 이미지 아이콘(자체 배경
     baked-in) 둘 다 렌더링된 픽셀 전체에 동일하게 적용되어 아이콘 종류 분기 없이 일관 동작 */
  .cat-tab:hover .cat-tab-icon {
    filter: brightness(1.12) saturate(1.15);
  }
  .cat-tab.active .cat-tab-icon {
    filter: brightness(1) saturate(1.3);
  }
  /* 업로드된 커스텀 아이콘 SVG는 전부 100x100 캔버스에 자체 배경(#E1DEF3, rx=30 —
     .cat-tab-icon의 비활성 배경·radius와 동일)을 이미 포함한 "완결형 타일"로 제작돼 있음
     — .cat-tab-icon(부모, 100x100)에 꽉 채워야 실제 글리프가 정상 크기로 보임.
     40x40으로 축소하면 아이콘 내부 여백까지 함께 줄어들어 실제 그림 부분만 40px의 절반
     이하로 쪼그라들어 매우 작게 보이던 버그(2026-08-26 실사용 중 발견) */
  .cat-tab-custom-icon { width: 88px; height: 88px; object-fit: contain; border-radius: 26px; }
  /* ON 이미지가 있는 카테고리: 상자 배경·filter 효과 대신 OFF/ON 이미지 교차 전환 */
  .cat-tab-icon.has-on { position: relative; background: transparent; filter: none !important; }
  .cat-tab-icon.has-on .cat-tab-custom-icon { position: absolute; inset: 0; transition: opacity 0.25s ease; }
  .cat-tab-icon.has-on .cat-tab-icon-on { opacity: 0; }
  .cat-tab:hover .cat-tab-icon.has-on .cat-tab-icon-on,
  .cat-tab.active .cat-tab-icon.has-on .cat-tab-icon-on { opacity: 1; }
  .cat-tab:hover .cat-tab-icon.has-on .cat-tab-icon-off,
  .cat-tab.active .cat-tab-icon.has-on .cat-tab-icon-off { opacity: 0; }
  .cat-tab-label {
    font-family: var(--font-kr);
    font-size: 15px;
    font-weight: 700;
    color: var(--cs-dark);
  }
  /* cat-tabs(카테고리 아이콘 탭)와의 간격 확보 — 부모 .d-cat-section의 공용 gap(32px) 외에
     이 지점에만 추가 여백을 더함(margin-top으로 국소 적용, 다른 형제 요소 간격엔 영향 없음) */
  .michil-heading { display: flex; justify-content: center; align-items: center; gap: 10px; margin-top: 24px; }
  .michil-logo { height: 68px; width: auto; flex-shrink: 0; }   /* 34px(제목 높이) 대비 100% 확대(2026-09-29) */
  .md-picks-section .michil-heading { margin-bottom: 16px; }   /* 제거한 'MD 추천' 라벨 줄(margin-bottom 16px)을 대체 */
  /* 모바일 홈 MD 추천 영역 — 제목 크기는 모바일 토큰(32px→24px)으로 적용 */
  .md-picks-section .michil-title { font: var(--text-m-ad-kr-24); }
  .michil-title {
    font-family: var(--font-kr-heading);
    font-size: 32px;
    font-weight: 900;
    color: #201857;
  }

  /* 슬라이더 */
  .prod-slider-wrap { position: relative; }
  .prod-slider {
    display: flex;
    gap: 24px;
    overflow-x: auto;
    padding-bottom: 16px;
    padding-inline: 8px;
    scrollbar-width: none;
  }
  .prod-slider::-webkit-scrollbar { display: none; }
  /* 마우스로 잡아끌어 슬라이드(취향직격 PC 슬라이더) — 잡는 모양 표시, 끄는 동안은 글자 선택·카드 호버 확대 방지 */
  .theme-prod-slider { cursor: grab; }
  .theme-prod-slider.is-dragging { cursor: grabbing; user-select: none; }
  .theme-prod-slider.is-dragging :global(.prod-card) { cursor: grabbing; }
  .theme-prod-slider.is-dragging :global(.prod-card-img) { transition: none; transform: none; }
  /* 표준 상품슬라이드 카드 — PC(.prod-card*)·모바일(.m-prod-card*) 스타일 공유(2026-11-18 Stephen 지시: 비율은 달라도 스타일은 공유).
     구조·색·정렬·모양은 이 블록 한 곳에서 정의하고, PC/모바일은 크기 값(--pc-*)만 다르다. 값을 바꿀 땐 아래 두 줄의 변수만 손댄다.
     Figma node 600:862 스펙(정사각 300×300, 반경 50px) 기준, 모바일은 축소값 */
  .prod-card   { --pc-size: 300px; --pc-radius: 50px; --pc-pad: 30px; --pc-gap: 10px; --pc-head-gap: 5px; --pc-cat: 12px; --pc-name: 18px; --pc-name-lh: 1.7; --pc-price-gap: 5px; --pc-label: 14px; --pc-num: 25px; --pc-desc: 12px; }
  .m-prod-card { --pc-size: 260px; --pc-radius: 30px; --pc-pad: 24px; --pc-gap: 8px;  --pc-head-gap: 4px; --pc-cat: 11px; --pc-name: 16px; --pc-name-lh: 1.5; --pc-price-gap: 4px; --pc-label: 12px; --pc-num: 21px; --pc-desc: 11px; }

  .prod-card, .m-prod-card {
    position: relative;
    flex-shrink: 0;
    overflow: hidden;
    cursor: pointer;
    width: var(--pc-size); height: var(--pc-size);
    border-radius: var(--pc-radius);
    /* 카드 자체에 배경색을 두면 둥근 모서리 가장자리에서 배경(#100b32)이 이미지 밖으로 가늘게 비쳐 보인다
       (배경과 안쪽 이미지가 각각 따로 둥글게 깎여 경계가 겹치지 않음). 배경색은 이미지와 같이 잘리는 안쪽 층으로 옮긴다. */
    background: transparent;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
  }
  /* 남색 바탕은 카드 가장자리에서 1px 안쪽까지만 깐다 — 가장자리 픽셀에는 남색이 아예 없으므로 둥근 모서리에 비칠 수 없다
     (이미지가 카드 전체를 덮는 일반 경우엔 안 보이고, 이미지 아래 빈 공간·글자 영역은 안쪽 1px 차이라 눈에 띄지 않는다) */
  .prod-card::before, .m-prod-card::before {
    content: '';
    position: absolute;
    inset: 1px;
    border-radius: inherit;
    background: #100b32;
  }
  .m-prod-card { scroll-snap-align: center; transition: transform 0.15s; }
  .m-prod-card:active { transform: scale(0.97); }
  .prod-card-img, .m-prod-img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  /* PC 카드는 hover 시 내부 이미지만 부드럽게 확대(잘림 없는 줌) — 카드 자체는 고정 */
  .prod-card-img { transition: transform 0.4s ease; }
  .prod-card:hover .prod-card-img { transform: scale(1.25); }
  /* 이미지는 일반 썸네일 기준과 동일 — 카드를 꽉 채우고(object-fit: cover) 이미지 중심 기준으로 잘림. 가로형 이미지 별도 배치(data-wide)는 2026-11-24 폐지(Stephen 지시) */
  .prod-card-info, .m-prod-info {
    position: relative;
    width: 100%;
    box-sizing: border-box;
    /* 요금·상품명 묶음을 아래로 20% 내림(아래 여백 -20%) + 나머지 여백 -10% — 2026-11-24 Stephen 지시 */
    padding: calc(var(--pc-pad) * 0.9) calc(var(--pc-pad) * 0.9) calc(var(--pc-pad) * 0.8);
    display: flex;
    flex-direction: column;
    gap: calc(var(--pc-gap) * 0.8);   /* 요금 ↔ 상품명 간격 -20%(PC 10→8px, 모바일 8→6.4px — 해상도별 변수 비율 유지) */
    background: linear-gradient(to bottom, rgba(16,11,50,0) 0%, rgba(16,11,50,0.6) 40.385%, #100b32 100%);
  }
  /* 좌우 끝 패딩 = 요금 바 좌우 패딩과 같은 값 — 요금 글자와 상품명 시작·끝선을 맞춘다 */
  .prod-card-headline, .m-prod-headline { display: flex; flex-direction: column; gap: var(--pc-head-gap); padding: 0 calc(var(--pc-gap) * 1.2); text-align: left; }
  .prod-card-cat, .m-prod-cat   { font-family: var(--font-kr); font-size: var(--pc-cat); font-weight: 700; color: #fff; }
  .prod-card-name, .m-prod-name { font-family: var(--font-kr); font-size: var(--pc-name); font-weight: 700; color: #fff; line-height: calc(1 + (var(--pc-name-lh) - 1) * 0.7); }  /* 행간 여백(줄 높이 − 1) −30%: PC 1.7→1.49, 모바일 1.5→1.35 */
  .prod-card-price, .m-prod-price {
    display: flex; align-items: center; gap: var(--pc-price-gap);
    color: #ff3535; letter-spacing: -0.5px;
    /* 요금 라운드 바 — 카드 바탕색과 연동(다크 카드=불투명 다크, 흰색 카드=불투명 흰색), 상하 패딩은 최소 */
    align-self: center;   /* 가로폭(글자 폭에 맞춤)은 유지한 채 카드 가운데 배치 */
    padding: 2.9px calc(var(--pc-gap) * 1.2);   /* 상하 2px → +20% → 한 번 더 +20%(2.4→2.88, 반올림 2.9) · 좌우 +20%(PC 10→12px, 모바일 8→9.6px) */
    border-radius: var(--radius-full, 99px);
    background: #100b32;
  }
  .prod-card-price .price-label, .m-prod-price .price-label { font-family: var(--font-kr); font-size: var(--pc-label); font-weight: 700; }
  /* 금액 숫자: 숫자 전용 폰트 D-DIN(한글 대체 포함) — PC 2026-11-13·모바일 2026-11-12 Stephen 지시. D-DIN 최대 웨이트 700 → 900 보정(외곽선 0.5px) */
  .prod-card-price .price-num, .m-prod-price .price-num { font-family: 'D-DIN Exp', var(--font-kr); font-size: var(--pc-num); font-weight: 900; -webkit-text-stroke: 0.5px currentColor; }
  .prod-card-price .price-sep, .m-prod-price .price-sep { font-family: var(--font-kr); font-size: var(--pc-label); font-weight: 700; }
  .prod-card-desc, .m-prod-desc { font-family: var(--font-kr); font-size: var(--pc-desc); font-weight: 700; color: #fff; }
  /* 카드 바탕색 '흰색' 선택(취향직격 상품별 설정) — 바탕·하단 그라데이션을 흰색으로, 상품명은 다크로 반전. 요금 색(#ff3535)은 그대로 */
  .prod-card.tone-white::before, .m-prod-card.tone-white::before { background: #fff; }
  .prod-card.tone-white .prod-card-price, .m-prod-card.tone-white .m-prod-price { background: #fff; }
  .prod-card.tone-white .prod-card-info, .m-prod-card.tone-white .m-prod-info {
    background: linear-gradient(to bottom, rgba(255,255,255,0) 0%, rgba(255,255,255,0.6) 40.385%, #fff 100%);
  }
  .prod-card.tone-white .prod-card-name, .m-prod-card.tone-white .m-prod-name { color: #100b32; }
  /* 카드 바탕색 '옅은 퍼플' 선택 — --cs-purple-op10(#E1DEF3) 바탕·그라데이션, 상품명 다크, 요금 바도 같은 불투명 색 */
  .prod-card.tone-lilac::before, .m-prod-card.tone-lilac::before { background: var(--cs-purple-op10); }
  .prod-card.tone-lilac .prod-card-price, .m-prod-card.tone-lilac .m-prod-price { background: var(--cs-purple-op10); }
  .prod-card.tone-lilac .prod-card-info, .m-prod-card.tone-lilac .m-prod-info {
    background: linear-gradient(to bottom, rgba(225,222,243,0) 0%, rgba(225,222,243,0.6) 40.385%, #e1def3 100%);
  }
  .prod-card.tone-lilac .prod-card-name, .m-prod-card.tone-lilac .m-prod-name { color: #100b32; }

  /* 카테고리 상품 슬라이더(PC) — /products 헤더 카드 슬라이더(.d-slider-relative/.d-slider-cards/.d-feat-card) 컨테이너 값 반영(2026-09-29)
     높이 500px(세로폭 Stephen 지정, /products는 580px) · 카드 3장 균등(gap 20px, 최소 300px) · 반경 50/20/50/20 · 카드 안쪽은 기존 prod-card 스타일 유지.
     .prod-slider-wrap 범위로 한정 — 취향직격 테마 슬라이더(.theme-prod-slider)의 300×300 카드는 그대로 */
  .prod-slider-wrap .prod-slider { gap: 30px; padding: 0; height: 500px; }   /* 카드 간 여백 20px → 30px(+50%, 2026-11-05 Stephen 지시) — 아래 카드 폭 계산(gap×2)과 짝 */
  .prod-slider-wrap .prod-card {
    flex: 0 0 calc((100% - 60px) / 3);   /* 3장 균등 — 60px = gap 30px × 2 */
    min-width: 300px;
    width: auto;
    height: 500px;
    border-radius: 50px 20px 50px 20px;
  }

  /* ── BLOG GRID ── */
  .d-blog-section { align-items: center; gap: 32px; position: relative; }
  .blog-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    grid-template-rows: 1fr 1fr;
    gap: 20px;
    height: 540px;
    width: 100%;
  }
  /* /crazylog 헤더 카드(.d-shotlog/1/2)와 동일 구조: 분류 헤더 바 + 바로 아래 제목·부제 그라디언트 */
  .cl-card {
    position: relative;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    border-radius: 50px;
    text-decoration: none;
    color: inherit;
    cursor: pointer;
  }
  .cl-card--0 { grid-row: 1 / 3; }
  .cl-card-bg { position: absolute; inset: 0; pointer-events: none; }
  .cl-card-bg-img {
    position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover;
    transition: transform 0.4s ease;
  }
  .cl-card:hover .cl-card-bg-img { transform: scale(1.05); }
  .cl-card-header {
    position: relative; z-index: 1; flex-shrink: 0;
    display: flex; align-items: center; justify-content: space-between;
    padding: 20px 50px;
  }
  .cl-card-label { font-family: 'Tilt Warp', sans-serif; font-size: 20px; color: white; letter-spacing: -0.5px; }
  .cl-card-writing {
    position: relative; z-index: 1; flex: 1; min-height: 0;
    display: flex; flex-direction: column; gap: 5px;
    padding: 20px 40px;
    background: linear-gradient(to top, rgba(16,11,50,0) 0%, rgba(16,11,50,0.6) 40%, #100b32 100%);
  }
  .cl-card-title { margin: 0; font-family: var(--font-kr); font-size: 25px; font-weight: 900; color: white; line-height: 2; }
  .cl-card--1 .cl-card-title, .cl-card--2 .cl-card-title { font-size: 20px; line-height: 1.6; }
  .cl-card-sub { margin: 0; font-family: var(--font-kr); font-size: 16px; font-weight: 700; color: white; line-height: 1.6; letter-spacing: -0.5px; }
  .cl-card--1 .cl-card-sub, .cl-card--2 .cl-card-sub { display: -webkit-box; -webkit-line-clamp: 1; line-clamp: 1; -webkit-box-orient: vertical; overflow: hidden; }

  /* ── FAQ ── */
  .d-faq-section {
    position: relative;
    flex-direction: row;
    gap: 64px;
    align-items: flex-start;
  }
  .faq-brand-box {
    flex-shrink: 0;
    width: 480px;
    min-height: 400px;
    border-radius: 50px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 20px;
    padding: 40px;
  }
  .faq-logo {
    display: flex;
    flex-direction: column;
    line-height: 1;
    align-items: center;
  }
  .logo-crazy-lg {
    font-family: var(--font-kr-heading);
    font-size: 30px;
    color: #cf0000;
    font-weight: 900;
    letter-spacing: 0.06em;
  }
  .logo-shot-lg {
    font-family: var(--font-en-display);
    font-size: 26px;
    color: #100b32;
    letter-spacing: 0.08em;
  }
  .faq-brand-text {
    font-family: var(--font-kr-heading);
    font-size: 28px;
    font-weight: 900;
    text-align: center;
    line-height: 1.4;
  }
  .faq-col { flex: 1; display: flex; flex-direction: column; gap: 32px; }
  .faq-intro { font-family: var(--font-kr); font-size: 22px; font-weight: 900; color: #444; }
  .faq-list { display: flex; flex-direction: column; gap: 16px; width: 100%; }
  .faq-item { border-radius: 20px; overflow: hidden; }
  .faq-q {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 20px 32px;
    background: #3b2f8a;
    border: none;
    cursor: pointer;
    text-align: left;
    min-height: 44px;
  }
  .faq-q-text { font-family: var(--font-kr); font-size: 15px; font-weight: 700; color: white; line-height: 1.6; flex: 1; }
  .faq-a {
    background: #2d2470;
    padding: 20px 32px;
  }
  .faq-a p { font-family: var(--font-kr); font-size: 14px; color: #c1bbec; line-height: 1.8; margin: 0; }

  /* ── MOBILE HERO ── */
  .m-hero {
    position: relative;
    width: 100%;
    overflow: hidden;
    height: 648px;   /* 720px × 0.9 — 모바일 브라우저 주소창에 히어로 하단이 가려지는 증상 대응(2026-11-26, Stephen 지시) */
    background: #fdefc3;
  }
  /* 좌우 터치 슬라이드: 세로 스크롤은 브라우저가, 가로 드래그는 JS가 처리 */
  .m-hero.swipeable { touch-action: pan-y; }
  .m-hero-track {
    display: flex;
    width: 100%;
    height: 648px;
    /* 자석처럼 끌려가 착 붙는 느낌 — 끝에서 아주 살짝만 넘쳤다 돌아옴 */
    transition: transform 0.4s cubic-bezier(0.2, 0.9, 0.3, 1.08);
    will-change: transform;
  }
  .m-hero-track.dragging { transition: none; }
  /* 슬라이드 위치 표시 — 히어로 하단 중앙, 터치하면 그 장으로 이동. 하단 탭바(70px)·히어로 끝에 붙지 않도록 여백 확보.
     점은 크게(18px, 보고 있는 장은 54px 바 — 2026-11-18 1.5배 확대), 터치 영역은 점마다 66×66px */
  .m-hero-dots { --hd-k: 1; }               /* 크기 배율 — PC(.m-hero-dots--pc)는 모바일의 0.6 */
  .m-hero-dots--pc { --hd-k: 0.6; }
  .m-hero-dots {
    position: absolute;
    left: 0; right: 0;
    bottom: calc(2px * var(--hd-k));                               /* 점 중심이 하단에서 50px → 35px(현재보다 30% 아래, 2026-11-18). 터치 영역 66px 기준 */
    display: flex;
    justify-content: center;
    align-items: center;
    z-index: 2;
  }
  .m-hero-dot-btn {
    height: calc(66px * var(--hd-k));
    padding: 0 calc(13.6px * var(--hd-k));                         /* 원형 점 사이 간격 34px → 27.2px(−20%, 2026-11-18) */
    border: none;
    background: transparent;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    -webkit-tap-highlight-color: transparent;
  }
  .m-hero-dot-btn.active { padding: 0 calc(3.2px * var(--hd-k)); }  /* 바와 이웃 점 사이 간격 21px → 16.8px(−20%, 2026-11-18) */
  .m-hero-dot {
    display: block;
    width: calc(18px * var(--hd-k)); height: calc(18px * var(--hd-k));
    border-radius: var(--radius-full);
    background: rgba(255, 255, 255, 0.2);   /* 기본: 화이트 20% 원형 */
    transition: width 0.3s ease, background-color 0.3s ease, transform 0.12s ease-out;
  }
  .m-hero-dot.active {
    width: calc(54px * var(--hd-k));          /* 펼쳐진 장: 짧은 라운드 바 */
    background: var(--cs-white);
  }
  .m-hero-dot-btn:active .m-hero-dot { transform: scale(0.8); }   /* 터치 순간 눌림 */
  /* 슬라이드 내비(모바일·PC 공통, 크기 배율 --hd-k) — 전부 원형: 안 보고 있는 장은 기존 크기(18px×k)에 화이트 30% 투명도, 보고 있는 장은 2배(36px×k) 불투명 화이트 원형 (2026-11-26, Stephen 지시) */
  .m-hero-dots .m-hero-dot { background: rgba(255, 255, 255, 0.3); }
  .m-hero-dots .m-hero-dot.active { width: calc(36px * var(--hd-k)); height: calc(36px * var(--hd-k)); background: rgba(255, 255, 255, 0.7); }   /* 보고 있는 장: 화이트에 투명값 30% 추가(불투명도 70%) */
  .m-hero-dots .m-hero-dot-btn.active { padding: 0 calc(13.6px * var(--hd-k)); }
  @media (prefers-reduced-motion: reduce) {
    .m-hero-dot { transition: none; }
  }
  .m-hero-slide {
    position: relative;
    flex: 0 0 100%;
    height: 648px;
  }
  @media (prefers-reduced-motion: reduce) {
    .m-hero-track { transition: none; }
  }
  .m-hero-bg {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    /* 히어로(.m-hero 648px, 2026-11-26 720→648) 전체를 채운다 — 예전 top:20px/height:680px은 위아래 20px 배경색 띠를 노출시켰음.
       배너 등록 권장 규격: 1170×2160px(390×720의 3배, HomeBannerModal 안내문과 동일) */
    height: 648px;
    object-fit: cover;
    object-position: top;
    pointer-events: none;
  }

  /* ── SNAP SLIDER ── */
  .m-snap-slider {
    display: flex;
    gap: 16px;
    overflow-x: auto;
    padding-bottom: 8px;
    scroll-snap-type: x mandatory;
    scrollbar-width: none;
  }
  .m-snap-slider::-webkit-scrollbar { display: none; }

  /* PACKAGES */
  .m-pkg-card {
    position: relative;
    flex-shrink: 0;
    overflow: hidden;
    cursor: pointer;
    width: 300px; height: 560px;
    background: #1d183e;
    border-radius: 50px;
    scroll-snap-align: center;
    transition: transform 0.15s;
  }
  .m-pkg-card:active { transform: scale(0.97); }
  .m-pkg-img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  .m-pkg-overlay {
    position: absolute; inset: 0;
    background: linear-gradient(to top, rgba(16,11,50,0.95) 0%, rgba(16,11,50,0.6) 40%, transparent 100%);
  }
  .m-pkg-info { position: absolute; bottom: 0; left: 0; right: 0; padding: 28px; display: flex; flex-direction: column; gap: 12px; }
  .m-pkg-badges { display: flex; gap: 8px; }
  .m-pkg-cat-badge {
    border-radius: 15px;
    padding: 2px 16px;
    align-self: flex-start;
    font-family: var(--font-kr);
    font-size: 13px;
    color: white;
    font-weight: 500;
  }
  .m-pkg-name  { font-family: var(--font-kr); font-size: 22px; font-weight: 900; color: white; line-height: 1.4; }
  .m-pkg-price { font-family: var(--font-kr); font-size: 19px; font-weight: 700; margin-top: 4px; }

  /* DOT INDICATORS */
  .dot-indicators { display: flex; justify-content: center; gap: 8px; }
  .dot {
    height: 10px;
    width: 10px;
    background: #c1bbec;
    border-radius: 9999px;
    opacity: 0.4;
    transition: width 0.2s, opacity 0.2s;
  }
  .dot.active { width: 28px; opacity: 0.8; }

  /* 표준 상품슬라이드 카드(모바일 .m-prod-*)는 위쪽 PC 블록과 공유 정의 — "표준 상품슬라이드 카드 — PC·모바일 스타일 공유" 참고 */

  /* ── MD 추천 (모바일 초기화면, /products의 md-picks-* 디자인 그대로 이식) ──
     기존 .m-prod-name/.m-prod-info(흰 글자, 이미지 오버레이용)와 완전히 다른 레이아웃
     (어두운 글자, 이미지 박스 아래 별도 텍스트 영역)이라 이름 충돌 방지를 위해 전용
     클래스로 분리 */
  .md-picks-section { padding-top: 64px; padding-bottom: 80px; }   /* 하단 40px → 80px(+100%) — 아래 크레이지로그 섹션과의 간격(2026-09-29) */
  .md-picks-empty {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 80px;
  }
  /* 가로 터치 스크롤(2026-11-05 Stephen 지시 — 2026-09-29 '좌우 스크롤 해제'를 되돌림): 한 번에 카드 2장이 보이고 손가락으로 밀어 넘긴다.
     스냅(x mandatory)으로 카드 경계에 자석처럼 멈추고, 관성 스크롤은 브라우저 기본(-webkit-overflow-scrolling). 카드 폭은 pick-home 변형이
     트랙 폭 기준 (100% − gap 15px) / 2 로 잡는다 — 아래 gap 15px 과 짝 */
  .md-picks-track {
    display: flex;
    gap: 15px;
    overflow-x: auto;
    scroll-snap-type: x mandatory;
    overscroll-behavior-x: contain;
    /* overflow-x 만 auto 면 overflow-y 도 auto 가 되어, 가격 줄이 마지막 줄인 카드(상품카피 없음)에서 글자 하단 4px 넘침으로 트랙이 세로 스크롤돼
       썸네일 윗부분이 잘려 보인다(/products MD 추천에서 2026-11-05 실측·수정한 것과 같은 원인) — 세로 스크롤 차단 + 하단 여유 */
    overflow-y: hidden;
    padding-bottom: 6px;
    -webkit-overflow-scrolling: touch;
    scrollbar-width: none;
  }
  .md-picks-track::-webkit-scrollbar { display: none; }
  /* CMS 관리 버튼 — 기존 .hero-cms-btn/.cat-cms-btn과 동일 위치·스타일 규칙 통일 */
  .md-picks-cms-btn {
    position: absolute;
    top: 10px;
    right: 10px;
    z-index: 20;
    color: var(--cs-white);
    cursor: pointer;
    white-space: nowrap;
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
  .md-picks-cms-btn--empty { position: static; }

  /* ── MOBILE BLOG ── */
  /* 모바일 크레이지로그 섹션 제목 28px → 한 사이즈 작은 토큰 --text-m-ad-kr-24(24px, 2026-09-29) */
  .m-blog-section .section-title { font: var(--text-m-ad-kr-24); }
  /* 부제 15px → 한 사이즈 큰 토큰 --text-m-body-16B(16px, 2026-09-29) */
  .m-blog-section .section-sub { font: var(--text-m-body-16B); }
  .m-blog-section {
    background: #ffb3b3;
    border-radius: 0 50px 0 0;
    padding: 48px 24px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 24px;
  }
  /* /crazylog(m-carousel/m-card) 슬라이드 구조 그대로 반영 */
  .m-blog-carousel {
    display: flex;
    gap: 50px;   /* /crazylog .m-carousel과 동일 */
    /* 섹션 좌우 패딩(24px)을 상쇄해 뷰포트 전폭 스크롤 + 좌우 25px 패딩 + scroll-padding (/crazylog 구조 그대로) */
    width: calc(100% + 48px);
    margin: 0 -24px;
    overflow-x: auto;
    padding: 0 25px 20px;
    scroll-padding: 0 25px;
    scroll-snap-type: x mandatory;
    -webkit-overflow-scrolling: touch;
    scrollbar-width: none;
  }
  .m-blog-carousel::-webkit-scrollbar { display: none; }
  .m-blog-card {
    position: relative;
    flex-shrink: 0;
    width: min(340px, calc(100vw - 50px));   /* /crazylog .m-card 폭 340px — 좁은 화면은 좌우 25px 패딩에 맞춰 축소 */
    height: 380px;
    min-width: min(340px, calc(100vw - 50px));
    border-radius: 30px;
    box-shadow: 4px 4px 0 rgba(39,27,122,0.5);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    text-decoration: none;
    scroll-snap-align: start;
    transition: transform 0.15s;
  }
  .m-blog-card:active { transform: scale(0.97); }
  .m-blog-card-bg { position: absolute; inset: 0; overflow: hidden; border-radius: 30px; pointer-events: none; }
  .m-blog-card-bg-img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  .m-blog-card-header {
    position: relative;
    z-index: 1;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 20px 24px;
  }
  .m-blog-card-category { font-family: var(--font-en-display); font-size: 20px; color: white; }
  .m-blog-card-more {
    background: none;
    border: none;
    cursor: pointer;
    padding: 4px;
    display: flex;
    align-items: center;
    justify-content: center;
    min-width: 44px;
    min-height: 44px;
  }
  .m-blog-card-script {
    position: relative;
    z-index: 1;
    flex: 1 0 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    width: 100%;
  }
  .m-blog-card-writing {
    flex-shrink: 0;
    width: 100%;
    background: linear-gradient(to top, rgba(16,11,50,0) 0%, rgba(16,11,50,0.6) 40%, #100b32 100%);
    padding: 20px 24px;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .m-blog-card-title { font-family: var(--font-kr); font-size: 21px; font-weight: 900; color: white; line-height: 1.4; margin: 0; }
  .m-blog-card-sub   { font-family: var(--font-kr); font-size: 16px; font-weight: 700; color: white; margin: 0; line-height: 1.5; }
  .m-blog-card-dots  { flex-shrink: 0; display: flex; align-items: center; gap: 8px; padding: 16px 0; }
  .m-dot { width: 10px; height: 10px; border-radius: 50%; background: rgba(255,255,255,0.3); transition: all 0.2s; }
  .m-dot-active { width: 30px; border-radius: 15px; background: rgba(255,255,255,0.6); }

  /* ── MOBILE ARTICLES (실데이터: data.recentLogPosts, /crazylog/list m-post-card와 동일 UI 언어) ── */
  .m-articles-section { gap: 24px; }
  /* 콘텐츠 카드 사이 여백 24px → 36px(+50%, 2026-09-29) — 제목↔첫 카드 간격(24px)은 유지하려 카드 사이에만 추가 */
  .m-article-card + .m-article-card { margin-top: 12px; }
  .m-articles-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 20px 0;
    text-decoration: none;
  }
  .m-articles-heading { font: var(--text-m-title-18B); color: var(--cs-dark); }   /* 20px → 한 사이즈 작은 토큰 18px(2026-09-29) */
  .m-articles-more-btn {
    width: 22px; height: 22px;
    border-radius: 7px;
    background: #e1def3;
    display: flex; align-items: center; justify-content: center;
  }
  /* /crazylog "K-Trend Log" 섹션(m-article-card) 카드 UI 그대로 반영 —
     bg 이미지 + 그라디언트 오버레이 + 하단 정렬 텍스트(날짜·제목·본문 미리보기) */
  .m-article-card {
    position: relative;
    display: block;
    width: 100%;
    height: 264px;
    border-radius: 30px;
    overflow: hidden;
    text-decoration: none;
    transition: transform 0.15s;
  }
  .m-article-card:active { transform: scale(0.98); }
  .m-article-card-bg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    pointer-events: none;
  }
  .m-article-card-bg-empty { background: var(--cs-dark); }
  .m-article-card-overlay {
    position: absolute;
    inset: 0;
    background: linear-gradient(
      to top,
      rgba(16, 11, 50, 0.82) 0%,
      rgba(16, 11, 50, 0.30) 60%,
      rgba(16, 11, 50, 0.05) 100%
    );
  }
  .m-article-card-content {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    padding: 18px 22px 28px;
    gap: 4px;
  }
  .m-article-card-date { font: var(--text-m-script-12); color: rgba(255, 255, 255, 0.65); letter-spacing: 0.2px; }
  .m-article-card-title {
    font: var(--text-m-ad-kr-20);
    color: #ffffff;
    margin: 0;
    line-height: 1.4;
    letter-spacing: -0.3px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .m-article-card-desc {
    font: var(--text-m-script-14B);
    color: rgba(255, 255, 255, 0.70);
    margin: 0;
    line-height: 1.5;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .m-articles-empty { font-family: var(--font-kr); font-size: 14px; color: var(--cs-text-light); text-align: center; padding: 24px 0; margin: 0; }

  /* ── MOBILE FAQ ── */
  .m-faq-section { gap: 0; }   /* 히어로 ↔ FAQ 목록 간격 24px → 0(2026-09-29) */
  /* 모바일 FAQ 헤더 — /help 히어로(hero-section·hero 계열·cat-card) 모바일 값 그대로(클래스만 mh- 접두사) */
  .mh-hero {
    position: relative; width: 100%; overflow: hidden; border-radius: 30px 30px 0 0; min-height: 420px;   /* 하단 좌우 라운드 제거(2026-09-29) · 세로폭 600→420px(−30%, 2026-11-18 Stephen 지시 — PC는 .mh-hero--pc 가 자체 높이 사용) */
    /* 하단 36%를 투명 그라데이션으로 페이드아웃 — 64%부터 시작, 82% 지점 투명도 55%로 더 빠르게(2026-09-29) — 히어로 전체(이미지·텍스트)에 마스크가 걸리므로
       텍스트는 아래 .mh-hero-content 하단 여백으로 30% 위에 배치해 페이드 구간을 피한다 */
    -webkit-mask-image: linear-gradient(to bottom, #000 0%, #000 64%, rgba(0,0,0,0.45) 82%, transparent 100%);
    mask-image: linear-gradient(to bottom, #000 0%, #000 64%, rgba(0,0,0,0.45) 82%, transparent 100%);
  }
  /* PC 홈 FAQ 히어로 — 기존 좌측 브랜드 박스(폭 480px) 자리, 폭 유지 + 높이 400→480px */
  .mh-hero--pc { flex-shrink: 0; width: 480px; min-height: 528px; }   /* 480 → 528px(+10%, 2026-09-29) */
  .mh-hero--pc .mh-hero-content { min-height: 528px; padding-top: 40px; padding-bottom: 77px; }   /* 하단 여백 130px → 77px: 히어로 높이(528px)의 10%(≈53px)만큼 다시 내림(2026-09-29) */
  /* PC: 하단 투명 페이드(마스크) 대신 purple-100(--cs-dark #100B32)으로 끝나는 그라데이션 */
  .mh-hero--pc { -webkit-mask-image: none; mask-image: none; border-radius: var(--radius-2xl); }   /* 4모서리 모두 카드 대 PC 50px(front-uiux.md §4, --radius-2xl) */
  .mh-hero--pc .mh-hero-gradient {
    background: linear-gradient(to bottom, transparent 0%, rgba(16, 11, 50, 0.4) 50%, var(--cs-dark) 100%);
  }
  /* PC 크기 확대(2026-09-29): 로고 72→108px(+50%), 메인 24→35px(두 사이즈 위: 24→30→35, --text-pc-ad-kr-35), 서브 13→16px(두 사이즈 위: 13→14→16, --text-pc-title-16) */
  .mh-hero--pc .mh-hero-logo { height: 108px; }
  .mh-hero--pc .mh-hero-title { font: var(--text-pc-ad-kr-35); line-height: 1.3; }   /* 행 간격 160% → 130% (2026-09-29) */
  .mh-hero--pc .mh-hero-sub { font: var(--text-pc-title-16); line-height: 1.5; }   /* 행 간격 200% → 150% (2026-09-29) */
  .mh-hero-bg { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  .mh-hero-gradient {
    position: absolute; inset: 0;
    background: linear-gradient(to bottom, transparent 0%, rgba(16,11,50,0.4) 50%, rgba(16,11,50,0.85) 100%);
  }
  /* front 관리모달 버튼 표준(front-uiux.md §9-1-B) */
  .mh-hero-edit-btn {
    position: absolute; top: 20px; right: 20px; z-index: 10;
    display: flex; align-items: center; gap: 6px;
    color: var(--cs-white);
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
    justify-content: flex-start;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .mh-hero-edit-btn:hover { background: rgba(16, 11, 50, 0.6); }
  .mh-hero-content {
    position: relative; z-index: 1;
    display: flex; flex-direction: column; justify-content: flex-end;
    gap: 24px;
    padding: 40px 20px 59px;   /* 2026-11-18 세로폭 −30%: 하단 84→59px(−30%), 상단 96→40px(줄어든 높이에 문구 4덩어리가 들어가도록). 이전 값: 하단 24px + 히어로 높이(600px)의 10%(60px) — 30% 올렸던 문구를 20%(120px) 아래로 재배치(2026-09-29) */
    min-height: 420px;
  }
  .mh-hero-heading { display: flex; flex-direction: column; gap: 12px; color: white; }
  .mh-hero-logo { height: 72px; width: auto; align-self: flex-start; }   /* 제목 위 로고 — 48px에서 50% 확대, 히어로 전용 BI(logo-bi-hero.svg, 2026-09-29) */
  .mh-hero-title {
    white-space: pre-line;
    font: var(--text-m-ad-kr-24);   /* 28px → 한 사이즈 작은 토큰 24px/700(kr-heading), 2026-09-29 */
    margin: 0;
    text-shadow: 0 1px 6px rgba(16, 11, 50, 0.3);   /* 옅은 글자 그림자(2026-09-29) — 배경 사진 위 가독성 */
  }
  .mh-hero-sub {
    white-space: pre-line;
    font-family: 'Noto Sans KR', sans-serif;
    font-weight: 900; font-size: 13px; line-height: 1.6;
    color: rgba(255,255,255,0.9); margin: 0;
  }

  /* ── CMS 편집 링크 버튼 (isCms=true 시 섹션 상단 노출) ── */
  .cms-section-link {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--cs-white);
    text-decoration: none;
    margin: 0 auto;
    transition: background 0.18s;
    width: 200px;
    height: 50px;
    padding: 0 20px;
    border: none;
    border-radius: var(--radius-lg);
    background: rgba(16, 11, 50, 0.4);
    font: var(--text-pc-body-14);
    text-align: left;
    justify-content: flex-start;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* PC 섹션 설정 링크 — 표준 위치(front-uiux.md §9-1-B): 섹션(.d-section 패딩 80px 40px) 콘텐츠 우측 끝, 하단이 콘텐츠 시작선에 닿게 */
  .cms-section-link--edge { position: absolute; top: 30px; right: 40px; margin: 0; z-index: 20; }
  .cms-section-link:hover { background: rgba(16, 11, 50, 0.6); color: var(--cs-white); }
  /* 어두운 배경 섹션(모바일 크레이지로그) 위에서 쓸 때 */
  .cms-section-link--light {
    background: rgba(255, 255, 255, 0.18);
    color: #fff;
    border-color: rgba(255, 255, 255, 0.6);
  }
  .cms-section-link--light:hover {
    background: rgba(255, 255, 255, 0.35);
    color: #fff;
  }
</style>
