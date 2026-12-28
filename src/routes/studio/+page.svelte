<script lang="ts">
  // 크레이지 스튜디오 — 브라우저 안에서만 동작하는 영상·소리 변환/재생 도구(서버 전송 없음)
  import { onMount } from 'svelte'
  import { beforeNavigate } from '$app/navigation'
  import StudioPlayer from '$lib/components/studio/StudioPlayer.svelte'
  import StudioFileList from '$lib/components/studio/StudioFileList.svelte'
  import StudioConvertPanel from '$lib/components/studio/StudioConvertPanel.svelte'
  import StudioGuide from '$lib/components/studio/StudioGuide.svelte'
  import { StudioState } from '$lib/components/studio/studioState.svelte'

  const GUIDE_KEY = 'cs_studio_guide_v1'
  const studio = new StudioState()

  let guideOpen = $state(false)
  let engineDialog = $state<HTMLDialogElement>()

  onMount(() => {
    const uaData = (navigator as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData
    studio.start(navigator.userAgent, navigator.maxTouchPoints, !!uaData?.mobile)
    let seen = false
    try { seen = localStorage.getItem(GUIDE_KEY) === '1' } catch { /* 저장소를 못 읽으면 처음 온 것으로 처리 */ }
    const timer = seen ? undefined : setTimeout(() => (guideOpen = true), 700)
    return () => {
      clearTimeout(timer)
      studio.dispose()
    }
  })

  // 저장 안 한 변환 결과가 있거나 변환 중이면 화면을 벗어나기 전에 확인
  beforeNavigate((navigation) => {
    if (!studio.dirty) return
    if (navigation.type === 'leave' || !confirm('저장하지 않은 변환 결과가 있어요. 이 화면을 벗어날까요?')) navigation.cancel()
  })

  function closeGuide(forever: boolean): void {
    guideOpen = false
    if (!forever) return
    try { localStorage.setItem(GUIDE_KEY, '1') } catch { /* 저장 불가여도 동작에는 문제 없음 */ }
  }
</script>

<svelte:head>
  <title>CRAZYSHOT Media Studio</title>
  <meta name="description" content="영상·소리 파일을 서버에 올리지 않고 브라우저 안에서 변환하고 재생하는 크레이지샷 미디어 스튜디오" />
</svelte:head>

<div class="studio-root">
  <div class="studio-wrap">
    <header>
      <h1>CRAZYSHOT Media Studio</h1>
      <span class="sp"></span>
      <button type="button" class="cs-btn cs-btn--secondary" onclick={() => (guideOpen = true)}>사용 방법</button>
      <button type="button" class="cs-btn cs-btn--secondary engine-btn" aria-haspopup="dialog" onclick={() => engineDialog?.showModal()}>
        <span class="dot" class:ok={studio.engineStatus === 'ok'} class:err={studio.engineStatus === 'err'}></span>
        엔진 정보
      </button>
    </header>

    <main class="grid">
      <div class="stage-col"><StudioPlayer {studio} /></div>
      <div class="side-col">
        <StudioFileList {studio} />
        <StudioConvertPanel {studio} />
      </div>
    </main>

    <p class="cs-card notice" role="note">브라우저 편의 기능이라 변환·재생 오류나 원본 손실은 크레이지샷에서 책임지지 않아요. <b>꼭 원본은 따로 백업해 주세요!</b></p>
  </div>

  <StudioGuide open={guideOpen} onclose={closeGuide} />
</div>

<dialog bind:this={engineDialog} aria-labelledby="engine-title">
  <div class="dh">
    <h3 id="engine-title">엔진 정보</h3>
    <button type="button" class="close" aria-label="닫기" onclick={() => engineDialog?.close()}>✕</button>
  </div>
  <dl>
    <dt>상태</dt><dd>{studio.engineText}</dd>
    <dt>엔진</dt><dd>@ffmpeg/ffmpeg 0.12.10 · core 0.12.6</dd>
    <dt>처리 방식</dt><dd>싱글 스레드 WebAssembly</dd>
    <dt>출력</dt><dd>MP4 · H.264 · AAC · MP3 · WAV</dd>
  </dl>
  <p>모든 변환은 이 브라우저 안에서만 이뤄집니다. 휴대폰은 메모리가 작아 큰 4K 파일 변환이 중간에 실패할 수 있습니다. USB·SD카드의 파일은 내부 저장공간으로 복사한 뒤 선택하면 안정적입니다.</p>
</dialog>

<style>
  .studio-root { min-height: 100dvh; background: var(--cs-lilac); color: var(--cs-text); }
  /* 위 여백: 휴대폰 상단 메뉴(아랫변 73px) 아래 40px — 공통 --layout-mob-gnb-offset(120px) 대신(Stephen 지시) */
  .studio-wrap { max-width: 1600px; margin: 0 auto; padding: 113px var(--layout-mob-pad) 100px; }
  header { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin-bottom: 20px; }
  h1 { margin: 0; font: var(--text-m-title-21); }
  .sp { flex: 1; }
  .engine-btn { gap: 8px; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--cs-warning); }
  .dot.ok { background: var(--cs-success); }
  .dot.err { background: var(--cs-error); }
  .notice { margin: 30px 0 0; font: var(--text-pc-script-12); color: var(--cs-text-mid); }
  .notice b { color: var(--cs-red); }
  .grid { display: grid; grid-template-columns: minmax(0, 1fr); gap: 30px; }
  .stage-col, .side-col { display: flex; flex-direction: column; gap: 30px; min-width: 0; }

  /* 스튜디오 공통 카드·버튼 — front-uiux §4·§5 */
  .studio-root :global(.cs-card) { padding: 20px; border-radius: 30px; background: var(--cs-white); }
  .studio-root :global(.cs-btn) { display: inline-flex; align-items: center; justify-content: center; height: 44px; padding: 0 20px; border: none; border-radius: var(--radius-xl); font: var(--text-m-body-16B); white-space: nowrap; cursor: pointer; box-sizing: border-box; transition: background 0.15s; }
  .studio-root :global(.cs-btn--primary) { background: var(--cs-red-badge); color: var(--cs-white); }
  .studio-root :global(.cs-btn--primary:hover:not(:disabled)) { background: var(--cs-red); }
  .studio-root :global(.cs-btn--secondary) { background: var(--cs-purple); color: var(--cs-white); }
  .studio-root :global(.cs-btn--secondary:hover:not(:disabled)) { background: var(--cs-purple-hover); }
  .studio-root :global(.cs-btn--ghost) { border: 2px solid var(--cs-purple); background: transparent; color: var(--cs-purple); }
  .studio-root :global(.cs-btn--ghost:hover:not(:disabled)) { background: var(--cs-purple); color: var(--cs-white); }
  .studio-root :global(.cs-btn:disabled) { background: #B0ABCC; border-color: #B0ABCC; color: var(--cs-white); cursor: not-allowed; }
  .studio-root :global(label.cs-btn:focus-within) { outline: 2px solid var(--cs-purple); outline-offset: 2px; }

  dialog { width: min(440px, calc(100vw - 32px)); margin: auto; padding: 24px; border: none; border-radius: 30px; background: var(--cs-white); color: var(--cs-text); font: var(--text-pc-script-12); }
  dialog::backdrop { background: rgba(16, 11, 50, 0.6); }
  .dh { display: flex; align-items: center; justify-content: space-between; }
  .dh h3 { margin: 0; font: var(--text-pc-title-18); }
  .close { width: 32px; height: 32px; border: none; border-radius: 50%; background: transparent; color: var(--cs-red-badge); cursor: pointer; }
  .close:hover { background: var(--cs-red-xlight); }
  dl { display: grid; grid-template-columns: 90px minmax(0, 1fr); gap: 6px 12px; margin: 16px 0; }
  dt { color: var(--cs-text-mid); }
  dd { margin: 0; }
  dialog p { margin: 0; color: var(--cs-text-mid); }

  @media (max-width: 640px) {
    .sp { flex-basis: 100%; }
    /* 맨 아래에서 떠 있는 버튼이 안내 글자를 가리지 않게 오른쪽을 비운다 */
    .studio-root .notice { padding-right: 72px; }
  }
  @media (min-width: 768px) {
    /* 도구 화면이라 공통 시작 위치(--layout-pc-gnb-offset 210px) 대신 상단 메뉴(아랫변 110px) 아래 40px에서 시작(Stephen 지시) */
    .studio-wrap { padding: 150px var(--layout-pc-pad) 80px; }
    h1 { font: var(--text-pc-htitle-25); }
    .studio-root :global(.cs-card) { padding: 30px 24px; border-radius: var(--radius-2xl); }
    .studio-root :global(.cs-btn) { height: 50px; padding: 0 30px; font: var(--text-pc-title-16); }
  }
  @media (min-width: 901px) {
    .grid { grid-template-columns: minmax(0, 1fr) 420px; align-items: start; }
  }
</style>
