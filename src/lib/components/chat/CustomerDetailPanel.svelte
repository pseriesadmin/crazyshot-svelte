<script lang="ts">
  import { identityRequiredMet, foreignRequiredMet } from '$lib/utils/docApproval'
  import MoreDotsIconButton from '$lib/components/common/MoreDotsIconButton.svelte'

  // GSD-6: P2-1 고객 상세정보 패널 — get_chat_customer_detail RPC 응답 렌더링
  // 기존 5필드(이메일·회원코드·등급·크레이지스코어·블랙리스트) + 신규 필드(이름·전화·인증·구독·예약)
  //
  // 채팅 대화 영역 우측에 겹쳐 노출되는 상시 카드로 전환 — 이전에는 chat-header 하단의
  // 접기/펼치기 스트립이었으나, 이제 대화 목록 영역(chat-messages) 내부 우측에 플로팅으로
  // 노출된다. 헤더 customer-strip에 있던 등급·크레이지스코어·블랙리스트 배지도 여기로 이동해
  // 함께 렌더링 — 읽기전용 표시 전용(수정·삭제 폼 없음).
  //
  // 스타일은 RentalDetailPanel.svelte(대여상세패널)의 패널헤더·섹션타이틀·info-section/info-row
  // 패턴을 그대로 반영해 CMS 디테일 패널 공통 톤앤매너로 통일한다.

  interface ReservationItem {
    id: string
    status: string
    start_date: string | null
    end_date: string | null
    product_name: string | null
    created_at: string
  }

  interface CustomerDetail {
    profile: {
      name: string | null
      phone: string | null
      is_student: boolean | null
      is_foreign: boolean | null
      identity_type: string[] | null
      identity_verified_at: string | null
      identity_doc_url: string[] | null
      foreign_verified_at: string | null
      foreign_doc_url: string | null
      foreign_doc_urls: string[] | null
      /** 승인 시각·외국인 서류 종류 — 없으면(구 응답) 승인 상태를 판정하지 않고 '등록완료'로 표시 */
      identity_approved_at?: string | null
      foreign_approved_at?: string | null
      foreign_type?: string[] | null
    }
    subscription: {
      plan_name: string | null
    } | null
    reservations: ReservationItem[]
  }

  interface CustomerSummary {
    user_id: string
    email: string | null
    member_code: string | null
    membership_grade: string | null
    credit_score: number | null
    blacklisted: boolean
  }

  interface Props {
    detail: CustomerDetail | null
    summary?: CustomerSummary | null
    isLoading?: boolean
    /** 본인증명/외국인증명 미등록·만료 시 노출되는 "요청" 버튼 클릭 콜백 — 실제 발송은
        AdminChatPanel(부모)이 담당(session_id를 이미 알고 있는 쪽에서 처리) */
    onrequestdoc?: (docType: 'identity' | 'foreign') => void
    /** 요청 전송 중인 문서 유형(버튼 비활성화용) — 부모가 관리 */
    requestingDocType?: 'identity' | 'foreign' | null
    /** 모바일 전용: 주면 기본정보 제목줄 우측 끝에 닫기(✕) 버튼을 보인다(고객정보 보기 닫기) */
    onclose?: () => void
    /** 최근 예약을 누르면 대여 상세 팝오버를 연다(2026-12-10) */
    onopenreservation?: (reservationId: number, anchor: DOMRect) => void
  }

  let { detail, summary = null, isLoading = false, onrequestdoc, requestingDocType = null, onclose, onopenreservation }: Props = $props()

  // 본인증명·외국인증명 — 등록일(verified_at) 기준 6개월 경과 시 자동 만료(Stephen 2026-08-27 확정)
  const DOC_VALID_MONTHS = 6

  function isDocExpired(verifiedAt: string | null): boolean {
    if (!verifiedAt) return false
    const expiresAt = new Date(verifiedAt)
    expiresAt.setMonth(expiresAt.getMonth() + DOC_VALID_MONTHS)
    return expiresAt.getTime() < Date.now()
  }

  // 서류 상태 — 필수 서류 조합 충족 여부와 관리자 승인 여부까지 반영한다(2026-10-15).
  //   none: 미등록 / incomplete: 일부만 등록(필수 조합 미충족) / pending: 등록했으나 승인 대기(승인 취소·재제출 포함) / approved: 승인 완료
  //   승인 시각 필드가 응답에 없으면(approvedAt === undefined) 승인 판정 없이 기존처럼 등록 여부만 본다('registered').
  type DocState = 'none' | 'incomplete' | 'pending' | 'approved' | 'registered'
  type DocStatus = { state: DocState; registered: boolean; expired: boolean; count: number }

  function docStatus(
    urls: string[] | null | undefined,
    verifiedAt: string | null,
    approvedAt: string | null | undefined,
    requiredMet: boolean,
  ): DocStatus {
    const count = urls?.length ?? 0
    const registered = count > 0
    const expired = registered && isDocExpired(verifiedAt)
    let state: DocState = 'none'
    if (registered) {
      if (approvedAt === undefined) state = 'registered'
      else if (!requiredMet) state = 'incomplete'
      else if (approvedAt && (!verifiedAt || approvedAt >= verifiedAt)) state = 'approved'
      else state = 'pending'
    }
    return { state, registered, expired, count }
  }

  // 요청 버튼: 미등록·필수 서류 미비·만료일 때만(승인대기·승인완료는 이미 등록한 상태)
  function needsRequest(st: DocStatus): boolean {
    return !st.registered || st.expired || st.state === 'incomplete'
  }

  let identityStatus = $derived(docStatus(
    detail?.profile.identity_doc_url, detail?.profile.identity_verified_at ?? null,
    detail?.profile.identity_approved_at, identityRequiredMet(detail?.profile.identity_type),
  ))
  let foreignStatus  = $derived(docStatus(
    detail?.profile.foreign_doc_urls, detail?.profile.foreign_verified_at ?? null,
    detail?.profile.foreign_approved_at, foreignRequiredMet(detail?.profile.foreign_type),
  ))

  const STATUS_KO: Record<string, string> = {
    draft: '임시', hold: '신청대기', confirmed: '계약완료', shipped: '반출중', in_use: '대여중',
    return_requested: '반납중', returned: '반납완료', completed: '완료', cancelled: '취소', expired: '만료',
    damage_claimed: '파손신고',
  }

  const GRADE_LABEL: Record<string, string> = {
    none: 'NONE', easy: 'EASY', pop: 'POP', crazy: 'CRAZY', admin: 'ADMIN',
  }

  function scoreClass(score: number): string {
    if (score >= 85) return 'score-high'
    if (score >= 70) return 'score-mid'
    if (score >= 50) return 'score-low'
    return 'score-critical'
  }

  // 전화번호 표시 — 숫자만 저장된 값에 하이픈을 넣어 보여 준다(CMS 고객 패널 formatPhone과 같은 규칙, 표시 전용)
  function fmtPhone(raw: string | null | undefined): string {
    const d = (raw ?? '').replace(/[^0-9]/g, '')
    if (!d) return '—'
    if (d.length <= 3) return d
    if (d.length <= 7) return `${d.slice(0, 3)}-${d.slice(3)}`
    if (d.length <= 11) return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`
    return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7, 11)}`
  }

  function fmtDate(iso: string | null): string {
    if (!iso) return '—'
    return iso.slice(0, 10)
  }
