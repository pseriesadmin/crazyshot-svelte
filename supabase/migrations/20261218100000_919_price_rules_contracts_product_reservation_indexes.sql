-- 919: price_rules.product_id · contracts.reservation_id 전체 색인 — 읽기 급증(보안봇 2026-12-18) 해소
--
-- 배경(2026-12-18): 보안봇 '데이터 읽기가 급격히 늘었습니다 — price_rules / contracts'. 공격이 아니라 관리자 화면 조회가 표를 처음부터 끝까지 반복해 읽은 것.
--   · price_rules: 관리자 상품목록이 재고상품(자식)마다 요금표를 연결 조회(PostgREST 임베드)한다. 이 연결 조회에는 deleted_at 조건이 없는데,
--     기존 product_id 색인은 모두 "삭제 안 된 것만" 부분 색인이라 쓰이지 않아 매번 전체를 읽었다(Production 실측 상품 20개 표시에 290회 전체 읽기).
--   · contracts: 예약 목록(get_rental_list)이 계약을 찾을 때 deleted_at 조건이 없어 부분 색인(idx_contracts_reservation_id)을 쓰지 못했다.
--     (결제·계약 조회 문장 자체의 OR 형태는 #920 에서 고친다.)
-- 변경: 색인 2개 추가. 표·데이터·함수·권한 변경 없음. 다시 실행해도 안전.
-- 롤백: DROP INDEX IF EXISTS public.price_rules_product_id_idx; DROP INDEX IF EXISTS public.contracts_reservation_id_idx;

CREATE INDEX IF NOT EXISTS price_rules_product_id_idx ON public.price_rules (product_id);
CREATE INDEX IF NOT EXISTS contracts_reservation_id_idx ON public.contracts (reservation_id);

-- 새 색인을 바로 쓰도록 통계 갱신
ANALYZE public.price_rules;
ANALYZE public.contracts;
