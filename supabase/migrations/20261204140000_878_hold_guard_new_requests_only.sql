-- Migration #878: #877 보정
--  ① 차단은 '새 신청'(INSERT 또는 임시예약 draft → hold)에만 — 계약완료를 신청대기로 되돌리는 관리자 예약변경은
--     결제 취소 뒤에 실행되므로 막으면 '환불됐는데 계약완료'가 남는다.
--  ② 단일 선택 판정에서 취소·만료된 줄은 뺀다.
-- 반드시 #877 과 함께 적용(#877 만 적용된 상태로 두지 않는다). Stage → Production.
-- ROLLBACK: #877 파일의 두 함수 정의를 다시 실행한다. 전체를 걷어낼 때는 877·878 → 876 → 875 → 874 순서.

CREATE OR REPLACE FUNCTION private.block_hold_for_price_mode()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'private'
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status IS DISTINCT FROM 'draft' THEN RETURN NEW; END IF;
  END IF;
  IF NEW.status = 'hold' AND private.price_display_mode_of(NEW.product_id) IN ('coming_soon', 'inquiry') THEN
    RAISE EXCEPTION 'PRICE_BLOCKED: 지금은 예약신청을 받지 않는 상품입니다.';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION private.assert_single_select_options(p_reservation_ids bigint[])
 RETURNS void LANGUAGE plpgsql SET search_path TO 'public'
AS $function$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM rental_reservations rr
      JOIN products p ON p.id = rr.product_id
      JOIN reservation_options ro ON ro.reservation_id = rr.id AND ro.qty > 0
      JOIN product_option_links pol
        ON pol.product_id = COALESCE(p.parent_product_id, p.id) AND pol.option_product_id = ro.option_product_id
       AND pol.deleted_at IS NULL AND pol.single_select
     WHERE rr.id = ANY(p_reservation_ids)
       AND rr.status::text NOT IN ('cancelled', 'expired')
     GROUP BY COALESCE(p.parent_product_id, p.id)
    HAVING COUNT(DISTINCT ro.option_product_id) > 1
  ) THEN
    RAISE EXCEPTION 'OPTION_SINGLE_SELECT: 하나만 선택할 수 있는 옵션이 두 가지 이상 담겨 있습니다.';
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION private.block_hold_for_price_mode() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.assert_single_select_options(bigint[]) FROM PUBLIC, anon, authenticated;
