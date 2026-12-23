<script lang="ts">
  /**
   * ImageLink — 본문 사진에 링크가 있으면 새 탭 링크로 감싸고, 없으면 사진만 그대로 그린다.
   * display:contents 라 링크가 자리를 차지하지 않아 각 화면의 사진 배치(콜라주·슬라이드)가 바뀌지 않는다.
   */
  import type { Snippet } from 'svelte'
  import { safeLinkUrl } from '$lib/types/content-editor'

  interface Props {
    href?: string
    label?: string
    children: Snippet
  }

  let { href, label = '', children }: Props = $props()

  let url = $derived(safeLinkUrl(href))
</script>

{#if url}
  <a class="image-link" href={url} target="_blank" rel="noopener noreferrer nofollow ugc" aria-label={label || url}>{@render children()}</a>
{:else}
  {@render children()}
{/if}

<style>
  .image-link { display: contents; cursor: pointer; }
</style>
