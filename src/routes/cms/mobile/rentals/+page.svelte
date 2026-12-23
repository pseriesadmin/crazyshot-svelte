<script lang="ts">
  import { goto, preloadData, invalidate, invalidateAll, beforeNavigate } from '$app/navigation'
  import { page } from '$app/state'
  import { tick } from 'svelte'
  import { csToast } from '$lib/utils/toast'
  import RentalDetailPanel from '$lib/components/cms/RentalDetailPanel.svelte'
  import QrScannerOverlay from '$lib/components/common/QrScannerOverlay.svelte'
  import ChevronIcon from '$lib/components/common/ChevronIcon.svelte'
  import { extractProductId, extractMemberCode, identifyQrPayload, isProductMatch } from '$lib/utils/qrProductId'
  import { nextStatus, releaseConfirmMessage } from '$lib/utils/rentalTransition'
  import { hasSettingsAccess } from '$lib/utils/cmsPermissions'
  import { scrollPeek } from '$lib/utils/scrollPeek'
  import CustomerChatButton from '$lib/components/cms/CustomerChatButton.svelte'
  import MobileChatFab from '$lib/components/cms/MobileChatFab.svelte'
  import CmsHelpBubble from '$lib/components/cms/CmsHelpBubble.svelte'
  import FabCountBadge from '$lib/components/cms/FabCountBadge.svelte'
  import { mobileNewRentals } from '$lib/stores/mobileNewRentals.svelte'
  import type { PageData } from './$types'
  import type { RentalListRow } from './+page.server'

  interface Props { data: PageData }
  let { data }: Props = $props()

  // 대여 라이프사이클 전용 — 데스크톱 /cms/rentals/+page.svelte와 동일 라벨/색상 (pending/hold 미포함)
  const STATUS_LABEL: Record<string, string> = {
    // 알림 링크로 연 목록 밖 상태(예약 단계·취소)
    draft:            '임시예약',
    pending:          '접수',
    hold:             '신청대기',
    cancelled:        '취소',
    expired:          '만료',
    confirmed:        '계약완료',
    shipped:          '출고중',
    in_use:           '대여중',
    return_requested: '반납중',
    returned:         '반납완료',
    completed:        '완료',
    damage_claimed:   '파손신고',
  }

  const STATUS_STYLE: Record<string, { bg: string; color: string }> = {
    confirmed:        { bg: 'rgba(59,47,138,0.1)',    color: 'var(--cs-purple)' },
    shipped:          { bg: 'rgba(14,165,233,0.12)',  color: '#0369A1' },
    in_use:           { bg: 'rgba(59,47,138,0.12)',   color: 'var(--cs-purple)' },
    return_requested: { bg: 'rgba(255,69,0,0.12)',    color: 'var(--cs-orange)' },
    returned:         { bg: 'rgba(102,102,102,0.10)', color: 'var(--cs-text-mid)' },
    completed:        { bg: 'rgba(102,102,102,0.10)', color: 'var(--cs-text-mid)' },
    damage_claimed:   { bg: 'rgba(255,53,53,0.10)',   color: '#CF0000' },
  }

  // 단일 확장 아코디언 — 카드 하나를 펼치면 이전에 펼쳐진 카드는 자동으로 닫힘
  let expandedReservationId = $state<number | null>(null)

  function toggleCard(id: number): void {
    expandedReservationId = expandedReservationId === id ? null : id
  }

  // 알림 링크(?selected=)로 들어오면 그 예약 카드를 펼쳐 보여 준다 — 같은 링크에서는 한 번만(닫은 카드를 새로고침이 다시 열지 않게)
  let openedLinkId: number | null = null
  $effect(() => {
    const id = data.selectedId
    if (id == null || id === openedLinkId) return
    openedLinkId = id
    expandedReservationId = id
    void tick().then(() => document.querySelector(`[data-reservation-id="${id}"]`)?.scrollIntoView({ block: 'start' }))
  })

  // 카드 QR 아이콘 스캔 — 일치 검증 후 이동
  let qrOverlayOpen = $state(false)
  let activeQrRow = $state<RentalListRow | null>(null)

  function openCardQr(row: RentalListRow, e: Event): void {
    e.stopPropagation()
    activeQrRow = row
    qrOverlayOpen = true
  }

  // QR 일치 시: '계약완료' 카드는 반출로, '반납중' 카드는 반납으로 확인 탭 없이 즉시 자동 기록.
  // 그 외 상태는 기존처럼 /cms/mobile/qr/[id] 수동 처리 화면으로 이동(RentalDetailPanel 수동 버튼과 하이브리드 유지).
  const AUTO_STATUSES = new Set(['confirmed', 'return_requested'])

  function handleCardQrDetected(raw: string): boolean {
    const row = activeQrRow
    const scannedId = extractProductId(raw)
    if (!row || !scannedId) return false
    processCardQrMatch(row, scannedId)
    return true
  }

  interface CardUnit { reservationId: number; status: string; pickupMethod: string | null; returnMethod: string | null }

  // 스캔한 상품이 이 카드(주문 1건)의 어느 상품인지 찾는다 — 대표 상품이 아니면 같은 주문의 다른 상품(형제 예약)까지 확인한다
  async function findCardUnit(row: RentalListRow, scannedId: string): Promise<CardUnit | null> {
    if (isProductMatch(scannedId, row)) {
      return { reservationId: row.reservation_id, status: row.own_status ?? row.status, pickupMethod: row.pickup_method ?? null, returnMethod: row.return_method ?? null }
    }
    if ((row.order_item_count ?? 1) <= 1) return null
    try {
      const res = await fetch(`/api/cms/reservations/${row.reservation_id}/rental-siblings`)
      if (!res.ok) return null
      const d = (await res.json()) as { siblings?: Array<{ reservationId: number; status: string; pickupMethod: string | null; returnMethod: string | null; productId?: string | null; productCode: string | null }> }
      const hit = (d.siblings ?? []).find((sb) => isProductMatch(scannedId, { product_id: sb.productId ?? '', product_code: sb.productCode }))
      return hit ? { reservationId: hit.reservationId, status: hit.status, pickupMethod: hit.pickupMethod, returnMethod: hit.returnMethod } : null
    } catch {
      return null
    }
  }

  async function processCardQrMatch(row: RentalListRow, scannedId: string): Promise<void> {
    const unit = await findCardUnit(row, scannedId)
    if (!unit) {
      csToast.error('스캔한 상품이 예약 상품과 일치하지 않습니다')
      return
    }

    const target = nextStatus(unit.status, unit.pickupMethod, unit.returnMethod)
    if (!AUTO_STATUSES.has(unit.status) || !target) {
      goto(`/cms/mobile/qr/${encodeURIComponent(scannedId)}`)
      return
    }

    // 스캔 자동 출고도 버튼과 같은 확인창을 거친다(출고가 아닌 반납 자동 처리는 null → 확인창 없음)
    const releaseMessage = releaseConfirmMessage({
      status: unit.status,
      pickupMethod: unit.pickupMethod,
      startDate: row.rental_start,
      reservationCode: row.reservation_code,
      notifiesCustomer: unit.pickupMethod !== 'visit',
    })
    if (releaseMessage && !window.confirm(releaseMessage)) return

    try {
      const res = await fetch('/api/cms/rental-qr-transition', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reservationId: unit.reservationId, newStatus: target, productId: scannedId }),
      })
      const body = await res.json()
      if (body.ok) {
        csToast.success(unit.status === 'confirmed' ? '출고로 자동 기록되었습니다' : '반납으로 자동 기록되었습니다')
        invalidateAll()
      } else {
        csToast.error(body.message ?? '처리에 실패했습니다')
      }
    } catch {
      csToast.error('처리 중 오류가 발생했습니다')
    }
  }

  function formatPeriod(row: RentalListRow): string {
    // 수령·반납 시간은 저장돼 있을 때만 날짜 뒤에 붙인다(대여정보 탭과 같은 표기)
    const start = [row.rental_start?.slice(0, 10), row.pickup_time].filter(Boolean).join(' ')
    const end = [row.rental_end?.slice(0, 10), row.return_time].filter(Boolean).join(' ')
    const days = row.rental_days_label ? ` (${row.rental_days_label})` : ''
    return `${start} ~ ${end}${days}`
  }

  // 일반 QR 스캐너 — /cms/mobile 메인 화면과 동일한 플로팅 메뉴(대여목록/카메라)를
  // 이 화면에도 노출. 카드별 QR 검증 오버레이(qrOverlayOpen)와는 별개 상태.
  let showGeneralQrScanner = $state(false)

  // 플로팅 메뉴 스크롤 인터랙션 — 업스크롤 시 절반 숨김, 다운스크롤 시 튀어나오며 노출
  let fabPeek = $state(false)

  // 홈·상품 목록 화면과 같은 판별(identifyQrPayload)을 쓴다 — 예약코드 QR(CS…·CZ-…)이 상품 품번으로 오인돼 404가 나지 않게 한다(2026-11-25)
  function handleGeneralQrDetected(raw: string): boolean {
    const result = identifyQrPayload(raw)
    if (result.type === 'member') {
      // 회원 QR — 모바일에서는 회원정보를 열지 않고 안내만 한다(회원정보는 PC 관리자에서 확인)
      csToast.warning('회원정보는 PC 관리자에서 확인 가능합니다.')
      return true
    }
    if (result.type === 'reservation') {
      goto(`/cms/mobile/qr/reservation/${encodeURIComponent(result.value)}`)
      return true
    }
    if (result.type === 'product') {
      goto(`/cms/mobile/qr/${result.value}`)
      return true
    }
    return false
  }
  // 정렬(홈 목록의 정렬 아이콘과 같은 UI) — 서버가 내려준 신청일 최신순(기본)을 시작으로 눌러서 순서를 돌린다.
  // 이미 불러온 목록(한 페이지)에서만 순서를 바꾼다.
  // 오늘 날짜(한국 시각) — 목록 상단 우측 끝에 표시. 서버·브라우저 시각 차로 인한 불일치를 피하려고 화면이 뜬 뒤에 채운다
  let todayLabel = $state('')
  $effect(() => {
    const p = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' }).formatToParts(new Date())
    const g = (t: string) => p.find((x) => x.type === t)?.value ?? ''
    todayLabel = `${g('year')}.${g('month')}.${g('day')} (${g('weekday')})`
  })

  // [수령]·[반납] — 서버가 다시 불러온다(?view=). 다시 누르면 전체 목록
  const DUE_BUTTONS = [
    { view: 'pickup', label: '수령' },
    { view: 'return', label: '반납' },
  ] as const
  // 누른 즉시 버튼을 바꾸고 목록 자리에 로딩을 보인다 — undefined = 불러오는 중 아님
  let pendingView = $state<'pickup' | 'return' | null | undefined>(undefined)
  let switchSeq = 0
  const switching = $derived(pendingView !== undefined)
  const activeView = $derived(pendingView === undefined ? data.view : pendingView)

  // 먼저 받아 보고 성공했을 때만 옮긴다 — 실패하면 보던 목록·주소가 그대로 남는다(통신 끊김 포함). 받은 결과는 goto 가 그대로 쓴다
  const LOAD_FAIL = '목록을 불러오지 못했습니다.'
  async function canLoad(href: string): Promise<boolean> {
    const gen = navGen
    const ok = await tryLoad(href)
    // 그사이 다른 이동이 있으면 건드리지 않는다 — invalidate 가 진행 중인 이동을 취소한다(그 이동이 끝나며 캐시는 비워진다)
    if (!ok && gen === navGen) await invalidate(() => false) // 아무것도 다시 읽지 않고 미리받기 캐시만 버린다 — 남기면 재시도 요청이 안 나간다
    return ok
  }
  // 불러오는 사이 다른 이동(보기 전환·채팅·QR 등)이 있었으면 늦게 끝난 결과로 되돌리지 않는다
  let navGen = 0
  beforeNavigate(() => { navGen++ })
  async function tryLoad(href: string): Promise<boolean> {
    try {
      const r = await preloadData(href)
      // 통신이 끊기면 preloadData 는 실패 대신 지금 화면의 data 를 그대로 돌려준다 — 새로 받은 것이 아니면 실패
      return r.type === 'redirect' || (r.status === 200 && r.data !== page.data && !r.data.loadError)
    } catch {
      return false
    }
  }

  // 처리 뒤 새로고침 등으로 조회가 실패해도 직전에 받은 목록을 보인다
  let lastGood: RentalListRow[] = []
  const listRows = $derived.by(() => {
    if (!data.loadError) lastGood = data.rentals
    return lastGood
  })
  $effect(() => { if (data.loadError) csToast.error(LOAD_FAIL) })

  async function selectView(view: 'pickup' | 'return'): Promise<void> {
    const next = activeView === view ? null : view
    const seq = ++switchSeq
    pendingView = next
    const href = next ? `/cms/mobile/rentals?view=${next}` : '/cms/mobile/rentals'
    try {
      if (href === page.url.pathname + page.url.search) return // 지금 화면 그대로 — 다시 받을 것이 없다
      const gen = navGen
      const ok = await canLoad(href)
      if (seq !== switchSeq) return
      if (gen !== navGen) return
      if (!ok) { csToast.error(LOAD_FAIL); return }
      sortMode = 0
      await goto(href, { replaceState: true, noScroll: true })
    } catch {
      csToast.error(LOAD_FAIL)
    } finally {
      if (seq === switchSeq) pendingView = undefined // 연달아 누르면 마지막 요청이 끝날 때까지 로딩 유지
    }
  }

  // 목록 끝이 가까워지면 30건을 더 불러온다
  let loadingMore = $state(false)
  let moreSentinel = $state<HTMLDivElement | null>(null)
  async function loadMore(): Promise<void> {
    if (loadingMore || switching || !data.hasMore) return
    loadingMore = true
    const url = new URL(window.location.href)
    url.searchParams.set('count', String(data.limit + 30))
    const href = `${url.pathname}${url.search}`
    try {
      const gen = navGen
      const ok = await canLoad(href)
      if (switching || gen !== navGen) return // 불러오는 사이 보기를 바꿨거나 화면을 옮겼으면 버린다
      if (!ok) { csToast.error('목록을 더 불러오지 못했습니다.'); return }
      await goto(href, { replaceState: true, noScroll: true, keepFocus: true })
    } catch {
      csToast.error('목록을 더 불러오지 못했습니다.')
    } finally {
      loadingMore = false
    }
  }
  $effect(() => {
    const el = moreSentinel
    if (!el) return
    void data.limit // 불러온 뒤에도 끝이 보이면 이어서 불러오도록 다시 관찰한다
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) void loadMore()
    }, { rootMargin: '0px 0px 300px 0px' })
    observer.observe(el)
    return () => observer.disconnect()
  })

  // 첫 순서(0)는 서버가 내려준 순서 — 보기마다 이름이 다르다
  const SORT_MODES = $derived([
    data.view === 'pickup' ? '수령 예정일순' : data.view === 'return' ? '반납 예정일순' : '신청일 최신순',
    '대여 시작일 빠른순',
    '대여 시작일 늦은순',
  ])
  let sortMode = $state(0)
  function toggleSort(): void { sortMode = (sortMode + 1) % SORT_MODES.length }
  const sortedRentals = $derived.by(() => {
    if (sortMode === 0) return listRows
    const dir = sortMode === 1 ? 1 : -1
    return [...listRows].sort((a, b) => (a.rental_start ?? '').localeCompare(b.rental_start ?? '') * dir)
  })
