import { describe, expect, it } from 'vitest'
import { DEFAULT_RETURN_REMIND_TIMER, parseReturnRemindTime, parseReturnRemindTimer } from '$lib/utils/returnRemindTimer'
import { beforeMinutesToTime, parseBeforeTime, returnAtMs, sendAtMsBefore } from '$lib/utils/returnBeforeMinutes'

describe('반납예정안내(일반) 타이머 값 해석(반납 일시 기준 NN:NN 전)', () => {
  it('화면 선택값: 빈 값은 해제(null), 01:00~23:50 10분 단위와 24:00(=24시간)만 허용 → 분으로 변환', () => {
    expect(parseReturnRemindTime('')).toBeNull()
    expect(parseReturnRemindTime('03:00')).toBe(180)
    expect(parseReturnRemindTime('01:30')).toBe(90)
    expect(parseReturnRemindTime('24:00')).toBe(1440)
    for (const bad of ['00:00', '00:30', '09:15', '24:10', 'x', 3, undefined]) expect(parseReturnRemindTime(bad)).toBeUndefined()
  })

  it('저장값이 없거나 옛 형식(time/hours)이면 기본 3시간 전(180분)', () => {
    expect(DEFAULT_RETURN_REMIND_TIMER).toEqual({ minutes: 180 })
    expect(parseReturnRemindTimer(null)).toEqual({ minutes: 180 })
    expect(parseReturnRemindTimer('x')).toEqual({ minutes: 180 })
    expect(parseReturnRemindTimer({ time: '10:30' })).toEqual({ minutes: 180 })
    expect(parseReturnRemindTimer({ hours: 5 })).toEqual({ minutes: 180 })
  })

  it('저장된 분·없음을 그대로 읽고, 범위·형식 오류는 보내지 않음(null)', () => {
    expect(parseReturnRemindTimer({ minutes: 300 })).toEqual({ minutes: 300 })
    expect(parseReturnRemindTimer({ minutes: null })).toEqual({ minutes: null })
    for (const bad of [30, 1500, 95, '300']) expect(parseReturnRemindTimer({ minutes: bad })).toEqual({ minutes: null })
  })
})

describe('반납 일시 기준 NN:NN 전 계산', () => {
  it('분 ↔ 선택기 값', () => {
    expect(beforeMinutesToTime(180)).toBe('03:00')
    expect(beforeMinutesToTime(90)).toBe('01:30')
    expect(beforeMinutesToTime(1440)).toBe('24:00')
    expect(beforeMinutesToTime(null)).toBe('')
    expect(beforeMinutesToTime(30)).toBe('')
    expect(parseBeforeTime(null)).toBeNull()
  })
  it('반납 일시 = 반납일 + 반납 시각(KST), 없거나 형식 오류는 18:00', () => {
    expect(returnAtMs('2026-12-06', '14:30')).toBe(new Date('2026-12-06T14:30:00+09:00').getTime())
    expect(returnAtMs('2026-12-06', null)).toBe(new Date('2026-12-06T18:00:00+09:00').getTime())
    expect(returnAtMs('2026-12-06', '25:00')).toBe(new Date('2026-12-06T18:00:00+09:00').getTime())
    expect(returnAtMs(null, '14:30')).toBeNull()
  })
  it('발송 시각 = 반납 일시 - 분 (전날로 넘어갈 수 있다)', () => {
    expect(sendAtMsBefore('2026-12-06', '14:30', 180)).toBe(new Date('2026-12-06T11:30:00+09:00').getTime())
    expect(sendAtMsBefore('2026-12-06', '14:30', 90)).toBe(new Date('2026-12-06T13:00:00+09:00').getTime())
    expect(sendAtMsBefore('2026-12-06', '02:00', 300)).toBe(new Date('2026-12-05T21:00:00+09:00').getTime())
  })
})
