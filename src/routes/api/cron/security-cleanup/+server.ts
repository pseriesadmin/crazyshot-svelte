import { timingSafeEqual } from 'node:crypto'
import { json } from '@sveltejs/kit'
import { env } from '$env/dynamic/private'
import { getGuardAdmin } from '$lib/server/guard/instance'
import type { RequestHandler } from './$types'

// GET /api/cron/security-cleanup — Vercel Cron 전용(1일 1회, vercel.json crons 참고). 14일 지난 보안 탐지 기록(접속지·브라우저 정보 포함)을 정리한다(차단 이력은 보존).
// 보관 기간 30일 → 14일(2026-11-10, 개인정보 최소 보관). 경보 이력(180일)·속도 제한(2일)·열람 집계(90일)도 같은 함수가 함께 정리한다.
export const GET: RequestHandler = async ({ request }) => {
  const cronSecret = env.CRON_SECRET
  if (!cronSecret) return json({ error: '서버 설정 오류(CRON_SECRET 미설정)' }, { status: 401 })
  const given = Buffer.from(request.headers.get('authorization') ?? '')
  const expected = Buffer.from(`Bearer ${cronSecret}`)
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return json({ error: '인증 실패' }, { status: 401 })
  const admin = getGuardAdmin()
  if (!admin) return json({ error: '서버 설정 오류' }, { status: 500 })
  const { data, error } = await admin.rpc('security_events_cleanup', { p_days: 14 })
  if (error) {
    console.error('[cron/security-cleanup] 정리 실패:', error.message)
    return json({ error: '정리 실패' }, { status: 500 })
  }
  return json({ ok: true, deleted: data ?? 0 })
}
