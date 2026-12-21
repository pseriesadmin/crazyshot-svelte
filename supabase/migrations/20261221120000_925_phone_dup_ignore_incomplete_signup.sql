-- Migration 925 — 휴대폰 번호 중복 판정에서 "가입을 마치지 못한 임시 계정" 제외 (2026-12-21)
--
-- 배경(2026-12-21 실사례): 가입 화면은 [인증 확인]을 누르는 순간 번호를 임시(익명) 계정의 프로필에 저장한다.
--   그 뒤 이메일·비밀번호 단계가 실패하면(예: 이메일 형식 오류) 번호가 임시 계정에 남고, 두 곳이 그 번호를 "이미 가입됨"으로 판정해
--   본인은 가입한 적이 없는데도 다시 가입할 수 없었다(비밀번호 찾기도 이메일이 없어 계정을 못 찾음).
--     ① check_phone_registered — 삭제 표시 없는 프로필에 번호가 있으면 가입됨으로 판정(임시 계정 구분 없음)
--     ② verify_and_update_phone — 자기 외 프로필에 번호가 있으면 phone_duplicate 로 거절(임시 계정 구분 없음)
--     ③ uniq_user_profiles_phone(번호 UNIQUE 부분 인덱스, #418) — 판정만 고치면 마지막 번호 저장에서 충돌한다
--
-- 수정:
--   ① is_incomplete_signup_user(uid): 익명 계정이고 이메일·변경 대기 이메일이 모두 비어 있으면 "가입 미완료"
--      (이메일이 대기 중인 가입 마무리 직전 계정은 미완료로 보지 않는다 — 보수적으로 가입된 것으로 취급)
--   ② check_phone_registered: 가입 미완료 계정의 번호는 "가입됨"으로 세지 않는다.
--   ③ verify_and_update_phone: 중복 검사에서 가입 미완료 계정을 제외하고, 이 호출자가 문자 인증(번호 소유 증명)을 통과한 뒤
--      번호를 저장하기 직전에 그 번호를 쥐고 있던 가입 미완료 계정의 번호를 비운다(이름·회원코드 등 나머지는 그대로).
--      정식 회원·탈퇴 유예 계정의 번호는 그대로 보호된다(phone_duplicate·withdrawal_conflict 유지).
--
-- 본문은 운영 DB 현재 함수(#861 반영본)와 같고, 위 세 곳만 다르다. 권한은 그대로(check_phone_registered=service_role 전용 #809,
--   verify_and_update_phone=authenticated·service_role #377). 시그니처 변경 없음 → 코드 수정 불필요.
-- 적용 순서: Stage(ezyvffjvuwmtuhpxdjrw) 검증 → 실서비스(vnbpmvxruyciuuaermyh). 함수 교체뿐이라 데이터는 바뀌지 않는다.

-- ══════════════════════════════════════════════════════════════════
-- STEP 1: 가입 미완료 계정 판정 도우미 (내부 전용 — 직접 호출 불가)
-- ══════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.is_incomplete_signup_user(p_uid UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM auth.users u
    WHERE u.id = p_uid
      AND COALESCE(u.is_anonymous, false) = true
      AND COALESCE(u.email, '') = ''
      AND COALESCE(u.email_change, '') = ''
  );
$$;

REVOKE ALL ON FUNCTION public.is_incomplete_signup_user(UUID) FROM PUBLIC, anon, authenticated;

-- ══════════════════════════════════════════════════════════════════
-- STEP 2: 가입 화면 중복 확인 — 가입 미완료 계정 제외
-- ══════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.check_phone_registered(p_phone TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_profiles
    WHERE phone IS NOT NULL
      AND deleted_at IS NULL
      AND regexp_replace(phone, '[^0-9]', '', 'g') = regexp_replace(COALESCE(p_phone, ''), '[^0-9]', '', 'g')
      AND regexp_replace(COALESCE(p_phone, ''), '[^0-9]', '', 'g') <> ''
      AND NOT public.is_incomplete_signup_user(user_id)
  );
$$;

REVOKE ALL ON FUNCTION public.check_phone_registered(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_phone_registered(TEXT) TO service_role;

-- ══════════════════════════════════════════════════════════════════
-- STEP 3: 문자 인증 확인 — 중복 검사에서 가입 미완료 제외 + 저장 직전 그 번호 비움
-- ══════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.verify_and_update_phone(p_phone text, p_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_max_attempts   CONSTANT INT := 5;
  v_uid            UUID := auth.uid();
  v_otp            phone_otps%ROWTYPE;
  v_conflict_count INT;
  v_dup_count      INT;
  v_digits         TEXT := regexp_replace(COALESCE(p_phone, ''), '[^0-9]', '', 'g');
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', '로그인이 필요합니다.');
  END IF;

  IF COALESCE(p_code, '') = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', '인증번호가 올바르지 않거나 만료되었습니다.');
  END IF;

  -- 가장 최근의 유효한 인증번호 한 건만 본다. 행을 잠가 동시 요청이 횟수를 건너뛰지 못하게 한다.
  SELECT * INTO v_otp
  FROM phone_otps
  WHERE user_id     = v_uid
    AND phone       = p_phone
    AND expires_at  > now()
    AND verified_at IS NULL
    AND code_hash IS NOT NULL
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  -- 잠금을 기다린 요청은 자기 시작 시각 기준으로 '아직 유효'하다고 볼 수 있어, 횟수도 함께 확인한다
  IF NOT FOUND OR v_otp.attempt_count >= c_max_attempts THEN
    RETURN jsonb_build_object('ok', false, 'error', '인증번호가 올바르지 않거나 만료되었습니다.');
  END IF;

  -- 저장된 해시 = sha256("<id>:<번호>") — src/lib/server/secretHash.ts hashOtpCode 와 같은 식
  IF v_otp.code_hash <> encode(sha256(convert_to(v_otp.id::text || ':' || p_code, 'UTF8')), 'hex') THEN
    UPDATE phone_otps
       SET attempt_count = attempt_count + 1,
           expires_at    = CASE WHEN attempt_count + 1 >= c_max_attempts THEN now() ELSE expires_at END
     WHERE id = v_otp.id;
    IF v_otp.attempt_count + 1 >= c_max_attempts THEN
      RETURN jsonb_build_object(
        'ok',         false,
        'error',      '인증번호를 5회 잘못 입력했어요. 인증번호를 다시 받아 주세요.',
        'error_code', 'otp_attempts_exceeded'
      );
    END IF;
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

  -- 가입을 마치지 못한 임시 계정(익명·이메일 없음)이 쥐고 있는 번호는 중복으로 보지 않는다
  SELECT COUNT(*) INTO v_dup_count
  FROM user_profiles
  WHERE phone IS NOT NULL
    AND regexp_replace(phone, '[^0-9]', '', 'g') = v_digits
    AND user_id != v_uid
    AND NOT public.is_incomplete_signup_user(user_id);

  IF v_dup_count > 0 THEN
    RETURN jsonb_build_object(
      'ok',         false,
      'error',      '이미 가입된 휴대폰 번호입니다.',
      'error_code', 'phone_duplicate'
    );
  END IF;

  UPDATE phone_otps SET verified_at = now() WHERE id = v_otp.id;

  -- 문자 인증을 통과한 사람이 이 번호의 주인이다 — 번호를 쥐고 있던 가입 미완료 임시 계정의 번호만 비운다
  -- (번호 UNIQUE 인덱스 충돌 방지. 그 계정의 이름·회원코드 등 나머지 정보는 건드리지 않는다)
  UPDATE user_profiles
  SET phone      = NULL,
      updated_at = now()
  WHERE phone IS NOT NULL
    AND regexp_replace(phone, '[^0-9]', '', 'g') = v_digits
    AND user_id != v_uid
    AND public.is_incomplete_signup_user(user_id);

  UPDATE user_profiles
  SET phone      = p_phone,
      updated_at = now()
  WHERE user_id = v_uid;

  RETURN jsonb_build_object('ok', true);
END;
$function$;

REVOKE ALL ON FUNCTION public.verify_and_update_phone(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.verify_and_update_phone(TEXT, TEXT) TO authenticated, service_role;

-- ── ROLLBACK ── (한 트랜잭션으로 실행, 끝에 NOTIFY pgrst, 'reload schema')
--   1) verify_and_update_phone 을 Migration #861(20261129100000_861_otp_attempt_limit_locker_closed.sql)의 본문으로 되돌린다
--   2) check_phone_registered 를 Migration #748 본문(AND NOT public.is_incomplete_signup_user 줄 없음)으로 되돌리고
--      REVOKE ALL ... FROM PUBLIC, anon, authenticated; GRANT EXECUTE ... TO service_role; 유지(#809)
--   3) DROP FUNCTION IF EXISTS public.is_incomplete_signup_user(UUID);
--   ※ 이미 비워진 임시 계정의 번호는 되돌릴 수 없다(정상: 그 번호는 인증을 통과한 새 가입자의 것)
