// CMS 포인트·쿠폰 이력 나눠 불러오기 — 두 출처(포인트 거래·쿠폰)를 최신순으로 합쳐 50줄씩 (2026-12-07)
import { describe, it, expect } from 'vitest'
import { mergeHistoryPage } from '$lib/server/cms/pointHistoryPage'

const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString()
const tx = (id: string, sec: number) => ({ id, created_at: at(sec) })
const uc = (id: string, sec: number, usedSec: number | null = null) => ({ id, created_at: at(sec), used_at: usedSec === null ? null : at(usedSec) })

describe('mergeHistoryPage', () => {
  it('두 출처를 최신순으로 합치고 쪽 크기만큼만 담는다', () => {
    const page = mergeHistoryPage([tx('p3', 30), tx('p1', 10)], [uc('c2', 20), uc('c0', 5)], 'earn', 3)
    expect(page.items.map((i) => i.row.id)).toEqual(['p3', 'c2', 'p1'])
    expect(page.usedPoints).toBe(2)
    expect(page.usedCoupons).toBe(1)
    expect(page.hasMore).toBe(true)
  })

  it('소진 탭의 쿠폰은 사용 시각으로 정렬한다', () => {
    const page = mergeHistoryPage([tx('p', 15)], [uc('c', 1, 40)], 'spend', 10)
    expect(page.items.map((i) => i.row.id)).toEqual(['c', 'p'])
    expect(page.hasMore).toBe(false)
  })

  it('이어 읽으면 같은 시각이 몰려 있어도 빠지거나 겹치지 않는다', () => {
    const points = Array.from({ length: 70 }, (_, i) => tx(`p${i}`, 100))
    const coupons = Array.from({ length: 80 }, (_, i) => uc(`c${i}`, 100))
    let po = 0
    let co = 0
    const seen: string[] = []
    for (let guard = 0; guard < 10; guard++) {
      // 서버는 출처마다 offset 부터 (쪽 크기 + 1)줄을 읽는다
      const page = mergeHistoryPage(points.slice(po, po + 51), coupons.slice(co, co + 51), 'earn', 50)
      seen.push(...page.items.map((i) => i.row.id))
      po += page.usedPoints
      co += page.usedCoupons
      if (!page.hasMore) break
    }
    expect(seen).toHaveLength(150)
    expect(new Set(seen).size).toBe(150)
  })

  it('딱 쪽 크기만큼이면 더 없음', () => {
    expect(mergeHistoryPage([tx('a', 2)], [uc('b', 1)], 'earn', 2).hasMore).toBe(false)
  })
})
