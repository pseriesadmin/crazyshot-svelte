import { describe, expect, it } from 'vitest'
import { CHIP_LIMITS, createChipEvaluator, matchChip, parseChip, type ChipRequest, type FilterChip } from '$lib/server/guard/chips'

/**
 * 필터 칩 판독기 (자가 고도화 1단계)
 *
 * 완료기준:
 *   정상동작: 정해진 재료(주소·기기 정보·요청 방식·브라우저 표식·횟수)의 조합으로 만든 칩이 일치하는 요청에만 걸린다.
 *   막아야할것: 형식이 틀린 칩·너무 넓은 칩·정규식이나 모르는 재료가 든 칩이 읽히는 것, 칩 점수가 상한을 넘는 것.
 */

const ID = '11111111-2222-4333-8444-555555555555'
const row = (o: Record<string, unknown> = {}) => ({ id: ID, status: 'active', action: 'score', score: 10, category: 'probe', cond: { pathPrefix: '/old-admin' }, ...o })
const request = (o: Partial<ChipRequest> = {}): ChipRequest => ({ path: '/', userAgent: 'Mozilla/5.0 Chrome/120', method: 'GET', browserMarks: true, ...o })
const chip = (o: Record<string, unknown> = {}): FilterChip => {
  const c = parseChip(row(o))
  if (!c) throw new Error('시험용 칩이 읽히지 않았습니다')
  return c
}

describe('parseChip — 형식 검증', () => {
  it('올바른 칩을 읽는다(주소·낱말은 소문자로 맞춘다)', () => {
    expect(parseChip(row({ cond: { pathPrefix: '/Old-Admin/', uaIncludes: 'BadTool', method: 'get', browserMarks: 'absent', rate: { count: 30, windowSec: 60 } } }))).toEqual({
      id: ID, status: 'active', action: 'score', score: 10, category: 'probe',
      cond: { pathPrefix: '/old-admin', uaIncludes: 'badtool', method: 'GET', browserMarks: 'absent', rate: { count: 30, windowSec: 60 } },
    })
  })
  it('주소나 기기 정보 조건이 하나도 없으면 읽지 않는다(모든 요청에 걸리는 칩 방지)', () => {
    expect(parseChip(row({ cond: {} }))).toBeNull()
    expect(parseChip(row({ cond: { method: 'GET' } }))).toBeNull()
    expect(parseChip(row({ cond: { browserMarks: 'absent', rate: { count: 5, windowSec: 10 } } }))).toBeNull()
  })
  it('너무 넓은 조건은 읽지 않는다', () => {
    expect(parseChip(row({ cond: { pathPrefix: '/' } }))).toBeNull()
    expect(parseChip(row({ cond: { pathPrefix: 'admin' } }))).toBeNull()
    expect(parseChip(row({ cond: { pathExact: '/' } }))).toBeNull()
    expect(parseChip(row({ cond: { uaIncludes: 'ab' } }))).toBeNull()
    expect(parseChip(row({ cond: { pathSegment: 'a' } }))).toBeNull()
    expect(parseChip(row({ cond: { pathSegment: 'a/b' } }))).toBeNull()
  })
  it('흔한 브라우저 이름만으로 된 기기 정보 조건은 읽지 않는다', () => {
    for (const w of ['mozilla', 'Chrome', 'safari', 'applewebkit', 'iphone', 'android', 'windows', 'mobile']) expect(parseChip(row({ cond: { uaIncludes: w } }))).toBeNull()
  })
  it('모르는 재료·정규식·잘못된 값이 든 칩은 읽지 않는다', () => {
    expect(parseChip(row({ cond: { pathPrefix: '/x-admin', regex: '.*' } }))).toBeNull()
    expect(parseChip(row({ cond: { pathPrefix: 5 } }))).toBeNull()
    expect(parseChip(row({ cond: { pathPrefix: '/x-admin', method: 'FETCH' } }))).toBeNull()
    expect(parseChip(row({ cond: { pathPrefix: '/x-admin', browserMarks: 'maybe' } }))).toBeNull()
    expect(parseChip(row({ cond: { pathPrefix: '/x-admin', rate: { count: 1, windowSec: 60 } } }))).toBeNull()
    expect(parseChip(row({ cond: { pathPrefix: '/x-admin', rate: { count: 30, windowSec: 100000 } } }))).toBeNull()
    expect(parseChip(row({ cond: { pathPrefix: `/${'a'.repeat(CHIP_LIMITS.pathMax + 1)}` } }))).toBeNull()
    expect(parseChip(row({ cond: 'x' }))).toBeNull()
    expect(parseChip(row({ cond: ['x'] }))).toBeNull()
  })
  it('상태·대응·분류·점수가 틀리면 읽지 않는다 — 차단 대응은 없다', () => {
    expect(parseChip(row({ status: 'on' }))).toBeNull()
    expect(parseChip(row({ action: 'block' }))).toBeNull()
    expect(parseChip(row({ category: 'blocked' }))).toBeNull()
    expect(parseChip(row({ category: 'nope' }))).toBeNull()
    expect(parseChip(row({ score: CHIP_LIMITS.scoreMax + 1 }))).toBeNull()
    expect(parseChip(row({ score: -1 }))).toBeNull()
    expect(parseChip(row({ score: 1.5 }))).toBeNull()
    expect(parseChip(row({ id: 'not-a-uuid' }))).toBeNull()
    expect(parseChip(null)).toBeNull()
  })
  it('점수 상한은 자동 차단 기준(100)에 한 번으로 닿지 않는 값이다', () => {
    expect(CHIP_LIMITS.scoreMax).toBeLessThanOrEqual(30)
  })
})

