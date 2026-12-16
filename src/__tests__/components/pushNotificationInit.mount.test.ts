// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, unmount, flushSync } from 'svelte'

/**
 * 푸시 기기 등록(PushNotificationInit) — 2026-12-16 보안 경보 푸시가 "등록 기기 없음"으로 빠진 문제.
 * 서버가 기기 등록을 끈 뒤에도 브라우저가 "이미 등록함"으로 기억해 다시 등록하지 않으면 로그아웃 전까지 복구되지 않는다.
 */
const rpc = vi.hoisted(() => vi.fn(async () => ({ data: { ok: true }, error: null })))
const disposed = vi.hoisted(() => ({ count: 0, listening: 0 }))

vi.mock('$lib/services/supabase', () => ({ supabase: { rpc } }))
vi.mock('$lib/stores/auth', async () => {
  const { writable } = await import('svelte/store')
  return { authState: writable({ user: null }) }
})
vi.mock('$app/navigation', () => ({ goto: vi.fn() }))
vi.mock('$lib/utils/toast', () => ({ csToast: { info: vi.fn() } }))
vi.mock('firebase/app', () => ({ initializeApp: () => ({}) }))
vi.mock('firebase/messaging', () => ({
  getMessaging: () => ({}),
  getToken: async () => 'device-token',
  isSupported: async () => true,
  onMessage: () => {
    disposed.listening += 1
    return () => {
      disposed.listening -= 1
      disposed.count += 1
    }
  },
}))

import PushNotificationInit from '$lib/components/common/PushNotificationInit.svelte'
import { authState } from '$lib/stores/auth'
import { PUSH_TOKEN_STORAGE_KEY } from '$lib/utils/push'

const setUser = (id: string | null) => {
  ;(authState as unknown as { set: (v: unknown) => void }).set({ user: id ? { id } : null })
  flushSync()
}
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 5))
  flushSync()
}
const registerCalls = () => rpc.mock.calls.filter((c) => (c as unknown[])[0] === 'register_push_token').length

let app: ReturnType<typeof mount> | null = null

beforeEach(() => {
  rpc.mockClear()
  disposed.count = 0
  disposed.listening = 0
  window.localStorage.clear()
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { register: async () => ({}) } })
  vi.stubGlobal('Notification', { permission: 'granted', requestPermission: async () => 'granted' })
})

afterEach(() => {
  if (app) unmount(app)
  app = null
  setUser(null)
  vi.unstubAllGlobals()
})

function start(userId: string | null) {
  setUser(userId)
  app = mount(PushNotificationInit, { target: document.body })
  flushSync()
}

describe('푸시 기기 등록', () => {
  it('브라우저가 같은 기기를 이미 등록했다고 기억해도 접속할 때 다시 등록한다', async () => {
    window.localStorage.setItem(PUSH_TOKEN_STORAGE_KEY, 'device-token')
    start('user-a')
    await settle()

    expect(rpc).toHaveBeenCalledWith('register_push_token', { p_token: 'device-token', p_platform: 'web' })
  })

  it('새로고침 없이 로그아웃 후 다시 로그인해도 다시 등록한다', async () => {
    start('user-a')
    await settle()
    setUser(null)
    await settle()
    setUser('user-b')
    await settle()

    expect(registerCalls()).toBe(2)
  })

  it('같은 사용자의 로그인 정보가 갱신되면 다시 등록하지 않고 알림 수신도 끊지 않는다', async () => {
    start('user-a')
    await settle()
    setUser('user-a')
    await settle()

    expect(registerCalls()).toBe(1)
    expect(disposed.listening).toBe(1)
  })

  it('알림 권한을 거절한 기기는 등록하지 않는다', async () => {
    vi.stubGlobal('Notification', { permission: 'denied', requestPermission: async () => 'denied' })
    start('user-a')
    await settle()

    expect(registerCalls()).toBe(0)
  })
})
