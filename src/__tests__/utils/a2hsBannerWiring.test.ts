import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

// 2026-12-04 검수: ① 흰 ✕ 가 밝은 배경에서 사라짐 ② 아이폰에서 버튼 모양인데 눌러도 반응·안내가 없음
const src = readFileSync('src/lib/components/common/IosAddToHomeScreenBanner.svelte', 'utf-8')

describe('홈 화면 추가 배너', () => {
	it('닫기 ✕ 는 어두운 글자 그림자로 밝은 배경에서도 보인다', () => {
		const close = src.slice(src.indexOf('.a2hs-close {'), src.indexOf('.a2hs-close:hover'))
		expect(close).toContain('text-shadow:')
	})

	it('아이폰도 배너를 누를 수 있고, 누르면 공유 메뉴 안내가 나온다', () => {
		expect(src).toContain("if (mode === 'ios') { showIosGuide = true; return }")
		expect(src).toContain('공유 버튼을 누른 뒤')
		expect(src).toContain("'홈 화면에 추가'를 선택하세요.")
		expect(src).not.toContain('<p class="a2hs-title">')
	})
})
