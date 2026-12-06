import { describe, expect, it } from 'vitest'
import { DEFAULT_RETURN_COURIER_TIMER, RETURN_COURIER_TIMER_KEY, parseReturnCourierTime, parseReturnCourierTimer } from '$lib/utils/returnCourierTimer'

describe('반납 안내(택배) 타이머 값 해석', () => {
  it('저장값이 없으면 기존 동작(09:00), 키는 return_courier_timer', () => {
    expect(RETURN_COURIER_TIMER_KEY).toBe('return_courier_timer')
    expect(DEFAULT_RETURN_COURIER_TIMER).toEqual({ time: '09:00' })
    expect(parseReturnCourierTimer(null)).toEqual({ time: '09:00' })
  })
  it('지정 시각·없음을 읽고 형식 오류는 보내지 않음', () => {
    expect(parseReturnCourierTimer({ time: '11:20' })).toEqual({ time: '11:20' })
    expect(parseReturnCourierTimer({ time: null })).toEqual({ time: null })
    expect(parseReturnCourierTimer({ time: '9' })).toEqual({ time: null })
  })
  it('화면 선택값 검증은 다른 타이머와 같다', () => {
    expect(parseReturnCourierTime('')).toBeNull()
    expect(parseReturnCourierTime('24:00')).toBe('24:00')
    expect(parseReturnCourierTime('09:15')).toBeUndefined()
  })
})
