<script lang="ts">
  // 초기화면 공지배너 — 모바일(≤767px)은 바텀시트, PC는 정중앙 모달. 홈(/)에서만 마운트한다.
  // 닫으면 같은 탭(세션)에서는 다시 열지 않는다(공지가 바뀌면 id가 달라 다시 열림). 닫기: ✕ · 바깥 터치 · ESC.
  // '한번만 확인'을 켜고 닫으면 이 기기에서는 같은 공지를 다시 열지 않는다(브라우저 저장소 — 공지가 바뀌면 다시 열림).
  import { onMount } from 'svelte'
  import { goto } from '$app/navigation'
  import { safeNoticeLink } from '$lib/utils/noticeLink'

  export interface NoticeBanner {
    id: string
    title: string | null
    sub_copy: string | null
    image_url: string
    link_url: string | null
  }
  // preview: CMS 미리보기 — 저장소 확인·기록 없이 바로 열고, 이동은 하지 않으며, 닫을 때 onclose 로 알린다
  interface Props { banner: NoticeBanner | null; preview?: boolean; onclose?: () => void }
  let { banner, preview = false, onclose }: Props = $props()

  const STORAGE_KEY = 'cs_notice_banner_closed_v1'
  const ONCE_KEY = 'cs_notice_banner_once_v1'
  let once = $state(false)
  let open = $state(false)
  let dialogEl = $state<HTMLDivElement | null>(null)

  // 헤더 이미지의 평균 색(공통 컬러)으로 타이틀 바 배경을 맞추고, 글자·닫기 색은 밝기에 따라 흰색/진남색으로 자동 선택한다.
  // 이미지가 없거나 색을 읽을 수 없으면(저장소 CORS 등) 기본 흰 바 그대로 둔다.
  let headBg = $state<string | null>(null)
  let headFg = $state<string | null>(null)
  let headH = $state(0)
  // 바 색은 패널 배경의 맨 위 띠(헤더 높이만큼)로 칠한다 — 둥근 모서리 가장자리가 한 번에 부드럽게(안티앨리어싱) 처리되어 흰 테두리 단차가 생기지 않는다
  const panelBg = $derived(headBg ? `linear-gradient(${headBg}, ${headBg}) 0 0 / 100% ${headH}px no-repeat, #fff` : null)
  $effect(() => {
    const url = banner?.image_url
    headBg = null
    headFg = null
    if (!url) return
    let cancelled = false
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      if (cancelled) return
      try {
        const N = 24
        const canvas = document.createElement('canvas')
        canvas.width = N
        canvas.height = N
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        if (!ctx) return
        ctx.drawImage(img, 0, 0, N, N)
        const px = ctx.getImageData(0, 0, N, N).data
        let r = 0, g = 0, b = 0, w = 0
        for (let i = 0; i < px.length; i += 4) {
          const a = px[i + 3] / 255
          r += px[i] * a; g += px[i + 1] * a; b += px[i + 2] * a; w += a
        }
        if (w === 0) return
        r = Math.round(r / w); g = Math.round(g / w); b = Math.round(b / w)
        const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
        headBg = `rgb(${r}, ${g}, ${b})`
        headFg = lum > 0.62 ? '#100B32' : '#FFFFFF'
      } catch {
        /* 색을 읽지 못함 — 기본 흰 바 유지 */
      }
    }
    img.src = url
    return () => { cancelled = true }
  })

  onMount(() => {
    if (!banner) return
    if (preview) { open = true; return }
    let closed: string | null = null
    let seenOnce: string | null = null
    try {
      closed = sessionStorage.getItem(STORAGE_KEY)
      seenOnce = localStorage.getItem(ONCE_KEY)
    } catch { /* 저장 불가 — 그냥 열기 */ }
    if (closed === banner.id || seenOnce === banner.id) return
    open = true
  })

  // 열려 있는 동안 배경 스크롤 잠금 + 포커스
  $effect(() => {
    if (!open) return
    dialogEl?.focus()
    const html = document.documentElement
    const body = document.body
    const prevHtml = html.style.overflow
    const prevBody = body.style.overflow
    html.style.overflow = 'hidden'
    body.style.overflow = 'hidden'
    return () => {
      html.style.overflow = prevHtml
      body.style.overflow = prevBody
    }
  })

  function close(): void {
    open = false
    if (preview) { onclose?.(); return }
    if (!banner) return
    try {
      sessionStorage.setItem(STORAGE_KEY, banner.id)
      if (once) localStorage.setItem(ONCE_KEY, banner.id)
    } catch { /* 저장 불가 — 새로고침 시 다시 보일 뿐 */ }
  }
  function onKeydown(e: KeyboardEvent): void {
    if (e.key === 'Escape') close()
  }
  function onBackdropClick(e: MouseEvent): void {
    if (e.target === e.currentTarget) close()
  }
  // 저장된 링크는 이동 직전에 다시 검사한다(다른 경로로 저장된 값이어도 허용 형식이 아니면 이동하지 않고, 버튼도 보이지 않는다)
  const safeLink = $derived(safeNoticeLink(banner?.link_url))
  function openLink(): void {
    const url = safeLink
    if (!url) return
    if (preview) return
    close()
    if (url.startsWith('/')) void goto(url)
    else window.location.href = url
  }
