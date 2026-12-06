-- Migration #888: 퀵 반납 안내(quick_5h)·무인보관함 반납 안내(locker_2h)의 발송 시각을 CMS 설정값(반납 일시 기준 NN:NN 전)으로 (2026-12-06, Stephen 확정)
-- 배경: claim_return_notice_targets 에 퀵 '3시간 전'·무인보관함 '1시간 전'이 고정값으로 박혀 있었다. 택배(#884)처럼 인자로 받게 한다.
-- 변경: 라이브 정의의 3곳만 치환(전체 재작성 금지) — ① 함수 머리에 p_quick_minutes(기본 180)·p_locker_minutes(기본 60) 추가
--       ② 퀵 조건: p_quick_minutes IS NOT NULL AND now() >= ret_at - p_quick_minutes분  ③ 무인보관함 조건: p_locker_minutes IS NOT NULL AND now() >= ret_at - p_locker_minutes분.
--       NULL = 그 안내는 보내지 않음. 기본값이 기존 고정값과 같아 기존 호출(인자 생략)은 지금과 똑같이 동작한다 — 코드 배포 순서와 무관하게 안전.
-- 변경하지 않는 것: 택배 단계(#884), 24시간 유효 창·반납 시각 1시간 뒤 종료 창, 주문 묶음·중복 방지.
-- 인자가 바뀌어 같은 이름의 옛 함수(인자 2개)는 지우고 새로 만든다(둘을 남기면 이름 호출이 모호해진다). 한 트랜잭션.
-- 권한: 서버 전용 — REVOKE ALL FROM PUBLIC, anon, authenticated · GRANT service_role.
-- 적용 순서: crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh). 코드(크론)보다 먼저. #884 가 먼저 적용돼 있어야 한다.
-- ROLLBACK: #884 의 claim_return_notice_targets(integer, integer) 원문으로 되돌린다(새 함수 DROP 후 재생성).

DO $patch$
DECLARE
  v_def text;
  v_new text;
  v_cnt int;
  v_pairs text[][] := ARRAY[
    ARRAY['claim_return_notice_targets(p_limit integer DEFAULT 50, p_courier_minutes integer DEFAULT 540)',
          'claim_return_notice_targets(p_limit integer DEFAULT 50, p_courier_minutes integer DEFAULT 540, p_quick_minutes integer DEFAULT 180, p_locker_minutes integer DEFAULT 60)'],
    ARRAY[E'b.rm = ''quick'' AND now() >= b.ret_at - interval ''3 hours''',
          E'b.rm = ''quick'' AND p_quick_minutes IS NOT NULL AND now() >= b.ret_at - make_interval(mins => p_quick_minutes)'],
    ARRAY[E'b.rm IN (''visit'', ''quick'') AND now() >= b.ret_at - interval ''1 hour''',
          E'b.rm IN (''visit'', ''quick'') AND p_locker_minutes IS NOT NULL AND now() >= b.ret_at - make_interval(mins => p_locker_minutes)']
  ];
  i int;
BEGIN
  SELECT pg_get_functiondef('public.claim_return_notice_targets(integer, integer)'::regprocedure) INTO v_def;
  IF v_def IS NULL THEN RAISE EXCEPTION 'claim_return_notice_targets(integer, integer) not found — #884 먼저'; END IF;
  v_new := v_def;
  FOR i IN 1..array_length(v_pairs, 1) LOOP
    v_cnt := (length(v_def) - length(replace(v_def, v_pairs[i][1], ''))) / length(v_pairs[i][1]);
    IF v_cnt <> 1 THEN RAISE EXCEPTION '#888 anchor % mismatch (%)', i, v_cnt; END IF;
    v_new := replace(v_new, v_pairs[i][1], v_pairs[i][2]);
  END LOOP;

  DROP FUNCTION public.claim_return_notice_targets(integer, integer);
  EXECUTE v_new;
  REVOKE ALL ON FUNCTION public.claim_return_notice_targets(integer, integer, integer, integer) FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.claim_return_notice_targets(integer, integer, integer, integer) TO service_role;
END
$patch$;
