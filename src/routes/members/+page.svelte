<script lang="ts">
  import MembersHero from '$lib/components/members/MembersHero.svelte'
  import PricingCards from '$lib/components/members/PricingCards.svelte'
  import FeaturesTable from '$lib/components/members/FeaturesTable.svelte'
  import CommonBenefits from '$lib/components/members/CommonBenefits.svelte'
  import BottomTabBar from '$lib/components/common/BottomTabBar.svelte'
  import MembersHeroBannerModal from '$lib/components/members/admin/MembersHeroBannerModal.svelte'
  import MembersBenefitsPhotosModal from '$lib/components/members/admin/MembersBenefitsPhotosModal.svelte'
  import { MEMBERS_PAGE_TITLE, MEMBERS_META_DESCRIPTION } from '$lib/utils/pageMeta'
  import SeoHead from '$lib/components/common/SeoHead.svelte'
  import type { PageData } from './$types'

  interface Props { data: PageData }
  let { data }: Props = $props()

  let selectedPlanId = $state<number | null>(data.plans[0]?.id ?? null)
  let showHeroBannerModal = $state(false)
  let showBenefitsPhotosModal = $state(false)

  $effect(() => {
    if (!data.plans.some((p) => p.id === selectedPlanId)) {
      selectedPlanId = data.plans[0]?.id ?? null
    }
  })

  function handleSelectPlan(id: number): void {
    selectedPlanId = id
  }
</script>

<SeoHead title={MEMBERS_PAGE_TITLE} description={MEMBERS_META_DESCRIPTION} path="/members" />

<svelte:head>
  <title>{MEMBERS_PAGE_TITLE}</title>
  <meta name="description" content={MEMBERS_META_DESCRIPTION} />
</svelte:head>

<div class="members-page">
  <MembersHero
    imageUrl={data.heroBannerUrl}
    isCms={data.isCms}
    onEditBanner={() => (showHeroBannerModal = true)}
  />

  <div class="pc-content-wrap">
    <section class="pc-section" id="pricing" aria-label="멤버십 플랜">
      <PricingCards plans={data.plans} {selectedPlanId} onselect={handleSelectPlan} />
    </section>

    <section class="pc-section" aria-label="플랜 혜택 비교">
      <FeaturesTable plans={data.plans} {selectedPlanId} onselect={handleSelectPlan} />
    </section>

    <section class="pc-section" aria-label="K-트레일 혜택">
      <CommonBenefits
        policyItems={data.policyItems}
        serviceInfo={data.serviceInfo}
        photos={data.benefitsPhotos}
        isCms={data.isCms}
        onEditPhotos={() => (showBenefitsPhotosModal = true)}
      />
    </section>
  </div>
</div>

{#if showBenefitsPhotosModal && data.isCms}
  <MembersBenefitsPhotosModal
    initial={data.benefitsPhotos}
    onclose={() => (showBenefitsPhotosModal = false)}
  />
{/if}

{#if showHeroBannerModal}
  <MembersHeroBannerModal
    initialImages={data.heroBannerImages}
    initialMode={data.heroBannerMode}
    initialMainCopy={data.heroBannerMainCopy}
    initialSubCopy={data.heroBannerSubCopy}
    onclose={() => (showHeroBannerModal = false)}
  />
{/if}

<BottomTabBar />

<style>
  .members-page {
    background: var(--cs-lilac);
    width: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    min-height: 100dvh; /* 100vh 툴바 재계산 잔떨림 방지 — 되돌리지 말 것(front-uiux §19) */
    /* 하단 여백 없음 — 다크 푸터가 페이지 끝까지. 바텀탭은 fixed 오버레이(스크롤 다운 시 숨김)라 여백 불필요 */
    padding-bottom: 0;
  }

  /* Mobile: 섹션 간격 없이 연속 배치 */
  .pc-content-wrap {
    width: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
  }

  .pc-section {
    width: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
  }

  @media (min-width: 1024px) {
    /* PC: 상단 여백은 공통 토큰(--layout-pc-gnb-offset) 사용 — 구 220px(GNB 120 + gap 100) 폐기(2026-10-01) */
    .members-page {
      /* 헬프 .help-main과 동일 규격: 상단 공통 토큰 · 좌우 24px · 하단 32px (콘텐츠 폭 1240px) */
      padding: var(--layout-pc-gnb-offset) 24px 32px;
      gap: 50px;
    }

    .pc-content-wrap {
      gap: 150px;
    }
  }
</style>
