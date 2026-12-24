import { timingSafeEqual } from 'node:crypto'
import { json } from '@sveltejs/kit'
import { env } from '$env/dynamic/private'
import { getGuardAdmin } from '$lib/server/guard/instance'
import { runChipCycle } from '$lib/server/guard/learner/chipCycle'
import type { RequestHandler } from './$types'

// GET /api/cron/security-chips — Vercel Cron 전용(10분마다, vercel.json crons 참고).
// 필터 칩 자가 고도화 주기: 없는 주소 탐색 기록·탐지 기록을 보고 칩을 '시험'으로 만들고, 시험 성적이 좋은 속도 제한 칩만 적용하고, 나쁜 칩은 끈다(차단은 하지 않는다).
export const GET: RequestHandler = async ({ request }) => {
  const cronSecret = env.CRON_SECRET
  if (!cronSecret) return json({ error: '서버 설정 오류(CRON_SECRET 미설정)' }, { status: 401 })
  const given = Buffer.from(request.headers.get('authorization') ?? '')
  const expected = Buffer.from(`Bearer ${cronSecret}`)
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return json({ error: '인증 실패' }, { status: 401 })
  const admin = getGuardAdmin()
  if (!admin) return json({ error: '서버 설정 오류' }, { status: 500 })
  try {
    return json({ ok: true, ...(await runChipCycle(admin)) })
  } catch (err) {
    console.error('[cron/security-chips] 칩 주기 실패:', err instanceof Error ? err.message : 'unknown')
    return json({ error: '칩 주기 실패' }, { status: 500 })
  }
}
