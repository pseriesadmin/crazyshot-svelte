import { describe, expect, it } from 'vitest'
import { readOrigin } from '$lib/server/guard/origin'

const from = (h: Record<string, string>) => (name: string): string | null => h[name] ?? null

describe('접속지 출처 읽기(호스팅사가 붙여 주는 값)', () => {
  it('호스팅사(Vercel) 환경이 아니면 읽지 않는다 — 방문자가 꾸며 보낸 값을 기록하지 않는다', () => {
    const h = from({ 'x-vercel-ip-country': 'KR', 'x-vercel-ip-city': 'Seoul', 'x-vercel-ip-as-number': '4766' })
    expect(readOrigin(h, false)).toBeUndefined()
    expect(readOrigin(h)).toBeUndefined() // 시험 환경은 호스팅사가 아니다(기본값)
    expect(readOrigin(h, true)).toEqual({ country: 'KR', city: 'Seoul', asn: 4766 })
  })

  it('나라·지역·도시·통신망 번호를 읽는다', () => {
    expect(readOrigin(from({ 'x-vercel-ip-country': 'KR', 'x-vercel-ip-country-region': '11', 'x-vercel-ip-city': 'Seoul', 'x-vercel-ip-as-number': '4766' }), true))
      .toEqual({ country: 'KR', region: '11', city: 'Seoul', asn: 4766 })
  })

  it('도시 이름의 % 표기를 풀고 길이를 줄인다', () => {
    expect(readOrigin(from({ 'x-vercel-ip-country': 'us', 'x-vercel-ip-city': 'San%20Francisco' }), true)).toEqual({ country: 'US', city: 'San Francisco' })
    const long = readOrigin(from({ 'x-vercel-ip-country': 'US', 'x-vercel-ip-city': 'a'.repeat(200) }), true)
    expect(long?.city?.length).toBe(60)
  })

  it('형식에 맞지 않는 값은 버린다', () => {
    expect(readOrigin(from({ 'x-vercel-ip-country': '<script>', 'x-vercel-ip-country-region': 'a b', 'x-vercel-ip-city': '%E0%A4%A', 'x-vercel-ip-as-number': '12ab' }), true)).toBeUndefined()
    expect(readOrigin(from({ 'x-vercel-ip-country': 'KR', 'x-vercel-ip-city': '<b>Seoul</b>\u0000' }), true)).toEqual({ country: 'KR', city: 'bSeoul/b' })
    expect(readOrigin(from({ 'x-vercel-ip-as-number': '0' }), true)).toBeUndefined()
    expect(readOrigin(from({ 'x-vercel-ip-as-number': '99999999999' }), true)).toBeUndefined()
  })

  it('값이 하나도 없으면 없음으로 돌려준다(로컬·다른 호스팅)', () => {
    expect(readOrigin(from({}), true)).toBeUndefined()
  })

  it('읽다가 오류가 나도 요청을 막지 않는다', () => {
    expect(readOrigin(() => { throw new Error('x') }, true)).toBeUndefined()
  })
})
