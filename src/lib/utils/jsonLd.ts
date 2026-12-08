/**
 * jsonLd.ts — 검색·AI 검색용 구조화 데이터(JSON-LD, schema.org) 만들기 (2026-12-01)
 *
 * 순수 함수만 담는다. 화면은 JsonLd.svelte가 serializeJsonLd 결과를 <script type="application/ld+json">로 그린다.
 * 원칙: 화면에 실제로 보이는 정보만 넣는다(없는 값은 키째 생략). 평점·후기 수·재고 같은 확인 불가 값은 만들지 않는다.
 */

import { SITE_NAME } from './pageMeta'
import { SITE_ORIGIN, DEFAULT_OG_IMAGE, buildCanonicalUrl, toAbsoluteUrl } from './seoMeta'

export type JsonLdNode = Record<string, unknown>

/** 한글 브랜드명 — 영문 SITE_NAME(CRAZYSHOT)과 함께 alternateName으로 넣어 두 표기를 같은 브랜드로 묶는다 */
export const SITE_NAME_KO = '크레이지샷'

/**
 * <script> 안에 넣을 JSON 문자열. 값에 `</script>`나 `<!--`가 섞여도 태그가 닫히지 않도록
 * <, >, &, 줄 구분 문자(U+2028·U+2029)를 유니코드 이스케이프로 바꾼다(저장형 XSS 방지).
 */
export function serializeJsonLd(data: JsonLdNode | JsonLdNode[]): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

function clean(text: string | null | undefined, max = 5000): string {
  const t = (text ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
  const chars = Array.from(t)
  return chars.length <= max ? t : `${chars.slice(0, max - 1).join('').trimEnd()}…`
}

function positive(n: number | null | undefined): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0
}

const ORG_ID = `${SITE_ORIGIN}/#organization`
const WEBSITE_ID = `${SITE_ORIGIN}/#website`

/** 홈에 넣는 회사 정보 — 하단 표기와 같은 '서비스 기본 정보' 값 중 공개해도 되는 것만(대표자·이메일 등은 받지 않는다) */
export interface CompanyJsonLdInput {
  company_name?: string | null
  biz_address?: string | null
  cs_phone?: string | null
  business_hours?: string | null
}

/** 홈 — 브랜드(Organization)와 사이트(WebSite). sameAs에는 확인된 공식 채널 주소만 넘긴다 */
export function buildHomeJsonLd(opts: {
  description: string
  sameAs?: readonly string[]
  company?: CompanyJsonLdInput | null
}): JsonLdNode {
  const sameAs = (opts.sameAs ?? []).map((u) => toAbsoluteUrl(u)).filter((u): u is string => !!u && u.startsWith('https://'))
  const organization: JsonLdNode = {
    '@type': 'Organization',
    '@id': ORG_ID,
    name: SITE_NAME,
    alternateName: SITE_NAME_KO,
    url: `${SITE_ORIGIN}/`,
    logo: { '@type': 'ImageObject', url: DEFAULT_OG_IMAGE },
    description: clean(opts.description, 300),
  }
  if (sameAs.length > 0) organization.sameAs = sameAs

  const legalName = clean(opts.company?.company_name, 100)
  if (legalName) organization.legalName = legalName
  const address = clean(opts.company?.biz_address, 200)
  if (address) organization.address = { '@type': 'PostalAddress', streetAddress: address, addressCountry: 'KR' }
  const phone = clean(opts.company?.cs_phone, 40)
  if (phone) {
    organization.telephone = phone
    const contact: JsonLdNode = { '@type': 'ContactPoint', contactType: 'customer service', telephone: phone }
    const hours = clean(opts.company?.business_hours, 200)
    if (hours) contact.description = hours
    organization.contactPoint = contact
  }
  return {
    '@context': 'https://schema.org',
    '@graph': [
      organization,
      {
        '@type': 'WebSite',
        '@id': WEBSITE_ID,
        url: `${SITE_ORIGIN}/`,
        name: SITE_NAME,
        alternateName: SITE_NAME_KO,
        inLanguage: 'ko-KR',
        publisher: { '@id': ORG_ID },
      },
    ],
  }
}

export interface BreadcrumbItem {
  name: string
  path: string
}

/** 빵부스러기 — 이름이 비었거나 항목이 없으면 null */
export function buildBreadcrumbJsonLd(items: readonly BreadcrumbItem[]): JsonLdNode | null {
  const list = items
    .map((i) => ({ name: clean(i.name, 200), path: i.path }))
    .filter((i) => i.name && i.path)
  if (list.length === 0) return null
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: list.map((i, idx) => ({
      '@type': 'ListItem',
      position: idx + 1,
      name: i.name,
      item: buildCanonicalUrl(i.path),
    })),
  }
}

