-- rollback.sql — 보안 관제 키트 DB 제거(되돌리기). 탐지 기록·차단 이력·경보 이력이 모두 지워진다 — 되돌릴 수 없다.
--
-- ⚠ 순서를 지킨다: ① 앱에서 키트 코드를 먼저 내린다(hooks 의 guardHandle 제거 → 배포, 또는 설치기 --uninstall → 배포)
--                 ② 정리 크론(/api/cron/security-cleanup) 등록을 지운다  ③ 그 다음 이 파일을 실행한다.
--    코드가 살아 있는 채로 표를 먼저 지우면: 요청은 통과하지만(fail-open) 3분 뒤 '관제 작동 이상' 알림이 나가고 정리 크론이 매일 오류를 낸다.
-- 일부만 되돌리려면 해당 블록만 실행한다(아래에서 위로: 007 → 006 → 005 → 004 → 003 → 002 → 001).
--    010(필터 칩)만 되돌리려면 맨 아래 주석의 010 블록을 따로 실행한다(다른 블록과 무관 — 표를 지워도 관제는 칩 없이 돈다).
--    008(automated 칸)·009(staff 칸)만 되돌리는 방법은 각 sql 파일 머리말에 있다(009 를 먼저 되돌린다). 005 블록으로 표를 지우면 008 의 칸도 함께 사라진다.
--    ②에는 학습 크론(/api/cron/security-learn)도 포함된다. 005 만 지우면 관제는 그대로 돌고 방문 요약 수집·학습만 멈춘다(함정 주소는 코드 기본값으로 계속 켜짐).

BEGIN;

-- 007 (콘솔 조치 — 접속지 조치·비상 방어·이전 학습으로 되돌리기. 표를 지우면 007 이 더한 칸도 함께 사라진다) ---------------
DROP FUNCTION IF EXISTS public.security_learning_rollback(uuid);
DROP FUNCTION IF EXISTS public.security_emergency_set(integer, uuid);
DROP FUNCTION IF EXISTS public.security_ip_control_release(text, uuid);
DROP FUNCTION IF EXISTS public.security_ip_control_set(text, text, integer, text, uuid);
DROP TABLE IF EXISTS public.security_ip_controls;

-- 005 (함정 스위치·방문 요약·탐지 기록 학습) -------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.security_learning_set_mode(text, text, uuid, boolean); -- 006 (표를 지우면 006 이 더한 칸도 함께 사라진다)
DROP FUNCTION IF EXISTS public.security_learning_cleanup(int, int, int);
DROP FUNCTION IF EXISTS public.security_visit_merge(jsonb);
DROP TABLE IF EXISTS public.security_learn_models;
DROP TABLE IF EXISTS public.security_learn_daily;
DROP TABLE IF EXISTS public.security_visit_summaries;
DROP TABLE IF EXISTS public.security_learning_settings;

-- 004 (대시보드 조회) ---------------------------------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.cms_security_ip_profile(text);
DROP FUNCTION IF EXISTS public.cms_security_top_ips(int, int, int, text, boolean);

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

-- 011 (필터 칩 자가 고도화 — 따로 실행한다. 실행한 뒤 sql/010_filter_chips.sql 을 다시 실행해 함수 4개를 옛 정의로 되돌린다) ----------
-- BEGIN;
-- DROP FUNCTION IF EXISTS public.security_probe_candidates(date, integer, integer, integer), public.security_chip_scores(date, date, integer),
--   public.security_visitor_facts(text[], timestamptz);
-- DROP FUNCTION IF EXISTS public.security_chip_auto_off(uuid, text), public.security_chip_auto_apply(uuid, jsonb),
--   public.security_chip_too_broad(uuid), public.security_probe_merge(jsonb);
-- DROP TABLE IF EXISTS public.security_probe_visitors, public.security_probe_paths, public.security_chip_log;
-- ALTER TABLE IF EXISTS public.security_learning_settings DROP COLUMN IF EXISTS chips_auto;
-- COMMIT;

-- 010 (필터 칩 — 따로 실행한다. 칩과 성적이 모두 지워진다. 011 을 올렸다면 011 블록을 먼저 실행한다) ------------------------------
-- BEGIN;
-- DROP FUNCTION IF EXISTS public.security_chip_cleanup(integer), public.security_chip_stats_merge(jsonb),
--   public.security_chip_set_status(uuid, text, uuid), public.security_chip_create(jsonb, text, integer, text, text, text, uuid);
-- DROP TABLE IF EXISTS public.security_chip_visitors, public.security_chip_stats, public.security_filter_chips;
-- ALTER TABLE IF EXISTS public.security_learning_settings DROP COLUMN IF EXISTS chips_enabled;
-- COMMIT;
