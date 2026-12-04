import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { DOC_UPLOAD_MAX_BYTES, DOC_UPLOAD_TOO_LARGE_MESSAGE, isDocUploadTooLarge } from '../../lib/utils/fileValidation'

// 2026-12-04: 호스팅(Vercel)이 약 4.5MB 넘는 요청을 413 으로 막는데 화면은 10MB 까지 허용해
// 고객에게 '네트워크 오류'만 보였다 — 올리기 전에 용량 사유를 분명히 알려야 한다.
describe('본인증명 서류 업로드 용량 안내', () => {
	it('호스팅 요청 한도(4.5MB)보다 작은 4MB 를 상한으로 쓴다', () => {
		expect(DOC_UPLOAD_MAX_BYTES).toBe(4 * 1024 * 1024)
		expect(isDocUploadTooLarge(DOC_UPLOAD_MAX_BYTES)).toBe(false)
		expect(isDocUploadTooLarge(DOC_UPLOAD_MAX_BYTES + 1)).toBe(true)
	})

	it('안내 문구에 상한과 해결 방법이 들어 있다', () => {
		expect(DOC_UPLOAD_TOO_LARGE_MESSAGE).toContain('4MB')
		expect(DOC_UPLOAD_TOO_LARGE_MESSAGE).toContain('줄')
	})

	it('내정보 화면은 두 업로드 모두 사전 검사와 413 응답에 같은 안내를 띄우고, 10MB 표기가 없다', () => {
		const src = readFileSync('src/lib/components/members/profile/ProfileTabContent.svelte', 'utf-8')
		expect(src.match(/isDocUploadTooLarge\(file\.size\)/g)).toHaveLength(2)
		expect(src.match(/res\.status === 413/g)).toHaveLength(2)
		expect(src).not.toContain('10MB')
		expect(src.match(/개별 4MB 이하/g)).toHaveLength(2)
	})

	it('CMS 서류 직접 등록(고객 관리·예약 패널 공용)도 같은 안내를 쓰고, 10MB 표기가 없다', () => {
		const src = readFileSync('src/lib/components/cms/CustomerDocRows.svelte', 'utf-8')
		expect(src).toContain('isDocUploadTooLarge(file.size)')
		expect(src).toContain('res.status === 413')
		expect(src).toContain('(최대 4MB)')
		expect(src).not.toContain('10MB')
	})
})
