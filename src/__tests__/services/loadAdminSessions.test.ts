import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('$lib/services/supabase', () => ({ supabase: {} }))

import { loadAdminSessions } from '$lib/services/chatService'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('loadAdminSessions — 네트워크 실패 처리', () => {
  it('요청이 아예 실패해도 예외를 던지지 않고 error 를 돌려준다', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    await expect(loadAdminSessions()).resolves.toEqual({ sessions: [], error: 'Network error' })
  })

  it('서버가 오류 응답을 주면 그 메시지를 돌려준다', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, json: async () => ({ error: '권한 없음' }) }))
    await expect(loadAdminSessions()).resolves.toEqual({ sessions: [], error: '권한 없음' })
  })

  it('정상 응답이면 세션 목록을 돌려준다', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ sessions: [{ id: 's1' }] }) }))
    await expect(loadAdminSessions()).resolves.toEqual({ sessions: [{ id: 's1' }], error: null })
  })
})
