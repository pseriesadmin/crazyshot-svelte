-- Migration #924 — 출고검수 대화카드는 삭제 불가 (2026-12-19, Stephen 지시)
-- 고객에게 전달된 '대여상품 출고검수' 카드를 지우면 전달 기록(등록확인)과 어긋나므로 결제·계약·쿠폰 카드와 같이 삭제를 막는다.
-- #733 의 cms_delete_chat_message 를 막힌 카드 목록만 늘려 다시 정의한다(나머지 동작 동일). 목록은 src/lib/utils/chatMessageDelete.ts 와 같아야 한다(테스트가 대조).
-- 롤백: #733 의 함수 정의로 되돌린다(IN 목록에서 'release_inspection' 제거).

CREATE OR REPLACE FUNCTION public.cms_delete_chat_message(p_message_id uuid, p_admin_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_msg  public.chat_messages%ROWTYPE;
  v_type text;
BEGIN
  SELECT * INTO v_msg FROM public.chat_messages WHERE id = p_message_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MESSAGE_NOT_FOUND';
  END IF;
  IF v_msg.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'ALREADY_DELETED';
  END IF;
  IF v_msg.sender_type = 'user' THEN
    RAISE EXCEPTION 'CUSTOMER_MESSAGE_NOT_DELETABLE';
  END IF;

  v_type := v_msg.action_payload->>'type';
  IF v_type IN ('contract_link', 'contract_signed', 'payment_request', 'PAYMENT_REQUEST_CARD',
                'coupon_issued', 'COUPON_GIFT_CARD', 'refund_failed', 'release_inspection') THEN
    RAISE EXCEPTION 'CARD_TYPE_NOT_DELETABLE:%', v_type;
  END IF;

  INSERT INTO public.chat_message_deletions (
    message_id, session_id, original_sender_type, original_message_type,
    original_content, original_action_payload, original_admin_only, deleted_by
  ) VALUES (
    v_msg.id, v_msg.session_id, v_msg.sender_type::text, v_msg.message_type::text,
    v_msg.content, v_msg.action_payload, COALESCE(v_msg.admin_only, false), p_admin_id
  );

  UPDATE public.chat_messages
     SET content        = '대화가 삭제되었습니다.',
         message_type   = 'system',
         action_payload = jsonb_build_object('type', 'message_deleted'),
         deleted_at     = now(),
         deleted_by     = p_admin_id
   WHERE id = p_message_id;

  RETURN jsonb_build_object('ok', true, 'message_id', p_message_id);
END;
$$;

REVOKE ALL ON FUNCTION public.cms_delete_chat_message(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.cms_delete_chat_message(uuid, uuid) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_delete_chat_message(uuid, uuid) TO service_role;
