// 보안 관제 콘솔 — 사건 묶기 · 상황 판정 · 평소와 비교 · 학습 현황 (순수 계산)
import { describe, expect, it } from 'vitest'
import { buildBaseline, buildIncidents, consoleLevel, learningStatus, type ConsoleIpRow } from '$lib/utils/securityConsole'

const row = (over: Partial<ConsoleIpRow>): ConsoleIpRow => ({ ip: '203.0.113.24', events: 5, score: 10, last_at: '2026-12-22T00:14:00.000Z', categories: ['probe'], blocked: false, ...over })

describe('buildIncidents — 접속지 한 곳당 사건 한 장', () => {
  it('차단된 접속지는 사건에서 뺀다(이미 조치됨)', () => {
    expect(buildIncidents([row({ blocked: true }), row({ ip: '198.51.100.7' })], 100).map((i) => i.ip)).toEqual(['198.51.100.7'])
  })

  it('공격 문자열·로그인 공격·AI 채팅 조작은 점수가 낮아도 위험, 추천은 차단', () => {
    for (const c of ['injection', 'login_attack', 'prompt_injection']) {
      const [i] = buildIncidents([row({ categories: [c], score: 5 })], 100)
      expect(i.level).toBe('high')
      expect(i.recommend).toBe('block')
    }
  })

  it('점수가 차단 기준의 절반 이상이면 위험, 그 아래 탐색은 주의·지켜보기', () => {
    expect(buildIncidents([row({ score: 50 })], 100)[0].level).toBe('high')
    const [watch] = buildIncidents([row({ score: 49 })], 100)
    expect(watch.level).toBe('warn')
    expect(watch.recommend).toBe('watch')
  })

  it('차단 기준이 0 이하·숫자가 아니면 점수만으로 위험이라 하지 않는다', () => {
    expect(buildIncidents([row({ score: 1 })], 0)[0].level).toBe('warn')
    expect(buildIncidents([row({ score: 1 })], Number.NaN)[0].level).toBe('warn')
  })

  it('무슨 일·왜 위험 문장은 가장 무거운 분류를 기준으로 쓰고 기록 건수를 담는다', () => {
    const [i] = buildIncidents([row({ categories: ['probe', 'injection'], events: 48 })], 100)
    expect(i.what).toContain('공격 문자열')
    expect(i.what).toContain('48')
    expect(i.why.length).toBeGreaterThan(0)
    expect(i.events).toBe(48)
  })

  it('모르는 분류도 문장이 비지 않는다', () => {
    const [i] = buildIncidents([row({ categories: ['something_new'] })], 100)
    expect(i.what.length).toBeGreaterThan(0)
    expect(i.why.length).toBeGreaterThan(0)
  })

  it('위험이 먼저, 같은 등급은 점수 높은 순', () => {
    const list = buildIncidents([row({ ip: 'a', score: 10 }), row({ ip: 'b', score: 80 }), row({ ip: 'c', score: 30 }), row({ ip: 'd', score: 90 })], 100)
    expect(list.map((i) => i.ip)).toEqual(['d', 'b', 'c', 'a'])
  })
})

describe('consoleLevel — 지금 상태 한 단어', () => {
  it('사건이 없으면 안전, 주의만 있으면 주의, 위험이 하나라도 있으면 위험', () => {
    expect(consoleLevel([])).toBe('safe')
    expect(consoleLevel(buildIncidents([row({ score: 1 })], 100))).toBe('warn')
    expect(consoleLevel(buildIncidents([row({ score: 1 }), row({ ip: 'x', score: 99 })], 100))).toBe('danger')
  })
})

describe('buildBaseline — 평소 범위와 오늘', () => {
  // 기준 시각: 2026-12-22 10:30 KST = 01:30 UTC
  const now = Date.parse('2026-12-22T01:30:00.000Z')
  /** KST 기준 n일 전 h시의 묶음 */
  const at = (daysAgo: number, hour: number, events: number) => ({ bucket: new Date(Date.parse('2026-12-21T15:00:00.000Z') - daysAgo * 86_400_000 + hour * 3_600_000).toISOString(), events })

  it('지난 자료가 3일 미만이면 평소 범위를 그리지 않는다(오늘 선만)', () => {
    const c = buildBaseline([at(1, 9, 4), at(0, 9, 7)], now)
    expect(c.ready).toBe(false)
    expect(c.today[9]).toBe(7)
  })

  it('오늘은 지금 시각까지만(KST), 기록 없는 시간은 0', () => {
    const c = buildBaseline([at(0, 2, 3), at(5, 2, 1)], now)
    expect(c.today).toHaveLength(11)
    expect(c.today[2]).toBe(3)
    expect(c.today[3]).toBe(0)
  })

  it('평소 범위는 시간대별 지난 날들의 값에서 나오고, 기록 없는 날은 0으로 센다', () => {
    const c = buildBaseline([at(1, 9, 10), at(2, 9, 10), at(3, 9, 10), at(4, 9, 10), at(5, 9, 10)], now)
    expect(c.ready).toBe(true)
    expect(c.high[9]).toBe(10)
    expect(c.low[9]).toBe(10)
    expect(c.high[3]).toBe(0)
    expect(c.low).toHaveLength(24)
  })

  it('오늘 값이 평소 위쪽의 2배를 넘고 3건 이상이면 가장 크게 튄 시각을 표시한다', () => {
    const past = [1, 2, 3, 4, 5].map((d) => at(d, 9, 5))
    const c = buildBaseline([...past, at(0, 9, 20), at(0, 4, 3)], now)
    expect(c.spike).toEqual({ hour: 9, value: 20, times: 4 })
  })

  it('평소 0건이던 시간에 3건 이상이면 배수 없이 표시, 2건 이하는 표시하지 않는다', () => {
    const past = [1, 2, 3, 4, 5].map((d) => at(d, 9, 5))
    expect(buildBaseline([...past, at(0, 4, 3)], now).spike).toEqual({ hour: 4, value: 3, times: null })
    expect(buildBaseline([...past, at(0, 4, 2)], now).spike).toBeNull()
  })

  it('자료가 없거나 날짜가 깨져도 죽지 않는다', () => {
    const c = buildBaseline([{ bucket: 'x', events: 3 }], now)
    expect(c.ready).toBe(false)
    expect(c.spike).toBeNull()
    expect(c.max).toBeGreaterThanOrEqual(1)
  })
})

