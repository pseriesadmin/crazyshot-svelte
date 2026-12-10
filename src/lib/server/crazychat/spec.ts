// spec.ts — 크레이지챗 사양 답변 판정 (순수 함수, 서버 전용)
//
// "FX3 센서 크기 뭐예요" 처럼 상품 하나와 사양 항목이 분명한 질문만, 등록된 사양 문구 그대로 답한다(문장 생성 없음).
// 원칙: 다른 상품의 사양을 말하는 것이 답하지 않는 것보다 훨씬 나쁘다 — 애매하면 되묻거나 담당자에게 넘긴다.

import { stripTrailingParticle } from '$lib/server/searchEngine/core/koreanTokenizer'
import { expandQueryByTokens, type SynonymGroup } from '$lib/server/searchEngine/core/synonymExpander'
import { SPEC_ATTRIBUTES, detectSpecAttributes, rowsForAttribute, rowsMentionedByKey } from '$lib/server/searchEngine/adapters/specDictionary'
import type { SpecProduct } from '$lib/server/searchEngine/adapters/specKnowledge'
import type { SpecRow } from '$lib/server/searchEngine/core/specFacts'
import { classifyActionIntent } from './action'
import { classifyQueryIntent } from './query'
import { detectHumanOnlyTopic } from './topics'

export const MAX_SPEC_QUESTION_LENGTH = 100
export const MAX_SPEC_LINES = 4
const MAX_VALUE_LENGTH = 300

export const SPEC_REPLY = {
  ambiguous: '어느 상품을 말씀하시는지 확인이 필요해요. 아래 상품명과 궁금한 항목을 함께 말씀해 주세요.',
} as const

export type SpecJudgement =
  | { kind: 'none' }
  | { kind: 'answer'; product: SpecProduct; lines: SpecRow[] }
  | { kind: 'ambiguous'; productIds: string[] }
  | { kind: 'missing'; productId: string }

const NONE: SpecJudgement = { kind: 'none' }

// 요금·예약·배송·고장 이야기와 비교·대체 질문은 사양 답변 대상이 아니다
const EXCLUDE_RE =
  /대여료|가격|요금|비용|보증금|예약|반납|배송|택배|환불|취소|연체|결제|빌려|빌릴|고장|안\s?(돼|되|켜|켜져|나와)|불량|문제|이상해|방전|파손|분실|부족|말고|대신|비교|차이|vs|맞는|호환되는|어울리는/i
const ASKING_RE = /\?|뭐|무엇|얼마|몇|어때|어떻게|어떤|되(나|요|는지)|돼|됩니|있(어|나|는|습|을)|알려|궁금|지원|인가|인지|에요|예요|가요|나요|까요/

const FILLER_WORDS = new Set(['바디', '카메라', '렌즈', 'body', 'camera', 'lens', '키트', 'kit', '세트', 'set', '단품', 'mm'])
const ROMAN: Record<string, string> = { ii: '2', iii: '3', iv: '4', 'ⅱ': '2', 'ⅲ': '3', 'ⅳ': '4' }

/** 비교용 단어 목록: 한글·영문 경계 분리, 로마자 세대 → 숫자, mark/mk 제거, mm 제거 */
export function specTokens(text: string): string[] {
  const spaced = text
    .toLowerCase()
    .replace(/([a-z0-9.])([가-힣])/g, '$1 $2')
    .replace(/([가-힣])([a-z0-9])/g, '$1 $2')
    .replace(/(\d)\s?mm(?![a-z])/g, '$1 ')
  const out: string[] = []
  for (const raw of spaced.split(/[^a-z0-9가-힣.ⅱⅲⅳ]+/)) {
    const word = raw.replace(/^\.+|\.+$/g, '')
    if (!word || word === 'mark' || word === 'mk') continue
    const token = /^[가-힣]+$/.test(word) ? stripTrailingParticle(word) : word
    if (token) out.push(ROMAN[token] ?? token)
  }
  return out
}

/** 붙여 쓴 모델 표기 통일: a7m4 → a74 (a7 iv · a7 mark iv 와 같은 값) */
const compactModel = (tokens: readonly string[]): string => tokens.join('').replace(/^(a\d+r?)m(\d)$/, '$1$2')

