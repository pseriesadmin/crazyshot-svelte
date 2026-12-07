-- Migration #894: 회수 행은 로그인 계정이 어떤 칸도 바꾸지 못한다 (2026-12-07, sp5 SEC-1)
-- #893 은 revoked_* 변경만 막아, coupon_id·user_id 를 바꾸면 (user_id, coupon_id) 자리가 비어 같은 쿠폰을 다시 발급할 수 있었다.
-- 적용 순서: #892 → #893 → #894. Stage → Production.

CREATE OR REPLACE FUNCTION private.guard_user_coupon_revoke()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path TO 'public' AS $fn$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.revoked_at IS NOT NULL OR NEW.revoked_by IS NOT NULL THEN
      RAISE EXCEPTION 'COUPON_REVOKE_PROTECTED';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'COUPON_REVOKE_PROTECTED';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF NEW.revoked_at IS NOT NULL OR NEW.revoked_by IS DISTINCT FROM OLD.revoked_by THEN
    RAISE EXCEPTION 'COUPON_REVOKE_PROTECTED';
  END IF;
  RETURN NEW;
END;
$fn$;

REVOKE ALL ON FUNCTION private.guard_user_coupon_revoke() FROM PUBLIC, anon, authenticated;

-- ROLLBACK(참고용): #893 의 함수 정의로 되돌린다.
