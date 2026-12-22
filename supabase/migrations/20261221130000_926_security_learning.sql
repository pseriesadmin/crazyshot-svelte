-- Migration 926: 보안 관제 고도화 1단계 — 고도화 스위치 · 학습 재료(방문 요약) · 탐지 기록 요약 · 학습 결과 (2026-12-21, Stephen 지시 "0단계 이후 재개"·"탐지 목록 패턴 학습 보완")
--
-- 내용:
--   1) security_learning_settings — 단일 행 스위치 3개(함정 즉시 차단 · 방문 요약 수집 · 탐지 기록 학습). 각각 따로 끈다.
--   2) security_visit_summaries   — 방문자(접속지 해시)별 5분 묶음의 숫자 요약. 주소·검색어·기기 정보 원문 없음. 14일 보관.
--   3) security_learn_daily       — 탐지 기록을 (접속지 해시, 날짜)별 숫자로 줄인 요약 + 정답(공격/정상 후보/미확정) + 그림자 점수. 90일 보관.
--                                   탐지 기록(security_events)은 14일 뒤 지워지므로 그 전에 매일 요약한다.
--   4) security_learn_models      — 날짜별 학습 결과(징후별 비중). 180일 보관. 이전 날짜 값으로 되돌릴 수 있게 남긴다.
--   5) 서버 전용 함수 — security_visit_merge(여러 서버가 보낸 증가분을 합산) / security_learning_cleanup(보관 기간 정리)
--   서버(service_role) 전용 — RLS 켜고 정책 0건, anon·authenticated·PUBLIC 권한 없음(새 테이블 GRANT 규칙, 2026-10-30).
--   기존 표·함수는 바꾸지 않는다. 학습 결과는 차단·경보에 쓰이지 않는다(그림자).
--
-- 적용 순서: crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh) → 코드 배포.
--   코드가 먼저 배포돼도 서비스는 영향받지 않는다(스위치 표를 읽지 못하면 수집·학습은 꺼진 채 기존 관제만 동작, 함정은 새 표가 필요 없어 켜짐).
-- 롤백(별도 마이그레이션): DROP FUNCTION public.security_learning_cleanup(int,int,int), public.security_visit_merge(jsonb);
--   DROP TABLE public.security_learn_models, public.security_learn_daily, public.security_visit_summaries, public.security_learning_settings;

CREATE TABLE IF NOT EXISTS public.security_learning_settings (
  id              smallint PRIMARY KEY CHECK (id = 1),
  decoy_enabled   boolean NOT NULL DEFAULT true,
  collect_enabled boolean NOT NULL DEFAULT true,
  learn_enabled   boolean NOT NULL DEFAULT true,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid
);
INSERT INTO public.security_learning_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.security_visit_summaries (
  visitor_hash   text NOT NULL CHECK (visitor_hash ~ '^[0-9a-f]{32}$'),
  bucket_start   timestamptz NOT NULL,
  requests       integer NOT NULL DEFAULT 0 CHECK (requests >= 0),
  pages          integer NOT NULL DEFAULT 0 CHECK (pages >= 0),
  data_reqs      integer NOT NULL DEFAULT 0 CHECK (data_reqs >= 0),
  api_reqs       integer NOT NULL DEFAULT 0 CHECK (api_reqs >= 0),
  not_found      integer NOT NULL DEFAULT 0 CHECK (not_found >= 0),
  errors         integer NOT NULL DEFAULT 0 CHECK (errors >= 0),
  searches       integer NOT NULL DEFAULT 0 CHECK (searches >= 0),
  search_variety integer NOT NULL DEFAULT 0 CHECK (search_variety >= 0),
  seq_hits       integer NOT NULL DEFAULT 0 CHECK (seq_hits >= 0),
  ua_changes     integer NOT NULL DEFAULT 0 CHECK (ua_changes >= 0),
  gap_count      integer NOT NULL DEFAULT 0 CHECK (gap_count >= 0),
  gap_sum_ms     bigint  NOT NULL DEFAULT 0 CHECK (gap_sum_ms >= 0),
  gap_sq_sum     double precision NOT NULL DEFAULT 0 CHECK (gap_sq_sum >= 0),
  transitions    jsonb   NOT NULL DEFAULT '{}'::jsonb,
  flagged        boolean NOT NULL DEFAULT false,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (visitor_hash, bucket_start)
);
CREATE INDEX IF NOT EXISTS security_visit_summaries_bucket_idx ON public.security_visit_summaries (bucket_start DESC);

