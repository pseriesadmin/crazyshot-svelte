-- 931: '많이 본 순'·검색 인기 점수의 사람 수를 서버가 정한 방문자 기준으로 (2026-12-22, Stephen 지시 "많이 본 순도 고쳐")
--
-- 배경: #929·#930 으로 행동 기록은 서버만 남기고 서버가 방문자 키(event_data.vk — 회원 번호, 비로그인·임시 계정은 접속지 해시)를 붙인다.
--   그런데 '많이 본 순' 집계 3곳은 여전히 ① 조회 기록의 단순 횟수 ② 브라우저가 스스로 정한 접속 번호로 사람 수를 세어,
--   한 접속지가 접속 번호만 바꿔 가며 특정 상품을 부풀릴 수 있었다(접속지당 시간 1,500건 상한만 있음).
-- 변경(시그니처·반환형·실행 권한 그대로 — 현재 정의에서 세는 식 한 줄만 바꾼다. 정의가 예상과 다르면 예외로 멈춘다):
--   1) get_products_sorted · get_most_viewed_products: 조회 횟수 count(*) → 서로 다른 방문자 수
--      (방문자 키 vk → 회원 번호 → 접속 번호(코드 배포 전 기록) → 공용 'guest').
--      get_most_viewed_products 의 view_count 는 이제 "본 사람 수"다.
--   2) refresh_product_view_stats(검색 인기 점수 재료): 방문자 = vk 우선. 검색 클릭 기록(product_search_click_actors.actor_key)과 같은 표기를 쓴다
--      — 회원은 회원 번호, 접속지 해시는 's:' 접두. vk 가 없는 옛 기록은 기존 식 그대로. views_30d(횟수)는 그대로 횟수.
-- 영향: 적용 즉시 '많이 본 순'(get_products_sorted·get_most_viewed_products)은 옛 기록도 "횟수"가 아니라 "서로 다른 방문자 수"로 세어 순서가 일부 바뀐다
--   (vk 없는 옛 기록의 방문자 = 회원 번호 → 접속 번호. Production 모의: 3,509회 → 2,106명, 상위 20개 중 17개 유지).
--   refresh_product_view_stats 는 vk 없는 옛 기록을 기존 식 그대로 센다. 전환기에는 같은 사람이 옛 기록(접속 번호)과 새 기록(vk)으로 2명으로 세어질 수 있다.
-- 적용 순서: Stage → Production. #929 뒤 아무 때나(코드 배포 전에 적용해도 안전 — vk 가 없으면 기존 기준).
-- ROLLBACK: 세 함수를 #900(get_products_sorted) · #729 계열(get_most_viewed_products) · #779(refresh_product_view_stats) 본문으로 CREATE OR REPLACE.

DO $migrate$
DECLARE
  c_old_cnt   constant text := $$SELECT e.event_data->>'product_id' AS pid, count(*) AS cnt$$;
  c_new_cnt   constant text := $$SELECT e.event_data->>'product_id' AS pid, /* #931 서로 다른 방문자 수 */ count(DISTINCT coalesce(nullif(e.event_data->>'vk', ''), e.user_id::text, nullif(e.session_id, ''), 'guest')) AS cnt$$;
  c_old_actor constant text := $$coalesce(user_id::text, CASE WHEN session_id IS NOT NULL AND session_id <> '' THEN 's:' || session_id END) AS actor$$;
  c_new_actor constant text := $$/* #931 서버가 붙인 방문자 키 우선 */ coalesce(CASE WHEN event_data->>'vk' LIKE 'ip:%' THEN 's:' || (event_data->>'vk') ELSE nullif(event_data->>'vk', '') END, user_id::text, CASE WHEN session_id IS NOT NULL AND session_id <> '' THEN 's:' || session_id END) AS actor$$;
  r record;
  v_def text;
  v_new text;
BEGIN
  FOR r IN
    SELECT p.oid, p.proname FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace
       AND p.proname IN ('get_products_sorted', 'get_most_viewed_products', 'refresh_product_view_stats')
  LOOP
    v_def := pg_get_functiondef(r.oid);
    IF position('#931' in v_def) > 0 THEN
      RAISE NOTICE '931: % 는 이미 적용돼 있어 건너뜀', r.proname;
      CONTINUE;
    END IF;
    IF r.proname = 'refresh_product_view_stats' THEN
      v_new := replace(v_def, c_old_actor, c_new_actor);
    ELSE
      v_new := replace(v_def, c_old_cnt, c_new_cnt);
    END IF;
    IF v_new = v_def THEN
      RAISE EXCEPTION '931: % 본문 치환 실패 — 정의가 예상과 다르다', r.proname;
    END IF;
    EXECUTE v_new;
  END LOOP;

  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
        AND p.proname IN ('get_products_sorted', 'get_most_viewed_products', 'refresh_product_view_stats')
        AND position('#931' in pg_get_functiondef(p.oid)) > 0) <> 3 THEN
    RAISE EXCEPTION '931: 세 함수 모두에 적용되지 않았다';
  END IF;
END
$migrate$;
