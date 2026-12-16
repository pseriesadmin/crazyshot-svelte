-- Migration #905 — 고객목록에서 가입 미완료 임시(익명) 계정 제외
--
-- 배경: 가입·아이디 찾기 화면은 "인증번호 발송" 시점에 익명 계정과 빈 프로필 행(ensure_user_profile)을 먼저 만든다(2026-10-23~).
--       가입을 끝내면 그 행에 이름·이메일이 채워지지만, 중간에 그만두면 빈 행이 남아 CMS 고객목록에 "(이름 미입력)" 회원처럼 보였다
--       (실서비스 2026-12-14 기준 9건: 12월 5건 = 가입 중단 4건·아이디 찾기 1건, 그 이전 4건 = 08-28·09-02·10-13·10-29 생성).
--       이 행들은 로그인할 수 없는 임시 계정이며 회원이 아니다. 10-29 생성 1건은 관리자 삭제로 탈회(purged) 표시가 붙은 익명 계정이다.
--
--   get_customer_list 재정의 — 직전 정본(Stage·Production 동일, md5 d7d837f9ed2929ebd0a34e93adf3c724) 본문 그대로 +
--   user_profiles 갈래에 "익명 계정(auth.users.is_anonymous)이면서 이름·휴대폰이 모두 비어 있고 탈회 표시도 없는 행은 제외" 조건만 추가.
--     · 목록·검색·총건수(total_count)에서 제외된다. 가입을 끝내면 is_anonymous 가 false 로 바뀌어 그때부터 보인다.
--     · 계속 보이는 임시 계정: 휴대폰 인증까지 마쳐 번호가 저장된 행(같은 번호 재가입이 "이미 가입된 번호"로 막힐 때 관리자가 찾아야 한다 —
--       관리대상 일치 알림 건수와 목록도 어긋나지 않는다), 이름이 있는 행, 탈회 표시(requested·purged)가 있는 행(service-operations §16).
--     · p_user_id 로 한 명을 직접 조회하는 경로(선택 고객 패널)는 그대로 둔다 — 기존 연결 화면이 깨지지 않게.
--     · 프로필·계정 행은 지우지 않는다(표시만 제외).
--   시그니처·반환 컬럼 변화 없음(CREATE OR REPLACE) → 기존 권한 유지. #364 정책에 따라 REVOKE/GRANT 를 다시 적는다.
--
-- 서버(service_role) 전용 유지 — anon·authenticated·PUBLIC 권한 없음.
-- 적용 순서: crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh). 코드 변경 없음(DB 만 적용하면 반영).
-- 롤백(별도 마이그레이션): 아래 정의에서 "AND (p_user_id IS NOT NULL ... is_anonymous))" 4줄을 뺀 본문으로 CREATE OR REPLACE.

