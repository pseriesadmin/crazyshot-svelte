-- Migration 864: 반납 방법만 바꾸는 서버 전용 함수 (채팅·마이페이지 '반납 방법 변경')
--
-- 865 가 신청 후 예약의 수령·반납 변경을 막기 전에, 정당한 '반납 방법 변경' 통로를 따로 만든다.
--   · private.apply_reservation_shipment_method: 현행 set_reservation_shipment_method(12 인자) 라이브 정의를
--     그대로 옮기되 auth.uid() 대신 넘겨받은 사용자 id 를 쓴다. 휴무일 연장·재고 겹침 검사가 두 통로에서 같다.
--   · change_reservation_return_method: service_role 전용. 반납 방법만 바꾸고 시각·수령 지점은 유지한다.
-- 이 파일만으로는 기존 동작이 바뀌지 않는다. 적용 순서: 864 → 서버 코드 배포 → 865.
--
-- public-callable: set_reservation_shipment_method — 이 파일은 이 함수를 재정의하지 않는다(아래 치환용 문자열에 이름만 나온다. 권한 변경 없음)

DO $do$
DECLARE
  v_def  text;
  v_new  text;
  v_head text := 'CREATE OR REPLACE FUNCTION public.set_reservation_shipment_method(';
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'private' AND p.proname = 'apply_reservation_shipment_method') THEN
    RAISE NOTICE '이미 있음 — 건너뜀';
    RETURN;
  END IF;

  SELECT pg_get_functiondef(p.oid) INTO v_def
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'set_reservation_shipment_method' AND p.pronargs = 12;

  IF v_def IS NULL
     OR position(v_head IN v_def) = 0
     OR position(E' SECURITY DEFINER\n' IN v_def) = 0
     OR (length(v_def) - length(replace(v_def, 'auth.uid()', ''))) / length('auth.uid()') <> 2
     OR position('compute_holiday_extended_period' IN v_def) = 0 THEN
    RAISE EXCEPTION '앵커를 찾지 못했습니다 — 라이브 정의가 예상과 다릅니다';
  END IF;

  v_new := replace(v_def, v_head, 'CREATE OR REPLACE FUNCTION private.apply_reservation_shipment_method(p_user_id uuid, ');
  v_new := replace(v_new, E' SECURITY DEFINER\n', '');
  v_new := replace(v_new, 'auth.uid()', 'p_user_id');
  EXECUTE v_new;
END
$do$;

REVOKE ALL ON FUNCTION private.apply_reservation_shipment_method(uuid, bigint, text, text, text, text, text, text, text, text, uuid, uuid, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.change_reservation_return_method(
  p_user_id        uuid,
  p_reservation_id bigint,
  p_return_method  text
)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
DECLARE
  r RECORD;
BEGIN
  IF NULLIF(btrim(COALESCE(p_return_method, '')), '') IS NULL THEN
    RAISE EXCEPTION 'RETURN_METHOD_REQUIRED: 반납 방법을 선택해 주세요.';
  END IF;

  SELECT status, pickup_method, return_method, pickup_time, return_time, pickup_point_id, return_point_id
    INTO r
    FROM rental_reservations
   WHERE id = p_reservation_id AND user_id = p_user_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RESERVATION_NOT_FOUND: 예약을 찾을 수 없습니다.';
  END IF;

  IF r.status NOT IN ('hold', 'pending', 'confirmed', 'shipped') THEN
    RAISE EXCEPTION 'RETURN_METHOD_LOCKED: 반납 방법을 변경할 수 없는 상태입니다.';
  END IF;

  PERFORM private.apply_reservation_shipment_method(
    p_user_id         => p_user_id,
    p_reservation_id  => p_reservation_id,
    p_pickup_method   => COALESCE(r.pickup_method, 'visit'),
    p_return_method   => p_return_method,
    p_pickup_time     => r.pickup_time,
    p_return_time     => r.return_time,
    p_pickup_point_id => r.pickup_point_id,
    -- 반납 지점은 방법이 그대로일 때만 유지한다(다른 방법의 지점은 의미가 없다)
    p_return_point_id => CASE WHEN p_return_method IS NOT DISTINCT FROM r.return_method THEN r.return_point_id END
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.change_reservation_return_method(uuid, bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.change_reservation_return_method(uuid, bigint, text) TO service_role;
