-- 903: 재검색 학습 — 하루치 새 사건만 세고 후보로만 등록 (승인제, 2026-12-10)
-- 배경: 254 정의는 최근 30일을 매일 다시 읽어 같은 사건이 +1씩 쌓였고, 검색 1건이 3일 만에 확정됐다
--       (예: '예약' ↔ 'sony pxw-z90'). 확정은 CMS 채팅 QnA "동의어 후보"에서 관리자가 한다.
-- 되돌리기: 254의 run_search_reformulation_scan() 정의를 다시 실행(권장하지 않음 — 위 결함이 되살아남).
-- cron 'search_reformulation_scan'(254)과 실행 권한은 그대로다(CREATE OR REPLACE).

CREATE OR REPLACE FUNCTION public.run_search_reformulation_scan()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_canonical text;
  v_member    text;
  v_group_id  uuid;
BEGIN
  FOR v_canonical, v_member IN
    SELECT lower(original_query), lower(reformulated_query)
    FROM public.find_search_reformulation_pairs(
      p_lookback_days  => 1,
      p_window_seconds => 120
    )
    GROUP BY lower(original_query), lower(reformulated_query)
  LOOP
    SELECT public.find_or_create_synonym_group(v_canonical) INTO v_group_id;
    IF v_group_id IS NULL THEN
      CONTINUE;
    END IF;

    PERFORM public.upsert_synonym_member(
      v_group_id,
      v_member,
      1000000,  -- 승인제 기준값(SYNONYM_APPROVAL_ONLY_THRESHOLD) — 자동 확정되지 않는다
      'query_reformulation'
    );
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.run_search_reformulation_scan() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_search_reformulation_scan() TO service_role;
