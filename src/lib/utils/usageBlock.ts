/**
 * 상세페이지 에디터 — 용도·추천 블록 (사용 용도 픽토그램 / 장비추천 슬라이드 A·B·C)
 * 순수 함수 모듈: 정렬 규칙(splitRows)과 HTML 문자열 생성만 담당한다(저장·DB 없음).
 */
import {
  USAGE_ICONS,
  USE_CSS,
  SLIDE_CSS_A,
  SLIDE_CSS_BC,
  SLIDE_INIT_A,
  SLIDE_INIT_BC,
} from '$lib/constants/usageBlockData'

export interface UsageIcon { label: string; svg: string }
export interface UsageItem { icon: string; label: string; desc: string }
export type UsageLayout = 'wrap-center' | 'wrap-left' | 'balanced' | 'single'
export interface UsageBlock {
  product_name: string
  title: string
  label: string
  layout: UsageLayout
  per_row: number
  min_per_row: number
  items: UsageItem[]
}
export interface SlideRow { icon: string; label: string; text: string }
export interface SlideItem {
  icon: string
  tag: string
  title: string
  sub: string
  rows: SlideRow[]
  tip: string
  cover: boolean
}
export type SlideType = 'A' | 'B' | 'C'

export const USAGE_DEFAULTS = { layout: 'wrap-center' as UsageLayout, per_row: 4, min_per_row: 2 }
export const USAGE_LAYOUT_LABELS: Record<UsageLayout, string> = {
  'wrap-center': '줄바꿈 · 가운데 정렬',
  'wrap-left': '줄바꿈 · 왼쪽 정렬',
  balanced: '균형 분할 (예: 5개 → 3+2)',
  single: '한 줄 유지 (크기 자동 축소)',
}

export function escapeHtml(v: unknown): string {
  return String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string)
}

/** 줄별 개수 계산. 마지막 줄이 minPer 미만이면 윗줄에서 내려 채운다(윗줄이 minPer 밑으로 내려가면 이동 안 함). */
export function splitRows(n: number, perRow: number, layout: UsageLayout, minPer = 2): number[] {
  if (n <= 0) return []
  const pr = Math.max(1, perRow)
  if (layout === 'single' || n <= pr) return [n]
  if (layout === 'balanced') {
    const r = Math.ceil(n / pr)
    const base = Math.floor(n / r)
    const extra = n % r
    return Array.from({ length: r }, (_, i) => base + (i < extra ? 1 : 0))
  }
  const s: number[] = Array(Math.floor(n / pr)).fill(pr)
  if (n % pr) s.push(n % pr)
  for (let i = s.length - 1; i > 0; i--) {
    if (s[i] < minPer) {
      const t = Math.min(minPer - s[i], s[i - 1] - minPer)
      if (t > 0) { s[i] += t; s[i - 1] -= t }
    }
  }
  return s
}

export function iconSvg(name: string): string {
  const icon = Object.prototype.hasOwnProperty.call(USAGE_ICONS, name) ? USAGE_ICONS[name] : undefined
  return '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (icon ? icon.svg : '') + '</svg>'
}

export function buildUseBlockHtml(b: UsageBlock): string {
  const n = b.items.length
  const sizes = splitRows(n, b.per_row, b.layout, b.min_per_row)
  const col = b.layout === 'single' ? n : b.layout === 'balanced' ? Math.max(...sizes, 1) : n <= b.per_row ? n : b.per_row
  const k = b.layout === 'single' ? Math.min(1, 4 / Math.max(n, 1)) : 1
  let i = 0
  const rows = sizes
    .map((s) => {
      const r = b.items.slice(i, i + s)
      i += s
      return '<div class="row">' + r.map((it) => '<div class="c"><div class="ic">' + iconSvg(it.icon) + '</div><div class="t">' + escapeHtml(it.label) + '</div><div class="d">' + escapeHtml(it.desc) + '</div></div>').join('') + '</div>'
    })
    .join('')
  return '<div class="usew"><div class="use lay-' + b.layout + '" style="--pr:' + col + ';--k:' + k.toFixed(3) + '"><div class="lb">' + escapeHtml(b.label) + '</div><h2>' + escapeHtml(b.title) + '</h2><div class="nm">' + escapeHtml(b.product_name) + '</div><div class="rows">' + rows + '</div><div class="bar"></div></div></div>'
}

