/**
 * contentBlocksTiptap.ts — ContentBlock[] ↔ TipTap 문서 변환 + 충실도(무손실) 판정.
 *
 * 저장 형식(ContentBlock[])은 그대로 두고, 편집만 새 에디터(단일 문서)에서 한다.
 *  - blocksToDoc : 불러올 때. 글자·서식을 손실 없이 옮길 수 있는 text 블록만 문서 노드로 변환하고,
 *                  그렇지 않은 text 블록·html 블록은 LegacyHtml(원본 보존) 노드에 원본 그대로 담는다.
 *  - docToBlocks : 저장할 때. 연속된 텍스트 노드는 하나의 text 블록으로, 미디어/보존 노드는 각자의 블록으로 되돌린다.
 *
 * ⛔ 브라우저(DOM) 전용 — DOMParser / generateHTML이 document를 쓴다. SSR에서 호출하지 말 것(onMount 이후에만).
 */
import { generateHTML, generateJSON } from '@tiptap/core'
import type { Extensions, JSONContent } from '@tiptap/core'
import { IMAGE_WIDTH_MAX, extractYoutubeId, normalizeImageAlign, normalizeImageWidth, type ContentBlock, type ImageItem, type ImageLayout } from '$lib/types/content-editor'
import { createRichExtensions } from '$lib/components/editor/extensions'

let cachedExtensions: Extensions | null = null
function exts(): Extensions {
  return (cachedExtensions ??= createRichExtensions())
}

// ── 텍스트 지문 ─────────────────────────────────────────────

/** HTML의 글자(textContent)를 공백·NBSP·제로폭 문자를 정규화해 비교 가능한 문자열로 만든다. */
export function textFingerprint(html: string): string {
  if (!html) return ''
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html')
  return (doc.body.textContent ?? '')
    .replace(/[ ​‌‍﻿]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 공백을 전부 제거한 글자 지문(블록 경계 차이에 영향받지 않는 비교용). */
function squash(s: string): string {
  return s.replace(/[\s ​‌‍﻿]+/g, '')
}

// ── 레거시 HTML 정규화 ──────────────────────────────────────

const BLOCK_TAGS = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'hr'])
const BLOCK_ANCESTOR = 'p,div,h1,h2,h3,li,blockquote,td,th'

/** 편집기가 직접 내보낸 사진 묶음·동영상 블록(표 칸·목록 항목 안에 들어 있을 수 있다). 파서가 data-* 값으로 다시 만들므로 안쪽 요소는 정규화·판정 대상이 아니다. */
const EMBED_NODE_SELECTOR = 'div[data-rc-image-group], div[data-rc-youtube]'

function hasBlockDescendant(el: Element): boolean {
  return Array.from(el.querySelectorAll('*')).some((c) => BLOCK_TAGS.has(c.tagName.toLowerCase()))
}

/**
 * 기존 에디터(contenteditable) 산출물을 ProseMirror가 서식을 잃지 않고 읽을 수 있는 모양으로 바꾼다.
 *  - <div style="text-align:…"> → <p> (div는 파서가 풀어헤쳐 정렬이 사라진다)
 *  - span에 붙은 text-align을 상위 블록으로 승격
 *  - <p><br></p> → 빈 문단
 */
export function normalizeLegacyHtml(html: string): string {
  if (!html) return ''
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html')
  const root = doc.body

  root.querySelectorAll<HTMLElement>('span').forEach((span) => {
    const ta = span.style.textAlign
    if (!ta) return
    const block = span.closest<HTMLElement>(BLOCK_ANCESTOR)
    if (block && root.contains(block) && !block.style.textAlign) block.style.textAlign = ta
    span.style.removeProperty('text-align')
    if (!span.getAttribute('style')) span.removeAttribute('style')
  })

  Array.from(root.querySelectorAll('div'))
    .reverse()
    .forEach((div) => {
      if (div.matches(EMBED_NODE_SELECTOR) || div.closest(EMBED_NODE_SELECTOR)) return // 사진 묶음·동영상 노드는 그대로 둔다(풀면 표 칸 안 사진이 사라진다)
      if (!hasBlockDescendant(div)) {
        const p = doc.createElement('p')
        const style = div.getAttribute('style')
        if (style) p.setAttribute('style', style)
        while (div.firstChild) p.appendChild(div.firstChild)
        div.replaceWith(p)
        return
      }
      const ta = div.style.textAlign
      if (ta) {
        Array.from(div.children).forEach((child) => {
          if (child instanceof HTMLElement && BLOCK_TAGS.has(child.tagName.toLowerCase()) && !child.style.textAlign) {
            child.style.textAlign = ta
          }
        })
      }
      div.replaceWith(...Array.from(div.childNodes))
    })

  root.querySelectorAll('p').forEach((p) => {
    if (p.childNodes.length === 1 && p.firstChild instanceof HTMLElement && p.firstChild.tagName === 'BR') p.firstChild.remove()
  })

  return root.innerHTML
}

// ── 충실도 판정 ─────────────────────────────────────────────

const ALLOWED_TAGS = new Set([
  'p', 'span', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del', 'h1', 'h2', 'h3', 'ul', 'ol', 'li', 'blockquote', 'a', 'hr',
  'table', 'thead', 'tbody', 'tr', 'th', 'td', 'colgroup', 'col',
])
const BLOCK_STYLE_PROPS = new Set(['text-align', 'padding-left'])
const TABLE_STYLE_PROPS = new Set(['min-width', 'width', 'height', 'margin-left', 'margin-right']) // 편집기가 표·열 요소에 자동으로 붙이는 최소 너비(저장 → 재로드 시 원본 보존으로 떨어지지 않게)
const CELL_STYLE_PROPS = new Set(['background-color', 'vertical-align']) // 표 셀 배경색(편집기가 셀 속성으로 보존)
const SPAN_STYLE_PROPS = new Set(['font-size', 'font-family', 'color', 'background-color', 'font-weight', 'font-style', 'text-decoration'])
const ALLOWED_ATTRS = new Set(['style', 'href', 'target', 'rel', 'colspan', 'rowspan'])

