// 반납예정안내(일반, return_remind) '발송 시간(반납 일시 기준 NN:NN 전)' 규칙 (2026-12-06, Stephen 확정) — 화면(푸시알림 설정)·서버(저장 검증·크론)가 같은 규칙을 쓴다. 순수 함수.
// 대상은 기존과 같다 — 방문·반납 방식 미지정 반납(택배류·퀵·무인함은 각자의 단계 안내가 있다).
// 저장값이 없으면 기본 03:00 전(3시간 전). 명시적으로 '없음'을 저장하면 보내지 않는다. 값의 뜻·검증은 returnBeforeMinutes.ts 가 정본이다.
import { isValidBeforeMinutes, parseBeforeTime } from '$lib/utils/returnBeforeMinutes'

export const RETURN_REMIND_TIMER_KEY = 'return_remind_timer'
/** 저장값이 없을 때의 발송 시점(반납 일시 3시간 전, 분) */
export const RETURN_REMIND_DEFAULT_MINUTES = 180

export interface ReturnRemindTimer {
  /** 반납 일시 기준 앞선 분(60~1440, 10분 단위), 보내지 않으면 null */
  minutes: number | null
}

export const DEFAULT_RETURN_REMIND_TIMER: ReturnRemindTimer = { minutes: RETURN_REMIND_DEFAULT_MINUTES }

/** 화면 선택 값('', 'NN:NN')을 분으로 검증한다. ''는 null(= 보내지 않음), 오류는 undefined. */
export const parseReturnRemindTime = parseBeforeTime

/** 저장소(cms_settings.value)에서 읽은 값을 해석한다. 값이 없거나 옛 형식이면 기본(3시간 전), minutes 가 null 이면 '없음', 범위 오류는 '없음'. */
export function parseReturnRemindTimer(raw: unknown): ReturnRemindTimer {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_RETURN_REMIND_TIMER }
  const m = (raw as Record<string, unknown>).minutes
  if (m === undefined) return { ...DEFAULT_RETURN_REMIND_TIMER }
  if (m === null) return { minutes: null }
  return { minutes: isValidBeforeMinutes(m) ? m : null }
}
