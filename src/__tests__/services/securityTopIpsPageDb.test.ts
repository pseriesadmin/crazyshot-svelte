import { describe, it, expect } from 'vitest'
import { createClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_ANON_KEY, PUBLIC_SUPABASE_URL } from '$env/static/public'

/**
 * 보안 관제 '위험 접속지' 페이지 조회 — Stage DB 라이브 테스트 (Migration #906, 조회만 한다)
 *
 * 완료기준:
 *   정상동작: 쪽을 끝까지 넘기면 기간 안의 모든 접속지가 한 번씩, 점수 높은 순으로 나온다.
 *   막아야할것: 없는 쪽 요청이 빈 화면·오류가 되지 않는다. 서버 밖에서는 부를 수 없다.
 */

interface Result { total: number; page: number; rows: Array<{ ip: string; score: number; events: number; last_at: string }> }
const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

async function fetchPage(page: number, size = 4): Promise<Result> {
  const { data, error } = await admin.rpc('cms_security_top_ips', { p_hours: 336, p_page: page, p_size: size, p_sort: 'score', p_desc: true })
  expect(error).toBeNull()
  return data as Result
}

describe('cms_security_top_ips (#906)', () => {
  it('모든 쪽을 합치면 전체 접속지가 겹침·누락 없이 점수순으로 나온다', async () => {
    const first = await fetchPage(1)
    const pages = Math.max(1, Math.ceil(first.total / 4))
    const rows = [...first.rows]
    for (let p = 2; p <= pages; p++) rows.push(...(await fetchPage(p)).rows)
    expect(rows).toHaveLength(first.total)
    expect(new Set(rows.map((r) => r.ip)).size).toBe(first.total)
    const scores = rows.map((r) => r.score)
    expect(scores).toEqual([...scores].sort((a, b) => b - a))
  })

  it('정렬 기준·방향이 전체 자료에 적용되고, 모르는 기준은 점수순으로 본다', async () => {
    const all = async (p_sort: string, p_desc: boolean) => {
      const { data, error } = await admin.rpc('cms_security_top_ips', { p_hours: 336, p_page: 1, p_size: 100, p_sort, p_desc })
      expect(error).toBeNull()
      return (data as Result).rows
    }
    const events = (await all('events', false)).map((r) => r.events)
    expect(events).toEqual([...events].sort((a, b) => a - b))
    const last = (await all('last_at', true)).map((r) => new Date(r.last_at).getTime())
    expect(last).toEqual([...last].sort((a, b) => b - a))
    const asc = (await all('ip', false)).map((r) => r.ip)
    expect((await all('ip', true)).map((r) => r.ip)).toEqual([...asc].reverse())
    expect(await all('x; drop', true)).toEqual(await all('score', true))
  })

  it('없는 쪽·0쪽 요청은 마지막·첫 쪽으로 맞춘다', async () => {
    const first = await fetchPage(1)
    expect((await fetchPage(999999)).page).toBe(Math.max(1, Math.ceil(first.total / 4)))
    expect((await fetchPage(0)).page).toBe(1)
  })

  it('비로그인 키로는 부를 수 없다', async () => {
    const anon = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY)
    const { error } = await anon.rpc('cms_security_top_ips', { p_hours: 24, p_page: 1, p_size: 5, p_sort: 'score', p_desc: true })
    expect(error).not.toBeNull()
  })
})
