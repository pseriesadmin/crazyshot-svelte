-- Migration #935: 보안 관제 자가 고도화 1단계 — 필터 칩 저장소 (2026-12-23, Stephen 지시 "1단계 진행" · "설계대로 시작")
--
-- 배경: 탐지 규칙이 코드에 고정돼 있어 새 규칙마다 코딩·배포가 필요했다. 규칙을 DB 에 저장되는 '필터 칩'으로 두어
--       배포 없이 등록·시험·적용·폐기할 토대를 만든다(자동 생성·자동 적용·관제 화면은 이후 단계 — 이 마이그레이션은 저장소만).
--
-- 내용:
--   1) security_filter_chips — 칩 한 줄 = 작은 규칙 하나. cond(jsonb)는 정해진 재료의 조합만 담는다(정규식·임의 코드 없음):
--        pathExact · pathPrefix · pathSegment · uaIncludes · method · browserMarks('present'|'absent') · rate{count, windowSec}
--        status: shadow(시험 — 걸린 횟수만 기록) · active(적용) · off(꺼짐).  action: score(위험 점수 더하기, 0~30) · throttle(속도 제한).
--        칩으로 직접 차단하지 않는다 — 차단은 기존 점수 합계·승인 경로만. 형식은 서버 코드(guard/chips.ts parseChip)가 다시 검증한다(이중 구현 — 함께 바꾼다).
--   2) security_chip_stats — 칩·날짜별 성적(걸린 횟수 · 보호 대상이 걸린 횟수).  security_chip_visitors — 칩·날짜별로 걸린 방문자(접속지 해시, 원문 없음).
--   3) security_learning_settings.chips_enabled — 칩 전체 스위치(끄면 서버가 칩을 싣지 않는다).
--   4) 서버 전용 함수
--        security_chip_create(cond, action, score, category, source, note, by) → uuid   — 항상 '시험' 상태로 만든다
--        security_chip_set_status(id, status, by) → text                               — 적용(active)은 사람(by)이 있어야 하고 동시 50개까지
--        security_chip_stats_merge(rows) → integer                                     — 여러 서버가 보낸 증가분을 더한다
--        security_chip_cleanup(days) → integer                                         — 오래된 성적·방문자 줄 정리(기본 30일)
--   서버(service_role) 전용 — RLS 켜고 정책 0건, anon·authenticated·PUBLIC 권한 없음(새 테이블 GRANT 규칙).
--   기존 표·함수 본문은 바꾸지 않는다(설정 표에 칸 하나만 추가).
--
-- 영향: 적용 직후 칩은 0개 — 서비스 동작은 달라지지 않는다.
-- 적용 순서: crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh). 코드 배포와 순서 무관 —
--   새 코드는 이 표·칸을 읽지 못하면 칩 없이 동작하고, 옛 코드는 이 표를 쓰지 않는다.
-- 재실행 안전: 표·칸은 IF NOT EXISTS, 함수는 CREATE OR REPLACE.
-- 롤백(별도 마이그레이션): DROP FUNCTION public.security_chip_cleanup(integer), public.security_chip_stats_merge(jsonb),
--   public.security_chip_set_status(uuid, text, uuid), public.security_chip_create(jsonb, text, integer, text, text, text, uuid);
--   DROP TABLE public.security_chip_visitors, public.security_chip_stats, public.security_filter_chips;
--   ALTER TABLE public.security_learning_settings DROP COLUMN chips_enabled;

CREATE TABLE IF NOT EXISTS public.security_filter_chips (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status            text NOT NULL DEFAULT 'shadow' CHECK (status IN ('shadow', 'active', 'off')),
  action            text NOT NULL DEFAULT 'score' CHECK (action IN ('score', 'throttle')),
  score             integer NOT NULL DEFAULT 0 CHECK (score BETWEEN 0 AND 30),
  category          text NOT NULL DEFAULT 'abuse' CHECK (category IN ('probe', 'scanner', 'ai_agent', 'injection', 'login_attack', 'prompt_injection', 'abuse')),
  cond              jsonb NOT NULL CHECK (jsonb_typeof(cond) = 'object' AND char_length(cond::text) <= 1000),
  source            text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'auto')),
  note              text CHECK (note IS NULL OR char_length(note) <= 200),
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  status_changed_at timestamptz NOT NULL DEFAULT now(),
  status_changed_by uuid
);
CREATE INDEX IF NOT EXISTS security_filter_chips_live_idx ON public.security_filter_chips (status, created_at DESC) WHERE status <> 'off';

