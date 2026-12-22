-- 929: 인기 검색어·조회 기록 조작 방어 1단계 — 기능 안의 상한·신원 고정 (2026-12-22, Stephen 승인 "1·2단계 모두")
--
-- 배경: 검색(search_products)·행동 기록(track_behavior_event)은 로그인 없이 DB 로 직접 부를 수 있고, 인기 검색어(get_trending_keywords)는
--   그 기록의 횟수만 세었다. 그래서 ① 같은 말을 반복 검색하거나 ② 조회 기록의 "상품 이름" 칸에 아무 문구나 적어 보내면 상품 화면의 인기 검색어에
--   원하는 문구를 올릴 수 있었고 ③ 검색 기록에 남의 회원 번호를 적어 남길 수 있었으며 ④ 인기 검색어 조회에 개수 상한이 없어 최근 검색어를 통째로 받아 갈 수 있었다.
--   (고객 정보 유출은 아님 — 화면 문구·순위 왜곡과 기록 위조.)
-- 변경(시그니처·반환형·실행 권한은 그대로 — 권한 회수는 코드 배포 뒤 #930):
--   1) search_products: 검색어 100자·한 번 200개·500쪽 상한, 실행 위치(search_path) 고정,
--      서버(service_role) 호출이 아니면 호출자가 보낸 회원 번호·방문자 키를 버리고 로그인 정보(auth.uid())만 기록한다.
--      검색 순위 계산은 건드리지 않는다(본문 맨 앞에 입력 정리만 끼운다 — #779 와 같은 방식의 본문 치환).
--   2) track_behavior_event: 서버(service_role) 호출이면 서버가 넘긴 회원 번호를 저장한다(서버가 세션에서 확인한 값). 그 밖에는 #918 그대로 auth.uid().
--   3) get_trending_keywords: 검색어는 "결과가 있었고 서로 다른 방문자 3명 이상이 검색한 말"만, 점수는 횟수가 아니라 방문자 수.
--      조회 기록은 상품 번호로 실제 상품(노출 중인 대표상품)을 찾아 그 이름으로 센다 — 호출자가 적어 보낸 product_name 은 읽지 않는다.
--      개수 1~20, 기간 1~30일 상한. 실행 위치에 pg_temp 추가.
-- 영향: 코드 배포 전(#929 만 적용된 구간)에는 검색 API 가 방문자 권한으로 호출하므로 검색 기록의 회원 번호·방문자 키가 비어 남는다(검색 결과에는 영향 없음).
--   비로그인 검색은 방문자 키가 없어 "한 명"으로 세므로, 코드 배포 전·방문이 적은 동안은 인기 검색어가 주로 많이 본 상품 이름으로 채워진다.
-- 적용 순서: Stage → Production. #929 → 코드 배포 → #930.
-- ROLLBACK: search_products 는 #773 본문 + #779 의 인기 가중치 치환을 다시 적용하고 `ALTER FUNCTION ... RESET search_path`,
--   track_behavior_event 는 #921 본문, get_trending_keywords 는 #307 본문으로 CREATE OR REPLACE.

-- ── 1) search_products — 본문 맨 앞에 입력 정리 삽입 ─────────────────────────────────────────────
DO $migrate$
DECLARE
  v_oid  oid := 'public.search_products(text, text, integer, integer, text, uuid, text[])'::regprocedure;
  v_def  text := pg_get_functiondef(v_oid);
  v_new  text;
