-- Migration #892: 발급된 미사용 쿠폰 회수 (2026-12-07, Stephen 확정)
-- 정책: 행을 지우지 않고 회수 표시(revoked_at). 지우면 order_coupons·orders FK 에 막히고, 자동배포가 같은 쿠폰을 다시 발급한다.
--  · 사용분·살아 있는 주문(취소·만료가 아닌 예약이 있는 주문)에 담긴 쿠폰은 회수 불가
--  · 회수분은 사용·주문 담기 불가. 보유 행이 남으므로 재발급되지 않고 총 발행 개수에도 계속 포함
-- 적용 순서: Stage → Production. 코드(회수분 제외 조회)보다 DB 를 먼저 적용해야 한다.

ALTER TABLE public.user_coupons
  ADD COLUMN IF NOT EXISTS revoked_at timestamptz,
  ADD COLUMN IF NOT EXISTS revoked_by uuid;

COMMENT ON COLUMN public.user_coupons.revoked_at IS '관리자 회수 시각 — NULL 이 아니면 고객 화면에서 제외하고 사용·주문 담기를 거절한다 (Migration #892)';

-- ── 회수 함수(서버 전용) ───────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.cms_revoke_user_coupon(p_user_coupon_id uuid, p_user_id uuid, p_admin_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $fn$
DECLARE
  v_uc public.user_coupons%ROWTYPE;
BEGIN
  -- FOR UPDATE: 주문 담기(FK·차단 트리거의 FOR SHARE)·사용 처리와 직렬화
  SELECT * INTO v_uc FROM user_coupons WHERE id = p_user_coupon_id AND user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'NOT_FOUND');
  END IF;
  IF v_uc.revoked_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ALREADY_REVOKED');
  END IF;
  IF v_uc.used_at IS NOT NULL OR COALESCE(v_uc.used_count, 0) > 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ALREADY_USED');
  END IF;

  IF EXISTS (
    SELECT 1
      FROM (
        SELECT oc.order_id FROM order_coupons oc WHERE oc.user_coupon_id = p_user_coupon_id
        UNION
        SELECT o.id FROM orders o WHERE o.selected_coupon_id = p_user_coupon_id
      ) linked
      JOIN order_items i ON i.order_id = linked.order_id
      JOIN rental_reservations r ON r.id = i.reservation_id
     WHERE r.status::text NOT IN ('cancelled', 'expired')
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'IN_ORDER');
  END IF;

  UPDATE user_coupons SET revoked_at = now(), revoked_by = p_admin_id WHERE id = p_user_coupon_id;
  RETURN jsonb_build_object('ok', true);
END;
$fn$;

REVOKE ALL ON FUNCTION public.cms_revoke_user_coupon(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_revoke_user_coupon(uuid, uuid, uuid) TO service_role;

-- ── 회수분을 주문에 새로 담지 못하게 막는다 ────────────────────────────
CREATE OR REPLACE FUNCTION private.block_revoked_order_coupon()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE
  v_revoked timestamptz;
BEGIN
  SELECT revoked_at INTO v_revoked FROM user_coupons WHERE id = NEW.user_coupon_id FOR SHARE;
  IF v_revoked IS NOT NULL THEN
    RAISE EXCEPTION 'COUPON_REVOKED: 회수된 쿠폰입니다.';
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE OR REPLACE FUNCTION private.block_revoked_selected_coupon()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
DECLARE
  v_revoked timestamptz;
BEGIN
  IF NEW.selected_coupon_id IS NULL
     OR (TG_OP = 'UPDATE' AND NEW.selected_coupon_id IS NOT DISTINCT FROM OLD.selected_coupon_id) THEN
    RETURN NEW;
  END IF;
  SELECT revoked_at INTO v_revoked FROM user_coupons WHERE id = NEW.selected_coupon_id FOR SHARE;
  IF v_revoked IS NOT NULL THEN
    RAISE EXCEPTION 'COUPON_REVOKED: 회수된 쿠폰입니다.';
  END IF;
  RETURN NEW;
END;
$fn$;

REVOKE ALL ON FUNCTION private.block_revoked_order_coupon() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.block_revoked_selected_coupon() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_order_coupons_block_revoked ON public.order_coupons;
CREATE TRIGGER trg_order_coupons_block_revoked
  BEFORE INSERT OR UPDATE OF user_coupon_id ON public.order_coupons
  FOR EACH ROW EXECUTE FUNCTION private.block_revoked_order_coupon();

DROP TRIGGER IF EXISTS trg_orders_block_revoked_coupon ON public.orders;
CREATE TRIGGER trg_orders_block_revoked_coupon
  BEFORE INSERT OR UPDATE OF selected_coupon_id ON public.orders
  FOR EACH ROW EXECUTE FUNCTION private.block_revoked_selected_coupon();

-- ── 사용 판정에서 회수분 거절 — 현행 정의를 읽어 한 곳만 끼워 넣는다(앵커 불일치 시 중단) ──
DO $do$
DECLARE
  v_def text;
  v_anchor text := '  -- 같은 주문에서 이미 소진된 쿠폰의 중복 호출은';
BEGIN
  v_def := pg_get_functiondef('private._validate_and_consume_coupon(uuid,bigint,uuid)'::regprocedure);
  IF position('Migration #892' in v_def) > 0 THEN RETURN; END IF;
  IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 THEN
    RAISE EXCEPTION 'Migration #892 anchor mismatch';
  END IF;
  v_def := replace(v_def, v_anchor,
    E'  -- 관리자가 회수한 쿠폰 (Migration #892)\n'
    || E'  IF EXISTS (SELECT 1 FROM user_coupons WHERE id = p_user_coupon_id AND revoked_at IS NOT NULL) THEN\n'
    || E'    RETURN jsonb_build_object(''ok'', false, ''error'', ''COUPON_REVOKED'');\n'
    || E'  END IF;\n\n'
    || v_anchor);
  EXECUTE v_def;
END
$do$;

NOTIFY pgrst, 'reload schema';

-- ROLLBACK(참고용): DROP TRIGGER trg_order_coupons_block_revoked ON public.order_coupons;
--   DROP TRIGGER trg_orders_block_revoked_coupon ON public.orders; DROP FUNCTION public.cms_revoke_user_coupon(uuid,uuid,uuid);
--   private 함수 2개 DROP, _validate_and_consume_coupon 에서 #892 블록 제거. 컬럼은 회수 기록 보존을 위해 남긴다.
