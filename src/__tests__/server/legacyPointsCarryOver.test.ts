import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { parseCsv, groupByPhone } from '$lib/server/legacyCsvImport'

/** 레거시 보유 적립금 이전 + 레거시 회원 배지 (2026-12-07, Migration #889) */
describe('CSV — 보유 적립금 읽기', () => {
  const csv = '이름,연락처,이메일,가입일,구매횟수,구매금액,보유 적립금\n홍길동,010-1111-2222,a@ex.com,2026-01-02,3,10000,"1,354"\n홍길동,010-1111-2222,b@ex.com,2026-01-03,1,0,100\n'
  it('"보유 적립금" 열을 읽고 같은 전화번호끼리 합산한다', () => {
    const rows = parseCsv(csv)
    expect(rows.map((r) => r.points)).toEqual([1354, 100])
    expect(groupByPhone(rows)[0].totalPoints).toBe(1454)
  })
  it('열이 없으면 0', () => {
    expect(parseCsv('이름,연락처,이메일\n홍,010-1111-2222,a@ex.com\n')[0].points).toBe(0)
  })
})

describe('배선', () => {
  const complete = readFileSync('src/routes/api/auth/legacy-claim/complete/+server.ts', 'utf-8')
  const panel = readFileSync('src/lib/components/cms/CustomerDetailPanel.svelte', 'utf-8')
  const list = readFileSync('src/routes/cms/customers/+page.svelte', 'utf-8')
  it('인증 완료 때 보유 적립금을 서버 함수로 1회 이전하고 실패해도 인증은 막지 않는다', () => {
    expect(complete).toContain("rpc('grant_legacy_points'")
    expect(complete).toContain('member.legacy_points')
    expect(complete).toMatch(/if \(pointErr\) console\.error/)
  })
  it('고객 패널 헤더와 목록 상태 칸에 레거시 회원 배지', () => {
    expect(panel).toContain('{#if row.legacy_claimed_at}<span class="badge badge-info">레거시 회원</span>')
    expect(list).toContain('{#if row.legacy_claimed_at}<span class="badge-legacy">레거시 회원</span>')
  })
})
