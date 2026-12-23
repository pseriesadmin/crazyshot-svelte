-- Migration #936: 방문 수령도 '출고중'(shipped)을 거친다 (2026-12-23, Stephen 지시)
--
-- 배경: 대여 나갈 상품을 관리자가 미리 출고검수하면 '출고중', 고객이 받으면 [수령완료]로 '대여중'이 된다. 지금까지 방문 수령은 계약완료 → 대여중으로 바로 갔다.
-- 변경(라이브 정의 = #798·#799, Stage·Production md5 동일 확인 2026-12-23):
--   ① update_reservation_status: 계약완료의 다음 단계는 수령 방식과 무관하게 shipped. 방문 수령의 confirmed → in_use 도 계속 허용한다
--      (이 마이그레이션을 코드보다 먼저 적용해도 배포 전 화면이 그대로 동작하도록).
--   ② revert_reservation_status: 대여중 되돌리기는 수령 방식과 무관하게 shipped(한 번에 한 단계 — 방문 수령을 계약완료로 두 단계 되돌리지 않는다).
--   그 외 규칙은 라이브 정의 그대로다.
-- 권한: 서버 전용(service_role) 유지. 적용 순서: crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh) → 코드 배포.
-- ROLLBACK: #798 의 update_reservation_status, #799 의 revert_reservation_status 정의로 CREATE OR REPLACE.

CREATE OR REPLACE FUNCTION public.update_reservation_status(p_reservation_id bigint, p_new_status text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_current_status TEXT;
  v_pickup_method  TEXT;
  v_return_method  TEXT;
  v_product_id     UUID;
  v_allowed_next   TEXT;
  v_updated_count  INT;
  v_is_sale        BOOLEAN;
  v_shortage       INT := 0;
BEGIN
  SELECT status, pickup_method, return_method, product_id
    INTO v_current_status, v_pickup_method, v_return_method, v_product_id
  FROM rental_reservations
  WHERE id = p_reservation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', '예약을 찾을 수 없습니다.');
  END IF;

  IF v_current_status IN ('completed', 'cancelled', 'damage_claimed', 'expired') THEN
    RETURN jsonb_build_object('ok', false, 'error', '이미 종료된 예약은 상태를 변경할 수 없습니다.');
  END IF;

  IF p_new_status IN ('cancelled', 'damage_claimed') THEN
    UPDATE rental_reservations SET status = p_new_status, updated_at = NOW()
    WHERE id = p_reservation_id;
    GET DIAGNOSTICS v_updated_count = ROW_COUNT;
    IF v_updated_count = 0 THEN
      RETURN jsonb_build_object('ok', false, 'error', '상태 변경에 실패했습니다.');
    END IF;

    IF p_new_status = 'cancelled' THEN
      PERFORM private.restore_sale_stock_on_cancel(p_reservation_id);
    END IF;

    RETURN jsonb_build_object('ok', true);
  END IF;

  v_allowed_next := CASE v_current_status
    WHEN 'pending'           THEN 'hold'
    WHEN 'hold'               THEN 'confirmed'
    WHEN 'confirmed'          THEN 'shipped'
    WHEN 'shipped'            THEN 'in_use'
    WHEN 'in_use'             THEN CASE WHEN v_return_method = 'visit' THEN 'returned' ELSE 'return_requested' END
    WHEN 'return_requested'   THEN 'returned'
    WHEN 'returned'           THEN 'completed'
    ELSE NULL
  END;

  -- #798: 방문 반납도 고객 제출로 대여중 → 반납접수 가능(CMS 방문 반납 처리 in_use → returned 직행은 위 CASE 그대로)
  IF v_allowed_next IS NULL OR (
       p_new_status <> v_allowed_next
       AND NOT (v_current_status = 'in_use' AND v_return_method = 'visit' AND p_new_status = 'return_requested')
       -- #936: 배포 전 화면이 보내는 방문 수령 '바로 대여중'도 계속 받는다
       AND NOT (v_current_status = 'confirmed' AND v_pickup_method = 'visit' AND p_new_status = 'in_use')
     ) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', format('허용되지 않은 상태 전환입니다. (현재: %s → 요청: %s)', v_current_status, p_new_status)
    );
  END IF;

  UPDATE rental_reservations SET status = p_new_status, updated_at = NOW()
  WHERE id = p_reservation_id;
  GET DIAGNOSTICS v_updated_count = ROW_COUNT;

  IF v_updated_count = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', '상태 변경에 실패했습니다.');
  END IF;

  IF p_new_status = 'confirmed' THEN
    IF v_product_id IS NOT NULL THEN
      SELECT COALESCE(par.sale_only, p.sale_only, false) INTO v_is_sale FROM products p LEFT JOIN products par ON par.id = p.parent_product_id WHERE p.id = v_product_id;
      IF v_is_sale THEN
        UPDATE products
           SET is_active = false, auto_deactivated_reservation_id = p_reservation_id
         WHERE id = v_product_id AND is_active = true;
      END IF;
    END IF;

    v_shortage := private.apply_sale_stock_on_confirm(p_reservation_id);
    IF v_shortage > 0 THEN
      RETURN jsonb_build_object('ok', true, 'sale_stock_shortage', v_shortage);
    END IF;
  END IF;

  RETURN jsonb_build_object('ok', true);

