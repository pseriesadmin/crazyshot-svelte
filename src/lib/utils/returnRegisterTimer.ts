// 반납정보 등록요청 '발송 시간(반납 일시 기준 NN:NN 전)' 규칙 (2026-12-06, Stephen 확정 — 2026-11-13 '반납일 당일 HH:MM'에서 변경) — 화면(푸시알림 설정)·서버(저장 검증·크론)가 같은 규칙을 쓴다. 순수 함수.
// 방문·퀵·무인보관함·배송 반납 고객에게 반납 일시(반납일+반납 시각, 없으면 18:00)의 NN:NN(01:00~24:00 · 10분 단위) 전에 '반납정보 등록요청'(채팅카드+푸시+문자)을 한 번 보낸다.
// 값이 없으면(없음) 그 방식은 보내지 않는다. [반납 접수] 전환 시 발송은 이 타이머와 무관(기존 그대로).
// 옛 형식(반납일 당일 'HH:MM' 문자열 — #825)으로 저장된 값은 '없음'으로 읽는다(다시 지정해야 한다). 저장은 분 단위 숫자(returnBeforeMinutes.ts).

import { isValidBeforeMinutes, parseBeforeTime } from '$lib/utils/returnBeforeMinutes'

export const RETURN_REGISTER_TIMER_KEY = 'return_registration_timer'

export type ReturnRegisterLeg = 'visit' | 'quick' | 'locker' | 'courier'

export const RETURN_REGISTER_LEGS: ReturnRegisterLeg[] = ['visit', 'quick', 'locker', 'courier']

export const RETURN_REGISTER_LEG_LABEL: Record<ReturnRegisterLeg, string> = {
  visit: '방문 반납',
  quick: '퀵서비스 반납',
  locker: '무인보관함 반납',
  courier: '배송 반납',
}

export interface ReturnRegisterTimer {
  /** 반납 일시 기준 앞선 분(60~1440, 10분 단위), 없으면 null(보내지 않음) */
  visit: number | null
  quick: number | null
  locker: number | null
  /** 배송 반납(우체국·택배·크레이지배송·공항 — Migration #885, 2026-12-06) */
  courier: number | null
}

export const EMPTY_RETURN_REGISTER_TIMER: ReturnRegisterTimer = { visit: null, quick: null, locker: null, courier: null }

export function isReturnRegisterLeg(v: unknown): v is ReturnRegisterLeg {
  return v === 'visit' || v === 'quick' || v === 'locker' || v === 'courier'
}

/** 화면 선택 값('', 'NN:NN')을 분으로 검증한다. ''는 null(= 보내지 않음), 형식·범위 오류는 undefined. */
export const parseReturnRegisterTime = parseBeforeTime

/** 저장소(cms_settings.value)에서 읽은 값을 안전하게 해석한다. 형식이 어긋난 칸(옛 'HH:MM' 포함)은 null. */
export function parseReturnRegisterTimer(raw: unknown): ReturnRegisterTimer {
  if (!raw || typeof raw !== 'object') return { ...EMPTY_RETURN_REGISTER_TIMER }
  const r = raw as Record<string, unknown>
  return {
    visit: isValidBeforeMinutes(r.visit) ? r.visit : null,
    quick: isValidBeforeMinutes(r.quick) ? r.quick : null,
    locker: isValidBeforeMinutes(r.locker) ? r.locker : null,
    courier: isValidBeforeMinutes(r.courier) ? r.courier : null,
  }
}
