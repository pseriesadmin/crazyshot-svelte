-- Migration 928: 보안 관제 콘솔 조치 — 접속지별 조치(속도 제한 · 정상으로 표시) · 비상 방어 · 이전 학습으로 되돌리기 (2026-12-22, Stephen 지시 "나머지도 구현")
--
-- 내용:
--   1) security_ip_controls — 관리자가 접속지 한 곳에 건 조치. throttle(속도만 제한) · normal(정상으로 표시).
--        한 접속지에 유효한 조치는 1건(새로 걸면 이전 것은 해제 처리). 기간이 지나면 저절로 끝난다.
--        normal 은 학습 대응(속도 제한·학습 차단)에서 빼고, 매일 학습에서 '정상'으로 반영한다. 규칙 탐지·점수 합계 자동 차단은 그대로 받는다.
--   2) security_learning_settings.emergency_until / emergency_by — 비상 방어가 켜져 있는 시각(최대 120분). 지나면 저절로 꺼진다.
--   3) security_learn_models.retired_at / retired_by — 되돌린(쓰지 않는) 학습 결과 표시. 줄은 지우지 않는다.
--   4) 서버 전용 함수
--        security_ip_control_set(ip, kind, minutes, reason, by) · security_ip_control_release(ip, by)
--        security_emergency_set(minutes, by)      — 0 이면 끈다
--        security_learning_rollback(by)           — 가장 최근 학습 결과를 내려놓고(그 앞의 결과가 있을 때만) 대응 단계를 '관찰만'으로 내린다
--   서버(service_role) 전용 — RLS 켜고 정책 0건, anon·authenticated·PUBLIC 권한 없음. 기존 함수 본문은 바꾸지 않는다.
--
-- 적용 순서: #927 다음. crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh) → 코드 배포.
--   코드가 먼저 배포돼도 서비스는 영향받지 않는다(새 표·칸을 읽지 못하면 조치 없음·비상 방어 꺼짐으로 동작하고, 콘솔의 새 버튼은 숨는다).
-- 롤백(별도 마이그레이션): DROP FUNCTION public.security_learning_rollback(uuid), public.security_emergency_set(integer, uuid),
--   public.security_ip_control_release(text, uuid), public.security_ip_control_set(text, text, integer, text, uuid);
--   ALTER TABLE public.security_learn_models DROP COLUMN retired_at, DROP COLUMN retired_by;
--   ALTER TABLE public.security_learning_settings DROP COLUMN emergency_until, DROP COLUMN emergency_by;
--   DROP TABLE public.security_ip_controls;

CREATE TABLE IF NOT EXISTS public.security_ip_controls (
  id          bigserial PRIMARY KEY,
  ip_address  text NOT NULL CHECK (char_length(ip_address) BETWEEN 2 AND 64),
  kind        text NOT NULL CHECK (kind IN ('throttle', 'normal')),
  reason      text CHECK (reason IS NULL OR char_length(reason) <= 200),
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  expires_at  timestamptz NOT NULL,
  released_at timestamptz,
  released_by uuid
);
CREATE UNIQUE INDEX IF NOT EXISTS security_ip_controls_active_idx ON public.security_ip_controls (ip_address) WHERE released_at IS NULL;
CREATE INDEX IF NOT EXISTS security_ip_controls_created_idx ON public.security_ip_controls (created_at DESC);

ALTER TABLE public.security_ip_controls ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.security_ip_controls FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.security_ip_controls TO service_role;
REVOKE ALL ON SEQUENCE public.security_ip_controls_id_seq FROM PUBLIC, anon, authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.security_ip_controls_id_seq TO service_role;

ALTER TABLE public.security_learning_settings
  ADD COLUMN IF NOT EXISTS emergency_until timestamptz,
  ADD COLUMN IF NOT EXISTS emergency_by    uuid;

ALTER TABLE public.security_learn_models
  ADD COLUMN IF NOT EXISTS retired_at timestamptz,
  ADD COLUMN IF NOT EXISTS retired_by uuid;

-- 접속지 조치 걸기 — 돌려주는 값은 끝나는 시각. 같은 접속지의 유효한 조치는 먼저 해제 처리한다(한 곳에 1건).
CREATE OR REPLACE FUNCTION public.security_ip_control_set(p_ip text, p_kind text, p_minutes integer, p_reason text DEFAULT NULL, p_by uuid DEFAULT NULL) RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_ip text := btrim(COALESCE(p_ip, ''));
  v_until timestamptz;
