import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { canPublishRichCrazylogHtml } from '$lib/utils/crazylogRichHtml'

describe('크레이지로그 원본 HTML 게시 권한 — CMS 관리자(manager 이상)만', () => {
  it('manager·superadmin 만 true, partner·없음·알 수 없는 값은 false', () => {
    expect(canPublishRichCrazylogHtml('superadmin')).toBe(true)
    expect(canPublishRichCrazylogHtml('manager')).toBe(true)
    expect(canPublishRichCrazylogHtml('partner')).toBe(false)
    expect(canPublishRichCrazylogHtml(null)).toBe(false)
    expect(canPublishRichCrazylogHtml(undefined)).toBe(false)
    expect(canPublishRichCrazylogHtml('hacker')).toBe(false)
  })
})

describe('크레이지로그 배선(소스 스캔) — 정화 강도는 작성자의 현재 역할로 서버에서 정한다', () => {
  const view = readFileSync('src/routes/crazylog/view/[slug]/+page.server.ts', 'utf8')
  const editLoader = readFileSync('src/routes/crazylog/[slug]/+page.server.ts', 'utf8')
  const editPage = readFileSync('src/routes/crazylog/[slug]/+page.svelte', 'utf8')
  it('상세 로더가 글 작성자의 cms_role 을 서버 전용 조회(loadAuthorCmsRole)로 읽어 rich 를 판정한다 — 방문자 세션 profileData 는 쓰지 않는다', () => {
    expect(view).toMatch(/sanitizeCrazylogBlocks\(postData\.content_blocks, \{ rich: canPublishRichCrazylogHtml\(authorCmsRole\) \}\)/)
    expect(view).toMatch(/loadAuthorCmsRole\(postData\.user_id\)/)
    expect(view).not.toMatch(/canPublishRichCrazylogHtml\(profileData/)
  })
  it('편집 로더·화면은 로그인한 사용자의 역할로 편집기 옵션만 전달한다(보안 경계 아님)', () => {
    expect(editLoader).toMatch(/canRichHtml: canPublishRichCrazylogHtml\(profile\?\.cms_role\)/)
    expect((editPage.match(/allowRawHtml=\{data\.canRichHtml\}/g) ?? []).length).toBe(2)
  })
})
