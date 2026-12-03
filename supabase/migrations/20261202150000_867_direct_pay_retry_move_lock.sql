-- Migration 867: 865 검수 지적 2건 보완
--
--  ① 판매전용 "단독" 직접결제는 [결제하기]를 다시 누르면 수령 방법을 다시 저장한다. 865 가 이를 막아 재결제가 안 됐다.
--     → 주문의 모든 줄이 판매전용이고 결제 전(hold·payment_confirmed_at 없음)이면 수령 방법 저장을 허용한다.
--       판매 줄의 금액은 수령 방법·시각에 따라 달라지지 않는다. 판정은 상품의 sale_only(부모 우선)이며
--       고객이 바꿀 수 있는 duration_type 은 보지 않는다.
--  ② move_reservation_options(#863)가 예약 줄을 잠그지 않아 신청과 겹치면 옵션 청구가 어긋났다.
-- 적용 순서: 865 뒤. 862·863·865 를 다시 적용하면 이 파일(867)도 다시 적용한다. 865 만 적용하면 판매전용 재결제가 막히므로 함께 적용한다.
--
-- public-callable: set_reservation_shipment_method — 장바구니가 로그인 세션으로 직접 호출(함수 안에서 본인 예약·신청 전 또는 결제 전 판매전용만 처리)

CREATE OR REPLACE FUNCTION private.is_unpaid_sale_only_order(p_reservation_id bigint)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (SELECT 1 FROM order_items WHERE reservation_id = p_reservation_id)
     AND NOT EXISTS (
       SELECT 1
         FROM order_items mine
         JOIN order_items oi ON oi.order_id = mine.order_id
         LEFT JOIN rental_reservations rr ON rr.id = oi.reservation_id
         LEFT JOIN products p ON p.id = rr.product_id
         LEFT JOIN products parent ON parent.id = p.parent_product_id
        WHERE mine.reservation_id = p_reservation_id
          AND (rr.id IS NULL
               OR rr.status <> 'hold'
               OR rr.payment_confirmed_at IS NOT NULL
               OR NOT COALESCE(parent.sale_only, p.sale_only, false))
     )
$function$;

REVOKE ALL ON FUNCTION private.is_unpaid_sale_only_order(bigint) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.set_reservation_shipment_method(
  p_reservation_id        bigint,
  p_pickup_method         text,
  p_return_method         text DEFAULT NULL,
  p_pickup_time           text DEFAULT NULL,
  p_return_time           text DEFAULT NULL,
  p_pickup_address_road   text DEFAULT NULL,
  p_pickup_address_detail text DEFAULT NULL,
  p_pickup_request_note   text DEFAULT NULL,
  p_return_request_note   text DEFAULT NULL,
  p_pickup_point_id       uuid DEFAULT NULL,
  p_return_point_id       uuid DEFAULT NULL,
  p_pickup_postal_code    text DEFAULT NULL
)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
DECLARE
  v_status TEXT;
BEGIN
  SELECT status INTO v_status
    FROM rental_reservations
   WHERE id = p_reservation_id AND user_id = auth.uid()
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF v_status NOT IN ('draft', 'hold')
     OR (EXISTS (SELECT 1 FROM order_items oi WHERE oi.reservation_id = p_reservation_id)
         AND NOT private.is_unpaid_sale_only_order(p_reservation_id)) THEN
    RAISE EXCEPTION 'ORDER_ALREADY_SUBMITTED: 신청을 마친 예약은 예약 수정에서 변경해 주세요.';
  END IF;

  PERFORM private.apply_reservation_shipment_method(
    auth.uid(),
    p_reservation_id, p_pickup_method, p_return_method, p_pickup_time, p_return_time,
    p_pickup_address_road, p_pickup_address_detail, p_pickup_request_note, p_return_request_note,
    p_pickup_point_id, p_return_point_id, p_pickup_postal_code
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.set_reservation_shipment_method(bigint, text, text, text, text, text, text, text, text, uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_reservation_shipment_method(bigint, text, text, text, text, text, text, text, text, uuid, uuid, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.move_reservation_options(
  p_user_id UUID,
  p_old_reservation_id bigint,
  p_new_reservation_id bigint
)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_old_main UUID;
  v_new_main UUID;
  v_moved INTEGER;
BEGIN
  -- 신청(create_reservation_order)과 같은 줄을 id 순으로 먼저 잠가, 아래 신청 여부 확인 뒤에 신청이 끼어들지 않게 한다(#867)
  PERFORM 1 FROM rental_reservations
   WHERE id IN (p_old_reservation_id, p_new_reservation_id) AND user_id = p_user_id
   ORDER BY id
   FOR UPDATE;

  SELECT COALESCE(p.parent_product_id, rr.product_id) INTO v_old_main
    FROM rental_reservations rr LEFT JOIN products p ON p.id = rr.product_id
   WHERE rr.id = p_old_reservation_id AND rr.user_id = p_user_id AND rr.status = 'hold';
  SELECT COALESCE(p.parent_product_id, rr.product_id) INTO v_new_main
    FROM rental_reservations rr LEFT JOIN products p ON p.id = rr.product_id
   WHERE rr.id = p_new_reservation_id AND rr.user_id = p_user_id AND rr.status = 'hold';

  IF v_old_main IS NULL OR v_new_main IS NULL OR v_old_main <> v_new_main
     OR p_old_reservation_id = p_new_reservation_id
     OR EXISTS (SELECT 1 FROM order_items oi WHERE oi.reservation_id IN (p_old_reservation_id, p_new_reservation_id))
     OR EXISTS (SELECT 1 FROM reservation_options ro WHERE ro.reservation_id = p_new_reservation_id) THEN
    RAISE EXCEPTION 'RESERVATION_NOT_MOVABLE: 옵션을 옮길 수 없는 예약입니다.';
  END IF;

  -- 옛 예약이 잡고 있던 옵션 실물을 먼저 놓아야 새 예약에 다시 배정할 수 있다
  DELETE FROM reservation_option_assets WHERE reservation_id = p_old_reservation_id;

  UPDATE reservation_options SET reservation_id = p_new_reservation_id WHERE reservation_id = p_old_reservation_id;
  GET DIAGNOSTICS v_moved = ROW_COUNT;

  IF v_moved > 0 THEN
    BEGIN
      PERFORM private.assign_option_assets(p_new_reservation_id);
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
    PERFORM private.assign_option_component_assets(p_new_reservation_id, true);
  END IF;

  RETURN v_moved;
END;
$function$;

REVOKE ALL ON FUNCTION public.move_reservation_options(uuid, bigint, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.move_reservation_options(uuid, bigint, bigint) TO service_role;
