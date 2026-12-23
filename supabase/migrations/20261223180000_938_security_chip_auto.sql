-- Migration #938: 보안 관제 자가 고도화 2~5단계 — 필터 칩 자동 생성·자동 적용·자동 폐기의 DB 토대 (2026-12-23, Stephen 지시 "모든 단계를 전부 진행")
--
-- 배경: #935 는 칩을 담는 곳과 읽는 곳만 만들었다. 이 마이그레이션은 서버가 스스로 칩을 만들고(시험 상태), 시험 성적이 좋은 속도 제한 칩만 스스로 적용하고,
--       나쁜 칩은 스스로 끄는 데 필요한 저장 공간·서버 전용 함수와, 1단계 검수가 남긴 숙제(적용 조건·기록·넓은 칩 거르기·방문자 줄 상한)를 넣는다.
--
-- 내용:
--   1) security_learning_settings.chips_auto — 자동 적용 스위치(기본 꺼짐 — 끄면 사람이 누른 것만 적용된다. 칩 자동 생성(시험 상태)과 자동 끄기는 계속 돈다).
--   2) security_chip_log — 칩의 등록·상태 변경·자동 적용·자동 끄기 기록(추가 전용. 누가·언제·왜). 칩이 지워지면(꺼진 지 180일) 그 기록도 함께 지워진다.
--   3) security_probe_paths · security_probe_visitors — 없는 주소를 두드린 기록의 날짜별 숫자 요약(자동 생성 재료).
--        주소는 앞 두 구간까지만, 번호·긴 값 구간은 빼고 남긴다. 방문자는 접속지 해시(원문 없음). 14일 보관.
--   4) 서버 전용 함수
--        security_probe_merge(rows) → integer                 — 여러 서버가 보낸 증가분을 더한다(날짜별 주소 2000개·주소별 방문자 300명까지)
--        security_chip_too_broad(id) → boolean                — 최근 이틀 방문자의 30% 넘게 걸리는 칩인가(방문자 20명 이상일 때만 판단)
--        security_chip_auto_apply(id, evidence) → text        — 자동 생성된 속도 제한 칩만, 시험 24시간·10회·3곳 이상·보호 대상 0회일 때만 적용(동시 20개까지)
--        security_chip_auto_off(id, reason) → text            — 칩 끄기(안전 차단기는 모든 칩, 그 밖의 이유는 자동 생성 칩만)
--        security_visitor_facts(hashes, since) → table        — 읽기 전용. 방문자마다 한 줄로 합친 행동 요약(물은 해시마다 정확히 한 줄)
--        security_chip_scores(since, recent, cap) → table     — 읽기 전용. 칩마다 한 줄로 합친 시험 성적과 걸린 방문자
--        security_probe_candidates(since, …) → table          — 읽기 전용. 여러 곳에서 두드린 없는 주소 후보(방문자 많은 순)
--      다시 정의(이름·인자 그대로 — 옛 코드도 그대로 동작)
--        security_chip_create      — 넓은 조건 거르기 강화(기기 정보 4자 이상·흔한 낱말 추가, 주소 구간 3자 이상) · 같은 조건의 살아 있는 칩 거절 ·
--                                    자동 생성은 하루 20개·동시 40개까지 · 등록 기록
--        security_chip_set_status  — 사람이 '적용'할 때 보호 대상이 걸린 칩·너무 넓은 칩 거절 · 상태 변경 기록
--        security_chip_stats_merge — 칩·날짜별 방문자 줄 2000개 상한
--        security_chip_cleanup     — 없는 주소 기록(14일)·칩 기록(180일) 정리 추가
--   칩으로 직접 차단하지 않는 원칙은 그대로다. 점수(가산점) 칩의 적용은 계속 사람만 할 수 있다(자동 적용은 속도 제한 칩뿐).
--   서버(service_role) 전용 — RLS 켜고 정책 0건, anon·authenticated·PUBLIC 권한 없음.
--
-- 영향: 적용 직후 칩은 그대로(Production 0개). 새 코드가 배포되기 전에는 아무것도 자동으로 만들어지지 않는다.
-- 적용 순서: crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh). #935 다음에 적용한다. 코드 배포와 순서 무관 —
--   새 코드는 이 표·칸·함수가 없으면 자동 생성·자동 적용을 건너뛰고, 옛 코드는 다시 정의한 함수를 같은 인자로 부른다.
-- 재실행 안전: 표·칸은 IF NOT EXISTS, 함수는 CREATE OR REPLACE.
-- 롤백(별도 마이그레이션): #935 본문으로 security_chip_create · security_chip_set_status · security_chip_stats_merge · security_chip_cleanup 을 되돌린 뒤
--   DROP FUNCTION public.security_probe_candidates(date, integer, integer, integer), public.security_chip_scores(date, date, integer), public.security_visitor_facts(text[], timestamptz);
--   DROP FUNCTION public.security_chip_auto_off(uuid, text), public.security_chip_auto_apply(uuid, jsonb), public.security_chip_too_broad(uuid), public.security_probe_merge(jsonb);
--   DROP TABLE public.security_probe_visitors, public.security_probe_paths, public.security_chip_log;
--   ALTER TABLE public.security_learning_settings DROP COLUMN chips_auto;

