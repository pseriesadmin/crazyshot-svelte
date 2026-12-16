-- 910: 보안봇 — 고객정보·대여주문정보 접근 규칙 감시 + #908 재검수 보정 (2026-12-15, Stephen 지시)
-- 고객 화면에는 영향이 없다(권한 정보를 읽기만 한다).
--  ① customer_open  : 고객·주문 정보 표나 비공개 파일 저장소에 "본인 또는 직원" 조건이 없는 읽기 규칙 → 바로 위험
--  ② customer_rules : 고객·주문 정보를 읽는 규칙과 서버 기능 전체의 목록+내용 지문. 추가되거나 내용이 바뀌면 마스터가 확인할 때까지 알린다.
--     지금 상태(2026-12-15 전수 확인)를 정상 기준으로 등록한다 — #909 를 먼저 적용할 것.
--  ③ finish_run     : 확인 전 사건은 다시 작게 생겨도 가장 컸던 때의 내용을 남긴다.

CREATE OR REPLACE FUNCTION public.security_bot_customer_guard() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v jsonb;
  c_client  name[] := ARRAY['anon','authenticated','public']::name[];
  c_owner   text := 'auth\.uid\(\)|is_cms_user\(\)|is_cms_admin\(\)|is_cms_manager_or_above\(\)|is_admin\(\)|can_access_chat_attachment\(';
  c_tables  text[] := ARRAY['user_profiles','user_shipping_addresses','foreign_users','legacy_member_staging','rental_reservations','reservation_options','orders','order_items',
    'order_coupons','payment_transactions','deposit_holds','late_fees','shipments','contracts','contract_signings','contract_audit_log','chat_sessions','chat_messages','chat_guest_merge_log',
    'cs_records','cs_posts','notification_logs','notification_tokens','user_coupons','point_transactions','user_subscriptions','credit_score_audit','user_segments','user_behavior_events',
    'search_logs','rental_action_logs','manual_rental_history','raw_webhook_logs','cms_pii_view_hits'];
  -- 이름·연락처·주소·서명 칸이 있는 표는 목록에 없어도(새로 만든 표) 규칙 변경을 본다
  c_columns name[] := ARRAY['phone','email','full_name','recipient','birth_date','address','detail_address','pickup_address_road','signature_data']::name[];
