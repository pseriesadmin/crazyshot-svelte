<script lang="ts">
  /**
   * PdfViewer.svelte — 자체 PDF 뷰어 (pdf.js 기반, 브라우저 기본 PDF 뷰어와 같은 구조의 도구줄)
   *
   * 왜 직접 만드나: 브라우저 내장 뷰어는 모양·기능이 브라우저마다 달라(특히 모바일은 첫 쪽만 보이거나 아예 안 열림)
   * 일관된 화면을 보장할 수 없고, 앞으로 전자계약 PDF에 "복호화"·"원본 비교" 같은 기능을 붙여야 한다.
   * 이 컴포넌트는 PDF 바이트를 직접 받아(fetch) 가공(prepareBytes) → pdf.js로 그리므로, 그 지점에 기능을 끼워 넣을 수 있다.
   *
   * 구조(브라우저 PDF 뷰어와 동일): [쪽 목록 토글] [파일명] │ [쪽 n / N] │ [− 배율 +] [가로 맞춤] [회전] │ [추가 동작] [내려받기] [인쇄]
   *
   * 확장 지점:
   *   - prepareBytes(bytes): 내려받은 바이트를 화면에 그리기 전에 변환(복호화 등). 실패하면 오류 화면.
   *   - onLoaded({ pageCount, bytes }): 로드 직후 원본 바이트를 받아 해시 계산·원본 비교 등에 사용.
   *   - extraActions 스니펫: 도구줄 오른쪽에 추가 버튼(예: "원본 일치 확인").
   *
   * 주의: 브라우저 전용(pdf.js는 동적 import). 내려받기는 서버 API(attachment)로 연결해 교부 증빙 기록이 남게 한다.
   */
  import { tick, untrack, type Snippet } from 'svelte'
  import { browser } from '$app/environment'
  // pdf.js 워커 — Vite `?url` 임포트(pdfRasterize.ts와 같은 방식). 구형 iOS Safari까지 지원하도록 legacy 빌드를 쓴다.
  import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
  import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
  import {
    clampPage,
    currentPageFromScroll,
    fitWidthZoom,
    isIosDevice,
    normalizeRotation,
    pickLoadErrorMessage,
    pdfScale,
    stepZoom,
    thumbnailScale,
    toDisplayPercent,
    type PageBox,
  } from '$lib/utils/pdfViewerLogic'

  interface Props {
    /** PDF를 가져올 주소(같은 출처 — 로그인 쿠키로 인증) */
    src: string | null
    /** src가 없을 때(아직 PDF가 없는 상태) 빈 캔버스에 보여 줄 안내 — 도구줄은 그대로 보이고 버튼은 비활성 */
    emptyMessage?: string
    /** 도구줄에 표시할 파일 이름 */
    title?: string
    /** 내려받기 주소(서버가 attachment로 내려주는 주소 — 교부 증빙 기록용) */
    downloadUrl?: string
    downloadFilename?: string
    /** 바이트 변환 훅(복호화 등) */
    prepareBytes?: (bytes: Uint8Array) => Promise<Uint8Array>
    onLoaded?: (info: { pageCount: number; bytes: Uint8Array }) => void
    onError?: (message: string) => void
    /** 도구줄 오른쪽 추가 동작 */
    extraActions?: Snippet
    /** 불러오는 중·실패 안내에 쓰는 문서 이름(기본 '계약서' — 계약서 외 PDF(상품설명서 등)는 '문서' 등으로 지정) */
    docLabel?: string
    /** 밝은 톤 — 짙은 남색 대신 옅은 퍼플 배경(상품설명서 모달용). 기본 꺼짐(계약서 뷰어는 기존 어두운 톤 그대로) */
    light?: boolean
    /** 단순 모드 — 도구줄 전체(쪽 목록·쪽 이동·배율·가로 맞춤·회전·내려받기·인쇄)를 숨기고 본문만 보여 준다(고객 화면 상품설명서용, 내려받기는 호출부 머리줄이 맡는다). 기본 꺼짐 */
    simple?: boolean
  }

  let {
    src,
    emptyMessage = 'PDF가 아직 없습니다.',
    title = '전자계약서.pdf',
    downloadUrl,
    downloadFilename,
    prepareBytes,
    onLoaded,
    onError,
    extraActions,
    docLabel = '계약서',
    light = false,
    simple = false,
  }: Props = $props()

  const PAGE_PADDING = 12 // 쪽 좌우 여백(px) — 가로 맞춤 계산에 사용
  const SIMPLE_MIN_FIT_ZOOM = 0.25 // 단순 모드(고객 화면) 가로 맞춤 하한 — 좁은 모바일에서 A4 한 쪽(약 40%)이 폭에 맞도록
  // 쪽 목록(인덱스) 폭 — 끌어서 조절한다. 썸네일 폭은 목록 폭에서 여백(40px)을 뺀 값
  const SIDEBAR_DEFAULT = 152
  const SIDEBAR_MIN = 120
  const SIDEBAR_MAX = 360
  const SIDEBAR_STEP = 16

  /** 고객에게 그대로 보여 줘도 되는 불러오기 실패 안내 */
  class ViewerLoadError extends Error {}

  type Status = 'loading' | 'password' | 'ready' | 'error' | 'empty'
  let status = $state<Status>('loading')
  let errorMessage = $state('')
  // 비밀번호가 걸린 PDF — 입력값은 pdf.js(브라우저 안)에만 넘기며 서버로 보내거나 저장하지 않는다
  let password = $state('')
  let passwordWrong = $state(false)
  let isProtected = $state(false)
  let sendPassword: ((pw: string) => void) | null = null
  let pageCount = $state(0)
  let currentPage = $state(1)
  let pageInput = $state('1')
  let pageInputFocused = $state(false)
  let zoomMode = $state<'fit' | 'custom'>('fit')
  let customZoom = $state(1)
  let rotation = $state(0)
  let sidebarOpen = $state(false)
  let sidebarWidth = $state(SIDEBAR_DEFAULT)
  let resizing = $state(false)
  let resizeStart = { x: 0, width: SIDEBAR_DEFAULT }
  const thumbWidth = $derived(sidebarWidth - 40)

  function setSidebarWidth(next: number): void {
    // 문서 영역이 절반 아래로 줄지 않게 막는다
    const half = (sidebarEl?.parentElement?.clientWidth ?? 0) / 2
    const max = half > SIDEBAR_MIN ? Math.min(SIDEBAR_MAX, half) : SIDEBAR_MAX
    sidebarWidth = Math.round(Math.min(max, Math.max(SIDEBAR_MIN, next)))
  }
  function startResize(e: PointerEvent): void {
    e.preventDefault()
    resizing = true
    resizeStart = { x: e.clientX, width: sidebarWidth }
    ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
  }
  function moveResize(e: PointerEvent): void {
    if (resizing) setSidebarWidth(resizeStart.width + e.clientX - resizeStart.x)
  }
  function onResizeKey(e: KeyboardEvent): void {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    e.stopPropagation() // 뷰어의 좌우 화살표(파일 넘기기)로 번지지 않게
    setSidebarWidth(sidebarWidth + (e.key === 'ArrowRight' ? SIDEBAR_STEP : -SIDEBAR_STEP))
  }
  let containerWidth = $state(0)
  /** 쪽별 기본 크기(pt, 쪽 자체 회전 반영·사용자 회전 미반영) */
  let baseSizes = $state<{ w: number; h: number }[]>([])

  let scrollEl: HTMLDivElement | null = $state(null)
  let pagesEl: HTMLDivElement | null = $state(null)
  let sidebarEl: HTMLDivElement | null = $state(null)

  // pdf.js 객체·바이트는 화면 반응성과 무관한 일반 변수로 둔다
  let doc: PDFDocumentProxy | null = null
  let keptBytes: Uint8Array | null = null
  let pageRotates: number[] = []

  const swapAxes = $derived(rotation % 180 !== 0)
  const firstPageWidthPt = $derived(baseSizes[0] ? (swapAxes ? baseSizes[0].h : baseSizes[0].w) : 0)
  const zoom = $derived(zoomMode === 'fit' ? fitWidthZoom(containerWidth, firstPageWidthPt, PAGE_PADDING, simple ? SIMPLE_MIN_FIT_ZOOM : undefined) : customZoom)
  const zoomPercent = $derived(toDisplayPercent(zoom))
  const scale = $derived(pdfScale(zoom))

  function boxStyle(i: number): string {
    const b = baseSizes[i]
    if (!b) return 'width:0;height:0'
    const w = (swapAxes ? b.h : b.w) * scale
    const h = (swapAxes ? b.w : b.h) * scale
    return `width:${Math.floor(w)}px;height:${Math.floor(h)}px`
  }

  // ───────────────────────── 문서 불러오기 ─────────────────────────
  $effect(() => {
    if (!browser) return
    const url = src
    const controller = new AbortController()
    let cancelled = false

    errorMessage = ''
    password = ''
    passwordWrong = false
    isProtected = false
    sendPassword = null
    pageCount = 0
    baseSizes = []
    if (!url) {
      status = 'empty'
      return
    }
    status = 'loading'

    ;(async () => {
      try {
        const res = await fetch(url, { credentials: 'same-origin', signal: controller.signal })
        if (!res.ok) {
          // 서버가 안내 문구를 준 상태(409·422·429)에서만 그 문구를 쓴다 — 예: "이전 작성 방식이라 미리보기를 만들 수 없어요. '보기' 버튼으로 확인해 주세요."
          let serverError: unknown = null
          try { serverError = ((await res.json()) as { error?: unknown } | null)?.error } catch { serverError = null }
          throw new ViewerLoadError(pickLoadErrorMessage(res.status, serverError))
        }
        let bytes: Uint8Array = new Uint8Array(await res.arrayBuffer())
        if (prepareBytes) bytes = await prepareBytes(bytes)
        if (cancelled) return

        const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
        pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl
        // data는 pdf.js가 워커로 넘기며 비워지므로 복사본을 넘기고 원본 바이트는 인쇄·해시 계산용으로 보관한다
        const loadingTask = pdfjs.getDocument({
          data: bytes.slice(),
          isEvalSupported: false,
          useSystemFonts: false,
        })
        // 암호 PDF는 pdf.js가 비밀번호를 물어 온다(reason 2 = 틀린 비밀번호). 입력할 때까지 promise 는 대기한다
        loadingTask.onPassword = (update: (pw: string) => void, reason: number) => {
          if (cancelled) return
          sendPassword = update
          isProtected = true
          passwordWrong = reason === 2
          status = 'password'
        }
        controller.signal.addEventListener('abort', () => {
          if (sendPassword) void loadingTask.destroy() // 비밀번호 입력 대기 중에 닫은 경우
        })
        const loaded = await loadingTask.promise
        if (cancelled) {
          void loaded.destroy()
          return
        }

        const sizes: { w: number; h: number }[] = []
        const rotates: number[] = []
        for (let n = 1; n <= loaded.numPages; n++) {
          const page = await loaded.getPage(n)
          const vp = page.getViewport({ scale: 1 })
          sizes.push({ w: vp.width, h: vp.height })
          rotates.push(page.rotate)
        }
        if (cancelled) {
          void loaded.destroy()
          return
        }

        void doc?.destroy()
        doc = loaded
        keptBytes = bytes
        pageRotates = rotates
        baseSizes = sizes
        pageCount = loaded.numPages
        currentPage = 1
        pageInput = '1'
        status = 'ready'
        const info = { pageCount: loaded.numPages, bytes }
        // 확장 훅(원본 비교 등)이 예외를 던져도 정상으로 불러온 문서를 오류 화면으로 바꾸지 않는다
        try {
          untrack(() => onLoaded?.(info))
        } catch (hookError) {
          console.error('[PdfViewer] onLoaded 훅 오류(무시):', hookError)
        }
      } catch (e) {
        if (cancelled || (e instanceof DOMException && e.name === 'AbortError')) return
        // 우리가 만든 안내 문구만 그대로 보이고, pdf.js·브라우저가 던진 영어 오류 문구는 고객에게 노출하지 않는다
        errorMessage = e instanceof ViewerLoadError ? e.message : `${docLabel}를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.`
        status = 'error'
        untrack(() => onError?.(errorMessage))
      }
    })()

    return () => {
      cancelled = true
      controller.abort()
    }
  })

  function submitPassword(): void {
    if (!password || !sendPassword) return
    const send = sendPassword
    status = 'loading'
    send(password)
    password = ''
  }

  /** 뷰어가 다른 폼 안에 놓일 수 있어(고객 상세 패널) <form> 대신 Enter 를 직접 처리한다 */
  function onPasswordKey(e: KeyboardEvent): void {
    if (e.key !== 'Enter' || e.isComposing) return
    e.preventDefault()
    submitPassword()
  }

  // 컴포넌트가 사라질 때 pdf.js 자원 해제
  $effect(() => {
    return () => {
      void doc?.destroy()
      doc = null
    }
  })

  // 초기 쪽 목록 표시: 넓은 화면은 열고, 좁은 화면은 닫는다(브라우저 PDF 뷰어와 동일)
  $effect(() => {
    if (!browser) return
    sidebarOpen = !simple && window.matchMedia('(min-width: 768px)').matches
  })

  // ───────────────────────── 쪽 그리기(보이는 쪽만) ─────────────────────────
  const rendered = new Map<number, string>()
  const tasks = new Map<number, RenderTask>()
  const thumbRendered = new Map<number, string>()
  /** 썸네일별 진행 중인 그리기 — 회전·재요청 때 이전 그리기를 취소해 옛 방향 그림이 새 그림을 덮어쓰지 않게 한다 */
  const thumbTasks = new Map<number, RenderTask>()
  let pageObserver: IntersectionObserver | null = null
  let thumbObserver: IntersectionObserver | null = null

  function dpr(): number {
    return Math.min(window.devicePixelRatio || 1, 2) // 모바일 메모리 보호
  }

  async function renderPage(n: number): Promise<void> {
    if (!doc || !pagesEl) return
    const key = `${zoom}|${rotation}`
    if (rendered.get(n) === key) return
    const holder = pagesEl.querySelector<HTMLElement>(`[data-page="${n}"]`)
    if (!holder) return
    tasks.get(n)?.cancel()
    const page = await doc.getPage(n)
    const viewport = page.getViewport({ scale: scale, rotation: normalizeRotation((pageRotates[n - 1] ?? 0) + rotation) })
    let canvas = holder.querySelector('canvas')
    if (!canvas) {
      canvas = document.createElement('canvas')
      canvas.setAttribute('aria-hidden', 'true')
      holder.appendChild(canvas)
    }
    const ratio = dpr()
    canvas.width = Math.floor(viewport.width * ratio)
    canvas.height = Math.floor(viewport.height * ratio)
    canvas.style.width = `${Math.floor(viewport.width)}px`
    canvas.style.height = `${Math.floor(viewport.height)}px`
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const task = page.render({ canvasContext: ctx, viewport, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined })
    tasks.set(n, task)
    try {
      await task.promise
      rendered.set(n, key)
    } catch (e) {
      if (!(e instanceof Error && e.name === 'RenderingCancelledException')) throw e
    }
  }

  function releasePage(n: number): void {
    tasks.get(n)?.cancel()
    rendered.delete(n)
    const canvas = pagesEl?.querySelector<HTMLCanvasElement>(`[data-page="${n}"] canvas`)
    if (canvas) {
      canvas.width = 0 // 화면 밖 쪽의 캔버스 메모리를 돌려준다
      canvas.height = 0
    }
  }

  async function renderThumb(n: number): Promise<void> {
    if (!doc || !sidebarEl) return
    const width = thumbWidth
    const key = `${rotation}:${width}`
    if (thumbRendered.get(n) === key) return
    const holder = sidebarEl.querySelector<HTMLElement>(`[data-thumb="${n}"] .pv-thumb-canvas`)
    if (!holder) return
    thumbTasks.get(n)?.cancel()
    thumbTasks.delete(n)
    const page = await doc.getPage(n)
    if (`${rotation}:${thumbWidth}` !== key) return // 기다리는 사이 회전·폭이 바뀌었으면 이 요청은 버린다(새 회전으로 다시 요청됨)
    const base = baseSizes[n - 1]
    const viewport = page.getViewport({
      scale: thumbnailScale(base ? (swapAxes ? base.h : base.w) : 0, width),
      rotation: normalizeRotation((pageRotates[n - 1] ?? 0) + rotation),
    })
    let canvas = holder.querySelector('canvas')
    if (!canvas) {
      canvas = document.createElement('canvas')
      canvas.setAttribute('aria-hidden', 'true')
      holder.appendChild(canvas)
    }
    const ratio = dpr()
    canvas.width = Math.floor(viewport.width * ratio)
    canvas.height = Math.floor(viewport.height * ratio)
    canvas.style.width = '100%' // 끄는 동안에도 바로 늘고 줄도록 — 놓으면 선명하게 다시 그린다
    canvas.style.height = 'auto'
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const task = page.render({ canvasContext: ctx, viewport, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined })
    thumbTasks.set(n, task)
    try {
      await task.promise
      if (thumbTasks.get(n) === task) {
        thumbTasks.delete(n)
        thumbRendered.set(n, key)
      }
    } catch (e) {
      if (!(e instanceof Error && e.name === 'RenderingCancelledException')) throw e
    }
  }

  function pageNumberOf(el: Element): number {
    return Number((el as HTMLElement).dataset.page ?? (el as HTMLElement).dataset.thumb ?? 0)
  }

  /** 관찰자를 새로 걸어 보이는 쪽을 다시 그린다(배율·회전·크기 변경 후) */
  function reobserve(): void {
    if (!scrollEl || !pagesEl) return
    pageObserver?.disconnect()
    pageObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const n = pageNumberOf(entry.target)
          if (entry.isIntersecting) void renderPage(n)
          else releasePage(n)
        }
      },
      { root: scrollEl, rootMargin: '900px 0px' },
    )
    pagesEl.querySelectorAll('[data-page]').forEach((el) => pageObserver?.observe(el))
  }

  function reobserveThumbs(): void {
    if (!sidebarEl || !sidebarOpen) return
    thumbObserver?.disconnect()
    thumbObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) if (entry.isIntersecting) void renderThumb(pageNumberOf(entry.target))
      },
      { root: sidebarEl, rootMargin: '400px 0px' },
    )
    sidebarEl.querySelectorAll('[data-thumb]').forEach((el) => thumbObserver?.observe(el))
  }

  // 배율·회전이 바뀌면(크기 조절 중에는 잠시 기다렸다가) 보이는 쪽을 다시 그리고, 보던 쪽 위치를 유지한다
  let reflowTimer: ReturnType<typeof setTimeout> | null = null
  $effect(() => {
    void zoom
    void rotation
    if (status !== 'ready') return
    const keepPage = untrack(() => currentPage)
    rendered.clear()
    thumbRendered.clear()
    for (const t of thumbTasks.values()) t.cancel() // 회전·배율이 바뀌면 그리는 중이던 썸네일도 취소
    thumbTasks.clear()
    if (reflowTimer) clearTimeout(reflowTimer)
    reflowTimer = setTimeout(async () => {
      await tick()
      reobserve()
      reobserveThumbs()
      jumpToPage(keepPage, false)
    }, 120)
    return () => {
      if (reflowTimer) clearTimeout(reflowTimer)
    }
  })

  // 쪽 목록을 열거나 폭 조절을 마치면 썸네일을 그린다
  $effect(() => {
    void thumbWidth
    if (status !== 'ready' || !sidebarOpen || resizing) return
    void tick().then(reobserveThumbs)
  })

  // 가로 맞춤 계산용 영역 너비 추적
  $effect(() => {
    const el = scrollEl
    if (!el || !browser) return
    containerWidth = el.clientWidth
    const ro = new ResizeObserver(() => {
      containerWidth = el.clientWidth
    })
    ro.observe(el)
    return () => ro.disconnect()
  })

  // 정리
  $effect(() => {
    return () => {
      pageObserver?.disconnect()
      thumbObserver?.disconnect()
      for (const t of tasks.values()) t.cancel()
      for (const t of thumbTasks.values()) t.cancel()
    }
  })

  // ───────────────────────── 스크롤·쪽 이동 ─────────────────────────
  let scrollFrame = 0
  function handleScroll(): void {
    if (scrollFrame) return
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0
      if (!scrollEl || !pagesEl) return
      const boxes: PageBox[] = Array.from(pagesEl.querySelectorAll<HTMLElement>('[data-page]')).map((el) => ({
        top: el.offsetTop,
        height: el.offsetHeight,
      }))
      currentPage = currentPageFromScroll(boxes, scrollEl.scrollTop, scrollEl.clientHeight)
      if (!pageInputFocused) pageInput = String(currentPage)
    })
  }

  function jumpToPage(n: number, smooth = true): void {
    const holder = pagesEl?.querySelector<HTMLElement>(`[data-page="${n}"]`)
    if (!holder || !scrollEl) return
    scrollEl.scrollTo({ top: Math.max(holder.offsetTop - 8, 0), behavior: smooth ? 'smooth' : 'auto' })
    currentPage = n
    if (!pageInputFocused) pageInput = String(n)
  }

  function commitPageInput(): void {
    const n = clampPage(pageInput, pageCount)
    if (n == null) {
      pageInput = String(currentPage)
      return
    }
    pageInput = String(n)
    jumpToPage(n)
  }

  // ───────────────────────── 도구줄 동작 ─────────────────────────
  function zoomBy(direction: 'in' | 'out'): void {
    const next = stepZoom(zoom, direction)
    customZoom = direction === 'out' ? Math.min(next, zoom) : next // 가로 맞춤이 50% 미만일 때 '축소'가 오히려 확대(50%로 점프)하지 않게
    zoomMode = 'custom'
  }

  function fitWidth(): void {
    zoomMode = 'fit'
  }

  function rotate(): void {
    rotation = normalizeRotation(rotation + 90)
  }

  /** 인쇄 — 보관한 바이트를 임시 주소로 만들어 숨은 iframe에서 인쇄한다. iOS는 새 탭으로 연다. */
  function handlePrint(): void {
    if (!keptBytes) return
    const url = URL.createObjectURL(new Blob([keptBytes as BlobPart], { type: 'application/pdf' }))
    const cleanup = (iframe?: HTMLIFrameElement): void => {
      setTimeout(() => {
        iframe?.remove()
        URL.revokeObjectURL(url)
      }, 60_000)
    }
    if (isIosDevice(navigator.userAgent, navigator.maxTouchPoints)) {
      window.open(url, '_blank', 'noopener')
      cleanup()
      return
    }
    const iframe = document.createElement('iframe')
    iframe.setAttribute('aria-hidden', 'true')
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden'
    iframe.onload = () => {
      try {
        iframe.contentWindow?.focus()
        iframe.contentWindow?.print()
      } catch {
        window.open(url, '_blank', 'noopener')
      }
    }
    iframe.src = url
    document.body.appendChild(iframe)
    cleanup(iframe)
  }
