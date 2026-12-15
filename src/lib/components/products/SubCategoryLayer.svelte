<script lang="ts">
  // 하위 분류 레이어(Figma Crazyshot.kr-UI 3616:7544 의 패널): 상위 분류 아이콘은 감싸지 않고 이름 아래에 패널만 띄운다.
  // 위치 기준은 부모(.cat-section, position:relative)이며 아래 내용을 밀지 않고 그 위에 겹친다.
  // 목록은 개수와 상관없이 휠처럼 끝없이 돌린다(관성·자석 맞춤). 가운데 줄이 가장 크고 또렷하며 위아래로 멀수록 작고 옅어진다.
  // 글자를 누르면 선택. 마우스 휠·방향키도 지원. 바깥을 누르면 닫힌다(+page.svelte).
  // 움직임: 눌린 아이콘 아래의 작은 알약에서 패널로 번지듯 펼쳐지고(닫힐 때 역순), 줄이 차례로 떨어지며, 선택 표시가 미끄러진다.
  import type { TransitionConfig } from 'svelte/transition'
  import { untrack } from 'svelte'
  import type { SubCategory, SubLayerAnchor } from '$lib/utils/subCategories'

  interface Props {
    items: SubCategory[]
    /** 선택된 하위 분류 코드 — null 은 '전체' */
    selected: string | null
    anchor: SubLayerAnchor
    label: string
    onselect: (code: string | null) => void
  }

  let { items, selected, anchor, label, onselect }: Props = $props()

  // 시안 치수
  const PANEL_WIDTH = 352
  const RADIUS = 20
  const BLUR = 3.5
  const SEED_WIDTH = 72 // 펼치기 시작하는 알약 크기
  const SEED_HEIGHT = 24
  const ROW = 38 // 줄 높이 28 + 틈 10
  const ROW_HEIGHT = 28
  const PAD_TOP = 15
  const PAD_BOTTOM = 15 // 위 여백과 같게 — 면 높이는 하위 분류 개수만큼만
  const DRAG_PX = 36 // 손가락 이동 → 한 칸
  const TAP_SLOP = 6

  let options = $derived([{ code: null as string | null, name: '전체' }, ...items])

  // ── 면 모양 ─────────────────────────────────────────
  let width = $derived(Math.min(PANEL_WIDTH, anchor.maxX - anchor.minX))
  // 눌린 아이콘 가운데에 맞추되 화면 여백 안에서
  let left = $derived(Math.max(anchor.minX, Math.min(anchor.maxX - width, anchor.originX - width / 2)))
  let listHeight = $derived(PAD_TOP + options.length * ROW - (ROW - ROW_HEIGHT) + PAD_BOTTOM)
  let bodyHeight = $derived(Math.min(listHeight, anchor.height))

  function reducedMotion(): boolean {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  }
  const clamp01 = (v: number): number => Math.max(0, Math.min(1, v))
  const lerp = (a: number, b: number, t: number): number => a + (b - a) * t
  /** 끝에서 살짝 넘쳤다 돌아오는 곡선 */
  const spring = (x: number): number => 1 + 2.3 * Math.pow(x - 1, 3) + 1.3 * Math.pow(x - 1, 2)

  // 패널 외곽선(p: 0=눌린 아이콘 아래의 작은 알약, 1=다 펼친 모양). 좌우가 먼저 번지고 아래로 뒤따라 내려온다.
  function outline(p: number): string {
    const spread = spring(clamp01(p / 0.8))
    const drop = spring(clamp01((p - 0.15) / 0.85))
    const cx = anchor.originX - left
    const x0 = lerp(cx - SEED_WIDTH / 2, 0, spread)
    const x1 = lerp(cx + SEED_WIDTH / 2, width, spread)
    const h = Math.max(SEED_HEIGHT, lerp(SEED_HEIGHT, bodyHeight, drop))
    const r = Math.min(RADIUS, h / 2, (x1 - x0) / 2)
    return `M ${x0 + r} 0 H ${x1 - r} A ${r} ${r} 0 0 1 ${x1} ${r} V ${h - r} A ${r} ${r} 0 0 1 ${x1 - r} ${h} H ${x0 + r} A ${r} ${r} 0 0 1 ${x0} ${h - r} V ${r} A ${r} ${r} 0 0 1 ${x0 + r} 0 Z`
  }

  // 닫히는 동안에는 반응성 갱신이 멈추므로 DOM 에 직접 그린다.
  function draw(node: Element, p: number): void {
    const glass = node.querySelector<HTMLElement>('.sub-glass')
    if (!glass) return
    const d = outline(p)
    glass.style.clipPath = `path('${d}')`
    node.querySelector('.sub-shadow-shape')?.setAttribute('d', d)
    // 블러 모션: 번진 상태에서 또렷해지고 뒤 배경 흐림은 0 에서 차오른다
    glass.style.filter = p >= 1 ? '' : `blur(${((1 - p) * 8).toFixed(1)}px)`
    glass.style.setProperty('--sub-blur', `${(p * BLUR).toFixed(1)}px`)
  }
  /** 버블: 작게 시작 → 살짝 커졌다(1.04) → 살짝 작아졌다(0.99) → 1. 면 전체(그림자 포함)가 눌린 아이콘 쪽에서 부푼다 */
  function bubble(t: number): number {
    const k: [number, number][] = [[0, 0.88], [0.55, 1.04], [0.8, 0.99], [1, 1]]
    for (let i = 1; i < k.length; i++) {
      if (t <= k[i][0]) return lerp(k[i - 1][1], k[i][1], (t - k[i - 1][0]) / (k[i][0] - k[i - 1][0]))
    }
    return 1
  }
  function unfold(node: Element): TransitionConfig {
    return {
      duration: reducedMotion() ? 0 : 640,
      css: (t) => `opacity:${Math.min(1, t * 4)}; scale:${bubble(t).toFixed(4)};`,
      tick: (t) => draw(node, t),
    }
  }
  function fold(node: Element): TransitionConfig {
    return {
      duration: reducedMotion() ? 0 : 300,
      css: (t) => `opacity:${Math.min(1, t * 2)};`,
      tick: (t) => draw(node, t),
    }
  }

  let rootEl = $state<HTMLDivElement | null>(null)
  $effect(() => {
    if (rootEl) draw(rootEl, 1)
  })
  // 선택 표시가 따라갈 줄(마우스를 올리거나 누른 줄). 없으면 현재 줄.
  let pointed = $state<number | null>(null)
  // 손가락·마우스가 눌린 줄 — 누르는 동안 부드럽게 확대(튀지 않음), 떼면 원래 크기
  let pressed = $state<number | null>(null)

  // ── 휠 ─────────────────────────────────────────────
  // pos: 휠 가운데에 온 항목 위치(소수). 열릴 때 선택 항목이 가운데.
  let pos = $state(untrack(() => Math.max(0, options.findIndex((o) => o.code === selected))))
  let current = $derived(settle(Math.round(pos)))
  let frame = 0
  let velocity = 0
  let startY: number | null = null
  let lastY = 0
  let dragged = false
  let wheelTimer: ReturnType<typeof setTimeout> | undefined
  let pickTimer: ReturnType<typeof setTimeout> | undefined

  function settle(i: number): number {
    const n = options.length
    return ((i % n) + n) % n
  }
  /** 휠 가운데 줄에서 몇 칸 떨어졌는지(위는 음수) — 순환하며 가까운 쪽으로 */
  function offsetOf(index: number): number {
    const n = options.length
    const d = (((index - pos) % n) + n) % n
    return d > n / 2 ? d - n : d
  }
  // 휠 모양: 가운데 줄이 가장 크고 또렷하고, 위아래로 멀수록 작고 옅어진다
  let centerY = $derived((bodyHeight - ROW_HEIGHT) / 2)
  function stop(): void {
    cancelAnimationFrame(frame)
  }
  function glide(to: number): void {
    stop()
    if (reducedMotion()) { pos = to; return }
    const tick = () => {
      pos += (to - pos) * 0.18
      if (Math.abs(to - pos) < 0.005) { pos = to; return }
      frame = requestAnimationFrame(tick)
    }
    tick()
  }
  function fling(): void {
    stop()
    const tick = () => {
      pos += velocity
      velocity *= 0.93
      if (Math.abs(velocity) < 0.03) { glide(Math.round(pos)); return }
      frame = requestAnimationFrame(tick)
    }
    tick()
  }

  function onpointerdown(e: PointerEvent): void {
    stop()
    pointed = null
    startY = lastY = e.clientY
    velocity = 0
    dragged = false
  }
  function onpointermove(e: PointerEvent): void {
    if (startY === null) return
    // 조금 움직인 뒤에야 포인터를 붙잡는다 — 그 전에는 글자의 click 이 그대로 살아 있다
    if (!dragged && Math.abs(e.clientY - startY) > TAP_SLOP) {
      dragged = true
      ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    }
    if (!dragged) return
    const delta = (lastY - e.clientY) / DRAG_PX
    lastY = e.clientY
    pos += delta
    velocity = delta
  }
  function onpointerup(): void {
    if (startY === null) return
    startY = null
    if (dragged) fling()
  }

  function pick(index: number): void {
    if (dragged) { dragged = false; return }
    pointed = index
    glide(pos + offsetOf(index))
    clearTimeout(pickTimer)
    pickTimer = setTimeout(() => onselect(options[index].code), reducedMotion() ? 0 : 220)
  }

  function onkeydown(e: KeyboardEvent): void {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
    e.preventDefault()
    const next = settle(current + (e.key === 'ArrowDown' ? 1 : -1))
    glide(pos + offsetOf(next))
    drumEl?.querySelectorAll<HTMLButtonElement>('.sub-item')[next]?.focus({ preventScroll: true })
  }

  let drumEl = $state<HTMLDivElement | null>(null)

  $effect(() => {
    const el = drumEl
    if (!el) return
    // 페이지가 함께 스크롤되지 않게 passive:false 로 직접 연결
    const onwheel = (e: WheelEvent) => {
      e.preventDefault()
      stop()
      pos += e.deltaY / 60
      clearTimeout(wheelTimer)
      wheelTimer = setTimeout(() => glide(Math.round(pos)), 140)
    }
    el.addEventListener('wheel', onwheel, { passive: false })
    return () => el.removeEventListener('wheel', onwheel)
  })

  // 열리면 키보드로 바로 돌릴 수 있게 가운데 줄로 포커스를 옮긴다(한 번만)
  let focused = false
  $effect(() => {
    if (!drumEl || focused) return
    focused = true
    drumEl.querySelectorAll<HTMLButtonElement>('.sub-item')[current]?.focus({ preventScroll: true })
  })

  $effect(() => () => {
    stop()
    clearTimeout(wheelTimer)
    clearTimeout(pickTimer)
  })

  let highlightStyle = $derived.by(() => {
    const d = pointed === null ? 0 : offsetOf(pointed)
    const y = centerY + d * ROW
    const shown = y >= 0 && y + ROW_HEIGHT <= bodyHeight
    return `transform: translateY(${y}px); opacity:${shown ? 1 : 0};`
  })

  function itemStyle(index: number): string {
    const offset = offsetOf(index)
    const dist = Math.abs(offset)
    const y = centerY + offset * ROW
    if (y < 2 || y + ROW_HEIGHT > bodyHeight - 2) return 'visibility:hidden;'
    const scale = Math.max(0.55, 1 - dist * 0.13)
    const opacity = Math.max(0, 1 - dist * 0.26)
    const order = Math.min(Math.round(dist), 8)
    return `transform: translateY(${y}px) scale(${scale.toFixed(3)}); opacity:${opacity.toFixed(3)}; --delay:${0.2 + order * 0.055}s;`
  }