BEGIN
  WITH t AS (
    SELECT c.oid, c.relname, c.relrowsecurity, c.relname = ANY (c_tables) AS core FROM pg_class c
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p')
       AND (has_any_column_privilege('anon', c.oid, 'SELECT') OR has_any_column_privilege('authenticated', c.oid, 'SELECT'))
       AND (c.relname = ANY (c_tables) OR EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attname = ANY (c_columns)))
  ), p AS (
    SELECT t.relname::text AS obj, t.core, x.policyname::text AS pol, x.cmd, x.roles::text AS roles, COALESCE(x.qual, 'true') AS qual
      FROM t JOIN pg_policies x ON x.schemaname = 'public' AND x.tablename = t.relname AND x.cmd IN ('SELECT','ALL') AND x.roles && c_client
  ), s AS (
    SELECT x.policyname::text AS pol, x.cmd, x.roles::text AS roles, COALESCE(x.qual, 'true') AS qual,
           -- 저장소를 지정하지 않은 규칙은 비공개 저장소까지 연다
           (COALESCE(x.qual, 'true') !~ 'bucket_id' OR EXISTS (SELECT 1 FROM storage.buckets b WHERE NOT b.public AND position('''' || b.id || '''' IN x.qual) > 0)) AS private
      FROM pg_policies x WHERE x.schemaname = 'storage' AND x.tablename = 'objects' AND x.cmd IN ('SELECT','ALL') AND x.roles && c_client
  ), f AS (
    SELECT q.proname || '(' || oidvectortypes(q.proargtypes) || ')' AS name, q.prosrc FROM pg_proc q
     WHERE q.pronamespace = 'public'::regnamespace AND q.prosecdef AND q.prorettype <> 'trigger'::regtype
       AND (has_function_privilege('anon', q.oid, 'EXECUTE') OR has_function_privilege('authenticated', q.oid, 'EXECUTE'))
       AND q.prosrc ~* ('\m(' || array_to_string(c_tables, '|') || '|auth\.users)\M')
  )
  -- "로그인만 했으면"(auth.uid() IS NOT NULL)은 본인 확인이 아니므로 지우고 판정한다
  SELECT jsonb_build_object(
    'customer_open', COALESCE((SELECT jsonb_agg(n ORDER BY n) FROM (
        SELECT t.relname::text AS n FROM t WHERE t.core AND NOT t.relrowsecurity
        UNION SELECT p.obj || '.' || p.pol FROM p WHERE p.core AND replace(p.qual, '(auth.uid() IS NOT NULL)', '') !~ c_owner AND p.qual <> 'false' AND p.qual !~ 'service_role'
        UNION SELECT '파일 저장소.' || s.pol FROM s WHERE s.private AND replace(s.qual, '(auth.uid() IS NOT NULL)', '') !~ c_owner AND s.qual <> 'false' AND s.qual !~ 'service_role') o), '[]'::jsonb),
    'customer_rules', COALESCE((SELECT jsonb_agg(n ORDER BY n) FROM (
        SELECT '규칙 ' || p.obj || '.' || p.pol || ' #' || left(md5(p.cmd || p.roles || p.qual), 8) AS n FROM p
        UNION SELECT '규칙 파일 저장소.' || s.pol || ' #' || left(md5(s.cmd || s.roles || s.qual), 8) FROM s WHERE s.private
        UNION SELECT '기능 ' || left(f.name, 200) || ' #' || left(md5(f.prosrc), 8) FROM f) o), '[]'::jsonb)
  ) INTO v;
  RETURN v;
END;
$function$;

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
        detail = CASE WHEN x.kind = 'event' AND v_mag < x.magnitude THEN x.detail ELSE left(COALESCE(f->>'detail', ''), 1000) END,
        magnitude = CASE WHEN x.kind = 'event' THEN GREATEST(x.magnitude, v_mag) ELSE v_mag END,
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

CREATE OR REPLACE FUNCTION public.security_bot_baseline(p_key text, p_values text[], p_remove boolean, p_by uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_by IS NULL OR p_key IS NULL OR p_key NOT IN ('definer_public','public_buckets','public_views','customer_rules','cron_jobs') THEN RAISE EXCEPTION 'invalid_baseline'; END IF;
  UPDATE public.security_bot_settings s SET updated_by = p_by, baseline = jsonb_set(COALESCE(s.baseline, '{}'::jsonb), ARRAY[p_key],
      (SELECT COALESCE(jsonb_agg(DISTINCT v ORDER BY v), '[]'::jsonb) FROM (
          SELECT jsonb_array_elements_text(COALESCE(s.baseline->p_key, '[]'::jsonb)) AS v UNION SELECT unnest(CASE WHEN p_remove THEN '{}'::text[] ELSE p_values END)) u
        WHERE NOT (p_remove AND v = ANY (p_values)))) WHERE s.id = 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'settings_missing'; END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.security_bot_customer_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_bot_finish_run(bigint, jsonb, jsonb, text[], jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_bot_baseline(text, text[], boolean, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.security_bot_customer_guard() TO service_role;
GRANT EXECUTE ON FUNCTION public.security_bot_finish_run(bigint, jsonb, jsonb, text[], jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_bot_baseline(text, text[], boolean, uuid) TO service_role;

-- 기준이 아직 없을 때만 지금 상태로 시작한다(다시 실행해도 마스터가 확인한 기준을 덮지 않는다)
UPDATE public.security_bot_settings s SET baseline = jsonb_set(COALESCE(s.baseline, '{}'::jsonb), '{customer_rules}', public.security_bot_customer_guard()->'customer_rules')
 WHERE s.id = 1 AND NOT (COALESCE(s.baseline, '{}'::jsonb) ? 'customer_rules');
