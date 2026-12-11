-- Migration 808: 보안 관제 긴급 경보(매니저 이상 전원 푸시+문자) — 경보 이력·전달 결과·중복 억제·수신자 조회 (2026-11-10, Stephen 지시)
--
-- 내용:
--   1) security_guard_settings 에 경보 설정 4개(경보 사용·푸시·문자·같은 접속지 재경보 간격)
--   2) security_alert_logs        — 경보 1건(언제·사유·유형·마스킹된 접속지·수신자 수). 전체 IP·고객정보·메시지 원문은 저장하지 않는다(중복 판정 키는 IP 해시).
--   3) security_alert_deliveries  — 수신자×채널(푸시·문자) 전달 결과. 전화번호는 저장하지 않는다(user_id 만).
--   4) security_alert_claim       — 경보 선점(같은 접속지 N분 1회 + 시간당 상한 초과 시 요약 1회). 잠금으로 여러 서버 인스턴스가 동시에 불러도 1건만 통과.
--   5) security_alert_recipients  — 수신 대상(manager·superadmin, 삭제·정지 계정 제외)과 휴대폰 번호.
--   6) security_events_cleanup    — 오래된 경보 이력(180일)도 함께 정리.
--   서버(service_role) 전용 — RLS 켜고 정책 0건, anon·authenticated·PUBLIC 권한 없음.
--
-- 적용 순서: crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh). #807 이 먼저 적용돼 있어야 한다.
-- 롤백(별도 마이그레이션): DROP FUNCTION public.security_alert_recipients(), public.security_alert_claim(text,text,text,text,text,int,int);
--   DROP TABLE public.security_alert_deliveries, public.security_alert_logs;
--   ALTER TABLE public.security_guard_settings DROP COLUMN alert_enabled, DROP COLUMN alert_push, DROP COLUMN alert_sms, DROP COLUMN alert_cooldown_minutes;
--   security_events_cleanup 은 #807 본문으로 되돌린다 — 순서 주의: 앱 코드 롤백 → cleanup 복원 → 표 DROP(표를 먼저 지우면 매일 정리 크론이 오류를 낸다).

ALTER TABLE public.security_guard_settings
  ADD COLUMN IF NOT EXISTS alert_enabled          boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS alert_push             boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS alert_sms              boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS alert_cooldown_minutes integer NOT NULL DEFAULT 60 CHECK (alert_cooldown_minutes BETWEEN 10 AND 1440);

CREATE TABLE IF NOT EXISTS public.security_alert_logs (
  id              bigserial PRIMARY KEY,
  created_at      timestamptz NOT NULL DEFAULT now(),
  kind            text NOT NULL CHECK (kind IN ('attack','summary','test')),
  reason          text NOT NULL CHECK (char_length(reason) <= 40),          -- severe_event · auto_block · summary · test 등
  category        text CHECK (category IS NULL OR char_length(category) <= 40),
  signature       text CHECK (signature IS NULL OR char_length(signature) <= 80),
  ip_masked       text CHECK (ip_masked IS NULL OR char_length(ip_masked) <= 64),
  dedup_key       text CHECK (dedup_key IS NULL OR char_length(dedup_key) <= 100),
  recipient_count integer NOT NULL DEFAULT 0,
  triggered_by    uuid                                                      -- 시험 발송한 관리자(자동 경보는 NULL)
);
CREATE INDEX IF NOT EXISTS security_alert_logs_created_idx ON public.security_alert_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS security_alert_logs_dedup_idx   ON public.security_alert_logs (dedup_key, created_at DESC);

