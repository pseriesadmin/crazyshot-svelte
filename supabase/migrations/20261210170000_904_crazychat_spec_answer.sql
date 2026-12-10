-- 904: 크레이지챗 "사양 답변" 스위치와 관찰 기록 분류 추가 (Stephen 확정 2026-12-10 — 완성 즉시 켜기)
-- 코드 배포 전에 먼저 적용한다(설정 화면이 두 컬럼을 읽는다).
-- 마스터(agent_enabled)가 꺼져 있으면 이 스위치가 켜져 있어도 동작하지 않는다.
-- 롤백: ALTER TABLE public.crazychat_settings DROP COLUMN spec_enabled, DROP COLUMN spec_observe;
--       intent CHECK는 'spec'을 뺀 목록으로 재생성(먼저 intent='spec' 행 삭제).

ALTER TABLE public.crazychat_settings
  ADD COLUMN IF NOT EXISTS spec_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS spec_observe boolean NOT NULL DEFAULT false;

UPDATE public.crazychat_settings SET spec_enabled = true;

ALTER TABLE public.crazychat_query_observations DROP CONSTRAINT IF EXISTS crazychat_query_observations_intent_check;
ALTER TABLE public.crazychat_query_observations
  ADD CONSTRAINT crazychat_query_observations_intent_check
  CHECK (intent IN ('reservation_status', 'return_date', 'doc_status', 'payment_status', 'time_change', 'extend', 'call_agent', 'doc_guide', 'recommend', 'spec'));
