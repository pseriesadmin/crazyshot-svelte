<script lang="ts">
  // 크레이지 스튜디오 변환 설정 — 용도 × 화질 프리셋, 예상 용량, 변환 시작·취소
  import { fmtSize } from '$lib/utils/studio/media'
  import { PURPOSES, atAnchor, presetFor, purposeOf, qualityLabel, stepLabels, type PurposeKey } from '$lib/utils/studio/presets'
  import type { StudioState } from './studioState.svelte'

  interface Props { studio: StudioState }
  let { studio }: Props = $props()

  let open = $state(true)

  const purpose = $derived(purposeOf(studio.purpose))
  const preset = $derived(presetFor(studio.purpose, studio.quality))
  const labels = $derived(stepLabels(studio.purpose))
  const summary = $derived(`${purpose.name} · ${qualityLabel(studio.purpose, studio.quality)}`)
  const isAudio = $derived(purpose.group === 'audio')

  const sizes = $derived(
    [0, 1, 2].map((q) => {
      const e = studio.estimate(q)
      if (!e.count) return ''
      return e.unknown === e.count ? '계산 중' : `약 ${fmtSize(e.total)}${e.unknown ? '+' : ''}`
    }),
  )
  const estimateNote = $derived.by(() => {
    const e = studio.estimate(studio.quality)
    if (!e.count) return ''
    const now = e.unknown < e.count ? ` · 지금 설정 약 ${fmtSize(e.total)}` : ''
    return `예상 용량 · 파일 ${e.count}개 합계${now}${isAudio ? '' : ' · 영상 내용에 따라 차이가 커요'}`
  })

  function choosePurpose(key: string): void {
    studio.purpose = key as PurposeKey
    if (studio.purpose === 'wav') studio.quality = Math.round(studio.quality)
  }
</script>

<section class="cs-card conv" aria-label="변환 설정">
  <button type="button" class="acc" aria-expanded={open} onclick={() => (open = !open)} data-guide="preset">
    <span>변환 프리셋 설정</span>
    {#if !open}<span class="sum">{summary}</span>{/if}
    <svg width="13" height="13" viewBox="0 0 13 13" fill="none" aria-hidden="true" style="transform:{open ? 'scaleY(-1)' : 'none'}"><path d="M2 4.5L6.5 9L11 4.5" stroke="#3b2f8a" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
  </button>

  {#if open}
    <label class="fld">
      <span>용도</span>
      <select value={studio.purpose} onchange={(e) => choosePurpose(e.currentTarget.value)} aria-label="변환 용도">
        <optgroup label="영상 → MP4">
          {#each PURPOSES.filter((p) => p.group === 'video') as p (p.key)}<option value={p.key}>{p.name}</option>{/each}
        </optgroup>
        <optgroup label="소리 → MP3 · WAV">
          {#each PURPOSES.filter((p) => p.group === 'audio') as p (p.key)}<option value={p.key}>{p.name}</option>{/each}
        </optgroup>
      </select>
    </label>

    <div class="fld">
      <span>{isAudio ? '음질' : '화질'}</span>
      <input type="range" min="0" max="200" step={studio.purpose === 'wav' ? 100 : 1} aria-label="화질" aria-valuetext={qualityLabel(studio.purpose, studio.quality)}
        value={Math.round(studio.quality * 100)} oninput={(e) => (studio.quality = Number(e.currentTarget.value) / 100)} />
      <div class="ticks">
        {#each labels as label, i (i)}
          <button type="button" class:on={atAnchor(studio.quality) && Math.round(studio.quality) === i} onclick={() => (studio.quality = i)}>
            <span>{label}</span>
            <small>{sizes[i]}</small>
          </button>
        {/each}
      </div>
      {#if estimateNote}<p class="est">{estimateNote}</p>{/if}
    </div>

    <div class="spec" aria-live="polite">
      <b>{summary}</b>
      <span>{preset.res}</span>
      {#if preset.vcodecLabel}<span class="tag">{preset.vcodecLabel}</span>{/if}
      <span class="tag">{preset.acodecLabel}</span>
      <span class="tag">{preset.format ?? 'MP4'}</span>
    </div>
    <p class="desc">{purpose.desc} · 슬라이드로 {isAudio ? '음질' : '용량·화질'} 선택</p>
  {/if}

  <div class="actions" data-guide="start">
    {#if studio.running}
      <button type="button" class="cs-btn cs-btn--secondary" onclick={() => studio.cancel()}>변환 중 · 취소</button>
    {:else}
      <button type="button" class="cs-btn cs-btn--primary" disabled={!studio.canStart} onclick={() => studio.convert()}>변환 시작</button>
    {/if}
    <p class="hint">{studio.startHint}</p>
  </div>
</section>

<style>
  .conv { font: var(--text-pc-script-12); color: var(--cs-text); }
  .acc { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 32px; padding: 0; border: none; background: transparent; color: var(--cs-text); font: var(--text-pc-title-16); cursor: pointer; }
  .acc .sum { font: var(--text-pc-script-12); color: var(--cs-text-mid); }
  .acc svg { margin-left: auto; flex-shrink: 0; }
  .fld { display: flex; flex-direction: column; gap: 6px; margin-top: 14px; font: var(--text-pc-body-14); }
  select { width: 100%; height: 44px; padding: 0 16px; border: none; border-radius: var(--radius-sm); background: var(--cs-surface-gray); color: var(--cs-text); font: var(--text-pc-body-14); }
  select:focus { outline: 2px solid var(--cs-purple); outline-offset: -2px; }
  input[type='range'] { width: 100%; accent-color: var(--cs-purple); }
  .ticks { display: flex; justify-content: space-between; gap: 6px; }
  .ticks button { display: flex; flex-direction: column; align-items: center; flex: 1; min-height: 44px; padding: 4px 6px; border: none; border-radius: var(--radius-sm); background: transparent; color: var(--cs-text-mid); font: var(--text-pc-script-12); font-weight: 700; cursor: pointer; }
  .ticks button:hover { background: var(--cs-surface-gray); }
  .ticks button.on { background: var(--cs-lilac); color: var(--cs-purple); }
  .ticks small { font-weight: 400; color: var(--cs-text-mid); }
  .est { margin: 0; font: var(--text-pc-script-12); color: var(--cs-text-mid); }
  .spec { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 12px; padding: 12px 14px; border-radius: 20px; background: var(--cs-surface-gray); }
  .spec b { width: 100%; font: var(--text-pc-body-14); }
  .tag { padding: 0 10px; border-radius: var(--radius-full); background: var(--cs-lilac); color: var(--cs-purple); }
  .desc { margin: 8px 0 0; color: var(--cs-text-mid); }
  .actions { margin-top: 16px; text-align: center; }
  .actions .cs-btn { width: 100%; }
  .hint { margin: 6px 0 0; color: var(--cs-text-mid); }
  @media (max-width: 640px) {
    .acc { min-height: 44px; }
    input[type='range'] { height: 44px; }
  }
</style>
