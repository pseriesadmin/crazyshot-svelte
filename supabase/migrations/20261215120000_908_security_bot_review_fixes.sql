-- Migration #908 — 보안봇 검수 반영(#907 후속) (2026-12-15)
--
-- 내용:
--   1) 결과를 '상태'(꺼짐·노출 — 사라지면 자동 해결)와 '사건'(급증·대량 열람·동시 공격 — 지나가도 사람이 확인할 때까지 남음)으로 나눈다.
--   2) 무시한 결과도 한 번 사라졌다 다시 생기거나, 규모가 2배를 넘으면 다시 올린다. 무시 기간: 위험 등급 1일, 그 밖 7일.
--   3) 긴급 알림은 실제로 보낼 때까지 '알리지 않음'으로 남는다(수동 점검이 먼저 발견했거나 발송이 막혀도 놓치지 않는다).
--   4) 점검 자료: 비밀 표 읽기 정책 전부·뷰·인자까지 구분한 공개 함수·직원별 열람·전체 표·탐지 근거. 사람이 막거나 풀어 준 접속지는 제안 근거에서 뺀다.
--   5) security_bot_baseline(정상 기준 원자적 갱신) · security_bot_maintain(끊긴 실행 복구·보관 기간 삭제 — 점검이 꺼져 있어도 매시간 돈다)
-- 적용 순서: #907 → #908 → 코드. Stage 검증 후 Production. 기존 함수 이름·인자는 그대로.
-- 롤백(별도 마이그레이션, 코드 롤백 뒤): #907 의 함수 본문 5개를 다시 적용하고 DROP FUNCTION public.security_bot_baseline(text,text[],boolean,uuid), public.security_bot_maintain();
--   추가한 칸은 남겨도 된다. #907 까지 되돌리면(표 삭제) 점검 이력과 확인한 정상 기준도 함께 지워진다.

ALTER TABLE public.security_bot_findings
  ADD COLUMN IF NOT EXISTS kind       text NOT NULL DEFAULT 'state' CHECK (kind IN ('state','event')),
  ADD COLUMN IF NOT EXISTS magnitude  numeric NOT NULL DEFAULT 0,   -- 규모(건수·점수). 무시한 뒤 얼마나 커졌는지 비교한다
  ADD COLUMN IF NOT EXISTS cleared_at timestamptz,                  -- 마지막으로 보인 뒤 사라진 시각(지금 보이면 NULL)
  ADD COLUMN IF NOT EXISTS alerted_at timestamptz;                  -- 긴급 알림을 보낸 시각

