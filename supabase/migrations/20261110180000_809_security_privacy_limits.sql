-- Migration 809: 개인정보 보호 보완 — 원자적 속도 제한 · 가입 확인 함수 서버 전용화 · CMS 고객정보 열람 집계 (2026-11-10, Stephen 지시 "기본값대로 진행")
--
-- 내용:
--   1) security_rate_limits + security_rate_take — DB 에서 원자적으로 세는 고정 구간 속도 제한(여러 서버 인스턴스 공통). 키는 해시만 저장(IP·전화·이메일 평문 없음).
--   2) check_email_registered · check_phone_registered — 로그인 없이 직접 부를 수 있던 가입 여부 확인을 서버 전용으로(앱은 /api/auth/check-registered 경유, 속도 제한 적용).
--      ⚠ 배포 순서: 이 REVOKE 는 새 서버 API 를 쓰는 코드가 배포된 "뒤"에 적용한다(먼저 적용하면 옛 가입 화면의 중복 확인이 실패한다).
--   3) cms_pii_view_hits + cms_pii_view_track — CMS 직원의 고객정보 열람을 직원×고객×시간 단위로 집계(어느 직원이 어느 고객을 몇 번 열었는지만 — 열람한 내용 자체는 저장하지 않음, 90일 보관). 열람을 막지 않는다.
--   4) security_guard_settings.pii_view_alert_threshold — 한 직원이 1시간에 연 서로 다른 고객 수가 이 값을 넘으면 '개인정보 접근 의심' 경보(기본 300 — 고객 목록이 한 페이지 30명이라 약 10페이지 분량).
--   5) 감사로그 종류 customer_pii_view 추가(기존 값 전부 유지) · #807 시퀀스 2개의 anon·authenticated 권한 회수 · 정리 함수에 속도 제한(2일)·열람 집계(90일) 정리 추가.
--   서버(service_role) 전용 — RLS 켜고 정책 0건, anon·authenticated·PUBLIC 권한 없음.
--
-- 적용 순서: crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh). #807·#808 이 먼저 적용돼 있어야 한다.
-- 롤백(별도 마이그레이션) — 순서 주의: ① 앱 코드 롤백 ② security_events_cleanup 을 #808 본문으로 복원(표를 먼저 지우면 매일 정리 크론이 오류를 낸다)
--   ③ GRANT EXECUTE ON FUNCTION public.check_email_registered(text), public.check_phone_registered(text) TO anon, authenticated;
--   ④ DROP FUNCTION public.cms_pii_view_track(uuid, uuid[]), public.security_rate_take(text, text, int, int); DROP TABLE public.cms_pii_view_hits, public.security_rate_limits;
--   ⑤ ALTER TABLE public.security_guard_settings DROP COLUMN pii_view_alert_threshold;
--   ⑥ 감사로그 CHECK 를 #807 목록으로 되돌리기 전에 action_type='customer_pii_view' 행이 없는지 확인(있으면 ADD CONSTRAINT 가 실패한다).
-- ⚠ #809 적용 뒤에는 #807 을 다시 실행하지 않는다(감사로그 CHECK 에서 customer_pii_view 가 빠진다).

-- 1) 속도 제한 ---------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.security_rate_limits (
  bucket       text NOT NULL CHECK (char_length(bucket) <= 40),
  key_hash     text NOT NULL CHECK (char_length(key_hash) <= 64),
  window_start timestamptz NOT NULL,
  hits         integer NOT NULL DEFAULT 1,
  PRIMARY KEY (bucket, key_hash, window_start)
);
CREATE INDEX IF NOT EXISTS security_rate_limits_window_idx ON public.security_rate_limits (window_start);
ALTER TABLE public.security_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.security_rate_limits FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.security_rate_limits TO service_role;

-- 한 번 세고, 이번 구간의 횟수가 p_max 이하면 true(허용). 구간은 p_window_seconds 단위 고정 창.
CREATE OR REPLACE FUNCTION public.security_rate_take(p_bucket text, p_key_hash text, p_window_seconds int, p_max int) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_win   int := GREATEST(10, LEAST(COALESCE(p_window_seconds, 60), 86400));
  v_start timestamptz := to_timestamp(floor(extract(epoch FROM now()) / v_win) * v_win);
  v_hits  int;
BEGIN
  IF COALESCE(p_bucket, '') = '' OR COALESCE(p_key_hash, '') = '' OR char_length(p_bucket) > 40 OR char_length(p_key_hash) > 64 THEN
    RAISE EXCEPTION 'invalid_rate_key';
  END IF;
  INSERT INTO public.security_rate_limits AS r (bucket, key_hash, window_start, hits)
  VALUES (p_bucket, p_key_hash, v_start, 1)
  ON CONFLICT (bucket, key_hash, window_start) DO UPDATE SET hits = r.hits + 1
  RETURNING r.hits INTO v_hits;
  RETURN v_hits <= GREATEST(1, COALESCE(p_max, 1));
