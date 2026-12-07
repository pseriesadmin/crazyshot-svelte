import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'

/**
 * 상담 답변 문자 보내기 (2026-12-07)
 *  · 관리자가 쓴 글(텍스트·빠른답변 카드)만, 첨부·시스템 카드·삭제·고객 발신은 불가
 *  · 번호: 회원=등록 번호, 비회원=대화에 남긴 번호 / 화면에서 확인한 번호와 다르면 거절
 *  · 메시지당 1회(DB 고유 제약), 발송 실패는 failed 로 남겨 다시 보낼 수 있다
 */

const env: Record<string, string> = {}
vi.mock('$env/dynamic/private', () => ({ env }))
let isDev = false
vi.mock('$app/environment', () => ({ get dev() { return isDev } }))
const sendSms = vi.fn()
vi.mock('$lib/server/sms', () => ({ sendSms: (...a: unknown[]) => sendSms(...a) }))

const { sendChatReplySms, getChatSmsTarget } = await import('$lib/server/chatSms')
const { isChatSmsEligible } = await import('$lib/utils/chatSmsEligible')

const base = { sender_type: 'admin', message_type: 'text', content: '네, 가능합니다.', action_payload: null, deleted_at: null }

describe('isChatSmsEligible', () => {
  it('관리자 텍스트·빠른답변 카드는 가능', () => {
    expect(isChatSmsEligible(base)).toBe(true)
    expect(isChatSmsEligible({ ...base, message_type: 'action_card', action_payload: { type: 'canned_cta' } })).toBe(true)
  })
  it.each([
    ['고객 발신', { sender_type: 'user' }],
    ['AI 안내', { sender_type: 'ai' }],
    ['삭제됨', { deleted_at: '2026-12-07T00:00:00Z' }],
    ['빈 글', { content: '  ' }],
    ['첨부파일', { content: 'a.pdf\nhttps://x.supabase.co/storage/v1/object/public/chat-attachments/a.pdf' }],
    ['계약 카드', { message_type: 'action_card', action_payload: { type: 'contract_link' } }],
    ['이미지', { message_type: 'image' }],
  ])('%s → 불가', (_n, patch) => {
    expect(isChatSmsEligible({ ...base, ...patch })).toBe(false)
  })
})

interface Opts {
  message?: Record<string, unknown> | null
  profile?: { phone: string | null; withdrawal_status?: string } | null
  texts?: string[]
  insertError?: { code: string; message: string }
  anonymous?: boolean
  /** 최근 24시간 발송 수(방금 넣은 행 포함) */
  adminCount?: number
  customerCount?: number
  numberCount?: number
  totalCount?: number
  countError?: boolean
}

function makeAdmin(o: Opts) {
  const logs: Record<string, unknown>[] = []
  const updates: Record<string, unknown>[] = []
  /** 발송 기록 표에 건 호출 순서·조건(한도 설계 확인용) */
  const calls: string[] = []
  const admin = {
    auth: {
      admin: {
        // 따로 지정하지 않으면: 프로필이 없으면 비회원(익명), 있으면 회원
        getUserById: vi.fn(async () => ({ data: { user: { is_anonymous: o.anonymous ?? !o.profile } }, error: null })),
      },
    },
    from: vi.fn((table: string) => {
      let op: 'select' | 'insert' | 'update' = 'select'
      let single = false
      let by = ''
      const chain: Record<string, unknown> = {}
      for (const m of ['select', 'order', 'limit']) chain[m] = vi.fn(() => chain)
      chain.in = vi.fn((col: string, values: string[]) => { calls.push(`in:${col}:${values.join(',')}`); return chain })
      chain.gte = vi.fn((col: string, value: string) => { calls.push(`gte:${col}:${Math.round((Date.now() - Date.parse(value)) / 3_600_000)}h`); return chain })
      chain.eq = vi.fn((col: string, value: string) => {
        if (col === 'admin_id' || col === 'user_id' || col === 'phone_hash') { by = col; calls.push(`eq:${col}:${value}`) }
        return chain
      })
      chain.insert = vi.fn((row: Record<string, unknown>) => { op = 'insert'; calls.push('insert'); logs.push(row); return chain })
      chain.update = vi.fn((row: Record<string, unknown>) => { op = 'update'; updates.push(row); return chain })
      const result = () => {
        if (table === 'chat_sms_logs') {
          if (op === 'insert') return o.insertError ? { data: null, error: o.insertError } : { data: { id: 7 }, error: null }
          if (op === 'select') {
            if (o.countError) return { count: null, error: { message: 'boom' } }
            const counts: Record<string, number | undefined> = { admin_id: o.adminCount, user_id: o.customerCount, phone_hash: o.numberCount, '': o.totalCount }
            return { count: counts[by] ?? 1, error: null }
          }
          return { data: null, error: null }
        }
        if (table === 'user_profiles') return { data: o.profile === undefined ? null : o.profile, error: null }
        if (single) return { data: o.message === undefined ? { ...base, session_id: 's1', chat_sessions: { user_id: 'u1' } } : o.message, error: null }
        return { data: (o.texts ?? ['010-1234-5678 로 답 주세요']).map((content) => ({ content })), error: null }
      }
      chain.single = vi.fn(async () => result())
      chain.maybeSingle = vi.fn(async () => { single = true; return result() })
      chain.then = (res: (v: unknown) => unknown) => Promise.resolve(result()).then(res)
      return chain
    }),
  }
  return { admin: admin as never, logs, updates, calls }
}

