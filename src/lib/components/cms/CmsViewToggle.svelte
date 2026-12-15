<script lang="ts">
  // 목록 보기 방식 전환(목록보기 / 썸네일형 병렬보기) — 모바일 CMS 상품 목록의 토글과 같은 규격.
  // 프로모션 영역의 카드 목록(배너 목록·배지 목록·배지타입 목록)이 같은 선택을 공유하도록 세션에 저장한다.
  import { browser } from '$app/environment'
  import { onMount } from 'svelte'

  type ViewMode = 'list' | 'grid'
  interface Props {
    value?: ViewMode
  }
  let { value = $bindable('list') }: Props = $props()

  const KEY = 'cms-promo-view-mode'
  let ready = $state(false)
  onMount(() => {
    if (sessionStorage.getItem(KEY) === 'grid') value = 'grid'
    ready = true
  })
  $effect(() => {
    if (browser && ready) sessionStorage.setItem(KEY, value)
  })
</script>

<div class="view-group" role="group" aria-label="보기 방식 선택">
  <button type="button" class="view-btn" onclick={() => (value = 'list')} aria-pressed={value === 'list'} aria-label="목록보기" title="목록보기">
    <svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 30 30" fill="none" aria-hidden="true">
      <rect x="0" y="0" width="30" height="30" rx="10" fill={value === 'list' ? '#C1BBEC' : '#F6F6F6'}/>
      <path d="M10 12H20.5M10 18.7778H16.5" stroke={value === 'list' ? '#3B2F8A' : '#AAAAAA'} stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
  </button>
  <button type="button" class="view-btn" onclick={() => (value = 'grid')} aria-pressed={value === 'grid'} aria-label="썸네일형 병렬보기" title="썸네일형 병렬보기">
    <svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 30 30" fill="none" aria-hidden="true">
      <rect x="0" y="0" width="30" height="30" rx="10" fill={value === 'grid' ? '#C1BBEC' : '#F6F6F6'}/>
      <rect x="6" y="11" width="8" height="8" rx="2.5" fill={value === 'grid' ? '#3B2F8A' : '#AAAAAA'}/>
      <rect x="16" y="11" width="8" height="8" rx="2.5" fill={value === 'grid' ? '#3B2F8A' : '#AAAAAA'}/>
    </svg>
  </button>
</div>

<style>
  .view-group { display: flex; align-items: center; gap: 12px; }
  .view-btn { display: flex; align-items: center; background: transparent; border: none; padding: 0; cursor: pointer; line-height: 0; }
</style>
