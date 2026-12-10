/**
 * adapters/specDictionary.ts — 사양 대표 항목 사전 (crazyshot 촬영장비 전용, 순수 데이터·함수)
 *
 * CMS 사양의 항목 이름은 자유 입력이라 수백 가지다("마운트 / 센서", "이미지 센서", "센서/엔진"…).
 * 대표 항목마다 ① 저장된 항목 이름을 알아보는 규칙(keyRe) ② 고객 말투를 알아보는 규칙(questionRe)을 둔다.
 * 항목 이름으로 못 찾으면 valueRe(값 안의 단서)로 한 번 더 찾는다.
 */
import type { SpecRow } from '../core/specFacts'

export interface SpecAttribute {
  id: string
  keyRe: RegExp
  questionRe: RegExp
  valueRe?: RegExp
}

export const SPEC_ATTRIBUTES: readonly SpecAttribute[] = [
  { id: 'sensor', keyRe: /센서/, questionRe: /센서|판형|풀\s?프레임|크롭\s?바디|aps-?c/i },
  { id: 'pixel', keyRe: /화소|해상력|사진\s?해상도/, valueRe: /화소/, questionRe: /화소|해상력/ },
  { id: 'video', keyRe: /동영상|영상(?!\s?전송)|비디오|해상도\s?및\s?프레임/, valueRe: /\d\s?(fps|프레임)|4k[^가-힣]{0,6}\d+p/i, questionRe: /동영상|영상(?!\s?전송)|[248]\s?k(?![a-z])|프레임|fps|슬로\s?(우\s?)?모/i },
  { id: 'stabilization', keyRe: /손떨림|안정화|stabili|\(IS\)/i, questionRe: /손\s?떨|흔들림|안정화|ibis/i },
  { id: 'weight', keyRe: /무게|중량|질량|weight/i, questionRe: /무게|몇\s?(g|kg|그램|키로|킬로)|무거|가벼/i },
  { id: 'size', keyRe: /크기|치수|사이즈|size/i, questionRe: /크기|치수|사이즈|얼마나\s?(커|큰|작)/ },
  { id: 'mount', keyRe: /마운트/, questionRe: /마운트/ },
  { id: 'focal', keyRe: /초점\s?거리|화각/, questionRe: /초점\s?거리|화각|몇\s?(mm|미리)/i },
  { id: 'aperture', keyRe: /조리개/, questionRe: /조리개|f\s?값/i },
  { id: 'minfocus', keyRe: /최단\s?촬영|접사/, questionRe: /최단\s?(촬영|거리)|접사/ },
  { id: 'filter', keyRe: /필터\s?구[경]/, questionRe: /필터\s?(구경|사이즈|크기|지름)/ },
  { id: 'battery', keyRe: /배터리|전원|전력|충전|작동\s?시간|비행\s?시간/, questionRe: /배터리|밧데리|충전|전원|몇\s?시간|비행\s?시간/ },
  { id: 'storage', keyRe: /저장|메모리|미디어/, questionRe: /저장|메모리|(?<![a-z])sd(?![a-z])|cfexpress/i },
  { id: 'waterproof', keyRe: /방수|방진|방적|내구/, valueRe: /방수|ipx?\d/i, questionRe: /방수|방진|내구|물\s?속|수중/ },
  { id: 'display', keyRe: /액정|디스플레이|LCD|화면|스크린|모니터/i, questionRe: /액정|디스플레이|lcd|화면|스크린/i },
  { id: 'ports', keyRe: /단자|입출력|포트|인터페이스/, questionRe: /단자|입출력|포트|hdmi|usb/i },
  { id: 'iso', keyRe: /ISO|감도/i, questionRe: /iso|감도/i },
  { id: 'af', keyRe: /AF|오토\s?포커스|자동\s?초점|초점\s?시스템/, questionRe: /(?<![a-z])af(?![a-z])|오토\s?포커스|자동\s?초점/i },
  { id: 'audio', keyRe: /오디오|마이크|음질/, questionRe: /오디오|마이크/ },
  { id: 'payload', keyRe: /적재|하중|payload/i, questionRe: /적재|하중|몇\s?(kg|키로|킬로)까지/i },
]

const COMPONENT_QUESTION_RE = /구성\s?품|구성|들어\s?(있|가)|포함|동봉|같이\s?(오|와|줘|주|있)|몇\s?(개|장)/
const COMPONENT_ITEMS: ReadonlyArray<{ question: RegExp; entry: RegExp }> = [
  { question: /배터리|밧데리/, entry: /배터리|밧데리|battery/i },
  { question: /충전기/, entry: /충전기|charger/i },
  { question: /메모리|(?<![a-z])sd(?![a-z])/i, entry: /메모리|(?<![a-z])sd(?![a-z])|cfexpress|card/i },
  { question: /케이블|선/, entry: /케이블|cable/i },
  { question: /렌즈/, entry: /렌즈|lens/i },
  { question: /마이크/, entry: /마이크|mic/i },
  { question: /가방|케이스/, entry: /가방|케이스|bag|case/i },
]

export interface SpecQuestionAspects {
  attributes: SpecAttribute[]
  /** 구성품을 묻는 질문. item 이 있으면 그 품목 줄만 */
  components: { item: RegExp | null } | null
}

/** 질문이 묻는 사양 항목 */
export function detectSpecAttributes(question: string): SpecQuestionAspects {
  let attributes = SPEC_ATTRIBUTES.filter((a) => a.questionRe.test(question))
  const has = (id: string): boolean => attributes.some((a) => a.id === id)
  if (has('sensor') || has('display') || has('filter')) attributes = attributes.filter((a) => a.id !== 'size')
  let components: SpecQuestionAspects['components'] = null
  if (COMPONENT_QUESTION_RE.test(question)) {
    const item = COMPONENT_ITEMS.find((c) => c.question.test(question))?.entry ?? null
    if (item || /구성|들어\s?(있|가)|동봉/.test(question)) {
      components = { item }
      attributes = []
    }
  }
  return { attributes, components }
}

const compact = (s: string): string => s.toLowerCase().replace(/[^a-z0-9가-힣]/g, '')

/** 대표 항목에 해당하는 사양 줄. 항목 이름 → (없으면) 값 안의 단서 순. */
export function rowsForAttribute(rows: readonly SpecRow[], attr: SpecAttribute): SpecRow[] {
  const byKey = rows.filter((r) => attr.keyRe.test(r.key))
  if (byKey.length > 0) return byKey
  return attr.valueRe ? rows.filter((r) => attr.valueRe!.test(r.value)) : []
}

/** 질문에 저장된 항목 이름이 그대로 들어 있는 줄(4글자 이상만) */
export function rowsMentionedByKey(rows: readonly SpecRow[], question: string): SpecRow[] {
  const q = compact(question)
  return rows.filter((r) => {
    const k = compact(r.key)
    return k.length >= 4 && q.includes(k)
  })
}
