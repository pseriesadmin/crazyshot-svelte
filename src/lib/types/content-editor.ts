// content-editor.ts — CmsContentEditor 블록 타입 정의
// CMS 상품 설명 + crazylog 재활용 공통

export type ImageLayout = 'individual' | 'collage' | 'slide'

export interface TextBlock {
  type: 'text'
  html: string
}

export interface ImageItem {
  url: string
  alt: string
  isHead?: boolean
  /** 사진을 눌렀을 때 새 탭으로 여는 주소 — http(s)·mailto·tel 만(safeLinkUrl) */
  href?: string
}

/** 링크로 써도 되는 주소(http(s)·mailto·tel)만 돌려주고, 그 밖(javascript:·상대경로 등)은 빈 문자열 */
export function safeLinkUrl(v: unknown): string {
  const s = typeof v === 'string' ? v.trim() : ''
  return /^(?:https?:\/\/|mailto:|tel:)/i.test(s) ? s : ''
}

export type ImageAlign = 'left' | 'center' | 'right'

export interface ImageBlock {
  type: 'image'
  layout: ImageLayout
  images: ImageItem[]
  /** 묶음 폭(%, 20~100). 생략=100(전체 폭). 새 에디터(RichContentEditor)가 기록 */
  width?: number
  /** 묶음 정렬. 생략=center. 폭이 100% 미만일 때만 눈에 띈다 */
  align?: ImageAlign
}

export const IMAGE_WIDTH_MIN = 20
export const IMAGE_WIDTH_MAX = 100

/** 화면 스타일(width:%)로 쓰이므로 DB 값이 무엇이든 20~100 정수로 한정한다(비정상 값은 100). */
export function normalizeImageWidth(v: unknown): number {
  // 빈 문자열은 Number('')=0 이라 20%로 올라가므로 값 없음으로 취급한다
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  if (!Number.isFinite(n)) return IMAGE_WIDTH_MAX
  return Math.min(IMAGE_WIDTH_MAX, Math.max(IMAGE_WIDTH_MIN, Math.round(n)))
}

export function normalizeImageAlign(v: unknown): ImageAlign {
  return v === 'left' || v === 'right' ? v : 'center'
}

/** 일반 블록 흐름(비-flex 부모)에서 쓰는 폭·정렬 스타일 — 상품설명·구독 상세용. 기본값(100%·가운데)이면 빈 문자열 */
export function imageBlockBoxStyle(width: unknown, align: unknown): string {
  const w = normalizeImageWidth(width)
  const a = normalizeImageAlign(align)
  if (w >= IMAGE_WIDTH_MAX && a === 'center') return ''
  const margin = a === 'left' ? '0 auto 0 0' : a === 'right' ? '0 0 0 auto' : '0 auto'
  return `width: ${w}%; margin: ${margin}`
}

/** 폭·정렬이 기본값(100%·가운데)이면 빈 문자열, 아니면 flex 컬럼 안에서 쓰는 인라인 스타일 */
export function imageBlockStyle(width: unknown, align: unknown): string {
  const w = normalizeImageWidth(width)
  const a = normalizeImageAlign(align)
  if (w >= IMAGE_WIDTH_MAX && a === 'center') return ''
  const self = a === 'left' ? 'flex-start' : a === 'right' ? 'flex-end' : 'center'
  return `width: ${w}%; align-self: ${self}`
}

export interface YoutubeBlock {
  type: 'youtube'
  videoId: string
  url: string
  /** 동영상 폭(%, 20~100). 생략=100(전체 폭). 사진 묶음과 같은 규칙 */
  width?: number
  /** 동영상 정렬. 생략=center */
  align?: ImageAlign
}

export interface HtmlBlock {
  type: 'html'
  content: string
}

export interface DividerBlock {
  type: 'divider'
}

export interface LinkEntryBlock {
  type: 'link-entry'
  url: string
  text: string
}

export type ContentBlock = TextBlock | ImageBlock | YoutubeBlock | HtmlBlock | DividerBlock | LinkEntryBlock

export function extractYoutubeId(url: string): string | null {
  const patterns = [
    /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([^&?#\s]{11})/,
    /youtube\.com\/shorts\/([^&?#\s]{11})/,
    /youtube-nocookie\.com\/embed\/([^&?#\s"']{11})/, // 개인정보 보호 모드 퍼가기 코드
  ]
  for (const re of patterns) {
    const m = url.match(re)
    if (m) return m[1]
  }
  return null
}

export function makeEmptyTextBlock(): TextBlock {
  return { type: 'text', html: '' }
}

export function makeEmptyImageBlock(): ImageBlock {
  return { type: 'image', layout: 'individual', images: [] }
}

export function makeEmptyYoutubeBlock(): YoutubeBlock {
  return { type: 'youtube', videoId: '', url: '' }
}

export function makeEmptyHtmlBlock(): HtmlBlock {
  return { type: 'html', content: '' }
}

export function makeEmptyDividerBlock(): DividerBlock {
  return { type: 'divider' }
}

export function makeEmptyLinkEntryBlock(): LinkEntryBlock {
  return { type: 'link-entry', url: '', text: '' }
}

/** 표 높이(px) — 없으면 0(내용에 맞춤). 최소 높이로 동작하므로 내용이 더 크면 늘어난다 */
export const TABLE_HEIGHT_MIN = 40
export const TABLE_HEIGHT_MAX = 2000
export function normalizeTableHeight(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.min(TABLE_HEIGHT_MAX, Math.max(TABLE_HEIGHT_MIN, Math.round(n)))
}
