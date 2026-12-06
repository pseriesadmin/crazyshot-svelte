// 퀵 반납 안내(return_notice_quick_5h)·무인보관함 반납 안내(return_notice_locker) '발송 시간(반납 일시 기준 NN:NN 전)' 규칙 (2026-12-06, Stephen 확정, Migration #888).
// 그동안 DB 함수에 박혀 있던 값(퀵 3시간 전·무인보관함 1시간 전)을 CMS 푸시알림 설정에서 고르게 한다. 값의 뜻·검증은 returnBeforeMinutes.ts 와 같다(분 단위 숫자 60~1440).
// 저장값이 없는 칸은 기존 동작(퀵 180분·무인보관함 60분), 명시적으로 '없음'을 저장하면 그 안내는 보내지 않는다.
import { isValidBeforeMinutes, parseBeforeTime } from '$lib/utils/returnBeforeMinutes'

export const RETURN_NOTICE_BEFORE_TIMER_KEY = 'return_notice_before_timer'

export type ReturnNoticeBeforeLeg = 'quick' | 'locker'
export const RETURN_NOTICE_BEFORE_LEGS: ReturnNoticeBeforeLeg[] = ['quick', 'locker']

export interface ReturnNoticeBeforeTimer {
  /** 퀵 반납 안내 — 반납 일시 기준 앞선 분, 보내지 않으면 null */
  quick: number | null
  /** 무인보관함 반납 안내(방문·퀵 반납 대상) — 반납 일시 기준 앞선 분, 보내지 않으면 null */
  locker: number | null
}

/** 기존 고정 동작: 퀵 3시간 전 · 무인보관함 1시간 전 */
export const DEFAULT_RETURN_NOTICE_BEFORE_TIMER: ReturnNoticeBeforeTimer = { quick: 180, locker: 60 }

export function isReturnNoticeBeforeLeg(v: unknown): v is ReturnNoticeBeforeLeg {
  return v === 'quick' || v === 'locker'
}

/** 화면 선택 값('', 'NN:NN')을 분으로 검증한다. ''는 null(= 보내지 않음), 오류는 undefined. */
export const parseReturnNoticeBeforeTime = parseBeforeTime

function readLeg(raw: unknown, fallback: number): number | null {
  if (raw === undefined) return fallback
  if (raw === null) return null
  return isValidBeforeMinutes(raw) ? raw : null
}

/** 저장소(cms_settings.value) 해석 — 값이 없거나 객체가 아니면 기존 동작, 칸이 없으면 그 칸만 기존 동작, null·형식 오류는 '없음'. */
export function parseReturnNoticeBeforeTimer(raw: unknown): ReturnNoticeBeforeTimer {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_RETURN_NOTICE_BEFORE_TIMER }
  const r = raw as Record<string, unknown>
  return {
    quick: readLeg(r.quick, DEFAULT_RETURN_NOTICE_BEFORE_TIMER.quick as number),
    locker: readLeg(r.locker, DEFAULT_RETURN_NOTICE_BEFORE_TIMER.locker as number),
  }
}
