-- verify.sql — 보안 관제 키트 DB 점검(읽기 전용 · 아무것도 바꾸지 않는다)
--
-- (011 의 칩 기록·없는 주소 요약 표와 함수도 이 파일이 확인하지 않는다 — 011 을 빠뜨리면 칩 자동 생성·적용만 쉰다. 권한 확인은 docs/DB_CONTRACT.md 의 011 절 설명대로 직접 조회한다.)
-- (010 의 필터 칩 표·함수도 이 파일이 확인하지 않는다 — 010 을 빠뜨려도 관제는 칩 없이 돈다. 권한 확인은 docs/DB_CONTRACT.md 의 010 절 설명대로 직접 조회한다.)
-- (008 의 automated 칸·009 의 staff 칸은 이 파일이 확인하지 않는다 — 008·009 를 빠뜨려도 관제는 돌고, 화면의 '전체 트래픽'이 자동 프로그램·직원 구분 없이 집계된다.)
-- sql/001 → 002 → 003 → 004 → 005 → 006 → 007 을 적용한 뒤 스테이징·운영에서 각각 실행한다. 모든 행의 ok 가 true 여야 한다.
-- false 인 행이 있으면 detail 을 보고 고친 뒤 다시 실행한다(해결 방법: docs/INTEGRATION_GUIDE.md §4-3).
-- 점검하는 것: ① 표 11개 존재·RLS 켜짐·정책 0건 ② 브라우저 역할(anon·authenticated)에 표·함수·시퀀스 권한 없음
--             ③ 서버 역할(service_role)에 권한 있음 ④ 함수 16개 존재·SECURITY DEFINER·search_path 고정 ⑤ 설정 행·컬럼 ⑥ 수신자 함수 교체 여부

WITH
t(name) AS (VALUES
  ('security_events'), ('security_blocked_ips'), ('security_guard_settings'),
  ('security_alert_logs'), ('security_alert_deliveries'), ('security_rate_limits'),
  ('security_learning_settings'), ('security_visit_summaries'), ('security_learn_daily'), ('security_learn_models'), -- 005
  ('security_ip_controls')), -- 007 (생략했으면 이 표·아래 함수 4개·시퀀스 1개 행은 false 가 정상)
  -- 005 (생략했으면 이 4개 표·아래 함수 2개·시퀀스 1개 행은 false 가 정상)
f(sig) AS (VALUES
  ('public.security_block_ip(text,text,text,integer,integer,uuid)'),
  ('public.security_unblock_ip(text,uuid)'),
  ('public.security_recent_score(text,integer)'),
  ('public.cms_security_summary(integer)'),
  ('public.security_events_cleanup(integer)'),
  ('public.security_alert_claim(text,text,text,text,text,integer,integer)'),
  ('public.security_alert_recipients()'),
  ('public.security_rate_take(text,text,integer,integer)'),
  ('public.cms_security_top_ips(integer,integer,integer,text,boolean)'), -- 004 (대시보드를 쓰지 않아 004 를 생략했으면 이 두 함수의 6행은 false 가 정상)
  ('public.cms_security_ip_profile(text)'),
  ('public.security_visit_merge(jsonb)'), -- 005
  ('public.security_learning_cleanup(integer,integer,integer)'),
  ('public.security_learning_set_mode(text,text,uuid,boolean)'), -- 006 (생략했으면 이 함수의 3행은 false 가 정상)
  ('public.security_ip_control_set(text,text,integer,text,uuid)'), -- 007
  ('public.security_ip_control_release(text,uuid)'),
  ('public.security_emergency_set(integer,uuid)'),
  ('public.security_learning_rollback(uuid)')),
s(name) AS (VALUES
  ('security_events_id_seq'), ('security_blocked_ips_id_seq'), ('security_alert_logs_id_seq'), ('security_alert_deliveries_id_seq'), ('security_learn_models_id_seq'), ('security_ip_controls_id_seq')),
c(name) AS (VALUES
  ('enabled'), ('auto_block'), ('block_threshold'), ('window_minutes'), ('block_minutes'), ('allow_ips'),
  ('alert_enabled'), ('alert_push'), ('alert_sms'), ('alert_cooldown_minutes'), ('rate_limit_enabled')),
