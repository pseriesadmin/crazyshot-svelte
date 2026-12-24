// securityBot/probe.ts — 보안봇 '문 두드리기': 로그인 없이 관리 화면·관리 기능을 두드려 내용이 나가는지 본다(순수 로직 — 요청 함수는 밖에서 받는다).
//  · 화면: 화면 데이터 요청(`…/__data.json`)을 그대로 한 번, 상위 구역을 앞에서부터 건너뛰고 나머지만 실행시키는 조합으로 네 번 보낸다. 맨 위 공통 구역 아래에서 내용이 하나라도 오면 '열림'.
//    건너뛰기 표시는 주소의 물음표 뒤 값(x-sveltekit-invalidated)으로만 전달된다 — 자리마다 1=실행, 0·자리 없음=건너뜀(SvelteKit runtime/server/respond.js). 판을 올리면 이 계약을 다시 확인한다.
//  · 기능: 읽기(GET) 요청만 보낸다. 정상 응답(2xx)이면 '열림'. 내용을 바꾸는 요청은 보내지 않는다. 응답 내용은 읽지 않고 상태만 본다(끝나지 않는 실시간 전송 응답에 붙잡히지 않게).
//  · 요청 실패·서버 오류(5xx)·읽을 수 없는 응답·시간 초과가 하나라도 있으면 '끝내지 못함'으로 둔다 — 정상으로 치지 않는다(기존 결과를 해결로 닫지 않게).
//    화면 처리 중 오류도 같다 — 프레임워크는 그것을 정상 응답 안의 오류 구역(상태 없음·5xx)으로 돌려준다(SvelteKit runtime/server/data/index.js).
//    요청 하나가 응답 없이 멈춰도 전체가 멈추지 않도록 요청마다 기다리는 시간을 두고, 시간이 끝난 요청은 끊는다.
//    끝내지 못한 곳은 수와 앞 몇 곳을 돌려준다(실패한 곳 먼저 — 같은 곳에서 계속 막힐 때 원인을 찾게). 시간이 끝나 두드리지 못한 곳은 따로 센다.
//  · 서버가 자기 자신을 안에서 부르는 호출로 쓴다(바깥 통신 없음, 로그인 정보 없음). 한계: 로그인한 고객·파트너 계정, 서버 앞단, 내용을 바꾸는 요청(POST 등)만 받는 기능, 다른 서버 묶음에서 도는 곳(OUTSIDE_BUNDLE)은 보지 않는다.
//    자리 표시에 가짜 값을 넣으므로, 권한 확인보다 '없는 대상' 응답을 먼저 내는 곳은 닫힘으로 보인다(그런 응답 수는 unclear 로 남긴다).

/** 주소의 자리 표시([id] 등)에 넣는 가짜 값 — 형식 검사(UUID)를 지나 권한 확인까지 닿게 한다 */
export const PROBE_PARAM = '00000000-0000-4000-8000-000000000000'
/** 원래 로그인 없이 열리는 관리 화면 — 이유와 함께 적는다 */
const PUBLIC_PAGES: Record<string, string> = { '/cms/login': '로그인 화면' }
/** 원래 로그인 없이 응답하는 관리 기능 — 이유와 함께 적는다(지금은 없음) */
const PUBLIC_APIS: Record<string, string> = {}
/**
 * 다른 서버 묶음에서 도는 곳 — 주소별 실행 설정(export const config)을 따로 둔 화면·기능은 배포 때 별도 묶음이 된다.
 * 안에서 부른 호출이 자기 묶음에 없는 주소면 프레임워크가 실제 바깥 요청으로 바꿔 보내(SvelteKit runtime/server/respond.js) 관제에 바깥 접속으로 기록되므로 두드리지 않는다.
 * 로컬 개발 서버는 묶음이 하나라 이 차이가 드러나지 않는다. 시험(probe.test.ts '다른 서버 묶음')이 소스와 대조한다 — 새로 생기면 이유와 함께 적는다.
 */
export const OUTSIDE_BUNDLE: Record<string, string> = {
  '/api/cms/contract-templates/export-pdf': '계약서 양식 PDF 만들기 — 실행 시간 설정을 따로 둠',
  [`/api/cms/contracts/${PROBE_PARAM}/preview-pdf`]: '계약서 미리보기 PDF — 실행 시간 설정을 따로 둠',
}

