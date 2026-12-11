// 인증번호·일회용 링크 해시 저장 규칙 (Migration #833·#834)
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { hashLinkToken, hashOtpCode, newLinkToken, storedOtpMatches } from '$lib/server/secretHash'

const ID = '11111111-2222-3333-4444-555555555555'

describe('secretHash — 인증번호', () => {
  it('해시는 sha256("<id>:<번호>") — SQL(verify_and_update_phone)과 같은 식', () => {
    expect(hashOtpCode(ID, '123456')).toBe(createHash('sha256').update(`${ID}:123456`).digest('hex'))
    expect(hashOtpCode(ID, '123456')).not.toBe(hashOtpCode('99999999-2222-3333-4444-555555555555', '123456'))
  })

  it('해시가 있는 행은 해시로만 판정한다(원문 칸이 남아 있어도 무시)', () => {
    const row = { id: ID, code_hash: hashOtpCode(ID, '123456'), code: '999999' }
    expect(storedOtpMatches(row, '123456')).toBe(true)
    expect(storedOtpMatches(row, '999999')).toBe(false)
    expect(storedOtpMatches(row, '')).toBe(false)
  })

  it('깨진 해시 값은 항상 불일치', () => {
    expect(storedOtpMatches({ id: ID, code_hash: 'not-a-hash' }, '123456')).toBe(false)
    expect(storedOtpMatches({ id: ID, code_hash: '123456' }, '123456')).toBe(false)
  })

  it('전환 기간의 옛 원문 행(해시 없음)은 원문으로 판정, 둘 다 없으면 불일치', () => {
    expect(storedOtpMatches({ id: ID, code_hash: null, code: '123456' }, '123456')).toBe(true)
    expect(storedOtpMatches({ id: ID, code_hash: null, code: '123456' }, '123457')).toBe(false)
    expect(storedOtpMatches({ id: ID, code_hash: null, code: null }, '123456')).toBe(false)
    expect(storedOtpMatches({ id: ID }, '')).toBe(false)
  })
})

describe('secretHash — 일회용 링크 값', () => {
  it('48자 hex 무작위 값, 해시는 sha256 hex', () => {
    const a = newLinkToken()
    expect(a).toMatch(/^[0-9a-f]{48}$/)
    expect(newLinkToken()).not.toBe(a)
    expect(hashLinkToken(a)).toBe(createHash('sha256').update(a).digest('hex'))
  })
})

// 원문 저장 재발 방지 — 서버 코드가 인증번호·링크 값을 원문 칸에 다시 쓰거나 원문 칸으로 찾지 않는지 소스를 훑는다.
describe('원문 저장 재발 방지(소스 가드)', () => {
  const ROOT = path.resolve(process.cwd(), 'src')
  function walk(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) return e.name === '__tests__' || e.name === 'node_modules' ? [] : walk(p)
      return /\.(ts|svelte)$/.test(e.name) ? [p] : []
    })
  }
  const files = walk(ROOT).map((f) => ({ f: path.relative(ROOT, f), src: readFileSync(f, 'utf-8') }))

  it('phone_otps·legacy_claim_otps 에 원문 code 를 넣거나 code 로 조회하지 않는다', () => {
    const bad = files.filter(({ src }) => /from\('(phone_otps|legacy_claim_otps)'\)/.test(src))
      .filter(({ src }) => /\.eq\('code',/.test(src) || /\n\s*code,\n/.test(src) || /\bcode:\s*code\b/.test(src))
      .map(({ f }) => f)
    expect(bad).toEqual([])
  })

  it("관리자 초대·복구 링크를 원문 칸(.eq('token', …))으로 찾지 않는다", () => {
    const bad = files.filter(({ src }) => /from\('(admin_invite_tokens|admin_password_recovery_tokens)'\)/.test(src))
      .filter(({ src }) => /\.eq\('token',/.test(src))
      .map(({ f }) => f)
    expect(bad).toEqual([])
  })

  it('공동현관 출입번호를 예약 표에서 직접 읽지 않는다(전용 헬퍼 경유)', () => {
    const bad = files.filter(({ f }) => f !== path.join('lib', 'server', 'frontdoorPassword.ts') && !f.startsWith(path.join('lib', 'types')))
      .filter(({ src }) => /select\([^)]*pickup_frontdoor_password/.test(src))
      .map(({ f }) => f)
    expect(bad).toEqual([])
  })
})

describe('무인보관함 저장 — 완료 예약 거절(Migration #861)', () => {
  it('저장 함수가 취소·만료·완료 예약을 거절하고, 패널도 같은 상태에서 입력을 닫는다', () => {
    const dir = path.resolve(process.cwd(), 'supabase/migrations')
    const file = readdirSync(dir).find((f) => f.includes('_861_'))
    expect(file).toBeTruthy()
    const sql = readFileSync(path.join(dir, file as string), 'utf-8')
    expect(sql).toMatch(/p_password IS NOT NULL AND v_status IN \('cancelled', 'expired', 'completed'\)/)
    const panel = readFileSync(path.resolve(process.cwd(), 'src/lib/components/cms/RentalDetailPanel.svelte'), 'utf-8')
    expect(panel).toContain("let lockerPwClosed = $derived(row.status === 'cancelled' || row.status === 'expired' || row.status === 'completed')")
  })
})
