<script lang="ts">
  // 크레이지 스튜디오 사용 방법 — 화면을 어둡게 덮고 주요 위치를 점선으로 짚어 설명(화면을 누르면 닫힘)
  import { tick } from 'svelte'

  interface Props { open: boolean; onclose: (forever: boolean) => void }
  let { open, onclose }: Props = $props()

  const STEPS = [
    { target: 'add', text: '1. 파일을 추가하세요', sub: '끌어다 놓거나 눌러서 선택' },
    { target: 'list', text: '2. 파일별 상태를 확인하세요', sub: '' },
    { target: 'preset', text: '3. 용도와 화질을 고르세요', sub: '' },
    { target: 'start', text: '4. 변환 시작을 누르고', sub: '끝나면 저장하세요' },
  ]

  interface Box { x: number; y: number; w: number; h: number; text: string; sub: string }
  let boxes = $state<Box[]>([])
  let height = $state(0)

  function measure(): void {
    height = Math.max(document.documentElement.scrollHeight, window.innerHeight)
    const next: Box[] = []
    for (const s of STEPS) {
      const rect = document.querySelector(`[data-guide="${s.target}"]`)?.getBoundingClientRect()
      if (!rect || rect.width < 5 || rect.height < 5) continue
      next.push({ x: rect.left + window.scrollX - 6, y: rect.top + window.scrollY - 6, w: rect.width + 12, h: rect.height + 12, text: s.text, sub: s.sub })
    }
    boxes = next
  }

  $effect(() => {
    if (!open) return
    void tick().then(measure)
  })

  function onKey(e: KeyboardEvent): void {
    if (open && e.key === 'Escape') onclose(false)
  }
  const onResize = (): void => {
    if (open) measure()
  }
</script>

<svelte:window onkeydown={onKey} onresize={onResize} />

{#if open}
  <div class="guide" style="height:{height}px" role="dialog" aria-label="사용 안내">
    <button type="button" class="cover" aria-label="안내 닫기" onclick={() => onclose(false)}></button>
    <svg width="100%" {height} aria-hidden="true">
      <defs>
        <mask id="studio-guide-mask">
          <rect width="100%" height="100%" fill="#fff" />
          {#each boxes as b, i (i)}<rect x={b.x} y={b.y} width={b.w} height={b.h} rx="20" fill="#000" />{/each}
        </mask>
      </defs>
      <rect width="100%" height="100%" fill="rgba(16,11,50,0.88)" mask="url(#studio-guide-mask)" />
      {#each boxes as b, i (i)}<rect x={b.x} y={b.y} width={b.w} height={b.h} rx="20" fill="none" style="stroke:var(--cs-white)" stroke-width="2" stroke-dasharray="10 7" />{/each}
    </svg>
    {#each boxes as b, i (i)}
      <div class="tip" style="left:{b.x + b.w / 2}px; top:{b.y + 10}px">
        <b>{b.text}</b>
        {#if b.sub}<span>{b.sub}</span>{/if}
      </div>
    {/each}
  </div>
  <div class="bar">
    <button type="button" class="cs-btn cs-btn--secondary" onclick={() => onclose(false)}>닫기</button>
    <button type="button" class="cs-btn cs-btn--primary" onclick={() => onclose(true)}>다시 보지 않기</button>
  </div>
{/if}

<style>
  .guide { position: absolute; top: 0; left: 0; width: 100%; z-index: 100000; overflow: hidden; }
  .cover { position: absolute; inset: 0; width: 100%; height: 100%; border: none; background: transparent; cursor: pointer; }
  svg { position: absolute; top: 0; left: 0; pointer-events: none; }
  .tip { position: absolute; display: flex; flex-direction: column; align-items: center; max-width: 260px; padding: 8px 16px; border-radius: 20px; background: var(--cs-white); color: var(--cs-text); font: var(--text-pc-body-14); text-align: center; white-space: nowrap; transform: translateX(-50%); pointer-events: none; }
  .tip span { font: var(--text-pc-script-12); color: var(--cs-text-mid); }
  /* 닫기 버튼은 화면 아래에 떠 있는 흰 판 — front-uiux §4(대 카드 30px)·§5(버튼) */
  .bar { position: fixed; left: 16px; right: 16px; bottom: calc(12px + env(safe-area-inset-bottom)); z-index: 100001; display: flex; gap: 8px; max-width: 360px; margin: 0 auto; padding: 8px; border-radius: 30px; background: var(--cs-white); box-sizing: border-box; }
  .bar .cs-btn { flex: 1; }
</style>
