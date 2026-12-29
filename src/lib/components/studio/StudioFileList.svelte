<script lang="ts">
  // 크레이지 스튜디오 파일 목록 — 파일별 변환 상태·점검 결과·저장
  import { MEDIA_ACCEPT, extOf, fmtDur, fmtPct, fmtSize, isRawFile, rawToolFor, type HealthKind } from '$lib/utils/studio/media'
  import type { StudioItem, StudioState } from './studioState.svelte'

  interface Props { studio: StudioState }
  let { studio }: Props = $props()

  const HEALTH_ORDER: [HealthKind, string][] = [['good', '정상'], ['nosup', '코덱_미호환'], ['bad', '손상 의심'], ['check', '확인 중']]
  const CV_LABEL = { working: '변환 중', done: '변환 완료', error: '변환 실패' } as const

  const totalSize = $derived(studio.items.reduce((sum, i) => sum + i.size, 0))
  const summary = $derived.by(() => {
    const kinds = studio.items.map((i) => studio.health(i).kind)
    return HEALTH_ORDER.map(([kind, label]) => ({ kind, label, count: kinds.filter((k) => k === kind).length }))
      .filter((s) => s.count > 0 || s.kind !== 'check')
  })
  const doneCount = $derived(studio.items.filter((i) => i.cv?.state === 'done').length)
  const unsavedCount = $derived(studio.items.filter((i) => i.cv?.state === 'done' && !i.saved).length)
  const anyWorking = $derived(studio.items.some((i) => i.cv?.state === 'working'))
  const status = $derived(studio.statusText || (studio.engineStatus === 'ok' ? '준비 완료' : `엔진 ${studio.engineText}`))

  function subStatus(it: StudioItem): string {
    if (it.cv) return CV_LABEL[it.cv.state]
    if (it.preview) return '미리보기'
    if (it.previewState === 'working' || it.previewPreparing) return `미리보기 준비 중${it.previewPct != null ? ` ${fmtPct(it.previewPct)}%` : ''}`
    if (it.previewQueued) return '미리보기 대기'
    if (it.status === 'loading') return '읽는 중'
    if (it.status === 'error') return '읽기 실패'
    if (it.status === 'unsupported' && studio.health(it).kind !== 'bad') return '브라우저 재생 불가'
    return ''
  }

  function pick(e: Event): void {
    const input = e.currentTarget as HTMLInputElement
    studio.addFiles([...(input.files ?? [])])
    input.value = ''
  }
</script>

