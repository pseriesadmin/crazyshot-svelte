<script lang="ts">
  // 상품상세 배너 띠 — 상품설명 영역 폭 100%, 높이 PC 60px · 모바일 48px
  import { opensInNewTab, type ProductDetailBanner } from '$lib/utils/productDetailBanner'

  interface Props { banner: ProductDetailBanner }
  let { banner }: Props = $props()

  const newTab = $derived(opensInNewTab(banner))
</script>

<svelte:element
  this={banner.link ? 'a' : 'div'}
  class="pdb"
  class:pdb--text={banner.type === 'text'}
  style={banner.type === 'text' ? `background:${banner.bg_color};color:${banner.text_color}` : undefined}
  href={banner.link || undefined}
  target={newTab ? '_blank' : undefined}
  rel={newTab ? 'noopener noreferrer' : undefined}
>
  {#if banner.type === 'image'}
    <picture>
      {#if banner.image_url_mobile}<source media="(max-width: 640px)" srcset={banner.image_url_mobile} />{/if}
      <img src={banner.image_url} alt={banner.name} loading="lazy" />
    </picture>
  {:else}
    {#if banner.icon_url && banner.icon_position === 'before'}<img class="pdb-icon" src={banner.icon_url} alt="" />{/if}
    <span>{banner.text}</span>
    {#if banner.icon_url && banner.icon_position === 'after'}<img class="pdb-icon" src={banner.icon_url} alt="" />{/if}
  {/if}
</svelte:element>

<style>
  .pdb { display: flex; width: 100%; height: 48px; min-height: 48px; margin-bottom: 30px; overflow: hidden; border-radius: var(--radius-sm); text-decoration: none; }
  .pdb picture { display: block; width: 100%; height: 100%; }
  .pdb picture img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .pdb-icon { height: 32px; width: auto; max-width: 80px; flex-shrink: 0; object-fit: contain; border-radius: var(--radius-sm); }
  .pdb--text { align-items: center; justify-content: center; gap: 8px; padding: 0 16px; font: var(--text-m-script-14B); }
  .pdb--text span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  @media (min-width: 641px) {
    .pdb { height: 60px; min-height: 60px; }
    .pdb--text { font: var(--text-pc-title-16); }
    .pdb-icon { height: 40px; max-width: 100px; }
  }
</style>