describe('matchChip — 일치 판정', () => {
  it('주소 앞부분 — 구간 경계에서만 일치한다', () => {
    const c = chip({ cond: { pathPrefix: '/old-admin' } })
    expect(matchChip(c, request({ path: '/old-admin' }))).toBe(true)
    expect(matchChip(c, request({ path: '/OLD-ADMIN/users' }))).toBe(true)
    expect(matchChip(c, request({ path: '/old-administrator' }))).toBe(false)
    expect(matchChip(c, request({ path: '/shop/old-admin' }))).toBe(false)
  })
  it('주소 정확히 일치 · 구간 낱말', () => {
    expect(matchChip(chip({ cond: { pathExact: '/debug/vars' } }), request({ path: '/debug/vars/' }))).toBe(true)
    expect(matchChip(chip({ cond: { pathExact: '/debug/vars' } }), request({ path: '/debug/vars/x' }))).toBe(false)
    const seg = chip({ cond: { pathSegment: 'dump' } })
    expect(matchChip(seg, request({ path: '/a/DUMP/b' }))).toBe(true)
    expect(matchChip(seg, request({ path: '/a/dumpling' }))).toBe(false)
  })
  it('기기 정보 낱말 · 요청 방식 · 브라우저 표식', () => {
    expect(matchChip(chip({ cond: { uaIncludes: 'evilbot' } }), request({ userAgent: 'EvilBot/2.0' }))).toBe(true)
    expect(matchChip(chip({ cond: { uaIncludes: 'evilbot' } }), request())).toBe(false)
    const c = chip({ cond: { pathPrefix: '/old-admin', method: 'POST', browserMarks: 'absent' } })
    expect(matchChip(c, request({ path: '/old-admin', method: 'POST', browserMarks: false }))).toBe(true)
    expect(matchChip(c, request({ path: '/old-admin', method: 'GET', browserMarks: false }))).toBe(false)
    expect(matchChip(c, request({ path: '/old-admin', method: 'POST', browserMarks: true }))).toBe(false)
  })
  it('조건이 여러 개면 모두 맞아야 한다', () => {
    const c = chip({ cond: { pathPrefix: '/old-admin', uaIncludes: 'evilbot' } })
    expect(matchChip(c, request({ path: '/old-admin', userAgent: 'evilbot' }))).toBe(true)
    expect(matchChip(c, request({ path: '/old-admin' }))).toBe(false)
  })
  it('아주 긴 주소·기기 정보도 정해진 길이까지만 본다(오류 없이)', () => {
    const c = chip({ cond: { uaIncludes: 'evilbot' } })
    expect(matchChip(c, request({ userAgent: `${'x'.repeat(5000)}evilbot` }))).toBe(false)
    expect(matchChip(chip(), request({ path: `/old-admin/${'y'.repeat(50000)}` }))).toBe(true)
  })
})

