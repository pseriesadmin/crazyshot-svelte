-- Migration #880: 묶음 대화카드 문구 바로잡기 (예약 1건 기준)
-- 장비 여러 대인 예약의 취소·변경 카드가 '○○ 외 N건 알림'이라 취소·변경이라는 말이 없고 여러 예약처럼 읽혔다.
--  · 표기: '대표 상품명 외 N개 상품' (N = 장비 수 - 1)
--  · 예약취소·예약변경: 단건 카드와 같은 문장·카드 종류(RESERVATION_STATUS_CARD)·버튼 문구
-- 그 밖(권한·안내문장 우선·items 목록)은 #835 와 같다. 순서: Stage → Production (코드와 순서 무관).
-- ROLLBACK: #835 의 ② send_rental_chat_notification_batch 정의를 다시 실행.

CREATE OR REPLACE FUNCTION public.send_rental_chat_notification_batch(p_reservation_ids bigint[], p_notify_type text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user_id        UUID;
  v_session_id     UUID;
  v_content        TEXT;
  v_card_type      TEXT;
  v_button         TEXT;
  v_items          JSONB := '[]'::jsonb;
  v_first_product  TEXT;
  v_first_code     TEXT;
  v_first_deadline DATE;
  v_first_id       BIGINT;
  v_count          INT;
  v_label          TEXT;
  v_action_payload JSONB;
  rec              RECORD;
  v_custom         TEXT;
BEGIN
  IF p_reservation_ids IS NULL OR array_length(p_reservation_ids, 1) IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', '예약 ID가 필요합니다.');
  END IF;

  FOR rec IN
    SELECT rr.id, rr.user_id, COALESCE(ppar.name, p.name) AS product_name, rr.end_date::DATE AS end_date,
           COALESCE(rr.reservation_code, 'CZ-' || LPAD(rr.id::TEXT, 5, '0')) AS code
    FROM rental_reservations rr
    JOIN products p ON p.id = rr.product_id LEFT JOIN products ppar ON ppar.id = p.parent_product_id
    WHERE rr.id = ANY(p_reservation_ids)
    ORDER BY rr.id
  LOOP
    IF v_user_id IS NULL THEN
      v_user_id := rec.user_id;
    ELSIF v_user_id IS DISTINCT FROM rec.user_id THEN
      RETURN jsonb_build_object('ok', false, 'error', '서로 다른 사용자의 예약을 함께 처리할 수 없습니다.');
    END IF;

    v_items := v_items || jsonb_build_object(
      'reservation_no',  rec.code,
      'product_name',    rec.product_name,
      'return_deadline', rec.end_date::TEXT
    );

    IF v_first_product IS NULL THEN
      v_first_product  := rec.product_name;
      v_first_code     := rec.code;
      v_first_deadline := rec.end_date;
      v_first_id       := rec.id;
    END IF;
  END LOOP;

  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', '예약을 찾을 수 없습니다.');
  END IF;

  v_count := jsonb_array_length(v_items);
  -- order-wording-880
  v_label := CASE WHEN v_count > 1 THEN v_first_product || ' 외 ' || (v_count - 1)::TEXT || '개 상품' ELSE v_first_product END;

  v_content := CASE p_notify_type
    WHEN 'reservation_approval'      THEN v_label || ' 예약이 승인되었습니다'
    WHEN 'hold_expired'              THEN v_label || ' 예약 신청이 시간 초과로 취소되었습니다. 다시 예약해 주세요'
    WHEN 'reservation_cancelled'     THEN v_label || ' 예약이 취소되었습니다'
    WHEN 'payment_cancelled_reissue' THEN v_label || ' 예약변경이 진행중입니다. 기존 결제가 취소되어 예약 신청 상태로 변경되었습니다. 잠시 후 새 계약서가 발송됩니다'
    ELSE v_label || ' 알림'
  END;

  v_custom := private.card_text_override(p_notify_type, v_first_id, v_label, '{}'::jsonb);
  IF v_custom IS NOT NULL THEN
    v_content := v_custom;
  END IF;

  v_card_type := CASE
    WHEN p_notify_type IN ('hold_expired', 'reservation_cancelled', 'payment_cancelled_reissue') THEN 'RESERVATION_STATUS_CARD'
    ELSE p_notify_type
  END;

  v_action_payload := jsonb_build_object(
    'type',            v_card_type,
    'reservation_no',  v_first_code,
    'product_name',    v_first_product,
    'return_deadline', v_first_deadline::TEXT,
    'items',           v_items,
    'action_url',      '/account/rental'
  );

  v_button := CASE p_notify_type
    WHEN 'hold_expired'              THEN '예약 신청 취소'
    WHEN 'reservation_cancelled'     THEN '예약 취소 확인'
    WHEN 'payment_cancelled_reissue' THEN '예약변경 확인'
  END;
  IF v_button IS NOT NULL THEN
    v_action_payload := v_action_payload || jsonb_build_object('button_label', v_button);
  END IF;

  v_session_id := public.find_or_create_general_chat_session(v_user_id, v_first_id);

  INSERT INTO chat_messages (
    session_id, sender_type, message_type, content, action_payload, is_read
  ) VALUES (
    v_session_id, 'admin', 'action_card', v_content, v_action_payload, false
  );

  UPDATE chat_sessions SET updated_at = NOW() WHERE id = v_session_id;

  RETURN jsonb_build_object('ok', true, 'session_id', v_session_id, 'count', v_count);
END;
$function$;

-- 서버 전용 함수 — 기존 권한(service_role)만 유지
REVOKE ALL ON FUNCTION public.send_rental_chat_notification_batch(bigint[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.send_rental_chat_notification_batch(bigint[], text) TO service_role;
