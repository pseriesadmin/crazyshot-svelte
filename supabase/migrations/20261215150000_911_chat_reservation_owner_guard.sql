-- 911: 상담 대화에는 그 고객 본인의 예약만 연결된다 + 대여 횟수 조회는 로그인 전용 (2026-12-15, Stephen 지시 — 고객·대여주문 정보 유출 방어)
-- 결함: 로그인한 계정(비회원 상담용 익명 계정 포함)이 자기 대화를 만들면서 예약번호 칸에 남의 번호를 넣을 수 있었고,
--       예약 카드 기능이 그 값을 믿고 예약코드·상품명·대여기간을 보여줬다(번호가 순번이라 차례로 긁을 수 있음).
-- 변경 ①: 예약 주인과 대화 주인이 다르면 예약번호만 비운다. 거절하지 않으므로 상담은 그대로 열린다.
-- 변경 ②: get_user_rental_stats 는 로그인이 없으면 본인 확인을 건너뛰었다 — 로그인 없는 호출을 막는다(화면은 마이페이지뿐, 로그인 필수).

CREATE OR REPLACE FUNCTION public.guard_chat_session_reservation_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.context_reservation_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.rental_reservations r WHERE r.id = NEW.context_reservation_id AND r.user_id = NEW.user_id) THEN
    NEW.context_reservation_id := NULL;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.guard_chat_session_reservation_owner() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_chat_session_reservation_owner
  BEFORE INSERT OR UPDATE OF context_reservation_id, user_id ON public.chat_sessions
  FOR EACH ROW EXECUTE FUNCTION public.guard_chat_session_reservation_owner();

REVOKE ALL ON FUNCTION public.get_user_rental_stats(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_user_rental_stats(uuid) TO authenticated, service_role;

-- 되돌리기: ALTER TABLE public.chat_sessions DISABLE TRIGGER trg_chat_session_reservation_owner; GRANT EXECUTE ON FUNCTION public.get_user_rental_stats(uuid) TO anon;
