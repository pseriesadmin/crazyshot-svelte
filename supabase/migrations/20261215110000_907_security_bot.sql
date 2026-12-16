-- Migration #907 — 보안봇(정기 점검 + 조치 제안) (2026-12-15, Stephen 지시 "정기적으로 점검하는 보안 탐지 및 통합 관리봇", 권한 = 제안만)
--
-- 내용:
--   1) security_bot_settings  — 단일 행: 사용 스위치 · 위험 결과 긴급 알림 스위치(기본 꺼짐 — 실제 문자가 나간다) · 정상으로 확인한 기준(baseline)
--   2) security_bot_runs      — 점검 1회 = 1행(시각·계기·결과 수·다음 점검이 비교할 숫자). 이름·전화번호·메시지 원문은 저장하지 않는다.
--   3) security_bot_findings  — 점검 결과와 조치 제안. 봇은 제안만 하고, 실행은 마스터가 화면에서 승인한 뒤 서버 코드가 한다.
--   4) security_bot_snapshot(area)  — 점검 자료 수집(읽기 전용). area = db · traffic · service · guard
--   5) security_bot_start_run / security_bot_finish_run — 동시 실행 방지 · 결과 반영(사라진 문제는 자동 해결 처리)
--   6) security_bot_claim / security_bot_settle — 승인·무시 선점(두 사람이 동시에 눌러도 한 번만) · 실행 결과 기록
--   서버(service_role) 전용 — RLS 켜고 정책 0건, anon·authenticated·PUBLIC 권한 없음. 기존 표·함수는 바꾸지 않는다.
--
-- 적용 순서: crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh) → 코드 배포. #807·#808·#809·#901 이 먼저 적용돼 있어야 한다.
--           코드가 먼저 나가면 보안봇 구역만 숨고 나머지 보안관제 화면은 그대로 동작한다.
-- 롤백(별도 마이그레이션, 코드 롤백 뒤): DROP FUNCTION public.security_bot_settle(bigint,boolean,text), public.security_bot_claim(bigint,text,uuid),
--   public.security_bot_finish_run(bigint,jsonb,jsonb,text[],jsonb), public.security_bot_start_run(text,uuid), public.security_bot_snapshot(text);
--   DROP TABLE public.security_bot_findings, public.security_bot_runs, public.security_bot_settings;

