import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

// 홈 간트는 주문 1건(예약코드 1개)에 막대 1개다(2026-12-10) — 상품 줄마다 막대가 생기던 오류 방지.
const read = (p: string): string => readFileSync(p, 'utf8')

describe('홈 간트 — 주문 단위 막대', () => {
  it.each(['src/routes/cms/+page.server.ts', 'src/routes/api/cms/dashboard/gantt-window/+server.ts'])(
    '%s 의 간트 조회는 주문 단위로 묶는다',
    (path) => {
      expect(read(path)).toMatch(/p_date_overlap:\s*true,[^\n]*\n\s*p_group_by_order:\s*true/)
    },
  )
})
