-- Migration 833: 인증번호·관리자 링크 해시 저장 + 공동현관 출입번호 분리 보관 + 대여 종료 시 비밀값 폐기 — 1단계(코드 배포 "전"에 적용) (2026-11-16, Stephen 지시 "1순위 진행")
--
-- 이 파일은 옛 코드와 새 코드가 모두 동작하도록 만든 전환 단계다. 원문 칸을 비우고 원문 허용을 끄는 마무리는 #834(코드 배포 "후").
-- ⚠ 배포 순서: #833 → 코드 배포 → #834. 새 코드를 #833 없이 먼저 배포하면 관리자 초대·복구 링크와 인증번호 발송이 실패한다.
--
-- 내용:
--   1) phone_otps · legacy_claim_otps — code_hash 칸 추가, 원문 code 는 NULL 허용. 해시 = sha256("<행 id>:<번호>") hex (src/lib/server/secretHash.ts 와 같은 식 — 함께 바꾼다).
--      verify_and_update_phone 은 해시 행과 옛 원문 행을 모두 받는다(그 외 본문·권한은 #750 그대로).
--   2) admin_invite_tokens · admin_password_recovery_tokens — token_hash 칸 추가(sha256(링크 값) hex), 원문 token 은 NULL 허용.
--      옛 코드·옛 함수가 원문으로 만든 행에도 트리거가 해시를 채운다 → 새 코드는 해시로만 찾는다.
--   3) reservation_frontdoor_passwords — 공동현관 출입번호를 예약 표에서 떼어 서버 전용 표에 둔다(RLS 켬·정책 0건).
--      예약 표는 CMS 직원 계정(파트너 포함)이 브라우저에서 직접 읽을 수 있어, "매니저 이상만" 규칙이 화면에서만 지켜지고 있었다.
--      이 단계의 set_reservation_frontdoor_password 는 예약 표와 새 표에 함께 쓴다(옛 코드는 예약 표에서 읽는다).
--   4) 대여가 끝나면(completed·cancelled·expired) 출입번호를 지운다. completed 에서는 무인보관함 번호·비밀번호(예약 + 고객 반납 제출)도 지운다.
--      cancelled·expired 의 무인보관함 값은 기존 #673 트리거가 이미 지운다. 이미 끝난 예약에 남은 값은 1회 정리한다.
--   서버 전용 — 새 표·새 함수는 anon·authenticated·PUBLIC 권한 없음.
--
-- 적용 순서: crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh).
-- 롤백(별도 마이그레이션, #834 적용 전일 때만 손실 없음): ① 앱 코드 롤백 ② verify_and_update_phone·set_reservation_frontdoor_password 를 #750·#774 본문으로 복원
--   ③ DROP TRIGGER trg_reservation_secrets_discard_on_close ON public.rental_reservations; DROP TRIGGER trg_fill_token_hash ON public.admin_invite_tokens; DROP TRIGGER trg_fill_token_hash ON public.admin_password_recovery_tokens; (표마다 따로)
--   ④ DROP FUNCTION private.discard_reservation_secrets_on_close(), private.fill_link_token_hash(); DROP TABLE public.reservation_frontdoor_passwords;
--   ⑤ code_hash·token_hash 칸 DROP, 원문 칸 NOT NULL 복원(새 코드가 만든 '해시만 있는 행'을 먼저 지운 뒤). 4)의 1회 정리로 지운 값은 되살릴 수 없다.
-- ⚠ #834 적용 뒤에는 이 파일을 다시 실행하지 않는다(함수가 1단계 본문으로 되돌아가 출입번호 원문이 다시 예약 표에 기록된다).

-- 1) 인증번호 ---------------------------------------------------------------------------------------------------------
ALTER TABLE public.phone_otps        ADD COLUMN IF NOT EXISTS code_hash text CHECK (code_hash IS NULL OR code_hash ~ '^[0-9a-f]{64}$');
ALTER TABLE public.legacy_claim_otps ADD COLUMN IF NOT EXISTS code_hash text CHECK (code_hash IS NULL OR code_hash ~ '^[0-9a-f]{64}$');
ALTER TABLE public.phone_otps        ALTER COLUMN code DROP NOT NULL;
ALTER TABLE public.legacy_claim_otps ALTER COLUMN code DROP NOT NULL;

