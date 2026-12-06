-- Migration #884: 반납 안내(택배) 발송 시각을 '반납일 당일 지정 시각(HH:MM)'으로 (2026-12-06, Stephen 지시)
-- 배경: 택배류(epost·delivery·crazydelivery·airport) 반납 안내(courier 단계)는 반납일 09:00 고정이었다(#736). 등록요청(#825)·반납 예정 알림(#883)처럼 CMS 푸시알림 설정에서 시각을 고르게 한다.
-- 변경: claim_return_notice_targets 에 두 번째 인자 p_courier_minutes(하루 0시부터의 분, 기본 540 = 09:00, NULL = 택배 안내 보내지 않음)를 더한다.
--       라이브 정의의 3곳만 치환한다(전체 재작성 금지): ① 함수 머리(인자) ② morning_at 계산 ③ courier 조건에 'p_courier_minutes IS NOT NULL'.
--       기존 호출(p_limit 하나만 넘김)은 기본값 540 으로 지금과 똑같이 동작한다 — 코드 배포 순서와 무관하게 안전.
--       인자가 바뀌어 같은 이름의 옛 함수(인자 1개)는 지우고 새로 만든다(둘을 남기면 이름 호출이 모호해진다). 한 트랜잭션이라 중간에 함수가 없는 순간은 없다.
-- 변경하지 않는 것: quick_5h·locker_2h 단계, 24시간 유효 창, 주문 묶음·중복 방지 규칙.
-- 권한: 서버 전용 — REVOKE ALL FROM PUBLIC, anon, authenticated · GRANT service_role.
-- 적용 순서: crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh). 코드(크론)보다 먼저 적용한다.
-- ROLLBACK: #812 의 claim_return_notice_targets(integer) 원문으로 되돌린다(새 함수 DROP 후 재생성).

DO $patch$
DECLARE
  v_def text;
  v_new text;
  v_cnt int;
  v_head_old text := 'CREATE OR REPLACE FUNCTION public.claim_return_notice_targets(p_limit integer DEFAULT 50)';
  v_head_new text := 'CREATE OR REPLACE FUNCTION public.claim_return_notice_targets(p_limit integer DEFAULT 50, p_courier_minutes integer DEFAULT 540)';
  v_morn_old text := E'((rr.end_date::timestamp + interval ''9 hours'') AT TIME ZONE ''Asia/Seoul'') AS morning_at';
  v_morn_new text := E'((rr.end_date::timestamp + make_interval(mins => COALESCE(p_courier_minutes, 540))) AT TIME ZONE ''Asia/Seoul'') AS morning_at';
  v_cond_old text := 'AND now() >= b.morning_at';
  v_cond_new text := 'AND p_courier_minutes IS NOT NULL AND now() >= b.morning_at';
BEGIN
  SELECT pg_get_functiondef('public.claim_return_notice_targets(integer)'::regprocedure) INTO v_def;
  IF v_def IS NULL THEN RAISE EXCEPTION 'claim_return_notice_targets(integer) not found'; END IF;

  v_cnt := (length(v_def) - length(replace(v_def, v_head_old, ''))) / length(v_head_old);
  IF v_cnt <> 1 THEN RAISE EXCEPTION '#884 head mismatch (%)', v_cnt; END IF;
  v_cnt := (length(v_def) - length(replace(v_def, v_morn_old, ''))) / length(v_morn_old);
  IF v_cnt <> 1 THEN RAISE EXCEPTION '#884 morning_at mismatch (%)', v_cnt; END IF;
  v_cnt := (length(v_def) - length(replace(v_def, v_cond_old, ''))) / length(v_cond_old);
  IF v_cnt <> 1 THEN RAISE EXCEPTION '#884 courier condition mismatch (%)', v_cnt; END IF;

  v_new := replace(replace(replace(v_def, v_head_old, v_head_new), v_morn_old, v_morn_new), v_cond_old, v_cond_new);

  DROP FUNCTION public.claim_return_notice_targets(integer);
  EXECUTE v_new;
  REVOKE ALL ON FUNCTION public.claim_return_notice_targets(integer, integer) FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.claim_return_notice_targets(integer, integer) TO service_role;
END
$patch$;
