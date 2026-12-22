import { timingSafeEqual } from 'node:crypto'
import { json } from '@sveltejs/kit'
import { env } from '$env/dynamic/private'
import { getGuardAdmin, getVisitHasher } from '$lib/server/guard/instance'
import { runDailyLearning } from '$lib/server/guard/learner/run'
import type { RequestHandler } from './$types'

// GET /api/cron/security-learn — Vercel Cron 전용(1일 1회 03:20 KST, vercel.json crons 참고).
// 지워지기 전의 탐지 기록(14일)을 접속지별 숫자 요약으로 남기고, 징후별 비중을 다시 배운다(그림자 — 차단·경보에는 쓰지 않는다). 오래된 학습 자료도 함께 정리한다.
export const GET: RequestHandler = async ({ request }) => {
  const cronSecret = env.CRON_SECRET
  if (!cronSecret) return json({ error: '서버 설정 오류(CRON_SECRET 미설정)' }, { status: 401 })
  const given = Buffer.from(request.headers.get('authorization') ?? '')
  const expected = Buffer.from(`Bearer ${cronSecret}`)
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return json({ error: '인증 실패' }, { status: 401 })
  const admin = getGuardAdmin()
  if (!admin) return json({ error: '서버 설정 오류' }, { status: 500 })
  try {
    return json({ ok: true, ...(await runDailyLearning(admin, { hash: getVisitHasher() })) })
  } catch (err) {
    console.error('[cron/security-learn] 학습 실패:', err instanceof Error ? err.message : 'unknown')
    return json({ error: '학습 실패' }, { status: 500 })
  }
}
