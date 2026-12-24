// securityBot/probeTargets.ts — '문 두드리기' 대상: 관리 화면·관리 기능 파일을 빌드 때 모은다(새 화면이 생기면 저절로 들어온다).
// 파일을 불러오지는 않고 경로만 쓴다.
import { runProbe, toTargets, type ProbeResult, type ProbeTargets } from './probe'

const pages = Object.keys(import.meta.glob(['/src/routes/cms/**/+page.svelte', '/src/routes/cms/**/+page.server.ts']))
const apis = Object.keys(import.meta.glob(['/src/routes/api/cms/**/+server.ts', '/src/routes/cms/**/+server.ts']))

export const PROBE_TARGETS: ProbeTargets = toTargets(pages, apis)

/** 요청 처리 중인 서버의 fetch(event.fetch)로 자기 자신을 두드리는 실행기 — 쿠키·인증 머리말을 싣지 않고, 이동 응답을 따라가지 않는다 */
export const probeSelf = (fetch: typeof globalThis.fetch) => (): Promise<ProbeResult> =>
  runProbe((path, init) => fetch(path, { ...init, credentials: 'omit', redirect: 'manual' }), PROBE_TARGETS)