ALTER TABLE public.security_learning_settings
  ADD COLUMN IF NOT EXISTS chips_auto boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS public.security_chip_log (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  chip_id     uuid NOT NULL REFERENCES public.security_filter_chips(id) ON DELETE CASCADE,
  at          timestamptz NOT NULL DEFAULT now(),
  event       text NOT NULL CHECK (event IN ('create', 'status', 'auto_apply', 'auto_off')),
  from_status text,
  to_status   text,
  by_user     uuid,
  reason      text CHECK (reason IS NULL OR char_length(reason) <= 40),
  detail      jsonb CHECK (detail IS NULL OR char_length(detail::text) <= 1000)
);
CREATE INDEX IF NOT EXISTS security_chip_log_chip_idx ON public.security_chip_log (chip_id, at DESC);
CREATE INDEX IF NOT EXISTS security_chip_log_at_idx ON public.security_chip_log (at);

CREATE TABLE IF NOT EXISTS public.security_probe_paths (
  day        date NOT NULL,
  path_key   text NOT NULL CHECK (char_length(path_key) BETWEEN 3 AND 90 AND path_key ~ '^/[\x21-\x7e]+$'),
  depth      smallint NOT NULL CHECK (depth IN (1, 2)),
  miss       bigint NOT NULL DEFAULT 0 CHECK (miss >= 0),
  ok         bigint NOT NULL DEFAULT 0 CHECK (ok >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (day, path_key)
);

CREATE TABLE IF NOT EXISTS public.security_probe_visitors (
  day          date NOT NULL,
  path_key     text NOT NULL,
  visitor_hash text NOT NULL CHECK (visitor_hash ~ '^[0-9a-f]{32}$'),
  PRIMARY KEY (day, path_key, visitor_hash)
);

ALTER TABLE public.security_chip_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_probe_paths ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_probe_visitors ENABLE ROW LEVEL SECURITY;
-- 기본 권한이 자동으로 붙는 환경에서도 같은 결과가 되게 service_role 까지 모두 걷은 뒤 필요한 것만 준다.
REVOKE ALL ON TABLE public.security_chip_log, public.security_probe_paths, public.security_probe_visitors FROM PUBLIC, anon, authenticated, service_role;
-- 칩 기록은 서버도 읽기만 한다(쓰기는 아래 함수만 — 추가 전용). 없는 주소 요약은 읽기·지우기만(더하기는 함수만).
GRANT SELECT ON TABLE public.security_chip_log TO service_role;
GRANT SELECT, DELETE ON TABLE public.security_probe_paths, public.security_probe_visitors TO service_role;

-- 없는 주소 기록 합산 — 여러 서버가 1분마다 보내는 증가분을 더한다. 모양이 틀린 줄·날짜가 어긋난 줄은 건너뛴다. 돌려주는 값은 반영한 줄 수.
CREATE OR REPLACE FUNCTION public.security_probe_merge(p_rows jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_n integer := 0;
BEGIN
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) > 400 THEN
    RAISE EXCEPTION 'INVALID_ROWS';
  END IF;
  WITH src AS (
    SELECT (r ->> 'day') AS day_txt, (r ->> 'key') AS path_key, (r ->> 'depth') AS depth_txt, (r ->> 'miss') AS miss_txt, (r ->> 'ok') AS ok_txt, r -> 'visitors' AS visitors
    FROM jsonb_array_elements(p_rows) AS r
    WHERE jsonb_typeof(r) = 'object'
  ), ok AS (
    SELECT day_txt::date AS day, path_key, depth_txt::smallint AS depth, miss_txt::bigint AS miss, ok_txt::bigint AS ok, visitors
    FROM src
    WHERE day_txt ~ '^\d{4}-\d{2}-\d{2}$' AND depth_txt IN ('1', '2') AND miss_txt ~ '^\d{1,7}$' AND ok_txt ~ '^\d{1,7}$'
      AND char_length(path_key) BETWEEN 3 AND 90 AND path_key ~ '^/[\x21-\x7e]+$'
  ), live AS (
    SELECT o.day, o.path_key, min(o.depth)::smallint AS depth, sum(o.miss)::bigint AS miss, sum(o.ok)::bigint AS ok
    FROM ok o
    WHERE o.day BETWEEN (now() AT TIME ZONE 'utc')::date - 1 AND (now() AT TIME ZONE 'utc')::date + 1
    GROUP BY o.day, o.path_key
  ), room AS (
    -- 이미 있는 주소는 계속 더하고, 새 주소는 그날 2000개까지만 받는다(주소를 계속 바꾸는 요청이 표를 키우지 못하게)
    SELECT l.* FROM live l
    WHERE EXISTS (SELECT 1 FROM public.security_probe_paths p WHERE p.day = l.day AND p.path_key = l.path_key)
       OR (SELECT count(*) FROM public.security_probe_paths p WHERE p.day = l.day) < 2000
  ), put AS (
    INSERT INTO public.security_probe_paths AS s (day, path_key, depth, miss, ok)
    SELECT day, path_key, depth, miss, ok FROM room
    ON CONFLICT (day, path_key) DO UPDATE SET miss = s.miss + EXCLUDED.miss, ok = s.ok + EXCLUDED.ok, updated_at = now()
    RETURNING 1
  ), seen AS (
    INSERT INTO public.security_probe_visitors (day, path_key, visitor_hash)
    SELECT DISTINCT o.day, o.path_key, v.h
    FROM ok o JOIN room l ON l.day = o.day AND l.path_key = o.path_key
    CROSS JOIN LATERAL (
      SELECT h FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(o.visitors) = 'array' THEN o.visitors ELSE '[]'::jsonb END) WITH ORDINALITY AS t(h, i)
      WHERE i <= 50 AND h ~ '^[0-9a-f]{32}$'
    ) v
    WHERE (SELECT count(*) FROM public.security_probe_visitors x WHERE x.day = o.day AND x.path_key = o.path_key) < 300
    ON CONFLICT DO NOTHING
    RETURNING 1
  )
  -- 방문자 줄(seen)은 참조하지 않아도 함께 실행된다
  SELECT count(*) INTO v_n FROM put;
  RETURN v_n;
