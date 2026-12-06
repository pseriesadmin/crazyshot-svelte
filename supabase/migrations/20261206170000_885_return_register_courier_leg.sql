-- Migration #885: 반납정보 등록요청에 '배송 반납' 발송 시각 추가 (2026-12-06, Stephen 지시)
-- 배경: 택배류(epost·delivery·crazydelivery·airport) 반납 고객의 '반납정보 등록 화면 버튼' 안내를 '반납 안내(택배)'(courier 단계)에서
--       '반납정보 등록요청'(reg_* 단계)으로 옮긴다. courier 단계는 버튼 없는 사전 인지 안내로 남는다(코드 쪽 변경).
-- 변경: ① return_notice_logs.stage 허용값에 reg_courier 추가
--       ② claim_return_register_clock_targets 에 p_courier_minutes(하루 0시부터의 분, 기본 NULL = 배송 반납 등록요청 보내지 않음) 추가 —
--          라이브 정의의 5곳만 치환(전체 재작성 금지): 함수 머리 / 대상 방식 목록 / 단계 키 / 지정 분 / 종료 창.
--          배송 반납은 '반납 시각 1시간 뒤' 종료 창을 적용하지 않는다(택배는 반납 시각이 없거나 의미가 달라 지정 시각 후 1시간 창만 쓴다).
--       기존 호출(4개 인자)은 p_courier_minutes 기본값 NULL 이라 지금과 똑같이 동작한다 — 코드 배포 순서와 무관하게 안전.
-- 변경하지 않는 것: visit·quick·locker 단계, 주문 묶음·중복 방지·형제 기록·release_return_notice_claim, claim_return_notice_targets.
-- 권한: 서버 전용 — REVOKE ALL FROM PUBLIC, anon, authenticated · GRANT service_role.
-- 적용 순서: crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh). 코드(크론)보다 먼저 적용한다.
-- ROLLBACK(코드를 먼저 되돌린 뒤): reg_courier 로그 삭제 → CHECK 에서 reg_courier 제거 → 5인자 함수 DROP 후 #825 원문(4인자) 재생성.

ALTER TABLE public.return_notice_logs DROP CONSTRAINT IF EXISTS return_notice_logs_stage_check;
ALTER TABLE public.return_notice_logs
  ADD CONSTRAINT return_notice_logs_stage_check
  CHECK (stage IN ('courier','quick_5h','quick_2h','quick_1h','locker_2h','reg_visit','reg_quick','reg_locker','reg_courier'));

DO $patch$
DECLARE
  v_def text;
  v_new text;
  v_cnt int;
  v_pairs text[][] := ARRAY[
    ARRAY['claim_return_register_clock_targets(p_visit_minutes integer, p_quick_minutes integer, p_locker_minutes integer, p_limit integer DEFAULT 50)',
          'claim_return_register_clock_targets(p_visit_minutes integer, p_quick_minutes integer, p_locker_minutes integer, p_limit integer DEFAULT 50, p_courier_minutes integer DEFAULT NULL)'],
    ARRAY[E'AND rr.return_method IN (''visit'', ''quick'', ''locker'')',
          E'AND rr.return_method IN (''visit'', ''quick'', ''locker'', ''epost'', ''delivery'', ''crazydelivery'', ''airport'')'],
    ARRAY[E'WHEN ''locker'' THEN ''reg_locker'' END AS st',
          E'WHEN ''locker'' THEN ''reg_locker'' WHEN ''epost'' THEN ''reg_courier'' WHEN ''delivery'' THEN ''reg_courier'' WHEN ''crazydelivery'' THEN ''reg_courier'' WHEN ''airport'' THEN ''reg_courier'' END AS st'],
    ARRAY[E'WHEN ''locker'' THEN p_locker_minutes END AS mins',
          E'WHEN ''locker'' THEN p_locker_minutes WHEN ''epost'' THEN p_courier_minutes WHEN ''delivery'' THEN p_courier_minutes WHEN ''crazydelivery'' THEN p_courier_minutes WHEN ''airport'' THEN p_courier_minutes END AS mins'],
    ARRAY[E'AND now() <  d.ret_at + interval ''1 hour''',
          E'AND (d.st = ''reg_courier'' OR now() <  d.ret_at + interval ''1 hour'')']
  ];
  i int;
BEGIN
  SELECT pg_get_functiondef('public.claim_return_register_clock_targets(integer, integer, integer, integer)'::regprocedure) INTO v_def;
  IF v_def IS NULL THEN RAISE EXCEPTION 'claim_return_register_clock_targets(4 args) not found'; END IF;
  v_new := v_def;
  FOR i IN 1..array_length(v_pairs, 1) LOOP
    v_cnt := (length(v_def) - length(replace(v_def, v_pairs[i][1], ''))) / length(v_pairs[i][1]);
    IF v_cnt <> 1 THEN RAISE EXCEPTION '#885 anchor % mismatch (%)', i, v_cnt; END IF;
    v_new := replace(v_new, v_pairs[i][1], v_pairs[i][2]);
  END LOOP;

  DROP FUNCTION public.claim_return_register_clock_targets(integer, integer, integer, integer);
  EXECUTE v_new;
  REVOKE ALL ON FUNCTION public.claim_return_register_clock_targets(integer, integer, integer, integer, integer) FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.claim_return_register_clock_targets(integer, integer, integer, integer, integer) TO service_role;
END
$patch$;
