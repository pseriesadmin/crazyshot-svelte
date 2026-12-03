// @vitest-environment jsdom
// 상품 카드 — 모바일 대표 이미지는 모바일 폭에서만, PC 폭은 항상 PC 대표 이미지
// 실행: npm run test:component
import { describe, it, expect, afterEach, vi } from 'vitest'
import { mount, unmount, flushSync } from 'svelte'

vi.mock('$env/dynamic/public', () => ({ env: {} }))
vi.mock('$app/navigation', () => ({ goto: vi.fn() }))

import ProductDPCard from '$lib/components/products/ProductDPCard.svelte'

let cmp: Record<string, unknown> | null = null
afterEach(() => {
  if (cmp) unmount(cmp)
  cmp = null
  document.body.innerHTML = ''
})
function render(extra: Record<string, unknown>): void {
  cmp = mount(ProductDPCard as never, { target: document.body, props: { name: '카메라', imageUrl: 'pc.webp', variant: 'pick', ...extra } as never })
  flushSync()
}

describe('카드 이미지', () => {
  it('모바일 대표는 767px 이하 조건으로만 걸고 기본 이미지는 PC 대표', () => {
    render({ mobileImageUrl: 'm.webp' })
    const source = document.body.querySelector('picture source')!
    expect(source.getAttribute('media')).toBe('(max-width: 767px)')
    expect(source.getAttribute('srcset')).toBe('m.webp')
    expect(document.body.querySelector('img.pc-img')!.getAttribute('src')).toBe('pc.webp')
  })
  it('모바일 대표가 없으면 조건 없이 PC 이미지', () => {
    render({})
    expect(document.body.querySelector('source')).toBeNull()
    expect(document.body.querySelector('img.pc-img')!.getAttribute('src')).toBe('pc.webp')
  })
})