CREATE TABLE IF NOT EXISTS public.security_chip_stats (
  chip_id      uuid NOT NULL REFERENCES public.security_filter_chips(id) ON DELETE CASCADE,
  day          date NOT NULL,
  hits         bigint NOT NULL DEFAULT 0 CHECK (hits >= 0),
  guarded_hits bigint NOT NULL DEFAULT 0 CHECK (guarded_hits >= 0),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (chip_id, day)
);
CREATE INDEX IF NOT EXISTS security_chip_stats_day_idx ON public.security_chip_stats (day);

CREATE TABLE IF NOT EXISTS public.security_chip_visitors (
  chip_id      uuid NOT NULL REFERENCES public.security_filter_chips(id) ON DELETE CASCADE,
  day          date NOT NULL,
  visitor_hash text NOT NULL CHECK (visitor_hash ~ '^[0-9a-f]{32}$'),
  PRIMARY KEY (chip_id, day, visitor_hash)
);
CREATE INDEX IF NOT EXISTS security_chip_visitors_day_idx ON public.security_chip_visitors (day);

ALTER TABLE public.security_filter_chips ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_chip_stats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_chip_visitors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.security_filter_chips, public.security_chip_stats, public.security_chip_visitors FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.security_filter_chips, public.security_chip_stats, public.security_chip_visitors TO service_role;

ALTER TABLE public.security_learning_settings
  ADD COLUMN IF NOT EXISTS chips_enabled boolean NOT NULL DEFAULT true;

