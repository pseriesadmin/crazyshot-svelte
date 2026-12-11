-- Migration 807: 보안 관제(외부 AI·자동화 공격 탐지/방어) — 탐지 기록·차단 목록·설정 + 대시보드 집계 (2026-11-10, Stephen 지시)
--
-- 내용:
--   1) security_events        — 탐지 기록(추가 위주). 누가(IP)·언제·무엇(분류·시그니처)·위험 점수. 개인정보·비밀번호·메시지 원문은 저장하지 않는다(채팅 조작 시도는 일치한 패턴 이름만).
--   2) security_blocked_ips   — 차단 목록(자동 임시 차단 + 관리자 수동 차단). 해제는 삭제가 아니라 released_at 기록(이력 보존).
--   3) security_guard_settings — 단일 행 설정(전체 스위치·자동 차단 스위치·임계 점수·집계 구간·차단 시간·예외 IP).
--   4) 서버 전용 함수 — security_block_ip / security_unblock_ip / security_recent_score / cms_security_summary / security_events_cleanup
--   서버(service_role) 전용 — RLS 켜고 정책 0건, anon·authenticated·PUBLIC 권한 없음(새 테이블 GRANT 규칙, 2026-10-30).
--
-- 적용 순서: crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh). 기존 마이그레이션 파일은 수정하지 않는다.
-- 롤백(별도 마이그레이션): DROP FUNCTION public.security_events_cleanup(int), public.cms_security_summary(int), public.security_recent_score(text,int),
--   public.security_unblock_ip(text,uuid), public.security_block_ip(text,text,text,int,int,uuid); DROP TABLE public.security_guard_settings, public.security_blocked_ips, public.security_events;

CREATE TABLE IF NOT EXISTS public.security_events (
  id          bigserial PRIMARY KEY,
  created_at  timestamptz NOT NULL DEFAULT now(),
  ip_address  text NOT NULL CHECK (char_length(ip_address) <= 64),
  category    text NOT NULL CHECK (category IN ('probe','scanner','ai_agent','injection','login_attack','prompt_injection','abuse','blocked')),
  signature   text NOT NULL CHECK (char_length(signature) <= 80),
  severity    smallint NOT NULL DEFAULT 1 CHECK (severity BETWEEN 0 AND 3),
  score       integer NOT NULL DEFAULT 0 CHECK (score BETWEEN 0 AND 1000),
  method      text CHECK (method IS NULL OR char_length(method) <= 10),
  path        text CHECK (path IS NULL OR char_length(path) <= 500),
  user_agent  text CHECK (user_agent IS NULL OR char_length(user_agent) <= 300),
  user_id     uuid,
  detail      jsonb NOT NULL DEFAULT '{}'::jsonb,
  action      text NOT NULL DEFAULT 'observed' CHECK (action IN ('observed','blocked'))
);
CREATE INDEX IF NOT EXISTS security_events_created_idx  ON public.security_events (created_at DESC);
CREATE INDEX IF NOT EXISTS security_events_ip_idx       ON public.security_events (ip_address, created_at DESC);
CREATE INDEX IF NOT EXISTS security_events_category_idx ON public.security_events (category, created_at DESC);

CREATE TABLE IF NOT EXISTS public.security_blocked_ips (
  id          bigserial PRIMARY KEY,
  ip_address  text NOT NULL CHECK (char_length(ip_address) <= 64),
  reason      text CHECK (reason IS NULL OR char_length(reason) <= 200),
  source      text NOT NULL CHECK (source IN ('auto','manual')),
  score       integer NOT NULL DEFAULT 0,
  blocked_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz,                     -- NULL = 해제할 때까지 차단
  blocked_by  uuid,                            -- 수동 차단한 관리자(자동은 NULL)
  released_at timestamptz,
  released_by uuid
);
-- 같은 IP 의 "해제되지 않은" 행은 하나만(만료돼도 released_at 이 비어 있으면 행은 남지만 차단은 expires_at 으로 풀린다 — security_block_ip 가 정리)
CREATE UNIQUE INDEX IF NOT EXISTS security_blocked_ips_open_uq ON public.security_blocked_ips (ip_address) WHERE released_at IS NULL;
CREATE INDEX IF NOT EXISTS security_blocked_ips_blocked_at_idx ON public.security_blocked_ips (blocked_at DESC);

