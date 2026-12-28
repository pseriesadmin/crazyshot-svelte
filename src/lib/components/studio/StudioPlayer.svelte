<script lang="ts">
  // 크레이지 스튜디오 재생 화면 — 원본/변환본 전환, 프레임 이동, 스냅샷, 전체화면, 단축키
  import { untrack } from 'svelte'
  import { MEDIA_ACCEPT, fmtDur, fmtPct, fmtSize, fmtTimecode } from '$lib/utils/studio/media'
  import type { StudioState } from './studioState.svelte'

  interface Props { studio: StudioState }
  let { studio }: Props = $props()

  let video = $state<HTMLVideoElement>()
  let shell = $state<HTMLDivElement>()
  let currentTime = $state(0)
  let duration = $state(0)
  let videoW = $state(0)
  let videoH = $state(0)
  let measuredFps = $state<number | null>(null)
  let paused = $state(true)
  let muted = $state(false)
  let volume = $state(1)
  let rate = $state(1)
  let loading = $state(false)
  let notice = $state('')
  let dragOver = $state(false)
  let fsActive = $state(false)
  let fsFallback = $state(false)
  let idle = $state(false)
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  let resumeAt = 0

  const item = $derived(studio.current)
  const useOut = $derived(item?.cv?.state === 'done' && item.view === 'out')
  const mode = $derived.by((): 'empty' | 'busy' | 'unsup' | 'video' => {
    if (!item) return 'empty'
    if (item.cv?.state === 'working') return 'busy'
    if (useOut) return item.outFailed ? 'unsup' : 'video'
    if (item.status === 'error' || (item.status === 'unsupported' && !item.preview)) return 'unsup'
    return 'video'
  })
  const source = $derived.by((): Blob | null => {
    if (mode !== 'video' || !item) return null
    return useOut ? (item.cv?.blob ?? null) : (item.preview ?? item.file)
  })
  const isAudioView = $derived(useOut ? /^(mp3|wav)$/i.test(item?.cv?.ext ?? '') : !!item?.isAudio)
  const fps = $derived(item?.meta?.fps || measuredFps || 30)
  const full = $derived(fsActive || fsFallback)

  // 화면에 올라간 파일만 object URL 을 만들고, 바뀌면 바로 해제한다
  $effect(() => {
    const blob = source
    const el = video
    if (!blob || !el) return
    const { id, out, audio } = untrack(() => ({ id: studio.currentId as number, out: useOut, audio: isAudioView }))
    const url = URL.createObjectURL(blob)
    loading = true
    measuredFps = null
    currentTime = 0
    duration = 0
    el.onloadedmetadata = () => {
      if (!(el.videoWidth > 0) && !audio) {
        studio.playbackFailed(id, out, false)
        return
      }
      loading = false
      duration = el.duration
      videoW = el.videoWidth
      videoH = el.videoHeight
      el.playbackRate = rate
      if (resumeAt) el.currentTime = Math.min(resumeAt, el.duration || resumeAt)
      resumeAt = 0
      measureFps(el, url)
    }
    el.onerror = () => studio.playbackFailed(id, out, el.error?.code === 3)
    el.src = url
    return () => {
      el.onloadedmetadata = null
      el.onerror = null
      el.pause()
      el.removeAttribute('src')
      el.load()
      URL.revokeObjectURL(url)
    }
  })

  // 브라우저가 못 여는 파일은 ffmpeg 로 정보를 읽어 보여 준다
  $effect(() => {
    if (mode === 'unsup' && item) void studio.ensureMeta(item)
  })

  /** 실제 프레임 간격으로 fps 추정(지원 브라우저만) */
  function measureFps(el: HTMLVideoElement, url: string): void {
    if (!('requestVideoFrameCallback' in el)) return
    let last: number | null = null
    let best = Infinity
    let samples = 0
    const tick = (_: number, meta: VideoFrameCallbackMetadata): void => {
      if (el.src !== url) return
      if (last != null) {
        const d = meta.mediaTime - last
        if (d > 0.004 && d < 0.1) {
          best = Math.min(best, d)
          samples++
        }
      }
      last = meta.mediaTime
      if (samples >= 12) {
        let f = 1 / best
        for (const c of [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 120]) {
          if (Math.abs(f - c) < 0.3) { f = c; break }
        }
        measuredFps = Math.round(f * 1000) / 1000
        return
      }
      el.requestVideoFrameCallback(tick)
    }
    el.requestVideoFrameCallback(tick)
  }

  const info = $derived.by((): string => {
    if (!item || mode !== 'video') return ''
    if (loading) return '불러오는 중…'
    const measured = item.meta?.fps || measuredFps
    const parts = isAudioView ? ['오디오', fmtDur(duration)] : [`${videoW}×${videoH}`, `${measured ? fps : `약 ${fps}`} fps`]
    if (useOut && item.cv?.blob) parts.unshift(`변환본 ${(item.cv.ext ?? 'mp4').toUpperCase()} · ${fmtSize(item.cv.blob.size)}`)
    else if (item.preview) {
      parts.push(item.isAudio ? '임시 미리보기 (AAC로 변환)' : item.previewKind === 'reencode' ? '임시 미리보기 (720p · 앞 60초)' : '임시 미리보기 (원본 화질)')
    }
    return parts.join(' · ')
  })

  const unsupBadge = $derived(item?.outFailed && useOut ? '재생 불가' : item?.previewState === 'failed' ? '만들지 못함' : '준비 중')
  const unsupNote = $derived.by((): string => {
    if (!item) return ''
    if (useOut && item.outFailed) return '변환된 파일을 이 브라우저에서 재생하지 못했어요. 다운로드해서 기기의 기본 플레이어로 확인해 주세요.'
    if (item.status === 'error') return '파일을 읽을 수 없습니다. 휴대폰 내부 저장공간으로 복사한 뒤 다시 불러오세요.'
    if (item.previewState === 'failed') return '미리보기를 만들지 못했어요. 그래도 아래 변환으로 MP4를 만들 수 있어요.'
    return '이 브라우저는 이 파일을 바로 재생하지 못해, 재생 가능한 임시 미리보기를 자동으로 만들고 있어요. 변환은 그대로 진행할 수 있어요.'
  })

  // ---------- 재생 컨트롤 ----------
  const ready = $derived(mode === 'video')
  function togglePlay(): void {
    if (!ready || !video) return
    if (video.paused) video.play().catch(() => undefined)
    else video.pause()
  }
  function seekTo(t: number): void {
    if (ready && video) video.currentTime = Math.max(0, Math.min(video.duration || 0, t))
  }
  function step(dir: number): void {
    if (!ready || !video) return
    video.pause()
    seekTo(video.currentTime + dir / fps)
  }
  function toggleMute(): void {
    if (!video) return
    video.muted = !video.muted
    if (!video.muted && video.volume === 0) video.volume = 0.8
  }
  function setVolume(v: number): void {
    if (!video) return
    video.volume = v
    video.muted = v === 0
  }
  function setRate(v: number): void {
    rate = v
    if (video) video.playbackRate = v
  }
  function switchView(view: 'src' | 'out'): void {
    if (!item || (view === 'out') === useOut) return
    resumeAt = ready && video ? video.currentTime : 0
    item.view = view
    studio.select(item.id)
  }

  /** 현재 화면 프레임을 PNG 로 저장 */
  async function snapshot(): Promise<void> {
    if (!ready || !video || !video.videoWidth || !item) return
    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    canvas.getContext('2d')?.drawImage(video, 0, 0)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    canvas.width = canvas.height = 0
    if (!blob) { notice = '이 화면을 저장하지 못했어요.'; return }
    const tc = fmtTimecode(video.currentTime, fps).replace(/:/g, '-')
    studio.download(`${item.file.name.replace(/\.[^.]+$/, '')}_${tc}.png`, blob)
  }

  // ---------- 전체화면 (Fullscreen API 가 막힌 곳은 화면을 가득 채우는 대체 모드) ----------
  function wake(): void {
    idle = false
    clearTimeout(idleTimer)
    if (full && video && !video.paused) idleTimer = setTimeout(() => (idle = true), 2500)
  }
  function syncFull(): void {
    fsActive = !!shell && document.fullscreenElement === shell
    if (!full) { clearTimeout(idleTimer); idle = false } else wake()
  }
  async function toggleFull(): Promise<void> {
    if (full) {
      fsFallback = false
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => undefined)
      syncFull()
      return
    }
    if (!ready || !shell) return
    try {
      await shell.requestFullscreen({ navigationUI: 'hide' })
    } catch {
      fsFallback = true
    }
    syncFull()
  }
  $effect(() => {
    document.body.classList.toggle('studio-fs-lock', fsFallback)
    return () => {
      document.body.classList.remove('studio-fs-lock')
      clearTimeout(idleTimer)
    }
  })

  function onKey(e: KeyboardEvent): void {
    const target = e.target as HTMLElement | null
    if (target?.closest('input,select,textarea,[contenteditable="true"],dialog') || e.ctrlKey || e.metaKey || e.altKey || !ready) return
    const k = e.key
    if (k === ' ' || k === 'k' || k === 'K') { e.preventDefault(); togglePlay() }
    else if (k === 'ArrowLeft') { e.preventDefault(); seekTo((video?.currentTime ?? 0) - (e.shiftKey ? 1 : 5)) }
    else if (k === 'ArrowRight') { e.preventDefault(); seekTo((video?.currentTime ?? 0) + (e.shiftKey ? 1 : 5)) }
    else if (k === ',') step(-1)
    else if (k === '.') step(1)
    else if (k === 'm' || k === 'M') toggleMute()
    else if (k === 'f' || k === 'F') void toggleFull()
    else if (k === 'Escape' && fsFallback) void toggleFull()
  }

  function pick(e: Event): void {
    const input = e.currentTarget as HTMLInputElement
    studio.addFiles([...(input.files ?? [])])
    input.value = ''
  }
  function onDrop(e: DragEvent): void {
    e.preventDefault()
    dragOver = false
    studio.addFiles([...(e.dataTransfer?.files ?? [])])
  }