END;
$function$;

-- 너무 넓은 칩인가 — 최근 이틀(UTC) 동안 이 칩에 걸린 방문자가 같은 기간 전체 방문자의 30% 를 넘는가. 전체 방문자가 20명 미만이면 판단하지 않는다(false).
CREATE OR REPLACE FUNCTION public.security_chip_too_broad(p_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_from date := (now() AT TIME ZONE 'utc')::date - 1;
  v_all bigint;
  v_hit bigint;
BEGIN
  SELECT count(DISTINCT visitor_hash) INTO v_all FROM public.security_visit_summaries WHERE bucket_start >= v_from::timestamp AT TIME ZONE 'utc';
  IF v_all < 20 THEN
    RETURN false;
  END IF;
  SELECT count(DISTINCT visitor_hash) INTO v_hit FROM public.security_chip_visitors WHERE chip_id = p_id AND day >= v_from;
  RETURN v_hit * 10 > v_all * 3;
END;
$function$;

-- 칩 등록 — 항상 '시험' 상태로 만든다. 형식이 틀리면 거절(서버 코드 parseChip 과 같은 뜻의 검사 — 함께 바꾼다).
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
    IF char_length(v_val) < 3 OR char_length(v_val) > 200 OR v_val !~ '^[\x21-\x7e]+$' OR position('/' in v_val) > 0 THEN
      RAISE EXCEPTION 'COND_TOO_BROAD';
    END IF;
  END IF;
  IF p_cond ? 'uaIncludes' THEN
    IF jsonb_typeof(p_cond -> 'uaIncludes') <> 'string' THEN RAISE EXCEPTION 'INVALID_COND'; END IF;
    v_val := lower(btrim(p_cond ->> 'uaIncludes'));
    IF char_length(v_val) < 4 OR char_length(v_val) > 100 OR v_val !~ '^[\x20-\x7e]+$'
       OR v_val IN ('mozilla', 'chrome', 'safari', 'applewebkit', 'webkit', 'gecko', 'khtml', 'firefox', 'edge', 'opera', 'iphone', 'ipad', 'android', 'windows',
                    'macintosh', 'mac os', 'linux', 'mobile', 'like', 'version', 'win64', 'intel', 'samsung', 'naver', 'kakaotalk', 'whale',
                    'compatible', 'build', 'http', 'https', 'like gecko', 'like mac os x', 'mac os x', 'cpu iphone os', 'windows nt', 'mobile safari', 'samsungbrowser',
                    'crios', 'fxios', 'edga', 'edgios', 'inapp', 'daumapps', 'instagram', 'fb_iab', 'fban', 'fbav', 'line', 'trident', 'whatsapp', 'pixel', 'sm-') THEN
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
  -- 같은 조건·같은 대응의 살아 있는 칩이 이미 있으면 다시 만들지 않는다
  IF EXISTS (SELECT 1 FROM public.security_filter_chips WHERE status <> 'off' AND action = p_action AND cond = p_cond) THEN
    RAISE EXCEPTION 'CHIP_DUPLICATE';
  END IF;
  -- 자동 생성은 사람이 넣을 자리를 남긴다(동시 40개) · 하루 20개까지
  IF p_source = 'auto' THEN
    IF (SELECT count(*) FROM public.security_filter_chips WHERE source = 'auto' AND status <> 'off') >= 40 THEN
      RAISE EXCEPTION 'AUTO_LIMIT';
    END IF;
    IF (SELECT count(*) FROM public.security_filter_chips WHERE source = 'auto' AND created_at > now() - interval '24 hours') >= 20 THEN
      RAISE EXCEPTION 'AUTO_DAILY_LIMIT';
    END IF;
  END IF;
  INSERT INTO public.security_filter_chips (status, action, score, category, cond, source, note, created_by, status_changed_by)
  VALUES ('shadow', p_action, p_score, p_category, p_cond, p_source, NULLIF(left(btrim(COALESCE(p_note, '')), 200), ''), p_by, p_by)
  RETURNING id INTO v_id;
  INSERT INTO public.security_chip_log (chip_id, event, to_status, by_user, reason) VALUES (v_id, 'create', 'shadow', p_by, p_source);
  RETURN v_id;
END;
$function$;

-- 칩 상태 바꾸기 — 돌려주는 값은 바뀐 뒤의 상태. 적용(active)은 사람(p_by)이 있어야 하고 동시에 50개까지.
-- 보호 대상(직원·결제·서명·인증 주소 등)이 최근 7일 안에 걸린 칩, 방문자의 30% 넘게 걸리는 칩은 적용할 수 없다.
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
  IF p_status = 'active' THEN
    IF (SELECT count(*) FROM public.security_filter_chips WHERE status = 'active') >= 50 THEN
      RAISE EXCEPTION 'ACTIVE_LIMIT';
    END IF;
    IF COALESCE((SELECT sum(guarded_hits) FROM public.security_chip_stats WHERE chip_id = p_id AND day >= (now() AT TIME ZONE 'utc')::date - 6), 0) > 0 THEN
      RAISE EXCEPTION 'GUARDED_HITS';
    END IF;
    IF public.security_chip_too_broad(p_id) THEN
      RAISE EXCEPTION 'CHIP_TOO_BROAD';
    END IF;
  END IF;
  IF v_now = 'off' AND (SELECT count(*) FROM public.security_filter_chips WHERE status <> 'off') >= 100 THEN
    RAISE EXCEPTION 'CHIP_LIMIT';
  END IF;
  UPDATE public.security_filter_chips SET status = p_status, status_changed_at = now(), status_changed_by = p_by WHERE id = p_id;
  INSERT INTO public.security_chip_log (chip_id, event, from_status, to_status, by_user) VALUES (p_id, 'status', v_now, p_status, p_by);
  RETURN p_status;
END;
$function$;

-- 자동 적용 — 자동 생성된 속도 제한 칩만, 시험 성적이 조건을 채웠을 때만 적용한다. 조건이 안 맞으면 오류(부르는 쪽은 다음 주기에 다시 본다).
-- 서버 코드는 여기에 더해 "걸린 방문자 가운데 손님이 없는가"를 먼저 본다(p_evidence 로 그 근거를 남긴다).
CREATE OR REPLACE FUNCTION public.security_chip_auto_apply(p_id uuid, p_evidence jsonb DEFAULT NULL) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_chip public.security_filter_chips%ROWTYPE;
  v_from date := (now() AT TIME ZONE 'utc')::date - 6;
  v_hits bigint;
  v_guarded bigint;
  v_visitors bigint;
BEGIN
  IF NOT COALESCE((SELECT chips_enabled AND chips_auto FROM public.security_learning_settings WHERE id = 1), false) THEN
    RAISE EXCEPTION 'AUTO_OFF';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('security_filter_chips'));
  SELECT * INTO v_chip FROM public.security_filter_chips WHERE id = p_id FOR UPDATE;
  IF v_chip.id IS NULL THEN
    RAISE EXCEPTION 'CHIP_NOT_FOUND';
  END IF;
  IF v_chip.source <> 'auto' OR v_chip.action <> 'throttle' OR v_chip.status <> 'shadow' THEN
    RAISE EXCEPTION 'NOT_ELIGIBLE';
  END IF;
  -- 시험 기간은 마지막으로 '시험'이 된 때부터 센다(사람이 다시 시험으로 돌린 칩이 옛 성적으로 곧바로 적용되지 않게)
  IF v_chip.status_changed_at > now() - interval '24 hours' THEN
    RAISE EXCEPTION 'TOO_YOUNG';
  END IF;
  SELECT COALESCE(sum(hits), 0), COALESCE(sum(guarded_hits), 0) INTO v_hits, v_guarded FROM public.security_chip_stats WHERE chip_id = p_id AND day >= v_from;
  SELECT count(DISTINCT visitor_hash) INTO v_visitors FROM public.security_chip_visitors WHERE chip_id = p_id AND day >= v_from;
  IF v_guarded > 0 THEN
    RAISE EXCEPTION 'GUARDED_HITS';
  END IF;
  IF v_hits < 10 OR v_visitors < 3 THEN
    RAISE EXCEPTION 'NOT_ENOUGH';
  END IF;
  IF public.security_chip_too_broad(p_id) THEN
    RAISE EXCEPTION 'CHIP_TOO_BROAD';
  END IF;
  IF (SELECT count(*) FROM public.security_filter_chips WHERE source = 'auto' AND status = 'active') >= 20 THEN
    RAISE EXCEPTION 'ACTIVE_LIMIT';
  END IF;
  UPDATE public.security_filter_chips SET status = 'active', status_changed_at = now(), status_changed_by = NULL WHERE id = p_id;
  INSERT INTO public.security_chip_log (chip_id, event, from_status, to_status, reason, detail)
  VALUES (p_id, 'auto_apply', 'shadow', 'active', 'passed',
          jsonb_build_object('hits', v_hits, 'visitors', v_visitors)
            || CASE WHEN p_evidence IS NOT NULL AND jsonb_typeof(p_evidence) = 'object' AND char_length(p_evidence::text) <= 600 THEN jsonb_build_object('seen', p_evidence) ELSE '{}'::jsonb END);
  RETURN 'active';
