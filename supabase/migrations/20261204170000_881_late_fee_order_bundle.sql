-- Migration #881: 연체료를 예약(주문) 1건 단위로 안내·결제 (2026-12-04, Stephen "네, 묶어서 결제")
-- 기록(late_fees)은 장비별 1건 그대로. 결제·확인·요청카드만 같은 주문의 미납분을 묶는다.
--  ① private.late_fee_group_ids      같은 주문(같은 고객)의 연체료 id
--  ② pay_late_fee_mock               p_expected_total 을 주면 미납분 전부를 한 번에(금액이 화면과 다르면 409). 없으면 기존처럼 1건
--  ③ admin_confirm_late_fee_paid     같은 방식
--  ④ notify_late_fee_payment_request 카드 금액 = 미납 합계 · auto_detect_late_fees 는 예약당 카드 1장
-- 적용 순서: Stage → Production. 코드보다 먼저 적용(옛 코드는 인자 없이 호출해 기존 동작 유지).
-- ROLLBACK: 코드 복원 후 #269(pay_late_fee_mock)·#788(admin_confirm)·#835 ③(notify)·#789(auto_detect) 정의 재실행,
--           DROP FUNCTION pay_late_fee_mock(uuid, numeric), admin_confirm_late_fee_paid(uuid, uuid, numeric), private.late_fee_group_ids(uuid).

