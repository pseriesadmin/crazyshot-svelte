-- Migration #882: 대여중 건은 반납 일시가 되기 전에는 '대여중' 칩에 남긴다 (2026-12-06, Stephen)
-- 배경: #735 규칙은 "반납 일시 도래 OR 반납 안내 발송 기록"이면 '반납중' 칩으로 옮겼다.
--       반납일 새벽에 안내가 나가면 반납 시각이 한참 남아도(예: 23:30) 하루 종일 '반납중'에 들어가 있었다.
-- 변경: '반납중' 칩의 대여중 분기 = 반납 일시 도래(private.rental_return_due)만. 안내 발송 기록 조건 제거.
--       '대여중' 칩(in_use_pending) = 반납 일시 전인 대여중 전부(안내 발송 여부 무관).
-- 라이브 정의의 #735 앵커 줄 2곳만 치환한다(전체 재작성 금지). 화면 쪽 판정(isReturnDue)은 원래 날짜·시각만 봐서 변경 없음.
-- 적용 순서: Stage → Production. 코드 변경 없음(DB만).
-- ROLLBACK: 아래 두 줄을 #735 원문(`-- inspection-735` 줄)으로 되돌려 CREATE OR REPLACE.

DO $patch$
DECLARE
  v_def text;
  v_new text;
  v_cnt int;
  v_old1 text := E'(rr.status = ''in_use'' AND (private.rental_return_due(rr.end_date, rr.return_time) OR EXISTS (SELECT 1 FROM return_notice_logs l WHERE l.reservation_id = rr.id)))) WHEN p_inspection_scope = ''in_use_pending'' THEN (rr.status = ''in_use'' AND NOT private.rental_return_due(rr.end_date, rr.return_time) AND NOT EXISTS (SELECT 1 FROM return_notice_logs l WHERE l.reservation_id = rr.id)) ELSE';
  v_new1 text := E'(rr.status = ''in_use'' AND private.rental_return_due(rr.end_date, rr.return_time))) WHEN p_inspection_scope = ''in_use_pending'' THEN (rr.status = ''in_use'' AND NOT private.rental_return_due(rr.end_date, rr.return_time)) ELSE';
  v_old2 text := E'(g.g_status = ''in_use'' AND (private.rental_return_due(g.b_rental_end, g.b_return_time) OR EXISTS (SELECT 1 FROM return_notice_logs l WHERE l.reservation_id = g.b_rid)))) WHEN p_inspection_scope = ''in_use_pending'' THEN (g.g_status = ''in_use'' AND NOT private.rental_return_due(g.b_rental_end, g.b_return_time) AND NOT EXISTS (SELECT 1 FROM return_notice_logs l WHERE l.reservation_id = g.b_rid)) ELSE';
  v_new2 text := E'(g.g_status = ''in_use'' AND private.rental_return_due(g.b_rental_end, g.b_return_time))) WHEN p_inspection_scope = ''in_use_pending'' THEN (g.g_status = ''in_use'' AND NOT private.rental_return_due(g.b_rental_end, g.b_return_time)) ELSE';
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO v_def
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'get_rental_list';
  IF v_def IS NULL THEN RAISE EXCEPTION 'get_rental_list not found'; END IF;
  IF position('-- inspection-735' in v_def) = 0 THEN RAISE NOTICE '#882 already patched or anchor missing — skip'; RETURN; END IF;

  v_cnt := (length(v_def) - length(replace(v_def, v_old1, ''))) / length(v_old1);
  IF v_cnt <> 1 THEN RAISE EXCEPTION '#882 patch1 mismatch (%)', v_cnt; END IF;
  v_cnt := (length(v_def) - length(replace(v_def, v_old2, ''))) / length(v_old2);
  IF v_cnt <> 1 THEN RAISE EXCEPTION '#882 patch2 mismatch (%)', v_cnt; END IF;

  v_new := replace(replace(v_def, v_old1, v_new1), v_old2, v_new2);
  v_new := replace(v_new, '-- inspection-735', '-- inspection-882');
  EXECUTE v_new;
END
$patch$;
