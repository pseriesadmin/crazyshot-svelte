import { describe, it, expect } from 'vitest'
import {
  checkDetailBanner, checkDetailBannerLink, normalizeDetailBanner, opensInNewTab, pickDetailBanner,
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

describe('상품상세 배너 새 탭 열기', () => {
  const made = (v: Record<string, unknown>) => {
    const r = checkDetailBanner(v)
    if (!r.ok) throw new Error(r.error)
    return r.banner
  }
  it('값이 없던 기존 배너는 그대로 — 내부는 현재 창, 외부는 새 탭', () => {
    expect(made(text).new_tab).toBe(false)
    expect(opensInNewTab(made(text))).toBe(false)
    expect(opensInNewTab(made(image))).toBe(true)
  })
  it.each([true, 'true'])('내부 링크는 선택하면 새 탭으로 연다 (%s)', (v) => {
    const banner = made({ ...text, link: '/studio', new_tab: v })
    expect(banner.new_tab).toBe(true)
    expect(opensInNewTab(banner)).toBe(true)
  })
  it('링크가 없으면 새 탭 선택을 저장하지 않는다', () => {
    const banner = made({ ...text, link: '', new_tab: true })
    expect(banner.new_tab).toBe(false)
    expect(opensInNewTab(banner)).toBe(false)
  })
  it('저장값을 다시 읽어도 선택이 남는다', () => {
    const settings = normalizeDetailBanner({ mode: 'fixed', items: [{ ...text, link: '/studio', new_tab: true }] })
    expect(settings.items[0].new_tab).toBe(true)
  })
})

describe('상품상세 배너 텍스트형 아이콘 이미지', () => {
  const icon = 'https://x.test/icon.webp'
  const banner = (v: Record<string, unknown>) => {
    const c = checkDetailBanner(v)
    return c.ok ? c.banner : null
  }
  it('값이 없던 기존 배너는 아이콘 없이 그대로 통과한다', () => {
    expect(banner(text)).toMatchObject({ icon_url: '', icon_position: 'before' })
  })
  it('아이콘은 문구 앞이 기본이고 뒤를 고를 수 있다', () => {
    expect(banner({ ...text, icon_url: icon })).toMatchObject({ icon_url: icon, icon_position: 'before' })
    expect(banner({ ...text, icon_url: icon, icon_position: 'after' })?.icon_position).toBe('after')
    expect(banner({ ...text, icon_url: icon, icon_position: 'middle' })?.icon_position).toBe('before')
  })
  it('https 가 아닌 아이콘 주소는 거절한다', () => {
    expect(checkDetailBanner({ ...text, icon_url: 'javascript:alert(1)' }).ok).toBe(false)
  })
  it('이미지형은 아이콘을 저장하지 않는다', () => {
    expect(banner({ ...image, icon_url: icon, icon_position: 'after' })).toMatchObject({ icon_url: '', icon_position: 'before' })
  })
})