</script>

{#if open && banner}
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div class="nb-backdrop" role="presentation" onclick={onBackdropClick}>
    <div
      class="nb-panel"
      role="dialog"
      aria-modal="true"
      aria-label={banner.title ?? '공지'}
      tabindex="-1"
      bind:this={dialogEl}
      style:background={panelBg}
      onkeydown={onKeydown}
    >
      <div class="nb-head" class:themed={headBg !== null} style:--nb-fg={headFg} bind:offsetHeight={headH}>
        <span class="nb-title">{banner.title ?? ''}</span>
        <button type="button" class="nb-close close-red" onclick={close} aria-label="닫기">✕</button>
      </div>

      <div class="nb-body">
        {#if banner.image_url}
          <img class="nb-img" src={banner.image_url} alt={banner.title ?? '공지 이미지'} />
        {/if}
        {#if banner.sub_copy}
          <p class="nb-text">{banner.sub_copy}</p>
        {/if}
      </div>

      <div class="nb-foot">
        {#if safeLink}
          <!-- 빨간 버튼 안쪽 오른쪽에 '한번만 확인' 콤보버튼을 겹쳐 둔다(버튼 안에 버튼을 넣을 수 없어 래퍼가 빨간 바탕을 맡는다) -->
          <div class="nb-cta-wrap">
            <button type="button" class="nb-cta" onclick={openLink}>자세히 보기</button>
            <button type="button" class="nb-combo-btn in-cta" class:nb-combo-active={once} aria-pressed={once} onclick={() => { once = !once }}>한번만 확인</button>
          </div>
        {:else}
          <div class="nb-combo">
            <button type="button" class="nb-combo-btn" class:nb-combo-active={once} aria-pressed={once} onclick={() => { once = !once }}>한번만 확인</button>
          </div>
        {/if}
      </div>
    </div>
  </div>
{/if}

<style>
  .nb-backdrop {
    position: fixed;
    inset: 0;
    z-index: 220;                               /* 찜 MD 시트(210·211) 위 */
    background: rgba(16, 11, 50, 0.45);
    display: flex;
    align-items: flex-end;                      /* 모바일: 바텀시트 */
    justify-content: center;
    animation: nb-fade 0.2s ease both;
  }
  @keyframes nb-fade { from { opacity: 0; } to { opacity: 1; } }

  .nb-panel {
    width: 100%;
    max-width: 720px;
    max-height: 85dvh;
    display: flex;
    flex-direction: column;
    background: var(--cs-white);
    border-radius: 30px 30px 0 0;
    outline: none;
    animation: nb-up 0.3s cubic-bezier(0.2, 0.9, 0.3, 1) both;
  }
  @keyframes nb-up { from { transform: translateY(100%); } to { transform: translateY(0); } }

  .nb-head {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 25px 12px;
  }
  .nb-title { font: 700 15px/140% var(--font-kr); color: var(--nb-fg, var(--cs-text)); min-width: 0; overflow-wrap: anywhere; }
  .nb-close {
    flex-shrink: 0;
    min-width: 44px; min-height: 44px;                /* 찜 MD 시트(WishMdSheet)와 같은 터치 영역 */
    margin: -12px -12px -12px 0;                       /* 모바일: 터치 영역은 유지하고 줄 높이만 줄인다 */
    border: none;
    background: none;
    cursor: pointer;
    font-size: 15px;
    line-height: 1;
    color: var(--nb-fg, var(--cs-red-badge));
    -webkit-tap-highlight-color: transparent;
  }
  .nb-close:hover { color: var(--nb-fg, var(--cs-red)); }
  .themed .nb-close:hover { opacity: 0.7; }

  .nb-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 0 25px 16px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  /* 헤더 이미지 — 모달 좌우 끝까지(100%) 채우고, 세로는 고정 높이로 제한: 중앙 기준 대칭으로 확대·잘라 채운다 */
  .nb-img {
    display: block;
    width: calc(100% + 50px);
    margin: 0 -25px;
    height: 180px;
    object-fit: cover;
    object-position: center;
    border-radius: 0;
  }
  .nb-text {
    margin: 0;
    font: var(--text-m-body-16L);
    color: var(--cs-text);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .nb-foot { flex-shrink: 0; padding: 0 25px calc(24px + env(safe-area-inset-bottom)); }
  .nb-foot { display: flex; flex-direction: column; gap: 10px; }
  .nb-combo { display: flex; justify-content: flex-end; }
  /* 콤보버튼(front-uiux §16) 소형 — 보더 #DCDCDC 1.5px · 선택 시 보라 채움 · 반경 30px, 호버는 배경만 */
  .nb-combo-btn {
    padding: 5px 12px;
    border-radius: var(--radius-xl);
    border: 1.5px solid #DCDCDC;
    background: #fff;
    color: var(--cs-text);
    font-size: 11px;
    font-weight: 700;
    cursor: pointer;
    transition: background 0.18s, color 0.18s;
    white-space: nowrap;
  }
  .nb-combo-btn:hover { background: #F5F4FA; }
  .nb-combo-btn.nb-combo-active { border-color: var(--cs-purple); background: var(--cs-purple); color: #fff; }
  .nb-cta-wrap {
    position: relative;
    height: 44px;
    border-radius: var(--radius-xl);            /* 30px */
    background: var(--cs-red-badge);
    transition: background 0.15s;
  }
  .nb-cta-wrap:hover { background: var(--cs-red); }
  .nb-cta {
    display: flex; align-items: center; justify-content: center;
    width: 100%; height: 100%;
    padding: 0 20px;
    border: none;
    border-radius: var(--radius-xl);
    background: transparent;
    color: var(--cs-white);
    font: var(--text-m-body-16B);
    cursor: pointer;
  }
  /* 빨간 버튼 안쪽 — 빨강과 같은 계열의 면(별도 색·테두리 없음): 꺼짐=살짝 어두운 빨강 / 켜짐=밝은 빨강(흰 반투명), 글자는 모두 흰색 */
  .nb-combo-btn.in-cta {
    position: absolute; right: 10px; top: 50%; transform: translateY(-50%);
    border-color: transparent;
    background: rgba(0, 0, 0, 0.14);
    color: #fff;
  }
  .nb-combo-btn.in-cta:hover { background: rgba(0, 0, 0, 0.22); }
  .nb-combo-btn.in-cta.nb-combo-active { background: rgba(255, 255, 255, 0.34); color: #fff; }
  .nb-combo-btn.in-cta.nb-combo-active:hover { background: rgba(255, 255, 255, 0.42); }
  .nb-body:last-child { padding-bottom: calc(24px + env(safe-area-inset-bottom)); }

  /* PC: 정중앙 레이어 모달 */
  @media (min-width: 768px) {
    .nb-backdrop { align-items: center; }
    .nb-panel {
      width: 520px;
      max-height: 80dvh;
      border-radius: var(--radius-xl);
      animation: nb-pop 0.22s ease both;
    }
    .nb-head { padding: 10px 32px 10px 32px; }
    .nb-close { margin: -10px -12px -10px 0; }
    .nb-title { font: 700 16px/150% var(--font-kr); }
    .nb-close { font-size: 16px; }
    .nb-body { padding: 0 32px 20px; }
    .nb-img { width: calc(100% + 64px); margin: 0 -32px; height: 220px; }
    .nb-text { font: var(--text-pc-body-14); }
    .nb-foot { padding: 0 32px 32px; }
    .nb-cta-wrap { height: 50px; }
    .nb-cta { padding: 0 30px; font: var(--text-pc-title-16); }
    .nb-combo-btn.in-cta { right: 12px; }
    .nb-body:last-child { padding-bottom: 32px; }
  }
  @keyframes nb-pop { from { opacity: 0; transform: scale(0.96); } to { opacity: 1; transform: scale(1); } }

  @media (prefers-reduced-motion: reduce) {
    .nb-backdrop, .nb-panel { animation-duration: 0.01ms; }
  }
</style>
