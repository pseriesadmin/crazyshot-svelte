import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

// 2026-12-06: 옵션 '+' 가 한도에서 disabled 라 눌러도 아무 안내가 없었다(조용한 실패) — 눌렀을 때 스낵바로 사유를 알려야 한다.
const src = readFileSync('src/routes/products/[id]/+page.svelte', 'utf-8')
const plusBtn = src.slice(src.indexOf('onclick={() => { const before = opt.qty; if (opt.qty_follows_main)'), src.indexOf('aria-label="옵션 수량 증가"'))

describe('상품 상세 옵션 수량 + 버튼', () => {
	it('한도에 닿아도 버튼을 비활성화하지 않아 눌렀을 때 경고가 호출된다', () => {
		const disabledAttr = plusBtn.split('\n').find((l) => l.trim().startsWith('disabled=')) ?? ''
		expect(disabledAttr).toContain('isReserving ||')
		expect(disabledAttr).not.toContain('optionCapFor')
	})

	it('한도 도달은 보조기기에는 aria-disabled 로 알린다', () => {
		expect(plusBtn).toContain('aria-disabled=')
	})

	it('본상품 수량 제한 옵션의 경고 문구', () => {
		expect(src).toContain("'본상품 수량 이상을 추가할 수 없습니다.'")
		expect(src).not.toContain("'옵션 수량은 상품 수량을 넘을 수 없습니다.'")
	})
})