END;
$function$;

-- 2) 가입 여부 확인 함수는 서버만 부른다 ------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.check_email_registered(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.check_phone_registered(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_email_registered(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.check_phone_registered(text) TO service_role;

-- 3) CMS 고객정보 열람 집계 --------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.cms_pii_view_hits (
  staff_id    uuid NOT NULL,
  customer_id uuid NOT NULL,
  hour_start  timestamptz NOT NULL,
  views       integer NOT NULL DEFAULT 1,
  PRIMARY KEY (staff_id, hour_start, customer_id)
);
CREATE INDEX IF NOT EXISTS cms_pii_view_hits_hour_idx ON public.cms_pii_view_hits (hour_start);
ALTER TABLE public.cms_pii_view_hits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cms_pii_view_hits FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cms_pii_view_hits TO service_role;

-- 열람 기록 후, 그 직원이 이번 시간(정시 단위)에 연 서로 다른 고객 수를 돌려준다. 한 번에 200명까지만 받는다.
CREATE OR REPLACE FUNCTION public.cms_pii_view_track(p_staff uuid, p_customers uuid[]) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_hour timestamptz := date_trunc('hour', now());
  v_n    int;
BEGIN
  IF p_staff IS NULL THEN RAISE EXCEPTION 'invalid_staff'; END IF;
  INSERT INTO public.cms_pii_view_hits AS h (staff_id, customer_id, hour_start)
  SELECT p_staff, c, v_hour
    FROM (SELECT DISTINCT c FROM unnest(COALESCE(p_customers, '{}'::uuid[])) AS t(c) WHERE c IS NOT NULL AND c <> p_staff LIMIT 200) d
  ON CONFLICT (staff_id, hour_start, customer_id) DO UPDATE SET views = h.views + 1;
  SELECT count(*) INTO v_n FROM public.cms_pii_view_hits WHERE staff_id = p_staff AND hour_start = v_hour;
  RETURN v_n;
END;
$function$;

ALTER TABLE public.security_guard_settings
  ADD COLUMN IF NOT EXISTS pii_view_alert_threshold integer NOT NULL DEFAULT 300 CHECK (pii_view_alert_threshold BETWEEN 30 AND 5000);

-- 4) 정리 함수 — 탐지 기록(기본 30일)·경보 이력(180일)에 더해 속도 제한(2일)·열람 집계(90일)도 지운다 -------------------------
CREATE OR REPLACE FUNCTION public.security_events_cleanup(p_days int) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_n int;
BEGIN
  DELETE FROM public.security_events WHERE created_at < now() - make_interval(days => GREATEST(7, COALESCE(p_days, 30)));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  DELETE FROM public.security_alert_logs WHERE created_at < now() - interval '180 days';
  DELETE FROM public.security_rate_limits WHERE window_start < now() - interval '2 days';
  DELETE FROM public.cms_pii_view_hits WHERE hour_start < now() - interval '90 days';
  RETURN v_n;
END;
$function$;

REVOKE ALL ON FUNCTION public.security_rate_take(text, text, int, int) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cms_pii_view_track(uuid, uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_events_cleanup(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.security_rate_take(text, text, int, int) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_pii_view_track(uuid, uuid[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_events_cleanup(int) TO service_role;

-- 5) #807 시퀀스 권한 회수(표 권한이 없어 실위험은 낮았음 — sp6 검수 이월분) ---------------------------------------------
REVOKE ALL ON SEQUENCE public.security_events_id_seq, public.security_blocked_ips_id_seq FROM PUBLIC, anon, authenticated;

-- 감사로그 종류에 고객정보 이상 열람 요약(customer_pii_view) 추가 — 기존 값 전부 유지
ALTER TABLE public.cms_admin_audit_log DROP CONSTRAINT IF EXISTS cms_admin_audit_log_action_type_check;
ALTER TABLE public.cms_admin_audit_log ADD CONSTRAINT cms_admin_audit_log_action_type_check CHECK (action_type = ANY (ARRAY[
  'role_change','create','delete','suspend','menu_permission_change','concurrent_login_change','session_limit_change','name_change',
  'password_recovery_issued','password_recovery_completed','doc_view','crazychat_setting_change','push_message_change','nlsearch_setting_change',
  'login_new_environment','late_fee_confirm','status_revert','security_guard_change','customer_pii_view'
]::text[]));
