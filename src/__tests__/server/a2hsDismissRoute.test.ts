import { describe, it, expect, vi } from 'vitest'
import { POST } from '../../routes/api/pwa/a2hs-dismiss/+server'

describe('POST /api/pwa/a2hs-dismiss', () => {
	it('1년짜리 닫음 쿠키를 서버에서 심는다(값은 고정, 화면에서 읽을 수 있음)', async () => {
		const set = vi.fn()
		const res = await POST({ cookies: { set } } as unknown as Parameters<typeof POST>[0])
		expect(res.status).toBe(204)
		expect(set).toHaveBeenCalledWith('cs-a2hs-dismissed', '1', {
			path: '/',
			maxAge: 60 * 60 * 24 * 365,
			sameSite: 'lax',
			httpOnly: false,
		})
	})
})
