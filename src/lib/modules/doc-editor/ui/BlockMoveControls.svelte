<script lang="ts">
  /**
   * BlockMoveControls.svelte — 사진·표·구분선 오른쪽의 위·아래 이동 버튼 (doc-editor ui, 이식형)
   *
   * 편집 영역(area) 안에 절대 위치로 놓여 문서와 함께 스크롤된다. area 는 position:relative 여야 한다.
   * 상품설명 편집기(RichContentEditor)의 같은 기능과 모양·동작을 맞춘다.
   */
  import { tick, untrack } from 'svelte'
  import type { Editor } from '@tiptap/core'

  import { isMovableBlock, moveBlockTransaction, moveTargetIndex } from '../core/blockMove'
  import { intersectClipBoxes, visibleBandOf, type ClipBox } from '../core/imageTools'
  import Icon from './Icon.svelte'

  interface Props {
    editor: Editor | undefined
    area: HTMLElement | null
    /** 확대/축소 배율(%) — 바뀌면 위치를 다시 잰다 */
    zoomPercent: number
  }
  let { editor, area, zoomPercent }: Props = $props()

  const BTN = 24
  const RAIL_H = BTN * 2 + 2

  let layout = $state(0) // 문서·화면이 바뀔 때마다 증가
  let rails = $state<{ pos: number; top: number; left: number; up: boolean; down: boolean }[]>([])

  // 저장소는 문서가 바뀔 때마다 같은 객체를 다시 알린다 — 객체가 바뀔 때만 구독을 새로 건다
  const instance = $derived(editor)

  $effect(() => {
    const ed = instance
    const host = area
    if (!ed || !host) return
    let raf = 0
    // untrack: 읽고 쓰는 값이 이 effect 의 의존성이 되면 자기 자신을 끝없이 다시 부른다
    const now = () => { layout = untrack(() => layout) + 1 }
    const bump = () => { raf ||= requestAnimationFrame(() => { raf = 0; now() }) }
    ed.on('transaction', now)
    window.addEventListener('scroll', bump, true)
    window.addEventListener('resize', bump)
    // 사진이 늦게 그려지거나 용지 폭이 바뀌는 경우
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(bump)
    observer?.observe(host)
    observer?.observe(ed.view.dom)
    now()
    return () => {
      ed.off('transaction', now)
      window.removeEventListener('scroll', bump, true)
      window.removeEventListener('resize', bump)
      observer?.disconnect()
      if (raf) cancelAnimationFrame(raf)
    }
  })

  /** 요소에서 실제로 보이는 그림의 상자 — 가운데 정렬 사진은 바깥 상자가 용지 폭 전체라 img 를 잰다 */
  function boxOf(dom: HTMLElement): { top: number; bottom: number; right: number } {
    const shape = dom.tagName === 'IMG' || dom.tagName === 'HR' ? dom : (dom.querySelector<HTMLElement>('img, table') ?? dom)
    const r = shape.getBoundingClientRect()
    // 용지보다 넓은 표는 표 감싸개에서 잘려 보인다
    const right = shape.tagName === 'TABLE' && shape !== dom ? Math.min(r.right, dom.getBoundingClientRect().right || r.right) : r.right
    return { top: r.top, bottom: r.bottom, right }
  }

  /** 편집 영역을 잘라 보이게 하는 스크롤 상자들 안에서 실제로 보이는 세로 범위 */
  function visibleBand(host: HTMLElement) {
    const boxes: ClipBox[] = []
    for (let el: HTMLElement | null = host; el && el !== document.body; el = el.parentElement) {
      if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(el).overflowY)) boxes.push(el.getBoundingClientRect())
    }
    return visibleBandOf(0, window.innerHeight, intersectClipBoxes(boxes))
  }

  $effect(() => {
    void layout
    void zoomPercent
    const ed = instance
    const host = area
    if (!ed || !host || ed.isDestroyed) {
      rails = []
      return
    }
    const base = host.getBoundingClientRect()
    const { visTop, visBottom } = visibleBand(host)
    const doc = ed.state.doc
    const next: typeof rails = []
    let floor = 0
    doc.forEach((node, pos, index) => {
      if (!isMovableBlock(node)) return
      const dom = ed.view.nodeDOM(pos)
      if (!(dom instanceof HTMLElement)) return
      const r = boxOf(dom)
      // 긴 요소는 화면에 보이는 부분의 가운데에 둔다
      const vt = Math.max(r.top, visTop)
      const vb = Math.min(r.bottom, visBottom)
      const mid = vt < vb ? (vt + vb) / 2 : (r.top + r.bottom) / 2
      const top = Math.max(mid - RAIL_H / 2 - base.top + host.scrollTop, floor)
      floor = top + RAIL_H + 2
      const left = Math.max(0, Math.min(r.right - base.left + host.scrollLeft + 8, host.clientWidth ? host.clientWidth - BTN - 4 : Infinity))
      next.push({ pos, top: Math.round(top), left: Math.round(left), up: moveTargetIndex(doc, index, -1) >= 0, down: moveTargetIndex(doc, index, 1) >= 0 })
    })
    rails = next
  })

  function move(pos: number, dir: -1 | 1): void {
    const ed = instance
    if (!ed || !ed.isEditable) return
    const result = moveBlockTransaction(ed.state, pos, dir)
    if (!result) return
    const before = topOf(pos)
    ed.view.dispatch(result.tr)
    if (before !== null) follow(result.at, before)
  }

  function topOf(pos: number): number | null {
    const dom = instance?.view.nodeDOM(pos)
    return dom instanceof HTMLElement ? boxOf(dom).top : null
  }

  /** 옮긴 요소가 화면의 같은 자리에 남도록 스크롤을 따라 움직인다 — 버튼이 마우스 밑에 남아 이어서 누를 수 있다 */
  function follow(pos: number, top: number): void {
    const dom = instance?.view.nodeDOM(pos)
    if (!(dom instanceof HTMLElement)) return
    const run = () => {
      if (!dom.isConnected) return
      let delta = boxOf(dom).top - top
      // 안쪽 스크롤 상자부터 움직이고, 모자라면 창을 움직인다
      for (let box = dom.parentElement; box && box !== document.body && Math.abs(delta) >= 1; box = box.parentElement) {
        if (box.scrollHeight <= box.clientHeight || !/(auto|scroll)/.test(getComputedStyle(box).overflowY)) continue
        const from = box.scrollTop
        box.scrollTop = from + delta
        delta -= box.scrollTop - from
      }
      if (Math.abs(delta) >= 1) window.scrollBy(0, delta)
    }
    run()
    // 표 도구줄이 나타나거나 옮긴 사진의 높이가 잡히면서 밀리는 만큼 한 번 더 맞춘다
    void tick().then(run)
    for (const img of dom.querySelectorAll('img')) if (!img.complete) img.addEventListener('load', run, { once: true })
  }