/** 혼자서 상품을 가리킬 수 있는 조각인가 */
function distinctive(tokens: readonly string[]): boolean {
  const c = tokens.join('')
  if (tokens.length === 1 && /^(f\d+(\.\d+)?|\d+(\.\d+)?(w|k|p|fps|gb|tb|kg|g|인치)?)$/.test(c)) return false
  if (tokens.length >= 2) return c.length >= 4 || (c.length >= 3 && /\d/.test(c) && /[a-z가-힣]/.test(c))
  return (/\d/.test(c) && /[a-z가-힣]/.test(c) && c.length >= 2) || /^\d{4,}$/.test(c)
}

/** 뒤따르면 "다른 세대"를 뜻하는 말 */
function isVersionAt(tokens: readonly string[], i: number): boolean {
  const t = tokens[i]
  if (!t) return false
  if (!/^([2-9]|m\d)$/.test(t)) return false
  return !/^(대|개|일|시간|명|번)/.test(tokens[i + 1] ?? '')
}

interface Gram { key: string; start: number; size: number }

function grams(tokens: readonly string[]): Gram[] {
  const out: Gram[] = []
  for (let start = 0; start < tokens.length; start++) {
    for (let size = 1; size <= 4 && start + size <= tokens.length; size++) {
      const part = tokens.slice(start, start + size)
      if (!distinctive(part) || isVersionAt(tokens, start + size)) continue
      out.push({ key: compactModel(part), start, size })
    }
  }
  return out
}

interface Match { product: SpecProduct; residual: string[]; mentioned: number }

interface Identified { matches: Match[]; mixed: boolean }

function identify(questionTokens: readonly string[], products: readonly SpecProduct[]): Identified {
  const qGrams = new Map(grams(questionTokens).map((g) => [g.key, g]))
  const found: Array<{ product: SpecProduct; gram: Gram; residual: string[] }> = []
  for (const product of products) {
    const brand = new Set(specTokens(product.brand))
    const nameTokens = specTokens(product.name).filter((t) => !brand.has(t) && !FILLER_WORDS.has(t))
    let best: { gram: Gram; nameGram: Gram } | null = null
    for (const nameGram of grams(nameTokens)) {
      const gram = qGrams.get(nameGram.key)
      if (gram && (!best || gram.key.length > best.gram.key.length)) best = { gram, nameGram }
    }
    if (!best) continue
    const { start, size } = best.nameGram
    const residual = [...nameTokens.slice(0, start), ...nameTokens.slice(start + size)]
    found.push({ product, gram: best.gram, residual })
  }
  if (found.length === 0) return { matches: [], mixed: false }

  // 질문의 서로 다른 자리에서 서로 다른 모델이 잡히면(FX3랑 FX30) 하나를 고르지 않는다
  const longest = found.reduce((a, b) => (b.gram.key.length > a.gram.key.length ? b : a)).gram
  const overlaps = (g: Gram): boolean => g.start < longest.start + longest.size && longest.start < g.start + g.size
  if (found.some((f) => !overlaps(f.gram))) return { matches: [], mixed: true }
  const same = found.filter((f) => f.gram.key === longest.key)

  const said = new Set(questionTokens)
  const attributeWords = /^(배터리|밧데리|충전기|마이크|케이블|가방|모니터|메모리|마운트|센서|필터|battery)$/
  const matches: Match[] = []
  for (const f of same) {
    const mentioned =
      f.residual.filter((t) => said.has(t) && !attributeWords.test(t)).length +
      specTokens(f.product.brand).filter((t) => said.has(t)).length
    // 액세서리·묶음 상품은 고객이 그 이름을 말했을 때만 후보
    if ((f.product.category === 'accessorie' || f.product.category === 'hypepack') && mentioned === 0) continue
    matches.push({ product: f.product, residual: f.residual, mentioned })
  }
  matches.sort((a, b) => b.mentioned - a.mentioned || a.residual.length - b.residual.length)
  return { matches, mixed: false }
}

