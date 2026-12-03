-- Migration 872: 0원 판매 확정과 쿠폰·포인트 소진을 한 트랜잭션으로
--
-- 문제(2026-12-03 sp5, Stage 재현): #869 는 저장된 0원만 보고 확정하고, 소진은 확정 뒤 서버 코드가 따로 했다.
--   같은 쿠폰·포인트로 0원 주문 두 건을 만들어 차례로 확정하면 둘 다 확정됐다.
-- 해결: confirm_free_sale_order 안에서 use_coupons·use_points 를 먼저 실행하고, 실패하면 전부 되돌린다.
--   반환값은 (0, '{}') — 배포된 서버 코드가 다시 소진하지 않는다. DB 와 코드 배포 순서에 의존하지 않는다.
-- 적용 순서: #869 뒤.
--
-- ROLLBACK: 20261203110000_869_confirm_free_sale_order.sql 의 CREATE OR REPLACE 를 다시 실행.

DO $do$
BEGIN
  IF to_regprocedure('public.confirm_free_sale_order(uuid,bigint,bigint[])') IS NULL THEN
    RAISE EXCEPTION '869 를 먼저 적용해야 합니다 (confirm_free_sale_order 없음)';
  END IF;
END
$do$;

CREATE OR REPLACE FUNCTION public.confirm_free_sale_order(
  p_user_id         uuid,
  p_order_id        bigint,
  p_reservation_ids bigint[]
)
 RETURNS TABLE(selected_points integer, user_coupon_ids uuid[])
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
DECLARE
  v_final    numeric;
  v_points   integer;
  v_ids      bigint[];
  v_expected bigint[];
  v_id       bigint;
  v_coupons  uuid[];
  v_res      jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM orders o WHERE o.id = p_order_id AND o.user_id = p_user_id) THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND';
  END IF;

  PERFORM 1 FROM rental_reservations rr
   WHERE rr.id IN (SELECT oi.reservation_id FROM order_items oi WHERE oi.order_id = p_order_id)
   ORDER BY rr.id
   FOR UPDATE;

  SELECT o.final_amount, COALESCE(o.selected_points, 0) INTO v_final, v_points
    FROM orders o WHERE o.id = p_order_id
     FOR UPDATE;

  -- 잠근 뒤에 다시 읽는다
  SELECT array_agg(DISTINCT oi.reservation_id ORDER BY oi.reservation_id) INTO v_ids
    FROM order_items oi WHERE oi.order_id = p_order_id AND oi.reservation_id IS NOT NULL;
  SELECT array_agg(DISTINCT x ORDER BY x) INTO v_expected FROM unnest(p_reservation_ids) AS x;

  IF v_ids IS NULL OR v_ids IS DISTINCT FROM v_expected THEN
    RAISE EXCEPTION 'ORDER_CHANGED: 주문 내용이 바뀌었습니다. 다시 시도해 주세요.';
  END IF;

  IF EXISTS (SELECT 1 FROM rental_reservations rr WHERE rr.id = ANY(v_ids) AND rr.user_id IS DISTINCT FROM p_user_id) THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM rental_reservations rr WHERE rr.id = ANY(v_ids) AND rr.status <> 'confirmed') THEN
    RAISE EXCEPTION 'ALREADY_PAID';
  END IF;

  IF v_final IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'NOT_FREE: 결제금액이 0원이 아닌 주문입니다.';
  END IF;

  IF NOT private.is_unpaid_sale_only_order(v_ids[1]) THEN
    RAISE EXCEPTION 'NOT_DIRECT_PAY: 바로 확정할 수 없는 주문입니다.';
  END IF;

  -- 신청 뒤 수령 방법이 바뀌었으면 저장된 배송비와 다르다 — 줄을 잠근 상태에서 다시 계산해 대조한다
  IF public.quote_checkout_delivery_fee(p_user_id, v_ids)
     IS DISTINCT FROM (SELECT COALESCE(o.delivery_fee, 0)::integer FROM orders o WHERE o.id = p_order_id) THEN
    RAISE EXCEPTION 'FEE_CHANGED: 배송비가 달라졌습니다. 다시 신청해 주세요.';
  END IF;

  -- 쿠폰·포인트 소진이 모두 성공해야 확정한다(같은 트랜잭션 — 하나라도 실패하면 전부 되돌린다, #872).
  -- 확정보다 먼저 소진한다: 첫 대여 전용 같은 조건이 이 주문 자체를 지난 대여로 세지 않게.
  SELECT COALESCE(array_agg(oc.user_coupon_id), '{}'::uuid[]) INTO v_coupons
    FROM order_coupons oc WHERE oc.order_id = p_order_id AND oc.user_coupon_id IS NOT NULL;
  IF cardinality(v_coupons) > 0 THEN
    v_res := public.use_coupons(p_user_id, p_order_id, v_coupons);  -- 부적격이면 COUPON_STACK_REJECTED 예외
    IF NOT COALESCE((v_res ->> 'ok')::boolean, false) THEN
      RAISE EXCEPTION 'COUPON_STACK_REJECTED:%', COALESCE(v_res ->> 'error', 'UNKNOWN');
    END IF;
    -- use_coupons 가 합계를 다시 계산하므로 저장값을 다시 읽는다
    SELECT o.final_amount, COALESCE(o.selected_points, 0) INTO v_final, v_points FROM orders o WHERE o.id = p_order_id;
    IF v_final IS DISTINCT FROM 0 THEN
      RAISE EXCEPTION 'NOT_FREE: 결제금액이 0원이 아닌 주문입니다.';
    END IF;
  END IF;

  IF v_points > 0 THEN
    v_res := public.use_points(p_user_id, v_points, p_order_id);
    IF NOT COALESCE((v_res ->> 'ok')::boolean, false) THEN
      RAISE EXCEPTION 'POINTS_REJECTED: %', COALESCE(v_res ->> 'error', 'UNKNOWN');
    END IF;
  END IF;

  FOREACH v_id IN ARRAY v_ids LOOP
    IF NOT public.mark_reservation_payment_confirmed(v_id) THEN
      RAISE EXCEPTION 'CONFIRM_FAILED: 주문 확정에 실패했습니다.';
    END IF;
  END LOOP;

  -- 이미 소진했으므로 호출부가 다시 소진하지 않게 빈 값을 돌려준다(#869 와 같은 반환 모양)
  RETURN QUERY SELECT 0, '{}'::uuid[];
END;
$function$;

REVOKE ALL ON FUNCTION public.confirm_free_sale_order(uuid, bigint, bigint[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_free_sale_order(uuid, bigint, bigint[]) TO service_role;
