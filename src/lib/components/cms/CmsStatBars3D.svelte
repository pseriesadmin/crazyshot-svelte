<script lang="ts">
  // 입체 막대 그래프 — CmsStatRing3D 와 같은 디자인(받침 판·홈·두께 겹·광택·순차 솟아오름·출렁임·위험 파동·옆 카드 반응)을 막대로 옮긴 변형.
  // 순수 HTML·CSS(차트 라이브러리 없음). 같은 props 를 받아 원형 그래프와 그대로 바꿔 끼울 수 있다.
  import { onMount, untrack } from 'svelte'
  import type { StatRingSegment } from './CmsStatRing3D.svelte'

  interface Props {
    segments: StatRingSegment[]
    /** 전체 기준값 — 없거나 0이면 구간 합계 */
    max?: number
    centerValue: number
    unit?: string
    /** 막대 수량의 단위 — 큰 숫자와 단위가 다를 때만 준다(없으면 unit) */
    segmentUnit?: string
    label: string
    sub?: string
    note?: string
    /** true 면 붉은 빛·바닥 파동(위험 신호) */
    alert?: boolean
    /** true 면 작은 형태 — 큰 숫자·아래 제목 줄·바닥 그림자·카드 배경 없이 막대(값·이름 포함)만 낮은 높이로 그린다 */
    compact?: boolean
  }

  let { segments, max = 0, centerValue, unit = '', segmentUnit, label, sub = '', note = '', alert = false, compact = false }: Props = $props()
  const segUnit = $derived(segmentUnit ?? unit)

  let ready = $state(false)
  let reduce = $state(false)
  let intro = $state(true)
  let idle = $state(false)
  let over = $state(false)
  let hot = $state<number | null>(null)
  let displayed = $state(0)
  let rx = $state(0)
  let ry = $state(0)
  let card = $state<HTMLElement | null>(null)
  let bump = $state<Record<number, boolean>>({})
  let prevVals: number[] = []
  const bumpTimers = new Map<number, ReturnType<typeof setTimeout>>()
  const setBump = (i: number, on: boolean): void => {
    bump = { ...untrack(() => bump), [i]: on }
  }

  const multi = $derived(compact || segments.length > 1)
  const positive = $derived(segments.filter((s) => s.value > 0))
  const bars = $derived(multi ? positive : segments)
  const sum = $derived(positive.reduce((a, s) => a + s.value, 0))
  const total = $derived(max > 0 ? Math.max(max, sum) : sum)
  const items = $derived(
    bars.map((s, i) => {
      const raw = total > 0 ? (s.value / total) * 100 : 0
      // 처음에는 0 → 마운트 뒤 실제 높이로 바뀌며 CSS 전환이 아래에서 위로 차례로 채운다. 값이 있는데 너무 낮으면 최소 높이를 준다
      return { ...s, i, pct: ready ? (s.value > 0 ? Math.max(raw, 4) : 0) : 0 }
    })
  )
  const hotItem = $derived(hot !== null ? (items[hot] ?? null) : null)
  const numSize = (n: number): number => {
    const digits = String(Math.round(n)).length
    return digits <= 3 ? 76 : Math.floor((76 * 3) / digits)
  }
  // 막대의 깊이(윗면·옆면이 뻗는 크기, px) — 앞면 기준 오른쪽 위로 물러나 보이는 표준 입체 기둥 모양. 마우스 위치를 따라 조금씩 바뀐다
  const sideX = $derived(10 + ry * 0.4)
  const sideY = $derived(8 - rx * 0.3)

  $effect(() => {
    const target = centerValue
    if (reduce) {
      displayed = target
      return
    }
    const from = untrack(() => displayed)
    const t0 = performance.now()
    let raf = 0
    const tick = (now: number): void => {
      const t = Math.min(1, (now - t0) / 900)
      displayed = from + (target - from) * (1 - Math.pow(1 - t, 3))
      if (t < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  })

  // 값이 바뀐 막대만 한 번 출렁인다
  $effect(() => {
    const vals = bars.map((s) => s.value)
    const prev = prevVals
    prevVals = vals
    if (!ready || reduce || prev.length === 0) return
    vals.forEach((v, i) => {
      if (v === prev[i]) return
      setBump(i, true)
      clearTimeout(bumpTimers.get(i))
      bumpTimers.set(i, setTimeout(() => setBump(i, false), 750))
    })
  })

  onMount(() => {
    reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const raf = requestAnimationFrame(() => { ready = true })
    const introTimer = setTimeout(() => { intro = false }, 2400)
    const el = card
    if (!el) return () => { cancelAnimationFrame(raf); clearTimeout(introTimer) }
    // 화면 밖·가려진 탭에서는 끝없는 모션을 멈춘다
    let inView = true
    const syncIdle = (): void => { idle = !inView || document.visibilityState !== 'visible' }
    const io = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => {
      inView = entries[entries.length - 1]?.isIntersecting ?? true
      syncIdle()
    })
    io?.observe(el)
    document.addEventListener('visibilitychange', syncIdle)

    // 포인터 이동은 화면 갱신 1번당 1회만 처리한다
    let pending: PointerEvent | null = null
    let frame = 0
    const apply = (): void => {
      frame = 0
      const e = pending
      pending = null
      if (!e) return
      over = true
      // 어느 막대 칸인지는 '움직이지 않는 칸(row)'의 위치로만 판정한다 — 튀어나오는 막대 자체를 맞히면 막대가 움직일 때마다 판정이 흔들려 떨린다
      let next: number | null = null
      el.querySelectorAll<HTMLElement>('[data-bar]').forEach((row) => {
        const r = row.getBoundingClientRect()
        if (e.clientX >= r.left - 7 && e.clientX <= r.right + 7 && e.clientY >= r.top - 40 && e.clientY <= r.bottom + 8) next = Number(row.getAttribute('data-bar'))
      })
      if (next !== hot) hot = next
    }
    const onMove = (e: PointerEvent): void => {
      pending = e
      if (!frame) frame = requestAnimationFrame(apply)
    }
    const onLeave = (): void => {
      pending = null
      if (frame) { cancelAnimationFrame(frame); frame = 0 }
      hot = null
      over = false
      rx = 0
      ry = 0
    }
    el.addEventListener('pointermove', onMove)
    el.addEventListener('pointerleave', onLeave)
    return () => {
      cancelAnimationFrame(raf)
      if (frame) cancelAnimationFrame(frame)
      clearTimeout(introTimer)
      bumpTimers.forEach((t) => clearTimeout(t))
      io?.disconnect()
      document.removeEventListener('visibilitychange', syncIdle)
      el.removeEventListener('pointermove', onMove)
      el.removeEventListener('pointerleave', onLeave)
    }
  })
</script>

<div class="b3d" class:compact class:raised={over} class:idle class:intro bind:this={card} role="img" aria-label="{label} {centerValue.toLocaleString('ko-KR')}{unit}{sub ? `, ${sub}` : ''}{note ? `, ${note}` : ''}">
  <div class="stage" style:--rx="{rx}deg" style:--ry="{ry}deg">
    <div class="panel" class:over class:single={!multi} style:--ox={sideX} style:--oy={sideY}>
      {#if alert}<div class="glow" aria-hidden="true"></div>{/if}
      <div class="head">
        <span class="h-label" class:show={over}>{hotItem ? hotItem.label : label}</span>
        <span class="h-num" style:font-size="{numSize(hotItem ? hotItem.value : centerValue)}px">{(hotItem ? hotItem.value : Math.round(displayed)).toLocaleString('ko-KR')}<small>{hotItem ? segUnit : unit}</small></span>
      </div>
      <div class="rows">
        {#each items as b (b.i)}
          <div class="row" class:multi class:dim={hot !== null && hot !== b.i} class:lift={hot === b.i} class:bump={bump[b.i]} style:--i={b.i} style:--c={b.color} data-bar={b.i}>
            <div class="track">
              <div class="bar" style:height="{b.pct}%">
                <div class="face"></div>
                {#if multi}<span class="r-val">{b.value.toLocaleString('ko-KR')}</span>{/if}
              </div>
            </div>
            {#if multi}<span class="r-label">{b.label}</span>{/if}
          </div>
        {/each}
      </div>
    </div>
    <div class="floor-zone" aria-hidden="true">
      <div class="floor"></div>
      {#if alert}<div class="wave"></div><div class="wave w2"></div>{/if}
    </div>
  </div>

  <div class="meta">
    <span class="m-label">{label}</span>
    {#if sub}<span class="m-sub">{sub}</span>{/if}
    {#if note}<span class="m-note">{note}</span>{/if}
  </div>
</div>

<style>
  .b3d {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    padding: 22px 16px 20px;
    background: var(--cs-surface-gray);
    border-radius: var(--radius-lg);
    perspective: 800px;
    position: relative;
    transition: transform 0.3s ease, opacity 0.3s ease;
  }
  .b3d.raised { z-index: 5; }
  /* 작은 형태 — 막대만 남긴다(막대의 면·광택·모션 값은 그대로) */
  .b3d.compact { padding: 0; gap: 0; background: transparent; }
  .b3d.compact .head, .b3d.compact .meta, .b3d.compact .floor-zone { display: none; }
  .b3d.compact .panel { padding: 30px 4px 0; }
  .b3d.compact .row { --th: 96px; }
  .stage {
    width: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    transform: rotateX(var(--rx, 0deg)) rotateY(var(--ry, 0deg));
    transform-style: preserve-3d;
    transition: transform 0.18s ease-out;
  }

  /* 막대 그룹 — 받침 판(배경) 없이 그룹 자체를 기울여 원근감을 준다 */
  .panel {
    position: relative;
    transform-style: preserve-3d; /* 안쪽 막대가 앞으로(깊이 방향) 튀어나올 수 있게 3D 공간을 이어 준다 */
    width: 100%;
    box-sizing: border-box;
    padding: 18px 18px 20px;
    animation: b3d-float 5s ease-in-out infinite;
    transition: transform 0.38s cubic-bezier(0.34, 1.56, 0.64, 1);
  }
  .panel.over { transform: translateZ(40px) scale(1.04); }

  .glow {
    position: absolute;
    inset: 0;
    background: radial-gradient(ellipse at center 60%, rgba(255, 53, 53, 0.32), transparent 68%);
    pointer-events: none;
    animation: b3d-glow 2.4s ease-in-out infinite;
    will-change: opacity;
  }

  .head {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    margin-bottom: 18px;
    pointer-events: none;
  }
  .h-label { font: var(--text-pc-script-12); line-height: 1.2; color: var(--cs-text-mid); min-height: 15px; opacity: 0; transition: opacity 0.2s; }
  .h-label.show { opacity: 1; }
  .h-num {
    font-family: var(--font-en-d-din); /* 숫자 전용 폰트 토큰 */
    font-weight: 700;
    line-height: 1;
    color: var(--cs-text);
    font-variant-numeric: tabular-nums;
  }
  .h-num small { font: var(--text-pc-script-12); line-height: 1; color: var(--cs-text-mid); margin-left: 2px; }

  /* 세로 막대: 아래에서 위로 자란다. 값은 막대 위, 이름은 막대 아래 */
  .rows { transform-style: preserve-3d; display: flex; flex-direction: row; align-items: flex-end; justify-content: space-around; gap: 14px; }
  .row {
    --d: 1;
    --bw: 64px;
    --th: 124px;
    flex: 1 1 0;
    min-width: 0;
    transform-style: preserve-3d;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    transition: opacity 0.2s, transform 0.32s cubic-bezier(0.34, 1.56, 0.64, 1);
  }
  .row.multi { --bw: 34px; }
  /* 올린 막대: 배경 막대(유리 기둥)는 제자리에 두고, 값 막대만 앞(보는 사람 쪽)으로 튀어나오며 커지고 두께가 깊어진다 */
  .row.lift { z-index: 3; }
  /* 마우스 판정은 칸 단위 좌표로만 한다 — 안쪽 막대는 움직이므로 판정 대상에서 뺀다 */
  .row, .row * { pointer-events: none; }
  .row.lift .bar { --d: 2; transform: translateZ(70px) translateY(-6px) scale(1.12); }
  .row.dim { opacity: 0.4; }
  .row.bump { animation: b3d-bump 0.7s cubic-bezier(0.34, 1.56, 0.64, 1); }
  /* 처음 열릴 때: 막대가 왼쪽부터 차례로(번호 × 140ms) 솟아오르며 아래에서 위로 채워진다 */
  .b3d.intro .row { animation: b3d-rise 0.7s cubic-bezier(0.22, 1, 0.36, 1) backwards; animation-delay: calc(var(--i) * 140ms); }
  .b3d.intro .bar { transition-delay: calc(var(--i) * 140ms); }

  .r-label {
    font: var(--text-pc-script-12);
    color: var(--cs-text-mid);
    max-width: 100%;
    min-height: 2.5em; /* 이름이 1줄이든 2줄이든 막대 바닥 높이가 어긋나지 않게 */
    text-align: center;
    line-height: 1.25;
    word-break: keep-all;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  /* 값 — 막대 윗면 바로 위에서 막대와 함께 오르내린다 */
  .r-val {
    position: absolute;
    left: -10px;
    right: -10px;
    bottom: calc(100% + var(--dy) + 6px);
    text-align: center;
    font-family: var(--font-en-d-din);
    font-weight: 700;
    font-size: 16px;
    line-height: 1;
    color: var(--cs-text);
    font-variant-numeric: tabular-nums;
    pointer-events: none;
    z-index: 4;
  }

  /* 트랙 — 값 막대를 담는 칸 */
  .track {
    width: var(--bw);
    height: var(--th);
    position: relative;
    transform-style: preserve-3d;
    display: flex;
    align-items: flex-end;
  }
  /* 바닥에 떨어지는 접촉 그림자 */
  .track::after {
    content: '';
    position: absolute;
    left: 2px;
    right: calc(-1 * var(--dx) - 8px);
    bottom: -8px;
    height: 14px;
    background: radial-gradient(ellipse at center, rgba(16, 11, 50, 0.32), transparent 70%);
    z-index: 0;
    pointer-events: none;
  }
  /* 막대 — 앞면(밝은 광택) + 오른쪽 옆면 + 윗면으로 이루어진 입체 기둥. 옆면·윗면은 앞면 오른쪽 위로 물러나며(깊이 --dx/--dy),
     올리면 앞으로 튀어나오며 깊이가 더 깊어진다 */
  .bar {
    --dx: calc(var(--ox) * 1px * var(--d));
    --dy: calc(var(--oy) * 1px * var(--d));
    position: relative;
    width: 100%;
    z-index: 2;
    --d: 1;
    transform-origin: 50% 100%;
    transition: height 1.1s cubic-bezier(0.22, 1, 0.36, 1), transform 0.32s cubic-bezier(0.34, 1.56, 0.64, 1);
  }
  .face {
    position: absolute;
    inset: 0;
    border-radius: 0; /* 옆면·윗면이 각진 면이라 앞면도 각지게 맞춘다 */
    overflow: hidden;
    background: linear-gradient(180deg, color-mix(in srgb, var(--c) 78%, #ffffff) 0%, var(--c) 38%, color-mix(in srgb, var(--c) 78%, #0a0628) 100%);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.5), calc(var(--dx) + 4px) 8px 12px rgba(16, 11, 50, 0.25);
    z-index: 2;
  }
  /* 입체 광택: 왼쪽은 빛을 받아 밝고 오른쪽은 어둡게 */
  .face::before {
    content: '';
    position: absolute;
    inset: 0;
    background: linear-gradient(90deg, rgba(255, 255, 255, 0.42) 0%, rgba(255, 255, 255, 0.1) 24%, transparent 48%, rgba(10, 6, 40, 0.26) 100%);
    pointer-events: none;
  }
  /* 오른쪽 옆면: 앞면 오른쪽 가장자리에서 오른쪽 위로 비스듬히 */
  .bar::before {
    content: '';
    position: absolute;
    top: 0;
    left: 100%;
    width: var(--dx);
    height: 100%;
    background: linear-gradient(180deg, color-mix(in srgb, var(--c) 58%, #0a0628), color-mix(in srgb, var(--c) 34%, #0a0628));
    transform-origin: left top;
    transform: skewY(calc(-1 * atan2(var(--oy), var(--ox))));
    z-index: 1;
  }
  /* 윗면: 앞면 윗가장자리에서 오른쪽 위로 비스듬히(가장 밝게) */
  .bar::after {
    content: '';
    position: absolute;
    left: 0;
    bottom: 100%;
    width: 100%;
    height: var(--dy);
    background: linear-gradient(90deg, color-mix(in srgb, var(--c) 40%, #ffffff), color-mix(in srgb, var(--c) 62%, #ffffff));
    transform-origin: left bottom;
    transform: skewX(calc(-1 * atan2(var(--ox), var(--oy))));
    z-index: 1;
  }
  /* 훑는 빛 — 앞면 위를 아래에서 위로 지나간다. 이동(transform)만 쓰는 가벼운 모션 */
  .face::after {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 45%;
    background: linear-gradient(0deg, transparent, rgba(255, 255, 255, 0.38), transparent);
    animation: b3d-shine 3.4s ease-in-out infinite;
    animation-delay: calc(var(--i) * 0.5s);
    will-change: transform;
  }

  /* 바닥 그림자·위험 파동 — 원형 그래프와 같은 방식 */
  .floor-zone { position: relative; width: 100%; height: 14px; margin-top: 4px; display: flex; justify-content: center; }
  .floor {
    width: 62%;
    height: 14px;
    border-radius: 50%;
    background: radial-gradient(ellipse at center, rgba(16, 11, 50, 0.22), transparent 70%);
    filter: blur(3px);
    animation: b3d-floor 5s ease-in-out infinite;
  }
  .wave {
    position: absolute;
    top: 0;
    width: 62%;
    height: 14px;
    border-radius: 50%;
    background: radial-gradient(ellipse at center, transparent 52%, rgba(255, 53, 53, 0.6) 62%, transparent 74%);
    pointer-events: none;
    animation: b3d-wave 2.4s ease-out infinite;
    will-change: transform, opacity;
  }
  .wave.w2 { animation-delay: 1.2s; }

  .meta { display: flex; flex-direction: column; align-items: center; margin-top: 18px; }
  .m-label { font: var(--text-pc-body-14); color: var(--cs-text); }
  .m-sub, .m-note { font: var(--text-pc-script-12); color: var(--cs-text-mid); }

  @keyframes b3d-float { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-3px); } }
  @keyframes b3d-floor { 0%, 100% { transform: scaleX(1); opacity: 1; } 50% { transform: scaleX(0.88); opacity: 0.75; } }
  @keyframes b3d-shine { 0% { transform: translateY(120%); } 55%, 100% { transform: translateY(-320%); } }
  @keyframes b3d-glow { 0%, 100% { opacity: 0.2; } 50% { opacity: 1; } }
  @keyframes b3d-wave { 0% { transform: scale(0.6); opacity: 0.9; } 100% { transform: scale(1.9); opacity: 0; } }
  @keyframes b3d-bump { 0% { transform: scale(1); } 35% { transform: scale(1.06); } 100% { transform: scale(1); } }
  @keyframes b3d-rise { from { opacity: 0; transform: translateY(14px) scale(0.96); } to { opacity: 1; transform: none; } }
  /* 화면 밖·가려진 탭에서는 끝없이 도는 모션을 멈춘다 */
  .b3d.idle .panel, .b3d.idle .floor, .b3d.idle .face::after, .b3d.idle .glow, .b3d.idle .wave { animation-play-state: paused; }
  @media (prefers-reduced-motion: reduce) {
    .panel, .floor, .face::after, .glow, .row, .b3d.intro .row { animation: none; }
    .wave { display: none; }
    .stage, .panel, .row, .bar, .b3d { transition: none; }
  }
</style>
