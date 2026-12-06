import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { DEFAULT_RETURN_NOTICE_BEFORE_TIMER, isReturnNoticeBeforeLeg, parseReturnNoticeBeforeTime, parseReturnNoticeBeforeTimer } from '$lib/utils/returnNoticeBeforeTimer'

describe('returnNoticeBeforeTimer — 퀵·무인보관함 반납 안내 발송 시간(반납 일시 NN:NN 전)', () => {
  it('저장값이 없거나 객체가 아니면 기존 동작(퀵 3시간·무인보관함 1시간 전)', () => {
    expect(DEFAULT_RETURN_NOTICE_BEFORE_TIMER).toEqual({ quick: 180, locker: 60 })
    for (const raw of [undefined, null, 'x', 5]) expect(parseReturnNoticeBeforeTimer(raw)).toEqual({ quick: 180, locker: 60 })
  })
  it('칸이 없으면 그 칸만 기존 동작, null·형식 오류·옛 HH:MM 은 없음(보내지 않음)', () => {
    expect(parseReturnNoticeBeforeTimer({ quick: 300 })).toEqual({ quick: 300, locker: 60 })
    expect(parseReturnNoticeBeforeTimer({ quick: null, locker: '01:00' })).toEqual({ quick: null, locker: null })
    expect(parseReturnNoticeBeforeTimer({ quick: 45, locker: 1450 })).toEqual({ quick: null, locker: null })
  })
  it('화면 값 검증: NN:NN → 분, 빈값 → null, 범위 밖 → undefined', () => {
    expect(parseReturnNoticeBeforeTime('03:00')).toBe(180)
    expect(parseReturnNoticeBeforeTime('24:00')).toBe(1440)
    expect(parseReturnNoticeBeforeTime('')).toBeNull()
    expect(parseReturnNoticeBeforeTime('00:30')).toBeUndefined()
  })
  it('칸 이름 검증', () => {
    expect(isReturnNoticeBeforeLeg('quick')).toBe(true)
    expect(isReturnNoticeBeforeLeg('visit')).toBe(false)
  })
  it('Migration #888: 인자 기본값 180/60, 서버 전용 권한, 옛 3시간 고정 제거', () => {
    const sql = readFileSync('supabase/migrations/20261206200000_888_return_notice_quick_locker_minutes.sql', 'utf-8')
    expect(sql).toContain('p_quick_minutes integer DEFAULT 180')
    expect(sql).toContain('p_locker_minutes integer DEFAULT 60')
    expect(sql).toContain('TO service_role')
    expect(sql).toContain('FROM PUBLIC, anon, authenticated')
  })
})