CREATE OR REPLACE FUNCTION private.late_fee_group_ids(p_late_fee_id uuid)
RETURNS uuid[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(array_agg(DISTINCT lf2.id), ARRAY[]::uuid[])
  FROM late_fees lf
  JOIN rental_reservations r ON r.id = lf.reservation_id
  JOIN late_fees lf2 ON lf2.reservation_id = lf.reservation_id
    OR lf2.reservation_id IN (
         SELECT oi2.reservation_id
         FROM order_items oi
         JOIN order_items oi2 ON oi2.order_id = oi.order_id
         WHERE oi.reservation_id = lf.reservation_id
       )
  JOIN rental_reservations r2 ON r2.id = lf2.reservation_id AND r2.user_id = r.user_id
  WHERE lf.id = p_late_fee_id;
$$;
REVOKE ALL ON FUNCTION private.late_fee_group_ids(uuid) FROM PUBLIC, anon, authenticated;

DROP FUNCTION IF EXISTS public.pay_late_fee_mock(uuid);
CREATE OR REPLACE FUNCTION public.pay_late_fee_mock(p_late_fee_id uuid, p_expected_total numeric DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_owner_id  uuid;
  v_caller_id uuid := auth.uid();
  v_ids       uuid[];
  v_unpaid    uuid[];
  v_total     numeric;
BEGIN
  IF v_caller_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', '로그인이 필요합니다.', 'status', 401);
  END IF;

  SELECT rr.user_id INTO v_owner_id
  FROM late_fees lf JOIN rental_reservations rr ON rr.id = lf.reservation_id
  WHERE lf.id = p_late_fee_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', '연체료를 찾을 수 없습니다.', 'status', 404);
  END IF;
  IF v_owner_id IS NULL OR v_owner_id <> v_caller_id THEN
    RETURN jsonb_build_object('ok', false, 'error', '접근 권한이 없습니다.', 'status', 403);
  END IF;

  v_ids := CASE WHEN p_expected_total IS NULL THEN ARRAY[p_late_fee_id] ELSE private.late_fee_group_ids(p_late_fee_id) END;

  -- 동시 결제 방지: 대상 행을 같은 순서로 잠근 뒤 미납분만 확정
  PERFORM 1 FROM late_fees WHERE id = ANY(v_ids) ORDER BY id FOR UPDATE;
  SELECT array_agg(id), SUM(fee_amount) INTO v_unpaid, v_total
  FROM late_fees WHERE id = ANY(v_ids) AND is_paid = false;

  IF v_unpaid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', '이미 결제된 연체료입니다.', 'status', 409);
  END IF;
  IF p_expected_total IS NOT NULL AND v_total <> p_expected_total THEN
    RETURN jsonb_build_object('ok', false, 'error', '결제할 금액이 바뀌었습니다. 화면을 새로고침해 확인해 주세요.', 'status', 409);
  END IF;

  UPDATE late_fees SET is_paid = true, paid_at = now(), updated_at = now() WHERE id = ANY(v_unpaid);

  RETURN jsonb_build_object('ok', true, 'fee_amount', v_total, 'count', array_length(v_unpaid, 1), 'late_fee_ids', to_jsonb(v_unpaid));
END;
$$;
REVOKE ALL ON FUNCTION public.pay_late_fee_mock(uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pay_late_fee_mock(uuid, numeric) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.admin_confirm_late_fee_paid(uuid, uuid);
CREATE OR REPLACE FUNCTION public.admin_confirm_late_fee_paid(p_late_fee_id uuid, p_admin_id uuid, p_expected_total numeric DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reservation_id bigint;
  v_ids            uuid[];
  v_unpaid         uuid[];
  v_total          numeric;
BEGIN
  IF p_admin_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', '관리자 정보가 없습니다.', 'status', 400);
  END IF;

  SELECT reservation_id INTO v_reservation_id FROM late_fees WHERE id = p_late_fee_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', '연체료를 찾을 수 없습니다.', 'status', 404);
  END IF;

  v_ids := CASE WHEN p_expected_total IS NULL THEN ARRAY[p_late_fee_id] ELSE private.late_fee_group_ids(p_late_fee_id) END;

  PERFORM 1 FROM late_fees WHERE id = ANY(v_ids) ORDER BY id FOR UPDATE;
  SELECT array_agg(id), SUM(fee_amount) INTO v_unpaid, v_total
  FROM late_fees WHERE id = ANY(v_ids) AND is_paid = false;

  IF v_unpaid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', '이미 결제 완료된 연체료입니다.', 'status', 409);
  END IF;
  IF p_expected_total IS NOT NULL AND v_total <> p_expected_total THEN
    RETURN jsonb_build_object('ok', false, 'error', '연체료 금액이 바뀌었습니다. 다시 확인해 주세요.', 'status', 409);
  END IF;

  UPDATE late_fees SET is_paid = true, paid_at = now(), confirmed_by = p_admin_id, updated_at = now() WHERE id = ANY(v_unpaid);

  RETURN jsonb_build_object('ok', true, 'reservation_id', v_reservation_id, 'fee_amount', v_total,
                            'count', array_length(v_unpaid, 1), 'late_fee_ids', to_jsonb(v_unpaid));
END;
$$;
REVOKE ALL ON FUNCTION public.admin_confirm_late_fee_paid(uuid, uuid, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_confirm_late_fee_paid(uuid, uuid, numeric) TO service_role;

-- ④ 요청 카드: 금액·상품 표기를 예약(미납 합계) 기준으로
DO $do$
DECLARE
  v_def text;
  v_new text;
BEGIN
  v_def := pg_get_functiondef('public.notify_late_fee_payment_request(uuid)'::regprocedure);
  IF position('late-fee-group-881' IN v_def) > 0 THEN RETURN; END IF;

  v_new := regexp_replace(v_def, '(v_content\s+TEXT;)', E'\\1\n  v_total       NUMERIC;\n  v_hours       INT;\n  v_count       INT;\n  v_label       TEXT;');

  v_new := regexp_replace(v_new, '(v_session_id := public\.find_or_create_general_chat_session\(v_user_id, v_fee\.reservation_id\);)',
    $new$-- late-fee-group-881
  SELECT SUM(lf.fee_amount), MAX(lf.hours_late), COUNT(*)
  INTO v_total, v_hours, v_count
  FROM late_fees lf
  WHERE lf.id = ANY(private.late_fee_group_ids(p_late_fee_id)) AND lf.is_paid = false;
  IF COALESCE(v_count, 0) = 0 THEN
    RETURN;
  END IF;
  IF v_count > 1 THEN
    SELECT COALESCE(ppar.name, p.name) || ' 외 ' || (v_count - 1)::TEXT || '개 상품' INTO v_label
    FROM rental_reservations rr
    JOIN products p ON p.id = rr.product_id LEFT JOIN products ppar ON ppar.id = p.parent_product_id
    WHERE rr.id = v_fee.reservation_id;
  END IF;

  \1$new$);

  v_new := regexp_replace(v_new, '(''late_fee_request'',\s*v_fee\.reservation_id,\s*)NULL,', E'\\1v_label,');
  v_new := replace(v_new, 'to_char(v_fee.fee_amount,', 'to_char(v_total,');
  v_new := regexp_replace(v_new, '''fee_amount'',\s*v_fee\.fee_amount,', '''fee_amount'',   v_total,');
  v_new := regexp_replace(v_new, '''hours_late'',\s*v_fee\.hours_late,', '''hours_late'',   v_hours,');

  IF position('late-fee-group-881' IN v_new) = 0 OR position('v_label,' IN v_new) = 0
     OR position('to_char(v_total,' IN v_new) = 0 OR v_new ~ '''fee_amount'',\s*v_fee\.fee_amount' OR v_new ~ '''hours_late'',\s*v_fee\.hours_late' THEN
    RAISE EXCEPTION '881: notify_late_fee_payment_request 형태가 예상과 다릅니다';
  END IF;
  EXECUTE v_new;
END
$do$;

-- 자동 감지: 장비별 기록은 그대로 만들고, 요청 카드는 예약(주문)당 1장
DO $do$
DECLARE
  v_def text;
  v_new text;
BEGIN
  v_def := pg_get_functiondef('public.auto_detect_late_fees()'::regprocedure);
  IF position('late-fee-one-card-881' IN v_def) > 0 THEN RETURN; END IF;

  v_new := regexp_replace(v_def, '(v_new_fee_id\s+UUID;)', E'\\1\n  v_new_ids       UUID[] := ARRAY[]::UUID[];\n  v_done          UUID[] := ARRAY[]::UUID[];\n  v_id            UUID;');
  v_new := regexp_replace(v_new, 'PERFORM public\.notify_late_fee_payment_request\(v_new_fee_id\);\s*END LOOP;',
    $new$v_new_ids := v_new_ids || v_new_fee_id;
  END LOOP;

  -- late-fee-one-card-881: 같은 주문의 새 연체료는 카드 1장
  FOREACH v_id IN ARRAY v_new_ids LOOP
    IF v_id = ANY(v_done) THEN CONTINUE; END IF;
    PERFORM public.notify_late_fee_payment_request(v_id);
    v_done := v_done || private.late_fee_group_ids(v_id);
  END LOOP;$new$);

  IF position('late-fee-one-card-881' IN v_new) = 0 OR position('v_new_ids       UUID[]' IN v_new) = 0 THEN
    RAISE EXCEPTION '881: auto_detect_late_fees 형태가 예상과 다릅니다';
  END IF;
  EXECUTE v_new;
END
$do$;