-- 점검 자료 수집 — 읽기 전용. 고객 정보는 돌려주지 않는다(대량 열람 직원 이름·접속지만, 화면에서는 마스터만 본다).
CREATE OR REPLACE FUNCTION public.security_bot_snapshot(p_area text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v jsonb;
  -- 서버만 읽어야 하는 표 — 행 보호가 꺼지거나 손님·회원에게 걸린 읽기 정책이 생기면(조건과 무관하게, '항상 거절' 정책만 예외) 바로 위험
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
                                  AND p.roles && ARRAY['anon','public']::name[] AND (p.qual = 'true' OR p.with_check = 'true'))), '[]'::jsonb),
      'open_write_policies', COALESCE((SELECT jsonb_agg(p.tablename || '.' || p.policyname ORDER BY p.tablename, p.policyname) FROM pg_policies p
                  WHERE p.schemaname = 'public' AND p.cmd <> 'SELECT' AND p.roles && ARRAY['anon','authenticated','public']::name[]
                    AND (p.qual = 'true' OR p.with_check = 'true')), '[]'::jsonb),
      'secret_exposed', COALESCE((SELECT jsonb_agg(c.relname ORDER BY c.relname) FROM pg_class c
                  WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY (c_secret)
                    AND (has_any_column_privilege('anon', c.oid, 'SELECT') OR has_any_column_privilege('authenticated', c.oid, 'SELECT'))
                    AND (NOT c.relrowsecurity OR EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname
                          AND p.roles && ARRAY['anon','authenticated','public']::name[] AND p.cmd IN ('SELECT','ALL') AND COALESCE(p.qual, 'true') <> 'false'))), '[]'::jsonb),
      -- 만든 사람 권한으로 읽는 보기(뷰)·저장된 보기는 표의 행 보호를 거치지 않는다
      'public_views', COALESCE((SELECT jsonb_agg(c.relname ORDER BY c.relname) FROM pg_class c
                  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('v','m') AND NOT COALESCE(c.reloptions && ARRAY['security_invoker=true','security_invoker=on','security_invoker=1'], false)
                    AND (has_any_column_privilege('anon', c.oid, 'SELECT') OR has_any_column_privilege('authenticated', c.oid, 'SELECT'))), '[]'::jsonb),
      'role_column_writable', has_column_privilege('authenticated', 'public.user_profiles', 'cms_role', 'INSERT,UPDATE') OR has_column_privilege('anon', 'public.user_profiles', 'cms_role', 'INSERT,UPDATE'),
      'role_trigger_on', EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.user_profiles'::regclass AND tgname = 'trg_user_profiles_guard_cms_role' AND tgenabled IN ('O','A')),
      'definer_public', COALESCE((SELECT jsonb_agg(p.proname || '(' || oidvectortypes(p.proargtypes) || ')' ORDER BY p.proname, p.oid) FROM pg_proc p -- 이름이 같고 인자가 다른 함수도 따로 본다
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
             ORDER BY s.seq_tup_read + COALESCE(s.idx_tup_fetch, 0) + (s.n_tup_ins + s.n_tup_upd + s.n_tup_del) * 100 DESC LIMIT 400) t;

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
      -- 환불·취소 처리 실패만 센다 — 결제창에서 거절된 카드는 DB 에 남지 않아 여기서 알 수 없다
      'payments_failed',(SELECT count(*) FROM public.payment_transactions WHERE updated_at > now() - interval '1 hour' AND (status = 'failed' OR refund_failed_at > now() - interval '1 hour')),
      'webhooks_stuck', (SELECT count(*) FROM public.raw_webhook_logs WHERE received_at < now() - interval '1 hour' AND received_at > now() - interval '3 days' AND NOT COALESCE(processed, false)),
      -- 기준을 넘긴 직원별 — 한 직원을 무시해도 다른 직원의 대량 열람은 따로 올라온다
      'pii_staff', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', x.staff_id, 'name', COALESCE(u.full_name, '이름 없음'), 'n', x.n) ORDER BY x.n DESC) FROM (
          SELECT t.staff_id, max(t.n)::int AS n FROM (SELECT staff_id, hour_start, count(DISTINCT customer_id) AS n FROM public.cms_pii_view_hits WHERE hour_start > now() - interval '2 hours' GROUP BY staff_id, hour_start) t
           GROUP BY t.staff_id HAVING max(t.n) >= COALESCE((SELECT pii_view_alert_threshold FROM public.security_guard_settings WHERE id = 1), 300)) x
          LEFT JOIN public.user_profiles u ON u.id = x.staff_id), '[]'::jsonb)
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
      -- 직원·예외 접속지는 서버 코드가 빼므로 넉넉히 넘긴다(미끼 접속지로 밀어내지 못하게)
      'slow_attackers', COALESCE((SELECT jsonb_agg(jsonb_build_object('ip', t.ip_address, 'score', t.sc, 'events', t.n, 'paths', t.paths, 'rules', t.rules) ORDER BY t.sc DESC) FROM (
          SELECT e.ip_address, sum(e.score)::int AS sc, count(*)::int AS n, count(DISTINCT e.path)::int AS paths, (array_agg(DISTINCT e.category))[1:4] AS rules FROM public.security_events e
           WHERE e.created_at > now() - interval '24 hours' AND e.severity >= 2
             AND NOT EXISTS (SELECT 1 FROM public.security_blocked_ips b WHERE b.ip_address = e.ip_address
                               AND ((b.released_at IS NULL AND (b.expires_at IS NULL OR b.expires_at > now() - interval '24 hours'))
                                 OR (b.released_by IS NOT NULL AND b.released_at > now() - interval '24 hours')))
           GROUP BY e.ip_address ORDER BY sum(e.score) DESC LIMIT 200) t), '[]'::jsonb),
      -- 14일 동안 자동 차단이 되풀이된 접속지(사람이 잘못된 차단으로 보고 풀어 준 것은 세지 않는다)
      'repeat_blocked', COALESCE((SELECT jsonb_agg(jsonb_build_object('ip', t.ip_address, 'times', t.n) ORDER BY t.n DESC) FROM (
          SELECT b.ip_address, count(*)::int AS n FROM public.security_blocked_ips b
           WHERE b.source = 'auto' AND b.released_by IS NULL AND b.blocked_at > now() - interval '14 days'
             AND NOT EXISTS (SELECT 1 FROM public.security_blocked_ips c WHERE c.ip_address = b.ip_address AND c.released_at IS NULL AND (c.expires_at IS NULL OR c.expires_at > now() + interval '1 day'))
           GROUP BY b.ip_address HAVING count(*) >= 3 ORDER BY count(*) DESC LIMIT 20) t), '[]'::jsonb),
      -- 자동 차단만 — 사람이 막은 접속지는 해제를 제안하지 않는다
      'active_blocks', COALESCE((SELECT jsonb_agg(b.ip_address) FROM (SELECT ip_address FROM public.security_blocked_ips
          WHERE source = 'auto' AND released_at IS NULL AND expires_at > now() ORDER BY blocked_at DESC LIMIT 500) b), '[]'::jsonb),
      'cron_jobs',   COALESCE((SELECT jsonb_agg(j.jobname ORDER BY j.jobname) FROM cron.job j WHERE j.active AND j.jobname IS NOT NULL), '[]'::jsonb),
      'cron_failed', COALESCE((SELECT jsonb_object_agg(t.jobname, t.n) FROM (SELECT j.jobname, count(*)::int AS n FROM cron.job_run_details d JOIN cron.job j ON j.jobid = d.jobid
          WHERE d.runid > (SELECT max(runid) - 20000 FROM cron.job_run_details) AND d.start_time > now() - interval '24 hours' AND d.status = 'failed' AND j.jobname IS NOT NULL GROUP BY j.jobname) t), '{}'::jsonb)
    ) INTO v;
  ELSE
    RAISE EXCEPTION 'invalid_area';
  END IF;
  RETURN v;
