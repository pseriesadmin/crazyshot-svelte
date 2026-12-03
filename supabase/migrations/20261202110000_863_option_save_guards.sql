-- Migration 863: 옵션 저장 보호 + 재신청 옵션 이동
--
-- set_reservation_options (862 대비):
--   · 주문에 올라간(신청 완료) 예약은 거절(ORDER_ALREADY_SUBMITTED) — 청구되지 않는 옵션 추가를 막는다.
--   · 같은 옵션이 여러 줄로 오면 합산해 재고를 검사하고 한 줄로 저장한다.
--   · 연결이 해제된 기존 옵션은 단가를 유지하되 수량을 늘릴 수 없다.
--   · 단가 규칙(무료 0 · 판매전용 sale_price · 연결 옵션은 현재 24시간 요금, 없으면 0)은 862 와 같다.
-- move_reservation_options (신규, 서버 전용):
--   · 재신청(구 hold 취소 + 신규 hold) 때 옵션 줄을 수량·단가 그대로 새 예약으로 옮기고 실물 배정을 다시 한다.
-- 적용 순서: 이 파일 → 서버 코드(reissue-reservation). 코드를 먼저 배포하면 재신청이 실패한다.
--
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
  v_req JSONB;
BEGIN
  SELECT COALESCE(p.parent_product_id, rr.product_id) INTO v_main_product_id
  FROM rental_reservations rr
  LEFT JOIN products p ON p.id = rr.product_id
  WHERE rr.id = p_reservation_id AND rr.user_id = auth.uid() AND rr.status IN ('draft', 'hold');

  IF v_main_product_id IS NULL THEN
    RETURN;
  END IF;

  -- 주문에 올라간(신청 완료) 예약의 옵션은 바꾸지 않는다 — 금액·계약서가 다시 계산되지 않는다. 변경은 예약 수정(edit_submitted_reservation_order)으로만.
  IF EXISTS (SELECT 1 FROM order_items oi WHERE oi.reservation_id = p_reservation_id) THEN
    RAISE EXCEPTION 'ORDER_ALREADY_SUBMITTED: 신청을 마친 예약은 예약 수정에서 변경해 주세요.';
  END IF;

  -- 지우기 전에, 이 예약에 이미 있던 옵션의 단가·수량을 보관한다(연결이 해제된 옵션의 유지 판정용)
  SELECT COALESCE(jsonb_object_agg(g.oid, jsonb_build_object('price', g.price, 'qty', g.qty)), '{}'::jsonb)
    INTO v_prev
    FROM (
      SELECT ro.option_product_id::text AS oid, MAX(ro.unit_price) AS price, SUM(ro.qty) AS qty
        FROM reservation_options ro
       WHERE ro.reservation_id = p_reservation_id AND ro.option_product_id IS NOT NULL
       GROUP BY ro.option_product_id
    ) g;

  -- 요청을 옵션별 한 줄로 합친다(재고 검사와 저장이 같은 집합을 쓴다). 상품 id 없는 줄·새로 담는 미연결 옵션은 버리고,
  -- 연결이 해제된 기존 옵션은 담겨 있던 수량보다 늘릴 수 없다.
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'option_product_id', g.oid,
           'option_name',       g.nm,
           'qty',               CASE WHEN g.linked THEN g.qty
                                     ELSE LEAST(g.qty, (v_prev->(g.oid::text)->>'qty')::integer) END
         ) ORDER BY g.pos), '[]'::jsonb)
    INTO v_req
    FROM (
      SELECT q.oid, MIN(q.nm) AS nm, SUM(q.qty)::integer AS qty, MIN(q.pos) AS pos,
             EXISTS (SELECT 1 FROM product_option_links pol
                      WHERE pol.product_id = v_main_product_id
                        AND pol.option_product_id = q.oid
                        AND pol.deleted_at IS NULL) AS linked
        FROM (
          SELECT NULLIF(elem->>'option_product_id', '')::UUID AS oid,
                 elem->>'option_name' AS nm,
                 COALESCE((elem->>'qty')::INTEGER, 0) AS qty,
                 pos
            FROM jsonb_array_elements(p_options) WITH ORDINALITY AS e(elem, pos)
        ) q
       WHERE q.oid IS NOT NULL AND q.qty > 0
       GROUP BY q.oid
    ) g
   WHERE g.linked OR v_prev ? g.oid::text;

  FOR v_item IN
    SELECT
      (elem->>'option_product_id')::UUID AS option_product_id,
      (elem->>'qty')::INTEGER AS qty
    FROM jsonb_array_elements(v_req) AS elem
  LOOP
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
      ELSE (v_prev->(req.option_product_id::text)->>'price')::NUMERIC
    END
  FROM (
    SELECT
      (elem->>'option_product_id')::UUID AS option_product_id,
      elem->>'option_name' AS option_name,
      (elem->>'qty')::INTEGER AS qty
    FROM jsonb_array_elements(v_req) AS elem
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
  ) op ON true;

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
