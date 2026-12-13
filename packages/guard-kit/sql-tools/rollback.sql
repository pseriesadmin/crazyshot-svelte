-- rollback.sql — 보안 관제 키트 DB 제거(되돌리기). 탐지 기록·차단 이력·경보 이력이 모두 지워진다 — 되돌릴 수 없다.
--
-- ⚠ 순서를 지킨다: ① 앱에서 키트 코드를 먼저 내린다(hooks 의 guardHandle 제거 → 배포, 또는 설치기 --uninstall → 배포)
--                 ② 정리 크론(/api/cron/security-cleanup) 등록을 지운다  ③ 그 다음 이 파일을 실행한다.
--    코드가 살아 있는 채로 표를 먼저 지우면: 요청은 통과하지만(fail-open) 3분 뒤 '관제 작동 이상' 알림이 나가고 정리 크론이 매일 오류를 낸다.
-- 일부만 되돌리려면 해당 블록만 실행한다(아래에서 위로: 003 → 002 → 001).

BEGIN;

-- 003 (요청 횟수 제한) -------------------------------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.security_rate_take(text, text, int, int);
DROP TABLE IF EXISTS public.security_rate_limits;
ALTER TABLE IF EXISTS public.security_guard_settings DROP COLUMN IF EXISTS rate_limit_enabled;
-- 003 만 되돌리고 001·002 를 남길 때는 정리 함수를 002 본문으로 복원한다(없어진 표를 지우려다 크론이 실패하지 않게):
--   sql/002_security_alert.sql 의 "CREATE OR REPLACE FUNCTION public.security_events_cleanup" 블록을 다시 실행

-- 002 (긴급 경보) ------------------------------------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.security_alert_recipients();
DROP FUNCTION IF EXISTS public.security_alert_claim(text, text, text, text, text, int, int);
DROP TABLE IF EXISTS public.security_alert_deliveries;
DROP TABLE IF EXISTS public.security_alert_logs;
ALTER TABLE IF EXISTS public.security_guard_settings
  DROP COLUMN IF EXISTS alert_enabled, DROP COLUMN IF EXISTS alert_push, DROP COLUMN IF EXISTS alert_sms, DROP COLUMN IF EXISTS alert_cooldown_minutes;
-- 002 까지만 되돌리고 001 을 남길 때는 정리 함수를 001 본문으로 복원한다:
--   sql/001_security_guard.sql 의 "CREATE OR REPLACE FUNCTION public.security_events_cleanup" 블록을 다시 실행

-- 001 (탐지·차단·설정) -------------------------------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.security_events_cleanup(int);
DROP FUNCTION IF EXISTS public.cms_security_summary(int);
DROP FUNCTION IF EXISTS public.security_recent_score(text, int);
DROP FUNCTION IF EXISTS public.security_unblock_ip(text, uuid);
DROP FUNCTION IF EXISTS public.security_block_ip(text, text, text, int, int, uuid);
DROP TABLE IF EXISTS public.security_guard_settings;
DROP TABLE IF EXISTS public.security_blocked_ips;
DROP TABLE IF EXISTS public.security_events;

COMMIT;