-- 칩 등록 — 항상 '시험' 상태로 만든다. 형식이 틀리면 거절(서버 코드 parseChip 과 같은 뜻의 검사).
CREATE OR REPLACE FUNCTION public.security_chip_create(
  p_cond jsonb, p_action text DEFAULT 'score', p_score integer DEFAULT 0, p_category text DEFAULT 'abuse',
  p_source text DEFAULT 'manual', p_note text DEFAULT NULL, p_by uuid DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_id uuid;
  v_key text;
  v_val text;
  v_rate jsonb;
BEGIN
  IF p_source IS NULL OR p_source NOT IN ('manual', 'auto') THEN
    RAISE EXCEPTION 'INVALID_SOURCE';
  END IF;
  -- 사람이 등록하는 칩은 누가 했는지 남긴다(자동 생성 칩은 등록자 없음)
  IF p_source = 'manual' AND p_by IS NULL THEN
    RAISE EXCEPTION 'ACTOR_REQUIRED';
  END IF;
  IF p_action IS NULL OR p_action NOT IN ('score', 'throttle') THEN
    RAISE EXCEPTION 'INVALID_ACTION';
  END IF;
  IF p_score IS NULL OR p_score < 0 OR p_score > 30 THEN
    RAISE EXCEPTION 'INVALID_SCORE';
  END IF;
  IF p_category IS NULL OR p_category NOT IN ('probe', 'scanner', 'ai_agent', 'injection', 'login_attack', 'prompt_injection', 'abuse') THEN
    RAISE EXCEPTION 'INVALID_CATEGORY';
  END IF;
  IF p_cond IS NULL OR jsonb_typeof(p_cond) <> 'object' OR char_length(p_cond::text) > 1000 THEN
    RAISE EXCEPTION 'INVALID_COND';
  END IF;
  FOR v_key IN SELECT jsonb_object_keys(p_cond) LOOP
    IF v_key NOT IN ('pathExact', 'pathPrefix', 'pathSegment', 'uaIncludes', 'method', 'browserMarks', 'rate') THEN
      RAISE EXCEPTION 'INVALID_COND';
    END IF;
  END LOOP;
  -- 주소나 기기 정보 조건이 하나는 있어야 한다 — 없으면 모든 요청에 걸린다
  IF NOT (p_cond ?| ARRAY['pathExact', 'pathPrefix', 'pathSegment', 'uaIncludes']) THEN
    RAISE EXCEPTION 'COND_TOO_BROAD';
  END IF;
  FOREACH v_key IN ARRAY ARRAY['pathExact', 'pathPrefix'] LOOP
    IF p_cond ? v_key THEN
      IF jsonb_typeof(p_cond -> v_key) <> 'string' THEN RAISE EXCEPTION 'INVALID_COND'; END IF;
      v_val := regexp_replace(lower(btrim(p_cond ->> v_key)), '/+$', '');
      IF left(v_val, 1) <> '/' OR char_length(v_val) < 3 OR char_length(v_val) > 200 OR v_val !~ '^[\x21-\x7e]+$' OR position('//' in v_val) > 0 THEN
        RAISE EXCEPTION 'COND_TOO_BROAD';
      END IF;
    END IF;
  END LOOP;
  IF p_cond ? 'pathSegment' THEN
    IF jsonb_typeof(p_cond -> 'pathSegment') <> 'string' THEN RAISE EXCEPTION 'INVALID_COND'; END IF;
    v_val := lower(btrim(p_cond ->> 'pathSegment'));
    IF char_length(v_val) < 2 OR char_length(v_val) > 200 OR v_val !~ '^[\x21-\x7e]+$' OR position('/' in v_val) > 0 THEN
      RAISE EXCEPTION 'COND_TOO_BROAD';
    END IF;
  END IF;
  IF p_cond ? 'uaIncludes' THEN
    IF jsonb_typeof(p_cond -> 'uaIncludes') <> 'string' THEN RAISE EXCEPTION 'INVALID_COND'; END IF;
    v_val := lower(btrim(p_cond ->> 'uaIncludes'));
    IF char_length(v_val) < 3 OR char_length(v_val) > 100 OR v_val !~ '^[\x20-\x7e]+$'
       OR v_val IN ('mozilla', 'chrome', 'safari', 'applewebkit', 'webkit', 'gecko', 'khtml', 'firefox', 'edg', 'edge', 'opera', 'iphone', 'ipad', 'android', 'windows',
                    'macintosh', 'mac os', 'linux', 'mobile', 'like', 'version', 'x11', 'win64', 'x64', 'intel', 'samsung', 'naver', 'kakaotalk', 'whale') THEN
      RAISE EXCEPTION 'COND_TOO_BROAD';
    END IF;
  END IF;
  IF p_cond ? 'method' AND (jsonb_typeof(p_cond -> 'method') <> 'string' OR upper(btrim(p_cond ->> 'method')) NOT IN ('GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS')) THEN
    RAISE EXCEPTION 'INVALID_COND';
  END IF;
  IF p_cond ? 'browserMarks' AND (jsonb_typeof(p_cond -> 'browserMarks') <> 'string' OR p_cond ->> 'browserMarks' NOT IN ('present', 'absent')) THEN
    RAISE EXCEPTION 'INVALID_COND';
  END IF;
  IF p_cond ? 'rate' THEN
    v_rate := p_cond -> 'rate';
    IF jsonb_typeof(v_rate) <> 'object' OR jsonb_typeof(v_rate -> 'count') IS DISTINCT FROM 'number' OR jsonb_typeof(v_rate -> 'windowSec') IS DISTINCT FROM 'number'
       OR (SELECT count(*) FROM jsonb_object_keys(v_rate)) <> 2
       OR (v_rate ->> 'count') !~ '^\d{1,5}$' OR (v_rate ->> 'windowSec') !~ '^\d{1,4}$'
       OR (v_rate ->> 'count')::integer NOT BETWEEN 2 AND 10000 OR (v_rate ->> 'windowSec')::integer NOT BETWEEN 1 AND 3600 THEN
      RAISE EXCEPTION 'INVALID_COND';
    END IF;
  END IF;
  -- 살아 있는(시험·적용) 칩은 서버가 한 번에 싣는 수(100)까지만
  PERFORM pg_advisory_xact_lock(hashtext('security_filter_chips'));
  IF (SELECT count(*) FROM public.security_filter_chips WHERE status <> 'off') >= 100 THEN
    RAISE EXCEPTION 'CHIP_LIMIT';
  END IF;
  INSERT INTO public.security_filter_chips (status, action, score, category, cond, source, note, created_by, status_changed_by)
  VALUES ('shadow', p_action, p_score, p_category, p_cond, p_source, NULLIF(left(btrim(COALESCE(p_note, '')), 200), ''), p_by, p_by)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$function$;

-- 칩 상태 바꾸기 — 돌려주는 값은 바뀐 뒤의 상태. 적용(active)은 사람(p_by)이 있어야 하고 동시에 50개까지.
CREATE OR REPLACE FUNCTION public.security_chip_set_status(p_id uuid, p_status text, p_by uuid DEFAULT NULL) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_now text;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('shadow', 'active', 'off') THEN
    RAISE EXCEPTION 'INVALID_STATUS';
  END IF;
  IF p_status = 'active' AND p_by IS NULL THEN
    RAISE EXCEPTION 'ACTOR_REQUIRED';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('security_filter_chips'));
  SELECT status INTO v_now FROM public.security_filter_chips WHERE id = p_id FOR UPDATE;
  IF v_now IS NULL THEN
    RAISE EXCEPTION 'CHIP_NOT_FOUND';
  END IF;
  IF v_now = p_status THEN
    RETURN v_now;
  END IF;
  IF p_status = 'active' AND (SELECT count(*) FROM public.security_filter_chips WHERE status = 'active') >= 50 THEN
    RAISE EXCEPTION 'ACTIVE_LIMIT';
  END IF;
  IF v_now = 'off' AND (SELECT count(*) FROM public.security_filter_chips WHERE status <> 'off') >= 100 THEN
    RAISE EXCEPTION 'CHIP_LIMIT';
  END IF;
  UPDATE public.security_filter_chips SET status = p_status, status_changed_at = now(), status_changed_by = p_by WHERE id = p_id;
  RETURN p_status;
