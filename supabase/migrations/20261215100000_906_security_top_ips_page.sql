-- Migration 906: 보안 관제 '위험 접속지 상위' 페이지 단위 조회 (2026-12-15, Stephen 지시)
--
-- 배경: cms_security_summary 의 top_ips 는 15곳까지만 돌려줘 나머지 접속지를 화면에서 볼 수 없었다. 조회 전용 함수를 추가한다(기존 함수·표·자료는 변경 없음).
-- 내용: cms_security_top_ips(기간, 쪽, 쪽당 개수, 정렬 기준, 내림차순 여부) → { total, page, rows }. 없는 쪽을 요청하면 마지막 쪽을 돌려준다.
--   정렬 기준은 score(기본·모르는 값)·events·last_at·ip. 같은 값끼리는 점수 → 마지막 탐지 → 접속지 순(쪽이 넘어가도 겹치거나 빠지지 않게).
-- 서버(service_role) 전용.
-- 적용 순서: crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh) → 코드 배포. 함수가 없으면 화면은 기존 상위 15곳만 보여준다.
-- 롤백(별도 마이그레이션): DROP FUNCTION public.cms_security_top_ips(int, int, int, text, boolean);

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
