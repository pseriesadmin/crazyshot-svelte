// PRD.1.7 — 대화형 렌탈예약 어시스턴트 시스템 V1.0

export type ChatSessionStatus = 'open' | 'pending' | 'closed'
export type ChatContextType = 'general' | 'product_inquiry' | 'reservation' | 'payment' | 'return'
export type ChatSenderType = 'user' | 'admin' | 'ai'
export type ChatMessageType = 'text' | 'action_card' | 'image' | 'system'
export type CsRecordStatus = 'new' | 'in_progress' | 'resolved'

// PRD.1.7.5 — 액션 카드 6종
export type ActionCardType =
  | 'PRODUCT_CARD'
  | 'RESERVATION_STATUS_CARD'
  | 'PAYMENT_REQUEST_CARD'
  | 'RETURN_REGISTRATION_CARD'
  | 'SHIPMENT_TRACKING_CARD'
  | 'COUPON_GIFT_CARD'
  // 관리자 발행 액션
  | 'identity_request'
  | 'reservation_hold'      // 예약 신청 접수 알림 (고객 수신)
  | 'reservation_approval'
  | 'payment_request'
  | 'shipment_notify'
  | 'tracking_notify'   // 운송장 번호 발송 알림 (고객 수신, RSV-B-B4)
  | 'rental_confirm'        // 대여확인(수령확인) 알림 (고객 수신)
  | 'return_remind'
  | 'coupon_issued'
  | 'contract_link'    // 전자계약 서명 링크 발송 (고객 수신)
  | 'contract_signed'  // 전자계약 서명 완료 알림 (관리자 수신)
  | 'late_fee_paid'    // 연체료 결제 완료 알림 (고객 수신, 고객 결제·관리자 결제 확인 공용 — lateFeeNotify.ts)
  | 'refund_failed'    // 환불 RPC 실패 알림 (관리자 전용, admin_only=true)
  | 'message_deleted'  // 관리자가 삭제한 대화 표시(Migration #733, message_type='system')
  | 'coupon_duplicate_warning'  // 이미 보유한 쿠폰 재선물 경고 (관리자 전용, admin_only=true)
  // 자동답변 메타데이터 (message_type: 'text', sender_type: 'admin')
  | 'crazychat_reply'     // 크레이지챗(조회·접수·AI)이 보낸 텍스트 답변 표시 — 관리자 화면 배지 전용, 고객 화면 미노출
  | 'auto_canned_reply'   // 빠른답변 자동매칭 성공 (하이브리드 1단계, AI 호출 전)
  // GSD-17: 관리자 @ 멘션 상품 카드 / GSD-20: 이미지·CTA 있는 자동응답 카드
  | 'product_link'
  | 'canned_cta'
  // 빠른문의 답변 완료 알림 (고객 수신) — add_cs_reply RPC(Migration 302)
  | 'INQUIRY_REPLY_CARD'
  // 빠른문의 신규 등록 알림 (관리자 수신) — submit_cs_post RPC(Migration 328)
  | 'INQUIRY_NEW_CARD'
  // 본인증명/외국인증명 등록 확인요청 (관리자 전용, admin_only=true) — upload-doc(Migration 526)
  | 'identity_review_request'
  // 본인증명/외국인증명 관리자 승인 완료 알림 (고객 수신) — cms/approve-doc(Migration 526)
  | 'identity_approved'
  // 예약 취소 요청 (고객 발신, 마감 후~대여 시작 전 — 고객·관리자 양쪽 채팅에 동시 노출, 관리자가 수동 처리)
  | 'cancel_request'
  // 예약 취소 문의 (고객 발신, 배송형 배송 당일 09시 이후·반출 후 — 고객 CTA 는 대여 정보, 관리자 CTA 는 예약 패널)
  | 'cancel_inquiry'
  // 고객 반납정보 등록 완료 알림 (고객 발신 — 고객·관리자 양쪽 채팅에 노출, 관리자 CTA 는 예약 패널의 검수 탭, 고객은 안내 문구만)
  | 'return_submitted'
  // 대여상품 출고검수 — 수령 전 관리자가 등록한 상품 사진 묶음을 고객에게 전달(관리자 발신, Migration #923)
  | 'release_inspection'
  // 비회원이 답변 알림용 번호를 등록함 (관리자 전용 system 메시지, admin_only=true — 문자 보내기 버튼 노출 신호)
  | 'guest_contact_registered'

export type ActionCardButtonColor = 'purple' | 'red' | 'green' | 'orange'

