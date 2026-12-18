import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * 비회원 첫 문의 우선 자동응답 (2026-12-07)
 *  · 비회원 + 관리자 미응대 + 스위치 ON + 지정 답변 존재 + 번호 미기재일 때만, 대화당 1회
 *  · 선점(guest_first_reply_sent_at IS NULL 조건부 갱신) 실패 시 보내지 않음, 저장 실패 시 선점 복구
 */

const push = vi.fn().mockResolvedValue(undefined)
vi.mock('$lib/server/push', () => ({ sendPushToUser: (...a: unknown[]) => push(...a) }))
vi.mock('$lib/server/cardMessage', () => ({ wrapAutoReply: vi.fn(async (_a: unknown, _t: string, c: string) => c) }))

const { sendGuestFirstReply, hasGuestOffHoursReply } = await import('$lib/server/guestFirstReply')

const CANNED = { id: 'c1', title: '연락처 안내', content: '휴대폰 번호를 남겨주세요.', image_url: null, cta_label: null, cta_url: null, content_blocks: null }

interface Opts {
  enabled?: boolean
  canned?: typeof CANNED | null
  texts?: string[]
  claimed?: boolean
  insertError?: boolean
  /** '비회원 영업시간 외 응답'으로 지정한 답변(없으면 null) */
  offCanned?: typeof CANNED | null
  lastAdminAt?: string
  offSentAt?: string | null
  lastAdminError?: boolean
}

function makeAdmin(o: Opts) {
  const inserts: Record<string, unknown>[] = []
  const sessionUpdates: Record<string, unknown>[] = []
  const filters: string[] = []
  const admin = {
    rpc: vi.fn().mockResolvedValue({ error: null }),
    from: vi.fn((table: string) => {
      let op: 'select' | 'insert' | 'update' = 'select'
      const chain: Record<string, unknown> = {}
      let flag = ''
      let sender = ''
      let columns = ''
      for (const m of ['order', 'limit']) chain[m] = vi.fn(() => chain)
      chain.is = vi.fn((col: string, v: unknown) => { filters.push(`${col}.is.${v}`); return chain })
      chain.select = vi.fn((c?: string) => { columns = c ?? ''; return chain })
      chain.eq = vi.fn((col: string, v: unknown) => { if (col.startsWith('guest_')) flag = col; if (col === 'sender_type') sender = String(v); if (col === 'pending_review') filters.push(`pending_review.eq.${v}`); return chain })
      chain.or = vi.fn((expr: string) => { filters.push(expr); return chain })
      chain.insert = vi.fn((row: Record<string, unknown>) => { op = 'insert'; inserts.push(row); return chain })
      chain.update = vi.fn((row: Record<string, unknown>) => { op = 'update'; sessionUpdates.push(row); return chain })
      const result = () => {
        if (table === 'auto_reply_settings') return { data: { enabled: o.enabled ?? true }, error: null }
        if (table === 'canned_responses') {
          if (flag === 'guest_off_hours_reply') return { data: o.offCanned ?? null, error: null }
          return { data: o.canned === undefined ? CANNED : o.canned, error: null }
        }
        if (table === 'chat_sessions') {
          if (columns === 'guest_off_hours_reply_sent_at') return { data: { guest_off_hours_reply_sent_at: o.offSentAt ?? null }, error: null }
          return { data: (o.claimed ?? true) ? [{ id: 's1' }] : [], error: null }
        }
        if (op === 'insert') return o.insertError ? { data: null, error: { message: 'x' } } : { data: { id: 'm1' }, error: null }
        if (sender === 'admin') return o.lastAdminError ? { data: null, error: { message: 'x' } } : { data: o.lastAdminAt ? { created_at: o.lastAdminAt } : null, error: null }
        return { data: (o.texts ?? ['보증금 있나요?']).map((content) => ({ content })), error: null }
      }
      chain.single = vi.fn(async () => result())
      chain.maybeSingle = vi.fn(async () => result())
      chain.then = (res: (v: unknown) => unknown) => Promise.resolve(result()).then(res)
      return chain
    }),
  }
  return { admin: admin as never, inserts, sessionUpdates, filters }
}

