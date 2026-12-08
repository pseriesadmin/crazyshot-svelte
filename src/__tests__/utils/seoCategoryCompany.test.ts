import { describe, expect, it } from 'vitest'
import { buildHomeJsonLd } from '$lib/utils/jsonLd'
import { buildProductListMeta, PRODUCTS_PAGE_TITLE } from '$lib/utils/pageMeta'
import { buildCategoryCanonicalUrl, buildSeoTags } from '$lib/utils/seoMeta'

// 분류별 상품 목록 검색 정보 + 홈 구조화 데이터의 회사 정보 (2026-12-08)

const org = (company: Parameters<typeof buildHomeJsonLd>[0]['company']): Record<string, unknown> =>
  (buildHomeJsonLd({ description: 'd', company })['@graph'] as Record<string, unknown>[])[0]

describe('분류별 상품 목록', () => {
  it('분류는 고유 제목·설명, 없으면 전체 목록 값', () => {
    expect(buildProductListMeta('카메라').title).toBe('카메라 상품 목록 — CRAZYSHOT')
    expect(buildProductListMeta('카메라').description).toContain('카메라 상품 목록')
    expect(buildProductListMeta(null).title).toBe(PRODUCTS_PAGE_TITLE)
  })

  it('정식 주소에 분류만 남긴다', () => {
    expect(buildCategoryCanonicalUrl('CAMERA')).toBe('https://crazyshot.kr/products?category=CAMERA')
    expect(buildCategoryCanonicalUrl('all')).toBe('https://crazyshot.kr/products')
    expect(buildCategoryCanonicalUrl(null)).toBe('https://crazyshot.kr/products')
    const tags = buildSeoTags({ title: 't', description: 'd', path: '/products', category: 'CAMERA' })
    expect(tags.canonical).toBe('https://crazyshot.kr/products?category=CAMERA')
    expect(tags.og.url).toBe(tags.canonical)
  })
})

describe('홈 회사 정보', () => {
  it('법인명·주소·고객센터·운영시간을 넣는다', () => {
    const o = org({ company_name: '회사', biz_address: '서울', cs_phone: '02-000-0000', business_hours: '평일 10-18' })
    expect(o.legalName).toBe('회사')
    expect(o.address).toMatchObject({ streetAddress: '서울', addressCountry: 'KR' })
    expect(o.telephone).toBe('02-000-0000')
    expect(o.contactPoint).toMatchObject({ description: '평일 10-18' })
  })

  it('값이 비면 항목 자체를 만들지 않는다', () => {
    const o = org({ company_name: '', biz_address: '', cs_phone: '', business_hours: '평일' })
    for (const key of ['legalName', 'address', 'telephone', 'contactPoint']) expect(o).not.toHaveProperty(key)
  })

  it('받지 않는 값(대표자·이메일)은 새어 나가지 않는다', () => {
    const o = org({ company_name: '회사', ceo_name: '홍길동', ceo_email: 'a@b.c' } as never)
    expect(JSON.stringify(o)).not.toContain('홍길동')
    expect(JSON.stringify(o)).not.toContain('a@b.c')
  })
})
