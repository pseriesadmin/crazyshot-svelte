-- Migration #890: CMS 고객 '상품대여이력' 직접 입력 기록 (2026-12-07, Stephen 지시)
-- 배경: 이전 서비스 등 실제 예약이 없는 과거 대여를 관리자가 고객 상품대여이력에 직접 적어 넣는다.
-- 정책(Stephen 확정): 참고용 이력 — 실제 예약·재고에는 영향 없음. 대여 횟수·연체 횟수·파손 횟수와 포인트(적립)에는 반영한다.
-- 구성: ① manual_rental_history 표(서버 전용) ② 추가·삭제 함수(서버 전용, 포인트 적립/회수 포함)
--       ③ 활동 횟수 재계산 함수·고객 목록 함수에 직접 입력 건 합산(라이브 정의 3줄만 치환)
-- 포인트: 대여요금 × 포인트 적립 규칙(rental_complete)의 적립률, 규칙이 꺼져 있거나 0원이면 적립 없음. 구독회원 더블 적립은 적용하지 않는다(단순 규칙).
--         type 'earn'(유효기간 설정 자동 적용), ref_type 'manual_rental_history', ref_id = 기록 id. 삭제하면 적립했던 만큼(보유 한도 내) 회수한다.
-- 권한: 서버 전용 — 표·함수 모두 service_role 만.
-- 적용 순서: crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh). 코드보다 먼저 적용한다.
-- ROLLBACK(코드를 먼저 되돌린 뒤): get_customer_list 세 줄을 #857 본문으로, refresh_user_activity_counts 를 #858 본문으로 되돌리고
--   DROP FUNCTION public.cms_add_manual_rental_history, public.cms_delete_manual_rental_history; DROP TABLE public.manual_rental_history;
--   (적립된 포인트 내역은 ref_type='manual_rental_history' 로 찾아 별도 정리)

CREATE TABLE IF NOT EXISTS public.manual_rental_history (
  id             bigserial PRIMARY KEY,
  user_id        uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  product_name   text        NOT NULL CHECK (char_length(btrim(product_name)) BETWEEN 1 AND 100),
  start_date     date        NOT NULL,
  end_date       date        NOT NULL,
  rental_fee     integer     NOT NULL DEFAULT 0 CHECK (rental_fee BETWEEN 0 AND 100000000),
  is_late        boolean     NOT NULL DEFAULT false,
  is_damaged     boolean     NOT NULL DEFAULT false,
  memo           text        CHECK (memo IS NULL OR char_length(memo) <= 500),
  points_awarded integer     NOT NULL DEFAULT 0 CHECK (points_awarded >= 0),
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT manual_rental_history_period CHECK (end_date >= start_date)
);
CREATE INDEX IF NOT EXISTS idx_manual_rental_history_user ON public.manual_rental_history (user_id, start_date DESC);
ALTER TABLE public.manual_rental_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.manual_rental_history FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.manual_rental_history TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.manual_rental_history_id_seq TO service_role;

-- ① 활동 횟수 재계산: #858 본문 + 직접 입력 건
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

-- ② 추가
CREATE OR REPLACE FUNCTION public.cms_add_manual_rental_history(
  p_user_id uuid, p_product_name text, p_start_date date, p_end_date date,
  p_rental_fee integer, p_is_late boolean, p_is_damaged boolean, p_memo text, p_admin_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $fn$
DECLARE
  v_id bigint;
  v_rate numeric;
  v_points integer := 0;
  v_balance integer;
BEGIN
  IF p_user_id IS NULL OR p_product_name IS NULL OR char_length(btrim(p_product_name)) NOT BETWEEN 1 AND 100
     OR p_start_date IS NULL OR p_end_date IS NULL OR p_end_date < p_start_date
     OR p_rental_fee IS NULL OR p_rental_fee < 0 OR p_rental_fee > 100000000
     OR (p_memo IS NOT NULL AND char_length(p_memo) > 500) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'INVALID_INPUT');
  END IF;
  -- 같은 고객의 동시 입력·삭제를 줄 세운다
  PERFORM 1 FROM user_profiles WHERE user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'USER_NOT_FOUND');
  END IF;

  INSERT INTO manual_rental_history (user_id, product_name, start_date, end_date, rental_fee, is_late, is_damaged, memo, created_by)
  VALUES (p_user_id, btrim(p_product_name), p_start_date, p_end_date, p_rental_fee, COALESCE(p_is_late, false), COALESCE(p_is_damaged, false), NULLIF(btrim(COALESCE(p_memo, '')), ''), p_admin_id)
  RETURNING id INTO v_id;

  SELECT rate INTO v_rate FROM point_earn_rules WHERE event_type = 'rental_complete' AND is_active;
  IF v_rate IS NOT NULL AND v_rate > 0 AND p_rental_fee > 0 THEN
    v_points := floor(p_rental_fee * v_rate)::integer;
  END IF;
  IF v_points > 0 THEN
    UPDATE user_profiles SET points = COALESCE(points, 0) + v_points WHERE user_id = p_user_id RETURNING points INTO v_balance;
    INSERT INTO point_transactions (user_id, type, amount, balance_after, description, ref_type, ref_id, admin_id)
    VALUES (p_user_id, 'earn', v_points, v_balance, '상품대여이력 직접 입력 적립 (' || btrim(p_product_name) || ')', 'manual_rental_history', v_id::text, p_admin_id);
    UPDATE manual_rental_history SET points_awarded = v_points WHERE id = v_id;
  END IF;

  PERFORM private.refresh_user_activity_counts(p_user_id);
  RETURN jsonb_build_object('ok', true, 'id', v_id, 'points', v_points);
