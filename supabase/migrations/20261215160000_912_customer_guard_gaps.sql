-- 912: 고객정보 감시(#910) 빈틈 보정 + 여러 번 합쳐진 비회원 상담의 첨부 열람 (2026-12-15, 독립 보안 검수 반영)
--  ① 저장소 규칙: 공개 저장소 하나만 연 규칙을 뺀 나머지를 모두 감시(이름을 글자로 안 적은 규칙이 빠졌다)
--  ② 서버 기능 지문에 "로그인 없이 호출 가능" 여부를 넣는다(본문이 같아도 권한이 열리면 알림)
--  ③ "로그인만 했으면"의 다른 저장 형태·항상 참 조건도 위험으로, 제한용 규칙은 제외
--  ④ 규칙 변경을 확인하면 옛 지문은 기준에서 지운다
--  ⑤ 비회원 상담이 비회원 계정을 한 번 더 거쳐 회원에게 합쳐져도 첨부를 이어서 연다(읽기만)
-- 적용 순서: #909 → #910 → #911 → #912.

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
        UNION SELECT '파일 저장소.' || s.pol FROM s WHERE s.private AND (regexp_replace(s.qual, c_login, '', 'g') !~ c_owner OR s.qual ~* '\mor \(*true\M') AND s.qual <> 'false' AND s.qual !~ c_server) o), '[]'::jsonb),
    'customer_rules', COALESCE((SELECT jsonb_agg(n ORDER BY n) FROM (
        SELECT '규칙 ' || p.obj || '.' || p.pol || ' #' || left(md5(p.cmd || p.roles || p.qual), 8) AS n FROM p
        UNION SELECT '규칙 파일 저장소.' || s.pol || ' #' || left(md5(s.cmd || s.roles || s.qual), 8) FROM s WHERE s.private
        UNION SELECT '기능 ' || left(f.name, 200) || CASE WHEN f.anon_ok THEN ' [로그인 없이]' ELSE ' [로그인]' END || ' #' || left(md5(f.prosrc), 8) FROM f) o), '[]'::jsonb)
  ) INTO v;
  RETURN v;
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
        WHERE NOT (p_remove AND v = ANY (p_values))
          -- 바뀐 규칙을 확인하면 같은 이름의 옛 지문은 지운다(옛 상태로 되돌아가도 다시 알리게)
          AND NOT (p_key = 'customer_rules' AND NOT p_remove AND NOT (v = ANY (p_values))
                   AND EXISTS (SELECT 1 FROM unnest(p_values) n WHERE regexp_replace(n, '( \[[^]]*\])? #[0-9a-f]{8}$', '') = regexp_replace(v, '( \[[^]]*\])? #[0-9a-f]{8}$', ''))))) WHERE s.id = 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'settings_missing'; END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.can_access_chat_attachment(p_name text, p_write boolean DEFAULT false) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT auth.uid() IS NOT NULL AND (
    public.is_cms_user()
    OR EXISTS (SELECT 1 FROM public.chat_sessions s WHERE s.user_id = auth.uid() AND s.id::text = split_part(p_name, '/', 1))
    OR (NOT COALESCE(p_write, false) AND EXISTS (
      SELECT 1 FROM public.chat_guest_merge_log g WHERE g.guest_session_id::text = split_part(p_name, '/', 1)
         AND (g.member_user_id = auth.uid()
              OR EXISTS (SELECT 1 FROM public.chat_guest_merge_log g2 WHERE g2.guest_user_id = g.member_user_id AND g2.member_user_id = auth.uid()))))
  );
$function$;

REVOKE ALL ON FUNCTION public.security_bot_customer_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_bot_baseline(text, text[], boolean, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.can_access_chat_attachment(text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.security_bot_customer_guard() TO service_role;
GRANT EXECUTE ON FUNCTION public.security_bot_baseline(text, text[], boolean, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.can_access_chat_attachment(text, boolean) TO authenticated, service_role;

-- #910 형식(호출 범위 표시 없음)으로 등록된 기준만 새 형식의 지금 상태로 한 번 바꾼다
UPDATE public.security_bot_settings s SET baseline = jsonb_set(COALESCE(s.baseline, '{}'::jsonb), '{customer_rules}', public.security_bot_customer_guard()->'customer_rules')
 WHERE s.id = 1 AND COALESCE(s.baseline->>'customer_rules', '') !~ '\[로그인';
