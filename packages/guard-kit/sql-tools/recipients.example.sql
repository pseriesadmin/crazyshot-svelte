-- recipients.example.sql — 긴급 경보 수신자 함수(호스트가 고쳐서 적용하는 파일)
--
-- 키트의 sql/002 는 이 함수를 "수신자 0명"으로 만든다. 경보(푸시·문자)를 받으려면 아래 본문을 호스트의 관리자 표에 맞게 고쳐 적용한다.
-- 지킬 것:
--   · 시그니처를 바꾸지 않는다:  security_alert_recipients() RETURNS TABLE (user_id uuid, phone text)
--   · user_id 는 푸시를 보낼 계정 id(instance.ts 의 sendPush 가 받는 값), phone 은 휴대폰(없으면 NULL — 그 사람은 푸시만 받는다).
--   · 탈퇴·삭제·정지된 계정을 반드시 제외한다(퇴사자에게 보안 경보가 가면 안 된다).
--   · 수신 대상은 "운영 책임이 있는 관리자"로 좁힌다. 문자 대상(휴대폰 보유)이 20명을 넘으면 문자는 발송되지 않는다(비용 폭주 방지, alert.ts maxSmsRecipients).
--   · CREATE OR REPLACE 는 기존 권한(service_role 전용)을 유지한다. 그래도 끝의 REVOKE/GRANT 를 함께 실행해 둔다.
--   · 적용 뒤 확인(건수만 — 번호를 출력·기록하지 않는다):  SELECT count(*), count(phone) FROM public.security_alert_recipients();

-- ── 예시 A: 원본(크레이지샷) — 프로필 표에 관리자 등급 컬럼이 있는 경우 ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public.security_alert_recipients() RETURNS TABLE (user_id uuid, phone text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT p.id, p.phone
    FROM public.user_profiles p                       -- ← 호스트의 프로필(관리자) 표
    JOIN auth.users u ON u.id = p.id
   WHERE p.cms_role IN ('manager', 'superadmin')      -- ← 호스트의 관리자 등급 조건
     AND p.deleted_at IS NULL                          -- ← 삭제(탈퇴) 제외
     AND (u.banned_until IS NULL OR u.banned_until <= now())  -- 정지 계정 제외(Supabase Auth)
   ORDER BY p.id;
$function$;

-- ── 예시 B: 별도 관리자 표가 있는 경우(위 A 대신 사용) ───────────────────────────────────────────────────────
-- CREATE OR REPLACE FUNCTION public.security_alert_recipients() RETURNS TABLE (user_id uuid, phone text)
-- LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
-- AS $function$
--   SELECT a.user_id, a.phone
--     FROM public.admins a
--     JOIN auth.users u ON u.id = a.user_id
--    WHERE a.role IN ('owner', 'admin') AND a.is_active
--      AND (u.banned_until IS NULL OR u.banned_until <= now())
--    ORDER BY a.user_id;
-- $function$;

REVOKE ALL ON FUNCTION public.security_alert_recipients() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.security_alert_recipients() TO service_role;
