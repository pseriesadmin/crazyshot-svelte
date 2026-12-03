import { describe, it, expect, afterEach, vi } from 'vitest'
import { mount, unmount, flushSync } from 'svelte'
import BundleComponentToggle from '$lib/components/products/BundleComponentToggle.svelte'

const parts = [
	{ bundle_product_id: 'a', name: 'U200 조명', image_url: 'https://example.com/a.webp' },
	{ bundle_product_id: 'b', name: '배터리 그립', image_url: null },
]

let host: HTMLElement | null = null
let app: ReturnType<typeof mount> | null = null

function render(props: { components: typeof parts; open?: boolean; ontoggle?: () => void; iconOnly?: boolean; emptyNotice?: boolean }) {
	host = document.createElement('div')
	document.body.appendChild(host)
	app = mount(BundleComponentToggle, { target: host, props })
	flushSync()
	return host
}

afterEach(() => {
	if (app) unmount(app)
	host?.remove()
	app = null
	host = null
})

describe('BundleComponentToggle', () => {
	it('구성품이 없으면 아무것도 그리지 않는다', () => {
		const el = render({ components: [] })
		expect(el.querySelector('button')).toBeNull()
	})

	it('emptyNotice 면 구성이 0개여도 화살표를 두고, 펼치면 안내를 보여준다', () => {
		const el = render({ components: [], iconOnly: true, emptyNotice: true })
		const btn = el.querySelector('button') as HTMLButtonElement
		expect(el.textContent).not.toContain('등록된 구성상품이 없습니다.')
		btn.click()
		flushSync()
		expect(el.textContent).toContain('등록된 구성상품이 없습니다.')
		expect(el.querySelector('ul')).toBeNull()
	})

	it('기본은 접힘이고 누르면 이름 목록이 순서대로 나온다', () => {
		const el = render({ components: parts })
		const btn = el.querySelector('button') as HTMLButtonElement
		expect(btn.textContent).toContain('구성 2')
		expect(btn.getAttribute('aria-expanded')).toBe('false')
		expect(el.querySelector('ul')).toBeNull()

		btn.click()
		flushSync()
		expect(btn.getAttribute('aria-expanded')).toBe('true')
		expect([...el.querySelectorAll('li')].map((li) => li.textContent?.trim())).toEqual([
			'U200 조명',
			'배터리 그립',
		])
		expect(el.querySelectorAll('img')).toHaveLength(1)
	})

	it('부모가 상태를 관리하면 ontoggle만 부른다', () => {
		const ontoggle = vi.fn()
		const el = render({ components: parts, open: true, ontoggle })
		expect(el.querySelector('ul')).not.toBeNull()
		;(el.querySelector('button') as HTMLButtonElement).click()
		expect(ontoggle).toHaveBeenCalledTimes(1)
	})

	it('iconOnly는 글자 없이 화살표만 두고, 이름은 aria-label 로 남긴다', () => {
		const el = render({ components: parts, iconOnly: true })
		const btn = el.querySelector('button') as HTMLButtonElement
		expect(btn.textContent?.trim()).toBe('')
		expect(btn.getAttribute('aria-label')).toBe('구성 2개')
		expect(btn.querySelector('svg')).not.toBeNull()
		btn.click()
		flushSync()
		expect(el.querySelectorAll('li')).toHaveLength(2)
	})
})
