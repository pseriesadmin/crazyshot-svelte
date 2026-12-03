-- Migration 865: 신청을 마친 예약의 조건 고정 + 신청·저장 동시 실행 보호
--
-- 문제(2026-12-02 Stage 재현): 청구 금액은 신청 시점에 고정되는데
--   · 신청 후·진행 중·완료 예약도 고객이 수령·반납 방식·시각을 바꿀 수 있었다.
--   · 신청과 옵션 저장을 동시에 보내면 옵션이 청구에서 빠졌다.
-- 규칙:
--   · set_reservation_shipment_method(12·3 인자)·set_reservation_duration: 신청 전 예약만. 아니면 ORDER_ALREADY_SUBMITTED.
--     (예약 수정 edit_submitted_reservation_order 는 주문 항목을 지운 뒤 호출하므로 그대로 동작한다.)
--   · set_reservation_options·create_reservation_order: 예약 줄을 먼저 잠근다.
--     잠금 순서는 예약 줄 → 재고 풀로 private.assign_option_assets 와 같다.
--   · 반납 방법 변경은 864 의 change_reservation_return_method(서버 전용)를 쓴다.
-- 적용 순서: 862·863 → 864 → 서버 코드 배포 → 865. 코드보다 먼저 적용하면 반납 방법 변경이 실패한다.
--
-- public-callable: set_reservation_shipment_method — 장바구니가 로그인 세션으로 직접 호출(함수 안에서 본인·신청 전 예약만 처리)
-- public-callable: set_reservation_duration — 장바구니가 로그인 세션으로 직접 호출(함수 안에서 본인·신청 전 예약만 처리)
-- public-callable: set_reservation_options — 상품상세·장바구니가 로그인 세션으로 직접 호출(함수 안에서 본인·신청 전 예약만 처리)

-- 864 없이 적용하면 함수는 만들어지지만 수령·반납 저장이 전부 실패하므로 여기서 멈춘다
DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                  WHERE n.nspname = 'private' AND p.proname = 'apply_reservation_shipment_method') THEN
    RAISE EXCEPTION '864 를 먼저 적용해야 합니다 (private.apply_reservation_shipment_method 없음)';
  END IF;
END
$do$;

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
     OR EXISTS (SELECT 1 FROM order_items oi WHERE oi.reservation_id = p_reservation_id) THEN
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

CREATE OR REPLACE FUNCTION public.set_reservation_shipment_method(
  p_reservation_id bigint,
  p_pickup_method  text,
  p_return_method  text DEFAULT NULL
)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_status TEXT;
BEGIN
  SELECT status INTO v_status
    FROM rental_reservations
   WHERE id = p_reservation_id
     AND (auth.uid() = user_id OR current_setting('role') = 'service_role')
   FOR UPDATE;

  IF v_status IS DISTINCT FROM 'hold' THEN
    RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM order_items oi WHERE oi.reservation_id = p_reservation_id) THEN
    RAISE EXCEPTION 'ORDER_ALREADY_SUBMITTED: 신청을 마친 예약은 예약 수정에서 변경해 주세요.';
  END IF;

  UPDATE rental_reservations
  SET
    pickup_method = p_pickup_method,
    return_method = COALESCE(p_return_method, return_method),
    updated_at    = NOW()
  WHERE id = p_reservation_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.set_reservation_duration(p_reservation_id bigint, p_duration_type text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_status TEXT;
BEGIN
  SELECT status INTO v_status
    FROM rental_reservations
   WHERE id = p_reservation_id AND user_id = auth.uid()
   FOR UPDATE;

  IF v_status IS DISTINCT FROM 'hold' THEN
    RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM order_items oi WHERE oi.reservation_id = p_reservation_id) THEN
    RAISE EXCEPTION 'ORDER_ALREADY_SUBMITTED: 신청을 마친 예약은 예약 수정에서 변경해 주세요.';
  END IF;

  UPDATE rental_reservations SET duration_type = p_duration_type WHERE id = p_reservation_id;
END;
$function$;

-- set_reservation_options(#863): 본인 예약을 확인하는 첫 조회에서 그 줄을 잠근다(나머지 본문은 그대로)
DO $do$
DECLARE
  v_def    text;
  v_anchor text := E'AND rr.status IN (\'draft\', \'hold\');\n\n  IF v_main_product_id IS NULL';
  v_new    text := E'AND rr.status IN (\'draft\', \'hold\')\n'
                || E'  -- 신청(create_reservation_order)과 같은 줄을 잠가, 아래 신청 여부 확인이 끝난 신청을 놓치지 않게 한다(#865)\n'
                || E'  FOR UPDATE OF rr;\n\n  IF v_main_product_id IS NULL';
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO v_def
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'set_reservation_options' AND p.pronargs = 2;

  IF v_def IS NULL THEN
    RAISE EXCEPTION '대상 함수 set_reservation_options 를 찾지 못했습니다';
  END IF;
  IF position('FOR UPDATE OF rr' IN v_def) > 0 THEN
    RAISE NOTICE '이미 적용됨 — 건너뜀';
    RETURN;
  END IF;
  IF position(v_anchor IN v_def) = 0 OR position('ORDER_ALREADY_SUBMITTED' IN v_def) = 0 THEN
    RAISE EXCEPTION '앵커를 찾지 못했습니다 — #863 이 먼저 적용돼 있어야 합니다';
  END IF;

  EXECUTE replace(v_def, v_anchor, v_new);
END
$do$;

-- create_reservation_order: 현행 라이브 정의에 예약 줄 잠금만 끼워 넣는다(본문의 요금·쿠폰·포인트 로직은 그대로)
DO $do$
DECLARE
  v_def    text;
  v_anchor text := E'  SELECT COUNT(*) INTO v_count\n  FROM rental_reservations\n';
  v_lock   text := E'  -- 금액을 계산하는 동안 옵션·방식·시각이 바뀌지 않게 대상 예약을 id 순으로 먼저 잠근다(#865)\n'
                || E'  PERFORM 1 FROM rental_reservations\n'
                || E'   WHERE id = ANY(p_reservation_ids) AND user_id = p_user_id\n'
                || E'   ORDER BY id\n'
                || E'   FOR UPDATE;\n\n';
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO v_def
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'create_reservation_order' AND p.pronargs = 6;

  IF v_def IS NULL THEN
    RAISE EXCEPTION '대상 함수 create_reservation_order(6 인자)를 찾지 못했습니다';
  END IF;
  IF position('(#865)' IN v_def) > 0 THEN
    RAISE NOTICE '이미 적용됨 — 건너뜀';
    RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 THEN
    RAISE EXCEPTION '앵커를 찾지 못했습니다 — 라이브 정의가 예상과 다릅니다';
  END IF;

  EXECUTE replace(v_def, v_anchor, v_lock || v_anchor);
END
$do$;

REVOKE ALL ON FUNCTION public.set_reservation_shipment_method(bigint, text, text, text, text, text, text, text, text, uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_reservation_shipment_method(bigint, text, text, text, text, text, text, text, text, uuid, uuid, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.set_reservation_shipment_method(bigint, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_reservation_shipment_method(bigint, text, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.set_reservation_duration(bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_reservation_duration(bigint, text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.set_reservation_options(bigint, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_reservation_options(bigint, jsonb) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.create_reservation_order(uuid, bigint[], uuid, integer, integer, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_reservation_order(uuid, bigint[], uuid, integer, integer, uuid[]) TO service_role;
