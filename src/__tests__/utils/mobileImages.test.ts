// 짝 없는 모바일 전용 이미지(products.mobile_images 의 src 가 'solo:' 로 시작) — 순서·고객 모바일 헤더 구성 규칙
import { describe, it, expect } from 'vitest'
import { isSoloMobileSrc, newSoloSrc, orderedMobileSrcs, soloMobileHero } from '$lib/utils/mobileImages'

const PC = ['https://x/large_a.webp', 'https://x/large_b.webp']
const solo = (n: number, primary = false) => ({ src: `solo:${n}`, url: `https://x/m${n}.webp`, primary })

describe('짝 없는 모바일 전용 이미지', () => {
  it('새 표식은 solo 로 시작하고 서로 다르며, PC 주소는 solo 가 아니다', () => {
    const a = newSoloSrc()
    expect(isSoloMobileSrc(a)).toBe(true)
    expect(newSoloSrc()).not.toBe(a)
    expect(isSoloMobileSrc(PC[0])).toBe(false)
  })
  it('보기 순서는 PC 순서의 짝 이미지 → 짝 없는 이미지, 주인 잃은 항목은 제외', () => {
    const list = [solo(1), { src: PC[1], url: 'u2' }, { src: 'https://x/gone.webp', url: 'u3' }, { src: PC[0], url: 'u1' }]
    expect(orderedMobileSrcs(PC, list)).toEqual([PC[0], PC[1], 'solo:1'])
  })
  it('고객 헤더용 추가 이미지는 짝 없는 것만, 대표면 맨 앞 표시', () => {
    expect(soloMobileHero([solo(1), { src: PC[0], url: 'u1' }, solo(2)])).toEqual({ urls: ['https://x/m1.webp', 'https://x/m2.webp'], first: false })
    expect(soloMobileHero([solo(1), solo(2, true)])).toEqual({ urls: ['https://x/m2.webp', 'https://x/m1.webp'], first: true })
    expect(soloMobileHero([])).toEqual({ urls: [], first: false })
  })
})
