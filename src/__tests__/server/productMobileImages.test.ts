import { describe, it, expect } from 'vitest'
import { loadCardImageMaps, loadMobileImageMap, pickMobileRepresentativeImage, pickPcCardImage } from '$lib/server/productMobileImages'

const PC = ['https://x/pc1.webp', 'https://x/pc2.webp']

describe('pickMobileRepresentativeImage', () => {
  it('PC 이미지와 연결이 끊긴 항목은 대표로 지정돼 있어도 쓰지 않는다', () => {
    const m = [{ src: 'https://x/gone.webp', url: 'g', primary: true }, { src: PC[0], url: 'first' }]
    expect(pickMobileRepresentativeImage(PC, m)).toBe('first')
    expect(pickMobileRepresentativeImage(PC, [m[0]])).toBeNull()
  })
  it('PC 이미지가 없으면 먼저 올린 모바일 전용 이미지가 대표, 주인 잃은 짝 항목은 쓰지 않는다', () => {
    const m = [{ src: 'https://x/gone.webp', url: 'g' }, { src: 'solo:1', url: 's1' }, { src: 'solo:2', url: 's2' }]
    expect(pickMobileRepresentativeImage([], m)).toBe('s1')
    expect(pickMobileRepresentativeImage(PC, m)).toBeNull()
  })
  it('모바일 대표(primary)가 있으면 그것을 쓴다(PC 첫 이미지와 짝이 아니어도)', () => {
    const m = [
      { src: PC[0], url: 'https://x/m1.webp', enabled: true, primary: false },
      { src: PC[1], url: 'https://x/m2.webp', enabled: true, primary: true },
    ]
    expect(pickMobileRepresentativeImage(PC, m)).toBe('https://x/m2.webp')
  })

  it('대표 지정이 없으면 PC 첫 이미지와 짝지어진 모바일 이미지를 쓴다', () => {
    const m = [{ src: PC[1], url: 'https://x/m2.webp' }, { src: PC[0], url: 'https://x/m1.webp' }]
    expect(pickMobileRepresentativeImage(PC, m)).toBe('https://x/m1.webp')
  })

  it('PC 첫 이미지와 짝인 모바일 이미지가 없으면 null(PC 이미지 그대로)', () => {
    expect(pickMobileRepresentativeImage(PC, [{ src: PC[1], url: 'https://x/m2.webp' }])).toBeNull()
  })

  it('사용 안 함(enabled=false)·주소 없음은 제외한다', () => {
    const m = [
      { src: PC[0], url: 'https://x/m1.webp', enabled: false, primary: true },
      { src: PC[0], url: '' },
    ]
    expect(pickMobileRepresentativeImage(PC, m)).toBeNull()
  })

  it('형식이 이상하면 null', () => {
    expect(pickMobileRepresentativeImage(PC, null)).toBeNull()
    expect(pickMobileRepresentativeImage(null, [{ src: PC[0], url: 'u' }])).toBeNull()
    expect(pickMobileRepresentativeImage(PC, 'x')).toBeNull()
  })
})

describe('PC 폭 카드 이미지 — 직접 지정한 모바일 대표는 쓰지 않는다', () => {
  const pair = [{ src: PC[0], url: 'm1' }, { src: PC[1], url: 'm2', primary: true }, { src: 'solo:1', url: 's1' }]

  it('지정이 없으면 PC 첫 이미지와 짝인 모바일 이미지(지금 운영과 같음)', () => {
    expect(pickPcCardImage(PC, [{ src: PC[0], url: 'm1' }])).toBe('m1')
  })
  it('다른 칸을 모바일 대표로 지정해도 PC 는 그대로', () => {
    expect(pickPcCardImage(PC, pair)).toBe('m1')
    expect(pickMobileRepresentativeImage(PC, pair)).toBe('m2')
  })
  it('짝이 없으면 null(PC 이미지), 모바일 전용 이미지는 PC 에 쓰지 않는다', () => {
    expect(pickPcCardImage(PC, [{ src: 'solo:1', url: 's1', primary: true }])).toBeNull()
    expect(pickPcCardImage([], [{ src: 'solo:1', url: 's1' }])).toBeNull()
  })
  it('한 번의 조회로 PC·모바일 두 목록을 만든다', async () => {
    let calls = 0
    const c = { from: () => ({ select: () => ({ in: async () => { calls += 1; return { data: [{ id: 'a', image_urls: PC, mobile_images: pair }], error: null } } }) }) }
    expect(await loadCardImageMaps(c, ['a'])).toEqual({ pc: { a: 'm1' }, mobile: { a: 'm2' } })
    expect(calls).toBe(1)
  })
})

describe('loadMobileImageMap', () => {
  const client = (result: { data: unknown; error: unknown } | Error) => ({
    from: () => ({
      select: () => ({
        in: () => (result instanceof Error ? Promise.reject(result) : Promise.resolve(result)),
      }),
    }),
  })

  it('상품별 모바일 대표 이미지 주소 맵을 만든다(없는 상품은 키 없음)', async () => {
    const map = await loadMobileImageMap(
      client({
        data: [
          { id: 'a', image_urls: PC, mobile_images: [{ src: PC[0], url: 'https://x/ma.webp' }] },
          { id: 'b', image_urls: PC, mobile_images: [] },
        ],
        error: null,
      }),
      ['a', 'b', null, 'a'],
    )
    expect(map).toEqual({ a: 'https://x/ma.webp' })
  })

  it('조회 실패·예외는 빈 맵(fail-soft)', async () => {
    expect(await loadMobileImageMap(client({ data: null, error: { message: 'x' } }), ['a'])).toEqual({})
    expect(await loadMobileImageMap(client(new Error('boom')), ['a'])).toEqual({})
  })

  it('id가 없으면 조회하지 않고 빈 맵', async () => {
    expect(await loadMobileImageMap({}, [null, undefined, ''])).toEqual({})
  })
})