END;
$fn$;

-- ② 삭제(잘못 입력한 기록 정정): 적립했던 포인트를 보유 한도 내에서 회수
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
      INSERT INTO point_transactions (user_id, type, amount, balance_after, description, ref_type, ref_id, admin_id)
      VALUES (v_row.user_id, 'admin_deduct', v_back, v_balance, '상품대여이력 직접 입력 삭제 — 적립 회수 (' || v_row.product_name || ')', 'manual_rental_history', p_id::text, p_admin_id);
    END IF;
  END IF;
  PERFORM private.refresh_user_activity_counts(v_row.user_id);
  RETURN jsonb_build_object('ok', true);
END;
$fn$;

REVOKE ALL ON FUNCTION public.cms_add_manual_rental_history(uuid, text, date, date, integer, boolean, boolean, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_add_manual_rental_history(uuid, text, date, date, integer, boolean, boolean, text, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.cms_delete_manual_rental_history(bigint, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_delete_manual_rental_history(bigint, uuid) TO service_role;

-- ③ 고객 목록 함수: 직접 입력 건 합산(#857 정의의 세 줄만 치환)
DO $patch$
DECLARE
  v_def TEXT;
  v_o1 TEXT := $o1$WHERE r.user_id = up.id AND r.status = 'completed') AS c_rental_count,$o1$;
  v_n1 TEXT := $n1$WHERE r.user_id = up.id AND r.status = 'completed')
                          + (SELECT COUNT(*)::INT FROM public.manual_rental_history m WHERE m.user_id = up.id) AS c_rental_count,$n1$;
  v_o2 TEXT := $o2$WHERE r.user_id = up.id) AS c_late_return_count,$o2$;
  v_n2 TEXT := $n2$WHERE r.user_id = up.id)
                          + (SELECT COUNT(*)::INT FROM public.manual_rental_history m WHERE m.user_id = up.id AND m.is_late) AS c_late_return_count,$n2$;
  v_o3 TEXT := $o3$WHERE r.user_id = up.id) AS c_damage_count,$o3$;
  v_n3 TEXT := $n3$WHERE r.user_id = up.id)
                          + (SELECT COUNT(*)::INT FROM public.manual_rental_history m WHERE m.user_id = up.id AND m.is_damaged) AS c_damage_count,$n3$;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO v_def
    FROM pg_proc p WHERE p.proname = 'get_customer_list' AND p.pronamespace = 'public'::regnamespace;
  IF v_def IS NULL THEN RAISE EXCEPTION 'get_customer_list 정의를 찾지 못했습니다'; END IF;
  IF position('manual_rental_history' IN v_def) > 0 THEN RETURN; END IF; -- 멱등
  IF position(v_o1 IN v_def) = 0 OR position(v_o2 IN v_def) = 0 OR position(v_o3 IN v_def) = 0 THEN
    RAISE EXCEPTION '#890 횟수 세 줄을 라이브 정의에서 찾지 못했습니다 — 적용 중단';
  END IF;
  EXECUTE replace(replace(replace(v_def, v_o1, v_n1), v_o2, v_n2), v_o3, v_n3);
END
$patch$;