END;
$function$;

-- 칩 끄기(자동) — 안전 차단기(breaker)는 모든 칩을, 그 밖의 이유는 자동 생성 칩만 끈다. 돌려주는 값은 끈 뒤의 상태('off'). 이미 꺼져 있으면 그대로.
CREATE OR REPLACE FUNCTION public.security_chip_auto_off(p_id uuid, p_reason text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_chip public.security_filter_chips%ROWTYPE;
BEGIN
  IF p_reason IS NULL OR p_reason NOT IN ('breaker', 'guarded', 'customers', 'stale') THEN
    RAISE EXCEPTION 'INVALID_REASON';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('security_filter_chips'));
  SELECT * INTO v_chip FROM public.security_filter_chips WHERE id = p_id FOR UPDATE;
  IF v_chip.id IS NULL THEN
    RAISE EXCEPTION 'CHIP_NOT_FOUND';
  END IF;
  IF v_chip.status = 'off' THEN
    RETURN 'off';
  END IF;
  IF p_reason <> 'breaker' AND v_chip.source <> 'auto' THEN
    RAISE EXCEPTION 'NOT_ELIGIBLE';
  END IF;
  UPDATE public.security_filter_chips SET status = 'off', status_changed_at = now(), status_changed_by = NULL WHERE id = p_id;
  INSERT INTO public.security_chip_log (chip_id, event, from_status, to_status, reason) VALUES (p_id, 'auto_off', v_chip.status, 'off', p_reason);
  RETURN 'off';
