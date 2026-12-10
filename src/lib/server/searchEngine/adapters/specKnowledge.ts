/**
 * adapters/specKnowledge.ts — 상품 행의 사양·구성품을 "항목-값" 목록으로 만든다 (순수 함수)
 *
 * 검색 색인이 다시 만들어질 때(60초 TTL·CMS 저장 직후) 함께 갱신되므로 별도 학습 작업이 없다.
 */
import { normalizeKeyValueList } from '$lib/utils/keyValueList'
import type { SpecRow } from '../core/specFacts'

export interface SpecProduct {
  id: string
  name: string
  brand: string
  category: string
  specs: SpecRow[]
  components: SpecRow[]
}

const rows = (raw: unknown): SpecRow[] =>
  normalizeKeyValueList(raw).map((r) => ({ key: r.key.trim(), value: r.value.trim() }))

export function buildSpecProducts(products: readonly Record<string, unknown>[]): SpecProduct[] {
  return products.map((p) => ({
    id: String(p['id'] ?? ''),
    name: String(p['name'] ?? '').trim(),
    brand: String(p['brand'] ?? '').trim(),
    category: String(p['category'] ?? ''),
    specs: rows(p['specifications']),
    components: rows(p['components']),
  }))
}
