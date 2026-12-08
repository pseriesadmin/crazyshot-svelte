<script lang="ts">
  import SuggestPicker from '$lib/components/common/SuggestPicker.svelte'
  import { csToast } from '$lib/utils/toast'
  import type { SuggestPickerOption } from '$lib/types/suggest-picker'
  import { USAGE_ICONS, USAGE_PRESETS, SLIDE_PRESETS } from '$lib/constants/usageBlockData'
  import {
    USAGE_DEFAULTS,
    USAGE_LAYOUT_LABELS,
    splitRows,
    exportUseBlockHtml,
    exportSlidesHtml,
    usageTextWarnings,
    iconSvg,
    type UsageBlock,
    type UsageLayout,
    type SlideItem,
    type SlideType,
  } from '$lib/utils/usageBlock'

  type Mode = 'use' | 'A' | 'B' | 'C'
  const MODES: { key: Mode; label: string }[] = [
    { key: 'use', label: '사용 용도 픽토그램' },
    { key: 'A', label: '추천 슬라이드 A (가로 스와이프)' },
    { key: 'B', label: '추천 슬라이드 B (가운데+좌우 2개)' },
    { key: 'C', label: '추천 슬라이드 C (가운데+좌우 1개)' },
  ]
  const LAYOUTS = Object.keys(USAGE_LAYOUT_LABELS) as UsageLayout[]
  const iconOptions: SuggestPickerOption[] = Object.entries(USAGE_ICONS).map(([id, v]) => ({ id, label: v.label }))

  const clone = <T,>(o: T): T => JSON.parse(JSON.stringify(o)) as T
  function newUse(i: number): UsageBlock {
    const p = USAGE_PRESETS[i]
    return { product_name: p.product_name, title: '이런 상황에 추천해요', label: 'RECOMMENDED USE', ...USAGE_DEFAULTS, items: clone(p.items) }
  }

  let mode = $state<Mode>('use')
  let presetIdx = $state(0)
  let use = $state<UsageBlock>(newUse(0))
  let slides = $state<SlideItem[]>(clone(SLIDE_PRESETS))
  let slideIdx = $state(0)

  const slide = $derived(slides[Math.min(slideIdx, slides.length - 1)])
  const rowSizes = $derived(splitRows(use.items.length, use.per_row, use.layout, use.min_per_row))
  const warnings = $derived(usageTextWarnings(use))
  const html = $derived(mode === 'use' ? exportUseBlockHtml(use) : exportSlidesHtml(mode as SlideType, slides, 0))
  const srcdoc = $derived(
    '<!doctype html><meta charset="utf-8"><style>body{margin:0;padding:16px;background:#fff}</style>' + html
  )

  // ── 미리보기 폭 전환 ──
  let device = $state<'pc' | 'mobile'>('pc')

  // ── 실행 취소 / 다시 실행 (편집 상태 스냅샷) ──
  const HISTORY_MAX = 50
  let history = $state<string[]>([])
  let hIdx = $state(-1)
  let applying = false
  const snapshot = $derived(JSON.stringify({ use, slides }))
  $effect(() => {
    const snap = snapshot
    if (applying) return
    if (history[hIdx] === snap) return
    const next = history.slice(0, hIdx + 1)
    next.push(snap)
    if (next.length > HISTORY_MAX) next.shift()
    history = next
    hIdx = next.length - 1
  })
  function applySnapshot(raw: string): void {
    const d = JSON.parse(raw) as { use: UsageBlock; slides: SlideItem[] }
    applying = true
    use = d.use
    slides = d.slides
    slideIdx = Math.min(slideIdx, Math.max(0, d.slides.length - 1))
    queueMicrotask(() => { applying = false })
  }
  function undo(): void {
    if (hIdx <= 0) return
    hIdx -= 1
    applySnapshot(history[hIdx])
  }
  function redo(): void {
    if (hIdx >= history.length - 1) return
    hIdx += 1
    applySnapshot(history[hIdx])
  }
  function onKey(e: KeyboardEvent): void {
    const t = e.target as HTMLElement | null
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return
    if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z') return
    e.preventDefault()
    if (e.shiftKey) redo()
    else undo()
  }

  // ── 항목 복제 ──
  function dupUseItem(i: number): void {
    use.items.splice(i + 1, 0, clone(use.items[i]))
  }
  function dupSlide(): void {
    slides.splice(slideIdx + 1, 0, clone(slide))
    slideIdx += 1
  }

  // ── JSON 불러오기 ──
  function isRec(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null
  }
  async function importJson(e: Event): Promise<void> {
    const input = e.currentTarget as HTMLInputElement
    const file = input.files?.[0]
    input.value = ''
    if (!file) return
    try {
      const d: unknown = JSON.parse(await file.text())
      if (!isRec(d)) throw new Error('shape')
      if (d.block_type === 'use-pictogram' && Array.isArray(d.items)) {
        use = { ...newUse(0), ...(d as unknown as UsageBlock) }
        mode = 'use'
      } else if (typeof d.block_type === 'string' && d.block_type.startsWith('slide-') && Array.isArray(d.slides) && d.slides.length > 0) {
        slides = d.slides as SlideItem[]
        slideIdx = 0
        const k = d.block_type.slice(6)
        mode = k === 'B' || k === 'C' ? k : 'A'
      } else {
        throw new Error('type')
      }
      csToast.success('JSON을 불러왔어요.')
    } catch {
      csToast.error('이 에디터에서 저장한 JSON 파일이 아니에요.')
    }
  }

  // ── 상품설명(content_blocks) 연동: HtmlBlock 형식으로 복사 ──
  async function copyContentBlock(): Promise<void> {
    try {
      await navigator.clipboard.writeText(JSON.stringify([{ type: 'html', content: html }], null, 2))
      csToast.success('상품설명 HTML 블록(JSON)을 복사했어요.')
    } catch {
      csToast.error('복사에 실패했어요. 브라우저 권한을 확인해 주세요.')
    }
  }

  function loadPreset(i: number): void {
    presetIdx = i
    use = newUse(i)
  }
  function move<T>(arr: T[], i: number, d: number): void {
    const j = i + d
    if (j < 0 || j >= arr.length) return
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  function addUseItem(): void {
    use.items.push({ icon: 'camera', label: '새 용도', desc: '한 줄 설명' })
  }
  function addSlide(): void {
    slides.push({ icon: 'camera', tag: String(slides.length).padStart(2, '0') + ' · NEW', title: '새 슬라이드', sub: '', rows: [], tip: '', cover: false })
    slideIdx = slides.length - 1
  }
  function removeSlide(): void {
    if (slides.length <= 1) return
    slides.splice(slideIdx, 1)
    slideIdx = Math.max(0, slideIdx - 1)
  }
  function addSlideRow(): void {
    slide.rows.push({ icon: 'camera', label: '', text: '' })
  }

  async function copyHtml(): Promise<void> {
    try {
      await navigator.clipboard.writeText(html)
      csToast.success('HTML을 복사했어요.')
    } catch {
      csToast.error('복사에 실패했어요. 브라우저 권한을 확인해 주세요.')
    }
  }
  function download(name: string, text: string, type: string): void {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([text], { type }))
    a.download = name
    a.click()
    URL.revokeObjectURL(a.href)
  }
  function downloadJson(): void {
    const data = mode === 'use' ? { block_type: 'use-pictogram', ...use } : { block_type: 'slide-' + mode, slides }
    download(`detail-block-${mode}.json`, JSON.stringify(data, null, 2), 'application/json')
  }
