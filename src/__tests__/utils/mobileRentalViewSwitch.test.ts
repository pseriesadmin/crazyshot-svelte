import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// 수령·반납 버튼(2026-12-10): 누르는 즉시 버튼이 바뀌고, 로딩은 전체 화면이 아니라 목록 영역에만 보인다
const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8')
const page = read('src/routes/cms/mobile/rentals/+page.svelte')
const layout = read('src/routes/cms/+layout.svelte')

describe('모바일 대여목록 — 수령·반납 즉시 전환', () => {
  it('버튼 선택 표시는 서버 응답을 기다리지 않는 값을 쓴다', () => {
    expect(page).toContain('class:active={activeView === b.view}')
    expect(page).toContain('const next = activeView === view ? null : view')
  })

  it('불러오는 동안 목록 자리에 카드 모양 스켈레톤을 보인다', () => {
    const branch = page.slice(page.indexOf('{#if switching}'), page.indexOf('{:else if listRows.length === 0}'))
    expect(branch).toContain('skeleton-card')
    expect(branch).toContain('role="status"')
    expect(page).not.toContain('LoadingIndicator')
  })

  it('목록 끝이 보이면 다음 묶음을 불러온다(전환 중에는 아님)', () => {
    expect(page).toContain('new IntersectionObserver(')
    expect(page).toContain('bind:this={moreSentinel}')
  })

  it('불러오기에 실패하면 이동하지 않고, 화면 갱신이 실패해도 보던 목록을 남긴다', () => {
    expect(page).toContain('await preloadData(href)')
    expect(page).toContain('r.data !== page.data') // 통신 끊김은 preloadData 가 현재 data 를 돌려준다
    expect(page).toContain('if (!data.loadError) lastGood = data.rentals')
    expect(page).not.toContain('{:else if data.rentals.length === 0}')
  })

  it('실패한 미리받기는 버리고, 그사이 다른 이동이 있었으면 되돌리지 않는다', () => {
    expect(page).toContain('await invalidate(() => false)') // 실패 결과가 캐시에 남으면 재시도 요청이 안 나간다
    expect(page).toContain('beforeNavigate(() => { navGen++ })')
    expect(page.match(/if \(gen !== navGen\) return/g)).toHaveLength(1)
    expect(page).toContain('if (switching || gen !== navGen) return')
    expect(page).toContain('if (href === page.url.pathname + page.url.search) return')
  })

  it('묶인 카드는 PC 와 같이 "외 N건"·"일부 진행"을 보이고, QR 은 대표 상품 자신의 상태를 쓴다', () => {
    expect(page).toContain('외 {row.order_item_count - 1}건')
    expect(page).toContain('{#if row.status_mixed}')
    expect(page).toContain('status: row.own_status ?? row.status')
  })

  it('보기 전환 이동에는 전체 화면 로딩을 켜지 않는다', () => {
    const guard = layout.slice(layout.indexOf('beforeNavigate('), layout.indexOf('isNavigating = true'))
    expect(guard).toContain("'/cms/mobile/rentals'")
    expect(guard).toContain("searchParams.get('view')")
    expect(guard).toContain("searchParams.get('count')")
  })
})
