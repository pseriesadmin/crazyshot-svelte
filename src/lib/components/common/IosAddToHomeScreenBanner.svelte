<script lang="ts">
  // iOS Safari 전용 "홈 화면에 추가" 안내 배너 — iOS 16.4+ Safari는 standalone(홈 화면 설치)
  // 웹앱에서만 Web Push를 허용하는 플랫폼 제약이 있어(service-operations.md §15), 안드로이드의
  // 네이티브 설치 유도(beforeinstallprompt)가 없는 iOS에서 이를 대신 안내한다.
  import { browser } from '$app/environment'
  import { shouldShowIosAddToHomeScreenBanner, dismissIosAddToHomeScreenBanner } from '$lib/utils/iosPwa'

  let visible = $state(false)

  $effect(() => {
    if (!browser) return
    // 배너가 첫 화면부터 뜨면 방해가 커서 약간의 딜레이 후 노출
    const timer = window.setTimeout(() => {
      visible = shouldShowIosAddToHomeScreenBanner()
    }, 2000)
    return () => window.clearTimeout(timer)
  })

  function handleDismiss() {
    dismissIosAddToHomeScreenBanner()
    visible = false
  }
</script>

{#if visible}
  <div class="a2hs-banner" role="dialog" aria-label="홈 화면에 추가 안내">
    <button type="button" class="a2hs-close" onclick={handleDismiss} aria-label="닫기">✕</button>
    <img src="/app-icons/icon-192.png" alt="크레이지샷" class="a2hs-icon" width="40" height="40" />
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

  .a2hs-text { min-width: 0; }

  .a2hs-title {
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
