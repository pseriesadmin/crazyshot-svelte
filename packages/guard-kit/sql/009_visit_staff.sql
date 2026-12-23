-- 009: 방문 요약의 직원 접속 표시 — 키트 생성기가 원본 #933 에서 옮긴 파일(본문 그대로).
--
--   1) security_visit_summaries.staff — 그 묶음 동안 관리 화면·관리 기능을 실제로 연(로그인한) 접속지인가. 관제 화면 집계 전용(표시돼도 세기·행동 채점·대응은 그대로).
--   2) security_visit_merge 가 staff 를 받아 저장한다(008 의 정의에 네 곳만 덧붙인다 — 정의가 다르면 멈춘다).
--   서버(service_role) 전용.
--
-- 적용 순서: 008 다음(스테이징 먼저). 009 없이 코드만 올려도 오류는 나지 않는다(직원 구분 없이 집계한다).
-- 롤백: security_visit_merge 를 008 본문으로 되돌린 뒤 ALTER TABLE public.security_visit_summaries DROP COLUMN staff;

ALTER TABLE public.security_visit_summaries
  ADD COLUMN IF NOT EXISTS staff boolean NOT NULL DEFAULT false;

DO $do$
DECLARE
  v_def text;
  v_new text;
  v_pairs text[][] := ARRAY[
    ['gap_sum_ms, gap_sq_sum, transitions, flagged, automated', 'gap_sum_ms, gap_sq_sum, transitions, flagged, automated, staff'],
    ['bool_or(COALESCE(r.automated, false))', 'bool_or(COALESCE(r.automated, false)), bool_or(COALESCE(r.staff, false))'],
    ['transitions jsonb, flagged boolean, automated boolean', 'transitions jsonb, flagged boolean, automated boolean, staff boolean'],
    ['automated = s.automated OR EXCLUDED.automated,', 'automated = s.automated OR EXCLUDED.automated, staff = s.staff OR EXCLUDED.staff,']
  ];
  i int;
BEGIN
  SELECT pg_get_functiondef('public.security_visit_merge(jsonb)'::regprocedure) INTO v_def;
  IF position('EXCLUDED.staff' in v_def) > 0 THEN
    RAISE NOTICE '#933 security_visit_merge 는 이미 적용됨 — 건너뜀';
    RETURN;
  END IF;
  v_new := v_def;
  FOR i IN 1 .. array_length(v_pairs, 1) LOOP
    IF (length(v_new) - length(replace(v_new, v_pairs[i][1], ''))) / length(v_pairs[i][1]) <> 1 THEN
      RAISE EXCEPTION '#933 security_visit_merge 정의가 예상과 다릅니다(%번째 자리) — 현재 정의를 확인하세요', i;
    END IF;
    v_new := replace(v_new, v_pairs[i][1], v_pairs[i][2]);
  END LOOP;
  EXECUTE v_new;
END
$do$;

-- 권한은 CREATE OR REPLACE 로 유지된다 — 의도를 다시 적는다(서버 전용).
REVOKE ALL ON FUNCTION public.security_visit_merge(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.security_visit_merge(jsonb) TO service_role;
