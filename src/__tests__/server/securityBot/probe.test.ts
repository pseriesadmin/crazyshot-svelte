import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { judgeApi, judgePage, runProbe, toTargets, MASKS, OUTSIDE_BUNDLE, PROBE_PARAM, SKIP_PARAM, type ProbeFetch } from '$lib/server/securityBot/probe'
import { evaluate, type BotSnapshots } from '$lib/server/securityBot/checks'

/** 보안봇 '문 두드리기' — 로그인 없이 관리 화면·관리 기능을 두드려 내용이 나가는지 본다(판정·대상 수집·실행) */
const data = (...nodes: unknown[]): string => JSON.stringify({ type: 'data', nodes })
const SKIP = { type: 'skip' }
const filled = { type: 'data', data: [{ rows: 1 }, [2], 'x'] }
const empty = { type: 'data', data: [{}] }

describe('대상 수집', () => {
  it('파일 경로를 주소로 바꾸고, 자리 표시는 가짜 값으로 채우며, 묶음 폴더는 뺀다', () => {
    const t = toTargets(
      ['/src/routes/cms/+page.svelte', '/src/routes/cms/mobile/[id]/+page.svelte', '/src/routes/cms/(grp)/set/[[opt]]/[...rest]/+page.svelte'],
      ['/src/routes/api/cms/reservations/[id]/dhero/+server.ts'],
    )
    expect(t.pages).toEqual(['/cms', `/cms/mobile/${PROBE_PARAM}`, `/cms/set/${PROBE_PARAM}/${PROBE_PARAM}`].sort())
    expect(t.apis).toEqual([`/api/cms/reservations/${PROBE_PARAM}/dhero`])
  })
  it('원래 공개인 화면(로그인)은 대상에서 빼고, 같은 주소는 한 번만 넣는다', () => {
    const t = toTargets(['/src/routes/cms/login/+page.svelte', '/src/routes/cms/a/+page.svelte', '/src/routes/cms/(x)/a/+page.svelte'], [])
    expect(t.pages).toEqual(['/cms/a'])
  })
  it('관리 화면 폴더에 함께 둔 기능과, 서버 구역만 있는 화면도 대상이다', () => {
    const t = toTargets(
      ['/src/routes/cms/set/+page.server.ts', '/src/routes/cms/a/+page.svelte', '/src/routes/cms/a/+page.server.ts', '/src/routes/cms/a/+server.ts'],
      ['/src/routes/cms/customers/points/+server.ts', '/src/routes/api/cms/x/+server.ts', '/src/routes/cms/a/+page.svelte'],
    )
    expect(t).toEqual({ pages: ['/cms/a', '/cms/set'], apis: ['/api/cms/x', '/cms/customers/points'] })
  })
  it('관리 구역 밖의 파일은 받지 않는다', () => {
    expect(toTargets(['/src/routes/mypage/+page.svelte'], ['/src/routes/api/search/+server.ts'])).toEqual({ pages: [], apis: [] })
  })
})