CREATE TABLE IF NOT EXISTS public.security_learn_daily (
  visitor_hash  text NOT NULL CHECK (visitor_hash ~ '^[0-9a-f]{32}$'),
  day           date NOT NULL,
  events        integer  NOT NULL DEFAULT 0 CHECK (events >= 0),
  score_sum     integer  NOT NULL DEFAULT 0 CHECK (score_sum >= 0),
  max_severity  smallint NOT NULL DEFAULT 0 CHECK (max_severity BETWEEN 0 AND 3),
  blocked_hits  integer  NOT NULL DEFAULT 0 CHECK (blocked_hits >= 0),
  ua_kinds      integer  NOT NULL DEFAULT 0 CHECK (ua_kinds >= 0),
  mean_gap_sec  numeric,
  categories    jsonb NOT NULL DEFAULT '{}'::jsonb,
  signatures    jsonb NOT NULL DEFAULT '{}'::jsonb,
  label         text  NOT NULL DEFAULT 'unknown' CHECK (label IN ('attack','benign','unknown')),
  shadow_score  smallint CHECK (shadow_score IS NULL OR shadow_score BETWEEN 0 AND 100),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (visitor_hash, day)
);
CREATE INDEX IF NOT EXISTS security_learn_daily_day_idx ON public.security_learn_daily (day DESC);

CREATE TABLE IF NOT EXISTS public.security_learn_models (
  id         bigserial PRIMARY KEY,
  day        date NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  status     text NOT NULL CHECK (status IN ('trained','skipped')),
  reason     text CHECK (reason IS NULL OR char_length(reason) <= 40),
  stats      jsonb NOT NULL DEFAULT '{}'::jsonb,
  model      jsonb                                -- 건너뛴 날은 NULL(직전에 배운 값을 계속 쓴다)
);

ALTER TABLE public.security_learning_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_visit_summaries   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_learn_daily       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_learn_models      ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.security_learning_settings, public.security_visit_summaries, public.security_learn_daily, public.security_learn_models FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.security_learning_settings, public.security_visit_summaries, public.security_learn_daily, public.security_learn_models TO service_role;
REVOKE ALL ON SEQUENCE public.security_learn_models_id_seq FROM PUBLIC, anon, authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.security_learn_models_id_seq TO service_role;