describe('createChipEvaluator — 칩 묶음 판정·성적', () => {
  const setup = (rows: Array<Record<string, unknown>>, start = 1_800_000_000_000) => {
    let t = start
    const ev = createChipEvaluator({ now: () => t })
    ev.setChips(rows)
    return { ev, tick: (ms: number) => { t += ms } }
  }

  it('꺼진 칩·틀린 칩은 싣지 않고, 상한까지만 싣는다', () => {
    const many = Array.from({ length: CHIP_LIMITS.maxChips + 20 }, (_, i) => row({ id: `11111111-2222-4333-8444-${String(i).padStart(12, '0')}` }))
    const { ev } = setup([row({ status: 'off' }), row({ action: 'block' }), ...many])
    expect(ev.size()).toBe(CHIP_LIMITS.maxChips)
  })
  it('일치한 칩을 돌려준다 — 시험 칩과 적용 칩을 구분한다', () => {
    const { ev } = setup([row(), row({ id: ID.replace('1111', '2222'), status: 'shadow', cond: { uaIncludes: 'evilbot' } })])
    const hits = ev.evaluate('8.8.4.4', request({ path: '/old-admin', userAgent: 'evilbot' }), { visitor: 'v1', guarded: false })
    expect(hits.map((h) => h.status).sort()).toEqual(['active', 'shadow'])
    expect(ev.evaluate('8.8.4.4', request({ path: '/shop' }), { visitor: 'v1', guarded: false })).toEqual([])
  })
  it('횟수 문턱 — 같은 접속지가 창 안에 문턱을 넘은 요청부터 걸린다', () => {
    const { ev, tick } = setup([row({ cond: { pathPrefix: '/old-admin', rate: { count: 3, windowSec: 10 } } })])
    const go = (ip = '8.8.4.4') => ev.evaluate(ip, request({ path: '/old-admin' }), { visitor: 'v1', guarded: false }).length
    expect([go(), go(), go()]).toEqual([0, 0, 0])
    expect(go()).toBe(1)
    expect(go('9.9.9.9')).toBe(0)
    tick(11_000)
    expect(go()).toBe(0)
  })
  it('성적 — 걸린 횟수·방문자·보호 대상이 걸린 횟수를 칩·날짜별로 모은다', () => {
    const { ev, tick } = setup([row()])
    ev.evaluate('8.8.4.4', request({ path: '/old-admin' }), { visitor: 'v1', guarded: false })
    ev.evaluate('8.8.4.4', request({ path: '/old-admin/x' }), { visitor: 'v1', guarded: false })
    ev.evaluate('7.7.7.7', request({ path: '/old-admin' }), { visitor: 'v2', guarded: true })
    ev.evaluate('7.7.7.7', request({ path: '/shop' }), { visitor: 'v2', guarded: true })
    expect(ev.takeDue()).toBeNull()
    tick(61_000)
    expect(ev.takeDue()).toEqual([{ chip_id: ID, day: '2027-01-15', hits: 3, guarded_hits: 1, visitors: ['v1', 'v2'] }])
    tick(61_000)
    expect(ev.takeDue()).toBeNull()
  })
  it('보호 대상 요청은 성적에만 세고 걸린 칩으로 돌려주지 않는다', () => {
    const { ev } = setup([row()])
    expect(ev.evaluate('7.7.7.7', request({ path: '/old-admin' }), { visitor: 'v2', guarded: true })).toEqual([])
  })
  it('방문자 표식이 없으면 횟수만 센다 · 방문자 목록은 상한까지만 모은다', () => {
    const { ev, tick } = setup([row()])
    ev.evaluate('8.8.4.4', request({ path: '/old-admin' }), { visitor: '', guarded: false })
    for (let i = 0; i < CHIP_LIMITS.visitorsPerFlush + 50; i++) ev.evaluate('8.8.4.4', request({ path: '/old-admin' }), { visitor: `v${i}`, guarded: false })
    tick(61_000)
    const rows = ev.takeDue()
    expect(rows?.[0].hits).toBe(CHIP_LIMITS.visitorsPerFlush + 51)
    expect(rows?.[0].visitors).toHaveLength(CHIP_LIMITS.visitorsPerFlush)
  })
  it('칩 목록을 다시 실어도 모으던 성적은 남는다 · 빈 목록이면 아무것도 걸리지 않는다', () => {
    const { ev, tick } = setup([row()])
    ev.evaluate('8.8.4.4', request({ path: '/old-admin' }), { visitor: 'v1', guarded: false })
    ev.setChips([])
    expect(ev.evaluate('8.8.4.4', request({ path: '/old-admin' }), { visitor: 'v1', guarded: false })).toEqual([])
    tick(61_000)
    expect(ev.takeDue()?.[0].hits).toBe(1)
  })
  it('자동으로 생긴 주소 칩 — 그 주소에서 정상 화면이 나가면 실제로 있는 주소로 센다(보호 대상이 걸린 횟수)', () => {
    const { ev, tick } = setup([row({ status: 'shadow', action: 'throttle', score: 0, source: 'auto', cond: { pathPrefix: '/account/rental' } })])
    ev.noteServed(request({ path: '/account/rental' }))
    ev.noteServed(request({ path: '/account/rental/detail' }))
    ev.noteServed(request({ path: '/account' }))
    tick(61_000)
    expect(ev.takeDue()).toEqual([{ chip_id: ID, day: '2027-01-15', hits: 2, guarded_hits: 2, visitors: [] }])
  })
  it('사람이 만든 칩·기기 정보 칩은 정상 화면이 나가도 세지 않는다', () => {
    const OTHER = '22222222-2222-4333-8444-555555555555'
    const { ev, tick } = setup([
      row({ source: 'manual', cond: { pathPrefix: '/shop' } }),
      row({ id: OTHER, source: 'auto', cond: { uaIncludes: 'badtool' } }),
    ])
    ev.noteServed(request({ path: '/shop', userAgent: 'badtool/1.0' }))
    tick(61_000)
    expect(ev.takeDue()).toBeNull()
  })
  it('자동 칩 표시는 자동으로 생긴 칩에만 붙는다', () => {
    expect(parseChip(row({ source: 'auto' }))?.auto).toBe(true)
    expect(parseChip(row({ source: 'manual' }))?.auto).toBeUndefined()
    expect(parseChip(row())?.auto).toBeUndefined()
    expect(parseChip(row({ source: 'AUTO' }))?.auto).toBeUndefined()
  })
})