checks AS (
  -- ① 표
  SELECT 10 AS ord, '표 존재: ' || t.name AS item, to_regclass('public.' || t.name) IS NOT NULL AS ok, NULL::text AS detail FROM t
  UNION ALL
  SELECT 11, 'RLS 켜짐: ' || t.name, COALESCE((SELECT k.relrowsecurity FROM pg_class k WHERE k.oid = to_regclass('public.' || t.name)), false), NULL FROM t
  UNION ALL
  SELECT 12, '정책 0건(서버 전용): ' || t.name,
         (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = t.name) = 0,
         (SELECT string_agg(p.policyname, ', ') FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = t.name) FROM t
  -- ② 브라우저 역할에 권한 없음
  UNION ALL
  SELECT 20, '브라우저 역할 표 권한 없음: ' || t.name,
         NOT EXISTS (SELECT 1 FROM information_schema.role_table_grants g WHERE g.table_schema = 'public' AND g.table_name = t.name AND g.grantee IN ('anon', 'authenticated', 'PUBLIC')),
         (SELECT string_agg(DISTINCT g.grantee || ':' || g.privilege_type, ', ') FROM information_schema.role_table_grants g WHERE g.table_schema = 'public' AND g.table_name = t.name AND g.grantee IN ('anon', 'authenticated', 'PUBLIC')) FROM t
  UNION ALL
  SELECT 21, '브라우저 역할 함수 실행 불가: ' || f.sig,
         to_regprocedure(f.sig) IS NOT NULL AND NOT has_function_privilege('anon', to_regprocedure(f.sig), 'EXECUTE') AND NOT has_function_privilege('authenticated', to_regprocedure(f.sig), 'EXECUTE'),
         CASE WHEN to_regprocedure(f.sig) IS NULL THEN '함수 없음' END FROM f
  UNION ALL
  SELECT 22, '브라우저 역할 시퀀스 권한 없음: ' || s.name,
         to_regclass('public.' || s.name) IS NOT NULL AND NOT has_sequence_privilege('anon', to_regclass('public.' || s.name), 'USAGE') AND NOT has_sequence_privilege('authenticated', to_regclass('public.' || s.name), 'USAGE'),
         CASE WHEN to_regclass('public.' || s.name) IS NULL THEN '시퀀스 없음' END FROM s
  -- ③ 서버 역할에 권한 있음
  UNION ALL
  SELECT 30, '서버 역할 표 권한 있음: ' || t.name,
         to_regclass('public.' || t.name) IS NOT NULL AND has_table_privilege('service_role', to_regclass('public.' || t.name), 'SELECT, INSERT, UPDATE, DELETE'), NULL FROM t
  UNION ALL
  SELECT 31, '서버 역할 함수 실행 가능: ' || f.sig,
         to_regprocedure(f.sig) IS NOT NULL AND has_function_privilege('service_role', to_regprocedure(f.sig), 'EXECUTE'), NULL FROM f
  -- ④ 함수 안전 속성
  UNION ALL
  SELECT 40, 'SECURITY DEFINER + search_path 고정: ' || f.sig,
         COALESCE((SELECT p.prosecdef AND EXISTS (SELECT 1 FROM unnest(COALESCE(p.proconfig, '{}'::text[])) cfg WHERE cfg LIKE 'search_path=%') FROM pg_proc p WHERE p.oid = to_regprocedure(f.sig)), false), NULL FROM f
  -- ⑤ 설정
  UNION ALL
  SELECT 50, '설정 컬럼: ' || c.name,
         EXISTS (SELECT 1 FROM information_schema.columns k WHERE k.table_schema = 'public' AND k.table_name = 'security_guard_settings' AND k.column_name = c.name), NULL FROM c
  UNION ALL
  SELECT 51, '설정 행(id=1) 1개',
         to_regclass('public.security_guard_settings') IS NOT NULL
         AND (xpath('/row/n/text()', query_to_xml('SELECT count(*) AS n FROM public.security_guard_settings WHERE id = 1', false, true, '')))[1]::text = '1', NULL
  UNION ALL
  SELECT 52, '학습 스위치 행(id=1) 1개 (005)',
         to_regclass('public.security_learning_settings') IS NOT NULL
         AND (xpath('/row/n/text()', query_to_xml('SELECT count(*) AS n FROM public.security_learning_settings WHERE id = 1', false, true, '')))[1]::text = '1',
         '005 를 생략했으면 false 가 정상'
  -- ⑥ 수신자 함수
  UNION ALL
  SELECT 60, '경보 수신자 함수를 호스트 관리자 표에 맞게 교체함',
         COALESCE((SELECT p.prosrc NOT LIKE '%WHERE false%' FROM pg_proc p WHERE p.oid = to_regprocedure('public.security_alert_recipients()')), false),
         '키트 기본값(수신자 0명) 그대로면 false — sql-tools/recipients.example.sql 적용. 경보를 쓰지 않을 계획이면 이 행만 false 여도 된다'
)
SELECT item, ok, CASE WHEN ok THEN NULL ELSE COALESCE(detail, '') END AS detail
  FROM checks
 ORDER BY ok, ord, item;
