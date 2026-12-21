import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

// 상담 채팅 입력창 — 파일 첨부는 여러 장을 한 번에 골라 차례로 전송한다(소스 배선 점검)
describe('ChatInput 다중 첨부', () => {
  const src = readFileSync('src/lib/components/chat/ChatInput.svelte', 'utf8')
  it('파일 선택창이 여러 장 선택(multiple)을 허용한다', () => {
    expect(src).toMatch(/type="file"\s+multiple/)
  })
  it('고른 파일을 선택 순서대로 한 장씩 await 하며 넘기고 최대 장수를 둔다', () => {
    expect(src).toContain('const MAX_ATTACH_FILES = 10')
    expect(src).toContain('for (const file of picked.slice(0, MAX_ATTACH_FILES))')
    expect(src).toContain('await onattach?.(file)')
  })
  it('파일을 끌어다 놓아도 같은 경로(10장 제한·한 장씩)로 전송하고, 끌 때는 배경색만 바꾼다', () => {
    expect(src).toContain('ondrop={handleDrop}')
    expect(src).toContain('void sendPickedFiles(Array.from(e.dataTransfer?.files ?? []))')
    expect(src).toContain("e.dataTransfer?.types?.includes('Files')")
    expect(src).toMatch(/\.input-pill\.input-pill--drag[\s\S]*?background: var\(--cs-purple-op10\)/)
  })
  it('부모의 첨부 처리(고객 ChatWindow·관리자 AdminChatPanel)는 업로드 완료까지 Promise 를 돌려준다', () => {
    expect(readFileSync('src/lib/components/chat/ChatWindow.svelte', 'utf8')).toContain('async function handleAttach(file: File)')
    expect(readFileSync('src/lib/components/chat/AdminChatPanel.svelte', 'utf8')).toContain('async function handleAdminAttach(file: File): Promise<void>')
  })
})
