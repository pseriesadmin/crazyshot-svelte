/**
 * TDD: trackInput.test.ts — 기록을 서버만 남기게 한 뒤의 입력 검사·방문자 키 (Migration #929·#930, 2026-12-22)
 * 대상: parseTrackEventBody · parseSearchClickBody(src/lib/server/trackInput.ts) · visitorKey(src/lib/server/visitorKey.ts)
 * 확인: ① DB 함수(track_behavior_event #921)와 같은 입력 규칙 ② 형식이 틀리면 null(저장 안 함) ③ 방문자 키는 회원 번호 우선, 없으면 접속지 해시(원문 없음)
 *       ④ 브라우저 코드가 DB 기능을 직접 부르지 않고 서버 주소로 보낸다(소스 가드)
 */
import { describe, it, expect, vi } from 'vitest'
import { createHash, createHmac } from 'node:crypto'

const visitorEnv = vi.hoisted(() => ({ GUARD_HASH_KEY: 'test-visitor-secret' }) as Record<string, string>)
vi.mock('$env/dynamic/private', () => ({ env: visitorEnv }))

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseSearchClickBody, parseTrackEventBody, withVisitorKey } from '$lib/server/trackInput'
import { hashRateKey, ipRateKey } from '$lib/server/guard/rateLimit'
import { countableUserId, visitorKey } from '$lib/server/visitorKey'

const UUID_A = '11111111-1111-4111-8111-111111111111'
const UUID_B = '22222222-2222-4222-8222-222222222222'
const read = (p: string): string => readFileSync(resolve(process.cwd(), p), 'utf8')

describe('parseTrackEventBody', () => {
  const base = { session_id: 'abc', event_type: 'pageview' }

  it('필수 값만 있어도 받는다', () => {
    expect(parseTrackEventBody(base)).toEqual({ sessionId: 'abc', eventType: 'pageview', eventData: null, pagePath: null, deviceType: null, referrer: null })
  })
  it('허용된 종류 8개만 받는다', () => {
    for (const t of ['pageview', 'click', 'search', 'wishlist', 'cart_add', 'purchase', 'coupon_use', 'review']) {
      expect(parseTrackEventBody({ ...base, event_type: t })?.eventType).toBe(t)
    }
    expect(parseTrackEventBody({ ...base, event_type: 'admin' })).toBeNull()
    expect(parseTrackEventBody({ ...base, event_type: 1 })).toBeNull()
  })
  it('접속 번호는 1~64자', () => {
    expect(parseTrackEventBody({ ...base, session_id: '' })).toBeNull()
    expect(parseTrackEventBody({ ...base, session_id: 'x'.repeat(65) })).toBeNull()
    expect(parseTrackEventBody({ ...base, session_id: 'x'.repeat(64) })).not.toBeNull()
    expect(parseTrackEventBody({ event_type: 'pageview' })).toBeNull()
  })
  it('기기는 pc·mobile 만', () => {
    expect(parseTrackEventBody({ ...base, device_type: 'pc' })?.deviceType).toBe('pc')
    expect(parseTrackEventBody({ ...base, device_type: 'tv' })).toBeNull()
  })
  it('부가정보는 객체이면서 2048바이트 이하', () => {
    expect(parseTrackEventBody({ ...base, event_data: { a: 1 } })?.eventData).toEqual({ a: 1 })
    expect(parseTrackEventBody({ ...base, event_data: [1] })).toBeNull()
    expect(parseTrackEventBody({ ...base, event_data: 'x' })).toBeNull()
    expect(parseTrackEventBody({ ...base, event_data: { a: '가'.repeat(700) } })).toBeNull() // 한글 3바이트 × 700
  })
  it('경로 500자·이전 주소 2000자로 자른다', () => {
    const r = parseTrackEventBody({ ...base, page_path: '/' + 'a'.repeat(600), referrer: 'h'.repeat(2500) })
    expect(r?.pagePath?.length).toBe(500)
    expect(r?.referrer?.length).toBe(2000)
  })
  it('본문이 객체가 아니면 null', () => {
    expect(parseTrackEventBody(null)).toBeNull()
    expect(parseTrackEventBody('x')).toBeNull()
    expect(parseTrackEventBody([])).toBeNull()
  })
})

