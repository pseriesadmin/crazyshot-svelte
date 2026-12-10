<script lang="ts">
  // 모바일 현장앱 대여 상세 '주문정보' 탭 — 전자계약 "대여 장비내역"과 같은 목록·열(NO./Item Detail/Qty/Unit Price/Notes).
  // 목록은 계약서 발행에 쓰는 contract-data 응답의 '상품목록'을 그대로 써서 두 화면이 어긋나지 않는다.
  // 특약사항은 발행된 계약서의 특약을, 계약서가 아직 없으면 예약에 미리 등록한 특약을 보여 준다.
  // 이 API 들은 매니저 이상 전용이라 화면도 매니저 이상에게만 이 탭을 둔다.
  import type { ContractLineItem } from '$lib/types/contract-module'
  import { normalizeContractSpecs, type ContractSpecRow } from '$lib/utils/contractSpecs'

  interface MethodInfo { label: string; needsAddress: boolean }
  interface Props {
    reservationId: number
    contractId?: string | null
    userId?: string | null
    account?: string | null
    pickup?: MethodInfo | null
    dropoff?: MethodInfo | null
  }
  let { reservationId, contractId = null, userId = null, account = null, pickup = null, dropoff = null }: Props = $props()

  // 회원코드·주소는 목록과 따로 받는다 — 실패해도 상품 목록은 보이고 값만 '-' 로 남는다
  let memberCode = $state<string | null>(null)
  let pickupAddress = $state<string | null>(null)
  let returnAddress = $state<string | null>(null)

  $effect(() => {
    const uid = userId
    memberCode = null
    if (!uid) return
    const controller = new AbortController()
    fetch(`/api/cms/customers/${uid}/summary`, { signal: controller.signal })
      .then(async (res) => {
        if (res.ok) memberCode = ((await res.json()) as { member_code?: string | null } | null)?.member_code ?? null
      })
      .catch(() => {})
    return () => controller.abort()
  })

  $effect(() => {
    const id = reservationId
    pickupAddress = null
    returnAddress = null
    if (!pickup?.needsAddress && !dropoff?.needsAddress) return
    const controller = new AbortController()
    fetch(`/api/cms/reservations/${id}/request-notes`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) return
        const d = (await res.json()) as { pickup_address?: string | null; return_address?: string | null }
        pickupAddress = d.pickup_address ?? null
        returnAddress = d.return_address ?? null
      })
      .catch(() => {})
    return () => controller.abort()
  })

  let items = $state<ContractLineItem[]>([])
  let specs = $state<ContractSpecRow[]>([])
  let status = $state<'loading' | 'ready' | 'error'>('loading')
  let reloadKey = $state(0)

  interface ContractContent {
    specifications?: unknown
    html_document?: unknown
    canvas_document?: unknown
    spreadsheet_document?: unknown
    content_blocks?: unknown[] | null
  }

  async function loadSpecs(id: number, cid: string | null, signal: AbortSignal): Promise<ContractSpecRow[]> {
    if (cid) {
      const res = await fetch(`/api/cms/contracts/${cid}/content`, { signal })
      if (res.ok) {
        const c = (await res.json()) as ContractContent
        const issued = !!(c.html_document || c.canvas_document || c.spreadsheet_document || c.content_blocks?.length)
        if (issued) return normalizeContractSpecs(c.specifications)
      } else if (res.status !== 404) {
        throw new Error(String(res.status))
      }
    }
    const res = await fetch(`/api/cms/reservations/${id}/contract-specs`, { signal })
    if (!res.ok) throw new Error(String(res.status))
    return normalizeContractSpecs(((await res.json()) as { specifications?: unknown }).specifications)
  }

  async function loadItems(id: number, signal: AbortSignal): Promise<ContractLineItem[]> {
    const res = await fetch(`/api/cms/reservations/${id}/contract-data`, { signal })
    if (!res.ok) throw new Error(String(res.status))
    return ((await res.json()) as { 상품목록?: ContractLineItem[] }).상품목록 ?? []
  }

  $effect(() => {
    const id = reservationId
    const cid = contractId
    void reloadKey
    const controller = new AbortController()
    status = 'loading'
    Promise.all([loadItems(id, controller.signal), loadSpecs(id, cid, controller.signal)])
      .then(([nextItems, nextSpecs]) => {
        if (controller.signal.aborted) return
        items = nextItems
        specs = nextSpecs
        status = 'ready'
      })
      .catch(() => {
        if (!controller.signal.aborted) status = 'error'
      })
    return () => controller.abort()
  })
</script>