</script>

<div
  bind:this={rootEl}
  class="sub-layer"
  role="group"
  aria-label="{label} 하위 분류"
  style="top:{anchor.top}px; left:{left}px; width:{width}px; height:{bodyHeight}px; transform-origin:{anchor.originX - left}px 0;"
  in:unfold|global
  out:fold|global
>
  <!-- 그림자: 면 바깥에만 그려 유리 뒤가 탁해지지 않게 한다(clip-path 는 box-shadow 를 잘라내므로 SVG) -->
  <svg class="sub-shadow" {width} height={bodyHeight} aria-hidden="true">
    <filter id="sub-shadow-filter" x="-30%" y="-30%" width="160%" height="170%">
      <feGaussianBlur in="SourceAlpha" stdDeviation="14" result="blur" />
      <feOffset in="blur" dy="10" result="offset" />
      <feFlood flood-color="#100B32" flood-opacity="0.1" />
      <feComposite in2="offset" operator="in" result="shade" />
      <feComposite in="shade" in2="SourceAlpha" operator="out" />
    </filter>
    <path class="sub-shadow-shape" fill="#fff" filter="url(#sub-shadow-filter)" />
  </svg>
  <div class="sub-glass">
  <div
    bind:this={drumEl}
    class="sub-drum"
    role="presentation"
    {onpointerdown}
    {onpointermove}
    onpointerup={() => { onpointerup(); pressed = null }}
    onpointercancel={() => { onpointerup(); pressed = null }}
    onpointerleave={() => { pointed = null; pressed = null }}
    {onkeydown}
  >
    {#each options as option, i (option.code)}
      <button
        type="button"
        class="sub-item"
        class:center={current === i}
        class:pressed={pressed === i}
        aria-pressed={selected === option.code}
        tabindex={current === i ? 0 : -1}
        title={option.name}
        style={itemStyle(i)}
        onpointerenter={(e) => { if (e.pointerType === 'mouse') pointed = i }}
        onpointerdown={() => { pointed = i; pressed = i }}
        onclick={() => pick(i)}
      >{option.name}</button>
    {/each}
    <span class="sub-highlight" class:pressed={pressed !== null && pressed === (pointed ?? current)} style={highlightStyle} aria-hidden="true"></span>
  </div>
  </div>
</div>

<style>
  .sub-layer {
    position: absolute;
    z-index: 45; /* 슬라이드·목록(1~40) 위, GNB·하단 탭바(50) 아래 */
    pointer-events: none; /* 누를 수 있는 곳은 잘라낸 면(.sub-glass)뿐 */
  }
  .sub-shadow {
    position: absolute;
    inset: 0;
    overflow: visible;
  }
  .sub-glass {
    position: absolute;
    inset: 0;
    pointer-events: auto;
    background: color-mix(in srgb, var(--cs-white) 60%, transparent);
    -webkit-backdrop-filter: blur(var(--sub-blur, 3.5px));
    backdrop-filter: blur(var(--sub-blur, 3.5px));
  }
  .sub-drum {
    position: absolute;
    inset: 0;
    overflow: hidden;
    user-select: none;
    touch-action: none; /* 세로 밀기는 휠 회전 — 페이지 스크롤에 넘기지 않는다 */
    cursor: grab;
  }
  .sub-item {
    position: absolute;
    left: 16px;
    right: 16px;
    top: 0;
    height: 28px;
    padding: 0 10px;
    border: none;
    border-radius: 10px;
    background: transparent; /* 줄마다 카드 면을 두지 않는다 — 면은 가운데 선택 표시 바 하나뿐 */
    transform-origin: left center; /* 작아져도 글자 왼쪽 선이 흐트러지지 않게 */
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-align: left;
    color: var(--cs-purple);
    font: var(--text-m-script-14B);
    letter-spacing: -0.5px;
    cursor: pointer;
    transition: scale 0.18s ease-out;
    -webkit-tap-highlight-color: transparent;
  }
  /* 선택 표시 한 장이 줄 사이를 튀지 않고 미끄러진다 */
  .sub-highlight {
    position: absolute;
    left: 16px;
    right: 16px;
    top: 0;
    height: 28px;
    border-radius: 10px;
    background: color-mix(in srgb, var(--cs-purple) 12%, transparent);
    pointer-events: none;
    transition: transform 0.25s ease-out, opacity 0.15s, scale 0.18s ease-out;
  }
  .sub-item {
    animation: row-in 0.48s ease-out var(--delay, 0s) backwards; /* 버블: 1 → 1.12 → 0.96 → 1 (FloatingBar fab-expand-bubble 값) */
  }
  .sub-item.pressed,
  .sub-highlight.pressed { scale: 1.05; }
  @keyframes row-in {
    0% { opacity: 0; translate: 0 -10px; scale: 0.6; }
    55% { opacity: 1; scale: 1.12; }
    78% { scale: 0.96; }
    100% { scale: 1; }
  }
  @media (prefers-reduced-motion: reduce) {
    .sub-item { animation: none; }
    .sub-highlight { transition: none; }
  }
</style>