/** 같은 브랜드에서 top 이 "기본 이름"이고 other 가 거기에 말을 덧붙인 파생 상품인가(FX3 ↔ FX3 COMBO) */
function isBaseOf(top: Match, other: Match): boolean {
  if (top.product.brand.toLowerCase() !== other.product.brand.toLowerCase()) return false
  return other.residual.length > top.residual.length && top.residual.every((t) => other.residual.includes(t))
}

/** 질문에 브랜드 뺀 상품명 전체가 들어 있는 후보(여럿이면 가장 긴 이름, 같은 길이가 둘 이상이면 없음) */
function fullNameMatch(content: string, matches: readonly Match[]): Match | null {
  const q = squash(content)
  const hits = matches
    .map((m) => {
      const name = squash(m.product.name)
      const brand = squash(m.product.brand)
      return { m, name: brand && name.startsWith(brand) ? name.slice(brand.length) : name }
    })
    .filter((h) => h.name.length >= 3 && q.includes(h.name))
    .sort((a, b) => b.name.length - a.name.length)
  if (hits.length === 0 || (hits.length > 1 && hits[1].name.length === hits[0].name.length)) return null
  return hits[0].m
}

// 모델명·브랜드·사양 말 외에 질문에 남아도 되는 말(묻는 말투). 이 밖의 말이 남으면 다른 상품·품목일 수 있어 답하지 않는다.
// 어미가 붙어도 되는 두 글자 이상의 말 · 정해진 어미만 붙는 한 글자 말 · 그대로만 허용하는 조사류
// (한 글자 말에 아무 어미나 붙이면 "에어·이어·해드" 같은 다른 품목 말이 통과한다)
const ASKING_WORD_RE =
  /^(?:(?:무엇|무슨|얼마|어때|어떤|어떻|어느|됩니|알려|알고|가능|인가|인지|이야|이죠|인데|가요|나요|까요|건가|혹시|하나|하는|질문|정도|제공|스펙|사양|상품|제품|모델|무거|가벼|시간|동안|사용|들어|포함|구성|동봉|같이|그리고|있을|있나|있어|있는)(?:은|는|이|가|요|야|에|도|을|를|까|나|니|죠|지|데|네|어|아|여|예|해|세|줘|주|래|게|고|건|거|걸|려|인|있|돼|되|됨|드|릴|겠|습|다|습니다|니까|니다|세요|나요|가요|예요|에요|이에요|인가요|은가요|는지|어요|까요|줄래|줄|주세요|줘요|드려요)*|(?:되|돼|있|없|해|줘|주|쓰|써|크|작)(?:나요|나|요|는|지|어|어요|을|죠|까요|니까|세요|는지|는데|던데|고|겠어요|ㄹ까요|ㅁ)*|뭐|뭐야|뭐예요|뭔|뭔가|뭔가요|뭐지|뭔지|뭐죠|뭐에요|몇|좀|수|것|거|요|야|예|에|이|그|저|및|개|장|대|은|는|가|의|도|을|를|랑|이랑|하고|와|과|쓸|한|할|함|큰|긴|이에요|이예요|에요|예요|이요|인가요|돼요|되나요)$/

/** 상품·품목과 무관한 인사·부탁·확인 말(통째로 지운다) */
const POLITE_RE =
  /(?<![가-힣])(?:안녕(?:하세요|하십니까)?|알\s?수\s?있\S*|알려\s?주실\s?수\s?있\S*|알려\s?주시겠\S*|주시겠\S*|알려\s?주실\S*|알고\s?싶\S*|여쭤\S*|여쭙\S*|궁금\S*|부탁\S*|감사\S*|고맙\S*|확인\s?(?:부탁|해|좀)?\S*|대략|정확히|정확한|어느\s?정도|나가(?:나요|요)|어디까지(?:야|예요|인가요)?|종류(?:가|는)?|몇\s?개(?:야|예요|인가요)?|맞(?:나요|아요|죠)|말씀\S*|문의\S*|싶\S*)/g