</script>

<div class="cdp">
  <div class="panel-body">
    {#if isLoading}
      <div class="cdp-loading">불러오는 중...</div>
    {:else if !detail && !summary}
      <div class="cdp-empty">정보를 불러올 수 없습니다.</div>
    {:else}
      {#if summary?.blacklisted}
        <div class="blacklist-alert" role="alert">
          <span class="blacklist-alert-title">블랙리스트 고객</span>
          <span class="blacklist-alert-desc">예약 승인·계약·혜택 안내 전에 확인해 주세요.</span>
        </div>
      {/if}
      <!-- 기본정보 -->
      <div class="section-title section-title--row">
        <span>기본정보</span>
        <span class="title-actions">
          {#if summary?.user_id && !onclose}
            <!-- 더보기 → 고객 관리 메뉴의 해당 고객 패널(기본정보 탭)로 새 탭 랜딩 — 모바일(닫기 버튼 노출 모드)에서는 숨긴다 -->
            <MoreDotsIconButton
              href={`/cms/customers?selected=${encodeURIComponent(summary.user_id)}&tab=info`}
              label="고객 관리에서 기본정보 열기"
            />
          {/if}
          {#if onclose}
            <!-- 공통 닫기 버튼(close-red, cms-uiux §0-10-A-1) -->
            <button class="close-btn" type="button" aria-label="패널 닫기" onclick={onclose}>✕</button>
          {/if}
        </span>
      </div>
      <div class="info-section">
        <div class="info-row">
          <span class="info-label">이름</span>
          <span class="info-value fw-bold">{detail?.profile.name ?? '—'}</span>
        </div>
        <div class="info-row">
          <span class="info-label">아이디</span>
          <span class="info-value">{summary?.email ?? '—'}</span>
        </div>
        <div class="info-row">
          <span class="info-label">전화번호</span>
          <span class="info-value">{fmtPhone(detail?.profile.phone)}</span>
        </div>
        <div class="info-row">
          <span class="info-label">회원코드</span>
          <span class="info-value mono">{summary?.member_code ?? '—'}</span>
        </div>
        {#if summary?.membership_grade || summary?.blacklisted}
          <div class="info-row">
            <span class="info-label">등급</span>
            <span class="info-value">
              {#if summary?.membership_grade}
                <span class="panel-status grade-{summary.membership_grade}">
                  {GRADE_LABEL[summary.membership_grade] ?? summary.membership_grade.toUpperCase()}
                </span>
              {/if}
              {#if summary?.blacklisted}
                <span class="badge-danger">블랙리스트</span>
              {/if}
            </span>
          </div>
        {/if}
        <div class="info-row">
          <span class="info-label">스코어</span>
          <span class="info-value">
            {#if summary?.credit_score !== null && summary?.credit_score !== undefined}
              <span class="cs-score {scoreClass(summary.credit_score)}">{summary.credit_score}점</span>
            {:else}
              —
            {/if}
          </span>
        </div>
      </div>

      <!-- 본인증명 · 외국인증명 (파일 등록 목록, 2026-08-27) -->
      <div class="section-title">본인증명 · 외국인증명</div>
      <div class="info-section">
        <div class="info-row">
          <span class="info-label">본인증명</span>
          <span class="info-value doc-value">
            {#if identityStatus.expired}
              <span class="doc-status doc-expired">만료됨</span>
            {:else if identityStatus.state === 'approved'}
              <span class="doc-status doc-ok">승인완료 ({identityStatus.count}개, {fmtDate(detail?.profile.identity_verified_at ?? null)})</span>
            {:else if identityStatus.state === 'pending'}
              <span class="doc-status doc-pending">승인대기 ({identityStatus.count}개, {fmtDate(detail?.profile.identity_verified_at ?? null)})</span>
            {:else if identityStatus.state === 'incomplete'}
              <span class="doc-status doc-expired">필수 서류 미비 ({identityStatus.count}개)</span>
            {:else if identityStatus.registered}
              <span class="doc-status doc-ok">등록완료 ({identityStatus.count}개, {fmtDate(detail?.profile.identity_verified_at ?? null)})</span>
            {:else}
              <span class="doc-status doc-none">미등록</span>
            {/if}
            {#if needsRequest(identityStatus)}
              <button
                type="button"
                class="doc-request-btn"
                disabled={requestingDocType === 'identity'}
                onclick={() => onrequestdoc?.('identity')}
              >{requestingDocType === 'identity' ? '전송 중...' : '요청'}</button>
            {/if}
          </span>
        </div>
        <div class="info-row">
          <span class="info-label">외국인증명</span>
          <span class="info-value doc-value">
            {#if foreignStatus.expired}
              <span class="doc-status doc-expired">만료됨</span>
            {:else if foreignStatus.state === 'approved'}
              <span class="doc-status doc-ok">승인완료 ({foreignStatus.count}개, {fmtDate(detail?.profile.foreign_verified_at ?? null)})</span>
            {:else if foreignStatus.state === 'pending'}
              <span class="doc-status doc-pending">승인대기 ({foreignStatus.count}개, {fmtDate(detail?.profile.foreign_verified_at ?? null)})</span>
            {:else if foreignStatus.state === 'incomplete'}
              <span class="doc-status doc-expired">필수 서류 미비 ({foreignStatus.count}개)</span>
            {:else if foreignStatus.registered}
              <span class="doc-status doc-ok">등록완료 ({foreignStatus.count}개, {fmtDate(detail?.profile.foreign_verified_at ?? null)})</span>
            {:else}
              <span class="doc-status doc-none">미등록</span>
            {/if}
            {#if needsRequest(foreignStatus)}
              <button
                type="button"
                class="doc-request-btn"
                disabled={requestingDocType === 'foreign'}
                onclick={() => onrequestdoc?.('foreign')}
              >{requestingDocType === 'foreign' ? '전송 중...' : '요청'}</button>
            {/if}
          </span>
        </div>
      </div>

      <!-- 멤버십 -->
      <div class="section-title">멤버십</div>
      <div class="info-section">
        <div class="info-row">
          <span class="info-label">구독 상태</span>
          <span class="info-value">
            {#if detail?.subscription}
              {detail.subscription.plan_name ?? '구독중'}
            {:else}
              미가입
            {/if}
          </span>
        </div>
      </div>

      <!-- 최근 예약 -->
      <div class="section-title">최근 예약</div>
      {#if detail && detail.reservations.length > 0}
        <ul class="cdp-reserve-list">
          {#each detail.reservations as r (r.id)}
            <li>
              <button type="button" class="cdp-reserve-item" onclick={(e) => onopenreservation?.(Number(r.id), e.currentTarget.getBoundingClientRect())} title="대여 정보 보기">
                <span class="cdp-reserve-status status-{r.status}">{STATUS_KO[r.status] ?? r.status}</span>
                <span class="cdp-reserve-product">{r.product_name ?? '상품 정보 없음'}</span>
                <span class="cdp-reserve-period">
                  {fmtDate(r.start_date)} ~ {fmtDate(r.end_date)}
                </span>
              </button>
            </li>
          {/each}
        </ul>
      {:else}
        <div class="info-section">
          <div class="info-row">
            <span class="info-label">예약 내역</span>
            <span class="info-value">없음</span>
          </div>
        </div>
      {/if}
    {/if}
  </div>
</div>

<style>
  .cdp {
    height: 100%;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  /* 등급 배지 — RentalDetailPanel.svelte .panel-status 반영 (기본정보 섹션 내 값으로 사용) */
  .panel-status {
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: var(--radius-sm);
    font: var(--text-pc-script-12);
    font-weight: 700;
    background: rgba(59,47,138,0.10);
    color: var(--cs-purple);
  }
  .panel-status.grade-none  { background: var(--cs-surface-gray); color: var(--cs-text-mid); }
  .panel-status.grade-easy  { background: rgba(14,165,233,0.12);  color: var(--cs-info); }
  .panel-status.grade-pop   { background: rgba(59,47,138,0.10);   color: var(--cs-purple); }
  .panel-status.grade-crazy { background: rgba(255,69,0,0.12);    color: var(--cs-orange); }
  .panel-status.grade-admin { background: var(--cs-lilac);        color: var(--cs-purple-dark); }

  /* 블랙리스트 경고 배너 — 패널 최상단 */
  .blacklist-alert {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 10px 12px;
    margin-bottom: 12px;
    border-radius: var(--radius-sm);
    background: var(--cs-red-xlight);
    color: var(--cs-red-badge);
  }
  .blacklist-alert-title { font: var(--text-pc-body-14); font-weight: 700; }
  .blacklist-alert-desc { font: var(--text-pc-script-12); }

  .badge-danger {
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: var(--radius-sm);
    font: var(--text-pc-script-12);
    font-weight: 700;
    background: rgba(255,53,53,0.10);
    color: var(--cs-red-badge);
  }

  /* 패널 바디 — RentalDetailPanel.svelte .panel-body 반영 */
  .panel-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    /* 왼쪽 28px — 가로폭 조절 손잡이(경계에서 오른쪽 24px 영역, 막대는 약 12px 지점)와 내용 사이 여백 확보(2026-10-20, 최소 폭에서 겹쳐 보이던 문제) */
    padding: 16px 20px 20px 28px;
    display: block;
  }
  .panel-body > * + * {
    margin-top: 10px;
  }

  .cdp-loading, .cdp-empty {
    font: 400 12px/1.5 'Noto Sans KR', sans-serif;
    color: var(--cs-text-light);
    padding: 4px 0;
  }

  /* 섹션 타이틀 — RentalDetailPanel.svelte .section-title 반영 */
  .section-title {
    font: var(--text-pc-script-12);
    font-weight: 700;
    color: var(--cs-text-mid);
    padding: 4px 0 2px;
  }
  /* 타이틀 우측에 더보기 아이콘 버튼을 두는 행 — 타이틀은 좌측, 버튼은 우측 끝 */
  .section-title--row {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .title-actions { display: inline-flex; align-items: center; gap: 4px; }

  /* 공통 닫기 버튼 close-red — cms-uiux.md §0-10-A-1 표준 */
  .close-btn {
    flex-shrink: 0;
    width: 28px; height: 28px; min-height: 28px;
    display: flex; align-items: center; justify-content: center;
    background: transparent; border: none; border-radius: var(--radius-sm);
    color: var(--cs-text-light); font-size: 14px; cursor: pointer;
    transition: background 0.12s, color 0.12s;
  }
  .close-btn:hover { background: rgba(255, 53, 53, 0.08); color: var(--cs-red-badge); }

  /* 정보 섹션 — RentalDetailPanel.svelte .info-section/.info-row 반영 */
  .info-section {
    display: flex;
    flex-direction: column;
    gap: 0;
    border: 1px solid var(--cs-lilac);
    border-radius: var(--cms-radius-sm);
    overflow: hidden;
  }
  .info-row {
    display: flex;
    align-items: center;
    padding: 10px 14px;
    border-bottom: 1px solid var(--cs-lilac);
    gap: 12px;
  }
  .info-row:last-child { border-bottom: none; }

  .info-label {
    flex: 0 0 54px;
    font: var(--text-pc-descript-10);
    color: var(--cs-text-mid);
  }
  .info-value {
    flex: 1;
    font: var(--text-pc-body-14);
    color: var(--cs-text);
    word-break: break-all;
  }
  .mono    { font-family: monospace; }
  .fw-bold { font-weight: 700; }

  .cs-score {
    font: var(--text-pc-script-12);
    font-weight: 700;
  }
  .cs-score.score-high     { color: var(--cs-success-light); }
  .cs-score.score-mid      { color: var(--cs-text-mid); }
  .cs-score.score-low      { color: var(--cs-warning); }
  .cs-score.score-critical { color: var(--cs-red-badge); }

  /* 본인증명·외국인증명 상태 + 요청 버튼 */
  /* 상태 텍스트(좌) + 요청 버튼(우측 끝) 수평 배열 */
  .doc-value {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    /* 폭이 좁아 상태 글자와 요청 버튼이 한 줄에 못 들어가면 버튼이 아래 줄로 내려간다(글자를 눌러 세로로 쪼개지 않는다) */
    flex-wrap: wrap;
  }
  .doc-status {
    font: var(--text-pc-script-12);
    font-weight: 700;
    /* "미등록" 같은 짧은 상태 글자는 줄어들거나 글자 단위로 꺾이지 않게 고정 */
    white-space: nowrap;
    flex-shrink: 0;
  }
  .doc-status.doc-expired { white-space: nowrap; }
  .doc-status.doc-ok      { color: var(--cs-success-light); }
  .doc-status.doc-none    { color: var(--cs-text-light); }
  .doc-status.doc-expired { color: var(--cs-warning); }
  /* 승인대기 문구(개수·날짜)는 길어서 단어 단위로 줄바꿈 — 글자 단위로 꺾이지 않게 keep-all */
  .doc-status.doc-pending { color: var(--cs-warning); white-space: normal; word-break: keep-all; flex: 1 1 auto; min-width: 0; }

  /* cms-uiux.md §0-10-F DetailPanel 전용 버튼 — 소형(행 단위 실행 버튼) */
  .doc-request-btn {
    margin-left: auto;
    min-width: 78px;
    text-align: center;
    flex-shrink: 0;
    font-size: 12px;
    font-weight: 700;
    line-height: 1.4;
    padding: 8px 14px;
    border: 1px solid var(--cs-text-mid);
    border-radius: var(--cms-radius-sm);
    background: var(--cs-surface-gray);
    color: var(--cs-text-mid);
    cursor: pointer;
    white-space: nowrap;
    transition: background 0.15s, color 0.15s;
  }
  .doc-request-btn:hover:not(:disabled) { background: var(--cs-text-mid); color: var(--cs-white); }
  .doc-request-btn:disabled { opacity: 0.5; cursor: default; }

  .cdp-reserve-list {
    list-style: none;
    padding: 0;
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .cdp-reserve-item {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 8px;
    background: var(--cs-surface-gray);
    border-radius: var(--radius-sm);
    width: 100%;
    border: none;
    font: inherit;
    color: inherit;
    text-align: left;
    cursor: pointer;
    transition: background 0.12s;
  }
  .cdp-reserve-item:hover { background: var(--cs-lilac); }

  .cdp-reserve-status {
    font: 700 10px/1 'Noto Sans KR', sans-serif;
    padding: 2px 5px;
    border-radius: 3px;
    flex-shrink: 0;
    white-space: nowrap;
  }

  /* 대여 상태별 색상 (rental-lifecycle.md 기준) */
  .status-draft            { background: rgba(59,47,138,0.08); color: var(--cs-purple); }
  .status-hold             { background: rgba(255,69,0,0.1);  color: var(--cs-orange); }
  .status-confirmed        { background: rgba(59,47,138,0.1); color: var(--cs-purple); }
  .status-shipped,
  .status-in_use           { background: rgba(46,204,113,0.1); color: #27ae60; }
  .status-return_requested { background: rgba(255,69,0,0.08); color: var(--cs-orange); }
  .status-returned,
  .status-completed        { background: rgba(16,11,50,0.06); color: var(--cs-text-mid); }
  .status-cancelled,
  .status-expired,
  .status-damage_claimed   { background: rgba(255,53,53,0.08); color: var(--cs-red-badge); }

  .cdp-reserve-product {
    font: 400 11px/1.4 'Noto Sans KR', sans-serif;
    color: var(--cs-text);
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .cdp-reserve-period {
    font: 400 10px/1 'Noto Sans KR', sans-serif;
    color: var(--cs-text-light);
    white-space: nowrap;
    flex-shrink: 0;
  }

  /* ── 영역 폭에 맞춘 유연한 배치 (2026-10-20) — 부모(AdminChatPanel .customer-info-float, 컨테이너 이름 cinfo)의 폭 기준 ── */
  /* 좁을 때(약 280px 이하): 라벨을 값 위로 쌓고 여백을 줄인다 */
  @container cinfo (max-width: 280px) {
    .panel-body { padding: 12px 12px 16px 28px; } /* 왼쪽은 손잡이 여백(28px) 유지 */
    .info-row { flex-direction: column; align-items: stretch; gap: 2px; padding: 8px 10px; }
    .info-label { flex: 0 0 auto; }
    .info-value { flex: 0 1 auto; }
    .doc-value { width: 100%; }
    .cdp-reserve-item { flex-wrap: wrap; row-gap: 2px; }
    .cdp-reserve-product { flex-basis: 100%; white-space: normal; }
  }
  /* 넓을 때(약 420px 이상): 라벨 칸과 여백을 넓혀 한눈에 읽기 좋게 */
  @container cinfo (min-width: 420px) {
    .panel-body { padding: 20px 28px 24px; }
    .info-label { flex: 0 0 60px; }
    .info-row { padding: 12px 18px; }
  }
</style>
