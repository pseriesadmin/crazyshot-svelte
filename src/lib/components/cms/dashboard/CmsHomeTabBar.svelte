<script lang="ts">
  // 홈 서브메뉴 탭 바 — 홈 대시보드(/cms)와 보안관제(/cms/set/security)가 같은 바를 공유한다.
  // onselect 가 있으면 버튼(같은 화면 안 전환), 없으면 /cms?tab=… 링크(다른 화면에서 홈으로 이동).
  import { hasSettingsAccess } from '$lib/utils/cmsPermissions'

  const HOME_TABS = [
    { id: 'gantt' as const,        label: '예약승인 및 대여 일정' },
    { id: 'consult' as const,      label: '상담목록카드 현황' },
    { id: 'subscription' as const, label: '정기구독 현황' },
    { id: 'today' as const,        label: '오늘 통계' },
  ]
  type HomeTabId = (typeof HOME_TABS)[number]['id']

  interface Props {
    active: HomeTabId | 'security'
    cmsRole: string | null
    securityBadge?: { kind: 'risk' | 'signal'; count: number } | null
    onselect?: (id: HomeTabId) => void
  }
  let { active, cmsRole, securityBadge = null, onselect }: Props = $props()
</script>

<div class="tab-bar">
  {#each HOME_TABS as tab}
    {#if onselect}
      <button class="tab-btn" class:tab-active={active === tab.id} onclick={() => onselect(tab.id)}>{tab.label}</button>
    {:else}
      <a class="tab-btn tab-plain" href="/cms?tab={tab.id}" data-sveltekit-preload-data="hover">{tab.label}</a>
    {/if}
  {/each}
  {#if hasSettingsAccess(cmsRole ?? '')}
      <a class="tab-btn tab-link" class:tab-active={active === 'security'}  href="/cms/set/security" data-sveltekit-preload-data="hover"><svg class="shield3d" viewBox="0 0 24 28" width="20" height="23" aria-hidden="true"><defs><linearGradient id="sh-face" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7a6df0"/><stop offset="1" stop-color="#3b2f8a"/></linearGradient><linearGradient id="sh-gloss" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".75"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient></defs><path d="M12 3 L22 7 V14 C22 20 17.5 24.5 12 26.5 C6.5 24.5 2 20 2 14 V7 Z" fill="#1f1760"/><path d="M12 1.5 L21 5 V12.5 C21 18.5 17 22.8 12 24.8 C7 22.8 3 18.5 3 12.5 V5 Z" fill="url(#sh-face)"/><path d="M12 1.5 L21 5 V9 C17 11 7 11 3 9 V5 Z" fill="url(#sh-gloss)"/><path d="M8 12.5 L11 15.5 L16.5 9.5" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>보안관제{#if securityBadge}<span class="tab-count" class:count-risk={securityBadge.kind === 'risk'} class:count-signal={securityBadge.kind === 'signal' && securityBadge.count > 0} aria-label="{securityBadge.kind === 'risk' ? '위험 등급' : '탐지된 징후'} {securityBadge.count}건 (최근 24시간)">{securityBadge.count}</span>{/if}</a>
  {/if}
</div>

<style>
  /* analytics 페이지 .tab-bar/.tab-btn 패턴과 동일 */
  .tab-bar {
    display: flex;
    justify-content: center; /* 공통 서브메뉴 탭바(+layout.svelte .cms-subtabbar)와 같은 중앙 정렬 */
    gap: 4px;
    margin-bottom: 20px;
  }

  .tab-btn {
    padding: 6px 20px;
    border: none;
    border-radius: var(--radius-md);
    background: transparent;
    color: var(--cs-text-mid);
    font: var(--text-pc-title-18);
    white-space: nowrap;
    cursor: pointer;
    min-height: 34px;
    transition: background 0.15s, color 0.15s;
  }
  /* 건수 배지 — 상담 세션 탭 배지와 같은 3D 알약(위 광택·아래 음영·겹친 두께·바닥 그림자), 숫자 전용 폰트 */
  .tab-count {
    --edge: color-mix(in srgb, var(--cs-purple) 45%, #ffffff);
    --edge-d: color-mix(in srgb, var(--cs-purple) 70%, #000000);
    position: absolute; top: -6px; right: -4px; z-index: 2; /* 탭 우측 상단 모서리에 붙는 숫자 배지 */
    min-width: 22px; height: 22px; padding: 0 6px; box-sizing: border-box;
    border-radius: var(--radius-full);
    display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;
    font: 700 12px/1 var(--font-en-d-din); font-variant-numeric: tabular-nums;
    background: var(--cs-lilac); color: var(--cs-purple);
    text-shadow: 0 1px 0 rgba(255, 255, 255, 0.8);
    transition: transform 0.32s cubic-bezier(0.34, 1.56, 0.64, 1);
    box-shadow:
      inset 0 4px 5px -2px rgba(255, 255, 255, 0.9),
      inset 0 -5px 6px -2px rgba(16, 11, 50, 0.28),
      0 1px 0 var(--edge), 0 2px 0 var(--edge), 0 3px 0 var(--edge-d),
      0 7px 7px -3px rgba(16, 11, 50, 0.35);
  }
  /* 위험 등급 = 빨강 / 탐지된 징후(위험 없음) = 노랑 / 0건 = 기본 연보라 */
  .tab-count.count-risk { --edge: #d92b2b; --edge-d: #a51d1d; background: var(--cs-red-badge); color: var(--cs-white); text-shadow: 0 1px 1px rgba(120, 10, 10, 0.5); }
  .tab-count.count-signal { --edge: #d98a06; --edge-d: #a86800; background: var(--cs-warning); color: var(--cs-white); text-shadow: 0 1px 1px rgba(110, 60, 0, 0.5); }
  .tab-link:hover .tab-count { transform: translateY(-2px); }
  @media (prefers-reduced-motion: reduce) { .tab-count { transition: none; } .tab-link:hover .tab-count { transform: none; } }
  .tab-link { position: relative; display: inline-flex; align-items: center; gap: 6px; text-decoration: none; perspective: 200px; }
  /* 입체 방패 — 그래프와 같은 방식(면 그라데이션 + 윗면 광택 + 바닥 그림자), 호버 시에만 살짝 기울며 떠오른다 */
  .shield3d { filter: drop-shadow(0 3px 2px rgba(16, 11, 50, 0.35)); transition: transform 0.32s cubic-bezier(0.34, 1.56, 0.64, 1); }
  .tab-link:hover .shield3d { transform: translateY(-2px); }
  @media (prefers-reduced-motion: reduce) { .shield3d { transition: none; } .tab-link:hover .shield3d { transform: none; } }
  .tab-btn:hover { background: rgba(59, 47, 138, 0.08); color: var(--cs-text); }
  .tab-btn.tab-active {
    background: var(--cs-white);
    color: var(--cs-purple);
  }

  .tab-plain { display: inline-flex; align-items: center; text-decoration: none; }
</style>
