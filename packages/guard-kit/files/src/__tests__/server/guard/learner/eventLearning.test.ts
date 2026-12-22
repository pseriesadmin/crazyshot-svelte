import { describe, expect, it } from 'vitest'
import { labelFor, parseModel, shadowScore, summarizeEvents, trainSignatureModel, type DailyRow, type LearnBlock, type LearnEvent, type SignatureModel } from '$lib/server/guard/learner/eventLearning'

const ev = (o: Partial<LearnEvent>): LearnEvent => ({ ip: '1.1.1.1', createdAt: '2026-12-20T01:00:00Z', category: 'probe', signature: 'probe_env_file', severity: 2, score: 30, userAgent: 'curl/8', action: 'observed', ...o })
const hash = (ip: string) => `h(${ip})`
const row = (label: DailyRow['label'], sigs: string[], i = 0): DailyRow => ({
  visitor_hash: `v${i}`, day: '2026-12-20', events: sigs.length, score_sum: 0, max_severity: 2, blocked_hits: 0, ua_kinds: 1, mean_gap_sec: null,
  categories: {}, signatures: Object.fromEntries(sigs.map((s) => [s, 1])), label, shadow_score: null,
})

describe('정답 붙이기', () => {
  it('차단 없음 = 미확정, 차단 유지 = 공격, 관리자가 푼 차단 = 정상 후보', () => {
    expect(labelFor(undefined)).toBe('unknown')
    expect(labelFor([{ ip: 'a', blockedAt: '2026-12-20T00:00:00Z', releasedBy: null }])).toBe('attack')
    expect(labelFor([{ ip: 'a', blockedAt: '2026-12-20T00:00:00Z', releasedBy: 'admin-1' }])).toBe('benign')
  })
  it('여러 번 차단됐으면 가장 최근 것으로 정한다', () => {
    const older: LearnBlock = { ip: 'a', blockedAt: '2026-12-18T00:00:00Z', releasedBy: 'admin-1' }
    const newer: LearnBlock = { ip: 'a', blockedAt: '2026-12-20T00:00:00Z', releasedBy: null }
    expect(labelFor([older, newer])).toBe('attack')
    expect(labelFor([newer, older])).toBe('attack')
  })
})

describe('탐지 기록 요약', () => {
  it('접속지·날짜별로 묶고 접속지는 해시로, 주소·기기 정보 원문은 남기지 않는다', () => {
    const rows = summarizeEvents(
      [
        ev({}),
        ev({ createdAt: '2026-12-20T01:00:10Z', signature: 'probe_git_dir' }),
        ev({ createdAt: '2026-12-20T01:00:30Z', category: 'injection', signature: 'inj_sql_union', severity: 3, score: 40, userAgent: 'sqlmap' }),
        ev({ createdAt: '2026-12-20T01:01:00Z', category: 'blocked', signature: 'blocked_ip_retry', severity: 0, score: 0 }),
        ev({ createdAt: '2026-12-21T01:00:00Z' }),
        ev({ ip: '2.2.2.2', category: 'ai_agent', signature: 'ai_gptbot', severity: 1, score: 3 }),
      ],
      new Map([['1.1.1.1', [{ ip: '1.1.1.1', blockedAt: '2026-12-20T01:00:40Z', releasedBy: null }]]]),
      hash,
      null,
    )
    expect(rows).toHaveLength(3)
    const a = rows.find((r) => r.visitor_hash === 'h(1.1.1.1)' && r.day === '2026-12-20')
    expect(a).toMatchObject({ events: 4, score_sum: 100, max_severity: 3, blocked_hits: 1, ua_kinds: 2, mean_gap_sec: 20, label: 'attack', shadow_score: null })
    expect(a?.categories).toEqual({ probe: 2, injection: 1 })
    expect(a?.signatures).toEqual({ probe_env_file: 1, probe_git_dir: 1, inj_sql_union: 1 })
    expect(rows.find((r) => r.visitor_hash === 'h(2.2.2.2)')).toMatchObject({ label: 'unknown', mean_gap_sec: null })
    expect(JSON.stringify(rows)).not.toMatch(/curl|sqlmap|"1\.1\.1\.1"/)
  })
  it('날짜 모양이 아니거나 접속지가 빈 기록은 버린다', () => {
    expect(summarizeEvents([ev({ createdAt: 'bad' }), ev({ ip: '' })], new Map(), hash, null)).toEqual([])
  })
})

