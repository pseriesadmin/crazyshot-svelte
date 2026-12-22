-- Migration 927: 보안 관제 고도화 2·4단계 — 행동 판별 결과 저장 · 대응 단계(관찰만 → 속도 제한 → 자동 차단) · 차단 단계 승인 (2026-12-21, Stephen 지시 "마지막 차단 단계만 승인받는 방식으로 구현")
--
-- 내용:
--   1) security_learning_settings 에 대응 단계 칸 추가
--        respond_enabled   — 대응 단계 자동 조정 스위치(끄면 항상 '관찰만')
--        response_mode     — observe(관찰만, 기본) · soft(속도 제한) · block(근거가 함께 있으면 자동 차단)
--        block_requested_at— 자동 차단으로 올릴 조건이 찼다는 표시(승인 대기)
--        mode_changed_at / mode_reason / block_approved_by / block_approved_at
--   2) security_learn_models 에 행동 판별 결과 칸 추가(behavior · behavior_status · readiness)
--   3) security_learning_set_mode — 대응 단계 변경의 유일한 길.
--        · 승인자(p_by) 없이 부르면(매일 학습 작업) observe ↔ soft 전환과 '승인 요청 표시'만 할 수 있다.
--        · block 으로 올리는 것은 승인자가 있고, 승인 요청 표시가 서 있을 때만 된다. 조건이 깨져 내려가면 표시·승인 기록을 지운다(다시 승인받아야 한다).
--   4) security_visit_merge 보정(#926 검수) — 처음 저장하는 줄에도 숫자 상한을 걸고, 이동 횟수 칸을 저장 전에 정리한다.
--   서버(service_role) 전용. 기존 표·함수의 권한은 바꾸지 않는다.
--
-- 적용 순서: #926 다음. crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh) → 코드 배포.
--   코드가 먼저 배포돼도 서비스는 영향받지 않는다(새 칸을 읽지 못하면 대응 단계는 '관찰만'으로 동작).
-- 롤백(별도 마이그레이션): DROP FUNCTION public.security_learning_set_mode(text,text,uuid,boolean);
--   ALTER TABLE public.security_learning_settings DROP COLUMN respond_enabled, DROP COLUMN response_mode, DROP COLUMN block_requested_at, DROP COLUMN mode_changed_at, DROP COLUMN mode_reason, DROP COLUMN block_approved_by, DROP COLUMN block_approved_at;
--   ALTER TABLE public.security_learn_models DROP COLUMN behavior, DROP COLUMN behavior_status, DROP COLUMN readiness;  (security_visit_merge 는 #926 본문으로 되돌린다)

ALTER TABLE public.security_learning_settings
  ADD COLUMN IF NOT EXISTS respond_enabled    boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS response_mode      text    NOT NULL DEFAULT 'observe',
  ADD COLUMN IF NOT EXISTS block_requested_at timestamptz,
  ADD COLUMN IF NOT EXISTS mode_changed_at    timestamptz,
  ADD COLUMN IF NOT EXISTS mode_reason        text,
  ADD COLUMN IF NOT EXISTS block_approved_by  uuid,
  ADD COLUMN IF NOT EXISTS block_approved_at  timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'security_learning_settings_mode_check') THEN
    ALTER TABLE public.security_learning_settings
      ADD CONSTRAINT security_learning_settings_mode_check CHECK (response_mode IN ('observe', 'soft', 'block')),
      ADD CONSTRAINT security_learning_settings_reason_check CHECK (mode_reason IS NULL OR char_length(mode_reason) <= 60),
      -- 승인 기록 없이 자동 차단 단계에 있을 수 없다
      ADD CONSTRAINT security_learning_settings_block_approved_check CHECK (response_mode <> 'block' OR (block_approved_by IS NOT NULL AND block_approved_at IS NOT NULL));
  END IF;
END $$;

ALTER TABLE public.security_learn_models
  ADD COLUMN IF NOT EXISTS behavior        jsonb,
  ADD COLUMN IF NOT EXISTS behavior_status text,
  ADD COLUMN IF NOT EXISTS readiness       jsonb NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'security_learn_models_behavior_status_check') THEN
    ALTER TABLE public.security_learn_models
      ADD CONSTRAINT security_learn_models_behavior_status_check CHECK (behavior_status IS NULL OR behavior_status IN ('trained', 'skipped'));
  END IF;
END $$;

-- 대응 단계 변경 — 돌려주는 값은 바뀐 뒤의 단계. p_request_block = true 면 단계는 그대로 두고 '승인 요청 표시'만 세운다.
CREATE OR REPLACE FUNCTION public.security_learning_set_mode(p_mode text, p_reason text DEFAULT NULL, p_by uuid DEFAULT NULL, p_request_block boolean DEFAULT false) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v record;
  v_reason text := left(COALESCE(p_reason, ''), 60);
