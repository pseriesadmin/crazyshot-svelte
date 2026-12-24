<script lang="ts">
  import { onDestroy, setContext } from 'svelte'
  import { goto, beforeNavigate, afterNavigate } from '$app/navigation'
  import { page } from '$app/state'
  import { CMS_TABLET_MIN_PX, isTabletFluidPath, usesDeviceWidth } from '$lib/utils/cmsTabletLayout'
  import { supabase } from '$lib/services/supabase'
  import { Toaster } from 'svelte-sonner'
  import { csToast } from '$lib/utils/toast'
  import { unregisterCurrentPushToken } from '$lib/utils/push'
  import { CMS_MENUS, hasMenuAccess } from '$lib/constants/cmsMenus'
  import { hasSettingsAccess } from '$lib/utils/cmsPermissions'
  import CmsChatFab from '$lib/components/cms/CmsChatFab.svelte'
  import { createCmsChatInbox } from '$lib/utils/cmsChatInbox.svelte'
  import { playChatChime } from '$lib/utils/chatChime'
  import { withTitleBadge } from '$lib/utils/chatInbox'
  import { isStandaloneDisplayMode } from '$lib/utils/iosPwa'
  import { mobileAppRedirectPath, isPhoneScreen } from '$lib/utils/cmsMobileApp'
  import type { LayoutData } from './$types'

  interface Props {
    data: LayoutData
    children: import('svelte').Snippet
  }

  let { data, children }: Props = $props()

  // 네비게이션 로딩 상태 — beforeNavigate/afterNavigate 쌍으로 관리
  // ($app/state의 navigating은 redirect/에러 시 null 미복귀 버그 있음)
  let isNavigating = $state(false)
  // 외부 출처 이동(파일 다운로드용 서명 URL 등)은 현재 페이지가 바뀌지 않아 afterNavigate가 오지 않으므로 오버레이를 켜지 않는다
  // 안전장치(2026-10-06): 이동이 다른 새로고침에 밀려 취소되면 SvelteKit이 afterNavigate를 보내지 않아 오버레이가 영구히 남는다 —
  // 켜진 뒤 NAV_OVERLAY_MAX_MS가 지나면 스스로 끈다(정상 이동은 훨씬 먼저 끝나 afterNavigate가 타이머를 정리한다)
  const NAV_OVERLAY_MAX_MS = 8000
  let navTimer: ReturnType<typeof setTimeout> | null = null
  function clearNavTimer(): void {
    if (navTimer) { clearTimeout(navTimer); navTimer = null }
  }
  beforeNavigate((nav) => {
    if (nav.willUnload || (nav.to && nav.to.url.origin !== window.location.origin)) return
    // 모바일 대여목록의 수령·반납 보기 전환·스크롤 추가 불러오기는 목록 영역에 자체 로딩을 보인다 — 전체 화면 오버레이를 켜지 않는다
    if (
      nav.from?.url.pathname === '/cms/mobile/rentals' &&
      nav.to?.url.pathname === '/cms/mobile/rentals' &&
      (nav.from.url.searchParams.get('view') !== nav.to.url.searchParams.get('view') ||
        nav.from.url.searchParams.get('count') !== nav.to.url.searchParams.get('count'))
    ) return
    isNavigating = true
    clearNavTimer()
    navTimer = setTimeout(() => {
      isNavigating = false
      navTimer = null
    }, NAV_OVERLAY_MAX_MS)
  })
  afterNavigate(() => { clearNavTimer(); isNavigating = false })
  onDestroy(clearNavTimer) // 레이아웃이 사라질 때(예: 로그인 화면 이동) 남은 타이머 정리

  // 휴대폰에 설치한 앱(홈 화면 추가)은 PC 해상도 화면 대신 현장앱 화면으로 보낸다
  $effect(() => {
    const target = mobileAppRedirectPath(page.url.pathname, page.url.search)
    if (target && isStandaloneDisplayMode() && isPhoneScreen()) void goto(target, { replaceState: true })
  })

  // 소화면 접속 시 토스트 안내 (레이아웃 차단 없음)
  let mobileToastShown = false

  $effect(() => {
    if (page.url.pathname.startsWith('/cms/mobile')) return
    const check = () => {
      // 태블릿 배치를 지원하는 화면에서는 안내하지 않는다
      const fluid = isTabletFluidPath(page.url.pathname) && window.innerWidth >= CMS_TABLET_MIN_PX
      if (window.innerWidth < 1280 && !fluid && !mobileToastShown) {
        mobileToastShown = true
        csToast.info('대화면(PC)에서 접속 가능합니다.')
      }
    }
    check()
    window.addEventListener('resize', check)
    return () => window.removeEventListener('resize', check)
  })

  // 접근 거부 notice 파라미터 감지 → toast 표시 후 URL 클린업
  $effect(() => {
    const notice = page.url.searchParams.get('notice')
    if (notice === 'access_denied') {
      csToast.error('사용 권한이 없습니다.')
      const url = new window.URL(window.location.href)
      url.searchParams.delete('notice')
      history.replaceState(history.state, '', url.toString())
    }
  })

  // 2026-09-08(Stephen 지시): CMS 다른 메뉴 화면을 보고 있는 동안에도 새 고객 채팅이 도착하면 알린다.
  // 2026-10-19(Stephen 지시, A안): 잠깐 뜨고 사라지는 한 줄 토스트만으로는 놓치므로 ① 우측 하단 플로팅 채팅 아이콘(읽지 않음 개수 + 간추림 바 목록)
  // ② 고객명·내용이 담긴 짧은(4초) 토스트(누르면 해당 대화로 이동 — 지속 알림은 우측 하단 플로팅 채팅 아이콘이 담당) ③ 탭 제목 "(N)" 개수를 함께 둔다.
  // /cms/chat 화면 안에서는 AdminChatPanel 자체의 실시간 갱신이 보이므로 토스트는 띄우지 않는다(아이콘 개수는 계속 갱신).
  // 알림 대상: 고객 발신 메시지 + 고객 행동으로 남는 이벤트 카드(전자계약 서명 완료 등) — 관리자 본인 답장·자동응답은 제외.
  // 상담 권한(consulting.chat)이 꺼진 계정은 구독하지 않는다.
  const canReceiveChatToast = $derived(hasMenuAccess(data.cmsRole ?? '', data.menuPermissionOverrides, 'consulting.chat'))
  const chatInbox = createCmsChatInbox()
  setContext('cmsChatInbox', chatInbox) // 모바일 현장앱의 채팅 플로팅 아이콘(MobileChatFab)이 응대 필요 건수를 읽는다
  $effect(() => {
    if (!data.cmsRole || !canReceiveChatToast) return
    return chatInbox.start((found) => {
      if (page.url.pathname.startsWith('/cms/chat') || page.url.pathname.startsWith('/cms/mobile/chat')) return
      const text = found
        ? `${found.name} · ${found.label ?? found.preview}`
        : '새로운 채팅이 수신되었습니다.'
      csToast.info(text, {
        id: 'cms-chat-inbox',
        duration: 4000,
        actionLabel: '열기',
        // 모바일 현장앱 화면에서는 모바일 전용 상담 화면으로 바로 연결
        onClick: () => {
          const base = page.url.pathname.startsWith('/cms/mobile') ? '/cms/mobile/chat' : '/cms/chat'
          void goto(found ? `${base}?session=${found.session_id}` : base)
        },
      })
    }, () => {
      // 수신벨 — 고객 메시지가 오는 즉시, 자동답변으로 해결되는 건도 포함(2026-10-23 Stephen 지시). 짧은 간격 중복만 내부에서 걸러짐
      playChatChime()
    })
  })

  // 화면을 옮길 때마다 채팅 아이콘 개수를 다시 맞춘다(채팅 화면에서 답장·종료한 뒤 다른 메뉴로 이동해도 즉시 반영)
  $effect(() => {
    void page.url.pathname
    if (canReceiveChatToast && chatInbox.loaded) chatInbox.refreshIfStale()
  })

  // 탭 제목 앞 "(N)" 배지 — 다른 탭·창에서 작업 중에도 새 대화를 알아챌 수 있게 한다(페이지 이동으로 제목이 바뀌어도 다시 붙인다)
  $effect(() => {
    if (!canReceiveChatToast) return
    const n = chatInbox.count
    const apply = () => {
      const next = withTitleBadge(document.title, n)
      if (next !== document.title) document.title = next
    }
    apply()
    const titleEl = document.querySelector('title')
    if (!titleEl) return
    const observer = new MutationObserver(apply)
    observer.observe(titleEl, { childList: true, characterData: true, subtree: true })
    return () => {
      observer.disconnect()
      document.title = withTitleBadge(document.title, 0)
    }
  })

  let manualLogout = false

  async function handleLogout(): Promise<void> {
    manualLogout = true
    await unregisterCurrentPushToken()
    await supabase.auth.signOut()
    const t = encodeURIComponent(new Date().toISOString())
    goto(`/cms/login?logout=manual&t=${t}`)
  }

  // ── 우측 상단 아바타 → 내 정보 드롭다운 (2026-09-15) ──────────────────────
  // 사용자(front) GNB 아바타 아이콘 구조(이니셜 원형 버튼)를 그대로 반영하고,
  // 클릭 시 열리는 내용은 cms/mobile/+layout.svelte의 "내 정보" 모달 레이아웃
  // (원형 아바타·역할배지·이름·아이디·접속일자·로그아웃 버튼)을 응용해 드롭다운으로 배치.
  // 모든 관리권한(superadmin/manager/partner) 계정 동일 — role별 분기 없음.
  let showProfileMenu = $state(false)

  const userInitial = $derived((data.session?.user?.email?.[0] ?? '?').toUpperCase())

  function roleLabel(role: string | null | undefined): string {
    if (role === 'superadmin') return '슈퍼관리자'
    if (role === 'manager') return '매니저'
    if (role === 'partner') return '파트너'
    return role ?? '-'
  }

  function formatDateTime(iso: string | null | undefined): string {
    if (!iso) return '-'
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return '-'
    return d.toLocaleString('ko-KR', {
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit',
    })
  }

  // 아바타(큰 원형) 클릭 → 계정관리 목록에서 본인 계정 상세패널(기본정보 탭, 기본값)로 랜딩.
  // /cms/accounts/list는 manager 이상만 접근 가능(security-auth.md 접근 매트릭스) — partner는
  // 이 화면 자체에 진입 권한이 없어 아바타를 눌러도 이동하지 않고 그대로 드롭다운만 유지한다
  // (Stephen 확정 — partner 접근권한 확장은 이번 스코프에서 제외).
  function goToMyAccountDetail(): void {
    if (!data.session?.user?.id) return
    showProfileMenu = false
    goto(`/cms/accounts/list?selected=${data.session.user.id}`)
  }

  // PC형 CMS 화면(모바일 CMS·로그인 제외)
  const isDesktopShell = $derived(!!data.cmsRole && !page.url.pathname.startsWith('/cms/mobile'))

  // 경로만 따로 둔다 — 효과가 page.url 을 직접 읽으면 쿼리만 바뀌어도 다시 돌아 확대 상태가 풀린다
  const cmsPathname = $derived(page.url.pathname)

  // 태블릿에서 1280 폭 화면이 축소될 때 100vh 가 축소 전 높이로 남아 아래가 비는 것을 막는다:
  // 화면이 1280(.cms-shell min-width)보다 좁으면 기준 폭을 1280 으로 선언하고, 벗어나면 원래 값으로 되돌린다.
  $effect(() => {
    if (!isDesktopShell) return
    const meta = document.querySelector('meta[name="viewport"]')
    const original = meta?.getAttribute('content')
    if (!meta || !original) return

    // 방향은 창 모양이 아니라 기기 방향으로 판단한다(키보드가 뜨면 창이 가로로 긴 모양이 될 수 있다)
    const orientation = window.screen.orientation
    const isPortrait = () =>
      orientation ? orientation.type.startsWith('portrait') : window.matchMedia('(orientation: portrait)').matches
    const rotateTarget: EventTarget = orientation ?? window
    const rotateEvent = orientation ? 'change' : 'orientationchange'
    let timer: ReturnType<typeof setTimeout> | undefined
    const apply = () => {
      clearTimeout(timer)
      // iOS 의 screen.width 는 회전해도 바뀌지 않아 방향에 맞는 변을 고른다
      const sides = [window.screen.width, window.screen.height]
      const screenWidth = isPortrait() ? Math.min(...sides) : Math.max(...sides)
      // 상담 채팅은 태블릿에서 축소하지 않고 전용 배치를 쓴다
      if (screenWidth >= 1280 || usesDeviceWidth(cmsPathname, screenWidth, Math.min(...sides))) {
        meta.setAttribute('content', original)
        return
      }
      const scale = screenWidth / 1280
      const base = `width=1280, initial-scale=${scale}, minimum-scale=${scale}`
      // 이미 열린 화면은 배율을 고정해야 축소가 적용된다. 적용 뒤에는 두 손가락 확대를 다시 허용한다.
      meta.setAttribute('content', `${base}, maximum-scale=${scale}`)
      timer = setTimeout(() => meta.setAttribute('content', `${base}, maximum-scale=5`), 300)
    }

    apply()
    rotateTarget.addEventListener(rotateEvent, apply)
    return () => {
      clearTimeout(timer)
      rotateTarget.removeEventListener(rotateEvent, apply)
      meta.setAttribute('content', original)
    }
  })

  // 세션 만료 감지 (활성 중 token refresh 실패 시)
  $effect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT' && !manualLogout && data.cmsRole) {
        const t = encodeURIComponent(new Date().toISOString())
        goto(`/cms/login?logout=expired&t=${t}`)
      }
    })
    return () => subscription.unsubscribe()
  })

  type SubMenu = { label: string; href: string }
  type MainMenu = { id: string; label: string; href?: string; subMenus: SubMenu[] }

  // 메뉴 목록 출처는 $lib/constants/cmsMenus.ts CMS_MENUS(SSOT)로 통일됨 — 신규 "메뉴별
  // 세부 접근권한" UI(cms_menu_permissions)도 동일 상수를 재사용한다(2026-08-25 이관,
  // .claude/harness/TASK.md Stage 1).
  //
  // hasMenuAccess()로 판정 — role 기본 허용(requiresSettingsAccess)뿐 아니라 계정별
  // 권한설정 오버라이드(+layout.server.ts가 조회한 menuPermissionOverrides)까지 함께
  // 반영한다. 예전에는 role만 보고 노출 여부를 정해, 특정 계정만 차단된 메뉴도 GNB에는
  // 그대로 보이고 클릭해야만 접근거부로 튕기는 "죽은 링크"가 남았다 — 이제 그 계정은
  // 애초에 링크 자체가 보이지 않는다.
  //
  // 서브메뉴가 전부 걸러진 대메뉴(예: 파트너에게 프로모션 하위 항목이 하나도 없는 경우)는
  // 눌러도 갈 곳 없는 빈 탭이 되므로 대메뉴 자체를 숨긴다 — 대메뉴에 자체 href가 있으면
  // (예: 대시보드) 그 href 접근권한으로, 없으면 서브메뉴가 1개 이상 남았는지로 판단한다.
  //
  // $derived 필수: use:enhance 로그인 후 data.cmsRole/menuPermissionOverrides 갱신 시 재계산
  let mainMenus = $derived<MainMenu[]>(
    CMS_MENUS.flatMap((main) => {
      const subMenus = main.subMenus
        // 보안관제는 설정 서브탭에서 빼고 홈 대시보드 탭 줄로 옮겼다(2026-12-17) — 접근권한 항목(settings.security)은 그대로 둔다
        .filter((sub) => sub.menu_key !== 'settings.security' && !!sub.href && hasMenuAccess(data.cmsRole ?? '', data.menuPermissionOverrides, sub.menu_key))
        .map((sub) => ({ label: sub.label, href: sub.href as string }))

      const mainAccessible = main.href
        ? hasMenuAccess(data.cmsRole ?? '', data.menuPermissionOverrides, main.menu_key)
        : subMenus.length > 0

      if (!mainAccessible) return []
      return [{ id: main.id, label: main.label, href: main.href, subMenus }]
    }),
  )

  function resolveActiveMenuId(pathname: string): string {
    if (pathname === '/cms') return 'dashboard'
    if (pathname.startsWith('/cms/promotion')) return 'promotion'
    if (pathname.startsWith('/cms/set/security')) return 'dashboard'
    if (pathname.startsWith('/cms/set'))       return 'settings'
    if (pathname.startsWith('/cms/codes'))    return 'settings'
    if (pathname.startsWith('/cms/accounts')) return 'settings'
    if (pathname.startsWith('/cms/products')) return 'products'
    if (pathname.startsWith('/cms/subscriptions')) return 'subscription'
    if (pathname.startsWith('/cms/reservation')) return 'rental'
    if (pathname.startsWith('/cms/rental'))   return 'rental'
    if (pathname.startsWith('/cms/customers')) return 'customers'
    if (pathname.startsWith('/cms/chat'))     return 'consulting'
    return 'consulting'
  }

  let activeMenuId = $derived(resolveActiveMenuId(page.url.pathname))
  let activeMenu   = $derived(mainMenus.find((m) => m.id === activeMenuId) ?? mainMenus[0])

  function mainMenuHref(menu: MainMenu): string {
    return menu.href ?? menu.subMenus[0]?.href ?? '#'
  }

  function isSubTabActive(sub: SubMenu): boolean {
    if (page.url.pathname === sub.href) return true
    if (sub.href === '/cms/products' && page.url.pathname === '/cms/products') return true
    if (sub.href === '/cms/products/new' && page.url.pathname.startsWith('/cms/products/new')) return true
    if (sub.href === '/cms/subscriptions' && page.url.pathname === '/cms/subscriptions') return true
    if (sub.href === '/cms/subscriptions/new' && page.url.pathname.startsWith('/cms/subscriptions/new')) return true
    if (sub.href === '/cms/customers' && page.url.pathname === '/cms/customers') return true
    if (sub.href === '/cms/customers/membership' && page.url.pathname.startsWith('/cms/customers/membership')) return true
    if (sub.href === '/cms/customers/score' && page.url.pathname.startsWith('/cms/customers/score')) return true
    if (sub.href === '/cms/customers/inquiry' && page.url.pathname.startsWith('/cms/customers/inquiry')) return true
    // 설정 서브메뉴: 리디렉트 대상 URL에서도 서브탭 활성 유지
    if (sub.href === '/cms/set/code' && page.url.pathname.startsWith('/cms/codes')) return true
    if (sub.href === '/cms/set/rental' && page.url.pathname.startsWith('/cms/set/rental')) return true
    if (sub.href === '/cms/set/admin' && page.url.pathname.startsWith('/cms/accounts')) return true
    if (sub.href === '/cms/reservation/contracts' && page.url.pathname.startsWith('/cms/reservation/contracts')) return true
    // 예약대여현황: 예약목록(/cms/reservation, 계약서양식 제외) + 대여현황(/cms/rentals) 탭 둘 다 커버
    if (
      sub.href === '/cms/reservation' &&
      ((page.url.pathname.startsWith('/cms/reservation') && !page.url.pathname.startsWith('/cms/reservation/contracts')) ||
        page.url.pathname.startsWith('/cms/rentals'))
    ) return true
    return false
  }