CREATE OR REPLACE FUNCTION public.get_customer_list(p_page integer DEFAULT 1, p_limit integer DEFAULT 20, p_search text DEFAULT NULL::text, p_membership_grade text DEFAULT NULL::text, p_blacklisted boolean DEFAULT NULL::boolean, p_user_id uuid DEFAULT NULL::uuid, p_classifications text[] DEFAULT NULL::text[])
 RETURNS TABLE(user_id uuid, email text, phone text, name text, member_code text, member_type text, membership_grade text, credit_score smallint, rental_count integer, late_return_count integer, damage_count integer, points integer, blacklisted boolean, blacklist_reason text, is_student boolean, is_foreign boolean, identity_type text[], identity_doc_url text[], identity_verified_at timestamp with time zone, foreign_doc_url text, foreign_doc_urls text[], foreign_type text[], foreign_stay_type text, foreign_verified_at timestamp with time zone, password_set boolean, created_at timestamp with time zone, total_count bigint, cms_role text, birth_date date, withdrawal_status text, withdrawal_requested_at timestamp with time zone, withdrawal_purge_at timestamp with time zone, legacy_imported_at timestamp with time zone, legacy_claimed_at timestamp with time zone, legacy_source text, legacy_signup_at timestamp with time zone, legacy_purchase_count integer, identity_approved_at timestamp with time zone, foreign_approved_at timestamp with time zone, is_managed_person boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_offset INT := (p_page - 1) * p_limit;
  v_digits TEXT := regexp_replace(COALESCE(p_search, ''), '\D', '', 'g');
BEGIN
  RETURN QUERY
  WITH combined AS (
    SELECT
      up.id                       AS c_user_id,
      up.email::TEXT              AS c_email,
      up.phone::TEXT              AS c_phone,
      up.full_name::TEXT          AS c_name,
      up.member_code::TEXT        AS c_member_code,
      up.member_type::TEXT        AS c_member_type,
      up.membership_grade::TEXT   AS c_membership_grade,
      up.credit_score             AS c_credit_score,
      (SELECT COUNT(*)::INT FROM public.rental_reservations r
                          WHERE r.user_id = up.id AND r.status = 'completed')
                          + (SELECT COUNT(*)::INT FROM public.manual_rental_history m WHERE m.user_id = up.id) AS c_rental_count,
      (SELECT COUNT(*)::INT FROM public.late_fees lf
                          JOIN public.rental_reservations r ON r.id = lf.reservation_id
                          WHERE r.user_id = up.id)
                          + (SELECT COUNT(*)::INT FROM public.manual_rental_history m WHERE m.user_id = up.id AND m.is_late) AS c_late_return_count,
      (SELECT COUNT(*)::INT FROM public.reservation_inspection_issues ii
                          JOIN public.rental_reservations r ON r.id = ii.reservation_id
                          WHERE r.user_id = up.id)
                          + (SELECT COUNT(*)::INT FROM public.manual_rental_history m WHERE m.user_id = up.id AND m.is_damaged) AS c_damage_count,
      up.points                   AS c_points,
      up.blacklisted              AS c_blacklisted,
      up.blacklist_reason::TEXT   AS c_blacklist_reason,
      up.is_student               AS c_is_student,
      up.is_foreign               AS c_is_foreign,
      up.identity_type            AS c_identity_type,
      up.identity_doc_url         AS c_identity_doc_url,
      up.identity_verified_at     AS c_identity_verified_at,
      up.foreign_doc_url::TEXT    AS c_foreign_doc_url,
      up.foreign_doc_urls         AS c_foreign_doc_urls,
      up.foreign_type             AS c_foreign_type,
      up.foreign_stay_type::TEXT  AS c_foreign_stay_type,
      up.foreign_verified_at      AS c_foreign_verified_at,
      up.password_set             AS c_password_set,
      up.created_at               AS c_created_at,
      up.cms_role::TEXT           AS c_cms_role,
      up.birth_date               AS c_birth_date,
      up.withdrawal_status::TEXT  AS c_withdrawal_status,
      up.withdrawal_requested_at  AS c_withdrawal_requested_at,
      up.withdrawal_purge_at      AS c_withdrawal_purge_at,
      up.legacy_imported_at       AS c_legacy_imported_at,
      up.legacy_claimed_at        AS c_legacy_claimed_at,
      up.legacy_source::TEXT      AS c_legacy_source,
      up.legacy_signup_at         AS c_legacy_signup_at,
      up.legacy_purchase_count    AS c_legacy_purchase_count,
      up.identity_approved_at     AS c_identity_approved_at,
      up.foreign_approved_at      AS c_foreign_approved_at,
      false                       AS c_is_managed_person,
      NULL::TEXT                  AS c_phone_digits
    FROM user_profiles up
    WHERE up.deleted_at IS NULL
      AND (p_user_id IS NOT NULL
           OR COALESCE(up.full_name, '') <> '' OR COALESCE(up.phone, '') <> ''
           OR COALESCE(up.withdrawal_status, 'none') <> 'none'
           OR NOT EXISTS (SELECT 1 FROM auth.users au WHERE au.id = up.id AND au.is_anonymous))
    UNION ALL
    SELECT
      mp.id,
      COALESCE(mp.email, '')::TEXT,
      mp.phone::TEXT,
      mp.name::TEXT,
      mp.member_code::TEXT,
      NULL::TEXT,
      'NONE'::TEXT,
      70::smallint,
      0, 0, 0, 0,
      true,
      mp.reason::TEXT,
      false, false,
      NULL::TEXT[], NULL::TEXT[], NULL::timestamptz,
      NULL::TEXT, NULL::TEXT[], NULL::TEXT[], NULL::TEXT,
      NULL::timestamptz,
      false,
      mp.created_at,
      NULL::TEXT,
      mp.birth_date,
      'none'::TEXT, NULL::timestamptz, NULL::timestamptz,
      NULL::timestamptz, NULL::timestamptz, NULL::TEXT, NULL::timestamptz, NULL::integer,
      NULL::timestamptz, NULL::timestamptz,
      true,
      mp.phone_digits::TEXT
    FROM managed_persons mp
    WHERE mp.deleted_at IS NULL
  )
  SELECT
    c.c_user_id, c.c_email, c.c_phone, c.c_name, c.c_member_code, c.c_member_type,
    c.c_membership_grade, c.c_credit_score, c.c_rental_count, c.c_late_return_count,
    c.c_damage_count, c.c_points, c.c_blacklisted, c.c_blacklist_reason,
    c.c_is_student, c.c_is_foreign,
    c.c_identity_type, c.c_identity_doc_url, c.c_identity_verified_at,
    c.c_foreign_doc_url, c.c_foreign_doc_urls, c.c_foreign_type, c.c_foreign_stay_type,
    c.c_foreign_verified_at,
    c.c_password_set, c.c_created_at,
    COUNT(*) OVER()             AS total_count,
    c.c_cms_role, c.c_birth_date,
    c.c_withdrawal_status, c.c_withdrawal_requested_at, c.c_withdrawal_purge_at,
    c.c_legacy_imported_at, c.c_legacy_claimed_at, c.c_legacy_source,
    c.c_legacy_signup_at, c.c_legacy_purchase_count,
    c.c_identity_approved_at, c.c_foreign_approved_at,
    c.c_is_managed_person
  FROM combined c
  WHERE (p_user_id IS NULL OR c.c_user_id = p_user_id)
    AND (
      p_user_id IS NOT NULL OR p_search IS NULL OR p_search = '' OR (
        c.c_name  ILIKE '%' || p_search || '%'
        OR c.c_email ILIKE '%' || p_search || '%'
        OR c.c_phone ILIKE '%' || p_search || '%'
        OR c.c_member_code ILIKE '%' || p_search || '%'
        OR (p_search ~ '^[ㄱ-ㅎ ]+$' AND btrim(p_search) <> ''
            AND replace(public.hangul_chosung(COALESCE(c.c_name, '')), ' ', '')
                LIKE '%' || replace(p_search, ' ', '') || '%')
        OR (v_digits <> '' AND p_search ~ '^[0-9+()\s-]+$'
            AND regexp_replace(COALESCE(c.c_phone, ''), '\D', '', 'g') LIKE '%' || v_digits || '%')
        OR (c.c_is_managed_person AND v_digits <> '' AND c.c_phone_digits LIKE '%' || v_digits || '%')
      )
    )
    AND (
      p_user_id IS NOT NULL OR p_membership_grade IS NULL OR p_membership_grade = ''
      OR c.c_membership_grade = p_membership_grade
    )
    AND (p_user_id IS NOT NULL OR p_blacklisted IS NULL OR (
          c.c_blacklisted
          OR EXISTS (SELECT 1 FROM public.managed_person_matches mm WHERE mm.user_id = c.c_user_id AND mm.status = 'pending')
        ) = p_blacklisted)
    AND (
      p_user_id IS NOT NULL OR p_classifications IS NULL
      OR array_length(p_classifications, 1) IS NULL
      OR (
        NOT c.c_is_managed_person AND (
          ('student'    = ANY(p_classifications) AND c.c_is_student = true)
          OR ('subscriber' = ANY(p_classifications) AND c.c_membership_grade IS DISTINCT FROM 'NONE')
          OR ('general'    = ANY(p_classifications) AND c.c_is_student = false
              AND c.c_membership_grade IS NOT DISTINCT FROM 'NONE')
        )
      )
    )
  ORDER BY c.c_created_at DESC
  LIMIT p_limit
  OFFSET v_offset;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_customer_list(integer,integer,text,text,boolean,uuid,text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_customer_list(integer,integer,text,text,boolean,uuid,text[]) TO service_role;
