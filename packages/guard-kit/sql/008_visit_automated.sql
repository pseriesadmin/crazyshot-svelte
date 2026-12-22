-- 008: 방문 요약의 자동 프로그램 표시 — 키트 생성기가 원본 #932 에서 옮긴 파일(본문 그대로).
--
--   1) security_visit_summaries.automated — 그 묶음에 자동 프로그램(검색 로봇·수집 프로그램·자동화 도구)의 요청이 섞였는가. 관제 화면 집계 전용(학습·차단에 쓰지 않는다).
--   2) security_visit_merge 가 automated 를 받아 저장한다(006 의 정의에 네 곳만 덧붙인다 — 정의가 다르면 멈춘다).
--   서버(service_role) 전용.
--
-- 적용 순서: 006 다음(스테이징 먼저). 008 없이 코드만 올려도 오류는 나지 않는다(화면의 자동 프로그램 제외 버튼만 숨는다).
-- 롤백: security_visit_merge 를 006 본문으로 되돌린 뒤 ALTER TABLE public.security_visit_summaries DROP COLUMN automated;

ALTER TABLE public.security_visit_summaries
  ADD COLUMN IF NOT EXISTS automated boolean NOT NULL DEFAULT false;

DO $do$
DECLARE
  v_def text;
  v_new text;
  v_pairs text[][] := ARRAY[
    ['gap_sum_ms, gap_sq_sum, transitions, flagged', 'gap_sum_ms, gap_sq_sum, transitions, flagged, automated'],
    ['bool_or(COALESCE(r.flagged, false))', 'bool_or(COALESCE(r.flagged, false)), bool_or(COALESCE(r.automated, false))'],
    ['transitions jsonb, flagged boolean', 'transitions jsonb, flagged boolean, automated boolean'],
    ['flagged        = s.flagged OR EXCLUDED.flagged,', 'flagged        = s.flagged OR EXCLUDED.flagged, automated = s.automated OR EXCLUDED.automated,']
  ];
  i int;
BEGIN
  SELECT pg_get_functiondef('public.security_visit_merge(jsonb)'::regprocedure) INTO v_def;
  IF position('EXCLUDED.automated' in v_def) > 0 THEN
    RAISE NOTICE '#932 security_visit_merge 는 이미 적용됨 — 건너뜀';
    RETURN;
  END IF;
  v_new := v_def;
  FOR i IN 1 .. array_length(v_pairs, 1) LOOP
    IF (length(v_new) - length(replace(v_new, v_pairs[i][1], ''))) / length(v_pairs[i][1]) <> 1 THEN
      RAISE EXCEPTION '#932 security_visit_merge 정의가 예상과 다릅니다(%번째 자리) — 현재 정의를 확인하세요', i;
    END IF;
    v_new := replace(v_new, v_pairs[i][1], v_pairs[i][2]);
  END LOOP;
  EXECUTE v_new;
END
$do$;

-- 권한은 CREATE OR REPLACE 로 유지된다 — 의도를 다시 적는다(서버 전용).
REVOKE ALL ON FUNCTION public.security_visit_merge(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.security_visit_merge(jsonb) TO service_role;
