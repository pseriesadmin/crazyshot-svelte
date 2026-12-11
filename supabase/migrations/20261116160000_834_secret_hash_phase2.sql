-- Migration 834: 인증번호·관리자 링크·공동현관 출입번호 — 2단계 마무리(새 코드 배포 "후"에 적용) (2026-11-16)
--
-- ⚠ 배포 순서: #833 → 코드 배포 → (배포 확인 뒤) #834. 옛 코드가 아직 돌고 있을 때 적용하면 옛 코드의 인증번호 확인·출입번호 조회가 실패한다.
--
-- 내용:
--   1) verify_and_update_phone — 해시 행만 받는다(원문 비교 제거). phone_otps·legacy_claim_otps 에 남은 원문 인증번호를 비운다.
--   2) 관리자 초대·복구 링크 — 원문 token 을 비우고 기본값(DB 자동 생성)을 없앤다. cms_create_invite_token 은 해시만 저장하고 링크 값은 한 번만 돌려준다.
--      1단계의 해시 채움 트리거는 더 필요 없어 지운다.
--   3) set_reservation_frontdoor_password — 서버 전용 표(reservation_frontdoor_passwords)에만 쓴다. 예약 표에 남은 출입번호를 비운다(칸 자체는 남겨 둔다 — 삭제는 별도 결정).
--
-- 적용 순서: crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh). #833 이 먼저 적용돼 있어야 한다.
-- 롤백(별도 마이그레이션): 비운 인증번호·링크 원문은 되살릴 수 없다(해시만 남는다). 출입번호는 reservation_frontdoor_passwords 에 남아 있어 예약 표로 되채울 수 있다.
--   옛 코드로 되돌리려면 함수 3개 복원만으로는 부족하다 — 아래를 모두 해야 인증번호 발송·링크 발급이 다시 된다:
--   ① 제약 삭제: phone_otps_code_plain_forbidden · legacy_claim_otps_code_plain_forbidden · admin_invite_tokens_hash_only · admin_password_recovery_tokens_hash_only
--      (남겨 두면 옛 코드의 원문 INSERT 가 전부 거절된다)
--   ② token 기본값 복원: ALTER COLUMN token SET DEFAULT encode(gen_random_bytes(24), 'hex') (두 표)
--   ③ private.fill_link_token_hash 와 트리거 trg_fill_token_hash 2개 재생성(#833 본문)
--   ④ verify_and_update_phone · set_reservation_frontdoor_password · cms_create_invite_token 을 #833 시점 본문으로 복원
--   ⑤ 출입번호 되채움: UPDATE rental_reservations r SET pickup_frontdoor_password = f.password FROM reservation_frontdoor_passwords f WHERE f.reservation_id = r.id
-- ⚠ #834 적용 뒤에는 #833 을 다시 실행하지 않는다(오류 없이 통과하지만 출입번호가 다시 예약 표에 기록되고 1단계 트리거가 되살아난다).

-- 1) 인증번호 ---------------------------------------------------------------------------------------------------------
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

  -- 저장된 해시 = sha256("<id>:<번호>") — src/lib/server/secretHash.ts hashOtpCode 와 같은 식
  SELECT * INTO v_otp
  FROM phone_otps
  WHERE user_id     = v_uid
    AND phone       = p_phone
    AND expires_at  > now()
    AND verified_at IS NULL
    AND COALESCE(p_code, '') <> ''
    AND code_hash IS NOT NULL
    AND code_hash = encode(sha256(convert_to(id::text || ':' || p_code, 'UTF8')), 'hex')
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