CREATE OR REPLACE FUNCTION public.verify_and_update_phone(p_phone text, p_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_uid            UUID := auth.uid();
  v_otp            phone_otps%ROWTYPE;
  v_conflict_count INT;
  v_dup_count      INT;
  v_digits         TEXT := regexp_replace(COALESCE(p_phone, ''), '[^0-9]', '', 'g');
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', '로그인이 필요합니다.');
  END IF;

  -- 해시 행: sha256("<id>:<번호>") 비교 / 전환 기간의 옛 원문 행(해시 없음): 원문 비교(#834 에서 제거)
  SELECT * INTO v_otp
  FROM phone_otps
  WHERE user_id     = v_uid
    AND phone       = p_phone
    AND expires_at  > now()
    AND verified_at IS NULL
    AND COALESCE(p_code, '') <> ''
    AND (
      (code_hash IS NOT NULL AND code_hash = encode(sha256(convert_to(id::text || ':' || p_code, 'UTF8')), 'hex'))
      OR (code_hash IS NULL AND code IS NOT NULL AND code = p_code)
    )
  ORDER BY created_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', '인증번호가 올바르지 않거나 만료되었습니다.');
  END IF;

  SELECT COUNT(*) INTO v_conflict_count
  FROM user_profiles
  WHERE phone IS NOT NULL
    AND regexp_replace(phone, '[^0-9]', '', 'g') = v_digits
    AND user_id           != v_uid
    AND withdrawal_status = 'requested';

  IF v_conflict_count > 0 THEN
    RETURN jsonb_build_object(
      'ok',         false,
      'error',      '이미 탈퇴 유예기간 중인 계정이 있습니다. 기존 계정으로 로그인해 주세요.',
      'error_code', 'withdrawal_conflict'
    );
  END IF;

  SELECT COUNT(*) INTO v_dup_count
  FROM user_profiles
  WHERE phone IS NOT NULL
    AND regexp_replace(phone, '[^0-9]', '', 'g') = v_digits
    AND user_id != v_uid;

  IF v_dup_count > 0 THEN
    RETURN jsonb_build_object(
      'ok',         false,
      'error',      '이미 가입된 휴대폰 번호입니다.',
      'error_code', 'phone_duplicate'
    );
  END IF;

  UPDATE phone_otps SET verified_at = now() WHERE id = v_otp.id;

  UPDATE user_profiles
  SET phone      = p_phone,
      updated_at = now()
  WHERE user_id = v_uid;

  RETURN jsonb_build_object('ok', true);
END;
$function$;

-- public-callable: verify_and_update_phone — 가입·내정보 화면이 로그인 세션으로 직접 호출(#377 권한 그대로: authenticated·service_role, anon 불가)
REVOKE ALL ON FUNCTION public.verify_and_update_phone(text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.verify_and_update_phone(text, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.verify_and_update_phone(text, text) TO authenticated, service_role;

-- 2) 관리자 초대·복구 링크 --------------------------------------------------------------------------------------------
ALTER TABLE public.admin_invite_tokens            ADD COLUMN IF NOT EXISTS token_hash text CHECK (token_hash IS NULL OR token_hash ~ '^[0-9a-f]{64}$');
ALTER TABLE public.admin_password_recovery_tokens ADD COLUMN IF NOT EXISTS token_hash text CHECK (token_hash IS NULL OR token_hash ~ '^[0-9a-f]{64}$');
ALTER TABLE public.admin_invite_tokens            ALTER COLUMN token DROP NOT NULL;
ALTER TABLE public.admin_password_recovery_tokens ALTER COLUMN token DROP NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS admin_invite_tokens_token_hash_key            ON public.admin_invite_tokens (token_hash);
CREATE UNIQUE INDEX IF NOT EXISTS admin_password_recovery_tokens_token_hash_key ON public.admin_password_recovery_tokens (token_hash);

CREATE OR REPLACE FUNCTION private.fill_link_token_hash() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.token IS NOT NULL AND NEW.token_hash IS NULL THEN
    NEW.token_hash := encode(sha256(convert_to(NEW.token, 'UTF8')), 'hex');
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.fill_link_token_hash() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_fill_token_hash ON public.admin_invite_tokens;
CREATE TRIGGER trg_fill_token_hash BEFORE INSERT ON public.admin_invite_tokens
  FOR EACH ROW EXECUTE FUNCTION private.fill_link_token_hash();
DROP TRIGGER IF EXISTS trg_fill_token_hash ON public.admin_password_recovery_tokens;
CREATE TRIGGER trg_fill_token_hash BEFORE INSERT ON public.admin_password_recovery_tokens
  FOR EACH ROW EXECUTE FUNCTION private.fill_link_token_hash();

UPDATE public.admin_invite_tokens            SET token_hash = encode(sha256(convert_to(token, 'UTF8')), 'hex') WHERE token IS NOT NULL AND token_hash IS NULL;
UPDATE public.admin_password_recovery_tokens SET token_hash = encode(sha256(convert_to(token, 'UTF8')), 'hex') WHERE token IS NOT NULL AND token_hash IS NULL;

-- 3) 공동현관 출입번호 분리 보관 ---------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.reservation_frontdoor_passwords (
  reservation_id bigint PRIMARY KEY REFERENCES public.rental_reservations(id) ON DELETE CASCADE,
  password       text NOT NULL CHECK (char_length(password) BETWEEN 1 AND 50),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.reservation_frontdoor_passwords ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.reservation_frontdoor_passwords FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.reservation_frontdoor_passwords TO service_role;
COMMENT ON TABLE public.reservation_frontdoor_passwords IS
  '수령(배송) 주소 공동현관 출입번호 — 서버 전용(매니저 이상 조회·두발히어로 전달). 대여 종료(completed·cancelled·expired) 시 자동 삭제.';

INSERT INTO public.reservation_frontdoor_passwords (reservation_id, password)
SELECT id, left(btrim(pickup_frontdoor_password), 50)
  FROM public.rental_reservations
 WHERE btrim(COALESCE(pickup_frontdoor_password, '')) <> ''
   AND status NOT IN ('completed', 'cancelled', 'expired')
ON CONFLICT (reservation_id) DO NOTHING;

-- 고객 본인 예약만·출고 전 상태·운송장 없음일 때만 저장(#774 규칙 그대로). 이 단계는 예약 표와 새 표에 함께 쓴다.
CREATE OR REPLACE FUNCTION public.set_reservation_frontdoor_password(
  p_reservation_id bigint,
  p_password text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- 제어문자(개행·탭 등)와 방향 제어·제로폭 문자(U+200B–200F, U+202A–202E, U+2066–2069)를 제거한 뒤 앞뒤 공백을 지운다(#774)
  v_pw text := NULLIF(btrim(regexp_replace(COALESCE(p_password, ''), '[\u0001-\u001F\u007F​-‏‪-‮⁦-⁩]', '', 'g')), '');
  v_id bigint;
BEGIN
  IF v_pw IS NOT NULL AND char_length(v_pw) > 50 THEN
    RAISE EXCEPTION 'frontdoor_password_too_long: 공동현관 출입번호는 50자까지 입력할 수 있습니다.';
  END IF;

  -- 소유자 불일치·존재하지 않는 예약·출고 후 상태면 조용히 무시
  UPDATE public.rental_reservations
  SET pickup_frontdoor_password = v_pw
  WHERE id = p_reservation_id
    AND user_id = auth.uid()
    AND status IN ('draft', 'hold', 'pending', 'confirmed')
    AND tracking_number IS NULL
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN RETURN; END IF;

  IF v_pw IS NULL THEN
    DELETE FROM public.reservation_frontdoor_passwords WHERE reservation_id = v_id;
  ELSE
    INSERT INTO public.reservation_frontdoor_passwords AS f (reservation_id, password)
    VALUES (v_id, v_pw)
    ON CONFLICT (reservation_id) DO UPDATE SET password = EXCLUDED.password, updated_at = now();
  END IF;
END;
$function$;

-- public-callable: set_reservation_frontdoor_password — 고객 장바구니가 로그인 세션으로 직접 호출(#774 권한 그대로: authenticated·service_role, anon 불가)
REVOKE ALL ON FUNCTION public.set_reservation_frontdoor_password(bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_reservation_frontdoor_password(bigint, text) TO authenticated, service_role;

-- 4) 대여 종료 시 비밀값 폐기 ------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.discard_reservation_secrets_on_close() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  NEW.pickup_frontdoor_password := NULL;
  DELETE FROM public.reservation_frontdoor_passwords WHERE reservation_id = NEW.id;
  IF NEW.status = 'completed' THEN
    NEW.locker_password := NULL;
    NEW.locker_number   := NULL;
    UPDATE public.reservation_return_submissions
       SET locker_password = NULL, locker_number = NULL
     WHERE reservation_id = NEW.id AND (locker_password IS NOT NULL OR locker_number IS NOT NULL);
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.discard_reservation_secrets_on_close() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_reservation_secrets_discard_on_close ON public.rental_reservations;
CREATE TRIGGER trg_reservation_secrets_discard_on_close
  BEFORE UPDATE OF status ON public.rental_reservations
  FOR EACH ROW
  WHEN (NEW.status IN ('completed', 'cancelled', 'expired') AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION private.discard_reservation_secrets_on_close();

-- 이미 끝난 예약에 남은 값 1회 정리(되살릴 수 없음)
UPDATE public.rental_reservations
   SET pickup_frontdoor_password = NULL
 WHERE status IN ('completed', 'cancelled', 'expired') AND pickup_frontdoor_password IS NOT NULL;
UPDATE public.rental_reservations
   SET locker_password = NULL, locker_number = NULL
 WHERE status = 'completed' AND (locker_password IS NOT NULL OR locker_number IS NOT NULL);
UPDATE public.reservation_return_submissions s
   SET locker_password = NULL, locker_number = NULL
  FROM public.rental_reservations r
 WHERE r.id = s.reservation_id AND r.status = 'completed'
   AND (s.locker_password IS NOT NULL OR s.locker_number IS NOT NULL);