END;
$function$;

-- 성적 합산 — 여러 서버가 1분마다 보내는 증가분을 더한다. 모양이 틀린 줄·없는 칩·날짜가 어긋난 줄은 건너뛴다. 돌려주는 값은 반영한 줄 수.
CREATE OR REPLACE FUNCTION public.security_chip_stats_merge(p_rows jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_n integer := 0;
BEGIN
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) > 400 THEN
    RAISE EXCEPTION 'INVALID_ROWS';
  END IF;
  WITH src AS (
    SELECT (r ->> 'chip_id') AS chip_txt, (r ->> 'day') AS day_txt, (r ->> 'hits') AS hits_txt, (r ->> 'guarded_hits') AS guarded_txt, r -> 'visitors' AS visitors
    FROM jsonb_array_elements(p_rows) AS r
    WHERE jsonb_typeof(r) = 'object'
  ), ok AS (
    SELECT chip_txt::uuid AS chip_id, day_txt::date AS day, hits_txt::bigint AS hits, guarded_txt::bigint AS guarded, visitors
    FROM src
    WHERE chip_txt ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      AND day_txt ~ '^\d{4}-\d{2}-\d{2}$' AND hits_txt ~ '^\d{1,7}$' AND guarded_txt ~ '^\d{1,7}$'
  ), live AS (
    SELECT o.chip_id, o.day, sum(o.hits)::bigint AS hits, sum(LEAST(o.guarded, o.hits))::bigint AS guarded
    FROM ok o JOIN public.security_filter_chips c ON c.id = o.chip_id
    WHERE o.day BETWEEN (now() AT TIME ZONE 'utc')::date - 1 AND (now() AT TIME ZONE 'utc')::date + 1
    GROUP BY o.chip_id, o.day
  ), put AS (
    INSERT INTO public.security_chip_stats AS s (chip_id, day, hits, guarded_hits)
    SELECT chip_id, day, hits, guarded FROM live
    ON CONFLICT (chip_id, day) DO UPDATE SET hits = s.hits + EXCLUDED.hits, guarded_hits = s.guarded_hits + EXCLUDED.guarded_hits, updated_at = now()
    RETURNING 1
  ), seen AS (
    INSERT INTO public.security_chip_visitors (chip_id, day, visitor_hash)
    SELECT DISTINCT o.chip_id, o.day, v.h
    FROM ok o JOIN live l ON l.chip_id = o.chip_id AND l.day = o.day
    CROSS JOIN LATERAL (
      SELECT h FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(o.visitors) = 'array' THEN o.visitors ELSE '[]'::jsonb END) WITH ORDINALITY AS t(h, i)
      WHERE i <= 200 AND h ~ '^[0-9a-f]{32}$'
    ) v
    ON CONFLICT DO NOTHING
    RETURNING 1
  )
  -- 방문자 줄(seen)은 참조하지 않아도 함께 실행된다
  SELECT count(*) INTO v_n FROM put;
  RETURN v_n;
END;
$function$;

-- 오래된 성적·방문자 줄 정리(7~180일로 맞춘다, 기본 30일) + 꺼진 지 180일 넘은 칩 삭제. 돌려주는 값은 지운 줄 수.
CREATE OR REPLACE FUNCTION public.security_chip_cleanup(p_days integer DEFAULT 30) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_total integer := 0;
  v_n integer;
  v_cut date := ((now() AT TIME ZONE 'utc') - make_interval(days => GREATEST(7, LEAST(COALESCE(p_days, 30), 180))))::date;
BEGIN
  DELETE FROM public.security_chip_visitors WHERE day < v_cut;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;
  DELETE FROM public.security_chip_stats WHERE day < v_cut;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;
  DELETE FROM public.security_filter_chips WHERE status = 'off' AND status_changed_at < now() - interval '180 days';
  GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;
  RETURN v_total;
END;
$function$;

REVOKE ALL ON FUNCTION public.security_chip_create(jsonb, text, integer, text, text, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_chip_set_status(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_chip_stats_merge(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_chip_cleanup(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.security_chip_create(jsonb, text, integer, text, text, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_chip_set_status(uuid, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_chip_stats_merge(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_chip_cleanup(integer) TO service_role;
