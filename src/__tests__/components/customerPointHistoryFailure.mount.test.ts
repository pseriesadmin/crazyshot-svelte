// CMS 고객 포인트·쿠폰 이력 — 조회가 실패했을 때 '없음'으로 보이지 않고, 회수 결과를 거꾸로 알리지 않는다 (2026-12-07)
import { describe, it, expect, vi, afterEach } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'

const h = vi.hoisted(() => ({ success: [] as string[], errors: [] as string[] }))
vi.mock('$app/navigation', () => ({ goto: async () => undefined, invalidateAll: async () => undefined }))
vi.mock('$lib/utils/toast', () => ({
  csToast: { success: (m: string) => h.success.push(m), error: (m: string) => h.errors.push(m), warning: () => undefined, info: () => undefined },
}))

import Panel from '$lib/components/cms/CustomerDetailPanel.svelte'

const UC = '123e4567-e89b-12d3-a456-426614174000'
const row = { user_id: 'u1', email: 'a@example.com', full_name: '가', member_code: null, credit_score: 70, points: 0, created_at: '2026-01-01T00:00:00Z' }
const point = (id: string, at: string) => ({ kind: 'point', row: { id, type: 'earn', amount: 100, balance_after: 100, description: id, ref_type: null, ref_id: null, created_at: at } })
const couponRow = { id: UC, created_at: '2026-03-01T00:00:00Z', used_at: null, used_count: 0, revoked_at: null, coupons: { display_name: '시험쿠폰', discount_type: 'fixed', discount_value: 1000 } }
const page = (items: unknown[], extra: Record<string, unknown> = {}) => ({ items, po: items.length, co: 0, hasMore: false, couponError: false, ...extra })
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })

let cleanup: (() => void) | null = null
afterEach(() => { cleanup?.(); cleanup = null; vi.unstubAllGlobals(); h.success.length = 0; h.errors.length = 0 })

async function settle() {
  for (let i = 0; i < 5; i++) { await new Promise((r) => setTimeout(r, 0)); flushSync() }
}

async function open(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const urls: string[] = []
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    urls.push(String(input))
    return handler(String(input), init)
  })
  const target = document.createElement('div')
  document.body.appendChild(target)
  const cmp = mount(Panel, { target, props: { row: row as never, onclose: () => undefined, initialTab: 'points' } })
  cleanup = () => { unmount(cmp); target.remove() }
  await settle()
  const button = (label: string) => [...target.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
  return { target, urls, button }
}

describe('포인트·쿠폰 이력 조회 실패', () => {
  it('첫 조회가 실패하면 "이력이 없습니다" 대신 실패를 알리고 다시 읽을 수 있다', async () => {
    let calls = 0
    const { target, button } = await open(() => (++calls === 1 ? new Response('{}', { status: 500 }) : ok(page([point('적립A', '2026-02-01T00:00:00Z')]))))
    expect(target.textContent).not.toContain('이력이 없습니다')
    expect(button('다시 시도')).toBeTruthy()
    button('다시 시도')!.click()
    flushSync()
    // 다시 읽는 동안에도 '없음'이 비치지 않는다
    expect(target.textContent).not.toContain('이력이 없습니다')
    await settle()
    expect(target.textContent).toContain('적립A')
    expect(button('다시 시도')).toBeFalsy()
  })

  it('쿠폰만 실패하면 포인트는 보여 주고, 다시 시도하면 처음부터 순서대로 다시 읽는다', async () => {
    let calls = 0
    const { target, urls, button } = await open(() => (++calls === 1
      ? ok(page([point('적립A', '2026-02-01T00:00:00Z')], { couponError: true }))
      : ok(page([{ kind: 'coupon', row: couponRow }, point('적립A', '2026-02-01T00:00:00Z')], { po: 1, co: 1 }))))
    expect(target.textContent).toContain('적립A')
    button('다시 시도')!.click()
    await settle()
    expect(urls[1]).toContain('po=0&co=0')
    const text = [...target.querySelectorAll('.points-audit-list .audit-row')].map((r) => r.textContent)
    expect(text).toHaveLength(2)
    expect(text[0]).toContain('시험쿠폰')
  })

  it('회수는 성공했는데 직후 확인이 실패해도 성공으로 알리고 회수됨으로 보인다', async () => {
    const { target, button } = await open((url, init) => {
      if (init?.method === 'POST') return ok({ ok: true })
      if (url.includes('couponId=')) throw new TypeError('network')
      return ok(page([{ kind: 'coupon', row: couponRow }], { po: 0, co: 1 }))
    })
    button('회수')!.click()
    flushSync()
    button('한번 더 누르면 회수')!.click()
    await settle()
    expect(h.errors).toEqual([])
    expect(h.success).toContain('쿠폰을 회수했습니다.')
    expect(target.textContent).toContain('회수됨')
    expect(button('회수')).toBeFalsy()
  })
})