/** 정규화된 HTML에 새 에디터가 표현하지 못하는 요소·속성·스타일이 있으면 사유를, 없으면 null을 돌려준다. */
function findUnsupported(normalizedHtml: string): string | null {
  const doc = new DOMParser().parseFromString(`<body>${normalizedHtml}</body>`, 'text/html')
  for (const el of Array.from(doc.body.querySelectorAll<HTMLElement>('*'))) {
    // 편집기가 저장한 사진 묶음·동영상(표 칸 안 포함)은 data-* 값으로 다시 만들어지므로 통과시킨다 — 안쪽은 검사하지 않는다
    if (el.closest(EMBED_NODE_SELECTOR)) continue
    const tag = el.tagName.toLowerCase()
    if (!ALLOWED_TAGS.has(tag)) return `tag:${tag}`
    for (const attr of Array.from(el.attributes)) {
      if (!ALLOWED_ATTRS.has(attr.name.toLowerCase())) return `attr:${attr.name}`
    }
    const style = el.getAttribute('style')
    if (style) {
      const allowed = tag === 'span' ? SPAN_STYLE_PROPS : tag === 'p' || /^h[1-3]$/.test(tag) ? BLOCK_STYLE_PROPS : tag === 'td' || tag === 'th' ? CELL_STYLE_PROPS : tag === 'table' || tag === 'col' ? TABLE_STYLE_PROPS : null
      if (!allowed) return `style-on:${tag}`
      for (let i = 0; i < el.style.length; i++) {
        const prop = el.style.item(i)
        if (!allowed.has(prop)) return `style:${prop}`
      }
      // 파서가 인식하지 못해 CSSStyleDeclaration에 담기지 않은 선언(예: CSS 변수)도 걸러낸다.
      const declared = style.split(';').map((d) => d.trim()).filter(Boolean).length
      if (declared > el.style.length) return 'style:unparsed'
    }
    if (tag === 'a' && !el.getAttribute('href')) return 'a:no-href'
  }
  return null
}

export interface FidelityResult {
  convertible: boolean
  reason?: string
}

function convertText(html: string): { json: JSONContent[]; reason?: undefined } | { json: null; reason: string } {
  const normalized = normalizeLegacyHtml(html)
  const risk = findUnsupported(normalized)
  if (risk) return { json: null, reason: risk }
  const doc = generateJSON(normalized, exts()) as JSONContent
  const back = generateHTML(doc, exts())
  if (textFingerprint(html) !== textFingerprint(back)) return { json: null, reason: 'text-mismatch' }
  return { json: doc.content ?? [] }
}

/** text 블록 HTML을 새 문서로 옮겼다가 되돌렸을 때 글자가 같은지·표현 불가 요소가 없는지 판정한다. */
export function classifyBlockFidelity(html: string): FidelityResult {
  if (!html || !html.trim()) return { convertible: true }
  const r = convertText(html)
  return r.json ? { convertible: true } : { convertible: false, reason: r.reason }
}

/** 글자가 아닌 시각 요소(이미지·SVG·동영상 등) 개수 — 새 서식(문단·제목·표)은 이런 요소를 담지 못해 변환하면 사라진다. */
export function countMediaElements(html: string): number {
  if (!html) return 0
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html')
  return doc.body.querySelectorAll('img, picture, svg, video, audio, canvas, iframe, object, embed').length
}

/** 강제 변환 미리보기용 — 판정과 무관하게 변환 결과 HTML과 글자 일치 여부, 사라지는 이미지·동영상 개수를 돌려준다. */
export function previewConversion(html: string): { html: string; doc: JSONContent; textMatches: boolean; lostMedia: number } {
  const doc = generateJSON(normalizeLegacyHtml(html), exts()) as JSONContent
  const back = generateHTML(doc, exts())
  const lostMedia = Math.max(0, countMediaElements(html) - countMediaElements(back))
  return { html: back, doc, textMatches: textFingerprint(html) === textFingerprint(back), lostMedia }
}

// ── blocks → doc ────────────────────────────────────────────

export function blocksToDoc(blocks: ContentBlock[]): JSONContent {
  const content: JSONContent[] = []
  blocks.forEach((b, i) => {
    switch (b.type) {
      case 'text': {
        const html = b.html ?? ''
        if (!html.trim()) break
        const r = convertText(html)
        if (r.json) content.push(...r.json)
        else content.push({ type: 'legacyHtml', attrs: { html, kind: 'text', id: `lg-${i}` } })
        break
      }
      case 'html': {
        if (!(b.content ?? '').trim()) break
        content.push({ type: 'legacyHtml', attrs: { html: b.content, kind: 'html', id: `lg-${i}` } })
        break
      }
      case 'image':
        content.push({ type: 'imageGroup', attrs: { layout: b.layout, images: b.images ?? [], width: normalizeImageWidth(b.width), align: normalizeImageAlign(b.align) } })
        break
      case 'youtube':
        if (b.videoId) content.push({ type: 'youtubeEmbed', attrs: { videoId: b.videoId, url: b.url ?? '', width: normalizeImageWidth(b.width), align: normalizeImageAlign(b.align) } })
        break
      case 'divider':
        content.push({ type: 'horizontalRule' })
        break
      default:
        break // link-entry: 저장 대상이 아닌 미완성 입력폼
    }
  })
  if (content.length === 0) content.push({ type: 'paragraph' })
  return { type: 'doc', content }
}

// ── doc → blocks ────────────────────────────────────────────

function isEmptyParagraph(n: JSONContent): boolean {
  return n.type === 'paragraph' && (!n.content || n.content.length === 0)
}

/** 빈 문단 <p></p>는 상세 화면에서 높이가 0으로 접히므로 <br>을 채워 편집 화면과 같은 한 줄을 유지한다. */
function fillEmptyParagraphs(html: string): string {
  return html.replace(/<p((?:\s[^>]*)?)><\/p>/g, '<p$1><br></p>')
}