/** 사양 항목을 가리키는 긴 표현 — 항목 규칙이 단어 일부만 지워 "림·매체·거리"가 남는 것을 막는다 */
const SPEC_PHRASE_RE =
  /손\s?떨림(?:\s?보정)?|흔들림\s?보정|저장\s?(?:매체|장치|방식)|메모리\s?카드|(?<![a-z])sd\s?카드|최단\s?(?:촬영\s?)?거리|구성\s?품|(?<![a-z0-9])[248]\s?k(?:\s?\d{2,3}\s?(?:프레임|fps|p)?)?(?![a-z0-9])|(?<![a-z0-9.])\d{2,3}\s?(?:프레임|fps)|(?<![가-힣])(?:해상도|화질|보정|기능)/gi

// 상품 하나를 가리키지 않는 품목 말 — 이런 말이 든 동의어 묶음으로는 상품을 정하지 않는다("이 카메라 무게" 방지)
const GENERIC_WORD_RE = /^(카메라|본체|바디|렌즈|드론|짐벌|조명|마이크|액션캠|캠코더|캠|배터리|삼각대|모니터|미러리스|camera|lens|drone)$/i

const squash = (s: string): string => s.toLowerCase().replace(/[^a-z0-9가-힣ⅱⅲⅳ]/g, '')

/** 상품 이름·브랜드(확정 동의어 표기 포함)에서 이어 붙여 만들 수 있는 표기 전체 */
function nameKeys(product: SpecProduct, groups: readonly SynonymGroup[]): Set<string> {
  const keys = new Set<string>()
  const lists = [
    specTokens(`${product.brand} ${product.name}`),
    specTokens(product.name),
    `${product.brand} ${product.name}`.toLowerCase().split(/[^a-z0-9가-힣.ⅱⅲⅳ]+/).filter(Boolean),
  ]
  for (const words of lists) {
    for (let i = 0; i < words.length; i++) {
      for (let j = i + 1; j <= words.length; j++) {
        keys.add(squash(words.slice(i, j).join('')))
        keys.add(squash(compactModel(words.slice(i, j))))
      }
    }
  }
  const brand = product.brand.trim().toLowerCase()
  if (brand) {
    for (const g of groups) {
      const terms = [g.canonicalTerm, ...g.confirmedTerms]
      if (terms.some((t) => t.trim().toLowerCase() === brand)) for (const t of terms) keys.add(squash(t))
    }
  }
  return keys
}

/** 질문에 이 상품으로 설명되지 않는 말(다른 브랜드·숫자·"프로"·액세서리 품목…)이 남아 있는가 */
function hasUnexplainedWords(content: string, product: SpecProduct, groups: readonly SynonymGroup[]): boolean {
  let text = content.toLowerCase().replace(SPEC_PHRASE_RE, ' ').replace(POLITE_RE, ' ')
  const aspects = detectSpecAttributes(content)
  for (const a of SPEC_ATTRIBUTES) text = text.replace(new RegExp(a.questionRe.source, 'gi'), ' ')
  for (const row of rowsMentionedByKey(product.specs, content)) text = text.split(row.key.toLowerCase()).join(' ')
  if (aspects.components?.item) text = text.replace(new RegExp(aspects.components.item.source, 'gi'), ' ')
  const tokens = specTokens(text)
  const keys = nameKeys(product, groups)
  const explained = tokens.map(() => false)
  for (let i = 0; i < tokens.length; i++) {
    for (let j = i + 1; j <= Math.min(tokens.length, i + 6); j++) {
      const part = tokens.slice(i, j)
      if (keys.has(squash(part.join(''))) || keys.has(squash(compactModel(part)))) explained.fill(true, i, j)
    }
  }
  return tokens.some((t, i) => {
    if (explained[i] || ASKING_WORD_RE.test(t)) return false
    if (FILLER_WORDS.has(t) && !/^(렌즈|lens)$/.test(t)) return false
    return !(/^(렌즈|lens)$/.test(t) && product.category === 'lens')
  })
}

/** 확정 동의어로 단어를 바꾼 표기(에프엑스3 → fx3)까지 시도 */
function identifyWithSynonyms(
  content: string,
  products: readonly SpecProduct[],
  allGroups: readonly SynonymGroup[],
): Identified & { text: string } {
  const direct = { ...identify(specTokens(content), products), text: content }
  const groups = allGroups.filter((g) => ![g.canonicalTerm, ...g.confirmedTerms].some((t) => GENERIC_WORD_RE.test(t.trim())))
  if (direct.matches.length > 0 || direct.mixed || groups.length === 0) return direct
  const tokens = content.toLowerCase().split(/\s+/).map((t) => stripTrailingParticle(t)).filter(Boolean)
  const { tokenVariants } = expandQueryByTokens(tokens.join(' '), groups, { tokens, maxVariants: 8 })
  for (const variant of tokenVariants) {
    const r = identify(specTokens(variant), products)
    if (r.matches.length > 0) return { ...r, text: variant }
  }
  return direct
}

