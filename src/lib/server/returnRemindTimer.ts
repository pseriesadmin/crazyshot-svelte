/**
 * 반납 예정 알림 '발송 시간' — cms_settings['return_remind_timer'] = { time: 'HH:MM' | null } (2026-12-06, Stephen 지시)
 * 값은 CMS "푸시알림 설정 > 반납 예정 알림" 행에서 manager 이상이 수정하고, 크론(/api/cron/return-remind)이 읽어 발송한다.
 * 행이 없으면 기존 동작(반납일 당일 09:00), time 이 null 이면 보내지 않는다.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { DEFAULT_RETURN_REMIND_TIMER, RETURN_REMIND_TIMER_KEY, parseReturnRemindTimer, type ReturnRemindTimer } from '$lib/utils/returnRemindTimer'

export async function getReturnRemindTimer(admin: SupabaseClient): Promise<ReturnRemindTimer> {
  try {
    const { data, error } = await admin.from('cms_settings').select('value').eq('key', RETURN_REMIND_TIMER_KEY).maybeSingle()
    if (error) return { ...DEFAULT_RETURN_REMIND_TIMER } // 조회 실패는 기존 동작(09:00) 유지 — 알림이 통째로 끊기지 않게
    return data ? parseReturnRemindTimer((data as { value?: unknown }).value) : { ...DEFAULT_RETURN_REMIND_TIMER }
  } catch {
    return { ...DEFAULT_RETURN_REMIND_TIMER }
  }
}
