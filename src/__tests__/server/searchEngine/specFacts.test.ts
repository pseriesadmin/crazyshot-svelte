import { describe, it, expect } from 'vitest'
import {
  parseVideoModes, parseSpecConditions, satisfiesSpecConditions, unitSearchVariants,
} from '$lib/server/searchEngine/core/specFacts'

const modes = (v: string): string[] => parseVideoModes(v).map((m) => `${m.res}@${m.fps ?? '-'}`)
const ok = (question: string, rows: Array<[string, string]>): boolean =>
  satisfiesSpecConditions(rows.map(([key, value]) => ({ key, value })), parseSpecConditions(question)!)

describe('영상 규격 읽기', () => {
  it('해상도와 프레임을 앞선 해상도에 묶는다', () => {
    expect(modes('4K 60fps | 1080p 240fps')).toEqual(['4k@60', '1080p@240'])
    expect(modes('4K 60fps/1080p 240fps')).toEqual(['4k@60', '1080p@240'])
    expect(modes('최대 120프레임 4K')).toEqual(['4k@120'])
  })
  it('미지원 구간은 세지 않는다', () => {
    expect(modes('4K 120fps 미지원 | 1080p 60fps')).toEqual(['1080p@60'])
  })
})

describe('조건 판정', () => {
  it('질문에서 해상도·프레임 조건을 읽는다', () => {
    expect(parseSpecConditions('4K 120프레임 되는 카메라 추천해줘')).toEqual({ resolution: '4k', minFps: 120 })
    expect(parseSpecConditions('카메라 추천해줘')).toBeNull()
    expect(parseSpecConditions('방수 되는 액션캠 추천')).toEqual({ waterproof: true })
  })
  it('다른 해상도의 프레임으로 통과시키지 않는다', () => {
    expect(ok('4K 120프레임', [['영상', '4K 60fps | 1080p 240fps']])).toBe(false)
    expect(ok('4K 120프레임', [['동영상', '4K 120p 10bit']])).toBe(true)
    expect(ok('4K 120프레임', [['동영상', '6K 120fps']])).toBe(true)
  })
  it('사양에 근거가 없으면 통과하지 않는다', () => {
    expect(ok('방수 되는 카메라', [['영상', '4K']])).toBe(false)
    expect(ok('방수 되는 카메라', [['방수', '미지원']])).toBe(false)
    expect(ok('방수 되는 카메라', [['방수', '수심 10m 방수']])).toBe(true)
    expect(ok('풀프레임 카메라', [['센서', 'APS-C']])).toBe(false)
    expect(ok('풀프레임 카메라', [['이미지 센서', '35mm 풀 프레임']])).toBe(true)
  })
})

describe('검색용 표기 통일', () => {
  it('프레임 표기 변형을 덧붙인다', () => {
    const v = unitSearchVariants('4K/120p, 풀 프레임')
    for (const t of ['120fps', '120p', '120프레임', '풀프레임']) expect(v).toContain(t)
    expect(unitSearchVariants('1080p')).not.toContain('1080fps')
  })
})

describe('satisfiesSpecConditions — 확인되지 않는 성능은 충족이 아니다', () => {
  const fourK120 = parseSpecConditions('4K 120프레임 되는 카메라')!
  it.each(['4K 30fps HD 120fps', '4K 30fps 720p 240fps', '4K 30p · SD 120p', '4K 30p (슬로모션 120p는 FHD)', '4K 30fps S&Q 120fps(크롭 FHD)'])('%s', (value) => {
    expect(satisfiesSpecConditions([{ key: '동영상', value }], fourK120)).toBe(false)
  })
  it('괄호에 프레임만 있으면 앞 해상도에 묶는다', () => {
    expect(satisfiesSpecConditions([{ key: '동영상', value: '4K (최대 120fps)' }], fourK120)).toBe(true)
  })
  it.each([
    ['방수', 'X', '방수 되는 카메라'], ['방수', '-', '방수 되는 카메라'], ['방수', '방수 케이스 별매', '방수 되는 카메라'],
    ['손떨림 보정', '미탑재', '손떨림 보정 되는 카메라'], ['센서', 'APS-C (35mm 풀프레임 환산 약 1.5배)', '풀프레임 카메라'],
    ['센서', '풀프레임 아님 (APS-C)', '풀프레임 카메라'],
  ])('%s: %s', (key, value, question) => {
    expect(satisfiesSpecConditions([{ key, value }], parseSpecConditions(question)!)).toBe(false)
  })
  it('단위 없는 "4k 120"도 프레임 조건이다', () => {
    expect(parseSpecConditions('4k 120 되는 카메라')?.minFps).toBe(120)
  })
})

describe('satisfiesSpecConditions — 낮은 해상도·부정 표현', () => {
  const fourK120 = parseSpecConditions('4K 120프레임 되는 카메라')!
  it.each(['4K 30fps 2K 120fps', '4K 30fps QHD 120fps', '4K 30fps 480p 240fps', '4K 30fps 1920x1440 120fps', '4K 120fps 지원되지 않음', '4K 120p 지원 예정 없는'])('%s', (value) => {
    expect(satisfiesSpecConditions([{ key: '동영상', value }], fourK120)).toBe(false)
  })
  it.each([
    ['방수', '방수 기능 없는'], ['방수', '방수 지원되지 않음'], ['방수', '방수 케이스 필요'], ['방수', '비방수'], ['방수', '생활방수 안됨'], ['손떨림 보정', '렌즈 의존'],
  ])('%s: %s', (key, value) => {
    expect(satisfiesSpecConditions([{ key, value }], parseSpecConditions(key.startsWith('방') ? '방수 되는 카메라' : '손떨림 보정 되는 카메라')!)).toBe(false)
  })
})