describe('learningStatus — 학습 현황', () => {
  const now = Date.parse('2026-12-22T01:30:00.000Z')

  it('배운 것이 없으면 관찰만 · 0일 · 비율 없음 · 0건', () => {
    expect(learningStatus(null, [], now)).toEqual({ mode: 'observe', days: 0, falseRate: null, learnedThisWeek: 0, canRollback: false })
  })

  it('가장 최근에 배운 줄의 날짜 수·잘못 본 비율을 쓰고, 최근 7일 안에 배운 횟수를 센다', () => {
    const s = learningStatus(
      { respond_enabled: true, response_mode: 'soft' },
      [
        { day: '2026-12-22', status: 'trained', behavior_status: 'skipped', behavior: null, readiness: { evaluation: { falseRate: 0.002 } } },
        { day: '2026-12-21', status: 'trained', behavior_status: 'trained', behavior: { days: 14 }, readiness: { evaluation: { falseRate: 0.01 } } },
        { day: '2026-12-10', status: 'trained', behavior_status: 'trained', behavior: { days: 9 }, readiness: null },
      ],
      now,
    )
    expect(s).toMatchObject({ mode: 'soft', days: 14, falseRate: 0.002, learnedThisWeek: 3 })
  })

  it('자동 대응을 끄면 저장된 단계와 무관하게 관찰만', () => {
    expect(learningStatus({ respond_enabled: false, response_mode: 'block' }, [], now).mode).toBe('observe')
  })

  it('모르는 단계·깨진 값은 관찰만·없음으로 본다', () => {
    const s = learningStatus({ respond_enabled: true, response_mode: 'x' }, [{ day: '2026-12-22', status: 'trained', behavior_status: 'trained', behavior: { days: 'a' }, readiness: { evaluation: { falseRate: 'b' } } }], now)
    expect(s.mode).toBe('observe')
    expect(s.days).toBe(0)
    expect(s.falseRate).toBeNull()
  })
})

describe('콘솔 — 관리자 조치 반영(#928)', () => {
  const row = (ip: string, score: number) => ({ ip, events: 3, score, last_at: '2026-12-22T00:00:00Z', categories: ['probe'], blocked: false })
  it('이미 조치한 접속지는 할 일에서 뺀다', () => {
    const list = buildIncidents([row('1.1.1.1', 10), row('2.2.2.2', 20)], 100, new Set(['2.2.2.2']))
    expect(list.map((i) => i.ip)).toEqual(['1.1.1.1'])
    expect(buildIncidents([row('1.1.1.1', 10)], 100).map((i) => i.ip)).toEqual(['1.1.1.1'])
  })
  it('되돌린 학습 결과는 세지 않고, 쓰는 결과가 2건 이상일 때만 되돌릴 수 있다', () => {
    const now = Date.UTC(2026, 11, 22, 3, 0, 0)
    const m = (day: string, days: number, retired = false) => ({ day, status: 'trained', behavior_status: 'trained', behavior: { days }, readiness: { evaluation: { falseRate: days / 1000 } }, retired_at: retired ? '2026-12-22T00:00:00Z' : null })
    const s = { respond_enabled: true, response_mode: 'soft' }
    expect(learningStatus(s, [m('2026-12-21', 14, true), m('2026-12-20', 13), m('2026-12-19', 12)], now)).toEqual({ mode: 'soft', days: 13, falseRate: 0.013, learnedThisWeek: 4, canRollback: true })
    expect(learningStatus(s, [m('2026-12-21', 14, true), m('2026-12-20', 13)], now).canRollback).toBe(false)
    expect(learningStatus(s, [], now).canRollback).toBe(false)
  })
})