/** 사양 질문일 수 있는 모양인가(색인을 읽기 전 거르기) */
export function isSpecQuestionCandidate(content: string): boolean {
  const text = content.trim()
  if (text.length < 3 || text.length > MAX_SPEC_QUESTION_LENGTH) return false
  if (!ASKING_RE.test(text) || EXCLUDE_RE.test(text)) return false
  return !(detectHumanOnlyTopic(text) || classifyQueryIntent(text) || classifyActionIntent(text))
}

function asksDimensionOfPart(text: string, ids: readonly string[]): boolean {
  const isDimension = (id: string): boolean => id === 'weight' || id === 'size'
  // 적재 무게는 그 자체가 사양 항목이다
  if (!ids.some(isDimension) || ids.every(isDimension) || ids.includes('payload')) return false
  return !/랑|하고|,|및|그리고|[와과]\s/.test(text)
}

export function judgeSpecQuestion(
  content: string,
  products: readonly SpecProduct[],
  groups: readonly SynonymGroup[],
): SpecJudgement {
  const text = content.trim()
  if (!isSpecQuestionCandidate(text)) return NONE

  const aspects = detectSpecAttributes(text)
  const found = identifyWithSynonyms(text, products, groups)
  const matches = found.matches.filter((m) => !hasUnexplainedWords(found.text, m.product, groups))
  if (matches.length === 0) return NONE
  // 상품명을 통째로 적었으면(붙여 써도) 그 상품이다 — 세대 표기(IS III USM)가 기본 이름으로 흘러가지 않게 한다
  const named = fullNameMatch(text, matches)
  const [top] = named ? [named] : matches
  const candidates = named ? [named] : matches.filter((m) => m.mentioned === top.mentioned)
  const tie = !candidates.slice(1).every((m) => isBaseOf(top, m))

  const linesOf = (p: SpecProduct): SpecRow[] => {
    const rows: SpecRow[] = []
    if (aspects.components) {
      const { item } = aspects.components
      rows.push(...(item ? p.components.filter((c) => item.test(c.key) || item.test(c.value)) : p.components))
    }
    for (const a of aspects.attributes) rows.push(...rowsForAttribute(p.specs, a))
    if (!aspects.components) rows.push(...rowsMentionedByKey(p.specs, text))
    return [...new Set(rows)].slice(0, aspects.components && !aspects.components.item ? 20 : MAX_SPEC_LINES)
  }

  const asksSpec = !!aspects.components || aspects.attributes.length > 0 || rowsMentionedByKey(top.product.specs, text).length > 0
  if (!asksSpec) return NONE
  // "FX3 마이크 무게"처럼 딸린 품목의 크기·무게를 묻는 말은 본체 수치로 답하지 않는다("무게랑 마운트"처럼 나열한 것은 답한다)
  if (asksDimensionOfPart(text, aspects.attributes.map((a) => a.id))) return NONE
  if (tie) return { kind: 'ambiguous', productIds: candidates.slice(0, 3).map((m) => m.product.id) }
  const lines = linesOf(top.product)
  if (lines.length === 0) return { kind: 'missing', productId: top.product.id }
  return { kind: 'answer', product: top.product, lines }
}

/** 등록 사양 그대로의 답변 문구 */
export function buildSpecReply(product: Pick<SpecProduct, 'name'>, lines: readonly SpecRow[]): string {
  const body = lines.map((l) => {
    const value = l.value.length > MAX_VALUE_LENGTH ? `${l.value.slice(0, MAX_VALUE_LENGTH)}…` : l.value
    return value ? `- ${l.key}: ${value}` : `- ${l.key}`
  })
  return [`「${product.name}」 등록 사양`, ...body].join('\n')
}
