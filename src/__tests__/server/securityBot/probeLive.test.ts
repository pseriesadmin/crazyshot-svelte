import { describe, expect, it } from 'vitest'
import { MASKS, SKIP_PARAM, runProbe } from '$lib/server/securityBot/probe'
import { PROBE_TARGETS } from '$lib/server/securityBot/probeTargets'

/**
 * 실제 서버를 두드려 보는 시험 — PROBE_BASE_URL(로컬 개발 서버 주소)을 줬을 때만 돈다.
 *   PROBE_BASE_URL=http://localhost:5180 npx vitest run src/__tests__/server/securityBot/probeLive.test.ts
 * 로그인 정보 없이 읽기 요청만 보낸다. 운영 주소에는 쓰지 않는다(로컬 주소만 받는다).
 */
const base = process.env.PROBE_BASE_URL ?? ''
const local = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base)

describe('문 두드리기 — 대상', () => {
  it('관리 화면과 관리 기능이 대상에 들어 있고 로그인 화면은 빠져 있다', () => {
    expect(PROBE_TARGETS.pages.length).toBeGreaterThan(30)
    expect(PROBE_TARGETS.apis.length).toBeGreaterThan(50)
    expect(PROBE_TARGETS.pages).toContain('/cms/mobile')
    expect(PROBE_TARGETS.pages).toContain('/cms/set')
    expect(PROBE_TARGETS.apis).toContain('/cms/customers/points')
    expect(PROBE_TARGETS.apis).toContain('/cms/set/security/live')
    expect(PROBE_TARGETS.pages).not.toContain('/cms/login')
    expect([...PROBE_TARGETS.pages, ...PROBE_TARGETS.apis].every((p) => !p.includes('['))).toBe(true)
  })
})

describe.skipIf(!local)('문 두드리기 — 로컬 서버 실측', () => {
  it('양성 대조 — 건너뛰기 표시가 실제 서버에서 먹힌다(맨 위 구역은 건너뛰고 그 아래는 실행된다)', async () => {
    const plain = await (await fetch(`${base}/cms/login/__data.json`)).json() as { type: string; nodes: Array<{ type: string } | null> }
    expect(plain.nodes[0]?.type).toBe('data')
    const masked = await (await fetch(`${base}/cms/login/__data.json?${SKIP_PARAM}=${MASKS[1]}`)).json() as { type: string; nodes: Array<{ type: string } | null> }
    expect(masked.type).toBe('data')
    expect(masked.nodes[0]?.type).toBe('skip')
    expect(masked.nodes.slice(1).some((n) => n !== null && n.type !== 'skip')).toBe(true)
  })
  it('로그인 없이 내용이 나가는 관리 화면·관리 기능이 없다', async () => {
    // 개발 서버는 처음 여는 주소를 그때 준비하느라 느리다 — 기다리는 시간을 넉넉히 준다(실서비스 값이 아님)
    const r = await runProbe((path, init) => fetch(`${base}${path}`, { ...init, redirect: 'manual' }), PROBE_TARGETS, { deadlineMs: 240_000, requestMs: 60_000 })
    expect(r.missedAt).toEqual([])
    expect(r.complete).toBe(true)
    expect(r.open).toEqual([])
    expect(r.unclear).toBe(0)
  }, 300_000)
})
