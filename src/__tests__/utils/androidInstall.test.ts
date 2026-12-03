import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// 안드로이드 배너: 크롬이 '설치 가능'을 알려줄 때만 보이고, 누르면 휴대폰 설치창을 띄운다(2026-12-03)
const handlers = new Map<string, (e: Event) => void>()
const store = new Map<string, string>()
let standalone = false
let path = '/'
let userAgent = ''
const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })))

const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/140.0 Mobile Safari/537.36'

beforeEach(() => {
	vi.resetModules()
	handlers.clear()
	store.clear()
	standalone = false
	path = '/'
	userAgent = ANDROID
	fetchMock.mockClear()
	vi.stubGlobal('window', {
		addEventListener: (type: string, fn: (e: Event) => void) => void handlers.set(type, fn),
		matchMedia: () => ({ matches: standalone }),
		location: { get pathname() { return path } },
		localStorage: {
			getItem: (k: string) => store.get(k) ?? null,
			setItem: (k: string, v: string) => void store.set(k, v),
		},
	})
	vi.stubGlobal('navigator', { get userAgent() { return userAgent }, platform: 'Linux armv8l', maxTouchPoints: 5 })
	vi.stubGlobal('document', { cookie: '' })
	vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => vi.unstubAllGlobals())

const load = () => import('$lib/utils/androidInstall')

function fireInstallable(outcome: 'accepted' | 'dismissed' = 'accepted') {
	const event = {
		preventDefault: vi.fn(),
		prompt: vi.fn(() => Promise.resolve()),
		userChoice: Promise.resolve({ outcome }),
	}
	handlers.get('beforeinstallprompt')?.(event as unknown as Event)
	return event
}

describe('안드로이드 설치 배너', () => {
	it('크롬이 설치 가능을 알리기 전에는 보이지 않는다', async () => {
		expect((await load()).canOfferAndroidInstall()).toBe(false)
	})

	it('설치 가능 신호를 받으면 기본 안내를 막고 배너를 띄울 수 있다', async () => {
		const m = await load()
		const listener = vi.fn()
		m.onAndroidInstallChange(listener)
		const event = fireInstallable()
		expect(event.preventDefault).toHaveBeenCalled()
		expect(listener).toHaveBeenCalled()
		expect(m.canOfferAndroidInstall()).toBe(true)
	})

	it('PC 크롬과 CMS 화면에서는 가로채지 않는다', async () => {
		const m = await load()
		userAgent = 'Mozilla/5.0 (Macintosh) Chrome/140.0'
		expect(fireInstallable().preventDefault).not.toHaveBeenCalled()
		userAgent = ANDROID
		path = '/cms/mobile'
		expect(fireInstallable().preventDefault).not.toHaveBeenCalled()
		expect(m.canOfferAndroidInstall()).toBe(false)
	})

	it('✕로 닫은 사용자에게는 보이지 않는다', async () => {
		store.set('cs-ios-a2hs-dismissed', 'true')
		const m = await load()
		fireInstallable()
		expect(m.canOfferAndroidInstall()).toBe(false)
	})

	it('누르면 설치창을 띄우고, 설치하면 다시 안 보이게 기록한다', async () => {
		const m = await load()
		const event = fireInstallable('accepted')
		await m.promptAndroidInstall()
		expect(event.prompt).toHaveBeenCalledTimes(1)
		expect(store.get('cs-ios-a2hs-dismissed')).toBe('true')
		expect(m.canOfferAndroidInstall()).toBe(false)
	})

	it('설치창에서 취소하면 이번에는 숨기되 영구 기록은 하지 않는다', async () => {
		const m = await load()
		fireInstallable('dismissed')
		await m.promptAndroidInstall()
		expect(store.has('cs-ios-a2hs-dismissed')).toBe(false)
		expect(m.canOfferAndroidInstall()).toBe(false)
	})

	it('설치창을 취소한 뒤 같은 방문에 신호가 다시 와도 배너를 띄우지 않는다', async () => {
		const m = await load()
		fireInstallable('dismissed')
		await m.promptAndroidInstall()
		const again = fireInstallable()
		expect(again.preventDefault).toHaveBeenCalled()
		expect(m.canOfferAndroidInstall()).toBe(false)
	})

	it('브라우저 메뉴로 설치해도 기록하고 배너를 내린다', async () => {
		const m = await load()
		fireInstallable()
		handlers.get('appinstalled')?.({} as Event)
		expect(store.get('cs-ios-a2hs-dismissed')).toBe('true')
		expect(m.canOfferAndroidInstall()).toBe(false)
	})
})