END;
$function$;

-- 성적 합산 — 여러 서버가 1분마다 보내는 증가분을 더한다. 모양이 틀린 줄·없는 칩·날짜가 어긋난 줄은 건너뛴다. 돌려주는 값은 반영한 줄 수.
-- 방문자 줄은 칩·날짜마다 2000개까지만 둔다(넓은 칩이 표를 키우지 못하게 — 걸린 횟수는 계속 센다).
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
    WHERE (SELECT count(*) FROM public.security_chip_visitors x WHERE x.chip_id = o.chip_id AND x.day = o.day) < 2000
    ON CONFLICT DO NOTHING
    RETURNING 1
  )
  -- 방문자 줄(seen)은 참조하지 않아도 함께 실행된다
  SELECT count(*) INTO v_n FROM put;
  RETURN v_n;
END;
$function$;

-- 오래된 성적·방문자 줄 정리(7~180일로 맞춘다, 기본 30일) + 꺼진 지 180일 넘은 칩 삭제 + 없는 주소 기록(14일)·칩 기록(180일) 정리. 돌려주는 값은 지운 줄 수.
CREATE OR REPLACE FUNCTION public.security_chip_cleanup(p_days integer DEFAULT 30) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_total integer := 0;
  v_n integer;
  v_cut date := ((now() AT TIME ZONE 'utc') - make_interval(days => GREATEST(7, LEAST(COALESCE(p_days, 30), 180))))::date;
  v_probe_cut date := (now() AT TIME ZONE 'utc')::date - 14;
