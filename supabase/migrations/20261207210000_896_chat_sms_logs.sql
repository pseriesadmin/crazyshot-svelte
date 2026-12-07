-- 896: 상담 답변 문자 발송 기록 (2026-12-07, Stephen 지시)
-- chat_messages 는 고객과 공유하므로(service-operations §17) 발송 결과는 여기 서버 전용 표에만 둔다.
-- 부분 고유 인덱스로 메시지당 1회(발송 중·발송됨)를 DB 가 보장한다. 실패(failed)는 다시 보낼 수 있다.

CREATE TABLE IF NOT EXISTS public.chat_sms_logs (
  id            bigserial   PRIMARY KEY,
  message_id    uuid        NOT NULL REFERENCES public.chat_messages(id) ON DELETE CASCADE,
  session_id    uuid        NOT NULL,
  user_id       uuid        NOT NULL,
  admin_id      uuid        NOT NULL,
  phone_masked  text        NOT NULL,
  status        text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  error_message text,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS chat_sms_logs_once_idx
  ON public.chat_sms_logs (message_id) WHERE status IN ('pending', 'sent');
CREATE INDEX IF NOT EXISTS chat_sms_logs_session_idx ON public.chat_sms_logs (session_id);

ALTER TABLE public.chat_sms_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.chat_sms_logs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.chat_sms_logs_id_seq FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.chat_sms_logs TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.chat_sms_logs_id_seq TO service_role;

-- ROLLBACK: DROP TABLE IF EXISTS public.chat_sms_logs;
