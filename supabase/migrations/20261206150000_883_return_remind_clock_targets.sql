-- Migration #883: 반납 예정 알림(return_remind)을 '반납일 당일 지정 시각(HH:MM)'에 발송 (2026-12-06, Stephen 지시)
-- 배경: 반납 예정 알림은 매일 KST 09:00(UTC 00:00) 크론 1회로 고정이었다. 반납정보 등록요청(#825)처럼 CMS 푸시알림 설정에서 시각을 고르게 한다.
-- 변경: get_return_remind_clock_targets(p_minutes, p_limit) 신설 — get_return_remind_targets(#658·#722 이후 현행)와 같은 대상·같은 반환 모양·같은 주문 묶음·같은 당일 중복 방지,
--       다른 점 ① 날짜·하루 경계를 KST 로 계산(기존은 서버 시간대 CURRENT_DATE — 09:00 한 번만 돌아 UTC=KST 날짜가 같았지만 임의 시각에서는 어긋난다)
--            ② 지정 시각(p_minutes = 하루 0시부터의 분)이 지난 뒤에만 반환.
-- 변경하지 않는 것: get_return_remind_targets(옛 함수 — 코드 배포 순서 사고를 막기 위해 남겨 둔다. 정리는 이후).
-- 권한: 서버 전용 — REVOKE ALL FROM PUBLIC, anon, authenticated · GRANT service_role.
-- 적용 순서: crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh). 코드(크론)보다 먼저 적용한다.
-- ROLLBACK(코드를 먼저 되돌린 뒤): DROP FUNCTION IF EXISTS public.get_return_remind_clock_targets(integer, integer);

CREATE OR REPLACE FUNCTION public.get_return_remind_clock_targets(
  p_minutes integer,
  p_limit   integer DEFAULT 100
)
RETURNS TABLE(reservation_id bigint, user_id uuid, phone text, product_name text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
#variable_conflict use_column
DECLARE
  v_today     date        := (now() AT TIME ZONE 'Asia/Seoul')::date;
  v_day_start timestamptz := ((now() AT TIME ZONE 'Asia/Seoul')::date::timestamp AT TIME ZONE 'Asia/Seoul');
BEGIN
  IF p_minutes IS NULL OR p_minutes < 0 OR p_minutes > 1439 THEN
    RETURN;
  END IF;
  -- 지정 시각 전에는 대상 없음
  IF now() < v_day_start + make_interval(mins => p_minutes) THEN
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
       WHERE rr.end_date = v_today
         AND rr.status IN ('in_use', 'return_requested')
         AND (rr.return_method IS NULL OR rr.return_method NOT IN ('epost', 'delivery', 'crazydelivery', 'airport', 'quick', 'locker'))
         AND NOT EXISTS (
           SELECT 1
             FROM chat_sessions cs
             JOIN chat_messages cm ON cm.session_id = cs.id
            WHERE cs.user_id = rr.user_id
              AND cm.action_payload->>'type' = 'return_remind'
              AND cm.created_at >= v_day_start
              AND cm.created_at <  v_day_start + interval '1 day'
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

REVOKE ALL ON FUNCTION public.get_return_remind_clock_targets(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_return_remind_clock_targets(integer, integer) TO service_role;
