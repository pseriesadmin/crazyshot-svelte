// 반납예정안내(배송, return_notice_courier) '발송 시간(반납일 당일 HH:MM)' 규칙 (2026-12-06, Stephen 지시, Migration #884) — 화면(푸시알림 설정)·서버(저장 검증·크론)가 같은 규칙을 쓴다. 순수 함수.
// 대상: 택배류(우체국·배송·크레이지배송·공항) 반납, 대여중 건. 반납일 당일 지정 시각(KST, 01:00~24:00 · 10분 단위, 24:00=당일 23:50)에 한 번 보낸다.
// 저장값이 없으면 기존 09:00, 명시적으로 '없음'을 저장하면 보내지 않는다. (반납예정안내(일반)·등록요청은 2026-12-06 에 'N시간 전'으로 바뀌었지만 이 안내는 당일 시각 방식 그대로다.)
import { isValidTimerTime, parseTimerValue } from '$lib/utils/lockerGuideTimer'

export const RETURN_COURIER_TIMER_KEY = 'return_courier_timer'
/** 저장값이 없을 때의 발송 시각(기존 고정 동작: 반납일 당일 09:00) */
export const RETURN_COURIER_DEFAULT_TIME = '09:00'

export interface ReturnCourierTimer {
  /** 반납일 당일 발송 시각 'HH:MM'(KST), 보내지 않으면 null */
  time: string | null
}

export const DEFAULT_RETURN_COURIER_TIMER: ReturnCourierTimer = { time: RETURN_COURIER_DEFAULT_TIME }

/** 화면 선택 값('', 'HH:MM')을 검증한다. ''는 null(= 보내지 않음), 형식·범위 오류는 undefined. */
export const parseReturnCourierTime = parseTimerValue

/** 저장소(cms_settings.value)에서 읽은 값을 해석한다. 값이 없거나 객체가 아니면 기본(09:00), time 이 null 이면 '없음', 형식 오류는 '없음'. */
export function parseReturnCourierTimer(raw: unknown): ReturnCourierTimer {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_RETURN_COURIER_TIMER }
  const t = (raw as Record<string, unknown>).time
  if (t === null) return { time: null }
  return { time: isValidTimerTime(t) ? t : null }
}