export interface ProductJsonLdInput {
  name?: string | null
  /** 정식 경로 — 예: /products/sony-np-f770-2609 */
  path: string
  brand?: string | null
  description?: string | null
  images?: readonly (string | null | undefined)[] | null
  /** 1일 대여 요금(원) */
  priceDay?: number | null
  saleOnly?: boolean | null
  salePrice?: number | null
  categoryLabel?: string | null
}

/** 상품 상세 — Product + Offer(대여는 1일 단가, 판매 전용은 판매가). 이름이 없으면 null */
export function buildProductJsonLd(p: ProductJsonLdInput): JsonLdNode | null {
  const name = clean(p.name, 200)
  if (!name) return null
  const url = buildCanonicalUrl(p.path)
  const images = (p.images ?? [])
    .map((i) => toAbsoluteUrl(i))
    .filter((i): i is string => !!i)
    .slice(0, 6)

  const node: JsonLdNode = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    '@id': `${url}#product`,
    name,
    url,
  }
  const description = clean(p.description, 500)
  if (description) node.description = description
  if (images.length > 0) node.image = images
  const brand = clean(p.brand, 100)
  if (brand) node.brand = { '@type': 'Brand', name: brand }
  const category = clean(p.categoryLabel, 100)
  if (category) node.category = category

  const sale = p.saleOnly === true
  const price = sale ? p.salePrice : p.priceDay
  if (positive(price)) {
    const rounded = Math.round(price)
    const offer: JsonLdNode = {
      '@type': 'Offer',
      url,
      priceCurrency: 'KRW',
      price: rounded,
      seller: { '@id': ORG_ID },
    }
    if (sale) {
      offer.businessFunction = 'http://purl.org/goodrelations/v1#Sell'
    } else {
      offer.businessFunction = 'http://purl.org/goodrelations/v1#LeaseOut'
      offer.priceSpecification = {
        '@type': 'UnitPriceSpecification',
        price: rounded,
        priceCurrency: 'KRW',
        unitCode: 'DAY',
        unitText: '1일',
      }
    }
    node.offers = offer
  }
  return node
}

export interface FaqInput {
  question: string
  answer: string
}

/** FAQ 한 건 답변 최대 글자(구글은 길이 제한이 없지만 과도하게 긴 서식 본문은 잘라 요약) */
const FAQ_ANSWER_MAX = 1500
const FAQ_MAX_ITEMS = 100

/** 도움말 FAQ — 질문·답변이 모두 있는 항목만. 없으면 null */
export function buildFaqJsonLd(items: readonly FaqInput[]): JsonLdNode | null {
  const list = items
    .map((i) => ({ q: clean(i.question, 300), a: clean(i.answer, FAQ_ANSWER_MAX) }))
    .filter((i) => i.q && i.a)
    .slice(0, FAQ_MAX_ITEMS)
  if (list.length === 0) return null
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: list.map((i) => ({
      '@type': 'Question',
      name: i.q,
      acceptedAnswer: { '@type': 'Answer', text: i.a },
    })),
  }
}

export interface ArticleJsonLdInput {
  title?: string | null
  path: string
  image?: string | null
  datePublished?: string | null
  keywords?: readonly string[] | null
}

function toIso(value: string | null | undefined): string | null {
  if (!value) return null
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/** 크레이지로그 글 — 작성자 개인 이름은 넣지 않고 발행처만 브랜드로 표기(개인정보 보호). 제목이 없으면 null */
export function buildArticleJsonLd(a: ArticleJsonLdInput): JsonLdNode | null {
  const headline = clean(a.title, 110)
  if (!headline) return null
  const url = buildCanonicalUrl(a.path)
  const node: JsonLdNode = {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline,
    mainEntityOfPage: { '@type': 'WebPage', '@id': url },
    url,
    inLanguage: 'ko-KR',
    publisher: { '@id': ORG_ID },
  }
  const image = toAbsoluteUrl(a.image)
  if (image) node.image = [image]
  const published = toIso(a.datePublished)
  if (published) node.datePublished = published
  const keywords = (a.keywords ?? []).map((k) => clean(k, 50)).filter(Boolean).slice(0, 20)
  if (keywords.length > 0) node.keywords = keywords.join(', ')
  return node
}