CREATE TABLE IF NOT EXISTS public.security_bot_settings (
  id            smallint PRIMARY KEY CHECK (id = 1),
  enabled       boolean NOT NULL DEFAULT true,
  alert_enabled boolean NOT NULL DEFAULT false,
  baseline      jsonb,                             -- {"definer_public":[…],"public_buckets":[…],"cron_jobs":[…]} — 공개 함수·저장소는 마스터가 승인한 것만, 예약작업은 점검이 채운다
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid
);
INSERT INTO public.security_bot_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.security_bot_runs (
  id            bigserial PRIMARY KEY,
  started_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz,
  trigger       text NOT NULL CHECK (trigger IN ('cron','manual')),
  triggered_by  uuid,
  status        text NOT NULL DEFAULT 'running' CHECK (status IN ('running','ok','partial','failed')),
  failed_areas  text[] NOT NULL DEFAULT '{}'::text[],
  open_count    integer NOT NULL DEFAULT 0,
  new_count     integer NOT NULL DEFAULT 0,
  metrics       jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE UNIQUE INDEX IF NOT EXISTS security_bot_runs_running_uq ON public.security_bot_runs ((true)) WHERE status = 'running';
CREATE INDEX IF NOT EXISTS security_bot_runs_started_idx ON public.security_bot_runs (started_at DESC);

CREATE TABLE IF NOT EXISTS public.security_bot_findings (
  id            bigserial PRIMARY KEY,
  fingerprint   text NOT NULL CHECK (char_length(fingerprint) BETWEEN 1 AND 160),
  area          text NOT NULL CHECK (area IN ('db','traffic','service','guard')),
  severity      smallint NOT NULL CHECK (severity BETWEEN 1 AND 3),
  title         text NOT NULL CHECK (char_length(title) <= 120),
  detail        text NOT NULL DEFAULT '' CHECK (char_length(detail) <= 1000),
  action        jsonb,                             -- 승인하면 실행할 조치({"type":…}). NULL = 화면에서 실행할 수 없는 결과(개발 조치 필요)
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open','executing','executed','dismissed','resolved')),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  seen_count    integer NOT NULL DEFAULT 1,
  decided_at    timestamptz,
  decided_by    uuid,
  error         text CHECK (error IS NULL OR char_length(error) <= 200)
);
CREATE UNIQUE INDEX IF NOT EXISTS security_bot_findings_live_uq ON public.security_bot_findings (fingerprint) WHERE status IN ('open','executing');
CREATE INDEX IF NOT EXISTS security_bot_findings_status_idx ON public.security_bot_findings (status, severity DESC, last_seen_at DESC);

ALTER TABLE public.security_bot_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_bot_runs     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_bot_findings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.security_bot_settings, public.security_bot_runs, public.security_bot_findings FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.security_bot_settings, public.security_bot_runs, public.security_bot_findings TO service_role;
REVOKE ALL ON SEQUENCE public.security_bot_runs_id_seq, public.security_bot_findings_id_seq FROM PUBLIC, anon, authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.security_bot_runs_id_seq, public.security_bot_findings_id_seq TO service_role;

-- 점검 자료 수집 — 읽기 전용. 개수·이름(표·함수·작업)만 돌려주고 고객 정보는 돌려주지 않는다(guard 의 접속지는 이미 관제 화면에 보이는 값).
CREATE OR REPLACE FUNCTION public.security_bot_snapshot(p_area text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v jsonb;
  -- 서버만 읽어야 하는 표 — 행 보호가 꺼지거나 손님·회원용 정책이 생기면 바로 위험
  c_secret text[] := ARRAY['phone_otps','password_reset_otps','legacy_claim_otps','admin_invite_tokens','admin_password_recovery_tokens',
    'reservation_frontdoor_passwords','reservation_return_submissions','contract_signature_evidence','contract_final_documents','contract_final_document_seals',
    'cms_login_logs','cms_admin_audit_log','security_events','security_blocked_ips','security_guard_settings','security_alert_logs','security_rate_limits',
    'security_bot_settings','security_bot_runs','security_bot_findings'];
BEGIN
  IF p_area = 'db' THEN
    SELECT jsonb_build_object(
      'rls_off', COALESCE((SELECT jsonb_agg(c.relname ORDER BY c.relname) FROM pg_class c
                  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p') AND NOT c.relrowsecurity), '[]'::jsonb),
      'anon_write', COALESCE((SELECT jsonb_agg(c.relname ORDER BY c.relname) FROM pg_class c
                  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p') AND has_table_privilege('anon', c.oid, 'INSERT,UPDATE,DELETE')
                    AND EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname AND p.cmd <> 'SELECT'
                                  AND p.roles && ARRAY['anon','public']::name[] AND COALESCE(p.qual, 'true') = 'true' AND COALESCE(p.with_check, 'true') = 'true')), '[]'::jsonb),
      'open_write_policies', COALESCE((SELECT jsonb_agg(p.tablename || '.' || p.policyname ORDER BY p.tablename, p.policyname) FROM pg_policies p
                  WHERE p.schemaname = 'public' AND p.cmd <> 'SELECT' AND p.roles && ARRAY['anon','authenticated','public']::name[]
                    AND COALESCE(p.qual, 'true') = 'true' AND COALESCE(p.with_check, 'true') = 'true'), '[]'::jsonb),
      'secret_exposed', COALESCE((SELECT jsonb_agg(c.relname ORDER BY c.relname) FROM pg_class c
                  WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY (c_secret)
                    AND (has_table_privilege('anon', c.oid, 'SELECT') OR has_table_privilege('authenticated', c.oid, 'SELECT'))
                    AND (NOT c.relrowsecurity OR EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname
                          AND p.roles && ARRAY['anon','authenticated','public']::name[] AND p.cmd IN ('SELECT','ALL') AND COALESCE(p.qual, 'true') = 'true'))), '[]'::jsonb),
      'role_column_writable', has_column_privilege('authenticated', 'public.user_profiles', 'cms_role', 'INSERT,UPDATE') OR has_column_privilege('anon', 'public.user_profiles', 'cms_role', 'INSERT,UPDATE'),
      'role_trigger_on', EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.user_profiles'::regclass AND tgname = 'trg_user_profiles_guard_cms_role' AND tgenabled IN ('O','A')),
      'definer_public', COALESCE((SELECT jsonb_agg(DISTINCT p.proname ORDER BY p.proname) FROM pg_proc p
                  WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND has_function_privilege('anon', p.oid, 'EXECUTE')), '[]'::jsonb),
      'definer_no_path', COALESCE((SELECT jsonb_agg(DISTINCT p.proname ORDER BY p.proname) FROM pg_proc p
                  WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
                    AND NOT EXISTS (SELECT 1 FROM unnest(p.proconfig) x WHERE x LIKE 'search_path=%')), '[]'::jsonb),
      'public_buckets', COALESCE((SELECT jsonb_agg(b.id ORDER BY b.id) FROM storage.buckets b WHERE b.public), '[]'::jsonb)
    ) INTO v;

  ELSIF p_area = 'traffic' THEN
    -- 누적 값이라 앞 점검과의 차이로 판단한다(TS)
    SELECT jsonb_build_object('tables', COALESCE(jsonb_object_agg(t.relname, jsonb_build_object('r', t.reads, 'w', t.writes, 'q', t.seq_scan, 'n', t.n_live_tup)), '{}'::jsonb))
      INTO v
      FROM (SELECT s.relname, s.seq_tup_read + COALESCE(s.idx_tup_fetch, 0) AS reads, s.n_tup_ins + s.n_tup_upd + s.n_tup_del AS writes, s.seq_scan, s.n_live_tup
              FROM pg_stat_user_tables s WHERE s.schemaname = 'public'
             ORDER BY s.seq_tup_read + COALESCE(s.idx_tup_fetch, 0) + (s.n_tup_ins + s.n_tup_upd + s.n_tup_del) * 100 DESC LIMIT 60) t;

  ELSIF p_area = 'service' THEN
    -- 최근 1시간 건수 — 평소(앞 점검들)와 비교한다
    SELECT jsonb_build_object(
      'anon_signups',   (SELECT count(*) FROM auth.users u WHERE u.created_at > now() - interval '1 hour' AND u.is_anonymous),
      'signups',        (SELECT count(*) FROM auth.users u WHERE u.created_at > now() - interval '1 hour' AND NOT COALESCE(u.is_anonymous, false)),
      'otp_sent',       (SELECT count(*) FROM public.phone_otps WHERE created_at > now() - interval '1 hour')
                      + (SELECT count(*) FROM public.password_reset_otps WHERE created_at > now() - interval '1 hour')
                      + (SELECT count(*) FROM public.legacy_claim_otps WHERE created_at > now() - interval '1 hour'),
      'holds',          (SELECT count(*) FROM public.rental_reservations WHERE created_at > now() - interval '1 hour'),
      'chat_messages',  (SELECT count(*) FROM public.chat_messages WHERE created_at > now() - interval '1 hour' AND sender_type::text = 'user'),
      'payments_failed',(SELECT count(*) FROM public.payment_transactions WHERE updated_at > now() - interval '1 hour' AND (lower(status) LIKE '%fail%' OR lower(status) LIKE '%abort%' OR refund_failed_at > now() - interval '1 hour')),
      'webhooks_stuck', (SELECT count(*) FROM public.raw_webhook_logs WHERE received_at < now() - interval '1 hour' AND received_at > now() - interval '3 days' AND NOT COALESCE(processed, false)),
      'pii_views_max',  COALESCE((SELECT max(n) FROM (SELECT count(DISTINCT customer_id) AS n FROM public.cms_pii_view_hits WHERE hour_start > now() - interval '2 hours' GROUP BY staff_id, hour_start) x), 0),
      'pii_threshold',  COALESCE((SELECT pii_view_alert_threshold FROM public.security_guard_settings WHERE id = 1), 300)
    ) INTO v;

  ELSIF p_area = 'guard' THEN
    SELECT jsonb_build_object(
      'settings', (SELECT jsonb_build_object('enabled', s.enabled, 'auto_block', s.auto_block, 'rate_limit', s.rate_limit_enabled, 'alert', s.alert_enabled AND (s.alert_push OR s.alert_sms),
                     'threshold', s.block_threshold, 'window', s.window_minutes) FROM public.security_guard_settings s WHERE s.id = 1),
      'recipients',     (SELECT count(*) FROM public.security_alert_recipients()),
      'events_1h',      (SELECT count(*) FROM public.security_events WHERE created_at > now() - interval '1 hour'),
      'severe_ips_1h',  (SELECT count(DISTINCT ip_address) FROM public.security_events WHERE created_at > now() - interval '1 hour' AND severity >= 3),
      'oldest_event_days', COALESCE((SELECT extract(day FROM now() - min(created_at))::int FROM public.security_events), 0),
      -- 24시간 합산 점수가 높은데 차단되지 않은 접속지(자동 차단은 짧은 구간만 합산하므로 천천히 두드리는 공격이 남는다)
      'slow_attackers', COALESCE((SELECT jsonb_agg(jsonb_build_object('ip', t.ip_address, 'score', t.sc, 'events', t.n) ORDER BY t.sc DESC) FROM (
          SELECT e.ip_address, sum(e.score)::int AS sc, count(*)::int AS n FROM public.security_events e
           WHERE e.created_at > now() - interval '24 hours' AND e.severity >= 2
             AND NOT EXISTS (SELECT 1 FROM public.security_blocked_ips b WHERE b.ip_address = e.ip_address AND (b.released_at IS NULL OR b.released_by IS NOT NULL)
                               AND (b.expires_at IS NULL OR b.expires_at > now() - interval '24 hours'))
           GROUP BY e.ip_address ORDER BY sum(e.score) DESC LIMIT 20) t), '[]'::jsonb),
      -- 14일 동안 자동 차단이 되풀이된 접속지
      'repeat_blocked', COALESCE((SELECT jsonb_agg(jsonb_build_object('ip', t.ip_address, 'times', t.n) ORDER BY t.n DESC) FROM (
          SELECT b.ip_address, count(*)::int AS n FROM public.security_blocked_ips b
           WHERE b.source = 'auto' AND b.blocked_at > now() - interval '14 days'
             AND NOT EXISTS (SELECT 1 FROM public.security_blocked_ips c WHERE c.ip_address = b.ip_address AND c.released_at IS NULL AND (c.expires_at IS NULL OR c.expires_at > now() + interval '1 day'))
           GROUP BY b.ip_address HAVING count(*) >= 3 ORDER BY count(*) DESC LIMIT 20) t), '[]'::jsonb),
      'active_blocks', COALESCE((SELECT jsonb_agg(b.ip_address) FROM (SELECT ip_address FROM public.security_blocked_ips
          WHERE released_at IS NULL AND (expires_at IS NULL OR expires_at > now()) ORDER BY blocked_at DESC LIMIT 500) b), '[]'::jsonb),
      'cron_jobs',   COALESCE((SELECT jsonb_agg(j.jobname ORDER BY j.jobname) FROM cron.job j WHERE j.active AND j.jobname IS NOT NULL), '[]'::jsonb),
      'cron_failed', COALESCE((SELECT jsonb_object_agg(t.jobname, t.n) FROM (SELECT j.jobname, count(*)::int AS n FROM cron.job_run_details d JOIN cron.job j ON j.jobid = d.jobid
          WHERE d.start_time > now() - interval '24 hours' AND d.status = 'failed' AND j.jobname IS NOT NULL GROUP BY j.jobname) t), '{}'::jsonb)
    ) INTO v;
  ELSE
    RAISE EXCEPTION 'invalid_area';
  END IF;
  RETURN v;
END;
$function$;

-- 점검 시작 — 이미 도는 점검이 있으면 NULL. 10분 넘게 끝나지 않은 점검은 중단된 것으로 보고 실패 처리한다.
CREATE OR REPLACE FUNCTION public.security_bot_start_run(p_trigger text, p_by uuid) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_id bigint;
BEGIN
  UPDATE public.security_bot_runs SET status = 'failed', finished_at = now() WHERE status = 'running' AND started_at < now() - interval '10 minutes';
  INSERT INTO public.security_bot_runs (trigger, triggered_by) VALUES (p_trigger, p_by)
  ON CONFLICT ((true)) WHERE status = 'running' DO NOTHING
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$function$;

-- 점검 결과 반영. p_findings = [{fingerprint,area,severity,title,detail,action}], p_failed = 자료를 읽지 못한 영역(그 영역의 기존 결과는 건드리지 않는다).
-- 반환: {"open":n,"new":n,"new_severe":[제목…]}
CREATE OR REPLACE FUNCTION public.security_bot_finish_run(p_run bigint, p_findings jsonb, p_metrics jsonb, p_failed text[], p_baseline jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  f        jsonb;
  v_new    int := 0;
  v_open   int;
  v_severe jsonb := '[]'::jsonb;
  v_failed text[] := COALESCE(p_failed, '{}'::text[]);
BEGIN
  PERFORM 1 FROM public.security_bot_runs WHERE id = p_run AND status = 'running' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'run_not_running'; END IF;

  -- 실행 도중 끊긴 승인은 다시 열린 상태로
  UPDATE public.security_bot_findings SET status = 'open', error = '실행이 중간에 끊겼습니다.' WHERE status = 'executing' AND decided_at < now() - interval '10 minutes';

  FOR f IN SELECT value FROM jsonb_array_elements(COALESCE(p_findings, '[]'::jsonb)) LOOP
    UPDATE public.security_bot_findings SET last_seen_at = now(), seen_count = seen_count + 1,
        severity = (f->>'severity')::smallint, title = left(f->>'title', 120), detail = left(COALESCE(f->>'detail', ''), 1000), action = NULLIF(f->'action', 'null'::jsonb)
     WHERE fingerprint = f->>'fingerprint' AND status = 'open';
    CONTINUE WHEN FOUND;
    -- 실행 중이거나, 7일 안에 무시했거나, 방금(1시간 안) 실행한 같은 결과는 다시 올리지 않는다
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.security_bot_findings x WHERE x.fingerprint = f->>'fingerprint'
      AND (x.status = 'executing' OR (x.status = 'dismissed' AND x.decided_at > now() - interval '7 days') OR (x.status = 'executed' AND x.decided_at > now() - interval '1 hour')));
    INSERT INTO public.security_bot_findings (fingerprint, area, severity, title, detail, action)
    VALUES (f->>'fingerprint', f->>'area', (f->>'severity')::smallint, left(f->>'title', 120), left(COALESCE(f->>'detail', ''), 1000), NULLIF(f->'action', 'null'::jsonb));
    v_new := v_new + 1;
    IF (f->>'severity')::int >= 3 THEN v_severe := v_severe || jsonb_build_array(left(f->>'title', 120)); END IF;
  END LOOP;

  -- 이번에 보이지 않은 결과는 해결된 것으로(읽지 못한 영역 제외)
  UPDATE public.security_bot_findings SET status = 'resolved', decided_at = now()
   WHERE status = 'open' AND NOT (area = ANY (v_failed))
     AND fingerprint NOT IN (SELECT value->>'fingerprint' FROM jsonb_array_elements(COALESCE(p_findings, '[]'::jsonb)));

  IF p_baseline IS NOT NULL THEN
    UPDATE public.security_bot_settings SET baseline = COALESCE(baseline, '{}'::jsonb) || p_baseline WHERE id = 1; -- 넘어온 항목만 바꾼다
  END IF;

  SELECT count(*) INTO v_open FROM public.security_bot_findings WHERE status IN ('open','executing');
  UPDATE public.security_bot_runs SET finished_at = now(), status = CASE WHEN cardinality(v_failed) = 0 THEN 'ok' WHEN cardinality(v_failed) >= 4 THEN 'failed' ELSE 'partial' END,
      failed_areas = v_failed, open_count = v_open, new_count = v_new, metrics = COALESCE(p_metrics, '{}'::jsonb) WHERE id = p_run;

  -- 보관: 점검 이력 90일, 끝난 결과 90일(접속지가 든 결과는 탐지 기록과 같은 14일)
  DELETE FROM public.security_bot_runs WHERE started_at < now() - interval '90 days';
  DELETE FROM public.security_bot_findings WHERE status IN ('executed','dismissed','resolved')
     AND (decided_at < now() - interval '90 days' OR (action ? 'ip' AND decided_at < now() - interval '14 days'));
  RETURN jsonb_build_object('open', v_open, 'new', v_new, 'new_severe', v_severe);
END;
$function$;

-- 승인(approve)·무시(dismiss) 선점. 열려 있는 결과만 받으며, 이미 처리됐으면 NULL.
CREATE OR REPLACE FUNCTION public.security_bot_claim(p_id bigint, p_decision text, p_by uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v jsonb;
BEGIN
  IF p_by IS NULL OR p_decision NOT IN ('approve','dismiss') THEN RAISE EXCEPTION 'invalid_decision'; END IF;
  UPDATE public.security_bot_findings SET status = CASE WHEN p_decision = 'approve' THEN 'executing' ELSE 'dismissed' END, decided_at = now(), decided_by = p_by, error = NULL
   WHERE id = p_id AND status = 'open' AND (p_decision = 'dismiss' OR action IS NOT NULL)
  RETURNING jsonb_build_object('id', id, 'title', title, 'action', action) INTO v;
  RETURN v;
END;
$function$;

-- 실행 결과 기록 — 성공이면 실행됨, 실패면 사유와 함께 다시 열린다.
CREATE OR REPLACE FUNCTION public.security_bot_settle(p_id bigint, p_ok boolean, p_error text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  UPDATE public.security_bot_findings SET status = CASE WHEN p_ok THEN 'executed' ELSE 'open' END, error = CASE WHEN p_ok THEN NULL ELSE left(p_error, 200) END
   WHERE id = p_id AND status = 'executing';
$function$;

REVOKE ALL ON FUNCTION public.security_bot_snapshot(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_bot_start_run(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_bot_finish_run(bigint, jsonb, jsonb, text[], jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_bot_claim(bigint, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_bot_settle(bigint, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.security_bot_snapshot(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_bot_start_run(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_bot_finish_run(bigint, jsonb, jsonb, text[], jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_bot_claim(bigint, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_bot_settle(bigint, boolean, text) TO service_role;
