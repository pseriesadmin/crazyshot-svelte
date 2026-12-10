// 상담 > 채팅 목록 검색 — 검색어 해석·판정(순수 함수). /api/cms/chat/search 가 사용한다.
// 표준 검색엔진(NLSearch) core 를 그대로 가져다 쓴다: 붙임말 분리 · 확정 동의어 · 조사 제거 · 초성.
// 검색어는 띄어쓰기로 여러 개를 조합하며, 모든 검색어가 맞는 상담만 결과가 된다(AND).
// 순위: 어디에(이름 > 안내 카드 > 대화) 어떻게(입력 그대로 > 동의어 > 영문 발음 > 오타 보정) 맞았는지 점수 + 자체 엔진(MiniSearch) 관련도.
import { createIndex } from '$lib/server/searchEngine/core/createIndex'
import { latinBridgeTerms, splitCompoundQuery } from '$lib/server/searchEngine/core/compoundQuery'
import { expandQueryWithConfirmedSynonyms, type SynonymGroup } from '$lib/server/searchEngine/core/synonymExpander'
import { isChosungQuery, stripTrailingParticle, toChosung } from '$lib/server/searchEngine/core/koreanTokenizer'

export const CHAT_SEARCH_MAX_TERMS = 5
export const CHAT_SEARCH_MAX_TERM_LENGTH = 50
const SHORT_LATIN_MAX = 3

export function parseSearchTerms(query: string): string[] {
  const terms = splitCompoundQuery(query.trim())
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => t.slice(0, CHAT_SEARCH_MAX_TERM_LENGTH))
  return [...new Set(terms)].slice(0, CHAT_SEARCH_MAX_TERMS)
}

export interface TermAlternative {
  value: string
  /** 짧은 영문 동의어는 다른 단어 속에 섞여 걸리지 않게 단어 단위로만 비교한다 */
  wholeWord: boolean
}

/** 검색어 하나가 대신할 수 있는 말 — 입력 그대로 · 조사를 뗀 말 · 확정 동의어 */
export function buildAlternatives(term: string, groups: readonly SynonymGroup[]): TermAlternative[] {
  const out = new Map<string, TermAlternative>()
  const own = [term, stripTrailingParticle(term)]
  for (const value of own) out.set(value, { value, wholeWord: false })
  for (const base of own) {
    for (const synonym of expandQueryWithConfirmedSynonyms(base, [...groups])) {
      const value = synonym.toLowerCase()
      if (value.length < 2 || out.has(value)) continue
      out.set(value, { value, wholeWord: /^[a-z0-9+ -]+$/.test(value) && value.length <= SHORT_LATIN_MAX })
    }
  }
  return [...out.values()]
}