-- 방문 요약 합산 — 서버 여러 대가 "지난번 이후 늘어난 만큼"을 보내면 같은 (방문자, 묶음)에 더한다.
--   한 번에 1000줄까지, 해시 모양이 아니거나 시각이 하루보다 오래됐거나 미래인 줄은 버린다. 돌려주는 값은 반영된 줄 수.
CREATE OR REPLACE FUNCTION public.security_visit_merge(p_rows jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_n integer := 0;
BEGIN
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) = 0 THEN
    RETURN 0;
  END IF;
  IF jsonb_array_length(p_rows) > 1000 THEN
    RAISE EXCEPTION 'TOO_MANY_ROWS';
  END IF;

  INSERT INTO public.security_visit_summaries AS s (
    visitor_hash, bucket_start, requests, pages, data_reqs, api_reqs, not_found, errors, searches, search_variety,
    seq_hits, ua_changes, gap_count, gap_sum_ms, gap_sq_sum, transitions, flagged
  )
  SELECT r.visitor, r.bucket,
         sum(GREATEST(COALESCE(r.requests, 0), 0))::int, sum(GREATEST(COALESCE(r.pages, 0), 0))::int,
         sum(GREATEST(COALESCE(r.data_reqs, 0), 0))::int, sum(GREATEST(COALESCE(r.api_reqs, 0), 0))::int,
         sum(GREATEST(COALESCE(r.not_found, 0), 0))::int, sum(GREATEST(COALESCE(r.errors, 0), 0))::int,
         sum(GREATEST(COALESCE(r.searches, 0), 0))::int, sum(GREATEST(COALESCE(r.search_variety, 0), 0))::int,
         sum(GREATEST(COALESCE(r.seq_hits, 0), 0))::int, sum(GREATEST(COALESCE(r.ua_changes, 0), 0))::int,
         sum(GREATEST(COALESCE(r.gap_count, 0), 0))::int, sum(GREATEST(COALESCE(r.gap_sum_ms, 0), 0))::bigint,
         sum(GREATEST(COALESCE(r.gap_sq_sum, 0), 0)),
         -- 한 묶음 안에서 같은 (방문자, 묶음)이 두 줄 오는 일은 없게 보내지만, 오더라도 첫 줄의 이동 횟수만 쓴다
         COALESCE((array_agg(r.transitions) FILTER (WHERE jsonb_typeof(r.transitions) = 'object'))[1], '{}'::jsonb),
         bool_or(COALESCE(r.flagged, false))
  FROM jsonb_to_recordset(p_rows) AS r(
    visitor text, bucket timestamptz, requests bigint, pages bigint, data_reqs bigint, api_reqs bigint, not_found bigint, errors bigint,
    searches bigint, search_variety bigint, seq_hits bigint, ua_changes bigint, gap_count bigint, gap_sum_ms bigint, gap_sq_sum double precision,
    transitions jsonb, flagged boolean
  )
  WHERE r.visitor ~ '^[0-9a-f]{32}$'
    AND r.bucket IS NOT NULL
    AND r.bucket > now() - interval '1 day'
    AND r.bucket <= now() + interval '10 minutes'
    AND (r.transitions IS NULL OR length(r.transitions::text) <= 2000)
  GROUP BY r.visitor, r.bucket
  ON CONFLICT (visitor_hash, bucket_start) DO UPDATE SET
    requests       = LEAST(s.requests::bigint + EXCLUDED.requests, 2000000000)::int,
    pages          = LEAST(s.pages::bigint + EXCLUDED.pages, 2000000000)::int,
    data_reqs      = LEAST(s.data_reqs::bigint + EXCLUDED.data_reqs, 2000000000)::int,
    api_reqs       = LEAST(s.api_reqs::bigint + EXCLUDED.api_reqs, 2000000000)::int,
    not_found      = LEAST(s.not_found::bigint + EXCLUDED.not_found, 2000000000)::int,
    errors         = LEAST(s.errors::bigint + EXCLUDED.errors, 2000000000)::int,
    searches       = LEAST(s.searches::bigint + EXCLUDED.searches, 2000000000)::int,
    search_variety = LEAST(s.search_variety::bigint + EXCLUDED.search_variety, 2000000000)::int,
    seq_hits       = LEAST(s.seq_hits::bigint + EXCLUDED.seq_hits, 2000000000)::int,
    ua_changes     = LEAST(s.ua_changes::bigint + EXCLUDED.ua_changes, 2000000000)::int,
    gap_count      = LEAST(s.gap_count::bigint + EXCLUDED.gap_count, 2000000000)::int,
    gap_sum_ms     = s.gap_sum_ms + EXCLUDED.gap_sum_ms,
    gap_sq_sum     = s.gap_sq_sum + EXCLUDED.gap_sq_sum,
    transitions    = (
      SELECT COALESCE(jsonb_object_agg(m.k, m.v), '{}'::jsonb)
      FROM (
        SELECT t.k, LEAST(sum(t.v), 2000000000)::int AS v
        FROM (
          SELECT a.key AS k, a.value::bigint AS v FROM jsonb_each_text(s.transitions) a WHERE a.value ~ '^\d{1,9}$'
          UNION ALL
          SELECT b.key, b.value::bigint FROM jsonb_each_text(EXCLUDED.transitions) b WHERE b.value ~ '^\d{1,9}$' AND char_length(b.key) <= 20
        ) t
        GROUP BY t.k
        ORDER BY t.k
        LIMIT 30
      ) m
    ),
    flagged        = s.flagged OR EXCLUDED.flagged,
    updated_at     = now();
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$function$;

-- 보관 기간 정리 — 방문 요약(기본 14일)·탐지 기록 요약(90일)·학습 결과(180일). 돌려주는 값은 지운 줄 수 합계.
CREATE OR REPLACE FUNCTION public.security_learning_cleanup(p_visit_days int DEFAULT 14, p_daily_days int DEFAULT 90, p_model_days int DEFAULT 180) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_total integer := 0;
  v_n integer;
BEGIN
  DELETE FROM public.security_visit_summaries WHERE bucket_start < now() - make_interval(days => GREATEST(1, LEAST(COALESCE(p_visit_days, 14), 90)));
  GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;
  DELETE FROM public.security_learn_daily WHERE day < (now() - make_interval(days => GREATEST(14, LEAST(COALESCE(p_daily_days, 90), 365))))::date;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;
  DELETE FROM public.security_learn_models WHERE day < (now() - make_interval(days => GREATEST(30, LEAST(COALESCE(p_model_days, 180), 730))))::date;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_total := v_total + v_n;
  RETURN v_total;
END;
$function$;

REVOKE ALL ON FUNCTION public.security_visit_merge(jsonb), public.security_learning_cleanup(int, int, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.security_visit_merge(jsonb), public.security_learning_cleanup(int, int, int) TO service_role;
