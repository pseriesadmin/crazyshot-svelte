-- Migration 868: 예약 신청의 요금·배송비를 서버가 확정한다
--
-- 문제(2026-12-02 Stage 재현):
--   · 같은 날 수령 23:00 · 반납 00:00 을 저장한 뒤 신청하면 대여요금 0원 주문이 만들어졌다.
--   · 신청 API 가 화면이 보낸 배송비를 그대로 저장했고, 다시 부르면 이미 신청한 주문도 덮어썼다.
-- 해결:
--   · create_checkout_reservation_order(service_role 전용): 예약 줄 잠금 → 재신청 가능 여부 → 시각·0원 확인
--     → 배송비 서버 계산 → create_reservation_order. 신청 API 는 이 함수만 부른다.
--   · quote_checkout_delivery_fee(service_role 전용): 직접결제 직전에 저장된 배송비와 대조한다.
--   · private.calc_order_delivery_fee: 판매 상품 줄도 장바구니와 같은 규칙으로 계산한다(예약 수정은 판매 상품을
--     이 함수 전에 거절하므로 영향 없음).
-- create_reservation_order 자체는 바꾸지 않는다. 적용 순서: 868 → 서버 코드 배포(반대면 신청이 실패한다).

CREATE OR REPLACE FUNCTION private.calc_order_delivery_fee(p_user_id uuid, p_reservation_ids bigint[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_ids        bigint[];
  v_found      integer;
  v_any_pd     boolean;
  v_any_rd     boolean;
  v_all_rt     boolean;
  v_all_dl     boolean;
  v_all_rn     boolean;
  v_any_sale   boolean;
  v_any_rental boolean;
  v_any_long   boolean;
  v_s          record;
  v_fee        numeric := 0;
  v_round      boolean := false;
  v_subtotal   numeric := 0;
  v_sale_sub   numeric := 0;
  v_rate       numeric := 0;
  v_tier       record;
  v_ok         boolean;
  v_eff        numeric;
  v_sub        jsonb;
  v_meth_ok    boolean;
BEGIN
  SELECT COALESCE(array_agg(DISTINCT x), ARRAY[]::bigint[]) INTO v_ids FROM unnest(p_reservation_ids) AS t(x) WHERE x IS NOT NULL;
  IF p_user_id IS NULL OR cardinality(v_ids) = 0 THEN
    RAISE EXCEPTION 'DELIVERY_FEE_FAILED: 입력이 올바르지 않습니다.';
  END IF;

  -- [I] 줄별 입력(DB 저장값) 집계. 판매 여부는 상품(부모 우선)으로만 정한다 — duration_type 은 고객이 바꿀 수 있다.
  --     판매 줄: 판매 상품만 담으면 저장한 수령 방법(없으면 크레이지배송), 대여와 섞이면 크레이지배송. 반납 없음.
  WITH l AS (
    SELECT rr.pickup_method, rr.return_method, rr.start_date, rr.end_date,
           COALESCE(par.sale_only, p.sale_only, false) AS is_sale,
           COALESCE(par.shipping_round_trip, p.shipping_round_trip, true) AS f_rt,
           COALESCE(par.shipping_delivery,   p.shipping_delivery,   true) AS f_dl,
           COALESCE(par.shipping_return,     p.shipping_return,     true) AS f_rn
      FROM rental_reservations rr
      JOIN products p ON p.id = rr.product_id
      LEFT JOIN products par ON par.id = p.parent_product_id
     WHERE rr.id = ANY (v_ids)
  ), a AS (
    SELECT bool_and(is_sale) AS sale_cart FROM l
  ), x AS (
    SELECT l.*,
           CASE WHEN NOT l.is_sale THEN l.pickup_method
                WHEN a.sale_cart THEN COALESCE(NULLIF(l.pickup_method, ''), 'crazydelivery')
                ELSE 'crazydelivery' END AS pm,
           CASE WHEN l.is_sale THEN NULL ELSE l.return_method END AS rm
      FROM l CROSS JOIN a
  )
  SELECT count(*),
         COALESCE(bool_or(x.pm <> 'quick' AND EXISTS (SELECT 1 FROM rental_method_options o WHERE o.method_key = x.pm AND o.is_active AND o.deleted_at IS NULL AND o.is_delivery_type)), false),
         COALESCE(bool_or(x.rm <> 'quick' AND EXISTS (SELECT 1 FROM rental_method_options o WHERE o.method_key = x.rm AND o.is_active AND o.deleted_at IS NULL AND o.is_delivery_type)), false),
         COALESCE(bool_and(x.f_rt), true), COALESCE(bool_and(x.f_dl), true), COALESCE(bool_and(x.f_rn), true),
         COALESCE(bool_or(x.is_sale), false), COALESCE(bool_or(NOT x.is_sale), false),
         COALESCE(bool_or(CASE WHEN x.start_date = x.end_date THEN 1 ELSE GREATEST(1, (x.end_date - x.start_date)) END >= 3), false),
         -- 대여 줄은 등록·사용 중인 방식이어야 한다. 판매 줄은 고객이 고른 값이 있을 때만 확인한다.
         COALESCE(bool_and(
           (x.is_sale AND (x.pm IS DISTINCT FROM x.pickup_method)) OR
           (EXISTS (SELECT 1 FROM rental_method_options o WHERE o.method_key = x.pm AND o.is_active AND o.deleted_at IS NULL)
            AND (COALESCE(x.rm, '') = ''
                 OR EXISTS (SELECT 1 FROM rental_method_options o WHERE o.method_key = x.rm AND o.is_active AND o.deleted_at IS NULL)))
         ), false)
    INTO v_found, v_any_pd, v_any_rd, v_all_rt, v_all_dl, v_all_rn, v_any_sale, v_any_rental, v_any_long, v_meth_ok
    FROM x;

  IF v_found IS DISTINCT FROM cardinality(v_ids) THEN
    RAISE EXCEPTION 'DELIVERY_FEE_FAILED: 예약을 찾을 수 없습니다.';
  END IF;
  IF NOT v_meth_ok THEN
    RAISE EXCEPTION 'DELIVERY_FEE_FAILED: 수령·반납 방식이 등록되어 있지 않거나 사용할 수 없습니다.';
  END IF;

  -- [S] 설정(싱글톤) — 행이 없으면 TS 와 같이 0
  SELECT s.enable_round_trip, s.round_trip_fee, s.enable_delivery, s.delivery_fee, s.enable_return, s.return_fee
    INTO v_s FROM rental_shipping_settings s LIMIT 1;
  IF NOT FOUND THEN RETURN 0; END IF;

  -- [F] 3-way 배타
  IF v_any_pd AND v_any_rd THEN
    v_round := true;
    IF v_s.enable_round_trip AND v_all_rt THEN v_fee := COALESCE(v_s.round_trip_fee, 0); END IF;
  ELSIF v_any_pd THEN
    IF v_s.enable_delivery AND v_all_dl THEN v_fee := COALESCE(v_s.delivery_fee, 0); END IF;
  ELSIF v_any_rd THEN
    IF v_s.enable_return AND v_all_rn THEN v_fee := COALESCE(v_s.return_fee, 0); END IF;
  END IF;

  IF v_fee <= 0 THEN RETURN 0; END IF;  -- 0원이면 우대·구독 판정은 결과에 영향이 없다(API 도 요금>0 일 때만 구독 판정)

  -- [T] 대여 소계 · 판매 소계 = Σ(대여료 + 옵션) — 휴무일 연장요금 제외(TS groupRentalAndOptions 와 동일)
  SELECT COALESCE(SUM(line.rental_fee + line.options_fee) FILTER (WHERE NOT COALESCE(par.sale_only, p.sale_only, false)), 0),
         COALESCE(SUM(line.rental_fee + line.options_fee) FILTER (WHERE COALESCE(par.sale_only, p.sale_only, false)), 0)
    INTO v_subtotal, v_sale_sub
    FROM unnest(v_ids) AS t(rid)
    JOIN rental_reservations rr ON rr.id = t.rid
    JOIN products p ON p.id = rr.product_id
    LEFT JOIN products par ON par.id = p.parent_product_id
    CROSS JOIN LATERAL public.compute_reservation_line_amount(t.rid) AS line;

  -- [D] 우대 티어
  FOR v_tier IN
    SELECT t.min_rental_amount, t.condition_types, t.discount_rate
      FROM delivery_fee_discount_tiers t WHERE t.is_active = true AND t.deleted_at IS NULL
  LOOP
    CONTINUE WHEN v_tier.condition_types IS NULL OR cardinality(v_tier.condition_types) = 0;
    -- 판매전용 단독 티어는 판매전용 소계, 그 외는 대여 소계
    IF (CASE WHEN cardinality(v_tier.condition_types) = 1 AND v_tier.condition_types[1] = 'sale_only_purchase' THEN v_sale_sub ELSE v_subtotal END) < v_tier.min_rental_amount THEN
      CONTINUE;
    END IF;
    SELECT NOT EXISTS (
      SELECT 1 FROM unnest(v_tier.condition_types) AS ct(c)
       WHERE NOT (CASE ct.c
                    WHEN 'long_term_rental'   THEN v_any_long
                    WHEN 'rental_item'        THEN v_any_rental
                    WHEN 'sale_only_purchase' THEN v_any_sale
                    ELSE false END)
    ) INTO v_ok;
    IF v_ok AND v_tier.discount_rate > v_rate THEN v_rate := v_tier.discount_rate; END IF;
  END LOOP;

  -- [A] 할인 적용
  v_eff := CASE WHEN v_rate >= 1 THEN v_rate WHEN v_round THEN v_rate ELSE 0 END;
  v_fee := round(v_fee * (1 - v_eff));

  -- [P] 구독 무료배송(판정만, 소진 없음)
  IF v_fee > 0 THEN
    v_sub := public.apply_subscription_free_shipping(p_user_id, v_ids, false);
    IF v_sub IS NULL THEN
      RAISE EXCEPTION 'DELIVERY_FEE_FAILED: 구독 혜택 판정 결과가 없습니다.';
    END IF;
    IF COALESCE((v_sub ->> 'applies')::boolean, false) THEN v_fee := 0; END IF;
  END IF;

  RETURN GREATEST(0, v_fee)::integer;
END;
$function$;

REVOKE ALL ON FUNCTION private.calc_order_delivery_fee(uuid, bigint[]) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.quote_checkout_delivery_fee(p_user_id uuid, p_reservation_ids bigint[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
BEGIN
  IF EXISTS (
    SELECT 1 FROM unnest(p_reservation_ids) AS t(rid)
     WHERE NOT EXISTS (SELECT 1 FROM rental_reservations rr WHERE rr.id = t.rid AND rr.user_id = p_user_id)
  ) THEN
    RAISE EXCEPTION 'DELIVERY_FEE_FAILED: 예약을 찾을 수 없습니다.';
  END IF;
  RETURN private.calc_order_delivery_fee(p_user_id, p_reservation_ids);
END;
$function$;

REVOKE ALL ON FUNCTION public.quote_checkout_delivery_fee(uuid, bigint[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.quote_checkout_delivery_fee(uuid, bigint[]) TO service_role;

CREATE OR REPLACE FUNCTION public.create_checkout_reservation_order(
  p_user_id             uuid,
  p_reservation_ids     bigint[],
  p_selected_points     integer DEFAULT 0,
  p_selected_coupon_ids uuid[]  DEFAULT NULL
)
 RETURNS TABLE(order_id bigint, order_key text, final_amount numeric, delivery_fee integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
#variable_conflict use_column
DECLARE
  v_orders    bigint[];
  v_submitted bigint;
  v_state     text;
  v_all_ids   bigint[];
  v_fee       integer;
  r           RECORD;
  v_minutes   integer;
  v_time_re   constant text := '^(([01]?[0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?|24:00(:00)?)$';
BEGIN
  IF p_user_id IS NULL OR p_reservation_ids IS NULL OR array_length(p_reservation_ids, 1) IS NULL THEN
    RAISE EXCEPTION '주문을 생성할 예약이 없습니다.';
  END IF;

  -- 계산과 저장 사이에 방식·시각·옵션이 바뀌지 않게 먼저 잠근다(#865 와 같은 순서: id 순)
  PERFORM 1 FROM rental_reservations
   WHERE id = ANY(p_reservation_ids) AND user_id = p_user_id
   ORDER BY id
   FOR UPDATE;

  IF (SELECT COUNT(*) FROM rental_reservations
       WHERE id = ANY(p_reservation_ids) AND user_id = p_user_id AND status = 'hold')
     IS DISTINCT FROM array_length(p_reservation_ids, 1) THEN
    RAISE EXCEPTION '본인 소유의 신청대기(hold) 예약만 주문으로 묶을 수 있습니다.';
  END IF;

  -- 이미 신청한 주문을 다시 계산할 수 있는 경우: 결제·승인·서명·계약 발송 전(쿠폰 제외 후 재신청),
  -- 또는 결제 전 판매 상품 직접결제 재시도
  SELECT array_agg(DISTINCT oi.order_id), min(oi.reservation_id)
    INTO v_orders, v_submitted
    FROM order_items oi
   WHERE oi.reservation_id = ANY(p_reservation_ids);

  IF v_orders IS NOT NULL THEN
    IF cardinality(v_orders) > 1 THEN
      RAISE EXCEPTION 'ORDER_ALREADY_SUBMITTED: 이미 신청한 예약이 포함되어 있습니다.';
    END IF;

    PERFORM 1 FROM rental_reservations
     WHERE id IN (SELECT oi.reservation_id FROM order_items oi WHERE oi.order_id = v_orders[1])
     ORDER BY id
     FOR UPDATE;

    v_state := private.is_reservation_order_editable(v_submitted);
    -- 직접결제 재시도에는 판매 상품만 덧붙일 수 있다(대여 줄이 결제 마감이 걸린 주문에 섞이지 않게)
    IF v_state = 'DIRECT_PAY' AND EXISTS (
         SELECT 1 FROM rental_reservations rr
           JOIN products p ON p.id = rr.product_id
           LEFT JOIN products par ON par.id = p.parent_product_id
          WHERE rr.id = ANY(p_reservation_ids) AND NOT COALESCE(par.sale_only, p.sale_only, false)) THEN
      RAISE EXCEPTION 'ORDER_ALREADY_SUBMITTED: 결제 중인 구매 주문에는 대여 상품을 덧붙일 수 없습니다.';
    END IF;
    IF NOT (v_state = 'ok' OR (v_state = 'DIRECT_PAY' AND private.is_unpaid_sale_only_order(v_submitted)))
       OR EXISTS (
         SELECT 1 FROM order_items oi
           JOIN rental_reservations rr ON rr.id = oi.reservation_id
          WHERE oi.order_id = v_orders[1] AND rr.approved_at IS NOT NULL)
       OR EXISTS (
         SELECT 1 FROM order_items oi
           JOIN contracts c ON c.reservation_id = oi.reservation_id
           JOIN contract_signings cs ON cs.contract_id = c.id
          WHERE oi.order_id = v_orders[1] AND cs.sent_at IS NOT NULL) THEN
      RAISE EXCEPTION 'ORDER_ALREADY_SUBMITTED: 신청을 마친 예약은 예약 수정에서 변경해 주세요.';
    END IF;
  END IF;

  -- 새로 청구할 대여 줄: 시각 형식·순서 확인, 요금이 등록돼 있는데 0원이 되는 신청 거절
  FOR r IN
    SELECT rr.id, rr.product_id, rr.start_date, rr.end_date, rr.pickup_time, rr.return_time, rr.pickup_method
      FROM rental_reservations rr
      JOIN products p ON p.id = rr.product_id
      LEFT JOIN products par ON par.id = p.parent_product_id
     WHERE rr.id = ANY(p_reservation_ids)
       AND NOT COALESCE(par.sale_only, p.sale_only, false)
       AND NOT EXISTS (SELECT 1 FROM order_items oi WHERE oi.reservation_id = rr.id)
  LOOP
    IF (NULLIF(r.pickup_time, '') IS NOT NULL AND r.pickup_time !~ v_time_re)
       OR (NULLIF(r.return_time, '') IS NOT NULL AND r.return_time !~ v_time_re) THEN
      RAISE EXCEPTION 'INVALID_TIME: 수령·반납 시각 형식이 올바르지 않습니다.';
    END IF;
    IF r.start_date IS NULL OR r.end_date IS NULL OR r.end_date < r.start_date THEN
      RAISE EXCEPTION 'INVALID_TIME: 반납일이 수령일보다 빠를 수 없습니다.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM rental_method_options m
                    WHERE m.method_key = r.pickup_method AND m.is_active AND m.deleted_at IS NULL AND m.is_delivery_type) THEN
      v_minutes := (r.end_date - r.start_date) * 1440
        + COALESCE(split_part(NULLIF(r.return_time, ''), ':', 1)::int * 60 + split_part(NULLIF(r.return_time, ''), ':', 2)::int, 0)
        - COALESCE(split_part(NULLIF(r.pickup_time, ''), ':', 1)::int * 60 + split_part(NULLIF(r.pickup_time, ''), ':', 2)::int, 0);
      IF v_minutes <= 0 THEN
        RAISE EXCEPTION 'INVALID_TIME: 반납 시각이 수령 시각보다 늦어야 합니다.';
      END IF;
    END IF;
    IF EXISTS (SELECT 1 FROM price_rules pr
                WHERE pr.product_id = r.product_id AND pr.duration_type = '24h'
                  AND pr.is_active AND pr.deleted_at IS NULL AND pr.price > 0)
       AND (SELECT COALESCE(l.rental_fee, 0) + COALESCE(l.holiday_extra_fee, 0)
              FROM public.compute_reservation_line_amount(r.id) AS l) <= 0 THEN
      RAISE EXCEPTION 'ZERO_RENTAL_FEE: 대여요금이 0원이 되는 일정은 신청할 수 없습니다.';
    END IF;
  END LOOP;

  -- 배송비는 주문 전체(기존 줄 + 이번 줄) 기준
  SELECT array_agg(DISTINCT x) INTO v_all_ids
    FROM (
      SELECT unnest(p_reservation_ids) AS x
      UNION
      SELECT oi.reservation_id FROM order_items oi
       WHERE v_orders IS NOT NULL AND oi.order_id = v_orders[1] AND oi.reservation_id IS NOT NULL
    ) t;
  v_fee := private.calc_order_delivery_fee(p_user_id, v_all_ids);

  RETURN QUERY
    SELECT c.order_id, c.order_key, c.final_amount, v_fee
      FROM public.create_reservation_order(p_user_id, p_reservation_ids, NULL, p_selected_points, v_fee, p_selected_coupon_ids) AS c;
END;
$function$;

REVOKE ALL ON FUNCTION public.create_checkout_reservation_order(uuid, bigint[], integer, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_checkout_reservation_order(uuid, bigint[], integer, uuid[]) TO service_role;