export function docToBlocks(doc: JSONContent): ContentBlock[] {
  const blocks: ContentBlock[] = []
  let run: JSONContent[] = []
  const flush = () => {
    if (run.length > 0 && !run.every(isEmptyParagraph)) {
      blocks.push({ type: 'text', html: fillEmptyParagraphs(generateHTML({ type: 'doc', content: run }, exts())) })
    }
    run = []
  }
  for (const node of doc.content ?? []) {
    switch (node.type) {
      case 'imageGroup': {
        flush()
        const attrs = node.attrs ?? {}
        const layout = (attrs.layout === 'collage' || attrs.layout === 'slide' ? attrs.layout : 'individual') as ImageLayout
        const width = normalizeImageWidth(attrs.width)
        const align = normalizeImageAlign(attrs.align)
        blocks.push({
          type: 'image',
          layout,
          images: ((attrs.images as ImageItem[]) ?? []).map((x) => ({ ...x })),
          // 기본값(100%·가운데)이면 쓰지 않아 기존 저장 형식과 바이트 호환
          ...(width < IMAGE_WIDTH_MAX ? { width } : {}),
          ...(align !== 'center' ? { align } : {}),
        })
        break
      }
      case 'youtubeEmbed': {
        flush()
        const ytWidth = normalizeImageWidth(node.attrs?.width)
        const ytAlign = normalizeImageAlign(node.attrs?.align)
        blocks.push({
          type: 'youtube',
          videoId: String(node.attrs?.videoId ?? ''),
          url: String(node.attrs?.url ?? ''),
          // 기본값(100%·가운데)이면 쓰지 않아 기존 저장 형식과 바이트 호환
          ...(ytWidth < IMAGE_WIDTH_MAX ? { width: ytWidth } : {}),
          ...(ytAlign !== 'center' ? { align: ytAlign } : {}),
        })
        break
      }
      case 'legacyHtml': {
        flush()
        const html = String(node.attrs?.html ?? '')
        blocks.push(node.attrs?.kind === 'html' ? { type: 'html', content: html } : { type: 'text', html })
        break
      }
      case 'horizontalRule':
        flush()
        blocks.push({ type: 'divider' })
        break
      default:
        run.push(node)
    }
  }
  flush()
  return blocks.length > 0 ? blocks : [{ type: 'text', html: '' }]
}

// ── 저장 직전 누락 점검 ─────────────────────────────────────

function docChunks(node: JSONContent, out: string[]): void {
  if (node.type === 'text') out.push(node.text ?? '')
  else if (node.type === 'legacyHtml') out.push(textFingerprint(String(node.attrs?.html ?? '')))
  if (node.content) node.content.forEach((c) => docChunks(c, out))
}

function blocksChunks(blocks: ContentBlock[]): string[] {
  return blocks.map((b) => (b.type === 'text' ? textFingerprint(b.html) : b.type === 'html' ? textFingerprint(b.content) : ''))
}

/** 편집 문서의 글자와, 그 문서를 저장 형식(ContentBlock[])으로 바꾼 결과의 글자가 같은지 확인한다. */
export function verifySerialization(doc: JSONContent): { ok: boolean; blocks: ContentBlock[] } {
  const blocks = docToBlocks(doc)
  const docText: string[] = []
  docChunks(doc, docText)
  return { ok: squash(docText.join('')) === squash(blocksChunks(blocks).join('')), blocks }
}

/** 두 블록 배열의 글자가 같은지(공백 무시) — 감사 스크립트·테스트용. */
export function blocksTextEqual(a: ContentBlock[], b: ContentBlock[]): boolean {
  return squash(blocksChunks(a).join('')) === squash(blocksChunks(b).join(''))
}

// ── HTML 코드 모드: 블록 ↔ 코드 문자열 (무손실 왕복) ─────────────
//
// 코드 모드는 본문 전체를 "블록 표식 + 원본 내용"으로 펼친 한 덩어리 문자열이다.
//   <!--rc:text-->\n(문단 HTML)\n          ← 일반 서식 블록(text)
//   <!--rc:html-->\n(원본 HTML)\n          ← 원본 보존 블록(html)
//   <!--rc:image {…}-->\n                  ← 사진 묶음 · youtube · divider · link-entry 도 같은 형식(JSON)
// 저장된 블록을 코드로 바꾸는 순간 되돌려 비교해, 한 글자라도 달라지면 코드 모드로 들어가지 않는다(null).

type SourceType = 'text' | 'html' | 'image' | 'youtube' | 'divider' | 'link-entry'
const SOURCE_MARK = /<!--rc:(text|html|image|youtube|divider|link-entry)(?: (\{[\s\S]*?\}))?-->\n?/g

/** 키 순서와 무관하게 같은 값이면 같은 문자열 — 왕복 일치 검사용 */
function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`).join(',')}}`
  }
  return JSON.stringify(v) ?? 'null'
}

function blocksToSourceRaw(blocks: ContentBlock[]): string {
  return blocks
    .map((b) => {
      if (b.type === 'text') return `<!--rc:text-->\n${b.html ?? ''}\n`
      if (b.type === 'html') return `<!--rc:html-->\n${b.content ?? ''}\n`
      const { type, ...rest } = b
      const payload = Object.keys(rest).length > 0 ? ` ${JSON.stringify(rest).replace(/>/g, '\\u003e')}` : ''
      return `<!--rc:${type}${payload}-->\n`
    })
    .join('')
}

export type SourceParseResult = { ok: true; blocks: ContentBlock[] } | { ok: false; error: string }

/** 코드 문자열 → 블록. 표식 없는 앞부분(외부에서 붙여넣은 HTML)은 원본 보존 블록(html)으로 담아 한 글자도 바꾸지 않는다. */
export function sourceToBlocks(source: string): SourceParseResult {
  const blocks: ContentBlock[] = []
  const trimOne = (s: string) => (s.endsWith('\n') ? s.slice(0, -1) : s)
  const pushRaw = (type: 'text' | 'html', raw: string) => {
    const body = trimOne(raw)
    if (type === 'text') blocks.push({ type: 'text', html: body })
    else blocks.push({ type: 'html', content: body })
  }
  let last = 0
  let cur: { type: SourceType; payload?: string } | null = null
  const closeCur = (end: number): SourceParseResult | null => {
    const seg = source.slice(last, end)
    if (!cur) {
      if (seg.trim()) pushRaw('html', seg) // 표식 앞의 맨 앞 내용
      return null
    }
    if (cur.type === 'text' || cur.type === 'html') {
      pushRaw(cur.type, seg)
      return null
    }
    let data: Record<string, unknown> = {}
    if (cur.payload) {
      try {
        const parsed: unknown = JSON.parse(cur.payload)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not-object')
        data = parsed as Record<string, unknown>
      } catch {
        return { ok: false, error: `<!--rc:${cur.type} …--> 표식의 값 형식이 올바르지 않아요.` }
      }
    }
    if (cur.type === 'image') {
      const layoutOk = data.layout === 'individual' || data.layout === 'collage' || data.layout === 'slide'
      const imagesOk = Array.isArray(data.images) && data.images.every((x) => !!x && typeof x === 'object' && typeof (x as { url?: unknown }).url === 'string')
      if (!layoutOk || !imagesOk) return { ok: false, error: '<!--rc:image …--> 표식에는 layout(individual·collage·slide)과 images(주소 목록)가 있어야 해요.' }
    }
    if (cur.type === 'youtube' && typeof data.videoId !== 'string') return { ok: false, error: '<!--rc:youtube …--> 표식에는 videoId가 있어야 해요.' }
    blocks.push({ type: cur.type, ...data } as ContentBlock)
    if (seg.trim()) pushRaw('html', seg) // 사진·구분선 뒤에 직접 적은 내용은 원본 보존 블록으로 둔다
    return null
  }
  SOURCE_MARK.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = SOURCE_MARK.exec(source))) {
    const err = closeCur(m.index)
    if (err) return err
    cur = { type: m[1] as SourceType, payload: m[2] }
    last = m.index + m[0].length
  }
  const err = closeCur(source.length)
  if (err) return err
  return { ok: true, blocks }
}