describe('withVisitorKey', () => {
  it('서버가 확인한 방문자 키를 붙이고, 브라우저가 보낸 vk 는 버린다', () => {
    expect(withVisitorKey({ a: 1, vk: 'fake' }, 'ip:abc')).toEqual({ a: 1, vk: 'ip:abc' })
    expect(withVisitorKey(null, 'ip:abc')).toEqual({ vk: 'ip:abc' })
  })
  it('붙이면 2048바이트를 넘는 경우 null — 방문자 키 없이는 저장하지 않는다', () => {
    const big = { a: 'x'.repeat(2030), vk: 'fake' }
    expect(withVisitorKey(big, 'ip:' + 'h'.repeat(40))).toBeNull()
  })
})

describe('parseSearchClickBody', () => {
  it('두 값이 모두 UUID 일 때만 받는다', () => {
    expect(parseSearchClickBody({ search_log_id: UUID_A, product_id: UUID_B })).toEqual({ searchLogId: UUID_A, productId: UUID_B })
    expect(parseSearchClickBody({ search_log_id: UUID_A })).toBeNull()
    expect(parseSearchClickBody({ search_log_id: 'x', product_id: UUID_B })).toBeNull()
    expect(parseSearchClickBody({ search_log_id: `${UUID_A}'--`, product_id: UUID_B })).toBeNull()
    expect(parseSearchClickBody(null)).toBeNull()
  })
})

describe('countableUserId', () => {
  it('일반 회원은 회원 번호, 임시(익명 로그인) 계정·비로그인은 null', () => {
    expect(countableUserId({ id: UUID_A, is_anonymous: false })).toBe(UUID_A)
    expect(countableUserId({ id: UUID_A })).toBe(UUID_A)
    expect(countableUserId({ id: UUID_A, is_anonymous: true })).toBeNull()
    expect(countableUserId(null)).toBeNull()
  })
  it('검색 API·행동 기록 주소가 이 함수를 거친다(소스 가드)', () => {
    expect(read('src/routes/api/search/products/+server.ts')).toContain('countableUserId(session?.user)')
    expect(read('src/routes/api/track/event/+server.ts')).toContain('countableUserId(session?.user)')
  })
})

