import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// 모바일 대여카드의 예약자 이름 + 상담 채팅 버튼(2026-12-10)
const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8')
const mobilePage = read('src/routes/cms/mobile/rentals/+page.svelte')
const button = read('src/lib/components/cms/CustomerChatButton.svelte')

describe('모바일 대여카드 — 예약자 이름과 채팅', () => {
  it('채팅 버튼이 이름 왼쪽에 있고 현장앱 상담 화면으로 간다', () => {
    const row = mobilePage.slice(mobilePage.indexOf('class="rental-card-customer-row"'))
    const chat = row.indexOf('<CustomerChatButton userId={row.user_id} size={28} basePath="/cms/mobile/chat"')
    const name = row.indexOf("{row.customer_name || '이름 미등록'}")
    expect(chat).toBeGreaterThan(-1)
    expect(name).toBeGreaterThan(chat)
    expect(mobilePage.match(/row\.customer_name \|\|/g)).toHaveLength(1)
  })

  it('PC 화면의 채팅 버튼은 그대로 PC 상담 화면으로 간다', () => {
    expect(button).toContain("basePath = '/cms/chat'")
    expect(button).toContain('goto(`${basePath}?session=${body.sessionId}`)')
  })
})
