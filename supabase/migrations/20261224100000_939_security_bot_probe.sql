-- Migration #939 — 보안봇 '문 두드리기' 점검(1단계): 로그인 없이 관리 화면·관리 기능에서 내용이 나가는지 서버가 직접 두드려 본 결과를 담는다.
--   ① 결과 표가 새 영역 'probe' 를 받는다.
--   ② 설정에 켜기 스위치(기본 꺼짐)와 마지막으로 두드린 때를 둔다 — 켜기 전에는 아무것도 두드리지 않는다.
--   ③ 점검 마무리 함수가 '이번 차례가 아닌 영역'(p_skipped)을 받는다 — 문 두드리기는 하루 1회라, 나머지 시간의 점검이 그 결과를 '해결'로 닫지 않게 한다.
--      읽지 못한 영역(p_failed)과 달리 점검 상태(ok/partial)에는 영향을 주지 않는다.
--   적용 순서: 코드보다 먼저여도, 나중이어도 된다(옛 코드는 p_skipped 없이 부르고, 새 코드는 이 스위치 칸이 없으면 문 두드리기를 하지 않는다).
--   p_skipped 를 주지 않는 옛 호출은 '문 두드리기를 하지 않은 점검'으로 본다 — 그 결과를 닫지도, 마지막으로 두드린 때를 바꾸지도 않는다.
--   되돌리기: ① 코드를 먼저 되돌리거나, 스위치 칸 2개(probe_enabled·probe_last_at)를 함께 지운다 — 칸이 남은 채 함수만 되돌리면 새 코드가 p_skipped 를 보내 매시간 점검이 실패로 닫힌다.
--             ② 6인자 함수 DROP → #910(20261215140000) 본문의 5인자 함수 재생성 + 권한 재명시. ③ area 'probe' 행을 지운 뒤 CHECK 를 4개 영역으로 되돌린다.

ALTER TABLE public.security_bot_findings DROP CONSTRAINT IF EXISTS security_bot_findings_area_check;
ALTER TABLE public.security_bot_findings ADD CONSTRAINT security_bot_findings_area_check CHECK (area IN ('db','traffic','service','guard','probe'));

ALTER TABLE public.security_bot_settings
  ADD COLUMN IF NOT EXISTS probe_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS probe_last_at timestamptz;

DROP FUNCTION IF EXISTS public.security_bot_finish_run(bigint, jsonb, jsonb, text[], jsonb);
DROP FUNCTION IF EXISTS public.security_bot_finish_run(bigint, jsonb, jsonb, text[], jsonb, text[]);

