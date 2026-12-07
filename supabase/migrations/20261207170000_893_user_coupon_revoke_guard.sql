-- Migration #893: 쿠폰 회수 표시 보호 (2026-12-07, sp6 검수 반영)
-- user_coupons 는 CMS 로그인 계정에 직접 쓰기가 열려 있어(RLS is_cms_user 전체 허용), 회수 표시를 풀거나
-- 회수 조건 확인 없이 넣거나 회수 행을 지울 수 있었다. 로그인 계정(authenticated·anon)의 직접 변경만 막는다.
-- 회수 함수(SECURITY DEFINER)·service_role 경로는 그대로. 트리거 함수는 호출자 역할을 봐야 하므로 SECURITY INVOKER.
-- 적용 순서: #892 다음. Stage → Production.

CREATE OR REPLACE FUNCTION private.guard_user_coupon_revoke()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path TO 'public' AS $fn$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.revoked_at IS NOT NULL THEN
      RAISE EXCEPTION 'COUPON_REVOKE_PROTECTED';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.revoked_at IS NOT NULL OR NEW.revoked_by IS NOT NULL THEN
      RAISE EXCEPTION 'COUPON_REVOKE_PROTECTED';
    END IF;
  ELSIF NEW.revoked_at IS DISTINCT FROM OLD.revoked_at OR NEW.revoked_by IS DISTINCT FROM OLD.revoked_by THEN
    RAISE EXCEPTION 'COUPON_REVOKE_PROTECTED';
  END IF;
  RETURN NEW;
END;
$fn$;

REVOKE ALL ON FUNCTION private.guard_user_coupon_revoke() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_user_coupons_guard_revoke ON public.user_coupons;
CREATE TRIGGER trg_user_coupons_guard_revoke
  BEFORE INSERT OR UPDATE OR DELETE ON public.user_coupons
  FOR EACH ROW EXECUTE FUNCTION private.guard_user_coupon_revoke();

-- ROLLBACK(참고용): DROP TRIGGER trg_user_coupons_guard_revoke ON public.user_coupons; DROP FUNCTION private.guard_user_coupon_revoke();
