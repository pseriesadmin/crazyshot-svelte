<script lang="ts">
  // 대여 주문서 A4 인쇄본 — 화면에는 보이지 않고, '주문서 인쇄' 때 복제해 인쇄한다.
  // 표 구성은 주문서 양식(대여·고객 → 배송 → 주문 내역 → 구성품 → 변동사항 → 결제 → 안내·임대인)을 따른다.
  import type { ContractSubstitutionData } from '$lib/types/contract-module'
  import type { OrderSheetGroup } from '$lib/utils/orderSheetItems'

  interface Props {
    order: ContractSubstitutionData
    groups: OrderSheetGroup[]
    contact: { phone: string; email: string }
    qr: string | null
    pickupAddress: string | null
    pickupNote: string | null
    returnAddress: string | null
    returnNote: string | null
    /** 수령·반납 방식이 배송일 때만 배송 정보를 싣는다 */
    pickupDelivery: boolean
    returnDelivery: boolean
  }
  let { order, groups, contact, qr, pickupAddress, pickupNote, returnAddress, returnNote, pickupDelivery, returnDelivery }: Props = $props()

  const detailGroups = $derived(groups.filter((g) => g.rows.length > 1))

  function when(date?: string, time?: string): string {
    return [date, time?.slice(0, 5)].filter((v) => v && v !== '-').join(' ') || '-'
  }
</script>

