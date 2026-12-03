-- Migration 870: 신청 후 반납 방법을 바꿀 때 배송비 반영
--
-- 문제(SEC-4): 수령이 배송인 예약은 신청 뒤 반납을 '배송'으로 바꿔도 총액이 그대로라 왕복 배송비를 받지 못했다.
-- 규칙(2026-12-03 Stephen 확정):
--   · 결제·계약 전 주문: 배송 반납으로 바꾸면 배송비를 다시 계산해 총액에 반영하고, 되돌리면 뺀다.
--   · 계약서 작성·발송 또는 결제 뒤: 배송 반납으로 바꿀 수 없다(RETURN_DELIVERY_LOCKED — 상담채팅 안내).
--     배송에서 방문 등으로 바꾸는 것은 지금처럼 되고, 총액은 건드리지 않는다.
-- 금액은 배송 여부가 달라질 때만 손댄다. 배송비 = private.calc_order_delivery_fee(#811·#868),
-- 쿠폰·포인트는 create_reservation_order 와 같은 함수(apply_order_coupon_discounts·normalize_point_use)로 다시 맞춘다.
-- 적용 순서: #864 · #868 → 서버 코드(409 안내) → #870. 코드보다 먼저 적용하면 거절 사유가 일반 오류로 보인다.

DO $do$
BEGIN
  IF to_regprocedure('private.calc_order_delivery_fee(uuid, bigint[])') IS NULL
     OR to_regprocedure('private.is_reservation_order_editable(bigint)') IS NULL
     OR to_regprocedure('public.change_reservation_return_method(uuid, bigint, text)') IS NULL THEN
    RAISE EXCEPTION '#811 · #864 를 먼저 적용해야 합니다';
  END IF;
END
$do$;

CREATE OR REPLACE FUNCTION public.change_reservation_return_method(
  p_user_id        uuid,
  p_reservation_id bigint,
  p_return_method  text
)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
DECLARE
  r              RECORD;
  o              RECORD;
  v_order_id     bigint;
  v_sib          bigint[];
  v_active       bigint[];
  v_was_delivery boolean;
  v_is_delivery  boolean;
  v_locked       boolean := false;
  v_fee          integer;
  v_coupon       numeric;
  v_points       integer;
BEGIN
  IF NULLIF(btrim(COALESCE(p_return_method, '')), '') IS NULL THEN
    RAISE EXCEPTION 'RETURN_METHOD_REQUIRED: 반납 방법을 선택해 주세요.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM rental_reservations WHERE id = p_reservation_id AND user_id = p_user_id) THEN
    RAISE EXCEPTION 'RESERVATION_NOT_FOUND: 예약을 찾을 수 없습니다.';
  END IF;

  -- 잠금 순서: 주문의 예약 줄(id 순) → 주문 (#865·#869 와 같다)
  SELECT oi.order_id INTO v_order_id FROM order_items oi WHERE oi.reservation_id = p_reservation_id LIMIT 1;
  IF v_order_id IS NULL THEN
    v_sib := ARRAY[p_reservation_id];
  ELSE
    SELECT array_agg(oi.reservation_id) INTO v_sib
      FROM order_items oi WHERE oi.order_id = v_order_id AND oi.reservation_id IS NOT NULL;
  END IF;

  PERFORM 1 FROM rental_reservations WHERE id = ANY (v_sib) ORDER BY id FOR UPDATE;

  -- 잠금을 기다리는 사이 신청이 끝났거나 줄이 늘었으면, 앞에서 읽은 주문 정보로는 판단하지 않는다
  IF (SELECT oi.order_id FROM order_items oi WHERE oi.reservation_id = p_reservation_id LIMIT 1) IS DISTINCT FROM v_order_id
     OR (v_order_id IS NOT NULL AND EXISTS (
           SELECT 1 FROM order_items oi
            WHERE oi.order_id = v_order_id AND oi.reservation_id IS NOT NULL AND NOT (oi.reservation_id = ANY (v_sib)))) THEN
    RAISE EXCEPTION 'ORDER_CHANGED: 예약 내용이 방금 바뀌었습니다. 다시 시도해 주세요.';
  END IF;

  SELECT status, pickup_method, return_method, pickup_time, return_time, pickup_point_id, return_point_id
    INTO r
    FROM rental_reservations
   WHERE id = p_reservation_id AND user_id = p_user_id;

  IF r.status NOT IN ('hold', 'pending', 'confirmed', 'shipped') THEN
    RAISE EXCEPTION 'RETURN_METHOD_LOCKED: 반납 방법을 변경할 수 없는 상태입니다.';
  END IF;

  -- 배송 여부 판정은 배송비 계산(calc_order_delivery_fee)과 같다
  v_was_delivery := EXISTS (SELECT 1 FROM rental_method_options m
                             WHERE m.method_key = r.return_method AND m.method_key <> 'quick'
                               AND m.is_delivery_type AND m.deleted_at IS NULL);
  v_is_delivery  := EXISTS (SELECT 1 FROM rental_method_options m
                             WHERE m.method_key = p_return_method AND m.method_key <> 'quick'
                               AND m.is_delivery_type AND m.deleted_at IS NULL);

  IF v_order_id IS NOT NULL AND v_was_delivery IS DISTINCT FROM v_is_delivery THEN
    SELECT user_id, total_amount, discount_amount, coupon_discount_amount, selected_points
      INTO o FROM orders WHERE id = v_order_id FOR UPDATE;

    IF o.user_id IS DISTINCT FROM p_user_id THEN
      RAISE EXCEPTION 'RESERVATION_NOT_FOUND: 예약을 찾을 수 없습니다.';
    END IF;

    v_locked := private.is_reservation_order_editable(p_reservation_id) <> 'ok'
      OR EXISTS (
        SELECT 1 FROM contracts c
         WHERE c.reservation_id = ANY (v_sib) AND c.deleted_at IS NULL
           AND (c.html_document IS NOT NULL OR c.canvas_document IS NOT NULL OR c.spreadsheet_document IS NOT NULL
                OR COALESCE(c.content_blocks, '[]'::jsonb) <> '[]'::jsonb
                OR EXISTS (SELECT 1 FROM contract_signings cs WHERE cs.contract_id = c.id AND cs.sent_at IS NOT NULL))
      );

    IF v_locked AND v_is_delivery THEN
      RAISE EXCEPTION 'RETURN_DELIVERY_LOCKED: 계약 진행 또는 결제 이후에는 배송 반납으로 바꿀 수 없습니다.';
    END IF;
  END IF;

  PERFORM private.apply_reservation_shipment_method(
    p_user_id         => p_user_id,
    p_reservation_id  => p_reservation_id,
    p_pickup_method   => COALESCE(r.pickup_method, 'visit'),
    p_return_method   => p_return_method,
    p_pickup_time     => r.pickup_time,
    p_return_time     => r.return_time,
    p_pickup_point_id => r.pickup_point_id,
    -- 반납 지점은 방법이 그대로일 때만 유지한다(다른 방법의 지점은 의미가 없다)
    p_return_point_id => CASE WHEN p_return_method IS NOT DISTINCT FROM r.return_method THEN r.return_point_id END
  );

  IF v_order_id IS NULL OR v_was_delivery IS NOT DISTINCT FROM v_is_delivery OR v_locked THEN
    RETURN;
  END IF;

  SELECT array_agg(id) INTO v_active
    FROM rental_reservations WHERE id = ANY (v_sib) AND status NOT IN ('cancelled', 'expired');

  v_fee := private.calc_order_delivery_fee(p_user_id, v_active);

  -- 배송비 쿠폰은 배송비 한도로 잘리므로 배송비가 바뀌면 쿠폰 할인도 다시 계산한다
  v_coupon := COALESCE(o.coupon_discount_amount, 0);
  IF EXISTS (SELECT 1 FROM order_coupons oc WHERE oc.order_id = v_order_id) THEN
    SELECT h.coupon_discount INTO v_coupon
      FROM public.apply_order_coupon_discounts(v_order_id, o.total_amount, public.order_first_day_base(v_order_id), v_fee) h;
  END IF;

  v_points := public.normalize_point_use(
    p_user_id, COALESCE(o.selected_points, 0),
    o.total_amount - COALESCE(o.discount_amount, 0) - v_coupon + v_fee);

  UPDATE orders
     SET delivery_fee = v_fee,
         coupon_discount_amount = v_coupon,
         selected_points = v_points,
         final_amount = GREATEST(o.total_amount - COALESCE(o.discount_amount, 0) - v_coupon - v_points + v_fee, 0)
   WHERE id = v_order_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.change_reservation_return_method(uuid, bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.change_reservation_return_method(uuid, bigint, text) TO service_role;