BEGIN
  IF char_length(v_ip) < 2 OR char_length(v_ip) > 64 THEN
    RAISE EXCEPTION 'INVALID_IP';
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('throttle', 'normal') THEN
    RAISE EXCEPTION 'INVALID_KIND';
  END IF;
  IF p_minutes IS NULL OR p_minutes < 1 OR p_minutes > 43200 THEN
    RAISE EXCEPTION 'INVALID_MINUTES';
  END IF;
  IF p_by IS NULL THEN
    RAISE EXCEPTION 'ACTOR_REQUIRED';
  END IF;
  -- 같은 접속지에 동시에 걸어도 한 건만 남게 접속지 단위로 줄을 세운다
  PERFORM pg_advisory_xact_lock(hashtext('security_ip_control:' || v_ip));
  UPDATE public.security_ip_controls SET released_at = now(), released_by = p_by WHERE ip_address = v_ip AND released_at IS NULL;
  v_until := now() + make_interval(mins => p_minutes);
  INSERT INTO public.security_ip_controls (ip_address, kind, reason, created_by, expires_at)
  VALUES (v_ip, p_kind, NULLIF(left(btrim(COALESCE(p_reason, '')), 200), ''), p_by, v_until);
  -- 끝난 지 90일 넘은 줄은 치운다
  DELETE FROM public.security_ip_controls WHERE COALESCE(released_at, expires_at) < now() - interval '90 days';
  RETURN v_until;
END;
$function$;

-- 접속지 조치 해제 — 돌려주는 값은 해제한 건수(이미 끝난 조치는 세지 않는다)
CREATE OR REPLACE FUNCTION public.security_ip_control_release(p_ip text, p_by uuid DEFAULT NULL) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_n integer := 0;
BEGIN
  IF p_by IS NULL THEN
    RAISE EXCEPTION 'ACTOR_REQUIRED';
  END IF;
  UPDATE public.security_ip_controls SET released_at = now(), released_by = p_by
   WHERE ip_address = btrim(COALESCE(p_ip, '')) AND released_at IS NULL AND expires_at > now();
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$function$;

-- 비상 방어 켜기·끄기 — p_minutes 0 이면 끈다. 돌려주는 값은 꺼지는 시각(껐으면 NULL)
CREATE OR REPLACE FUNCTION public.security_emergency_set(p_minutes integer, p_by uuid) RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_until timestamptz;
BEGIN
  IF p_by IS NULL THEN
    RAISE EXCEPTION 'ACTOR_REQUIRED';
  END IF;
  IF p_minutes IS NULL OR p_minutes < 0 OR p_minutes > 120 THEN
    RAISE EXCEPTION 'INVALID_MINUTES';
  END IF;
  v_until := CASE WHEN p_minutes = 0 THEN NULL ELSE now() + make_interval(mins => p_minutes) END;
  UPDATE public.security_learning_settings SET emergency_until = v_until, emergency_by = p_by, updated_at = now(), updated_by = p_by WHERE id = 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SETTINGS_MISSING';
  END IF;
  RETURN v_until;
END;
$function$;

-- 이전 학습으로 되돌리기 — 쓰고 있는 가장 최근 학습 결과를 내려놓는다. 그 앞에 쓸 결과가 없으면 거절. 돌려주는 값은 내려놓은 날짜.
CREATE OR REPLACE FUNCTION public.security_learning_rollback(p_by uuid) RETURNS date
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_day date;
BEGIN
  IF p_by IS NULL THEN
    RAISE EXCEPTION 'ACTOR_REQUIRED';
  END IF;
  -- 설정 줄을 잠가 동시에 두 번 되돌리지 않게 한다
  PERFORM 1 FROM public.security_learning_settings WHERE id = 1 FOR UPDATE;
  SELECT day INTO v_day FROM public.security_learn_models
   WHERE retired_at IS NULL AND (status = 'trained' OR behavior_status = 'trained')
   ORDER BY day DESC LIMIT 1;
  IF v_day IS NULL THEN
    RAISE EXCEPTION 'NO_MODEL';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.security_learn_models
     WHERE retired_at IS NULL AND day < v_day AND (status = 'trained' OR behavior_status = 'trained')
  ) THEN
    RAISE EXCEPTION 'NO_PREVIOUS';
  END IF;
  UPDATE public.security_learn_models SET retired_at = now(), retired_by = p_by WHERE day = v_day;
  -- 배운 것이 틀렸다고 본 것이므로 대응은 '관찰만'으로 내린다(다시 올리는 것은 매일 학습의 판단 — 7일 뒤부터)
  PERFORM public.security_learning_set_mode('observe', 'rollback', p_by, false);
  RETURN v_day;
END;
$function$;

REVOKE ALL ON FUNCTION public.security_ip_control_set(text, text, integer, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_ip_control_release(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_emergency_set(integer, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_learning_rollback(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.security_ip_control_set(text, text, integer, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_ip_control_release(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_emergency_set(integer, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_learning_rollback(uuid) TO service_role;
