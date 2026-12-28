import { describe, it, expect, vi, beforeEach } from 'vitest'

const read = vi.fn()
const write = vi.fn()
vi.mock('$env/dynamic/private', () => ({ env: {} }))
vi.mock('$lib/env/supabasePublic', () => ({ getSupabaseUrl: () => 'https://x.test' }))
vi.mock('$lib/server/productDetailBanner', () => ({ readDetailBanner: () => read(), writeDetailBanner: (v: unknown) => write(v) }))
vi.mock('$lib/server/requireMenuAccess', () => ({ requireMenuAccessAction: async () => null }))
const role = vi.fn()
vi.mock('$lib/server/getCmsRoleForAction', () => ({ getCmsRoleForAction: () => role() }))

import { actions } from '../../routes/cms/promotion/ad/+page.server'

const locals = { safeGetSession: async () => ({ session: { user: { id: 'u' } } }) }
const run = (name: 'saveDetailBanner' | 'toggleDetailBanner', fields: Record<string, string>) => {
  const body = new FormData()
  for (const [k, v] of Object.entries(fields)) body.set(k, v)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (actions[name] as any)({ request: new Request('http://x.test', { method: 'POST', body }), locals })
}

describe('상품상세 배너 액션', () => {
  beforeEach(() => {
    read.mockReset().mockResolvedValue({ mode: 'random', items: [] })
    write.mockReset().mockResolvedValue(true)
    role.mockReset().mockResolvedValue('manager')
  })
  it('검증 실패는 ok:false 와 안내문을 돌려주고 저장하지 않는다', async () => {
    const res = await run('saveDetailBanner', { name: '', type: 'text' })
    expect(res.data).toMatchObject({ ok: false, error: '배너 이름을 입력해 주세요.' })
    expect(write).not.toHaveBeenCalled()
  })
  it('매니저 미만은 거절한다', async () => {
    role.mockResolvedValue('partner')
    const res = await run('toggleDetailBanner', { id: 'a' })
    expect(res.status).toBe(403)
    expect(res.data.ok).toBe(false)
    expect(write).not.toHaveBeenCalled()
  })
  it('기존 설정 조회에 실패하면 덮어쓰지 않는다', async () => {
    read.mockResolvedValue(null)
    const res = await run('toggleDetailBanner', { id: 'a' })
    expect(res.data.ok).toBe(false)
    expect(write).not.toHaveBeenCalled()
  })
  it('새 탭 선택을 함께 저장한다', async () => {
    await run('saveDetailBanner', { name: '스튜디오', type: 'text', text: '영상 변환', text_color: '#FFFFFF', bg_color: '#3B2F8A', link_type: 'internal', link: '/studio', new_tab: 'true' })
    expect(write.mock.calls[0][0].items[0]).toMatchObject({ link: '/studio', new_tab: true })
  })
  it('아이콘 이미지와 위치를 함께 저장한다', async () => {
    await run('saveDetailBanner', { name: '스튜디오', type: 'text', text: '영상 변환', text_color: '#FFFFFF', bg_color: '#3B2F8A', link_type: 'internal', link: '/studio', icon_url: 'https://x.test/icon.webp', icon_position: 'after' })
    expect(write.mock.calls[0][0].items[0]).toMatchObject({ icon_url: 'https://x.test/icon.webp', icon_position: 'after' })
  })
})