END;
$function$;

-- 끊긴 실행 복구 · 보관 기간이 지난 기록 삭제. 정기 점검이 꺼져 있어도 매시간 부른다.
CREATE OR REPLACE FUNCTION public.security_bot_maintain() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  UPDATE public.security_bot_findings SET status = 'open', error = '실행이 중간에 끊겼습니다.' WHERE status = 'executing' AND decided_at < now() - interval '10 minutes';
  -- 점검 이력 90일(표별 숫자는 7일), 끝난 결과 90일, 접속지가 든 결과는 탐지 기록과 같은 14일(열려 있어도)
  DELETE FROM public.security_bot_runs WHERE started_at < now() - interval '90 days';
  UPDATE public.security_bot_runs SET metrics = metrics - 'tables' WHERE started_at < now() - interval '7 days' AND metrics ? 'tables';
  DELETE FROM public.security_bot_findings
   WHERE (status IN ('executed','dismissed','resolved') AND decided_at < now() - interval '90 days')
      OR (action ? 'ip' AND status <> 'executing' AND GREATEST(last_seen_at, COALESCE(decided_at, last_seen_at)) < now() - interval '14 days');
END;
$function$;

-- 점검 결과 반영. p_findings = [{fingerprint,area,severity,title,detail,action,kind,magnitude}], p_failed = 자료를 읽지 못한 영역(그 영역의 기존 결과는 건드리지 않는다).
-- 반환: {"open":n,"new":n,"severe":[{"id":n,"title":"…"}]} — severe = 아직 알리지 않은 위험 결과
CREATE OR REPLACE FUNCTION public.security_bot_finish_run(p_run bigint, p_findings jsonb, p_metrics jsonb, p_failed text[], p_baseline jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  f        jsonb;
  v_fp     text;
  v_sev    smallint;
  v_mag    numeric;
  v_hidden boolean;
  v_new    int := 0;
  v_open   int;
  v_severe jsonb;
  v_failed text[] := COALESCE(p_failed, '{}'::text[]);
  v_seen   text[];
BEGIN
  PERFORM 1 FROM public.security_bot_runs WHERE id = p_run AND status = 'running' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'run_not_running'; END IF;
  SELECT COALESCE(array_agg(value->>'fingerprint'), '{}'::text[]) INTO v_seen FROM jsonb_array_elements(COALESCE(p_findings, '[]'::jsonb));

  FOR f IN SELECT value FROM jsonb_array_elements(COALESCE(p_findings, '[]'::jsonb)) LOOP
    v_fp := f->>'fingerprint'; v_sev := (f->>'severity')::smallint; v_mag := COALESCE((f->>'magnitude')::numeric, 0);
    -- 사건은 가장 컸던 때의 내용을 남긴다. 사라졌다 다시 생겼거나 2배 넘게 커지면 다시 알릴 수 있게 한다.
    UPDATE public.security_bot_findings x SET last_seen_at = now(), seen_count = x.seen_count + 1, severity = v_sev, title = left(f->>'title', 120), action = NULLIF(f->'action', 'null'::jsonb),
        detail = CASE WHEN x.kind = 'event' AND v_mag < x.magnitude AND x.cleared_at IS NULL THEN x.detail ELSE left(COALESCE(f->>'detail', ''), 1000) END,
        magnitude = CASE WHEN x.kind = 'event' AND x.cleared_at IS NULL THEN GREATEST(x.magnitude, v_mag) ELSE v_mag END,
        alerted_at = CASE WHEN x.cleared_at IS NOT NULL OR (x.magnitude > 0 AND v_mag > x.magnitude * 2) THEN NULL ELSE x.alerted_at END,
        cleared_at = NULL
     WHERE x.fingerprint = v_fp AND x.status = 'open';
    CONTINUE WHEN FOUND;

    -- 실행 중이거나, 방금(1시간 안) 실행했거나, 무시한 뒤 그대로 이어지는 같은 결과는 다시 올리지 않는다
    SELECT EXISTS (SELECT 1 FROM public.security_bot_findings x WHERE x.fingerprint = v_fp AND (
        x.status = 'executing'
        OR (x.status = 'executed' AND x.decided_at > now() - interval '1 hour')
        OR (x.status = 'dismissed' AND x.cleared_at IS NULL AND v_sev <= x.severity AND (x.magnitude = 0 OR v_mag <= x.magnitude * 2)
            AND x.decided_at > now() - CASE WHEN x.severity >= 3 THEN interval '1 day' ELSE interval '7 days' END))) INTO v_hidden;
    CONTINUE WHEN v_hidden;
    INSERT INTO public.security_bot_findings (fingerprint, area, severity, title, detail, action, kind, magnitude)
    VALUES (v_fp, f->>'area', v_sev, left(f->>'title', 120), left(COALESCE(f->>'detail', ''), 1000), NULLIF(f->'action', 'null'::jsonb), COALESCE(f->>'kind', 'state'), v_mag)
    ON CONFLICT (fingerprint) WHERE status IN ('open','executing') DO NOTHING;
    IF FOUND THEN v_new := v_new + 1; END IF;
  END LOOP;

  -- 이번에 보이지 않은 결과(읽지 못한 영역 제외): 사라진 시각을 남기고, 상태형만 해결된 것으로 닫는다
  UPDATE public.security_bot_findings SET cleared_at = now() WHERE status IN ('open','dismissed') AND cleared_at IS NULL AND NOT (area = ANY (v_failed)) AND NOT (fingerprint = ANY (v_seen));
  UPDATE public.security_bot_findings SET status = 'resolved', decided_at = now() WHERE status = 'open' AND kind = 'state' AND cleared_at IS NOT NULL AND NOT (area = ANY (v_failed));

  -- 예약작업 기준은 더하기만 한다(점검 도중 마스터가 뺀 작업을 되돌리지 않게 지금 도는 작업만 넘어온다)
  IF p_baseline ? 'cron_jobs' THEN
    UPDATE public.security_bot_settings s SET baseline = jsonb_set(COALESCE(s.baseline, '{}'::jsonb), '{cron_jobs}',
        (SELECT COALESCE(jsonb_agg(DISTINCT v ORDER BY v), '[]'::jsonb) FROM (SELECT jsonb_array_elements_text(COALESCE(s.baseline->'cron_jobs', '[]'::jsonb)) AS v UNION SELECT jsonb_array_elements_text(p_baseline->'cron_jobs')) u)) WHERE s.id = 1;
  END IF;

  SELECT count(*) INTO v_open FROM public.security_bot_findings WHERE status IN ('open','executing');
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'title', title) ORDER BY id), '[]'::jsonb) INTO v_severe FROM public.security_bot_findings WHERE status = 'open' AND severity >= 3 AND alerted_at IS NULL;
  UPDATE public.security_bot_runs SET finished_at = now(), status = CASE WHEN cardinality(v_failed) = 0 THEN 'ok' WHEN cardinality(v_failed) >= 4 THEN 'failed' ELSE 'partial' END,
      failed_areas = v_failed, open_count = v_open, new_count = v_new, metrics = COALESCE(p_metrics, '{}'::jsonb) WHERE id = p_run;
  RETURN jsonb_build_object('open', v_open, 'new', v_new, 'severe', v_severe);
