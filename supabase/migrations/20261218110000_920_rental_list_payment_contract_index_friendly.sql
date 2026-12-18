-- 920: 예약 목록(get_rental_list)의 결제·계약 조회를 색인이 쓰이는 형태로 교정 — 결과는 전과 동일
--
-- 배경(2026-12-18): 보안봇 '데이터 읽기가 급격히 늘었습니다 — payment_transactions / contracts'.
--   예약 한 줄마다 "자기 예약 OR 같은 주문의 예약들(서브쿼리)"로 결제·계약을 찾는데, OR 로 묶인 서브쿼리는 색인을 쓸 수 없어
--   매번 표 전체를 읽었다(Production 실측: 목록 1번에 결제 표 1,114번·계약 표 557번 전체 읽기).
-- 변경: `x.reservation_id = rr.id OR x.reservation_id IN (SELECT …)` →
--       `x.reservation_id = ANY (ARRAY(SELECT rr.id UNION SELECT …))` (같은 집합, 색인 사용 가능). 함수 본문의 이 형태 6곳만 치환한다
--       (결제 배송비·결제 상태·계약 × 일반/주문묶음 2블록). 블록마다 들여쓰기가 달라 공백 무관 정규식으로 치환하고, 6곳이 아니면 중단한다.
--       반환 컬럼·정렬·필터·권한은 그대로. 계약의 deleted_at 미필터(삭제된 계약 포함)도 그대로 유지.
-- 선행: #919(contracts 전체 색인). 적용 순서: Stage → Production. 코드 변경 없음(DB만).
-- ROLLBACK: #882 적용 직후 정의(= 이 파일 적용 전 정의)로 CREATE OR REPLACE — 적용 전 pg_get_functiondef 를 보관해 둘 것.

DO $patch$
DECLARE
  v_def text;
  v_new text;
  v_cnt int;
  v_re  text := '(\w+)\.reservation_id = rr\.id\s+OR \1\.reservation_id IN \(\s*SELECT (\w+)\.reservation_id FROM order_items \2 WHERE \2\.order_id = oi\.order_id\s*\)';
  v_rep text := '\1.reservation_id = ANY (ARRAY(SELECT rr.id UNION SELECT \2.reservation_id FROM order_items \2 WHERE \2.order_id = oi.order_id))';
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO v_def
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'get_rental_list';
  IF v_def IS NULL THEN RAISE EXCEPTION 'get_rental_list not found'; END IF;

  SELECT count(*) INTO v_cnt FROM regexp_matches(v_def, v_re, 'g');
  IF v_cnt = 0 THEN RAISE NOTICE '#920 already patched — skip'; RETURN; END IF;
  IF v_cnt <> 6 THEN RAISE EXCEPTION '#920 pattern mismatch (% — 6 expected)', v_cnt; END IF;

  v_new := regexp_replace(v_def, v_re, v_rep, 'g');
  EXECUTE v_new;
END
$patch$;
