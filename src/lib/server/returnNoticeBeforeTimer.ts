/**
 * 퀵·무인보관함 반납 안내 '발송 시간' — cms_settings['return_notice_before_timer'] = { quick, locker } (분, 2026-12-06, Migration #888)
 * 값은 CMS "푸시알림 설정 > 퀵 반납 안내 / 무인보관함 반납 안내" 행에서 manager 이상이 수정하고, 크론(/api/cron/return-notice)이 읽어 claim_return_notice_targets 에 넘긴다.
 * 행이 없거나 조회에 실패하면 기존 동작(퀵 3시간 전·무인보관함 1시간 전)을 유지한다.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { DEFAULT_RETURN_NOTICE_BEFORE_TIMER, RETURN_NOTICE_BEFORE_TIMER_KEY, parseReturnNoticeBeforeTimer, type ReturnNoticeBeforeTimer } from '$lib/utils/returnNoticeBeforeTimer'

export async function getReturnNoticeBeforeTimer(admin: SupabaseClient): Promise<ReturnNoticeBeforeTimer> {
  try {
    const { data, error } = await admin.from('cms_settings').select('value').eq('key', RETURN_NOTICE_BEFORE_TIMER_KEY).maybeSingle()
    if (error) return { ...DEFAULT_RETURN_NOTICE_BEFORE_TIMER }
    return data ? parseReturnNoticeBeforeTimer((data as { value?: unknown }).value) : { ...DEFAULT_RETURN_NOTICE_BEFORE_TIMER }
  } catch {
    return { ...DEFAULT_RETURN_NOTICE_BEFORE_TIMER }
  }
}
