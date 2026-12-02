<script lang="ts">
  import { untrack, tick } from 'svelte'
  import { goto } from '$app/navigation'
  import { page } from '$app/stores'
  import MobileMoreMenu from '$lib/components/common/MobileMoreMenu.svelte'
  import { tabBarState } from '$lib/stores/tabBar.svelte'

  interface Props {
    activeTab?: string  // 명시적으로 넘길 때. 없으면 URL로 자동 감지.
  }

  let { activeTab }: Props = $props()

  // URL 기반 자동 감지
  const tabFromUrl: Record<string, string> = {
    '/':         'Home',
    '/products': 'All',
    '/cart': 'Cart',
    '/account':  'My',
  }
  let currentTab = $derived(
    activeTab ?? tabFromUrl[$page.url.pathname] ?? ''
  )

  let poppingTab = $state<string | null>(null)
  let moreMenuOpen = $state(false)

  // 스크롤 인터랙션: 스크롤 중 → 가림, 멈춤 → 보임 (상태는 공용 store — 탭바 위에 뜨는 요소와 판정 공유)
  let lastY = 0
  // iOS Safari 스크롤 끝 고무줄 되튕김(수 px 역방향)·툴바 접힘/펼침이 '스크롤 업'으로 오판돼 탭바가 깜빡이는 것을 막는 장치 3종
  const SCROLL_DELTA = 10      // ① 최소 이동량
  const EDGE_PX = 2            // ② 바닥 경계(고무줄 구간)는 판정에서 제외
  const LOCK_MS = 350          // ③ 노출 전환 직후에는 레이아웃·툴바 변화로 생기는 보정 스크롤을 무시
  // 모션은 SubGnb와 같은 값으로 맞춘다(둘이 같은 스크롤에서 함께 움직이므로 박자가 어긋나 보이지 않게): 숨김 0.5s 천천히 / 노출 0.12s 지연 후 0.4s
  const HIDE_MS = 500          // 숨김 모션이 끝날 때까지 반대 입력 무시·레이아웃 제거 대기(CSS .hidden의 0.5s와 짝)
  let locked = false
  let lockTimer: ReturnType<typeof setTimeout> | undefined

  // 2026-11-03: 스크롤 방향과 무관하게 스크롤 중에는 가리고, 스크롤이 멈추면 다시 노출한다(Stephen 지시 — 숨김·노출 모션 값은 기존 그대로)
  const SETTLE_MS = 250        // 이 시간 동안 스크롤 입력이 없으면 '멈춤'으로 보고 노출
  let settleTimer: ReturnType<typeof setTimeout> | undefined

  function scheduleShow(): void {
    clearTimeout(settleTimer)
    settleTimer = setTimeout(() => {
      if (!tabBarState.hidden) return
      tabBarState.hidden = false
      locked = true
      clearTimeout(lockTimer)
      lockTimer = setTimeout(() => { locked = false; lastY = window.scrollY }, LOCK_MS)
    }, SETTLE_MS)
  }

  function onScroll() {
    // 숨김 중에는 잠금 여부와 무관하게 입력이 계속되는 한 노출을 미룬다(계속 스크롤하는데 중간에 나타나지 않게)
    if (tabBarState.hidden) scheduleShow()
    if (locked) return
    const y = window.scrollY
    if (y <= 50) { tabBarState.hidden = false; lastY = y; return }   // 최상단 — 항상 보임
    const max = document.documentElement.scrollHeight - window.innerHeight
    if (y >= max - EDGE_PX) { lastY = Math.max(0, Math.min(y, max)); return }  // 바닥 경계(고무줄 구간) — 판정 제외
    const dy = y - lastY
    if (Math.abs(dy) < SCROLL_DELTA) return                          // 미세 이동 무시(lastY 유지 → 느린 스크롤은 누적)
    lastY = y
    if (tabBarState.hidden) return
    tabBarState.hidden = true                                         // 위·아래 어느 방향이든 가림
    locked = true
    lockTimer = setTimeout(() => { locked = false; lastY = window.scrollY }, HIDE_MS)
    scheduleShow()
  }

  // iOS 26 Safari는 position:fixed; bottom:0 요소가 레이아웃에 있으면 transform으로 숨겨도 그 영역(탭바 70px+안전영역)을
  // 뷰포트에서 예약해 본문이 잘리고 빈 띠가 남는다 → 숨김 모션(0.5s)이 끝나면 display:none으로 레이아웃에서 완전히 뺀다.
  // 표시할 때는 먼저 레이아웃에 되돌리고(removed=false) DOM 반영 뒤 강제 리플로우로 숨김 상태를 확정한 다음 transform을 풀어
  // 슬라이드 전환을 유지한다(rAF는 백그라운드·절전 탭에서 멈춰 숨김이 풀리지 않을 수 있어 쓰지 않는다).
  let barEl = $state<HTMLDivElement | undefined>()
  let cssHidden = $state(false)   // transform 숨김 클래스
  let removed = $state(false)     // display:none (레이아웃 제거)
  let removeTimer: ReturnType<typeof setTimeout> | undefined
  let showToken = 0               // 빠른 숨김/표시 반복 시 지난 표시 작업을 무효화

  $effect(() => {
    const wantHidden = tabBarState.hidden
    clearTimeout(removeTimer)
    const token = ++showToken
    if (wantHidden) {
      cssHidden = true
      removeTimer = setTimeout(() => { removed = true }, HIDE_MS + 20)   // 숨김 모션(0.5s)이 끝난 뒤 display:none
    } else if (untrack(() => removed)) {   // removed를 추적하면 아래에서 false로 바꾸는 순간 effect가 재실행돼 표시 작업이 취소된다
      removed = false
      void tick().then(() => {
        if (token !== showToken) return
        void barEl?.offsetHeight           // 숨김 상태(translateY 100%)로 한 번 그려 둔 뒤
        cssHidden = false                  // 클래스를 풀어 슬라이드 인
      })
    } else {
      cssHidden = false
    }
    return () => { clearTimeout(removeTimer) }
  })

  // 탭바가 레이아웃에서 빠지거나 돌아오면 뷰포트 높이가 바뀌며 scroll/resize가 발생 — 그 보정 입력으로 상태가 뒤집히지 않게 잠근다
  function onResize() {
    locked = true
    clearTimeout(lockTimer)
    lockTimer = setTimeout(() => { locked = false; lastY = window.scrollY }, LOCK_MS)
  }

  // 네이버 앱 인앱 브라우저는 오른쪽 아래에 자체 스크롤 아이콘을 띄워 'My' 탭을 일부 가린다(2026-11-03, Stephen 제보) —
  // 이 브라우저에서만 탭바 오른쪽을 비워 5개 탭이 아이콘 왼쪽에 모두 보이게 한다(다른 브라우저는 무변경)
  const NAVER_INAPP_UA = /NAVER\(inapp/i
  let naverInApp = $state(false)
  $effect(() => {
    naverInApp = NAVER_INAPP_UA.test(navigator.userAgent)
  })

  $effect(() => {
    lastY = window.scrollY
    tabBarState.hidden = false
    // iOS 16+ 고무줄 바운스가 scrollY를 최대값 밖으로 밀어 '위로 스크롤'로 읽히는 것을 차단 — 탭바가 떠 있는 동안만 적용(전역 CSS 아님)
    const html = document.documentElement
    const prevOverscroll = html.style.overscrollBehaviorY
    html.style.overscrollBehaviorY = 'none'
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onResize, { passive: true })
    return () => {
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onResize)
      clearTimeout(lockTimer)
      clearTimeout(settleTimer)
      locked = false
      html.style.overscrollBehaviorY = prevOverscroll
      tabBarState.hidden = false
    }
  })

  const TABS = [
    { id: 'More', label: 'More' },
    { id: 'All',  label: 'All'  },
    { id: 'Home', label: 'Home' },
    { id: 'Cart', label: 'Cart' },
    { id: 'My',   label: 'My'   },
  ]

  function handleTab(id: string) {
    poppingTab = id
    setTimeout(() => { poppingTab = null }, 700)
    // 홈에서 Home 탭을 누르면 같은 주소로 이동(=맨 위로 스크롤)하지 않고 튀는 효과만 보여준다 — 홈의 기존 동작 유지
    if      (id === 'Home') { if ($page.url.pathname !== '/') goto('/') }
    else if (id === 'All')  goto('/products')
    else if (id === 'Cart') goto('/cart')
    else if (id === 'My')   goto('/account')
    else if (id === 'More') moreMenuOpen = true
  }

  const ACTIVE   = 'var(--cs-purple-light)'   // 선택된 탭: 밝은 퍼플 #553FE0
  const INACTIVE = 'var(--cs-text)'           // 선택 안 된 탭: 진한 남색 #100B32