/** 저장된 블록 → 코드 문자열. 되돌려 비교해 한 글자라도 달라지면 null(코드 모드 진입 불가 — 원본은 건드리지 않는다). */
export function blocksToSource(blocks: ContentBlock[]): string | null {
  const source = blocksToSourceRaw(blocks)
  const back = sourceToBlocks(source)
  if (!back.ok) return null
  return stableStringify(back.blocks) === stableStringify(blocks) ? source : null
}

const toLF = (s: string): string => s.replace(/\r\n?/g, '\n')

/** 입력칸은 줄바꿈을 LF로 통일하므로, 코드 화면용 문자열도 같게 맞춘다(원본 블록은 건드리지 않는다). */
export function normalizeSourceNewlines(source: string): string {
  return toLF(source)
}

/**
 * 코드에서 되돌린 블록 중 줄바꿈(CRLF→LF) 외에는 원본과 같은 블록은 원본 값 그대로 되돌려 놓는다 —
 * 고치지 않은 블록의 바이트가 코드 화면을 거치며 바뀌지 않게 한다. 고친 블록은 입력한 그대로.
 */
export function restoreUnchangedBlocks(parsed: ContentBlock[], original: ContentBlock[]): ContentBlock[] {
  const pool = new Map<string, ContentBlock[]>()
  for (const o of original) {
    const k = stableStringify(normalizeBlockLF(o))
    pool.set(k, [...(pool.get(k) ?? []), o])
  }
  return parsed.map((p) => {
    const k = stableStringify(normalizeBlockLF(p))
    const q = pool.get(k)
    return q && q.length > 0 ? (q.shift() as ContentBlock) : p
  })
}

function normalizeBlockLF(b: ContentBlock): ContentBlock {
  if (b.type === 'text') return { ...b, html: toLF(b.html ?? '') }
  if (b.type === 'html') return { ...b, content: toLF(b.content ?? '') }
  return b
}

// ── 코드 붙여넣기(일반 사용자 편집기) ───────────────────────────

/** 붙여넣은 글자가 코드 모드 표식 코드인지(맨 앞이 `<!--rc:` 표식) */
export function looksLikeRcSource(text: string): boolean {
  return /^\s*<!--rc:(text|html|image|youtube|divider|link-entry)[ >-]/.test(text)
}

/**
 * 붙여넣은 글자가 "HTML 코드"인지 — 코드 편집기·Gemini·ChatGPT 코드 블록에서 복사한 외부 HTML.
 * 첫 글자가 HTML 태그(또는 doctype)로 시작하고 닫는 태그·자체 닫힘·사진·iframe 중 하나가 있어야 한다. 표식 코드(<!--rc:…-->)는 제외한다.
 * 화면에서 복사한 서식 글자(text/plain 에 태그가 없음)는 해당하지 않는다.
 */
export function looksLikeHtmlCode(text: string): boolean {
  if (!text || text.length < 20 || looksLikeRcSource(text)) return false
  const t = text.trim()
  if (!/^<(?:!doctype|html|head|body|div|section|article|main|header|footer|p|h[1-6]|table|ul|ol|img|iframe|figure|span|center|style|link|meta|a|br|hr)\b/i.test(t)) return false
  return /<\/[a-z][a-z0-9]*\s*>|\/>|<img\b|<iframe\b/i.test(t)
}

/** 블록 → 코드 화면용 표식 코드(검증 없이 그대로 펼친다) — 새로 만든 블록을 코드 화면에 넣을 때 사용 */
export function blocksToSourceText(blocks: ContentBlock[]): string {
  return blocksToSourceRaw(blocks)
}

/**
 * 붙여넣은 글자 블록을 새 서식으로 옮길 수 있는지(표현 불가 요소·속성이 없고, 공백을 뺀 글자가 같은지).
 * 편집기가 저장본을 불러올 때의 엄격한 판정(classifyBlockFidelity)과 달리, 문단 끝 공백(`…으로 </strong></p>`)처럼 문단 사이 공백만 달라지는 경우는 통과시킨다 —
 * 엄격 판정은 이런 실제 상품설명 문단을 '변환 불가'로 보아 붙여넣을 내용이 하나도 없게 만들었다. 불러오기 판정은 바꾸지 않는다(저장된 구성 보호).
 */
export function isPastedTextConvertible(html: string): boolean {
  const normalized = normalizeLegacyHtml(html)
  if (findUnsupported(normalized)) return false
  const doc = generateJSON(normalized, exts()) as JSONContent
  return squash(textFingerprint(html)) === squash(textFingerprint(generateHTML(doc, exts())))
}

/**
 * 외부에서 붙여넣은 코드의 블록 중 일반 사용자 화면에 안전하게 넣을 수 있는 것만 남긴다.
 * 서식 문단·사진 묶음(http/https 주소만)·유튜브·구분선만 허용하고, 원본 HTML 블록과 표현 불가 문단은 건너뛴다.
 */