</script>

{#if isDesktopShell}
  <div class="cms-shell" class:cms-shell--tablet-fluid={isTabletFluidPath(page.url.pathname)}>

    <!-- 네비게이션 로딩 오버레이 -->
    {#if isNavigating}
      <div class="nav-loading-overlay" role="status" aria-label="페이지 로딩 중">
        <img src="/logo-bi2.svg" alt="CRAZYSHOT" class="nav-loading-logo" />
        <div class="nav-loading-dots" aria-hidden="true">
          <span></span>
          <span></span>
          <span></span>
        </div>
      </div>
    {/if}

    <!-- ① 최상단 탭바 (Figma top-global 스타일) -->
    <div class="cms-topbar-wrap">
      <header class="cms-topbar">
        <!-- 브랜드 -->
        <div class="topbar-brand">
          <a href="/cms" class="brand-logo-link" aria-label="CRAZYSHOT CMS 홈">
            <img src="/logo-bi2.svg" alt="CRAZYSHOT" class="brand-logo" width="132" height="82" />
          </a>
        </div>

        <!-- 우측: 메뉴 + 로그아웃 (Figma menu-bar) -->
        <div class="topbar-right">
          <nav class="topbar-nav" aria-label="대메뉴">
            {#each mainMenus as menu}
              <a
                href={mainMenuHref(menu)}
                class="top-tab"
                class:active={activeMenuId === menu.id}
                aria-current={activeMenuId === menu.id ? 'page' : undefined}
                data-sveltekit-preload-data="hover"
              >{menu.label}</a>
            {/each}
          </nav>
          <!-- 내 정보 아바타 버튼 — 클릭 시 프로필 드롭다운(아바타·배지·이름·아이디·접속일자·로그아웃) -->
          <div class="topbar-profile">
            <button
              type="button"
              class="topbar-avatar-btn"
              onclick={() => (showProfileMenu = !showProfileMenu)}
              aria-label="내 정보"
              aria-expanded={showProfileMenu}
              title="내 정보"
            >{userInitial}</button>

            {#if showProfileMenu}
              <div
                class="profile-dropdown-backdrop"
                onclick={() => (showProfileMenu = false)}
                role="presentation"
              ></div>
              <div class="profile-dropdown" role="dialog" aria-modal="true" aria-label="내 정보">
                {#if hasSettingsAccess(data.cmsRole ?? '')}
                  <button
                    type="button"
                    class="profile-avatar-lg profile-avatar-clickable"
                    onclick={goToMyAccountDetail}
                    aria-label="내 계정 상세정보(기본정보 탭)로 이동"
                  >{userInitial}</button>
                {:else}
                  <div class="profile-avatar-lg" aria-hidden="true">{userInitial}</div>
                {/if}
                <p class="profile-name">{data.cmsName || '이름 없음'}</p>
                <span class="role-tag role-{data.cmsRole}">{roleLabel(data.cmsRole)}</span>
                <p class="profile-email">{data.session?.user?.email ?? '-'}</p>

                <div class="profile-info-row">
                  <span class="profile-info-label">접속일자</span>
                  <span class="profile-info-value">{formatDateTime(data.session?.user?.last_sign_in_at)}</span>
                </div>

                <button type="button" class="profile-logout-btn" onclick={handleLogout}>Sign Out</button>
              </div>
            {/if}
          </div>
        </div>
      </header>
    </div>

    <!-- ② 서브 탭바 -->
    {#if activeMenu.subMenus.length > 0}
      <div class="cms-subtabbar" role="navigation" aria-label="서브메뉴">
        {#each activeMenu.subMenus as sub}
          <a
            href={sub.href}
            class="sub-tab"
            class:active={isSubTabActive(sub)}
            data-sveltekit-preload-data="hover"
          >{sub.label}</a>
        {/each}
      </div>
    {/if}

    <!-- ③ 콘텐츠 -->
    <main class="cms-main">
      {@render children()}
    </main>

    <!-- 우측 하단 플로팅 채팅 아이콘(프론트 채팅 FAB과 동일 UI) — 채팅 화면 안에서는 이미 대화가 보이므로 숨김(2026-10-19) -->
    {#if canReceiveChatToast && !page.url.pathname.startsWith('/cms/chat')}
      <CmsChatFab count={chatInbox.count} items={chatInbox.items} loaded={chatInbox.loaded} onDismissEvent={chatInbox.dismissEvent} />
    {/if}

  </div>
{:else}
  {@render children()}
{/if}


<Toaster position="bottom-center" richColors closeButton />

<style>
  /* ══ CMS 크로스브라우저 기반 (Chrome · Firefox · Safari 모던 PC 대응) ══ */


  /* ── 폰트 렌더링 일관성 (Safari/Chrome 안티앨리어싱) ── */
  :global(.cms-shell *) {
    -webkit-font-smoothing: antialiased;
    -moz-osx-font-smoothing: grayscale;
  }

  /* ── 스크롤바 일관성 (Webkit: Chrome/Safari / Firefox) ── */
  :global(.cms-shell ::-webkit-scrollbar)       { width: 6px; height: 6px; }
  :global(.cms-shell ::-webkit-scrollbar-track) { background: transparent; }
  :global(.cms-shell ::-webkit-scrollbar-thumb) {
    background: rgba(59, 47, 138, 0.20);
    border-radius: 3px;
  }
  :global(.cms-shell ::-webkit-scrollbar-thumb:hover) {
    background: rgba(59, 47, 138, 0.40);
  }
  /* Firefox scrollbar */
  :global(.cms-shell *) {
    scrollbar-width: thin;
    scrollbar-color: rgba(59,47,138,0.20) transparent;
  }

  /* ── 버튼/인풋 브라우저 기본 스타일 리셋 ── */
  :global(.cms-shell button) { cursor: pointer; font-family: inherit; }
  :global(.cms-shell input, .cms-shell select, .cms-shell textarea) {
    font-family: inherit;
  }

  /* ── autofill 색상 오염 방지 (Chrome·Safari) ── */
  :global(.cms-shell input:-webkit-autofill),
  :global(.cms-shell input:-webkit-autofill:hover),
  :global(.cms-shell input:-webkit-autofill:focus) {
    -webkit-text-fill-color: var(--cs-text);
    -webkit-box-shadow: 0 0 0 1000px var(--cs-surface-gray) inset;
    transition: background-color 5000s ease-in-out 0s;
  }

  /* ── focus-visible: 키보드 접근 시에만 링 표시 ── */
  :global(.cms-shell :focus) { outline: none; }
  :global(.cms-shell :focus-visible) {
    outline: 2px solid var(--cs-purple);
    outline-offset: 2px;
  }
  /* 이미 개별 스타일이 있는 input·select는 자체 outline 유지 */
  :global(.cms-shell input:focus-visible),
  :global(.cms-shell select:focus-visible),
  :global(.cms-shell textarea:focus-visible) {
    outline: 2px solid var(--cs-focus-ring);
    outline-offset: -2px;
  }

  /* ── select 크로스브라우저 기본 리셋 ── */
  :global(.cms-shell select) {
    -webkit-appearance: none;
    -moz-appearance: none;
    appearance: none;
  }
  /* ── 링크 색상 일관성 ── */
  :global(.cms-shell a) { color: inherit; }

  .cms-shell {
    /* ── CMS 카드 반경 3단계 시스템 ── */
    --cms-radius-sm: 10px;   /* 입력폼·알림·설명 카드 */
    --cms-radius-md: 15px;   /* 목록형 카드 (테이블·패널) */
    --cms-radius-lg: 30px;   /* 그룹·메인 카드 */

    display: flex;
    flex-direction: column;
    height: 100vh;
    min-height: 100vh;
    min-width: 1280px;
    background: var(--cs-lilac);
    overflow: hidden;
  }

  /* ─── 상담 채팅 태블릿 배치(744~1279) — 1280 고정을 풀고 상단 메뉴 간격만 좁힌다 ─── */
  @media (min-width: 744px) and (max-width: 1279px) {
    .cms-shell--tablet-fluid { min-width: 0; height: 100dvh; min-height: 100dvh; }
    .cms-shell--tablet-fluid .cms-topbar { padding: 0 16px; }
    .cms-shell--tablet-fluid .topbar-right { gap: 16px; min-width: 0; }
    .cms-shell--tablet-fluid .topbar-nav { gap: 18px; min-width: 0; overflow-x: auto; scrollbar-width: none; }
    .cms-shell--tablet-fluid .top-tab { font: var(--text-pc-body-14); font-weight: 700; flex-shrink: 0; }
  }

  /* ─── 탑바 래퍼 (여백 주어 pill 효과) ─── */
  .cms-topbar-wrap {
    flex-shrink: 0;
    padding: 20px 16px 0;
    background: var(--cs-lilac);
  }

  /* ─── 최상단 탭바 (Figma top-global) ─── */
  .cms-topbar {
    background: var(--cs-dark);
    border-radius: var(--radius-xl);
    display: flex;
    align-items: center;
    justify-content: space-between;  /* 로고 좌 / 메뉴+버튼 우 */
    padding: 0 30px;
    height: 74px;
    gap: 0;
  }

  /* ─── 브랜드 로고 ─── */
  .topbar-brand {
    flex-shrink: 0;
    display: flex;
    align-items: center;
  }
  .brand-logo-link {
    display: block;
    line-height: 0;
    text-decoration: none;
    flex-shrink: 0;
  }
  .brand-logo {
    /* topbar 74px 기준, 사용자 GNB 비율(178×110/100px) 동일 적용 */
    width: 132px;
    height: 82px;
    display: block;
  }

  /* ─── 우측 메뉴 그룹 (Figma menu-bar) ─── */
  .topbar-right {
    display: flex;
    align-items: center;
    gap: 50px;
  }

  /* ─── 대메뉴 탭 (Figma menu-eng: Tilt Warp 20px, gap 50px) ─── */
  .topbar-nav {
    display: flex;
    align-items: center;
    gap: 50px;
  }

  .top-tab {
    display: flex;
    align-items: center;
    color: rgba(255, 255, 255, 0.50);
    text-decoration: none;
    font: var(--text-pc-ad-kr-22); /* SB AggroOTF 22px 500 — 한글 강조 메뉴 */
    white-space: nowrap;
    min-height: 44px;
    transition: color 0.15s;
  }
  .top-tab:hover  { color: rgba(255, 255, 255, 0.85); }
  .top-tab.active { color: var(--cs-white); }

  /* ─── 내 정보 아바타 버튼 + 드롭다운 (2026-09-15) ───
     아바타 원형 버튼: front GNB(.gnb-avatar-btn-initial) 이니셜 원형 구조 재사용.
     드롭다운 내부 레이아웃: cms/mobile/+layout.svelte "내 정보" 모달(.profile-*) 그대로 응용. */
  .topbar-profile {
    position: relative;
    flex-shrink: 0;
  }

  .topbar-avatar-btn {
    width: 44px;
    height: 44px;
    min-width: 44px;
    min-height: 44px;
    border-radius: 50%;
    background: rgba(85, 63, 224, 0.60);
    color: var(--cs-white);
    border: none;
    font-family: var(--font-en-display);
    font-size: 18px;
    font-weight: 700;
    text-transform: uppercase;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: filter 0.15s;
  }
  .topbar-avatar-btn:hover { filter: brightness(0.92); }

  .profile-dropdown-backdrop {
    position: fixed;
    inset: 0;
    z-index: 200;
    background: transparent;
  }

  .profile-dropdown {
    position: absolute;
    top: calc(100% + 12px);
    right: 0;
    z-index: 201;
    width: 312px;
    background: var(--cs-white);
    border-radius: var(--cms-radius-lg);
    box-shadow: 0 12px 32px rgba(16, 11, 50, 0.20);
    padding: 28px 24px 24px;
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
  }

  .profile-avatar-lg {
    width: 56px;
    height: 56px;
    border: none;
    border-radius: var(--radius-full);
    background: var(--cs-purple-pale);
    color: var(--cs-dark);
    font-family: var(--font-en-display);
    font-size: 22px;
    font-weight: 700;
    text-transform: uppercase;
    display: flex;
    align-items: center;
    justify-content: center;
    margin-bottom: 12px;
  }
  .profile-avatar-clickable {
    cursor: pointer;
    transition: filter 0.15s;
  }
  .profile-avatar-clickable:hover { filter: brightness(0.94); }

  .profile-name {
    font: var(--text-pc-title-16);
    color: var(--cs-text);
    margin: 0 0 6px;
  }

  .profile-email {
    font: var(--text-pc-script-12);
    color: var(--cs-text-mid);
    margin: 0 0 10px;
    word-break: break-all;
  }

  .role-tag {
    display: inline-block;
    font: var(--text-pc-script-12);
    font-weight: 700;
    padding: 4px 12px;
    border-radius: var(--radius-full);
    margin-bottom: 10px;
  }
  .role-tag.role-superadmin { background: rgba(59,47,138,0.12); color: var(--cs-purple); }
  .role-tag.role-manager    { background: rgba(16,11,50,0.07);  color: var(--cs-text-dark); }
  .role-tag.role-partner    { background: rgba(255,69,0,0.08);  color: var(--cs-orange); }

  .profile-info-row {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 14px;
    background: var(--cs-surface-gray);
    border-radius: var(--cms-radius-sm);
    margin-bottom: 20px;
  }
  .profile-info-label { font: var(--text-pc-script-12); color: var(--cs-text-mid); }
  .profile-info-value { font: var(--text-pc-body-14); color: var(--cs-text); }

  .profile-logout-btn {
    width: 100%;
    height: 44px;
    background: var(--cs-red-badge);
    color: var(--cs-white);
    border: none;
    border-radius: var(--radius-lg);
    font-weight: 700;
    cursor: pointer;
    transition: opacity 0.15s;
  }
  .profile-logout-btn:hover { opacity: 0.85; }

  /* ─── 서브 탭바 — 중앙 정렬 ─── */
  .cms-subtabbar {
    flex-shrink: 0;
    background: transparent;
    display: flex;
    justify-content: center;          /* 중앙 정렬 */
    gap: 4px;
    padding: 10px 16px 6px;
  }

  .sub-tab {
    display: flex;
    align-items: center;
    padding: 6px 20px;
    border-radius: var(--radius-md);
    color: var(--cs-text-mid);
    text-decoration: none;
    font: var(--text-pc-title-18);
    background: transparent;
    white-space: nowrap;
    min-height: 34px;
    transition: background 0.15s, color 0.15s;
  }
  .sub-tab:hover  { background: rgba(59, 47, 138, 0.08); color: var(--cs-text); }
  .sub-tab.active { background: var(--cs-white); color: var(--cs-purple); }

  /* ─── 네비게이션 로딩 오버레이 ─── */
  .nav-loading-overlay {
    position: fixed;
    inset: 0;
    z-index: 9999;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 28px;
    background: rgba(16, 11, 50, 0.78);
    backdrop-filter: blur(3px);
    animation: overlay-in 0.18s ease-out;
  }

  .nav-loading-logo {
    width: 120px;
    animation: logo-pulse 1.8s ease-in-out infinite;
  }

  .nav-loading-dots {
    display: flex;
    gap: 8px;
    align-items: center;
  }

  .nav-loading-dots span {
    display: block;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--cs-orange);
    animation: dot-bounce 1.2s ease-in-out infinite;
  }

  .nav-loading-dots span:nth-child(2) { animation-delay: 0.18s; }
  .nav-loading-dots span:nth-child(3) { animation-delay: 0.36s; }

  @keyframes overlay-in {
    from { opacity: 0; }
    to   { opacity: 1; }
  }

  @keyframes logo-pulse {
    0%, 100% { opacity: 1;   transform: scale(1); }
    50%       { opacity: 0.6; transform: scale(0.92); }
  }

  @keyframes dot-bounce {
    0%, 80%, 100% { transform: translateY(0);   opacity: 0.35; }
    40%            { transform: translateY(-7px); opacity: 1; }
  }


  /* ─── 콘텐츠 ─── */
  .cms-main {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
  }
</style>
