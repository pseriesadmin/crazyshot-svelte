-- 004: 관제 대시보드 조회 2종 — 키트 생성기가 원본 #906·#913 에서 모은 파일. 새 표·새 컬럼 없음, 읽기 전용 함수만.
--
--   1) cms_security_top_ips     — 위험 접속지를 쪽 단위로(정렬 기준 선택). 없으면 대시보드는 집계 함수의 상위 15곳만 보여준다.
--   2) cms_security_ip_profile  — 접속지 하나의 행위 기록(최근 200건, 누적 점수 포함)·차단 이력·로그인 흔적(건수만).
--        회원 로그인 흔적은 Supabase 표준 표(auth.sessions·auth.users)에서 세므로 그대로 동작한다.
--        [호스트] 표시 5곳(관리자 이름 2·관리자 로그인 기록 3)은 빈 값이다 — 원본은 크레이지샷 관리자 표를 읽는다.
--        채우지 않으면 관리자가 쓰는 접속지도 화면에 '정상 사용자가 섞여 있을 수 있음' 으로 표시되지 않는다(HOST_TODO §3).
--   서버(service_role) 전용.
--
-- 적용 순서: 001 → 002 → 003 → 004 (스테이징 먼저). 대시보드(cms 그룹)를 쓰지 않으면 생략해도 된다.
-- 롤백: sql-tools/rollback.sql

-- 1) 위험 접속지 쪽 단위 조회 -----------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cms_security_top_ips(p_hours int, p_page int, p_size int, p_sort text, p_desc boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_since timestamptz := now() - make_interval(hours => GREATEST(1, LEAST(COALESCE(p_hours, 24), 720)));
  v_size  int := GREATEST(1, LEAST(COALESCE(p_size, 10), 100));
  v_sign  int := CASE WHEN COALESCE(p_desc, true) THEN -1 ELSE 1 END;
  v_total int;
  v_page  int;
  v_rows  jsonb;
BEGIN
  SELECT count(DISTINCT ip_address) INTO v_total FROM public.security_events WHERE created_at >= v_since;
  v_page := GREATEST(1, LEAST(COALESCE(p_page, 1), CEIL(v_total::numeric / v_size)::int));

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'ip', t.ip_address, 'events', t.n, 'score', t.sc, 'last_at', t.last_at, 'categories', t.cats,
           'blocked', EXISTS (SELECT 1 FROM public.security_blocked_ips b
                               WHERE b.ip_address = t.ip_address AND b.released_at IS NULL AND (b.expires_at IS NULL OR b.expires_at > now())))
         ORDER BY t.rn), '[]'::jsonb)
    INTO v_rows
    FROM (SELECT g.*, row_number() OVER (ORDER BY
                   CASE p_sort WHEN 'events' THEN g.n WHEN 'last_at' THEN extract(epoch FROM g.last_at) WHEN 'ip' THEN 0 ELSE g.sc END * v_sign,
                   CASE WHEN p_sort = 'ip' AND v_sign = 1 THEN g.ip_address END,
                   CASE WHEN p_sort = 'ip' AND v_sign = -1 THEN g.ip_address END DESC,
                   g.sc DESC, g.last_at DESC, g.ip_address) AS rn
            FROM (SELECT ip_address, count(*) AS n, COALESCE(sum(score), 0)::int AS sc, max(created_at) AS last_at, array_agg(DISTINCT category) AS cats
                    FROM public.security_events
                   WHERE created_at >= v_since
                   GROUP BY ip_address) g) t
   WHERE t.rn > (v_page - 1) * v_size AND t.rn <= v_page * v_size;

  RETURN jsonb_build_object('total', v_total, 'page', v_page, 'rows', v_rows);
END;
$function$;

REVOKE ALL ON FUNCTION public.cms_security_top_ips(int, int, int, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_security_top_ips(int, int, int, text, boolean) TO service_role;

-- 2) 접속지 행위 기록 -------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cms_security_ip_profile(p_ip text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_ip text := btrim(COALESCE(p_ip, ''));
  v_net inet;
  v_window int;
  v_threshold int;
  v_out jsonb;
BEGIN
  BEGIN
    v_net := CASE WHEN v_ip LIKE '%:%' THEN network(set_masklen(v_ip::inet, 64))::inet ELSE v_ip::inet END;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'invalid_ip';
  END;
  SELECT window_minutes, block_threshold INTO v_window, v_threshold FROM public.security_guard_settings WHERE id = 1;
  v_window := COALESCE(v_window, 10);

  SELECT jsonb_build_object(
           'total', count(*), 'score_sum', COALESCE(sum(score), 0), 'first_at', min(created_at), 'last_at', max(created_at),
           'agent_count', count(DISTINCT user_agent), 'path_count', count(DISTINCT path),
           'attack_count', count(*) FILTER (WHERE severity >= 2 AND category IN ('probe','injection','scanner')),
           'blocked_retries', count(*) FILTER (WHERE action = 'blocked'))
    INTO v_out FROM public.security_events WHERE ip_address = v_ip;

  RETURN v_out || jsonb_build_object(
    'window_minutes', v_window,
    'block_threshold', COALESCE(v_threshold, 100),
    'by_category', (SELECT COALESCE(jsonb_agg(jsonb_build_object('category', c.category, 'events', c.n, 'score', c.sc) ORDER BY c.sc DESC, c.n DESC), '[]'::jsonb)
                      FROM (SELECT category, count(*) AS n, sum(score) AS sc FROM public.security_events WHERE ip_address = v_ip GROUP BY category) c),
    'events', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                        'id', e.id, 'at', e.created_at, 'category', e.category, 'signature', e.signature, 'severity', e.severity, 'score', e.score,
                        'running', e.running, 'method', e.method, 'path', e.path, 'user_agent', e.user_agent, 'detail', e.detail, 'action', e.action)
                      ORDER BY e.created_at, e.id), '[]'::jsonb)
                 FROM (SELECT s.*, sum(s.score) OVER (ORDER BY s.created_at RANGE BETWEEN make_interval(mins => v_window) PRECEDING AND CURRENT ROW) AS running
                         FROM public.security_events s WHERE s.ip_address = v_ip
                        ORDER BY s.created_at DESC, s.id DESC LIMIT 200) e),
    'blocks', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                        'blocked_at', b.blocked_at, 'expires_at', b.expires_at, 'released_at', b.released_at, 'source', b.source, 'reason', b.reason, 'score', b.score,
                        'blocked_by', NULL::text /* [호스트] 관리자 이름 */,
                        'released_by', NULL::text /* [호스트] 관리자 이름 */)
                      ORDER BY b.blocked_at DESC), '[]'::jsonb)
                 FROM (SELECT * FROM public.security_blocked_ips WHERE ip_address = v_ip ORDER BY blocked_at DESC LIMIT 50) b),
    'staff_logins', 0, -- [호스트] 관리자 로그인 기록
    'staff_login_last', NULL::timestamptz, -- [호스트] 관리자 로그인 기록
    'staff_failures', 0, -- [호스트] 관리자 로그인 기록
    'member_count', (SELECT count(DISTINCT a.user_id) FROM auth.sessions a JOIN auth.users u ON u.id = a.user_id
                      WHERE a.ip <<= v_net AND COALESCE(u.is_anonymous, false) = false));
END;
$function$;

REVOKE ALL ON FUNCTION public.cms_security_ip_profile(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_security_ip_profile(text) TO service_role;
