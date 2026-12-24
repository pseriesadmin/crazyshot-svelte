import { timingSafeEqual } from 'node:crypto'
import { json } from '@sveltejs/kit'
import { env } from '$env/dynamic/private'
import { getGuardAdmin, guardAlerter } from '$lib/server/guard/instance'
import { runSecurityBot } from '$lib/server/securityBot/run'
import { probeSelf } from '$lib/server/securityBot/probeTargets'
import type { RequestHandler } from './$types'

// GET /api/cron/security-bot — Vercel Cron 전용(1시간마다, vercel.json crons 참고). 보안 점검을 1회 돌려 결과·조치 제안을 남긴다.
// 조치는 실행하지 않는다 — 마스터가 /cms/set/security 에서 승인할 때만 실행된다.
export const GET: RequestHandler = async ({ request, fetch }) => {
  const cronSecret = env.CRON_SECRET
  if (!cronSecret) return json({ error: '서버 설정 오류(CRON_SECRET 미설정)' }, { status: 401 })
  const given = Buffer.from(request.headers.get('authorization') ?? '')
  const expected = Buffer.from(`Bearer ${cronSecret}`)
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return json({ error: '인증 실패' }, { status: 401 })
  const admin = getGuardAdmin()
  if (!admin) return json({ error: '서버 설정 오류' }, { status: 500 })
  try {
    return json({ ok: true, ...(await runSecurityBot(admin, { trigger: 'cron', by: null, notify: (n) => guardAlerter.notice(n), probe: probeSelf(fetch) })) })
  } catch (err) {
    console.error('[cron/security-bot] 점검 실패:', err instanceof Error ? err.message : 'unknown')
    return json({ error: '점검 실패' }, { status: 500 })
  }
}