<div class="sheet">
  <p class="top">{order.예약코드 ?? '-'} / {order.계약서발행일 ?? '-'}</p>
  <div class="qr">{#if qr}<img src={qr} alt="예약코드 QR" />{/if}</div>
  <h1>대여 주문서</h1>

  <section>
    <h2>대여·고객 정보</h2>
    <dl>
      <div class="full">
        <dt>예약 일시 · 수령/반납</dt>
        <dd>
          <span class="leg"><span class="badge">수령</span><span class="num">{when(order.수령일자, order.수령일시)}</span> {order.수령방법지점 ?? '-'}</span>
          <span class="leg"><span class="badge">반납</span><span class="num">{when(order.반납일자, order.반납일시)}</span> {order.반납방법지점 ?? '-'}</span>
          <span class="sub">시간옵션 {order.요금유형 ?? '-'} · 총 사용시간 {order.총사용시간 ?? '-'}</span>
        </dd>
      </div>
      <div><dt>이름</dt><dd>{order.고객이름 ?? '-'}</dd></div>
      <div><dt>연락처</dt><dd class="num">{order.연락처 ?? '-'}</dd></div>
    </dl>
  </section>

  {#if pickupDelivery || returnDelivery}
    <section>
      <h2>배송 정보</h2>
      <dl>
        {#if pickupDelivery}
          <div class="full"><dt>수령지 주소</dt><dd>{pickupAddress ?? '-'}</dd></div>
          <div class="full"><dt>└ 요청사항</dt><dd>{pickupNote ?? '-'}</dd></div>
        {/if}
        {#if returnDelivery}
          <div class="full"><dt>반납지 주소</dt><dd>{returnAddress ?? '-'}</dd></div>
          <div class="full"><dt>└ 요청사항</dt><dd>{returnNote ?? '-'}</dd></div>
        {/if}
      </dl>
    </section>
  {/if}

  <section>
    <h2>주문 내역</h2>
    <table>
      <colgroup><col style="width:7%" /><col style="width:27%" /><col style="width:21%" /><col style="width:7%" /><col style="width:15%" /><col style="width:23%" /></colgroup>
      <thead><tr><th>NO.</th><th class="left">상품명 / 옵션</th><th>상품코드</th><th>수량</th><th class="right">요금유형</th><th class="left">비고</th></tr></thead>
      {#each groups as group (group.no)}
        <tbody>
          {#each group.rows.filter((r) => r.kind === '' || r.kind === '옵션') as row, i (i)}
            <tr class:child={row.kind !== ''}>
              <td class="num">{row.kind === '' ? group.no : ''}</td>
              <td class="left name">{row.kind === '옵션' ? `└ [옵션] ${row.name}` : row.name}</td>
              <td class="num">{row.codes.join(', ') || '-'}</td>
              <td class="num">{row.qty}</td>
              <td class="right num">{row.price}</td>
              <td class="left sub">{row.components}</td>
            </tr>
          {/each}
        </tbody>
      {/each}
    </table>
  </section>

  {#if detailGroups.length > 0}
    <section>
      <h2>구성품명 / 구성품 상품코드</h2>
      <table>
        <colgroup><col style="width:13%" /><col style="width:52%" /><col style="width:35%" /></colgroup>
        <thead><tr><th>구분</th><th class="left">구성품명</th><th>상품자녀코드</th></tr></thead>
        {#each detailGroups as group (group.no)}
          <tbody>
            <tr><td class="group left" colspan="3">{group.rows[0].name} <span class="num">({group.rows[0].codes.join(', ') || '-'}) × {group.rows[0].qty}</span></td></tr>
            {#each group.rows.slice(1) as row, i (i)}
              <tr><td><span class="badge">{row.kind}</span></td><td class="left">{row.name}</td><td class="num">{row.codes.join(', ') || '-'}</td></tr>
            {/each}
          </tbody>
        {/each}
      </table>
    </section>
  {/if}

  <section>
    <h2>변동사항</h2>
    <div class="memo"></div>
  </section>

  <section>
    <h2>결제 내역</h2>
    <dl>
      <div class="full"><dt>부가세</dt><dd class="right num">{order.부가세 ?? '-'}</dd></div>
    </dl>
    <p class="total"><span>결제금액</span><strong class="num">{order.최종합계 ?? '-'}</strong></p>
  </section>

  <footer>
    <p>대여 장비는 수령 당시와 같은 상태로 반납해 주세요. 취소·환불은 크레이지샷 취소·환불 규정에 따릅니다.</p>
    <p>
      <strong>{order.임대인상호명 ?? ''}</strong><br />{order.임대인사업장주소 ?? ''}<br />
      <span class="num">{[contact.phone, contact.email].filter(Boolean).join(' / ')}</span>
    </p>
  </footer>
</div>

<style>
  /* CMS 표준 디자인 토큰(cms-uiux §0·§7-5) — 색·글꼴·반경은 app.css 토큰만 쓰고, 글자 크기만 A4 지면에 맞춘다 */
  .sheet { width: 100%; background: var(--cs-white); color: var(--cs-text); font: 400 9pt/1.45 var(--font-kr); }
  p, dl, dd, h1, h2 { margin: 0; }
  .num { font-family: var(--font-en-d-din), var(--font-kr); }
  .top { font: 700 9pt/1.45 var(--font-en-d-din), var(--font-kr); color: var(--cs-text-mid); }
  .qr { display: flex; justify-content: flex-end; min-height: 17mm; }
  .qr img { width: 17mm; height: 17mm; }
  h1 { margin-top: -8mm; text-align: center; font: 700 18pt/1.4 var(--font-kr); color: var(--cs-purple-dark); }
  section { margin-top: 5.5mm; }
  section, footer { break-inside: avoid; }
  h2 { margin-bottom: 2.5mm; font: 700 10.5pt/1.5 var(--font-kr); color: var(--cs-purple-dark); }
  dl { display: grid; grid-template-columns: 1fr 1fr; column-gap: 3mm; }
  dl div { display: flex; gap: 3mm; align-items: center; padding: 2.2mm 0; border-bottom: 1px solid var(--cs-lilac); break-inside: avoid; }
  dl .full { grid-column: 1 / -1; }
  dt { flex: 0 0 40mm; white-space: nowrap; padding: 1.8mm 2.5mm; border-radius: var(--radius-sm); background: var(--cs-surface-gray); color: var(--cs-text-mid); font-weight: 700; }
  dd { flex: 1; min-width: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
  .leg { display: inline-block; margin-right: 5mm; }
  .badge { display: inline-block; margin-right: 1.5mm; padding: 0.6mm 2mm; border-radius: var(--radius-sm); background: rgba(59, 47, 138, 0.08); color: var(--cs-purple); font-size: 8pt; font-weight: 700; }
  td .badge { margin-right: 0; }
  .sub { color: var(--cs-text-mid); }
  dd .sub { display: block; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  th { padding: 3mm 2mm; background: var(--cs-lilac); color: var(--cs-text-mid); font-weight: 700; text-align: center; }
  th:first-child { border-radius: var(--radius-sm) 0 0 var(--radius-sm); }
  th:last-child { border-radius: 0 var(--radius-sm) var(--radius-sm) 0; }
  td { padding: 3mm 2mm; text-align: center; vertical-align: middle; overflow-wrap: anywhere; white-space: pre-wrap; }
  tbody { border-bottom: 1px solid var(--cs-lilac); }
  tbody tr + tr { border-top: 1px solid var(--cs-lilac); }
  tr { break-inside: avoid; }
  .left { text-align: left; }
  .right { text-align: right; }
  .name { font-weight: 700; }
  .child .name { font-weight: 400; color: var(--cs-text-mid); }
  .group { background: var(--cs-surface-gray); font-weight: 700; }
  .memo { height: 11mm; border-radius: var(--radius-md); background: var(--cs-surface-gray); }
  .total { display: flex; justify-content: space-between; align-items: center; margin-top: 3mm; padding: 3.5mm 5mm; border-radius: var(--radius-md); background: var(--cs-dark); color: var(--cs-white); font-weight: 700; break-inside: avoid; }
  .total strong { font-size: 13pt; }
  footer { margin-top: 4mm; padding-top: 3mm; border-top: 1px solid var(--cs-lilac); text-align: center; font-size: 8.5pt; color: var(--cs-text-mid); }
  footer p + p { margin-top: 2mm; }
  footer strong { color: var(--cs-text); }
</style>
