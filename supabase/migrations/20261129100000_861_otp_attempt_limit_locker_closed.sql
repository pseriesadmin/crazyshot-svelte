-- Migration 861: 휴대폰 인증번호 틀린 입력 5회 제한 + 완료 예약에 무인보관함 번호 재저장 차단 (2026-11-29, Stephen 지시 "이어서 진행")
--
-- 배경(2026-11-16 보안 검수 SEC-02 · 품질 검수 MINOR-1):
--   1) verify_and_update_phone 은 틀려도 횟수를 세지 않아, 로그인한 사용자가 3분 동안 6자리 번호를 계속 넣어 볼 수 있었다
--      (본인 소유가 아닌 미가입 번호를 '인증됨'으로 등록 → 번호 선점).
--   2) #833 이 대여 완료 시 무인보관함 번호·비밀번호를 지우지만, 저장 함수는 취소·만료만 거절해 완료 예약에 다시 저장하면 영구히 남았다.
--
-- 내용:
--   1) phone_otps.attempt_count 추가. verify_and_update_phone 은 가장 최근의 유효한 인증번호 한 건만 보고(행 잠금), 틀리면 횟수를 올린다.
--      5회째 틀리면 그 인증번호를 즉시 만료시킨다 — 이후에는 맞는 번호도 거절(재발송 필요). 동시에 몰아 보내도 5회를 넘겨 시도할 수 없다.
--      해시 식(sha256("<id>:<번호>"))·중복/탈퇴 유예 검사·권한(authenticated·service_role, anon 불가)은 #834 그대로.
--   2) update_reservation_locker_password — 완료(completed) 예약도 저장 거절(취소·만료와 같게). 비우기(NULL)는 계속 허용. 그 외 본문은 #787 그대로.
--      권한은 Stage·Production 실제 상태(authenticated·service_role, anon 불가)를 그대로 명시했다 — service_role 은 함수 안 is_cms_user() 에서 항상 거절되므로 실효 차이는 없다.
--   ⚠ 5회째에 인증번호가 즉시 만료되므로, 발송 API 의 재발송 간격은 '만료 여부'가 아니라 '보낸 시각' 기준이어야 한다(profile/send-otp — 같은 날 수정, 함께 배포).
--
-- ⚠ 적용 순서: #833 → 코드 배포 → #834 → #861. 이 파일의 verify_and_update_phone 은 해시 행만 받으므로 #834 보다 먼저 적용하면 안 된다.
--   가입 화면은 서버가 돌려주는 안내 문구를 그대로 보여준다(내정보 화면은 실패 표시 자체에 별도 결함이 있어 문구가 보이지 않을 수 있다 — TASK.md 참고).
-- 적용 순서: crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh).
-- ⚠ 적용 직전 확인(Production): phone_otps.code_hash 칸과 제약 phone_otps_code_plain_forbidden 이 있어야 한다(#833·#834 완료의 표시).
--   없는 상태로 적용하면 "적용은 성공"하지만 휴대폰 인증이 전부 실패한다(함수는 만들 때 칸 존재를 확인하지 않는다).
--   Production 에 함께 밀려 있는 것까지 합친 전체 순서: #752 → #807 → #808 → #833 → 코드 배포 → #809 → #834 → #861.
-- 롤백(별도 마이그레이션): 두 함수를 #834·#787 본문으로 되돌린다. attempt_count 칸은 남겨도 무해하다 — 지우려면 verify_and_update_phone 을 먼저 #834 본문으로 되돌린 뒤 DROP COLUMN.

ALTER TABLE public.phone_otps ADD COLUMN IF NOT EXISTS attempt_count smallint NOT NULL DEFAULT 0;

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

-- 2) 무인보관함 저장 — 완료 예약도 거절 --------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_reservation_locker_password(
  p_reservation_id bigint,
  p_password text,
  p_locker_number text DEFAULT NULL::text,
  p_legs text DEFAULT NULL::text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_status TEXT;
BEGIN
  IF NOT is_cms_user() THEN
    RAISE EXCEPTION 'permission denied: cms role required';
  END IF;

  IF (p_password IS NULL) <> (p_locker_number IS NULL) THEN
    RAISE EXCEPTION 'locker number and password are required together';
  END IF;

  IF p_password IS NOT NULL AND (p_legs IS NULL OR p_legs NOT IN ('pickup', 'return', 'both')) THEN
    RAISE EXCEPTION 'locker guide legs required: pickup | return | both';
  END IF;

  SELECT status INTO v_status FROM rental_reservations WHERE id = p_reservation_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'reservation not found: %', p_reservation_id;
  END IF;
  -- 완료 예약은 #833 이 값을 지운 상태다 — 다시 저장하면 상태가 더 바뀌지 않아 영구히 남는다
  IF p_password IS NOT NULL AND v_status IN ('cancelled', 'expired', 'completed') THEN
    RAISE EXCEPTION 'locker password not allowed for status: %', v_status;
  END IF;

  UPDATE rental_reservations
  SET
    locker_password   = p_password,
    locker_number     = p_locker_number,
    locker_guide_legs = CASE WHEN p_password IS NULL THEN NULL ELSE p_legs END,
    updated_at        = NOW()
  WHERE id = p_reservation_id;
END;
$function$;

-- public-callable: update_reservation_locker_password — CMS 직원 세션으로 서버 API 가 호출(함수 안에서 is_cms_user 확인, #787 권한 그대로)
REVOKE ALL ON FUNCTION public.update_reservation_locker_password(bigint, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_reservation_locker_password(bigint, text, text, text) TO authenticated, service_role;
