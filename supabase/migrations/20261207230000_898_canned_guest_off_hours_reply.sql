-- 898: 비회원 '비회원 영업시간 외 응답' (2026-12-07, Stephen 지시)
-- 빠른답변 1개를 지정하면 영업시간 외(22:00~09:00 KST) 비회원 문의에 하룻밤 1회 보낸다.
-- 지정은 동시에 1개만(부분 고유 인덱스). 교체는 set_canned_guest_off_hours_reply(서버 전용)로 원자 처리한다.

ALTER TABLE public.canned_responses
  ADD COLUMN IF NOT EXISTS guest_off_hours_reply boolean NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS canned_responses_guest_off_hours_reply_one
  ON public.canned_responses ((true)) WHERE guest_off_hours_reply;

ALTER TABLE public.chat_sessions
  ADD COLUMN IF NOT EXISTS guest_off_hours_reply_sent_at timestamptz;

COMMENT ON COLUMN public.chat_sessions.guest_off_hours_reply_sent_at IS
  '비회원 비회원 영업시간 외 응답을 마지막으로 보낸 시각(하룻밤 1회 선점용).';

CREATE OR REPLACE FUNCTION public.set_canned_guest_off_hours_reply(p_id uuid, p_on boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF p_on THEN
    PERFORM pg_advisory_xact_lock(hashtext('canned_guest_off_hours_reply'));
    UPDATE canned_responses SET guest_off_hours_reply = false WHERE guest_off_hours_reply AND id <> p_id;
  END IF;
  UPDATE canned_responses SET guest_off_hours_reply = p_on WHERE id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CANNED_NOT_FOUND';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.set_canned_guest_off_hours_reply(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_canned_guest_off_hours_reply(uuid, boolean) TO service_role;

-- ROLLBACK:
--   DROP FUNCTION IF EXISTS public.set_canned_guest_off_hours_reply(uuid, boolean);
--   DROP INDEX IF EXISTS public.canned_responses_guest_off_hours_reply_one;
--   ALTER TABLE public.canned_responses DROP COLUMN IF EXISTS guest_off_hours_reply;
--   ALTER TABLE public.chat_sessions DROP COLUMN IF EXISTS guest_off_hours_reply_sent_at;