</script>

<div class="mob-rentals-page">
  <!-- 제목·뒤로가기는 모바일 레이아웃의 공통 서브 GNB가 담당한다 -->
  <div class="list-toolbar">
    <div class="toolbar-actions">
    {#each DUE_BUTTONS as b (b.view)}
      <button type="button" class="due-btn" class:active={activeView === b.view} aria-pressed={activeView === b.view} onclick={() => selectView(b.view)}>{b.label}</button>
    {/each}
    <CmsHelpBubble text={SORT_MODES[sortMode]}>
      <button type="button" class="toolbar-btn" onclick={toggleSort} aria-label={`정렬 — 현재 ${SORT_MODES[sortMode]}, 누르면 다음 정렬`} title="정렬">
        <svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 30 30" fill="none" aria-hidden="true">
          <rect width="30" height="30" rx="15" fill="rgba(59,47,138,0.08)"/>
          <path d="M12.999 12V21L9 16.7651M17 18V9L21 13.2349"
            stroke="#3B2F8A"
            stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </button>
    </CmsHelpBubble>
    </div>
    {#if todayLabel}<span class="today-label">{todayLabel}</span>{/if}
  </div>

  {#if switching}
    <!-- 카드 모양 스켈레톤 — 실제 카드와 같은 자리·크기 -->
    <div class="rental-card-list" role="status" aria-label="목록 불러오는 중">
      {#each [1, 2, 3] as n (n)}
        <div class="rental-card skeleton-card" aria-hidden="true">
          <div class="rental-card-header"><span class="skel skel-badge"></span></div>
          <div class="rental-card-body">
            <div class="rental-card-customer-row"><span class="skel skel-avatar"></span><span class="skel skel-name"></span></div>
            <div class="rental-card-product-row">
              <div class="rental-card-product"><span class="skel skel-title"></span><span class="skel skel-meta"></span></div>
              <span class="skel skel-qr"></span>
            </div>
            <span class="skel skel-period"></span>
            <span class="skel skel-code"></span>
          </div>
        </div>
      {/each}
    </div>
  {:else if listRows.length === 0}
    <div class="no-data">{data.loadError ? LOAD_FAIL : '표시할 대여 건이 없습니다.'}</div>
  {:else}
    <ul class="rental-card-list" role="list">
      {#each sortedRentals as row (row.reservation_id)}
        <li>
          <div class="rental-card" class:expanded={expandedReservationId === row.reservation_id} data-reservation-id={row.reservation_id}>
            <!-- 카드 요약 어디를 눌러도 열기/닫기. 키보드는 머리 버튼이 담당(그 클릭이 여기로 올라온다). QR 버튼은 자체에서 전파를 막는다 -->
            <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
            <div class="rental-card-summary" onclick={() => toggleCard(row.reservation_id)}>
            <button
              type="button"
              class="rental-card-header"
              ontouchstart={() => {}}
              aria-expanded={expandedReservationId === row.reservation_id}
            >
              <div class="rental-card-main">
                <span
                  class="status-badge"
                  style="background:{STATUS_STYLE[row.status]?.bg ?? '#F6F6F6'}; color:{STATUS_STYLE[row.status]?.color ?? 'var(--cs-text-mid)'}"
                >{STATUS_LABEL[row.status] ?? row.status}</span>
                {#if row.status_mixed}
                  <!-- 같은 주문의 상품들이 서로 다른 단계(상태는 가장 덜 진행된 단계) — PC 와 같은 표기 -->
                  <span class="status-badge" style="background:rgba(14,165,233,0.12);color:var(--cs-info)">일부 진행</span>
                {/if}
              </div>
              <span class="rental-card-chevron" class:rotated={expandedReservationId === row.reservation_id}>
                <ChevronIcon direction="down" />
              </span>
            </button>

            <div class="rental-card-body">
              <div class="rental-card-customer-row">
                {#if row.user_id}<CustomerChatButton userId={row.user_id} size={28} basePath="/cms/mobile/chat" />{/if}
                <span class="rental-card-customer">{row.customer_name || '이름 미등록'}</span>
              </div>
              <div class="rental-card-product-row">
                <div class="rental-card-product">
                  <span class="rental-card-product-name">{row.product_name}</span>
                  {#if (row.order_item_count ?? 1) > 1}
                    <span class="rental-card-product-more">외 {row.order_item_count - 1}건</span>
                  {/if}
                  <span class="rental-card-product-meta">{row.product_category}</span>
                </div>
                <button
                  type="button"
                  class="rental-card-qr-btn"
                  onclick={(e) => openCardQr(row, e)}
                  aria-label="상품 QR 확인"
                  title="상품 QR 확인"
                >
                  <svg width="20" height="20" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
                    <path fill-rule="evenodd" clip-rule="evenodd" d="M10.3882 10.4939C10.3694 10.5503 10.35 10.6473 10.35 10.8L10.35 11.7092L13.05 11.7C13.6387 11.7 14.2455 11.8478 14.6988 12.3009C15.1521 12.754 15.3 13.3607 15.3 13.9492V14.4C15.3 14.8971 14.8971 15.3 14.4 15.3C13.9029 15.3 13.5 14.8971 13.5 14.4V13.9492C13.5 13.7968 13.4806 13.7 13.4619 13.6438C13.4447 13.5924 13.4291 13.5767 13.4263 13.574C13.4236 13.5713 13.4077 13.5554 13.3561 13.5382C13.2997 13.5194 13.2027 13.5 13.05 13.5L10.35 13.5092V14.4092C10.35 14.9062 9.94706 15.3092 9.45 15.3092C8.95294 15.3092 8.55 14.9062 8.55 14.4092L8.55001 10.8C8.55001 10.2113 8.6978 9.60452 9.15088 9.15124C9.60403 8.6979 10.2107 8.55 10.7992 8.55H10.8038H13.0546C13.5516 8.55253 13.9525 8.95752 13.95 9.45457C13.9475 9.95162 13.5425 10.3525 13.0454 10.35L10.7972 10.35C10.6459 10.3502 10.5498 10.3695 10.4938 10.3881C10.4424 10.4053 10.4268 10.4209 10.424 10.4237C10.4213 10.4264 10.4054 10.4423 10.3882 10.4939Z" fill="currentColor"/>
                    <path d="M1.8 2.25C1.8 2.00147 2.00147 1.8 2.25 1.8H4.5C4.74853 1.8 4.95 2.00147 4.95 2.25V4.5C4.95 4.74853 4.74853 4.95 4.5 4.95H2.25C2.00147 4.95 1.8 4.74853 1.8 4.5V2.25Z" fill="currentColor"/>
                    <path fill-rule="evenodd" clip-rule="evenodd" d="M2.25 0H4.5C5.74264 0 6.75 1.00736 6.75 2.25V4.5C6.75 5.74264 5.74264 6.75 4.5 6.75H2.25C1.00736 6.75 0 5.74264 0 4.5V2.25C0 1.00736 1.00736 0 2.25 0ZM2.25 1.8C2.00147 1.8 1.8 2.00147 1.8 2.25V4.5C1.8 4.74853 2.00147 4.95 2.25 4.95H4.5C4.74853 4.95 4.95 4.74853 4.95 4.5V2.25C4.95 2.00147 4.74853 1.8 4.5 1.8H2.25Z" fill="currentColor"/>
                    <path fill-rule="evenodd" clip-rule="evenodd" d="M10.8 0H13.05C14.2926 0 15.3 1.00736 15.3 2.25V4.5C15.3 5.74264 14.2926 6.75 13.05 6.75H10.8C9.55736 6.75 8.55 5.74264 8.55 4.5V2.25C8.55 1.00736 9.55736 0 10.8 0ZM10.8 1.8C10.5515 1.8 10.35 2.00147 10.35 2.25V4.5C10.35 4.74853 10.5515 4.95 10.8 4.95H13.05C13.2985 4.95 13.5 4.74853 13.5 4.5V2.25C13.5 2.00147 13.2985 1.8 13.05 1.8H10.8Z" fill="currentColor"/>
                    <path fill-rule="evenodd" clip-rule="evenodd" d="M2.25 8.55H4.5C5.74264 8.55 6.75 9.55736 6.75 10.8V13.05C6.75 14.2926 5.74264 15.3 4.5 15.3H2.25C1.00736 15.3 0 14.2926 0 13.05V10.8C0 9.55736 1.00736 8.55 2.25 8.55ZM2.25 10.35C2.00147 10.35 1.8 10.5515 1.8 10.8V13.05C1.8 13.2985 2.00147 13.5 2.25 13.5H4.5C4.74853 13.5 4.95 13.2985 4.95 13.05V10.8C4.95 10.5515 4.74853 10.35 4.5 10.35H2.25Z" fill="currentColor"/>
                  </svg>
                </button>
              </div>
              <p class="rental-card-period">{formatPeriod(row)}</p>
              {#if row.reservation_code}
                <p class="rental-card-code">{row.reservation_code}</p>
              {/if}
            </div>
            </div>

            {#if expandedReservationId === row.reservation_id}
              <div class="rental-card-detail-wrap">
                <RentalDetailPanel
                  {row}
                  onclose={() => (expandedReservationId = null)}
                  onrefresh={() => invalidateAll()}
                  isRentalView={true}
                  enableQrVerify={true}
                  stepFilter={['hold', 'confirmed', 'shipped', 'in_use', 'return_requested', 'returned']}
                  lockerEditRole={data.cmsRole}
                  inspectionRole={data.cmsRole}
                  hiddenTabs={['payment', 'contract']}
                  largeTabs={true}
                  showOrderTab={hasSettingsAccess(data.cmsRole ?? '')}
                  hideCustomerLink={true}
                />
              </div>
            {/if}
          </div>
        </li>
      {/each}
    </ul>
    {#if data.hasMore}
      <div class="load-more" bind:this={moreSentinel}>
        {#if loadingMore}<span class="skel skel-more" role="status" aria-label="목록 더 불러오는 중"></span>{/if}
      </div>
    {/if}
  {/if}
</div>

<!-- 플로팅 아이콘 메뉴 그룹 (/cms/mobile 메인 화면과 동일 — 대여목록 + 카메라, 하단 우측 고정) -->
<div class="fab-group" class:peek={fabPeek} use:scrollPeek={(v) => (fabPeek = v)}>
  <MobileChatFab />
  <button
    type="button"
    class="rental-list-fab"
    onclick={() => goto('/cms/mobile/rentals')}
    aria-label="대여 목록"
    title="대여 목록"
  >
    <svg xmlns="http://www.w3.org/2000/svg" width="75" height="75" viewBox="0 0 50 50" fill="none" aria-hidden="true">
      <circle cx="25" cy="25" r="25" fill="#3B2F8A"/>
      <g transform="translate(16.5, 13.5)">
        <path d="M5.50195 0.552734V0H11.4268V0.552734C11.4269 0.0478777 11.4273 0.00376604 11.4277 0H11.4521C11.4617 0.000207732 11.4733 0.000442309 11.4854 0.000976562C11.5102 0.0020945 11.5413 0.00449327 11.5762 0.0078125C11.6461 0.0144915 11.7373 0.0265941 11.8418 0.0498047C12.0492 0.0959336 12.3309 0.18971 12.6162 0.379883C13.0867 0.693805 13.4563 1.19576 13.6133 1.9043C14.1644 1.95503 14.5826 2.04988 14.9473 2.23047C15.6296 2.56854 16.1845 3.10811 16.5322 3.77148C16.9275 4.52581 16.9277 5.51345 16.9277 7.48828V16.5166C16.9277 18.4914 16.9275 19.4791 16.5322 20.2334C16.1845 20.8969 15.6297 21.4363 14.9473 21.7744C14.1714 22.1587 13.1553 22.1592 11.124 22.1592H5.80371C3.77246 22.1592 2.75635 22.1588 1.98047 21.7744C1.29818 21.4363 0.743199 20.8968 0.395508 20.2334C0.000285467 19.4791 7.97912e-10 18.4913 0 16.5166V7.48828C1.06551e-08 5.51345 0.000185887 4.52581 0.395508 3.77148C0.743212 3.10806 1.29813 2.56857 1.98047 2.23047C2.34492 2.04993 2.7628 1.95507 3.31348 1.9043C3.47046 1.19536 3.8417 0.693827 4.3125 0.379883C4.59801 0.189565 4.87948 0.095915 5.08691 0.0498047C5.19155 0.0265825 5.28265 0.0144769 5.35254 0.0078125C5.38751 0.00448526 5.41847 0.00208781 5.44336 0.000976562C5.45551 0.000442312 5.46699 0.000207629 5.47656 0H5.50098C5.50145 0.00462108 5.50179 0.0532855 5.50195 0.552734ZM4.83594 15.6426C4.14581 15.6428 3.58602 16.2024 3.58594 16.8926C3.58595 17.5828 4.14576 18.1424 4.83594 18.1426H8.46289C9.15324 18.1426 9.71288 17.5829 9.71289 16.8926C9.7128 16.2023 9.15319 15.6426 8.46289 15.6426H4.83594ZM4.83594 10.752C4.14597 10.7522 3.58628 11.312 3.58594 12.002C3.58594 12.6922 4.14575 13.2518 4.83594 13.252H12.0908C12.781 13.2518 13.3408 12.6922 13.3408 12.002C13.3405 11.312 12.7808 10.7521 12.0908 10.752H4.83594ZM4.83594 5.8623C4.14581 5.86251 3.58602 6.42215 3.58594 7.1123C3.58594 7.80254 4.14575 8.3621 4.83594 8.3623H12.0908C12.781 8.36214 13.3408 7.80256 13.3408 7.1123C13.3407 6.42212 12.781 5.86247 12.0908 5.8623H4.83594Z" fill="white"/>
      </g>
    </svg>
    <FabCountBadge count={mobileNewRentals.count} />
  </button>

  <button
    type="button"
    class="qr-fab"
    onclick={() => (showGeneralQrScanner = true)}
    aria-label="QR 코드 스캔"
    title="상품 QR 스캔"
  >
    <svg xmlns="http://www.w3.org/2000/svg" width="75" height="75" viewBox="0 0 50 50" fill="none" aria-hidden="true">
      <circle cx="25" cy="25" r="25" fill="#3B2F8A"/>
      <g transform="translate(14.6, 17)">
        <path d="M16.8008 0C19.0097 0.000212977 20.8008 1.79099 20.8008 4V12C20.8008 14.209 19.0097 15.9998 16.8008 16H4C1.79104 15.9998 0 14.209 0 12V4C0 1.79099 1.79104 0.000211051 4 0H16.8008ZM10.4004 4C8.19137 4 6.40059 5.79103 6.40039 8C6.4006 10.209 8.19138 12 10.4004 12C12.6094 12 14.4002 10.209 14.4004 8C14.4002 5.79103 12.6094 4 10.4004 4ZM16.8008 2.40039C15.9172 2.40039 15.2004 3.11651 15.2002 4C15.2004 4.88348 15.9173 5.60059 16.8008 5.60059C17.6841 5.60038 18.4002 4.88335 18.4004 4C18.4002 3.11664 17.6841 2.4006 16.8008 2.40039Z" fill="white"/>
      </g>
    </svg>
  </button>
</div>

<QrScannerOverlay
  bind:open={qrOverlayOpen}
  onDetected={handleCardQrDetected}
  onClose={() => (qrOverlayOpen = false)}
/>

<QrScannerOverlay
  bind:open={showGeneralQrScanner}
  onDetected={handleGeneralQrDetected}
  onClose={() => (showGeneralQrScanner = false)}
/>

<style>
  .mob-rentals-page {
    display: flex;
    flex-direction: column;
    flex: 1;
    background: var(--cs-lilac);
  }

  .list-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 28px 21px 0;
  }
  .today-label {
    font: var(--text-m-script-14B);
    font-family: var(--font-en-d-din), var(--font-kr); /* 숫자 전용 폰트 */
    color: var(--cs-text-mid);
  }
  .toolbar-actions {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .due-btn {
    height: 30px;
    padding: 0 14px;
    border: none;
    border-radius: var(--radius-xl);
    background: rgba(59,47,138,0.08);
    color: var(--cs-purple);
    font-size: 13px;
    font-weight: 700;
    cursor: pointer;
    transition: background 0.12s, color 0.12s;
  }
  .due-btn.active { background: var(--cs-purple); color: var(--cs-white); }
  .toolbar-btn {
    display: flex;
    align-items: center;
    background: transparent;
    border: none;
    padding: 0;
    cursor: pointer;
    line-height: 0;
  }

  .no-data {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 14px;
    color: var(--cs-text-light);
    padding: 48px 20px;
  }

  .rental-card-list {
    list-style: none;
    margin: 36px 0 0;
    padding: 0 16px 40px;
    display: flex;
    flex-direction: column;
    gap: 36px;
  }
  /* 태블릿(아이패드 미니 744px 이상)은 2열 — 한 카드를 펼쳐도 옆 카드는 늘어나지 않는다 */
  @media (min-width: 744px) {
    .rental-card-list {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      align-items: start;
      column-gap: 16px;
    }
  }

  .rental-card {
    background: var(--cs-white);
    border-radius: var(--radius-lg);
    border: 1px solid transparent;
    overflow: hidden;
    transition: border-color 0.12s;
  }
  .rental-card.expanded { border-width: 2px; border-color: var(--cs-purple); }
  /* 링크로 펼친 카드가 상단 고정 GNB 에 가리지 않게 */
  .rental-card { scroll-margin-top: 90px; }

  .rental-card-summary { cursor: pointer; }

  /* 로딩 스켈레톤 — 맥박 모션은 상품상세 스켈레톤과 같은 값 */
  .skeleton-card { pointer-events: none; }
  .skel {
    display: block;
    border-radius: var(--radius-sm);
    background: var(--cs-lilac);
    animation: skel-pulse 1.5s ease-in-out infinite;
  }
  .load-more { min-height: 1px; padding: 0 16px 40px; }
  .skel-more { height: 120px; border-radius: var(--radius-lg); background: var(--cs-white); }
  .skel-badge { width: 56px; height: 24px; border-radius: var(--radius-full); }
  .skel-avatar { width: 32px; height: 32px; border-radius: 50%; flex-shrink: 0; }
  .skel-name { width: 96px; height: 16px; }
  .skel-title { width: 200px; height: 16px; }
  .skel-meta { width: 64px; height: 13px; margin-top: 8px; }
  .skel-qr { width: 50px; height: 50px; flex-shrink: 0; }
  .skel-period { width: 230px; max-width: 100%; height: 14px; margin-top: 12px; }
  .skel-code { width: 100px; height: 12px; margin-top: 10px; }
  @keyframes skel-pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.5; }
  }
  @media (prefers-reduced-motion: reduce) {
    .skel { animation: none; }
  }

  .rental-card-header {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 16px 16px;
    background: rgba(16,11,50,0.05);
    border: none;
    cursor: pointer;
    text-align: left;
  }

  .rental-card-main {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }

  .status-badge {
    flex-shrink: 0;
    font-size: 12px;
    font-weight: 700;
    padding: 4px 10px;
    border-radius: var(--radius-full);
  }

  .rental-card-customer {
    font-size: 15px;
    font-weight: 700;
    color: var(--cs-text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .rental-card-chevron {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    /* 원형 터치 호버 영역 — 눈에 보이는 화살표 주변으로 32px 원, 마진을 빼서 행 높이는 그대로 */
    width: 32px;
    height: 32px;
    margin: -9px;
    border-radius: 50%;
    transition: transform 0.15s, background 0.12s;
  }
  /* 터치(누르는 동안) 시 원형 배경 — 공식 면 토큰만 사용 */
  .rental-card-header:active .rental-card-chevron { background: var(--cs-lilac); }
  .rental-card-chevron.rotated { transform: rotate(180deg); }

  .rental-card-body {
    padding: 10px 16px 16px;
  }

  .rental-card-customer-row {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    margin-bottom: 8px;
  }

  .rental-card-product-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .rental-card-product {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  .rental-card-product-name {
    font-size: 14px;
    font-weight: 600;
    color: var(--cs-text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .rental-card-product-more { font-size: 12px; font-weight: 700; color: var(--cs-text-mid); }
  .rental-card-product-meta {
    font-size: 12px;
    color: var(--cs-text-mid);
  }

  .rental-card-qr-btn {
    flex-shrink: 0;
    width: 50px;
    height: 50px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--cs-surface-gray);
    border: none;
    border-radius: var(--radius-sm);
    color: var(--cs-purple);
    cursor: pointer;
    transition: background 0.15s, color 0.15s;
  }
  .rental-card-qr-btn svg {
    width: 28px;
    height: 28px;
  }
  .rental-card-qr-btn:hover {
    background: var(--cs-purple);
    color: var(--cs-white);
  }

  .rental-card-period {
    margin: 8px 0 0;
    font-size: 13px;
    font-family: var(--font-en-d-din), var(--font-kr); /* 숫자 전용 폰트 */
    color: var(--cs-text-mid);
  }

  .rental-card-code {
    margin: 2px 0 0;
    font-size: 12px;
    font-family: var(--font-en-d-din), var(--font-kr); /* 숫자 전용 폰트 */
    color: var(--cs-text-light);
  }

  /* 상세 패널의 숫자 UI(예약코드·품번·일시·기간 등) — 숫자 전용 폰트(D-DIN Exp), 한글은 한글 폰트로 대체. 크기·굵기는 기존 그대로 */
  .rental-card-detail-wrap :global(.info-value),
  .rental-card-detail-wrap :global(.info-value.mono),
  .rental-card-detail-wrap :global(.panel-id),
  .rental-card-detail-wrap :global(code) {
    font-family: var(--font-en-d-din), var(--font-kr);
  }

  .rental-card-detail-wrap {
    border-top: 1px solid var(--cs-lilac);
    padding: 12px 4px;
  }

  /* 패널 정보 표(제목↔출력정보) 여백 축소 — 좁은 화면에서 제목 칸이 넓어 값이 줄바꿈되던 문제(2026-11-06).
     모바일 대여현황에서만 적용(패널 기본값 PC: 제목 96px·간격 12px·좌우 14px). 제목 최대 6글자(상품 이미지) 기준 72px. */
  .rental-card-detail-wrap :global(.info-row) {
    gap: 8px;
    padding: 10px 12px;
  }
  .rental-card-detail-wrap :global(.info-label) {
    flex: 0 0 72px;
  }
  /* 무인보관함 배정정보 입력 줄(번호·비밀번호·수령/반납) — 좁은 화면에서 줄바꿈(2026-11-27, 모바일에서도 입력 가능) */
  .rental-card-detail-wrap :global(.locker-group .info-row) {
    flex-wrap: wrap;
  }
  .rental-card-detail-wrap :global(.locker-group .tracking-input) {
    flex: 1 1 120px;
    min-width: 0;
  }
  /* ── 플로팅 아이콘 메뉴 그룹 (/cms/mobile 메인 화면과 동일 스타일) ── */
  .fab-group {
    position: fixed;
    bottom: 24px;
    right: 20px;
    z-index: 100;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 11.2px; /* 아이콘 30% 축소에 맞춰 16→11.2px */
    transform: translateX(0);
  }
  /* 업스크롤 → peek(절반 숨김, 미세 감쇠) / 다운스크롤 → expand(팝아웃, 감쇠 스프링)
   * 표본 수치값 정본: .claude/rules/ui-mobile.md "그룹형 플로팅 메뉴(.fab-group) 감쇠
   * 스프링 바운스 표준" 참고 — duration은 기준값 대비 20% 단축(0.62s→0.5s, 0.28s→0.22s) */
  .fab-group:not(.peek) {
    animation: fab-pop-out 0.5s cubic-bezier(0.25, 0.1, 0.25, 1) forwards;
  }
  .fab-group.peek {
    animation: fab-peek-in 0.22s cubic-bezier(0.25, 0.1, 0.25, 1) forwards;
  }
  @keyframes fab-pop-out {
    0%   { transform: translateX(calc(50% + 20px)); }
    28%  { transform: translateX(-16.8px); }
    46%  { transform: translateX(8px); }
    61%  { transform: translateX(-4px); }
    73%  { transform: translateX(2px); }
    83%  { transform: translateX(-1px); }
    91%  { transform: translateX(0.5px); }
    100% { transform: translateX(0); }
  }
  @keyframes fab-peek-in {
    0%   { transform: translateX(0); }
    55%  { transform: translateX(52px); }
    78%  { transform: translateX(42.4px); }
    92%  { transform: translateX(46.8px); }
    100% { transform: translateX(calc(50% + 20px)); }
  }

  .rental-list-fab { position: relative; }
  .qr-fab,
  .rental-list-fab {
    width: 52.5px; /* 75px × 0.7 (Stephen 지시 2026-11-25, 플로팅 아이콘 30% 축소) */
    height: 52.5px;
    padding: 0;
    background: none;
    border: none;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: transform 0.15s;
  }
  .qr-fab svg, .rental-list-fab svg { width: 100%; height: 100%; }
  .qr-fab:active, .rental-list-fab:active { transform: scale(0.96); }
  @media (hover: hover) and (pointer: fine) {
    .qr-fab:hover, .rental-list-fab:hover { transform: scale(1.06); }
  }
</style>
