/**
 * core/specFacts.ts — 상품 사양 문구에서 "확인 가능한 사실"을 읽는 순수 함수 (외부 의존성 없음)
 *
 * 사양은 자유 입력 문구라 표기가 제각각이다(120p · 120fps · 120프레임). 여기서는
 *   ① 영상 규격(해상도 ↔ 프레임)을 짝지어 읽고 ② 질문의 조건과 대조하며 ③ 검색용 표기 변형을 만든다.
 * 원칙: 확실하지 않으면 "충족하지 않음"으로 판정한다(없는 성능을 있다고 안내하지 않는다).
 */

export interface SpecRow {
  key: string
  value: string
}

export type VideoResolution = '720p' | '1080p' | '2.7k' | '4k' | '5k' | '6k' | '8k'

export interface VideoMode {
  res: VideoResolution
  fps: number | null
}

export interface SpecConditions {
  resolution?: VideoResolution
  minFps?: number
  fullframe?: boolean
  waterproof?: boolean
  stabilization?: boolean
}

const RES_RANK: Record<VideoResolution, number> = { '720p': 0, '1080p': 1, '2.7k': 2, '4k': 3, '5k': 4, '6k': 5, '8k': 6 }

const NEGATION_RE = /미\s?지원|불가|지원\s?(안|되지|하지|예정)|없음|없는|[미비]\s?탑재|비\s?방수|별매|필요|하우징|의존|안\s?(됨|돼|되)|아님|아니/
/** 값 전체가 "없다"는 표시 */
const NONE_VALUE_RE = /^(x|×|-|–|n\/?a|no|none)$/i
const ANY_RES_RE = /[2-8](?:\.\d)?k|uhd|fhd|qhd|480p|1440p|\d{4}\s?x\s?\d{3,4}|(?<![a-z])(?:hd|sd)(?![a-z])|720|1080|2160/i
const FPS_VALUES = '(?:23\\.98|24|25|29\\.97|30|48|50|59\\.94|60|90|96|100|119\\.88|120|180|200|240|480|960)'
const TOKEN_RE = new RegExp(
  [
    '(?<res8>8k)', '(?<res6>6(?:\\.\\d)?k)', '(?<res5>5(?:\\.\\d)?k)', '(?<res4>4k|uhd|2160p)',
    '(?<res27>2\\.7k)', '(?<resfhd>1080[pi]?|fhd|full\\s?hd)', '(?<reslow>720[pi]?|480[pi]?|1440p|qhd|(?<![\\d.])2k(?![a-z])|1920\\s?x\\s?\\d{3,4}|(?<![a-z])(?:hd|sd)(?![a-z]))',
    '(?<fps>\\d{2,3}(?:\\.\\d+)?)\\s?(?:fps|프레임)',
    `(?<fpsp>(?<![\\d.])${FPS_VALUES})p(?![a-z0-9])`,
  ].join('|'),
  'gi',
)

/** 구간 구분: 줄바꿈 · | · ; · 쉼표(숫자 자릿수 제외) · 공백이 있는 / */
function segments(value: string): string[] {
  // 괄호 안에 다른 해상도가 적혀 있으면 따로 읽는다("4K 30p (120p는 FHD)")
  // "120fps(크롭 FHD)"처럼 프레임 뒤 괄호에 해상도만 있으면 그 프레임은 괄호 해상도의 것이다
  const requalified = value.replace(
    /(\d{2,3}(?:\.\d+)?\s?(?:fps|프레임|p))\s*\(([^)]*)\)/gi,
    (whole: string, fps: string, inner: string) => (ANY_RES_RE.test(inner) && !/fps|프레임|\d{2,3}p/i.test(inner) ? `|${inner} ${fps}|` : whole),
  )
  const opened = requalified.replace(/\(([^)]*)\)/g, (_, inner: string) => (ANY_RES_RE.test(inner) ? `|${inner}|` : ` ${inner} `))
  return opened.split(/\n|\||;|·|,(?!\d{3})|\s+\/\s+/).map((s) => s.trim()).filter(Boolean)
}

function resolutionOf(g: Record<string, string | undefined>): VideoResolution | null {
  if (g.res8) return '8k'
  if (g.res6) return '6k'
  if (g.res5) return '5k'
  if (g.res4) return '4k'
  if (g.res27) return '2.7k'
  if (g.resfhd) return '1080p'
  if (g.reslow) return '720p'
  return null
}