BEGIN
  IF position('#929' in v_def) > 0 THEN
    RAISE NOTICE '929: search_products 는 이미 적용돼 있어 건너뜀';
  ELSE
    -- 첫 번째 BEGIN(본문 시작) 바로 뒤에만 끼운다(플래그 없는 regexp_replace = 첫 일치 1곳)
    v_new := regexp_replace(v_def, '\mBEGIN\M', 'BEGIN' || E'\n'
      || E'  -- #929 입력 정리: 상한 + 서버 호출이 아니면 호출자가 보낸 신원 값을 믿지 않는다\n'
      || E'  p_query := left(p_query, 100);\n'
      || E'  p_limit := least(greatest(coalesce(p_limit, 20), 1), 200);\n'
      || E'  p_page  := least(greatest(coalesce(p_page, 1), 1), 500);\n'
      || E'  v_offset := (p_page - 1) * p_limit;\n'
      || E'  IF coalesce(auth.jwt() ->> ''role'', '''') <> ''service_role'' THEN\n'
      || E'    p_user_id := auth.uid();\n'
      || E'    p_session_id := auth.uid()::text;\n'
      || E'  END IF;\n');
    IF v_new = v_def OR position('#929' in v_new) = 0 THEN
      RAISE EXCEPTION '929: search_products 본문 치환 실패 — 정의가 예상과 다르다';
    END IF;
    EXECUTE v_new;
  END IF;
END
$migrate$;

ALTER FUNCTION public.search_products(text, text, integer, integer, text, uuid, text[]) SET search_path TO 'public', 'pg_temp';

-- ── 2) track_behavior_event — 서버 호출이면 서버가 넘긴 회원 번호 ─────────────────────────────────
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

  -- 회원 번호: 서버(service_role) 호출이면 서버가 세션에서 확인해 넘긴 값, 그 밖에는 호출자가 보낸 값을 믿지 않고 로그인 번호만(#918)
  INSERT INTO user_behavior_events (
    user_id, session_id, event_type, event_data, page_path, device_type, referrer
  ) VALUES (
    CASE WHEN coalesce(auth.jwt() ->> 'role', '') = 'service_role' THEN p_user_id ELSE auth.uid() END,
    p_session_id, p_event_type, p_event_data, left(p_page_path, 500), p_device_type, left(p_referrer, 2000)
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$function$;

-- ── 3) get_trending_keywords — 방문자 수 기준 + 실제 상품 이름 + 상한 ─────────────────────────────
CREATE OR REPLACE FUNCTION public.get_trending_keywords(p_limit integer DEFAULT 6, p_days integer DEFAULT 7)
 RETURNS text[]
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH lim AS (
    SELECT least(greatest(coalesce(p_limit, 6), 1), 20) AS n,
           now() - make_interval(days => least(greatest(coalesce(p_days, 7), 1), 30)) AS since
  ),
  search_freq AS (
    -- 결과가 있었던 검색어만, 서로 다른 방문자(회원 번호 → 방문자 키 → 공용 'guest') 3명 이상
    SELECT lower(trim(s.query)) AS kw,
           count(DISTINCT coalesce(s.user_id::text, nullif(s.session_id, ''), 'guest')) AS cnt
    FROM search_logs s, lim
    WHERE s.created_at >= lim.since
      AND length(trim(s.query)) BETWEEN 2 AND 60
      AND coalesce(s.result_count, 0) > 0
    GROUP BY lower(trim(s.query))
    HAVING count(DISTINCT coalesce(s.user_id::text, nullif(s.session_id, ''), 'guest')) >= 3
  ),
  views AS MATERIALIZED (
    -- 기간 안의 상품 조회 기록만 먼저 추린다(상품 번호가 UUID 모양인 것만 — 형식이 틀린 값은 버린다)
    -- 방문자 구분: 서버가 붙인 방문자 키(event_data.vk) → 회원 번호 → 접속 번호(코드 배포 전 기록) → 공용 'guest'
    SELECT e.event_data->>'product_id' AS pid,
           coalesce(nullif(e.event_data->>'vk', ''), e.user_id::text, nullif(e.session_id, ''), 'guest') AS visitor
    FROM user_behavior_events e, lim
    WHERE e.event_type = 'click'
      AND e.created_at >= lim.since
      AND e.event_data->>'action' = 'product_view'
      AND e.event_data->>'product_id' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
  ),
  per_product AS MATERIALIZED (
    SELECT v.pid::uuid AS pid, count(DISTINCT v.visitor) AS cnt FROM views v GROUP BY v.pid
  ),
  view_freq AS (
    -- 상품 번호로 실제 상품(노출 중인 대표상품)을 찾아 그 이름으로 센다 — 호출자가 적어 보낸 product_name 은 읽지 않는다
    SELECT lower(trim(p.name)) AS kw, sum(pp.cnt) AS cnt
    FROM per_product pp
    JOIN products p ON p.id = pp.pid
    WHERE p.deleted_at IS NULL
      AND p.parent_product_id IS NULL
      AND p.is_active = true
      AND p.option_only = false
      AND length(trim(p.name)) BETWEEN 2 AND 60
    GROUP BY lower(trim(p.name))
  ),
  combined AS (
    SELECT kw, sum(cnt) AS total_score
    FROM (
      SELECT kw, cnt FROM search_freq
      UNION ALL
      SELECT kw, cnt FROM view_freq
    ) t
    WHERE kw IS NOT NULL AND kw <> ''
    GROUP BY kw
    ORDER BY total_score DESC, kw
    LIMIT (SELECT n FROM lim)
  )
  SELECT array_agg(kw ORDER BY total_score DESC, kw) FROM combined;
$function$;

-- 권한 의도(본문 변화 없음 — 규칙 시험 migrationSecurityDefinerGrant 용 표기):
-- public-callable: track_behavior_event — 이 파일에서는 권한을 바꾸지 않는다(옛 코드가 배포된 동안 브라우저 호출 유지). 서버 전용 전환은 #930 에서 한다.
-- public-callable: get_trending_keywords — 상품·검색 화면(비로그인 포함)이 인기 검색어 표시용으로 호출한다.

