// '반납 일시 기준 NN:NN 전' 발송 규칙 공용 (2026-12-06, Stephen 확정) — 반납예정안내(일반)·반납정보 등록요청이 같은 규칙을 쓴다. 순수 함수.
// 화면은 표준 시계형 선택기(CmsTimePicker, 01:00~24:00 · 10분 단위, 24:00 = 24시간)로 'NN:NN' 을 고르고, 그 값은 '반납 일시보다 NN시간 NN분 앞'을 뜻한다.
//   예) 03:00 = 반납 3시간 전, 01:30 = 1시간 30분 전. 반납 일시 = 반납일(end_date) + 반납 시각(return_time, KST), 없거나 형식 오류면 18:00 (DB 함수 규칙과 같아야 한다).
// 저장은 분 단위 숫자(60~1440, 10의 배수)다. 옛 '반납일 당일 HH:MM' 문자열(#825·#883)은 길이가 아니라 시각이라 같은 모양으로 읽으면 엉뚱한 때 나가므로
// 문자열은 항상 '없음'으로 읽는다(숫자만 인정).
import { isValidTimerTime } from '$lib/utils/lockerGuideTimer'

export const BEFORE_MINUTES_MIN = 60
export const BEFORE_MINUTES_MAX = 1440

export function isValidBeforeMinutes(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= BEFORE_MINUTES_MIN && v <= BEFORE_MINUTES_MAX && v % 10 === 0
}

/** 선택기 값 'NN:NN'(01:00~24:00, 10분 단위)을 분으로. ''·null 은 null(= 보내지 않음), 형식·범위 오류는 undefined. */
export function parseBeforeTime(raw: unknown): number | null | undefined {
  if (raw === null || raw === '') return null
  if (!isValidTimerTime(raw)) return undefined
  if (raw === '24:00') return BEFORE_MINUTES_MAX
  const n = Number(raw.slice(0, 2)) * 60 + Number(raw.slice(3, 5))
  return isValidBeforeMinutes(n) ? n : undefined
}

/** 저장된 분 → 선택기 값 'NN:NN'. 없음·범위 오류는 ''. */
export function beforeMinutesToTime(minutes: number | null | undefined): string {
  if (!isValidBeforeMinutes(minutes)) return ''
  if (minutes === BEFORE_MINUTES_MAX) return '24:00'
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
}

const RETURN_TIME_RE = /^([01]?[0-9]|2[0-3]):([0-5][0-9])$/

/** 반납 일시(ms). 반납일 형식이 틀리면 null */
export function returnAtMs(endDate: string | null | undefined, returnTime: string | null | undefined): number | null {
  const day = (endDate ?? '').slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null
  const m = RETURN_TIME_RE.exec((returnTime ?? '').trim())
  const hh = m ? m[1].padStart(2, '0') : '18'
  const mm = m ? m[2] : '00'
  const ms = new Date(`${day}T${hh}:${mm}:00+09:00`).getTime()
  return Number.isFinite(ms) ? ms : null
}

/** 안내를 보내는(등록 버튼이 열리는) 시각(ms) = 반납 일시 - 분 */
export function sendAtMsBefore(endDate: string | null | undefined, returnTime: string | null | undefined, minutes: number): number | null {
  const at = returnAtMs(endDate, returnTime)
  return at === null ? null : at - minutes * 60_000
}