/** 사양 값 하나에서 (해상도, 프레임) 목록을 읽는다. 프레임은 앞선 해상도에, 앞에 없으면 바로 뒤 해상도에 묶는다. */
export function parseVideoModes(value: string): VideoMode[] {
  const out: VideoMode[] = []
  for (const seg of segments(value)) {
    if (NEGATION_RE.test(seg)) continue
    let current: VideoResolution | null = null
    let currentHasFps = false
    const waiting: number[] = []
    for (const m of seg.matchAll(TOKEN_RE)) {
      const g = (m.groups ?? {}) as Record<string, string | undefined>
      const res = resolutionOf(g)
      if (res) {
        if (current && !currentHasFps) out.push({ res: current, fps: null })
        current = res
        currentHasFps = false
        if (waiting.length > 0) {
          for (const fps of waiting.splice(0)) out.push({ res, fps })
          currentHasFps = true
        }
        continue
      }
      const fps = Number(g.fps ?? g.fpsp)
      if (!Number.isFinite(fps)) continue
      if (current) {
        out.push({ res: current, fps })
        currentHasFps = true
      } else {
        waiting.push(fps)
      }
    }
    if (current && !currentHasFps) out.push({ res: current, fps: null })
  }
  return out
}

const FULLFRAME_RE = /풀\s?-?\s?프레임|full\s?-?\s?frame/i
const WATERPROOF_RE = /방수|ipx?\d|수심\s?\d/i
const STABILIZE_RE = /손\s?떨림|흔들림\s?보정|안정화|ibis|stabili/i

/** 질문에 담긴 성능 조건. 조건이 하나도 없으면 null. */
export function parseSpecConditions(question: string): SpecConditions | null {
  const cond: SpecConditions = {}
  const modes = parseVideoModes(question)
  const res = modes.map((m) => m.res).sort((a, b) => RES_RANK[b] - RES_RANK[a])[0]
  if (res) cond.resolution = res
  const fpsMatch = /(\d{2,3})\s?(?:fps|프레임|p(?![a-z0-9]))/i.exec(question.replace(/1080p|2160p/gi, ''))
  if (fpsMatch) cond.minFps = Number(fpsMatch[1])
  else if (res) {
    // "4k 120"처럼 단위 없이 쓴 프레임
    const bare = /(?<![\d.])(60|120|180|240)(?![\d.a-z])/i.exec(question)
    if (bare) cond.minFps = Number(bare[1])
  }
  if (FULLFRAME_RE.test(question)) cond.fullframe = true
  if (/방수|수중|물\s?속/.test(question)) cond.waterproof = true
  if (/손\s?떨림|흔들림|ibis/i.test(question)) cond.stabilization = true
  return Object.keys(cond).length > 0 ? cond : null
}

/** 사양이 조건을 모두 "문구로 확인"해 주는지 */
export function satisfiesSpecConditions(rows: readonly SpecRow[], cond: SpecConditions): boolean {
  const texts = rows.map((r) => ({ key: r.key, all: `${r.key} ${r.value}`, value: r.value }))
  const affirmed = (re: RegExp): boolean =>
    texts.some((t) => re.test(t.all) && segments(t.value || t.key).some((s) => !NEGATION_RE.test(s) && !NONE_VALUE_RE.test(s) && !(re === FULLFRAME_RE && /환산|aps-?c|크롭/i.test(s)) && (re.test(s) || re.test(t.key))))

  if (cond.resolution || cond.minFps) {
    const wantRank = cond.resolution ? RES_RANK[cond.resolution] : 0
    const found = texts.some((t) =>
      parseVideoModes(t.value).some(
        (m) => RES_RANK[m.res] >= wantRank && (!cond.minFps || (m.fps !== null && m.fps >= cond.minFps)),
      ),
    )
    if (!found) return false
  }
  if (cond.fullframe && !affirmed(FULLFRAME_RE)) return false
  if (cond.waterproof && !affirmed(WATERPROOF_RE)) return false
  if (cond.stabilization && !affirmed(STABILIZE_RE)) return false
  return true
}

/** 검색 색인에 덧붙일 표기 변형(기존 문구는 그대로 두고 더하기만 한다) */
export function unitSearchVariants(text: string): string {
  const out = new Set<string>()
  for (const m of parseVideoModes(text)) {
    if (m.res === '4k') out.add('4k')
    if (m.fps !== null) for (const s of ['fps', 'p', '프레임']) out.add(`${Math.round(m.fps)}${s}`)
  }
  if (FULLFRAME_RE.test(text)) out.add('풀프레임')
  return [...out].join(' ')
}
