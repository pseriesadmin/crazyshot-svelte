/**
 * PUT /api/chat/return-method/[id] — 반납 방법만 바꾸는 서버 전용 함수를 쓴다.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const state = {
  reservation: { status: 'confirmed', user_id: 'user-1' } as { status: string; user_id: string } | null,
  rpcError: null as { message: string } | null,
}
const adminRpc = vi.fn(async (_fn: string, _args: Record<string, unknown>) => ({ data: null, error: state.rpcError }))
const userRpc = vi.fn(async () => ({ data: null, error: null }))

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ rpc: adminRpc }) }))

import { PUT } from '../../routes/api/chat/return-method/[id]/+server'

function call(returnMethod = 'visit') {
  const builder: Record<string, unknown> = {}
  builder.select = () => builder
  builder.eq = () => builder
  builder.maybeSingle = async () => ({ data: state.reservation, error: null })
  return PUT({
    params: { id: '10' },
    locals: {
      safeGetSession: async () => ({ session: { user: { id: 'user-1' } } }),
      supabase: { from: () => builder, rpc: userRpc },
    },
    request: new Request('http://localhost/api/chat/return-method/10', {
      method: 'PUT',
      body: JSON.stringify({ return_method: returnMethod }),
    }),
  } as unknown as Parameters<typeof PUT>[0])
}

const statusOfFailure = async (run: () => unknown): Promise<number | undefined> => {
  try {
    await run()
  } catch (e) {
    return (e as { status?: number }).status
  }
  return undefined
}

beforeEach(() => {
  state.reservation = { status: 'confirmed', user_id: 'user-1' }
  state.rpcError = null
  adminRpc.mockClear()
  userRpc.mockClear()
})

describe('[TDD] 채팅 반납 방법 변경', () => {
  it('CRM-1: 로그인한 본인 id 로 반납 방법만 넘기고, 고객 세션 함수는 부르지 않는다', async () => {
    const res = await call('visit')
    expect(res.status).toBe(200)
    expect(adminRpc).toHaveBeenCalledWith('change_reservation_return_method', {
      p_user_id: 'user-1', p_reservation_id: 10, p_return_method: 'visit',
    })
    expect(userRpc).not.toHaveBeenCalled()
  })

  it('CRM-2: 남의 예약은 403 이고 아무것도 바꾸지 않는다', async () => {
    state.reservation = { status: 'confirmed', user_id: 'other' }
    expect(await statusOfFailure(() => call())).toBe(403)
    expect(adminRpc).not.toHaveBeenCalled()
  })

  it('CRM-3: DB 가 잠금 상태로 거절하면 409', async () => {
    state.rpcError = { message: 'RETURN_METHOD_LOCKED: 반납 방법을 변경할 수 없는 상태입니다.' }
    expect(await statusOfFailure(() => call())).toBe(409)
  })

  it('CRM-5: 계약·결제 뒤의 배송 반납 변경 거절은 409 와 상담채팅 안내', async () => {
    state.rpcError = { message: 'RETURN_DELIVERY_LOCKED: 배송 반납으로 바꿀 수 없습니다.' }
    let failure: { status?: number; body?: { message?: string } } = {}
    try {
      await call('crazydelivery')
    } catch (e) {
      failure = e as typeof failure
    }
    expect(failure.status).toBe(409)
    expect(failure.body?.message).toContain('상담채팅')
  })

  it('CRM-6: 처리 중 예약이 바뀌면 409 로 다시 시도를 안내한다', async () => {
    state.rpcError = { message: 'ORDER_CHANGED: 예약 내용이 방금 바뀌었습니다.' }
    expect(await statusOfFailure(() => call('crazydelivery'))).toBe(409)
  })

  it('CRM-4: 그 밖의 DB 오류는 500', async () => {
    state.rpcError = { message: 'boom' }
    expect(await statusOfFailure(() => call())).toBe(500)
  })
})
