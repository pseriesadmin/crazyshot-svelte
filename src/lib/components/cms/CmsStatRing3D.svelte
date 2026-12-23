<script lang="ts" module>
  export interface StatRingSegment {
    label: string
    value: number
    /** CSS 색 값 — 예: 'var(--cs-purple)' */
    color: string
  }
</script>

<script lang="ts">
  // 입체 원형 그래프 — 순수 SVG·CSS(차트 라이브러리 없음). 기존 CmsStatRing 은 그대로 두고, 필요한 화면에서만 쓰는 별도 변형이다.
  // 구간 여러 개(도넛) 또는 구간 1개(비율 게이지). 구간에 마우스를 올리면 가운데에 그 구간 값이 보인다.
  import { onMount, untrack } from 'svelte'

  interface Props {
    segments: StatRingSegment[]
    /** 전체 기준값 — 없거나 0이면 구간 합계. 합계보다 크면 남는 만큼은 빈 홈으로 보인다 */
    max?: number
    /** 가운데 큰 숫자(카운트업) */
    centerValue: number
    unit?: string
    /** 구간 수량의 단위 — 가운데 숫자와 단위가 다를 때만 준다(없으면 unit) */
    segmentUnit?: string
    label: string
    sub?: string
    note?: string
    /** true 면 링이 붉게 맥박친다(위험 신호) */
    alert?: boolean
    size?: number
  }

  let { segments, max = 0, centerValue, unit = '', segmentUnit, label, sub = '', note = '', alert = false, size = 236 }: Props = $props()
  const segUnit = $derived(segmentUnit ?? unit)
  const uid = $props.id()

  // 기준 크기(236px)에서 줄이거나 키워도 같은 모양이 되도록 링 굵기·숫자·튀어나오는 거리를 크기 비율(k)로 맞춘다 — 236px 에서는 k=1 이라 기존과 완전히 같다
  const k = $derived(size / 236)
  const thickness = $derived(36 * k)
  const radius = $derived((size - thickness) / 2 - 8)
  const circ = $derived(2 * Math.PI * radius)
  const mid = $derived(size / 2)
  // 회전하는 훑기 빛이 링 띠 안에만 보이도록 자르는 반지름(%)
  const bandIn = $derived(((radius - thickness / 2) / (size / 2)) * 100)
  const bandOut = $derived(((radius + thickness / 2) / (size / 2)) * 100)

  let ready = $state(false)
  let reduce = $state(false)
  let hot = $state<number | null>(null)
  /** 포인터가 그래프(원) 안에 있음 — 입체로 떠오르며 확대되고 제목이 뜬다 */
  let over = $state(false)
  let box = $state<HTMLElement | null>(null)
  let displayed = $state(0)
  let rx = $state(0)
  let ry = $state(0)
  let card = $state<HTMLElement | null>(null)
  /** 처음 열릴 때만 true — 조각이 시계 방향으로 차례로 솟아오르게 하는 지연을 건다(이후 갱신에는 지연 없음) */
  let intro = $state(true)
  /** 화면 밖이거나 탭이 가려져 있으면 true — 끝없이 도는 모션을 멈춰 브라우저 부하를 줄인다 */
  let idle = $state(false)
  /** 값이 바뀐 조각 — 잠깐 출렁이게 한다 */
  let bump = $state<Record<number, boolean>>({})
  let prevVals: number[] = []
  const bumpTimers = new Map<number, ReturnType<typeof setTimeout>>()
  const setBump = (i: number, on: boolean): void => {
    bump = { ...untrack(() => bump), [i]: on }
  }

  const positive = $derived(segments.filter((s) => s.value > 0))
  const sum = $derived(positive.reduce((a, s) => a + s.value, 0))
  const total = $derived(max > 0 ? Math.max(max, sum) : sum)
  const gap = $derived(positive.length > 1 ? 3 : 0)
  const arcs = $derived.by(() => {
    let cum = 0
    return positive.map((s, i) => {
      const frac = total > 0 ? s.value / total : 0
      const full = frac * circ
      const start = cum * circ
      cum += frac
      // 처음에는 길이 0 → 마운트 뒤 실제 길이로 바뀌며 CSS 전환이 훑듯이 그려 준다
      // ang: 조각 가운데의 각도(12시 기준, 시계 방향) — 튀어나올 방향
      return { ...s, i, ang: ((start + full / 2) / circ) * Math.PI * 2, len: ready ? Math.max(0, full - gap) : 0, start: start + gap / 2 }
    })
  })
  // 가운데 숫자 크기 — 기본 76px(기존 25px의 3배 이상). 쉼표·단위까지 포함한 글자 폭이 안쪽 흰 원(돔)을 벗어나면 그 폭에 맞춰 줄인다
  // 글자 폭은 숫자 폰트 기준 어림값(숫자 0.56em·쉼표 0.28em, 단위는 12px 글자 + 여백). 세어 올리는 중에는 흔들리지 않게 최종 값 기준으로 계산한다
  const numSize = (n: number): number => {
    const base = 76 * k
    const text = Math.round(n).toLocaleString('ko-KR')
    const em = [...text].reduce((sum, ch) => sum + (ch === ',' ? 0.28 : 0.56), 0)
    const unitW = unit ? (unit.length * 12 + 2) * k : 0
    const avail = 2 * (radius - thickness / 2 - 1) * 0.9 - unitW
    return Math.max(Math.round(18 * k), Math.floor(Math.min(base, avail / em)))
  }
  const hotArc = $derived(hot !== null ? (arcs[hot] ?? null) : null)
  // 옆면(두께)이 비치는 방향 — 마우스 위치를 따라 조금씩 바뀐다(px, 화면 기준)
  const sideX = $derived(-ry * 0.4 * k)
  const sideY = $derived((15 + rx * 0.3) * k)
  const LAYERS = [1, 0.84, 0.68, 0.52, 0.36, 0.2] as const

  // 자동 갱신으로 조각 값이 바뀌면 그 조각만 한 번 출렁인다(첫 표시·값이 같을 때는 없음)
  $effect(() => {
    const vals = positive.map((s) => s.value)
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

  // 가운데 숫자 — 값이 바뀔 때마다 이전 값에서 새 값으로 세어 올린다(자동 갱신 때도 부드럽게)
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
    // 구간은 요소가 아니라 각도로 찾는다 — 얇은 링 위를 정확히 짚지 않아도 그래프 위에 있으면 가장 가까운 구간의 이름이 뜬다
    const pick = (e: PointerEvent): { inside: boolean; seg: number | null } => {
      const b = box?.getBoundingClientRect()
      if (!b || b.width === 0) return { inside: false, seg: null }
      const dx = e.clientX - (b.left + b.width / 2)
      // 기울어 세로가 줄어 보이는 만큼 보정해 원 기준으로 판정한다
      const dy = (e.clientY - (b.top + b.height / 2)) * (b.width / b.height)
      const dist = Math.hypot(dx, dy) / (b.width / size) // 화면 배율과 상관없이 그래프 좌표(px)로
      if (dist > size / 2) return { inside: false, seg: null }
      if (total <= 0 || dist < radius - thickness * 1.2) return { inside: true, seg: null }
      let ang = Math.atan2(dy, dx) + Math.PI / 2 // 12시 방향 기준, 시계 방향
      if (ang < 0) ang += Math.PI * 2
      const frac = ang / (Math.PI * 2)
      let cum = 0
      for (let i = 0; i < positive.length; i++) {
        cum += positive[i].value / total
        if (frac < cum) return { inside: true, seg: i }
      }
      return { inside: true, seg: null }
    }
    // 포인터 이동은 화면 갱신 1번당 1회만 처리한다(초당 수백 번 들어오는 이벤트를 그대로 계산하지 않음)
    let pending: PointerEvent | null = null
    let frame = 0
    const apply = (): void => {
      frame = 0
      const e = pending
      pending = null
      if (!e) return
      const r0 = pick(e)
      over = r0.inside
      hot = r0.seg
      if (reduce || e.pointerType !== 'mouse') return
      const r = el.getBoundingClientRect()
      ry = Math.round(((e.clientX - r.left) / r.width - 0.5) * 44) / 2
      rx = Math.round(-((e.clientY - r.top) / r.height - 0.5) * 44) / 2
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

<div class="s3d" class:raised={over} class:idle class:intro bind:this={card} role="img" aria-label="{label} {centerValue.toLocaleString('ko-KR')}{unit}{sub ? `, ${sub}` : ''}{note ? `, ${note}` : ''}">
  <div class="stage" style:--rx="{rx}deg" style:--ry="{ry}deg">
    <div class="ring-box" bind:this={box} style:width="{size}px" style:height="{size}px">
      <div class="zoomer" class:over>
      {#if alert}<div class="glow" aria-hidden="true"></div>{/if}
      <svg width={size} height={size} viewBox="0 0 {size} {size}" aria-hidden="true">
        <defs>
          <radialGradient id="{uid}-plate" cx="35%" cy="28%" r="85%">
            <stop offset="0" style="stop-color:#ffffff" />
            <stop offset="1" style="stop-color:#e6e4f1" />
          </radialGradient>
          <linearGradient id="{uid}-groove" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" style="stop-color:#cdc9e2" />
            <stop offset="1" style="stop-color:#f6f5fb" />
          </linearGradient>
          <radialGradient id="{uid}-dome" cx="38%" cy="30%" r="80%">
            <stop offset="0" style="stop-color:#ffffff" />
            <stop offset="0.75" style="stop-color:#f2f1f9" />
            <stop offset="1" style="stop-color:#dfdcee" />
          </radialGradient>
          <!-- 구간은 -90° 돌려 그리므로 빛 방향도 가로로 두어야 화면에서 위→아래로 입체가 보인다 -->
          <linearGradient id="{uid}-shine" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stop-color="#000000" stop-opacity="0.3" />
            <stop offset="0.5" stop-color="#ffffff" stop-opacity="0" />
            <stop offset="1" stop-color="#ffffff" stop-opacity="0.55" />
          </linearGradient>
        </defs>

        <circle class="plate" cx={mid} cy={mid} r={radius + thickness / 2 + 6} fill="url(#{uid}-plate)" />
        <circle cx={mid} cy={mid} r={radius} fill="none" stroke="url(#{uid}-groove)" stroke-width={thickness} />
        <circle class="dome" cx={mid} cy={mid} r={radius - thickness / 2 - 1} fill="url(#{uid}-dome)" />

        <g class="arcs" transform="rotate(-90 {mid} {mid})" style:--ox={sideX} style:--oy={sideY}>
          {#each arcs as a (a.i)}
            {@const dash = `${a.len} ${circ}`}
            {@const off = `${-a.start}`}
            <g class="seg" class:dim={hot !== null && hot !== a.i} class:lift={hot === a.i} class:bump={bump[a.i]} style:--i={a.i} style:transform-origin="{mid}px {mid}px" style:--dx="{(Math.cos(a.ang) * 11 * k).toFixed(2)}px" style:--dy="{(Math.sin(a.ang) * 11 * k).toFixed(2)}px" data-seg={a.i}>
              <title>{a.label} {a.value.toLocaleString('ko-KR')}{segUnit}</title>
              <!-- 조각의 두께: 같은 조각을 깊이별로 여러 겹 겹쳐 실제 단면처럼 보이게 한다(방향은 마우스를 따라감, 올리면 두 배 이상 깊어짐) -->
              {#each LAYERS as k (k)}
                <g class="layer" style:--k={k} pointer-events="none">
                  <circle cx={mid} cy={mid} r={radius} fill="none" stroke="color-mix(in srgb, {a.color} {Math.round(48 + k * 12)}%, #0a0628)" stroke-width={thickness} stroke-linecap={gap > 0 ? 'butt' : 'round'} style:stroke-dasharray={dash} style:stroke-dashoffset={off} style:opacity={ready ? 1 : 0} />
                </g>
              {/each}
              <circle cx={mid} cy={mid} r={radius} fill="none" stroke={a.color} stroke-width={thickness} stroke-linecap={gap > 0 ? 'butt' : 'round'} style:stroke-dasharray={dash} style:stroke-dashoffset={off} style:opacity={ready ? 1 : 0} />
              <circle cx={mid} cy={mid} r={radius} fill="none" stroke="url(#{uid}-shine)" stroke-width={thickness} stroke-linecap={gap > 0 ? 'butt' : 'round'} style:stroke-dasharray={dash} style:stroke-dashoffset={off} style:opacity={ready ? 1 : 0} pointer-events="none" />
            </g>
          {/each}
        </g>
      </svg>

      {#if arcs.length > 0}
        <div class="sweep" aria-hidden="true" style:--sweep={segments[0]?.color ?? 'var(--cs-purple-light)'} style:--in="{bandIn}%" style:--out="{bandOut}%"></div>
      {/if}

      <div class="center">
        {#if hotArc}
          <span class="c-label">{hotArc.label}</span>
          <span class="c-num" style:font-size="{numSize(hotArc.value)}px">{hotArc.value.toLocaleString('ko-KR')}<small>{segUnit}</small></span>
        {:else if over}
          <span class="c-label">{label}</span>
          <span class="c-num" style:font-size="{numSize(centerValue)}px">{Math.round(displayed).toLocaleString('ko-KR')}<small>{unit}</small></span>
        {:else}
          <span class="c-num" style:font-size="{numSize(centerValue)}px">{Math.round(displayed).toLocaleString('ko-KR')}<small>{unit}</small></span>
        {/if}
      </div>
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
  .s3d {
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
  /* 확대된 그래프가 옆 카드·아래 글자에 가려지지 않게 맨 앞으로 */
  .s3d.raised { z-index: 5; }
  .stage {
    display: flex;
    flex-direction: column;
    align-items: center;
    /* 기본 자세: 윗면이 살짝 뒤로 눕고 앞면이 위를 향하는 원근감(--tilt). 마우스 기울임은 그 위에 더해진다 */
    --tilt: 24deg;
    transform: rotateX(calc(var(--rx, 0deg) + var(--tilt))) rotateY(var(--ry, 0deg));
    transform-style: preserve-3d;
    transition: transform 0.18s ease-out;
  }
  .ring-box {
    position: relative;
    animation: s3d-float 5s ease-in-out infinite;
  }
  .ring-box svg { display: block; overflow: visible; }
  /* 그래프 위에 올리면 앞으로 떠오르며 확대 — 원근(perspective)은 .s3d, 깊이는 translateZ */
  .zoomer {
    position: relative;
    width: 100%;
    height: 100%;
    transform-style: preserve-3d;
    transition: transform 0.38s cubic-bezier(0.34, 1.56, 0.64, 1), filter 0.3s;
  }
  .zoomer.over {
    transform: translateZ(60px) scale(1.25);
    filter: drop-shadow(0 22px 20px rgba(16, 11, 50, 0.3));
  }
  .plate { filter: drop-shadow(0 6px 10px rgba(16, 11, 50, 0.16)); }
  .dome { stroke: rgba(16, 11, 50, 0.06); stroke-width: 1; }

  .arcs { filter: drop-shadow(0 3px 3px rgba(16, 11, 50, 0.3)); }
  .seg { --d: 1; transition: opacity 0.2s, transform 0.32s cubic-bezier(0.34, 1.56, 0.64, 1), filter 0.25s; }
  .seg.bump { animation: s3d-bump 0.7s cubic-bezier(0.34, 1.56, 0.64, 1); }
  /* 처음 열릴 때: 조각이 시계 방향으로 차례로(조각 번호 × 140ms) 아래에서 솟아오른다 */
  .s3d.intro .seg { animation: s3d-rise 0.7s cubic-bezier(0.22, 1, 0.36, 1) backwards; animation-delay: calc(var(--i) * 140ms); }
  .s3d.intro .seg circle { transition-delay: calc(var(--i) * 140ms); }
  /* 올린 조각: 바깥쪽으로 튀어나오며 커지고, 옆면이 두꺼워지고, 그림자가 깊어진다 */
  .seg.lift {
    transform: translate(var(--dx), var(--dy)) scale(1.12);
    filter: drop-shadow(0 8px 6px rgba(16, 11, 50, 0.45));
  }
  /* 두께 겹: 그룹이 -90° 돌아가 있어 화면 (x, y) 이동은 이 안에서 (-y, x) 이동이다 */
  .seg.lift { --d: 1.8; }
  .layer {
    transform: translate(calc(var(--oy) * var(--k) * var(--d) * -1px), calc(var(--ox) * var(--k) * var(--d) * 1px));
    transition: transform 0.2s ease-out;
  }
  .seg.dim { opacity: 0.4; }
  .seg circle {
    transition:
      stroke-dasharray 1.1s cubic-bezier(0.22, 1, 0.36, 1),
      stroke-dashoffset 1.1s cubic-bezier(0.22, 1, 0.36, 1),
      opacity 0.3s;
  }

  .sweep {
    will-change: transform;
    position: absolute;
    inset: 0;
    border-radius: 50%;
    pointer-events: none;
    background: conic-gradient(from 0deg, transparent 0deg 292deg, color-mix(in srgb, var(--sweep) 38%, transparent) 360deg);
    -webkit-mask: radial-gradient(circle closest-side, transparent var(--in), #000 var(--in), #000 var(--out), transparent var(--out));
    mask: radial-gradient(circle closest-side, transparent var(--in), #000 var(--in), #000 var(--out), transparent var(--out));
    animation: s3d-spin 5s linear infinite;
  }

  .center {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    pointer-events: none;
  }
  .c-num {
    font-family: var(--font-en-d-din); /* 숫자 전용 폰트 토큰 */
    font-weight: 700;
    line-height: 1;
    color: var(--cs-text);
    font-variant-numeric: tabular-nums;
  }
  .c-num small {
    font: var(--text-pc-script-12);
    line-height: 1;
    color: var(--cs-text-mid);
    margin-left: 2px;
  }
  .c-label {
    font: var(--text-pc-script-12);
    line-height: 1.2;
    color: var(--cs-text-mid);
    max-width: 130px;
    text-align: center;
  }

  /* 위험 신호: 그래프 바닥에서 붉은 파동이 번져 나간다 — 크기·투명도만 바뀌는 가벼운 모션 */
  .glow {
    position: absolute;
    inset: 2px;
    border-radius: 50%;
    box-shadow: 0 0 22px 5px rgba(255, 53, 53, 0.55);
    pointer-events: none;
    animation: s3d-glow 2.4s ease-in-out infinite;
    will-change: opacity;
  }
  .floor-zone {
    position: relative;
    width: 100%;
    height: 14px;
    margin-top: -2px;
    display: flex;
    justify-content: center;
  }
  .wave {
    position: absolute;
    top: 0;
    width: 62%;
    height: 14px;
    border-radius: 50%;
    background: radial-gradient(ellipse at center, transparent 52%, rgba(255, 53, 53, 0.6) 62%, transparent 74%);
    pointer-events: none;
    animation: s3d-wave 2.4s ease-out infinite;
    will-change: transform, opacity;
  }
  .wave.w2 { animation-delay: 1.2s; }
  .floor {
    width: 62%;
    height: 14px;
    border-radius: 50%;
    background: radial-gradient(ellipse at center, rgba(16, 11, 50, 0.22), transparent 70%);
    filter: blur(3px);
    animation: s3d-floor 5s ease-in-out infinite;
  }

  .meta {
    display: flex;
    flex-direction: column;
    align-items: center;
    margin-top: 22px; /* 튀어나온 조각·확대된 그래프가 제목을 가리지 않게 여유 */
  }
  .m-label { font: var(--text-pc-body-14); color: var(--cs-text); }
  .m-sub, .m-note { font: var(--text-pc-script-12); color: var(--cs-text-mid); }

  @keyframes s3d-float { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-3px); } }
  @keyframes s3d-floor { 0%, 100% { transform: scaleX(1); opacity: 1; } 50% { transform: scaleX(0.88); opacity: 0.75; } }
  @keyframes s3d-spin { to { transform: rotate(360deg); } }
  @keyframes s3d-glow { 0%, 100% { opacity: 0.2; } 50% { opacity: 1; } }
  @keyframes s3d-wave { 0% { transform: scale(0.6); opacity: 0.9; } 100% { transform: scale(1.9); opacity: 0; } }
  @keyframes s3d-bump { 0% { transform: scale(1); } 35% { transform: scale(1.09); } 100% { transform: scale(1); } }
  @keyframes s3d-rise { from { opacity: 0; transform: translate(-18px, 0) scale(0.94); } to { opacity: 1; transform: none; } }
  /* 화면 밖·가려진 탭에서는 끝없이 도는 모션을 멈춘다 */
  .s3d.idle .ring-box, .s3d.idle .floor, .s3d.idle .sweep, .s3d.idle .glow, .s3d.idle .wave { animation-play-state: paused; }
  @media (prefers-reduced-motion: reduce) {
    .ring-box, .floor, .sweep, .glow, .seg, .s3d.intro .seg { animation: none; }
    .wave { display: none; }
    .stage, .zoomer, .seg, .layer, .s3d { transition: none; }
    .seg circle { transition: none; }
  }
</style>