const PAGE_ROOTS = ['/src/routes/cms']
/** 관리 기능은 /api/cms 아래와, 관리 화면 폴더 안에 함께 둔 것(/cms/…/+server.ts) 둘 다 */
const API_ROOTS = ['/src/routes/api/cms', '/src/routes/cms']
/** 화면 구역만 서버에 둔 화면(+page.server.ts 만 있는 이동 전용 화면)도 대상이다 */
const PAGE_LEAVES = ['+page.svelte', '+page.server.ts']
const API_LEAVES = ['+server.ts']
export const SKIP_PARAM = 'x-sveltekit-invalidated'
/** 구역 표시 — 없음(전부 실행) + 앞 1~4구역을 건너뛰고 나머지를 실행(구역 수보다 긴 자리는 무시된다) */
export const MASKS: Array<string | undefined> = [undefined, '01111111', '00111111', '00011111', '00001111']
/** 로그인 없는 읽기 요청에 관리 기능이 내놓는 보통의 거절 — 이 밖의 응답은 권한 확인 전에 끝났을 수 있어 수를 남긴다 */
const USUAL_REFUSALS = new Set([401, 403, 405])
const DEFAULT_DEADLINE_MS = 25_000
/** 요청 하나를 기다리는 시간 — 로그인 없는 요청은 곧바로 거절되는 것이 정상이라 넉넉한 값이다 */
const DEFAULT_REQUEST_MS = 8_000
const WORKERS = 4
/** 끝내지 못한 곳·수를 남긴 곳 가운데 주소를 돌려주는 수(서버 기록·점검 기록용) */
const SHOWN = 5

export interface ProbeTargets { pages: string[]; apis: string[] }
export interface ProbeOpen { kind: 'page' | 'api'; path: string }
export interface ProbeResult {
  complete: boolean; pages: number; apis: number; open: ProbeOpen[]
  /** 열리지는 않았지만 보통의 거절(401·403·405, 화면은 로그인 화면으로 보내기 포함)이 아닌 응답을 준 관리 화면·관리 기능 수 — 권한 확인까지 닿았는지 알 수 없다 */
  unclear: number
  /** 그 가운데 앞 몇 곳의 주소 — 숫자만으로는 따라가 볼 수 없다 */
  unclearAt: string[]
  /** 끝내지 못한 곳(요청 실패·서버 오류·읽을 수 없는 응답·시간 초과) 수 — complete 는 이 수가 0일 때만 참 */
  missed: number
  /** 그 가운데 정해 둔 전체 시간이 끝나 두드리지 못했거나 도중에 끊긴 곳 수 — 원인이 아니라 결과다 */
  missedLate: number
  /** 끝내지 못한 곳 앞 몇 곳의 주소 — 실패한 곳 먼저, 그다음 시간이 끝나 못 본 곳 */
  missedAt: string[]
  /** 걸린 시간(ms) */
  ms: number
}
export type ProbeVerdict = 'open' | 'closed' | 'unknown'
export type ProbeFetch = (path: string, init: { method: 'GET'; headers: Record<string, string>; signal: AbortSignal }) => Promise<{ status: number; text: () => Promise<string>; body?: { cancel: () => Promise<void> } | null }>

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function toPath(file: string, roots: string[], leaves: string[]): string | null {
  const leaf = leaves.find((l) => file.endsWith(`/${l}`))
  if (!leaf || !roots.some((root) => file.startsWith(`${root}/`))) return null
  const segments = file.slice('/src/routes'.length, -leaf.length - 1).split('/').filter((s) => s && !(s.startsWith('(') && s.endsWith(')')))
  return `/${segments.map((s) => (s.includes('[') ? PROBE_PARAM : s)).join('/')}`
}

