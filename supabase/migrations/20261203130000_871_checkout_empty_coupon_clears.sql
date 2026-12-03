-- Migration 871: 신청에 쓸 쿠폰이 하나도 없으면 이전 쿠폰 기록을 지운다
--
-- 문제(2026-12-03 sp5, Stage 재현): 고른 쿠폰이 전부 부적격이면 서버가 쿠폰 목록 없이(NULL) 다시 신청하는데,
--   create_reservation_order 는 NULL 이면 order_coupons 를 건드리지 않는다. 남은 행은 이후 재계산
--   (#870 반납 방법 변경, sync_order_after_composition_change)에서 할인으로 되살아난다.
-- 해결: 신청 경로(create_checkout_reservation_order)는 NULL 을 빈 목록으로 넘긴다.
--   create_reservation_order 는 바꾸지 않는다. 적용 순서: #868 뒤. 서버 코드 변경 없음.
--
-- ROLLBACK: 같은 DO 블록에서 v_new 와 v_anchor 를 바꿔 실행.

DO $do$
DECLARE
  v_def    text;
  v_anchor text := 'p_selected_points, v_fee, p_selected_coupon_ids) AS c;';
  v_new    text := 'p_selected_points, v_fee, COALESCE(p_selected_coupon_ids, ''{}''::uuid[])) AS c;';
BEGIN
  IF to_regprocedure('public.create_checkout_reservation_order(uuid,bigint[],integer,uuid[])') IS NULL THEN
    RAISE EXCEPTION '868 을 먼저 적용해야 합니다 (create_checkout_reservation_order 없음)';
  END IF;
  SELECT pg_get_functiondef('public.create_checkout_reservation_order(uuid,bigint[],integer,uuid[])'::regprocedure) INTO v_def;

  IF position(v_new IN v_def) > 0 THEN
    RAISE NOTICE '이미 적용됨 — 건너뜀';
    RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 THEN
    RAISE EXCEPTION '앵커를 찾지 못했습니다 — 라이브 정의가 예상과 다릅니다';
  END IF;

  EXECUTE replace(v_def, v_anchor, v_new);
END
$do$;

REVOKE ALL ON FUNCTION public.create_checkout_reservation_order(uuid, bigint[], integer, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_checkout_reservation_order(uuid, bigint[], integer, uuid[]) TO service_role;
