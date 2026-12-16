-- 914: 보안봇 감시·승인 보완 (2026-12-16, 독립 검수 반영, Stephen 승인)
--  ① 감시(security_bot_customer_guard, #912 본문 기준): 비공개 저장소 올리기 규칙 · 제한용 규칙의 변경과 삭제 · 상담 예약 연결 보호(#911)의 꺼짐과 변경
--  ② 승인(security_bot_claim): 이미 지나간 사건은 승인할 수 없다 — 화면은 버튼을 숨기지만 오래 열어 둔 화면에서는 눌릴 수 있었다. 무시는 그대로 된다.
-- 적용 순서: #912 → #914. #910·#912 를 다시 실행하면 #914 도 다시 실행한다.

CREATE OR REPLACE FUNCTION public.security_bot_customer_guard() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v jsonb;
  c_client  name[] := ARRAY['anon','authenticated','public']::name[];
  c_owner   text := 'auth\.uid\(\)|is_cms_user\(\)|is_cms_admin\(\)|is_cms_manager_or_above\(\)|is_admin\(\)|can_access_chat_attachment\(';
  -- "로그인만 했으면" 조건(두 가지 저장 형태)과, 서버 전용임이 확실한 조건(정확히 이 모양일 때만)
  c_login   text := '\(*( SELECT )?auth\.uid\(\)( AS uid)?\)* IS NOT NULL';
  c_server  text := '^\(+auth\.(role\(\)|jwt\(\) ->> ''role''::text\)) = ''service_role''::text\)$';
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
      FROM t JOIN pg_policies x ON x.schemaname = 'public' AND x.tablename = t.relname AND x.permissive = 'PERMISSIVE' AND x.cmd IN ('SELECT','ALL') AND x.roles && c_client
  ), s AS (
    SELECT x.policyname::text AS pol, x.cmd, x.roles::text AS roles, COALESCE(x.qual, 'true') AS qual,
           -- 공개 저장소 하나만 이름으로 연 규칙이 아니면 모두 비공개 저장소를 열 수 있는 것으로 본다
           NOT EXISTS (SELECT 1 FROM storage.buckets b WHERE b.public AND x.qual = '(bucket_id = ''' || b.id || '''::text)') AS private
      FROM pg_policies x WHERE x.schemaname = 'storage' AND x.tablename = 'objects' AND x.permissive = 'PERMISSIVE' AND x.cmd IN ('SELECT','ALL') AND x.roles && c_client
  ), w AS (
    -- 비공개 저장소에 올리기·고치기·지우기 규칙
    SELECT x.policyname::text AS pol, x.cmd, x.roles::text AS roles, COALESCE(x.qual, '') || ' / ' || COALESCE(x.with_check, '') AS body
      FROM pg_policies x WHERE x.schemaname = 'storage' AND x.tablename = 'objects' AND x.permissive = 'PERMISSIVE' AND x.cmd IN ('INSERT','UPDATE','DELETE','ALL') AND x.roles && c_client
       AND NOT EXISTS (SELECT 1 FROM storage.buckets b WHERE b.public AND COALESCE(x.with_check, x.qual) = '(bucket_id = ''' || b.id || '''::text)')
  ), r AS (
    -- 제한용 규칙은 없어지면 열리는 것이라, 개수와 내용을 한 줄로 묶어 사라져도 값이 바뀌게 한다
    SELECT count(*) AS n, COALESCE(string_agg(x.schemaname || x.tablename || x.policyname || x.cmd || x.roles::text || COALESCE(x.qual, '') || COALESCE(x.with_check, ''), '|' ORDER BY x.schemaname, x.tablename, x.policyname), '') AS body
      FROM pg_policies x WHERE x.permissive = 'RESTRICTIVE' AND ((x.schemaname = 'public' AND x.tablename = ANY (c_tables)) OR (x.schemaname = 'storage' AND x.tablename = 'objects'))
  ), f AS (
    SELECT q.proname || '(' || oidvectortypes(q.proargtypes) || ')' AS name, q.prosrc, has_function_privilege('anon', q.oid, 'EXECUTE') AS anon_ok FROM pg_proc q
     WHERE q.pronamespace = 'public'::regnamespace AND q.prosecdef AND q.prorettype <> 'trigger'::regtype
       AND (has_function_privilege('anon', q.oid, 'EXECUTE') OR has_function_privilege('authenticated', q.oid, 'EXECUTE'))
       AND q.prosrc ~* ('\m(' || array_to_string(c_tables, '|') || '|auth\.users)\M')
  )
  -- "로그인만 했으면"(auth.uid() IS NOT NULL)은 본인 확인이 아니므로 지우고 판정한다
  SELECT jsonb_build_object(
    'customer_open', COALESCE((SELECT jsonb_agg(n ORDER BY n) FROM (
        SELECT t.relname::text AS n FROM t WHERE t.core AND NOT t.relrowsecurity
        UNION SELECT p.obj || '.' || p.pol FROM p WHERE p.core AND (regexp_replace(p.qual, c_login, '', 'g') !~ c_owner OR p.qual ~* '\mor \(*true\M') AND p.qual <> 'false' AND p.qual !~ c_server
        -- 남의 예약번호를 자기 상담에 연결하지 못하게 하는 자동 검사(#911)가 꺼지거나 없어짐
        UNION SELECT '상담 예약 연결 보호 꺼짐' WHERE NOT EXISTS (SELECT 1 FROM pg_trigger g WHERE g.tgrelid = 'public.chat_sessions'::regclass AND g.tgname = 'trg_chat_session_reservation_owner' AND g.tgenabled IN ('O','A'))
        UNION SELECT '파일 저장소.' || s.pol FROM s WHERE s.private AND (regexp_replace(s.qual, c_login, '', 'g') !~ c_owner OR s.qual ~* '\mor \(*true\M') AND s.qual <> 'false' AND s.qual !~ c_server) o), '[]'::jsonb),
    'customer_rules', COALESCE((SELECT jsonb_agg(n ORDER BY n) FROM (
        SELECT '규칙 ' || p.obj || '.' || p.pol || ' #' || left(md5(p.cmd || p.roles || p.qual), 8) AS n FROM p
        UNION SELECT '규칙 파일 저장소.' || s.pol || ' #' || left(md5(s.cmd || s.roles || s.qual), 8) FROM s WHERE s.private
        UNION SELECT '규칙 파일 저장소.' || w.pol || ' [올리기] #' || left(md5(w.cmd || w.roles || w.body), 8) FROM w
        UNION SELECT '제한용 규칙 [' || r.n || '개] #' || left(md5(r.body), 8) FROM r
        UNION SELECT '기능 guard_chat_session_reservation_owner() [자동] #' || left(md5(q.prosrc), 8) FROM pg_proc q WHERE q.pronamespace = 'public'::regnamespace AND q.proname = 'guard_chat_session_reservation_owner'
        UNION SELECT '기능 ' || left(f.name, 200) || CASE WHEN f.anon_ok THEN ' [로그인 없이]' ELSE ' [로그인]' END || ' #' || left(md5(f.prosrc), 8) FROM f) o), '[]'::jsonb)
  ) INTO v;
  RETURN v;
END;
$function$;

CREATE OR REPLACE FUNCTION public.security_bot_claim(p_id bigint, p_decision text, p_by uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v jsonb;
BEGIN
  IF p_by IS NULL OR p_decision IS NULL OR p_decision NOT IN ('approve','dismiss') THEN RAISE EXCEPTION 'invalid_decision'; END IF;
  UPDATE public.security_bot_findings SET status = CASE WHEN p_decision = 'approve' THEN 'executing' ELSE 'dismissed' END, decided_at = now(), decided_by = p_by, error = NULL
   WHERE id = p_id AND status = 'open' AND (p_decision = 'dismiss' OR (action IS NOT NULL AND cleared_at IS NULL))
  RETURNING jsonb_build_object('id', id, 'title', title, 'action', action, 'severity', severity, 'last_seen_at', last_seen_at) INTO v;
  RETURN v;
END;
$function$;

REVOKE ALL ON FUNCTION public.security_bot_customer_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_bot_claim(bigint, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.security_bot_customer_guard() TO service_role;
GRANT EXECUTE ON FUNCTION public.security_bot_claim(bigint, text, uuid) TO service_role;

-- 새로 보기 시작한 항목만 지금 상태를 기준으로 등록한다(이미 떠 있는 다른 변경은 그대로 남긴다). 처음 한 번만.
UPDATE public.security_bot_settings s SET baseline = jsonb_set(s.baseline, '{customer_rules}', (s.baseline->'customer_rules') || COALESCE(
    (SELECT jsonb_agg(v ORDER BY v) FROM jsonb_array_elements_text(public.security_bot_customer_guard()->'customer_rules') v WHERE v ~ '^제한용 규칙 |\[올리기\] #|\[자동\] #'), '[]'::jsonb))
 WHERE s.id = 1 AND jsonb_typeof(s.baseline->'customer_rules') = 'array' AND s.baseline->>'customer_rules' !~ '제한용 규칙 ';
