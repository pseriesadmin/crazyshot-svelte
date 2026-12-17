-- 918: 행동 기록은 로그인한 본인 번호로만 저장한다 (2026-12-17, Stephen 승인)
--  지금까지 track_behavior_event 는 호출자가 보낸 사용자 번호(p_user_id)를 그대로 저장했다. 이 함수는 실행 권한이 있는 방문자도 호출할 수 있고,
--  표의 본인 확인 규칙(ube_user_insert)은 이 함수 경로에는 적용되지 않아(함수 소유자가 표 소유자라 건너뜀) 다른 사람 번호로 가짜 기록을 만들 수 있었다.
--  이 기록은 장바구니 이탈 쿠폰·포인트(execute_marketing_rules)와 고객 구분(refresh_user_segments)에 쓰인다.
--  고친 것: 저장하는 사용자 번호를 호출자의 로그인 번호(auth.uid())로 정한다. 로그인하지 않았으면 비워 둔다. 받는 값 p_user_id 는 형태 호환을 위해 남기되 쓰지 않는다.
--  호출 방법·반환값·실행 권한은 그대로다(화면은 이미 로그인 세션의 번호를 보내므로 정상 사용자는 달라지는 것이 없다). 코드 배포와 순서 무관.
--  함께: 실행 위치를 public, pg_temp 로 고정한다(함수가 쓰는 표는 모두 public).

CREATE OR REPLACE FUNCTION public.track_behavior_event(p_user_id uuid, p_session_id text, p_event_type character varying, p_event_data jsonb DEFAULT NULL::jsonb, p_page_path text DEFAULT NULL::text, p_device_type character varying DEFAULT NULL::character varying, p_referrer text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_id UUID;
BEGIN
  -- p_user_id 는 쓰지 않는다 — 호출자가 보낸 번호를 믿지 않고 로그인 번호만 저장한다
  INSERT INTO user_behavior_events (
    user_id, session_id, event_type, event_data, page_path, device_type, referrer
  ) VALUES (
    auth.uid(), p_session_id, p_event_type, p_event_data, p_page_path, p_device_type, p_referrer
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$function$;
