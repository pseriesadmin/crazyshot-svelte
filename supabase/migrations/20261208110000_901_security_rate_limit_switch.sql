-- Migration #901 — 횟수 제한 끄기 스위치
--
-- 배경: 관제(접속 검사·자동 차단)와 경보는 CMS 보안관제 화면에서 끌 수 있지만, 횟수 제한(#809 security_rate_take)은 스위치가 없어
--       정상 고객이 한도에 걸리는 사고가 나면 코드를 다시 배포해야 했다. 같은 화면에서 끌 수 있게 한다.
--
--   1) security_guard_settings.rate_limit_enabled — 기본 켜짐(true). 끄면 고객 대상 횟수 제한을 세지 않고 모두 통과시킨다.
--   2) security_rate_take 재정의 — 직전 정본(#809) 본문 그대로 + 스위치가 꺼져 있으면 통과(계수 없음).
--      예외: 아래 3종은 고객을 막는 제한이 아니라 내부 중복 방지라서 스위치와 무관하게 항상 센다(끄면 직원 알림·기록이 폭주한다).
--        pii_view_audit    — 고객정보 열람 감사 기록(직원당 1시간 1건)
--        chat_urgent_push  — 상담 긴급 알림(상담 1건당 10분 1회)
--        csp_report_ip_min — 브라우저 보고 수신(접속지당 1분 20건)
--   스위치를 꺼도 유지되는 것: 관제의 폭주 탐지(별도 스위치)·인증번호 오입력 5회 제한(#861)·내정보 인증번호 3분 재발송 대기·상담 문자 하루 한도(#896).
--   ⚠ 끄면 인증번호 문자 발송 횟수 제한이 함께 풀린다(문자 요금·문자 폭탄 위험) — 사고 대응용으로 잠깐만 끈다.
--
-- 서버(service_role) 전용 유지 — anon·authenticated·PUBLIC 권한 없음. 설정 행을 읽지 못하면(행 없음) 켜진 것으로 본다.
-- 적용 순서: crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh). #807·#808·#809 가 먼저 적용돼 있어야 한다.
--           코드(보안관제 화면이 이 컬럼을 저장)보다 먼저 적용한다 — 나중에 적용하면 방어 설정 저장이 실패한다.
-- 롤백(별도 마이그레이션): security_rate_take 를 #809 본문으로 복원 → ALTER TABLE public.security_guard_settings DROP COLUMN rate_limit_enabled;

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
