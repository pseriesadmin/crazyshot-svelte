// 상품 이미지 자동저장(autoSave)이 서버 응답 내용을 읽어 실패를 안내하는지 — 소스 가드 (2026-11-30)
// 폼 액션의 fail()은 HTTP 200 + {type:'failure'} 로 돌아온다. 결과를 읽지 않으면 서버가 거절해도 안내 없이 화면만 되돌아간다.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const src = readFileSync(
  path.resolve(process.cwd(), 'src/lib/components/cms/ProductDetailPanel.svelte'),
  'utf-8',
)

function autoSaveBody(): string {
  const start = src.indexOf('async function autoSave(): Promise<boolean>')
  const end = src.indexOf('async function uploadFile(', start)
  expect(start).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  return src.slice(start, end)
}

describe('ProductDetailPanel — 이미지 자동저장 결과 판정', () => {
  it('응답을 deserialize 로 읽고, success 가 아니면 실패로 처리한다', () => {
    const body = autoSaveBody()
    expect(body).toMatch(/const res = await fetch\('\?\/updateSection'/)
    expect(body).toContain('deserialize(await res.text())')
    expect(body).toMatch(/if \(result\.type !== 'success'\) throw new Error\(/)
  })

  it('서버가 알려준 사유를 화면 오류 문구로 쓰고, 없으면 기본 문구를 쓴다', () => {
    const body = autoSaveBody()
    expect(body).toContain('result.data?.error')
    expect(body).toMatch(/uploadError = \(e instanceof Error && e\.message\) \|\| '저장 실패\. 다시 시도해주세요\.'/)
  })

  it('성공 여부를 돌려주고, 삭제·편집 저장은 실패하면 후속 동작 전에 멈춘다(동작 시험: productImageAutoSaveFailure.mount.test.ts)', () => {
    const body = autoSaveBody()
    expect(body).toMatch(/if \(isAnySaving\) return false/)
    expect(body).toMatch(/return true\n\s*\} catch/)
    expect(src.match(/if \(!\(await autoSave\(\)\)\)/g)).toHaveLength(2)
    expect(src).toMatch(/async function deleteFromViewer[\s\S]{0,400}return removeImageAndSave\(i\)/)
  })

  it('패널 안에서 폼 액션 응답을 읽지 않고 버리는 호출이 없다', () => {
    const dropped = src.split('\n').filter((l) => /^\s*await fetch\('\?\//.test(l))
    expect(dropped).toEqual([])
  })
})