describe('화면 판정', () => {
  it('로그인으로 보내면 닫힘', () => {
    expect(judgePage(200, JSON.stringify({ type: 'redirect', location: '/cms/login' }))).toBe('closed')
    expect(judgePage(303, '')).toBe('closed')
  })
  it('거절·없음·오류 응답은 닫힘(내용이 나가지 않았다)', () => {
    for (const s of [401, 403, 404, 405]) expect(judgePage(s, 'x')).toBe('closed')
    // 서버 오류는 닫혔다는 증거가 아니다
    for (const s of [500, 502, 503]) expect(judgePage(s, 'x')).toBe('unknown')
  })
  it('맨 위 공통 구역(누구에게나 나가는 값)만 왔으면 닫힘', () => {
    expect(judgePage(200, data(filled, SKIP, SKIP))).toBe('closed')
  })
  it('그 아래 구역에서 내용이 하나라도 오면 열림 — 상위 확인을 건너뛴 요청 포함', () => {
    expect(judgePage(200, data(SKIP, SKIP, filled))).toBe('open')
    expect(judgePage(200, data(filled, filled))).toBe('open')
  })
  it('빈 값은 내용이 아니다', () => {
    expect(judgePage(200, data(SKIP, SKIP, empty))).toBe('closed')
    expect(judgePage(200, data(SKIP, { type: 'data', data: [null] }))).toBe('closed')
  })
  it('오류 구역 — 거절(권한 없음·없는 대상)은 닫힘, 화면 처리 중 오류(상태 없음·서버 오류)는 판정 불가(응답 전체가 서버 오류일 때와 같게)', () => {
    const err = (status?: number): Record<string, unknown> => ({ type: 'error', error: {}, status })
    expect(judgePage(200, data(SKIP, null, err(403)))).toBe('closed')
    expect(judgePage(200, data(SKIP, null, err(404)))).toBe('closed')
    // 프레임워크는 화면 처리 중 예외를 상태 없는 오류 구역으로 돌려준다(응답 자체는 정상) — 닫혔다는 증거가 아니다
    expect(judgePage(200, data(SKIP, null, err()))).toBe('unknown')
    expect(judgePage(200, data(SKIP, null, err(500)))).toBe('unknown')
    expect(judgePage(200, data(SKIP, null, err(503)))).toBe('unknown')
    // 내용이 함께 나갔으면 오류가 섞여 있어도 열림이다
    expect(judgePage(200, data(SKIP, filled, err()))).toBe('open')
  })
  it('여러 줄로 나뉘어 와도 첫 줄로 판정한다', () => {
    expect(judgePage(200, `${data(SKIP, SKIP, filled)}\n{"type":"chunk"}`)).toBe('open')
  })
  it('정상 응답인데 읽을 수 없으면 모름(정상으로 치지 않는다)', () => {
    expect(judgePage(200, '<html>')).toBe('unknown')
    expect(judgePage(200, JSON.stringify({ type: 'other' }))).toBe('unknown')
  })
})

describe('기능 판정', () => {
  it('정상 응답이면 열림, 그 밖은 닫힘', () => {
    expect(judgeApi(200)).toBe('open')
    expect(judgeApi(204)).toBe('open')
    for (const s of [301, 303, 400, 401, 403, 404, 405]) expect(judgeApi(s)).toBe('closed')
    for (const s of [500, 503]) expect(judgeApi(s)).toBe('unknown')
  })
})

/** 건너뛰기 표시는 프레임워크 내부 규약이다 — 설치된 판의 원본과 대조해, 판을 올려 규약이 바뀌면 이 시험이 먼저 깨지게 한다 */
const kit = (file: string): string => readFileSync(`node_modules/@sveltejs/kit/src/runtime/${file}`, 'utf8')
describe('프레임워크 규약 대조', () => {
  it('표시의 이름이 같고, 주소의 물음표 뒤 값에서 읽으며, 1 인 자리만 실행한다', () => {
    expect(kit('shared.js')).toContain(`INVALIDATED_PARAM = '${SKIP_PARAM}'`)
    const respond = kit('server/respond.js')
    expect(respond).toMatch(/url\.searchParams\s*\.get\(INVALIDATED_PARAM\)\s*\?\.split\(''\)\s*\.map\(\(node\) => node === '1'\)/)
    expect(respond).not.toMatch(/headers\.get\(INVALIDATED_PARAM\)/)
    expect(kit('server/data/index.js')).toMatch(/if \(!invalidated\[i\]\)/)
  })
  it('내부 호출에 쿠키·인증 머리말이 실리는 곳은 모두 "로그인 정보 싣지 않기(omit)가 아닐 때"로 묶여 있다', () => {
    const src = kit('server/fetch.js')
    const guarded = (needle: string): boolean[] => src.split(needle).slice(0, -1).map((before) => before.slice(-600).includes("credentials !== 'omit'"))
    expect(guarded("request.headers.set('cookie'")).toEqual([true, true])
    expect(guarded("request.headers.set('authorization'")).toEqual([true])
  })
})

