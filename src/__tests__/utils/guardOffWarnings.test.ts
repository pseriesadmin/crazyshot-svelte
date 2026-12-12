import { describe, expect, it } from 'vitest'
import { guardOffWarnings } from '$lib/utils/guardOffWarnings'

const ON = { enabled: true, autoBlock: true, rateLimitEnabled: true, alert: { enabled: true, push: true, sms: true } }

describe('보안관제 — 꺼진 방어 안내', () => {
  it('모두 켜져 있으면 안내가 없다', () => {
    expect(guardOffWarnings(ON)).toEqual([])
  })
  it('꺼진 항목마다 한 줄씩 안내한다', () => {
    expect(guardOffWarnings({ ...ON, autoBlock: false })).toEqual(['위험 접속지 자동 차단이 꺼져 있습니다.'])
    expect(guardOffWarnings({ ...ON, rateLimitEnabled: false })).toEqual(['요청 횟수 제한이 꺼져 있습니다.'])
    expect(guardOffWarnings({ ...ON, alert: { enabled: false, push: true, sms: true } })).toEqual(['긴급 경보가 꺼져 있습니다.'])
    expect(guardOffWarnings({ ...ON, autoBlock: false, rateLimitEnabled: false })).toHaveLength(2)
  })
  it('경보는 켜져 있어도 푸시·문자가 모두 꺼져 있으면 꺼진 것으로 안내한다', () => {
    expect(guardOffWarnings({ ...ON, alert: { enabled: true, push: false, sms: false } })).toEqual(['긴급 경보가 꺼져 있습니다.'])
    expect(guardOffWarnings({ ...ON, alert: { enabled: true, push: true, sms: false } })).toEqual([])
  })
  it('보안 관제 전체가 꺼져 있으면 자동 차단 안내는 따로 하지 않는다(관제에 포함)', () => {
    expect(guardOffWarnings({ ...ON, enabled: false, autoBlock: false })).toEqual(['보안 관제가 꺼져 있습니다.'])
    expect(guardOffWarnings({ ...ON, enabled: false, rateLimitEnabled: false })).toHaveLength(2)
  })
  it('설정을 읽지 못한 항목(null)은 안내하지 않는다', () => {
    expect(guardOffWarnings({ enabled: null, autoBlock: null, rateLimitEnabled: true, alert: null })).toEqual([])
  })
})
