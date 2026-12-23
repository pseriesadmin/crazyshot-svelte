<script lang="ts">
  // '홍보/슬롯 현황' 탭의 상품상세 배너 카드 — 같은 탭의 슬롯 카드와 같은 배치.
  import { tick } from 'svelte'
  import { enhance } from '$app/forms'
  import CmsDeleteButton from '$lib/components/cms/CmsDeleteButton.svelte'
  import CmsDragList from '$lib/components/cms/CmsDragList.svelte'
  import ProductDetailBannerModal from './ProductDetailBannerModal.svelte'
  import type { DetailBannerSettings, ProductDetailBanner } from '$lib/utils/productDetailBanner'

  /** undefined = 아직 안 읽음(탭 전환 중), null = 조회 실패 */
  interface Props { settings: DetailBannerSettings | null | undefined }
  let { settings }: Props = $props()

  let items = $state<ProductDetailBanner[]>([])
  $effect(() => { items = [...(settings?.items ?? [])] })

  /** undefined = 닫힘, null = 새 배너 */
  let editing = $state<ProductDetailBanner | null | undefined>(undefined)

  let orderForm = $state<HTMLFormElement | null>(null)
  async function saveOrder(): Promise<void> {
    await tick()
    orderForm?.requestSubmit()
  }
</script>

<div class="slot-card">
  <div class="head">
    <div>
      <p class="slot-label">상품상세 배너</p>
      <p class="slot-key-tag">product_detail{settings && settings.items.length > 0 ? ` · ${settings.mode === 'fixed' ? '고정' : '랜덤'} 노출` : ''}</p>
    </div>
    {#if settings}
      <button type="button" class="add-btn" aria-label="배너 추가" onclick={() => (editing = null)}>+</button>
    {/if}
  </div>

  {#if settings === undefined}
    <p class="empty-msg">불러오는 중…</p>
  {:else if !settings}
    <p class="empty-msg">배너 설정을 불러오지 못했어요.</p>
  {:else if items.length === 0}
    <p class="empty-msg">등록된 배너 없음</p>
  {:else}
    <form
      bind:this={orderForm}
      method="POST"
      action="?/reorderDetailBanner"
      use:enhance={() => async ({ result, update }) => {
        // 저장에 실패하면 화면 순서도 저장돼 있는 순서로 되돌린다
        if (result.type !== 'success') items = [...(settings?.items ?? [])]
        await update()
      }}
    >
      {#each items as b (b.id)}<input type="hidden" name="ids" value={b.id} />{/each}
    </form>
    <CmsDragList bind:items itemKey={(b) => b.id} onreorder={saveOrder}>
      {#snippet renderItem(b)}
        <div class="item" class:inactive={!b.is_active}>
          <button type="button" class="item-main" onclick={() => (editing = b)} aria-label="{b.name} 배너설정">
            {#if b.type === 'image'}
              <img class="thumb" src={b.image_url} alt="" loading="lazy" />
            {:else}
              <span class="thumb thumb--text" style="background:{b.bg_color};color:{b.text_color}">{b.text}</span>
            {/if}
            <span class="info">
              <span class="name">{b.name}</span>
              <span class="meta">{b.type === 'image' ? '이미지형' : '텍스트형'} · {b.is_active ? '노출 중' : '비활성'}</span>
            </span>
          </button>
          <form method="POST" action="?/toggleDetailBanner" use:enhance>
            <input type="hidden" name="id" value={b.id} />
            <button type="submit" class="toggle-btn">{b.is_active ? '숨김' : '노출'}</button>
          </form>
          <CmsDeleteButton action="?/deleteDetailBanner" id={b.id} />
        </div>
      {/snippet}
    </CmsDragList>
  {/if}
</div>

{#if editing !== undefined && settings}
  {#key editing?.id ?? 'new'}
    <ProductDetailBannerModal banner={editing} mode={settings.mode} onclose={() => (editing = undefined)} />
  {/key}
{/if}

<style>
  .slot-card { background: var(--cs-white); border-radius: var(--cms-radius-md); padding: 20px; overflow: hidden; }
  .head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
  .slot-label { font: var(--text-pc-body-14); color: var(--cs-text); margin: 0 0 4px; }
  .slot-key-tag { font: var(--text-pc-script-12); color: var(--cs-text-light); margin: 0 0 16px; }
  .add-btn { width: 36px; height: 36px; flex-shrink: 0; border: none; border-radius: var(--radius-sm); background: var(--cs-lilac); color: var(--cs-text-mid); font: var(--text-pc-title-16); cursor: pointer; transition: background 0.12s; }
  .add-btn:hover { background: var(--cs-purple-op10); }
  .empty-msg { font: var(--text-pc-script-12); color: var(--cs-text-light); margin: 0; padding: 24px 0; text-align: center; }
  .slot-card :global(.drag-list) { gap: 10px; }
  .item { display: flex; align-items: center; gap: 6px; flex: 1; min-width: 0; padding: 10px; border-radius: var(--cms-radius-sm); background: var(--cs-surface-gray); }
  .item.inactive { opacity: 0.5; }
  .item-main { display: flex; align-items: center; gap: 12px; flex: 1; min-width: 0; padding: 0; border: none; background: none; color: inherit; text-align: left; cursor: pointer; }
  .thumb { width: 80px; height: 48px; flex-shrink: 0; border-radius: var(--radius-sm); object-fit: cover; }
  .thumb--text { display: block; overflow: hidden; padding: 0 6px; font: var(--text-pc-script-12); line-height: 48px; white-space: nowrap; text-overflow: ellipsis; text-align: center; }
  .info { display: flex; flex-direction: column; min-width: 0; }
  .name { font: var(--text-pc-body-14); color: var(--cs-text); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .meta { font: var(--text-pc-script-12); color: var(--cs-text-mid); }
  /* 같은 탭의 다른 슬롯 카드 '숨김/노출' 버튼과 동일 규격 */
  .toggle-btn { width: 64px; height: 30px; border: 1.5px solid var(--cs-purple); border-radius: var(--radius-sm); background: transparent; color: var(--cs-purple); font: var(--text-pc-script-12); cursor: pointer; transition: background 0.15s; }
  .toggle-btn:hover { background: rgba(59,47,138,0.06); }
</style>
