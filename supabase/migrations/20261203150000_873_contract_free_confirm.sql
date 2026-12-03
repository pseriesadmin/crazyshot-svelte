-- Migration 873: 계약서 0원 결제 확정 — 서명 확인 + 쿠폰·포인트 소진 + 확정을 한 트랜잭션으로
--
-- 문제(2026-12-03 sp5): api/contracts/[token]/pay-mock 이 서명 여부를 보지 않고 결제완료를 기록했다.
--   서명 전에 호출하면 쿠폰은 사용 처리되지 않고, 나중 서명 때 예약이 확정됐다.
--   서명 뒤에도 소진이 확정 뒤에 따로 실행돼, 같은 쿠폰으로 만든 0원 주문 두 건이 모두 확정됐다.
-- 해결: service_role 전용 confirm_free_contract_order — 줄·주문을 잠그고 서명·0원을 확인한 뒤
--   use_coupons·use_points 를 먼저 실행하고, 성공해야 확정한다. 하나라도 실패하면 전부 되돌린다.
-- 적용 순서: #872 뒤. 코드 배포보다 먼저 적용해야 한다(pay-mock 이 이 함수를 부른다).
--
-- ROLLBACK: DROP FUNCTION public.confirm_free_contract_order(bigint, uuid[]); (pay-mock 코드를 먼저 되돌린다)

CREATE OR REPLACE FUNCTION public.confirm_free_contract_order(
  p_reservation_id      bigint,
  p_fallback_coupon_ids uuid[] DEFAULT '{}'::uuid[]
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
DECLARE
  v_order_id bigint;
  v_user_id  uuid;
  v_status   text;
  v_final    numeric;
  v_points   integer;
  v_coupons  uuid[];
  v_res      jsonb;
  v_code     text;
  v_used     boolean := false;
  v_deducted integer := 0;
BEGIN
  SELECT oi.order_id INTO v_order_id FROM order_items oi WHERE oi.reservation_id = p_reservation_id LIMIT 1;
  IF v_order_id IS NULL THEN
    RAISE EXCEPTION 'ORDER_REQUIRED';
  END IF;

  PERFORM 1 FROM rental_reservations rr
   WHERE rr.id IN (SELECT oi.reservation_id FROM order_items oi WHERE oi.order_id = v_order_id)
   ORDER BY rr.id
   FOR UPDATE;

  SELECT o.final_amount, COALESCE(o.selected_points, 0) INTO v_final, v_points
    FROM orders o WHERE o.id = v_order_id
     FOR UPDATE;

  -- 잠근 뒤에 읽는다 — 동시 요청의 두 번째는 여기서 이미 확정된 것을 본다
  SELECT rr.status, rr.user_id INTO v_status, v_user_id FROM rental_reservations rr WHERE rr.id = p_reservation_id;
  IF v_status IS DISTINCT FROM 'hold' THEN
    RETURN jsonb_build_object('already', true, 'confirmed', v_status = 'confirmed');
  END IF;

  -- 서명 판정은 try_confirm_reservation(#397)과 같다 — 같은 주문의 어느 예약 계약이든 서명돼 있으면 된다
  IF NOT EXISTS (
    SELECT 1 FROM contracts c
      JOIN contract_signings cs ON cs.contract_id = c.id
     WHERE cs.signed_at IS NOT NULL
       AND c.reservation_id IN (SELECT oi.reservation_id FROM order_items oi WHERE oi.order_id = v_order_id)
  ) THEN
    RAISE EXCEPTION 'NOT_SIGNED';
  END IF;

  IF v_final IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'NOT_FREE';
  END IF;

  -- 확정보다 먼저 소진한다(#872 와 같은 순서)
  SELECT COALESCE(array_agg(oc.user_coupon_id), '{}'::uuid[]) INTO v_coupons
    FROM order_coupons oc WHERE oc.order_id = v_order_id AND oc.user_coupon_id IS NOT NULL;
  IF cardinality(v_coupons) = 0 THEN
    v_coupons := COALESCE(p_fallback_coupon_ids, '{}'::uuid[]);  -- 다중쿠폰 이전 주문
  END IF;

  IF cardinality(v_coupons) > 0 THEN
    v_res := public.use_coupons(v_user_id, v_order_id, v_coupons);  -- 부적격이면 COUPON_STACK_REJECTED 예외
    IF NOT COALESCE((v_res ->> 'ok')::boolean, false) THEN
      RAISE EXCEPTION 'COUPON_STACK_REJECTED:-:%', COALESCE(v_res ->> 'error', 'UNKNOWN');
    END IF;
    v_used := true;
    SELECT x ->> 'redeemed_code' INTO v_code
      FROM jsonb_array_elements(v_res -> 'results') AS x
     WHERE x ->> 'redeemed_code' IS NOT NULL
     LIMIT 1;
    -- use_coupons 가 합계를 다시 계산하므로 저장값을 다시 읽는다
    SELECT o.final_amount, COALESCE(o.selected_points, 0) INTO v_final, v_points FROM orders o WHERE o.id = v_order_id;
    IF v_final IS DISTINCT FROM 0 THEN
      RAISE EXCEPTION 'NOT_FREE';
    END IF;
  END IF;

  -- 이 주문의 차감 기록이 이미 있으면 다시 빼지 않는다
  IF v_points > 0 AND NOT EXISTS (
    SELECT 1 FROM point_transactions pt
     WHERE pt.type = 'use' AND pt.ref_type = 'order' AND pt.ref_id = v_order_id::text
  ) THEN
    v_res := public.use_points(v_user_id, v_points, v_order_id);
    IF NOT COALESCE((v_res ->> 'ok')::boolean, false) THEN
      RAISE EXCEPTION 'POINTS_REJECTED: %', COALESCE(v_res ->> 'error', 'UNKNOWN');
    END IF;
    v_deducted := COALESCE((v_res ->> 'deducted')::integer, 0);
  END IF;

  PERFORM public.mark_reservation_payment_confirmed_order(p_reservation_id);
  IF NOT EXISTS (SELECT 1 FROM rental_reservations rr WHERE rr.id = p_reservation_id AND rr.status = 'confirmed') THEN
    RAISE EXCEPTION 'CONFIRM_FAILED';
  END IF;

  RETURN jsonb_build_object(
    'already', false, 'confirmed', true,
    'coupon_used', v_used, 'redeemed_code', v_code, 'points_deducted', v_deducted
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.confirm_free_contract_order(bigint, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_free_contract_order(bigint, uuid[]) TO service_role;