EXCEPTION WHEN OTHERS THEN
  RETURN jsonb_build_object('ok', false, 'error', SQLERRM);
END;
$function$;

REVOKE ALL ON FUNCTION public.update_reservation_status(bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_reservation_status(bigint, text) TO service_role;

CREATE OR REPLACE FUNCTION public.revert_reservation_status(
  p_reservation_id  bigint,
  p_expected_status text,
  p_admin_id        uuid,
  p_reason          text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_status        TEXT;
  v_return_book   TEXT;
  v_user_id       UUID;
  v_target        TEXT;
  v_reason        TEXT := btrim(COALESCE(p_reason, ''));
BEGIN
  IF char_length(v_reason) < 2 OR char_length(v_reason) > 200 THEN
    RETURN jsonb_build_object('ok', false, 'error', '되돌리는 사유를 2자 이상 200자 이하로 입력해 주세요.');
  END IF;

  SELECT status, dhero_return_book_id, user_id
    INTO v_status, v_return_book, v_user_id
  FROM rental_reservations
  WHERE id = p_reservation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', '예약을 찾을 수 없습니다.');
  END IF;

  IF v_status IS DISTINCT FROM p_expected_status THEN
    RETURN jsonb_build_object('ok', false, 'error', '예약 단계가 그 사이에 바뀌었어요. 화면을 새로고침해 현재 단계를 확인해 주세요.');
  END IF;

  v_target := CASE v_status
    WHEN 'return_requested' THEN 'in_use'
    WHEN 'in_use'           THEN 'shipped'
    ELSE NULL
  END;

  IF v_target IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', '이 단계는 되돌릴 수 없습니다. (반납접수·대여중 단계만 가능)');
  END IF;

  IF EXISTS (SELECT 1 FROM late_fees WHERE reservation_id = p_reservation_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', '연체료가 발생한 예약은 단계를 되돌릴 수 없습니다.');
  END IF;

  IF EXISTS (SELECT 1 FROM reservation_inspection_issues WHERE reservation_id = p_reservation_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', '검수 이슈가 등록된 예약은 단계를 되돌릴 수 없습니다.');
  END IF;

  IF v_status = 'return_requested' AND v_return_book IS NOT NULL AND btrim(v_return_book) <> '' THEN
    RETURN jsonb_build_object('ok', false, 'error', '두발히어로 반품 접수가 되어 있습니다. 두발히어로에서 반품 접수를 먼저 정리한 뒤 되돌려 주세요.');
  END IF;

  UPDATE rental_reservations SET status = v_target, updated_at = NOW()
  WHERE id = p_reservation_id;

  INSERT INTO rental_action_logs (reservation_id, action_type, performed_by, note)
  VALUES (p_reservation_id, 'status_revert', p_admin_id, format('%s → %s | %s', v_status, v_target, v_reason));

  RETURN jsonb_build_object('ok', true, 'from', v_status, 'to', v_target, 'user_id', v_user_id);

EXCEPTION WHEN OTHERS THEN
  RETURN jsonb_build_object('ok', false, 'error', SQLERRM);
END;
$function$;

REVOKE ALL ON FUNCTION public.revert_reservation_status(bigint, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revert_reservation_status(bigint, text, uuid, text) TO service_role;