/** 화면·기능 파일 목록 → 두드릴 주소 */
export function toTargets(pageFiles: string[], apiFiles: string[]): ProbeTargets {
  const collect = (files: string[], roots: string[], leaves: string[], skip: Record<string, string>): string[] =>
    [...new Set(files.map((f) => toPath(f, roots, leaves)).filter((p): p is string => p !== null && !(p in skip) && !(p in OUTSIDE_BUNDLE)))].sort()
  return { pages: collect(pageFiles, PAGE_ROOTS, PAGE_LEAVES, PUBLIC_PAGES), apis: collect(apiFiles, API_ROOTS, API_LEAVES, PUBLIC_APIS) }
}

/** 구역 하나가 실제 내용을 담았는가 — 빈 값·건너뜀·오류는 내용이 아니다 */
function hasContent(node: unknown): boolean {
  if (!isRecord(node) || node.type !== 'data' || !Array.isArray(node.data)) return false
  const [first] = node.data as unknown[]
  return !(node.data.length === 1 && (first === null || (isRecord(first) && Object.keys(first).length === 0)))
}

/** 오류 구역의 상태 — 오류 구역이 아니면 undefined, 상태 없이 끝난 오류(화면 처리 중 예외)는 null */
function errorStatus(node: unknown): number | null | undefined {
  if (!isRecord(node) || node.type !== 'error') return undefined
  return typeof node.status === 'number' ? node.status : null
}
/** 화면 처리 중 오류로 끝난 구역 — 상태가 없거나 서버 오류(5xx) */
function isCrash(node: unknown): boolean {
  const status = errorStatus(node)
  return status === null || (status !== undefined && status >= 500)
}
/** 보통의 권한 거절(401·403·405)이 아닌 거절로 끝난 구역 — 없는 대상(404) 등은 권한 확인까지 닿았는지 알 수 없다 */
function isOddRefusal(node: unknown): boolean {
  const status = errorStatus(node)
  return typeof status === 'number' && status < 500 && !USUAL_REFUSALS.has(status)
}

/** 화면 데이터 요청의 응답 읽기 — 판정과, 닫혔더라도 보통의 거절이 아니었는지(odd) */
function readPage(status: number, body: string): { verdict: ProbeVerdict; odd: boolean } {
  if (status >= 500) return { verdict: 'unknown', odd: false }
  // 화면은 로그인 화면으로 보내는 것이 보통이다 — 없는 주소(404) 같은 거절은 권한 확인 전에 끝났을 수 있다
  if (status < 200 || status >= 300) return { verdict: 'closed', odd: status >= 400 && !USUAL_REFUSALS.has(status) }
  let parsed: unknown
  try { parsed = JSON.parse(body.split('\n', 1)[0]) } catch { return { verdict: 'unknown', odd: false } }
  if (!isRecord(parsed)) return { verdict: 'unknown', odd: false }
  if (parsed.type === 'redirect') return { verdict: 'closed', odd: false }
  if (parsed.type !== 'data' || !Array.isArray(parsed.nodes)) return { verdict: 'unknown', odd: false }
  // 맨 위(0번)는 누구에게나 나가는 공통 구역이다 — 그 아래에서 내용이 오면 열림
  const below = parsed.nodes.slice(1)
  if (below.some(hasContent)) return { verdict: 'open', odd: false }
  // 화면 처리 중 오류는 닫혔다는 증거가 아니다 — 응답 전체가 서버 오류일 때와 같게 둔다.
  // 닫힘으로 적으면, 로그인 확인 없이 열려 있던 화면이 DB 장애 같은 순간에 오류를 냈을 때 이미 찾아 둔 결과가 '해결'로 닫힌다
  if (below.some(isCrash)) return { verdict: 'unknown', odd: false }
  return { verdict: 'closed', odd: below.some(isOddRefusal) }
}

/** 화면 데이터 요청의 응답 판정 */
export function judgePage(status: number, body: string): ProbeVerdict {
  return readPage(status, body).verdict
}

/** 관리 기능 읽기 요청의 응답 판정 */
export function judgeApi(status: number): ProbeVerdict {
  // 서버 오류는 닫혔다는 증거가 아니다 — 끝내지 못한 것으로 둔다
  if (status >= 500) return 'unknown'
  return status >= 200 && status < 300 ? 'open' : 'closed'
}

