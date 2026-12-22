import { describe, expect, it } from 'vitest'
import { decideResponse, type ReadinessInput } from '$lib/server/guard/learner/response'
import type { BehaviorModel } from '$lib/server/guard/learner/behavior'

const NOW = Date.UTC(2026, 11, 21)
const DAY = 86_400_000
const range = { p50: 0, p99: 1 }
const model = (days = 14): BehaviorModel => ({ v: 1, buckets: 3000, visitors: 400, days, ranges: { requests: range, no_page_ratio: range, not_found_ratio: range, seq_ratio: range, search_variety: range, ua_changes: range, steadiness: range } })
const evalOf = (normalScored: number, normalSuspect: number) => ({ normalScored, normalSuspect, flaggedScored: 0, flaggedSuspect: 0, falseRate: normalScored > 0 ? normalSuspect / normalScored : null })
const input = (o: Partial<ReadinessInput> = {}): ReadinessInput => ({ respond: true, mode: 'observe', modeChangedAt: null, modeReason: null, now: NOW, model: model(), modelAgeDays: 0, evaluation: evalOf(1000, 0), ...o })

describe('대응 단계 판단', () => {
  it('자동 조정을 끄면 항상 관찰만', () => {
    expect(decideResponse(input({ respond: false, mode: 'block' }))).toMatchObject({ mode: 'observe', requestBlock: false, reason: 'respond_off' })
  })
  it('근거가 차면 관찰만 → 속도 제한으로 스스로 올린다', () => {
    expect(decideResponse(input())).toMatchObject({ mode: 'soft', requestBlock: false, reason: 'ready' })
  })
  it('배운 날짜·채점 재료가 모자라거나 잘못 본 비율이 기준을 넘으면 올리지 않는다', () => {
    expect(decideResponse(input({ model: model(13) })).mode).toBe('observe')
    expect(decideResponse(input({ evaluation: evalOf(199, 0) })).mode).toBe('observe')
    expect(decideResponse(input({ evaluation: evalOf(200, 2) })).mode).toBe('observe')
    // 잘못 본 방문자 1곳까지는 비율과 무관하게 봐준다(한 곳이 승급을 막지 못하게), 2곳부터는 비율 0.5% 이하여야 한다
    expect(decideResponse(input({ evaluation: evalOf(200, 1) })).mode).toBe('soft')
    expect(decideResponse(input({ evaluation: evalOf(1000, 5) })).mode).toBe('soft')
    expect(decideResponse(input({ evaluation: evalOf(1000, 6) })).mode).toBe('observe')
    expect(decideResponse(input({ evaluation: evalOf(0, 0) })).mode).toBe('observe')
  })
  it('배운 범위가 없거나 오래됐으면 어느 단계에서든 관찰만으로 내린다', () => {
    expect(decideResponse(input({ mode: 'block', model: null, modelAgeDays: null }))).toMatchObject({ mode: 'observe', reason: 'no_model' })
    expect(decideResponse(input({ mode: 'soft', modelAgeDays: 4 }))).toMatchObject({ mode: 'observe', reason: 'model_stale' })
  })
  it('잘못 본 비율이 뚜렷이 높아지면 속도 제한·차단 단계에서 관찰만으로 내린다', () => {
    expect(decideResponse(input({ mode: 'soft', evaluation: evalOf(1000, 21) }))).toMatchObject({ mode: 'observe', reason: 'false_rate_high' })
    expect(decideResponse(input({ mode: 'block', evaluation: evalOf(1000, 21) }))).toMatchObject({ mode: 'observe', reason: 'false_rate_high' })
  })
  it('채점 재료가 적어도 잘못 본 비율이 높으면 내린다 — 내릴 때는 근거가 적어도 안전한 쪽으로', () => {
    expect(decideResponse(input({ mode: 'soft', evaluation: evalOf(150, 30) }))).toMatchObject({ mode: 'observe', reason: 'false_rate_high' })
    expect(decideResponse(input({ mode: 'block', evaluation: evalOf(120, 3) }))).toMatchObject({ mode: 'observe', reason: 'false_rate_high' })
    // 한두 곳만으로는 내리지 않는다(접속지 한두 곳이 대응을 끄지 못하게)
    expect(decideResponse(input({ mode: 'soft', evaluation: evalOf(150, 2) })).mode).toBe('soft')
  })
  it('채점 재료가 기준의 절반 아래로 줄면 속도 제한·차단 단계를 관찰만으로 내린다', () => {
    expect(decideResponse(input({ mode: 'soft', evaluation: evalOf(99, 0) }))).toMatchObject({ mode: 'observe', reason: 'thin_data' })
    expect(decideResponse(input({ mode: 'block', evaluation: evalOf(0, 0) }))).toMatchObject({ mode: 'observe', reason: 'thin_data' })
    expect(decideResponse(input({ mode: 'soft', evaluation: evalOf(100, 0) })).mode).toBe('soft')
    expect(decideResponse(input({ mode: 'observe', evaluation: evalOf(50, 0) }))).toMatchObject({ mode: 'observe' })
  })
  it('올릴 기준과 내릴 기준 사이에서는 지금 단계를 유지한다(오르내림 방지)', () => {
    expect(decideResponse(input({ mode: 'soft', modeChangedAt: NOW - 30 * DAY, evaluation: evalOf(1000, 10) }))).toMatchObject({ mode: 'soft', requestBlock: false, reason: 'holding' })
  })
  it('속도 제한 단계에서 정한 기간이 지나야 차단 단계 승인을 요청한다 — 스스로 차단 단계로 올리지는 않는다', () => {
    expect(decideResponse(input({ mode: 'soft', modeChangedAt: NOW - 6 * DAY }))).toMatchObject({ mode: 'soft', requestBlock: false })
    expect(decideResponse(input({ mode: 'soft', modeChangedAt: NOW - 7 * DAY }))).toMatchObject({ mode: 'soft', requestBlock: true })
    expect(decideResponse(input({ mode: 'soft', modeChangedAt: null })).requestBlock).toBe(false)
    for (const mode of ['observe', 'soft'] as const) for (const days of [0, 7, 365]) expect(decideResponse(input({ mode, modeChangedAt: NOW - days * DAY })).mode).not.toBe('block')
  })
  it('승인된 차단 단계는 기준 안이면 유지한다', () => {
    expect(decideResponse(input({ mode: 'block' }))).toMatchObject({ mode: 'block', requestBlock: false })
  })
  it('안전 차단기·잘못 본 비율로 내려간 뒤에는 정한 기간 동안 다시 올리지 않는다', () => {
    expect(decideResponse(input({ modeReason: 'breaker', modeChangedAt: NOW - 2 * DAY }))).toMatchObject({ mode: 'observe', reason: 'breaker' })
    expect(decideResponse(input({ modeReason: 'false_rate_high', modeChangedAt: NOW - 6 * DAY })).mode).toBe('observe')
    expect(decideResponse(input({ modeReason: 'breaker', modeChangedAt: NOW - 8 * DAY })).mode).toBe('soft')
    // 관리자가 이전 학습으로 되돌린 뒤에도 같은 기간을 기다린다
    expect(decideResponse(input({ modeReason: 'rollback', modeChangedAt: NOW - 6 * DAY }))).toMatchObject({ mode: 'observe', reason: 'rollback' })
    expect(decideResponse(input({ modeReason: 'rollback', modeChangedAt: NOW - 8 * DAY })).mode).toBe('soft')
  })
})
