-- 899: 상담 문자 발송 기록에 보낸 내용·받는 번호 식별값 추가 (2026-12-07, 보안 검수 지적 보강)
-- 비회원은 직원이 번호를 직접 넣으므로, 받는 번호별 한도와 "어느 번호에 무엇을 보냈는지" 확인할 근거가 필요하다.
-- 번호 원문은 두지 않는다: phone_hash = HMAC-SHA256(서버 비밀키, 'chat-sms:<숫자만>'), 화면 확인용은 기존 phone_masked.
-- 두 칸은 비워 둘 수 있게 만든다 — 배포 중인 이전 코드의 기록도 계속 들어가야 한다.

ALTER TABLE public.chat_sms_logs ADD COLUMN IF NOT EXISTS phone_hash text;
ALTER TABLE public.chat_sms_logs ADD COLUMN IF NOT EXISTS body text;

CREATE INDEX IF NOT EXISTS chat_sms_logs_number_idx ON public.chat_sms_logs (phone_hash, created_at);
CREATE INDEX IF NOT EXISTS chat_sms_logs_created_idx ON public.chat_sms_logs (created_at);

-- ROLLBACK: DROP INDEX IF EXISTS public.chat_sms_logs_number_idx, public.chat_sms_logs_created_idx;
--           ALTER TABLE public.chat_sms_logs DROP COLUMN IF EXISTS phone_hash, DROP COLUMN IF EXISTS body;