CREATE TABLE IF NOT EXISTS public.security_guard_settings (
  id              smallint PRIMARY KEY CHECK (id = 1),
  enabled         boolean NOT NULL DEFAULT true,
  auto_block      boolean NOT NULL DEFAULT true,
  block_threshold integer NOT NULL DEFAULT 100 CHECK (block_threshold BETWEEN 20 AND 1000),
  window_minutes  integer NOT NULL DEFAULT 10  CHECK (window_minutes BETWEEN 1 AND 120),
  block_minutes   integer NOT NULL DEFAULT 60  CHECK (block_minutes BETWEEN 1 AND 10080),
  allow_ips       text[] NOT NULL DEFAULT '{}'::text[] CHECK (cardinality(allow_ips) <= 100),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid
);
INSERT INTO public.security_guard_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.security_events         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_blocked_ips    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_guard_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.security_events, public.security_blocked_ips, public.security_guard_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.security_events, public.security_blocked_ips, public.security_guard_settings TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.security_events_id_seq, public.security_blocked_ips_id_seq TO service_role;

-- IP 차단(자동·수동 공용). 만료됐지만 풀리지 않은 행은 먼저 정리하고, 이미 차단 중이면 더 늦은 만료 시각·더 높은 점수로 연장한다.
CREATE OR REPLACE FUNCTION public.security_block_ip(
  p_ip text, p_reason text, p_source text, p_score int, p_minutes int, p_by uuid
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_ip text := btrim(COALESCE(p_ip, ''));
  v_expires timestamptz := CASE WHEN p_minutes IS NULL OR p_minutes <= 0 THEN NULL ELSE now() + make_interval(mins => LEAST(p_minutes, 525600)) END;
BEGIN
  IF v_ip = '' OR char_length(v_ip) > 64 THEN RAISE EXCEPTION 'invalid_ip'; END IF;
  IF p_source NOT IN ('auto','manual') THEN RAISE EXCEPTION 'invalid_source'; END IF;

  UPDATE public.security_blocked_ips SET released_at = now()
   WHERE ip_address = v_ip AND released_at IS NULL AND expires_at IS NOT NULL AND expires_at <= now();

  INSERT INTO public.security_blocked_ips (ip_address, reason, source, score, expires_at, blocked_by)
  VALUES (v_ip, left(p_reason, 200), p_source, COALESCE(p_score, 0), v_expires, p_by)
  ON CONFLICT (ip_address) WHERE released_at IS NULL DO UPDATE SET
    score      = GREATEST(public.security_blocked_ips.score, EXCLUDED.score),
    reason     = COALESCE(EXCLUDED.reason, public.security_blocked_ips.reason),
    -- 수동 차단이 자동 차단을 덮어쓰고, 영구(NULL)는 기간 차단보다 우선
    source     = CASE WHEN EXCLUDED.source = 'manual' THEN 'manual' ELSE public.security_blocked_ips.source END,
    blocked_by = COALESCE(EXCLUDED.blocked_by, public.security_blocked_ips.blocked_by),
    expires_at = CASE
                   WHEN public.security_blocked_ips.expires_at IS NULL OR EXCLUDED.expires_at IS NULL THEN NULL
                   ELSE GREATEST(public.security_blocked_ips.expires_at, EXCLUDED.expires_at)
                 END;
END;
$function$;

CREATE OR REPLACE FUNCTION public.security_unblock_ip(p_ip text, p_by uuid) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_n int;
BEGIN
  UPDATE public.security_blocked_ips SET released_at = now(), released_by = p_by
   WHERE ip_address = btrim(COALESCE(p_ip, '')) AND released_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$function$;

-- 최근 N분 위험 점수 합계(자동 차단 판단용)
CREATE OR REPLACE FUNCTION public.security_recent_score(p_ip text, p_minutes int) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(SUM(score), 0)::int FROM public.security_events
   WHERE ip_address = p_ip AND created_at >= now() - make_interval(mins => GREATEST(1, LEAST(COALESCE(p_minutes, 10), 1440)));
$function$;

-- 대시보드 집계(최근 p_hours 시간, 1~720)
CREATE OR REPLACE FUNCTION public.cms_security_summary(p_hours int) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_since timestamptz := now() - make_interval(hours => GREATEST(1, LEAST(COALESCE(p_hours, 24), 720)));
  v_result jsonb;
BEGIN
  SELECT jsonb_build_object(
    'total',        (SELECT count(*) FROM public.security_events WHERE created_at >= v_since),
    'unique_ips',   (SELECT count(DISTINCT ip_address) FROM public.security_events WHERE created_at >= v_since),
    'high_severity',(SELECT count(*) FROM public.security_events WHERE created_at >= v_since AND severity >= 3),
    'active_blocks',(SELECT count(*) FROM public.security_blocked_ips WHERE released_at IS NULL AND (expires_at IS NULL OR expires_at > now())),
    'auto_blocks',  (SELECT count(*) FROM public.security_blocked_ips WHERE source = 'auto' AND blocked_at >= v_since),
    'by_category',  COALESCE((SELECT jsonb_agg(jsonb_build_object('category', category, 'events', n, 'ips', ips) ORDER BY n DESC)
                       FROM (SELECT category, count(*) AS n, count(DISTINCT ip_address) AS ips FROM public.security_events WHERE created_at >= v_since GROUP BY category) c), '[]'::jsonb),
    'top_signatures', COALESCE((SELECT jsonb_agg(jsonb_build_object('signature', signature, 'category', category, 'events', n) ORDER BY n DESC)
                       FROM (SELECT signature, category, count(*) AS n FROM public.security_events WHERE created_at >= v_since GROUP BY signature, category ORDER BY n DESC LIMIT 10) s), '[]'::jsonb),
    'top_ips',      COALESCE((SELECT jsonb_agg(jsonb_build_object('ip', ip_address, 'events', n, 'score', sc, 'last_at', last_at,
                         'categories', cats, 'blocked', EXISTS (SELECT 1 FROM public.security_blocked_ips b WHERE b.ip_address = t.ip_address AND b.released_at IS NULL AND (b.expires_at IS NULL OR b.expires_at > now())))
                       ORDER BY sc DESC)
                       FROM (SELECT ip_address, count(*) AS n, COALESCE(sum(score),0)::int AS sc, max(created_at) AS last_at, array_agg(DISTINCT category) AS cats
                               FROM public.security_events WHERE created_at >= v_since GROUP BY ip_address ORDER BY COALESCE(sum(score),0) DESC LIMIT 15) t), '[]'::jsonb),
    'timeline',     COALESCE((SELECT jsonb_agg(jsonb_build_object('bucket', bucket, 'events', n, 'high', hi) ORDER BY bucket)
                       FROM (SELECT date_trunc('hour', created_at) AS bucket, count(*) AS n, count(*) FILTER (WHERE severity >= 3) AS hi
                               FROM public.security_events WHERE created_at >= v_since GROUP BY 1) tl), '[]'::jsonb)
  ) INTO v_result;
  RETURN v_result;
END;
$function$;

-- 오래된 기록 정리(기본 30일) — 크론이 하루 1회 호출. 차단 이력은 지우지 않는다.
CREATE OR REPLACE FUNCTION public.security_events_cleanup(p_days int) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_n int;
BEGIN
  DELETE FROM public.security_events WHERE created_at < now() - make_interval(days => GREATEST(7, COALESCE(p_days, 30)));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$function$;

REVOKE ALL ON FUNCTION public.security_block_ip(text, text, text, int, int, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_unblock_ip(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_recent_score(text, int) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cms_security_summary(int) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_events_cleanup(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.security_block_ip(text, text, text, int, int, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_unblock_ip(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_recent_score(text, int) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_security_summary(int) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_events_cleanup(int) TO service_role;

-- 감사로그 이벤트에 보안 관제 조작(수동 차단·해제·설정 변경) 추가(기존 값 전부 유지)
ALTER TABLE public.cms_admin_audit_log DROP CONSTRAINT IF EXISTS cms_admin_audit_log_action_type_check;
ALTER TABLE public.cms_admin_audit_log ADD CONSTRAINT cms_admin_audit_log_action_type_check CHECK (action_type = ANY (ARRAY[
  'role_change','create','delete','suspend','menu_permission_change','concurrent_login_change','session_limit_change','name_change',
  'password_recovery_issued','password_recovery_completed','doc_view','crazychat_setting_change','push_message_change','nlsearch_setting_change',
  'login_new_environment','late_fee_confirm','status_revert','security_guard_change'
]::text[]));
