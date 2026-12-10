// 홈 간트 확대·축소 계산(2026-12-10) — 화면과 분리한 순수 함수.
// 가로 축 단위는 '일'(0 = 불러온 첫 날 00:00, 0.5 = 그날 12:00)이다.

export interface ZoomLevel {
  /** 1일 칸 너비(px) */
  dayW: number
  /** 하루를 나누는 눈금 수 — 1(날짜) · 2(오전·오후) · 24(시간) */
  units: 1 | 2 | 24
}

export const ZOOM_LEVELS: readonly ZoomLevel[] = [
  { dayW: 100, units: 1 }, // 최소 — 확대 기능 이전 화면 그대로
  { dayW: 240, units: 2 },
  { dayW: 960, units: 24 }, // 1시간 40px
]

const BASE_W = ZOOM_LEVELS[0].dayW
const HALF_W = ZOOM_LEVELS[1].dayW
const MIN_TODAY_W = BASE_W * 2
const MIN_BAR_W = 6

export function stepLevel(level: number, step: number): number {
  return Math.max(0, Math.min(ZOOM_LEVELS.length - 1, level + step))
}

/** 오늘 칸 너비 — 최소 단계에서는 2배(200px), 그보다 넓어지면 다른 날과 같다(시간 눈금이 어긋나지 않게) */
export function todayWidth(dayW: number): number {
  return Math.max(dayW, MIN_TODAY_W)
}

export function dayToX(day: number, dayW: number, todayIdx: number | null): number {
  if (todayIdx === null || day <= todayIdx) return day * dayW
  const tw = todayWidth(dayW)
  if (day <= todayIdx + 1) return todayIdx * dayW + (day - todayIdx) * tw
  return todayIdx * dayW + tw + (day - todayIdx - 1) * dayW
}

export function xToDay(x: number, dayW: number, todayIdx: number | null): number {
  if (todayIdx === null || x <= todayIdx * dayW) return x / dayW
  const start = todayIdx * dayW
  const tw = todayWidth(dayW)
  if (x <= start + tw) return todayIdx + (x - start) / tw
  return todayIdx + 1 + (x - start - tw) / dayW
}

/** "HH:MM[:SS]" → 하루 안의 비율(0~1). 값이 없거나 형식이 틀리면 null */
export function timeFraction(time: string | null | undefined): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(time ?? '')
  if (!m) return null
  const minutes = Number(m[1]) * 60 + Number(m[2])
  return Number(m[2]) < 60 && minutes <= 24 * 60 ? minutes / (24 * 60) : null
}

/** 막대에 시각을 얼마나 반영할지 — 최소 단계 0, 오전·오후 단계부터 1 (전환 중에는 이어서 변한다) */
export function timeWeight(dayW: number): number {
  return Math.max(0, Math.min(1, (dayW - BASE_W) / (HALF_W - BASE_W)))
}

export function barSpan(args: {
  si: number
  ei: number
  pickup: string | null
  ret: string | null
  dayW: number
  todayIdx: number | null
}): { left: number; width: number } {
  const { si, ei, pickup, ret, dayW, todayIdx } = args
  const w = timeWeight(dayW)
  const from = si + w * (timeFraction(pickup) ?? 0)
  const to = ei + 1 - w * (1 - (timeFraction(ret) ?? 1))
  const inset = 4 - 3 * w
  const left = dayToX(from, dayW, todayIdx) + inset
  const width = Math.max(MIN_BAR_W, dayToX(to, dayW, todayIdx) - inset - left)
  return { left, width }
}

const TEXT_BAR_W = 360
const BAR_GAP = 4

/**
 * 확대 단계의 막대 폭 — 시작 위치는 수령 시각 그대로 두고, 몇 시간짜리 대여는 글자가 담기도록 확대 배율에 맞춰 넓힌다.
 * 같은 줄의 다음 막대 앞에서 멈추며, 실제 시간 폭보다 좁아지지는 않는다.
 */
export function widthForText(args: { left: number; width: number; dayW: number; nextLeft: number | null }): number {
  const { left, width, dayW, nextLeft } = args
  const wanted = Math.min(TEXT_BAR_W, dayW * 1.5)
  const room = nextLeft === null ? Infinity : nextLeft - left - BAR_GAP
  return Math.max(width, Math.min(wanted, room))
}

/** 'YYYY-MM-DD' + 'HH:MM' → '12/11 10:00' */
export function formatMoment(date: string, time: string | null | undefined): string {
  const [, m, d] = date.split('-')
  const t = /^\d{1,2}:\d{2}/.exec(time ?? '')?.[0]
  return `${Number(m)}/${Number(d)}${t ? ` ${t}` : ''}`
}