export function filterPastedBlocksForUser(blocks: ContentBlock[]): { blocks: ContentBlock[]; skipped: number } {
  const kept: ContentBlock[] = []
  let skipped = 0
  for (const b of blocks) {
    if (b.type === 'text') {
      if (!b.html.trim()) continue
      if (isPastedTextConvertible(b.html)) kept.push(b)
      else skipped++
    } else if (b.type === 'image') {
      const images = b.images.filter((im) => /^https?:\/\//i.test(im.url))
      if (images.length > 0) kept.push({ ...b, images })
      else skipped++
      if (images.length < b.images.length && images.length > 0) skipped++
    } else if (b.type === 'youtube') {
      if (/^[\w-]{11}$/.test(b.videoId)) kept.push(b)
      else skipped++
    } else if (b.type === 'divider') {
      kept.push(b)
    } else {
      skipped++
    }
  }
  return { blocks: kept, skipped }
}

// ── 크레이지로그 코드 붙여넣기: 원본 HTML 블록을 글자·글자 서식·사진으로 변환 ─────────────
//
// 원본 HTML 블록은 그대로 넣을 수 없다(스크립트·배치 스타일 등, 크레이지로그 서버 정화가 최종 방어선). 대신 편집기가 표현할 수 있는 것은 전부 옮긴다:
//   · 글자와 글자 서식(굵게·기울임·밑줄·글자색·글자 크기·배경색·서체·정렬·제목·목록·표·링크)은 편집기 변환 그대로
//   · 사진(<img>)은 문서 순서대로 사진 묶음으로 — http/https 주소는 그대로, data:(png·jpeg·webp) 사진은 호출부가 저장소에 올린 뒤 주소를 바꿔 넣는다
//   · 스크립트·스타일·링크 태그, 동영상·iframe·SVG, 컨테이너 배치(그리드·flex·여백·테두리)는 제외한다

export interface PastedDataImage {
  /** 문서 안에서 이 사진을 가리키는 임시 주소(rc-pending:N) — 업로드 뒤 실제 주소로 바꾼다 */
  token: string
  mime: 'image/png' | 'image/jpeg' | 'image/webp'
  base64: string
  alt: string
}

export interface PastedHtmlConversion {
  content: JSONContent[]
  dataImages: PastedDataImage[]
  /** 넣지 못한 사진·동영상 등의 개수 */
  skipped: number
}

const PASTE_IMG_TOKEN = /⟦RC(IMG|YT):([A-Za-z0-9_-]+)⟧/g
const PASTE_DATA_IMG = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/i
const PASTE_GROUP_MAX = 30
/** 한 번의 붙여넣기에서 저장소에 올릴 수 있는 data: 사진 상한 — 클립보드 한 번으로 업로드가 폭주하지 않게 한다(초과분은 넣지 않고 안내) */
export const PASTE_DATA_IMAGE_MAX = 20

function pieceHasText(nodes: JSONContent[]): boolean {
  return nodes.some((n) => n.type === 'text' && (n.text ?? '').trim().length > 0)
}

/** 원본 안에 이미 들어 있는 내부 토큰 모양(⟦RCIMG:N⟧) 글자는 위조일 수 있으므로 미리 지운다 */
function stripForgedImageTokens(root: HTMLElement): void {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const hits: Text[] = []
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (PASTE_IMG_TOKEN.test(n.nodeValue ?? '')) hits.push(n as Text)
    PASTE_IMG_TOKEN.lastIndex = 0
  }
  hits.forEach((t) => {
    t.nodeValue = (t.nodeValue ?? '').replace(PASTE_IMG_TOKEN, '')
  })
}

/** 유튜브 주소만 인정 — extractYoutubeId 는 호스트를 보지 않으므로 가짜 주소(다른 호스트에 유튜브 주소를 끼운 것)를 여기서 걸러낸다 */
function youtubeIdFromIframeSrc(src: string): string | null {
  let host: string
  try {
    host = new URL(src.trim()).hostname.toLowerCase()
  } catch {
    return null
  }
  if (!/^(?:www\.|m\.)?(?:youtube\.com|youtube-nocookie\.com|youtu\.be)$/.test(host)) return null
  const id = extractYoutubeId(src.trim())
  return id && /^[A-Za-z0-9_-]{6,20}$/.test(id) ? id : null
}

/** 빈 글자 조각(text: '')을 모두 제거한다 — 편집기는 빈 글자 노드를 거부해 삽입 전체가 예외로 끝난다(토큰을 지운 뒤 남는 경우) */
export function dropEmptyTextNodes(node: JSONContent): JSONContent {
  if (!node.content) return node
  const content = node.content
    .filter((c) => !(c.type === 'text' && !c.text))
    .map((c) => dropEmptyTextNodes(c))
  return { ...node, content }
}

