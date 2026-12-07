-- Migration #891: #890 보정 — ① 삭제 회수 내역 부호 ② #859 회원 행 잠금 복원 ③ 시퀀스 권한 (2026-12-07, sp6·sp3 검수 MAJOR 2건 + MINOR)
-- ① cms_delete_manual_rental_history 가 admin_deduct 내역을 +금액으로 저장했다. 기존 차감 규칙은 음수(amount<0 — expire_due_points 가 이 행으로 적립 묶음을 차감)이므로
--    -v_back 으로 저장한다(balance_after 는 그대로). 혹시 이미 양수로 저장된 회수 행(ref_type='manual_rental_history', type='admin_deduct', amount>0)이 있으면 음수로 보정(없으면 0건).
-- ② #890 이 refresh_user_activity_counts 를 #858 본문으로 다시 써서 #859 의 PERFORM … FOR UPDATE 가 사라졌다 — 잠금 + 직접 입력 합산을 함께 갖는 정의로 재정의.
-- ③ manual_rental_history_id_seq 의 anon·authenticated·PUBLIC 권한 회수(service_role 만).
-- 변경하지 않는 것: 표·다른 함수·활동 횟수 기준·get_customer_list(#890 그대로).
-- 적용 순서: crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh). 코드 변경 없음.
-- ROLLBACK: ① 부호는 되돌릴 이유가 없다(#890 본문의 +v_back 은 오류). ② #890 본문(잠금 없는 정의)으로 되돌릴 수 있으나 권장하지 않는다. ③ GRANT USAGE, SELECT ON SEQUENCE … TO anon, authenticated.

CREATE OR REPLACE FUNCTION public.cms_delete_manual_rental_history(p_id bigint, p_admin_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $fn$
DECLARE
  v_row manual_rental_history%ROWTYPE;
  v_back integer;
  v_balance integer;
BEGIN
  SELECT * INTO v_row FROM manual_rental_history WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'NOT_FOUND');
  END IF;
  PERFORM 1 FROM user_profiles WHERE user_id = v_row.user_id FOR UPDATE;
  DELETE FROM manual_rental_history WHERE id = p_id;
  IF v_row.points_awarded > 0 THEN
    SELECT COALESCE(points, 0) INTO v_balance FROM user_profiles WHERE user_id = v_row.user_id;
    v_back := LEAST(v_row.points_awarded, v_balance);
    IF v_back > 0 THEN
      UPDATE user_profiles SET points = points - v_back WHERE user_id = v_row.user_id RETURNING points INTO v_balance;
      -- 차감 내역은 음수로 저장(use·admin_deduct 공통 규칙)
      INSERT INTO point_transactions (user_id, type, amount, balance_after, description, ref_type, ref_id, admin_id)
      VALUES (v_row.user_id, 'admin_deduct', -v_back, v_balance, '상품대여이력 직접 입력 삭제 — 적립 회수 (' || v_row.product_name || ')', 'manual_rental_history', p_id::text, p_admin_id);
    END IF;
  END IF;
  PERFORM private.refresh_user_activity_counts(v_row.user_id);
  RETURN jsonb_build_object('ok', true);
END;
$fn$;
REVOKE ALL ON FUNCTION public.cms_delete_manual_rental_history(bigint, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_delete_manual_rental_history(bigint, uuid) TO service_role;

-- 이미 양수로 저장된 회수 행 보정(있다면)
UPDATE public.point_transactions
   SET amount = -amount
 WHERE ref_type = 'manual_rental_history' AND type = 'admin_deduct' AND amount > 0;

CREATE OR REPLACE FUNCTION private.refresh_user_activity_counts(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $fn$
DECLARE
  v_rental integer;
  v_late   integer;
  v_damage integer;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN;
  END IF;

  -- 같은 회원의 동시 재계산을 순서대로 처리(행이 없으면 아무 것도 하지 않음) — #859
  PERFORM 1 FROM public.user_profiles up WHERE up.id = p_user_id FOR UPDATE;

  SELECT COUNT(*)::INT INTO v_rental
    FROM public.rental_reservations r
   WHERE r.user_id = p_user_id AND r.status = 'completed';
  v_rental := v_rental + (SELECT COUNT(*)::INT FROM public.manual_rental_history m WHERE m.user_id = p_user_id);

  SELECT COUNT(*)::INT INTO v_late
    FROM public.late_fees lf
    JOIN public.rental_reservations r ON r.id = lf.reservation_id
   WHERE r.user_id = p_user_id;
  v_late := v_late + (SELECT COUNT(*)::INT FROM public.manual_rental_history m WHERE m.user_id = p_user_id AND m.is_late);

  SELECT COUNT(*)::INT INTO v_damage
    FROM public.reservation_inspection_issues ii
    JOIN public.rental_reservations r ON r.id = ii.reservation_id
   WHERE r.user_id = p_user_id;
  v_damage := v_damage + (SELECT COUNT(*)::INT FROM public.manual_rental_history m WHERE m.user_id = p_user_id AND m.is_damaged);

  UPDATE public.user_profiles up
     SET rental_count = v_rental,
         late_return_count = v_late,
         damage_count = v_damage
   WHERE up.id = p_user_id
     AND (up.rental_count IS DISTINCT FROM v_rental
          OR up.late_return_count IS DISTINCT FROM v_late
          OR up.damage_count IS DISTINCT FROM v_damage);
END;
$fn$;
REVOKE ALL ON FUNCTION private.refresh_user_activity_counts(uuid) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON SEQUENCE public.manual_rental_history_id_seq FROM PUBLIC, anon, authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.manual_rental_history_id_seq TO service_role;