describe('visitorKey', () => {
  it('로그인 회원은 회원 번호', () => {
    expect(visitorKey(UUID_A, '203.0.113.5')).toBe(UUID_A)
  })
  it('비로그인은 접속지 해시 — 원문 주소가 들어가지 않고 64자 이하', () => {
    const k = visitorKey(null, '203.0.113.5')
    expect(k.startsWith('ip:')).toBe(true)
    expect(k).not.toContain('203.0.113.5')
    expect(k.length).toBeLessThanOrEqual(64)
  })
  it('같은 접속지는 같은 키, 다른 접속지는 다른 키', () => {
    expect(visitorKey(null, '203.0.113.5')).toBe(visitorKey(null, '203.0.113.5'))
    expect(visitorKey(null, '203.0.113.5')).not.toBe(visitorKey(null, '203.0.113.6'))
  })
  it('IPv6 는 /64 묶음이 같은 키(주소만 바꿔 여러 방문자인 척하지 못한다)', () => {
    expect(visitorKey(null, '2001:db8:1:2::1')).toBe(visitorKey(null, '2001:db8:1:2:ffff::9'))
  })
  it('접속지를 모르면 공용 키 하나', () => {
    expect(visitorKey(null, '')).toBe(visitorKey(null, null))
  })
  it('서버 비밀값을 섞는다 — 비밀값 없이 주소만으로 만든 해시와 다르고, 비밀값이 바뀌면 키도 바뀐다', () => {
    visitorEnv.GUARD_HASH_KEY = 'secret-one'
    const one = visitorKey(null, '203.0.113.5')
    expect(one).toMatch(/^ip:[0-9a-f]{40}$/)
    expect(one).not.toBe(`ip:${hashRateKey(ipRateKey('203.0.113.5'))}`)
    expect(visitorKey(null, '203.0.113.5')).toBe(one)
    visitorEnv.GUARD_HASH_KEY = 'secret-two'
    expect(visitorKey(null, '203.0.113.5')).not.toBe(one)
    visitorEnv.GUARD_HASH_KEY = 'secret-one'
    expect(visitorKey(null, '203.0.113.5')).toBe(one)
  })
  it('비밀값 우선순위: 전용 값 → 예약 작업 값 → 서버 DB 값, 서로 다른 재료는 서로 다른 키', () => {
    const seen = new Set<string>()
    for (const e of [{ GUARD_HASH_KEY: 'a' }, { CRON_SECRET: 'a' }, { SUPABASE_SERVICE_ROLE_KEY: 'a' }, { GUARD_HASH_KEY: 'a', CRON_SECRET: 'b' }]) {
      for (const k of Object.keys(visitorEnv)) delete visitorEnv[k]
      Object.assign(visitorEnv, e)
      seen.add(visitorKey(null, '203.0.113.5'))
    }
    // 전용 값이 있으면 다른 값은 보지 않는다(첫째와 넷째가 같다) — 나머지는 재료가 달라 모두 다르다
    expect(seen.size).toBe(3)
  })
  it('재료마다 정해진 식으로 만든다 — 용도 이름과 재료 종류 표시를 붙여 다시 해시한 값이 열쇠', () => {
    const expected = (from: string): string =>
      `ip:${createHmac('sha256', createHash('sha256').update(`visitor-key:${from}`).digest('hex')).update(ipRateKey('203.0.113.5')).digest('hex').slice(0, 40)}`
    for (const [e, from] of [[{ GUARD_HASH_KEY: 'a' }, 'g:a'], [{ CRON_SECRET: 'a' }, 'c:a'], [{ SUPABASE_SERVICE_ROLE_KEY: 'a' }, 's:a']] as const) {
      for (const k of Object.keys(visitorEnv)) delete visitorEnv[k]
      Object.assign(visitorEnv, e)
      expect(visitorKey(null, '203.0.113.5')).toBe(expected(from))
    }
  })
  it('보안 관제의 방문자 해시와 같은 열쇠를 쓰지 않는다(전용 값을 그대로 열쇠로 쓰지 않는다 — 두 기록을 해시로 맞춰 볼 수 없게)', () => {
    for (const k of Object.keys(visitorEnv)) delete visitorEnv[k]
    visitorEnv.GUARD_HASH_KEY = 'shared-secret'
    const ip = ipRateKey('203.0.113.5')
    const guardStyle = createHmac('sha256', 'shared-secret').update(ip).digest('hex')
    expect(visitorKey(null, '203.0.113.5').slice(3, 35)).not.toBe(guardStyle.slice(0, 32))
  })
  it('비밀값이 하나도 없어도 주소만으로 만든 해시는 쓰지 않는다(그 서버 안에서는 같은 접속지가 같은 키)', () => {
    for (const k of Object.keys(visitorEnv)) delete visitorEnv[k]
    const k1 = visitorKey(null, '203.0.113.5')
    expect(k1).toMatch(/^ip:[0-9a-f]{40}$/)
    expect(k1).not.toBe(`ip:${hashRateKey(ipRateKey('203.0.113.5'))}`)
    // 누구나 계산할 수 있는 빈 열쇠도 아니다
    expect(k1).not.toBe(`ip:${createHmac('sha256', '').update(ipRateKey('203.0.113.5')).digest('hex').slice(0, 40)}`)
    expect(visitorKey(null, '203.0.113.5')).toBe(k1)
    expect(visitorKey(null, '203.0.113.6')).not.toBe(k1)
  })
})

describe('소스 가드 — 기록은 서버 주소로만', () => {
  it('브라우저 행동 기록기는 DB 기능을 직접 부르지 않는다', () => {
    const src = read('src/lib/analytics/behaviorTracker.ts')
    expect(src).not.toMatch(/rpc\(\s*['"]track_behavior_event/)
    expect(src).not.toContain('$lib/services/supabase')
    expect(src).toContain('/api/track/event')
  })
  it('검색 클릭 기록은 서버 주소로 보낸다', () => {
    const src = read('src/lib/services/searchService.ts')
    expect(src).not.toMatch(/['"]record_search_click['"]/)
    expect(src).toContain('/api/search/click')
  })
  it('검색 API 는 방문자용 연결로 검색 기능을 부르지 않는다', () => {
    const src = read('src/routes/api/search/products/+server.ts')
    expect(src).not.toMatch(/\(supabase\.rpc as any\)\('search_products'/)
    expect(src).toContain('visitorKey(')
    expect(src).toContain('takeRates(')
  })
  it('새 서버 주소 2개는 접속지별 횟수 제한을 거친다', () => {
    for (const p of ['src/routes/api/track/event/+server.ts', 'src/routes/api/search/click/+server.ts']) {
      const src = read(p)
      expect(src).toContain('takeRates(')
      expect(src).toContain('ipRateKey(')
    }
  })
})
