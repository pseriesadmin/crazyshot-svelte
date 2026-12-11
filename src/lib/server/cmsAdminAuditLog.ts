import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * cms_admin_audit_log 신설 대상 이벤트 (Migration #353, Stage 7 / Q8 확정).
 */
export type CmsAdminAuditActionType =
  | 'role_change'
  | 'create'
  | 'delete'
  | 'suspend'
  | 'menu_permission_change'
  | 'concurrent_login_change'
  | 'session_limit_change'
  | 'name_change'
  | 'password_recovery_issued'
  | 'password_recovery_completed'
  | 'crazychat_setting_change' // 크레이지챗 스위치·허용 분류 변경(Migration #668)
  | 'nlsearch_setting_change' // 검색 튜닝 파라미터 변경(Migration #690)
  | 'push_message_change' // 푸시·문자 안내문장 편집(Migration #689)
  | 'login_new_environment' // 처음 보는 접속지+브라우저에서 관리자 로그인 성공(Migration #762)
  | 'late_fee_confirm' // 관리자 연체료 결제 확인(Migration #789) — 금액이 걸린 수동 처리
  | 'security_guard_change' // 보안 관제 수동 차단·해제·설정 변경(Migration #807)
  | 'customer_pii_view' // 고객정보 대량 열람 요약(Migration #809) — 한 직원이 1시간에 연 고객 수가 기준을 넘어 경보가 나간 때 1건
  | 'status_revert' // 대여 단계 되돌리기(Migration #799) — 반납중→대여중 등, 사유 포함
  | 'doc_view' // 고객 본인증명·외국인증명 서류 열람(서명 URL 발급) — DB CHECK 확장은 서류 비공개 전환 마이그레이션(B2)에서 함께 적용

export interface CmsAdminAuditLogEntry {
  actorId: string | null
  actionType: CmsAdminAuditActionType
  targetUserId: string | null
  beforeValue?: Record<string, unknown> | null
  afterValue?: Record<string, unknown> | null
}

/**
 * cms_admin_audit_log INSERT — fail-soft(감사로그 기록 실패가 실제 관리 액션 실패로
 * 이어지면 안 됨, cms_login_logs와 동일 원칙). append-only 전용 — UPDATE/DELETE 없음.
 */
export async function insertCmsAdminAuditLog(
  admin: SupabaseClient,
  entry: CmsAdminAuditLogEntry
): Promise<void> {
  try {
    // supabase-js의 insert는 예외를 던지지 않고 { error }를 반환한다 — 제약 위반 등 실패가 흔적 없이 사라지지 않도록 로그를 남긴다
    const { error } = await admin.from('cms_admin_audit_log').insert({
      user_id: entry.actorId,
      action_type: entry.actionType,
      target_user_id: entry.targetUserId,
      before_value: entry.beforeValue ?? null,
      after_value: entry.afterValue ?? null,
    })
    if (error) console.error(`[cmsAdminAuditLog] ${entry.actionType} 기록 실패:`, error.message)
  } catch {
    // 감사로그 실패는 무시 — 관리 액션 자체는 이미 성공한 상태를 되돌리지 않는다.
  }
}

/**
 * cms_admin_audit_log INSERT — 성공 여부를 돌려주는 엄격 변형(2026-10-23).
 * 기록이 반드시 따라야 하는 위험 작업(예: 고객 계정 인수가 가능한 비밀번호 설정 링크 발급)에서 쓴다 —
 * false면 호출부가 그 작업의 결과(링크 등)를 돌려주지 않아야 한다(fail-closed). 예외를 던지지 않는다.
 */
export async function insertCmsAdminAuditLogStrict(
  admin: SupabaseClient,
  entry: CmsAdminAuditLogEntry
): Promise<boolean> {
  try {
    const { error } = await admin.from('cms_admin_audit_log').insert({
      user_id: entry.actorId,
      action_type: entry.actionType,
      target_user_id: entry.targetUserId,
      before_value: entry.beforeValue ?? null,
      after_value: entry.afterValue ?? null,
    })
    if (error) {
      console.error(`[cmsAdminAuditLog] ${entry.actionType} 기록 실패:`, error.message)
      return false
    }
    return true
  } catch {
    return false
  }
}
