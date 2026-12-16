-- 909: 상담 첨부파일은 그 대화의 당사자와 CMS 직원만 연다 (2026-12-15, Stephen 지시 — 고객·대여주문 정보 유출 방어)
-- 결함: chat-attachments 저장소의 읽기·올리기 규칙이 "로그인한 사람이면 누구나"였다. 비회원 상담용 익명 계정도 로그인 상태라서
--       누구든 다른 고객의 첨부파일 목록과 파일을 받을 수 있었다.
-- 변경: 파일 경로의 첫 칸(대화 id)이 내 대화이거나, 내 계정으로 합쳐진 비회원 대화일 때만 허용. CMS 직원은 기존대로 전체.
--       화면 코드는 바꾸지 않는다(고객은 지금도 자기 대화 경로에만 올리고 연다).

CREATE OR REPLACE FUNCTION public.can_access_chat_attachment(p_name text, p_write boolean DEFAULT false) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT auth.uid() IS NOT NULL AND (
    public.is_cms_user()
    OR EXISTS (SELECT 1 FROM public.chat_sessions s WHERE s.user_id = auth.uid() AND s.id::text = split_part(p_name, '/', 1))
    -- 비회원 상담이 회원 계정으로 합쳐지면 메시지만 옮겨지고 파일은 옛 대화 경로에 남는다 — 읽기만 이어서 허용
    OR (NOT COALESCE(p_write, false) AND EXISTS (SELECT 1 FROM public.chat_guest_merge_log g WHERE g.member_user_id = auth.uid() AND g.guest_session_id::text = split_part(p_name, '/', 1)))
  );
$function$;
REVOKE ALL ON FUNCTION public.can_access_chat_attachment(text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_chat_attachment(text, boolean) TO authenticated, service_role;

ALTER POLICY chat_attach_select ON storage.objects TO authenticated
  USING (bucket_id = 'chat-attachments' AND public.can_access_chat_attachment(name));
ALTER POLICY chat_attach_upload ON storage.objects TO authenticated
  WITH CHECK (bucket_id = 'chat-attachments' AND public.can_access_chat_attachment(name, true));

-- 되돌리기: ALTER POLICY chat_attach_select ON storage.objects TO public USING (bucket_id = 'chat-attachments' AND auth.role() = 'authenticated');
--           ALTER POLICY chat_attach_upload ON storage.objects TO public WITH CHECK (bucket_id = 'chat-attachments' AND auth.role() = 'authenticated');