const INPUT = { messageId: 'm1', adminId: 'a1', confirmPhone: '01012345678' }

describe('getChatSmsTarget', () => {
  it('비회원은 대화에 남긴 번호', async () => {
    expect(await getChatSmsTarget(makeAdmin({}).admin, 'm1')).toMatchObject({ ok: true, phone: '01012345678' })
  })
  it('회원은 등록 번호(대화에 적은 번호보다 우선)', async () => {
    const t = makeAdmin({ profile: { phone: '010-9999-0000' } })
    expect(await getChatSmsTarget(t.admin, 'm1')).toMatchObject({ ok: true, phone: '01099990000' })
  })
  it('비회원은 빈 프로필이 있어도 대화에 남긴 번호', async () => {
    const t = makeAdmin({ anonymous: true, profile: { phone: null } })
    expect(await getChatSmsTarget(t.admin, 'm1')).toMatchObject({ ok: true, phone: '01012345678' })
  })
  it('회원은 등록 번호가 없으면 대화에 적은 번호로 보내지 않는다', async () => {
    const t = makeAdmin({ anonymous: false, profile: null })
    expect(await getChatSmsTarget(t.admin, 'm1')).toMatchObject({ ok: false, status: 422 })
  })
  it('비회원은 번호를 고칠 수 있고, 대화에 번호가 없으면 빈 칸으로 연다', async () => {
    expect(await getChatSmsTarget(makeAdmin({ texts: ['안녕하세요'] }).admin, 'm1')).toMatchObject({ ok: true, phone: '', editable: true })
  })
  it('회원 번호는 고칠 수 없다', async () => {
    const t = makeAdmin({ profile: { phone: '010-9999-0000' } })
    expect(await getChatSmsTarget(t.admin, 'm1')).toMatchObject({ editable: false })
  })
  it('탈퇴 신청 회원은 거절', async () => {
    const t = makeAdmin({ profile: { phone: '01099990000', withdrawal_status: 'requested' } })
    expect(await getChatSmsTarget(t.admin, 'm1')).toMatchObject({ ok: false, status: 422 })
  })
  it('없는 메시지는 404', async () => {
    expect(await getChatSmsTarget(makeAdmin({ message: null }).admin, 'm1')).toMatchObject({ ok: false, status: 404 })
  })
})

