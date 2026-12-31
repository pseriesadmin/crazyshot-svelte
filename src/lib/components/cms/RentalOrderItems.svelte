<script lang="ts">
  // 모바일 현장앱 대여 상세 '주문정보' 탭 — 전자계약 "대여 장비내역"과 같은 목록·열(NO./Item Detail/Qty/Unit Price/Notes).
  // 목록은 계약서 발행에 쓰는 contract-data 응답의 '상품목록'을 그대로 써서 두 화면이 어긋나지 않는다.
  // 특약사항은 발행된 계약서의 특약을, 계약서가 아직 없으면 예약에 미리 등록한 특약을 보여 준다.
  // 이 API 들은 매니저 이상 전용이라 화면도 매니저 이상에게만 이 탭을 둔다.
  import type { ContractLineItem, ContractSubstitutionData } from '$lib/types/contract-module'
  import { normalizeContractSpecs, type ContractSpecRow } from '$lib/utils/contractSpecs'
  import type { OrderSheetGroup } from '$lib/utils/orderSheetItems'
  import RentalOrderSheet from '$lib/components/cms/RentalOrderSheet.svelte'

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
  let pickupNote = $state<string | null>(null)
  let returnNote = $state<string | null>(null)
  // 주소·요청사항이 도착하기 전에 인쇄하면 빈 칸이 찍히므로 상태를 따로 둔다
  let notesStatus = $state<'loading' | 'ready' | 'error'>('loading')
  let notesReloadKey = $state(0)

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
    void notesReloadKey
    pickupAddress = null
    returnAddress = null
    pickupNote = null
    returnNote = null
    notesStatus = 'loading'
    const controller = new AbortController()
    fetch(`/api/cms/reservations/${id}/request-notes`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status))
        const d = (await res.json()) as {
          pickup_address?: string | null
          return_address?: string | null
          pickup_request_note?: string | null
          return_request_note?: string | null
        }
        pickupNote = d.pickup_request_note ?? null
        returnNote = d.return_request_note ?? null
        pickupAddress = d.pickup_address ?? null
        returnAddress = d.return_address ?? null
        notesStatus = 'ready'
      })
      .catch(() => {
        if (!controller.signal.aborted) notesStatus = 'error'
      })
    return () => controller.abort()
  })

  // 주문서 정보(대여·고객·결제·임대인)는 계약서와 같은 contract-data 응답을 그대로 쓴다
  interface OrderData extends ContractSubstitutionData {
    주문서?: { 항목: OrderSheetGroup[]; 대표번호: string; 대표메일: string }
  }
  let order = $state<OrderData | null>(null)
  let qr = $state<string | null>(null)
  let qrSettled = $state(false) // QR 생성이 끝났는지(실패해도 인쇄는 가능)

  $effect(() => {
    const code = order?.예약코드
    qr = null
    qrSettled = !code || code === '-'
    if (!code || code === '-') return
    let stale = false
    import('qrcode')
      .then((m) => m.default.toDataURL(code, { margin: 0, width: 240 }))
      .then((url) => { if (!stale) qr = url })
      .catch(() => {})
      .finally(() => { if (!stale) qrSettled = true })
    return () => { stale = true }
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

  async function loadOrder(id: number, signal: AbortSignal): Promise<OrderData> {
    const res = await fetch(`/api/cms/reservations/${id}/contract-data?sheet=1`, { signal })
    if (!res.ok) throw new Error(String(res.status))
    return (await res.json()) as OrderData
  }

  $effect(() => {
    const id = reservationId
    const cid = contractId
    void reloadKey
    const controller = new AbortController()
    status = 'loading'
    Promise.all([loadOrder(id, controller.signal), loadSpecs(id, cid, controller.signal)])
      .then(([nextOrder, nextSpecs]) => {
        if (controller.signal.aborted) return
        order = nextOrder
        items = nextOrder.상품목록 ?? []
        specs = nextSpecs
        status = 'ready'
      })
      .catch(() => {
        if (!controller.signal.aborted) status = 'error'
      })
    return () => controller.abort()
  })

  function schedule(date?: string, time?: string): string {
    return [date, time?.slice(0, 5)].filter((v) => v && v !== '-').join(' ') || '-'
  }

  // 계약서 미리보기 출력과 같은 방식 — 주문서 인쇄본만 body 직계로 복제해 A4 로 인쇄한다.
  // id 를 계약서 인쇄 루트와 같게 두어야 그쪽의 "나머지 숨김" 인쇄 규칙에 함께 가려지지 않는다.
  const PRINT_ROOT_ID = 'cs-contract-print-root'
  let sheetHost = $state<HTMLDivElement | null>(null)

  const canPrint = $derived(status === 'ready' && notesStatus === 'ready' && qrSettled)

  function handlePrint() {
    const sheet = sheetHost?.firstElementChild
    if (!sheet) return
    document.getElementById(PRINT_ROOT_ID)?.remove()
    const printRoot = document.createElement('div')
    printRoot.id = PRINT_ROOT_ID
    printRoot.className = 'order-print-root'
    // 용지 설정은 인쇄하는 동안에만 둔다 — 다른 CMS 인쇄의 용지에 영향을 주지 않는다
    const page = document.createElement('style')
    page.textContent = '@page { size: A4; margin: 16mm 14mm; }'
    printRoot.append(page, sheet.cloneNode(true))
    document.body.appendChild(printRoot)
    const cleanup = () => {
      printRoot.remove()
      window.removeEventListener('afterprint', cleanup)
    }
    window.addEventListener('afterprint', cleanup)
    setTimeout(cleanup, 60_000)
    window.print()
  }
</script>

<div class="order-head">
  <p class="member">{account ?? '-'}<span class="member-code">{memberCode ?? '-'}</span></p>
  <div class="methods">
    {#if pickup}<span class="method-badge">수령 · {pickup.label}</span>{/if}
    {#if dropoff}<span class="method-badge">반납 · {dropoff.label}</span>{/if}
  </div>
  <button type="button" class="print-button" disabled={!canPrint} onclick={handlePrint}>주문서 인쇄</button>
  {#if notesStatus === 'error'}
    <button type="button" class="retry" onclick={() => (notesReloadKey += 1)}>주소·요청사항을 불러오지 못했습니다. 다시 시도</button>
  {/if}
</div>

{#if status === 'ready' && order}
  <section class="info">
    <h4>대여·고객 정보</h4>
    <dl>
      <div><dt>예약코드</dt><dd class="num">{order.예약코드 ?? '-'}</dd></div>
      <div><dt>발행일</dt><dd class="num">{order.계약서발행일 ?? '-'}</dd></div>
      <div><dt>이름</dt><dd>{order.고객이름 ?? '-'}</dd></div>
      <div><dt>연락처</dt><dd class="num">{order.연락처 ?? '-'}</dd></div>
      <div><dt>수령</dt><dd>{schedule(order.수령일자, order.수령일시)}<span>{order.수령방법지점 ?? '-'}</span></dd></div>
      <div><dt>반납</dt><dd>{schedule(order.반납일자, order.반납일시)}<span>{order.반납방법지점 ?? '-'}</span></dd></div>
      <div><dt>시간옵션</dt><dd>{order.요금유형 ?? '-'}</dd></div>
      <div><dt>총 사용시간</dt><dd>{order.총사용시간 ?? '-'}</dd></div>
    </dl>
  </section>
{/if}

{#if pickup?.needsAddress || dropoff?.needsAddress || pickupNote || returnNote}
  <section class="info">
    <h4>배송 정보</h4>
    <dl>
      {#if pickup?.needsAddress}
        <div><dt>수령 주소</dt><dd>{pickupAddress ?? '-'}</dd></div>
      {/if}
      {#if pickup?.needsAddress || pickupNote}
        <div><dt>수령 요청</dt><dd>{pickupNote ?? '-'}</dd></div>
      {/if}
      {#if dropoff?.needsAddress}
        <div><dt>반납 주소</dt><dd>{returnAddress ?? '-'}</dd></div>
      {/if}
      {#if dropoff?.needsAddress || returnNote}
        <div><dt>반납 요청</dt><dd>{returnNote ?? '-'}</dd></div>
      {/if}
    </dl>
  </section>
{/if}

{#if status === 'loading'}
  <p class="state">불러오는 중…</p>
{:else if status === 'error'}
  <button type="button" class="retry" onclick={() => (reloadKey += 1)}>불러오지 못했습니다. 다시 시도</button>
{:else if items.length === 0}
  <p class="state">상품 정보가 없습니다.</p>
{:else}
  <section class="info">
  <h4>주문 내역</h4>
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
  </section>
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

{#if status === 'ready' && order}
  <section class="info">
    <h4>결제 내역</h4>
    <dl>
      <div><dt>부가세</dt><dd class="num amount">{order.부가세 ?? '-'}</dd></div>
      <div class="total"><dt>결제금액</dt><dd class="num amount">{order.최종합계 ?? '-'}</dd></div>
    </dl>
  </section>
{/if}

{#if status === 'ready' && order?.주문서}
  <div class="sheet-host" bind:this={sheetHost}>
    <RentalOrderSheet
      {order}
      groups={order.주문서.항목}
      contact={{ phone: order.주문서.대표번호, email: order.주문서.대표메일 }}
      {qr}
      {pickupAddress}
      {pickupNote}
      {returnAddress}
      {returnNote}
      pickupDelivery={pickup?.needsAddress ?? false}
      returnDelivery={dropoff?.needsAddress ?? false}
    />
  </div>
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
  .print-button {
    align-self: center;
    height: 44px;
    margin-top: 8px;
    padding: 0 30px;
    border: none;
    border-radius: var(--cms-radius-md, var(--radius-md));
    background: var(--cs-dark);
    color: var(--cs-white);
    font: var(--text-pc-body-14);
    cursor: pointer;
    transition: background 0.15s;
  }
  .print-button:hover:not(:disabled) { background: var(--cs-purple); }
  .print-button:disabled { opacity: 0.5; cursor: not-allowed; }
  .info { margin-top: 20px; }
  .info h4 { margin: 0; padding: 8px 4px; background: var(--cs-surface-gray); font: var(--text-pc-script-12); font-weight: 700; color: var(--cs-text-mid); }
  .info dl { margin: 0; }
  .info dl div { display: flex; gap: 10px; padding: 8px 4px; border-bottom: 1px solid var(--cs-lilac); }
  .info dt { flex: 0 0 76px; font: var(--text-m-script-14B); color: var(--cs-text-mid); }
  .info dd { flex: 1; min-width: 0; margin: 0; font: var(--text-m-script-14B); font-weight: 400; color: var(--cs-text); white-space: pre-wrap; overflow-wrap: anywhere; }
  .info dd span { display: block; font: var(--text-m-script-12); color: var(--cs-text-mid); }
  .info dd.amount { text-align: right; }
  .info .total dt, .info .total dd { font-weight: 700; color: var(--cs-text); }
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
  .sheet-host { display: none; }
  :global(body > .order-print-root) { display: none; }
  @media print {
    :global(body:has(> .order-print-root) > *:not(.order-print-root)) { display: none !important; }
    :global(html:has(.order-print-root)),
    :global(body:has(> .order-print-root)) { height: auto !important; overflow: visible !important; background: var(--cs-white) !important; }
    :global(body > .order-print-root) { display: block !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  }
</style>
