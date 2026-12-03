-- Migration 866: 옛 결제 함수 process_payment_and_create_order 의 고객 실행 권한 회수
--
-- 본문에 p_reservation_ids 소유자 확인이 없고 order_items 를 0원으로 넣는 SECURITY DEFINER 함수다.
-- 지금은 calculate_cart_total 에 없는 값(final_amount)을 읽어 항상 실패하지만(2026-12-02 Stage 재현),
-- 그 이름만 맞춰지면 0원 주문이 가능해지므로 닫아 둔다. 호출하는 화면·DB 함수는 없다.
-- 함수는 남긴다. 다시 열려면 소유자 확인과 실제 금액 저장을 먼저 고쳐야 한다.

REVOKE ALL ON FUNCTION public.process_payment_and_create_order(text, numeric, text, bigint[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_payment_and_create_order(text, numeric, text, bigint[]) TO service_role;