END;
$function$;

-- 승인(approve)·무시(dismiss) 선점. 열려 있는 결과만 받으며, 이미 처리됐으면 NULL.
CREATE OR REPLACE FUNCTION public.security_bot_claim(p_id bigint, p_decision text, p_by uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v jsonb;
BEGIN
  IF p_by IS NULL OR p_decision IS NULL OR p_decision NOT IN ('approve','dismiss') THEN RAISE EXCEPTION 'invalid_decision'; END IF;
  UPDATE public.security_bot_findings SET status = CASE WHEN p_decision = 'approve' THEN 'executing' ELSE 'dismissed' END, decided_at = now(), decided_by = p_by, error = NULL
   WHERE id = p_id AND status = 'open' AND (p_decision = 'dismiss' OR action IS NOT NULL)
  RETURNING jsonb_build_object('id', id, 'title', title, 'action', action, 'severity', severity, 'last_seen_at', last_seen_at) INTO v;
  RETURN v;
END;
$function$;

-- 정상 기준에 더하기(p_remove=false)·빼기(true) — 한 문장으로 갱신해 동시에 눌러도 서로 덮어쓰지 않는다.
CREATE OR REPLACE FUNCTION public.security_bot_baseline(p_key text, p_values text[], p_remove boolean, p_by uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_by IS NULL OR p_key IS NULL OR p_key NOT IN ('definer_public','public_buckets','public_views','cron_jobs') THEN RAISE EXCEPTION 'invalid_baseline'; END IF;
  UPDATE public.security_bot_settings s SET updated_by = p_by, baseline = jsonb_set(COALESCE(s.baseline, '{}'::jsonb), ARRAY[p_key],
      (SELECT COALESCE(jsonb_agg(DISTINCT v ORDER BY v), '[]'::jsonb) FROM (
          SELECT jsonb_array_elements_text(COALESCE(s.baseline->p_key, '[]'::jsonb)) AS v UNION SELECT unnest(CASE WHEN p_remove THEN '{}'::text[] ELSE p_values END)) u
        WHERE NOT (p_remove AND v = ANY (p_values)))) WHERE s.id = 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'settings_missing'; END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.security_bot_snapshot(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_bot_maintain() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_bot_finish_run(bigint, jsonb, jsonb, text[], jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_bot_claim(bigint, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_bot_baseline(text, text[], boolean, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.security_bot_snapshot(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_bot_maintain() TO service_role;
GRANT EXECUTE ON FUNCTION public.security_bot_finish_run(bigint, jsonb, jsonb, text[], jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_bot_claim(bigint, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_bot_baseline(text, text[], boolean, uuid) TO service_role;
