-- 876: 옵션상품담기 상품은 본상품(재고상품 포함)에 예전 요금 규칙이 남아 있어도 본상품 요금·보증금을 청구하지 않는다.
-- ROLLBACK: 875 적용 상태의 compute_reservation_line_amount 에서 아래 IF 블록만 제거한다.
DO $do$
DECLARE v_def text; v_new text;
BEGIN
  v_def := pg_get_functiondef('public.compute_reservation_line_amount(bigint)'::regprocedure);
  IF position('v_daily := NULL; v_half := NULL' IN v_def) > 0 THEN RETURN; END IF;
  v_new := replace(v_def,
    'v_daily_missing := (v_daily IS NULL);',
    'IF private.price_display_mode_of(r.product_id) IS NOT DISTINCT FROM ''options_only'' THEN
    v_daily := NULL; v_half := NULL; v_dep := NULL;
  END IF;

  v_daily_missing := (v_daily IS NULL);');
  IF v_new = v_def THEN RAISE EXCEPTION '876: compute_reservation_line_amount 형태가 예상과 다릅니다'; END IF;
  EXECUTE v_new;
END
$do$;

-- 같은 이유로 0원 대여요금 거절(ZERO_RENTAL_FEE)에서도 옵션상품담기는 제외한다
DO $do$
DECLARE v_def text; v_new text; v_oid regprocedure;
BEGIN
  SELECT p.oid::regprocedure INTO STRICT v_oid FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'create_checkout_reservation_order';
  v_def := pg_get_functiondef(v_oid);
  IF position('price_display_mode_of' IN v_def) > 0 THEN RETURN; END IF;
  v_new := regexp_replace(v_def,
    'IF EXISTS \(SELECT 1 FROM price_rules pr(\s+WHERE pr\.product_id = r\.product_id AND pr\.duration_type = ''24h'')',
    E'IF private.price_display_mode_of(r.product_id) IS DISTINCT FROM ''options_only''\n       AND EXISTS (SELECT 1 FROM price_rules pr\\1');
  IF v_new = v_def THEN RAISE EXCEPTION '876: create_checkout_reservation_order 형태가 예상과 다릅니다'; END IF;
  EXECUTE v_new;
END
$do$;
