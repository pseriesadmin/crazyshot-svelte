-- Migration #933: 방문 요약에 '직원 접속' 표시 칸 추가 — 관제 화면 전체 트래픽에서 직원 접속지를 빼고 실제 고객 수를 세기 위함 (2026-12-23, Stephen 지시)
--
--   1) security_visit_summaries.staff — 그 묶음(방문자 × 5분) 동안 관리 화면·관리 기능을 실제로 연(로그인한) 접속지인가.
--      서버(guard.ts isStaffHit → guard/learner/features.ts markStaff)가 판별해 보낸다. 학습·차단·경보에는 쓰지 않는다(관제 화면 집계 전용).
--      표시돼도 요청은 손님과 똑같이 세고 행동 채점도 그대로 한다. 관리 화면만 열고 다른 요청이 없는 묶음은 요청 수 0 + staff=true 인 '표시만 있는 줄'이 된다.
--   2) security_visit_merge 가 staff 를 받아 저장한다(같은 묶음은 한 번이라도 참이면 참). 본문의 나머지와 권한은 그대로(#932 정의에서 네 곳만 덧붙인다).
--
-- 영향: 기존 줄은 false. 관제 화면은 접속지 단위로 판정하므로, 적용·배포 뒤 직원이 관리 화면을 한 번 열면 조회 기간 안의 그 접속지 옛 기록도 함께 빠진다.
-- 적용 순서: crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh). 코드 배포와 순서 무관 —
--   옛 함수는 모르는 값(staff)을 무시하고, 새 화면은 이 칸을 못 읽으면 직원 구분 없이 집계한다.
-- 재실행 안전: 칸은 IF NOT EXISTS, 함수는 이미 바뀌었으면 건너뛴다. 정의가 예상과 다르면 EXCEPTION 으로 멈춘다.
-- 롤백(별도 마이그레이션): security_visit_merge 에서 아래 네 쌍을 거꾸로 치환해 되돌린 뒤(#932 도 치환 방식이라 본문 전체는 저장소에 없다) ALTER TABLE public.security_visit_summaries DROP COLUMN staff;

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