/** 대상 전부를 두드린다. 요청 함수는 로그인 정보를 싣지 않는 것을 받아야 한다 */
export async function runProbe(fetcher: ProbeFetch, targets: ProbeTargets, opts: { deadlineMs?: number; requestMs?: number; now?: () => number } = {}): Promise<ProbeResult> {
  const now = opts.now ?? Date.now
  const started = now()
  const until = started + (opts.deadlineMs ?? DEFAULT_DEADLINE_MS)
  const requestMs = opts.requestMs ?? DEFAULT_REQUEST_MS
  const open: ProbeOpen[] = []
  const failed: ProbeOpen[] = []
  const late: ProbeOpen[] = []
  const unclear: ProbeOpen[] = []

  // 응답이 오지 않는 요청에 붙잡히지 않도록 요청마다 기다리는 시간을 둔다(남은 전체 시간을 넘지 않게).
  // 'late' = 전체 시간이 끝남, 'failed' = 요청 실패·요청 하나의 기다림 초과
  const ask = async (path: string, readBody: boolean): Promise<{ status: number; body: string } | 'late' | 'failed'> => {
    const left = until - now()
    if (left <= 0) return 'late'
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        (async (): Promise<{ status: number; body: string }> => {
          const res = await fetcher(path, { method: 'GET', headers: {}, signal: abort.signal })
          if (readBody) return { status: res.status, body: await res.text() }
          // 읽지 않는 응답은 닫아 둔다 — 열려 있는 실시간 전송이 서버에 남지 않게
          void res.body?.cancel().catch(() => undefined)
          return { status: res.status, body: '' }
        })(),
        new Promise<'late' | 'failed'>((resolve) => {
          timer = setTimeout(() => { abort.abort(); resolve(left <= requestMs ? 'late' : 'failed') }, Math.min(left, requestMs))
        }),
      ])
    } catch {
      return 'failed'
    } finally {
      clearTimeout(timer)
    }
  }
  const miss = (why: 'late' | 'failed', at: ProbeOpen): void => { (why === 'late' ? late : failed).push(at) }
  const page = async (path: string): Promise<void> => {
    const at: ProbeOpen = { kind: 'page', path }
    let odd = false
    for (const mask of MASKS) {
      const r = await ask(`${path}/__data.json${mask ? `?${SKIP_PARAM}=${mask}` : ''}`, true)
      if (typeof r === 'string') { miss(r, at); return }
      const read = readPage(r.status, r.body)
      if (read.verdict === 'unknown') { miss('failed', at); return }
      if (read.verdict === 'open') { open.push(at); return }
      // 조합 가운데 하나라도 보통이 아닌 거절이면 남긴다 — 실제 서버는 화면 구역만 실행한 조합에서만 그렇게 답한다
      if (read.odd) odd = true
    }
    if (odd) unclear.push(at)
  }
  const api = async (path: string): Promise<void> => {
    const at: ProbeOpen = { kind: 'api', path }
    const r = await ask(path, false)
    if (typeof r === 'string') { miss(r, at); return }
    const verdict = judgeApi(r.status)
    if (verdict === 'unknown') miss('failed', at)
    else if (verdict === 'open') open.push(at)
    else if (!USUAL_REFUSALS.has(r.status)) unclear.push(at)
  }

  const jobs: Array<() => Promise<void>> = [...targets.pages.map((p) => () => page(p)), ...targets.apis.map((p) => () => api(p))]
  let next = 0
  await Promise.all(Array.from({ length: WORKERS }, async () => {
    while (next < jobs.length) await jobs[next++]()
  }))
  // 화면 먼저, 그다음 경로순(대상 목록과 같은 단순 비교 — 실행 환경의 언어 설정을 타지 않게)
  const order = (o: ProbeOpen): string => `${o.kind === 'page' ? 0 : 1}${o.path}`
  const sorted = (list: ProbeOpen[]): ProbeOpen[] => list.sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0))
  const paths = (list: ProbeOpen[]): string[] => list.slice(0, SHOWN).map((o) => o.path)
  const missed = failed.length + late.length
  return {
    complete: missed === 0, pages: targets.pages.length, apis: targets.apis.length,
    unclear: unclear.length, unclearAt: paths(sorted(unclear)),
    missed, missedLate: late.length, missedAt: paths([...sorted(failed), ...sorted(late)]),
    ms: now() - started, open: sorted(open),
  }
}
