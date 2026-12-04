-- Migration #879: 예약접수안내 카드의 옵션 목록을 예약(주문) 전체 기준으로
-- 접수안내가 장비별 1장에서 예약 1건당 1장으로 바뀌어, 대표 예약행의 옵션만 실으면 다른 장비의 옵션이 빠진다.
-- 같은 주문의 살아 있는 예약행 옵션을 이름별 수량 합계로 싣는다. 주문이 없는 예약은 기존과 같다.
-- 순서: 이 파일 → 서버 코드 (반대 순서여도 오류는 없고 다른 장비의 옵션만 카드에서 빠진다). Stage → Production.
-- ROLLBACK: 아래 치환을 반대로 적용(#835·#840 의 `WHERE ro.reservation_id = p_reservation_id;` 블록 복원).

DO $do$
DECLARE
  v_def text;
  v_new text;
BEGIN
  v_def := pg_get_functiondef('public.send_rental_chat_notification(bigint, text, text, text)'::regprocedure);
  IF position('hold-card-order-options-879' IN v_def) > 0 THEN RETURN; END IF;

  v_new := regexp_replace(
    v_def,
    'SELECT jsonb_agg\(\s*jsonb_build_object\(''name'', ro\.option_name, ''qty'', ro\.qty\)\s*ORDER BY ro\.created_at\s*\)\s*INTO v_options\s*FROM reservation_options ro\s*WHERE ro\.reservation_id = p_reservation_id;',
    $new$-- hold-card-order-options-879
    SELECT jsonb_agg(jsonb_build_object('name', t.name, 'qty', t.qty) ORDER BY t.first_at, t.name)
    INTO v_options
    FROM (
      SELECT ro.option_name AS name, SUM(ro.qty)::int AS qty, MIN(ro.created_at) AS first_at
      FROM reservation_options ro
      WHERE ro.reservation_id = p_reservation_id
         OR ro.reservation_id IN (
              SELECT oi2.reservation_id
              FROM order_items oi2
              JOIN rental_reservations r2 ON r2.id = oi2.reservation_id
              WHERE oi2.order_id = (SELECT oi.order_id FROM order_items oi WHERE oi.reservation_id = p_reservation_id LIMIT 1)
                AND r2.status::text NOT IN ('cancelled', 'expired')
            )
      GROUP BY ro.option_name
    ) t;$new$
  );
  IF v_new = v_def THEN RAISE EXCEPTION '879: send_rental_chat_notification 형태가 예상과 다릅니다'; END IF;
  EXECUTE v_new;
END
$do$;
