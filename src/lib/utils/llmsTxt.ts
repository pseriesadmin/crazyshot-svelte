/**
 * llmsTxt.ts — AI 검색·답변 엔진용 사이트 안내 문서(/llms.txt) 만들기 (2026-12-01)
 *
 * 순수 함수만 담는다. /llms.txt 라우트가 DB에서 읽은 값을 넘기면 마크다운 본문을 돌려준다.
 * 원칙: 화면·DB로 확인되는 사실만 쓴다(요금·정책 수치를 문장으로 지어내지 않고, 자세한 내용은 해당 페이지 링크로 보낸다).
 */

import { HOME_META_DESCRIPTION, SITE_NAME } from './pageMeta'
import { SITE_NAME_KO } from './jsonLd'
import { SITE_ORIGIN, buildCanonicalUrl } from './seoMeta'
import { HELP_CATEGORIES, getHelpCategoryLabel } from '$lib/constants/helpCategories'

export interface LlmsProduct {
  name: string
  /** slug 가 없으면 id */
  slug: string
}

export interface LlmsServiceInfo {
  company_name?: string | null
  cs_phone?: string | null
  business_hours?: string | null
}

/** 목록에 싣는 상품 상한 — 전체 목록은 sitemap.xml 이 맡는다 */
export const LLMS_PRODUCT_LIMIT = 100

/** 마크다운 링크 텍스트·한 줄 값에서 줄바꿈·대괄호·꺾쇠를 정리한다 */
function line(text: string | null | undefined, max = 120): string {
  const t = (text ?? '').replace(/[\[\]<>]/g, ' ').replace(/\s+/g, ' ').trim()
  const chars = Array.from(t)
  return chars.length <= max ? t : `${chars.slice(0, max - 1).join('').trimEnd()}…`
}

function link(label: string, path: string, note?: string): string {
  return `- [${label}](${buildCanonicalUrl(path)})${note ? `: ${note}` : ''}`
}

export function buildLlmsTxt(input: { products: readonly LlmsProduct[]; serviceInfo?: LlmsServiceInfo | null }): string {
  const out: string[] = []
  out.push(`# ${SITE_NAME} (${SITE_NAME_KO})`)
  out.push('')
  out.push(`> ${HOME_META_DESCRIPTION}`)
  out.push('')
  out.push(`공식 사이트: ${SITE_ORIGIN}/ · 언어: 한국어`)
  out.push('')
  out.push('## 주요 페이지')
  out.push('')
  out.push(link('홈', '/', '서비스 소개'))
  out.push(link('상품 전체보기', '/products', '대여·구매할 수 있는 촬영장비 전체 목록'))
  out.push(link('하입팩', '/hype-pack'))
  out.push(link('크레이지로그', '/crazylog', '이용자와 운영진이 올리는 글'))
  out.push(link('멤버십', '/members', '구독 플랜 안내'))
  out.push(link('도움말', '/help', '예약, 배송, 장비 관리, 멤버십 자주 묻는 질문. 이용 방법과 정책은 이 페이지가 가장 정확합니다'))
  out.push(`- 도움말 질문·답변 전문: ${SITE_ORIGIN}/llms-full.txt`)
  out.push('')
  out.push('## 이용 안내')
  out.push('')
  out.push('- 요금, 대여 기간, 수령·반납 방식, 취소·환불 같은 조건은 상품과 시점에 따라 달라질 수 있으니 각 상품 페이지와 도움말의 현재 내용을 기준으로 안내해 주세요.')
  out.push('- 로그인, 장바구니, 결제, 마이페이지 등 거래·개인 영역은 안내 대상이 아닙니다.')

  const info = input.serviceInfo
  const company = line(info?.company_name, 60)
  const phone = line(info?.cs_phone, 30)
  const hours = line(info?.business_hours, 60)
  if (company || phone || hours) {
    out.push('')
    out.push('## 문의')
    out.push('')
    if (company) out.push(`- 운영: ${company}`)
    if (phone) out.push(`- 고객센터: ${phone}`)
    if (hours) out.push(`- 운영 시간: ${hours}`)
  }

  const products = input.products
    .map((p) => ({ name: line(p.name, 100), slug: (p.slug ?? '').trim() }))
    .filter((p) => p.name && p.slug)
    .slice(0, LLMS_PRODUCT_LIMIT)
  if (products.length > 0) {
    out.push('')
    out.push('## 상품')
    out.push('')
    for (const p of products) out.push(link(p.name, `/products/${p.slug}`))
    out.push('')
    out.push(`전체 상품 주소는 ${SITE_ORIGIN}/sitemap.xml 에서 확인할 수 있습니다.`)
  }

  return `${out.join('\n')}\n`
}

export interface LlmsFaq {
  title: string
  content: string
  help_category?: string | null
}

/** FAQ 한 건 답변 최대 글자 */
const FAQ_ANSWER_MAX = 3000
/** 전문에 싣는 FAQ 상한 */
export const LLMS_FAQ_LIMIT = 200

const ENTITIES: Record<string, string> = { '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" }

/** 여러 줄 본문 정리 — 태그 제거(블록 끝은 줄바꿈), 기본 엔티티 해석, 빈 줄 압축. 마크다운 제목처럼 보이는 줄머리 #은 풀어 준다 */
function body(text: string | null | undefined, max: number): string {
  const t = (text ?? '')
    .replace(/<\s*(br|\/p|\/div|\/li|\/h[1-6])\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(nbsp|amp|lt|gt|quot|#39);/g, (m) => ENTITIES[m] ?? m)
    .replace(/\r/g, '')
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim().replace(/^#+\s*/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  const chars = Array.from(t)
  return chars.length <= max ? t : `${chars.slice(0, max - 1).join('').trimEnd()}…`
}

/** 도움말 질문·답변 전문(/llms-full.txt) — buildLlmsTxt 본문 뒤에 분류별 FAQ를 붙인다. FAQ가 없으면 기본 안내문과 같다 */
export function buildLlmsFullTxt(input: {
  products: readonly LlmsProduct[]
  serviceInfo?: LlmsServiceInfo | null
  faqs: readonly LlmsFaq[]
}): string {
  const base = buildLlmsTxt({ products: input.products, serviceInfo: input.serviceInfo })
  const items = input.faqs
    .map((f) => ({ q: line(f.title, 300), a: body(f.content, FAQ_ANSWER_MAX), cat: f.help_category ?? '' }))
    .filter((f) => f.q && f.a)
    .slice(0, LLMS_FAQ_LIMIT)
  if (items.length === 0) return base

  const known = HELP_CATEGORIES.map((c) => c.value as string)
  const groups = [...known, '__other__']
  const out: string[] = ['', `## 자주 묻는 질문 (원문: ${SITE_ORIGIN}/help)`]
  for (const g of groups) {
    const list = items.filter((f) => (g === '__other__' ? !known.includes(f.cat) : f.cat === g))
    if (list.length === 0) continue
    out.push('', `### ${g === '__other__' ? getHelpCategoryLabel(null) : getHelpCategoryLabel(g)}`)
    for (const f of list) out.push('', `#### ${f.q}`, '', f.a)
  }
  return `${base}${out.join('\n')}\n`
}