<div class="order-head">
  <p class="member">{account ?? '-'}<span class="member-code">{memberCode ?? '-'}</span></p>
  <div class="methods">
    {#if pickup}<span class="method-badge">수령 · {pickup.label}</span>{/if}
    {#if dropoff}<span class="method-badge">반납 · {dropoff.label}</span>{/if}
  </div>
  {#if pickup?.needsAddress}
    <p class="address"><span>수령 주소</span>{pickupAddress ?? '-'}</p>
  {/if}
  {#if dropoff?.needsAddress}
    <p class="address"><span>반납 주소</span>{returnAddress ?? '-'}</p>
  {/if}
</div>

{#if status === 'loading'}
  <p class="state">불러오는 중…</p>
{:else if status === 'error'}
  <button type="button" class="retry" onclick={() => (reloadKey += 1)}>불러오지 못했습니다. 다시 시도</button>
{:else if items.length === 0}
  <p class="state">상품 정보가 없습니다.</p>
{:else}
  <table class="order-items">
    <thead>
      <tr>
        <th class="col-no">NO.</th>
        <th>Item Detail</th>
        <th class="col-qty">Qty</th>
        <th class="col-price">Unit Price</th>
      </tr>
    </thead>
    {#each items as item, i (i)}
      <tbody class:sub={item.순번 === ''}>
        <tr>
          <td class="col-no num">{item.순번 ?? i + 1}</td>
          <td class="name">{item.상품명}</td>
          <td class="col-qty num">{item.수량}</td>
          <td class="col-price num">
            {#each item.금액.split(' / ') as price (price)}<span>{price}</span>{/each}
          </td>
        </tr>
        {#if item.비고 && item.비고 !== '-'}
          <tr class="note">
            <td></td>
            <td colspan="3">{item.비고}</td>
          </tr>
        {/if}
      </tbody>
    {/each}
  </table>
{/if}
{#if status === 'ready' && specs.length > 0}
  <section class="specs">
    <h4>특약사항</h4>
    <dl>
      {#each specs as spec, i (i)}
        <div>
          <dt>{spec.key}</dt>
          <dd>{spec.value}</dd>
        </div>
      {/each}
    </dl>
  </section>
{/if}

<style>
  .order-head { display: flex; flex-direction: column; gap: 8px; margin-bottom: 16px; }
  .order-head p { margin: 0; overflow-wrap: anywhere; }
  .member { display: flex; flex-wrap: wrap; gap: 2px 10px; font: var(--text-m-script-14B); color: var(--cs-text); }
  .member-code { font-family: var(--font-en-d-din), var(--font-kr); color: var(--cs-text-mid); }
  .methods { display: flex; flex-wrap: wrap; gap: 6px; }
  .method-badge {
    padding: 2px 8px;
    border-radius: var(--radius-sm);
    background: rgba(59, 47, 138, 0.08);
    color: var(--cs-purple);
    font: var(--text-m-script-12);
    font-weight: 700;
    line-height: 1.6;
  }
  .address { display: flex; gap: 10px; font: var(--text-m-script-14B); font-weight: 400; color: var(--cs-text); }
  .address span { flex-shrink: 0; color: var(--cs-text-mid); font-weight: 700; }
  .order-items { width: 100%; border-collapse: collapse; table-layout: fixed; }
  th {
    padding: 8px 4px;
    background: var(--cs-surface-gray);
    font: var(--text-pc-script-12);
    font-weight: 700;
    color: var(--cs-text-mid);
    text-align: center;
  }
  td {
    padding: 10px 4px;
    font: var(--text-m-script-14B);
    font-weight: 400;
    color: var(--cs-text);
    vertical-align: top;
    overflow-wrap: anywhere;
  }
  tbody { border-bottom: 1px solid var(--cs-lilac); }
  .col-no { width: 32px; text-align: center; }
  .col-qty { width: 36px; text-align: center; }
  .col-price { width: 92px; text-align: right; }
  .col-price span { display: block; white-space: nowrap; }
  .num { font-family: var(--font-en-d-din), var(--font-kr); }
  .name { font-weight: 700; white-space: pre-wrap; }
  .sub .name { font-weight: 400; color: var(--cs-text-mid); }
  .note td { padding-top: 0; font: var(--text-m-script-12); color: var(--cs-text-mid); white-space: pre-wrap; }
  .specs { margin-top: 20px; }
  .specs h4 { margin: 0 0 8px; font: var(--text-m-script-14B); color: var(--cs-text-mid); }
  .specs dl { margin: 0; }
  .specs dl div { padding: 8px 4px; border-bottom: 1px solid var(--cs-lilac); }
  .specs dt { font: var(--text-m-script-14B); color: var(--cs-text); }
  .specs dd { margin: 4px 0 0; font: var(--text-m-script-12); color: var(--cs-text-mid); white-space: pre-wrap; overflow-wrap: anywhere; }
  .state { padding: 24px 0; text-align: center; font: var(--text-m-script-14B); color: var(--cs-text-light); }
  .retry {
    width: 100%;
    min-height: 44px;
    border: none;
    border-radius: var(--radius-md);
    background: var(--cs-surface-gray);
    color: var(--cs-text-mid);
    font: var(--text-m-script-14B);
    cursor: pointer;
  }
</style>
