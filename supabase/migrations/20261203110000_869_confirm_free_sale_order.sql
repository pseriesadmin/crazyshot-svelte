-- Migration 869: 0원 판매 주문 확정을 줄을 잠근 채 처리
--
-- 문제(2026-12-03 sp5, 코드 확인): pay-free 는 0원·판매 단독을 확인한 뒤 mark_reservation_payment_confirmed_order 를
--   부르는데, 그 함수는 "부르는 시점에 주문에 있는 모든 줄"을 결제 확인 처리한다. 확인과 처리 사이에 줄이 덧붙으면
--   돈을 내지 않고 결제 확인 표시를 받는다.
-- 규칙: 예약 줄 → 주문 순서로 잠근 뒤(create_reservation_order 와 같은 순서, 주문 잠금은 줄 추가의 FK 확인도 막는다)
--   서버가 확인한 줄 목록과 같고, 0원이고, 전부 미결제 hold 판매전용(상품 기준)이며 저장 배송비가 지금 계산(#868)과 같을 때만 확정한다.
--   한 줄이라도 확정되지 않으면 전부 되돌린다.
-- 적용 순서: #868 → 이 함수 → 서버 코드 배포(코드를 먼저 배포하면 0원 확정이 실패한다).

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

  FOREACH v_id IN ARRAY v_ids LOOP
    IF NOT public.mark_reservation_payment_confirmed(v_id) THEN
      RAISE EXCEPTION 'CONFIRM_FAILED: 주문 확정에 실패했습니다.';
    END IF;
  END LOOP;

  RETURN QUERY
    SELECT v_points,
           COALESCE((SELECT array_agg(oc.user_coupon_id) FROM order_coupons oc
                      WHERE oc.order_id = p_order_id AND oc.user_coupon_id IS NOT NULL), '{}'::uuid[]);
END;
$function$;

REVOKE ALL ON FUNCTION public.confirm_free_sale_order(uuid, bigint, bigint[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_free_sale_order(uuid, bigint, bigint[]) TO service_role;