-- public-callable: verify_and_update_phone — 가입·내정보 화면이 로그인 세션으로 직접 호출(authenticated·service_role, anon 불가)
REVOKE ALL ON FUNCTION public.verify_and_update_phone(text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.verify_and_update_phone(text, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.verify_and_update_phone(text, text) TO authenticated, service_role;

UPDATE public.phone_otps        SET code = NULL WHERE code IS NOT NULL;
UPDATE public.legacy_claim_otps SET code = NULL WHERE code IS NOT NULL;
-- 원문 칸에 다시 값이 들어오지 못하게 막는다. 해시 없이 남은 미인증 옛 행(이미 만료, 확인할 방법이 없음)은 지운다 — 인증을 마친 기록은 남긴다.
DELETE FROM public.phone_otps        WHERE code_hash IS NULL AND verified_at IS NULL;
DELETE FROM public.legacy_claim_otps WHERE code_hash IS NULL AND verified_at IS NULL AND claimed_at IS NULL;
ALTER TABLE public.phone_otps        DROP CONSTRAINT IF EXISTS phone_otps_code_plain_forbidden;
ALTER TABLE public.phone_otps        ADD CONSTRAINT phone_otps_code_plain_forbidden CHECK (code IS NULL);
ALTER TABLE public.legacy_claim_otps DROP CONSTRAINT IF EXISTS legacy_claim_otps_code_plain_forbidden;
ALTER TABLE public.legacy_claim_otps ADD CONSTRAINT legacy_claim_otps_code_plain_forbidden CHECK (code IS NULL);

-- 2) 관리자 초대·복구 링크 --------------------------------------------------------------------------------------------
-- 링크 값은 이 함수가 한 번만 돌려준다 — DB 에는 해시만 남는다. gen_random_uuid 두 개(무작위 244비트)를 이어 64자 hex 로 쓴다.
CREATE OR REPLACE FUNCTION public.cms_create_invite_token(p_created_by uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_token TEXT := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
BEGIN
  INSERT INTO admin_invite_tokens (created_by, token, token_hash)
  VALUES (p_created_by, NULL, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'));
  RETURN v_token;
END;
$function$;
REVOKE ALL ON FUNCTION public.cms_create_invite_token(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_create_invite_token(uuid) TO service_role;

DROP TRIGGER IF EXISTS trg_fill_token_hash ON public.admin_invite_tokens;
DROP TRIGGER IF EXISTS trg_fill_token_hash ON public.admin_password_recovery_tokens;
DROP FUNCTION IF EXISTS private.fill_link_token_hash();

ALTER TABLE public.admin_invite_tokens            ALTER COLUMN token DROP DEFAULT;
ALTER TABLE public.admin_password_recovery_tokens ALTER COLUMN token DROP DEFAULT;
UPDATE public.admin_invite_tokens            SET token = NULL WHERE token IS NOT NULL;
UPDATE public.admin_password_recovery_tokens SET token = NULL WHERE token IS NOT NULL;
-- 원문 칸에 다시 값이 들어오지 못하게 막는다(해시 없는 행도 금지)
ALTER TABLE public.admin_invite_tokens            DROP CONSTRAINT IF EXISTS admin_invite_tokens_hash_only;
ALTER TABLE public.admin_invite_tokens            ADD CONSTRAINT admin_invite_tokens_hash_only CHECK (token IS NULL AND token_hash IS NOT NULL);
ALTER TABLE public.admin_password_recovery_tokens DROP CONSTRAINT IF EXISTS admin_password_recovery_tokens_hash_only;
ALTER TABLE public.admin_password_recovery_tokens ADD CONSTRAINT admin_password_recovery_tokens_hash_only CHECK (token IS NULL AND token_hash IS NOT NULL);

-- 3) 공동현관 출입번호 — 서버 전용 표에만 저장 -------------------------------------------------------------------------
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

  -- 고객 본인 예약만·출고 전 상태·운송장 없음일 때만(#774 규칙). 아니면 조용히 무시. 저장 중 상태가 바뀌지 않게 행을 잠근다.
  SELECT id INTO v_id
    FROM public.rental_reservations
   WHERE id = p_reservation_id
     AND user_id = auth.uid()
     AND status IN ('draft', 'hold', 'pending', 'confirmed')
     AND tracking_number IS NULL
     FOR UPDATE;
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

-- public-callable: set_reservation_frontdoor_password — 고객 장바구니가 로그인 세션으로 직접 호출(authenticated·service_role, anon 불가)
REVOKE ALL ON FUNCTION public.set_reservation_frontdoor_password(bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_reservation_frontdoor_password(bigint, text) TO authenticated, service_role;

UPDATE public.rental_reservations SET pickup_frontdoor_password = NULL WHERE pickup_frontdoor_password IS NOT NULL;
