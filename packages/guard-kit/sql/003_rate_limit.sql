-- 003: 요청 횟수 제한(여러 서버 인스턴스 공통, DB 원자 계수) + 끄기 스위치 — 키트 생성기가 원본 #809(일부)·#901 에서 모은 파일.
--
--   1) security_rate_limits            — (종류, 키 해시, 구간 시작)별 횟수. 키(IP·전화·이메일·사용자 id)는 해시로만 저장한다.
--   2) security_guard_settings.rate_limit_enabled — 기본 켜짐. 끄면 고객 대상 제한을 세지 않고 모두 통과시킨다(사고 대응용).
--   3) security_rate_take              — 한 번 세고 이번 구간 횟수가 한도 이하면 true. 고정 구간(10초~1일).
--        종류 이름이 'pii_view_audit'·'chat_urgent_push'·'csp_report_ip_min' 인 것은 고객을 막는 제한이 아니라 내부 중복 방지라 스위치와 무관하게 항상 센다.
--        호스트가 같은 성격의 내부 중복 방지를 추가하려면 이 세 이름 중 하나를 쓰거나, 새 마이그레이션으로 목록을 넓힌다.
--   4) security_events_cleanup         — 탐지 기록·경보 이력(180일)에 더해 속도 제한 행(2일)도 정리하도록 교체.
--   5) 001 의 시퀀스 2개에서 anon·authenticated 권한 회수.
--   서버(service_role) 전용 — RLS 켜고 정책 0건, anon·authenticated·PUBLIC 권한 없음.
--
-- 적용 순서: 001 → 002 → 003 (스테이징 먼저). 대시보드(cms 그룹)는 rate_limit_enabled 컬럼을 읽고 저장하므로 003 이 반드시 필요하다.
-- 롤백: sql-tools/rollback.sql

-- 1) 속도 제한 표 ----------------------------------------------------------------------------------------------------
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

-- 2)·3) 끄기 스위치 + 계수 함수 -------------------------------------------------------------------------------------
ALTER TABLE public.security_guard_settings ADD COLUMN IF NOT EXISTS rate_limit_enabled boolean NOT NULL DEFAULT true;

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
  IF p_bucket NOT IN ('pii_view_audit', 'chat_urgent_push', 'csp_report_ip_min')
     AND NOT COALESCE((SELECT s.rate_limit_enabled FROM public.security_guard_settings s WHERE s.id = 1), true) THEN
    RETURN true;
  END IF;
  INSERT INTO public.security_rate_limits AS r (bucket, key_hash, window_start, hits)
  VALUES (p_bucket, p_key_hash, v_start, 1)
  ON CONFLICT (bucket, key_hash, window_start) DO UPDATE SET hits = r.hits + 1
  RETURNING r.hits INTO v_hits;
  RETURN v_hits <= GREATEST(1, COALESCE(p_max, 1));
END;
$function$;

REVOKE ALL ON FUNCTION public.security_rate_take(text, text, int, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.security_rate_take(text, text, int, int) TO service_role;

-- 4) 정리 함수 ------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.security_events_cleanup(p_days int) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_n int;
BEGIN
  DELETE FROM public.security_events WHERE created_at < now() - make_interval(days => GREATEST(7, COALESCE(p_days, 30)));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  DELETE FROM public.security_alert_logs WHERE created_at < now() - interval '180 days';
  DELETE FROM public.security_rate_limits WHERE window_start < now() - interval '2 days';
  RETURN v_n;
END;
$function$;

REVOKE ALL ON FUNCTION public.security_events_cleanup(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.security_events_cleanup(int) TO service_role;

-- 5) 시퀀스 권한 회수 -----------------------------------------------------------------------------------------------
REVOKE ALL ON SEQUENCE public.security_events_id_seq, public.security_blocked_ips_id_seq FROM PUBLIC, anon, authenticated;
