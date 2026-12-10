<script lang="ts">
  // 예약 상세 팝오버 — 홈 간트와 상담 화면 '최근 예약'이 같이 쓴다(2026-12-10, 홈 간트에서 분리)
  import { fly } from 'svelte/transition'
  import type { ComponentProps } from 'svelte'
  import RentalDetailPanel from '$lib/components/cms/RentalDetailPanel.svelte'

  interface Props {
    row: ComponentProps<typeof RentalDetailPanel>['row']
    /** 클릭한 요소의 화면 좌표 — 그 옆에 뜬다 */
    anchorRect: { top: number; bottom: number; left: number; right: number } | null
    cmsRole?: string | null
    showChatButton?: boolean
    onclose: () => void
    onrefresh: ComponentProps<typeof RentalDetailPanel>['onrefresh']
  }
  let { row, anchorRect, cmsRole = null, showChatButton = false, onclose, onrefresh }: Props = $props()

  const POPOVER_W = 440

  // 클릭 지점 우측에 기본 노출, 화면 밖으로 넘치면 좌측으로 뒤집고, 상하좌우 뷰포트 안으로 클램프.
  // 클릭 지점이 화면 하단 절반이면 위로 펼치고, 각 방향의 실제 남은 공간을 max-height 로 정해 넘침을 막는다(2026-08-13)
  let popoverStyle = $derived.by(() => {
    if (!anchorRect) return ''
    const vw = window.innerWidth
    const vh = window.innerHeight
    const MARGIN = 16
    const width = Math.min(POPOVER_W, vw - MARGIN * 2)

    let left = anchorRect.right + 12
    if (left + width > vw - MARGIN) left = anchorRect.left - width - 12
    left = Math.max(MARGIN, Math.min(left, vw - width - MARGIN))

    const openUpward = anchorRect.top > vh / 2
    if (openUpward) {
      const bottom = Math.max(MARGIN, vh - anchorRect.bottom)
      const maxHeight = Math.max(200, anchorRect.bottom - MARGIN)
      return `left:${left}px; bottom:${bottom}px; width:${width}px; max-height:${maxHeight}px;`
    }
    const top = Math.max(MARGIN, anchorRect.top)
    const maxHeight = Math.max(200, vh - top - MARGIN)
    return `left:${left}px; top:${top}px; width:${width}px; max-height:${maxHeight}px;`
  })
</script>

<div class="gantt-detail-overlay" style={popoverStyle} transition:fly={{ y: 8, duration: 160 }}>
  <!-- cmsRole 미전달 시 패널이 매니저 이상 전용 조회(두발히어로 배송정보 등)를 건너뛰어 운송장이 반영되지 않았다(2026-11-27). 예약 전환 시 이전 카드 상태가 남지 않도록 {#key} -->
  {#key row.reservation_id}
    <RentalDetailPanel
      {row}
      {cmsRole}
      {showChatButton}
      {onclose}
      {onrefresh}
      isRentalView={row.status !== 'hold'}
    />
  {/key}
</div>

<style>
  /* ── 상세 패널 오버레이 — 우측 고정 드로어 ─────────────────────────────── */
  /* RentalDetailPanel 자체는 포지셔닝이 없는(height:100%) 순수 콘텐츠 박스라
     감싸는 컨테이너가 반드시 필요(§위 주석 참고) */
  /* left/top/width는 popoverStyle(script)에서 클릭 지점 기준으로 인라인 계산해 지정 */
  .gantt-detail-overlay {
    position: fixed;
    max-height: 80vh;
    overflow-y: auto;
    z-index: 200;
    border-radius: var(--cms-radius-md);
    box-shadow: 0 8px 32px rgba(16, 11, 50, 0.18);
  }

  /* 홈 간트 상세 카드 헤더 최소 구성(2026-11-27, Stephen): '대여' 라벨은 불필요, 상태 배지는 바로 아래 여정 스텝퍼가 같은 상태를 이미 보여주므로 숨긴다.
     (좁은 카드에서 배지 글자가 세로로 꺾여 100px 높이로 늘어나던 문제 해소 — 공용 패널은 다른 화면에서 그대로 노출) */
  .gantt-detail-overlay :global(.panel-label),
  .gantt-detail-overlay :global(.panel-status) {
    display: none;
  }

  /* 상세 카드(440px) 헤더에 채팅 버튼까지 한 줄에 담는다 */
  .gantt-detail-overlay :global(.panel-header-actions--chat) { gap: 4px; }
  .gantt-detail-overlay :global(.panel-header-actions--chat .btn-header-action) { padding: 0 12px; }
</style>
