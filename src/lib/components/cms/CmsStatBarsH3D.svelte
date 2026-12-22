<script lang="ts">
  // 입체 가로 막대 그래프 — 기존 CmsStatBars(왼쪽→오른쪽으로 채워지는 가로 막대)의 방향·props 를 그대로 두고,
  // CmsStatBars3D 의 입체 스타일(앞면·옆면·윗면, 광택, 순차 솟아오름, 출렁임, 호버 시 앞으로 튀어나옴)을 입힌 변형. 정본 지침: .claude/rules-ref/cms-3d-charts.md
  // 순수 HTML·CSS(차트 라이브러리 없음). 배경 막대 없음.
  import { onMount, untrack } from 'svelte'

  interface BarItem {
    label: string
    value: number
    tone?: 'primary' | 'info' | 'neutral' | 'warn' | 'danger'
    /** 값 뒤에 작게 붙는 보조 표기(선택) — 예: '3곳' */
    note?: string
  }

  interface Props {
    items: BarItem[]
    unit?: string
    formatValue?: (n: number) => string
  }

  let { items, unit = '', formatValue }: Props = $props()

  const COLORS: Record<NonNullable<BarItem['tone']>, string> = {
    primary: 'var(--cs-purple)',
    info: 'var(--cs-info)',
    neutral: 'var(--cs-purple-dark)',
    warn: 'var(--cs-warning)',
    danger: 'var(--cs-red-badge)',
  }

  const max = $derived(Math.max(1, ...items.map((i) => i.value)))
  const fmt = (n: number): string => (formatValue ? formatValue(n) : n.toLocaleString('ko-KR'))
  const pct = (v: number): number => (v > 0 ? Math.max(2, (v / max) * 100) : 0)

  let ready = $state(false)
  let reduce = $state(false)
  let intro = $state(true)
  let idle = $state(false)
  let hot = $state<number | null>(null)
  let wrap = $state<HTMLElement | null>(null)
  let bump = $state<Record<number, boolean>>({})
  let prevVals: number[] = []
  const bumpTimers = new Map<number, ReturnType<typeof setTimeout>>()
  const setBump = (i: number, on: boolean): void => {
    bump = { ...untrack(() => bump), [i]: on }
  }

  // 값이 바뀐 막대만 한 번 출렁인다
  $effect(() => {
    const vals = items.map((s) => s.value)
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
    const el = wrap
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

    // 어느 막대 줄인지는 '움직이지 않는 줄(row)'의 위치로만 판정한다 — 튀어나오는 막대를 맞히면 막대가 움직일 때마다 판정이 흔들려 떨린다
    let pending: PointerEvent | null = null
    let frame = 0
    const apply = (): void => {
      frame = 0
      const e = pending
      pending = null
      if (!e) return
      let next: number | null = null
      el.querySelectorAll<HTMLElement>('[data-bar]').forEach((row) => {
        const r = row.getBoundingClientRect()
        if (e.clientY >= r.top - 4 && e.clientY <= r.bottom + 4 && e.clientX >= r.left && e.clientX <= r.right) next = Number(row.getAttribute('data-bar'))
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

<div class="h3d" class:idle class:intro bind:this={wrap}>
  {#each items as item, i (i)}
    <div class="row" class:dim={hot !== null && hot !== i} class:lift={hot === i} class:bump={bump[i]} class:zero={item.value <= 0} style:--i={i} style:--c={COLORS[item.tone ?? 'primary']} data-bar={i} title="{item.label}: {fmt(item.value)}{unit}{item.note ? ` · ${item.note}` : ''}">
      <span class="label">{item.label}</span>
      <div class="track">
        <div class="bar" style:width="{ready ? pct(item.value) : 0}%">
          <div class="face"></div>
        </div>
      </div>
      <span class="value">{fmt(item.value)}{unit}{#if item.note}<small class="note"> · {item.note}</small>{/if}</span>
    </div>
  {/each}
</div>

<style>
  .h3d {
    --ox: 8; /* 막대 깊이(오른쪽, px) */
    --oy: 6; /* 막대 깊이(위쪽, px) */
    display: flex;
    flex-direction: column;
    gap: 6px;
    perspective: 800px;
  }
  .row {
    display: grid;
    grid-template-columns: 96px 1fr 88px;
    align-items: center;
    gap: 12px;
    padding: 10px 6px 4px;
    transform-style: preserve-3d;
    transition: opacity 0.2s;
    cursor: default;
  }
  .row.dim { opacity: 0.4; }
  /* 값이 0이면 막대(앞면·옆면·윗면)를 그리지 않는다 — 폭 0에서도 옆면 깊이만 남아 얇은 조각으로 보이는 것을 막는다 */
  .row.zero .bar { visibility: hidden; }
  .row.lift { z-index: 3; }
  .row.lift .value { color: var(--c); }
  /* 마우스 판정은 줄 단위 좌표로만 한다 — 안쪽 막대는 움직이므로 판정 대상에서 뺀다 */
  .row, .row * { pointer-events: none; }
  .row.bump { animation: h3d-bump 0.7s cubic-bezier(0.34, 1.56, 0.64, 1); }
  /* 처음 열릴 때: 막대가 위에서부터 차례로(번호 × 140ms) 솟아오르며 왼쪽에서 오른쪽으로 채워진다 */
  .h3d.intro .row { animation: h3d-rise 0.7s cubic-bezier(0.22, 1, 0.36, 1) backwards; animation-delay: calc(var(--i) * 140ms); }
  .h3d.intro .bar { transition-delay: calc(var(--i) * 140ms); }

  .label {
    font: var(--text-pc-script-12);
    color: var(--cs-text-mid);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .note { font: var(--text-pc-script-12); color: var(--cs-text-mid); }
  .value {
    font-family: var(--font-en-d-din); /* 숫자 전용 폰트 토큰 */
    font-weight: 700;
    font-size: 16px;
    color: var(--cs-text);
    text-align: right;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
    transition: color 0.15s;
  }

  /* 트랙 — 막대를 담는 칸. 막대 오른쪽 옆면이 칸 밖으로 잘리지 않게 깊이만큼 오른쪽을 비운다 */
  .track {
    height: 16px;
    padding-right: calc(var(--ox) * 2px);
    position: relative;
    transform-style: preserve-3d;
  }
  /* 막대 — 앞면(밝은 광택) + 오른쪽 옆면 + 윗면. 깊이는 앞면 오른쪽 위로 물러난다. 올리면 앞으로 튀어나오며 깊이가 깊어진다 */
  .bar {
    --d: 1;
    --dx: calc(var(--ox) * 1px * var(--d));
    --dy: calc(var(--oy) * 1px * var(--d));
    position: relative;
    height: 100%;
    transform-origin: 0% 50%;
    transition: width 1.1s cubic-bezier(0.22, 1, 0.36, 1), transform 0.32s cubic-bezier(0.34, 1.56, 0.64, 1);
  }
  .row.lift .bar { --d: 2; transform: translateZ(50px) scale(1.03, 1.18); }
  .face {
    position: absolute;
    inset: 0;
    overflow: hidden;
    background: linear-gradient(180deg, color-mix(in srgb, var(--c) 78%, #ffffff) 0%, var(--c) 38%, color-mix(in srgb, var(--c) 78%, #0a0628) 100%);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.5), calc(var(--dx) + 2px) 7px 9px rgba(16, 11, 50, 0.25);
    z-index: 2;
  }
  /* 입체 광택: 위는 빛을 받아 밝고 아래는 어둡게(가로 막대라 위아래 방향) */
  .face::before {
    content: '';
    position: absolute;
    inset: 0;
    background: linear-gradient(180deg, rgba(255, 255, 255, 0.38) 0%, rgba(255, 255, 255, 0.08) 40%, transparent 55%, rgba(10, 6, 40, 0.22) 100%);
    pointer-events: none;
  }
  /* 오른쪽 옆면 */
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
  /* 윗면(가장 밝게) */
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
  /* 훑는 빛 — 앞면 위를 왼쪽에서 오른쪽으로 지나간다. 이동(transform)만 쓰는 가벼운 모션 */
  .face::after {
    content: '';
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    width: 40%;
    background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.38), transparent);
    animation: h3d-shine 3.4s ease-in-out infinite;
    animation-delay: calc(var(--i) * 0.5s);
    will-change: transform;
  }

  @keyframes h3d-shine { 0% { transform: translateX(-120%); } 55%, 100% { transform: translateX(320%); } }
  @keyframes h3d-bump { 0% { transform: scale(1); } 35% { transform: scale(1.03); } 100% { transform: scale(1); } }
  @keyframes h3d-rise { from { opacity: 0; transform: translateY(-12px) scale(0.98); } to { opacity: 1; transform: none; } }
  /* 화면 밖·가려진 탭에서는 끝없이 도는 모션을 멈춘다 */
  .h3d.idle .face::after { animation-play-state: paused; }
  @media (prefers-reduced-motion: reduce) {
    .face::after, .row, .h3d.intro .row { animation: none; }
    .row, .bar { transition: none; }
  }
</style>
