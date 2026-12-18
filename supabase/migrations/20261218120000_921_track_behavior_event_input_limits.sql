-- 921: 행동 기록 저장(track_behavior_event)에 입력 검증 + 접속당 분당 횟수 제한 (2026-12-18, Stephen 승인)
--
-- 배경: 이 함수는 로그인 없이도 호출할 수 있다(방문자 행동 기록이 목적). #918 로 사용자 번호 위조는 막았지만, 종류·길이·크기·횟수 제한이 없어
--   반복 호출로 표를 부풀리거나 가짜 pageview·click 으로 인기 상품·방문 통계를 왜곡할 수 있었다(정보 유출은 아님 — 읽기는 CMS 직원만 가능).
-- 변경(저장 조건만 추가, 시그니처·반환형·실행 권한·검색 경로·표·정책은 그대로):
--   1) 입력 검증: 종류는 클라이언트가 쓰는 8종만, 접속 번호는 1~64자, 기기는 NULL/'pc'/'mobile', 부가정보는 NULL 또는 객체이면서 2048바이트 이하.
--      위반하면 저장하지 않고 NULL 을 돌려준다(오류를 내지 않아 화면 흐름에 영향 없음 — 클라이언트는 어차피 결과를 쓰지 않는다).
--      경로는 500자, 이전 주소는 2000자로 잘라 저장한다(실제 이전 주소가 최대 1,160자라 거부하지 않는다).
--   2) 접속당 분당 60건 초과 시 저장하지 않고 NULL. (정상 사용은 접속당 하루 최대 44건 — 2026-12-18 Production 실측. idx_ube_session 사용)
-- 한계: 접속 번호를 계속 바꾸는 공격은 2번으로 못 막는다(접속지 기준 제한은 별도 결정). 보안봇의 표 쓰기량 급증 경고가 그 규모를 잡는다.
-- 적용 순서: Stage → Production. 코드 변경 없음(DB만).
-- ROLLBACK: #918 의 CREATE OR REPLACE FUNCTION 본문으로 되돌린다.

CREATE OR REPLACE FUNCTION public.track_behavior_event(p_user_id uuid, p_session_id text, p_event_type character varying, p_event_data jsonb DEFAULT NULL::jsonb, p_page_path text DEFAULT NULL::text, p_device_type character varying DEFAULT NULL::character varying, p_referrer text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_id UUID;
BEGIN
  -- 입력 검증 — 위반 시 저장하지 않고 조용히 건너뛴다
  IF p_event_type IS NULL OR p_event_type NOT IN ('pageview', 'click', 'search', 'wishlist', 'cart_add', 'purchase', 'coupon_use', 'review') THEN
    RETURN NULL;
  END IF;
  IF p_session_id IS NULL OR length(p_session_id) < 1 OR length(p_session_id) > 64 THEN
    RETURN NULL;
  END IF;
  IF p_device_type IS NOT NULL AND p_device_type NOT IN ('pc', 'mobile') THEN
    RETURN NULL;
  END IF;
  IF p_event_data IS NOT NULL AND (jsonb_typeof(p_event_data) <> 'object' OR octet_length(p_event_data::text) > 2048) THEN
    RETURN NULL;
  END IF;

  -- 접속당 분당 60건 초과 방지
  IF (SELECT count(*) FROM user_behavior_events WHERE session_id = p_session_id AND created_at > now() - interval '1 minute') >= 60 THEN
    RETURN NULL;
  END IF;

  -- p_user_id 는 쓰지 않는다 — 호출자가 보낸 번호를 믿지 않고 로그인 번호만 저장한다(#918)
  INSERT INTO user_behavior_events (
    user_id, session_id, event_type, event_data, page_path, device_type, referrer
  ) VALUES (
    auth.uid(), p_session_id, p_event_type, p_event_data, left(p_page_path, 500), p_device_type, left(p_referrer, 2000)
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$function$;