/** lowerText 는 소문자로 바꾼 글 */
export function textHas(lowerText: string, alternatives: readonly TermAlternative[]): boolean {
  return alternatives.some(({ value, wholeWord }) => {
    if (!wholeWord) return lowerText.includes(value)
    const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`).test(lowerText)
  })
}

/** 고객 이름 초성 검색 — 'ㄱㄱㄷ' → 홍길동 류 */
export function matchesChosung(term: string, name: string): boolean {
  return isChosungQuery(term) && toChosung(name.replace(/\s+/g, '')).includes(term)
}

/** ISO 시각 → KST 'YYYY.MM.DD' */
export function kstDate(iso: string): string {
  return new Date(new Date(iso).getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10).replace(/-/g, '.')
}

/**
 * 날짜 모양 검색어(2026 · 2026.12 · 2026-12-10 · 12.10 · 12/10 · 20261210)가 상담 최초 일시와 맞는지.
 * 날짜 모양이 아니면 false.
 */
export function matchesFirstDate(term: string, createdAt: string): boolean {
  const compact = /^(20\d{2})(\d{2})(\d{2})$/.exec(term)
  const parts = compact ? compact.slice(1) : term.replace(/[-/]/g, '.').replace(/\.$/, '').split('.')
  if (!parts.every((p) => /^\d{1,4}$/.test(p))) return false
  const [year, month, day] = kstDate(createdAt).split('.')
  const pad = (p: string) => p.padStart(2, '0')
  const isYear = /^20\d{2}$/.test(parts[0])
  if (parts.length === 1) return isYear && parts[0] === year
  if (parts.length === 2) {
    return isYear ? parts[0] === year && pad(parts[1]) === month : pad(parts[0]) === month && pad(parts[1]) === day
  }
  if (parts.length === 3) return isYear && parts[0] === year && pad(parts[1]) === month && pad(parts[2]) === day
  return false
}

// ── 순위 ────────────────────────────────────────────────────────────────────

export interface ChatSearchDoc {
  id: string
  /** 고객 이름 */
  name: string
  /** 아이디·이메일 */
  account: string
  /** 안내 카드의 상품명·제목·예약번호(줄 단위) */
  card: string
  /** 대화 글(줄 단위) */
  talk: string
  /** 대화·상담 맥락에 연결된 상품 id */
  productIds: ReadonlySet<string>
  createdAt: string
  updatedAt: string
}

export interface CategoryHit {
  ids: ReadonlySet<string>
  /** 소문자 상품명 */
  names: readonly string[]
}

const FIELD = { name: 4, account: 3, card: 2, talk: 1 } as const
const MATCH = { exact: 3, synonym: 2.4, bridge: 2, spacing: 2, fuzzy: 0.8 } as const
const CATEGORY_SCORE = 3
const DATE_SCORE = 8
const CHOSUNG_SCORE = 10
const PHRASE_BONUS = 4
const FUZZY_MIN_LENGTH = 3
// 띄어쓰기를 지우고 비교하는 것은 4글자부터 — 3글자 이하는 "계약 서명"이 "계약서"로 걸리는 식의 오검색이 난다
const SPACING_MIN_LENGTH = 4

const noSpace = (text: string): string => text.replace(/[^\S\n]+/g, '')

function buildEngineIndex(docs: readonly ChatSearchDoc[]) {
  return createIndex(
    { searchFields: ['name', 'account', 'card', 'talk'], storeFields: ['id'], boost: { name: 4, account: 3, card: 2, talk: 1 } },
    docs.map((d) => ({ id: d.id, name: d.name, account: d.account, card: d.card, talk: d.talk }))
  )
}

/** 점수 높은 순(같으면 최근 순)으로 상담 id 를 돌려준다 */
export function rankChatSessions(
  docs: readonly ChatSearchDoc[],
  query: string,
  groups: readonly SynonymGroup[],
  categoryFor: (term: string) => CategoryHit
): string[] {
  const terms = parseSearchTerms(query)
  if (terms.length === 0 || docs.length === 0) return []
  const index = buildEngineIndex(docs)
  const lowered = docs.map((d) => ({
    doc: d,
    fields: (Object.keys(FIELD) as Array<keyof typeof FIELD>).map((key) => {
      const text = d[key].toLowerCase()
      return { weight: FIELD[key], text, squeezed: noSpace(text) }
    }),
  }))

  const totals = new Map<string, number>(docs.map((d) => [d.id, 0]))
  for (const term of terms) {
    const alternatives = buildAlternatives(term, groups)
    const own = new Set([term, stripTrailingParticle(term)])
    const bridges: TermAlternative[] = latinBridgeTerms(term).map((value) => ({ value, wholeWord: true }))
    const category = categoryFor(term)
    const scores = new Map<string, number>()

    for (const { doc, fields } of lowered) {
      if (!totals.has(doc.id)) continue
      let best = 0
      for (const field of fields) {
        for (const alt of alternatives) {
          if (textHas(field.text, [alt])) best = Math.max(best, field.weight * (own.has(alt.value) ? MATCH.exact : MATCH.synonym))
        }
        if (textHas(field.text, bridges)) best = Math.max(best, field.weight * MATCH.bridge)
        // 띄어쓰기 차이("카메라대여" ↔ "카메라 대여")
        if (term.length >= SPACING_MIN_LENGTH && field.squeezed.includes(term)) best = Math.max(best, field.weight * MATCH.spacing)
      }
      const categoryLinked =
        [...doc.productIds].some((id) => category.ids.has(id)) ||
        category.names.some((n) => fields.some((f) => f.text.includes(n)))
      if (categoryLinked) best += CATEGORY_SCORE
      if (matchesFirstDate(term, doc.createdAt)) best += DATE_SCORE
      if (matchesChosung(term, doc.name)) best += CHOSUNG_SCORE
      if (best > 0) scores.set(doc.id, best)
    }

    // 오타 보정은 어느 상담에서도 못 찾은 검색어에만 쓴다(정확한 결과에 비슷한 말이 섞이지 않게). 번호·날짜는 제외.
    if (scores.size === 0 && term.length >= FUZZY_MIN_LENGTH && !/\d/.test(term)) {
      for (const hit of index.search(term, { fuzzy: 0.25, prefix: false, limit: docs.length })) {
        if (totals.has(hit.document.id)) scores.set(hit.document.id, MATCH.fuzzy)
      }
    }

    for (const [id, total] of totals) {
      const score = scores.get(id)
      if (score === undefined) totals.delete(id)
      else totals.set(id, total + score)
    }
    if (totals.size === 0) return []
  }

  // 입력한 문장이 통째로 붙어 나오는 상담, 그리고 자체 엔진 관련도(0~1)를 더한다
  const phrase = query.trim().toLowerCase()
  if (/\s/.test(phrase)) {
    for (const { doc, fields } of lowered) {
      const total = totals.get(doc.id)
      if (total !== undefined && fields.some((f) => f.text.includes(phrase))) totals.set(doc.id, total + PHRASE_BONUS)
    }
  }
  const relevance = index.search(terms.join(' '), { fuzzy: false, prefix: true, limit: docs.length })
  const top = relevance[0]?.score ?? 0
  if (top > 0) {
    for (const hit of relevance) {
      const total = totals.get(hit.document.id)
      if (total !== undefined) totals.set(hit.document.id, total + hit.score / top)
    }
  }

  const updated = new Map(docs.map((d) => [d.id, d.updatedAt]))
  return [...totals]
    .sort((a, b) => b[1] - a[1] || (updated.get(b[0]) ?? '').localeCompare(updated.get(a[0]) ?? ''))
    .map(([id]) => id)
}
