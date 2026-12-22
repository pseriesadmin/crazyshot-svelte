import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * behaviorTracker.trackEvent — 서버 주소로만 기록 + 실패 격리 (2026-10-03, 2026-12-22 Migration #929·#930 개정)
 * 완료기준: ① 브라우저가 DB 기능을 직접 부르지 않고 POST /api/track/event 로 보낸다(로그인 확인 왕복 없음 — 회원 번호는 서버가 확인)
 *          ② 회원 번호를 본문에 싣지 않는다(브라우저가 보낸 회원 번호는 믿을 수 없다) ③ 전송 실패·예외가 호출부로 전파되지 않는다
 */
const fetchMock = vi.fn()

vi.mock('$app/environment', () => ({ browser: true }))

vi.stubGlobal('sessionStorage', { getItem: () => 'sess-1', setItem: () => {} })
vi.stubGlobal('window', { innerWidth: 1280, location: { pathname: '/products' } })
vi.stubGlobal('document', { referrer: '' })
vi.stubGlobal('fetch', fetchMock)

const { trackEvent } = await import('../../lib/analytics/behaviorTracker')

function sentBody(): Record<string, unknown> {
  const init = fetchMock.mock.calls[0]?.[1] as RequestInit
  return JSON.parse(String(init.body)) as Record<string, unknown>
}

describe('trackEvent', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }))
  })

  it('서버 주소(/api/track/event)로 POST 한다', async () => {
    await trackEvent('pageview', { title: 't' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/track/event')
    expect(init.method).toBe('POST')
    expect(init.keepalive).toBe(true)
    expect(sentBody()).toEqual({
      session_id: 'sess-1', event_type: 'pageview', event_data: { title: 't' },
      page_path: '/products', device_type: 'pc', referrer: null,
    })
  })

  it('회원 번호를 본문에 싣지 않는다 — 서버가 로그인 정보에서 확인한다', async () => {
    await trackEvent('click')
    const body = sentBody()
    expect(Object.keys(body)).not.toContain('user_id')
    expect(Object.keys(body)).not.toContain('p_user_id')
  })

  it('전송이 예외를 던져도 호출부로 전파하지 않고 경고만 남긴다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    fetchMock.mockRejectedValue(new Error('network'))
    await expect(trackEvent('search')).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})
