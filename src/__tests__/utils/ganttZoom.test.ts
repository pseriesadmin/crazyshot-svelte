import { describe, it, expect } from 'vitest'
import {
  ZOOM_LEVELS, timeFraction, timeWeight, todayWidth, dayToX, xToDay, barSpan, stepLevel, formatMoment, widthForText,
} from '$lib/utils/ganttZoom'

describe('ganttZoom', () => {
  it('최소 단계는 현재 화면(1일 100px, 오늘 200px)이고 오전·오후 → 24시간 순서로 확대한다', () => {
    expect(ZOOM_LEVELS.map((l) => [l.dayW, l.units])).toEqual([[100, 1], [240, 2], [960, 24]])
    expect(todayWidth(100)).toBe(200)
    expect(todayWidth(240)).toBe(240)
    expect(todayWidth(960)).toBe(960)
  })

  it('시각을 하루 안의 비율로 바꾼다 — 값이 없거나 잘못되면 null', () => {
    expect(timeFraction('06:00')).toBe(0.25)
    expect(timeFraction('18:30:00')).toBeCloseTo(18.5 / 24)
    expect(timeFraction('24:00')).toBe(1)
    expect(timeFraction(null)).toBeNull()
    expect(timeFraction('오전')).toBeNull()
    expect(timeFraction('25:00')).toBeNull()
  })

  it('최소 단계 막대는 기존과 같은 날짜 칸 단위(좌우 4px)', () => {
    expect(timeWeight(100)).toBe(0)
    expect(barSpan({ si: 2, ei: 2, pickup: '10:00', ret: '18:00', dayW: 100, todayIdx: null })).toEqual({ left: 204, width: 92 })
    expect(barSpan({ si: 3, ei: 3, pickup: null, ret: null, dayW: 100, todayIdx: 3 })).toEqual({ left: 304, width: 192 })
  })

  it('확대 단계 막대는 수령·반납 시각 위치에 맞춘다(좌우 1px)', () => {
    // 1시간 = 40px
    expect(barSpan({ si: 1, ei: 2, pickup: '06:00', ret: '18:00', dayW: 960, todayIdx: null })).toEqual({ left: 960 + 240 + 1, width: 2640 - 1200 - 2 })
  })

  it('시각이 없으면 하루 전체, 반납이 수령보다 앞서면 최소 폭을 남긴다', () => {
    expect(barSpan({ si: 0, ei: 0, pickup: null, ret: null, dayW: 240, todayIdx: null })).toEqual({ left: 1, width: 238 })
    expect(barSpan({ si: 0, ei: 0, pickup: '12:00', ret: '12:00', dayW: 960, todayIdx: null }).width).toBe(6)
  })

  it('확대 단계에서는 짧은 대여도 글자가 담기는 폭까지 넓힌다(다음 예약 앞에서 멈춘다)', () => {
    expect(widthForText({ left: 100, width: 8, dayW: 240, nextLeft: null })).toBe(360)
    expect(widthForText({ left: 100, width: 38, dayW: 960, nextLeft: null })).toBe(360)
    expect(widthForText({ left: 100, width: 900, dayW: 960, nextLeft: null })).toBe(900)
    expect(widthForText({ left: 100, width: 8, dayW: 240, nextLeft: 260 })).toBe(156)
    expect(widthForText({ left: 100, width: 200, dayW: 240, nextLeft: 250 })).toBe(200)
  })

  it('x 좌표와 날짜 위치를 서로 되돌린다(넓은 오늘 칸 포함)', () => {
    for (const day of [0.5, 2.25, 3.75, 6]) {
      expect(xToDay(dayToX(day, 100, 3), 100, 3)).toBeCloseTo(day)
    }
    expect(dayToX(4, 100, 3)).toBe(500)
  })

  it('단계는 한 칸씩 움직이고 범위를 벗어나지 않는다', () => {
    expect(stepLevel(0, -1)).toBe(0)
    expect(stepLevel(0, 1)).toBe(1)
    expect(stepLevel(2, 1)).toBe(2)
  })

  it('수령·반납 일시 표기', () => {
    expect(formatMoment('2026-12-11', '10:00:00')).toBe('12/11 10:00')
    expect(formatMoment('2026-12-11', null)).toBe('12/11')
  })
})
