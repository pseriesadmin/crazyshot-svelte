<script lang="ts">
  // ImageGroupCard — 이미지 묶음 썸네일 격자 + 공통 뷰어(MediaViewer) 슬라이드 보기 (2026-12-18)
  // 상담 채팅의 '이미지 묶음 대화카드'(MessageBubble)와 CMS 출고검수 카드·대화카드가 같은 모양을 쓰도록 분리한 공용 컴포넌트.
  // 사진 주소 서명(비공개 버킷)은 호출한 쪽 책임 — url 이 비어 있으면 로딩 칸(흰 면)을 보여 준다.
  import MediaViewer from '$lib/components/common/MediaViewer.svelte'
  import type { MediaViewerItem } from '$lib/types/media-viewer'

  export interface ImageGroupItem {
    key: string
    name: string
    /** 서명이 끝난 큰 이미지 주소 — 없으면 로딩 칸 */
    url: string | null
  }

  interface Props {
    images: ImageGroupItem[]
    /** 공통 뷰어 내려받기 허용(기본 false) */
    downloadable?: boolean
    /** 뷰어 제목 */
    title?: string
    /** 주면 각 썸네일 우상단에 ✕ 삭제 버튼을 보인다(등록 화면용 — 채팅 카드는 주지 않는다) */
    onremove?: (key: string) => void
  }

  let { images, downloadable = false, title = '이미지', onremove }: Props = $props()

  let viewerIndex = $state<number | null>(null)
  const viewerItems = $derived<MediaViewerItem[]>(
    images.map((g) => ({ url: g.url ?? '', name: g.name, type: 'image' as const }))
  )
</script>

<div class="group-grid" class:group-grid--2={images.length <= 2 || images.length === 4} role="group" aria-label="이미지 {images.length}장">
  {#each images as g, gi (g.key)}
    <div class="group-cell">
    <button type="button" class="group-thumb" onclick={() => (viewerIndex = gi)} aria-label="{g.name} 크게 보기 ({gi + 1}/{images.length})">
      {#if g.url}
        <img src={g.url} alt={g.name} class="group-thumb-img" loading="lazy" />
      {:else}
        <span class="group-thumb-loading" aria-label="이미지 로딩 중..."></span>
      {/if}
    </button>
    {#if onremove}
      <button type="button" class="group-remove" onclick={() => onremove?.(g.key)} aria-label="사진 삭제">✕</button>
    {/if}
    </div>
  {/each}
</div>

{#if viewerIndex !== null}
  <MediaViewer items={viewerItems} index={viewerIndex} {title} {downloadable} onclose={() => (viewerIndex = null)} />
{/if}

<style>
  /* 2·4장은 2열, 그 외는 3열 */
  .group-grid {
    display: grid;
    grid-template-columns: repeat(3, 88px);
    gap: 4px;
  }
  .group-grid--2 { grid-template-columns: repeat(2, 88px); }
  .group-cell { position: relative; width: 88px; height: 88px; }
  .group-remove { position: absolute; top: 4px; right: 4px; width: 24px; height: 24px; border: none; border-radius: 50%; background: rgba(16, 11, 50, 0.6); color: #fff; font-size: 12px; line-height: 1; cursor: pointer; }
  .group-remove:hover { background: var(--cs-red-badge); }
  .group-thumb {
    background: none;
    border: none;
    padding: 0;
    cursor: pointer;
    width: 88px;
    height: 88px;
    border-radius: var(--radius-sm);
    overflow: hidden;
    display: block;
  }
  .group-thumb-img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
    transition: opacity 0.15s;
  }
  .group-thumb:hover .group-thumb-img { opacity: 0.85; }
  .group-thumb-loading {
    display: block;
    width: 100%;
    height: 100%;
    background: var(--cs-white);
  }
</style>
