-- Migration #889: 레거시 회원 '보유 적립금'을 인증 완료 시 포인트로 이전 (2026-12-07, Stephen 지시)
-- 배경: 이전 서비스 원본 CSV 에는 가입/적립/사용/보유 적립금이 있으나 가져오기가 읽지 않아 이전 포인트가 어디에도 저장되지 않았다(구매횟수·구매금액은 #782 에서 이전됨).
-- 변경: ① legacy_member_staging.legacy_points(보유 적립금, 0 이상)
--       ② public.grant_legacy_points(user, amount) — 서버 전용. 포인트 내역 1건(type admin_grant, ref_type legacy_import)을 넣고 보유 포인트에 더한다.
--          사용자당 1회만(부분 유일 인덱스) — 같은 고객에게 두 번 불러도 한 번만 반영. type 을 earn 이 아닌 admin_grant 로 둔 이유: earn 은 포인트 유효기간 설정(apply_point_earn_expiry)이 자동 적용돼 이전 포인트가 소멸될 수 있다. 유효기간 정책은 Stephen 확정 전까지 '없음'.
--       ③ find_legacy_member 결과에 legacy_points 추가(라이브 정의의 한 곳만 치환).
-- 변경하지 않는 것: 기존 포인트 내역·적립 규칙·유효기간 설정, 시그니처·권한.
-- 권한: 서버 전용 — REVOKE ALL FROM PUBLIC, anon, authenticated · GRANT service_role.
-- 적용 순서: crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh). 코드(가져오기·인증 완료)보다 먼저 적용한다.
-- ROLLBACK(코드를 먼저 되돌린 뒤): DROP FUNCTION public.grant_legacy_points(uuid, integer); DROP INDEX uq_point_tx_legacy_import; ALTER TABLE legacy_member_staging DROP COLUMN legacy_points; find_legacy_member 는 #782 본문으로.
--           이미 이전된 포인트 내역은 ref_type='legacy_import' 로 찾아 별도 정리한다.

ALTER TABLE public.legacy_member_staging
  ADD COLUMN IF NOT EXISTS legacy_points integer NOT NULL DEFAULT 0 CHECK (legacy_points >= 0);

CREATE UNIQUE INDEX IF NOT EXISTS uq_point_tx_legacy_import
  ON public.point_transactions (user_id) WHERE ref_type = 'legacy_import';

CREATE OR REPLACE FUNCTION public.grant_legacy_points(p_user_id uuid, p_amount integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $fn$
DECLARE
  v_balance integer;
  v_rows integer;
BEGIN
  IF p_user_id IS NULL OR p_amount IS NULL OR p_amount < 1 OR p_amount > 100000000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'INVALID_AMOUNT');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM user_profiles WHERE user_id = p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'USER_NOT_FOUND');
  END IF;
  -- 사용자당 1회: 이미 이전했으면 아무것도 바꾸지 않는다
  IF EXISTS (SELECT 1 FROM point_transactions WHERE user_id = p_user_id AND ref_type = 'legacy_import') THEN
    RETURN jsonb_build_object('ok', true, 'granted', false);
  END IF;
  UPDATE user_profiles SET points = COALESCE(points, 0) + p_amount WHERE user_id = p_user_id RETURNING points INTO v_balance;
  INSERT INTO point_transactions (user_id, type, amount, balance_after, description, ref_type)
  VALUES (p_user_id, 'admin_grant', p_amount, v_balance, '이전 서비스 적립금 이전', 'legacy_import')
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows = 0 THEN
    RAISE EXCEPTION 'LEGACY_POINTS_RACE'; -- 동시 호출 — 위 UPDATE 를 되돌린다
  END IF;
  RETURN jsonb_build_object('ok', true, 'granted', true, 'new_balance', v_balance);
END;
$fn$;

REVOKE ALL ON FUNCTION public.grant_legacy_points(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grant_legacy_points(uuid, integer) TO service_role;

DO $patch$
DECLARE
  v_def text;
  v_new text;
  v_cnt int;
  v_old text := E'''birth_date\',             v_row.birth_date';
  v_rep text := E'''birth_date\',             v_row.birth_date,\n    \'legacy_points\',        v_row.legacy_points';
BEGIN
  SELECT pg_get_functiondef('public.find_legacy_member(text, text)'::regprocedure) INTO v_def;
  IF v_def IS NULL THEN RAISE EXCEPTION 'find_legacy_member(text, text) not found'; END IF;
  IF v_def LIKE '%legacy_points%' THEN RETURN; END IF; -- 멱등
  v_cnt := (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old);
  IF v_cnt <> 1 THEN RAISE EXCEPTION '#889 anchor mismatch (%)', v_cnt; END IF;
  v_new := replace(v_def, v_old, v_rep);
  EXECUTE v_new;
END
$patch$;
