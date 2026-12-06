/**
 * returnNoticeProductLabel.test.ts — 묶음 안내 상품명 표기 '대표 상품명 외 N개 상품'이 모든 채널에 같이 나간다 (2026-11-12, Stephen 지시)
 *  - return-notice 크론: 채팅카드 본문(p_content)·푸시/문자 허브(productNameOverride) 모두 같은 표기
 *  - return-remind 크론: 채팅카드 RPC(p_product_label)·푸시/문자 허브(productNameOverride) 모두 같은 표기
 *  - 단일 상품(표기에 '외'가 없음)도 그대로 전달된다
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = []
let noticeQueue: Array<Array<Record<string, unknown>>> = []
let remindQueue: Array<Array<Record<string, unknown>>> = []
let registerQueue: Array<Array<Record<string, unknown>>> = []
// cms_settings['return_remind_timer'] 저장값 — undefined 면 행 없음(기본 09:00)
let remindTimerValue: unknown = undefined
const pushMock = vi.fn(async (..._a: unknown[]): Promise<undefined> => undefined)

vi.mock('$env/dynamic/private', () => ({ env: { CRON_SECRET: 's3cret', SUPABASE_SERVICE_ROLE_KEY: 'k' } }))
vi.mock('$lib/env/supabasePublic', () => ({ getSupabaseUrl: () => 'http://localhost' }))
vi.mock('$lib/server/push', () => ({
  CUSTOMER_LIFECYCLE_PUSH_COPY: { return_notice_locker: { title: 't', body: (n: string) => `${n} 반납 안내` }, return_notice_courier: { title: 't', body: (n: string) => `${n} 택배 안내` }, return_registration: { title: 't', body: (n: string) => `${n} 등록 요청` } },
  sendPushToAdmins: vi.fn(async () => undefined),
  sendReservationLifecyclePush: (...a: unknown[]) => pushMock(...(a as [])),
}))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: remindTimerValue === undefined ? null : { value: remindTimerValue }, error: null }) }) }),
    }),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args })
      if (fn === 'claim_return_notice_targets') return { data: noticeQueue.shift() ?? [], error: null }
      if (fn === 'claim_return_register_before_targets') return { data: registerQueue.shift() ?? [], error: null }
      if (fn === 'get_return_remind_before_targets') return { data: remindQueue.shift() ?? [], error: null }
      if (fn === 'send_return_notice_card') return { data: { ok: true }, error: null }
      return { data: null, error: null }
    },
  }),
}))

import { GET as noticeGET } from '../../routes/api/cron/return-notice/+server'
import { GET as remindGET } from '../../routes/api/cron/return-remind/+server'

const req = (): never => ({ request: new Request('http://x', { headers: { authorization: 'Bearer s3cret' } }) }) as never

beforeEach(() => {
  rpcCalls.length = 0
  noticeQueue = []
  remindQueue = []
  registerQueue = []
  remindTimerValue = undefined
  pushMock.mockClear()
})

describe('return-notice 크론 — 묶음 표기', () => {
  it('N1 카드 본문과 푸시·문자 허브가 같은 "A 외 2개 상품" 표기를 쓴다', async () => {
    noticeQueue = [[{ reservation_id: 7, user_id: 'u', stage: 'locker_2h', return_method: 'visit', product_name: 'A 외 2개 상품', return_at: '2026-11-12T09:00:00Z' }]]
    await noticeGET(req())
    const card = rpcCalls.find((c) => c.fn === 'send_return_notice_card')
    expect(String(card?.args.p_content)).toContain('A 외 2개 상품')
    expect(pushMock).toHaveBeenCalledTimes(1)
    expect(pushMock.mock.calls[0][2]).toBe('return_notice_locker')
    expect(pushMock.mock.calls[0][3]).toEqual({ productNameOverride: 'A 외 2개 상품' })
  })

  it('N2 단일 상품은 상품명만 그대로 전달', async () => {
    noticeQueue = [[{ reservation_id: 8, user_id: 'u', stage: 'locker_2h', return_method: 'visit', product_name: 'B', return_at: '2026-11-12T09:00:00Z' }]]
    await noticeGET(req())
    expect(pushMock.mock.calls[0][3]).toEqual({ productNameOverride: 'B' })
  })
})

describe('return-notice 크론 — 택배 안내 발송 시각(Migration #884)', () => {
  const courierArg = (): unknown => rpcCalls.find((c) => c.fn === 'claim_return_notice_targets')?.args.p_courier_minutes
  it('C1 저장값이 없으면 540분(09:00)', async () => {
    await noticeGET(req())
    expect(courierArg()).toBe(540)
  })
  it('C2 CMS 지정 시각(11:20 = 680분)을 넘긴다', async () => {
    remindTimerValue = { time: '11:20' }
    await noticeGET(req())
    expect(courierArg()).toBe(680)
  })
  it('C3 없음이면 null 을 넘겨 택배 안내만 끈다', async () => {
    remindTimerValue = { time: null }
    await noticeGET(req())
    expect(courierArg()).toBeNull()
  })
})

describe('return-notice 크론 — 퀵·무인보관함 안내 발송 시점(Migration #888)', () => {
  const arg = (k: string): unknown => rpcCalls.find((c) => c.fn === 'claim_return_notice_targets')?.args[k]
  it('Q1 저장값이 없으면 퀵 180분·무인보관함 60분(기존 동작)', async () => {
    await noticeGET(req())
    expect(arg('p_quick_minutes')).toBe(180)
    expect(arg('p_locker_minutes')).toBe(60)
  })
  it('Q2 CMS 지정값을 넘긴다', async () => {
    remindTimerValue = { quick: 300, locker: 120 }
    await noticeGET(req())
    expect(arg('p_quick_minutes')).toBe(300)
    expect(arg('p_locker_minutes')).toBe(120)
  })
  it('Q3 없음이면 null 을 넘겨 그 안내만 끈다', async () => {
    remindTimerValue = { quick: null, locker: null }
    await noticeGET(req())
    expect(arg('p_quick_minutes')).toBeNull()
    expect(arg('p_locker_minutes')).toBeNull()
  })
})

describe('return-notice 크론 — 택배 안내는 버튼 없는 사전 안내 · 배송 반납 등록요청(Migration #885)', () => {
  it('K1 택배 안내 카드는 버튼·링크 없이 나간다', async () => {
    noticeQueue = [[{ reservation_id: 11, user_id: 'u', stage: 'courier', return_method: 'epost', product_name: 'C', return_at: '2026-12-06T09:00:00Z' }]]
    await noticeGET(req())
    const card = rpcCalls.find((c) => c.fn === 'send_return_notice_card')
    expect(card?.args.p_button_label).toBe('')
    expect(card?.args.p_action_url).toBe('')
  })
  it('K2 배송 반납 등록요청(reg_courier)은 등록 버튼·링크가 붙는다', async () => {
    remindTimerValue = { courier: 240 }
    noticeQueue = [[]]
    registerQueue = [[{ reservation_id: 12, user_id: 'u', stage: 'reg_courier', return_method: 'epost', product_name: 'D', return_at: '2026-12-06T09:00:00Z' }]]
    await noticeGET(req())
    const reg = rpcCalls.find((c) => c.fn === 'claim_return_register_before_targets')
    expect(reg?.args.p_courier_minutes).toBe(240)
    const card = rpcCalls.find((c) => c.fn === 'send_return_notice_card')
    expect(card?.args.p_button_label).toBe('반납정보 등록')
    expect(card?.args.p_action_url).toBe('/account/rental/12/return-submit')
    expect(card?.args.p_notify_type).toBe('return_registration')
  })
})

describe('return-remind 크론 — 묶음 표기', () => {
  it('R1 채팅카드 RPC 와 푸시·문자 허브가 같은 "A 외 1개 상품" 표기를 쓴다', async () => {
    remindQueue = [[{ reservation_id: 9, user_id: 'u', phone: '010', product_name: 'A 외 1개 상품' }]]
    await remindGET(req())
    const card = rpcCalls.find((c) => c.fn === 'send_rental_chat_notification')
    expect(card?.args.p_notify_type).toBe('return_remind')
    expect(card?.args.p_product_label).toBe('A 외 1개 상품')
    expect(pushMock.mock.calls[0][2]).toBe('return_remind')
    expect(pushMock.mock.calls[0][3]).toEqual({ productNameOverride: 'A 외 1개 상품' })
  })
  it('R2 저장값이 없으면 반납 일시 03:00 전(180분)으로 대상 조회', async () => {
    await remindGET(req())
    expect(rpcCalls.find((c) => c.fn === 'get_return_remind_before_targets')?.args.p_minutes).toBe(180)
  })

  it('R3 CMS 에서 지정한 시간(05:00 전 = 300분)으로 대상 조회', async () => {
    remindTimerValue = { minutes: 300 }
    await remindGET(req())
    expect(rpcCalls.find((c) => c.fn === 'get_return_remind_before_targets')?.args.p_minutes).toBe(300)
  })

  it('R4 없음으로 저장하면 대상 조회·발송 모두 하지 않는다', async () => {
    remindTimerValue = { minutes: null }
    remindQueue = [[{ reservation_id: 9, user_id: 'u', phone: '010', product_name: 'A' }]]
    await remindGET(req())
    expect(rpcCalls.find((c) => c.fn === 'get_return_remind_before_targets')).toBeUndefined()
    expect(pushMock).not.toHaveBeenCalled()
  })
})