/** 한국 시각 2026-12-07 의 시:분 */
const kst = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 7, h - 9, m))
const INPUT = { sessionId: 's1', userId: 'u1', isAnonymous: true, adminId: null, now: kst(14) }
const OFF = { ...CANNED, id: 'c2', content: '영업시간이 아니에요. 번호를 남겨주시면 아침에 연락드릴게요.' }

describe('sendGuestFirstReply', () => {
  beforeEach(() => push.mockClear())

  it('비회원 첫 문의 → 지정 답변을 관리자 발신으로 1건 저장', async () => {
    const t = makeAdmin({})
    const r = await sendGuestFirstReply(t.admin, INPUT)
    expect(r?.cannedId).toBe('c1')
    expect(t.inserts).toHaveLength(1)
    expect(t.inserts[0]).toMatchObject({ session_id: 's1', sender_type: 'admin', content: CANNED.content, message_type: 'action_card' })
    // 연락처 입력칸 표식(2026-12-18) — 카드 요소가 없는 텍스트 답변도 입력칸을 위해 카드로 나간다
    expect(t.inserts[0]).toMatchObject({ action_payload: { type: 'canned_cta', button_label: '', action_url: null, canned_response_id: 'c1', collect_phone: true } })
    expect(push).toHaveBeenCalledOnce()
  })

  it.each([
    ['회원', { ...INPUT, isAnonymous: false }, {}],
    ['관리자가 응대한 대화', { ...INPUT, adminId: 'a1' }, {}],
    ['자동응답 스위치 꺼짐', INPUT, { enabled: false }],
    ['지정된 답변 없음', INPUT, { canned: null }],
    ['이미 휴대폰 번호를 남김', INPUT, { texts: ['010-1234-5678 로 연락주세요'] }],
    ['이미 한 번 보냄(선점 실패)', INPUT, { claimed: false }],
  ])('%s → 보내지 않음', async (_name, input, opts) => {
    const t = makeAdmin(opts)
    expect(await sendGuestFirstReply(t.admin, input)).toBeNull()
    expect(t.inserts).toHaveLength(0)
    expect(push).not.toHaveBeenCalled()
  })

  it('저장 실패 시 선점을 되돌려 다음 문의에서 다시 시도', async () => {
    const t = makeAdmin({ insertError: true })
    expect(await sendGuestFirstReply(t.admin, INPUT)).toBeNull()
    expect(t.sessionUpdates.at(-1)).toEqual({ guest_first_reply_sent_at: null })
  })
})

