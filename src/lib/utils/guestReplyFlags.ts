// guestReplyFlags.ts — 빠른답변 '우선 자동 발송' 지정 항목(저장 API 2곳 공용). 조건마다 전체 중 1개만 지정된다.
export const GUEST_REPLY_FLAGS = [
  { field: 'guest_first_reply', rpc: 'set_canned_guest_first_reply', label: '비회원 첫 문의' },
  { field: 'guest_off_hours_reply', rpc: 'set_canned_guest_off_hours_reply', label: '비회원 영업시간 외 응답' },
] as const
