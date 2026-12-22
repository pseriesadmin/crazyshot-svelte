-- 930: 인기 검색어·조회 기록 조작 방어 2단계 — 기록 기능 3개를 서버 전용으로 (2026-12-22, Stephen 승인 "1·2단계 모두")
--
-- 배경: #929 로 기능 안의 상한·신원 고정을 넣었지만, 방문자가 DB 로 직접 부를 수 있는 한 접속지 기준 횟수 제한을 걸 수 없다
--   (방문자 키를 스스로 정해 여러 사람인 척할 수 있음). 코드가 서버 경유로 바뀐 뒤(검색 API·`/api/track/event`·`/api/search/click`,
--   서버가 접속지별 횟수 제한 + 접속지 해시 방문자 키를 넘김) 직접 호출 길을 닫는다.
-- 변경: search_products · track_behavior_event · record_search_click 의 실행 권한을 PUBLIC·anon·authenticated 에서 회수, service_role 만 남긴다.
--   get_trending_keywords 는 화면 표시용 읽기라 그대로 둔다(#929 로 개수·기간·기준 제한).
-- ⛔ 적용 순서: #929 → 코드 배포 → #930. 코드보다 먼저 적용하면 고객 검색·상품 목록 폴백·행동 기록·검색 클릭 기록이 멈춘다.
--   배포 직후 옛 화면을 열어 둔 브라우저의 행동 기록·검색 클릭은 새로 고칠 때까지 저장되지 않는다(화면 동작에는 영향 없음 — 실패를 무시하는 기록).
-- 적용 뒤 확인: has_function_privilege('anon'|'authenticated'|'service_role', …) = false·false·true.
--   행동 기록 표(user_behavior_events)의 직접 쓰기도 닫는다 — 옛 정책 ube_user_insert(#52)가 로그인 계정(임시 계정 포함)의 직접 INSERT 를 허용해,
--   함수의 입력 검사·횟수 제한·서버가 붙이는 방문자 키를 모두 건너뛸 수 있었다. 앱은 이 표에 직접 쓰지 않는다(CMS 통계는 읽기만 — 읽기 정책 유지).
-- ROLLBACK: GRANT EXECUTE ON FUNCTION … TO PUBLIC, anon, authenticated; (세 함수) /
--   GRANT INSERT ON public.user_behavior_events TO authenticated; + #52 의 ube_user_insert 정책 재생성

REVOKE ALL ON FUNCTION public.search_products(text, text, integer, integer, text, uuid, text[]) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.search_products(text, text, integer, integer, text, uuid, text[]) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.search_products(text, text, integer, integer, text, uuid, text[]) TO service_role;

REVOKE ALL ON FUNCTION public.track_behavior_event(uuid, text, character varying, jsonb, text, character varying, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.track_behavior_event(uuid, text, character varying, jsonb, text, character varying, text) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.track_behavior_event(uuid, text, character varying, jsonb, text, character varying, text) TO service_role;

REVOKE ALL ON FUNCTION public.record_search_click(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.record_search_click(uuid, uuid) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_search_click(uuid, uuid) TO service_role;

DROP POLICY IF EXISTS ube_user_insert ON public.user_behavior_events;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.user_behavior_events FROM PUBLIC, anon, authenticated;