describe('비회원 영업시간 외 응답 (22:00~09:00 KST)', () => {
  beforeEach(() => push.mockClear())

  it.each([kst(22), kst(23, 59), kst(3), kst(8, 59)])('영업 외(%s)에는 영업 외 답변만 보낸다', async (now) => {
    const t = makeAdmin({ offCanned: OFF })
    const r = await sendGuestFirstReply(t.admin, { ...INPUT, now })
    expect(r).toMatchObject({ cannedId: 'c2', kind: 'off_hours' })
    expect(t.inserts).toHaveLength(1)
    expect(t.inserts[0]).toMatchObject({ sender_type: 'admin', content: OFF.content, message_type: 'action_card' })
    // 영업 외 답변도 연락처 입력칸 표식이 함께 나간다(2026-12-18)
    expect(t.inserts[0]).toMatchObject({ action_payload: { type: 'canned_cta', canned_response_id: 'c2', collect_phone: true } })
  })

  it('두 옵션을 한 카드에 함께 지정해도 영업 외에는 입력칸이 붙은 카드 1건만 나간다', async () => {
    const both = { ...CANNED, id: 'c3' }
    const t = makeAdmin({ canned: both, offCanned: both })
    const r = await sendGuestFirstReply(t.admin, { ...INPUT, now: kst(23) })
    expect(r).toMatchObject({ cannedId: 'c3', kind: 'off_hours' })
    expect(t.inserts).toHaveLength(1)
    expect(t.inserts[0]).toMatchObject({ message_type: 'action_card', action_payload: { collect_phone: true } })
  })

  it.each([kst(9), kst(14), kst(21, 59)])('영업 중(%s)에는 첫 문의 답변을 보낸다', async (now) => {
    const r = await sendGuestFirstReply(makeAdmin({ offCanned: OFF }).admin, { ...INPUT, now })
    expect(r).toMatchObject({ cannedId: 'c1', kind: 'first' })
  })

  it('영업 외라도 지정이 없으면 첫 문의 답변', async () => {
    const r = await sendGuestFirstReply(makeAdmin({}).admin, { ...INPUT, now: kst(23) })
    expect(r).toMatchObject({ cannedId: 'c1', kind: 'first' })
  })

  it.each([
    [kst(23), '2026-12-07T13:00:00.000Z'],
    [kst(3), '2026-12-06T13:00:00.000Z'],
  ])('하룻밤 1회 — %s 의 기준 시각은 직전 22:00', async (now, since) => {
    const t = makeAdmin({ offCanned: OFF })
    await sendGuestFirstReply(t.admin, { ...INPUT, now })
    expect(t.filters).toContain(`guest_off_hours_reply_sent_at.is.null,guest_off_hours_reply_sent_at.lt.${since}`)
  })

  it('첫 문의는 아직 보낸 적 없는 대화만 선점하고, 검토 대기 답변은 쓰지 않는다', async () => {
    const t = makeAdmin({})
    await sendGuestFirstReply(t.admin, INPUT)
    expect(t.filters).toContain('guest_first_reply_sent_at.is.null')
    expect(t.filters).toContain('pending_review.eq.false')
  })

  it('관리자 응대 확인에 실패하면 끼어들지 않는다', async () => {
    const t = makeAdmin({ offCanned: OFF, lastAdminError: true })
    expect(await sendGuestFirstReply(t.admin, { ...INPUT, adminId: 'a1', now: kst(23) })).toBeNull()
    expect(t.inserts).toHaveLength(0)
  })

  it('이 밤에 이미 보냈으면 아무것도 보내지 않는다(첫 문의 답변도)', async () => {
    const t = makeAdmin({ offCanned: OFF, claimed: false })
    expect(await sendGuestFirstReply(t.admin, { ...INPUT, now: kst(23) })).toBeNull()
    expect(t.inserts).toHaveLength(0)
  })

  it.each([
    ['회원', { isAnonymous: false }, {}],
    ['관리자가 10분 안에 응대', { adminId: 'a1' }, { lastAdminAt: kst(22, 55).toISOString() }],
    ['이미 번호를 남김', {}, { texts: ['01012345678'] }],
    ['자동응답 스위치 꺼짐', {}, { enabled: false }],
  ])('%s → 보내지 않음', async (_n, patch, opts) => {
    const t = makeAdmin({ offCanned: OFF, ...opts })
    expect(await sendGuestFirstReply(t.admin, { ...INPUT, now: kst(23), ...patch })).toBeNull()
    expect(t.inserts).toHaveLength(0)
  })

  it('예전에 응대한 대화는 다음 밤에 다시 보낸다', async () => {
    const t = makeAdmin({ offCanned: OFF, lastAdminAt: kst(15).toISOString() })
    expect(await sendGuestFirstReply(t.admin, { ...INPUT, adminId: 'a1', now: kst(23) })).toMatchObject({ kind: 'off_hours' })
  })

  it('저장 실패 시 선점을 되돌린다', async () => {
    const t = makeAdmin({ offCanned: OFF, insertError: true })
    expect(await sendGuestFirstReply(t.admin, { ...INPUT, now: kst(23) })).toBeNull()
    expect(t.sessionUpdates.at(-1)).toEqual({ guest_off_hours_reply_sent_at: null })
  })

  it.each([
    ['이 밤에 보냄', kst(22, 10).toISOString(), kst(23), true],
    ['지난밤에 보냄', kst(3).toISOString(), kst(23), false],
    ['보낸 적 없음', null, kst(23), false],
    ['영업 중', kst(3).toISOString(), kst(14), false],
  ])('응대시간 안내 생략 판정: %s', async (_n, offSentAt, now, expected) => {
    expect(await hasGuestOffHoursReply(makeAdmin({ offSentAt }).admin, 's1', now)).toBe(expected)
  })
})
