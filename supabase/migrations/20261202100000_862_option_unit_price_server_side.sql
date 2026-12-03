-- Migration 862: 옵션 단가는 서버가 정한다 (set_reservation_options)
--
-- 문제: 무료·판매전용이 아닌 옵션은 화면이 보낸 unit_price 가 그대로 저장돼 청구액에 쓰였다(낮은 값·음수 가능).
--       본상품에 연결되지 않은 상품, 상품 id 없는 줄도 그대로 저장됐다.
-- 규칙:
--   · 무료 연결 옵션 0원 / 판매전용 옵션 sale_price / 연결된 일반 옵션은 현재 24시간 요금(없으면 0원)
--   · 본상품(부모)에 연결되지 않은 옵션은 새로 넣지 않는다. 이미 이 예약에 있던 것은 기존 단가를 유지한다.
--   · 상품 id 없는 줄은 저장하지 않는다.
--   · 화면이 보낸 unit_price 는 읽지 않는다.
-- 그 외(재고 검사·수량 연동·실물 배정)는 직전 정의와 같다. 권한은 파일 끝에 명시한다(로그인 사용자만).
-- public-callable: set_reservation_options — 상품상세·장바구니가 로그인 세션으로 직접 호출(함수 안에서 본인 예약만 처리)

CREATE OR REPLACE FUNCTION public.set_reservation_options(p_reservation_id bigint, p_options jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_item RECORD;
  v_total_active INT;
  v_occupied_by_others INT;
  v_available INT;
  v_main_product_id UUID;
  v_opt_parent UUID;
  v_opt_sale BOOLEAN;
  v_qty INT;
  v_follow BOOLEAN;
  v_fixed JSONB := '{}'::jsonb;
  v_prev JSONB;
BEGIN
  SELECT COALESCE(p.parent_product_id, rr.product_id) INTO v_main_product_id
  FROM rental_reservations rr
  LEFT JOIN products p ON p.id = rr.product_id
  WHERE rr.id = p_reservation_id AND rr.user_id = auth.uid() AND rr.status IN ('draft', 'hold');

  IF v_main_product_id IS NULL THEN
    RETURN;
  END IF;

  -- 지우기 전에, 이 예약에 이미 있던 옵션과 그 단가를 보관한다(연결이 해제된 옵션의 유지 판정용)
  SELECT COALESCE(jsonb_object_agg(ro.option_product_id::text, ro.unit_price), '{}'::jsonb)
    INTO v_prev
    FROM reservation_options ro
   WHERE ro.reservation_id = p_reservation_id AND ro.option_product_id IS NOT NULL;

  FOR v_item IN
    SELECT
      NULLIF(elem->>'option_product_id', '')::UUID AS option_product_id,
      COALESCE((elem->>'qty')::INTEGER, 0) AS qty
    FROM jsonb_array_elements(p_options) AS elem
    WHERE COALESCE((elem->>'qty')::INTEGER, 0) > 0
  LOOP
    CONTINUE WHEN v_item.option_product_id IS NULL;
    -- 저장하지 않을 옵션(연결 없음 + 기존에도 없음)은 재고 검사 대상도 아니다
    CONTINUE WHEN NOT (v_prev ? v_item.option_product_id::text) AND NOT EXISTS (
      SELECT 1 FROM product_option_links pol
       WHERE pol.product_id = v_main_product_id
         AND pol.option_product_id = v_item.option_product_id
         AND pol.deleted_at IS NULL
    );

    SELECT COALESCE(p.parent_product_id, p.id), COALESCE(par.sale_only, p.sale_only, false)
      INTO v_opt_parent, v_opt_sale
      FROM products p
      LEFT JOIN products par ON par.id = p.parent_product_id
     WHERE p.id = v_item.option_product_id;

    IF COALESCE(v_opt_sale, false) THEN
      SELECT COUNT(*) INTO v_total_active
      FROM products c
      WHERE c.parent_product_id = v_opt_parent
        AND c.is_active = true AND c.deleted_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM rental_reservations rr
           WHERE rr.product_id = c.id
             AND rr.status NOT IN ('cancelled', 'returned', 'completed', 'expired', 'draft')
        )
        AND NOT EXISTS (
          SELECT 1 FROM reservation_bundle_assets a
            JOIN rental_reservations rr2 ON rr2.id = a.reservation_id
           WHERE a.asset_product_id = c.id
             AND rr2.status NOT IN ('cancelled', 'returned', 'completed', 'expired', 'draft')
        );

      SELECT COALESCE(SUM(ro.qty), 0) INTO v_occupied_by_others
      FROM reservation_options ro
      JOIN rental_reservations rr ON rr.id = ro.reservation_id
      WHERE ro.option_product_id IN (v_opt_parent, v_item.option_product_id)
        AND ro.reservation_id != p_reservation_id
        AND rr.status = 'hold';
    ELSE
      SELECT COUNT(*) INTO v_total_active
      FROM products c
      WHERE c.parent_product_id = v_item.option_product_id
        AND c.is_active = true AND c.deleted_at IS NULL;

      SELECT COALESCE(SUM(ro.qty), 0) INTO v_occupied_by_others
      FROM reservation_options ro
      JOIN rental_reservations rr ON rr.id = ro.reservation_id
      WHERE ro.option_product_id = v_item.option_product_id
        AND ro.reservation_id != p_reservation_id
        AND rr.status IN ('hold', 'confirmed', 'shipped', 'in_use', 'return_requested');
    END IF;

    v_available := GREATEST(0, v_total_active - v_occupied_by_others);
    v_qty := v_item.qty;

    -- 수량 본상품 연동(qty_follows_main, 본상품=부모 기준 링크): 장바구니 그룹 크기로 보정, 재고가 모자라면 min(그룹 크기, 재고), 재고 0이면 기존처럼 거절
    SELECT pol.qty_follows_main INTO v_follow
      FROM product_option_links pol
     WHERE pol.product_id = v_main_product_id
       AND pol.option_product_id = v_item.option_product_id
       AND pol.deleted_at IS NULL
     LIMIT 1;
    IF COALESCE(v_follow, false) THEN
      IF v_available < 1 THEN
        RAISE EXCEPTION 'OPTION_STOCK_EXCEEDED:%', v_item.option_product_id;
      END IF;
      v_qty := LEAST(private.cart_group_size(p_reservation_id), v_available);
      v_fixed := v_fixed || jsonb_build_object(v_item.option_product_id::text, v_qty);
    END IF;

    IF v_qty > v_available THEN
      RAISE EXCEPTION 'OPTION_STOCK_EXCEEDED:%', v_item.option_product_id;
    END IF;
  END LOOP;

  DELETE FROM reservation_options WHERE reservation_id = p_reservation_id;

  INSERT INTO reservation_options (reservation_id, option_product_id, option_name, qty, unit_price)
  SELECT
    p_reservation_id,
    req.option_product_id,
    req.option_name,
    COALESCE((v_fixed->>(req.option_product_id::text))::INTEGER, req.qty),
    CASE
      WHEN link.is_free THEN 0
      WHEN COALESCE(op.is_sale, false) THEN COALESCE(op.sale_price, 0)
      WHEN link.is_free IS NOT NULL THEN COALESCE((
        SELECT pr.price FROM price_rules pr
         WHERE pr.product_id = req.option_product_id
           AND pr.duration_type = '24h'
           AND pr.is_active = true
           AND pr.deleted_at IS NULL
         LIMIT 1
      ), 0)
      ELSE (v_prev->>(req.option_product_id::text))::NUMERIC
    END
  FROM (
    SELECT
      NULLIF(elem->>'option_product_id', '')::UUID AS option_product_id,
      elem->>'option_name' AS option_name,
      (elem->>'qty')::INTEGER AS qty
    FROM jsonb_array_elements(p_options) AS elem
    WHERE COALESCE((elem->>'qty')::INTEGER, 0) > 0
  ) req
  LEFT JOIN LATERAL (
    SELECT COALESCE(pol.is_free, false) AS is_free
      FROM product_option_links pol
     WHERE pol.product_id = v_main_product_id
       AND pol.option_product_id = req.option_product_id
       AND pol.deleted_at IS NULL
     LIMIT 1
  ) link ON true
  LEFT JOIN LATERAL (
    SELECT COALESCE(par.sale_only, p.sale_only, false) AS is_sale,
           COALESCE(par.sale_price, p.sale_price)      AS sale_price
      FROM products p
      LEFT JOIN products par ON par.id = p.parent_product_id
     WHERE p.id = req.option_product_id
  ) op ON true
  WHERE req.option_product_id IS NOT NULL
    AND (link.is_free IS NOT NULL OR v_prev ? req.option_product_id::text);

  BEGIN
    PERFORM private.assign_option_assets(p_reservation_id);
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  PERFORM private.assign_option_component_assets(p_reservation_id, true);
END;
$function$;

REVOKE ALL ON FUNCTION public.set_reservation_options(bigint, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_reservation_options(bigint, jsonb) TO authenticated, service_role;
