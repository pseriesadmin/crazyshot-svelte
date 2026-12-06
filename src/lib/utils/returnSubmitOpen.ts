// 고객 '반납정보 등록하기' 활성화 시각 (2026-12-06, Stephen 확정)
//  · 배송 반납(택배류): 반납일 당일 09:00(KST) 직후 — 기존 반납 안내(courier) 발송과 같은 때
//  · 일반 반납(방문·무인함·퀵): 반납 일시(반납일 + 반납시각) 3시간 전 — 반납 안내 발송과 같은 때. 반납일 0시보다 앞서지 않는다(반납일 당일부터)
// 대여중(in_use) 건의 최초 등록에만 적용한다. 반납접수(return_requested) 이후의 재제출은 시각과 무관하다.
// DB claim_return_notice_targets 의 시각 규칙(반납시각 형식 오류·없음 = 18:00)과 같아야 한다.
// 2026-12-06(Stephen 지시): 방문·퀵·무인함은 CMS '반납정보 등록요청 발송 시간'(반납일 당일 HH:MM, ReturnRegisterTimer)이 지정돼 있으면
//  그 시각에 버튼이 열린다(등록요청 안내가 나가는 때와 같다). 지정이 없으면('없음'·조회 실패) 위 '3시간 전' 규칙을 그대로 쓴다. 배송 반납은 이 설정과 무관(09:00).
import { toReturnSubmitMethod } from '$lib/utils/returnNotice'
import { timerTimeToMinutes } from '$lib/utils/lockerGuideTimer'
import type { ReturnRegisterTimer } from '$lib/utils/returnRegisterTimer'

const KST_OFFSET = '+09:00'
const REGULAR_LEAD_MS = 3 * 3600 * 1000

function kstDate(day: string, hour: number, minute: number): Date {
  const hh = String(hour).padStart(2, '0')
  const mm = String(minute).padStart(2, '0')
  return new Date(`${day}T${hh}:${mm}:00${KST_OFFSET}`)
}

/** 등록 버튼이 열리는 시각. 반납일이 없거나 형식이 틀리면 null(열림 시각을 알 수 없음) */
export function returnSubmitOpenAt(
  returnMethod: string | null | undefined,
  endDate: string | null | undefined,
  returnTime: string | null | undefined,
  registerTimer?: ReturnRegisterTimer | null,
): Date | null {
  const day = (endDate ?? '').slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null

  if (toReturnSubmitMethod(returnMethod) === 'courier') return kstDate(day, 9, 0)

  // CMS 지정 시각(반납일 당일) — 방문·퀵·무인함. '24:00' 은 당일 23:50(timerTimeToMinutes)
  const leg = returnMethod === 'visit' || returnMethod === 'quick' || returnMethod === 'locker' ? returnMethod : null
  const configured = leg && registerTimer ? registerTimer[leg] : null
  if (configured) {
    const minutes = timerTimeToMinutes(configured)
    if (minutes >= 0) return kstDate(day, Math.floor(minutes / 60), minutes % 60)
  }

  const m = /^\s*(\d{1,2}):([0-5]\d)(?::\d{2})?\s*$/.exec(returnTime ?? '')
  const hour = m ? Number(m[1]) : 18
  const minute = m ? Number(m[2]) : 0
  const returnAt = m && hour <= 23 ? kstDate(day, hour, minute) : kstDate(day, 18, 0)
  const open = new Date(returnAt.getTime() - REGULAR_LEAD_MS)
  const dayStart = kstDate(day, 0, 0)
  return open.getTime() < dayStart.getTime() ? dayStart : open
}

/** 대여중 건의 반납정보 등록이 열렸는지. 열림 시각을 알 수 없으면(반납일 없음) 막지 않는다 */
export function isReturnSubmitOpen(
  returnMethod: string | null | undefined,
  endDate: string | null | undefined,
  returnTime: string | null | undefined,
  now: Date = new Date(),
  registerTimer?: ReturnRegisterTimer | null,
): boolean {
  const open = returnSubmitOpenAt(returnMethod, endDate, returnTime, registerTimer)
  return open === null || now.getTime() >= open.getTime()
}

/** 예약 상태까지 반영 — 대여중만 시각 제한, 반납접수(재제출)는 항상 열림 */
export function isReturnSubmitOpenForStatus(
  status: string,
  returnMethod: string | null | undefined,
  endDate: string | null | undefined,
  returnTime: string | null | undefined,
  now: Date = new Date(),
  registerTimer?: ReturnRegisterTimer | null,
): boolean {
  if (status !== 'in_use') return true
  return isReturnSubmitOpen(returnMethod, endDate, returnTime, now, registerTimer)
}
