import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  buildArticleJsonLd,
  buildBreadcrumbJsonLd,
  buildFaqJsonLd,
  buildHomeJsonLd,
  buildProductJsonLd,
  serializeJsonLd,
} from '$lib/utils/jsonLd'
import { SITE_ORIGIN } from '$lib/utils/seoMeta'

// 검색·AI 검색용 구조화 데이터(JSON-LD) (2026-12-01)

const read = (p: string): string => readFileSync(p, 'utf-8')

describe('serializeJsonLd', () => {
  it('</script>·<!--·& 가 섞여도 태그가 닫히지 않도록 이스케이프한다', () => {
    const out = serializeJsonLd({ name: '</script><script>alert(1)</script><!-- a & b' })
    expect(out).not.toContain('<')
    expect(out).not.toContain('>')
    expect(out).not.toContain('&')
    expect(JSON.parse(out).name).toBe('</script><script>alert(1)</script><!-- a & b')
  })
  it('줄 구분 문자(U+2028·2029)도 이스케이프한다', () => {
    const out = serializeJsonLd({ t: 'a\u2028b\u2029c' })
    expect(out).not.toMatch(/[\u2028\u2029]/)
    expect(JSON.parse(out).t).toBe('a\u2028b\u2029c')
  })
})

describe('buildHomeJsonLd', () => {
  it('Organization + WebSite 를 한 그래프로, 영문·한글 브랜드명 모두 담는다', () => {
    const j = buildHomeJsonLd({ description: '촬영장비 렌탈' }) as { '@graph': Record<string, unknown>[] }
    const [org, site] = j['@graph']
    expect(org['@type']).toBe('Organization')
    expect(org.name).toBe('CRAZYSHOT')
    expect(org.alternateName).toBe('크레이지샷')
    expect(org.url).toBe(`${SITE_ORIGIN}/`)
    expect(site['@type']).toBe('WebSite')
    expect(site.publisher).toEqual({ '@id': org['@id'] })
  })
  it('확인되지 않은 연락처·SNS는 만들지 않고, sameAs는 https 주소만 통과', () => {
    const none = buildHomeJsonLd({ description: 'x' }) as { '@graph': Record<string, unknown>[] }
    expect(none['@graph'][0].sameAs).toBeUndefined()
    expect(none['@graph'][0].telephone).toBeUndefined()
    const some = buildHomeJsonLd({ description: 'x', sameAs: ['https://instagram.com/a', 'http://x.com', 'javascript:1'] }) as {
      '@graph': Record<string, unknown>[]
    }
    expect(some['@graph'][0].sameAs).toEqual(['https://instagram.com/a'])
  })
})

describe('buildProductJsonLd', () => {
  const base = { name: '소니 NP-F770', path: '/products/sony-np-f770', brand: 'Sony', images: ['/a.png', 'javascript:1', null], priceDay: 5000 }
  it('대여 상품은 1일 단가 Offer(LeaseOut)로, 이미지는 안전한 주소만', () => {
    const j = buildProductJsonLd(base) as Record<string, any>
    expect(j['@type']).toBe('Product')
    expect(j.brand).toEqual({ '@type': 'Brand', name: 'Sony' })
    expect(j.image).toEqual([`${SITE_ORIGIN}/a.png`])
    expect(j.offers.price).toBe(5000)
    expect(j.offers.priceCurrency).toBe('KRW')
    expect(j.offers.businessFunction).toContain('LeaseOut')
    expect(j.offers.priceSpecification.unitCode).toBe('DAY')
    expect(j.url).toBe(`${SITE_ORIGIN}/products/sony-np-f770`)
  })
  it('판매 전용은 판매가 Offer(Sell)', () => {
    const j = buildProductJsonLd({ ...base, saleOnly: true, salePrice: 12000 }) as Record<string, any>
    expect(j.offers.price).toBe(12000)
    expect(j.offers.businessFunction).toContain('Sell')
    expect(j.offers.priceSpecification).toBeUndefined()
  })
  it('가격이 없거나 0이면 offers 를 만들지 않고, 평점·재고는 절대 만들지 않는다', () => {
    const j = buildProductJsonLd({ ...base, priceDay: 0 }) as Record<string, any>
    expect(j.offers).toBeUndefined()
    expect(j.aggregateRating).toBeUndefined()
    expect(j.availability).toBeUndefined()
  })
  it('이름이 없으면 null', () => {
    expect(buildProductJsonLd({ ...base, name: '  ' })).toBeNull()
  })
})

describe('buildBreadcrumbJsonLd', () => {
  it('순번과 정식 주소를 붙이고, 빈 항목은 제외·전부 비면 null', () => {
    const j = buildBreadcrumbJsonLd([{ name: '홈', path: '/' }, { name: '', path: '/x' }, { name: '상품', path: '/products' }]) as Record<string, any>
    expect(j.itemListElement).toHaveLength(2)
    expect(j.itemListElement[1]).toMatchObject({ position: 2, name: '상품', item: `${SITE_ORIGIN}/products` })
    expect(buildBreadcrumbJsonLd([])).toBeNull()
  })
})

describe('buildFaqJsonLd', () => {
  it('HTML 태그를 걷어내고 질문·답변이 모두 있는 항목만 담는다', () => {
    const j = buildFaqJsonLd([
      { question: '반납은?', answer: '<p>택배로 <b>반납</b>하세요</p>' },
      { question: '', answer: '답' },
      { question: '질문', answer: '   ' },
    ]) as Record<string, any>
    expect(j.mainEntity).toHaveLength(1)
    expect(j.mainEntity[0].acceptedAnswer.text).toBe('택배로 반납 하세요')
  })
  it('항목이 없으면 null', () => {
    expect(buildFaqJsonLd([])).toBeNull()
  })
})

describe('buildArticleJsonLd', () => {
  it('작성자 개인 이름은 넣지 않고 발행처를 브랜드로, 날짜는 ISO', () => {
    const j = buildArticleJsonLd({ title: '후기', path: '/crazylog/view/abc', image: 'https://x.com/a.jpg', datePublished: '2026-11-30T01:00:00Z', keywords: ['a', 'b'] }) as Record<string, any>
    expect(j.author).toBeUndefined()
    expect(j.publisher).toBeDefined()
    expect(j.datePublished).toBe('2026-11-30T01:00:00.000Z')
    expect(j.keywords).toBe('a, b')
  })
  it('제목이 없으면 null, 잘못된 날짜는 생략', () => {
    expect(buildArticleJsonLd({ title: '', path: '/x' })).toBeNull()
    expect((buildArticleJsonLd({ title: 't', path: '/x', datePublished: 'nope' }) as Record<string, any>).datePublished).toBeUndefined()
  })
})

describe('페이지 연결', () => {
  it('홈·상품·도움말·크레이지로그 상세가 JsonLd 를 사용한다', () => {
    expect(read('src/routes/+page.svelte')).toContain('buildHomeJsonLd')
    expect(read('src/routes/products/[id]/+page.svelte')).toContain('buildProductJsonLd')
    expect(read('src/routes/help/+page.svelte')).toContain('buildFaqJsonLd')
    expect(read('src/routes/crazylog/view/[slug]/+page.svelte')).toContain('buildArticleJsonLd')
  })
})