</script>

<div class="tab-bar" class:hidden={cssHidden} class:removed class:naver-inapp={naverInApp} bind:this={barEl}>
  {#each TABS as tab}
    <button
      class="tab-item"
      class:popping={poppingTab === tab.id}
      onclick={() => handleTab(tab.id)}
      aria-label={tab.label}
      aria-current={currentTab === tab.id ? 'page' : undefined}
    >
      {#if tab.id === 'More'}
        <svg xmlns="http://www.w3.org/2000/svg" width="20" height="17" viewBox="0 0 20 17" fill="none" aria-hidden="true">
          <path d="M18.5 6.75C19.3284 6.75 20 7.42157 20 8.25C20 9.07843 19.3284 9.75 18.5 9.75H1.5C0.671573 9.75 0 9.07843 0 8.25C0 7.42157 0.671573 6.75 1.5 6.75H18.5Z" fill="#CF0000"/>
          <path d="M18.5 14C19.1904 14 19.75 14.5596 19.75 15.25C19.75 15.9404 19.1904 16.5 18.5 16.5H1.5C0.809644 16.5 0.25 15.9404 0.25 15.25C0.25 14.5596 0.809644 14 1.5 14H18.5ZM18.5 0C19.1904 0 19.75 0.559644 19.75 1.25C19.75 1.94036 19.1904 2.5 18.5 2.5H1.5C0.809644 2.5 0.25 1.94036 0.25 1.25C0.25 0.559644 0.809644 0 1.5 0H18.5Z" fill="#201857"/>
        </svg>
      {:else if tab.id === 'All'}
        <svg xmlns="http://www.w3.org/2000/svg" width="21" height="20" viewBox="0 0 21 20" fill="none" aria-hidden="true">
          <path d="M0.410645 9.70711C0.410645 8.03551 1.9244 7.4292 3.41064 8.17676L8.91099 11.1096C9.54029 11.4261 10.281 11.4261 10.9103 11.1096L16.8046 8.17674C18.2908 7.42917 19.9106 8.03551 19.9106 9.70711V13.8328C19.9106 14.7198 19.3922 15.524 18.5871 15.8858L11.2342 19.6161C10.654 19.8769 9.49121 19.8769 8.91099 19.6161L1.73415 15.8858C0.92905 15.524 0.410645 14.7198 0.410645 13.8328V9.70711Z" fill="#CF0000"/>
          <path d="M17.3203 7.37376C17.3203 6.81909 17.0084 6.31056 16.5117 6.05481L10.8516 3.14017C10.4181 2.91705 9.90222 2.91705 9.46875 3.14017L3.80859 6.05481C3.31189 6.31056 3 6.81909 3 7.37376V12.6805C3 13.2352 3.31189 13.7437 3.80859 13.9994L9.46875 16.9141C9.90222 17.1372 10.4181 17.1372 10.8516 16.9141L16.5117 13.9994C17.0084 13.7437 17.3203 13.2352 17.3203 12.6805V7.37376ZM20.3203 12.6805C20.3203 14.3444 19.3855 15.87 17.8955 16.6373L12.4106 19.4977C11.1099 20.1674 9.40032 20.1674 8.09963 19.4977L2.4248 16.6373C0.934852 15.87 0 14.3444 0 12.6805V7.37376C0 5.70987 0.934852 4.18421 2.4248 3.41693L8.08496 0.502283C9.38566 -0.167428 10.9347 -0.167428 12.2354 0.502283L17.8955 3.41693C19.3855 4.18421 20.3203 5.70987 20.3203 7.37376V12.6805Z" fill="#201857"/>
        </svg>
      {:else if tab.id === 'Home'}
        <svg xmlns="http://www.w3.org/2000/svg" width="21" height="20" viewBox="0 0 21 20" fill="none" aria-hidden="true">
          <path d="M10.5009 5.89594e-07C11.5905 0.000624114 12.7132 0.41156 13.7051 0.927735C14.7246 1.45838 15.7471 2.1745 16.6718 2.94629C17.5985 3.71968 18.4602 4.57667 19.1513 5.40918C19.8181 6.21242 20.4175 7.10114 20.6972 7.9375C20.9959 8.83055 21.0275 10.0069 20.9843 11.085C20.939 12.2175 20.7986 13.4581 20.6357 14.5908C20.4722 15.7284 20.2828 16.7835 20.1347 17.5527C20.0606 17.9378 19.996 18.2528 19.9502 18.4727C19.9273 18.5826 19.9092 18.6691 19.8965 18.7285C19.8901 18.758 19.8853 18.781 19.8818 18.7969C19.8801 18.8046 19.8789 18.8111 19.8779 18.8154C19.8774 18.8176 19.8759 18.8213 19.8759 18.8213V18.8232C19.6974 19.6322 18.8968 20.1434 18.0879 19.9648C17.2789 19.7863 16.7678 18.9857 16.9463 18.1768L16.9472 18.1729C16.9479 18.1699 16.9488 18.1653 16.9502 18.1592C16.953 18.146 16.9571 18.1254 16.9629 18.0986C16.9744 18.045 16.9921 17.9648 17.0136 17.8613C17.0567 17.6543 17.1176 17.3538 17.1884 16.9854C17.3305 16.247 17.5111 15.241 17.666 14.1641C17.8216 13.082 17.9477 11.9536 17.9873 10.9648C18.029 9.9219 17.9632 9.22379 17.8515 8.88965C17.7482 8.58082 17.43 8.03259 16.8427 7.3252C16.2797 6.647 15.5508 5.91839 14.75 5.25C13.9472 4.57999 13.1039 3.9967 12.3203 3.58887C11.5092 3.16673 10.8901 3.00021 10.499 3C10.119 2.99985 9.50282 3.16863 8.68357 3.60449C7.89443 4.02435 7.04446 4.62328 6.23533 5.30566C5.42838 5.98623 4.69417 6.72284 4.13083 7.39746C3.53803 8.1074 3.23492 8.63098 3.14841 8.88965C3.03673 9.22378 2.9709 9.92188 3.01267 10.9648C3.05227 11.9536 3.17836 13.082 3.33396 14.1641C3.48883 15.241 3.6694 16.247 3.8115 16.9854C3.8824 17.3538 3.94319 17.6543 3.9863 17.8613C4.00785 17.9648 4.02557 18.045 4.03708 18.0986C4.04284 18.1254 4.04692 18.146 4.04978 18.1592C4.05111 18.1653 4.05206 18.1699 4.05271 18.1729L4.05368 18.1768L4.07908 18.3281C4.16711 19.0833 3.67051 19.7975 2.91208 19.9648C2.15386 20.1321 1.40314 19.6935 1.16501 18.9717L1.124 18.8232V18.8213C1.124 18.8213 1.1235 18.8176 1.12302 18.8154C1.12207 18.8111 1.11984 18.8047 1.11814 18.7969C1.11468 18.781 1.10981 18.7579 1.10349 18.7285C1.09073 18.6691 1.07265 18.5825 1.04978 18.4727C1.00399 18.2527 0.939316 17.9378 0.865208 17.5527C0.717175 16.7835 0.527812 15.7284 0.364231 14.5908C0.201344 13.4581 0.0609608 12.2175 0.0155987 11.085C-0.0275806 10.0069 0.00401917 8.83057 0.302708 7.9375C0.571737 7.13324 1.17202 6.26032 1.8281 5.47461C2.51375 4.65351 3.37435 3.79483 4.30173 3.0127C5.22698 2.23238 6.25185 1.5001 7.27439 0.956055C8.2668 0.42806 9.40003 -0.00058024 10.5009 5.89594e-07Z" fill="#201857"/>
          <path d="M12.25 17.5C12.25 18.4665 11.4665 19.25 10.5 19.25C9.53347 19.25 8.74997 18.4665 8.74997 17.5V14C8.74997 13.0335 9.53347 12.25 10.5 12.25C11.4665 12.25 12.25 13.0335 12.25 14V17.5Z" fill="#CF0000"/>
        </svg>
      {:else if tab.id === 'Cart'}
        <svg xmlns="http://www.w3.org/2000/svg" width="21" height="20" viewBox="0 0 21 20" fill="none" aria-hidden="true">
          <path d="M16.8343 5.66602C17.2954 4.97815 18.2273 4.79418 18.9153 5.25488C20.3272 6.20145 20.7799 7.71308 20.9261 8.73926C21.0024 9.27511 21.0073 9.75577 20.9944 10.1006C20.9879 10.2746 20.9774 10.4192 20.9671 10.5244C20.9619 10.5771 20.9565 10.6207 20.9524 10.6533C20.9504 10.6696 20.949 10.6834 20.9475 10.6943C20.9468 10.6998 20.9462 10.7049 20.9456 10.709L20.9446 10.7139L20.9436 10.7168C20.9354 10.7161 20.8285 10.7019 19.4593 10.501L20.9436 10.7188C20.9427 10.7249 20.9417 10.7311 20.9407 10.7373C20.5048 13.465 20.0243 15.8658 18.7434 17.5195C17.3252 19.3504 15.1908 20.0009 12.3001 20.001H8.72C5.82913 20.0009 3.69394 19.3507 2.27567 17.5195C0.994973 15.8658 0.514311 13.4649 0.0784022 10.7373L0.0793788 10.7363L0.0774256 10.7314C0.0756756 10.7206 0.0739668 10.7065 0.0715663 10.6904C0.0667082 10.6579 0.0604526 10.6149 0.0539881 10.5625C0.040992 10.4572 0.0257264 10.3121 0.0149256 10.1377C-0.006447 9.79223 -0.0130726 9.30909 0.052035 8.77051C0.176738 7.73949 0.605126 6.21069 2.03055 5.25488C2.71858 4.79365 3.65025 4.9781 4.11161 5.66602C4.57279 6.35407 4.38942 7.28576 3.70145 7.74707C3.33757 7.99121 3.1114 8.46222 3.03055 9.13086C2.99292 9.4422 2.99564 9.73515 3.00907 9.95215C3.01565 10.0585 3.02506 10.1419 3.03153 10.1943C3.03447 10.2182 3.03695 10.2356 3.03836 10.2451L3.03934 10.252V10.2539C3.03991 10.2573 3.04074 10.2612 3.04129 10.2646C3.50027 13.1364 3.91497 14.7364 4.64774 15.6826C5.24316 16.4513 6.24174 17.0009 8.72 17.001H12.3001C14.7784 17.0009 15.7769 16.4512 16.3723 15.6826C17.1034 14.7386 17.5172 13.1441 17.9749 10.2852C17.976 10.2762 17.9782 10.2576 17.9807 10.2314C17.9859 10.1788 17.9933 10.095 17.9973 9.98828C18.0055 9.77065 18.001 9.47596 17.9563 9.16211C17.8604 8.48861 17.6231 8.00039 17.2454 7.74707C16.5578 7.28581 16.3735 6.35395 16.8343 5.66602Z" fill="#201857"/>
          <path d="M10.4534 0C11.5665 0 12.7931 0.39198 13.76 1.23828C14.7626 2.11576 15.4202 3.42629 15.4202 5.08496V7.5C15.4202 8.3284 14.7486 9 13.9202 9C13.0918 8.99997 12.4202 8.32838 12.4202 7.5V5.08496C12.4202 4.27657 12.1242 3.79434 11.7835 3.49609C11.4071 3.16677 10.8997 3 10.4534 3C10.0071 3.00011 9.4996 3.16676 9.12332 3.49609C8.78269 3.79436 8.48759 4.27681 8.48758 5.08496V7.5C8.48755 8.32833 7.8159 8.99989 6.98758 9C6.1592 8.99997 5.48762 8.32838 5.48758 7.5V5.08496C5.48759 3.4263 6.14521 2.11576 7.14774 1.23828C8.11454 0.392126 9.34049 0.000103845 10.4534 0Z" fill="#CF0000"/>
        </svg>
      {:else}
        <!-- My -->
        <svg xmlns="http://www.w3.org/2000/svg" width="18" height="21" viewBox="0 0 18 21" fill="none" aria-hidden="true">
          <path d="M3.5166 9.80831C4.25743 9.43754 5.15853 9.73838 5.5293 10.4792C5.89994 11.22 5.60015 12.1212 4.85938 12.4919C3.60299 13.1209 3.00006 14.1566 3 15.0007C3.00025 15.4743 3.35259 16.0962 4.6875 16.6745C5.95258 17.2226 7.64741 17.4997 9.13574 17.4997C10.6231 17.4997 12.2387 17.2221 13.4238 16.6843C14.6471 16.1291 14.9988 15.522 14.999 15.0007C14.999 14.1565 14.3959 13.1209 13.1387 12.4919C12.3979 12.1212 12.0982 11.2201 12.4688 10.4792C12.8394 9.73832 13.7406 9.43766 14.4814 9.80831C16.502 10.8192 17.9987 12.7626 17.999 14.9997C17.9988 17.2791 16.3041 18.6724 14.6641 19.4167C12.9854 20.1785 10.9196 20.4997 9.13574 20.4997C7.35304 20.4997 5.23002 20.179 3.49512 19.4274C1.83041 18.7063 0 17.3272 0 14.9997L0.00390625 14.7917C0.0935471 12.6428 1.55959 10.7878 3.5166 9.80831Z" fill="#201857"/>
          <path d="M11.1886 4.80273C11.1886 3.51944 10.1692 2.50005 8.88591 2.5C7.60258 2.5 6.58317 3.51941 6.58317 4.80273C6.58323 6.08601 7.60261 7.10547 8.88591 7.10547C10.1692 7.10541 11.1886 6.08598 11.1886 4.80273ZM13.6886 4.80273C13.6886 7.46669 11.5499 9.60541 8.88591 9.60547C6.2219 9.60547 4.08323 7.46673 4.08317 4.80273C4.08317 2.13869 6.22187 0 8.88591 0C11.5499 5.49456e-05 13.6886 2.13873 13.6886 4.80273Z" fill="#CF0000"/>
        </svg>
      {/if}
      <span class="tab-label" style="color:{currentTab === tab.id ? ACTIVE : INACTIVE}">{tab.label}</span>
    </button>
  {/each}
</div>

<MobileMoreMenu open={moreMenuOpen} onclose={() => { moreMenuOpen = false }} />

<style>
  .tab-bar {
    position: fixed;
    bottom: 0;
    left: 0;
    right: 0;
    z-index: 50;
    background: var(--cs-lilac);
    box-shadow: 0 -4px 24px rgba(0,0,0,0.1);
    display: flex;
    justify-content: center;
    align-items: center;
    height: 70px;
    transform: translateY(0);
    will-change: transform;           /* iOS Safari: 별도 합성 레이어로 그려 숨김/표시 전환이 스크롤 중에도 즉시 반영되게 */
    /* 노출(숨김 해제): 살짝 늦게(0.12s) 시작해 부드럽게 들어온다 — SubGnb와 같은 값 */
    transition: transform 0.4s cubic-bezier(0.22, 1, 0.36, 1) 0.12s, visibility 0s linear 0s;
  }

  .tab-bar.hidden {
    transform: translateY(100%);
    visibility: hidden;               /* 전환이 끝난 뒤 완전히 감춤 — 숨겨진 바의 위쪽 그림자·잔상이 하단에 남지 않게 */
    pointer-events: none;
    /* 숨김: 한 템포 느리게(0.5s) 사라지고, 끝난 뒤 visibility 해제 — SubGnb와 같은 값 */
    transition: transform 0.5s cubic-bezier(0.45, 0, 0.2, 1), visibility 0s linear 0.5s;
  }
  @media (prefers-reduced-motion: reduce) {
    .tab-bar,
    .tab-bar.hidden { transition-duration: 0.01ms; transition-delay: 0s; }
  }

  /* 네이버 인앱: 오른쪽 56px을 비워 브라우저 자체 스크롤 아이콘과 겹치지 않게(탭은 flex:1이라 남은 폭에 맞춰 줄어듦) */
  .tab-bar.naver-inapp {
    padding-right: 56px;
  }

  /* 숨김 전환이 끝난 뒤 레이아웃에서 완전히 제거 — iOS 26 Safari의 하단 고정 요소 영역 예약 해제용(위 스크립트 주석 참고) */
  .tab-bar.removed {
    display: none;
  }

  /* PC에서는 숨김 */
  @media (min-width: 768px) {
    .tab-bar {
      display: none;
    }
  }

  .tab-item {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    background: none;
    border: none;
    cursor: pointer;
    min-width: 60px;
    min-height: 60px;
    justify-content: center;
    flex: 1;
    max-width: 78px;
    padding: 0;
  }

  .tab-label {
    font-family: var(--font-kr);
    font-size: 11px;
    font-weight: 500;
  }

  @keyframes tab-bubble {
    0%   { transform: scale(1); }
    25%  { transform: scale(1.4); }
    55%  { transform: scale(0.88); }
    75%  { transform: scale(1.12); }
    100% { transform: scale(1); }
  }

  /* 터치·호버 인터랙션 — 누르고 있는/마우스 오버 중인 탭 아이콘이 살짝 떠오르는 스프링 바운스(홈 탭바의 기존 효과를 공용으로 이관, FloatingBar 확정 곡선).
     hover는 마우스 기기에서만(iOS는 탭 뒤 :hover가 남아 아이콘이 떠 있는 채로 굳는다), :active는 터치·마우스 모두 */
  .tab-item svg {
    transition: transform 0.24s cubic-bezier(0.34, 1.28, 0.64, 1);
  }
  .tab-item:active svg {
    transform: translateY(-3px) scale(1.1);
  }
  @media (hover: hover) {
    .tab-item:hover svg {
      transform: translateY(-3px) scale(1.1);
    }
  }

  .tab-item.popping svg {
    animation: tab-bubble 0.65s cubic-bezier(0.36, 0.07, 0.19, 0.97) forwards;
  }
</style>
