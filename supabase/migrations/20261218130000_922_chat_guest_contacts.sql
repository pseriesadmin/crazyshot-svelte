-- 922: 비회원 답변 알림용 휴대폰 번호 보관 (2026-12-18, Stephen 지시 — 시안 "비회원 답변 알림")
-- 번호는 채팅 메시지가 아니라 이 테이블에만 둔다 → 상담원 화면에는 가린 번호만 나가고, 답변 알림 문자 발송에만 쓴다.
-- 삭제: 상담 종료(status='closed') 즉시 + 마지막 대화 후 7일 경과 시 매일 정리. 서버(service_role) 전용 — 화면 권한 전부 차단.

CREATE TABLE IF NOT EXISTS public.chat_guest_contacts (
  session_id   uuid PRIMARY KEY REFERENCES public.chat_sessions(id) ON DELETE CASCADE,
  phone        text NOT NULL CHECK (phone ~ '^01[016789][0-9]{7,8}$'),
  consented_at timestamptz NOT NULL DEFAULT now(),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.chat_guest_contacts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chat_guest_contacts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.chat_guest_contacts TO service_role;

COMMENT ON TABLE public.chat_guest_contacts IS
  '비회원 상담의 답변 알림용 휴대폰 번호(서버 전용). 상담 종료 즉시·마지막 대화 7일 후 삭제.';

-- 상담이 종료되면 번호를 즉시 지운다
CREATE OR REPLACE FUNCTION public.chat_guest_contacts_purge_on_close()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  DELETE FROM public.chat_guest_contacts WHERE session_id = NEW.id;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.chat_guest_contacts_purge_on_close() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_chat_guest_contacts_purge_on_close ON public.chat_sessions;
CREATE TRIGGER trg_chat_guest_contacts_purge_on_close
  AFTER UPDATE OF status ON public.chat_sessions
  FOR EACH ROW
  WHEN (NEW.status = 'closed' AND OLD.status IS DISTINCT FROM 'closed')
  EXECUTE FUNCTION public.chat_guest_contacts_purge_on_close();

-- 방치된 상담: 마지막 대화 후 7일이 지나면 삭제(매일 03:17 KST = 18:17 UTC)
CREATE OR REPLACE FUNCTION public.purge_stale_chat_guest_contacts()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE v_count integer;
BEGIN
  DELETE FROM public.chat_guest_contacts c
  USING public.chat_sessions s
  WHERE s.id = c.session_id
    AND COALESCE(s.last_message_at, s.updated_at, c.created_at) < now() - interval '7 days';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.purge_stale_chat_guest_contacts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_stale_chat_guest_contacts() TO service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'purge_stale_chat_guest_contacts') THEN
    PERFORM cron.unschedule('purge_stale_chat_guest_contacts');
  END IF;
END $$;

SELECT cron.schedule('purge_stale_chat_guest_contacts', '17 18 * * *', $$SELECT public.purge_stale_chat_guest_contacts();$$);

-- ROLLBACK:
--   SELECT cron.unschedule('purge_stale_chat_guest_contacts');
--   DROP FUNCTION IF EXISTS public.purge_stale_chat_guest_contacts();
--   DROP TRIGGER IF EXISTS trg_chat_guest_contacts_purge_on_close ON public.chat_sessions;
--   DROP FUNCTION IF EXISTS public.chat_guest_contacts_purge_on_close();
--   DROP TABLE IF EXISTS public.chat_guest_contacts;
