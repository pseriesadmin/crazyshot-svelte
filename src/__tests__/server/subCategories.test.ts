import { describe, it, expect, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  SUB_CATEGORY_MIN,
  buildSubCombos,
  defaultSubName,
  parseSubParam,
  subsForSave,
  isSubsEnabled,
  orderSubCombos,
  toSubSettings,
  visibleSubCategories,
  type SubCombo,
} from '$lib/utils/subCategories'
import { fetchGridRows, fetchGridRowsWithFixed } from '$lib/server/products/productGrid'

const combo = (code: string, defaultName: string, count = 1): SubCombo => ({ code, defaultName, count })

describe('defaultSubName', () => {
  it('끝의 "코드"를 뺀다', () => {
    expect(defaultSubName('캠코더 코드')).toBe('캠코더')
    expect(defaultSubName('중고분류코드')).toBe('중고분류')
    expect(defaultSubName('  DSLR  ')).toBe('DSLR')
  })
  it('이름이 없거나 "코드"뿐이면 빈 문자열', () => {
    expect(defaultSubName(null)).toBe('')
    expect(defaultSubName('코드')).toBe('')
  })
})

describe('buildSubCombos', () => {
  const taxonomy = [
    { id: 't1', code: 'cam', code_tier: 'major', depth: 0 },
    { id: 't2', code: 'ml', code_tier: 'minor', depth: 2 },
    { id: 't3', code: 'dsl', code_tier: 'minor', depth: 2 },
  ]
  const groups = [{ id: 'g1', default_category: 'camera' }]
  const items = [
    { group_id: 'g1', combo_row_id: 'r2', taxonomy_code_id: 't3', sort_order: 1, combo_name: 'DSLR 코드', created_at: '2026-02-01' },
    { group_id: 'g1', combo_row_id: 'r2', taxonomy_code_id: 't1', sort_order: 0, combo_name: null, created_at: '2026-02-01' },
    // 대분류가 뒤에 와도 대→중→소 순서로 합친다
    { group_id: 'g1', combo_row_id: 'r1', taxonomy_code_id: 't2', sort_order: 1, combo_name: '미러리스 코드', created_at: '2026-01-01' },
    { group_id: 'g1', combo_row_id: 'r1', taxonomy_code_id: 't1', sort_order: 0, combo_name: null, created_at: '2026-01-01' },
  ]
  const products = [
    { category: 'camera', category_code: 'CAMML' },
    { category: 'camera', category_code: 'camml' },
    { category: 'lens', category_code: 'CAMDSL' },
    { category: 'camera', category_code: null },
  ]

  it('분류별 조합을 만든 순서로 돌려주고, 같은 분류의 상품만 센다', () => {
    expect(buildSubCombos(groups, items, taxonomy, products)).toEqual({
      camera: [
        { code: 'CAMML', defaultName: '미러리스', count: 2 },
        { code: 'CAMDSL', defaultName: 'DSLR', count: 0 },
      ],
    })
  })

  it('분류코드가 같은 조합이 두 번 있으면 하나만 남긴다', () => {
    const dup = [
      ...items,
      { group_id: 'g1', combo_row_id: 'r3', taxonomy_code_id: 't1', sort_order: 0, combo_name: '중복', created_at: '2026-03-01' },
      { group_id: 'g1', combo_row_id: 'r3', taxonomy_code_id: 't2', sort_order: 1, combo_name: '중복', created_at: '2026-03-01' },
    ]
    expect(buildSubCombos(groups, dup, taxonomy, products).camera.map((c) => c.code)).toEqual(['CAMML', 'CAMDSL'])
  })
})

describe('조합 안의 코드 순서·분류 키 공유', () => {
  // 정본 private.combo_category_code(#841): 단계 → sort_order → created_at
  const taxonomy = [
    { id: 'a', code: 'AA', code_tier: 'minor', depth: 2 },
    { id: 'b', code: 'BB', code_tier: 'minor', depth: 2 },
    { id: 'c', code: 'CC', code_tier: 'minor', depth: 2 },
  ]
  const item = (group_id: string, combo_row_id: string, taxonomy_code_id: string, sort_order: number, created_at = '2026-01-01') =>
    ({ group_id, combo_row_id, taxonomy_code_id, sort_order, created_at, combo_name: '이름' })

  it('같은 단계의 코드는 sort_order, 그다음 만든 시각 순서로 합친다', () => {
    const items = [
      item('g1', 'r1', 'a', 2, '2026-01-01'),
      item('g1', 'r1', 'c', 1, '2026-01-03'),
      item('g1', 'r1', 'b', 1, '2026-01-02'),
    ]
    expect(buildSubCombos([{ id: 'g1', default_category: 'x' }], items, taxonomy, []).x[0].code).toBe('BBCCAA')
  })

  it('같은 분류 키를 쓰는 그룹이 둘이면 조합을 모두 보여 준다', () => {
    const groups = [{ id: 'g1', default_category: 'x' }, { id: 'g2', default_category: 'x' }]
    const items = [item('g1', 'r1', 'a', 0), item('g2', 'r2', 'b', 0), item('g2', 'r3', 'a', 0)]
    expect(buildSubCombos(groups, items, taxonomy, []).x.map((c) => c.code)).toEqual(['AA', 'BB'])
  })
})

describe('parseSubParam', () => {
  it('코드에 허용되는 특수문자와 긴 조합 코드를 그대로 받는다', () => {
    expect(parseSubParam('ab#%&@12')).toBe('AB#%&@12')
    expect(parseSubParam('A'.repeat(60))).toBe('A'.repeat(60))
  })
  it('없으면 null', () => {
    for (const raw of [null, undefined, '', '  ']) expect(parseSubParam(raw)).toBeNull()
  })
  it('지나치게 긴 값도 필터를 풀지 않고 잘라서 넘긴다(맞는 상품 없음)', () => {
    expect(parseSubParam('A'.repeat(500))).toHaveLength(200)
  })
})