BEGIN
  DELETE FROM public.security_chip_visitors WHERE day < v_cut;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;
  DELETE FROM public.security_chip_stats WHERE day < v_cut;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;
  DELETE FROM public.security_filter_chips WHERE status = 'off' AND status_changed_at < now() - interval '180 days';
  GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;
  DELETE FROM public.security_probe_visitors WHERE day < v_probe_cut;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;
  DELETE FROM public.security_probe_paths WHERE day < v_probe_cut;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;
  DELETE FROM public.security_chip_log WHERE at < now() - interval '180 days';
  GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;
  RETURN v_total;
END;
$function$;

REVOKE ALL ON FUNCTION public.security_probe_merge(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_chip_too_broad(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_chip_auto_apply(uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_chip_auto_off(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_chip_create(jsonb, text, integer, text, text, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_chip_set_status(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_chip_stats_merge(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_chip_cleanup(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.security_probe_merge(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_chip_too_broad(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_chip_auto_apply(uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_chip_auto_off(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_chip_create(jsonb, text, integer, text, text, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_chip_set_status(uuid, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_chip_stats_merge(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_chip_cleanup(integer) TO service_role;

-- ── 읽기 전용 요약 함수 3개 — 서버가 표를 줄 단위로 읽지 않게 한다(한 번에 받는 줄 수 상한에 잘려 "모르는 방문자"가 "손님 아님"으로 읽히는 일을 막는다).

-- 방문자 요약 — 받은 해시마다 정확히 한 줄(자료가 없으면 0·false). 서버는 돌아온 줄 수가 보낸 수와 같은지 확인한다. 한 번에 500개까지.
CREATE OR REPLACE FUNCTION public.security_visitor_facts(p_hashes text[], p_since timestamptz)
RETURNS TABLE (visitor_hash text, requests bigint, pages bigint, not_found bigint, flagged boolean, automated boolean, staff boolean, severe boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH h AS (
    SELECT DISTINCT x AS visitor_hash FROM unnest((COALESCE(p_hashes, '{}'::text[]))[1:500]) AS x WHERE x ~ '^[0-9a-f]{32}$'
  ), v AS (
    SELECT s.visitor_hash, sum(s.requests)::bigint AS requests, sum(s.pages)::bigint AS pages, sum(s.not_found)::bigint AS not_found,
           bool_or(s.flagged) AS flagged, bool_or(s.automated) AS automated, bool_or(s.staff) AS staff
    FROM public.security_visit_summaries s JOIN h ON h.visitor_hash = s.visitor_hash
    WHERE s.bucket_start >= p_since
    GROUP BY s.visitor_hash
  ), d AS (
    SELECT DISTINCT l.visitor_hash FROM public.security_learn_daily l JOIN h ON h.visitor_hash = l.visitor_hash
    WHERE l.day >= (p_since AT TIME ZONE 'utc')::date AND l.max_severity >= 2
  )
  SELECT h.visitor_hash, COALESCE(v.requests, 0), COALESCE(v.pages, 0), COALESCE(v.not_found, 0),
         COALESCE(v.flagged, false), COALESCE(v.automated, false), COALESCE(v.staff, false), (d.visitor_hash IS NOT NULL)
  FROM h LEFT JOIN v ON v.visitor_hash = h.visitor_hash LEFT JOIN d ON d.visitor_hash = h.visitor_hash;
$function$;

-- 칩별 성적 — 칩마다 한 줄. 방문자는 전체 수(visitor_count)와 앞에서부터 p_cap 명까지의 목록. 목록이 전체보다 짧으면 서버는 그 칩의 적용을 미룬다.
CREATE OR REPLACE FUNCTION public.security_chip_scores(p_since date, p_recent date, p_cap integer DEFAULT 300)
RETURNS TABLE (chip_id uuid, hits bigint, guarded bigint, recent_guarded bigint, last_day date, visitor_count bigint, visitors text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH s AS (
    SELECT t.chip_id, sum(t.hits)::bigint AS hits, sum(t.guarded_hits)::bigint AS guarded,
           COALESCE(sum(t.guarded_hits) FILTER (WHERE t.day >= p_recent), 0)::bigint AS recent_guarded,
           max(t.day) FILTER (WHERE t.hits > 0) AS last_day
    FROM public.security_chip_stats t WHERE t.day >= p_since GROUP BY t.chip_id
  ), u AS (
    SELECT DISTINCT x.chip_id, x.visitor_hash FROM public.security_chip_visitors x WHERE x.day >= p_since
  ), v AS (
    SELECT u.chip_id, count(*)::bigint AS visitor_count,
           (array_agg(u.visitor_hash ORDER BY u.visitor_hash))[1:LEAST(GREATEST(COALESCE(p_cap, 300), 1), 1000)] AS visitors
    FROM u GROUP BY u.chip_id
  )
  SELECT COALESCE(s.chip_id, v.chip_id), COALESCE(s.hits, 0), COALESCE(s.guarded, 0), COALESCE(s.recent_guarded, 0), s.last_day,
         COALESCE(v.visitor_count, 0), COALESCE(v.visitors, '{}'::text[])
  FROM s FULL JOIN v ON v.chip_id = s.chip_id;
$function$;

-- 칩 후보 주소 — 여러 방문자가 여러 번 두드린 없는 주소를 방문자 많은 순으로. 방문자 수 조건을 먼저 본 뒤 고른다(한 곳이 횟수만 부풀려 자리를 차지하지 못하게).
-- parent_ok 는 그 주소의 첫 구간에서 나온 정상 응답 수(0 이면 사이트에 없는 구역). 방문자 목록은 600명까지, 전체 수는 visitor_count.
CREATE OR REPLACE FUNCTION public.security_probe_candidates(p_since date, p_min_miss integer DEFAULT 8, p_min_visitors integer DEFAULT 4, p_limit integer DEFAULT 60)
RETURNS TABLE (path_key text, depth smallint, miss bigint, ok bigint, parent_ok bigint, visitor_count bigint, visitors text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH p AS (
    SELECT t.path_key, min(t.depth)::smallint AS depth, sum(t.miss)::bigint AS miss, sum(t.ok)::bigint AS ok
    FROM public.security_probe_paths t WHERE t.day >= p_since GROUP BY t.path_key
  ), c AS (
    SELECT p.path_key, p.depth, p.miss, p.ok FROM p WHERE p.miss >= GREATEST(COALESCE(p_min_miss, 8), 1)
  ), u AS (
    SELECT DISTINCT x.path_key, x.visitor_hash FROM public.security_probe_visitors x JOIN c ON c.path_key = x.path_key WHERE x.day >= p_since
  ), v AS (
    SELECT u.path_key, count(*)::bigint AS visitor_count, (array_agg(u.visitor_hash ORDER BY u.visitor_hash))[1:600] AS visitors
    FROM u GROUP BY u.path_key HAVING count(*) >= GREATEST(COALESCE(p_min_visitors, 4), 1)
  )
  SELECT c.path_key, c.depth, c.miss, c.ok,
         COALESCE((SELECT q.ok FROM p q WHERE q.path_key = '/' || split_part(c.path_key, '/', 2)), 0)::bigint,
         v.visitor_count, v.visitors
  FROM c JOIN v ON v.path_key = c.path_key
  ORDER BY v.visitor_count DESC, c.miss DESC, c.path_key
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 60), 1), 100);
$function$;

REVOKE ALL ON FUNCTION public.security_visitor_facts(text[], timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_chip_scores(date, date, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.security_probe_candidates(date, integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.security_visitor_facts(text[], timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_chip_scores(date, date, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.security_probe_candidates(date, integer, integer, integer) TO service_role;

-- 칩 기록의 번호표 — 기본 권한이 자동으로 붙는 환경에서도 다른 보안 표와 같게 닫는다(쓰기는 소유자 권한으로 도는 함수만 한다).
REVOKE ALL ON SEQUENCE public.security_chip_log_id_seq FROM PUBLIC, anon, authenticated, service_role;
