<script lang="ts">
  // "홈 화면에 추가" 배너 — iOS 16.4+ Safari는 standalone(홈 화면 설치) 웹앱에서만 Web Push를
  // 허용한다(service-operations.md §15). iOS는 설치창을 띄울 방법이 없어 순서를 안내하고,
  // 안드로이드는 배너를 누르면 브라우저 설치창을 띄운다.
  import { browser } from '$app/environment'
  import { shouldShowIosAddToHomeScreenBanner, dismissIosAddToHomeScreenBanner } from '$lib/utils/iosPwa'
  import { canOfferAndroidInstall, onAndroidInstallChange, promptAndroidInstall } from '$lib/utils/androidInstall'

  let mode = $state<'ios' | 'android' | null>(null)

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
    // 설치창 호출이 실패해도 배너는 내려가고, 브라우저 메뉴로는 계속 설치할 수 있다
    void promptAndroidInstall().catch(() => {})
  }
</script>

{#snippet appIcon()}
  <img src="/app-icons/icon-192.png" alt="크레이지샷" class="a2hs-icon" width="40" height="40" />
{/snippet}

{#if mode}
  <div class="a2hs-banner" role="dialog" aria-label="홈 화면에 추가 안내">
    <button type="button" class="a2hs-close" onclick={handleDismiss} aria-label="닫기">✕</button>
    {#if mode === 'android'}
      <button type="button" class="a2hs-body a2hs-install" onclick={handleInstall}>
        {@render appIcon()}
        <span class="a2hs-text">
          <span class="a2hs-title">앱으로 알림 받기</span>
          <span class="a2hs-step">눌러서 앱 설치</span>
        </span>
      </button>
    {:else}
      <div class="a2hs-body">
        {@render appIcon()}
        <div class="a2hs-text">
          <p class="a2hs-title">앱으로 알림 받기</p>
          <p class="a2hs-step">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M12 3v12M12 3l-4 4M12 3l4 4" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
              <path d="M5 12v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
            공유 → 홈 화면에 추가
          </p>
        </div>
      </div>
    {/if}
  </div>
{/if}

<style>
  .a2hs-banner {
    position: fixed;
    left: var(--spacing-3);
    right: var(--spacing-3);
    bottom: calc(78px + env(safe-area-inset-bottom, 0px));
    z-index: 60;
    max-width: 420px;
    margin: 0 auto;
    background: var(--cs-white);
    border-radius: var(--radius-lg);
    box-shadow: 0 4px 20px rgba(16, 11, 50, 0.18);
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    padding: var(--spacing-3) var(--spacing-1);
    animation: a2hs-slide-up 0.3s ease-out;
  }

  @keyframes a2hs-slide-up {
    from { transform: translateY(16px); opacity: 0; }
    to   { transform: translateY(0);    opacity: 1; }
  }

  .a2hs-close {
    /* 2026-10-09(Stephen 지시): 우하단 공통 플로팅 아이콘 메뉴와 터치가 겹쳐 닫기 버튼을 좌측에 둔다 */
    width: 44px;
    height: 44px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    border: none;
    border-radius: var(--radius-full);
    color: var(--cs-text-mid);
    font-size: 16px;
    cursor: pointer;
  }
  .a2hs-close:hover,
  .a2hs-close:active { background: var(--cs-lilac); color: var(--cs-text); }

  .a2hs-icon {
    width: 40px;
    height: 40px;
    border-radius: var(--radius-md);
    flex-shrink: 0;
  }

  .a2hs-body {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    flex: 1;
    min-width: 0;
  }

  .a2hs-install {
    min-height: 44px;
    padding: 0;
    background: transparent;
    border: none;
    border-radius: var(--radius-md);
    text-align: left;
    cursor: pointer;
  }
  .a2hs-install:hover,
  .a2hs-install:active { background: var(--cs-lilac); }

  .a2hs-text { display: block; min-width: 0; }

  .a2hs-title {
    display: block;
    font: var(--text-m-body-16B);
    color: var(--cs-text);
    margin: 0;
  }

  .a2hs-step {
    display: flex;
    align-items: center;
    gap: 4px;
    margin: 0;
    font: var(--text-m-script-14B);
    color: var(--cs-purple);
    white-space: nowrap;
  }

  /* 좁은 화면: 우하단 플로팅 버튼이 글자를 가리지 않게 앱 아이콘을 뺀다 */
  @media (max-width: 359px) {
    .a2hs-icon { display: none; }
  }
</style>
