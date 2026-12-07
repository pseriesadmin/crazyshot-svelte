-- 895: 비회원 첫 문의 우선 자동응답 (2026-12-07, Stephen 지시)
-- 빠른답변 1개를 '비회원 첫 문의 시 먼저 보내기'로 지정하면 비회원 상담에서 대화당 1회, 키워드와 무관하게 먼저 보낸다.
-- 지정은 동시에 1개만(부분 고유 인덱스). 교체는 set_canned_guest_first_reply(서버 전용)로 원자 처리한다.

ALTER TABLE public.canned_responses
  ADD COLUMN IF NOT EXISTS guest_first_reply boolean NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS canned_responses_guest_first_reply_one
  ON public.canned_responses ((true)) WHERE guest_first_reply;

ALTER TABLE public.chat_sessions
  ADD COLUMN IF NOT EXISTS guest_first_reply_sent_at timestamptz;

COMMENT ON COLUMN public.chat_sessions.guest_first_reply_sent_at IS
  '비회원 첫 문의 우선 자동응답을 보낸 시각(대화당 1회 선점용). NULL = 아직 안 보냄.';

CREATE OR REPLACE FUNCTION public.set_canned_guest_first_reply(p_id uuid, p_on boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF p_on THEN
    -- 동시에 두 항목을 지정해도 고유 인덱스 충돌 없이 마지막 지정이 남도록 직렬화
    PERFORM pg_advisory_xact_lock(hashtext('canned_guest_first_reply'));
    UPDATE canned_responses SET guest_first_reply = false WHERE guest_first_reply AND id <> p_id;
  END IF;
  UPDATE canned_responses SET guest_first_reply = p_on WHERE id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CANNED_NOT_FOUND';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.set_canned_guest_first_reply(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_canned_guest_first_reply(uuid, boolean) TO service_role;

-- ROLLBACK:
--   DROP FUNCTION IF EXISTS public.set_canned_guest_first_reply(uuid, boolean);
--   DROP INDEX IF EXISTS public.canned_responses_guest_first_reply_one;
--   ALTER TABLE public.canned_responses DROP COLUMN IF EXISTS guest_first_reply;
--   ALTER TABLE public.chat_sessions DROP COLUMN IF EXISTS guest_first_reply_sent_at;
