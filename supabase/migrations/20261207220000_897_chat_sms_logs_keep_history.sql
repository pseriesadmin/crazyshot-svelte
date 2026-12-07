-- 897: 대화를 완전 삭제해도 문자 발송 기록은 남긴다 (2026-12-07, 독립 검수 지적)
-- #896 은 메시지 삭제 시 기록까지 지워져(CASCADE) 하루 발송 한도가 초기화되고 발송 이력이 사라졌다.
-- 메시지가 지워지면 message_id 만 비운다. 메시지당 1회 부분 고유 인덱스는 NULL 에 영향이 없다.

ALTER TABLE public.chat_sms_logs ALTER COLUMN message_id DROP NOT NULL;
ALTER TABLE public.chat_sms_logs DROP CONSTRAINT IF EXISTS chat_sms_logs_message_id_fkey;
ALTER TABLE public.chat_sms_logs
  ADD CONSTRAINT chat_sms_logs_message_id_fkey
  FOREIGN KEY (message_id) REFERENCES public.chat_messages(id) ON DELETE SET NULL;

-- ROLLBACK: DELETE FROM public.chat_sms_logs WHERE message_id IS NULL; 후 NOT NULL·ON DELETE CASCADE 로 복원
