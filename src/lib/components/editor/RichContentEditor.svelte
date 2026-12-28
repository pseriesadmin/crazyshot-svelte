<script lang="ts">
  /**
   * RichContentEditor — 워드프로세서형 단일 문서 콘텐츠 에디터 (2026-10-05 신규, 공용)
   *
   * - 문서 1개(TipTap)에서 텍스트·이미지 묶음·동영상·구분선·표를 커서 위치 그대로 편집한다.
   * - 저장 형식은 기존 ContentBlock[] 그대로(변환은 contentBlocksTiptap.ts). 변환 불가 블록은 원본 보존 노드로 담는다.
   * - 선택 유지: 툴바 영역 mousedown/pointerdown preventDefault + 모든 명령 editor.chain().focus() 경유.
   * - 사용처: 1단계 크레이지로그 작성(/crazylog/[slug]). CMS 상품설명·구독은 4단계에서 교체(별도 승인).
   * ⛔ 브라우저 전용: 에디터는 onMount 이후에 동적 import로 생성한다(SSR 안전·번들 지연 로딩).
   */
  import { onMount } from 'svelte'
  import type { Editor as TiptapEditor, JSONContent } from '@tiptap/core'
  import { NodeSelection, Selection } from '@tiptap/pm/state'
  import { CellSelection, TableMap } from '@tiptap/pm/tables'
  import type { ContentBlock, ImageAlign, ImageItem, ImageLayout } from '$lib/types/content-editor'
  import { normalizeTableHeight, TABLE_HEIGHT_MIN, extractYoutubeId, IMAGE_WIDTH_MAX, IMAGE_WIDTH_MIN, normalizeImageAlign, normalizeImageWidth } from '$lib/types/content-editor'
  import { resizeProductImage, SERVER_UPLOAD_MAX_BYTES } from '$lib/utils/imageResize'
  import { validateUploadFile, validateUploadFileSize } from '$lib/utils/fileValidation'
  import { csToast } from '$lib/utils/toast'
  import { buildSandboxedPreviewDoc } from '$lib/utils/previewSanitize'
  import ChevronIcon from '$lib/components/common/ChevronIcon.svelte'
  import MediaViewer from '$lib/components/common/MediaViewer.svelte'
  import type { MediaViewerItem } from '$lib/types/media-viewer'
  import type { PastedDataImage } from '$lib/utils/contentBlocksTiptap'
  import { allowedHandleSide, pointerExtent, visibleBandOf, barPlacementOf, handleSpanOf, createHandlePref, handleSpanXOf, barLeftOf, intersectClipBoxes, IMAGE_BAR_HEIGHT, type ClipBox } from '$lib/modules/doc-editor/core/imageTools'
  import KeywordTagInput from './KeywordTagInput.svelte'
  import '$lib/styles/rich-content.css'

  interface Props {
    blocks: ContentBlock[]
    keywords: string[]
    /** 고객 상품 카드에 노출할 키워드 선택(keywords 의 부분집합) — 전달할 때만 키워드 칩 클릭으로 선택 가능 */
    cardKeywords?: string[]
    /** 이미지 업로드 prefix(/api/cms/upload의 product_id). 크레이지로그는 'log/<uuid>' */
    uploadPrefix?: string
    /** 'user' = 사용자 화면(front 토큰), 'cms' = 관리자 화면(4단계에서 사용) */
    variant?: 'user' | 'cms'
    placeholder?: string
    /** 키워드 입력란 노출 여부 */
    showKeywords?: boolean
    /** 읽기 전용(도구·편집 불가, 내용만 보여준다) — 재고 단위 상품처럼 수정 권한이 없는 화면용 */
    readonly?: boolean
    /** 내용이 바뀔 때(디바운스 후 blocks 갱신 시) 호출 */
    onchange?: () => void
    /** 크레이지로그에서 CMS 관리자(manager 이상)가 쓸 때만 true — 코드 붙여넣기의 원본 HTML 블록·변환 불가 글자 블록을 변환하지 않고 원본 그대로 싣는다(서버가 작성자 역할로 확장 정화) */
    allowRawHtml?: boolean
    /** 지정하면 삽입 도구줄 오른쪽 끝에 '미리보기'가 생기고, 누르면 이 주소(고객 화면)를 새 브라우저 창으로 연다 */
    previewHref?: string
  }

  let {
    blocks = $bindable([]),
    keywords = $bindable([]),
    cardKeywords = $bindable(),
    uploadPrefix = 'content/' + (typeof globalThis !== 'undefined' && globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : 'tmp'),
    variant = 'user',
    placeholder = '내용을 입력하세요',
    showKeywords = true,
    readonly = false,
    onchange,
    previewHref,
    allowRawHtml = false,
  }: Props = $props()

  function openPreview() {
    // 미리보기는 저장된 상품 화면을 연다 — 저장하지 않은 편집(크기·정렬 등)은 보이지 않으므로 먼저 알려준다
    if (dirty || syncPending) csToast.warning('저장하지 않은 변경은 미리보기에 보이지 않아요. 저장 후 확인해 주세요.')
    if (previewHref) window.open(previewHref, '_blank', 'noopener')
  }

  // ── 상태 ────────────────────────────────────────────
  let host = $state<HTMLDivElement | null>(null)
  let editor = $state.raw<TiptapEditor | null>(null)
  let conv = $state.raw<typeof import('$lib/utils/contentBlocksTiptap') | null>(null)
  let tick = $state(0) // 트랜잭션마다 증가 — 툴바 활성 상태 갱신용
  let focused = $state(false)
  let isMobile = $state(false)
  let kb = $state(0)
  let sheet = $state<string | null>(null)
  let sheetX = $state(0)
  let sheetY = $state(0)
  let uploading = $state(0)
  let activeImgIdx = $state<number | null>(null)
  let activeImgPos = $state<number | null>(null) // activeImgIdx가 속한 묶음 위치(다른 묶음으로 옮겨가면 무효)
  let altText = $state('')
  let lastScrollKey = ''
  let dirty = $state(false) // 화면에 '저장 전' 표시를 띄우므로 반응형(저장 뒤 부모가 편집기를 다시 마운트해 초기화된다)
  let syncTimer: ReturnType<typeof setTimeout> | undefined
  let blurTimer: ReturnType<typeof setTimeout> | undefined
  let toolbarWrap = $state<HTMLDivElement | null>(null)
  // 서식 도구줄이 스크롤 영역 맨 위에 딱 붙도록 하는 보정값(px, 0 또는 음수).
  // sticky는 "스크롤 영역의 안쪽 여백을 뺀 위치"에 멈추므로, 스크롤 영역(예: CMS 폼 영역)에 위 여백이 있으면 도구줄 위로 그만큼 틈이 생겨
  // 스크롤된 내용이 비쳐 보였다. 가장 가까운 스크롤 영역의 위 여백만큼 음수로 당겨 틈을 없앤다(창 스크롤이면 0).
  let stickyTop = $state(0)

  // ── 편집 영역 높이 조절 — 캔버스 아래쪽 끝(손잡이)을 끌어 영역을 넓힌다 ──────────
  // 높이는 "최소 높이"로만 준다: 내용이 더 길면 내용만큼 늘어나고, 손잡이로 내용보다 더 넓게 키울 수 있다(빈 공간 확보). 더블클릭하면 기본 높이로 돌아간다.
  const CANVAS_MIN_H = 320
  const CANVAS_MAX_H = 4000
  let canvasMinH = $state(CANVAS_MIN_H)
  let growing = $state<{ startY: number; startH: number } | null>(null)
  const clampH = (h: number) => Math.min(Math.max(Math.round(h), CANVAS_MIN_H), CANVAS_MAX_H)
  function startGrow(e: PointerEvent) {
    if (e.button !== 0 || !canvasWrap) return
    e.preventDefault()
    growing = { startY: e.clientY, startH: canvasWrap.getBoundingClientRect().height }
    ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
  }
  function moveGrow(e: PointerEvent) {
    const g = growing
    if (!g) return
    canvasMinH = clampH(g.startH + (e.clientY - g.startY))
  }
  function endGrow() { growing = null }
  function growKey(e: KeyboardEvent) {
    const cur = canvasWrap ? canvasWrap.getBoundingClientRect().height : canvasMinH
    if (e.key === 'ArrowDown') { e.preventDefault(); canvasMinH = clampH(cur + 40) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); canvasMinH = clampH(Math.max(cur - 40, CANVAS_MIN_H)) }
    else if (e.key === 'Home') { e.preventDefault(); canvasMinH = CANVAS_MIN_H }
  }
  function measureStickyTop() {
    if (!toolbarWrap) return
    let el: HTMLElement | null = toolbarWrap.parentElement
    while (el && el !== document.body && el !== document.documentElement) {
      const cs = getComputedStyle(el)
      if (/(auto|scroll)/.test(cs.overflowY)) {
        stickyTop = -(parseFloat(cs.paddingTop) || 0)
        return
      }
      el = el.parentElement
    }
    stickyTop = 0
  }
  $effect(() => {
    if (!toolbarWrap) return
    measureStickyTop()
    window.addEventListener('resize', measureStickyTop)
    return () => window.removeEventListener('resize', measureStickyTop)
  })
  let canvasWrap = $state<HTMLDivElement | null>(null)
  let ctxStyle = $state('top: 0px; left: 0px')
  let ctxEl = $state<HTMLDivElement | null>(null)
  let photoInput: HTMLInputElement
  let attachInput: HTMLInputElement
  let addToGroupInput: HTMLInputElement

  // 시트 입력값
  let linkUrl = $state('')
  let videoUrl = $state('')
  // 유튜브 주소 또는 퍼가기(iframe) 코드 — 입력하는 즉시 영상 ID를 읽어 미리보기·오류·삽입 버튼 상태에 반영한다
  const videoId = $derived(extractYoutubeId(videoUrl.trim()))
  const videoErr = $derived(videoUrl.trim() && !videoId ? '유튜브 주소(youtube.com / youtu.be) 또는 퍼가기 코드를 넣어주세요.' : '')
  let tableRows = $state(3)
  let tableCols = $state(3)

  // 원본 보존 블록 다이얼로그
  interface LegacyDialog {
    mode: 'edit' | 'convert'
    html: string
    from: number
    nodeSize: number
    attrs: Record<string, unknown>
    preview?: { html: string; textMatches: boolean; lostMedia: number; doc: JSONContent; content: JSONContent[]; dataImages: PastedDataImage[] }
    ack: boolean
    /** 편집 창에서 접어 둔 base64 사진 표시(rc-img:N) → 원래 data: 주소 */
    foldMap?: Record<string, string>
  }
  let legacyDlg = $state<LegacyDialog | null>(null)

  const FONTS = [
    { label: '기본 서체', value: '' },
    { label: 'Noto Sans KR', value: "'Noto Sans KR', sans-serif" },
    { label: '맑은 고딕', value: "'Malgun Gothic', '맑은 고딕', sans-serif" },
    { label: '나눔고딕', value: "'NanumGothic', '나눔고딕', sans-serif" },
    { label: '나눔명조', value: "'NanumMyeongjo', '나눔명조', serif" },
    { label: '굴림', value: "'Gulim', '굴림', sans-serif" },
    { label: 'Georgia', value: 'Georgia, serif' },
  ]
  const SIZE_PRESETS = [12, 14, 16, 18, 20, 24, 28, 32]
  const DEFAULT_SIZE = 16
  const COLORS = [
    '#000000', '#444444', '#777777', '#aaaaaa', '#ffffff',
    '#cf0000', '#ff3535', '#ff4500', '#ff9800', '#ffc107',
    '#2e7d32', '#4caf50', '#00897b', '#0288d1', '#1565c0',
    '#3b2f8a', '#553fe0', '#8e24aa', '#d81b60', '#795548',
  ]
  const EMOJI_LIST = [
    '😀', '😂', '🥰', '😎', '🤔', '😭', '😡', '🥳',
    '👍', '👎', '👏', '🙏', '💪', '🤝', '✌️', '👋',
    '❤️', '💔', '💯', '🔥', '⭐', '✨', '🎉', '🎊',
    '📷', '🎬', '🎵', '🎮', '📚', '✏️', '💡', '🔑',
    '🌸', '🌊', '⛅', '🌙', '🌈', '🍕', '☕', '🍀',
  ]

  // ── 도구 버튼 이름 버블 ──────────────────────────────
  // 도구줄 버튼에 마우스를 올리거나(PC)·길게/짧게 누르거나(터치)·키보드로 포커스하면 기능 이름을 바로 말풍선으로 보여 준다.
  // 기본 title 툴팁은 늦게 뜨고 터치에선 보이지 않아, 첫 접촉 때 title 을 data-tip 으로 옮겨 이중 표시를 막는다.
  let rootEl = $state<HTMLDivElement | null>(null)
  let tip = $state<{ text: string; x: number; y: number; below: boolean } | null>(null)
  let tipTimer: ReturnType<typeof setTimeout> | undefined
  let tipEl = $state<HTMLDivElement | null>(null) // 말풍선 요소 — 폭을 재서 화면 가장자리에서 잘리지 않게 한다
  let tipBtn: HTMLButtonElement | null = null // 말풍선을 띄운 버튼 — 사라지거나 꺼지면 말풍선도 치운다

  function tipTarget(e: Event): HTMLButtonElement | null {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('button')
    if (!btn || !btn.closest('.rc-ctx, .rc-toolbar-wrap, .rc-mbar')) return null
    return btn
  }
  function showTip(btn: HTMLButtonElement, autoHideMs = 0) {
    if (btn.hasAttribute('title')) {
      btn.dataset.tip = btn.getAttribute('title') ?? ''
      btn.removeAttribute('title')
    }
    const text = btn.dataset.tip || btn.getAttribute('aria-label') || ''
    // 화면에 글자로 이미 이름이 보이는 버튼(사진·동영상·표 등)은 말풍선이 필요 없다
    const visible = (btn.textContent ?? '').trim()
    if (!text || (visible.length >= 2 && text.includes(visible))) return // B·U·+ 같은 한 글자 기호는 이름이 아니므로 말풍선을 보인다
    const r = btn.getBoundingClientRect()
    const below = r.top < 48
    tipBtn = btn
    tip = { text, x: r.left + r.width / 2, y: below ? r.bottom + 8 : r.top - 8, below } // x 는 중심점 — 가장자리 보정은 아래 $effect 가 말풍선 폭을 잰 뒤 한다
    clearTimeout(tipTimer)
    if (autoHideMs > 0) tipTimer = setTimeout(hideTip, autoHideMs)
  }
  function hideTip() {
    clearTimeout(tipTimer)
    tipBtn = null
    tip = null
  }
  // 말풍선(중심 정렬)이 화면 좌우 8px 안에 들어오도록 폭의 절반만큼 안쪽으로 보정한다
  $effect(() => {
    const el = tipEl
    const t = tip
    if (!el || !t) return
    const half = el.offsetWidth / 2
    const x = Math.max(8 + half, Math.min(t.x, window.innerWidth - 8 - half))
    if (Math.abs(x - t.x) > 0.5) tip = { ...t, x }
  })
  // 마우스를 올린 채 도구줄이 사라지거나(선택 해제·삭제·모바일 바 닫힘) 버튼이 꺼지면 말풍선도 함께 치운다
  $effect(() => {
    void tick
    void ctxKind
    void showMobileBar
    void htmlMode
    void sheet
    if (tip && tipBtn && (!tipBtn.isConnected || tipBtn.disabled)) hideTip()
  })
  $effect(() => {
    const root = rootEl
    if (!root) return
    // ⛔ 브라우저 이벤트 안에서 $state 를 바로 쓰지 않고 한 틱 미룬다 — 이 이벤트들은 DOM 이 바뀌는 도중(블록 이펙트 실행 중, 예: 포커스된 요소 제거로 생기는 focusout)에
    //   동기로 올 수 있고, 그때 상태를 쓰면 Svelte 가 state_unsafe_mutation 오류를 낸다(코드 붙여넣기 등록 시 콘솔 오류로 확인).
    const defer = (fn: () => void) => queueMicrotask(fn)
    const over = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return
      const b = tipTarget(e)
      if (b) defer(() => showTip(b))
    }
    const out = (e: PointerEvent) => {
      if (e.pointerType !== 'touch' && tipTarget(e)) defer(hideTip)
    }
    const down = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') return
      const b = tipTarget(e)
      if (b) defer(() => showTip(b, 1400))
    }
    const focus = (e: FocusEvent) => {
      const b = tipTarget(e)
      if (b && b.matches(':focus-visible')) defer(() => showTip(b))
    }
    const blur = () => defer(hideTip)
    root.addEventListener('pointerover', over)
    root.addEventListener('pointerout', out)
    root.addEventListener('pointerdown', down, true)
    root.addEventListener('focusin', focus)
    root.addEventListener('focusout', blur)
    return () => {
      root.removeEventListener('pointerover', over)
      root.removeEventListener('pointerout', out)
      root.removeEventListener('pointerdown', down, true)
      root.removeEventListener('focusin', focus)
      root.removeEventListener('focusout', blur)
      clearTimeout(tipTimer)
    }
  })

  // ── 외부 제어 (bind:this) ───────────────────────────
  /** 저장 직전 호출: 대기 중인 변경을 즉시 반영하고 직렬화 누락 여부를 점검한다. */
  export function flush(): { blocks: ContentBlock[]; ok: boolean; reported?: boolean } {
    if (!editor || !conv) return { blocks, ok: true }
    // 코드 모드에서 고친 내용이 있으면 먼저 문서에 반영한다(형식 오류면 저장하지 않고 알려준다)
    // reported: 코드 형식 오류는 applyHtmlSource가 이미 구체 사유를 알렸으므로 호출부가 일반 문구를 또 띄우지 않게 한다
    if (htmlMode && htmlSource !== htmlOrig && !applyHtmlSource()) return { blocks, ok: false, reported: true }
    if (!dirty) return { blocks, ok: true } // 무변경 저장 = 원본 그대로
    clearTimeout(syncTimer)
    syncPending = false // 저장이 최신 문서를 직접 직렬화하므로 정리 단계에서 같은 내용을 다시 덮어쓰지 않는다
    const v = conv.verifySerialization(editor.getJSON())
    blocks = v.blocks
    return { blocks: v.blocks, ok: v.ok }
  }

  /** 임시저장 복원 등으로 문서를 통째로 바꾼다(변경으로 간주). */
  export function setBlocks(next: ContentBlock[]): boolean {
    if (!editor || !conv) return false
    editor.commands.setContent(conv.blocksToDoc(next), { emitUpdate: false })
    dirty = true
    blocks = next.length > 0 ? next : [{ type: 'text', html: '' }]
    onchange?.()
    return true
  }

  export function isDirty(): boolean {
    return dirty
  }

  // ── HTML 코드 모드 ──────────────────────────────────
  // 본문 전체를 표식이 붙은 코드로 펼쳐 캔버스 자리에서 직접 편집한다. 들어갈 때 되돌려 비교해
  // 한 글자라도 달라지면 들어가지 않으므로(저장된 구성은 그대로), 이미 등록된 상품설명이 훼손되지 않는다.
  let htmlMode = $state(false)
  let htmlSource = $state('')
  let htmlOrig = '' // 들어간 순간의 코드 — 같으면 무변경(문서·dirty 그대로)
  let htmlDirtyBefore = false
  let htmlBlocksOrig: ContentBlock[] = [] // 들어간 순간의 저장 구성 — 고치지 않은 블록은 이 값 그대로 되돌린다
  let htmlFoldMap: Record<string, string> = {} // 코드 입력칸에서 접어 둔 base64 사진 표시(rc-img:N) → 원래 data: 주소

  function enterHtmlMode() {
    if (!editor || !conv || readonly) return
    clearTimeout(syncTimer)
    syncPending = false
    // 무변경이면 DB에서 불러온 원본 blocks 그대로, 편집했다면 현재 문서를 저장 형식으로
    const current = dirty ? conv.docToBlocks(editor.getJSON()) : ($state.snapshot(blocks) as ContentBlock[])
    const src = conv.blocksToSource(current)
    if (src === null) {
      csToast.error('이 본문은 코드로 바꿀 때 달라질 수 있어 코드 화면을 열지 않았어요. 저장된 내용은 그대로예요.')
      return
    }
    if (dirty) blocks = current
    htmlDirtyBefore = dirty
    htmlBlocksOrig = current
    // 긴 base64 사진 주소는 짧은 표시(rc-img:N)로 접어 보여준다 — 비교 기준·입력칸 모두 접힌 코드, 해석할 때만 원래대로 되돌린다
    const folded = conv.foldDataImages(src)
    htmlFoldMap = folded.map
    htmlOrig = conv.normalizeSourceNewlines(folded.text) // 입력칸은 줄바꿈을 LF로 통일하므로 비교 기준도 같게
    htmlSource = htmlOrig
    sheet = null
    editor.commands.blur()
    htmlMode = true
  }

  /** 코드 → 문서 반영. 형식 오류면 코드 모드에 머물고 false */
  function applyHtmlSource(): boolean {
    if (!editor || !conv) return false
    const full = conv.expandDataImages(htmlSource, htmlFoldMap)
    const unmatched = conv.countUnmatchedFoldTokens(full, htmlFoldMap)
    const r = conv.sourceToBlocks(full)
    if (!r.ok) {
      csToast.error(r.error)
      return false
    }
    if (unmatched > 0) csToast.warning(`접어 둔 사진 표시(rc-img:N) ${unmatched}곳이 원본과 맞지 않아 그대로 저장했어요. 사진이 보이지 않으면 표시를 원래대로 고쳐주세요.`)
    const next = conv.restoreUnchangedBlocks(r.blocks, htmlBlocksOrig)
    editor.commands.setContent(conv.blocksToDoc(next), { emitUpdate: false })
    blocks = next.length > 0 ? next : [{ type: 'text', html: '' }]
    htmlBlocksOrig = next
    htmlOrig = htmlSource
    htmlDirtyBefore = true
    dirty = true
    onchange?.()
    return true
  }

  function leaveHtmlMode() {
    if (htmlSource !== htmlOrig && !applyHtmlSource()) return
    if (htmlSource === htmlOrig && !htmlDirtyBefore) dirty = false // 고치지 않고 돌아오면 변경 없음 그대로(저장은 원본 그대로)
    htmlMode = false
    tick += 1
  }

  function toggleHtmlMode() {
    if (htmlMode) leaveHtmlMode()
    else enterHtmlMode()
  }

  function onHtmlSourceInput() {
    if (htmlSource === htmlOrig) return
    dirty = true
    onchange?.()
  }

  // ── 동기화 ──────────────────────────────────────────
  let syncPending = false // 디바운스 대기 중인 편집이 있는지 — 편집기가 사라질 때(탭 전환 등) 마지막 입력 유실 방지
  function scheduleSync() {
    dirty = true
    syncPending = true
    clearTimeout(syncTimer)
    syncTimer = setTimeout(() => {
      syncPending = false
      if (!editor || !conv) return
      blocks = conv.docToBlocks(editor.getJSON())
      onchange?.()
    }, 250)
  }

  // ── 붙여넣기 정화 ───────────────────────────────────
  function cleanPastedHtml(html: string): string {
    return html
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<(style|script|title)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
      .replace(/<(meta|link)\b[^>]*>/gi, '')
      .replace(/font-family\s*:[^;"]*;?/gi, '')
      .replace(/mso-[^;"]*;?/gi, '')
  }

  /** 표식 코드를 본문으로 변환해 커서 위치에 넣는다. 형식이 맞지 않으면 false(일반 글자 붙여넣기). 처리를 시작했으면 true(사진 올리기는 이어서 비동기) */
  function pasteRcCode(text: string): boolean {
    if (!editor || !conv) return false
    const r = conv.sourceToBlocks(text)
    if (!r.ok) return false
    void finishRcPaste(r.blocks)
    return true
  }

  async function finishRcPaste(parsed: ContentBlock[]) {
    try {
      await runRcPaste(parsed)
    } catch (e) {
      csToast.error(e instanceof Error && e.message ? `코드를 넣지 못했어요. ${e.message}` : '코드를 넣지 못했어요. 다시 시도해주세요.')
    }
  }

  /** 붙여넣은 블록을 본문 노드로 변환하고 코드 안 base64 사진은 이 글의 사진 저장소에 올려 주소로 바꾼다(한 번에 최대 PASTE_DATA_IMAGE_MAX 장). */
  async function convertPastedForInsert(parsed: ContentBlock[]) {
    const c = conv!
    // 일반 사용자 편집기는 글자·서식·사진으로 변환, 관리자(원본 허용)·CMS 편집기는 원본 HTML 을 그대로 두고 유튜브·사진만 살린다
    const admin = allowRawHtml || variant === 'cms'
    const conversion = admin ? c.convertPastedBlocksForAdmin(parsed) : c.convertPastedBlocksForUser(parsed)
    const { dataImages } = conversion
    let content = conversion.content
    let skipped = conversion.skipped
    const rawKept = 'rawKept' in conversion ? conversion.rawKept : 0
    const htmlConverted = 'htmlConverted' in conversion ? conversion.htmlConverted : 0
    if (dataImages.length > 0) {
      uploading += dataImages.length
      const urlByToken: Record<string, string | null> = {}
      for (const im of dataImages) {
        try {
          const bytes = Uint8Array.from(atob(im.base64), (ch) => ch.charCodeAt(0))
          const ext = im.mime === 'image/jpeg' ? 'jpg' : im.mime.slice(6)
          const item = await uploadOne(new File([bytes], `pasted.${ext}`, { type: im.mime }))
          urlByToken[im.token] = item?.url ?? null
        } catch {
          urlByToken[im.token] = null
        } finally {
          uploading -= 1
        }
      }
      const applied = admin ? c.applyUploadedImagesToRawNodes(content, urlByToken) : c.applyUploadedImages(content, urlByToken)
      content = applied.content
      skipped += applied.dropped
    }
    return { content, skipped, rawKept, htmlConverted }
  }

  function pasteNotes(r: { skipped: number; rawKept: number; htmlConverted: number }): string {
    const notes: string[] = []
    if (r.rawKept > 0) notes.push(variant === 'cms' ? '원본 HTML을 그대로 넣었어요. 유튜브는 동영상으로, 코드 안 사진은 저장소에 올려 넣었어요.' : '원본 HTML을 그대로 넣었어요. 크레이지로그 화면에는 작성자(관리자) 권한으로 확장 정화되어 보여요.')
    if (r.htmlConverted > 0) notes.push('원본 HTML의 글자·글자 서식·사진은 넣었고, 배치(그리드·여백 등)는 이 화면에서 지원되지 않아 제외했어요.')
    if (r.skipped > 0) notes.push(`${r.skipped}개 항목은 넣을 수 없어 건너뛰었어요(https 주소가 아닌 사진·유튜브가 아닌 동영상 등).`)
    return notes.join(' ')
  }

  async function runRcPaste(parsed: ContentBlock[]) {
    await Promise.resolve() // 붙여넣기 이벤트가 끝난 뒤에 상태(uploading 등)를 쓰고 문서에 넣는다(이벤트 도중 반응형 상태 쓰기 금지)
    if (!editor || !conv) return
    const r = await convertPastedForInsert(parsed)
    if (!editor) return
    if (r.content.length === 0) {
      csToast.warning('붙여넣은 코드에서 넣을 수 있는 내용이 없어요.')
      return
    }
    insertMedia(r.content) // 업로드를 기다리는 사이 사진 묶음이 선택돼도 덮어쓰지 않는다
    const note = pasteNotes(r)
    if (note) csToast.warning(note)
    else csToast.success('코드를 본문으로 변환했어요.')
  }

  /** 코드 화면(입력칸)에 외부 HTML 코드를 붙여넣으면 표식 없는 원본 그대로 두지 않고, 유튜브는 동영상 블록 · 코드 안 사진은 저장소 주소로 바꿔 표식 코드로 넣는다 */
  function onHtmlSourcePaste(e: ClipboardEvent) {
    if (readonly || !conv) return
    const plain = e.clipboardData?.getData('text/plain') ?? ''
    let parsed: ContentBlock[] | null = null
    if (conv.looksLikeHtmlCode(plain)) {
      parsed = [{ type: 'html', content: plain }]
    } else if (conv.looksLikeRcSource(plain)) {
      // 표식 코드도 안에 iframe(유튜브)·코드 안 base64 사진이 든 원본 블록이 있으면 같은 변환을 거친다 — 그대로 두면 고객 화면에서 영상·사진이 사라진다
      const r = conv.sourceToBlocks(plain)
      const needs = (h: string) => /<iframe|data:image\//i.test(h)
      if (r.ok && r.blocks.some((b) => (b.type === 'html' && needs(b.content)) || (b.type === 'text' && needs(b.html)))) parsed = r.blocks
    }
    if (!parsed) return
    e.preventDefault()
    const ta = e.currentTarget as HTMLTextAreaElement
    void finishSourcePaste(parsed, ta.selectionStart, ta.selectionEnd)
  }

  async function finishSourcePaste(parsed: ContentBlock[], start: number, end: number) {
    const base = htmlSource
    try {
      await Promise.resolve()
      if (!conv) return
      const r = await convertPastedForInsert(parsed)
      if (htmlSource !== base) {
        csToast.warning('붙여넣는 동안 코드가 바뀌어 넣지 못했어요. 다시 붙여넣어주세요.')
        return
      }
      if (r.content.length === 0) {
        csToast.warning('붙여넣은 코드에서 넣을 수 있는 내용이 없어요.')
        return
      }
      const text = conv.blocksToSourceText(conv.docToBlocks({ type: 'doc', content: r.content }))
      const before = base.slice(0, start)
      const after = base.slice(end)
      // 블록 경계에 맞춘다 — 줄 중간이면 줄을 바꾸고, 뒤에 이어지는 글이 있으면 새 글자 블록으로 시작시킨다
      const lead = before && !before.endsWith('\n') ? '\n' : ''
      // 표식 글자를 나눠 적는다 — 붙여 쓰면 개발 서버의 사전 검사가 주석 시작으로 읽어 문법 오류 경고를 낸다
      const tail = after.trim() && !after.trimStart().startsWith('<!' + '--rc:') ? '<!' + '--rc:text-->\n' : ''
      htmlSource = before + lead + text + tail + after
      onHtmlSourceInput()
      const note = pasteNotes(r)
      if (note) csToast.warning(note)
      else csToast.success('코드를 본문으로 변환해 넣었어요.')
    } catch (e) {
      csToast.error(e instanceof Error && e.message ? `코드를 넣지 못했어요. ${e.message}` : '코드를 넣지 못했어요. 다시 시도해주세요.')
    }
  }

  // ── 사진 더블클릭 → 공통 이미지 뷰어(편집 포함) ──────────────
  // 문서 안의 모든 사진묶음의 사진을 문서 순서대로 한 목록으로 뷰어에 넘긴다(썸네일 정렬에 문서 전체 사진이 나열된다).
  // 더블클릭한 사진부터 보이고, 편집 결과는 새 파일로 올려 그 사진 자리(묶음·순번)만 교체한다(캡션·대표 표시·배치 유지).
  type ViewerRef = { pos: number; idx: number }
  let viewer = $state<{ items: MediaViewerItem[]; index: number; refs: ViewerRef[] } | null>(null)

  function onHostDblClick(e: MouseEvent) {
    if (readonly || !editor) return
    const fig = (e.target as HTMLElement | null)?.closest<HTMLElement>('figure.rc-fig')
    if (!fig) return
    const items: MediaViewerItem[] = []
    const refs: ViewerRef[] = []
    let index = 0
    editor.state.doc.descendants((n, p) => {
      if (n.type.name !== 'imageGroup') return true
      const dom = editor?.view.nodeDOM(p)
      const isClicked = dom instanceof HTMLElement && dom.contains(fig)
      ;((n.attrs.images as ImageItem[]) ?? []).forEach((im, k) => {
        if (isClicked && k === (Number(fig.dataset.idx) || 0)) index = items.length
        items.push({ url: im.url, name: im.alt || `사진 ${items.length + 1}` })
        refs.push({ pos: p, idx: k })
      })
      return false
    })
    if (items.length === 0) return
    e.preventDefault()
    viewer = { items, index, refs }
  }

  async function saveEditedImage(i: number, blob: Blob): Promise<boolean> {
    const v = viewer
    if (!v || !editor || readonly) return false
    const ref = v.refs[i]
    const oldUrl = v.items[i]?.url
    if (!ref || !oldUrl) return false
    const up = await uploadOne(new File([blob], 'edited.webp', { type: 'image/webp' }), { edited: true })
    if (!up) return false
    // 업로드하는 사이 문서가 바뀔 수 있어, 같은 자리(없으면 같은 순번·같은 주소)의 사진이 든 묶음을 문서에서 다시 찾는다
    const hit = (n: { type: { name: string }; attrs: Record<string, unknown> } | null) => !!n && n.type.name === 'imageGroup' && (n.attrs.images as ImageItem[])[ref.idx]?.url === oldUrl
    let pos = hit(editor.state.doc.nodeAt(ref.pos)) ? ref.pos : -1
    if (pos < 0) {
      editor.state.doc.descendants((n, p) => {
        if (pos >= 0) return false
        if (hit(n)) { pos = p; return false }
        return true
      })
    }
    const node = pos >= 0 ? editor.state.doc.nodeAt(pos) : null
    if (!node) {
      csToast.error('편집한 사진을 문서에서 찾지 못해 반영하지 못했어요.')
      return false
    }
    const imgs = (node.attrs.images as ImageItem[]).map((im, k) => (k === ref.idx ? { ...im, url: up.url } : im))
    editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, images: imgs }))
    viewer = { ...v, items: v.items.map((it, k) => (k === i ? { ...it, url: up.url } : it)), refs: v.refs.map((r, k) => (k === i ? { ...r, pos } : r)) }
    return true
  }

  // ── 이미지 업로드 ───────────────────────────────────
  // 본문 사진은 가로 1200 기준 — 상품용 1200×900을 그대로 쓰면 세로가 긴 사진이 가로까지 줄어 흐려진다.
  const BODY_IMAGE_MAX = { w: 1200, h: 8000 }
  // 서버 상한(4MB)을 넘으면 크기를 단계적으로 줄인다. WebP를 만들지 못하는 브라우저는 PNG를 돌려줘 용량이 커진다.
  async function resizeBodyImage(file: File) {
    for (const s of [1, 0.8, 0.6, 0.45, 0.3]) {
      const resized = await resizeProductImage(file, {
        largeMax: { w: Math.round(BODY_IMAGE_MAX.w * s), h: Math.round(BODY_IMAGE_MAX.h * s) },
      })
      if (resized.large.size <= SERVER_UPLOAD_MAX_BYTES) return resized
    }
    throw new Error('사진을 4MB 이하로 줄이지 못했어요.')
  }

  /** edited: 편집기가 만든 결과물 — 아래에서 다시 줄이므로 고른 파일용 10MB 검사를 하지 않는다(PNG 대체 시 긴 사진은 10MB를 넘을 수 있음) */
  async function uploadOne(file: File, { edited = false } = {}): Promise<ImageItem | null> {
    if (!file.type.startsWith('image/')) {
      csToast.error('이미지 파일만 넣을 수 있어요.')
      return null
    }
    const typeOk = validateUploadFile(file)
    if (!typeOk.ok) {
      csToast.error(typeOk.error ?? '지원하지 않는 형식이에요.')
      return null
    }
    const sizeOk = edited ? { ok: true, error: undefined } : validateUploadFileSize(file)
    if (!sizeOk.ok) {
      csToast.error(sizeOk.error ?? '파일이 너무 커요.')
      return null
    }
    try {
      const { thumb, large } = await resizeBodyImage(file)
      const fd = new FormData()
      fd.append('product_id', uploadPrefix)
      fd.append('thumb', new File([thumb], 'thumb.webp', { type: 'image/webp' }))
      fd.append('large', new File([large], 'large.webp', { type: 'image/webp' }))
      const res = await fetch('/api/cms/upload', { method: 'POST', body: fd })
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { message?: string }
        csToast.error(err.message ?? '사진 업로드에 실패했어요.')
        return null
      }
      const json = (await res.json()) as { largeUrl: string }
      return { url: json.largeUrl, alt: file.name.replace(/\.[^.]+$/, '') }
    } catch (e) {
      csToast.error(e instanceof Error ? e.message : '사진 업로드에 실패했어요.')
      return null
    }
  }

  const MAX_GROUP_IMAGES = 30
  const UPLOAD_CONCURRENCY = 3

  /** 동시에 최대 3장씩 올리되 결과 순서는 선택한 순서를 유지한다. 일부 실패는 요약으로 알린다. */
  async function uploadMany(files: File[]): Promise<ImageItem[]> {
    uploading += files.length
    const results: (ImageItem | null)[] = new Array(files.length).fill(null)
    let next = 0
    const worker = async () => {
      while (next < files.length) {
        const i = next++
        results[i] = await uploadOne(files[i])
        uploading -= 1
      }
    }
    await Promise.all(Array.from({ length: Math.min(UPLOAD_CONCURRENCY, files.length) }, worker))
    const ok = results.filter((r): r is ImageItem => r !== null)
    if (files.length > 1 && ok.length < files.length) csToast.warning(`${files.length - ok.length}장은 올리지 못했어요.`)
    return ok
  }

  /**
   * 블록 삽입. 사진 묶음·동영상처럼 "노드가 선택된" 상태에서 insertContent를 쓰면 선택된 노드가 덮어써져 사라진다
   * (재현 확인) → 선택된 노드 바로 뒤에 넣는다. pos를 주면 그 위치에 넣는다.
   */
  function insertMedia(content: JSONContent | JSONContent[], pos?: number) {
    if (!editor) return
    const chain = editor.chain().focus()
    if (pos !== undefined) {
      chain.insertContentAt(pos, content).run()
      return
    }
    const sel = editor.state.selection
    if (sel instanceof CellSelection) {
      // 칸을 선택한 상태(칸 선택·표 전체 선택)에서 넣으면 선택 범위가 통째로 바뀌거나 아무 일도 안 일어났다 → 기준 칸의 내용 맨 끝에 이어서 넣는다
      const cell = sel.$anchorCell
      const after = cell.pos + (cell.nodeAfter?.nodeSize ?? 0) - 1
      chain.insertContentAt(after, content).run()
      return
    }
    if (sel instanceof NodeSelection) chain.insertContentAt(sel.to, content).run()
    else chain.insertContent(content).run()
  }

  /** 노드 선택 상태에서 표·이모지·구분선 같은 삽입이 노드를 덮어쓰지 않도록, 선택을 노드 뒤로 옮긴다. */
  function leaveNodeSelection(intoCell = false) {
    if (!editor) return
    const sel = editor.state.selection
    if (sel instanceof NodeSelection) editor.commands.setTextSelection(sel.to)
    else if (intoCell && sel instanceof CellSelection) {
      const cell = sel.$anchorCell
      editor.commands.setTextSelection(cell.pos + (cell.nodeAfter?.nodeSize ?? 0) - 1) // 칸 내용 맨 끝으로 커서 이동
    }
  }

  /** 사진 삽입: group=한 묶음(레이아웃은 도구줄에서 변경) / each=사진마다 별도 묶음(기본 — 블록마다 끌어 옮길 수 있다). pos 생략 시 현재 커서 위치. */
  async function insertImages(files: File[], mode: 'group' | 'each', pos?: number) {
    if (!editor || files.length === 0) return
    let list = files
    if (mode === 'group' && list.length > MAX_GROUP_IMAGES) {
      csToast.warning(`한 묶음에는 사진 ${MAX_GROUP_IMAGES}장까지 넣을 수 있어요. 앞의 ${MAX_GROUP_IMAGES}장만 올립니다.`)
      list = list.slice(0, MAX_GROUP_IMAGES)
    }
    const items = await uploadMany(list)
    if (!editor || items.length === 0) return
    const nodes =
      mode === 'each'
        ? items.map((img) => ({ type: 'imageGroup', attrs: { layout: 'individual', images: [img] } }))
        : [{ type: 'imageGroup', attrs: { layout: 'individual', images: items } }]
    insertMedia(nodes, pos)
  }

  function pickedFiles(e: Event): File[] {
    const input = e.currentTarget as HTMLInputElement
    const files = Array.from(input.files ?? [])
    input.value = ''
    return files
  }

  // ── 이미지 묶음 편집 ────────────────────────────────
  function selectedNode(): { node: import('@tiptap/pm/model').Node; pos: number } | null {
    if (!editor) return null
    const s = editor.state.selection
    return s instanceof NodeSelection ? { node: s.node, pos: s.from } : null
  }

  /** 커서·셀 선택이 표 안에 있는지 (CellSelection 포함) */
  function inTable(): boolean {
    if (!editor) return false
    const anchorPos = editor.state.selection.$anchor
    for (let d = anchorPos.depth; d > 0; d--) if (anchorPos.node(d).type.name === 'table') return true
    return false
  }

  // 실행취소·다시실행 가능 여부 — tick(문서 변경 알림)을 읽어야 변경 때마다 다시 계산된다.
  // (tick 없이 editor.can()만 쓰면 처음 값(불가)에 고정돼 두 버튼이 계속 비활성으로 남았다)
  function canHistory(kind: 'undo' | 'redo'): boolean {
    void tick
    return editor ? editor.can()[kind]() : false
  }

  function canDo(cmd: 'mergeCells' | 'splitCell'): boolean {
    void tick
    return editor ? editor.can()[cmd]() : false
  }

  const ctxKind = $derived.by(() => {
    void tick
    if (!editor || htmlMode) return null // 코드 모드에서는 선택 도구줄을 쓰지 않는다
    const sel = selectedNode()
    if (sel?.node.type.name === 'imageGroup') return 'image'
    if (sel?.node.type.name === 'legacyHtml') return 'legacy'
    if (sel?.node.type.name === 'youtubeEmbed') return 'youtube'
    if (inTable()) return 'table'
    return null
  })

  const groupAttrs = $derived.by(() => {
    void tick
    const sel = selectedNode()
    if (!sel || sel.node.type.name !== 'imageGroup') return null
    return {
      layout: sel.node.attrs.layout as ImageLayout,
      images: (sel.node.attrs.images as ImageItem[]) ?? [],
      width: normalizeImageWidth(sel.node.attrs.width),
      align: normalizeImageAlign(sel.node.attrs.align),
    }
  })

  /** 동영상 폭·정렬 — 사진 묶음과 같은 크기 조절 손잡이를 쓰기 위한 값 */
  const videoAttrs = $derived.by(() => {
    void tick
    const sel = selectedNode()
    if (!sel || sel.node.type.name !== 'youtubeEmbed') return null
    return { width: normalizeImageWidth(sel.node.attrs.width), align: normalizeImageAlign(sel.node.attrs.align) }
  })
  /** 크기 조절 대상(사진 묶음 또는 동영상)의 현재 폭·정렬 */
  /** 표 전체가 선택된 상태(표 전체 선택·모서리 누름·모든 칸 선택)의 표 위치·폭·정렬 — 사진처럼 손잡이로 크기를 조절한다 */
  const tableBox = $derived.by(() => {
    void tick
    if (!editor) return null
    const sel = editor.state.selection
    if (!(sel instanceof CellSelection) || !sel.isRowSelection() || !sel.isColSelection()) return null
    const a = sel.$anchorCell
    for (let d = a.depth; d > 0; d--) {
      const n = a.node(d)
      if (n.type.name === 'table') return { pos: a.before(d), height: normalizeTableHeight(n.attrs.height), width: normalizeImageWidth(n.attrs.width), align: normalizeImageAlign(n.attrs.align === 'left' || n.attrs.align === 'right' || n.attrs.align === 'center' ? n.attrs.align : 'left') }
    }
    return null
  })
  // 크기 조절 대상(사진 묶음·동영상·표)의 현재 폭·정렬
  const sizeAttrs = $derived(groupAttrs ? { width: groupAttrs.width, align: groupAttrs.align, kind: 'image' as const } : videoAttrs ? { ...videoAttrs, kind: 'video' as const } : tableBox ? { width: tableBox.width, align: tableBox.align, kind: 'table' as const } : null)

  /** 크기 조절 대상 노드의 문서 위치 */
  function sizeTargetPos(): number | null {
    const sel = selectedNode()
    if (sel && (sel.node.type.name === 'imageGroup' || sel.node.type.name === 'youtubeEmbed')) return sel.pos
    return tableBox ? tableBox.pos : null
  }

  /** keepFactor: 표 폭이 바뀌어도 칸 안 사진·동영상의 실제 크기(px)가 그대로이도록 그들의 폭(%)에 곱할 배율(= 옛 표 폭 / 새 표 폭) */
  function updateTable(next: { width?: number; align?: ImageAlign; height?: number }, keepFactor?: number) {
    if (!editor || !tableBox) return
    let tr = editor.state.tr
    if (keepFactor && Number.isFinite(keepFactor) && Math.abs(keepFactor - 1) > 0.001) {
      const tableNode = editor.state.doc.nodeAt(tableBox.pos)
      tableNode?.descendants((node, offset) => {
        if (node.type.name !== 'imageGroup' && node.type.name !== 'youtubeEmbed') return true
        const w = normalizeImageWidth(normalizeImageWidth(node.attrs.width) * keepFactor)
        if (w !== normalizeImageWidth(node.attrs.width)) tr = tr.setNodeAttribute(tableBox.pos + 1 + offset, 'width', w)
        return false
      })
    }
    if (next.width !== undefined) tr = tr.setNodeAttribute(tableBox.pos, 'width', next.width)
    if (next.align !== undefined) tr = tr.setNodeAttribute(tableBox.pos, 'align', next.align)
    if (next.height !== undefined) tr = tr.setNodeAttribute(tableBox.pos, 'height', next.height)
    editor.view.dispatch(tr)
    editor.view.focus()
  }

  /** 사진·동영상이 표 칸 안에 있는지 — 이 경우 도구줄에 '칸 선택·표 선택' 을 함께 보여준다 */
  const mediaInCell = $derived.by(() => {
    void tick
    return (ctxKind === 'image' || ctxKind === 'youtube') && currentCellPos() !== null
  })

  /** 표 왼쪽 위 모서리 '표 선택' 손잡이 위치(편집 영역 기준) — 표 안에 커서·선택이 있을 때만 */
  let tableHandle = $state<{ left: number; top: number } | null>(null)
  $effect(() => {
    void tick
    if (readonly || htmlMode || !editor || !canvasWrap || !(ctxKind === 'table' || mediaInCell)) {
      tableHandle = null
      return
    }
    const anchor = editor.state.selection.$anchor
    let tablePos = -1
    for (let d = anchor.depth; d > 0; d--) {
      if (anchor.node(d).type.name === 'table') {
        tablePos = anchor.before(d)
        break
      }
    }
    const dom = tablePos >= 0 ? editor.view.nodeDOM(tablePos) : null
    if (!(dom instanceof HTMLElement)) {
      tableHandle = null
      return
    }
    const r = dom.getBoundingClientRect()
    const w = canvasWrap.getBoundingClientRect()
    const band = visibleBand()
    // 표 윗줄이 화면 밖이면 손잡이도 숨긴다(엉뚱한 자리에 떠 있지 않게)
    if (r.top < band.visTop - 4 || r.top > band.visBottom) {
      tableHandle = null
      return
    }
    tableHandle = { left: Math.max(2, Math.round(r.left - w.left - 10)), top: Math.max(2, Math.round(r.top - w.top - 10)) }
  })

  function updateVideo(next: { width?: number; align?: ImageAlign }) {
    if (!editor || !videoAttrs) return
    editor.chain().focus().updateAttributes('youtubeEmbed', next).run()
  }

  function curIdx(): number {
    const n = groupAttrs?.images.length ?? 0
    const sel = selectedNode()
    const valid = activeImgIdx !== null && sel !== null && activeImgPos === sel.pos && activeImgIdx < n
    return valid ? (activeImgIdx as number) : 0
  }

  function updateGroup(next: { layout?: ImageLayout; images?: ImageItem[]; width?: number; align?: ImageAlign }) {
    if (!editor || !groupAttrs) return
    if (next.images && next.images.length === 0) {
      editor.chain().focus().deleteSelection().run()
      return
    }
    editor.chain().focus().updateAttributes('imageGroup', next).run()
  }

  function setLayout(layout: ImageLayout) {
    updateGroup({ layout })
  }

  /** 대표 이미지는 문서 전체에서 1장만 — 모든 묶음의 isHead를 지우고 대상만 지정(null이면 전부 해제). */
  function setHead(idx: number | null) {
    if (!editor || !groupAttrs) return
    const sel = selectedNode()
    if (!sel) return
    const { state, view } = editor
    const tr = state.tr
    state.doc.descendants((node, pos) => {
      if (node.type.name !== 'imageGroup') return true
      const imgs = (node.attrs.images as ImageItem[]).map((img, i) => {
        const { isHead: _drop, ...rest } = img
        return pos === sel.pos && idx !== null && i === idx ? { ...rest, isHead: true } : rest
      })
      tr.setNodeMarkup(pos, undefined, { ...node.attrs, images: imgs })
      return false
    })
    view.dispatch(tr)
    editor.commands.focus()
  }

  function moveImage(dir: -1 | 1) {
    if (!groupAttrs) return
    const i = curIdx()
    const j = i + dir
    if (j < 0 || j >= groupAttrs.images.length) return
    const imgs = [...groupAttrs.images]
    ;[imgs[i], imgs[j]] = [imgs[j], imgs[i]]
    activeImgIdx = j
    activeImgPos = selectedNode()?.pos ?? null // 위치도 함께 기록해야 curIdx()가 이동한 사진을 계속 따라간다(없으면 0번으로 돌아가 앞으로/뒤로가 한 번밖에 안 먹는다)
    updateGroup({ images: imgs })
  }

  function removeImage() {
    if (!groupAttrs) return
    const i = curIdx()
    activeImgIdx = null
    updateGroup({ images: groupAttrs.images.filter((_, k) => k !== i) })
  }

  /** 바로 다음 블록이 사진 묶음이면 그 정보를, 아니면 null */
  function nextGroupInfo(): { pos: number; node: import('@tiptap/pm/model').Node } | null {
    const sel = selectedNode()
    if (!editor || !sel || sel.node.type.name !== 'imageGroup') return null
    const end = sel.pos + sel.node.nodeSize
    const after = editor.state.doc.resolve(end).nodeAfter
    return after && after.type.name === 'imageGroup' ? { pos: end, node: after } : null
  }

  function canMergeNext(): boolean {
    void tick
    return nextGroupInfo() !== null
  }

  /** 묶음을 사진 한 장씩 별도 묶음(개별사진)으로 나눈다. */
  function splitGroup() {
    const sel = selectedNode()
    if (!editor || !sel || !groupAttrs || groupAttrs.images.length < 2) return
    const nodes = groupAttrs.images.map((img) => ({ type: 'imageGroup', attrs: { layout: 'individual', images: [img], width: groupAttrs.width, align: groupAttrs.align } }))
    editor.chain().focus().insertContentAt({ from: sel.pos, to: sel.pos + sel.node.nodeSize }, nodes).run()
  }

  /** 바로 다음 사진 묶음과 하나로 합친다(배치는 앞 묶음 기준, 대표 이미지는 문서에 1장만 유지). */
  function mergeNext() {
    const sel = selectedNode()
    const nx = nextGroupInfo()
    if (!editor || !sel || !nx || !groupAttrs) return
    const second = (nx.node.attrs.images as ImageItem[]).map((img) => {
      if (!groupAttrs.images.some((i) => i.isHead)) return img
      const { isHead: _drop, ...rest } = img
      return rest
    })
    const images = [...groupAttrs.images, ...second]
    // 상한을 넘기면 일부를 자르지 않고 합치기 자체를 거부한다(잘려 나가는 사진·대표 이미지 유실 방지)
    if (images.length > MAX_GROUP_IMAGES) {
      csToast.warning(`합치면 사진이 ${MAX_GROUP_IMAGES}장을 넘어 합칠 수 없어요.`)
      return
    }
    editor
      .chain()
      .focus()
      .insertContentAt({ from: sel.pos, to: nx.pos + nx.node.nodeSize }, { type: 'imageGroup', attrs: { layout: groupAttrs.layout, images, width: groupAttrs.width, align: groupAttrs.align } })
      .run()
  }

  // ── 사진 묶음 폭 — 끌어서 크기 조절(선택한 묶음 모서리 점) ──────────
  // 사진 크기를 정하는 유일한 방법이다(예전의 '사진 크기·정렬' 시트는 이 기능·서식 도구줄 정렬과 중복·충돌해 제거). 정렬은 서식 도구줄의 정렬 버튼이 맡는다.
  // 정렬에 맞춰 손잡이가 나타난다: 가운데=네 모서리(중심 기준 대칭), 왼쪽=오른쪽 모서리, 오른쪽=왼쪽 모서리.
  // 끄는 동안은 화면 스타일만 바꾸고(문서 변경 없음), 놓을 때 한 번만 문서에 반영한다(되돌리기 한 단계).
  // vy = 손잡이의 세로 위치(편집 영역 기준) — 사진이 화면보다 길어도 손잡이가 보이도록 "지금 화면에 보이는 부분"의 가운데로 잡는다
  let handleBox = $state<{ xL: number; xR: number; yTop: number; yBottom: number } | null>(null)
  let handleDom: HTMLElement | null = null
  // 크기 조절 점 표시 여부 — 이미지 도구줄의 크기 아이콘으로 켜고 끈다(기본 표시, 선택은 이 브라우저에 기억)
  const handlePref = createHandlePref('rc-image-resize-handles')
  let showResizeHandles = $state(true)
  function toggleResizeHandles() {
    showResizeHandles = !showResizeHandles
    handlePref.write(showResizeHandles)
  }
  let resizing = $state<{ side: 'l' | 'r'; align: ImageAlign; rect: DOMRect; pw: number; w: number; dom: HTMLElement; anchor?: 'left' | 'right' } | null>(null)
  // 표 높이 조절(위·아래 가운데 점) — 폭과 따로 진행
  let resizingH = $state<{ edge: 'n' | 's'; rect: DOMRect; h: number; dom: HTMLElement } | null>(null)

  // 화면에서 실제로 보이는 세로 범위 — 위는 상단 서식 도구줄(sticky) 아래, 아래는 화면 끝
  // 편집기를 감싼 "잘라 보이는" 조상(스크롤 상자·overflow 숨김 영역)의 보이는 영역 교집합 — 점·이미지 도구줄은 이 안에 놓아야 가려지지 않는다
  function clipBounds(): ClipBox | null {
    if (!canvasWrap) return null
    const boxes: ClipBox[] = []
    let el: HTMLElement | null = canvasWrap.parentElement
    while (el && el !== document.body && el !== document.documentElement) {
      const cs = getComputedStyle(el)
      if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
        const r = el.getBoundingClientRect()
        boxes.push({ top: r.top + el.clientTop, bottom: r.top + el.clientTop + el.clientHeight, left: r.left + el.clientLeft, right: r.left + el.clientLeft + el.clientWidth })
      }
      el = el.parentElement
    }
    return intersectClipBoxes(boxes)
  }
  function visibleBand() {
    return visibleBandOf(toolbarWrap ? toolbarWrap.getBoundingClientRect().bottom : 0, window.innerHeight, clipBounds())
  }
  const BAR_H = IMAGE_BAR_HEIGHT
  /** 선택 도구줄의 세로 위치(화면 기준) — 계산은 공통 모듈(imageTools) */
  function barPlacement(r: DOMRect): { topV: number; inside: boolean } {
    return barPlacementOf(r, visibleBand(), BAR_H)
  }

  function measureHandleBox(dom: HTMLElement) {
    if (!canvasWrap) return
    handleDom = dom
    const r = dom.getBoundingClientRect()
    const w = canvasWrap.getBoundingClientRect()
    // 묶음이 화면 밖이면 손잡이도 보이지 않는다(가장자리에 엉뚱하게 붙어 있지 않게)
    const span = handleSpanOf(r, visibleBand(), BAR_H)
    if (!span) {
      // 끄는 중에는 점을 지우지 않는다 — 줄이는 순간 묶음이 짧아져 잠깐 보이는 영역 밖으로 계산돼도(스크롤 위치 보정 전), 점이 사라지면 포인터 캡처를 잃어 끌기가 끝나지 않고 점이 복구되지 않았다
      if (!resizing) handleBox = null
      return
    }
    const { yTop, yBottom } = span
    const { xL, xR } = handleSpanXOf(r, window.innerWidth, 14, clipBounds())
    handleBox = { xL: xL - w.left, xR: xR - w.left, yTop: yTop - w.top, yBottom: yBottom - w.top }
  }

  function remeasureHandles() {
    if (resizing || !handleDom || !handleBox || !handleDom.isConnected) return
    measureHandleBox(handleDom)
  }

  $effect(() => {
    void tick
    if (resizing) return
    if (readonly || !editor || !canvasWrap || !sizeAttrs) {
      handleBox = null
      return
    }
    const targetPos = sizeTargetPos()
    const dom = targetPos !== null ? editor.view.nodeDOM(targetPos) : null
    if (dom instanceof HTMLElement) measureHandleBox(dom)
    else handleBox = null
  })

  // 사진이 나중에 로드되거나(lazy) 위쪽 내용 때문에 높이가 바뀌면 선택 도구줄·손잡이 위치가 어긋난다
  // (처음 측정 시점의 사진 높이가 0이라 아래쪽 모서리 손잡이가 위쪽에 붙어 있던 결함). 문서 영역 크기가 바뀔 때마다 다시 계산시킨다.
  $effect(() => {
    if (!editor || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => { tick += 1 })
    ro.observe(editor.view.dom)
    return () => ro.disconnect()
  })

  // 화면이 어느 상자 안에서 스크롤되든(캡처 단계) 손잡이를 지금 보이는 부분에 맞춰 따라오게 한다
  $effect(() => {
    let raf = 0
    const h = () => {
      if (raf) return
      raf = requestAnimationFrame(() => { raf = 0; tick += 1 }) // 도구줄·손잡이 위치 다시 계산(프레임당 1회)
    }
    window.addEventListener('scroll', h, true)
    return () => { window.removeEventListener('scroll', h, true); if (raf) cancelAnimationFrame(raf) }
  })

  function startResize(e: PointerEvent, side: 'l' | 'r', anchor?: 'left' | 'right') {
    if (!editor || !sizeAttrs || e.button !== 0) return
    const targetPos = sizeTargetPos()
    const dom = targetPos !== null ? editor.view.nodeDOM(targetPos) : null
    if (!(dom instanceof HTMLElement)) return
    e.preventDefault()
    e.stopPropagation()
    const rect = dom.getBoundingClientRect()
    const cur = sizeAttrs.width
    resizing = { side, align: sizeAttrs.align, rect, pw: rect.width / (cur / 100), w: cur, dom, anchor: sizeAttrs.align === 'center' ? undefined : anchor }
    ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
    // 점 요소가 아니라 창 전체에서 끝까지 추적한다 — 포인터 캡처를 잃거나 손을 놓은 위치가 점 밖이어도 끌기가 반드시 끝나도록(끝나지 않으면 점이 영영 안 뜸)
    stopWinResize()
    const mv = (ev: PointerEvent) => moveResize(ev)
    const up = () => endResize(true)
    const cancel = () => endResize(false)
    window.addEventListener('pointermove', mv)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
    stopWinResize = () => {
      window.removeEventListener('pointermove', mv)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      stopWinResize = () => {}
    }
  }
  // 표 높이 — 위·아래 가운데 점을 끌어 조절(최소 높이로 저장, 내용이 더 크면 내용만큼 유지)
  function startResizeH(e: PointerEvent, edge: 'n' | 's') {
    if (!editor || !tableBox || e.button !== 0) return
    const dom = editor.view.nodeDOM(tableBox.pos)
    if (!(dom instanceof HTMLElement)) return
    e.preventDefault()
    e.stopPropagation()
    const rect = dom.getBoundingClientRect()
    resizingH = { edge, rect, h: Math.round(rect.height), dom }
    ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
    stopWinResize()
    const mv = (ev: PointerEvent) => moveResizeH(ev)
    const up = () => endResizeH(true)
    const cancel = () => endResizeH(false)
    window.addEventListener('pointermove', mv)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
    stopWinResize = () => {
      window.removeEventListener('pointermove', mv)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      stopWinResize = () => {}
    }
  }
  function moveResizeH(e: PointerEvent) {
    const r = resizingH
    if (!r) return
    const raw = r.edge === 's' ? e.clientY - r.rect.top : r.rect.bottom - e.clientY
    const h = normalizeTableHeight(Math.max(raw, TABLE_HEIGHT_MIN))
    resizingH = { ...r, h }
    r.dom.style.setProperty('--rc-table-h', `${h}px`)
    measureHandleBox(r.dom)
  }
  function endResizeH(commit: boolean) {
    const r = resizingH
    if (!r) return
    resizingH = null
    stopWinResize()
    if (commit && tableBox && r.h !== tableBox.height) updateTable({ height: r.h })
    else r.dom.style.removeProperty('--rc-table-h')
    if (!commit) tick += 1
  }
  let stopWinResize: () => void = () => {}
  $effect(() => () => stopWinResize())
  // 안전장치: 끄는 도중 선택이 풀리거나 사진 이외로 바뀌면(문서 변경 등) 끌기 상태를 남겨 두지 않고 취소한다
  $effect(() => {
    if (resizing && !sizeAttrs) endResize(false)
    if (resizingH && !tableBox) endResizeH(false)
  })
  function moveResize(e: PointerEvent) {
    const r = resizing
    if (!r) return
    const ext = r.anchor === 'left' ? e.clientX - r.rect.left : r.anchor === 'right' ? r.rect.right - e.clientX : pointerExtent(r.align, false, e.clientX, r.rect)
    const raw = ext / r.pw
    const w = normalizeImageWidth(raw * 100)
    resizing = { ...r, w }
    r.dom.style.width = `${w}%`
    if (r.anchor) { r.dom.style.marginLeft = r.anchor === 'left' ? '0' : 'auto'; r.dom.style.marginRight = r.anchor === 'right' ? '0' : 'auto' }
    measureHandleBox(r.dom)
  }
  function endResize(commit: boolean) {
    const r = resizing
    if (!r) return
    resizing = null
    stopWinResize()
    if (commit && r.w !== sizeAttrs?.width) { if (sizeAttrs?.kind === 'video') updateVideo({ width: r.w }); else if (sizeAttrs?.kind === 'table') updateTable({ width: r.w, ...(r.anchor === 'left' ? { align: 'left' as const } : r.anchor === 'right' ? { align: 'right' as const } : {}) }, r.rect.width / (r.pw * (r.w / 100))); else updateGroup({ width: r.w }) }
    else { r.dom.style.width = ''; if (r.anchor) { r.dom.style.marginLeft = ''; r.dom.style.marginRight = '' } }   // 변경 없음/취소 → 문서 값으로 복구(다시 그려질 때 스타일 재적용)
    if (!commit) tick += 1
  }

  // 서식 도구줄의 정렬 버튼: 사진 묶음이 선택돼 있으면 묶음 정렬(왼쪽·가운데·오른쪽)로, 아니면 글 정렬로 동작한다.
  // (글 정렬 명령은 사진 묶음 노드에 적용되지 않아 사진이 선택된 상태에서는 아무 일도 일어나지 않았다)
  function alignActive(v: string): boolean {
    if (sizeAttrs) return v !== 'justify' && sizeAttrs.align === v
    return act('paragraph', { textAlign: v }) || act('heading', { textAlign: v })
  }
  function applyAlign(v: string) {
    if (!editor) return
    if (sizeAttrs) {
      if (v === 'justify') return // 사진·동영상에는 양쪽 정렬이 없다
      if (sizeAttrs.kind === 'video') updateVideo({ align: v as ImageAlign })
      else if (sizeAttrs.kind === 'table') updateTable({ align: v as ImageAlign })
      else setImgAlign(v as ImageAlign)
      return
    }
    editor.chain().focus().setTextAlign(v).run()
  }

  function setImgAlign(a: ImageAlign) {
    updateGroup({ align: a })
  }

  function applyAlt() {
    if (!groupAttrs) return
    const i = curIdx()
    const imgs = groupAttrs.images.map((img, k) => (k === i ? { ...img, alt: altText.trim() } : img))
    updateGroup({ images: imgs })
    sheet = null
  }

  async function addToGroup(files: File[]) {
    if (!groupAttrs || files.length === 0) return
    const room = MAX_GROUP_IMAGES - groupAttrs.images.length
    if (room <= 0) {
      csToast.warning(`한 묶음에는 사진 ${MAX_GROUP_IMAGES}장까지 넣을 수 있어요.`)
      return
    }
    if (files.length > room) csToast.warning(`${room}장만 더 넣을 수 있어요. 앞의 ${room}장만 올립니다.`)
    const items = await uploadMany(files.slice(0, room))
    if (items.length === 0) return
    updateGroup({ images: [...groupAttrs.images, ...items] })
  }

  // ── 사진 끌어서 순서 변경 ────────────────────────────
  // 이미 선택된 묶음의 사진을 끌면 순서가 바뀐다(처음 클릭은 선택만). 노드 자체 드래그(PM)와 겹치지 않게 pointerdown을 가로챈다.
  interface ImgDrag {
    /** 끌기를 시작한 묶음 노드(위치는 문서가 바뀌면 밀리므로 노드 동일성으로 비교한다) */
    node: import('@tiptap/pm/model').Node
    from: number
    to: number
    startX: number
    startY: number
    moved: boolean
    figs: HTMLElement[]
    strip: HTMLElement | null
  }
  let imgDrag: ImgDrag | null = null
  const DRAG_THRESHOLD = 6

  function clearDragMarks() {
    host?.querySelectorAll('.rc-fig-dragging, .rc-fig-drop').forEach((el) => el.classList.remove('rc-fig-dragging', 'rc-fig-drop'))
  }

  function nearestFigIndex(d: ImgDrag, x: number, y: number): number {
    let best = d.to
    let bestDist = Infinity
    d.figs.forEach((fig, i) => {
      const r = fig.getBoundingClientRect()
      const dist = Math.hypot(x - (r.left + r.width / 2), y - (r.top + r.height / 2))
      if (dist < bestDist) {
        bestDist = dist
        best = i
      }
    })
    return best
  }

  function onImgDragMove(e: PointerEvent) {
    const d = imgDrag
    if (!d) return
    if (!d.moved) {
      if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < DRAG_THRESHOLD) return
      d.moved = true
      d.figs[d.from]?.classList.add('rc-fig-dragging')
    }
    // 슬라이드 가로 스트립: 가장자리에 가까우면 자동 스크롤
    if (d.strip) {
      const r = d.strip.getBoundingClientRect()
      if (e.clientX < r.left + 40) d.strip.scrollLeft -= 14
      else if (e.clientX > r.right - 40) d.strip.scrollLeft += 14
    }
    const to = nearestFigIndex(d, e.clientX, e.clientY)
    if (to !== d.to || d.moved) {
      d.figs.forEach((f) => f.classList.remove('rc-fig-drop'))
      d.to = to
      if (to !== d.from) d.figs[to]?.classList.add('rc-fig-drop')
    }
  }

  function endImgDrag(commit: boolean) {
    const d = imgDrag
    imgDrag = null
    window.removeEventListener('pointermove', onImgDragMove)
    window.removeEventListener('pointerup', onImgDragUp)
    window.removeEventListener('pointercancel', onImgDragCancel)
    clearDragMarks()
    if (!d || !commit || !d.moved || d.to === d.from || !editor || readonly) return
    // 끄는 사이 문서가 바뀔 수 있다(다른 업로드 완료 등) → 위치·선택에 의존하지 않고, 시작한 묶음 노드를 문서에서 다시 찾는다.
    // 노드가 그대로면 위치가 밀렸어도 정상 반영하고, 그 묶음이 사라졌거나 내용이 바뀌었으면 반영하지 않는다.
    let pos = -1
    editor.state.doc.descendants((n, p) => {
      if (pos < 0 && n === d.node) pos = p
      return pos < 0
    })
    if (pos < 0) return
    const imgs = [...(d.node.attrs.images as ImageItem[])]
    const [moved] = imgs.splice(d.from, 1)
    imgs.splice(d.to, 0, moved)
    editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...d.node.attrs, images: imgs }))
    activeImgIdx = d.to
    activeImgPos = pos
  }
  function onImgDragUp() {
    endImgDrag(true)
  }
  function onImgDragCancel() {
    endImgDrag(false)
  }

  /** 편집 중에는 링크 걸린 사진을 눌러도 이동하지 않는다(선택만) */
  function onHostClick(e: MouseEvent) {
    if ((e.target as HTMLElement | null)?.closest('figure.rc-fig a')) e.preventDefault()
  }

  function onHostPointerDown(e: PointerEvent) {
    if (readonly || !editor || e.button !== 0 || imgDrag) return // 읽기 전용에서는 묶음 안 사진 순서 끌기도 막는다
    const fig = (e.target as HTMLElement | null)?.closest<HTMLElement>('figure.rc-fig')
    const sel = selectedNode()
    if (!fig || !sel || sel.node.type.name !== 'imageGroup') return
    const dom = editor.view.nodeDOM(sel.pos)
    if (!(dom instanceof HTMLElement) || !dom.contains(fig)) return
    if ((sel.node.attrs.images as ImageItem[]).length < 2) return
    // 개별사진(세로로 나열) 묶음은 사진 끌기가 아니라 블록 통째 이동(PM 드래그)을 쓴다 — 가로채면 묶음을 위아래로 옮길 수 없다(2026-12-18)
    if (sel.node.attrs.layout === 'individual') return
    e.preventDefault() // PM의 노드 통째 드래그가 시작되지 않게(이미 선택된 묶음 안에서만 가로챔)
    const idx = Number(fig.dataset.idx)
    activeImgIdx = idx
    activeImgPos = sel.pos
    imgDrag = {
      node: sel.node,
      from: idx,
      to: idx,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
      figs: Array.from(dom.querySelectorAll<HTMLElement>('figure.rc-fig')),
      strip: sel.node.attrs.layout === 'slide' ? dom : null,
    }
    window.addEventListener('pointermove', onImgDragMove)
    window.addEventListener('pointerup', onImgDragUp)
    window.addEventListener('pointercancel', onImgDragCancel)
  }

  // ── 원본 보존 블록 ──────────────────────────────────
  function openLegacy(mode: 'edit' | 'convert') {
    const sel = selectedNode()
    if (!sel || sel.node.type.name !== 'legacyHtml' || !conv) return
    const original = String(sel.node.attrs.html ?? '')
    // 편집 창에서는 긴 base64 사진 주소를 짧은 표시로 접어 보여주고, 적용할 때 원래대로 되돌린다
    const folded = mode === 'edit' ? conv.foldDataImages(original) : { text: original, map: {} as Record<string, string> }
    const html = mode === 'edit' ? folded.text : original
    legacyDlg = {
      mode,
      foldMap: folded.map,
      html,
      from: sel.pos,
      nodeSize: sel.node.nodeSize,
      attrs: { ...sel.node.attrs },
      preview: mode === 'convert' ? conv.previewLegacyConvert(original) : undefined,
      ack: false,
    }
  }

  /** 다이얼로그 닫기 */
  function closeLegacyDialog() {
    legacyDlg = null
  }

  function applyLegacyEdit() {
    if (!editor || !conv || !legacyDlg) return
    const { from, attrs, foldMap } = legacyDlg
    const map = foldMap ?? {}
    const html = conv.expandDataImages(legacyDlg.html, map)
    const unmatched = conv.countUnmatchedFoldTokens(html, map)
    if (unmatched > 0) csToast.warning(`접어 둔 사진 표시(rc-img:N) ${unmatched}곳이 원본과 맞지 않아 그대로 저장했어요. 사진이 보이지 않으면 표시를 원래대로 고쳐주세요.`)
    editor
      .chain()
      .focus()
      .command(({ tr }) => {
        tr.setNodeMarkup(from, undefined, { ...attrs, html })
        return true
      })
      .run()
    legacyDlg = null
  }

  async function applyLegacyConvert() {
    if (!editor || !conv || !legacyDlg?.preview) return
    const { from, nodeSize, preview, attrs } = legacyDlg
    if ((!preview.textMatches || preview.lostMedia > 0) && !legacyDlg.ack) return
    const blockId = String(attrs.id ?? '')
    let content = preview.content
    let dropped = 0
    legacyDlg = null
    if (preview.dataImages.length > 0) {
      // 코드 안에 직접 들어 있는 사진(data:)은 이 글의 사진 저장소에 올린 뒤 그 주소로 바꿔 넣는다
      // 올리는 동안은 편집을 잠가 위치가 바뀌지 않게 한다(올려둔 사진이 글에 못 쓰이고 남는 일 방지)
      const ed = editor
      ed.setEditable(false)
      uploading += preview.dataImages.length
      const urlByToken: Record<string, string | null> = {}
      try {
        for (const im of preview.dataImages) {
          try {
            const bytes = Uint8Array.from(atob(im.base64), (ch) => ch.charCodeAt(0))
            const ext = im.mime === 'image/jpeg' ? 'jpg' : im.mime.slice(6)
            const item = await uploadOne(new File([bytes], `converted.${ext}`, { type: im.mime }))
            urlByToken[im.token] = item?.url ?? null
          } catch {
            urlByToken[im.token] = null
          } finally {
            uploading -= 1
          }
        }
      } finally {
        ed.setEditable(!readonly)
      }
      const applied = conv.applyUploadedImages(content, urlByToken)
      content = applied.content
      dropped = applied.dropped
    }
    if (!editor) return
    // 같은 블록(id 일치)을 다시 찾아 바꾼다 — 위치가 바뀌었어도 다른 블록을 덮어쓰지 않는다
    let target = { pos: from, size: nodeSize }
    let found = false
    editor.state.doc.descendants((n, pos) => {
      if (found) return false
      if (n.type.name === 'legacyHtml' && String(n.attrs.id ?? '') === blockId) {
        target = { pos, size: n.nodeSize }
        found = true
        return false
      }
      return true
    })
    if (!found) {
      csToast.warning('변환하는 동안 원본 블록이 사라져 적용하지 못했어요.')
      return
    }
    editor.chain().focus().insertContentAt({ from: target.pos, to: target.pos + target.size }, content).run()
    if (dropped > 0) csToast.warning(`사진 ${dropped}개를 올리지 못해 건너뛰었어요.`)
  }

  // ── 툴바 상태·명령 ──────────────────────────────────
  function act(name: string, attrs?: Record<string, unknown>): boolean {
    void tick
    return editor?.isActive(name, attrs) ?? false
  }

  function curSize(): number {
    void tick
    const v = editor?.getAttributes('textStyle').fontSize as string | undefined
    const n = v ? parseInt(v, 10) : NaN
    return Number.isFinite(n) ? n : DEFAULT_SIZE
  }

  function curFamilyLabel(): string {
    void tick
    const v = (editor?.getAttributes('textStyle').fontFamily as string | undefined) ?? ''
    return FONTS.find((f) => f.value === v)?.label ?? (v ? '사용자 서체' : '기본 서체')
  }

  function curParaLabel(): string {
    void tick
    if (!editor) return '본문'
    if (editor.isActive('heading', { level: 1 })) return '제목1'
    if (editor.isActive('heading', { level: 2 })) return '제목2'
    if (editor.isActive('heading', { level: 3 })) return '제목3'
    if (editor.isActive('blockquote')) return '인용'
    return '본문'
  }

  function applySize(px: number) {
    const v = Math.max(8, Math.min(72, Math.round(px)))
    editor?.chain().focus().setFontSize(`${v}px`).run()
  }

  function applyFont(value: string) {
    if (!editor) return
    if (value) editor.chain().focus().setFontFamily(value).run()
    else editor.chain().focus().unsetFontFamily().run()
    sheet = null
  }

  function applyColor(c: string | null, kind: 'color' | 'bg') {
    if (!editor) return
    const chain = editor.chain().focus()
    if (kind === 'color') (c ? chain.setColor(c) : chain.unsetColor()).run()
    else (c ? chain.setBackgroundColor(c) : chain.unsetBackgroundColor()).run()
    sheet = null
  }

  /** 커서가 있는 표의 모든 셀을 한 번에 선택한다(셀 배경색·병합 등을 표 전체에 적용할 때) */
  function selectWholeTable() {
    if (!editor) return
    const anchor = editor.state.selection.$anchor
    for (let d = anchor.depth; d > 0; d--) {
      const table = anchor.node(d)
      if (table.type.name !== 'table') continue
      const start = anchor.start(d)
      const map = TableMap.get(table)
      const first = start + map.map[0]
      const last = start + map.map[map.map.length - 1]
      editor.view.dispatch(editor.state.tr.setSelection(CellSelection.create(editor.state.doc, first, last)))
      editor.view.focus()
      return
    }
  }

  /** 선택(커서·사진·동영상·칸 선택)이 들어 있는 표 칸의 위치. 표 밖이면 null */
  function currentCellPos(): number | null {
    if (!editor) return null
    const sel = editor.state.selection
    if (sel instanceof CellSelection) return sel.$anchorCell.pos
    const from = sel.$from
    for (let d = from.depth; d > 0; d--) {
      const t = from.node(d).type.name
      if (t === 'tableCell' || t === 'tableHeader') return from.before(d)
    }
    return null
  }

  /** 사진·글에 가려진 칸도 한 번에 잡는다 — 지금 칸 하나를 칸 선택으로 만든다(배경색·병합·삭제 도구가 이 칸에 적용) */
  function selectCurrentCell() {
    if (!editor) return
    const pos = currentCellPos()
    if (pos === null) return
    editor.view.dispatch(editor.state.tr.setSelection(CellSelection.create(editor.state.doc, pos)))
    editor.view.focus()
  }

  /** 선택한 셀(여러 셀 선택·커서가 있는 셀)의 배경색을 바꾼다. null 이면 배경색을 없앤다 */
  /** 칸 세로 정렬(위·가운데·아래) — 선택한 칸·표 전체에 적용. 같은 값을 다시 누르면 해제 */
  function cellVAlign(): 'top' | 'middle' | 'bottom' | null {
    void tick
    if (!editor) return null
    const sel = editor.state.selection
    const cell = sel instanceof CellSelection ? sel.$anchorCell.nodeAfter : (() => { for (let d = sel.$from.depth; d > 0; d--) { const n = sel.$from.node(d); if (n.type.name === 'tableCell' || n.type.name === 'tableHeader') return n } return null })()
    const v = cell?.attrs.verticalAlign
    return v === 'top' || v === 'middle' || v === 'bottom' ? v : null
  }
  function applyCellVAlign(v: 'top' | 'middle' | 'bottom') {
    if (!editor) return
    editor.chain().focus().setCellAttribute('verticalAlign', cellVAlign() === v ? null : v).run()
  }
  function applyCellBg(c: string | null) {
    if (!editor) return
    editor.chain().focus().setCellAttribute('backgroundColor', c).run()
    sheet = null
  }

  function setPara(kind: 'p' | 'h2' | 'h3' | 'quote') {
    if (!editor) return
    const c = editor.chain().focus()
    if (kind === 'p') {
      if (editor.isActive('blockquote')) c.lift('blockquote').setParagraph().run()
      else c.setParagraph().run()
    } else if (kind === 'quote') c.toggleBlockquote().run()
    else c.toggleHeading({ level: kind === 'h2' ? 2 : 3 }).run()
    sheet = null
  }

  function indent(dir: 1 | -1) {
    if (!editor) return
    const c = editor.chain().focus()
    if (editor.isActive('listItem')) (dir === 1 ? c.sinkListItem('listItem') : c.liftListItem('listItem')).run()
    else (dir === 1 ? c.indentBlock() : c.outdentBlock()).run()
  }

  function clearFormat() {
    editor?.chain().focus().unsetAllMarks().clearNodes().unsetTextAlign().run()
    sheet = null
  }

  /**
   * 입력한 주소를 저장할 링크로 바꾼다. 알아볼 수 없는 값은 null — 앞에 https:// 만 붙여
   * 엉뚱한 곳으로 가는 링크(/products/abc → https://products/abc)가 저장되지 않게 한다.
   */
  function normalizeUrl(raw: string): string | null {
    const v = raw.trim()
    if (!v || /\s/.test(v) || v.startsWith('/')) return null
    if (/^mailto:[^@]+@[^@]+$/i.test(v) || /^tel:\+?[\d-]+$/i.test(v)) return v
    if (/^[^@/:?#]+@[^@/:?#]+\.[^@/:?#]+$/.test(v)) return `mailto:${v}`
    if (/^\+?\d[\d-]{5,}\d$/.test(v)) return `tel:${v}`
    const hostPort = /^[^/:?#@]+\.[^/:?#@]+:\d+([/?#]|$)/.test(v)
    const hasScheme = !hostPort && /^[a-z][a-z0-9+.-]*:/i.test(v)
    if (hasScheme && !/^https?:\/\/[^/]/i.test(v)) return null
    const href = hasScheme ? v : `https://${v}`
    try {
      const url = new URL(href)
      if (url.username || url.password) return null
      return /[^.]\.[^.]/.test(url.hostname) || url.hostname === 'localhost' ? href : null
    } catch {
      return null
    }
  }

  function applyLink() {
    if (!editor) return
    const href = normalizeUrl(linkUrl)
    if (!href) {
      csToast.warning('http://, https://, mailto:, tel: 형식의 주소를 입력해주세요.')
      return
    }
    // 사진은 글자가 아니라 링크 서식을 입힐 수 없다 — 사진 정보에 주소를 넣는다
    if (groupAttrs) {
      setImageHref(href)
    } else if (editor.state.selection.empty && !editor.isActive('link')) {
      editor.chain().focus().insertContent({ type: 'text', text: href, marks: [{ type: 'link', attrs: { href } }] }).run()
    } else {
      linkChain().setLink({ href }).run()
      setRangeImageHref(href)
    }
    sheet = null
  }

  function removeLink() {
    if (groupAttrs) setImageHref('')
    else {
      linkChain()?.unsetLink().run()
      setRangeImageHref('')
    }
    sheet = null
  }

  /** 커서만 둔 링크는 링크 전체로 넓힌다. 표 칸 여러 개를 고른 상태는 넓히면 한 칸만 남으므로 그대로 둔다 */
  function linkChain() {
    const chain = editor!.chain().focus()
    return editor!.state.selection.ranges.length > 1 ? chain : chain.extendMarkRange('link')
  }

  function withHref(img: ImageItem, href: string): ImageItem {
    const rest = { ...img }
    delete rest.href
    return href ? { ...rest, href } : rest
  }

  /** 선택한 묶음의 현재 사진 한 장에 링크를 걸거나(href) 푼다(빈 문자열) */
  function setImageHref(href: string) {
    if (!groupAttrs) return
    const i = curIdx()
    updateGroup({ images: groupAttrs.images.map((img, k) => (k === i ? withHref(img, href) : img)) })
  }

  /** 선택 범위에 통째로 든 사진 묶음 — 표 칸 여러 개를 고르면 범위도 칸마다 하나씩 생긴다 */
  function rangeImageGroups() {
    const found: { pos: number; attrs: Record<string, unknown>; images: ImageItem[] }[] = []
    if (!editor) return found
    const { selection, doc } = editor.state
    for (const range of selection.ranges) {
      const from = range.$from.pos
      const to = range.$to.pos
      if (from === to) continue
      doc.nodesBetween(from, to, (node, pos) => {
        if (node.type.name !== 'imageGroup' || pos < from || pos + node.nodeSize > to) return true
        found.push({ pos, attrs: node.attrs, images: node.attrs.images as ImageItem[] })
        return false
      })
    }
    return found
  }

  /** 글자와 함께(또는 사진만) 끌어 선택한 범위의 사진에도 같은 링크를 걸거나 푼다 */
  function setRangeImageHref(href: string) {
    if (!editor) return
    const tr = editor.state.tr
    for (const { pos, attrs, images } of rangeImageGroups()) {
      tr.setNodeMarkup(pos, undefined, { ...attrs, images: images.map((img) => withHref(img, href)) })
    }
    if (tr.docChanged) editor.view.dispatch(tr)
  }

  function rangeImageHref(): string {
    return rangeImageGroups().flatMap((g) => g.images).find((img) => img.href)?.href ?? ''
  }

  /** 링크 버튼·주소칸에 보여줄 현재 선택의 주소 */
  function currentLinkHref(): string {
    if (groupAttrs) return groupAttrs.images[curIdx()]?.href ?? ''
    void tick
    return (editor?.getAttributes('link').href as string | undefined) || rangeImageHref()
  }

  const linkOn = $derived.by(() => {
    if (groupAttrs) return !!groupAttrs.images[curIdx()]?.href
    void tick
    return act('link') || !!rangeImageHref()
  })

  function applyVideo() {
    if (!editor) return
    const id = videoId
    if (!id) return
    const raw = videoUrl.trim()
    // 퍼가기 코드(<iframe …>)를 붙인 경우 코드 전체가 아니라 대표 주소를 저장한다
    insertMedia({ type: 'youtubeEmbed', attrs: { videoId: id, url: raw.startsWith('<') ? `https://www.youtube.com/watch?v=${id}` : raw } })
    videoUrl = ''
    sheet = null
  }

  function applyTable() {
    const rows = Math.max(1, Math.min(10, Math.round(tableRows) || 3))
    const cols = Math.max(1, Math.min(6, Math.round(tableCols) || 3))
    leaveNodeSelection()
    editor?.chain().focus().insertTable({ rows, cols, withHeaderRow: true }).run()
    sheet = null
  }

  function openSheet(name: string, e?: Event) {
    if (sheet === name) {
      sheet = null
      return
    }
    if (name === 'link' && editor) {
      // 동영상·원본 보존 블록에는 링크를 담을 곳이 없다 — 말없이 버리지 않고 알려준다
      if (ctxKind === 'youtube' || ctxKind === 'legacy') {
        sheet = null
        csToast.warning(ctxKind === 'youtube' ? '동영상에는 링크를 넣을 수 없어요.' : "원본 보존 영역은 '원본 HTML 편집'에서 링크를 넣어주세요.")
        return
      }
      linkUrl = currentLinkHref()
    }
    if (name === 'alt' && groupAttrs) altText = groupAttrs.images[curIdx()]?.alt ?? ''
    if (e) {
      // 눌린 버튼 바로 아래(공간이 없으면 위)에 띄운다 — 툴바가 2줄이어도 첫 줄을 덮지 않는다
      const btn = (e.currentTarget as HTMLElement).getBoundingClientRect()
      const SHEET_W = name === 'video' ? 360 : 260
      const SHEET_H = name === 'video' ? 440 : 340
      sheetX = Math.max(8, Math.min(btn.left, window.innerWidth - SHEET_W - 8))
      sheetY = btn.bottom + 4 + SHEET_H > window.innerHeight ? Math.max(8, btn.top - SHEET_H - 4) : btn.bottom + 4
    }
    sheet = name
  }

  function onWindowPointerDown(e: PointerEvent) {
    if (!sheet) return
    const t = e.target as HTMLElement | null
    if (t?.closest('.rc-sheet, [data-sheet-btn]')) return
    sheet = null
  }

  function onKeyDownWindow(e: KeyboardEvent) {
    if (e.key === 'Escape' && sheet) sheet = null
    if (e.key === 'Escape' && legacyDlg) closeLegacyDialog()
    if (e.key === 'Escape' && imgDrag) endImgDrag(false)
  }

  /** 툴바 클릭이 에디터 포커스·선택을 빼앗지 않게 한다(입력 요소는 제외). */
  function keepSelection(e: Event) {
    const t = e.target as HTMLElement | null
    if (t && t.closest('input, textarea, select')) return
    e.preventDefault()
  }

  // ── 이미지 활성 표시(편집 DOM에 클래스 부여) ─────────
  $effect(() => {
    void tick
    void activeImgIdx
    if (!host) return
    host.querySelectorAll('.rc-fig-active').forEach((el) => el.classList.remove('rc-fig-active'))
    if (ctxKind !== 'image' || !editor) return
    const sel = selectedNode()
    if (!sel) return
    const dom = editor.view.nodeDOM(sel.pos)
    if (dom instanceof HTMLElement) {
      const fig = dom.querySelector<HTMLElement>(`.rc-fig[data-idx="${curIdx()}"]`)
      fig?.classList.add('rc-fig-active')
      // 슬라이드는 가로 스트립이라 앞으로/뒤로로 옮긴 사진이 화면 밖일 수 있다 → 그 사진이 보이게 스크롤(바뀔 때만)
      const key = `${sel.pos}:${curIdx()}`
      if (fig && groupAttrs?.layout === 'slide' && key !== lastScrollKey) fig.scrollIntoView?.({ block: 'nearest', inline: 'center' })
      lastScrollKey = key
    }
  })

  $effect(() => {
    if (ctxKind !== 'image') activeImgIdx = null
  })

  // 도구줄 폭이 바뀌면(선택 종류·묶음 구성에 따라 버튼 수가 달라질 때) 가로 위치를 다시 계산한다
  $effect(() => {
    const el = ctxEl
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => { tick += 1 })
    ro.observe(el)
    return () => ro.disconnect()
  })

  // 선택 도구줄은 편집 영역을 밀어내지 않도록 선택한 항목 근처에 떠 있게 한다(밀리면 표·사진 드래그 선택이 끊긴다).
  $effect(() => {
    void tick
    if (!ctxKind || !editor || !canvasWrap) return
    let anchor: HTMLElement | null = null
    if (ctxKind === 'table') {
      const node = editor.view.domAtPos(editor.state.selection.$anchor.pos).node
      const el = node instanceof HTMLElement ? node : node.parentElement
      anchor = el?.closest<HTMLElement>('.tableWrapper') ?? el?.closest<HTMLElement>('table') ?? null
    } else {
      const sel = selectedNode()
      const dom = sel ? editor.view.nodeDOM(sel.pos) : null
      anchor = dom instanceof HTMLElement ? dom : null
    }
    if (!anchor) return
    const r = anchor.getBoundingClientRect()
    const w = canvasWrap.getBoundingClientRect()
    const top = barPlacement(r).topV - w.top
    // 가로: 대상 왼쪽 끝에 맞추되 보이는 영역(창∩스크롤 상자) 오른쪽을 넘지 않게 당긴다 — 오른쪽 정렬한 작은 이미지에서 도구줄이 화면 밖으로 나가던 문제
    const clip = clipBounds()
    const bounds = { left: Math.max(0, clip ? clip.left : 0), right: Math.min(window.innerWidth, clip ? clip.right : Infinity) }
    const barW = ctxEl ? ctxEl.offsetWidth : 0
    const left = Math.max(8, barLeftOf(r.left, barW, bounds) - w.left)
    ctxStyle = `top: ${Math.round(top)}px; left: ${Math.round(left)}px`
  })

  // ── 요소 위·아래 이동 ───────────────────────────────
  /** 오른쪽에 이동 버튼을 붙이는 요소 — 글(문단·제목·목록)에는 붙이지 않는다 */
  const MOVABLE = new Set(['imageGroup', 'youtubeEmbed', 'table', 'horizontalRule', 'legacyHtml'])
  const MOVE_BTN = 24
  const MOVE_H = MOVE_BTN * 2 + 2
  let moveRails = $state<{ pos: number; top: number; left: number; up: boolean; down: boolean }[]>([])

  $effect(() => {
    void tick
    if (readonly || htmlMode || resizing || !editor || !canvasWrap) {
      moveRails = []
      return
    }
    const w = canvasWrap.getBoundingClientRect()
    const { visTop, visBottom } = visibleBand()
    const doc = editor.state.doc
    // 맨 끝의 빈 줄들은 건너뛴다 — 그 뒤로 옮겨 봐야 달라지는 것이 없다
    let lastIdx = doc.childCount - 1
    while (lastIdx >= 0 && doc.child(lastIdx).type.name === 'paragraph' && doc.child(lastIdx).childCount === 0) lastIdx -= 1
    const next: typeof moveRails = []
    let floor = 0
    doc.forEach((node, pos, index) => {
      if (!MOVABLE.has(node.type.name)) return
      const dom = editor!.view.nodeDOM(pos)
      if (!(dom instanceof HTMLElement)) return
      const r = (node.type.name === 'table' ? (dom.querySelector('table') ?? dom) : dom).getBoundingClientRect()
      // 긴 요소는 화면에 보이는 부분의 가운데에 둔다(위에 뜨는 선택 도구줄에 가리지 않는다)
      const vt = Math.max(r.top, visTop)
      const vb = Math.min(r.bottom, visBottom)
      const mid = vt < vb ? (vt + vb) / 2 : (r.top + r.bottom) / 2
      const top = Math.max(mid - MOVE_H / 2 - w.top, floor)
      floor = top + MOVE_H + 2
      const left = Math.max(0, Math.min(r.right - w.left + 8, w.width - MOVE_BTN - 4))
      next.push({ pos, top: Math.round(top), left: Math.round(left), up: index > 0, down: index < lastIdx })
    })
    moveRails = next
  })

  /** pos 의 최상위 요소를 바로 옆 블록과 자리 바꾼다(dir -1 위 · 1 아래). 실행취소 한 번으로 돌아온다 */
  function moveBlock(pos: number, dir: -1 | 1) {
    if (!editor || readonly) return
    const { doc } = editor.state
    const index = doc.resolve(pos).index(0)
    if (index + dir < 0 || index + dir >= doc.childCount) return
    const node = doc.child(index)
    const sibling = doc.child(index + dir)
    const at = dir < 0 ? pos - sibling.nodeSize : pos + sibling.nodeSize
    const before = blockTop(pos)
    const tr = editor.state.tr.delete(pos, pos + node.nodeSize).insert(at, node)
    // 무엇이 옮겨졌는지 보이게 그 요소를 선택해 둔다(표는 첫 칸에 커서)
    tr.setSelection(node.type.name === 'table' ? Selection.near(tr.doc.resolve(at + 1)) : NodeSelection.create(tr.doc, at))
    editor.view.dispatch(tr)
    if (before !== null) followBlock(at, before)
  }

  function blockTop(pos: number): number | null {
    const dom = editor?.view.nodeDOM(pos)
    return dom instanceof HTMLElement ? dom.getBoundingClientRect().top : null
  }

  /** 옮긴 요소가 화면의 같은 자리에 남도록 스크롤을 따라 움직인다 — 버튼이 마우스 밑에 남아 이어서 누를 수 있다 */
  function followBlock(pos: number, top: number) {
    const dom = editor?.view.nodeDOM(pos)
    if (!(dom instanceof HTMLElement)) return
    const follow = () => {
      if (!dom.isConnected) return
      let delta = dom.getBoundingClientRect().top - top
      // 안쪽 스크롤 상자부터 움직이고, 모자라면 창을 움직인다
      for (let box = dom.parentElement; box && box !== document.body && Math.abs(delta) >= 1; box = box.parentElement) {
        if (box.scrollHeight <= box.clientHeight || !/(auto|scroll)/.test(getComputedStyle(box).overflowY)) continue
        const from = box.scrollTop
        box.scrollTop = from + delta
        delta -= box.scrollTop - from
      }
      if (Math.abs(delta) >= 1) window.scrollBy(0, delta)
    }
    follow()
    // 옮긴 사진은 새로 그려지므로 높이가 잡힌 뒤 한 번 더 맞춘다(문서가 잠깐 짧아져 덜 움직인 경우)
    for (const img of dom.querySelectorAll('img')) if (!img.complete) img.addEventListener('load', follow, { once: true })
  }

  // ── 생명주기 ────────────────────────────────────────
  onMount(() => {
    showResizeHandles = handlePref.read()
    let destroyed = false
    const mq = window.matchMedia('(max-width: 767px)')
    isMobile = mq.matches
    const onMq = (e: MediaQueryListEvent) => (isMobile = e.matches)
    mq.addEventListener('change', onMq)

    const vv = window.visualViewport
    const updateKb = () => {
      if (!vv) return
      kb = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop))
    }
    vv?.addEventListener('resize', updateKb)
    vv?.addEventListener('scroll', updateKb)

    void (async () => {
      const [{ Editor }, ext, converter] = await Promise.all([
        import('@tiptap/core'),
        import('./extensions'),
        import('$lib/utils/contentBlocksTiptap'),
      ])
      if (destroyed || !host) return
      conv = converter
      editor = new Editor({
        element: host,
        editable: !readonly,
        extensions: [...ext.createRichExtensions(), ...ext.createEditorOnlyExtensions(placeholder)],
        content: converter.blocksToDoc($state.snapshot(blocks) as ContentBlock[]),
        editorProps: {
          attributes: { class: 'rc-canvas rc-content', role: 'textbox', 'aria-multiline': 'true', 'aria-label': '본문 입력', spellcheck: 'false', autocorrect: 'off' },
          transformPastedHTML: cleanPastedHtml,
          handlePaste: (_view, event) => {
            // 코드 편집 화면에서 복사한 표식 코드(<!--rc:…-->)는 글자 그대로가 아니라 본문으로 변환해 넣는다(일반 사용자 편집기)
            const plain = event.clipboardData?.getData('text/plain') ?? ''
            if (variant === 'user' && !readonly && !event.clipboardData?.getData('text/html') && conv?.looksLikeRcSource(plain)) {
              if (pasteRcCode(plain)) {
                event.preventDefault()
                return true
              }
            }
            // 외부에서 만든 HTML 코드(코드 편집기·Gemini·ChatGPT 코드 블록 복사)는 글자 그대로 붙지 않게 본문으로 변환한다 — 유튜브는 동영상, 코드 안 사진은 저장소에 올려 넣는다(CMS 편집기·원본 허용 편집기)
            if ((variant === 'cms' || allowRawHtml) && !readonly && conv?.looksLikeHtmlCode(plain)) {
              event.preventDefault()
              void finishRcPaste([{ type: 'html', content: plain }])
              return true
            }
            const files = Array.from(event.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'))
            if (files.length === 0) return false
            // 엑셀·워드 복사처럼 텍스트/HTML이 함께 담긴 경우는 기본 붙여넣기를 우선(텍스트 유실 방지)
            if (event.clipboardData?.getData('text/html') || event.clipboardData?.getData('text/plain')) return false
            event.preventDefault()
            void insertImages(files, 'each')
            return true
          },
          handleDrop: (view, event, _slice, moved) => {
            if (moved) return false
            const files = Array.from(event.dataTransfer?.files ?? []).filter((f) => f.type.startsWith('image/'))
            if (files.length === 0) return false
            event.preventDefault()
            const at = view.posAtCoords({ left: event.clientX, top: event.clientY })
            void insertImages(files, 'each', at?.pos)
            return true
          },
          handleClickOn: (_view, _pos, node, nodePos, event) => {
            if (node.type.name === 'imageGroup') {
              const fig = (event.target as HTMLElement | null)?.closest<HTMLElement>('figure.rc-fig')
              activeImgIdx = fig ? Number(fig.dataset.idx) : 0
              activeImgPos = nodePos
            }
            return false
          },
        },
        onUpdate: () => scheduleSync(),
        onTransaction: () => {
          tick += 1
        },
        onFocus: () => {
          clearTimeout(blurTimer)
          focused = true
          updateKb()
        },
        onBlur: () => {
          clearTimeout(blurTimer)
          blurTimer = setTimeout(() => (focused = false), 150)
        },
      })
      tick += 1
      host.addEventListener('pointerdown', onHostPointerDown)
      host.addEventListener('dblclick', onHostDblClick)
      host.addEventListener('click', onHostClick)
    })()

    return () => {
      destroyed = true
      clearTimeout(syncTimer)
      // 코드 모드에서 고친 내용이 있으면 버리지 않고 반영한다(형식 오류면 반영하지 못함)
      if (htmlMode && htmlSource !== htmlOrig && editor && conv) {
        const r = conv.sourceToBlocks(conv.expandDataImages(htmlSource, htmlFoldMap))
        if (r.ok) {
          const next = conv.restoreUnchangedBlocks(r.blocks, htmlBlocksOrig)
          blocks = next.length > 0 ? next : [{ type: 'text', html: '' }]
          onchange?.()
        } else {
          csToast.error(`코드 화면에서 고친 내용을 반영하지 못했어요. ${r.error}`)
        }
      } else
      // 대기 중인 편집이 있으면 버리지 않고 마지막으로 한 번 반영한다(탭을 바꿔 편집기가 사라져도 입력이 남도록)
      if (syncPending && editor && conv && !readonly) {
        syncPending = false
        blocks = conv.docToBlocks(editor.getJSON())
        onchange?.()
      }
      clearTimeout(blurTimer)
      host?.removeEventListener('pointerdown', onHostPointerDown)
      host?.removeEventListener('dblclick', onHostDblClick)
      host?.removeEventListener('click', onHostClick)
      endImgDrag(false)
      mq.removeEventListener('change', onMq)
      vv?.removeEventListener('resize', updateKb)
      vv?.removeEventListener('scroll', updateKb)
      editor?.destroy()
      editor = null
    }
  })

  // 읽기 전용 전환(prop 변경)을 이미 만들어진 에디터에도 반영
  $effect(() => {
    const ro = readonly
    if (editor && editor.isEditable === ro) editor.setEditable(!ro)
  })

  const showMobileBar = $derived(!readonly && isMobile && (focused || sheet !== null))
  const tableActive = $derived(ctxKind === 'table')
</script>

<svelte:window onresize={() => { tick += 1 }} onpointerdown={onWindowPointerDown} onkeydown={onKeyDownWindow} onscroll={() => { if (sheet && !isMobile) sheet = null }} />

{#if viewer}
  <MediaViewer
    items={viewer.items}
    bind:index={viewer.index}
    title="사진"
    onclose={() => { viewer = null }}
    onSave={saveEditedImage}
    maxEditSide={BODY_IMAGE_MAX.h}
  />
{/if}

{#snippet icon(name: string)}
  {#if name === 'alignLeft'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M2 4h14M2 8h9M2 12h14M2 16h9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
  {:else if name === 'alignCenter'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M2 4h14M4.5 8h9M2 12h14M4.5 16h9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
  {:else if name === 'alignRight'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M2 4h14M7 8h9M2 12h14M7 16h9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
  {:else if name === 'alignJustify'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M2 4h14M2 8h14M2 12h14M2 16h14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
  {:else if name === 'ul'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><circle cx="3" cy="5" r="1.2" fill="currentColor"/><circle cx="3" cy="9" r="1.2" fill="currentColor"/><circle cx="3" cy="13" r="1.2" fill="currentColor"/><path d="M7 5h9M7 9h9M7 13h9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
  {:else if name === 'ol'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><text x="1" y="7" font-size="6" fill="currentColor">1</text><text x="1" y="12" font-size="6" fill="currentColor">2</text><text x="1" y="17" font-size="6" fill="currentColor">3</text><path d="M7 5h9M7 10h9M7 15h9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
  {:else if name === 'indent'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M2 3h14M8 7h8M8 11h8M2 15h14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M2 7l3 2-3 2z" fill="currentColor"/></svg>
  {:else if name === 'outdent'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M2 3h14M8 7h8M8 11h8M2 15h14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M5 7L2 9l3 2z" fill="currentColor"/></svg>
  {:else if name === 'photo'}
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="2" y="4" width="16" height="13" rx="2" stroke="currentColor" stroke-width="1.5"/><circle cx="7" cy="8.5" r="1.5" fill="currentColor"/><path d="M2 14l4-4 3 3 3-3 4 4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
  {:else if name === 'video'}
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="2" y="4" width="11" height="13" rx="2" stroke="currentColor" stroke-width="1.5"/><path d="M13 8l5-3v10l-5-3V8Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>
  {:else if name === 'emoji'}
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true"><circle cx="10" cy="10" r="7" stroke="currentColor" stroke-width="1.5"/><circle cx="7.5" cy="8.5" r="1" fill="currentColor"/><circle cx="12.5" cy="8.5" r="1" fill="currentColor"/><path d="M7 13c.8 1.2 5.2 1.2 6 0" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
  {:else if name === 'table'}
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="2.5" y="3.5" width="15" height="13" rx="1.5" stroke="currentColor" stroke-width="1.5"/><path d="M2.5 8h15M2.5 12h15M8 3.5v13M13 3.5v13" stroke="currentColor" stroke-width="1.2"/></svg>
  {:else if name === 'divider'}
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M3 10h14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-dasharray="2 2"/></svg>
  {:else if name === 'attach'}
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M16 8l-7 7a4 4 0 0 1-5.66-5.66l7-7A2.5 2.5 0 0 1 14 5.87L7 12.87A1 1 0 0 1 5.59 11.5L12 5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
  {:else if name === 'link'}
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M8 12a4 4 0 0 0 5.66 0l2-2a4 4 0 0 0-5.66-5.66L9 5.34" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><path d="M12 8a4 4 0 0 0-5.66 0l-2 2a4 4 0 0 0 5.66 5.66L11 14.66" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
  {:else if name === 'undo'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M6 4L3 7l3 3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M3 7h7a4 4 0 0 1 0 8H7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
  {:else if name === 'redo'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M12 4l3 3-3 3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M15 7H8a4 4 0 0 0 0 8h3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
  {:else if name === 'layIndividual'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><rect x="3" y="2" width="12" height="6" rx="1.5" fill="currentColor"/><rect x="3" y="10" width="12" height="6" rx="1.5" fill="currentColor"/></svg>
  {:else if name === 'layCollage'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><rect x="2" y="2" width="6" height="6" rx="1.2" fill="currentColor"/><rect x="10" y="2" width="6" height="6" rx="1.2" fill="currentColor"/><rect x="2" y="10" width="6" height="6" rx="1.2" fill="currentColor"/><rect x="10" y="10" width="6" height="6" rx="1.2" fill="currentColor"/></svg>
  {:else if name === 'laySlide'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><rect x="4" y="3" width="10" height="12" rx="1.5" fill="currentColor"/><rect x="0.5" y="5" width="2" height="8" rx="1" fill="currentColor" opacity="0.5"/><rect x="15.5" y="5" width="2" height="8" rx="1" fill="currentColor" opacity="0.5"/></svg>
  {:else if name === 'star'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true"><path d="M9 1.8l2.2 4.6 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5L1.8 7.1l5-.7L9 1.8z"/></svg>
  {:else if name === 'trash'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M3 5h12M7 5V3.5h4V5M5 5l.7 9.5h6.6L13 5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
  {:else if name === 'plus'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M9 3.5v11M3.5 9h11" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>
  {:else if name === 'rowAdd'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><rect x="2" y="2.5" width="14" height="5" rx="1.2" stroke="currentColor" stroke-width="1.4"/><path d="M9 10.5v5M6.5 13h5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
  {:else if name === 'rowDel'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><rect x="2" y="2.5" width="14" height="5" rx="1.2" stroke="currentColor" stroke-width="1.4"/><path d="M6.5 13h5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
  {:else if name === 'colAdd'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><rect x="2.5" y="2" width="5" height="14" rx="1.2" stroke="currentColor" stroke-width="1.4"/><path d="M13 6.5v5M10.5 9h5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
  {:else if name === 'colDel'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><rect x="2.5" y="2" width="5" height="14" rx="1.2" stroke="currentColor" stroke-width="1.4"/><path d="M10.5 9h5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
  {:else if name === 'rowAddBefore'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><rect x="2" y="10.5" width="14" height="5" rx="1.2" stroke="currentColor" stroke-width="1.4"/><path d="M9 2.5v5M6.5 5h5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
  {:else if name === 'colAddBefore'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><rect x="10.5" y="2" width="5" height="14" rx="1.2" stroke="currentColor" stroke-width="1.4"/><path d="M5 6.5v5M2.5 9h5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
  {:else if name === 'merge'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><rect x="2" y="3.5" width="14" height="11" rx="1.5" stroke="currentColor" stroke-width="1.4"/><path d="M5.5 9h3M12.5 9h-3M7 7.5L8.5 9 7 10.5M11 7.5L9.5 9 11 10.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>
  {:else if name === 'split'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><rect x="2" y="3.5" width="14" height="11" rx="1.5" stroke="currentColor" stroke-width="1.4"/><path d="M9 3.5v11" stroke="currentColor" stroke-width="1.4"/></svg>
  {:else if name === 'cellSelect'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><rect x="2" y="3" width="14" height="12" rx="1.5" stroke="currentColor" stroke-width="1.2"/><rect x="4" y="5" width="6" height="8" rx="0.8" fill="currentColor"/></svg>
  {:else if name === 'tableSelect'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><rect x="2" y="3" width="14" height="12" rx="1.5" stroke="currentColor" stroke-width="1.4" stroke-dasharray="2.2 1.6"/><path d="M2 7.5h14M2 11h14M7 3v12M11.5 3v12" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>
  {:else if name === 'cellFill'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M3.2 9.2L8.4 4l5.2 5.2-4.2 4.2a1.6 1.6 0 01-2.3 0L3.2 9.2z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M13.8 11.2s1.6 1.7 1.6 2.8a1.6 1.6 0 11-3.2 0c0-1.1 1.6-2.8 1.6-2.8z" fill="currentColor"/><path d="M2 16h14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
  {:else if name === 'vaTop'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M3 3h12" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><rect x="5" y="6" width="3" height="8" rx="0.8" fill="currentColor"/><rect x="10" y="6" width="3" height="5" rx="0.8" fill="currentColor"/></svg>
  {:else if name === 'vaMiddle'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M3 9h12" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><rect x="5" y="4" width="3" height="10" rx="0.8" fill="currentColor"/><rect x="10" y="6" width="3" height="6" rx="0.8" fill="currentColor"/></svg>
  {:else if name === 'vaBottom'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M3 15h12" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><rect x="5" y="4" width="3" height="8" rx="0.8" fill="currentColor"/><rect x="10" y="7" width="3" height="5" rx="0.8" fill="currentColor"/></svg>
  {:else if name === 'headerRow'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><rect x="2" y="3" width="14" height="12" rx="1.5" stroke="currentColor" stroke-width="1.4"/><path d="M2 3h14v4H2z" fill="currentColor"/></svg>
  {:else if name === 'para'}
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M3 5h14M3 10h14M3 15h8" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>
  {:else if name === 'clear'}
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M4 4h10M9 4l-2 12M6 16h6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M12.5 12.5l5 5M17.5 12.5l-5 5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
  {:else if name === 'imgWidth'}
    <!-- 사진 크기: 속이 빈 사각 윤곽 + 네 모서리 점(크기 조절 점과 같은 모양) -->
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><rect x="4.5" y="4.5" width="9" height="9" rx="0.8" stroke="currentColor" stroke-width="1.4"/><rect x="2.4" y="2.4" width="3.2" height="3.2" rx="0.7" fill="currentColor"/><rect x="12.4" y="2.4" width="3.2" height="3.2" rx="0.7" fill="currentColor"/><rect x="2.4" y="12.4" width="3.2" height="3.2" rx="0.7" fill="currentColor"/><rect x="12.4" y="12.4" width="3.2" height="3.2" rx="0.7" fill="currentColor"/></svg>
  {:else if name === 'groupSplit'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><rect x="2.5" y="1.5" width="13" height="5" rx="1.3" fill="currentColor"/><rect x="2.5" y="11.5" width="13" height="5" rx="1.3" fill="currentColor"/><path d="M2 9h14" stroke="currentColor" stroke-width="1.3" stroke-dasharray="2 2"/></svg>
  {:else if name === 'groupMerge'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><rect x="2.5" y="1.5" width="13" height="5" rx="1.3" fill="currentColor"/><rect x="2.5" y="11.5" width="13" height="5" rx="1.3" fill="currentColor"/><path d="M9 7.5v3M7.3 9.2L9 10.7l1.7-1.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>
  {:else if name === 'alt'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><rect x="1.5" y="3.5" width="15" height="11" rx="2" stroke="currentColor" stroke-width="1.4"/><text x="9" y="12" text-anchor="middle" font-size="7" font-weight="900" fill="currentColor">ALT</text></svg>
  {:else if name === 'more'}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true"><circle cx="4" cy="9" r="1.6"/><circle cx="9" cy="9" r="1.6"/><circle cx="14" cy="9" r="1.6"/></svg>
  {/if}
{/snippet}

<!-- 편집기 안 팝오버 폼(링크·유튜브·사진 설명·표)의 submit이 바깥 <form>(예: 상품 신규등록)의 제출로 번지지 않게 막는다 -->
<div class="rc-root" bind:this={rootEl} data-variant={variant} class:rc-mobile={isMobile} onsubmit={(e) => e.stopPropagation()}>
  {#if tip}<div class="rc-tip" bind:this={tipEl} class:rc-tip-below={tip.below} style={`left: ${tip.x}px; top: ${tip.y}px`} role="tooltip">{tip.text}</div>{/if}
  <input bind:this={photoInput} type="file" accept="image/png,image/jpeg,image/webp,image/heif,image/heic" multiple hidden onchange={(e) => void insertImages(pickedFiles(e), 'each')} />
  <input bind:this={attachInput} type="file" accept="image/png,image/jpeg,image/webp,image/heif,image/heic" multiple hidden onchange={(e) => void insertImages(pickedFiles(e), 'each')} />
  <input bind:this={addToGroupInput} type="file" accept="image/png,image/jpeg,image/webp,image/heif,image/heic" multiple hidden onchange={(e) => void addToGroup(pickedFiles(e))} />

  <!-- ═════════ PC / 태블릿 툴바 ═════════ -->
  {#if !isMobile && !readonly}
    <div class="rc-toolbar-wrap" style:top="{stickyTop}px" bind:this={toolbarWrap} role="toolbar" aria-label="서식 도구" tabindex="-1" onmousedown={keepSelection} onpointerdown={keepSelection}>
      <div class="rc-toolbar rc-toolbar-fmt" inert={htmlMode}>
        <button type="button" class="rc-btn" aria-label="실행취소" title="실행취소 (Ctrl+Z)" disabled={!canHistory('undo')} onclick={() => editor?.chain().focus().undo().run()}>{@render icon('undo')}</button>
        <button type="button" class="rc-btn" aria-label="다시실행" title="다시실행 (Ctrl+Shift+Z)" disabled={!canHistory('redo')} onclick={() => editor?.chain().focus().redo().run()}>{@render icon('redo')}</button>
        <span class="rc-sep"></span>

        <button type="button" class="rc-btn rc-btn-wide rc-drop" data-sheet-btn aria-label="서체" disabled={!editor} onclick={(e) => openSheet('font', e)}>{curFamilyLabel()}<ChevronIcon size={5} direction="down" color="var(--cs-text-dark)" /></button>
        <div class="rc-size" role="group" aria-label="글자 크기">
          <button type="button" class="rc-btn rc-size-step" aria-label="글자 작게" disabled={!editor} onclick={() => applySize(curSize() - 1)}>−</button>
          <button type="button" class="rc-size-val" data-sheet-btn aria-label="글자 크기 목록" disabled={!editor} onclick={(e) => openSheet('size', e)}>{curSize()}</button>
          <button type="button" class="rc-btn rc-size-step" aria-label="글자 크게" disabled={!editor} onclick={() => applySize(curSize() + 1)}>+</button>
        </div>
        <span class="rc-sep"></span>

        <button type="button" class="rc-btn" data-sheet-btn aria-label="글자색" title="글자색" disabled={!editor} onclick={(e) => openSheet('color', e)}><span class="rc-glyph rc-glyph-color">A</span></button>
        <button type="button" class="rc-btn" data-sheet-btn aria-label="배경색" title="배경색" disabled={!editor} onclick={(e) => openSheet('bg', e)}><span class="rc-glyph rc-glyph-bg">A</span></button>
        <span class="rc-sep"></span>

        <button type="button" class="rc-btn rc-glyph-b" aria-label="굵게" title="굵게 (Ctrl+B)" aria-pressed={act('bold')} class:rc-btn-active={act('bold')} disabled={!editor} onclick={() => editor?.chain().focus().toggleBold().run()}><b>B</b></button>
        <button type="button" class="rc-btn" aria-label="기울임" title="기울임 (Ctrl+I)" aria-pressed={act('italic')} class:rc-btn-active={act('italic')} disabled={!editor} onclick={() => editor?.chain().focus().toggleItalic().run()}><i>I</i></button>
        <button type="button" class="rc-btn" aria-label="밑줄" title="밑줄 (Ctrl+U)" aria-pressed={act('underline')} class:rc-btn-active={act('underline')} disabled={!editor} onclick={() => editor?.chain().focus().toggleUnderline().run()}><u>U</u></button>
        <button type="button" class="rc-btn" aria-label="취소선" title="취소선" aria-pressed={act('strike')} class:rc-btn-active={act('strike')} disabled={!editor} onclick={() => editor?.chain().focus().toggleStrike().run()}><s>S</s></button>
        <span class="rc-sep"></span>

        {#each [['left', 'alignLeft', '왼쪽 정렬'], ['center', 'alignCenter', '가운데 정렬'], ['right', 'alignRight', '오른쪽 정렬'], ['justify', 'alignJustify', '양쪽 정렬']] as [v, ic, label] (v)}
          <button type="button" class="rc-btn" aria-label={label} title={sizeAttrs && v === 'justify' ? (sizeAttrs.kind === 'video' ? '동영상에는 적용되지 않아요' : sizeAttrs.kind === 'table' ? '표 위치에는 적용되지 않아요' : '사진에는 적용되지 않아요') : label} aria-pressed={alignActive(v)} class:rc-btn-active={alignActive(v)} disabled={!editor || (!!sizeAttrs && v === 'justify')} onclick={() => applyAlign(v)}>{@render icon(ic)}</button>
        {/each}
        <span class="rc-sep"></span>

        <button type="button" class="rc-btn" aria-label="글머리 목록" title="글머리 목록" aria-pressed={act('bulletList')} class:rc-btn-active={act('bulletList')} disabled={!editor} onclick={() => editor?.chain().focus().toggleBulletList().run()}>{@render icon('ul')}</button>
        <button type="button" class="rc-btn" aria-label="번호 목록" title="번호 목록" aria-pressed={act('orderedList')} class:rc-btn-active={act('orderedList')} disabled={!editor} onclick={() => editor?.chain().focus().toggleOrderedList().run()}>{@render icon('ol')}</button>
        <button type="button" class="rc-btn" aria-label="들여쓰기" title="들여쓰기" disabled={!editor} onclick={() => indent(1)}>{@render icon('indent')}</button>
        <button type="button" class="rc-btn" aria-label="내어쓰기" title="내어쓰기" disabled={!editor} onclick={() => indent(-1)}>{@render icon('outdent')}</button>
        <span class="rc-sep"></span>

        <button type="button" class="rc-btn rc-btn-wide rc-drop" data-sheet-btn aria-label="문단 유형" disabled={!editor} onclick={(e) => openSheet('para', e)}>{curParaLabel()}<ChevronIcon size={5} direction="down" color="var(--cs-text-dark)" /></button>
        <button type="button" class="rc-btn" data-sheet-btn aria-label="링크" title="링크" aria-pressed={linkOn} class:rc-btn-active={linkOn} disabled={!editor} onclick={(e) => openSheet('link', e)}>{@render icon('link')}</button>
        <button type="button" class="rc-btn rc-btn-wide" aria-label="서식 지우기" title="서식 지우기" disabled={!editor} onclick={clearFormat}>서식 지우기</button>
      </div>

      <div class="rc-toolbar rc-toolbar-ins">
        <div class="rc-ins-tools" inert={htmlMode}>
        <button type="button" class="rc-btn rc-btn-wide" aria-label="사진" disabled={!editor} onclick={() => photoInput.click()}>{@render icon('photo')}<span>사진</span></button>
        <button type="button" class="rc-btn rc-btn-wide" data-sheet-btn aria-label="동영상" disabled={!editor} onclick={(e) => openSheet('video', e)}>{@render icon('video')}<span>동영상</span></button>
        <button type="button" class="rc-btn rc-btn-wide" data-sheet-btn aria-label="이모지" disabled={!editor} onclick={(e) => openSheet('emoji', e)}>{@render icon('emoji')}<span>이모지</span></button>
        <button type="button" class="rc-btn rc-btn-wide" data-sheet-btn aria-label="표" disabled={!editor} onclick={(e) => openSheet('table', e)}>{@render icon('table')}<span>표</span></button>
        <button type="button" class="rc-btn rc-btn-wide" aria-label="구분선" disabled={!editor} onclick={() => insertMedia({ type: 'horizontalRule' })}>{@render icon('divider')}<span>구분선</span></button>
        <button type="button" class="rc-btn rc-btn-wide" aria-label="첨부" disabled={!editor} onclick={() => attachInput.click()}>{@render icon('attach')}<span>첨부</span></button>
        </div>
        {#if variant === 'cms'}
          <button type="button" class="rc-btn rc-btn-wide" aria-label={htmlMode ? '기본편집기' : '코드편집기'} title={htmlMode ? '서식 도구로 편집하는 기본 편집 화면으로 돌아가기' : '본문을 HTML 코드로 보고 직접 편집'} disabled={!editor} onclick={toggleHtmlMode}>{#if !htmlMode}<span class="rc-glyph">&lt;/&gt;</span>{/if}<span>{htmlMode ? '기본편집기' : '코드편집기'}</span></button>
        {/if}
        {#if uploading > 0}<span class="rc-chip" role="status">사진 업로드 중 ({uploading})</span>{/if}
        {#if dirty}<span class="rc-chip" role="status">저장 전</span>{/if}
        {#if previewHref}
          <button type="button" class="rc-btn rc-btn-wide rc-btn-preview" aria-label="미리보기" onclick={openPreview}><span>미리보기</span></button>
        {/if}
      </div>
    </div>
  {/if}

  <!-- ═════════ 편집 캔버스 ═════════ -->
  <div class="rc-canvas-wrap" bind:this={canvasWrap} style:--rc-min-h="{canvasMinH}px">
    <div class="rc-host" bind:this={host} hidden={htmlMode}></div>
    {#if htmlMode}
      <textarea class="rc-source" bind:value={htmlSource} oninput={onHtmlSourceInput} onpaste={onHtmlSourcePaste} aria-label="본문 HTML 코드" spellcheck="false" autocomplete="off"></textarea>
    {/if}
  {#each moveRails as rail (rail.pos)}
    <div class="rc-move" role="group" aria-label="요소 위치 이동" style={`left:${rail.left}px;top:${rail.top}px;`}>
      <button type="button" class="rc-move-btn" aria-label="위로 이동" title="위로 이동" disabled={!rail.up} onmousedown={(e) => e.preventDefault()} onclick={() => moveBlock(rail.pos, -1)}><ChevronIcon size={6} direction="up" color="currentColor" /></button>
      <button type="button" class="rc-move-btn" aria-label="아래로 이동" title="아래로 이동" disabled={!rail.down} onmousedown={(e) => e.preventDefault()} onclick={() => moveBlock(rail.pos, 1)}><ChevronIcon size={6} direction="down" color="currentColor" /></button>
    </div>
  {/each}
  {#if handleBox && sizeAttrs && !readonly && showResizeHandles && !htmlMode}
    {@const showL = allowedHandleSide('l', sizeAttrs.align)}
    {@const showR = allowedHandleSide('r', sizeAttrs.align)}
    {#each [['nw', 'l', 0, 0], ['ne', 'r', 1, 0], ['sw', 'l', 0, 1], ['se', 'r', 1, 1]] as [corner, side, cx, cy] (corner)}
      {#if side === 'l' ? showL : showR}
        <div
          class="rc-resize rc-resize-{corner}"
          role="slider"
          tabindex="-1"
          aria-label={sizeAttrs.kind === 'video' ? '동영상 크기 조절' : sizeAttrs.kind === 'table' ? '표 크기 조절' : '사진 크기 조절'}
          aria-orientation="horizontal"
          aria-valuemin={IMAGE_WIDTH_MIN}
          aria-valuemax={IMAGE_WIDTH_MAX}
          aria-valuenow={resizing?.w ?? sizeAttrs.width}
          title="모서리를 끌어 크기 조절"
          style={`left:${(cx as number) === 0 ? handleBox.xL : handleBox.xR}px;top:${(cy as number) === 0 ? handleBox.yTop : handleBox.yBottom}px;`}
          onmousedown={(e) => e.preventDefault()}
          onpointerdown={(e) => startResize(e, side as 'l' | 'r')}
          onpointermove={moveResize}
          onpointerup={() => endResize(true)}
          onpointercancel={() => endResize(false)}
        ></div>
      {/if}
    {/each}
    {#if sizeAttrs.kind === 'table'}
      {#each [['w', 'l'], ['e', 'r']] as [edge, side] (edge)}
        <div
          class="rc-resize rc-resize-edge rc-resize-{edge}"
          role="slider"
          tabindex="-1"
          aria-label="표 폭 조절"
          aria-orientation="horizontal"
          aria-valuemin={IMAGE_WIDTH_MIN}
          aria-valuemax={IMAGE_WIDTH_MAX}
          aria-valuenow={resizing?.w ?? sizeAttrs.width}
          title="좌우 끌어 폭 조절"
          style={`left:${edge === 'w' ? handleBox.xL : handleBox.xR}px;top:${(handleBox.yTop + handleBox.yBottom) / 2}px;`}
          onmousedown={(e) => e.preventDefault()}
          onpointerdown={(e) => startResize(e, side as 'l' | 'r', edge === 'w' ? 'right' : 'left')}
          onpointermove={moveResize}
          onpointerup={() => endResize(true)}
          onpointercancel={() => endResize(false)}
        ></div>
      {/each}
      {#each ['n', 's'] as edge (edge)}
        <div
          class="rc-resize rc-resize-edge rc-resize-{edge}"
          role="slider"
          tabindex="-1"
          aria-label="표 높이 조절"
          aria-orientation="vertical"
          aria-valuemin={TABLE_HEIGHT_MIN}
          aria-valuenow={resizingH?.h ?? tableBox?.height ?? 0}
          title="상하 끌어 높이 조절"
          style={`left:${(handleBox.xL + handleBox.xR) / 2}px;top:${edge === 'n' ? handleBox.yTop : handleBox.yBottom}px;`}
          onmousedown={(e) => e.preventDefault()}
          onpointerdown={(e) => startResizeH(e, edge as 'n' | 's')}
          onpointermove={moveResizeH}
          onpointerup={() => endResizeH(true)}
          onpointercancel={() => endResizeH(false)}
        ></div>
      {/each}
    {/if}
    {#if resizingH}
      <div class="rc-resize-badge" style={`left:${(handleBox.xL + handleBox.xR) / 2}px;top:${(handleBox.yTop + handleBox.yBottom) / 2}px;`}>{resizingH.h}px</div>
    {/if}
    {#if resizing}
      <div class="rc-resize-badge" style={`left:${(handleBox.xL + handleBox.xR) / 2}px;top:${(handleBox.yTop + handleBox.yBottom) / 2}px;`}>{groupAttrs && groupAttrs.images.length > 1 ? `묶음 전체 ${resizing.w}%` : `${resizing.w}%`}</div>
    {/if}
  {/if}
  {#if tableHandle}
    <button
      type="button"
      class="rc-table-handle"
      aria-label="표 전체 선택"
      title="표 전체 선택"
      style={`left:${tableHandle.left}px;top:${tableHandle.top}px;`}
      onmousedown={(e) => e.preventDefault()}
      onclick={selectWholeTable}
    >{@render icon('tableSelect')}</button>
  {/if}
  {#if ctxKind && !readonly}
    <div class="rc-ctx" bind:this={ctxEl} style={ctxStyle} role="toolbar" aria-label="선택 항목 도구" tabindex="-1" onmousedown={keepSelection} onpointerdown={keepSelection}>
      {#if ctxKind === 'image' && groupAttrs}
        {@const head = !!groupAttrs.images[curIdx()]?.isHead}
        {#if mediaInCell}
          <button type="button" class="rc-ib" aria-label="칸 선택" title="이 칸 선택" onclick={selectCurrentCell}>{@render icon('cellSelect')}</button>
          <button type="button" class="rc-ib" aria-label="표 전체 선택" title="표 전체 선택" onclick={selectWholeTable}>{@render icon('tableSelect')}</button>
          <span class="rc-sep"></span>
        {/if}
        {#each [['individual', 'layIndividual', '개별사진'], ['collage', 'layCollage', '콜라주'], ['slide', 'laySlide', '슬라이드']] as [v, ic, label] (v)}
          <button type="button" class="rc-ib" class:rc-ib-on={groupAttrs.layout === v} aria-pressed={groupAttrs.layout === v} aria-label={label} title={label} onclick={() => setLayout(v as ImageLayout)}>{@render icon(ic)}</button>
        {/each}
        <span class="rc-sep"></span>
        <button type="button" class="rc-ib" class:rc-ib-on={head} aria-pressed={head} aria-label={head ? '대표 해제' : '대표 지정'} title={head ? '대표 해제' : '대표 지정'} onclick={() => setHead(head ? null : curIdx())}>{@render icon('star')}</button>
        <button type="button" class="rc-ib" aria-label="앞으로" title="앞으로" disabled={curIdx() === 0} onclick={() => moveImage(-1)}><ChevronIcon size={6} direction="left" color="currentColor" /></button>
        <button type="button" class="rc-ib" aria-label="뒤로" title="뒤로" disabled={curIdx() >= groupAttrs.images.length - 1} onclick={() => moveImage(1)}><ChevronIcon size={6} direction="right" color="currentColor" /></button>
        <span class="rc-ctx-count" title={groupAttrs.layout === 'individual' ? undefined : '선택한 묶음의 사진을 끌어서 순서를 바꿀 수 있어요'}>{curIdx() + 1}/{groupAttrs.images.length}</span>
        <button type="button" class="rc-ib" data-sheet-btn aria-label="사진 설명(대체 텍스트)" title="사진 설명(대체 텍스트)" onclick={(e) => openSheet('alt', e)}>{@render icon('alt')}</button>
        <button
          type="button"
          class="rc-ib"
          class:rc-ib-on={showResizeHandles}
          aria-pressed={showResizeHandles}
          aria-label="크기 조절 점 표시/숨김"
          title={showResizeHandles ? '크기 조절 점 숨기기' : '크기 조절 점 보이기'}
          onclick={toggleResizeHandles}
        >{@render icon('imgWidth')}</button>
        <button type="button" class="rc-ib rc-ib-danger" aria-label="이 사진 삭제" title="이 사진 삭제" onclick={removeImage}>{@render icon('trash')}</button>
        <span class="rc-sep"></span>
        <button type="button" class="rc-ib" aria-label="사진 추가" title="사진 추가" onclick={() => addToGroupInput.click()}>{@render icon('plus')}</button>
        <button type="button" class="rc-ib" aria-label="묶음 나누기" title="사진을 한 장씩 따로 나누기" disabled={groupAttrs.images.length < 2} onclick={splitGroup}>{@render icon('groupSplit')}</button>
        <button type="button" class="rc-ib" aria-label="다음 묶음과 합치기" title="바로 아래 사진 묶음과 합치기" disabled={!canMergeNext()} onclick={mergeNext}>{@render icon('groupMerge')}</button>
        <button type="button" class="rc-ib rc-ib-danger" aria-label="묶음 삭제" title="묶음 전체 삭제" onclick={() => editor?.chain().focus().deleteSelection().run()}>{@render icon('layIndividual')}<span class="rc-ib-x">✕</span></button>
      {:else if ctxKind === 'legacy'}
        <span class="rc-ctx-count">원본 보존</span>
        <button type="button" class="rc-seg-btn" onclick={() => openLegacy('edit')}>원본 HTML 편집</button>
        <button type="button" class="rc-seg-btn" onclick={() => openLegacy('convert')}>새 서식으로 변환</button>
        <button type="button" class="rc-ib rc-ib-danger" aria-label="삭제" title="삭제" onclick={() => editor?.chain().focus().deleteSelection().run()}>{@render icon('trash')}</button>
      {:else if ctxKind === 'youtube'}
        {#if mediaInCell}
          <button type="button" class="rc-ib" aria-label="칸 선택" title="이 칸 선택" onclick={selectCurrentCell}>{@render icon('cellSelect')}</button>
          <button type="button" class="rc-ib" aria-label="표 전체 선택" title="표 전체 선택" onclick={selectWholeTable}>{@render icon('tableSelect')}</button>
          <span class="rc-sep"></span>
        {/if}
        <button
          type="button"
          class="rc-ib"
          class:rc-ib-on={showResizeHandles}
          aria-pressed={showResizeHandles}
          aria-label="크기 조절 점 표시/숨김"
          title={showResizeHandles ? '크기 조절 점 숨기기' : '크기 조절 점 보이기'}
          onclick={toggleResizeHandles}
        >{@render icon('imgWidth')}</button>
        <button type="button" class="rc-ib rc-ib-danger" aria-label="동영상 삭제" title="동영상 삭제" onclick={() => editor?.chain().focus().deleteSelection().run()}>{@render icon('trash')}</button>
      {:else if tableActive}
        <span class="rc-ctx-count">행</span>
        <button type="button" class="rc-ib" aria-label="위에 행 추가" title="위에 행 추가" onclick={() => editor?.chain().focus().addRowBefore().run()}>{@render icon('rowAddBefore')}</button>
        <button type="button" class="rc-ib" aria-label="아래에 행 추가" title="아래에 행 추가" onclick={() => editor?.chain().focus().addRowAfter().run()}>{@render icon('rowAdd')}</button>
        <button type="button" class="rc-ib" aria-label="행 삭제" title="행 삭제" onclick={() => editor?.chain().focus().deleteRow().run()}>{@render icon('rowDel')}</button>
        <span class="rc-sep"></span>
        <span class="rc-ctx-count">열</span>
        <button type="button" class="rc-ib" aria-label="왼쪽에 열 추가" title="왼쪽에 열 추가" onclick={() => editor?.chain().focus().addColumnBefore().run()}>{@render icon('colAddBefore')}</button>
        <button type="button" class="rc-ib" aria-label="오른쪽에 열 추가" title="오른쪽에 열 추가" onclick={() => editor?.chain().focus().addColumnAfter().run()}>{@render icon('colAdd')}</button>
        <button type="button" class="rc-ib" aria-label="열 삭제" title="열 삭제" onclick={() => editor?.chain().focus().deleteColumn().run()}>{@render icon('colDel')}</button>
        <span class="rc-sep"></span>
        <span class="rc-ctx-count">칸</span>
        <button type="button" class="rc-ib" aria-label="칸 선택" title="이 칸 선택 (여러 칸은 칸 사이를 끌거나 Shift+클릭)" onclick={selectCurrentCell}>{@render icon('cellSelect')}</button>
        <button type="button" class="rc-ib" data-sheet-btn aria-label="셀 배경색" title="셀 배경색 (선택한 칸·표 전체)" onclick={(e) => openSheet('cellbg', e)}>{@render icon('cellFill')}</button>
        <button type="button" class="rc-ib" class:rc-ib-on={cellVAlign() === 'top'} aria-pressed={cellVAlign() === 'top'} aria-label="칸 위쪽 맞춤" title="칸 안 내용 위쪽 맞춤" onclick={() => applyCellVAlign('top')}>{@render icon('vaTop')}</button>
        <button type="button" class="rc-ib" class:rc-ib-on={cellVAlign() === 'middle'} aria-pressed={cellVAlign() === 'middle'} aria-label="칸 세로 가운데 맞춤" title="칸 안 내용 세로 가운데 맞춤" onclick={() => applyCellVAlign('middle')}>{@render icon('vaMiddle')}</button>
        <button type="button" class="rc-ib" class:rc-ib-on={cellVAlign() === 'bottom'} aria-pressed={cellVAlign() === 'bottom'} aria-label="칸 아래쪽 맞춤" title="칸 안 내용 아래쪽 맞춤" onclick={() => applyCellVAlign('bottom')}>{@render icon('vaBottom')}</button>
        <button type="button" class="rc-ib" aria-label="셀 병합" title="셀 병합 (여러 칸을 선택)" disabled={!canDo('mergeCells')} onclick={() => editor?.chain().focus().mergeCells().run()}>{@render icon('merge')}</button>
        <button type="button" class="rc-ib" aria-label="셀 분할" title="셀 분할" disabled={!canDo('splitCell')} onclick={() => editor?.chain().focus().splitCell().run()}>{@render icon('split')}</button>
        <button type="button" class="rc-ib" aria-label="머리글 행 전환" title="머리글 행 켜기/끄기" onclick={() => editor?.chain().focus().toggleHeaderRow().run()}>{@render icon('headerRow')}</button>
        <span class="rc-sep"></span>
        <span class="rc-ctx-count">표</span>
        <button type="button" class="rc-ib" aria-label="표 전체 선택" title="표 전체 선택" onclick={selectWholeTable}>{@render icon('tableSelect')}</button>
        {#if tableBox}
          <button
            type="button"
            class="rc-ib"
            class:rc-ib-on={showResizeHandles}
            aria-pressed={showResizeHandles}
            aria-label="크기 조절 점 표시/숨김"
            title={showResizeHandles ? '크기 조절 점 숨기기' : '크기 조절 점 보이기'}
            onclick={toggleResizeHandles}
          >{@render icon('imgWidth')}</button>
        {/if}
        <button type="button" class="rc-ib rc-ib-danger" aria-label="표 삭제" title="표 삭제" onclick={() => editor?.chain().focus().deleteTable().run()}>{@render icon('trash')}</button>
      {/if}
    </div>
  {/if}

    {#if !editor}<p class="rc-loading" role="status">에디터를 불러오는 중…</p>{/if}
  </div>

  {#if !readonly && !isMobile}
    <!-- 편집 영역 높이 조절 손잡이(아래쪽 끝) — 끌면 영역이 넓어지고, 더블클릭·Home은 기본 높이 -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -- 포커스·키보드로 조절하는 separator(윈도우 분할 막대 패턴) -->
    <div
      class="rc-grow"
      class:rc-grow-active={growing !== null}
      role="separator"
      aria-orientation="horizontal"
      aria-label="편집 영역 높이 조절 (위·아래 방향키, Home은 기본 높이)"
      aria-valuenow={canvasMinH}
      aria-valuemin={CANVAS_MIN_H}
      aria-valuemax={CANVAS_MAX_H}
      tabindex="0"
      title="끌어서 편집 영역 넓히기 (더블클릭: 기본 높이)"
      onmousedown={(e) => e.preventDefault()}
      onpointerdown={startGrow}
      onpointermove={moveGrow}
      onpointerup={endGrow}
      onpointercancel={endGrow}
      ondblclick={() => (canvasMinH = CANVAS_MIN_H)}
      onkeydown={growKey}
    ><span class="rc-grow-bar" aria-hidden="true"></span></div>
  {/if}

  {#if showKeywords}
    <KeywordTagInput bind:keywords bind:cardKeywords {readonly} />
  {/if}

  <!-- ═════════ 선택 시트(PC: 툴바 아래 팝오버 / 모바일: 하단 시트) ═════════ -->
  {#if sheet}
    <div
      class="rc-sheet"
      class:rc-sheet-wide={sheet === 'video'}
      class:rc-sheet-mobile={isMobile}
      style={isMobile ? `bottom: calc(${kb}px + 61px)` : `left: ${sheetX}px; top: ${sheetY}px`}
      role="dialog"
      aria-label="서식 선택"
      tabindex="-1"
      onmousedown={keepSelection}
      onpointerdown={keepSelection}
    >
      <div class="rc-sheet-head">
        <span class="rc-sheet-title">
          {({ font: '서체', size: '글자 크기', color: '글자색', bg: '배경색', para: '문단 유형', align: '정렬', link: '링크', alt: '사진 설명', video: '동영상', emoji: '이모지', table: '표 삽입', cellbg: '셀 배경색', more: '더보기' } as Record<string, string>)[sheet] ?? ''}
        </span>
        <button type="button" class="rc-sheet-close" aria-label="닫기" onclick={() => (sheet = null)}>✕</button>
      </div>

      {#if sheet === 'font'}
        <ul class="rc-list">
          {#each FONTS as f (f.label)}
            <li><button type="button" class="rc-list-item" style={f.value ? `font-family: ${f.value}` : ''} onclick={() => applyFont(f.value)}>{f.label}</button></li>
          {/each}
        </ul>
      {:else if sheet === 'size'}
        <div class="rc-chips">
          {#each SIZE_PRESETS as s (s)}
            <button type="button" class="rc-chipbtn" class:rc-chipbtn-on={curSize() === s} onclick={() => { applySize(s); sheet = null }}>{s}</button>
          {/each}
        </div>
        <div class="rc-size rc-size-sheet" role="group" aria-label="글자 크기 미세 조정">
          <button type="button" class="rc-btn rc-size-step" aria-label="글자 작게" onclick={() => applySize(curSize() - 1)}>−</button>
          <span class="rc-size-num">{curSize()}px</span>
          <button type="button" class="rc-btn rc-size-step" aria-label="글자 크게" onclick={() => applySize(curSize() + 1)}>+</button>
        </div>
      {:else if sheet === 'cellbg'}
        <div class="rc-palette">
          {#each COLORS as c (c)}
            <button type="button" class="rc-swatch" style={`background:${c}`} aria-label={`${c} 적용`} onclick={() => applyCellBg(c)}></button>
          {/each}
        </div>
        <button type="button" class="rc-chipbtn rc-chipbtn-wide" onclick={() => applyCellBg(null)}>배경색 없음</button>
      {:else if sheet === 'color' || sheet === 'bg'}
        <div class="rc-palette">
          {#each COLORS as c (c)}
            <button type="button" class="rc-swatch" style={`background:${c}`} aria-label={`${c} 적용`} onclick={() => applyColor(c, sheet === 'color' ? 'color' : 'bg')}></button>
          {/each}
        </div>
        <button type="button" class="rc-chipbtn rc-chipbtn-wide" onclick={() => applyColor(null, sheet === 'color' ? 'color' : 'bg')}>{sheet === 'color' ? '기본 글자색' : '배경색 없음'}</button>
      {:else if sheet === 'para'}
        <ul class="rc-list">
          <li><button type="button" class="rc-list-item" onclick={() => setPara('p')}>본문</button></li>
          <li><button type="button" class="rc-list-item rc-list-h2" onclick={() => setPara('h2')}>제목2</button></li>
          <li><button type="button" class="rc-list-item rc-list-h3" onclick={() => setPara('h3')}>제목3</button></li>
          <li><button type="button" class="rc-list-item" onclick={() => setPara('quote')}>인용</button></li>
        </ul>
      {:else if sheet === 'align'}
        <div class="rc-chips">
          {#each [['left', 'alignLeft', '왼쪽'], ['center', 'alignCenter', '가운데'], ['right', 'alignRight', '오른쪽'], ['justify', 'alignJustify', '양쪽']] as [v, ic, label] (v)}
            <button type="button" class="rc-btn rc-btn-wide" aria-label={label + ' 정렬'} onclick={() => { applyAlign(v); sheet = null }}>{@render icon(ic)}<span>{label}</span></button>
          {/each}
        </div>
      {:else if sheet === 'link'}
        <form class="rc-form" onsubmit={(e) => { e.preventDefault(); applyLink() }}>
          <input class="rc-input" type="text" inputmode="url" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="https://..." bind:value={linkUrl} aria-label="링크 주소" />
          <div class="rc-form-row">
            <button type="submit" class="rc-chipbtn rc-chipbtn-on">적용</button>
            {#if linkOn}<button type="button" class="rc-chipbtn" onclick={removeLink}>링크 해제</button>{/if}
          </div>
        </form>
      {:else if sheet === 'alt'}
        <form class="rc-form" onsubmit={(e) => { e.preventDefault(); applyAlt() }}>
          <input class="rc-input" type="text" maxlength="120" placeholder="사진을 설명하는 짧은 글(시각장애·검색에 사용)" bind:value={altText} aria-label="사진 설명" />
          <div class="rc-form-row"><button type="submit" class="rc-chipbtn rc-chipbtn-on">적용</button></div>
        </form>
      {:else if sheet === 'video'}
        <form class="rc-form" onsubmit={(e) => { e.preventDefault(); applyVideo() }}>
          <textarea
            class="rc-input rc-input-area"
            inputmode="url"
            rows="3"
            placeholder="유튜브 주소 또는 퍼가기 코드를 붙여넣어주세요"
            bind:value={videoUrl}
            aria-label="유튜브 주소 또는 퍼가기 코드"
            aria-invalid={!!videoErr}
            spellcheck="false"
            onkeydown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); applyVideo() } }}
          ></textarea>
          {#if videoErr}<p class="rc-err" role="alert">{videoErr}</p>{/if}
          {#if videoId}
            {#key videoId}
              <img class="rc-video-thumb" src={`https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`} alt="유튜브 영상 미리보기" onerror={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none' }} />
            {/key}
          {/if}
          <div class="rc-form-row"><button type="submit" class="rc-chipbtn rc-chipbtn-on rc-video-submit" disabled={!videoId}>삽입</button></div>
        </form>
      {:else if sheet === 'emoji'}
        <div class="rc-emoji">
          {#each EMOJI_LIST as em (em)}
            <button type="button" class="rc-emoji-btn" aria-label={em} onclick={() => { leaveNodeSelection(true); editor?.chain().focus().insertContent(em).run(); sheet = null }}>{em}</button>
          {/each}
        </div>
      {:else if sheet === 'table'}
        <form class="rc-form" onsubmit={(e) => { e.preventDefault(); applyTable() }}>
          <label class="rc-label">행 <input class="rc-input rc-input-num" type="number" min="1" max="10" bind:value={tableRows} /></label>
          <label class="rc-label">열 <input class="rc-input rc-input-num" type="number" min="1" max="6" bind:value={tableCols} /></label>
          <div class="rc-form-row"><button type="submit" class="rc-chipbtn rc-chipbtn-on">표 삽입</button></div>
        </form>
      {:else if sheet === 'more'}
        <div class="rc-more-grid">
          <button type="button" class="rc-more-item" onclick={(e) => openSheet('font', e)}><span class="rc-more-ic"><span class="rc-glyph">Aa</span></span><span>서체</span></button>
          <button type="button" class="rc-more-item" onclick={(e) => openSheet('bg', e)}><span class="rc-more-ic"><span class="rc-glyph rc-glyph-bg">A</span></span><span>배경색</span></button>
          <button type="button" class="rc-more-item" class:rc-more-on={act('strike')} onclick={() => { editor?.chain().focus().toggleStrike().run(); sheet = null }}><span class="rc-more-ic"><span class="rc-glyph"><s>S</s></span></span><span>취소선</span></button>
          <button type="button" class="rc-more-item" onclick={() => { indent(1); sheet = null }}><span class="rc-more-ic">{@render icon('indent')}</span><span>들여쓰기</span></button>
          <button type="button" class="rc-more-item" onclick={() => { indent(-1); sheet = null }}><span class="rc-more-ic">{@render icon('outdent')}</span><span>내어쓰기</span></button>
          <button type="button" class="rc-more-item" onclick={(e) => openSheet('para', e)}><span class="rc-more-ic">{@render icon('para')}</span><span>문단 유형</span></button>
          <button type="button" class="rc-more-item" class:rc-more-on={linkOn} onclick={(e) => openSheet('link', e)}><span class="rc-more-ic">{@render icon('link')}</span><span>링크</span></button>
          <button type="button" class="rc-more-item" onclick={(e) => openSheet('table', e)}><span class="rc-more-ic">{@render icon('table')}</span><span>표</span></button>
          <button type="button" class="rc-more-item" onclick={(e) => openSheet('video', e)}><span class="rc-more-ic">{@render icon('video')}</span><span>동영상</span></button>
          <button type="button" class="rc-more-item" onclick={(e) => openSheet('emoji', e)}><span class="rc-more-ic">{@render icon('emoji')}</span><span>이모지</span></button>
          <button type="button" class="rc-more-item" onclick={() => { insertMedia({ type: 'horizontalRule' }); sheet = null }}><span class="rc-more-ic">{@render icon('divider')}</span><span>구분선</span></button>
          <button type="button" class="rc-more-item" onclick={() => { sheet = null; attachInput.click() }}><span class="rc-more-ic">{@render icon('attach')}</span><span>첨부</span></button>
          <button type="button" class="rc-more-item" onclick={clearFormat}><span class="rc-more-ic">{@render icon('clear')}</span><span>서식 지우기</span></button>
        </div>
      {/if}
    </div>
  {/if}

  <!-- ═════════ 모바일: 키보드 위 도킹 툴바 ═════════ -->
  {#if showMobileBar}
    <div class="rc-mbar" style={`bottom: ${kb}px; padding-bottom: ${kb > 0 ? 0 : 'env(safe-area-inset-bottom)'}`} role="toolbar" aria-label="서식 도구" tabindex="-1" onmousedown={keepSelection} onpointerdown={keepSelection}>
      <div class="rc-mbar-scroll">
        <button type="button" class="rc-btn" aria-label="실행취소" disabled={!canHistory('undo')} onclick={() => editor?.chain().focus().undo().run()}>{@render icon('undo')}</button>
        <button type="button" class="rc-btn" aria-label="다시실행" disabled={!canHistory('redo')} onclick={() => editor?.chain().focus().redo().run()}>{@render icon('redo')}</button>
        <button type="button" class="rc-btn" aria-label="사진" disabled={!editor} onclick={() => photoInput.click()}>{@render icon('photo')}</button>
        <button type="button" class="rc-btn" aria-label="굵게" aria-pressed={act('bold')} class:rc-btn-active={act('bold')} onclick={() => editor?.chain().focus().toggleBold().run()}><b>B</b></button>
        <button type="button" class="rc-btn" aria-label="기울임" aria-pressed={act('italic')} class:rc-btn-active={act('italic')} onclick={() => editor?.chain().focus().toggleItalic().run()}><i>I</i></button>
        <button type="button" class="rc-btn" aria-label="밑줄" aria-pressed={act('underline')} class:rc-btn-active={act('underline')} onclick={() => editor?.chain().focus().toggleUnderline().run()}><u>U</u></button>
        <button type="button" class="rc-btn" data-sheet-btn aria-label="정렬" onclick={(e) => openSheet('align', e)}>{@render icon('alignLeft')}</button>
        <button type="button" class="rc-btn" aria-label="글머리 목록" aria-pressed={act('bulletList')} class:rc-btn-active={act('bulletList')} onclick={() => editor?.chain().focus().toggleBulletList().run()}>{@render icon('ul')}</button>
        <button type="button" class="rc-btn" aria-label="번호 목록" aria-pressed={act('orderedList')} class:rc-btn-active={act('orderedList')} onclick={() => editor?.chain().focus().toggleOrderedList().run()}>{@render icon('ol')}</button>
        <button type="button" class="rc-btn rc-btn-wide" data-sheet-btn aria-label="글자 크기" onclick={(e) => openSheet('size', e)}>{curSize()}</button>
        <button type="button" class="rc-btn" data-sheet-btn aria-label="글자색" onclick={(e) => openSheet('color', e)}><span class="rc-glyph rc-glyph-color">A</span></button>
        <button type="button" class="rc-btn" data-sheet-btn aria-label="더보기" onclick={(e) => openSheet('more', e)}>{@render icon('more')}</button>
      </div>
      {#if uploading > 0}<span class="rc-chip rc-chip-mobile" role="status">사진 업로드 중 ({uploading})</span>{/if}
    </div>
  {/if}

  <!-- ═════════ 원본 보존 블록 다이얼로그 ═════════ -->
  {#if legacyDlg}
    <div class="rc-modal-back" role="presentation" onclick={closeLegacyDialog}></div>
    <div class="rc-modal" role="dialog" aria-modal="true" aria-label={legacyDlg.mode === 'edit' ? '원본 HTML 편집' : '새 서식으로 변환'}>
      <div class="rc-sheet-head">
        <span class="rc-sheet-title">{legacyDlg.mode === 'edit' ? '원본 HTML 편집' : '새 서식으로 변환'}</span>
        <button type="button" class="rc-sheet-close" aria-label="닫기" onclick={closeLegacyDialog}>✕</button>
      </div>
      {#if legacyDlg.mode === 'edit'}
        <textarea class="rc-textarea" bind:value={legacyDlg.html} aria-label="원본 HTML" spellcheck="false"></textarea>
        <div class="rc-form-row">
          <button type="button" class="rc-chipbtn" onclick={closeLegacyDialog}>취소</button>
          <button type="button" class="rc-chipbtn rc-chipbtn-on" onclick={applyLegacyEdit}>적용</button>
        </div>
      {:else if legacyDlg.preview}
        <div class="rc-compare">
          <div>
            <p class="rc-compare-title">변환 전(원본)</p>
            <iframe class="rc-compare-box" sandbox="" referrerpolicy="no-referrer" title="변환 전(원본) 미리보기" tabindex="-1" srcdoc={buildSandboxedPreviewDoc(legacyDlg.html)}></iframe>
          </div>
          <div>
            <p class="rc-compare-title">변환 후</p>
            <iframe class="rc-compare-box" sandbox="" referrerpolicy="no-referrer" title="변환 후 미리보기" tabindex="-1" srcdoc={buildSandboxedPreviewDoc(legacyDlg.preview.html)}></iframe>
          </div>
        </div>
        {#if legacyDlg.preview.textMatches && legacyDlg.preview.lostMedia === 0}
          <p class="rc-ok" role="status">글자가 모두 같아요. 안전하게 변환할 수 있어요.</p>
        {:else}
          {#if legacyDlg.preview.lostMedia > 0}
            <p class="rc-err" role="alert">변환하면 이미지·동영상 {legacyDlg.preview.lostMedia}개가 사라져요.</p>
          {/if}
          {#if !legacyDlg.preview.textMatches}
            <p class="rc-err" role="alert">변환하면 일부 글자·요소가 사라져요. 원본을 그대로 두는 것을 권장해요.</p>
          {/if}
          <!-- 체크박스에서 Enter는 바깥 <form>(상품 신규등록)의 암묵 제출을 일으키므로 막는다 — 선택은 스페이스/클릭 -->
          <label class="rc-label"><input type="checkbox" bind:checked={legacyDlg.ack} onkeydown={(e) => { if (e.key === 'Enter') e.preventDefault() }} /> 내용이 달라지는 것을 확인했어요</label>
        {/if}
        <div class="rc-form-row">
          <button type="button" class="rc-chipbtn" onclick={closeLegacyDialog}>취소</button>
          <button type="button" class="rc-chipbtn rc-chipbtn-on" disabled={(!legacyDlg.preview.textMatches || legacyDlg.preview.lostMedia > 0) && !legacyDlg.ack} onclick={applyLegacyConvert}>변환 적용</button>
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .rc-root {
    position: relative;
    display: flex;
    flex-direction: column;
    background: var(--cs-surface-gray);
  }

  /* ── 툴바 ── */
  .rc-toolbar-wrap {
    position: sticky;
    top: 0;
    z-index: 6;
    background: var(--cs-surface-gray);
    border-bottom: 1px solid var(--cs-border);
  }
  .rc-toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px;
    padding: 6px 10px;
  }
  .rc-toolbar-ins { border-top: 1px solid var(--cs-border); }

  .rc-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-width: 36px;
    height: 34px;
    padding: 0 8px;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--cs-text);
    font: var(--text-pc-script-12);
    font-weight: 700;
    cursor: pointer;
    transition: background 0.12s;
  }
  .rc-btn:hover:not(:disabled) { background: color-mix(in srgb, var(--cs-purple) 8%, transparent); }
  .rc-btn-active { background: color-mix(in srgb, var(--cs-purple) 14%, transparent); color: var(--cs-purple); }
  .rc-btn:disabled { opacity: 0.4; cursor: default; }
  .rc-btn-wide { padding: 0 10px; }
  /* 도구 버튼 이름 말풍선 — 어두운 면(--cs-dark)에 흰 글자, 꼬리 포함(CmsHelpBubble과 같은 모양). 포인터 이벤트를 받지 않는다 */
  .rc-tip {
    position: fixed;
    z-index: 70;
    transform: translate(-50%, -100%);
    padding: 5px 10px;
    border-radius: var(--radius-sm);
    background: var(--cs-dark);
    color: var(--cs-white);
    font: var(--text-pc-script-12);
    font-weight: 700;
    white-space: nowrap;
    pointer-events: none;
  }
  .rc-tip::after {
    content: '';
    position: absolute;
    left: 50%;
    top: 100%;
    transform: translateX(-50%);
    border: 5px solid transparent;
    border-top-color: var(--cs-dark);
  }
  .rc-tip-below { transform: translate(-50%, 0); }
  .rc-tip-below::after { top: auto; bottom: 100%; border-top-color: transparent; border-bottom-color: var(--cs-dark); }
  .rc-btn-preview { margin-left: auto; }
  .rc-ins-tools { display: contents; }
  .rc-source {
    display: block;
    width: 100%;
    min-height: var(--rc-min-h, 320px);
    box-sizing: border-box;
    padding: 16px 20px 40px;
    border: none;
    outline: none;
    resize: vertical;
    background: var(--cs-surface-gray);
    color: var(--cs-text-dark);
    font: 13px/1.6 ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
    white-space: pre;
    overflow: auto;
    tab-size: 2;
  }
  .rc-drop { min-width: 92px; justify-content: space-between; }
  .rc-sep { width: 1px; height: 18px; margin: 0 4px; background: var(--cs-border); flex-shrink: 0; }
  .rc-glyph { font-size: 15px; font-weight: 900; line-height: 1; }
  .rc-glyph-color { border-bottom: 3px solid var(--cs-red-badge); padding-bottom: 1px; }
  .rc-glyph-bg { background: var(--cs-purple-op10); padding: 0 3px; }

  .rc-size { display: inline-flex; align-items: center; gap: 0; }
  .rc-size-step { min-width: 28px; padding: 0 4px; font-size: 16px; }
  .rc-size-val {
    min-width: 36px;
    height: 34px;
    border: none;
    border-radius: var(--radius-sm);
    background: var(--cs-white);
    color: var(--cs-text);
    font: var(--text-pc-body-14);
    cursor: pointer;
  }
  .rc-size-sheet { margin-top: 8px; justify-content: center; gap: 12px; }
  .rc-size-num { min-width: 52px; text-align: center; font: var(--text-pc-body-14); color: var(--cs-text); }

  .rc-chip {
    margin-left: auto;
    padding: 4px 10px;
    border-radius: var(--radius-full);
    background: var(--cs-purple-op10);
    color: var(--cs-purple);
    font: var(--text-pc-script-12);
    font-weight: 700;
  }

  /* ── 컨텍스트 도구줄 ── */
  .rc-ctx {
    position: absolute;
    z-index: 8;
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    gap: 2px;
    max-width: calc(100% - 16px);
    padding: 5px 8px;
    border-radius: var(--radius-md);
    background: var(--cs-purple-op10);
    box-shadow: 0 4px 14px color-mix(in srgb, var(--cs-dark) 16%, transparent);
    overflow-x: auto;
  }
  .rc-ctx > * { flex-shrink: 0; }
  /* 사진 크기 조절 손잡이 — 면(fill)만 사용, 호버는 배경색만 변경 */
  .rc-resize {
    position: absolute;
    z-index: 7;
    width: 14px;
    height: 14px;
    margin: -7px 0 0 -7px;
    border-radius: 4px;
    background: var(--cs-purple);
    touch-action: none;
    transition: background 0.12s;
  }
  .rc-resize-nw, .rc-resize-se { cursor: nwse-resize; }
  .rc-resize-ne, .rc-resize-sw { cursor: nesw-resize; }
  .rc-resize-w, .rc-resize-e { cursor: ew-resize; }
  .rc-resize-n, .rc-resize-s { cursor: ns-resize; }
  .rc-resize::before { content: ''; position: absolute; inset: -12px; } /* 터치 타겟 확대 */
  .rc-resize:hover { background: var(--cs-purple-hover); }
  .rc-resize-badge {
    position: absolute;
    z-index: 9;
    transform: translate(-50%, -50%);
    padding: 4px 10px;
    border-radius: var(--radius-md);
    background: var(--cs-dark);
    color: var(--cs-white);
    font: var(--text-pc-script-12);
    font-weight: 700;
    pointer-events: none;
  }
  .rc-ctx-count { padding: 0 6px; font: var(--text-pc-script-12); font-weight: 700; color: var(--cs-purple); }
  .rc-ib {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 36px;
    height: 36px;
    padding: 0;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--cs-text);
    cursor: pointer;
    transition: background 0.12s;
  }
  .rc-ib:hover:not(:disabled) { background: color-mix(in srgb, var(--cs-purple) 10%, transparent); }
  .rc-ib:disabled { opacity: 0.3; cursor: default; }
  .rc-ib-on { background: var(--cs-purple); color: var(--cs-white); }
  .rc-ib-on:hover:not(:disabled) { background: var(--cs-purple-hover); }
  .rc-ib-danger { color: var(--cs-red-badge); }
  .rc-ib-danger:hover:not(:disabled) { background: var(--cs-red-xlight); }
  .rc-ib-x { position: absolute; right: 4px; bottom: 3px; font-size: 9px; font-weight: 900; line-height: 1; }
  .rc-seg-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 36px;
    padding: 0 12px;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--cs-text);
    font: var(--text-pc-script-12);
    font-weight: 700;
    white-space: nowrap;
    cursor: pointer;
    transition: background 0.12s;
  }
  .rc-seg-btn:hover { background: color-mix(in srgb, var(--cs-purple) 10%, transparent); }
  .rc-chipbtn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 34px;
    padding: 0 12px;
    border: none;
    border-radius: var(--radius-full);
    background: var(--cs-white);
    color: var(--cs-text);
    font: var(--text-pc-script-12);
    font-weight: 700;
    cursor: pointer;
    transition: background 0.12s;
  }
  .rc-chipbtn:hover:not(:disabled) { background: var(--cs-lilac); }
  .rc-chipbtn:disabled { opacity: 0.4; cursor: default; }
  .rc-chipbtn-on { background: var(--cs-purple); color: var(--cs-white); }
  .rc-chipbtn-on:hover:not(:disabled) { background: var(--cs-purple-hover); }
  .rc-chipbtn-wide { width: 100%; margin-top: 8px; }

  /* ── 캔버스 ── */
  .rc-canvas-wrap { position: relative; min-height: var(--rc-min-h, 320px); }
  /* 요소 위·아래 이동 — 작은 면(fill) 버튼, 호버는 배경색 변경만. 선택 도구줄(z 8)보다 아래 */
  .rc-move { position: absolute; z-index: 6; display: flex; flex-direction: column; gap: 2px; }
  .rc-move-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    min-width: 24px;
    min-height: 24px;
    padding: 0;
    border: none;
    border-radius: 8px;
    background: var(--cs-lilac);
    color: var(--cs-purple);
    cursor: pointer;
  }
  .rc-move-btn:hover:not(:disabled) { background: var(--cs-purple); color: var(--cs-white); }
  .rc-move-btn:disabled { opacity: 0.35; cursor: default; }
  .rc-host { min-height: var(--rc-min-h, 320px); }
  /* 편집 영역 높이 조절 손잡이 — 면(fill)만 쓴다(윤곽선·그림자 없음), 호버는 배경색 변경만 */
  .rc-grow {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 16px;
    cursor: ns-resize;
    touch-action: none;
    user-select: none;
    background: var(--cs-surface-gray);
    border-top: 1px solid var(--cs-border);
  }
  .rc-grow:hover, .rc-grow:focus-visible, .rc-grow-active { background: var(--cs-purple-op10); outline: none; }
  .rc-grow-bar { width: 44px; height: 4px; border-radius: 2px; background: var(--cs-border); }
  .rc-grow:hover .rc-grow-bar, .rc-grow:focus-visible .rc-grow-bar, .rc-grow-active .rc-grow-bar { background: var(--cs-purple); }
  .rc-loading {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    margin: 0;
    font: var(--text-pc-body-14);
    color: var(--cs-text-placeholder);
    pointer-events: none;
  }
  .rc-host :global(.rc-canvas) {
    min-height: var(--rc-min-h, 320px);
    /* 오른쪽 40px 은 요소 이동 버튼 자리 */
    padding: 16px 40px 40px 20px;
    outline: none;
    background: var(--cs-white);
    font: var(--text-m-body-16L);
    line-height: 1.8;
    color: var(--cs-text-dark);
    word-break: break-word;
    /* 상세 화면(.d-article)과 같은 문단 간격: 최상위 요소 사이 16px */
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .rc-host :global(.rc-canvas p) { margin: 0; min-height: 1.8em; }
  .rc-host :global(.rc-canvas > p.is-editor-empty:first-child::before) {
    content: attr(data-placeholder);
    float: left;
    height: 0;
    color: var(--cs-text-placeholder);
    pointer-events: none;
  }
  .rc-host :global(.rc-canvas .ProseMirror-selectednode.rc-images),
  .rc-host :global(.rc-canvas .ProseMirror-selectednode.rc-youtube),
  .rc-host :global(.rc-canvas .ProseMirror-selectednode.rc-legacy) {
    background: var(--cs-purple-op10);
    box-shadow: 0 0 0 6px var(--cs-purple-op10);
    border-radius: var(--radius-md);
  }
  /* 사진 번호(묶음을 선택했을 때만) · 대표 배지 · 선택한 사진 표시 */
  .rc-host :global(.rc-images) { counter-reset: rcfig; }
  /* 표 칸 안 사진·동영상 — 칸은 세로 flex 가 아니라 align-self 가 안 먹으므로 정렬을 여백으로 맞춘다(고객 화면과 같은 규칙) */
  .rc-host :global(.rc-canvas td [data-rc-image-group]),
  .rc-host :global(.rc-canvas th [data-rc-image-group]),
  .rc-host :global(.rc-canvas td [data-rc-youtube]),
  .rc-host :global(.rc-canvas th [data-rc-youtube]) { margin-left: auto; margin-right: auto; }
  .rc-host :global(.rc-canvas [data-rc-image-group][data-align='left']),
  .rc-host :global(.rc-canvas [data-rc-youtube][data-align='left']) { margin-left: 0; margin-right: auto; }
  .rc-host :global(.rc-canvas [data-rc-image-group][data-align='right']),
  .rc-host :global(.rc-canvas [data-rc-youtube][data-align='right']) { margin-left: auto; margin-right: 0; }
  .rc-host :global(.rc-fig) { counter-increment: rcfig; }
  .rc-host :global(.rc-images.ProseMirror-selectednode .rc-fig::before) {
    content: counter(rcfig);
    position: absolute;
    top: 8px;
    left: 8px;
    z-index: 1;
    min-width: 22px;
    height: 22px;
    padding: 0 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: var(--radius-full);
    background: var(--cs-dark);
    color: var(--cs-white);
    font-size: 11px;
    font-weight: 700;
  }
  .rc-host :global(.rc-fig[data-head='1']::after) {
    content: '대표';
    position: absolute;
    top: 8px;
    right: 8px;
    z-index: 1;
    padding: 2px 8px;
    border-radius: var(--radius-full);
    background: var(--cs-red-badge);
    color: var(--cs-white);
    font-size: 11px;
    font-weight: 700;
  }
  .rc-host :global(.rc-fig-active .rc-img) { opacity: 0.78; }
  /* 끌어서 순서 변경: 선택된 묶음에서만 잡기 커서, 터치 스크롤 대신 드래그 */
  .rc-host :global(.rc-images.ProseMirror-selectednode .rc-fig) { cursor: grab; touch-action: none; user-select: none; }
  .rc-host :global(.rc-fig-dragging .rc-img) { opacity: 0.35; }
  .rc-host :global(.rc-fig-drop) { background: var(--cs-purple); border-radius: var(--radius-md); }
  .rc-host :global(.rc-fig-drop .rc-img) { opacity: 0.6; }
  .rc-host :global(.rc-img) { cursor: pointer; }
  .rc-host :global(.rc-legacy) {
    border-radius: var(--radius-md);
    background: var(--cs-white);
    overflow: hidden;
    cursor: pointer;
  }
  .rc-host :global(.rc-legacy-badge) {
    padding: 6px 12px;
    background: var(--cs-purple-op10);
    color: var(--cs-purple);
    font: var(--text-pc-script-12);
    font-weight: 700;
  }
  .rc-host :global(.rc-legacy-body) { position: relative; height: 200px; overflow: hidden; }
  .rc-host :global(.rc-legacy-body iframe) { display: block; width: 100%; height: 100%; border: 0; pointer-events: none; background: var(--cs-white); }
  /* 표: 셀 선택(드래그·Shift+클릭) 표시와 가로 넘침 */
  .rc-host :global(.rc-canvas .tableWrapper) { overflow-x: auto; }
  /* 표 자체의 인라인 height 는 처음 그려질 때 값으로 굳어 이후 높이 조절을 가린다 → 바깥 상자의 현재 값(--rc-table-h)이 항상 이기도록 !important */
  .rc-host :global(.rc-canvas .tableWrapper table) { height: var(--rc-table-h, auto) !important; }
  .rc-host :global(.rc-canvas table) { margin: 0; }
  .rc-host :global(.rc-canvas td),
  .rc-host :global(.rc-canvas th) { position: relative; }
  /* 칸 경계·표 모서리에서 커서가 바뀌어 '눌러서 선택할 수 있다' 는 표시(extensions.ts CellDragSelect) */
  .rc-host :global(.rc-canvas[data-rc-edge='cell']),
  .rc-host :global(.rc-canvas[data-rc-edge='cell'] td),
  .rc-host :global(.rc-canvas[data-rc-edge='cell'] th),
  .rc-host :global(.rc-canvas[data-rc-edge='cell'] td *),
  .rc-host :global(.rc-canvas[data-rc-edge='cell'] th *) { cursor: cell !important; }
  .rc-host :global(.rc-canvas[data-rc-edge='table']),
  .rc-host :global(.rc-canvas[data-rc-edge='table'] td),
  .rc-host :global(.rc-canvas[data-rc-edge='table'] th),
  .rc-host :global(.rc-canvas[data-rc-edge='table'] td *),
  .rc-host :global(.rc-canvas[data-rc-edge='table'] th *) { cursor: pointer !important; }
  .rc-host :global(.rc-canvas .selectedCell::after) {
    content: '';
    position: absolute;
    inset: 0;
    z-index: 2;
    background: color-mix(in srgb, var(--cs-purple) 10%, transparent); /* 칸 배경색·사진이 비쳐 보이도록 옅게 */
    pointer-events: none;
  }
  .rc-table-handle {
    position: absolute;
    z-index: 5;
    width: 22px;
    height: 22px;
    padding: 0;
    border: 0;
    border-radius: var(--radius-sm);
    background: var(--cs-purple-op10);
    color: var(--cs-purple);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }
  .rc-table-handle:hover { background: color-mix(in srgb, var(--cs-purple) 20%, transparent); }
  .rc-host :global(.ProseMirror-gapcursor::after) { border-top-color: var(--cs-purple); }

  /* CMS 변형(cms-uiux.md 토큰 허용 범위): --text-m-* 금지 → 캔버스(고객 화면 본문과 같은 타이포를 보여주는 작성 영역)는 14px/500 고정값 */
  .rc-root[data-variant='cms'] .rc-host :global(.rc-canvas) {
    font: inherit;
    font-size: 14px;
    font-weight: 500;
    line-height: 1.8;
  }

  /* ── 선택 시트(PC 팝오버) ── */
  .rc-sheet {
    position: fixed;
    z-index: 20;
    width: 260px;
    max-height: 340px;
    overflow: auto;
    padding: 10px 12px 12px;
    border-radius: var(--radius-md);
    background: var(--cs-white);
    box-shadow: 0 8px 24px color-mix(in srgb, var(--cs-dark) 18%, transparent);
  }
  .rc-sheet-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
  .rc-sheet-title { font: var(--text-pc-body-14); font-weight: 700; color: var(--cs-text); }
  .rc-sheet-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    padding: 0;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--cs-text-mid, var(--cs-text-dark));
    font-size: 14px;
    cursor: pointer;
  }
  .rc-sheet-close:hover { background: var(--cs-red-xlight); color: var(--cs-red-badge); }
  .rc-list { list-style: none; margin: 0; padding: 0; }
  .rc-list-item {
    width: 100%;
    min-height: 40px;
    padding: 0 10px;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--cs-text);
    font: var(--text-pc-body-14);
    text-align: left;
    cursor: pointer;
  }
  .rc-list-item:hover { background: color-mix(in srgb, var(--cs-purple) 8%, transparent); }
  .rc-list-h2 { font-size: 18px; font-weight: 900; }
  .rc-list-h3 { font-size: 16px; font-weight: 900; }
  .rc-chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .rc-palette { display: grid; grid-template-columns: repeat(5, 1fr); gap: 8px; }
  .rc-swatch {
    height: 36px;
    min-width: 36px;
    border: none;
    border-radius: var(--radius-sm);
    cursor: pointer;
  }
  .rc-swatch:hover { opacity: 0.8; }
  .rc-hint { margin: 8px 0 0; font: var(--text-pc-script-12); color: var(--cs-text-light); }
  .rc-form { display: flex; flex-direction: column; gap: 8px; }
  .rc-form-row { display: flex; justify-content: flex-end; gap: 6px; margin-top: 4px; }
  .rc-input {
    width: 100%;
    min-height: 40px;
    padding: 0 12px;
    border: none;
    border-radius: var(--radius-sm);
    background: var(--cs-surface-gray);
    color: var(--cs-text);
    font: var(--text-pc-body-14);
    outline: none;
  }
  .rc-input-num { width: 72px; margin-left: 6px; }
  /* 유튜브 주소·퍼가기 코드 입력 시트(동영상) — PC는 넓은 팝오버, 모바일은 하단 시트 폭 전체 */
  .rc-sheet-wide { width: 360px; max-height: none; }
  .rc-input-area { min-height: 76px; padding: 10px 12px; resize: none; font-family: inherit; line-height: 1.5; word-break: break-all; }
  .rc-video-thumb { display: block; width: 100%; aspect-ratio: 16 / 9; object-fit: cover; border-radius: var(--radius-md); background: var(--cs-lilac); }
  .rc-label { display: flex; align-items: center; gap: 6px; font: var(--text-pc-body-14); color: var(--cs-text); }
  .rc-err { margin: 0; font: var(--text-pc-script-12); color: var(--cs-red-badge); }
  .rc-ok { margin: 8px 0 0; font: var(--text-pc-script-12); color: var(--cs-purple); font-weight: 700; }
  .rc-emoji { display: grid; grid-template-columns: repeat(8, 1fr); gap: 2px; }
  .rc-emoji-btn { height: 34px; border: none; border-radius: var(--radius-sm); background: transparent; font-size: 20px; line-height: 1; cursor: pointer; }
  .rc-emoji-btn:hover { background: color-mix(in srgb, var(--cs-purple) 8%, transparent); }
  .rc-more-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px 2px; }
  .rc-more-item {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 76px;
    padding: 8px 2px;
    border: none;
    border-radius: var(--radius-md);
    background: transparent;
    color: var(--cs-text);
    font: var(--text-m-script-12);
    font-weight: 700;
    letter-spacing: -0.3px;
    cursor: pointer;
    transition: background 0.12s;
  }
  .rc-more-item:active { background: var(--cs-lilac); }
  .rc-more-ic {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    height: 44px;
    border-radius: var(--radius-full);
    background: var(--cs-surface-gray);
  }
  .rc-more-on { color: var(--cs-purple); }
  .rc-more-on .rc-more-ic { background: color-mix(in srgb, var(--cs-purple) 14%, transparent); }

  /* ── 모달 ── */
  .rc-modal-back { position: fixed; inset: 0; z-index: 60; background: color-mix(in srgb, var(--cs-dark) 45%, transparent); }
  .rc-modal {
    position: fixed;
    top: 50%;
    left: 50%;
    z-index: 61;
    transform: translate(-50%, -50%);
    width: min(720px, calc(100vw - 32px));
    max-height: calc(100dvh - 48px);
    overflow: auto;
    padding: 16px;
    border-radius: var(--radius-lg);
    background: var(--cs-white);
  }
  .rc-textarea {
    width: 100%;
    min-height: 240px;
    padding: 12px;
    border: none;
    border-radius: var(--radius-sm);
    background: var(--cs-surface-gray);
    color: var(--cs-text);
    font: 13px/1.5 ui-monospace, Menlo, monospace;
    resize: vertical;
    outline: none;
  }
  .rc-compare { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .rc-compare-title { margin: 0 0 4px; font: var(--text-pc-script-12); font-weight: 700; color: var(--cs-text-dark); }
  .rc-compare-box {
    display: block;
    width: 100%;
    height: 260px;
    border: 0;
    border-radius: var(--radius-sm);
    background: var(--cs-white);
  }

  /* ═════════ 모바일 (≤767px) ═════════ */
  .rc-mbar {
    position: fixed;
    left: 0;
    right: 0;
    z-index: 40;
    background: var(--cs-white);
    box-shadow: 0 -4px 16px color-mix(in srgb, var(--cs-dark) 12%, transparent);
  }
  .rc-mbar-scroll {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 12px;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
    scrollbar-width: none;
  }
  .rc-mbar-scroll::-webkit-scrollbar { display: none; }
  .rc-chip-mobile { position: absolute; right: 12px; top: -34px; margin: 0; }
  .rc-mobile .rc-btn { min-width: 44px; height: 44px; flex-shrink: 0; }
  .rc-mobile .rc-btn-wide { min-width: 52px; }
  .rc-mobile .rc-chipbtn { min-height: 44px; padding: 0 14px; }
  .rc-mobile .rc-seg-btn { min-height: 44px; }
  .rc-mobile .rc-ib { min-width: 44px; height: 44px; }
  /* 이동 버튼은 작게 보이되 손가락으로 누르는 영역은 더 넓게 */
  .rc-mobile .rc-move-btn { position: relative; }
  .rc-mobile .rc-move-btn::after { content: ''; position: absolute; inset: 0 -8px; }
  .rc-mobile .rc-move-btn:first-child::after { top: -10px; }
  .rc-mobile .rc-move-btn:last-child::after { bottom: -10px; }
  .rc-mobile .rc-canvas-wrap,
  .rc-mobile .rc-host { min-height: 50dvh; }
  .rc-mobile .rc-host :global(.rc-canvas) {
    min-height: 50dvh;
    /* 오른쪽 40px 은 요소 이동 버튼 자리 */
    padding: 16px 40px 120px 25px;
    font-size: 16px; /* iOS 입력 확대 방지 */
    line-height: 2;
    gap: 0;
  }
  .rc-sheet-mobile {
    position: fixed;
    top: auto;
    left: 0;
    right: 0;
    width: auto;
    max-height: 50dvh;
    z-index: 45;
    padding: 12px 16px 16px;
    border-radius: var(--radius-lg) var(--radius-lg) 0 0;
    box-shadow: 0 -8px 24px color-mix(in srgb, var(--cs-dark) 18%, transparent);
  }
  .rc-sheet-mobile .rc-swatch { height: 44px; }
  .rc-sheet-mobile .rc-list-item { min-height: 44px; }
  .rc-sheet-mobile .rc-input { min-height: 44px; font-size: 16px; }
  .rc-sheet-mobile.rc-sheet-wide { width: auto; max-height: 70dvh; }
  .rc-sheet-mobile .rc-input-area { min-height: 88px; }
  .rc-sheet-mobile .rc-video-thumb { width: 72%; margin: 0 auto; }
  .rc-sheet-mobile .rc-video-submit { width: 100%; min-height: 44px; }
  .rc-sheet-mobile .rc-emoji-btn { height: 44px; }
  .rc-sheet-mobile .rc-sheet-close { width: 44px; height: 44px; }
  .rc-mobile .rc-compare { grid-template-columns: 1fr; }
  .rc-mobile .rc-textarea { font-size: 16px; }
</style>
