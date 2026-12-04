-- Migration #875: #874 설정의 서버 집행
--  ① 입고예정·가격문의 상품은 예약 신청 거절(PRICE_BLOCKED)
--  ② 옵션상품담기 상품은 24시간 요금이 없어도 신청 가능하되 유료 옵션 합계가 0원이면 거절(OPTION_REQUIRED)
--  ③ 단일 선택 옵션은 상품 1종만(OPTION_SINGLE_SELECT) ④ 수량 제한 옵션은 본상품 수량 이하(OPTION_QTY_LIMIT)
--  ⑤ 옵션상품담기 상품의 옵션 요금은 옵션 자체의 12시간·24시간 요금으로 계산(본상품 12h 부재로 하루 올림하지 않음)
-- 판정 단위: 같은 부모 상품의 예약 묶음(수량 N대 — 옵션은 대표 예약 1건에 저장).
-- 방식: 현행 함수 정의에 필요한 줄만 끼워 넣는다(형태가 다르면 중단). #874 다음에 적용. Stage → Production.
-- ROLLBACK: 아래에서 끼운 PERFORM·조건 줄을 제거하고 private.assert_price_display_rules 를 DROP.

CREATE OR REPLACE FUNCTION private.price_display_mode_of(p_product_id uuid)
 RETURNS text LANGUAGE sql STABLE SET search_path TO 'public'
AS $function$
  SELECT COALESCE(par.price_display_mode, p.price_display_mode)
    FROM products p LEFT JOIN products par ON par.id = p.parent_product_id
   WHERE p.id = p_product_id;
$function$;

CREATE OR REPLACE FUNCTION private.assert_price_display_rules(p_reservation_ids bigint[])
 RETURNS void LANGUAGE plpgsql SET search_path TO 'public', 'private'
AS $function$
DECLARE
  g RECORD;
  v_paid numeric;
BEGIN
  FOR g IN
    SELECT COALESCE(p.parent_product_id, p.id) AS main_id,
           array_agg(rr.id ORDER BY rr.id)     AS ids,
           COUNT(*)::int                       AS qty,
           MIN(private.price_display_mode_of(rr.product_id)) AS mode
      FROM rental_reservations rr
      JOIN products p ON p.id = rr.product_id
     WHERE rr.id = ANY(p_reservation_ids)
     GROUP BY COALESCE(p.parent_product_id, p.id)
  LOOP
    IF g.mode IN ('coming_soon', 'inquiry') THEN
      RAISE EXCEPTION 'PRICE_BLOCKED: 지금은 예약신청을 받지 않는 상품이 포함되어 있습니다.';
    END IF;

    IF g.mode = 'options_only' THEN
      SELECT COALESCE(SUM(l.options_fee + l.holiday_extra_fee), 0) INTO v_paid
        FROM unnest(g.ids) AS t(id)
        CROSS JOIN LATERAL public.compute_reservation_line_amount(t.id) AS l;
      IF v_paid <= 0 THEN
        RAISE EXCEPTION 'OPTION_REQUIRED: 옵션상품을 1개 이상 담아야 신청할 수 있습니다.';
      END IF;
    END IF;

    IF (SELECT COUNT(DISTINCT ro.option_product_id)
          FROM reservation_options ro
          JOIN product_option_links pol
            ON pol.product_id = g.main_id AND pol.option_product_id = ro.option_product_id
           AND pol.deleted_at IS NULL AND pol.single_select
         WHERE ro.reservation_id = ANY(g.ids) AND ro.qty > 0) > 1 THEN
      RAISE EXCEPTION 'OPTION_SINGLE_SELECT: 하나만 선택할 수 있는 옵션이 두 가지 이상 담겨 있습니다.';
    END IF;

    IF EXISTS (
      SELECT 1
        FROM reservation_options ro
        JOIN product_option_links pol
          ON pol.product_id = g.main_id AND pol.option_product_id = ro.option_product_id
         AND pol.deleted_at IS NULL AND pol.limit_to_main_qty
       WHERE ro.reservation_id = ANY(g.ids)
       GROUP BY ro.option_product_id
      HAVING SUM(ro.qty) > g.qty
    ) THEN
      RAISE EXCEPTION 'OPTION_QTY_LIMIT: 옵션 수량은 상품 수량을 넘을 수 없습니다.';
    END IF;
  END LOOP;
END;
$function$;

