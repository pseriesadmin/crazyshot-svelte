-- Migration #877: 요금 대체 표기·단일 선택의 우회 경로 차단 (#875 후속)
--  ① 입고예정·가격문의 상품은 신청대기(hold) 자체를 만들지 않는다 — create_hold_reservation·promote_draft_reservation·
--     직접 INSERT 어느 경로든 트리거 한 곳에서 막는다. 임시예약(draft) 생성과 이미 hold 인 줄의 갱신(관리자 재고 재배정 등)은 그대로.
--  ② 이미 신청한 주문에 새 줄을 덧붙일 때, 기존 줄까지 합쳐 '단일 선택' 옵션이 1종인지 확인한다.
-- #874·#875·#876 다음에 적용. Stage → Production.
-- ROLLBACK: DROP TRIGGER trg_block_hold_for_price_mode ON public.rental_reservations;
--           DROP FUNCTION private.block_hold_for_price_mode();
--           create_checkout_reservation_order 에서 assert_single_select_options 호출 블록을 제거한 뒤
--           DROP FUNCTION private.assert_single_select_options(bigint[]);

CREATE OR REPLACE FUNCTION private.block_hold_for_price_mode()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'private'
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status IS NOT DISTINCT FROM NEW.status THEN RETURN NEW; END IF;
  END IF;
  IF NEW.status = 'hold' AND private.price_display_mode_of(NEW.product_id) IN ('coming_soon', 'inquiry') THEN
    RAISE EXCEPTION 'PRICE_BLOCKED: 지금은 예약신청을 받지 않는 상품입니다.';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_block_hold_for_price_mode ON public.rental_reservations;
CREATE TRIGGER trg_block_hold_for_price_mode
  BEFORE INSERT OR UPDATE OF status ON public.rental_reservations
  FOR EACH ROW EXECUTE FUNCTION private.block_hold_for_price_mode();

CREATE OR REPLACE FUNCTION private.assert_single_select_options(p_reservation_ids bigint[])
 RETURNS void LANGUAGE plpgsql SET search_path TO 'public'
AS $function$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM rental_reservations rr
      JOIN products p ON p.id = rr.product_id
      JOIN reservation_options ro ON ro.reservation_id = rr.id AND ro.qty > 0
      JOIN product_option_links pol
        ON pol.product_id = COALESCE(p.parent_product_id, p.id) AND pol.option_product_id = ro.option_product_id
       AND pol.deleted_at IS NULL AND pol.single_select
     WHERE rr.id = ANY(p_reservation_ids)
     GROUP BY COALESCE(p.parent_product_id, p.id)
    HAVING COUNT(DISTINCT ro.option_product_id) > 1
  ) THEN
    RAISE EXCEPTION 'OPTION_SINGLE_SELECT: 하나만 선택할 수 있는 옵션이 두 가지 이상 담겨 있습니다.';
  END IF;
END;
$function$;

DO $do$
DECLARE v_def text; v_new text; v_oid regprocedure;
BEGIN
  SELECT p.oid::regprocedure INTO STRICT v_oid FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'create_checkout_reservation_order';
  v_def := pg_get_functiondef(v_oid);
  IF position('assert_single_select_options' IN v_def) > 0 THEN RETURN; END IF;
  v_new := replace(v_def,
    'v_fee := private.calc_order_delivery_fee(p_user_id, v_all_ids);',
    'IF v_orders IS NOT NULL AND EXISTS (
       SELECT 1 FROM unnest(p_reservation_ids) AS t(id)
        WHERE NOT EXISTS (SELECT 1 FROM order_items oi WHERE oi.reservation_id = t.id)) THEN
    PERFORM private.assert_single_select_options(v_all_ids);
  END IF;

  v_fee := private.calc_order_delivery_fee(p_user_id, v_all_ids);');
  IF v_new = v_def THEN RAISE EXCEPTION '877: create_checkout_reservation_order 형태가 예상과 다릅니다'; END IF;
  EXECUTE v_new;
END
$do$;

REVOKE ALL ON FUNCTION private.block_hold_for_price_mode() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.assert_single_select_options(bigint[]) FROM PUBLIC, anon, authenticated;
