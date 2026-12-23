import { describe, expect, it } from 'vitest'
import { PROBE_LIMITS, createProbeCollector, probeKeys } from '$lib/server/guard/probes'

/**
 * 없는 주소 기록 수집 (자가 고도화 3단계 재료)
 *
 * 완료기준:
 *   정상동작: 없는 주소(404)는 주소 앞 두 구간까지와 방문자를, 정상 응답은 첫 구간 횟수만 모아 1분마다 내보낸다.
 *   막아야할것: 번호·긴 값·한글 등 개인 값이 섞일 수 있는 구간을 남기는 것, 주소를 계속 바꾸는 요청으로 메모리가 커지는 것.
 */
describe('없는 주소 기록 수집', () => {
  it('주소는 앞 두 구간까지만 남긴다 — 번호·긴 값 구간과 그 뒤는 버린다', () => {
    expect(probeKeys('/WP-Admin/Setup.php/more/deep')).toEqual(['/wp-admin', '/wp-admin/setup.php'])
    expect(probeKeys('/phpmyadmin')).toEqual(['/phpmyadmin'])
    expect(probeKeys('/account/12345/edit')).toEqual(['/account'])
    expect(probeKeys('/orders/0f8fad5b-d9cb-469f-a165-70867728950e')).toEqual(['/orders'])
    expect(probeKeys('/12345')).toEqual([])
    expect(probeKeys('/users/someone@example.com')).toEqual(['/users'])
    // 숫자가 6개 이상 든 구간(전화번호·주문번호 모양)도 남기지 않는다
    expect(probeKeys('/call/010-1234-5678')).toEqual(['/call'])
    expect(probeKeys('/order/ab12cd345678')).toEqual(['/order'])
    expect(probeKeys('/wp-json/v2')).toEqual(['/wp-json', '/wp-json/v2'])
    expect(probeKeys('/find/q=secret')).toEqual(['/find'])
  })
  it('영문·숫자·기호가 아닌 글자, 너무 긴 구간, 한 글자 구간은 모으지 않는다', () => {
    expect(probeKeys('/상품/카메라')).toEqual([])
    expect(probeKeys(`/${'a'.repeat(PROBE_LIMITS.segmentMax + 1)}`)).toEqual([])
    expect(probeKeys('/a')).toEqual([])
    expect(probeKeys('/')).toEqual([])
    expect(probeKeys('/shop/상품')).toEqual(['/shop'])
  })
  it('없는 주소는 두 열쇠 모두에 횟수·방문자를, 정상 응답은 첫 구간 횟수만 센다', () => {
    let t = 1_800_000_000_000
    const c = createProbeCollector({ now: () => t })
    let hashed = 0
    const who = (h: string) => () => { hashed++; return h }
    c.note('/wp-admin/setup.php', 404, who('a'))
    c.note('/wp-admin/setup.php', 404, who('b'))
    c.note('/wp-admin/other', 404, who('a'))
    c.note('/products/camera', 200, who('x'))
    c.note('/products/gone', 302, who('x'))
    c.note('/products/broken', 500, who('x'))
    c.note('/products/denied', 403, who('x'))
    expect(c.takeDue()).toBeNull()
    t += 61_000
    const rows = c.takeDue() ?? []
    expect(rows).toEqual([
      { day: '2027-01-15', key: '/wp-admin', depth: 1, miss: 3, ok: 0, visitors: ['a', 'b'] },
      { day: '2027-01-15', key: '/wp-admin/setup.php', depth: 2, miss: 2, ok: 0, visitors: ['a', 'b'] },
      { day: '2027-01-15', key: '/wp-admin/other', depth: 2, miss: 1, ok: 0, visitors: ['a'] },
      { day: '2027-01-15', key: '/products', depth: 1, miss: 0, ok: 2, visitors: [] },
    ])
    // 방문자 해시는 없는 주소일 때만 만든다
    expect(hashed).toBe(3)
    t += 61_000
    expect(c.takeDue()).toBeNull()
  })
  it('기억하는 주소 수와 방문자 수에는 상한이 있다', () => {
    let t = 1_800_000_000_000
    const c = createProbeCollector({ now: () => t })
    for (let i = 0; i < PROBE_LIMITS.maxKeys + 50; i++) c.note(`/zz${i}x`, 404, () => 'v')
    for (let i = 0; i < PROBE_LIMITS.visitorsPerFlush + 20; i++) c.note('/zz0x', 404, () => `v${i}`)
    t += 61_000
    const rows = c.takeDue() ?? []
    expect(rows).toHaveLength(PROBE_LIMITS.maxKeys)
    expect(rows[0].visitors).toHaveLength(PROBE_LIMITS.visitorsPerFlush)
    expect(rows[0].miss).toBe(PROBE_LIMITS.visitorsPerFlush + 21)
  })
})