CREATE FUNCTION public.security_bot_finish_run(p_run bigint, p_findings jsonb, p_metrics jsonb, p_failed text[], p_baseline jsonb, p_skipped text[] DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  f        jsonb;
  v_fp     text;
  v_sev    smallint;
  v_mag    numeric;
  v_hidden boolean;
  v_new    int := 0;
  v_open   int;
  v_severe jsonb;
  v_failed text[] := COALESCE(p_failed, '{}'::text[]);
  v_seen   text[];
  -- 이번에 판정하지 않은 영역 = 읽지 못한 영역 + 이번 차례가 아닌 영역(문 두드리기는 하루 1회)
  v_keep   text[] := COALESCE(p_failed, '{}'::text[]) || COALESCE(p_skipped, ARRAY['probe']);
BEGIN
  PERFORM 1 FROM public.security_bot_runs WHERE id = p_run AND status = 'running' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'run_not_running'; END IF;
  SELECT COALESCE(array_agg(value->>'fingerprint'), '{}'::text[]) INTO v_seen FROM jsonb_array_elements(COALESCE(p_findings, '[]'::jsonb));

  FOR f IN SELECT value FROM jsonb_array_elements(COALESCE(p_findings, '[]'::jsonb)) LOOP
    v_fp := f->>'fingerprint'; v_sev := (f->>'severity')::smallint; v_mag := COALESCE((f->>'magnitude')::numeric, 0);
    -- 사건은 가장 컸던 때의 내용을 남긴다. 사라졌다 다시 생겼거나 2배 넘게 커지면 다시 알릴 수 있게 한다.
    UPDATE public.security_bot_findings x SET last_seen_at = now(), seen_count = x.seen_count + 1, severity = v_sev, title = left(f->>'title', 120), action = NULLIF(f->'action', 'null'::jsonb),
        detail = CASE WHEN x.kind = 'event' AND v_mag < x.magnitude THEN x.detail ELSE left(COALESCE(f->>'detail', ''), 1000) END,
        magnitude = CASE WHEN x.kind = 'event' THEN GREATEST(x.magnitude, v_mag) ELSE v_mag END,
        alerted_at = CASE WHEN x.cleared_at IS NOT NULL OR (x.magnitude > 0 AND v_mag > x.magnitude * 2) THEN NULL ELSE x.alerted_at END,
        cleared_at = NULL
     WHERE x.fingerprint = v_fp AND x.status = 'open';
    CONTINUE WHEN FOUND;

    -- 실행 중이거나, 방금(1시간 안) 실행했거나, 무시한 뒤 그대로 이어지는 같은 결과는 다시 올리지 않는다
    SELECT EXISTS (SELECT 1 FROM public.security_bot_findings x WHERE x.fingerprint = v_fp AND (
        x.status = 'executing'
        OR (x.status = 'executed' AND x.decided_at > now() - interval '1 hour')
        OR (x.status = 'dismissed' AND x.cleared_at IS NULL AND v_sev <= x.severity AND (x.magnitude = 0 OR v_mag <= x.magnitude * 2)
            AND x.decided_at > now() - CASE WHEN x.severity >= 3 THEN interval '1 day' ELSE interval '7 days' END))) INTO v_hidden;
    CONTINUE WHEN v_hidden;
    INSERT INTO public.security_bot_findings (fingerprint, area, severity, title, detail, action, kind, magnitude)
    VALUES (v_fp, f->>'area', v_sev, left(f->>'title', 120), left(COALESCE(f->>'detail', ''), 1000), NULLIF(f->'action', 'null'::jsonb), COALESCE(f->>'kind', 'state'), v_mag)
    ON CONFLICT (fingerprint) WHERE status IN ('open','executing') DO NOTHING;
    IF FOUND THEN v_new := v_new + 1; END IF;
  END LOOP;

  -- 이번에 보이지 않은 결과(판정하지 않은 영역 제외): 사라진 시각을 남기고, 상태형만 해결된 것으로 닫는다
  UPDATE public.security_bot_findings SET cleared_at = now() WHERE status IN ('open','dismissed') AND cleared_at IS NULL AND NOT (area = ANY (v_keep)) AND NOT (fingerprint = ANY (v_seen));
  UPDATE public.security_bot_findings SET status = 'resolved', decided_at = now() WHERE status = 'open' AND kind = 'state' AND cleared_at IS NOT NULL AND NOT (area = ANY (v_keep));

  -- 예약작업 기준은 더하기만 한다(점검 도중 마스터가 뺀 작업을 되돌리지 않게 지금 도는 작업만 넘어온다)
  IF p_baseline ? 'cron_jobs' THEN
    UPDATE public.security_bot_settings s SET baseline = jsonb_set(COALESCE(s.baseline, '{}'::jsonb), '{cron_jobs}',
        (SELECT COALESCE(jsonb_agg(DISTINCT v ORDER BY v), '[]'::jsonb) FROM (SELECT jsonb_array_elements_text(COALESCE(s.baseline->'cron_jobs', '[]'::jsonb)) AS v UNION SELECT jsonb_array_elements_text(p_baseline->'cron_jobs')) u)) WHERE s.id = 1;
  END IF;

  -- 문 두드리기를 끝까지 마친 점검만 '마지막으로 두드린 때'를 남긴다(다음 차례 계산용)
  IF p_skipped IS NOT NULL AND NOT ('probe' = ANY (v_keep)) THEN
    UPDATE public.security_bot_settings SET probe_last_at = now() WHERE id = 1;
  END IF;

  SELECT count(*) INTO v_open FROM public.security_bot_findings WHERE status IN ('open','executing');
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'title', title) ORDER BY id), '[]'::jsonb) INTO v_severe FROM public.security_bot_findings WHERE status = 'open' AND severity >= 3 AND alerted_at IS NULL;
  UPDATE public.security_bot_runs SET finished_at = now(), status = CASE WHEN cardinality(v_failed) = 0 THEN 'ok' WHEN cardinality(v_failed) >= 4 THEN 'failed' ELSE 'partial' END,
      failed_areas = v_failed, open_count = v_open, new_count = v_new, metrics = COALESCE(p_metrics, '{}'::jsonb) WHERE id = p_run;
  RETURN jsonb_build_object('open', v_open, 'new', v_new, 'severe', v_severe);
END;
$function$;

REVOKE ALL ON FUNCTION public.security_bot_finish_run(bigint, jsonb, jsonb, text[], jsonb, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.security_bot_finish_run(bigint, jsonb, jsonb, text[], jsonb, text[]) TO service_role;
