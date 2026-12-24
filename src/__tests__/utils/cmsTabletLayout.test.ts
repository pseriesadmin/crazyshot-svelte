import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { usesDeviceWidth } from '$lib/utils/cmsTabletLayout'

describe('CMS 태블릿 폭 지원 — 상담 채팅 화면만', () => {
  it('/cms/chat 은 태블릿(744~1279)에서 기기 폭을 그대로 쓴다', () => {
    for (const w of [744, 768, 1024, 1194, 1279]) expect(usesDeviceWidth('/cms/chat', w, 744), String(w)).toBe(true)
  })
  it('휴대폰·PC 폭과 다른 CMS 화면은 지금처럼 1280 화면을 쓴다', () => {
    for (const w of [390, 743, 1280, 1920]) expect(usesDeviceWidth('/cms/chat', w, w), String(w)).toBe(false)
    for (const p of ['/cms/chat/qna', '/cms/chat/crazychat', '/cms/rentals', '/cms']) expect(usesDeviceWidth(p, 1024, 768), p).toBe(false)
  })
  it('가로로 눕힌 휴대폰(긴 변 844~932, 짧은 변 390~430)은 태블릿이 아니다', () => {
    expect(usesDeviceWidth('/cms/chat', 844, 390)).toBe(false)
    expect(usesDeviceWidth('/cms/chat', 932, 430)).toBe(false)
  })
  it('공통 틀이 이 판정을 쓰고, 현장앱 상담 화면의 규칙은 그대로다', () => {
    const layout = readFileSync('src/routes/cms/+layout.svelte', 'utf8')
    expect(layout).toContain('usesDeviceWidth(cmsPathname, screenWidth, Math.min(...sides))')
    // 쿼리만 바뀔 때 배율 설정이 다시 돌지 않게, 효과는 경로만 담은 파생값을 읽는다
    expect(layout).toContain('const cmsPathname = $derived(page.url.pathname)')
    const panel = readFileSync('src/lib/components/chat/AdminChatPanel.svelte', 'utf8')
    expect(panel).toContain('.admin-panel.mobile .sessions-pane { flex: 0 0 320px; margin-right: 0; }')
  })
})
