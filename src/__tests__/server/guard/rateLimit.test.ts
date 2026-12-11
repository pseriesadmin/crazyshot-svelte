import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { hashRateKey, ipRateKey, takeRate, takeRates } from '$lib/server/guard/rateLimit'

const adminWith = (impl: (args: Record<string, unknown>) => { data: unknown; error: { message: string } | null }) => {
  const calls: Array<Record<string, unknown>> = []
  const admin = { rpc: async (_n: string, args: Record<string, unknown>) => { calls.push(args); return impl(args) } } as unknown as SupabaseClient
  return { admin, calls }
}

describe('DB 원자 속도 제한', () => {
  it('키는 해시로만 넘긴다(원문 없음) · 대소문자·공백 차이는 같은 키', async () => {
    const { admin, calls } = adminWith(() => ({ data: true, error: null }))
    await takeRate(admin, { bucket: 'b', key: ' User@Example.com ', windowSeconds: 60, max: 5 })
    expect(JSON.stringify(calls)).not.toContain('xample')
    expect(calls[0]).toMatchObject({ p_bucket: 'b', p_window_seconds: 60, p_max: 5, p_key_hash: hashRateKey('user@example.com') })
    expect(hashRateKey('a')).toMatch(/^[0-9a-f]{40}$/)
  })
  it('한도 초과(false)는 거절, DB 오류·예외는 허용(fail-open)', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await takeRate(adminWith(() => ({ data: false, error: null })).admin, { bucket: 'b', key: 'k', windowSeconds: 60, max: 1 })).toBe(false)
    expect(await takeRate(adminWith(() => ({ data: null, error: { message: 'x' } })).admin, { bucket: 'b', key: 'k', windowSeconds: 60, max: 1 })).toBe(true)
    const broken = { rpc: async () => { throw new Error('down') } } as unknown as SupabaseClient
    expect(await takeRate(broken, { bucket: 'b', key: 'k', windowSeconds: 60, max: 1 })).toBe(true)
    err.mockRestore()
  })
  it('여러 제한은 모두 세고, 하나라도 넘으면 거절', async () => {
    const { admin, calls } = adminWith((a) => ({ data: a.p_bucket !== 'hour', error: null }))
    const ok = await takeRates(admin, [{ bucket: 'min', key: 'k', windowSeconds: 60, max: 5 }, { bucket: 'hour', key: 'k', windowSeconds: 3600, max: 20 }])
    expect(ok).toBe(false)
    expect(calls).toHaveLength(2)
  })
  it('접속지 키: IPv6 는 /64 로 묶는다(주소만 바꿔 한도를 피하지 못하게) · 값이 없으면 공용 키', () => {
    expect(ipRateKey('2001:db8:1:2::1')).toBe(ipRateKey('2001:db8:1:2:ffff::9'))
    expect(ipRateKey('203.0.113.5')).toBe('203.0.113.5')
    expect(ipRateKey('')).toBe('unknown')
    expect(ipRateKey(null)).toBe('unknown')
  })
})
