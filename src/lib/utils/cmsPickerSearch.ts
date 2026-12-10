/**
 * cmsPickerSearch — CMS 상품 선택창이 자동완성과 같은 검색(자체 검색엔진·동의어·품번·키워드)을 쓰도록 하는 도우미
 * (/api/cms/products/search-suggestions). API가 실패하면 null — 호출부는 기존 글자 일치 검색으로 되돌아간다.
 */
export async function fetchSuggestedProductIds(
  q: string,
  opts: { activeOnly?: boolean; limit?: number; signal?: AbortSignal } = {},
): Promise<string[] | null> {
  const params = new URLSearchParams({ q, limit: String(opts.limit ?? 20) })
  if (opts.activeOnly !== false) params.set('activeOnly', 'true')
  try {
    const res = await fetch(`/api/cms/products/search-suggestions?${params}`, { signal: opts.signal })
    if (!res.ok) return null
    const rows: unknown = await res.json()
    if (!Array.isArray(rows)) return null
    return rows.map((r) => String((r as { id?: unknown }).id ?? '')).filter(Boolean)
  } catch {
    return null
  }
}

/** ids 순서(관련도)대로 정렬 */
export function orderByIds<T extends { id: string }>(rows: readonly T[], ids: readonly string[]): T[] {
  const rank = new Map(ids.map((id, i) => [id, i]))
  return [...rows].sort((a, b) => (rank.get(a.id) ?? ids.length) - (rank.get(b.id) ?? ids.length))
}
