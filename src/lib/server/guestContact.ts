// guestContact.ts — 비회원 답변 알림용 휴대폰 번호 (2026-12-18, Migration #922). 서버 전용.
// 번호는 chat_guest_contacts 에만 두고 채팅 메시지에는 쓰지 않는다. 상담원 화면에는 가린 번호만 나간다.

/** 휴대폰 번호(010 등)를 숫자만 남겨 검사한다. 형식이 맞지 않으면 null */
export function normalizeKrMobile(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 20) return null
  const d = raw.replace(/\D/g, '')
  return /^01[016789]\d{7,8}$/.test(d) ? d : null
}

/** 010-****-0014 형태. 숫자 11자리 또는 10자리 */
export function maskKrMobile(digits: string): string {
  const head = digits.slice(0, 3)
  const tail = digits.slice(-4)
  return `${head}-****-${tail}`
}
