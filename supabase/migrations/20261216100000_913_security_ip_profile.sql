-- Migration 913: 차단 접속지 행위 기록 모아 보기 (2026-12-16, Stephen 지시)
--   cms_security_ip_profile(ip) — 탐지 기록(최근 200건, 오래된 순, 자동 차단 기준 시간 안의 누적 점수 포함)·차단 이력·
--   직원 로그인/실패·회원 로그인 흔적(건수만, 이름·연락처 없음)을 한 번에 돌려준다. 읽기 전용, 서버(service_role) 전용.
--   IPv6 는 관제가 /64 묶음('a:b:c:d::')으로 기록하므로 로그인 기록도 같은 묶음으로 맞춰 센다.
-- 적용 순서: crazyshot-stage 검증 → crazyshot. 롤백: DROP FUNCTION public.cms_security_ip_profile(text);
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
                        'blocked_by', (SELECT u.full_name FROM public.user_profiles u WHERE u.user_id = b.blocked_by LIMIT 1),
                        'released_by', (SELECT u.full_name FROM public.user_profiles u WHERE u.user_id = b.released_by LIMIT 1))
                      ORDER BY b.blocked_at DESC), '[]'::jsonb)
                 FROM (SELECT * FROM public.security_blocked_ips WHERE ip_address = v_ip ORDER BY blocked_at DESC LIMIT 50) b),
    'staff_logins', (SELECT count(*) FROM public.cms_login_logs l WHERE CASE WHEN pg_input_is_valid(l.ip_address, 'inet') THEN l.ip_address::inet <<= v_net ELSE false END),
    'staff_login_last', (SELECT max(l.logged_in_at) FROM public.cms_login_logs l WHERE CASE WHEN pg_input_is_valid(l.ip_address, 'inet') THEN l.ip_address::inet <<= v_net ELSE false END),
    'staff_failures', (SELECT count(*) FROM public.cms_login_failures f WHERE CASE WHEN pg_input_is_valid(f.ip_address, 'inet') THEN f.ip_address::inet <<= v_net ELSE false END),
    'member_count', (SELECT count(DISTINCT a.user_id) FROM auth.sessions a JOIN auth.users u ON u.id = a.user_id
                      WHERE a.ip <<= v_net AND COALESCE(u.is_anonymous, false) = false));
END;
$function$;

REVOKE ALL ON FUNCTION public.cms_security_ip_profile(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_security_ip_profile(text) TO service_role;
