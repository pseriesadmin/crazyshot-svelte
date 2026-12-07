<script lang="ts">
  import type { UserCouponCard } from '$lib/server/account/loadUserCoupons'

  interface Props {
    coupons: UserCouponCard[]
  }

  let { coupons }: Props = $props()

  let activeTab = $state<'usable' | 'used'>('usable')
  const visibleCoupons = $derived(coupons.filter((c) => c.status === activeTab))

  function formatValidUntil(iso: string | null): string {
    if (!iso) return '상시'
    const d = new Date(iso)
    return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}까지`
  }
</script>

<div class="flex flex-col gap-[10px] w-full md:max-w-[640px] md:mx-auto">
  <div class="bg-white rounded-tl-[30px] rounded-tr-[30px] w-full">
    <div class="flex flex-col gap-[20px] px-[25px] py-[40px]">

      <div class="flex flex-col gap-[10px]">
        <p class="font-['Noto_Sans_KR',sans-serif] font-medium text-[16px] text-[#444] tracking-[-0.5px] leading-[1.6]">
          쿠폰
        </p>
        <p class="font-['Noto_Sans_KR',sans-serif] font-medium text-[12px] text-[#aaa] tracking-[-0.5px] leading-[1.6]">
          나의 보유 쿠폰
        </p>
      </div>

      <div class="coupon-tab-nav" role="tablist" aria-label="쿠폰 목록">
        <button type="button" class="coupon-tab" class:active={activeTab === 'usable'} role="tab" aria-selected={activeTab === 'usable'} onclick={() => (activeTab = 'usable')}>보유</button>
        <button type="button" class="coupon-tab" class:active={activeTab === 'used'} role="tab" aria-selected={activeTab === 'used'} onclick={() => (activeTab = 'used')}>사용</button>
      </div>

      {#each visibleCoupons as coupon (coupon.id)}
        <div class="bg-[#f6f6f6] rounded-[20px] px-[20px] py-[15px] flex items-center justify-between">
          <div class="flex flex-col gap-[6px]">
            <p class="font-['Noto_Sans_KR',sans-serif] font-medium text-[12px] text-[#aaa] tracking-[-0.5px] leading-[1.6]">
              {formatValidUntil(coupon.validUntil)}
            </p>
            <p class="font-['Noto_Sans_KR',sans-serif] font-bold text-[14px] text-[#100b32] tracking-[-0.5px] leading-[1.6]">
              {coupon.label}
            </p>
            {#if coupon.minPurchaseAmount > 0}
              <p class="font-['Noto_Sans_KR',sans-serif] font-medium text-[12px] text-[#444] tracking-[-0.5px] leading-[1.6]">
                {coupon.minPurchaseAmount.toLocaleString('ko-KR')}원 이상 구매 시
              </p>
            {/if}
            {#if coupon.redeemedCode}
              <p class="font-['Noto_Sans_KR',sans-serif] font-medium text-[12px] text-[#444] tracking-[-0.5px] leading-[1.6]">
                발급된 코드: {coupon.redeemedCode}
              </p>
            {/if}
          </div>
          <span class="font-['Noto_Sans_KR',sans-serif] font-medium text-[12px] text-[#444] bg-white rounded-[20px] px-[12px] py-[6px] tracking-[-0.5px] shrink-0">
            {coupon.statusLabel}
          </span>
        </div>
      {:else}
        <p class="font-['Noto_Sans_KR',sans-serif] font-medium text-[13px] text-[#aaa] tracking-[-0.3px] leading-[1.6] py-[10px]">
          {activeTab === 'usable' ? '보유한 쿠폰이 없습니다.' : '사용한 쿠폰이 없습니다.'}
        </p>
      {/each}

    </div>
  </div>
</div>

<style>
  /* 밑줄 탭 — 개인정보의 증명서 탭(.doc-tab-title)과 같은 모양 */
  .coupon-tab-nav { display: flex; align-items: center; gap: 20px; }
  .coupon-tab {
    background: none;
    border: none;
    border-bottom: 2px solid transparent;
    padding: 0 0 8px;
    margin: 0;
    min-height: 44px;
    min-width: 44px;
    cursor: pointer;
    font-family: 'Noto Sans KR', sans-serif;
    font-weight: 600;
    font-size: 16px;
    letter-spacing: -0.5px;
    line-height: 1.6;
    color: var(--cs-text-light, #aaa);
  }
  .coupon-tab.active { color: #444; border-bottom-color: #444; }
</style>