</script>

<svelte:document onkeydown={onKey} onfullscreenchange={syncFull} />

<section class="cs-card player" aria-label="영상 재생">
  <div class="phead">
    <h2 class="ptitle">{item?.file.name ?? '영상 재생'}</h2>
    {#if item?.cv?.state === 'done'}
      <div class="vsw" role="group" aria-label="재생할 파일">
        <button type="button" aria-pressed={!useOut} aria-label="원본 재생" onclick={() => switchView('src')}>원본</button>
        <button type="button" aria-pressed={useOut} aria-label="변환된 파일 재생" onclick={() => switchView('out')}>변환본</button>
      </div>
    {/if}
  </div>

  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    bind:this={shell}
    class="shell"
    class:shell--fill={fsFallback}
    class:shell--idle={idle}
    onpointermove={wake}
    onpointerdown={wake}
  >
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="stage"
      class:stage--dark={mode === 'video' || mode === 'busy'}
      ondragover={(e) => { e.preventDefault(); dragOver = true }}
      ondragleave={() => (dragOver = false)}
      ondrop={onDrop}
    >
      <!-- svelte-ignore a11y_media_has_caption -->
      <video
        bind:this={video}
        bind:paused
        playsinline
        preload="metadata"
        hidden={mode !== 'video'}
        onclick={togglePlay}
        ondblclick={toggleFull}
        ontimeupdate={() => (currentTime = video?.currentTime ?? 0)}
        onseeked={() => (currentTime = video?.currentTime ?? 0)}
        onplay={wake}
        onpause={wake}
        onvolumechange={() => { muted = !!video?.muted; volume = video?.volume ?? 1 }}
      ></video>

      {#if mode === 'video' && isAudioView}
        <div class="paudio" aria-hidden="true">
          <svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" /></svg>
          <b>오디오 파일</b>
        </div>
      {:else if mode === 'empty'}
        <label class="doc-file-label" class:drag-over={dragOver}>
          <input type="file" class="sr-only" accept={MEDIA_ACCEPT} multiple onchange={pick} />
          <span class="doc-file-btn">
            <span class="pick" data-guide="add">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="16 16 12 12 8 16" /><line x1="12" y1="12" x2="12" y2="21" /><path d="M20.39 18.39A5 5 0 0 0 18 9h-1.26A8 8 0 1 0 3 16.3" /></svg>
              <span>파일 추가 (Click or Drag &amp; Drop)</span>
            </span>
            <span class="doc-file-hint">영상 MTS · MXF · MP4 등 / 오디오 MP3 · WAV · M4A 등 · 여러 개 선택 가능 · 올린 순서대로 변환</span>
          </span>
        </label>
      {:else if mode === 'busy'}
        <div class="pbusy">
          <b>변환 중이라 지금은 재생할 수 없어요</b>
          <span>변환은 계속 진행 중이에요. 끝나면 자동으로 재생할 수 있어요.</span>
          <div class="busybar" aria-hidden="true"><i style="width:{item?.cv?.progress ?? 0}%"></i></div>
          <span>변환 중 · {fmtPct(item?.cv?.progress ?? 0)}%</span>
        </div>
      {:else if mode === 'unsup' && item}
        <div class="unsup">
          <h3>임시 미리보기 <span class="badge">{unsupBadge}</span></h3>
          <p>{unsupNote}</p>
          <dl>
            <dt>파일</dt><dd>{item.file.name}</dd>
            <dt>용량</dt><dd>{fmtSize(item.size)}</dd>
            {#if item.meta}
              {#if item.meta.container}<dt>컨테이너</dt><dd>{item.meta.container}</dd>{/if}
              {#if item.meta.duration != null}<dt>재생 시간</dt><dd>{fmtDur(item.meta.duration)}</dd>{/if}
              {#if item.meta.vcodec}<dt>영상</dt><dd>{item.meta.vcodec} {item.meta.res ?? ''}{item.meta.fps ? ` · ${item.meta.fps} fps` : ''}</dd>{/if}
              {#if item.meta.acodec}<dt>음성</dt><dd>{item.meta.acodec} {item.meta.ainfo ?? ''}</dd>{/if}
            {:else}
              <dt>정보</dt><dd>{item.metaError ?? '읽는 중… (다른 작업이 있으면 그 뒤에 처리)'}</dd>
            {/if}
          </dl>
          {#if !useOut}
            <button type="button" class="cs-btn cs-btn--secondary" disabled={item.status === 'error' || item.previewState === 'working'} onclick={() => studio.retryPreview(item)}>임시 미리보기 다시 만들기</button>
            <p class="status" aria-live="polite">{item.previewText}</p>
          {/if}
        </div>
      {/if}
    </div>

    <div class="ctrl">
      <div class="seekrow">
        <input type="range" min="0" max="1000" aria-label="재생 위치" disabled={!ready}
          value={duration ? Math.round((currentTime / duration) * 1000) : 0}
          oninput={(e) => seekTo((Number(e.currentTarget.value) / 1000) * duration)} />
        <span class="time">{fmtTimecode(ready ? currentTime : 0, fps)} / {fmtTimecode(ready ? duration : 0, fps)}</span>
      </div>
      <div class="btnrow">
        <button type="button" class="ib" aria-label="이전 프레임" title="이전 프레임 (,)" disabled={!ready} onclick={() => step(-1)}>
          <svg viewBox="0 0 24 24"><path d="M18 6 10 12l8 6z" /><path d="M6 6v12" /></svg>
        </button>
        <button type="button" class="ib" aria-label={paused ? '재생' : '일시정지'} title={paused ? '재생 (Space)' : '일시정지 (Space)'} disabled={!ready} onclick={togglePlay}>
          <svg viewBox="0 0 24 24">{#if paused}<path d="M7 5v14l12-7z" />{:else}<path d="M8 5v14M16 5v14" />{/if}</svg>
        </button>
        <button type="button" class="ib" aria-label="다음 프레임" title="다음 프레임 (.)" disabled={!ready} onclick={() => step(1)}>
          <svg viewBox="0 0 24 24"><path d="m6 6 8 6-8 6z" /><path d="M18 6v12" /></svg>
        </button>
        <button type="button" class="ib" aria-label={muted ? '음소거 해제' : '음소거'} title="음소거 (M)" disabled={!ready} onclick={toggleMute}>
          <svg viewBox="0 0 24 24"><path d="M4 9v6h4l5 4V5L8 9z" />{#if muted || volume === 0}<path d="m16 10 4 4M20 10l-4 4" />{:else}<path d="M16 9a4 4 0 0 1 0 6" />{/if}</svg>
        </button>
        <input type="range" class="vol" min="0" max="100" aria-label="음량" disabled={!ready} value={muted ? 0 : Math.round(volume * 100)} oninput={(e) => setVolume(Number(e.currentTarget.value) / 100)} />
        <span class="sp"></span>
        <select class="rate" aria-label="재생 속도" disabled={!ready} value={String(rate)} onchange={(e) => setRate(Number(e.currentTarget.value))}>
          {#each [0.5, 0.75, 1, 1.25, 1.5, 2] as r (r)}<option value={String(r)}>{r}x</option>{/each}
        </select>
        <button type="button" class="ib" aria-label="현재 화면 PNG로 저장" title="현재 화면 PNG로 저장" disabled={!ready || isAudioView} onclick={snapshot}>
          <svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="2" /><path d="m21 16-5-5-9 9" /></svg>
        </button>
        <button type="button" class="ib" aria-label={full ? '전체화면 종료' : '전체화면'} title={full ? '전체화면 종료 (F / Esc)' : '전체화면 (F)'} disabled={!ready && !full} onclick={toggleFull}>
          <svg viewBox="0 0 24 24"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" /></svg>
        </button>
      </div>
    </div>
  </div>

  <div class="pinfo">
    <span aria-live="polite">{notice || info}</span>
    <span class="keys">Space 재생 · ←→ 5초 · , . 프레임 · M 음소거 · F 전체화면</span>
  </div>
</section>

<style>
  .player { min-width: 0; }
  .phead { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 12px; min-height: 36px; }
  .ptitle { margin: 0; font: var(--text-pc-title-16); color: var(--cs-text); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .vsw { display: inline-flex; flex-shrink: 0; padding: 3px; gap: 3px; border-radius: var(--radius-full); background: var(--cs-lilac); }
  .vsw button { min-height: 32px; padding: 0 16px; border: none; border-radius: var(--radius-full); background: transparent; color: var(--cs-text-mid); font: var(--text-pc-script-12); font-weight: 700; cursor: pointer; }
  .vsw button[aria-pressed='true'] { background: var(--cs-purple); color: var(--cs-white); }

  .shell { display: flex; flex-direction: column; }
  .stage { position: relative; display: flex; align-items: center; justify-content: center; min-height: 360px; border-radius: 20px; overflow: hidden; }
  .stage--dark { background: var(--cs-dark); aspect-ratio: 16 / 9; }
  video { width: 100%; height: 100%; max-height: 70vh; object-fit: contain; display: block; }
  video[hidden] { display: none; }
  .paudio { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; color: var(--cs-white); pointer-events: none; font: var(--text-pc-body-14); }

  /* 파일등록 드롭존 — front-uiux §22 표준값 */
  .doc-file-label { cursor: pointer; display: block; width: 100%; align-self: stretch; }
  .doc-file-btn { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; width: 100%; height: 100%; min-height: 360px; background: #f6f6f6; border: 2px dashed #d0ceea; border-radius: 20px; padding: 16px; font-family: 'Noto Sans KR', sans-serif; font-size: 14px; color: #888; transition: border-color 0.15s, background 0.15s; cursor: pointer; text-align: center; }
  .pick { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 8px 14px; }
  .doc-file-btn:hover, .doc-file-label.drag-over .doc-file-btn { border-color: #3B2F8A; background: #f0eff8; color: #3B2F8A; }
  .doc-file-label:focus-within .doc-file-btn { outline: 2px solid var(--cs-purple); outline-offset: 2px; }
  .doc-file-hint { font-size: 12px; color: #999; letter-spacing: -0.3px; }
  .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

  .pbusy { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 24px; text-align: center; color: var(--cs-white); font: var(--text-pc-body-14); }
  .busybar { width: min(320px, 80%); height: 6px; border-radius: var(--radius-full); background: rgba(255, 255, 255, 0.2); overflow: hidden; }
  .busybar i { display: block; height: 100%; background: var(--cs-red-badge); transition: width 0.2s; }

  .unsup { width: 100%; align-self: stretch; padding: 24px; border-radius: 20px; background: var(--cs-surface-gray); color: var(--cs-text); font: var(--text-pc-body-14); box-sizing: border-box; }
  .unsup h3 { display: flex; align-items: center; gap: 8px; margin: 0 0 8px; font: var(--text-pc-title-16); }
  .unsup p { margin: 0 0 12px; font-weight: 400; color: var(--cs-text-mid); }
  .badge { padding: 0 10px; border-radius: var(--radius-full); background: var(--cs-lilac); color: var(--cs-purple); font: var(--text-pc-script-12); font-weight: 700; }
  dl { display: grid; grid-template-columns: 80px minmax(0, 1fr); gap: 2px 12px; margin: 0 0 16px; }
  dt { color: var(--cs-text-mid); font-weight: 400; }
  dd { margin: 0; overflow-wrap: anywhere; }
  .status { margin: 10px 0 0; }

  .ctrl { padding: 10px 0 0; }
  .seekrow { display: flex; align-items: center; gap: 12px; }
  .seekrow input { flex: 1; min-width: 0; }
  .time { font: var(--text-pc-script-12); font-variant-numeric: tabular-nums; white-space: nowrap; color: var(--cs-text-mid); }
  .btnrow { display: flex; align-items: center; flex-wrap: wrap; gap: 2px; }
  .sp { flex: 1; }
  input[type='range'] { accent-color: var(--cs-purple); }
  .vol { width: 90px; }
  .ib { display: inline-flex; align-items: center; justify-content: center; width: 44px; height: 44px; border: none; border-radius: 50%; background: transparent; color: var(--cs-purple); cursor: pointer; }
  .ib:hover:not(:disabled) { background: var(--cs-lilac); }
  .ib:disabled { color: var(--cs-text-light); cursor: not-allowed; }
  .ib svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  .rate { height: 36px; padding: 0 10px; border: none; border-radius: var(--radius-sm); background: var(--cs-surface-gray); color: var(--cs-text); font: var(--text-pc-script-12); }

  .pinfo { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 4px 12px; margin-top: 8px; font: var(--text-pc-script-12); color: var(--cs-text-mid); }
  .keys { color: var(--cs-text-light); }

  /* 전체화면 — 영상과 컨트롤을 함께 확대 */
  .shell:fullscreen, .shell--fill { background: var(--cs-dark); justify-content: center; }
  .shell--fill { position: fixed; inset: 0; z-index: 100000; }
  .shell:fullscreen .stage, .shell--fill .stage { flex: 1; min-height: 0; max-height: none; border-radius: 0; aspect-ratio: auto; }
  .shell:fullscreen video, .shell--fill video { max-height: 100%; }
  .shell:fullscreen .ctrl, .shell--fill .ctrl { padding: 10px 16px 16px; }
  .shell:fullscreen .ib, .shell--fill .ib, .shell:fullscreen .time, .shell--fill .time { color: var(--cs-white); }
  .shell:fullscreen .ib:hover:not(:disabled), .shell--fill .ib:hover:not(:disabled) { background: rgba(255, 255, 255, 0.15); }
  .shell--idle { cursor: none; }
  .shell--idle .ctrl { opacity: 0; transition: opacity 0.3s; }
  :global(body.studio-fs-lock) { overflow: hidden; }

  @media (max-width: 640px) {
    .stage, .doc-file-btn { min-height: 240px; }
    .keys, .vol { display: none; }
    /* 좁은 화면에서도 컨트롤이 한 줄에 들어가도록 — 터치 높이 44px 는 유지 */
    .btnrow { gap: 0; }
    .ib { width: 38px; }
    .rate { height: 44px; padding: 0 4px; }
    .ctrl { padding-top: 0; }
    .seekrow input { height: 44px; }
    .vsw button { position: relative; }
    .vsw button::after { content: ''; position: absolute; inset: -6px 0; }
  }
  /* 아주 좁은 화면(320px대): 전체화면 버튼이 아랫줄로 밀리지 않게 */
  @media (max-width: 359px) {
    .ib { width: 32px; }
    .rate { width: 52px; }
  }
  /* 휴대폰 가로 방향: 영상과 컨트롤이 한 화면에 들어오게 */
  @media (orientation: landscape) and (max-height: 500px) {
    .stage, .doc-file-btn { min-height: 200px; }
    .stage--dark { max-height: calc(100dvh - 140px); }
  }
</style>