<section class="cs-card list" aria-label="파일 목록">
  <div class="qh">
    <div>
      <h2>파일 목록 ({studio.items.length}개)</h2>
      <div class="sub" aria-live="polite">{status}</div>
    </div>
    <div class="r">
      <div class="size">{fmtSize(totalSize)}</div>
      <div class="sub">총 파일 크기</div>
    </div>
  </div>

  {#if studio.items.length}
    <div class="chips">
      {#each summary as s (s.kind)}<span class="st st--{s.kind}">{s.label} {s.count}</span>{/each}
    </div>
    <p class="note">MTS·MXF 같은 형식은 정상이어도 <b>코덱_미호환</b>으로 표시돼요. 변환하면 재생돼요.</p>
  {:else}
    <p class="empty" data-guide="list">불러온 영상이 없습니다. 영상 재생 화면에 파일을 추가하세요.</p>
  {/if}

  {#if studio.rawNames.some(isRawFile)}
    <div class="raw">
      <button type="button" class="close" aria-label="닫기" onclick={() => (studio.rawNames = [])}>✕</button>
      <b>RAW 파일은 여기서 열 수 없어요</b>
      <span>제조사 전용 프로그램이 필요해요. 아래 프로그램에서 열어 MP4로 내보낸 뒤 다시 올려 주세요.</span>
      <ul>{#each studio.rawNames as name, i (i)}<li><b>{name}</b> → {rawToolFor(name)}</li>{/each}</ul>
    </div>
  {/if}

  <ul class="items" data-guide="list">
    {#each studio.items as it, index (it.id)}
      {@const health = studio.health(it)}
      <li class="pl" class:on={it.id === studio.currentId}>
        <div class="row" class:row--done={it.cv?.state === 'done'}>
          <button type="button" class="main" aria-current={it.id === studio.currentId} onclick={() => studio.select(it.id)}>
            <span class="no">{index + 1}</span>
            <span class="txt">
              <span class="name" title={it.file.name}>{it.file.name}</span>
              <span class="meta">
                <span>{extOf(it.file.name)}</span><span>{fmtSize(it.size)}</span><span>{fmtDur(it.duration)}</span>
                {#if subStatus(it)}<span class="strong">{subStatus(it)}</span>{/if}
                {#if it.cv?.state === 'done' && it.cv.blob}<span>→ {fmtSize(it.cv.blob.size)}</span>{#if it.saved}<span class="strong">저장함</span>{/if}{/if}
              </span>
            </span>
          </button>
          <span class="act">
            {#if it.cv?.state === 'done'}
              <button type="button" class="mini" aria-label="변환된 파일 다운로드" onclick={() => studio.save(it)}>
                <svg viewBox="0 0 24 24"><path d="M12 4v11" /><path d="m7 10 5 5 5-5" /><path d="M5 20h14" /></svg>{(it.cv.ext ?? 'mp4').toUpperCase()}
              </button>
              <button type="button" class="icon" aria-label="다시 변환" title="다시 변환" onclick={() => studio.redo(it)}>
                <svg viewBox="0 0 24 24"><path d="M4 8h13l-3-3M20 16H7l3 3" /></svg>
              </button>
            {/if}
            {#if it.cv?.state === 'working'}
              <span class="pct">{fmtPct(it.cv.progress)}%</span>
            {:else}
              <button type="button" class="close" aria-label="목록에서 제거" title="목록에서 제거" onclick={() => studio.remove(it.id)}>✕</button>
            {/if}
          </span>
        </div>
        <button type="button" class="chk" aria-expanded={it.checkOpen} onclick={() => (it.checkOpen = !it.checkOpen)}>
          <span>파일 점검</span>
          <span class="st st--{health.kind}">{health.label}</span>
          <svg width="13" height="13" viewBox="0 0 13 13" fill="none" aria-hidden="true" style="transform:{it.checkOpen ? 'scaleY(-1)' : 'none'}"><path d="M2 4.5L6.5 9L11 4.5" stroke="#3b2f8a" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </button>
        {#if it.checkOpen}
          <div class="chkbody">
            {#if health.info}<div class="dim">{health.info}</div>{/if}
            <div>{health.message} {#if health.action}<b>{health.action}</b>{/if}</div>
            {#if health.hint}<div class="dim">{health.hint}</div>{/if}
          </div>
        {/if}
        {#if it.cv && it.cv.state !== 'error'}<div class="bar" class:done={it.cv.state === 'done'}><i style="width:{it.cv.progress}%"></i></div>{/if}
        {#if it.cv?.state === 'error'}<div class="err">{it.cv.error}</div>{/if}
      </li>
    {/each}
  </ul>

  <div class="foot">
    <label class="cs-btn cs-btn--secondary">
      <input type="file" class="sr-only" accept={MEDIA_ACCEPT} multiple onchange={pick} />
      파일 추가
    </label>
    {#if doneCount}
      <button type="button" class="cs-btn cs-btn--secondary" onclick={() => studio.saveAll()}>모두 저장{unsavedCount ? ` (${unsavedCount})` : ''}</button>
    {/if}
    <button type="button" class="cs-btn cs-btn--ghost" disabled={!studio.items.length || anyWorking} onclick={() => studio.clear()}>목록 비우기</button>
  </div>

  <details>
    <summary>엔진 및 메모리 안내 (ffmpeg.wasm)</summary>
    <div class="dim">로컬 브라우저 메모리 사용 · 서버로 전송하지 않음</div>
    <ul>
      <li>변환 엔진(약 32MB)은 처음 한 번만 내려받습니다.</li>
      <li>파일이 클수록 메모리와 시간이 많이 듭니다. 4K 대용량은 한 개씩, 가능하면 PC에서 변환하세요.</li>
      <li>플랫폼 권장값은 자주 바뀝니다. 업로드 전 각 플랫폼 공식 도움말을 확인하세요.</li>
    </ul>
  </details>
</section>

<style>
  .list { font: var(--text-pc-script-12); color: var(--cs-text); }
  .qh { display: flex; justify-content: space-between; gap: 12px; }
  h2 { margin: 0; font: var(--text-pc-title-16); }
  .sub { color: var(--cs-text-mid); }
  .r { text-align: right; white-space: nowrap; }
  .size { font: var(--text-pc-body-14); }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 12px; }
  .st { display: inline-block; padding: 0 10px; border-radius: var(--radius-full); background: var(--cs-lilac); color: var(--cs-text-mid); font-weight: 700; white-space: nowrap; }
  .st--good { color: var(--cs-success); }
  .st--nosup { color: var(--cs-purple); }
  .st--bad { color: var(--cs-red); background: var(--cs-red-xlight); }
  .note { margin: 8px 0 0; color: var(--cs-text-mid); }
  .empty { margin: 0; padding: 28px 8px; text-align: center; color: var(--cs-text-light); }
  .raw { position: relative; display: flex; flex-direction: column; gap: 4px; margin-top: 12px; padding: 14px 44px 14px 16px; border-radius: 20px; background: var(--cs-red-xlight); }
  .raw ul { margin: 0; padding-left: 18px; overflow-wrap: anywhere; }
  .raw .close { position: absolute; top: 6px; right: 6px; }

  .items { list-style: none; margin: 12px 0 0; padding: 0; max-height: 420px; overflow-y: auto; }
  .pl { margin-bottom: 8px; padding: 10px 12px; border-radius: 20px; background: var(--cs-surface-gray); }
  .pl.on { background: var(--cs-lilac); }
  .row { display: flex; align-items: center; gap: 8px; }
  .main { display: flex; flex: 1; gap: 8px; min-width: 0; padding: 0; border: none; background: transparent; text-align: left; cursor: pointer; color: inherit; font: inherit; }
  .no { width: 18px; flex-shrink: 0; text-align: right; color: var(--cs-text-light); font-weight: 700; }
  .txt { display: flex; flex-direction: column; min-width: 0; }
  .name { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font: var(--text-pc-body-14); }
  .meta { display: flex; flex-wrap: wrap; gap: 0 8px; color: var(--cs-text-mid); }
  .strong { color: var(--cs-purple); font-weight: 700; }
  .act { display: flex; flex-shrink: 0; align-items: center; gap: 4px; }
  .mini { display: inline-flex; align-items: center; gap: 4px; min-height: 32px; padding: 0 12px; border: none; border-radius: var(--radius-full); background: var(--cs-purple); color: var(--cs-white); font: var(--text-pc-script-12); font-weight: 700; cursor: pointer; }
  .mini:hover { background: var(--cs-purple-hover); }
  .icon, .close { display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; border: none; border-radius: 50%; background: transparent; cursor: pointer; }
  /* 보이는 크기 32px, 터치 영역 44px */
  .icon, .close { position: relative; }
  .icon::after, .close::after { content: ''; position: absolute; inset: -6px; }
  .icon { color: var(--cs-purple); }
  .close { color: var(--cs-red-badge); font-size: 14px; }
  .icon:hover, .close:hover { background: var(--cs-white); }
  svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  .pct { font-weight: 700; color: var(--cs-red-badge); font-variant-numeric: tabular-nums; }

  .chk { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 32px; margin-top: 4px; padding: 0 0 0 26px; border: none; background: transparent; color: var(--cs-text-mid); font: inherit; cursor: pointer; }
  .chk svg { margin-left: auto; margin-right: 9px; width: 13px; height: 13px; }
  .chkbody { padding: 2px 0 4px 26px; }
  .dim { color: var(--cs-text-mid); }
  .bar { height: 4px; margin: 6px 0 0 26px; border-radius: var(--radius-full); background: var(--cs-white); overflow: hidden; }
  .bar i { display: block; height: 100%; background: var(--cs-red-badge); transition: width 0.2s; }
  .bar.done i { background: var(--cs-success); }
  .err { margin: 6px 0 0 26px; color: var(--cs-red); overflow-wrap: anywhere; }

  .foot { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
  .foot > * { flex: 1; }
  .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  details { margin-top: 16px; }
  summary { cursor: pointer; font: var(--text-pc-body-14); }
  details ul { margin: 8px 0 0; padding-left: 18px; color: var(--cs-text-mid); }
  @media (max-width: 640px) {
    /* 저장 버튼이 생긴 줄만 버튼을 아랫줄로 내려 파일 이름이 보이게 한다 */
    .row--done { flex-wrap: wrap; }
    .row--done .main { flex-basis: 100%; }
    .row--done .act { margin-left: auto; }
    /* 터치 영역 44px */
    .mini { position: relative; }
    .mini::after { content: ''; position: absolute; inset: -6px 0; }
    .chk { min-height: 44px; }
    details { margin-top: 4px; }
    summary { padding: 12px 0; }
  }
</style>
