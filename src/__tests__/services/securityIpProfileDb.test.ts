import { afterAll, describe, expect, it } from 'vitest'
import { createClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_ANON_KEY, PUBLIC_SUPABASE_URL } from '$env/static/public'
import type { IpProfile } from '$lib/utils/securityIpProfile'

/** 차단 접속지 행위 기록(#913) — Stage 라이브 시험. 예시용 주소만 쓰고 이 시험이 만든 행만 지운다. */
const opts = { auth: { persistSession: false, autoRefreshToken: false } }
const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, opts)
const anon = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY, opts)
const IP = `192.0.2.${100 + (Date.now() % 100)}`
const ids: number[] = []
afterAll(async () => { if (ids.length > 0) await admin.from('security_events').delete().in('id', ids) })

describe('cms_security_ip_profile (#913)', () => {
  it('시간 순서·기준 시간 안 누적 점수·건수를 돌려준다', async () => {
    const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
    const row = (min: number, score: number, action = 'observed') => ({ created_at: at(min), ip_address: IP, category: action === 'blocked' ? 'blocked' : 'injection', signature: 'inj_path_traversal', severity: action === 'blocked' ? 0 : 3, score, path: '/', user_agent: `ua${min}`, detail: { query: '?f=../' }, action })
    const ins = await admin.from('security_events').insert([row(1, 0, 'blocked'), row(2, 40), row(3, 40), row(120, 30)]).select('id')
    expect(ins.error).toBeNull()
    ids.push(...(ins.data as Array<{ id: number }>).map((x) => x.id))
    const { data, error } = await admin.rpc('cms_security_ip_profile', { p_ip: IP })
    expect(error).toBeNull()
    const p = data as IpProfile
    expect(p).toMatchObject({ total: 4, score_sum: 110, attack_count: 3, blocked_retries: 1, agent_count: 4, staff_logins: 0, member_count: 0, blocks: [] })
    expect(p.events.map((e) => [e.score, e.running])).toEqual([[30, 30], [40, 40], [40, 80], [0, 80]])
    expect(p.events[0].detail.query).toBe('?f=../')
  }, 20_000)
  it('IPv6 묶음도 조회되고, 잘못된 주소와 로그인 없는 호출은 거절한다', async () => {
    expect((await admin.rpc('cms_security_ip_profile', { p_ip: '2001:db8:1:2::' })).error).toBeNull()
    expect((await admin.rpc('cms_security_ip_profile', { p_ip: 'x' })).error).not.toBeNull()
    expect((await anon.rpc('cms_security_ip_profile', { p_ip: IP })).error).not.toBeNull()
  }, 20_000)
})