/** 건너뛰기 조합은 "앞 k구역을 건너뛰고 나머지를 실행"이다 — 관리 화면의 구역 단계가 깊어지면 조합이 모자라 화면 구역만 실행시키는 요청이 빠진다 */
describe('건너뛰기 조합 범위', () => {
  const files = (readdirSync('src/routes/cms', { recursive: true }) as string[]).map((f) => `cms/${f.split('\\').join('/')}`)
  it('모든 관리 화면에 "위 구역을 전부 건너뛰고 화면 구역만 실행"하는 조합이 있다 — 없으면 MASKS 에 조합을 더한다', () => {
    const layoutDirs = new Set(files.filter((f) => /\/\+layout(\.server)?\.(svelte|ts)$/.test(f)).map((f) => f.slice(0, f.lastIndexOf('/'))))
    // 화면 구역의 자리 = 맨 위 공통 구역(src/routes) 1 + 그 화면 위에 놓인 관리 구역 수
    const seat = (file: string): number => {
      const parts = file.split('/').slice(0, -1)
      return 1 + parts.filter((_, i) => layoutDirs.has(parts.slice(0, i + 1).join('/'))).length
    }
    const seats = [...new Set(files.filter((f) => /\/\+page(\.server)?\.(svelte|ts)$/.test(f)).map(seat))].sort()
    expect(seats.length).toBeGreaterThan(0)
    expect(Math.min(...seats)).toBeGreaterThanOrEqual(2)
    for (const s of seats) expect(MASKS.some((m) => m !== undefined && m.indexOf('1') === s && m[s] === '1'), `화면 구역 자리 ${s}`).toBe(true)
  })
  it('상위 구역을 벗어나는 화면·구역(@ 표기)이 없다 — 생기면 자리 계산과 판정을 다시 확인한다', () => {
    expect(files.filter((f) => /\/\+[^/]*@[^/]*$/.test(f))).toEqual([])
  })
})

/** 주소별 실행 설정(export const config)을 따로 둔 곳은 배포 때 별도 서버 묶음이 된다. 안에서 부른 호출이 자기 묶음에 없는 주소면 프레임워크가 실제 바깥 요청으로 바꿔 보낸다 —
 *  '바깥 통신 없음'이 깨지고 관제에 바깥 접속으로 기록되므로 그런 곳은 대상에서 뺀다(OUTSIDE_BUNDLE). 로컬 개발 서버는 묶음이 하나라 이 차이가 드러나지 않는다 */
