<script lang="ts">
  import CmsDashboardGantt from './CmsDashboardGantt.svelte'
  import CmsDashboardSubscriptions from './CmsDashboardSubscriptions.svelte'
  import CmsDashboardTodayStats from './CmsDashboardTodayStats.svelte'
  import CmsDashboardConsultCards from './CmsDashboardConsultCards.svelte'
  import type { SubRow } from './CmsDashboardSubscriptions.svelte'
  import type { RentalListRow } from '../../../../routes/cms/reservation/+page.server'
  import type { ChatSession } from '$lib/types/chat'
  import CmsHomeTabBar from './CmsHomeTabBar.svelte'
  import { page } from '$app/state'

  interface TopCannedResponse {
    canned_response_id: string
    title: string
    category: string | null
    reply_count: number
  }

  interface DashboardData {
    cmsRole: string | null
    securityBadge?: { kind: 'risk' | 'signal'; count: number } | null
    ganttWindow: { from: string; to: string; rows: RentalListRow[] }
    subscriptionData: { easy: SubRow[]; pop: SubRow[]; crazy: SubRow[] }
    todayStats: Record<string, number> | null
    couponToday: { issued: number; used: number }
    chatSessions: ChatSession[]
    topCannedResponses: TopCannedResponse[]
  }

  interface Props { data: DashboardData }
  let { data }: Props = $props()

  const VALID_TABS = ['gantt', 'consult', 'subscription', 'today'] as const
  type TabId = (typeof VALID_TABS)[number]
  const requested = page.url.searchParams.get('tab')
  let activeTab = $state<TabId>(VALID_TABS.find((t) => t === requested) ?? 'gantt')
</script>

<div class="dashboard-wrap">
  <CmsHomeTabBar active={activeTab} cmsRole={data.cmsRole} securityBadge={data.securityBadge} onselect={(id) => (activeTab = id)} />

  {#if activeTab === 'gantt'}
    <CmsDashboardGantt initial={data.ganttWindow} cmsRole={data.cmsRole} />
  {:else if activeTab === 'consult'}
    <CmsDashboardConsultCards initialSessions={data.chatSessions} topCannedResponses={data.topCannedResponses} />
  {:else if activeTab === 'subscription'}
    <CmsDashboardSubscriptions buckets={data.subscriptionData} />
  {:else if activeTab === 'today'}
    <CmsDashboardTodayStats stats={data.todayStats} coupon={data.couponToday} />
  {/if}
</div>

<style>
  /* CMS 표준: overflow-y: auto + min-width: 1280px (cms-uiux.md GATE C) */
  .dashboard-wrap {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    min-width: 1280px;
    padding: 20px 24px 32px;
    display: flex;
    flex-direction: column;
  }

</style>
