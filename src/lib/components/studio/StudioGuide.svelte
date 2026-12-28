<script lang="ts">
  // 크레이지 스튜디오 사용 방법 — 화면을 어둡게 덮고 주요 위치를 점선으로 짚어, 손글씨와 곡선 화살표로 설명(화면을 누르면 닫힘)
  // 원본: CRAZYSHOT Media Studio 아트팩트의 tour.js
  import { tick } from 'svelte'

  interface Props { open: boolean; onclose: (forever: boolean) => void }
  let { open, onclose }: Props = $props()

  // 줄마다 조각 배열 — 홀수 번째 조각이 강조 단어
  const STEPS = [
    { target: 'add', lines: [['1. ', '파일을 추가', '하세요'], ['끌어다 놓거나 눌러서 선택']] },
    { target: 'list', lines: [['2. 파일별 ', '상태를 확인', '하세요']] },
    { target: 'preset', lines: [['3. ', '용도와 화질', '을 고르세요']] },
    { target: 'start', lines: [['4. ', '변환 시작', '을 누르고'], ['끝나면 저장하세요']] },
  ]

  interface Rect { x: number; y: number; w: number; h: number }
  interface Item { box: Rect; lines: string[][]; pos?: { x: number; y: number }; curve?: string; head?: string }
  let items = $state<Item[]>([])
  let height = $state(0)
  let root = $state<HTMLDivElement>()

  const hits = (a: Rect, b: Rect, gap: number): boolean =>
    a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap
  const clamp = (v: number, min: number, max: number): number => Math.min(Math.max(v, min), max)

  /** 같은 표시의 요소 중 지금 화면에 보이는 첫 번째 */
  function visibleRect(target: string): DOMRect | null {
    for (const el of document.querySelectorAll(`[data-guide="${target}"]`)) {
      const rect = el.getBoundingClientRect()
      if (rect.width > 4 && rect.height > 4) return rect
    }
    return null
  }

  async function measure(): Promise<void> {
    height = Math.max(document.documentElement.scrollHeight, window.innerHeight)
    const next: Item[] = []
    for (const s of STEPS) {
      const r = visibleRect(s.target)
      if (r) next.push({ box: { x: r.left + window.scrollX - 6, y: r.top + window.scrollY - 6, w: r.width + 12, h: r.height + 12 }, lines: s.lines })
    }
    items = next
    await tick()
    place()
  }

  /** 글을 대상·다른 글과 겹치지 않는 곳에 놓고, 글에서 대상으로 곡선 화살표를 그린다 */
  function place(): void {
    if (!root) return
    const labels = root.querySelectorAll<HTMLElement>('.tip')
    const screenW = document.documentElement.clientWidth
    const placed: Rect[] = []
    items = items.map((item, i) => {
      const label = labels[i]
      if (!label) return item
      const { box } = item
      const w = label.offsetWidth
      const h = label.offsetHeight
      const center = box.x + box.w / 2
      // 대상 위쪽(상단 메뉴 아래)에 공간이 있으면 위를, 없으면 아래를 먼저 시도 — 열 때의 스크롤 위치와 무관하게 같은 자리
      const preferAbove = box.y > h + 150
      const candidates = [62, 40].flatMap((gap) =>
        [preferAbove, !preferAbove].flatMap((above) =>
          [0, -0.22, 0.22].map((shift) => ({
            above,
            x: clamp(center + screenW * shift - w / 2, 12, screenW - w - 12),
            y: above ? box.y - h - gap : box.y + box.h + gap,
          })),
        ),
      )
      const free = candidates.find((c) => {
        const area = { x: c.x, y: c.y, w, h }
        return c.y >= 8 && c.y + h <= height - 8 && !items.some((o) => hits(area, o.box, 8)) && !placed.some((p) => hits(area, p, 4))
      })
      const spot = free ?? candidates[0]
      const x = spot.x
      const y = Math.max(spot.y, 8)
      placed.push({ x, y, w, h })

      const fx = x + w / 2
      const fy = spot.above ? y + h + 6 : y - 6
      const ex = box.w > 48 ? clamp(fx, box.x + 24, box.x + box.w - 24) : center
      const ey = spot.above ? box.y - 5 : box.y + box.h + 5
      const side = ex - fx >= 0 ? 1 : -1
      const qx = (fx + ex) / 2 + side * clamp(Math.abs(ex - fx) / 2 + 30, 34, 70)
      const qy = (fy + ey) / 2
      const angle = Math.atan2(ey - qy, ex - qx)
      const barb = (a: number): string => `${ex - 15 * Math.cos(angle + a)} ${ey - 15 * Math.sin(angle + a)}`
      return { ...item, pos: { x, y }, curve: `M${fx} ${fy} Q${qx} ${qy} ${ex} ${ey}`, head: `M${barb(-0.5)} L${ex} ${ey} L${barb(0.5)}` }
    })
  }

  $effect(() => {
    if (!open) return
    void tick().then(measure)
    // 손글씨 글꼴이 늦게 도착해도 글 크기에 맞게 다시 놓는다
    const sample = STEPS.flatMap((s) => s.lines.flat()).join('')
    void document.fonts?.load('27px "Nanum Pen Script"', sample).then(() => { if (open) void measure() }).catch(() => {})
  })

  function onKey(e: KeyboardEvent): void {
    if (open && e.key === 'Escape') onclose(false)
  }
  const onResize = (): void => {
    if (open) void measure()
  }
