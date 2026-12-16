import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { ALERT_SMS_TEXT, createAlerter, type AlertPushPayload } from '$lib/server/guard/alert'
import { maskIp } from '$lib/server/guard/ip'

/** 문자 바이트 길이(한글 2바이트 기준) — 90 이하면 단문 */
const smsByteLength = (text: string): number => [...text].reduce((n, ch) => n + ((ch.codePointAt(0) ?? 0) <= 0x7f && ch !== '\n' ? 1 : 2), 0)

interface Delivery { alert_id: number; user_id: string; channel: 'push' | 'sms'; status: string; detail: string | null }
interface Opts {
  settings?: Record<string, unknown> | null
  settingsError?: boolean
  claim?: Array<{ mode: 'alert' | 'summary'; alert_id: number } | null>
  recipients?: Array<{ user_id: string; phone: string | null }>
  recipientsError?: boolean
  pushDelivered?: string[]
  pushThrows?: boolean
  smsThrows?: boolean
  smsConfigured?: boolean
  maxSmsRecipients?: number
  noAdmin?: boolean
}

function setup(o: Opts = {}) {
  const claims = [...(o.claim ?? [{ mode: 'alert' as const, alert_id: 11 }])]
  const calls = {
    claimArgs: [] as Array<Record<string, unknown>>,
    deliveries: [] as Delivery[],
    logUpdates: [] as Array<Record<string, unknown>>,
    logInserts: [] as Array<Record<string, unknown>>,
    push: [] as Array<{ ids: string[]; payload: AlertPushPayload }>,
    sms: [] as Array<{ phone: string; text: string }>,
  }
  const settingsRow = o.settings === null ? null : { alert_enabled: true, alert_push: true, alert_sms: true, alert_cooldown_minutes: 60, ...o.settings }
  const from = (table: string) => {
    if (table === 'security_guard_settings') return { select: () => ({ eq: () => ({ maybeSingle: async () => (o.settingsError ? { data: null, error: { message: 'column does not exist' } } : { data: settingsRow, error: null }) }) }) }
    if (table === 'security_alert_deliveries') return { insert: async (rows: Delivery[]) => { calls.deliveries.push(...rows); return { error: null } } }
    if (table === 'security_alert_logs') return {
      update: (row: Record<string, unknown>) => ({ eq: async () => { calls.logUpdates.push(row); return { error: null } } }),
      insert: (row: Record<string, unknown>) => ({ select: () => ({ single: async () => { calls.logInserts.push(row); return { data: { id: 99 }, error: null } } }) }),
    }
    throw new Error('unexpected table ' + table)
  }
  const rpc = async (name: string, args: Record<string, unknown>) => {
    if (name === 'security_alert_claim') { calls.claimArgs.push(args); return { data: claims.length ? claims.shift() : null, error: null } }
    if (name === 'security_alert_recipients' && o.recipientsError) return { data: null, error: { message: 'timeout' } }
    if (name === 'security_alert_recipients') return { data: o.recipients ?? [{ user_id: 'm1', phone: '010-1111-2222' }, { user_id: 'm2', phone: '01033334444' }, { user_id: 's1', phone: null }], error: null }
    return { data: null, error: { message: 'unexpected rpc ' + name } }
  }
  const admin = { from, rpc } as unknown as SupabaseClient
  const alerter = createAlerter({
    getAdmin: () => (o.noAdmin ? null : admin),
    sendPush: async (ids, payload) => {
      calls.push.push({ ids, payload })
      if (o.pushThrows) throw new Error('fcm down')
      return new Set(o.pushDelivered ?? ids)
    },
    sendSms: async (phone, text) => {
      calls.sms.push({ phone, text })
      if (o.smsThrows) throw new Error('SMS 발송 실패: {"to":"01011112222"}')
    },
    isSmsConfigured: () => o.smsConfigured ?? true,
    now: () => new Date('2026-11-10T03:05:00Z').getTime(),
    maxSmsRecipients: o.maxSmsRecipients,
  })
  return { alerter, calls }
}

const ATTACK = { ip: '203.0.113.77', reason: 'severe_event' as const, category: 'scanner' as const, signature: 'scanner_tool_ua' }

