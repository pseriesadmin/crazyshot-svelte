<script lang="ts">
  import { resolveWished, setWishOverride } from '$lib/stores/wishState.svelte'
  import ChevronIcon from '$lib/components/common/ChevronIcon.svelte'
  import ProductDPCard from '$lib/components/products/ProductDPCard.svelte'
  import type { CustomerBadge } from '$lib/types/badge'

  interface WishItem {
    wishlist_id: string
    product_id: string
    product_name: string
    category: string
    image_url: string
    slug: string
    price24h: number | null
    price12h: number | null
    wished_at: string
  }

  interface Props {
    priceModes?: Record<string, string>
    items?: WishItem[]
    totalCount?: number
    hideTitle?: boolean
    /** 상품별 배지(상품 id → 배지 목록) */
    badgeMap?: Record<string, CustomerBadge[]>
    /** 상품별 카드 노출 키워드(상품 id → 키워드 목록) */
    keywordMap?: Record<string, string[]>
  }

  let { priceModes = {}, items = [], totalCount = 0, hideTitle = false, badgeMap = {}, keywordMap = {} }: Props = $props()

  let localItems = $state([...items])
  let localCount = $state(totalCount)
  // 다른 화면에서 이번 접속 중 찜을 해제한 상품은 서버 목록(미리 받아 둔 옛 데이터 포함)에 남아 있어도 보이지 않게 한다
  const visibleItems = $derived(localItems.filter((i) => resolveWished(i.product_id, true)))

  $effect(() => {
    localItems = [...items]
    localCount = totalCount
  })

  async function handleWishToggle(productId: string | undefined) {
    if (!productId) return
    const res = await fetch('/api/wishlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ product_id: productId }),
    })
    if (!res.ok) return
    const data = await res.json() as { ok: boolean; action?: string }
    if (!data.ok) return

    if (data.action === 'removed') {
      setWishOverride(productId, false)
      localItems = localItems.filter(i => i.product_id !== productId)
      localCount = Math.max(0, localCount - 1)
    }
  }
</script>

<div class="relative shrink-0 w-full">
  <div class="flex flex-col items-start pt-[20px] px-[25px] relative size-full">

    <!-- 섹션 타이틀 — PC 호출부는 자체 헤더를 별도로 두므로 hideTitle로 중복 렌더 방지 -->
    {#if !hideTitle}
      <div class="section-header">
        <p class="section-title">관심가져봄</p>
        <div class="section-right">
          <p class="section-count">{Math.max(0, localCount - (localItems.length - visibleItems.length))}</p>
          <div class="chevron-wrap">
            <ChevronIcon size={8} color="var(--cs-text-dark)" />
          </div>
        </div>
      </div>
    {/if}

    <!-- 가로 스크롤 카드 목록 -->
    {#if visibleItems.length === 0}
      <div class="empty-wish">
        <p class="empty-wish-msg">관심 상품이 없습니다</p>
        <p class="empty-wish-sub">마음에 드는 상품에 하트를 눌러 보세요</p>
      </div>
    {:else}
      <div class="scroll-track">
        <div class="scroll-inner">
          {#each visibleItems as item (item.wishlist_id)}
            <ProductDPCard
              variant="scroll-s"
              id={item.product_id}
              name={item.product_name}
              category={item.category}
              imageUrl={item.image_url || '/placeholder.png'}
              price24h={item.price24h}
              price12h={item.price12h}
              priceMode={priceModes[item.product_id]}
              href={`/products/${item.slug}`}
              wished
              onWishToggle={handleWishToggle}
              badges={badgeMap[item.product_id] ?? []}
              cardKeywords={keywordMap[item.product_id] ?? []}
            />
          {/each}
        </div>
      </div>
    {/if}

  </div>
</div>

<style>
  .section-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    padding: 30px 0;
  }
  .section-title {
    font: var(--text-m-title-21);
    letter-spacing: -0.3px;
    color: var(--cs-text-dark);
  }
  .section-right {
    display: flex;
    align-items: center;
    gap: 20px;
  }
  .section-count {
    font-family: var(--font-kr);
    font-size: 16px;
    font-weight: 500;
    letter-spacing: -0.5px;
    color: var(--cs-text-dark);
    line-height: 1.6;
  }
  .chevron-wrap {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 12px;
    height: 6px;
    transform: rotate(90deg);
  }

  .scroll-track {
    overflow-x: auto;
    width: 100%;
    padding-bottom: 8px;
    scrollbar-width: none;
    -webkit-overflow-scrolling: touch;
  }
  .scroll-track::-webkit-scrollbar {
    display: none;
  }
  .scroll-inner {
    display: flex;
    gap: 20px;
    align-items: flex-start;
    width: max-content;
  }

  /* "관심가져봄" 상품 카드 크기(S 등급: 표준 ×0.7 — 모바일 122px / PC 203px·반경·찜 버튼)는 ProductDPCard 의 scroll-s 변형이 담당(기존 부모 :global 오버라이드 이식, 2026-11-05) */

  .empty-wish {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    width: 100%;
    padding: 40px 0 30px;
  }
  .empty-wish-msg {
    font-family: var(--font-kr);
    font-size: 15px;
    font-weight: 700;
    color: var(--cs-text);
  }
  .empty-wish-sub {
    font-family: var(--font-kr);
    font-size: 13px;
    color: var(--cs-text-mid);
  }
</style>