export function convertHtmlBlockForUser(html: string, opts: { youtube?: boolean } = {}): PastedHtmlConversion {
  const dom = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html')
  const root = dom.body
  let skipped = 0
  root.querySelectorAll('script, style, link, meta, title, noscript, template').forEach((el) => el.remove())
  stripForgedImageTokens(root)
  root.querySelectorAll('iframe, video, audio, canvas, object, embed, svg').forEach((el) => {
    // 원본 보존 블록을 새 서식으로 바꿀 때는 유튜브 iframe 을 동영상 블록으로 옮긴다(그 외 동영상·iframe 은 제외)
    if (opts.youtube && el.tagName === 'IFRAME') {
      const id = youtubeIdFromIframeSrc(el.getAttribute('src') ?? '')
      if (id) {
        el.replaceWith(dom.createTextNode(`⟦RCYT:${id}⟧`))
        return
      }
    }
    skipped++
    el.remove()
  })
  const refs: ({ url: string; alt: string } | { data: PastedDataImage })[] = []
  let dataCount = 0
  Array.from(root.querySelectorAll('img')).forEach((img) => {
    const src = (img.getAttribute('src') ?? '').trim()
    const alt = img.getAttribute('alt') ?? ''
    if (/^https?:\/\//i.test(src)) {
      img.replaceWith(dom.createTextNode(`⟦RCIMG:${refs.push({ url: src, alt }) - 1}⟧`))
      return
    }
    const m = PASTE_DATA_IMG.exec(src)
    if (m && dataCount < PASTE_DATA_IMAGE_MAX) {
      dataCount++
      const i = refs.length
      refs.push({ data: { token: `rc-pending:${i}`, mime: m[1].toLowerCase() as PastedDataImage['mime'], base64: m[2].replace(/\s+/g, ''), alt } })
      img.replaceWith(dom.createTextNode(`⟦RCIMG:${i}⟧`))
      return
    }
    skipped++
    img.remove()
  })

  const doc = generateJSON(normalizeLegacyHtml(root.innerHTML), exts()) as JSONContent
  const dataImages = refs.flatMap((r) => ('data' in r ? [r.data] : []))
  const out: JSONContent[] = []
  let group: ImageItem[] = []
  const flushGroup = () => {
    for (let i = 0; i < group.length; i += PASTE_GROUP_MAX) {
      out.push({ type: 'imageGroup', attrs: { layout: 'individual', images: group.slice(i, i + PASTE_GROUP_MAX) } })
    }
    group = []
  }
  const refToItem = (i: number): ImageItem | null => {
    const r = refs[i]
    if (!r) return null
    return 'data' in r ? { url: r.data.token, alt: r.data.alt } : { url: r.url, alt: r.alt }
  }

  /** 문단·제목 하나를 글 조각 / 사진 묶음 / 동영상 순서대로 쪼갠다(연속된 사진은 한 묶음). 비어 버리면 빈 배열 */
  const splitInline = (para: JSONContent): JSONContent[] => {
    const res: JSONContent[] = []
    let cur: JSONContent[] = []
    let grp: ImageItem[] = []
    const flushG = () => {
      for (let i = 0; i < grp.length; i += PASTE_GROUP_MAX) {
        res.push({ type: 'imageGroup', attrs: { layout: 'individual', images: grp.slice(i, i + PASTE_GROUP_MAX) } })
      }
      grp = []
    }
    const flushP = () => {
      if (pieceHasText(cur)) {
        flushG()
        res.push({ ...para, content: cur })
      }
      cur = []
    }
    for (const part of para.content ?? []) {
      if (part.type !== 'text') {
        if (pieceHasText(cur)) cur.push(part)
        continue
      }
      const text = part.text ?? ''
      let last = 0
      for (const m of text.matchAll(PASTE_IMG_TOKEN)) {
        const before = text.slice(last, m.index)
        if (before) cur.push({ ...part, text: before })
        flushP()
        if (m[1] === 'YT') {
          flushG()
          res.push({ type: 'youtubeEmbed', attrs: { videoId: m[2], url: `https://www.youtube.com/watch?v=${m[2]}` } })
        } else {
          const item = refToItem(Number(m[2]))
          if (item) grp.push(item)
        }
        last = (m.index ?? 0) + m[0].length
      }
      const rest = text.slice(last)
      if (rest) cur.push({ ...part, text: rest })
    }
    if (pieceHasText(cur)) flushP()
    flushG()
    return res
  }
  /** 표·목록·인용·제목 안을 돌며 문단·제목의 사진 자리표를 실제 블록으로 바꾼다. 칸·항목이 비면 빈 문단을 둔다(칸은 블록 1개 이상, 목록 항목은 첫 줄이 문단이어야 한다) */
  const expandEmbedsIn = (node: JSONContent): JSONContent[] => {
    if (node.type === 'paragraph' || node.type === 'heading') {
      const hasToken = PASTE_IMG_TOKEN.test(JSON.stringify(node.content ?? []))
      PASTE_IMG_TOKEN.lastIndex = 0
      if (!hasToken) return [node]
      const parts = splitInline(node)
      return parts.length > 0 ? parts : node.type === 'heading' ? [] : [{ ...node, content: [] }]
    }
    if (!node.content) return [node]
    let content = node.content.flatMap(expandEmbedsIn)
    if ((node.type === 'tableCell' || node.type === 'tableHeader' || node.type === 'listItem' || node.type === 'blockquote') && content.length === 0) content = [{ type: 'paragraph' }]
    if (node.type === 'listItem' && content[0]?.type !== 'paragraph') content = [{ type: 'paragraph' }, ...content]
    return [{ ...node, content }]
  }

  for (const node of doc.content ?? []) {
    if (node.type !== 'paragraph') {
      // 문단 밖(목록·표·인용·제목)에 있던 사진·동영상은 그 자리(표 칸·목록 항목 안, 제목 바로 뒤)에 사진 묶음·동영상 블록으로 옮긴다
      flushGroup()
      out.push(...expandEmbedsIn(node))
      continue
    }
    let cur: JSONContent[] = []
    let hadImage = false
    let sawToken = false
    const flushPara = () => {
      if (pieceHasText(cur)) {
        flushGroup()
        out.push({ ...node, content: cur })
      }
      cur = []
    }
    for (const part of node.content ?? []) {
      if (part.type !== 'text') {
        if (pieceHasText(cur)) cur.push(part)
        continue
      }
      const text = part.text ?? ''
      let last = 0
      for (const m of text.matchAll(PASTE_IMG_TOKEN)) {
        const before = text.slice(last, m.index)
        if (before) cur.push({ ...part, text: before })
        flushPara()
        sawToken = true
        if (m[1] === 'YT') {
          flushGroup()
          out.push({ type: 'youtubeEmbed', attrs: { videoId: m[2], url: `https://www.youtube.com/watch?v=${m[2]}` } })
          hadImage = true
        } else {
          const item = refToItem(Number(m[2]))
          if (item) {
            group.push(item)
            hadImage = true
          }
        }
        last = (m.index ?? 0) + m[0].length
      }
      const rest = text.slice(last)
      if (rest && (rest.trim() || !hadImage || pieceHasText(cur))) cur.push({ ...part, text: rest })
    }
    if (pieceHasText(cur)) {
      flushPara()
    } else if (!hadImage && !sawToken) {
      // 사진 없는 빈 문단(<p><br></p>)은 그대로 둔다 — 사진 묶음 사이를 끊는다
      flushGroup()
      out.push(node.content && node.content.length === 0 ? node : { ...node, content: node.content ?? [] })
    }
  }
  flushGroup()
  // 본문에 실제로 쓰인 사진만 올린다(자리표가 남지 않은 사진 때문에 저장소에 쓸 일 없는 파일이 쌓이지 않게)
  const used = JSON.stringify(out)
  return { content: out, dataImages: dataImages.filter((d) => used.includes(`"${d.token}"`)), skipped }
}

/**
 * 원본 보존 블록 → 새 서식 변환(이미지·유튜브 보존판). 글자·글자 서식·사진(https·data:)·유튜브를 문서 순서대로 옮기고,
 * 그 밖의 동영상·SVG·표/목록 안 사진 등 옮길 수 없는 것만 lostMedia 로 센다. data: 사진은 호출부가 올린 뒤 applyUploadedImages 로 주소를 바꾼다.
 */
export function previewLegacyConvert(html: string): { html: string; doc: JSONContent; content: JSONContent[]; dataImages: PastedDataImage[]; textMatches: boolean; lostMedia: number } {
  const r = convertHtmlBlockForUser(html, { youtube: true })
  const doc: JSONContent = { type: 'doc', content: r.content }
  let back = generateHTML(doc, exts())
  // 미리보기에서만 임시 주소를 원래 data: 사진으로 되돌려 보여준다
  for (const d of r.dataImages) back = back.split(d.token).join(`data:${d.mime};base64,${d.base64}`)
  return { html: back, doc, content: r.content, dataImages: r.dataImages, textMatches: textFingerprint(html) === textFingerprint(back.replace(/<span class="rc-yt-badge">[^<]*<\/span>/g, '')), lostMedia: r.skipped }
}

