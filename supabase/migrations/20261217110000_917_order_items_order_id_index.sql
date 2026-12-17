-- 917: order_items.order_id 색인 — 예약 목록(get_rental_list)이 "같은 주문의 예약"을 찾을 때마다 표 전체를 다시 읽던 비효율 제거
--
-- 배경(2026-12-17): 보안봇 '데이터 읽기가 급격히 늘었습니다 — order_items'. 원인은 공격이 아니라 목록 1회 조회마다
--   예약 건수 × 3회의 전체 훑기(Production 실측 1,624회·480,704줄, 표는 296줄). order_id 로 찾는 색인이 없었다.
-- 변경: 색인 1개 추가. 표·데이터·함수·권한 변경 없음. 다시 실행해도 안전.
-- 롤백: DROP INDEX IF EXISTS public.order_items_order_id_idx;

CREATE INDEX IF NOT EXISTS order_items_order_id_idx ON public.order_items (order_id);

-- 새 색인을 바로 쓰도록 통계 갱신
ANALYZE public.order_items;
