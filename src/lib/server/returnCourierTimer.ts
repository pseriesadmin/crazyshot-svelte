/**
 * 반납 안내(택배) '발송 시간' — cms_settings['return_courier_timer'] = { time: 'HH:MM' | null } (2026-12-06, Stephen 지시, Migration #884)
 * 값은 CMS "푸시알림 설정 > 반납 안내(택배)" 행에서 manager 이상이 수정하고, 크론(/api/cron/return-notice)이 읽어 claim_return_notice_targets 의 p_courier_minutes 로 넘긴다.
 * 행이 없으면 기존 동작(반납일 당일 09:00), time 이 null 이면 보내지 않는다.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { DEFAULT_RETURN_COURIER_TIMER, RETURN_COURIER_TIMER_KEY, parseReturnCourierTimer, type ReturnCourierTimer } from '$lib/utils/returnCourierTimer'

export async function getReturnCourierTimer(admin: SupabaseClient): Promise<ReturnCourierTimer> {
  try {
    const { data, error } = await admin.from('cms_settings').select('value').eq('key', RETURN_COURIER_TIMER_KEY).maybeSingle()
    if (error) return { ...DEFAULT_RETURN_COURIER_TIMER } // 조회 실패는 기존 동작(09:00) 유지 — 안내가 통째로 끊기지 않게
    return data ? parseReturnCourierTimer((data as { value?: unknown }).value) : { ...DEFAULT_RETURN_COURIER_TIMER }
  } catch {
    return { ...DEFAULT_RETURN_COURIER_TIMER }
  }
}