export function exportUseBlockHtml(b: UsageBlock): string {
  return '<style>' + USE_CSS + '</style>\n' + buildUseBlockHtml(b)
}

const AR_L = '<svg viewBox="0 0 48 40"><path d="M4 20 20 4v10h24v12H20v10z"/></svg>'
const AR_R = '<svg viewBox="0 0 48 40"><path d="M44 20 28 4v10H4v12h24v10z"/></svg>'

function slideInner(s: SlideItem, i: number, n: number): string {
  const title = escapeHtml(s.title).replace(/\n/g, '<br>')
  const rows = s.rows.length
    ? '<ul>' + s.rows.map((r) => '<li><span class="cs-ri">' + iconSvg(r.icon) + '</span><span class="cs-rl">' + escapeHtml(r.label) + '</span><span class="cs-rt">' + escapeHtml(r.text) + '</span></li>').join('') + '</ul>'
    : ''
  return '<div class="cs-pg">' + (i + 1) + ' / ' + n + '</div><div class="cs-hero">' + iconSvg(s.icon) + '</div><div class="cs-tag">' + escapeHtml(s.tag) + '</div><h2>' + title + '</h2><p class="cs-sub">' + escapeHtml(s.sub) + '</p>' + rows + '<div class="cs-tip">' + escapeHtml(s.tip) + '</div>'
}

export function buildSlidesHtml(type: SlideType, slides: SlideItem[], cur = 0): string {
  const n = slides.length
  if (type === 'A') {
    return '<div class="cs-rec"><div class="cs-track">' + slides.map((s, i) => '<section id="cs-s' + (i + 1) + '" class="cs-slide' + (s.cover ? ' cs-cover' : '') + '">' + slideInner(s, i, n) + '</section>').join('') + '</div><div class="cs-nav"><a href="#" class="cs-prev cs-btn">‹ 이전</a><span class="cs-dots">' + slides.map((_, i) => '<a href="#cs-s' + (i + 1) + '" class="cs-dot" aria-label="' + (i + 1) + '번 슬라이드"></a>').join('') + '</span><a href="#" class="cs-next cs-btn">다음 ›</a></div></div>'
  }
  return '<div class="cs-rec2 ' + (type === 'B' ? 'cs-b' : 'cs-c') + '"><div class="cs-stage">' + slides.map((s, i) => { const d = i - cur; return '<section class="cs-sl' + (s.cover ? ' cs-cover' : '') + '" data-p="' + (Math.abs(d) <= 2 ? d : 'h') + '"><div class="cs-in">' + slideInner(s, i, n) + '</div></section>' }).join('') + '<button class="cs-ar l" aria-label="이전">' + AR_L + '</button><button class="cs-ar r" aria-label="다음">' + AR_R + '</button></div><div class="cs-dots">' + slides.map((_, i) => '<button class="cs-dot" aria-label="' + (i + 1) + '번"></button>').join('') + '</div></div>'
}

/** 게시물에 붙여넣는 단독 HTML(스타일+마크업+동작 스크립트). 미리보기 iframe에도 동일하게 쓴다. */
export function exportSlidesHtml(type: SlideType, slides: SlideItem[], start = 0): string {
  const css = type === 'A' ? SLIDE_CSS_A : SLIDE_CSS_BC
  const init = type === 'A' ? SLIDE_INIT_A : SLIDE_INIT_BC
  return '<!-- 크레이지샷 장비추천 슬라이드 (' + type + ') -->\n<style>' + css + '</style>\n' + buildSlidesHtml(type, slides, start) + '\n<script>(function(){var r=document.currentScript.parentNode;(' + init + ')(r,' + start + ')})();<\u002fscript>'
}

/** 줄에 텍스트가 넘칠 수 있는 입력인지 간단 점검(글자 수 기준, 화면 실측은 미리보기에서 확인). */
export function usageTextWarnings(b: UsageBlock): string[] {
  const out: string[] = []
  b.items.forEach((it, i) => {
    if (it.label.length > 10) out.push(`${i + 1}번 용도명이 길어요(10자 이내 권장)`)
    if (it.desc.length > 16) out.push(`${i + 1}번 설명이 길어요(16자 이내 권장)`)
  })
  return out
}
