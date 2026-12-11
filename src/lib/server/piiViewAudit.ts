// piiViewAudit.ts — CMS 직원의 고객정보 열람 집계 + 이상 열람 경보 (보안 관제 2차 B3, Migration #809)
//
// 목적: 관리자 계정이 탈취되거나 내부에서 고객 목록을 대량으로 훑어 가는 상황을 "기록 없이" 지나치지 않게 한다.
// 방식: 화면에 내려보낸 고객(연락처·이메일 포함)을 직원×고객×시간 단위로 세고(DB), 한 직원이 1시간에 본 서로 다른 고객 수가
//       기준(security_guard_settings.pii_view_alert_threshold, 기본 300)을 넘으면 매니저 이상 전원에게 경보 + 감사로그 요약 1건.
// 원칙: 열람을 막지 않는다(2026-11-10 Stephen 확정 — 배송 담당 등 업무상 필요) · 실패해도 화면을 막지 않는다(fail-soft) ·
//       경보 본문에 고객정보·직원 이름을 넣지 않는다(누가인지는 관제 화면의 감사로그에서 확인).
import type { SupabaseClient } from '@supabase/supabase-js'
import { runInBackground } from '$lib/server/contractArchive/archiveNow'
import { insertCmsAdminAuditLog } from '$lib/server/cmsAdminAuditLog'
import { guardAlerter } from '$lib/server/guard/instance'
import { takeRate } from '$lib/server/guard/rateLimit'

const DEFAULT_THRESHOLD = 300
const THRESHOLD_TTL_MS = 60_000
let cachedThreshold = DEFAULT_THRESHOLD
let cachedAt = 0

async function loadThreshold(admin: SupabaseClient): Promise<number> {
  if (cachedAt > 0 && Date.now() - cachedAt < THRESHOLD_TTL_MS) return cachedThreshold
  cachedAt = Date.now()
  const { data, error } = await admin.from('security_guard_settings').select('pii_view_alert_threshold').eq('id', 1).maybeSingle()
  const v = (data as { pii_view_alert_threshold?: number } | null)?.pii_view_alert_threshold
  cachedThreshold = !error && typeof v === 'number' ? v : DEFAULT_THRESHOLD
  return cachedThreshold
}

export interface PiiViewDeps {
  notice: typeof guardAlerter.notice
  audit: typeof insertCmsAdminAuditLog
}

/** 집계 + 기준 초과 시 경보. 돌려주는 값은 시험·진단용(이번 시간에 본 서로 다른 고객 수, 실패면 null) */
export async function trackCustomerPiiView(
  admin: SupabaseClient,
  staffId: string,
  customerIds: string[],
  source: string,
  deps: PiiViewDeps = { notice: (n) => guardAlerter.notice(n), audit: insertCmsAdminAuditLog },
): Promise<number | null> {
  try {
    const ids = [...new Set(customerIds.filter(Boolean))]
    if (!staffId || ids.length === 0) return null
    const { data, error } = await admin.rpc('cms_pii_view_track', { p_staff: staffId, p_customers: ids })
    if (error) {
      console.error('[pii-view] 집계 실패(무시):', error.message)
      return null
    }
    const distinct = typeof data === 'number' ? data : 0
    const threshold = await loadThreshold(admin)
    if (distinct > threshold) {
      // 요약 감사 행은 경보 발송 여부와 무관하게 직원×시간당 1건 남긴다(경보가 꺼져 있거나 다른 경보에 밀려 억제돼도 흔적은 남게)
      if (await takeRate(admin, { bucket: 'pii_view_audit', key: staffId, windowSeconds: 3600, max: 1 })) {
        await deps.audit(admin, { actorId: staffId, actionType: 'customer_pii_view', targetUserId: null, afterValue: { distinct_customers: distinct, threshold, source, window: '1h' } })
      }
      await deps.notice({
        subject: staffId,
        reason: 'pii_access',
        pushTitle: '[보안 경보] 고객정보 대량 열람',
        pushBody: `관리자 계정 하나가 1시간에 고객 ${distinct}명의 정보를 열람했습니다`,
        smsText: '[크레이지샷] 보안경보: 고객정보 대량 열람 감지. CMS 보안관제 확인',
      })
    }
    return distinct
  } catch (err) {
    console.error('[pii-view] 오류(무시):', err instanceof Error ? err.message : 'unknown')
    return null
  }
}

/** 화면 로더용 — 응답을 붙잡지 않고 뒤에서 집계한다(응답 후 실행을 보장할 수 없는 환경에서는 그 자리에서 기다린다) */
export async function trackCustomerPiiViewInBackground(admin: SupabaseClient, staffId: string, customerIds: string[], source: string): Promise<void> {
  if (!runInBackground(() => trackCustomerPiiView(admin, staffId, customerIds, source))) await trackCustomerPiiView(admin, staffId, customerIds, source)
}
