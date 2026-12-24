/**
 * 관리 화면(/cms) 서버 load 의 권한 확인 가드 (소스 스캔)
 *
 * 로그인·직원·메뉴 권한 확인은 src/routes/cms/+layout.server.ts 한 곳이 맡는다. 그런데 화면 데이터 요청은
 * 상위(레이아웃) load 를 실행하지 않고 그 화면의 load 만 실행하게 할 수 있다. 그래서 데이터를 읽는 load 는
 * 읽기 전에 반드시 `await parent()` 로 상위 확인을 다시 실행해야 한다(확인에 걸리면 거기서 이동이 일어난다).
 *
 * 이 시험은 /cms 아래 모든 서버 load 를 읽어, 데이터를 읽는 load 가 첫 읽기보다 앞에서 `await parent()` 를
 * 부르는지 확인한다. 새 화면을 만들 때 빠뜨리면 여기서 실패한다.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

const CMS_DIR = join(process.cwd(), 'src', 'routes', 'cms')

/** 확인을 건너뛰어도 되는 파일 — 이유를 반드시 적는다 */
const EXEMPT: Record<string, string> = {
  '+layout.server.ts': '관문 자체',
  'login/+page.server.ts': '로그인 화면(공개)',
  'chat/+page.server.ts': '로그인만 확인하고, 데이터는 자체 권한 확인을 가진 /api/chat/sessions 로만 읽는다',
}

function walk(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...walk(p))
    else if (name === '+page.server.ts' || name === '+layout.server.ts') out.push(p)
  }
  return out
}

/** `export const load … = async (…) => { … }` 의 본문(중괄호 짝 맞춤) */
function loadBody(src: string): string | null {
  const m = /export\s+const\s+load\b[^=]*=\s*(?:async\s*)?\([^)]*\)\s*=>\s*\{/.exec(src)
  if (!m) return null
  let depth = 0
  for (let i = m.index + m[0].length - 1; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}' && --depth === 0) return src.slice(m.index, i + 1)
  }
  return null
}

/** 주석을 같은 길이의 공백으로 지운다 — 주석 속 `await parent()` 가 통과시키지 못하게 */
function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\/|(?<![:'"`\\])\/\/[^\n]*/g, (m) => m.replace(/[^\n]/g, ' '))
}

/**
 * 데이터를 읽을 수 있는 첫 위치 (-1 = 읽지 않음).
 * 이름으로 알아보는 읽기 호출에 더해, 세션 확인(safeGetSession)·parent 가 아닌 모든 `await` 를 읽기로 본다
 * — 처음 보는 헬퍼로 읽는 load 도 놓치지 않기 위해서다.
 */
function firstReadIndex(body: string): number {
  const hits = [/createClient\(/, /\.from\(/, /\.rpc\(/, /\bfetch\(/, /locals\.supabase/, /[aA]dmin\(/, /await\s+(?!parent\(\)|locals\.safeGetSession\(\))/]
    .map((re) => body.search(re))
    .filter((i) => i >= 0)
  return hits.length ? Math.min(...hits) : -1
}

/** 본문을 읽고 판정한다 — 통과면 null, 아니면 이유 */
function judge(src: string): string | null {
  const clean = stripComments(src)
  const body = loadBody(clean)
  if (body === null) {
    // load 가 없으면 내보낼 데이터도 없다. 이 가드가 읽지 못하는 모양으로 load 를 내보내면 막는다.
    return /export\s+(async\s+)?function\s+load\b|export\s*\{[^}]*\bload\b|export\s+const\s+load\b/.test(clean)
      ? 'load 는 `export const load = async (…) => {` 모양으로 쓴다'
      : null
  }
  const read = firstReadIndex(body)
  if (read < 0) return null // 이동만 하거나 빈 값만 돌려준다
  const gate = body.search(/await\s+parent\(\)/)
  if (gate < 0) return '데이터를 읽는 load 는 `await parent()` 로 상위 권한 확인을 실행해야 한다'
  if (gate > read) return '`await parent()` 는 첫 데이터 읽기보다 앞에 있어야 한다'
  return null
}

const files = walk(CMS_DIR).map((p) => ({ p, rel: relative(CMS_DIR, p).split(sep).join('/') }))

describe('관리 화면 서버 load — 데이터를 읽기 전에 상위 권한 확인을 다시 실행한다', () => {
  it('점검 대상이 충분히 잡힌다(경로가 바뀌어 시험이 비는 것을 막는다)', () => {
    expect(files.length).toBeGreaterThan(40)
    for (const rel of Object.keys(EXEMPT)) expect(files.some((f) => f.rel === rel), rel).toBe(true)
  })

  for (const { p, rel } of files) {
    if (EXEMPT[rel]) continue
    it(rel, () => {
      expect(judge(readFileSync(p, 'utf8'))).toBeNull()
    })
  }
})

describe('가드 자체 검증 — 빠져나갈 모양을 잡는다', () => {
  const head = "export const load: PageServerLoad = async ({ parent }) => {\n"
  it('확인 없이 읽으면 실패', () => {
    expect(judge(head + "  const rows = await getRows()\n  return { rows }\n}")).not.toBeNull()
    expect(judge(head + "  const a = createClient(u, k)\n  return { a }\n}")).not.toBeNull()
  })
  it('주석 속 parent 는 인정하지 않는다', () => {
    expect(judge(head + "  // await parent()\n  const rows = await getRows()\n  return { rows }\n}")).not.toBeNull()
    expect(judge(head + "  /* await parent() */\n  const rows = await getRows()\n  return { rows }\n}")).not.toBeNull()
  })
  it('읽은 뒤에 부른 parent 는 인정하지 않는다', () => {
    expect(judge(head + "  const rows = await getRows()\n  await parent()\n  return { rows }\n}")).not.toBeNull()
  })
  it('읽지 못하는 모양의 load 는 실패', () => {
    expect(judge("export async function load() { return {} }")).not.toBeNull()
    expect(judge("export { load } from './shared'")).not.toBeNull()
    expect(judge("const fn = async () => ({})\nexport const load = fn")).not.toBeNull()
  })
  it('올바른 모양은 통과', () => {
    expect(judge(head + "  const { cmsRole } = await parent()\n  const rows = await getRows()\n  return { rows, cmsRole }\n}")).toBeNull()
    expect(judge("export const load: PageServerLoad = async ({ locals, parent }) => {\n  const { session } = await locals.safeGetSession()\n  await parent()\n  return { x: await getRows() }\n}")).toBeNull()
    expect(judge("export const load: PageServerLoad = () => {\n  throw redirect(303, '/cms')\n}")).toBeNull()
    expect(judge("export const actions = {}")).toBeNull()
  })
})
