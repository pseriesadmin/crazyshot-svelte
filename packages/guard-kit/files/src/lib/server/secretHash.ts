// 인증번호·일회용 링크 값의 해시 저장 공용 규칙 (2026-11-16, Migration #833·#834)
//
// DB에는 원문 대신 해시만 둔다 — DB를 들여다볼 수 있는 사람(백업·조회 권한·로그)이 값을 그대로 읽어 쓰지 못하게 한다.
//   · 인증번호(phone_otps·legacy_claim_otps): sha256("<행 id>:<번호>") — SQL(verify_and_update_phone)도 같은 식으로 계산한다. 식을 바꾸면 양쪽을 함께 바꾼다.
//     한계: 6자리 숫자라 해시만으로는 대입 추측을 막지 못한다. 실제 방어는 3분 만료·틀린 입력 제한이다.
//   · 링크 값(admin_invite_tokens·admin_password_recovery_tokens): sha256("<링크 값>") — 값 자체가 길고 무작위(복구 링크 48자·초대 링크 64자 hex)라 해시에서 되돌릴 수 없다.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

const HEX64 = /^[0-9a-f]{64}$/

export function hashOtpCode(id: string, code: string): string {
  return createHash('sha256').update(`${id}:${code}`).digest('hex')
}

export interface StoredOtp {
  id: string
  code_hash?: string | null
  /** 전환 기간(#833 적용 ~ 새 코드 배포 직후 3분)의 옛 원문 행 — #834 적용 뒤에는 항상 비어 있다 */
  code?: string | null
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/** 입력한 인증번호가 저장된 행과 맞는지 — 해시가 있으면 해시만 본다(원문 칸은 해시가 없을 때만) */
export function storedOtpMatches(row: StoredOtp, input: string): boolean {
  if (!input) return false
  if (typeof row.code_hash === 'string' && row.code_hash !== '') {
    return HEX64.test(row.code_hash) && safeEqual(hashOtpCode(row.id, input), row.code_hash)
  }
  return typeof row.code === 'string' && row.code !== '' && safeEqual(row.code, input)
}

/** 일회용 링크 값(48자 hex) 새로 만들기 — 초대 링크는 DB 함수 cms_create_invite_token 이 64자 hex 로 만든다 */
export function newLinkToken(): string {
  return randomBytes(24).toString('hex')
}

export function hashLinkToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}
