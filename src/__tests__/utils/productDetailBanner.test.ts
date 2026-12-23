import { describe, it, expect } from 'vitest'
import {
  checkDetailBanner, checkDetailBannerLink, normalizeDetailBanner, pickDetailBanner,
} from '$lib/utils/productDetailBanner'

const text = { id: 'a', name: '행사', type: 'text', text: '세일', text_color: '#FFFFFF', bg_color: '#3B2F8A', link_type: 'internal', link: '/products' }
const image = { id: 'b', name: '이미지', type: 'image', image_url: 'https://x.test/a.webp', link_type: 'external', link: 'https://example.com' }

describe('상품상세 배너 검증', () => {
  it('텍스트형·이미지형 정상값을 통과시킨다', () => {
    expect(checkDetailBanner(text).ok).toBe(true)
    expect(checkDetailBanner(image).ok).toBe(true)
  })
  it('모바일 이미지는 선택이며 https 만 허용한다', () => {
    const ok = checkDetailBanner({ ...image, image_url_mobile: 'https://x.test/m.webp' })
    expect(ok.ok && ok.banner.image_url_mobile).toBe('https://x.test/m.webp')
    expect(checkDetailBanner(image).ok).toBe(true)
    expect(checkDetailBanner({ ...image, image_url_mobile: 'javascript:alert(1)' }).ok).toBe(false)
  })
  it('링크는 비워 둘 수 있다', () => {
    expect(checkDetailBanner({ ...text, link: '' }).ok).toBe(true)
  })
  it.each([
    { ...text, name: '' },
    { ...text, text: '' },
    { ...text, bg_color: 'red' },
    { ...image, image_url: 'javascript:alert(1)' },
    { ...text, link: 'https://example.com' },
    { ...image, link: '/products' },
    { ...image, link: 'javascript:alert(1)' },
  ])('잘못된 값은 거절한다 %#', (v) => {
    expect(checkDetailBanner(v).ok).toBe(false)
  })
  it('링크 방식에 맞지 않거나 위험한 주소는 null', () => {
    expect(checkDetailBannerLink('internal', '//evil.com')).toBeNull()
    expect(checkDetailBannerLink('external', 'http://a.com')).toBeNull()
  })
})

describe('상품상세 배너 노출 선택', () => {
  const settings = normalizeDetailBanner({ mode: 'fixed', items: [{ ...text, is_active: false }, image, { ...text, id: 'c' }, { broken: true }] })
  it('깨진 항목은 버린다', () => expect(settings.items).toHaveLength(3))
  it('고정은 노출 중인 목록 맨 위', () => expect(pickDetailBanner(settings)?.id).toBe('b'))
  it('랜덤은 노출 중인 것 중에서 고른다', () => {
    expect(pickDetailBanner({ ...settings, mode: 'random' }, () => 0.99)?.id).toBe('c')
  })
  it('노출 중인 배너가 없으면 null', () => expect(pickDetailBanner(normalizeDetailBanner(null))).toBeNull())
})