</script>

<svelte:window onkeydown={onKey} />

<div class="page-wrap">
  <div class="page-header">
    <h1 class="page-title">상세에디터 · 용도·추천 블록</h1>
    <p class="page-sub">상품 상세페이지에 넣을 용도 픽토그램과 장비추천 슬라이드를 편집하고 HTML로 내보냅니다. (저장 기능 없음)</p>
  </div>

  <div class="toolbar">
    <button type="button" class="btn-sm" disabled={hIdx <= 0} onclick={undo}>↶ 실행 취소</button>
    <button type="button" class="btn-sm" disabled={hIdx >= history.length - 1} onclick={redo}>↷ 다시 실행</button>
    <label class="btn-sm file-btn">JSON 불러오기<input type="file" accept="application/json,.json" onchange={importJson} hidden /></label>
  </div>

  <div class="mode-tabs" role="tablist">
    {#each MODES as m (m.key)}
      <button type="button" role="tab" aria-selected={mode === m.key} class="mode-pill" class:on={mode === m.key} onclick={() => (mode = m.key)}>{m.label}</button>
    {/each}
  </div>

  <div class="cols">
    <section class="card editor">
      {#if mode === 'use'}
        <div class="field">
          <label class="field-label" for="preset-picker">상품 불러오기</label>
          <SuggestPicker
            id="preset-picker"
            selectedId={String(presetIdx)}
            options={USAGE_PRESETS.map((p, i) => ({ id: String(i), label: p.product_name }))}
            placeholder="상품 검색 또는 선택..."
            listLabel="상품 목록"
            variant="generic"
            onselect={(o) => loadPreset(Number(o.id))}
          >
            {#snippet field(c)}
              <input type="text" class="f-input" id={c.id} placeholder={c.placeholder} value={c.value} oninput={c.oninput} onkeydown={c.onkeydown} onfocus={c.onfocus} onblur={c.onblur} aria-autocomplete={c.ariaAutocomplete} aria-expanded={c.ariaExpanded} aria-controls={c.ariaControls} autocomplete="off" />
            {/snippet}
          </SuggestPicker>
        </div>
        <div class="field"><label class="field-label" for="u-name">상품명</label><input id="u-name" class="f-input" bind:value={use.product_name} /></div>
        <div class="field"><label class="field-label" for="u-title">제목</label><input id="u-title" class="f-input" bind:value={use.title} /></div>
        <div class="field"><label class="field-label" for="u-label">영문 라벨</label><input id="u-label" class="f-input" bind:value={use.label} /></div>

        <div class="grid3">
          <div class="field">
            <span class="field-label">정렬 방식</span>
            <div class="pills">
              {#each LAYOUTS as l (l)}
                <button type="button" class="mode-pill sm" class:on={use.layout === l} onclick={() => (use.layout = l)}>{USAGE_LAYOUT_LABELS[l]}</button>
              {/each}
            </div>
          </div>
          <div class="field"><label class="field-label" for="u-per">한 줄 최대</label><input id="u-per" type="number" min="3" max="6" class="f-input" bind:value={use.per_row} /></div>
          <div class="field"><label class="field-label" for="u-min">한 줄 최소</label><input id="u-min" type="number" min="1" max="3" class="f-input" bind:value={use.min_per_row} /></div>
        </div>
        <p class="rule">정렬 결과: <b>{rowSizes.join(' + ') || '-'}</b> · 한 줄에 1개만 남으면 윗줄에서 내려 최소 {use.min_per_row}개로 맞춰요.</p>
        {#if warnings.length}<p class="warn">{warnings.join(' / ')}</p>{/if}

        <div class="items">
          {#each use.items as it, i (i)}
            <div class="item">
              <span class="pv" style="color: var(--cs-purple)">{@html iconSvg(it.icon)}</span>
              <div class="pick">
                <SuggestPicker id={'ic-' + i} bind:selectedId={it.icon} options={iconOptions} placeholder="아이콘" listLabel="아이콘 목록" variant="generic">
                  {#snippet field(c)}
                    <input type="text" class="f-input" id={c.id} placeholder={c.placeholder} value={c.value} oninput={c.oninput} onkeydown={c.onkeydown} onfocus={c.onfocus} onblur={c.onblur} aria-autocomplete={c.ariaAutocomplete} aria-expanded={c.ariaExpanded} aria-controls={c.ariaControls} autocomplete="off" />
                  {/snippet}
                </SuggestPicker>
              </div>
              <input class="f-input" bind:value={it.label} placeholder="용도명" aria-label="용도명" />
              <input class="f-input" bind:value={it.desc} placeholder="한 줄 설명" aria-label="한 줄 설명" />
              <button type="button" class="btn-sm" onclick={() => move(use.items, i, -1)} aria-label="위로">↑</button>
              <button type="button" class="btn-sm" onclick={() => move(use.items, i, 1)} aria-label="아래로">↓</button>
              <button type="button" class="btn-sm" onclick={() => dupUseItem(i)}>복제</button>
              <button type="button" class="btn-sm" onclick={() => use.items.splice(i, 1)}>삭제</button>
            </div>
          {/each}
        </div>
        <button type="button" class="btn-sm add" onclick={addUseItem}>+ 용도 추가</button>
      {:else}
        <div class="slide-nav">
          {#each slides as _s, i (i)}
            <button type="button" class="mode-pill sm" class:on={slideIdx === i} onclick={() => (slideIdx = i)}>{i + 1}</button>
          {/each}
          <button type="button" class="btn-sm" onclick={addSlide}>+ 슬라이드</button>
          <button type="button" class="btn-sm" onclick={dupSlide}>현재 복제</button>
          <button type="button" class="btn-sm" onclick={removeSlide}>현재 삭제</button>
          <button type="button" class="btn-sm" onclick={() => { move(slides, slideIdx, -1); slideIdx = Math.max(0, slideIdx - 1) }}>←</button>
          <button type="button" class="btn-sm" onclick={() => { move(slides, slideIdx, 1); slideIdx = Math.min(slides.length - 1, slideIdx + 1) }}>→</button>
        </div>
        {#key slideIdx}
          <div class="field">
            <span class="field-label">대표 아이콘</span>
            <SuggestPicker id="s-icon" bind:selectedId={slide.icon} options={iconOptions} placeholder="아이콘" listLabel="아이콘 목록" variant="generic">
              {#snippet field(c)}
                <input type="text" class="f-input" id={c.id} placeholder={c.placeholder} value={c.value} oninput={c.oninput} onkeydown={c.onkeydown} onfocus={c.onfocus} onblur={c.onblur} aria-autocomplete={c.ariaAutocomplete} aria-expanded={c.ariaExpanded} aria-controls={c.ariaControls} autocomplete="off" />
              {/snippet}
            </SuggestPicker>
          </div>
          <div class="field"><label class="field-label" for="s-tag">태그</label><input id="s-tag" class="f-input" bind:value={slide.tag} /></div>
          <div class="field"><label class="field-label" for="s-title">제목 (줄바꿈 가능)</label><textarea id="s-title" class="f-input" rows="2" bind:value={slide.title}></textarea></div>
          <div class="field"><label class="field-label" for="s-sub">부제</label><input id="s-sub" class="f-input" bind:value={slide.sub} /></div>
          <div class="field"><label class="field-label" for="s-tip">하단 팁</label><input id="s-tip" class="f-input" bind:value={slide.tip} /></div>
          <div class="items">
            {#each slide.rows as r, i (i)}
              <div class="item">
                <span class="pv" style="color: var(--cs-purple)">{@html iconSvg(r.icon)}</span>
                <div class="pick">
                  <SuggestPicker id={'sr-' + i} bind:selectedId={r.icon} options={iconOptions} placeholder="아이콘" listLabel="아이콘 목록" variant="generic">
                    {#snippet field(c)}
                      <input type="text" class="f-input" id={c.id} placeholder={c.placeholder} value={c.value} oninput={c.oninput} onkeydown={c.onkeydown} onfocus={c.onfocus} onblur={c.onblur} aria-autocomplete={c.ariaAutocomplete} aria-expanded={c.ariaExpanded} aria-controls={c.ariaControls} autocomplete="off" />
                    {/snippet}
                  </SuggestPicker>
                </div>
                <input class="f-input" bind:value={r.label} placeholder="구분(바디·렌즈…)" aria-label="구분" />
                <input class="f-input" bind:value={r.text} placeholder="장비 내용" aria-label="장비 내용" />
                <button type="button" class="btn-sm" onclick={() => slide.rows.splice(i, 1)}>삭제</button>
              </div>
            {/each}
          </div>
          <button type="button" class="btn-sm add" onclick={addSlideRow}>+ 장비 줄 추가</button>
        {/key}
      {/if}
    </section>

    <section class="card preview">
      <div class="pv-head">
        <span class="field-label">미리보기</span>
        <div class="pv-actions">
          <button type="button" class="mode-pill sm" class:on={device === 'pc'} onclick={() => (device = 'pc')}>PC</button>
          <button type="button" class="mode-pill sm" class:on={device === 'mobile'} onclick={() => (device = 'mobile')}>모바일</button>
          <button type="button" class="btn-sm" onclick={downloadJson}>JSON 저장</button>
          <button type="button" class="btn-sm" onclick={copyContentBlock}>상품설명 블록 복사</button>
          <button type="button" class="btn-primary" onclick={copyHtml}>HTML 복사</button>
        </div>
      </div>
      {#key mode}
        <iframe class="frame" class:mobile={device === 'mobile'} title="블록 미리보기" {srcdoc} sandbox="allow-scripts"></iframe>
      {/key}
    </section>
  </div>
</div>

<style>
  .page-wrap { flex: 1; min-height: 0; overflow-y: auto; padding: 20px 24px 32px; }
  .page-header { margin-bottom: 20px; }
  .page-title { font: var(--text-m-title-21); color: var(--cs-text); margin: 0 0 4px; }
  .page-sub { font: var(--text-m-script-14); color: var(--cs-text-mid); margin: 0; }
  .mode-tabs { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 16px; }
  .mode-pill { height: 36px; padding: 0 16px; border: none; border-radius: var(--radius-xl); background: var(--cs-surface-gray); color: var(--cs-text-mid); font: var(--text-pc-body-14); cursor: pointer; }
  .mode-pill.sm { height: 30px; padding: 0 12px; }
  .mode-pill.on { background: var(--cs-purple); color: var(--cs-white); }
  .cols { display: grid; grid-template-columns: minmax(460px, 1fr) minmax(520px, 1.2fr); gap: 16px; align-items: start; }
  .card { background: var(--cs-white); border-radius: var(--radius-lg); padding: 20px; }
  .field { margin-bottom: 12px; }
  .field-label { display: block; font: var(--text-pc-script-12); color: var(--cs-text-mid); margin-bottom: 6px; }
  .f-input { background: var(--cs-surface-gray); border: none; border-radius: var(--radius-sm); padding: 10px 16px; font: var(--text-pc-body-14); color: var(--cs-text); width: 100%; box-sizing: border-box; }
  .f-input:focus { outline: 2px solid var(--cs-focus-ring); outline-offset: -2px; }
  .grid3 { display: grid; grid-template-columns: 2fr 1fr 1fr; gap: 12px; }
  .pills { display: flex; flex-wrap: wrap; gap: 6px; }
  .rule { font: var(--text-pc-script-12); color: var(--cs-text-mid); margin: 0 0 10px; }
  .warn { font: var(--text-pc-script-12); color: var(--cs-error); margin: 0 0 10px; }
  .items { display: flex; flex-direction: column; gap: 8px; margin: 12px 0; }
  .toolbar { display: flex; gap: 8px; margin-bottom: 12px; }
  .file-btn { display: inline-flex; align-items: center; cursor: pointer; }
  .btn-sm:disabled { opacity: 0.5; cursor: default; }
  .item { display: grid; grid-template-columns: 36px 130px 1fr 1fr auto auto auto auto; gap: 6px; align-items: center; }
  .pv { width: 36px; height: 36px; display: flex; align-items: center; justify-content: center; }
  .pv :global(svg) { width: 28px; height: 28px; }
  .btn-sm { padding: 8px 14px; min-width: 0; background: var(--cs-surface-gray); color: var(--cs-text-mid); border: 1px solid var(--cs-text-mid); border-radius: var(--cms-radius-sm); font: var(--text-pc-script-12); font-weight: 700; cursor: pointer; }
  .btn-sm:hover { background: var(--cs-text-mid); color: var(--cs-white); }
  .btn-sm.add { margin-top: 4px; }
  .slide-nav { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 14px; align-items: center; }
  .btn-primary { height: 44px; padding: 0 20px; background: var(--cs-purple); color: var(--cs-white); border: none; border-radius: var(--cms-radius-md); font: var(--text-pc-body-14); cursor: pointer; transition: background 0.15s; }
  .btn-primary:hover { background: var(--cs-purple-hover); }
  .preview { position: sticky; top: 0; }
  .pv-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
  .pv-head .field-label { margin: 0; }
  .pv-actions { display: flex; gap: 8px; align-items: center; }
  .frame.mobile { width: 390px; display: block; margin: 0 auto; }
  .frame { width: 100%; height: 640px; border: 1px solid var(--cs-lilac); border-radius: var(--radius-sm); background: var(--cs-white); }
</style>
