// 알림 설정·검색 설정 화면이 실패 사유를 message·error 두 칸에서 모두 읽는지 — 소스 가드 (2026-11-30)
// 화면 액션은 fail(…, { message }) 로, CMS 중앙 차단(hooks.server.ts — 로그인 만료·권한 없음)은 { error } 로 사유를 준다.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (p: string): string => readFileSync(path.resolve(process.cwd(), p), 'utf-8')

describe.each([
  ['알림 설정', 'src/routes/cms/set/push/+page.svelte'],
  ['검색 설정', 'src/routes/cms/set/search/+page.svelte'],
])('%s 화면 — 실패 사유 읽기', (_name, file) => {
  const src = read(file)

  it('message 가 없으면 error 칸의 사유를 쓴다', () => {
    expect(src).toContain('function failureReason(data: unknown): string | null')
    expect(src).toMatch(/typeof d\.message === 'string' && d\.message\) return d\.message/)
    expect(src).toMatch(/typeof d\.error === 'string' && d\.error\) return d\.error/)
  })

  it('실패 사유를 message 칸에서만 읽는 곳이 남아 있지 않다', () => {
    expect(src).not.toMatch(/\{ message\?: string \} \| undefined\)\?\.message/)
    expect(src).toContain('failureReason(result.data) ??')
  })
})

describe('중앙 차단 응답은 error 칸으로 사유를 준다(전제 확인)', () => {
  it('hooks.server.ts jsonReject', () => {
    expect(read('src/hooks.server.ts')).toContain('data: stringify({ error: message })')
  })
})