describe('subsForSave', () => {
  const saved = [{ code: 'A', name: '이름', hidden: true }]
  it('편집 행이 없는 화면(홈 설정 창·조회 실패)은 저장돼 있던 값을 보존한다', () => {
    expect(subsForSave([], saved)).toEqual({ subs: saved })
    expect(subsForSave([], undefined)).toEqual({})
  })
  it('편집 행이 있으면 그 값을 저장한다', () => {
    expect(subsForSave([{ code: 'B', label: '나', defaultName: '나', hidden: false }], saved))
      .toEqual({ subs: [{ code: 'B', name: null, hidden: false }] })
  })
})

describe('orderSubCombos / visibleSubCategories', () => {
  const combos = [combo('A', '가'), combo('B', '나'), combo('C', '다'), combo('D', '라', 0)]

  it('설정에 있는 순서를 먼저, 설정에 없는 새 조합은 뒤에 둔다', () => {
    expect(orderSubCombos(combos, [{ code: 'C' }, { code: 'A' }]).map((c) => c.code)).toEqual(['C', 'A', 'B', 'D'])
  })

  it('상품이 없는 것·숨긴 것·이름 없는 것을 빼고, 관리자 이름을 우선한다', () => {
    const list = visibleSubCategories(
      [...combos, combo('E', '')],
      [{ code: 'B', name: ' 바꾼 이름 ' }, { code: 'C', hidden: true }],
    )
    expect(list).toEqual([
      { code: 'B', name: '바꾼 이름' },
      { code: 'A', name: '가' },
    ])
  })

  it('이름 없는 조합도 관리자가 이름을 주면 보인다', () => {
    expect(visibleSubCategories([combo('A', '가'), combo('E', '')], [{ code: 'E', name: '기타' }]).map((s) => s.name))
      .toEqual(['기타', '가'])
  })

  it(`보일 것이 ${SUB_CATEGORY_MIN}개 미만이면 빈 목록`, () => {
    expect(visibleSubCategories([combo('A', '가'), combo('D', '라', 0)], [])).toEqual([])
    expect(visibleSubCategories(undefined, undefined)).toEqual([])
  })

  it('설정 값이 배열이 아니거나 깨져 있어도 기본 목록을 보여 준다', () => {
    for (const raw of [null, 'x', {}, [null, { name: 'x' }]]) {
      expect(visibleSubCategories(combos, raw).map((s) => s.code)).toEqual(['A', 'B', 'C'])
    }
  })
})

describe('toSubSettings', () => {
  it('기본 이름과 같거나 비어 있으면 이름을 저장하지 않는다', () => {
    expect(toSubSettings([
      { code: 'A', label: '가', defaultName: '가', hidden: false },
      { code: 'B', label: ' 새 이름 ', defaultName: '나', hidden: true },
      { code: 'C', label: '', defaultName: '다', hidden: false },
    ])).toEqual([
      { code: 'A', name: null, hidden: false },
      { code: 'B', name: '새 이름', hidden: true },
      { code: 'C', name: null, hidden: false },
    ])
  })
})

describe('상품 목록 조회의 하위 분류 조건', () => {
  function fake(sortedError = false) {
    const rpc = vi.fn((name: string) =>
      Promise.resolve(
        name === 'get_products_sorted' && sortedError
          ? { data: null, error: { message: 'x' } }
          : { data: [{ product_id: name }], error: null },
      ),
    )
    return { client: { rpc } as unknown as SupabaseClient, rpc }
  }
  const base = { category: 'camera', sort: 'views', limit: 4, seed: 's', userId: null }

  it('하위 분류가 있으면 p_series_code 를 넘긴다', async () => {
    const { client, rpc } = fake()
    await fetchGridRows(client, { ...base, sub: 'CAMML' })
    expect(rpc.mock.calls[0]).toEqual(['get_products_sorted', { p_category: 'camera', p_sort: 'views', p_limit: 4, p_seed: 's', p_series_code: 'CAMML' }])
  })

  it('하위 분류가 없으면 인자를 넘기지 않는다(DB 변경 전에도 동작)', async () => {
    const { client, rpc } = fake()
    await fetchGridRows(client, { ...base, sub: null })
    expect(rpc.mock.calls[0]).toEqual(['get_products_sorted', { p_category: 'camera', p_sort: 'views', p_limit: 4, p_seed: 's' }])
  })

  it('조회 실패 시 걸러지지 않은 대체 목록 대신 빈 목록', async () => {
    const { client, rpc } = fake(true)
    const r = await fetchGridRows(client, { ...base, sub: 'CAMML' })
    expect(r.data).toEqual([])
    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it('하위 분류를 고르면 고정 상품을 앞에 올리지 않는다', async () => {
    const { client, rpc } = fake()
    await fetchGridRowsWithFixed(client, { ...base, sub: 'CAMML', fixedIds: ['p1'] })
    expect(rpc.mock.calls.map((c) => c[0])).toEqual(['get_products_sorted'])
  })
})

describe('isSubsEnabled', () => {
  it('저장값이 없으면 켜짐, false 일 때만 꺼짐', () => {
    expect(isSubsEnabled(undefined)).toBe(true)
    expect(isSubsEnabled({})).toBe(true)
    expect(isSubsEnabled({ subs_enabled: null })).toBe(true)
    expect(isSubsEnabled({ subs_enabled: true })).toBe(true)
    expect(isSubsEnabled({ subs_enabled: false })).toBe(false)
  })
})