/** 변환 결과 안의 임시 사진 주소(rc-pending:N)를 업로드된 실제 주소로 바꾼다. 올리지 못한 사진은 빼고 그 개수를 돌려준다. */
export function applyUploadedImages(content: JSONContent[], urlByToken: Record<string, string | null>): { content: JSONContent[]; dropped: number } {
  let dropped = 0
  // 표 칸·목록 항목 안의 사진 묶음도 처리하도록 안쪽까지 돈다
  const walk = (node: JSONContent): JSONContent[] => {
    if (node.type === 'imageGroup') {
      const images = ((node.attrs?.images as ImageItem[]) ?? []).flatMap((im) => {
        if (!im.url.startsWith('rc-pending:')) return [im]
        const real = urlByToken[im.url]
        if (!real) {
          dropped++
          return []
        }
        return [{ ...im, url: real }]
      })
      return images.length > 0 ? [{ ...node, attrs: { ...node.attrs, images } }] : []
    }
    if (!node.content) return [node]
    let next = node.content.flatMap(walk)
    if ((node.type === 'tableCell' || node.type === 'tableHeader' || node.type === 'listItem' || node.type === 'blockquote') && next.length === 0) next = [{ type: 'paragraph' }]
    if (node.type === 'listItem' && next[0]?.type !== 'paragraph') next = [{ type: 'paragraph' }, ...next]
    return [{ ...node, content: next }]
  }
  return { content: content.flatMap(walk), dropped }
}

/**
 * 붙여넣은 블록들을 일반 사용자 편집기에 넣을 본문(JSON)으로 만든다 — 순서 유지.
 * 원본 HTML 블록은 위 변환으로 글자·서식·사진을 옮기고(htmlConverted 로 개수를 알림), 나머지는 filterPastedBlocksForUser 와 같은 규칙.
 */
export function convertPastedBlocksForUser(blocks: ContentBlock[]): { content: JSONContent[]; dataImages: PastedDataImage[]; skipped: number; htmlConverted: number } {
  const content: JSONContent[] = []
  const dataImages: PastedDataImage[] = []
  let skipped = 0
  let htmlConverted = 0
  for (const b of blocks) {
    if (b.type === 'html') {
      if (!b.content.trim()) continue
      const c = convertHtmlBlockForUser(b.content)
      content.push(...c.content)
      dataImages.push(...c.dataImages)
      skipped += c.skipped
      htmlConverted++
      continue
    }
    const f = filterPastedBlocksForUser([b])
    skipped += f.skipped
    if (f.blocks.length > 0) content.push(...(blocksToDoc(f.blocks).content ?? []))
  }
  return { content, dataImages, skipped, htmlConverted }
}


// ── 관리자 작성 글: 원본 HTML 을 그대로(이미지·배치·글자 스타일) 싣는 경로 ─────────────────────────────
// 크레이지로그 편집기에서 CMS 관리자(manager 이상)가 코드를 붙이면, 원본 HTML 블록과 편집기로 옮길 수 없는 글자 블록을 "원본 보존 블록"(legacyHtml, 저장은 text 블록)으로 그대로 넣는다.
// 보여줄 때는 서버가 작성자의 현재 역할로 확장 정화를 적용한다(sanitizeCrazylogHtml rich) — 여기서는 스크립트류만 미리 걷어내고, 코드에 직접 들어 있는 data: 사진은 저장소로 올려 주소를 바꾼다.

export interface PreparedRawHtml {
  html: string
  dataImages: PastedDataImage[]
  skipped: number
}

