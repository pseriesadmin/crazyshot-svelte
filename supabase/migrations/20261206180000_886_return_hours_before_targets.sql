-- Migration #886: 반납예정안내(일반)·반납정보 등록요청 발송을 '반납 일시 기준 N시간 전'으로 (2026-12-06, Stephen 지시)
-- 배경: #825·#883 은 '반납일 당일 지정 시각(HH:MM)'에 보냈다. Stephen 이 '반납 일시(반납일+반납 시각) 기준 N시간 전'으로 다시 바꾸도록 지시.
-- 추가(기존 함수는 그대로 남긴다 — 코드 배포 순서 사고 방지, 정리는 이후):
--   ① get_return_remind_hours_targets(p_hours, p_limit) — 반납예정안내(일반) 대상. #883 의 get_return_remind_clock_targets 와 같은 대상(방문·방식 미지정)·반환 모양·주문 묶음,
--      다른 점: 반납 일시(반납일+반납 시각, 형식 오류·없음 = 18:00) - N시간 이후 1시간 안에만 반환, 중복 방지는 '그 발송 시각 이후에 보낸 같은 안내 기록이 있는지'.
--   ② claim_return_register_hours_targets(p_visit_hours, p_quick_hours, p_locker_hours, p_limit, p_courier_hours) — 반납정보 등록요청 대상.
--      #825·#885 의 claim_return_register_clock_targets 라이브 정의를 읽어 ‘발송 시각 계산·값 범위·함수 이름·인자 이름’만 치환(전체 재작성 금지).
-- N 은 1~24 시간, NULL = 보내지 않음. 범위 밖이면 대상 없음.
-- 권한: 서버 전용 — REVOKE ALL FROM PUBLIC, anon, authenticated · GRANT service_role.
-- 적용 순서: crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh). 코드(크론)보다 먼저 적용한다. #883·#884·#885 가 먼저 적용돼 있어야 한다.
-- ROLLBACK(코드를 먼저 되돌린 뒤): DROP FUNCTION IF EXISTS public.get_return_remind_hours_targets(integer, integer); DROP FUNCTION IF EXISTS public.claim_return_register_hours_targets(integer, integer, integer, integer, integer);

CREATE OR REPLACE FUNCTION public.get_return_remind_hours_targets(
  p_hours integer,
  p_limit integer DEFAULT 100
)
RETURNS TABLE(reservation_id bigint, user_id uuid, phone text, product_name text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
#variable_conflict use_column
BEGIN
  IF p_hours IS NULL OR p_hours < 1 OR p_hours > 24 THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT t.rid, t.uid, t.phone,
         CASE WHEN t.cnt > 1 THEN t.pname || ' 외 ' || (t.cnt - 1)::text || '개 상품' ELSE t.pname END
    FROM (
      SELECT DISTINCT ON (g.okey)
             rr.id AS rid, rr.user_id AS uid, up.phone AS phone,
             COALESCE(ppar.name, p.name) AS pname,
             COUNT(*) OVER (PARTITION BY g.okey) AS cnt
        FROM rental_reservations rr
        LEFT JOIN user_profiles up ON up.id = rr.user_id
        LEFT JOIN products p ON p.id = rr.product_id
        LEFT JOIN products ppar ON ppar.id = p.parent_product_id
        CROSS JOIN LATERAL (
          SELECT COALESCE((SELECT MIN(oi.order_id)::text FROM order_items oi WHERE oi.reservation_id = rr.id),
                          'r' || rr.id::text) AS okey
        ) g
        CROSS JOIN LATERAL (
          SELECT ((rr.end_date::text || ' ' ||
                   CASE WHEN rr.return_time ~ '^([01]?[0-9]|2[0-3]):[0-5][0-9]$' THEN rr.return_time ELSE '18:00' END)::timestamp
                  AT TIME ZONE 'Asia/Seoul') AS ret_at
        ) x
       WHERE rr.end_date IS NOT NULL
         AND rr.status IN ('in_use', 'return_requested')
         AND (rr.return_method IS NULL OR rr.return_method NOT IN ('epost', 'delivery', 'crazydelivery', 'airport', 'quick', 'locker'))
         AND now() >= x.ret_at - make_interval(hours => p_hours)
         AND now() <  x.ret_at - make_interval(hours => p_hours) + interval '1 hour'
         AND now() <  x.ret_at + interval '1 hour'
         AND NOT EXISTS (
           SELECT 1
             FROM chat_sessions cs
             JOIN chat_messages cm ON cm.session_id = cs.id
            WHERE cs.user_id = rr.user_id
              AND cm.action_payload->>'type' = 'return_remind'
              AND cm.created_at >= x.ret_at - make_interval(hours => p_hours)
              AND cm.action_payload->>'action_url' IN (
                SELECT '/account/rental/' || s.id::text || '/history'
                  FROM (SELECT rr.id AS id
                        UNION
                        SELECT oi3.reservation_id
                          FROM order_items oi3
                         WHERE oi3.order_id::text = g.okey AND oi3.reservation_id IS NOT NULL) s)
         )
       ORDER BY g.okey, rr.id
    ) t
   ORDER BY t.rid
   LIMIT p_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.get_return_remind_hours_targets(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_return_remind_hours_targets(integer, integer) TO service_role;

DO $patch$
DECLARE
  v_def text;
  v_new text;
  v_cnt int;
  v_pairs text[][] := ARRAY[
    ARRAY['claim_return_register_clock_targets', 'claim_return_register_hours_targets'],
    ARRAY['p_visit_minutes', 'p_visit_hours'],
    ARRAY['p_quick_minutes', 'p_quick_hours'],
    ARRAY['p_locker_minutes', 'p_locker_hours'],
    ARRAY['p_courier_minutes', 'p_courier_hours'],
    ARRAY[E'((b.edate::timestamp + make_interval(mins => b.mins)) AT TIME ZONE ''Asia/Seoul'') AS due_at',
          E'(b.ret_at - make_interval(hours => b.mins)) AS due_at'],
    ARRAY['WHERE b.mins IS NOT NULL', 'WHERE b.mins BETWEEN 1 AND 24']
  ];
  i int;
BEGIN
  SELECT pg_get_functiondef('public.claim_return_register_clock_targets(integer, integer, integer, integer, integer)'::regprocedure) INTO v_def;
  IF v_def IS NULL THEN RAISE EXCEPTION 'claim_return_register_clock_targets(5 args) not found — #885 먼저'; END IF;
  v_new := v_def;
  FOR i IN 1..array_length(v_pairs, 1) LOOP
    v_cnt := (length(v_def) - length(replace(v_def, v_pairs[i][1], ''))) / length(v_pairs[i][1]);
    IF v_cnt < 1 THEN RAISE EXCEPTION '#886 anchor % not found', i; END IF;
    IF i >= 6 AND v_cnt <> 1 THEN RAISE EXCEPTION '#886 anchor % mismatch (%)', i, v_cnt; END IF;
    v_new := replace(v_new, v_pairs[i][1], v_pairs[i][2]);
  END LOOP;
  EXECUTE v_new;
  REVOKE ALL ON FUNCTION public.claim_return_register_hours_targets(integer, integer, integer, integer, integer) FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.claim_return_register_hours_targets(integer, integer, integer, integer, integer) TO service_role;
END
$patch$;