</script>

<svelte:head>
  <link href="https://fonts.googleapis.com/css2?family=Nanum+Pen+Script&display=swap" rel="stylesheet" />
</svelte:head>

<svelte:window onkeydown={onKey} onresize={onResize} />

{#if open}
  <div class="guide" bind:this={root} style="height:{height}px" role="dialog" aria-label="사용 안내">
    <button type="button" class="cover" aria-label="안내 닫기" onclick={() => onclose(false)}></button>
    <svg width="100%" {height} aria-hidden="true">
      <defs>
        <mask id="studio-guide-mask">
          <rect width="100%" height="100%" fill="#fff" />
          {#each items as { box }, i (i)}<rect x={box.x} y={box.y} width={box.w} height={box.h} rx={Math.min(18, box.h / 2)} fill="#000" />{/each}
        </mask>
      </defs>
      <rect width="100%" height="100%" fill="rgba(16,11,50,0.9)" mask="url(#studio-guide-mask)" />
      {#each items as item, i (i)}
        <rect class="line" x={item.box.x} y={item.box.y} width={item.box.w} height={item.box.h} rx={Math.min(18, item.box.h / 2)} stroke-width="2" stroke-dasharray="10 7" />
        {#if item.curve}
          <path class="line" d={item.curve} stroke-width="2.4" />
          <path class="line" d={item.head} stroke-width="2.4" />
        {/if}
      {/each}
    </svg>
    {#each items as item, i (i)}
      <div class="tip" class:placed={!!item.pos} style="left:{item.pos?.x ?? 0}px; top:{item.pos?.y ?? 0}px">
        {#each item.lines as line, n (n)}
          <div>{#each line as part, j (j)}{#if j % 2}<b>{part}</b>{:else}{part}{/if}{/each}</div>
        {/each}
      </div>
    {/each}
  </div>
  <p class="pill">화면을 누르면 닫습니다</p>
  <div class="bar">
    <button type="button" class="cs-btn cs-btn--secondary" onclick={() => onclose(false)}>닫기</button>
    <button type="button" class="cs-btn cs-btn--primary" onclick={() => onclose(true)}>다시 보지 않기</button>
  </div>
{/if}

<style>
  .guide { position: absolute; top: 0; left: 0; width: 100%; z-index: 100000; overflow: hidden; }
  .cover { position: absolute; inset: 0; width: 100%; height: 100%; border: none; background: transparent; cursor: pointer; }
  svg { position: absolute; top: 0; left: 0; pointer-events: none; }
  .line { fill: none; stroke: var(--cs-white); stroke-linecap: round; stroke-linejoin: round; }
  .tip { position: absolute; width: max-content; max-width: min(300px, calc(100vw - 24px)); color: var(--cs-white); text-align: center; font: 400 27px/1.3 'Nanum Pen Script', 'Noto Sans KR', sans-serif; text-shadow: 0 1px 6px rgba(0, 0, 0, 0.85); word-break: keep-all; pointer-events: none; visibility: hidden; }
  .tip.placed { visibility: visible; }
  /* 강조색은 원본 아트팩트의 노랑 */
  .tip b { color: #ffd24a; font-weight: 400; font-size: 1.08em; }
  .pill { position: fixed; bottom: calc(72px + env(safe-area-inset-bottom)); left: 50%; z-index: 100001; margin: 0; padding: 6px 14px; border-radius: var(--radius-full); background: rgba(16, 11, 50, 0.85); color: var(--cs-white); font: var(--text-pc-script-12); white-space: nowrap; transform: translateX(-50%); pointer-events: none; }
  /* 닫기 버튼 2개는 감싸는 판 없이 화면 아래에 띄운다 — front-uiux §5(버튼) */
  .bar { position: fixed; left: 16px; right: 16px; bottom: calc(12px + env(safe-area-inset-bottom)); z-index: 100001; display: flex; gap: 8px; max-width: 360px; margin: 0 auto; }
  .bar .cs-btn { flex: 1; }
</style>