// 관리자 CTA 레이어 모달(ActionCard.svelte → AdminChatPanel.svelte)이 카드 타입별로 서로 다른
// 컴포넌트를 마운트하기 위한 요청 shape. 전부 컴포넌트 직접 마운트이며 iframe·CMS 페이지 전체
// embed 아님(Stephen 요청: "필요한 요소 레이아웃만"):
//   'reservation'         → RentalDetailPanel (대여정보/계약서 탭)
//   'contract-preview'    → ContractTemplatePreviewModal(viewOnly) — 고객이 보는 계약서 미리보기
//   'inquiry'             → PcInquiryPanel — 고객의 빠른문의 답변 목록
//   'inquiry-reply-form'  → InquiryReplyForm — 관리자용 빠른문의 답변 등록 화면
//   'coupon'              → CouponTabContent — 고객 확인용 쿠폰함 화면
//   'empty'               → CMS에서 보여줄 화면이 없음 안내
export type CtaModalRequest =
  | { kind: 'reservation'; title: string; reservationId: number; menuUrl: string | null; initialTab?: 'rental' | 'contract' | 'inspection' }
  | { kind: 'contract-preview'; title: string; contractId: string; reservationId: number }
  | { kind: 'customer-contract'; title: string; url: string }
  | { kind: 'inquiry'; title: string }
  | { kind: 'inquiry-reply-form'; title: string; postId: string }
  | { kind: 'coupon'; title: string }
  | { kind: 'empty'; title: string }

export interface ActionPayload {
  type: ActionCardType
  // 공통
  reservation_id?: string
  reservation_no?: string
  product_name?: string
  // RESERVATION_STATUS_CARD — "YYYY-MM-DD ~ YYYY-MM-DD" 형식 대여기간 표시용
  rental_period?: string
  product_image?: string       // Cloudinary public_id
  // release_inspection — chat-attachments 안의 사진(저장 경로·표시 이름)
  release_images?: { path: string; name: string }[]
  button_label?: string
  button_color?: ActionCardButtonColor
  action_url?: string
  // PAYMENT_REQUEST_CARD
  amount?: number
  expires_at?: string          // ISO 8601
  // PAYMENT_REQUEST_CARD — 연체료 결제 전용 (late_fees 테이블 기반)
  late_fee_id?: string         // late_fees.id (UUID)
  fee_amount?: number          // 연체료 금액 (원)
  hours_late?: number          // 연체 시간 (정수)
  // SHIPMENT_TRACKING_CARD
  tracking_number?: string
  carrier?: string
  carrier_url?: string
  // COUPON_GIFT_CARD
  coupon_code?: string
  discount_label?: string      // "20% 할인" / "5,000원 할인"
  coupon_id?: string           // 발급 대상 쿠폰 UUID (승인 전 대기 단계에서 사용)
  approval_status?: 'pending' | 'approved' | 'rejected'  // 관리자 승인 대기 상태
  // PRODUCT_CARD
  product_id?: string
  // product_link 카드 (GSD-17: 관리자 @ 멘션 삽입) — PRODUCT_CARD(AI 추천)도 공유
  product_slug?: string
  product_price?: number  // 24시간 기준 가격 (원)
  // RETURN_REGISTRATION_CARD
  return_deadline?: string     // ISO 8601
  return_methods?: string[]    // ['택배', '직접 방문']
  // reservation_approval 통합 카드(Migration 275) — 체크아웃 배치로 2건 이상 동시 승인 시
  // 상품별 개별 카드 대신 하나의 카드 안에 항목 목록으로 표시(items.length > 1일 때만 사용)
  items?: Array<{ reservation_no: string; product_name: string; return_deadline?: string }>
  // reservation_hold 카드 전용(Migration 471) — 함께 예약된 옵션상품(reservation_options)
  options?: Array<{ name: string; qty: number }>
  // 만료 처리
  is_expired?: boolean
  // 자동답변 전용
  canned_response_id?: string
  // canned_cta 전용 — 서식 본문의 이미지·동영상 썸네일(최대 6개). 눌러서 확대/재생
  media?: Array<{ type: 'image'; url: string; alt: string } | { type: 'youtube'; videoId: string }>
  // canned_cta 전용 — 비회원 우선 자동답변 카드에 휴대폰 연락처 입력칸을 보인다(2026-12-18)
  collect_phone?: boolean
  // contract_link(전자계약서명) — 관리자 CTA 모달에서 ContractTemplatePreviewModal(viewOnly)로
  // 고객이 보는 계약서를 미리보기하기 위한 contracts.id
  contract_id?: string
  // INQUIRY_REPLY_CARD(답변 확인하기) — 관련 cs_posts.id (현재는 관리자 CTA 모달에서 미사용,
  // 세션의 customer 전체 빠른문의 목록을 보여주므로 특정 게시글 단위 식별은 불필요하지만
  // 향후 단건 하이라이트 등에 대비해 payload에는 유지)
  post_id?: string
}

