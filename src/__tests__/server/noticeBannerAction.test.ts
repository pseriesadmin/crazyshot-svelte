import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('$env/dynamic/private', () => ({ env: {} }))
vi.mock('$lib/env/supabasePublic', () => ({ getSupabaseUrl: () => 'http://x' }))
const role = vi.hoisted(() => ({ value: 'manager' as string | null }))
vi.mock('$lib/server/getCmsRoleForAction', () => ({ getCmsRoleForAction: async () => role.value }))
vi.mock('$lib/server/requireMenuAccess', () => ({ requireMenuAccessAction: async () => null }))

import { actions } from '../../routes/cms/promotion/ad/+page.server'

const rpc = vi.fn()
let hasSession = true
function locals() {
  return { safeGetSession: async () => ({ session: hasSession ? { user: { id: 'u' } } : null }), supabase: { rpc } }
}
function req(fields: Record<string, string>) {
  const fd = new FormData()
  for (const [k, v] of Object.entries(fields)) fd.set(k, v)
  return { request: { formData: async () => fd }, locals: locals() }
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = (fields: Record<string, string>) => (actions as any).createNoticeBanner(req(fields))

describe('createNoticeBanner', () => {
  beforeEach(() => { rpc.mockReset(); role.value = 'manager'; hasSession = true })

  it('내용이 하나도 없으면 거절', async () => {
    const r = await run({ title: '', sub_copy: '', image_url: '' })
    expect(r.ok).toBe(false)
    expect(rpc).not.toHaveBeenCalled()
  })
  it('javascript: 링크는 거절', async () => {
    const r = await run({ title: '공지', link_url: 'javascript:alert(1)' })
    expect(r.ok).toBe(false)
    expect(rpc).not.toHaveBeenCalled()
  })
  it('//외부 주소 링크도 거절', async () => {
    const r = await run({ title: '공지', link_url: '//evil.com' })
    expect(r.ok).toBe(false)
  })
  it('공지 슬롯으로 등록하고 노출이면 숨김 호출 없음', async () => {
    rpc.mockResolvedValueOnce({ data: { ok: true, id: 'b1' }, error: null })
    const r = await run({ title: '공지', sub_copy: '본문', link_url: '/products', visible: 'on' })
    expect(r.ok).toBe(true)
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_slot_key: 'notice_popup', p_title: '공지', p_sub_copy: '본문', p_link_url: '/products', p_image_url: '' })
  })
  it('비노출이면 등록 직후 숨김 처리', async () => {
    rpc.mockResolvedValueOnce({ data: { ok: true, id: 'b1' }, error: null })
    rpc.mockResolvedValueOnce({ data: { ok: true }, error: null })
    const r = await run({ title: '공지', visible: 'off' })
    expect(r.ok).toBe(true)
    expect(rpc.mock.calls[1]).toEqual(['cms_toggle_banner', { p_id: 'b1' }])
  })

  it.each(['/\\evil.com', '/\t/evil.com', '/\n/evil.com', 'HTTPS://x.com', '/x y', 'http://x.com', 'https://u:p@x.com'])('우회성 링크 거절: %j', async (link) => {
    const r = await run({ title: '공지', link_url: link })
    expect(r.ok).toBe(false)
    expect(rpc).not.toHaveBeenCalled()
  })
  it('앞뒤 공백만 있는 링크는 비어 있는 것으로 처리(등록됨, 링크 없음)', async () => {
    rpc.mockResolvedValueOnce({ data: { ok: true, id: 'b1' }, error: null })
    const r = await run({ title: '공지', link_url: '   ' })
    expect(r.ok).toBe(true)
    expect(rpc.mock.calls[0][1].p_link_url).toBeNull()
  })
  it('https 외부 링크는 허용', async () => {
    rpc.mockResolvedValueOnce({ data: { ok: true, id: 'b1' }, error: null })
    const r = await run({ title: '공지', link_url: 'https://example.com/a' })
    expect(r.ok).toBe(true)
  })
  it('비노출 설정 실패 시 ok:false 와 안내', async () => {
    rpc.mockResolvedValueOnce({ data: { ok: true, id: 'b1' }, error: null })
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'x' } })
    const r = await run({ title: '공지', visible: 'off' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('비노출')
  })
  it('등록 RPC 실패(MAX_10_BANNERS)는 그대로 전달', async () => {
    rpc.mockResolvedValueOnce({ data: { ok: false, error: 'MAX_10_BANNERS' }, error: null })
    const r = await run({ title: '공지' })
    expect(r).toEqual({ ok: false, error: 'MAX_10_BANNERS' })
  })
  it('권한 없는 역할은 거절', async () => {
    role.value = 'partner'
    const r = await run({ title: '공지' })
    expect(r.ok).toBe(false)
    expect(rpc).not.toHaveBeenCalled()
  })
  it('세션 없으면 거절', async () => {
    hasSession = false
    const r = await run({ title: '공지' })
    expect(r.ok).toBe(false)
    expect(rpc).not.toHaveBeenCalled()
  })
  it('제목 10자 초과·본문 50자 초과 거절(경계 포함)', async () => {
    expect((await run({ title: 'a'.repeat(11) })).ok).toBe(false)
    expect((await run({ sub_copy: 'a'.repeat(51) })).ok).toBe(false)
    expect(rpc).not.toHaveBeenCalled()
    rpc.mockResolvedValueOnce({ data: { ok: true, id: 'b1' }, error: null })
    expect((await run({ title: '가'.repeat(10), sub_copy: '나'.repeat(50), visible: 'on' })).ok).toBe(true)
  })
})