describe('sendChatReplySms', () => {
  beforeEach(() => {
    isDev = false
    Object.assign(env, { SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SMS_SENDER_PHONE: '0200000000', SUPABASE_SERVICE_ROLE_KEY: 'server-key' })
    sendSms.mockReset().mockResolvedValue(undefined)
  })

  it('접두어를 붙여 발송하고 sent 로 기록(번호는 가려 저장)', async () => {
    const t = makeAdmin({})
    expect(await sendChatReplySms(t.admin, INPUT)).toEqual({ ok: true })
    expect(sendSms).toHaveBeenCalledWith('01012345678', '[크레이지샷] 네, 가능합니다.\nhttps://crazyshot.kr/?chat=open')
    expect(t.logs[0]).toMatchObject({ message_id: 'm1', admin_id: 'a1', status: 'pending', phone_masked: '*******5678' })
    expect(t.updates.at(-1)).toMatchObject({ status: 'sent' })
  })
  it('회원: 확인한 번호와 다르면 발송하지 않음', async () => {
    const t = makeAdmin({ profile: { phone: '010-9999-0000' } })
    const r = await sendChatReplySms(t.admin, { ...INPUT, confirmPhone: '01000000000' })
    expect(r).toMatchObject({ ok: false, status: 409 })
    expect(sendSms).not.toHaveBeenCalled()
  })
  it.each(['010-5555-6666', '+82 10-5555-6666', '01055556666'])('비회원: 직접 넣은 번호(%s)로 발송', async (typed) => {
    const t = makeAdmin({ texts: ['안녕하세요'] })
    expect(await sendChatReplySms(t.admin, { ...INPUT, confirmPhone: typed })).toEqual({ ok: true })
    expect(sendSms).toHaveBeenCalledWith('01055556666', expect.any(String))
    expect(t.logs[0]).toMatchObject({ phone_masked: '*******6666' })
  })
  it.each(['', '1234', '02-123-4567', '010-5555-6666, 010-7777-8888', '99 010-5555-6666', '번호 010-5555-6666'])('비회원: 휴대폰 번호가 아니면(%s) 발송하지 않음', async (typed) => {
    const t = makeAdmin({})
    expect(await sendChatReplySms(t.admin, { ...INPUT, confirmPhone: typed })).toMatchObject({ ok: false, status: 400 })
    expect(sendSms).not.toHaveBeenCalled()
    expect(t.logs).toHaveLength(0)
  })
  it('이미 보낸 메시지(고유 제약)는 다시 발송하지 않음', async () => {
    const t = makeAdmin({ insertError: { code: '23505', message: 'dup' } })
    expect(await sendChatReplySms(t.admin, INPUT)).toMatchObject({ ok: false, status: 409 })
    expect(sendSms).not.toHaveBeenCalled()
  })
  it('발송 실패는 failed 로 남기고 오류 문구의 번호를 가린다', async () => {
    sendSms.mockRejectedValue(new Error('fail 01012345678'))
    const t = makeAdmin({})
    expect(await sendChatReplySms(t.admin, INPUT)).toMatchObject({ ok: false, status: 502 })
    expect(t.updates.at(-1)).toMatchObject({ status: 'failed' })
    expect(String(t.updates.at(-1)?.error_message)).not.toContain('01012345678')
  })
  it('발송 설정이 없으면 보낸 것으로 기록하지 않음', async () => {
    env.SOLAPI_API_KEY = ''
    const t = makeAdmin({})
    expect(await sendChatReplySms(t.admin, INPUT)).toMatchObject({ ok: false, status: 503 })
    expect(t.logs).toHaveLength(0)
  })
  it('개발 환경에서는 실제 발송·기록 없음', async () => {
    isDev = true
    const t = makeAdmin({})
    expect(await sendChatReplySms(t.admin, INPUT)).toMatchObject({ ok: false, status: 503 })
    expect(sendSms).not.toHaveBeenCalled()
    expect(t.logs).toHaveLength(0)
  })
  it('하루 한도의 마지막 건(직원 50·고객 5·받는 번호 5·전체 200)까지는 발송', async () => {
    const t = makeAdmin({ adminCount: 50, customerCount: 5, numberCount: 5, totalCount: 200 })
    expect(await sendChatReplySms(t.admin, INPUT)).toEqual({ ok: true })
    expect(sendSms).toHaveBeenCalledTimes(1)
  })
  it.each([
    ['직원 1명당 50건', { adminCount: 51 }],
    ['고객 1명당 5건', { customerCount: 6 }],
    ['받는 번호 1개당 5건(대화·직원이 달라도)', { numberCount: 6 }],
    ['전체 200건', { totalCount: 201 }],
  ])('%s 초과는 발송하지 않고 기록을 failed 로 돌린다', async (_n, counts) => {
    const t = makeAdmin(counts)
    expect(await sendChatReplySms(t.admin, INPUT)).toMatchObject({ ok: false, status: 429 })
    expect(sendSms).not.toHaveBeenCalled()
    expect(t.updates.at(-1)).toMatchObject({ status: 'failed' })
  })
  it('기록을 먼저 남긴 뒤, 최근 24시간의 발송 중·발송됨만 센다', async () => {
    const t = makeAdmin({})
    await sendChatReplySms(t.admin, INPUT)
    expect(t.calls[0]).toBe('insert')
    expect(t.calls.filter((c) => c === 'in:status:pending,sent')).toHaveLength(4)
    expect(t.calls.filter((c) => c === 'gte:created_at:24h')).toHaveLength(4)
  })
  it('보낸 내용과 받는 번호 식별값을 기록한다(번호 원문은 남기지 않음)', async () => {
    const t = makeAdmin({})
    await sendChatReplySms(t.admin, INPUT)
    expect(t.logs[0]).toMatchObject({ body: sendSms.mock.calls[0][1], phone_hash: expect.stringMatching(/^[0-9a-f]{64}$/) })
    expect(JSON.stringify(t.logs[0])).not.toContain('01012345678')
  })
  it('한도는 이 직원·이 고객·이번 받는 번호의 값으로 센다', async () => {
    const t = makeAdmin({})
    await sendChatReplySms(t.admin, INPUT)
    expect(t.calls).toEqual(expect.arrayContaining(['eq:admin_id:a1', 'eq:user_id:u1', `eq:phone_hash:${t.logs[0].phone_hash}`]))
  })
  it('번호 식별값은 서버 비밀키 없이는 만들 수 없다(대입으로 번호를 알아낼 수 없게)', async () => {
    const a = makeAdmin({})
    await sendChatReplySms(a.admin, INPUT)
    expect(a.logs[0].phone_hash).not.toBe(createHash('sha256').update('chat-sms:01012345678').digest('hex'))
    env.SUPABASE_SERVICE_ROLE_KEY = 'other-key'
    const b = makeAdmin({})
    await sendChatReplySms(b.admin, INPUT)
    expect(b.logs[0].phone_hash).not.toBe(a.logs[0].phone_hash)
  })
  it('서버 비밀키가 없으면 보내지 않는다', async () => {
    env.SUPABASE_SERVICE_ROLE_KEY = ''
    const t = makeAdmin({})
    expect(await sendChatReplySms(t.admin, INPUT)).toMatchObject({ ok: false, status: 503 })
    expect(sendSms).not.toHaveBeenCalled()
    expect(t.logs).toHaveLength(0)
  })
  it('같은 번호는 입력 형식이 달라도 식별값이 같다', async () => {
    const hashOf = async (typed: string) => {
      const t = makeAdmin({ texts: ['안녕하세요'] })
      await sendChatReplySms(t.admin, { ...INPUT, confirmPhone: typed })
      return t.logs[0].phone_hash
    }
    expect(await hashOf('+82 10-5555-6666')).toBe(await hashOf('01055556666'))
    expect(await hashOf('010-5555-6667')).not.toBe(await hashOf('01055556666'))
  })
  it('대화를 완전 삭제해도 발송 기록은 남는다(한도 초기화 방지)', () => {
    const dir = 'supabase/migrations'
    const sql = readdirSync(dir).filter((f) => f.includes('chat_sms_logs')).sort().map((f) => readFileSync(`${dir}/${f}`, 'utf8')).join('\n')
    const lastRule = [...sql.matchAll(/REFERENCES public\.chat_messages\(id\) ON DELETE (CASCADE|SET NULL)/g)].at(-1)?.[1]
    expect(lastRule).toBe('SET NULL')
  })
  it('발송 수를 확인하지 못하면 보내지 않는다', async () => {
    const t = makeAdmin({ countError: true })
    expect(await sendChatReplySms(t.admin, INPUT)).toMatchObject({ ok: false, status: 500 })
    expect(sendSms).not.toHaveBeenCalled()
    expect(t.updates.at(-1)).toMatchObject({ status: 'failed' })
  })
  it('문자 한도를 넘는 긴 글은 거절', async () => {
    const t = makeAdmin({ message: { ...base, content: '가'.repeat(1000), session_id: 's1', chat_sessions: { user_id: 'u1' } } })
    expect(await sendChatReplySms(t.admin, INPUT)).toMatchObject({ ok: false, status: 400 })
    expect(sendSms).not.toHaveBeenCalled()
  })
})
