<script lang="ts">
  /** 요금 대체 표기(입고예정·가격문의) 배지 — 금액 자리에 놓는다. 카드는 기본, 상품상세는 large */
  interface Props {
    label: string
    large?: boolean
  }
  let { label, large = false }: Props = $props()
</script>

<span class="price-mode-badge" class:large>{label}</span>

<style>
  .price-mode-badge {
    display: inline-flex;
    align-items: center;
    padding: 2px 10px;
    border-radius: var(--radius-full);
    background: var(--cs-purple-dark);
    color: var(--cs-white);
    font: 700 12px/20px var(--font-kr);
    white-space: nowrap;
  }
  .price-mode-badge.large { padding: 4px 14px; font: var(--text-m-script-14B); }
  @media (min-width: 641px) {
    .price-mode-badge { padding: 3px 12px; font: 700 14px/22px var(--font-kr); }
    .price-mode-badge.large { padding: 4px 18px; font: var(--text-pc-title-16); }
  }
</style>
