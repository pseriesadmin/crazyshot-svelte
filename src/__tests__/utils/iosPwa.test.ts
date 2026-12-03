import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// '홈 화면에 추가' 안내: 설치해 실행 중이면 숨김, 한 번 닫으면 다시 안 보임(2026-12-03)
const store = new Map<string, string>()
let standalone = false
let cookie = ''
const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })))

beforeEach(() => {
	vi.resetModules()
	store.clear()
	standalone = false
	cookie = ''
	fetchMock.mockClear()
	vi.stubGlobal('window', {
		matchMedia: () => ({ matches: standalone }),
		localStorage: {
			getItem: (k: string) => store.get(k) ?? null,
			setItem: (k: string, v: string) => void store.set(k, v),
		},
	})
	vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)', platform: 'iPhone', maxTouchPoints: 5 })
	vi.stubGlobal('document', { get cookie() { return cookie } })
	vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => vi.unstubAllGlobals())

const load = () => import('$lib/utils/iosPwa')

describe('iOS 홈 화면 추가 안내 노출 판정', () => {
	it('처음 방문한 iOS 브라우저에는 보인다', async () => {
		expect((await load()).shouldShowIosAddToHomeScreenBanner()).toBe(true)
	})

	it('홈 화면에서 실행 중이면 보이지 않는다', async () => {
		standalone = true
		expect((await load()).shouldShowIosAddToHomeScreenBanner()).toBe(false)
	})

	it('닫으면 저장하고 서버에도 기록을 요청한다', async () => {
		const m = await load()
		m.dismissIosAddToHomeScreenBanner()
		expect(store.get(m.IOS_A2HS_DISMISSED_KEY)).toBe('true')
		expect(fetchMock).toHaveBeenCalledWith('/api/pwa/a2hs-dismiss', { method: 'POST', keepalive: true })
		expect(m.shouldShowIosAddToHomeScreenBanner()).toBe(false)
	})

	it('브라우저 저장소가 지워져도 서버 쿠키가 있으면 보이지 않는다', async () => {
		cookie = 'a=1; cs-a2hs-dismissed=1'
		expect((await load()).shouldShowIosAddToHomeScreenBanner()).toBe(false)
	})

	it('예전에 닫은 기록만 있으면 보이지 않고, 서버 쿠키를 한 번 채운다', async () => {
		store.set('cs-ios-a2hs-dismissed', 'true')
		expect((await load()).shouldShowIosAddToHomeScreenBanner()).toBe(false)
		expect(fetchMock).toHaveBeenCalledTimes(1)
	})

	it('Mac 에서 안드로이드를 흉내 낸 브라우저(모의 화면)는 iOS 로 보지 않는다', async () => {
		vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8)', platform: 'MacIntel', maxTouchPoints: 5 })
		expect((await load()).shouldShowIosAddToHomeScreenBanner()).toBe(false)
	})

	it('데스크탑으로 위장하는 iPadOS 는 계속 iOS 로 본다', async () => {
		vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 5 })
		expect((await load()).shouldShowIosAddToHomeScreenBanner()).toBe(true)
	})
})