</script>

{#each rails as rail (rail.pos)}
  <div class="de-move" role="group" aria-label="요소 위치 이동" style="left:{rail.left}px;top:{rail.top}px">
    <button type="button" class="de-move-btn" aria-label="위로 이동" title="위로 이동" disabled={!rail.up} onmousedown={(e) => e.preventDefault()} onclick={() => move(rail.pos, -1)}><Icon name="moveUp" /></button>
    <button type="button" class="de-move-btn" aria-label="아래로 이동" title="아래로 이동" disabled={!rail.down} onmousedown={(e) => e.preventDefault()} onclick={() => move(rail.pos, 1)}><Icon name="moveDown" /></button>
  </div>
{/each}

<style>
  /* 겹치기 사진(z 10)보다 위, 사진 선택 도구줄(z 100)·크기 조절 점(z 101)보다 아래 */
  .de-move { position: absolute; z-index: 11; display: flex; flex-direction: column; gap: 2px; }
  .de-move-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    min-width: 24px;
    min-height: 24px;
    padding: 0;
    border: none;
    border-radius: var(--de-radius-xs, 8px);
    background: var(--de-lilac, #ECEBF4);
    color: var(--de-purple, #3B2F8A);
    cursor: pointer;
  }
  .de-move-btn:hover:not(:disabled) { background: var(--de-purple, #3B2F8A); color: var(--de-white, #FFFFFF); }
  .de-move-btn:disabled { opacity: 0.35; cursor: default; }

  /* 터치 화면: 보이는 크기는 그대로, 누르는 영역만 넓힌다 */
  @media (pointer: coarse) {
    .de-move-btn { position: relative; }
    .de-move-btn::after { content: ''; position: absolute; inset: 0 -8px; }
    .de-move-btn:first-child::after { top: -10px; }
    .de-move-btn:last-child::after { bottom: -10px; }
  }

  @media print {
    .de-move { display: none; }
  }
</style>