BEGIN
  SELECT * INTO v FROM public.security_learning_settings WHERE id = 1 FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SETTINGS_MISSING';
  END IF;
  IF p_mode IS NULL OR p_mode NOT IN ('observe', 'soft', 'block') THEN
    RAISE EXCEPTION 'INVALID_MODE';
  END IF;

  IF p_request_block THEN
    -- 속도 제한 단계에서만 요청할 수 있다. 이미 서 있으면 처음 시각을 유지한다
    IF v.response_mode = 'soft' AND v.respond_enabled THEN
      UPDATE public.security_learning_settings SET block_requested_at = COALESCE(block_requested_at, now()), updated_at = now() WHERE id = 1;
    END IF;
    RETURN v.response_mode;
  END IF;

  IF p_mode = 'block' THEN
    IF p_by IS NULL THEN
      RAISE EXCEPTION 'APPROVAL_REQUIRED';
    END IF;
    IF NOT v.respond_enabled OR v.response_mode <> 'soft' OR v.block_requested_at IS NULL THEN
      RAISE EXCEPTION 'NOT_READY';
    END IF;
    UPDATE public.security_learning_settings
       SET response_mode = 'block', block_approved_by = p_by, block_approved_at = now(), block_requested_at = NULL,
           mode_changed_at = now(), mode_reason = NULLIF(v_reason, ''), updated_at = now(), updated_by = p_by
     WHERE id = 1;
    RETURN 'block';
  END IF;

  -- observe · soft — 단계가 실제로 바뀔 때만 시각을 고친다. 내려가거나 옆으로 가면 승인 요청·승인 기록을 지운다
  IF v.response_mode IS DISTINCT FROM p_mode THEN
    UPDATE public.security_learning_settings
       SET response_mode = p_mode, block_requested_at = NULL, block_approved_by = NULL, block_approved_at = NULL,
           mode_changed_at = now(), mode_reason = NULLIF(v_reason, ''), updated_at = now(), updated_by = COALESCE(p_by, updated_by)
     WHERE id = 1;
  ELSIF p_mode = 'observe' AND v.block_requested_at IS NOT NULL THEN
    UPDATE public.security_learning_settings SET block_requested_at = NULL, updated_at = now() WHERE id = 1;
  END IF;
  RETURN p_mode;
END;
$function$;

REVOKE ALL ON FUNCTION public.security_learning_set_mode(text, text, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.security_learning_set_mode(text, text, uuid, boolean) TO service_role;

-- 방문 요약 합산(#926 보정) — 처음 저장하는 줄에도 20억 상한, 이동 횟수는 '화면종류>화면종류' 모양의 열쇠와 숫자 값만 최대 30개 남긴다.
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
         LEAST(sum(GREATEST(COALESCE(r.requests, 0), 0)), 2000000000)::int, LEAST(sum(GREATEST(COALESCE(r.pages, 0), 0)), 2000000000)::int,
         LEAST(sum(GREATEST(COALESCE(r.data_reqs, 0), 0)), 2000000000)::int, LEAST(sum(GREATEST(COALESCE(r.api_reqs, 0), 0)), 2000000000)::int,
         LEAST(sum(GREATEST(COALESCE(r.not_found, 0), 0)), 2000000000)::int, LEAST(sum(GREATEST(COALESCE(r.errors, 0), 0)), 2000000000)::int,
         LEAST(sum(GREATEST(COALESCE(r.searches, 0), 0)), 2000000000)::int, LEAST(sum(GREATEST(COALESCE(r.search_variety, 0), 0)), 2000000000)::int,
         LEAST(sum(GREATEST(COALESCE(r.seq_hits, 0), 0)), 2000000000)::int, LEAST(sum(GREATEST(COALESCE(r.ua_changes, 0), 0)), 2000000000)::int,
         LEAST(sum(GREATEST(COALESCE(r.gap_count, 0), 0)), 2000000000)::int,
         LEAST(sum(GREATEST(COALESCE(r.gap_sum_ms, 0), 0)), 9000000000000000)::bigint,
         LEAST(sum(GREATEST(COALESCE(r.gap_sq_sum, 0), 0)), 1e300),
         -- 같은 (방문자, 묶음)이 두 줄 와도 첫 줄의 이동 횟수만 쓴다. 저장 전에 열쇠·값 모양을 정리한다
         COALESCE((
           SELECT jsonb_object_agg(m.key, m.value::int)
           FROM (
             SELECT e.key, e.value
             FROM jsonb_each_text(COALESCE((array_agg(r.transitions) FILTER (WHERE jsonb_typeof(r.transitions) = 'object'))[1], '{}'::jsonb)) e
             WHERE e.key ~ '^[a-z]{2,6}>[a-z]{2,6}$' AND e.value ~ '^\d{1,9}$'
             ORDER BY e.key
             LIMIT 30
           ) m
         ), '{}'::jsonb),
         bool_or(COALESCE(r.flagged, false))
  FROM jsonb_to_recordset(p_rows) AS r(
    visitor text, bucket timestamptz, requests numeric, pages numeric, data_reqs numeric, api_reqs numeric, not_found numeric, errors numeric,
    searches numeric, search_variety numeric, seq_hits numeric, ua_changes numeric, gap_count numeric, gap_sum_ms numeric, gap_sq_sum double precision,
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
    gap_sum_ms     = LEAST(s.gap_sum_ms::numeric + EXCLUDED.gap_sum_ms, 9000000000000000)::bigint,
    gap_sq_sum     = LEAST(s.gap_sq_sum + EXCLUDED.gap_sq_sum, 1e300),
    transitions    = (
      SELECT COALESCE(jsonb_object_agg(m.k, m.v), '{}'::jsonb)
      FROM (
        SELECT t.k, LEAST(sum(t.v), 999999999)::int AS v
        FROM (
          SELECT a.key AS k, a.value::bigint AS v FROM jsonb_each_text(s.transitions) a WHERE a.value ~ '^\d{1,9}$' AND a.key ~ '^[a-z]{2,6}>[a-z]{2,6}$'
          UNION ALL
          SELECT b.key, b.value::bigint FROM jsonb_each_text(EXCLUDED.transitions) b WHERE b.value ~ '^\d{1,9}$' AND b.key ~ '^[a-z]{2,6}>[a-z]{2,6}$'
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

REVOKE ALL ON FUNCTION public.security_visit_merge(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.security_visit_merge(jsonb) TO service_role;