-- 요금 계산: 옵션상품담기 상품(본상품 요금 없음)은 12시간 블록 계산을 유지한다
DO $do$
DECLARE v_def text; v_new text;
BEGIN
  v_def := pg_get_functiondef('public.compute_reservation_line_amount(bigint)'::regprocedure);
  IF position('price_display_mode_of' IN v_def) > 0 THEN RETURN; END IF;
  v_new := replace(v_def,
    'v_half_missing  := (v_half IS NULL);',
    'v_half_missing  := (v_half IS NULL)
    AND NOT (v_daily_missing AND private.price_display_mode_of(r.product_id) IS NOT DISTINCT FROM ''options_only'');');
  IF v_new = v_def THEN RAISE EXCEPTION '875: compute_reservation_line_amount 형태가 예상과 다릅니다'; END IF;
  EXECUTE v_new;
END
$do$;

-- 신청: 옵션상품담기는 PRICE_UNSET 예외, 주문 금액을 쓰기 직전에 규칙 확인
DO $do$
DECLARE v_def text; v_new text;
BEGIN
  v_def := pg_get_functiondef('public.create_reservation_order(uuid,bigint[],uuid,integer,integer,uuid[])'::regprocedure);
  IF position('assert_price_display_rules' IN v_def) > 0 THEN RETURN; END IF;
  v_new := regexp_replace(v_def,
    '(AND NOT EXISTS \(SELECT 1 FROM order_items oi WHERE oi\.reservation_id = rr\.id\))(\s+AND NOT EXISTS \(\s+SELECT 1 FROM price_rules pr)',
    E'\\1\n      AND private.price_display_mode_of(rr.product_id) IS DISTINCT FROM ''options_only''\\2');
  IF v_new = v_def THEN RAISE EXCEPTION '875: create_reservation_order PRICE_UNSET 형태가 예상과 다릅니다'; END IF;
  -- 수량 연동 보정이 끝난 뒤, 아직 주문에 묶이지 않은 줄만 검사
  v_def := v_new;
  v_new := regexp_replace(v_def,
    '(\n\s*FOR r IN\s+SELECT rr\.id, rr\.product_id\s+FROM rental_reservations rr)',
    E'\n  PERFORM private.assert_price_display_rules(ARRAY(\n    SELECT rr.id FROM rental_reservations rr\n     WHERE rr.id = ANY(p_reservation_ids)\n       AND NOT EXISTS (SELECT 1 FROM order_items oi WHERE oi.reservation_id = rr.id)));\n\\1');
  IF v_new = v_def THEN RAISE EXCEPTION '875: create_reservation_order 줄 삽입 위치를 찾지 못했습니다'; END IF;
  EXECUTE v_new;
END
$do$;

-- 신청 후 수정: 같은 규칙 + 거절 사유 4종 안내
DO $do$
DECLARE v_def text; v_new text;
BEGIN
  v_def := pg_get_functiondef('public.edit_submitted_reservation_order(bigint,bigint[],jsonb,uuid[],integer)'::regprocedure);
  IF position('assert_price_display_rules' IN v_def) > 0 THEN RETURN; END IF;

  v_new := regexp_replace(v_def,
    '(-- create_reservation_order 의 요금 미등록 가드는[^\n]*\n\s*)IF NOT EXISTS \(',
    E'\\1IF private.price_display_mode_of((SELECT x.product_id FROM rental_reservations x WHERE x.id = v_rid)) IS DISTINCT FROM ''options_only'' AND NOT EXISTS (');
  IF v_new = v_def THEN RAISE EXCEPTION '875: edit PRICE_UNSET 형태가 예상과 다릅니다'; END IF;

  v_def := v_new;
  v_new := regexp_replace(v_def,
    '(\n\s*-- 모든 최종 예약이 같은 원래 코드를 갖도록 보장)',
    E'\n    PERFORM private.assert_price_display_rules(v_final_ids);\n\\1');
  IF v_new = v_def THEN RAISE EXCEPTION '875: edit 규칙 삽입 위치를 찾지 못했습니다'; END IF;

  v_def := v_new;
  v_new := replace(v_def,
    $q$'PICKUP_LEAD_TIME', 'RENTAL_PERIOD_EXCEEDED'$q$,
    $q$'PICKUP_LEAD_TIME', 'RENTAL_PERIOD_EXCEEDED',
          'PRICE_BLOCKED', 'OPTION_REQUIRED', 'OPTION_SINGLE_SELECT', 'OPTION_QTY_LIMIT'$q$);
  v_new := regexp_replace(v_new,
    '(\n\s*WHEN ''RENTAL_PERIOD_EXCEEDED''[^\n]*)',
    E'\\1\n        WHEN ''PRICE_BLOCKED''                THEN ''지금은 예약신청을 받지 않는 상품이 포함되어 있어요''\n        WHEN ''OPTION_REQUIRED''              THEN ''옵션상품을 1개 이상 담아 주세요''\n        WHEN ''OPTION_SINGLE_SELECT''         THEN ''하나만 선택할 수 있는 옵션이 두 가지 이상 담겨 있어요''\n        WHEN ''OPTION_QTY_LIMIT''             THEN ''옵션 수량은 상품 수량을 넘을 수 없어요''');
  IF position('''OPTION_QTY_LIMIT''             THEN' IN v_new) = 0 THEN RAISE EXCEPTION '875: edit 안내 문구 삽입 위치를 찾지 못했습니다'; END IF;
  EXECUTE v_new;
END
$do$;

-- 내부 보조 함수는 직접 실행 대상이 아니다
REVOKE ALL ON FUNCTION private.price_display_mode_of(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.assert_price_display_rules(bigint[]) FROM PUBLIC, anon, authenticated;