CREATE TABLE IF NOT EXISTS public.security_alert_deliveries (
  id         bigserial PRIMARY KEY,
  alert_id   bigint NOT NULL REFERENCES public.security_alert_logs(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  user_id    uuid NOT NULL,
  channel    text NOT NULL CHECK (channel IN ('push','sms')),
  status     text NOT NULL CHECK (status IN ('sent','failed','skipped')),
  detail     text CHECK (detail IS NULL OR char_length(detail) <= 120)      -- no_token · no_phone · no_config · channel_off · 오류 요약(번호·키 없음)
);
CREATE INDEX IF NOT EXISTS security_alert_deliveries_alert_idx ON public.security_alert_deliveries (alert_id);

ALTER TABLE public.security_alert_logs       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_alert_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.security_alert_logs, public.security_alert_deliveries FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.security_alert_logs, public.security_alert_deliveries TO service_role;
REVOKE ALL ON SEQUENCE public.security_alert_logs_id_seq, public.security_alert_deliveries_id_seq FROM PUBLIC, anon, authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.security_alert_logs_id_seq, public.security_alert_deliveries_id_seq TO service_role;

-- 경보 선점. 반환: {"mode":"alert"|"summary","alert_id":n} 또는 NULL(이번에는 보내지 않음).
--   같은 dedup_key 가 최근 p_minutes 분 안에 이미 경보됐으면 NULL.
--   최근 1시간 개별 경보가 p_hourly_cap 건 이상이면 개별 대신 요약 1건(1시간 1회)만 통과, 그 뒤는 NULL.
--   경보는 드물다 — 전역 잠금 하나로 "확인 후 기록"을 한 번에 하나씩만 실행한다(여러 인스턴스 동시 호출에도 1건).
CREATE OR REPLACE FUNCTION public.security_alert_claim(
  p_key text, p_ip_masked text, p_reason text, p_category text, p_signature text, p_minutes int, p_hourly_cap int
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_key     text := btrim(COALESCE(p_key, ''));
  v_minutes int  := GREATEST(10, LEAST(COALESCE(p_minutes, 60), 1440));
  v_cap     int  := GREATEST(1, LEAST(COALESCE(p_hourly_cap, 6), 60));
  v_id      bigint;
BEGIN
  IF v_key = '' OR char_length(v_key) > 100 THEN RAISE EXCEPTION 'invalid_key'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('security_alert_claim'));

  IF EXISTS (SELECT 1 FROM public.security_alert_logs
              WHERE dedup_key = v_key AND kind = 'attack' AND created_at > now() - make_interval(mins => v_minutes)) THEN
    RETURN NULL;
  END IF;

  IF (SELECT count(*) FROM public.security_alert_logs WHERE kind = 'attack' AND created_at > now() - interval '1 hour') >= v_cap THEN
    IF EXISTS (SELECT 1 FROM public.security_alert_logs WHERE kind = 'summary' AND created_at > now() - interval '1 hour') THEN
      RETURN NULL;
    END IF;
    INSERT INTO public.security_alert_logs (kind, reason) VALUES ('summary', 'summary') RETURNING id INTO v_id;
    RETURN jsonb_build_object('mode', 'summary', 'alert_id', v_id);
  END IF;

  INSERT INTO public.security_alert_logs (kind, reason, category, signature, ip_masked, dedup_key)
  VALUES ('attack', left(COALESCE(p_reason, 'severe_event'), 40), left(p_category, 40), left(p_signature, 80), left(p_ip_masked, 64), v_key)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('mode', 'alert', 'alert_id', v_id);
END;
$function$;

-- 경보 수신 대상: 매니저 이상 + 삭제되지 않음 + 정지(banned)되지 않음. 번호는 발송에만 쓰고 어디에도 기록하지 않는다.
CREATE OR REPLACE FUNCTION public.security_alert_recipients() RETURNS TABLE (user_id uuid, phone text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT p.id, p.phone
    FROM public.user_profiles p
    JOIN auth.users u ON u.id = p.id
   WHERE p.cms_role IN ('manager', 'superadmin')
     AND p.deleted_at IS NULL
     AND (u.banned_until IS NULL OR u.banned_until <= now())
   ORDER BY p.id;
$function$;

-- 오래된 기록 정리 — 탐지 기록(기본 30일)에 더해 경보 이력(180일)도 지운다. 차단 이력은 지우지 않는다.
CREATE OR REPLACE FUNCTION public.security_events_cleanup(p_days int) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_n int;
BEGIN
  DELETE FROM public.security_events WHERE created_at < now() - make_interval(days => GREATEST(7, COALESCE(p_days, 30)));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  DELETE FROM public.security_alert_logs WHERE created_at < now() - interval '180 days';
  RETURN v_n;
END;
$function$;

REVOKE ALL ON FUNCTION public.security_alert_claim(text, text, text, text, text, int, int) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_alert_recipients() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_events_cleanup(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.security_alert_claim(text, text, text, text, text, int, int) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_alert_recipients() TO service_role;
GRANT EXECUTE ON FUNCTION public.security_events_cleanup(int) TO service_role;
