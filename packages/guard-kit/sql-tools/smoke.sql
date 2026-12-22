-- smoke.sql — 보안 관제 키트 DB 동작 시험(스테이징 전용). 마지막에 ROLLBACK 하므로 아무것도 남지 않는다.
--
-- ⚠ 운영 DB 에서 실행하지 않는다. 한 세션(한 트랜잭션)으로 처음부터 끝까지 실행한다 — 중간에 끊으면 ROLLBACK; 을 직접 실행한다.
-- 실패하면 "guard-kit smoke: …" 예외가 나고 트랜잭션은 자동으로 되돌려진다. 끝까지 가면 'guard-kit smoke: 통과' 알림이 나온다.
-- 시험 접속지는 문서용 주소(203.0.113.0/24, RFC 5737)라 실제 사용자와 겹치지 않는다.

BEGIN;

DO $smoke$
DECLARE
  v_ip   text := '203.0.113.250';
  v_n    int;
  v_json jsonb;
  v_was  boolean;
BEGIN
  -- 1) 점수 누적
  INSERT INTO public.security_events (ip_address, category, signature, severity, score) VALUES (v_ip, 'probe', 'smoke_probe', 2, 30), (v_ip, 'injection', 'smoke_inj', 3, 40);
  IF public.security_recent_score(v_ip, 10) <> 70 THEN RAISE EXCEPTION 'guard-kit smoke: 점수 합계가 70 이 아님'; END IF;

  -- 2) 차단 → 같은 접속지의 열린 행은 1개 → 연장 → 해제
  PERFORM public.security_block_ip(v_ip, 'smoke', 'auto', 70, 60, NULL);
  PERFORM public.security_block_ip(v_ip, 'smoke again', 'manual', 10, 0, NULL);
  SELECT count(*) INTO v_n FROM public.security_blocked_ips WHERE ip_address = v_ip AND released_at IS NULL;
  IF v_n <> 1 THEN RAISE EXCEPTION 'guard-kit smoke: 열린 차단 행이 1개가 아님(%)', v_n; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.security_blocked_ips WHERE ip_address = v_ip AND released_at IS NULL AND source = 'manual' AND expires_at IS NULL AND score = 70) THEN
    RAISE EXCEPTION 'guard-kit smoke: 수동·무기한 차단으로 합쳐지지 않음';
  END IF;
  IF public.security_unblock_ip(v_ip, NULL) <> 1 THEN RAISE EXCEPTION 'guard-kit smoke: 해제 건수가 1 이 아님'; END IF;

  -- 3) 집계
  v_json := public.cms_security_summary(1);
  IF (v_json ->> 'total')::int < 2 OR NOT (v_json ? 'top_ips') THEN RAISE EXCEPTION 'guard-kit smoke: 집계 결과가 예상과 다름'; END IF;

  --    쪽 단위 접속지 목록 · 접속지 행위 기록(004)
  v_json := public.cms_security_top_ips(1, 1, 100, 'last_at', true);
  IF (v_json ->> 'total')::int < 1 OR jsonb_array_length(v_json -> 'rows') < 1 THEN RAISE EXCEPTION 'guard-kit smoke: 접속지 목록이 비어 있음'; END IF;
  v_json := public.cms_security_ip_profile(v_ip);
  IF (v_json ->> 'total')::int <> 2 OR (v_json ->> 'score_sum')::int <> 70 OR (v_json ->> 'attack_count')::int <> 2
     OR jsonb_array_length(v_json -> 'events') <> 2 OR jsonb_array_length(v_json -> 'blocks') <> 1 THEN
    RAISE EXCEPTION 'guard-kit smoke: 접속지 행위 기록이 예상과 다름';
  END IF;

  -- 4) 경보 선점 — 같은 키는 재경보 간격 안에 1회
  v_json := public.security_alert_claim('ip:smoke', '203.0.113.*', 'severe_event', 'injection', 'smoke_inj', 60, 1000);
  IF v_json IS NULL OR v_json ->> 'mode' NOT IN ('alert', 'summary') THEN RAISE EXCEPTION 'guard-kit smoke: 첫 경보 선점 실패'; END IF;
  IF v_json ->> 'mode' = 'alert' AND public.security_alert_claim('ip:smoke', '203.0.113.*', 'severe_event', 'injection', 'smoke_inj', 60, 1000) IS NOT NULL THEN
    RAISE EXCEPTION 'guard-kit smoke: 같은 접속지 재경보가 억제되지 않음';
  END IF;

  -- 5) 수신자 함수가 호출되는가(건수만)
  SELECT count(*) INTO v_n FROM public.security_alert_recipients();

  -- 6) 횟수 제한 — 한도 2: 두 번 허용, 세 번째 거절
  SELECT rate_limit_enabled INTO v_was FROM public.security_guard_settings WHERE id = 1;
  UPDATE public.security_guard_settings SET rate_limit_enabled = true WHERE id = 1;
  IF NOT public.security_rate_take('smoke_bucket', 'smoke_key', 3600, 2) OR NOT public.security_rate_take('smoke_bucket', 'smoke_key', 3600, 2) THEN
    RAISE EXCEPTION 'guard-kit smoke: 한도 안의 요청이 거절됨';
  END IF;
  IF public.security_rate_take('smoke_bucket', 'smoke_key', 3600, 2) THEN RAISE EXCEPTION 'guard-kit smoke: 한도 초과가 허용됨'; END IF;
  --    스위치를 끄면 통과, 내부 중복 방지 종류는 스위치와 무관하게 센다
  UPDATE public.security_guard_settings SET rate_limit_enabled = false WHERE id = 1;
  IF NOT public.security_rate_take('smoke_bucket', 'smoke_key', 3600, 2) THEN RAISE EXCEPTION 'guard-kit smoke: 스위치를 껐는데 거절됨'; END IF;
  PERFORM public.security_rate_take('pii_view_audit', 'smoke_key', 3600, 1);
  IF public.security_rate_take('pii_view_audit', 'smoke_key', 3600, 1) THEN RAISE EXCEPTION 'guard-kit smoke: 내부 중복 방지 종류가 스위치에 풀림'; END IF;
  UPDATE public.security_guard_settings SET rate_limit_enabled = v_was WHERE id = 1;

  -- 7) 정리 함수가 오류 없이 도는가
  PERFORM public.security_events_cleanup(30);

  RAISE NOTICE 'guard-kit smoke: 통과 (경보 수신자 %명)', v_n;
END;
$smoke$;

ROLLBACK;
