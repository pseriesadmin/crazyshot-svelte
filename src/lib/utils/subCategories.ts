// 상품목록 상위 분류의 하위 분류 — 하위 분류 1개 = CMS 코드 조합 1개(/cms/codes 상위 분류목록 안의 조합 행).
// 상품 연결: 상품의 분류(category)가 같고 code_series.category_code 가 조합의 분류코드와 같다(DB 쪽: get_products_sorted p_series_code).
// 표시 이름·숨김·순서는 cms_settings.product_page_categories.items[].subs 에 둔다(배열 순서 = 표시 순서).
// 분류별 하위 분류 노출 스위치는 같은 항목의 subs_enabled(false 일 때만 저장 — 없으면 켜짐).
// 서버(목록 조립)와 관리 설정 화면이 함께 쓰는 순수 함수 모음.

import { buildComboCategoryCode } from './comboCategoryCode'

/** 보여 줄 하위 분류가 이 수보다 적으면 고를 것이 없으므로 목록을 띄우지 않는다 */
export const SUB_CATEGORY_MIN = 2

/** 조합 1개 — 관리 설정 화면이 보는 원본(숨김·0개 포함) */
export interface SubCombo {
  code: string
  defaultName: string
  count: number
}

export interface SubCategorySetting {
  code: string
  name?: string | null
  hidden?: boolean
}

/** 고객 화면에 보이는 하위 분류 */
export interface SubCategory {
  code: string
  name: string
}

/** 하위 분류 레이어 자리(부모 .cat-section 기준 px): top = 패널 꼭대기, height = 패널이 쓸 수 있는 높이,
 *  originX = 눌린 아이콘 가운데, minX·maxX = 화면 여백을 뺀 좌우 한계 */
export interface SubLayerAnchor {
  top: number
  height: number
  originX: number
  minX: number
  maxX: number
}

export interface SubGroupRow { id: string; default_category: string }
export interface SubItemRow {
  group_id: string
  combo_row_id: string
  taxonomy_code_id: string
  combo_name: string | null
  sort_order: number
  created_at: string
}
export interface SubTaxonomyRow { id: string; code: string; code_tier?: string | null; depth?: number }
export interface SubProductRow { category: string | null; category_code: string | null }

/** CMS 조합 이름에서 끝의 "코드"를 뺀 기본 표시 이름 */
export function defaultSubName(comboName: string | null | undefined): string {
  return (comboName ?? '').trim().replace(/\s*코드$/, '').trim()
}

/** 분류(default_category)별 조합 목록 — 만든 순서, 분류코드 중복은 먼저 만든 것만 */
export function buildSubCombos(
  groups: SubGroupRow[],
  items: SubItemRow[],
  taxonomy: SubTaxonomyRow[],
  products: SubProductRow[],
): Record<string, SubCombo[]> {
  const codeById = new Map(taxonomy.map((t) => [t.id, t]))
  const counts = new Map<string, number>()
  for (const p of products) {
    if (!p.category || !p.category_code) continue
    const key = `${p.category}\n${p.category_code.toUpperCase()}`
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }

  const result: Record<string, SubCombo[]> = {}
  for (const group of groups) {
    // 같은 분류 키를 쓰는 그룹이 여럿이면 조합을 모두 이어 붙인다
    const rows = new Map<string, SubItemRow[]>()
    for (const item of items) {
      if (item.group_id !== group.id) continue
      rows.set(item.combo_row_id, [...(rows.get(item.combo_row_id) ?? []), item])
    }
    const ordered = [...rows.entries()]
      .map(([comboId, list]) => ({ comboId, list, createdAt: list.map((i) => i.created_at).sort()[0] }))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.comboId.localeCompare(b.comboId))

    const combos: SubCombo[] = [...(result[group.default_category] ?? [])]
    const seen = new Set(combos.map((c) => c.code))
    for (const { list } of ordered) {
      // 같은 단계의 코드는 선택 순서(sort_order → created_at) — 정본 private.combo_category_code(#841)와 같게
      const inOrder = [...list].sort((a, b) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at))
      const code = buildComboCategoryCode(
        inOrder.flatMap((i) => {
          const t = codeById.get(i.taxonomy_code_id)
          return t ? [t] : []
        }),
      )
      if (!code || seen.has(code)) continue
      seen.add(code)
      combos.push({
        code,
        defaultName: defaultSubName(list.find((i) => i.combo_name?.trim())?.combo_name),
        count: counts.get(`${group.default_category}\n${code}`) ?? 0,
      })
    }
    if (combos.length) result[group.default_category] = combos
  }
  return result
}

/** 주소의 ?sub= 값. 코드에는 # % & @ 도 쓸 수 있어 문자를 거르지 않는다(DB 에는 매개변수로 전달, 안 맞으면 빈 목록) */
export function parseSubParam(raw: string | null | undefined): string | null {
  const value = (raw ?? '').trim().toUpperCase().slice(0, 200)
  return value || null
}

/** 저장할 subs — 편집 행이 없는 화면(홈 설정 창·조합 조회 실패)은 저장돼 있던 값을 그대로 둔다 */
export function subsForSave(
  rows: { code: string; label: string; defaultName: string; hidden: boolean }[],
  saved: SubCategorySetting[] | undefined,
): { subs?: SubCategorySetting[] } {
  if (rows.length) return { subs: toSubSettings(rows) }
  return saved ? { subs: saved } : {}
}

function readSettings(raw: unknown): SubCategorySetting[] {
  if (!Array.isArray(raw)) return []
  return raw.filter(
    (s): s is SubCategorySetting => !!s && typeof s === 'object' && typeof (s as SubCategorySetting).code === 'string',
  )
}

/** 분류별 하위 분류 노출 스위치 — 저장값이 없으면 켜짐(기존 동작 유지) */
export function isSubsEnabled(item: { subs_enabled?: boolean | null } | undefined): boolean {
  return item?.subs_enabled !== false
}

/** 설정에 저장한 순서를 먼저, 설정에 없는(새로 만든) 조합은 원래 순서로 뒤에 */
export function orderSubCombos(combos: SubCombo[], settings: unknown): SubCombo[] {
  const order = new Map(readSettings(settings).map((s, i) => [s.code, i]))
  return [...combos].sort(
    (a, b) => (order.get(a.code) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.code) ?? Number.MAX_SAFE_INTEGER),
  )
}

/** 고객 화면용: 상품 0개·숨김·이름 없음 제외. SUB_CATEGORY_MIN 개 미만이면 빈 목록 */
export function visibleSubCategories(combos: SubCombo[] | undefined, settings: unknown): SubCategory[] {
  const byCode = new Map(readSettings(settings).map((s) => [s.code, s]))
  const list = orderSubCombos(combos ?? [], settings).flatMap((c) => {
    const setting = byCode.get(c.code)
    if (c.count <= 0 || setting?.hidden) return []
    const name = (typeof setting?.name === 'string' ? setting.name.trim() : '') || c.defaultName
    return name ? [{ code: c.code, name }] : []
  })
  return list.length >= SUB_CATEGORY_MIN ? list : []
}

/** 관리 설정 화면의 편집 값 → 저장 형식(기본 이름과 같으면 이름을 저장하지 않아 CMS 이름 변경을 따라간다) */
export function toSubSettings(
  rows: { code: string; label: string; defaultName: string; hidden: boolean }[],
): SubCategorySetting[] {
  return rows.map((r) => {
    const label = r.label.trim()
    return { code: r.code, name: label && label !== r.defaultName ? label : null, hidden: r.hidden }
  })
}
