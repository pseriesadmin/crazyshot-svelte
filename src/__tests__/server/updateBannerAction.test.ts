import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('$env/dynamic/private', () => ({ env: {} }))
vi.mock('$lib/env/supabasePublic', () => ({ getSupabaseUrl: () => 'http://x' }))
const role = vi.hoisted(() => ({ value: 'manager' as string | null }))
vi.mock('$lib/server/getCmsRoleForAction', () => ({ getCmsRoleForAction: async () => role.value }))
vi.mock('$lib/server/requireMenuAccess', () => ({ requireMenuAccessAction: async () => null }))

import { actions } from '../../routes/cms/promotion/ad/+page.server'

const rpc = vi.fn()
const slotRow = vi.hoisted(() => ({ value: { slot_key: 'notice_popup', sub_copy: null } as { slot_key: string; sub_copy: string | null } | null }))
let hasSession = true
function locals() {
  const from = () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: slotRow.value, error: null }) }) }) })
  return { safeGetSession: async () => ({ session: hasSession ? { user: { id: 'u' } } : null }), supabase: { rpc, from } }
}
function req(fields: Record<string, string>) {
  const fd = new FormData()
  for (const [k, v] of Object.entries(fields)) fd.set(k, v)
  return { request: { formData: async () => fd }, locals: locals() }
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (fields: Record<string, string>) => (actions as any).updateBanner(req(fields))
const ok = () => rpc.mockResolvedValueOnce({ data: { ok: true }, error: null })

describe('updateBanner', () => {
  beforeEach(() => { rpc.mockReset(); role.value = 'manager'; hasSession = true; slotRow.value = { slot_key: 'notice_popup', sub_copy: null } })

  it('세션 없음·권한 없음 거절', async () => {
    hasSession = false
    expect((await run({ id: 'b1', title: 't' })).status).toBe(401)
    hasSession = true; role.value = 'partner'
    expect((await run({ id: 'b1', title: 't' })).status).toBe(403)
    expect(rpc).not.toHaveBeenCalled()
  })
  it('id 없으면 거절', async () => {
    expect((await run({ title: 't' })).status).toBe(400)
  })
  it('존재하지 않는 배너는 거절', async () => {
    slotRow.value = null
    expect((await run({ id: 'b1', title: 't' })).status).toBe(400)
    expect(rpc).not.toHaveBeenCalled()
  })
  it('공지: 내용이 모두 비면 거절, 길이 초과 거절', async () => {
    expect((await run({ id: 'b1' })).status).toBe(400)
    expect((await run({ id: 'b1', title: 'a'.repeat(11) })).status).toBe(400)
    expect((await run({ id: 'b1', sub_copy: 'a'.repeat(51) })).status).toBe(400)
    expect(rpc).not.toHaveBeenCalled()
  })
  it.each(['/\\evil.com', '/\t/evil.com', '//evil.com', 'javascript:alert(1)', 'http://x.com', 'HTTPS://x.com'])('공지: 우회 링크 거절 %j', async (l) => {
    expect((await run({ id: 'b1', title: 't', link_url: l })).status).toBe(400)
    expect(rpc).not.toHaveBeenCalled()
  })
  it('공지: 정상 수정은 수정 RPC 로 값 전달', async () => {
    ok()
    const r = await run({ id: 'b1', title: '새 제목', sub_copy: '본문', image_url: '', link_url: '/products', valid_from: '2026-12-20', valid_until: '' })
    expect(r).toEqual({ ok: true })
    expect(rpc.mock.calls[0][0]).toBe('cms_update_banner')
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_id: 'b1', p_title: '새 제목', p_sub_copy: '본문', p_link_url: '/products', p_valid_from: '2026-12-20', p_valid_until: null })
  })
  it('히어로: 이미지 필수', async () => {
    slotRow.value = { slot_key: 'hero_pc', sub_copy: null }
    expect((await run({ id: 'b1', title: 't', image_url: '' })).status).toBe(400)
    expect(rpc).not.toHaveBeenCalled()
  })
  it('히어로: javascript:·//·제어문자 링크 거절, http/https·내부 경로 허용(기존 데이터 호환)', async () => {
    slotRow.value = { slot_key: 'hero_pc', sub_copy: null }
    for (const l of ['javascript:alert(1)', '//evil.com', '/\\evil.com', 'data:text/html,x']) {
      expect((await run({ id: 'b1', image_url: 'https://i.x/a.png', link_url: l })).status).toBe(400)
    }
    expect(rpc).not.toHaveBeenCalled()
    for (const l of ['/products', 'https://x.com/a', 'http://localhost:5173/products/1']) {
      ok()
      expect((await run({ id: 'b1', image_url: 'https://i.x/a.png', link_url: l, sort_order: '2' })).ok).toBe(true)
    }
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_sort_order: 2 })
  })
  it('히어로: 저장돼 있던 보조문구는 수정해도 유지', async () => {
    slotRow.value = { slot_key: 'hero_pc', sub_copy: '기존 보조문구' }
    ok()
    await run({ id: 'b1', title: '새 제목', image_url: 'https://i.x/a.png', sub_copy: '화면에서 보낸 값' })
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_sub_copy: '기존 보조문구' })
  })
  it('정렬 순서는 0 이상 정수로 보정', async () => {
    slotRow.value = { slot_key: 'hero_pc', sub_copy: null }
    ok(); await run({ id: 'b1', image_url: 'https://i.x/a.png', sort_order: '-3' })
    ok(); await run({ id: 'b1', image_url: 'https://i.x/a.png', sort_order: '2.7' })
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_sort_order: 0 })
    expect(rpc.mock.calls[1][1]).toMatchObject({ p_sort_order: 2 })
  })
  it('수정 RPC 실패는 메시지와 함께 전달', async () => {
    rpc.mockResolvedValueOnce({ data: { ok: false, error: 'BANNER_NOT_FOUND' }, error: null })
    const r = await run({ id: 'b1', title: 't' })
    expect(r.status).toBe(400)
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'boom' } })
    expect((await run({ id: 'b1', title: 't' })).status).toBe(500)
  })
})