</script>

<div class="pv" class:pv--light={light} class:pv--simple={simple} role="region" aria-label={title}>
  <!-- 도구줄: 브라우저 기본 PDF 뷰어와 같은 배치 -->
  {#if !simple}
  <div class="pv-toolbar">
    <div class="pv-group pv-group-left">
      <button
        type="button"
        class="pv-icon-btn pv-hide-sm"
        aria-label="쪽 목록 열기·닫기"
        aria-pressed={sidebarOpen}
        class:active={sidebarOpen}
        onclick={() => (sidebarOpen = !sidebarOpen)}
        disabled={status !== 'ready'}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
      </button>
      <span class="pv-title pv-hide-sm" title={title}>{title}</span>
    </div>

    <div class="pv-group pv-group-center">
      <div class="pv-pages" aria-label="쪽 이동">
        <input
          class="pv-page-input"
          inputmode="numeric"
          aria-label="현재 쪽"
          bind:value={pageInput}
          disabled={status !== 'ready'}
          onfocus={() => (pageInputFocused = true)}
          onblur={() => {
            pageInputFocused = false
            commitPageInput()
          }}
          onkeydown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              commitPageInput()
            }
          }}
        />
        <span class="pv-page-total">/ {pageCount || '-'}</span>
      </div>

      <span class="pv-divider pv-hide-sm" aria-hidden="true"></span>

      <button type="button" class="pv-icon-btn" aria-label="축소" onclick={() => zoomBy('out')} disabled={status !== 'ready'}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 12h14" /></svg>
      </button>
      <span class="pv-zoom" aria-live="polite" aria-label="배율">{status === 'ready' ? `${zoomPercent}%` : '-'}</span>
      <button type="button" class="pv-icon-btn" aria-label="확대" onclick={() => zoomBy('in')} disabled={status !== 'ready'}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14" /></svg>
      </button>

      <span class="pv-divider pv-hide-sm" aria-hidden="true"></span>

      <button
        type="button"
        class="pv-icon-btn pv-hide-sm"
        class:active={zoomMode === 'fit'}
        aria-label="가로 폭에 맞추기"
        aria-pressed={zoomMode === 'fit'}
        onclick={fitWidth}
        disabled={status !== 'ready'}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5v14M20 5v14M8 12h8M10 9l-3 3 3 3M14 9l3 3-3 3" /></svg>
      </button>
      <button type="button" class="pv-icon-btn" aria-label="시계 방향으로 회전" onclick={rotate} disabled={status !== 'ready'}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.4-5.7M20 4v5h-5" /></svg>
      </button>
    </div>

    <div class="pv-group pv-group-right">
      {#if extraActions}{@render extraActions()}{/if}
      {#if downloadUrl}
        <a class="pv-icon-btn" href={downloadUrl} download={downloadFilename} aria-label="PDF 내려받기">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7 11l5 5 5-5M5 20h14" /></svg>
        </a>
      {/if}
      {#if !isProtected}
        <!-- 암호 PDF는 인쇄용 숨은 화면이 다시 비밀번호를 요구해 빈 출력이 되므로 버튼을 숨긴다 -->
        <button type="button" class="pv-icon-btn" aria-label="인쇄" onclick={handlePrint} disabled={status !== 'ready'}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 9V4h10v5M7 17H5a1 1 0 0 1-1-1v-5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v5a1 1 0 0 1-1 1h-2M7 14h10v6H7z" /></svg>
        </button>
      {/if}
    </div>
  </div>
  {/if}

  <div class="pv-body">
    {#if sidebarOpen && status === 'ready'}
      <div class="pv-sidebar" bind:this={sidebarEl} role="navigation" aria-label="쪽 목록" style:width="{sidebarWidth}px" style:--pv-thumb-w="{thumbWidth}px">
        {#each Array.from({ length: pageCount }, (_, i) => i + 1) as n (n)}
          <button
            type="button"
            class="pv-thumb"
            class:active={currentPage === n}
            data-thumb={n}
            aria-label="{n}쪽으로 이동"
            aria-current={currentPage === n ? 'page' : undefined}
            onclick={() => jumpToPage(n)}
          >
            <span class="pv-thumb-canvas"></span>
            <span class="pv-thumb-label">{n}</span>
          </button>
        {/each}
      </div>
      <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
      <div
        class="pv-resizer pv-hide-sm"
        class:active={resizing}
        role="separator"
        tabindex="0"
        aria-orientation="vertical"
        aria-label="쪽 목록 폭 조절"
        aria-valuemin={SIDEBAR_MIN}
        aria-valuemax={SIDEBAR_MAX}
        aria-valuenow={sidebarWidth}
        onpointerdown={startResize}
        onpointermove={moveResize}
        onpointerup={() => (resizing = false)}
        onpointercancel={() => (resizing = false)}
        onkeydown={onResizeKey}
        ondblclick={() => setSidebarWidth(SIDEBAR_DEFAULT)}
      ></div>
    {/if}

    <div class="pv-scroll" bind:this={scrollEl} onscroll={handleScroll}>
      {#if status === 'empty'}
        <p class="pv-message" role="status">{emptyMessage}</p>
      {:else if status === 'loading'}
        <p class="pv-message" role="status">{docLabel}를 불러오는 중이에요…</p>
      {:else if status === 'password'}
        <div class="pv-message">
          <div class="pv-pw">
            <input
              type="password"
              class="pv-pw-input"
              placeholder="PDF 비밀번호"
              aria-label="PDF 비밀번호"
              autocomplete="off"
              bind:value={password}
              oninput={(e) => e.stopPropagation()}
              onkeydown={onPasswordKey}
              {@attach (el) => el.focus()}
            />
            <button type="button" class="pv-pw-btn" onclick={submitPassword}>확인</button>
          </div>
          {#if passwordWrong}<p role="alert">비밀번호가 틀렸어요.</p>{/if}
        </div>
      {:else if status === 'error'}
        <div class="pv-message" role="alert">
          <p>{errorMessage}</p>
          {#if downloadUrl}<p><a class="pv-link" href={downloadUrl}>PDF 받기</a></p>{/if}
        </div>
      {:else}
        <div class="pv-pages-wrap" bind:this={pagesEl} role="document" aria-label="{title} 본문">
          {#each Array.from({ length: pageCount }, (_, i) => i) as i (i)}
            <div class="pv-page" data-page={i + 1} style={boxStyle(i)} aria-label="{i + 1}쪽"></div>
          {/each}
        </div>
      {/if}
    </div>
  </div>

  {#if simple}
    <!-- 단순 모드: 도구줄 대신 PDF 아래 가운데에 알약형 도구 막대(축소·배율·확대 │ 쪽 │ 내려받기)를 겹쳐 둔다 -->
    <div class="pv-dock" role="toolbar" aria-label="PDF 보기 도구">
      <button type="button" class="pv-icon-btn" aria-label="축소" onclick={() => zoomBy('out')} disabled={status !== 'ready'}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 12h14" /></svg>
      </button>
      <span class="pv-dock-text" role="status" aria-live="polite">{status === 'ready' ? `${zoomPercent}%` : '-'}</span>
      <button type="button" class="pv-icon-btn" aria-label="확대" onclick={() => zoomBy('in')} disabled={status !== 'ready'}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14" /></svg>
      </button>
      <span class="pv-dock-sep" aria-hidden="true"></span>
      <span class="pv-dock-text">{status === 'ready' ? `${currentPage} / ${pageCount}` : '-'}</span>
      {#if downloadUrl}
        <span class="pv-dock-sep" aria-hidden="true"></span>
        <a class="pv-icon-btn" href={downloadUrl} download={downloadFilename} aria-label="PDF 내려받기">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7 11l5 5 5-5M5 20h14" /></svg>
        </a>
      {/if}
    </div>
  {/if}
</div>

<style>
  .pv {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    min-height: 0;
    overflow: hidden;
    background: var(--cs-text-dark);
    color: var(--cs-white);
    border-radius: var(--radius-lg);
  }

  /* ── 도구줄 ── */
  .pv-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-height: 56px;
    padding: 0 12px;
    background: var(--cs-dark);
    flex-shrink: 0;
  }
  .pv-group { display: flex; align-items: center; gap: 4px; min-width: 0; }
  .pv-group-left { flex: 1 1 0; }
  .pv-group-center { flex: 0 0 auto; }
  .pv-group-right { flex: 1 1 0; justify-content: flex-end; }

  .pv-title {
    font: var(--text-pc-body-14);
    color: var(--cs-white);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* 아이콘 버튼 — 호버는 배경색만(외곽선·그림자 없음), 터치 타겟 44px */
  .pv-icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    height: 44px;
    border: none;
    border-radius: var(--radius-full);
    background: transparent;
    color: var(--cs-white);
    cursor: pointer;
    text-decoration: none;
    transition: background 0.15s;
    flex-shrink: 0;
  }
  .pv-icon-btn:hover:not(:disabled) { background: rgba(255, 255, 255, 0.14); }
  .pv-icon-btn.active { background: rgba(255, 255, 255, 0.22); }
  .pv-icon-btn:disabled { opacity: 0.4; cursor: default; }

  .pv-pages { display: flex; align-items: center; gap: 6px; padding: 0 4px; }
  .pv-page-input {
    width: 44px;
    height: 32px;
    border: none;
    border-radius: var(--radius-sm);
    background: rgba(255, 255, 255, 0.14);
    color: var(--cs-white);
    font: var(--text-pc-body-14);
    text-align: center;
  }
  .pv-page-input:disabled { opacity: 0.4; }
  .pv-page-total { font: var(--text-pc-body-14); color: var(--cs-purple-pale); white-space: nowrap; }
  .pv-zoom { min-width: 48px; text-align: center; font: var(--text-pc-body-14); color: var(--cs-white); }
  .pv-divider { width: 1px; height: 24px; margin: 0 6px; background: rgba(255, 255, 255, 0.2); }

  /* ── 본문 ── */
  .pv-body { display: flex; flex: 1; min-height: 0; }

  .pv-sidebar {
    flex-shrink: 0;
    overflow-y: auto;
    padding: 12px 8px;
    background: var(--cs-dark);
  }
  .pv-thumb {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    width: 100%;
    margin-bottom: 8px;
    padding: 8px 0;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--cs-white);
    cursor: pointer;
    transition: background 0.15s;
  }
  .pv-thumb:hover { background: rgba(255, 255, 255, 0.1); }
  .pv-thumb.active { background: var(--cs-purple); }
  .pv-thumb-canvas { display: block; width: var(--pv-thumb-w); min-height: 40px; line-height: 0; background: var(--cs-white); }
  .pv-thumb-label { font: var(--text-pc-script-12); }

  /* 폭 조절 손잡이 — 선 없이 가운데 짧은 알약만 */
  .pv-resizer {
    position: relative;
    flex-shrink: 0;
    width: 12px;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: col-resize;
    touch-action: none;
    outline: none; /* 선택 상태는 아래 선·막대 색으로 보여 준다 */
  }
  /* 옅은 회색 1px 선 + 가운데 잡는 막대 — 올리거나 선택하면 보라색 */
  .pv-resizer::after {
    content: '';
    position: absolute;
    top: 0;
    bottom: 0;
    left: calc(50% - 0.5px);
    width: 1px;
    background: var(--cs-border);
  }
  .pv-resizer::before { content: ''; z-index: 1; width: 4px; height: 40px; border-radius: 2px; background: var(--cs-purple-pale); }
  .pv-resizer:hover::before,
  .pv-resizer:focus::before,
  .pv-resizer.active::before,
  .pv-resizer:hover::after,
  .pv-resizer:focus::after,
  .pv-resizer.active::after { background: var(--cs-purple-40); }

  .pv-scroll {
    position: relative;
    flex: 1;
    min-width: 0;
    overflow: auto;
    -webkit-overflow-scrolling: touch;
  }
  .pv-pages-wrap {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    padding: 12px 0;
    width: max-content;
    min-width: 100%;
  }
  .pv-page { position: relative; flex-shrink: 0; background: var(--cs-white); }
  .pv-page :global(canvas) { display: block; }

  .pv-message {
    padding: 48px 20px;
    text-align: center;
    color: var(--cs-purple-pale);
    font: var(--text-pc-body-14);
  }
  .pv-link { color: var(--cs-white); font-weight: 700; text-decoration: underline; }

  .pv-pw { display: flex; justify-content: center; gap: 8px; flex-wrap: wrap; }
  .pv-pw-input {
    width: 220px;
    height: 44px;
    padding: 0 14px;
    border: none;
    border-radius: var(--radius-sm);
    background: var(--cs-white);
    color: var(--cs-text);
    font: var(--text-pc-body-14);
    font-size: 16px; /* iOS 입력 확대 방지 */
  }
  .pv-pw-btn {
    height: 44px;
    padding: 0 20px;
    border: none;
    border-radius: var(--radius-md);
    background: var(--cs-purple-light);
    color: var(--cs-white);
    font: var(--text-pc-body-14);
    cursor: pointer;
  }
  .pv-pw-btn:hover { background: var(--cs-purple); }

  /* ── 밝은 톤(light) — 옅은 퍼플 바탕 위에 옅은 퍼플 라운드 도구줄·라운드 본문 영역으로 구역을 나눈다. 상품설명서 모달 전용, 기본(계약서 뷰어)은 위의 어두운 톤 그대로 ── */
  .pv--light { background: var(--cs-lilac); color: var(--cs-text); }
  .pv--light .pv-toolbar {
    margin: 0 12px 8px;
    border-radius: var(--radius-lg);
    background: var(--cs-purple-op10);
  }
  .pv--light .pv-title { display: none; } /* 파일 이름은 모달 머리줄에 이미 있다 */
  .pv--light .pv-body { padding: 0 12px 12px; }
  .pv--light .pv-sidebar { background: transparent; padding: 0 4px 0 0; }
  .pv--light .pv-scroll { background: var(--cs-purple-op10); border-radius: var(--radius-lg); }
  .pv--light .pv-zoom,
  .pv--light .pv-icon-btn { color: var(--cs-text); }
  .pv--light .pv-icon-btn:hover:not(:disabled) { background: var(--cs-white); }
  .pv--light .pv-icon-btn.active { background: transparent; color: var(--cs-text); } /* 켜짐 상태 강조 없음 — 마우스를 올릴 때만 흰 원 */
  .pv--light .pv-icon-btn.active:hover:not(:disabled) { background: var(--cs-white); }
  .pv--light .pv-page-input { background: var(--cs-white); color: var(--cs-text); }
  .pv--light .pv-page-total,
  .pv--light .pv-message { color: var(--cs-text-mid); }
  .pv--light .pv-divider { background: var(--cs-white); }
  .pv--light .pv-thumb { color: var(--cs-text); }
  .pv--light .pv-thumb:hover { background: var(--cs-purple-op10); }
  .pv--light .pv-thumb.active { background: var(--cs-purple-op10); }
  .pv--light .pv-link { color: var(--cs-purple); }

  /* ── 단순 모드(고객 화면 상품설명서): 옅은 회색 바탕 위에 흰 종이 카드를 띄워 보여 주고, 아래에 알약형 도구 막대를 겹친다 ── */
  .pv { position: relative; }
  .pv--simple { background: var(--cs-surface-gray); border-radius: 0; } /* 둥근 모서리는 바깥 모달이 맡는다(안쪽 반경이 겹치면 모서리가 깨져 보임) */
  .pv--simple .pv-body { gap: 0; padding: 0; }
  .pv--simple .pv-scroll { background: var(--cs-surface-gray); border-radius: 0; }
  /* 위 64px = 모달 머리줄(PdfModal .pm-head, 52px)이 겹치는 높이 + 12px, 아래 96px = 도구 막대(56px)가 가리지 않는 여유 */
  .pv--simple .pv-pages-wrap { box-sizing: border-box; gap: 12px; padding: 64px 12px 96px; }
  .pv--simple .pv-page { border-radius: var(--cms-radius-sm); overflow: hidden; }

  .pv-dock {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 20px;
    z-index: 1;
    width: max-content;
    max-width: calc(100% - 24px);
    margin: 0 auto;
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 6px;
    border-radius: var(--radius-full);
    background: color-mix(in srgb, var(--cs-dark) 82%, transparent);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    color: var(--cs-white);
  }
  .pv-dock .pv-icon-btn { color: var(--cs-white); }
  .pv-dock .pv-icon-btn:hover:not(:disabled) { background: rgba(255, 255, 255, 0.16); }
  .pv-dock-text {
    min-width: 52px;
    padding: 0 6px;
    text-align: center;
    font: var(--text-pc-body-14);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .pv-dock-sep { width: 1px; height: 20px; margin: 0 6px; background: rgba(255, 255, 255, 0.24); }

  /* ── 모바일: 쪽 목록·파일명·가로 맞춤은 숨기고 핵심 동작만 남긴다 ── */
  @media (max-width: 640px) {
    .pv { border-radius: 20px; }
    .pv--simple { border-radius: 0; }
    .pv-toolbar { min-height: 52px; padding: 0 4px; gap: 0; }
    .pv-hide-sm { display: none !important; }
    .pv-group-left { flex: 0 0 0; }
    .pv-group-center { flex: 1 1 auto; justify-content: center; }
    .pv-group-right { flex: 0 0 auto; }
    .pv-page-input, .pv-page-total, .pv-zoom { font: var(--text-m-script-14B); }
    .pv-sidebar { display: none; }
  }
</style>