describe('보안 경보 — 매니저 이상 전원 푸시+문자', () => {
  it('A1: 경보 1건 → 전원 푸시 시도 + 유효 휴대폰 보유자만 문자, 전달 결과 기록', async () => {
    const { alerter, calls } = setup({ pushDelivered: ['m1'] })
    const r = await alerter.handle(ATTACK)
    expect(r.sent).toBe(true)
    expect(calls.push).toHaveLength(1)
    expect(calls.push[0].ids).toEqual(['m1', 'm2', 's1'])
    expect(calls.sms.map((s) => s.phone)).toEqual(['01011112222', '01033334444'])
    const d = (u: string, c: string) => calls.deliveries.find((x) => x.user_id === u && x.channel === c)
    expect(d('m1', 'push')?.status).toBe('sent')
    expect(d('m2', 'push')?.status).toBe('failed')
    expect(d('m1', 'sms')?.status).toBe('sent')
    expect(d('s1', 'sms')).toMatchObject({ status: 'skipped', detail: 'no_phone' })
    expect(calls.deliveries.every((x) => x.alert_id === 11)).toBe(true)
    expect(calls.logUpdates[0]).toMatchObject({ recipient_count: 3 })
  })

  it('A2: 같은 접속지 재발(선점 실패)은 아무것도 보내지 않는다 — 간격은 설정값을 넘긴다', async () => {
    const { alerter, calls } = setup({ claim: [null], settings: { alert_cooldown_minutes: 120 } })
    const r = await alerter.handle(ATTACK)
    expect(r.sent).toBe(false)
    expect(calls.push).toHaveLength(0)
    expect(calls.sms).toHaveLength(0)
    expect(calls.claimArgs[0]).toMatchObject({ p_minutes: 120, p_hourly_cap: 6 })
  })

  it('A3: 시간당 상한 초과 → 요약 문구로 1회', async () => {
    const { alerter, calls } = setup({ claim: [{ mode: 'summary', alert_id: 12 }] })
    await alerter.handle(ATTACK)
    expect(calls.push[0].payload.title).toContain('다수 접속지')
    expect(calls.sms[0].text).toBe(ALERT_SMS_TEXT.summary)
  })

  it('A5: 문자 키 미설정 → 문자는 skipped(no_config), 푸시는 정상', async () => {
    const { alerter, calls } = setup({ smsConfigured: false })
    await alerter.handle(ATTACK)
    expect(calls.sms).toHaveLength(0)
    expect(calls.push).toHaveLength(1)
    expect(calls.deliveries.filter((x) => x.channel === 'sms').every((x) => x.status === 'skipped' && x.detail === 'no_config')).toBe(true)
  })

  it('일반 알림은 실제로 도착한 건수와 요약 여부를 알려준다', async () => {
    const n = { subject: 'x', reason: 'security_bot', pushTitle: 't', pushBody: 'b', smsText: 's' }
    expect(await setup({ pushDelivered: ['m1'] }).alerter.notice(n)).toMatchObject({ sent: true, delivered: 3, summary: false })
    expect(await setup({ pushDelivered: [], smsConfigured: false }).alerter.notice(n)).toMatchObject({ sent: true, delivered: 0 })
    expect(await setup({ pushThrows: true, smsThrows: true }).alerter.notice(n)).toMatchObject({ sent: true, delivered: 0 })
    expect(await setup({ claim: [{ mode: 'summary', alert_id: 12 }] }).alerter.notice(n)).toMatchObject({ sent: true, summary: true })
  })

  it('A6: 푸시가 통째로 실패해도 문자는 나간다(채널 독립) · 문자 실패 기록에 번호가 남지 않는다', async () => {
    const a = setup({ pushThrows: true })
    await a.alerter.handle(ATTACK)
    expect(a.calls.sms).toHaveLength(2)
    expect(a.calls.deliveries.filter((x) => x.channel === 'push').every((x) => x.status === 'failed')).toBe(true)

    const b = setup({ smsThrows: true })
    await b.alerter.handle(ATTACK)
    expect(b.calls.push).toHaveLength(1)
    const failed = b.calls.deliveries.filter((x) => x.channel === 'sms' && x.status === 'failed')
    expect(failed).toHaveLength(2)
    expect(failed.every((x) => !/\d{4,}/.test(x.detail ?? ''))).toBe(true)
  })

  it('A7: 본문에 전체 IP 없음(마스킹만) · 문자는 90바이트 이하 고정 문구 · 저장 키는 IP 해시', async () => {
    const { alerter, calls } = setup()
    await alerter.handle(ATTACK)
    const all = JSON.stringify([calls.push, calls.sms, calls.claimArgs, calls.deliveries])
    expect(all).not.toContain('203.0.113.77')
    expect(calls.push[0].payload.body).toContain('203.0.113.*')
    expect(calls.push[0].payload.link).toBe('/cms/set/security')
    expect(calls.claimArgs[0].p_ip_masked).toBe('203.0.113.*')
    expect(String(calls.claimArgs[0].p_key)).toMatch(/^ip:[0-9a-f]{32}$/)
    for (const text of Object.values(ALERT_SMS_TEXT)) expect(smsByteLength(text)).toBeLessThanOrEqual(90)
    expect(calls.sms[0].text).toBe(ALERT_SMS_TEXT.attack)
  })

  it('경보 꺼짐 · 설정 조회 실패(마이그레이션 미적용) · 수신자 0명은 조용히 건너뛴다(예외 없음)', async () => {
    for (const o of [{ settings: { alert_enabled: false } }, { settingsError: true }, { settings: null }] as Opts[]) {
      const { alerter, calls } = setup(o)
      expect((await alerter.handle(ATTACK)).sent).toBe(false)
      expect(calls.claimArgs).toHaveLength(0)
    }
    const none = setup({ recipients: [] })
    expect((await none.alerter.handle(ATTACK)).sent).toBe(false)
    expect(none.calls.push).toHaveLength(0)
  })

  it('수신자 조회가 실패하면 선점하지 않는다 — 다음 탐지 때 다시 경보할 수 있게 · 동시에 들어온 경보도 설정을 함께 기다린다', async () => {
    const bad = setup({ recipientsError: true })
    expect((await bad.alerter.handle(ATTACK)).sent).toBe(false)
    expect(bad.calls.claimArgs).toHaveLength(0)
    const both = setup({ claim: [{ mode: 'alert', alert_id: 1 }, { mode: 'alert', alert_id: 2 }] })
    const r = await Promise.all([both.alerter.handle(ATTACK), both.alerter.handle({ ...ATTACK, ip: '198.51.100.9' })])
    expect(r.map((x) => x.sent)).toEqual([true, true])
  })

  it('채널 스위치: 문자만 끄면 푸시만, 둘 다 끄면 선점도 하지 않는다', async () => {
    const a = setup({ settings: { alert_sms: false } })
    await a.alerter.handle(ATTACK)
    expect(a.calls.sms).toHaveLength(0)
    expect(a.calls.push).toHaveLength(1)
    expect(a.calls.deliveries.filter((x) => x.channel === 'sms').every((x) => x.detail === 'channel_off')).toBe(true)
    const b = setup({ settings: { alert_sms: false, alert_push: false } })
    await b.alerter.handle(ATTACK)
    expect(b.calls.claimArgs).toHaveLength(0)
  })

  it('문자 수신자 상한을 넘으면 문자는 보내지 않고(비용 폭주 방지) 푸시만 보낸다', async () => {
    const many = Array.from({ length: 5 }, (_, i) => ({ user_id: `u${i}`, phone: `0101234000${i}` }))
    const { alerter, calls } = setup({ recipients: many, maxSmsRecipients: 3 })
    await alerter.handle(ATTACK)
    expect(calls.sms).toHaveLength(0)
    expect(calls.push[0].ids).toHaveLength(5)
    expect(calls.deliveries.filter((x) => x.channel === 'sms').every((x) => x.detail === 'recipient_cap')).toBe(true)
  })

  it('A8: 시험 발송은 본인에게만, 이력에 시험으로 구분 · 수신 대상이 아니면 거절', async () => {
    const { alerter, calls } = setup()
    const r = await alerter.sendTest('m2')
    expect(r.sent).toBe(true)
    expect(calls.logInserts[0]).toMatchObject({ kind: 'test', reason: 'test', triggered_by: 'm2' })
    expect(calls.push[0].ids).toEqual(['m2'])
    expect(calls.sms).toEqual([{ phone: '01033334444', text: ALERT_SMS_TEXT.test }])
    expect(calls.claimArgs).toHaveLength(0)
    const x = setup()
    expect((await x.alerter.sendTest('stranger')).sent).toBe(false)
    expect(x.calls.push).toHaveLength(0)
  })

  it('일반 보안 알림(notice): 대상은 해시 키로 선점하고, 호스트가 준 문구로 전원에게 보낸다', async () => {
    const { alerter, calls } = setup()
    const r = await alerter.notice({ subject: 'staff-uuid-1', reason: 'pii_access', pushTitle: '[보안 경보] 고객정보 대량 열람', pushBody: '한 계정이 1시간에 고객 31명 열람', smsText: '문자 본문' })
    expect(r.sent).toBe(true)
    expect(String(calls.claimArgs[0].p_key)).toMatch(/^pii_access:[0-9a-f]{32}$/)
    expect(calls.claimArgs[0]).toMatchObject({ p_reason: 'pii_access', p_ip_masked: null })
    expect(JSON.stringify(calls.claimArgs)).not.toContain('staff-uuid-1')
    expect(calls.push[0].payload.title).toBe('[보안 경보] 고객정보 대량 열람')
    expect(calls.sms[0].text).toBe('문자 본문')
    const quiet = setup({ claim: [null] })
    expect((await quiet.alerter.notice({ subject: 's', reason: 'pii_access', pushTitle: 't', pushBody: 'b', smsText: 'x' })).sent).toBe(false)
    expect(quiet.calls.push).toHaveLength(0)
  })

  it('수신 현황: 인원·휴대폰 보유 수·문자 설정 여부', async () => {
    const { alerter } = setup({ smsConfigured: false })
    expect(await alerter.getStatus()).toMatchObject({ recipients: 3, withPhone: 2, smsConfigured: false, smsCapExceeded: false })
  })
})