/** 원본 HTML 에서 스크립트·스타일·링크·iframe 등을 걷어내고, data: 사진(png·jpeg·webp)은 임시 주소(rc-pending:N)로 바꾼다. 상한을 넘는 사진·허용 밖 주소 사진은 뺀다. */
export function prepareRawHtmlForAdmin(html: string, startIndex = 0, maxData = PASTE_DATA_IMAGE_MAX): PreparedRawHtml {
  const dom = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html')
  const root = dom.body
  let skipped = 0
  root.querySelectorAll('script, style, link, meta, title, noscript, template, base').forEach((el) => el.remove())
  root.querySelectorAll('iframe, video, audio, canvas, object, embed, svg, form, input, button').forEach((el) => {
    skipped++
    el.remove()
  })
  const dataImages: PastedDataImage[] = []
  Array.from(root.querySelectorAll('img')).forEach((img) => {
    const src = (img.getAttribute('src') ?? '').trim()
    const alt = img.getAttribute('alt') ?? ''
    if (/^https:\/\//i.test(src)) return
    const m = PASTE_DATA_IMG.exec(src)
    if (m && dataImages.length < maxData) {
      const token = `rc-pending:${startIndex + dataImages.length}`
      dataImages.push({ token, mime: m[1].toLowerCase() as PastedDataImage['mime'], base64: m[2].replace(/\s+/g, ''), alt })
      img.setAttribute('src', token)
      img.removeAttribute('srcset')
      return
    }
    skipped++
    img.remove()
  })
  return { html: root.innerHTML, dataImages, skipped }
}

/** 원본 HTML 안의 임시 사진 주소를 업로드된 주소로 바꾼다. 올리지 못한 사진은 지우고 개수를 돌려준다. */
export function replaceRawHtmlImageTokens(html: string, urlByToken: Record<string, string | null>): { html: string; dropped: number } {
  if (!html.includes('rc-pending:')) return { html, dropped: 0 }
  const dom = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html')
  let dropped = 0
  dom.body.querySelectorAll('img').forEach((img) => {
    const src = img.getAttribute('src') ?? ''
    if (!src.startsWith('rc-pending:')) return
    const real = urlByToken[src]
    if (real) img.setAttribute('src', real)
    else {
      dropped++
      img.remove()
    }
  })
  return { html: dom.body.innerHTML, dropped }
}

/**
 * 원본 HTML 안의 유튜브 iframe 을 동영상 블록으로 살리기 위해 원본을 "원본 조각 / 동영상" 순서열로 나눈다.
 * 유튜브 iframe 이 들어 있는 요소는 안쪽으로 내려가며 나누고, 나뉜 각 조각은 바깥 래퍼(여백·최대폭 등 스타일 포함)로 다시 감싸 모양을 유지한다.
 * 유튜브가 아닌 iframe 은 그대로 두어 뒤 단계에서 제외·집계한다.
 */
function splitYoutubeFromRaw(html: string): ({ html: string } | { videoId: string })[] {
  if (!/<iframe/i.test(html)) return [{ html }]
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html')
  const pieces: ({ html: string } | { videoId: string })[] = []
  let buf = ''
  const ytId = (el: Element): string | null => youtubeIdFromIframeSrc(el.getAttribute('src') ?? '')
  const hasYoutube = (el: Element): boolean => Array.from(el.querySelectorAll('iframe')).some((f) => ytId(f) !== null)
  const serialize = (node: Node): string => {
    const d = doc.createElement('div')
    d.appendChild(node.cloneNode(true))
    return d.innerHTML
  }
  const wrap = (inner: string, shells: Element[]): string => {
    let out = inner
    for (let i = shells.length - 1; i >= 0; i--) {
      const open = (shells[i].cloneNode(false) as Element).outerHTML
      const close = `</${shells[i].tagName.toLowerCase()}>`
      out = open.slice(0, open.length - close.length) + out + close
    }
    return out
  }
  const flushBuf = (shells: Element[]) => {
    if (buf.trim()) pieces.push({ html: wrap(buf, shells) })
    buf = ''
  }
  const walk = (parent: Node, shells: Element[]) => {
    for (const child of Array.from(parent.childNodes)) {
      if (child.nodeType !== 1) {
        buf += serialize(child)
        continue
      }
      const el = child as Element
      if (el.tagName === 'IFRAME') {
        const id = ytId(el)
        if (id) {
          flushBuf(shells)
          pieces.push({ videoId: id })
        } else buf += serialize(el)
        continue
      }
      if (hasYoutube(el)) {
        flushBuf(shells)
        walk(el, [...shells, el])
        continue
      }
      buf += serialize(el)
    }
    flushBuf(shells)
  }
  walk(doc.body, [])
  return pieces
}

/** 관리자용: 붙여넣은 블록을 편집기에 넣을 본문(JSON)으로 만든다. 원본 HTML·표현 불가 글자 블록은 원본 보존 노드로, 나머지는 convertPastedBlocksForUser 와 같은 규칙. */
export function convertPastedBlocksForAdmin(blocks: ContentBlock[]): { content: JSONContent[]; dataImages: PastedDataImage[]; skipped: number; rawKept: number } {
  const content: JSONContent[] = []
  const dataImages: PastedDataImage[] = []
  let skipped = 0
  let rawKept = 0
  const keepRaw = (html: string) => {
    if (!html.trim()) return
    // 유튜브 iframe 은 동영상 블록으로 살리고(원본 조각 사이에 순서대로), 나머지만 원본 보존 블록으로 넣는다
    for (const piece of splitYoutubeFromRaw(html)) {
      if ('videoId' in piece) {
        content.push({ type: 'youtubeEmbed', attrs: { videoId: piece.videoId, url: `https://www.youtube.com/watch?v=${piece.videoId}` } })
        continue
      }
      const p = prepareRawHtmlForAdmin(piece.html, dataImages.length, PASTE_DATA_IMAGE_MAX - dataImages.length)
      dataImages.push(...p.dataImages)
      skipped += p.skipped
      rawKept++
      content.push({ type: 'legacyHtml', attrs: { html: p.html, kind: 'text', id: `lg-paste-${rawKept}-${Date.now().toString(36)}` } })
    }
  }
  for (const b of blocks) {
    if (b.type === 'html') {
      keepRaw(b.content)
    } else if (b.type === 'text' && b.html.trim() && !isPastedTextConvertible(b.html)) {
      keepRaw(b.html)
    } else {
      const part = convertPastedBlocksForUser([b])
      content.push(...part.content)
      dataImages.push(...part.dataImages)
      skipped += part.skipped
    }
  }
  return { content, dataImages, skipped, rawKept }
}

/** 변환 결과(JSON) 안의 원본 보존 노드 HTML 에 들어 있는 임시 사진 주소를 일괄 교체한다. */
export function applyUploadedImagesToRawNodes(content: JSONContent[], urlByToken: Record<string, string | null>): { content: JSONContent[]; dropped: number } {
  let dropped = 0
  const next = content.map((node) => {
    if (node.type !== 'legacyHtml') return node
    const r = replaceRawHtmlImageTokens(String(node.attrs?.html ?? ''), urlByToken)
    dropped += r.dropped
    return { ...node, attrs: { ...node.attrs, html: r.html } }
  })
  return { content: next, dropped }
}

// ── 코드 입력창용 base64 사진 접기 ─────────────────────────────────────
// 코드 안에 통째로 들어 있는 data: 사진 주소는 수만 자라 입력창에서 편집하기 어렵다. 입력창에는 짧은 표시(rc-img:N)로 접어 보여주고, 반영할 때 원래 문자열로 되돌린다(사진 내용은 바뀌지 않는다).

const FOLD_DATA_IMG = /data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]{200,}/gi
const FOLD_TOKEN = /rc-img:(\d+)/g

export interface FoldedSource {
  text: string
  /** 표시(rc-img:N) → 원래 data: 주소 */
  map: Record<string, string>
}

/** 긴 data: 사진 주소를 rc-img:N 으로 접는다. 같은 사진은 같은 표시를 쓴다. 원본에 이미 rc-img: 글자가 있으면 되돌릴 때 뒤섞이므로 접지 않는다. */
export function foldDataImages(source: string): FoldedSource {
  if (!source || /rc-img:\d/.test(source)) return { text: source, map: {} }
  const map: Record<string, string> = {}
  const byValue = new Map<string, string>()
  const text = source.replace(FOLD_DATA_IMG, (m) => {
    const known = byValue.get(m)
    if (known) return known
    const token = `rc-img:${byValue.size + 1}`
    byValue.set(m, token)
    map[token] = m
    return token
  })
  return { text, map }
}

/** 접어 둔 표시를 원래 data: 주소로 되돌린다. 목록에 없는 표시는 그대로 둔다. */
export function expandDataImages(text: string, map: Record<string, string>): string {
  if (!text || Object.keys(map).length === 0) return text
  return text.replace(FOLD_TOKEN, (m) => map[m] ?? m)
}

/** 되돌릴 수 없는(목록에 없는) rc-img:N 표시 개수 — 사용자가 표시를 고쳐 원본과 맞지 않게 된 경우를 알리기 위해 */
export function countUnmatchedFoldTokens(text: string, map: Record<string, string>): number {
  let n = 0
  for (const m of text.matchAll(FOLD_TOKEN)) if (!(m[0] in map)) n++
  return n
}
