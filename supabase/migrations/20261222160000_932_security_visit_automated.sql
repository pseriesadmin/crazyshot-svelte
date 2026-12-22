-- Migration #932: 방문 요약에 '자동 프로그램' 표시 칸 추가 — 관제 화면 전체 트래픽에서 자동 프로그램 요청을 가려 보기 위함
--
--   1) security_visit_summaries.automated — 그 묶음(방문자 × 5분)에 자동 프로그램(검색 로봇·수집 프로그램·자동화 도구)의 요청이 섞였는가.
--      서버(guard/learner/features.ts isAutomatedUa)가 기기 정보로 판별해 보낸다. 학습·차단·경보에는 쓰지 않는다(관제 화면 집계 전용).
--   2) security_visit_merge 가 automated 를 받아 저장한다(같은 묶음은 한 번이라도 참이면 참). 본문의 나머지와 권한은 그대로(#927 정의에서 네 곳만 덧붙인다).
--
-- 영향: 기존 줄은 false(사람 방문으로 계속 센다 — 이 파일 적용 전 기록은 구분할 수 없다). 보관 기간(14일)이 지나면 모두 구분된 기록만 남는다.
-- 적용 순서: crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh). 코드 배포와 순서 무관 —
--   옛 함수는 모르는 값(automated)을 무시하고, 새 화면은 이 칸을 못 읽으면 '자동 프로그램 제외' 버튼만 숨긴다.
-- 재실행 안전: 칸은 IF NOT EXISTS, 함수는 이미 바뀌었으면 건너뛴다. 정의가 예상과 다르면 EXCEPTION 으로 멈춘다.
-- 롤백(별도 마이그레이션): security_visit_merge 를 #927 본문으로 되돌린 뒤 ALTER TABLE public.security_visit_summaries DROP COLUMN automated;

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