describe('maskIp', () => {
  it('IPv4 는 마지막 구간, IPv6(/64 묶음)는 뒤 구간을 가린다', () => {
    expect(maskIp('203.0.113.77')).toBe('203.0.113.*')
    expect(maskIp('2001:db8:1:2::')).toBe('2001:db8:1:*')
    expect(maskIp('')).toBe('')
  })
})

describe('보안 경보 — 관제 작동 이상(guardDown)', () => {
  it('H1: DB 가 되면 일반 경보 경로(매니저 이상 전원)로 보내고 비상 번호는 쓰지 않는다', async () => {
    const { alerter, calls } = setup()
    const r = await alerter.guardDown('01099998888')
    expect(r.sent).toBe(true)
    expect(calls.claimArgs[0]).toMatchObject({ p_reason: 'guard_down' })
    expect(calls.sms.map((s) => s.phone)).not.toContain('01099998888')
  })
  it('H2: 설정·수신자를 읽지 못하면 비상 번호로 문자 1통(단문)', async () => {
    for (const o of [{ settingsError: true }, { recipientsError: true }] as Opts[]) {
      const { alerter, calls } = setup(o)
      const r = await alerter.guardDown('010-9999-8888')
      expect(r.sent).toBe(true)
      expect(calls.sms).toHaveLength(1)
      expect(calls.sms[0].phone).toBe('010-9999-8888')
      expect(smsByteLength(calls.sms[0].text)).toBeLessThanOrEqual(90)
      expect(calls.push).toHaveLength(0)
    }
  })
  it('H3: 같은 알림이 이미 나갔으면(재경보 간격) 비상 번호로도 보내지 않는다', async () => {
    const { alerter, calls } = setup({ claim: [null] })
    expect((await alerter.guardDown('01099998888')).sent).toBe(false)
    expect(calls.sms).toHaveLength(0)
  })
  it('H5: 긴급 경보를 꺼 두었어도(전체 끔·푸시와 문자 모두 끔) 비상 번호로는 보낸다 — 관제 고장은 스위치와 무관(Stephen 확정)', async () => {
    for (const settings of [{ alert_enabled: false }, { alert_push: false, alert_sms: false }]) {
      const { alerter, calls } = setup({ settings })
      expect((await alerter.guardDown('01099998888')).sent).toBe(true)
      expect(calls.sms).toEqual([{ phone: '01099998888', text: expect.stringContaining('보안 관제 작동 이상') }])
      expect(calls.push).toHaveLength(0)
      expect(calls.claimArgs).toHaveLength(0)
    }
  })
  it('H6: 수신자가 0명이거나 서버 키가 없으면 비상 번호를 쓰지 않는다', async () => {
    const a = setup({ recipients: [] })
    expect(await a.alerter.guardDown('01099998888')).toMatchObject({ sent: false, reason: 'no_recipients' })
    expect(a.calls.sms).toHaveLength(0)
    const b = setup({ noAdmin: true })
    expect(await b.alerter.guardDown('01099998888')).toMatchObject({ sent: false, reason: 'no_admin' })
    expect(b.calls.sms).toHaveLength(0)
  })
  it('H4: 비상 번호가 없거나 문자 설정이 없으면 보내지 않고, 문자 실패도 삼킨다', async () => {
    const a = setup({ settingsError: true })
    expect((await a.alerter.guardDown(undefined)).sent).toBe(false)
    const b = setup({ settingsError: true, smsConfigured: false })
    expect((await b.alerter.guardDown('01099998888')).sent).toBe(false)
    expect(b.calls.sms).toHaveLength(0)
    const c = setup({ settingsError: true, smsThrows: true })
    expect((await c.alerter.guardDown('01099998888')).sent).toBe(false)
  })
})
