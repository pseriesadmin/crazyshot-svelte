<script lang="ts">
  // "홈 화면에 추가" 배너 — iOS 16.4+ Safari는 standalone(홈 화면 설치) 웹앱에서만 Web Push를
  // 허용한다(service-operations.md §15). 처음 문구는 iOS·안드로이드 공통이다. 배너를 누르면
  // 안드로이드는 브라우저 설치창을 띄우고, iOS는 설치창 호출 수단이 없어 공유 메뉴 안내를 보여준다.
  import { browser } from '$app/environment'
  import { shouldShowIosAddToHomeScreenBanner, dismissIosAddToHomeScreenBanner } from '$lib/utils/iosPwa'
  import { canOfferAndroidInstall, onAndroidInstallChange, promptAndroidInstall } from '$lib/utils/androidInstall'

  let mode = $state<'ios' | 'android' | null>(null)
  let showIosGuide = $state(false)

  function refresh() {
    mode = shouldShowIosAddToHomeScreenBanner() ? 'ios' : canOfferAndroidInstall() ? 'android' : null
  }

  $effect(() => {
    if (!browser) return
    // 배너가 첫 화면부터 뜨면 방해가 커서 약간의 딜레이 후 노출
    let ready = false
    const timer = window.setTimeout(() => {
      ready = true
      refresh()
    }, 2000)
    // 설치 가능 신호는 딜레이 뒤에 올 수도 있다
    const unsubscribe = onAndroidInstallChange(() => {
      if (ready) refresh()
    })
    return () => {
      window.clearTimeout(timer)
      unsubscribe()
    }
  })

  function handleDismiss() {
    dismissIosAddToHomeScreenBanner()
    mode = null
  }

  function handleInstall() {
    if (mode === 'ios') { showIosGuide = true; return }
    // 설치창 호출이 실패해도 배너는 내려가고, 브라우저 메뉴로는 계속 설치할 수 있다
    void promptAndroidInstall().catch(() => {})
  }
</script>

{#snippet appIcon()}
  <img src="/app-icons/icon-192.png" alt="크레이지샷" class="a2hs-icon" width="95" height="95" />
{/snippet}

{#snippet subCopy()}
  {#if mode === 'ios' && showIosGuide}
    공유 버튼을 누른 뒤<br />'홈 화면에 추가'를 선택하세요.
  {:else}
    크레이지샷 웹앱 설치로 편리하게<br />대여알림을 확인하세요.
  {/if}
{/snippet}

{#if mode}
  <div class="a2hs-banner" role="dialog" aria-label="홈 화면에 추가 안내">
    <button type="button" class="a2hs-close" onclick={handleDismiss} aria-label="닫기">✕</button>
    <button type="button" class="a2hs-body a2hs-install" onclick={handleInstall}>
      {@render appIcon()}
      <span class="a2hs-text">
        <span class="a2hs-step" aria-live="polite">{@render subCopy()}</span>
        <span class="a2hs-title">홈화면 추가하기</span>
      </span>
    </button>
  </div>
{/if}

<style>
  /* 2026-12-03(Stephen 지시): 가로 띠 → 라운드 정사각 카드 */
  .a2hs-banner {
    position: fixed;
    left: 0;
    right: 0;
    bottom: calc(78px + env(safe-area-inset-bottom, 0px));
    z-index: 60;
    width: 240px;
    min-height: 240px;
    margin: 0 auto;
    background: var(--cs-lilac);
    border-radius: var(--radius-xl);
    box-shadow: 0 4px 20px rgba(16, 11, 50, 0.18);
    display: flex;
    flex-direction: column;
    padding: var(--spacing-2);
    animation: a2hs-slide-up 0.3s ease-out;
  }

  @keyframes a2hs-slide-up {
    from { transform: translateY(16px); opacity: 0; }
    to   { transform: translateY(0);    opacity: 1; }
  }

  .a2hs-close {
    /* 2026-10-09(Stephen 지시): 우하단 공통 플로팅 아이콘 메뉴와 터치가 겹쳐 닫기 버튼을 좌측에 둔다 */
    /* 2026-12-03(Stephen 지시): 카드 바깥 위 */
    position: absolute;
    left: 0;
    bottom: calc(100% + var(--spacing-1));
    width: 44px;
    height: 44px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    border: none;
    border-radius: var(--radius-full);
    color: var(--cs-white);
    /* 2026-12-04(검수): 원형 BG 없이도 밝은 배경에서 흰 ✕ 가 보이게 글자 그림자 */
    text-shadow: 0 0 3px var(--cs-dark), 0 0 6px var(--cs-dark);
    font-size: 16px;
    cursor: pointer;
  }
  .a2hs-close:hover,
  .a2hs-close:active { background: var(--cs-lilac); color: var(--cs-text); text-shadow: none; }

  .a2hs-icon {
    width: 95px;
    height: 95px;
    border-radius: var(--radius-lg);
    flex-shrink: 0;
  }

  .a2hs-body {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 19px; /* 2026-12-03(Stephen 지시): 아이콘↔글자 보이는 여백 약 30% 추가 */
    flex: 1;
    padding: 0;
    text-align: center;
  }

  .a2hs-install {
    background: transparent;
    border: none;
    border-radius: var(--radius-lg);
    cursor: pointer;
  }
  .a2hs-install:hover,
  .a2hs-install:active { background: var(--cs-white); }

  .a2hs-text { display: block; }

  .a2hs-title {
    display: block;
    width: 192px; /* 2026-12-03(Stephen 지시): 글자를 줄여도 바 가로폭 유지 */
    font: var(--text-m-script-14B);
    color: var(--cs-white);
    margin: 0 auto;
    padding: 4px 12px;
    background: var(--cs-purple-light);
    border-radius: var(--radius-full);
  }

  .a2hs-step {
    display: block;
    margin: 0 0 9px;
    font: var(--text-m-script-14);
    line-height: 150%; /* 2026-12-03(Stephen 지시): 행간 여백 50% 축소(200%→150%) */
    color: var(--cs-purple);
    word-break: keep-all;
  }
</style>
