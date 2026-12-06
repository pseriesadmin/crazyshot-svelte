-- Migration #887: '반납 일시 기준 N시간 전'(#886)을 '반납 일시 기준 NN:NN 전'(분 단위)으로 확장 (2026-12-06, Stephen 확정)
-- 배경: CMS 시간 설정 UI 를 표준 시계형 선택기(NN:NN, 01:00~24:00 · 10분 단위)로 되돌리면서, 그 값을 '반납 일시보다 NN시간 NN분 앞'으로 해석한다(예: 01:30 = 1시간 30분 전).
-- 변경: #886 의 두 함수 라이브 정의를 읽어 ‘이름·인자 이름(시간→분)·시간 계산(hours→mins)·값 범위(1~24 → 60~1440)’만 치환해 새 이름으로 만들고, #886 함수는 지운다(#886 은 Production 에 적용된 적 없음).
--   get_return_remind_hours_targets(p_hours, p_limit)                         → get_return_remind_before_targets(p_minutes, p_limit)
--   claim_return_register_hours_targets(p_visit_hours.. p_limit, p_courier_hours) → claim_return_register_before_targets(p_visit_minutes.. p_limit, p_courier_minutes)
-- 변경하지 않는 것: 대상·주문 묶음·1시간 발송 창·중복 방지, #825·#883·#885 의 옛 함수(남겨 둠).
-- 권한: 서버 전용 — REVOKE ALL FROM PUBLIC, anon, authenticated · GRANT service_role.
-- 적용 순서: crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh). 코드(크론)보다 먼저. #883~#886 이 먼저 적용돼 있어야 한다.
-- ROLLBACK(코드를 먼저 되돌린 뒤): DROP FUNCTION IF EXISTS public.get_return_remind_before_targets(integer, integer); DROP FUNCTION IF EXISTS public.claim_return_register_before_targets(integer, integer, integer, integer, integer);

DO $patch$
DECLARE
  v_def1 text; v_new1 text;
  v_def2 text; v_new2 text;
  v_cnt int;
  v_pairs1 text[][] := ARRAY[
    ARRAY['get_return_remind_hours_targets', 'get_return_remind_before_targets'],
    ARRAY['p_hours < 1 OR p_hours > 24', 'p_minutes < 60 OR p_minutes > 1440'],
    ARRAY['make_interval(hours => p_hours)', 'make_interval(mins => p_minutes)']
  ];
  v_pairs2 text[][] := ARRAY[
    ARRAY['claim_return_register_hours_targets', 'claim_return_register_before_targets'],
    ARRAY['p_visit_hours', 'p_visit_minutes'],
    ARRAY['p_quick_hours', 'p_quick_minutes'],
    ARRAY['p_locker_hours', 'p_locker_minutes'],
    ARRAY['p_courier_hours', 'p_courier_minutes'],
    ARRAY['make_interval(hours => b.mins)', 'make_interval(mins => b.mins)'],
    ARRAY['b.mins BETWEEN 1 AND 24', 'b.mins BETWEEN 60 AND 1440']
  ];
  i int;
BEGIN
  SELECT pg_get_functiondef('public.get_return_remind_hours_targets(integer, integer)'::regprocedure) INTO v_def1;
  SELECT pg_get_functiondef('public.claim_return_register_hours_targets(integer, integer, integer, integer, integer)'::regprocedure) INTO v_def2;
  IF v_def1 IS NULL OR v_def2 IS NULL THEN RAISE EXCEPTION '#886 functions not found'; END IF;

  v_new1 := v_def1;
  FOR i IN 1..array_length(v_pairs1, 1) LOOP
    v_cnt := (length(v_def1) - length(replace(v_def1, v_pairs1[i][1], ''))) / length(v_pairs1[i][1]);
    IF v_cnt < 1 THEN RAISE EXCEPTION '#887 fn1 anchor % not found', i; END IF;
    v_new1 := replace(v_new1, v_pairs1[i][1], v_pairs1[i][2]);
  END LOOP;
  v_new1 := replace(v_new1, 'p_hours', 'p_minutes');

  v_new2 := v_def2;
  FOR i IN 1..array_length(v_pairs2, 1) LOOP
    v_cnt := (length(v_def2) - length(replace(v_def2, v_pairs2[i][1], ''))) / length(v_pairs2[i][1]);
    IF v_cnt < 1 THEN RAISE EXCEPTION '#887 fn2 anchor % not found', i; END IF;
    v_new2 := replace(v_new2, v_pairs2[i][1], v_pairs2[i][2]);
  END LOOP;

  DROP FUNCTION public.get_return_remind_hours_targets(integer, integer);
  DROP FUNCTION public.claim_return_register_hours_targets(integer, integer, integer, integer, integer);
  EXECUTE v_new1;
  EXECUTE v_new2;
  REVOKE ALL ON FUNCTION public.get_return_remind_before_targets(integer, integer) FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.get_return_remind_before_targets(integer, integer) TO service_role;
  REVOKE ALL ON FUNCTION public.claim_return_register_before_targets(integer, integer, integer, integer, integer) FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.claim_return_register_before_targets(integer, integer, integer, integer, integer) TO service_role;
END
$patch$;
