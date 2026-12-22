-- 007: 콘솔 조치 — 키트 생성기가 원본 #928 에서 옮긴 파일(본문 그대로).
--
--   1) security_ip_controls — 접속지 조치(throttle: 속도만 제한 / normal: 정상으로 표시). 접속지당 유효 1건, 기간이 지나면 저절로 끝난다.
--   2) security_learning_settings.emergency_until — 비상 방어가 꺼지는 시각(최대 120분).
--   3) security_learn_models.retired_at — 되돌린(내려놓은) 학습 결과 표시.
--   4) 함수 4개 — security_ip_control_set · security_ip_control_release · security_emergency_set · security_learning_rollback.
--   서버(service_role) 전용.
--
-- 적용 순서: 006 다음(스테이징 먼저). 007 없이 코드만 올려도 오류는 나지 않는다(조치 없음·비상 방어 꺼짐으로 돌고, 콘솔의 새 버튼은 숨는다).
-- 롤백: sql-tools/rollback.sql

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