describe('징후별 비중 학습', () => {
  const attacks = (n: number, sigs: string[]) => Array.from({ length: n }, (_, i) => row('attack', sigs, i))
  it('공격 정답이 적으면 건너뛰고 이전 값을 유지한다', () => {
    const prev: SignatureModel = { version: 1, weights: { probe_env_file: { w: 0.8, attack: 7, benign: 1 } } }
    const r = trainSignatureModel(attacks(4, ['probe_env_file']), prev)
    expect(r).toMatchObject({ status: 'skipped', reason: 'too_few_attacks' })
    expect(r.model).toBe(prev)
  })
  it('미확정은 정답으로 쓰지 않는다', () => {
    const r = trainSignatureModel([...attacks(6, ['probe_env_file']), ...Array.from({ length: 50 }, (_, i) => row('unknown', ['ai_gptbot', 'probe_env_file'], 100 + i))], null)
    expect(r.status).toBe('trained')
    expect(r.model?.weights.ai_gptbot).toBeUndefined()
    expect(r.model?.weights.probe_env_file).toEqual({ w: 0.875, attack: 6, benign: 0 })
    expect(r.stats).toMatchObject({ attack: 6, benign: 0, unknown: 50 })
  })
  it('관리자가 푼 접속지에서 자주 보인 징후는 비중이 낮아진다', () => {
    const r = trainSignatureModel([...attacks(6, ['inj_sql_union']), row('attack', ['auto_python'], 50), ...Array.from({ length: 4 }, (_, i) => row('benign', ['auto_python'], 60 + i))], null)
    const w = r.model?.weights ?? {}
    expect(w.inj_sql_union.w).toBeGreaterThan(0.8)
    expect(w.auto_python.w).toBeLessThan(0.35)
  })
  it('하루에 바뀌는 폭을 제한한다', () => {
    const prev: SignatureModel = { version: 1, weights: { probe_env_file: { w: 0.3, attack: 1, benign: 3 } } }
    const r = trainSignatureModel(attacks(8, ['probe_env_file']), prev)
    expect(r.status).toBe('trained')
    expect(r.model?.weights.probe_env_file.w).toBe(0.5)
    expect(r.stats.clamped).toBe(1)
  })
  it('겹치는 징후 대부분이 한꺼번에 크게 바뀌면 급변으로 보고 멈춘다', () => {
    const sigs = ['a', 'b', 'c', 'd']
    const prev: SignatureModel = { version: 1, weights: Object.fromEntries(sigs.map((s) => [s, { w: 0.1, attack: 0, benign: 8 }])) }
    const r = trainSignatureModel(attacks(8, sigs), prev)
    expect(r).toMatchObject({ status: 'skipped', reason: 'drift' })
    expect(r.model).toBe(prev)
  })
})

describe('그림자 점수', () => {
  const model: SignatureModel = { version: 1, weights: { strong: { w: 0.9, attack: 9, benign: 0 }, thin: { w: 0.9, attack: 1, benign: 0 }, weak: { w: 0.2, attack: 1, benign: 6 } } }
  it('배운 징후가 없으면 null, 있으면 0~100', () => {
    expect(shadowScore(null, ['strong'])).toBeNull()
    expect(shadowScore(model, ['never_seen'])).toBeNull()
    expect(shadowScore(model, ['strong'])).toBe(90)
    expect(shadowScore(model, ['strong', 'strong'])).toBe(90)
  })
  it('근거가 적은 징후는 덜 믿고, 여러 징후는 합쳐진다', () => {
    expect(shadowScore(model, ['thin'])).toBe(18)
    expect(shadowScore(model, ['weak'])).toBe(20)
    expect(shadowScore(model, ['strong', 'weak'])).toBe(92)
  })
})

describe('저장된 모델 다시 읽기', () => {
  it('모양이 맞는 값만 받아들인다', () => {
    expect(parseModel(null)).toBeNull()
    expect(parseModel({ version: 2, weights: {} })).toBeNull()
    expect(parseModel({ version: 1, weights: { ok: { w: 0.5, attack: 1, benign: 1 }, bad: { w: 7, attack: 1, benign: 1 }, worse: 'x' } })).toEqual({ version: 1, weights: { ok: { w: 0.5, attack: 1, benign: 1 } } })
  })
})

describe('징후 학습 — 접속지 수 기준', () => {
  const row = (visitor: string, day: string, label: 'attack' | 'benign', signatures: Record<string, number>) => ({ visitor_hash: visitor, day, events: 1, score_sum: 30, max_severity: 2, blocked_hits: 0, ua_kinds: 1, mean_gap_sec: null, categories: {}, signatures, label, shadow_score: null })
  it('한 접속지가 여러 날 반복해도 한 번만 센다 — 공격 접속지가 5곳 미만이면 배우지 않는다', () => {
    const rows = Array.from({ length: 30 }, (_, i) => row('v1', `2026-12-${String(i + 1).padStart(2, '0')}`, 'attack', { probe_env_file: 1 }))
    expect(trainSignatureModel(rows, null)).toMatchObject({ status: 'skipped', reason: 'too_few_attacks', stats: { attackers: 1 } })
    const many = [...rows, ...['v2', 'v3', 'v4', 'v5'].map((v) => row(v, '2026-12-01', 'attack', { probe_env_file: 1 }))]
    expect(trainSignatureModel(many, null).model?.weights.probe_env_file).toMatchObject({ attack: 5, benign: 0 })
  })
  it('남이 유도할 수 있는 기록과 학습이 스스로 남긴 기록은 배우지 않는다', () => {
    const rows = ['v1', 'v2', 'v3', 'v4', 'v5'].map((v) => row(v, '2026-12-01', 'attack', { probe_env_file: 1, decoy_trap_referred: 1, learned_suspect: 1, learned_throttle: 1, learned_block: 1, learned_breaker: 1 }))
    expect(Object.keys(trainSignatureModel(rows, null).model?.weights ?? {})).toEqual(['probe_env_file'])
  })
})