export interface ChatSession {
  id: string
  user_id: string
  admin_id: string | null
  status: ChatSessionStatus
  context_type: ChatContextType
  context_id: string | null
  // context_type='reservation' 전용 — context_id(uuid)로는 rental_reservations.id(bigint)를
  // 담을 수 없어 신설된 전용 컬럼(Migration 279)
  context_reservation_id: number | null
  created_at: string
  updated_at: string
  // 진짜 "마지막 대화 시각"(chat_messages INSERT 트리거만 갱신) — 답변모드 전환·상태전환 등
  // 관리성 RPC는 이 컬럼을 건드리지 않는다(Migration 559, service-operations.md류 원칙과
  // 동일하게 updated_at과 분리). 세션 목록 시간 표시는 이 값을 우선 사용한다.
  last_message_at: string | null
  closed_at: string | null
  // 고객이 대화목록을 삭제한 시각(Migration 688) — 고객 화면은 이 시각 이후 메시지만 표시, 관리자 화면은 무관
  customer_cleared_at?: string | null
  // 조인 데이터 (클라이언트 렌더링용)
  user_name?: string
  user_handle?: string
  unread_count?: number
  last_message_content?: string
  last_message_sender?: string
  is_urgent?: boolean  // 마지막 고객 메시지가 CS_ESCALATE로 분류되고 이후 관리자 응답이 없는 경우
  user_blacklisted?: boolean  // 고객이 블랙리스트(user_profiles.blacklisted) — 관리자 세션 목록 경고 배지용
  manual_mode?: boolean  // GSD-8: true면 이 세션의 자동응답(AI+캔드) 스킵 (마이그레이션 230)
}

export interface ChatMessage {
  id: string
  session_id: string
  sender_type: ChatSenderType
  content: string | null
  message_type: ChatMessageType
  action_payload: ActionPayload | null
  is_read: boolean
  created_at: string
  is_bookmarked?: boolean  // GSD-12: 관리자 북마크 여부 — 클라이언트 집계 시 병합
  admin_only?: boolean     // Migration #404 — true면 관리자에게만 보이는 카드(경고·검토요청 등)
  /** 관리자가 삭제한 대화(Migration #733) — 삭제되면 행이 '대화가 삭제되었습니다.' 시스템 메시지로 바뀌고 이 값이 채워진다 */
  deleted_at?: string | null
  send_failed?: boolean    // 클라이언트 전용 — 자동 재시도까지 실패한 내 임시 메시지("다시 보내기" 표시). DB 컬럼 아님
}

export interface ChatIntentLog {
  id: string
  message_id: string
  intent: ChatIntent
  confidence: number
  raw_response: Record<string, unknown> | null
  processed_at: string
}

export interface CsRecord {
  id: string
  session_id: string
  user_id: string
  category: string | null
  status: CsRecordStatus
  summary: string | null
  admin_note: string | null
  /** 등록한 관리자 id — 기존 메모·자동 요약은 null */
  created_by?: string | null
  /** 서버가 목록 조회 때 붙이는 등록 관리자 아이디(이메일 앞부분) */
  created_by_label?: string | null
  created_at: string
  updated_at: string
}

// PRD.1.7.4 — Claude AI 의도 분류
export type ChatIntent =
  | 'RESERVATION_INQUIRY'
  | 'PAYMENT_REQUEST'
  | 'RETURN_GUIDE'
  | 'PRODUCT_RECOMMEND'
  | 'CS_ESCALATE'
  | 'GENERAL'

export interface ChatIntentResponse {
  intent: ChatIntent
  confidence: number
  reply: string
  action_card?: ActionPayload
}

// API 요청/응답 타입
export interface CreateSessionRequest {
  context_type?: ChatContextType
  context_id?: string
  context_reservation_id?: number
}

export interface SendMessageRequest {
  session_id: string
  content: string
  message_type?: ChatMessageType
}

export interface SendMessageResponse {
  user_message: ChatMessage
  ai_message: ChatMessage | null
  intent_log: ChatIntentLog | null
}