describe('다른 서버 묶음', () => {
  const sources = ['src/routes/cms', 'src/routes/api/cms'].flatMap((root) => (readdirSync(root, { recursive: true }) as string[]).map((f) => `${root}/${f.split('\\').join('/')}`)).filter((f) => /\/\+[^/]+\.(ts|js)$/.test(f))
  // 선언 형태(const·let·var, 묶어 내보내기, 들여쓰기)를 가리지 않고 잡는다
  const hasConfig = (file: string): boolean => /^\s*export\s+(?:const|let|var)\s+config\b|^\s*export\s*\{[^}]*\bconfig\b/m.test(readFileSync(file, 'utf8'))
  const separate = sources.filter(hasConfig)

  it('전제(원본 대조) — 자기 목록에 없는 주소로 가는 내부 호출은 실제 바깥 요청이 된다', () => {
    expect(kit('server/respond.js')).toMatch(/we can't load the endpoint from our own manifest,\s*\/\/ so we need to make an actual HTTP request\s*const response = await fetch\(request/)
  })
  it('실행 설정을 따로 둔 관리 화면·기능은 전부 대상에서 빠져 있고, 목록에 낡은 항목이 없다', () => {
    expect(separate.filter((f) => /\/\+layout/.test(f)), '구역 전체가 다른 묶음이 되면 그 아래 화면을 모두 볼 수 없다 — 설계를 다시 본다').toEqual([])
    const dirs = [...new Set(separate.map((f) => `/${f.slice(0, f.lastIndexOf('/'))}`))]
    for (const dir of dirs) expect(toTargets([`${dir}/+page.svelte`], [`${dir}/+server.ts`]), dir).toEqual({ pages: [], apis: [] })
    expect(Object.keys(OUTSIDE_BUNDLE)).toHaveLength(dirs.length)
  })
  it('점검을 부르는 쪽(정기 점검 주소·관제 화면)과 그 상위 구역은 실행 설정을 따로 두지 않는다 — 두면 두드리기 전부가 바깥 요청이 된다', () => {
    // 부르는 쪽 주소의 파일과, 그 위에 놓인 구역 파일 전부(구역의 설정은 아래 화면에 내려간다)
    const callers = ([['src/routes', /^\+layout/], ['src/routes/cms', /^\+layout/], ['src/routes/cms/set', /^\+layout/], ['src/routes/cms/set/security', /^\+(layout|page)/], ['src/routes/api/cron/security-bot', /^\+server/]] as Array<[string, RegExp]>)
      .flatMap(([dir, leaf]) => readdirSync(dir).filter((f) => leaf.test(f) && /\.(ts|js)$/.test(f)).map((f) => `${dir}/${f}`))
    expect(callers).toEqual(expect.arrayContaining(['src/routes/api/cron/security-bot/+server.ts', 'src/routes/cms/set/security/+page.server.ts', 'src/routes/cms/+layout.server.ts']))
    for (const f of callers) expect(hasConfig(f), f).toBe(false)
    expect(readFileSync('svelte.config.js', 'utf8')).not.toMatch(/split\s*:\s*true/)
  })
  it('미리 만들어 두는 화면·기능이 관리 구역에 없다 — 있으면 그 주소의 내부 호출도 바깥 요청이 된다', () => {
    // 값을 읽어 판정한다 — 꺼 둔 선언(false)은 걸리지 않는다
    const prerenderOn = (text: string): boolean => [...text.matchAll(/^\s*export\s+(?:const|let|var)\s+prerender\s*=\s*([^\s;]+)/gm)].some((m) => m[1] !== 'false')
    expect([prerenderOn('export const prerender = false'), prerenderOn('export const prerender=false;'), prerenderOn('export const prerender = true'), prerenderOn("  export const prerender = 'auto'")]).toEqual([false, false, true, true])
    // 맨 위 구역의 설정은 관리 구역까지 내려간다
    const top = readdirSync('src/routes').filter((f) => /^\+layout.*\.(ts|js)$/.test(f)).map((f) => `src/routes/${f}`)
    expect([...top, ...sources].filter((f) => prerenderOn(readFileSync(f, 'utf8')))).toEqual([])
  })
  it('주소의 자리 표시는 통째로 한 자리인 단순한 형태뿐이다 — 형식 검사기([id=…])나 섞인 자리(a-[id])는 가짜 값을 넣은 주소가 어긋나 바깥 요청이 된다', () => {
    const odd = [...new Set(sources.flatMap((f) => f.split('/').slice(0, -1)).filter((seg) => seg.includes('[')))].filter((seg) => !/^(\[\w+\]|\[\[\w+\]\]|\[\.\.\.\w+\])$/.test(seg))
    expect(odd).toEqual([])
  })
})

describe('실행', () => {
  const targets = { pages: ['/cms/a', '/cms/b'], apis: ['/api/cms/x', '/api/cms/y'] }
  const res = (status: number, body = ''): { status: number; text: () => Promise<string> } => ({ status, text: async () => body })

  it('로그인 정보 없이, 화면은 상위 확인을 건너뛰는 조합까지 두드리고, 기능은 읽기 요청만 보낸다', async () => {
    const seen: Array<{ path: string; method: string; mask: string | undefined; headers: number }> = []
    const fetcher: ProbeFetch = async (path, init) => {
      const [bare, query] = path.split('?')
      seen.push({ path: bare, method: init.method, mask: query === undefined ? undefined : (new URLSearchParams(query).get(SKIP_PARAM) ?? '?'), headers: Object.keys(init.headers).length })
      return bare.endsWith('/__data.json') ? res(200, JSON.stringify({ type: 'redirect', location: '/cms/login' })) : res(401)
    }
    const r = await runProbe(fetcher, targets)
    expect(r).toMatchObject({ complete: true, pages: 2, apis: 2, open: [] })
    expect(new Set(seen.map((s) => s.method))).toEqual(new Set(['GET']))
    expect(seen.every((s) => s.headers === 0)).toBe(true)
    // 표시는 주소의 물음표 뒤 값으로만 간다(머리말로 보내면 서버가 무시한다). 앞 k구역은 0(건너뜀), 그 뒤는 1(실행) — 전부 0이면 아무 구역도 실행되지 않아 점검이 헛돈다
    const masks = seen.filter((s) => s.path === '/cms/a/__data.json').map((s) => s.mask)
    expect(masks).toEqual(MASKS)
    expect(masks[0]).toBeUndefined()
    expect(masks.slice(1).map((m) => m?.indexOf('1'))).toEqual([1, 2, 3, 4])
    expect(masks.slice(1).every((m) => m !== undefined && /^0+1{4,}$/.test(m))).toBe(true)
    expect(seen.filter((s) => s.path === '/api/cms/x')).toHaveLength(1)
  })
  it('상위 확인을 건너뛴 요청에서만 내용이 나오는 화면을 잡는다', async () => {
    const fetcher: ProbeFetch = async (path, init) => {
      if (!path.includes('/__data.json')) return res(403)
      // 실제 서버처럼: 상위 구역(1번)이 실행되면 로그인으로 보내고, 건너뛰면 화면 구역(2번)이 실행 표시일 때만 내용을 낸다
      const run = (new URLSearchParams(path.split('?')[1] ?? '').get(SKIP_PARAM) ?? '111').split('').map((c) => c === '1')
      expect(init.headers).toEqual({})
      if (run[1] || !path.startsWith('/cms/b/')) return res(200, run[1] || run[2] ? JSON.stringify({ type: 'redirect', location: '/cms/login' }) : data(SKIP, SKIP, SKIP))
      return res(200, run[2] ? data(SKIP, SKIP, filled) : data(SKIP, SKIP, SKIP))
    }
    expect((await runProbe(fetcher, targets)).open).toEqual([{ kind: 'page', path: '/cms/b' }])
  })
  it('로그인 없이 응답하는 기능을 잡는다', async () => {
    const fetcher: ProbeFetch = async (path) => (path === '/api/cms/y' ? res(200, '[]') : path.includes('/__data.json') ? res(303) : res(401))
    expect(await runProbe(fetcher, targets)).toMatchObject({ open: [{ kind: 'api', path: '/api/cms/y' }], unclear: 0 })
  })
  it('보통의 거절(401·403·405)이 아닌 응답은 닫힘으로 두되 수를 남긴다 — 권한 확인 전에 끝났을 수 있다', async () => {
    const fetcher: ProbeFetch = async (path) => (path === '/api/cms/x' ? res(400) : path === '/api/cms/y' ? res(404) : res(303))
    expect(await runProbe(fetcher, targets)).toMatchObject({ complete: true, open: [], unclear: 2 })
  })
  it('화면 요청이 보통이 아닌 거절(없는 주소 등)로 끝나도 수를 남긴다 — 화면 하나에 한 번만', async () => {
    const fetcher: ProbeFetch = async (path) => (path.startsWith('/cms/a/') ? res(404) : path.includes('/__data.json') ? res(303) : res(401))
    expect(await runProbe(fetcher, targets)).toMatchObject({ complete: true, open: [], unclear: 1 })
  })
  it('화면 요청이 권한 거절(401·403)로 끝나면 보통의 거절이다 — 수를 남기지 않는다', async () => {
    const fetcher: ProbeFetch = async (path) => (path.startsWith('/cms/a/') ? res(401) : path.startsWith('/cms/b/') ? res(403) : res(401))
    expect(await runProbe(fetcher, targets)).toMatchObject({ complete: true, open: [], unclear: 0 })
  })
  it('화면이 정상 응답 안에서 "없는 대상" 같은 오류 구역으로 답해도 수를 남긴다 — 권한 거절 구역(403)은 세지 않는다', async () => {
    const errorNode = (status: number | undefined): string => data(SKIP, SKIP, { type: 'error', error: { message: 'x' }, status })
    const lost: ProbeFetch = async (path) => (path.startsWith('/cms/a/') ? res(200, errorNode(404)) : path.startsWith('/cms/b/') ? res(200, errorNode(403)) : res(401))
    expect(await runProbe(lost, targets)).toMatchObject({ complete: true, open: [], unclear: 1, unclearAt: ['/cms/a'] })
  })
  it('화면이 처리 중 오류로 답하면 끝내지 못한 것으로 둔다 — 닫힘으로 적으면 이미 찾아 둔 열린 곳이 해결로 닫힌다', async () => {
    const errorNode = (status: number | undefined): string => data(SKIP, SKIP, { type: 'error', error: { message: 'x' }, status })
    for (const status of [undefined, 500, 503]) {
      const fetcher: ProbeFetch = async (path) => (path.startsWith('/cms/a/') ? res(200, errorNode(status)) : path.includes('/__data.json') ? res(303) : res(401))
      expect(await runProbe(fetcher, targets), String(status)).toMatchObject({ complete: false, open: [], unclear: 0, missed: 1, missedLate: 0, missedAt: ['/cms/a'] })
    }
  })
  it('조합 가운데 하나에서만 오류 구역이 나와도 수를 남긴다 — 실제 서버는 화면 구역만 실행한 조합에서만 그렇게 답한다', async () => {
    const only = `/cms/a/__data.json?${SKIP_PARAM}=${MASKS[2]}`
    const fetcher: ProbeFetch = async (path) => (path === only ? res(200, data(SKIP, SKIP, { type: 'error', error: {}, status: 404 })) : path.includes('/__data.json') ? res(303) : res(401))
    expect(await runProbe(fetcher, targets)).toMatchObject({ complete: true, open: [], unclear: 1, unclearAt: ['/cms/a'] })
  })
  it('수를 남긴 곳이 어디인지도 앞 몇 곳을 돌려준다 — 숫자만으로는 따라가 볼 수 없다', async () => {
    const fetcher: ProbeFetch = async (path) => (path === '/api/cms/y' || path.startsWith('/cms/b/') ? res(404) : path.includes('/__data.json') ? res(303) : res(401))
    expect(await runProbe(fetcher, targets)).toMatchObject({ complete: true, unclear: 2, unclearAt: ['/cms/b', '/api/cms/y'] })
    const many = { pages: [], apis: Array.from({ length: 9 }, (_, i) => `/api/cms/n${i}`) }
    expect(await runProbe(async () => res(404), many)).toMatchObject({ unclear: 9, unclearAt: ['/api/cms/n0', '/api/cms/n1', '/api/cms/n2', '/api/cms/n3', '/api/cms/n4'] })
    expect((await runProbe(async (path) => (path.includes('/__data.json') ? res(303) : res(401)), targets)).unclearAt).toEqual([])
  })
  it('읽지 않는 기능 응답은 닫아 둔다 — 열려 있는 실시간 전송이 서버에 남지 않게(화면 응답은 끝까지 읽으므로 닫을 것이 없다)', async () => {
    const cancel = vi.fn(async (): Promise<void> => undefined)
    const fetcher: ProbeFetch = async (path) => ({ ...(path.includes('/__data.json') ? res(303) : res(401)), body: { cancel } })
    await runProbe(fetcher, targets)
    expect(cancel).toHaveBeenCalledTimes(targets.apis.length)
  })
  it('기다리는 시간이 끝난 요청은 끊는다 — 답이 온 요청은 끊지 않는다', async () => {
    const signals = new Map<string, AbortSignal>()
    const fetcher: ProbeFetch = (path, init) => { signals.set(path, init.signal); return path === '/api/cms/x' ? new Promise(() => {}) : Promise.resolve(path.includes('/__data.json') ? res(303) : res(401)) }
    await runProbe(fetcher, targets, { requestMs: 20 })
    expect(signals.get('/api/cms/x')?.aborted).toBe(true)
    expect(signals.get('/api/cms/y')?.aborted).toBe(false)
    expect(signals.get('/cms/a/__data.json')?.aborted).toBe(false)
  })
  it('요청 하나를 기다리는 시간은 남은 전체 시간을 넘지 않는다', async () => {
    const started = Date.now()
    const r = await runProbe(() => new Promise(() => {}), targets, { deadlineMs: 60, requestMs: 5_000 })
    expect(Date.now() - started).toBeLessThan(2_000)
    expect(r).toMatchObject({ complete: false, missed: 4, missedLate: 4 })
  })
  it('정해 둔 시간이 다 됐으면 요청을 더 보내지 않는다', async () => {
    let calls = 0
    const r = await runProbe(async () => { calls++; return res(401) }, targets, { deadlineMs: 0, now: () => 0 })
    expect(calls).toBe(0)
    expect(r).toMatchObject({ complete: false, missed: 4, missedLate: 4 })
  })
  it('끝내지 못한 곳은 실패한 곳을 먼저 적고, 시간이 끝나 두드리지 못한 곳은 따로 센다 — 원인이 손도 못 댄 뒤쪽 주소에 가려지지 않게', async () => {
    let t = 0
    const list = { pages: [], apis: ['/api/cms/z', '/api/cms/b', '/api/cms/c', '/api/cms/d', '/api/cms/e', '/api/cms/f'] }
    const fetcher: ProbeFetch = async (path) => { if (path === '/api/cms/d') t = 5_000; return res(path === '/api/cms/z' ? 500 : 401) }
    expect(await runProbe(fetcher, list, { deadlineMs: 1_000, now: () => t })).toMatchObject({ complete: false, missed: 3, missedLate: 2, missedAt: ['/api/cms/z', '/api/cms/e', '/api/cms/f'], ms: 5_000 })
  })
  it('응답이 오지 않는 곳이 있어도 멈추지 않는다 — 기다리는 시간이 지나면 끝내지 못한 것으로 두고 나머지를 계속 본다', async () => {
    const fetcher: ProbeFetch = async (path) => (path === '/api/cms/x' ? new Promise(() => {}) : path === '/api/cms/y' ? res(200) : res(303))
    expect(await runProbe(fetcher, targets, { requestMs: 20 })).toMatchObject({ complete: false, open: [{ kind: 'api', path: '/api/cms/y' }], missed: 1, missedLate: 0, missedAt: ['/api/cms/x'] })
  })
  it('기능은 응답 내용을 읽지 않고 상태만 본다 — 끝나지 않는 응답(실시간 전송)이 로그인 없이 열려 있어도 잡는다', async () => {
    const fetcher: ProbeFetch = async (path) => (path === '/api/cms/y' ? { status: 200, text: () => new Promise<string>(() => {}) } : path.includes('/__data.json') ? res(303) : res(401))
    expect(await runProbe(fetcher, targets, { requestMs: 20 })).toMatchObject({ complete: true, open: [{ kind: 'api', path: '/api/cms/y' }] })
  })
  it('끝내지 못한 곳의 수와 앞 몇 곳을 돌려준다 — 같은 곳에서 계속 막힐 때 원인을 찾을 수 있게', async () => {
    const fetcher: ProbeFetch = async (path) => (path === '/api/cms/y' ? res(500) : path.startsWith('/cms/b/') ? res(502) : path.includes('/__data.json') ? res(303) : res(401))
    expect(await runProbe(fetcher, targets)).toMatchObject({ complete: false, missed: 2, missedAt: ['/cms/b', '/api/cms/y'] })
    const all: ProbeFetch = async () => res(500)
    const many = { pages: Array.from({ length: 9 }, (_, i) => `/cms/p${i}`), apis: [] }
    expect(await runProbe(all, many)).toMatchObject({ complete: false, missed: 9, missedAt: ['/cms/p0', '/cms/p1', '/cms/p2', '/cms/p3', '/cms/p4'] })
    expect(await runProbe(async () => res(401), targets)).toMatchObject({ complete: true, missed: 0, missedLate: 0, missedAt: [] })
  })
  it('서버 오류가 섞이면 끝내지 못한 것으로 둔다 — 서버 전체 장애를 "모두 닫힘"으로 저장하지 않는다', async () => {
    const api: ProbeFetch = async (path) => (path === '/api/cms/y' ? res(500) : path.includes('/__data.json') ? res(303) : res(401))
    expect((await runProbe(api, targets)).complete).toBe(false)
    const page: ProbeFetch = async (path) => (path.includes('/__data.json') ? res(500) : res(401))
    expect((await runProbe(page, targets)).complete).toBe(false)
  })
  it('요청이 많이 실패하면 끝내지 못한 것으로 둔다 — 정상으로 치지 않는다', async () => {
    const fetcher: ProbeFetch = async () => { throw new Error('down') }
    expect(await runProbe(fetcher, targets)).toMatchObject({ complete: false, open: [] })
  })
  it('읽을 수 없는 응답이 섞이면 끝내지 못한 것으로 둔다', async () => {
    const fetcher: ProbeFetch = async (path) => (path.includes('/__data.json') ? res(200, '<html>') : res(401))
    expect((await runProbe(fetcher, targets)).complete).toBe(false)
  })
  it('정해 둔 시간을 넘기면 멈추고 끝내지 못한 것으로 둔다', async () => {
    let t = 0
    const fetcher: ProbeFetch = async () => { t += 600; return res(401) }
    const r = await runProbe(fetcher, targets, { deadlineMs: 1000, now: () => t })
    expect(r.complete).toBe(false)
    // 걸린 시간을 돌려준다 — 실서비스에서 상한(25초)에 얼마나 가까운지 점검 기록으로 볼 수 있게
    expect(r).toMatchObject({ missed: 4, missedLate: 4, ms: 1200 })
  })
})

describe('결과 만들기', () => {
  const base: BotSnapshots = { db: null, traffic: null, service: null, guard: null }
  const ctx = { now: 0, history: [], baseline: {}, allowIps: [], staffIps: [] }
  it('열린 곳마다 위험 등급 결과를 만든다 — 조치 버튼은 없다(코드를 고쳐야 한다)', () => {
    const { findings } = evaluate({ ...base, probe: { open: [{ kind: 'page', path: '/cms/b' }, { kind: 'api', path: '/api/cms/y' }] } }, ctx)
    expect(findings.map((f) => [f.area, f.severity, f.kind, f.action, f.fingerprint])).toEqual([
      ['probe', 3, 'state', null, 'probe:page:/cms/b'],
      ['probe', 3, 'state', null, 'probe:api:/api/cms/y'],
    ])
    expect(findings[0].detail).toContain('/cms/b')
  })
  it('두드리지 않았거나(없음) 열린 곳이 없으면 결과도 없다', () => {
    expect(evaluate(base, ctx).findings).toEqual([])
    expect(evaluate({ ...base, probe: { open: [] } }, ctx).findings).toEqual([])
  })
  it('열린 곳이 한도(40)를 넘으면 나머지 수를 한 건으로 알린다 — 목록이 전부인 것처럼 보이지 않게', () => {
    const open = Array.from({ length: 45 }, (_, i) => ({ kind: 'api' as const, path: `/api/cms/x${String(i).padStart(2, '0')}` }))
    const { findings } = evaluate({ ...base, probe: { open } }, ctx)
    expect(findings).toHaveLength(41)
    // 규모 값은 두지 않는다(0) — 끝내지 못한 회차에서 나머지 수가 줄었다 늘면 '2배 넘게 커짐'으로 경보가 다시 울린다
    expect(findings[40]).toMatchObject({ fingerprint: 'probe:more', area: 'probe', severity: 3, kind: 'state', magnitude: 0, action: null })
    expect(findings[40].detail).toContain('5곳')
    expect(evaluate({ ...base, probe: { open: open.slice(0, 40) } }, ctx).findings).toHaveLength(40)
  })
  it('지문은 저장 한도(160자)를 넘지 않는다', () => {
    const { findings } = evaluate({ ...base, probe: { open: [{ kind: 'api', path: `/api/cms/${'a'.repeat(300)}` }] } }, ctx)
    expect(findings[0].fingerprint.length).toBeLessThanOrEqual(160)
  })
})
