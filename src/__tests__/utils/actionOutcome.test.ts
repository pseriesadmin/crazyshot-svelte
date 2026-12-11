// 폼 액션 응답 판정 — fail() 은 HTTP 200 + {type:'failure'} 로 돌아오므로 HTTP 상태(res.ok)만 보면 실패가 성공으로 보인다(2026-11-29 내정보 화면 실측).
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { actionOutcome } from '$lib/utils/actionOutcome'

describe('actionOutcome', () => {
  it('success 만 성공 — 서버가 ok:false 를 담아 보낸 success 도 실패로 본다', () => {
    expect(actionOutcome({ type: 'success', status: 200, data: { ok: true } })).toEqual({ ok: true, error: null })
    expect(actionOutcome({ type: 'success', status: 200 })).toEqual({ ok: true, error: null })
    expect(actionOutcome({ type: 'success', status: 200, data: { ok: false, error: '저장 실패' } })).toEqual({ ok: false, error: '저장 실패' })
  })

  it('failure 는 실패이고 서버가 준 안내 문구를 돌려준다', () => {
    expect(actionOutcome({ type: 'failure', status: 400, data: { ok: false, error: '인증번호를 5회 잘못 입력했어요. 인증번호를 다시 받아 주세요.' } }))
      .toEqual({ ok: false, error: '인증번호를 5회 잘못 입력했어요. 인증번호를 다시 받아 주세요.' })
    expect(actionOutcome({ type: 'failure', status: 403, data: { ok: false, error: '로그인 필요' } })).toEqual({ ok: false, error: '로그인 필요' })
    expect(actionOutcome({ type: 'failure', status: 400 })).toEqual({ ok: false, error: null })
    expect(actionOutcome({ type: 'failure', status: 400, data: { error: 123 } })).toEqual({ ok: false, error: null })
  })

  it('error·redirect·해석 불가(null)는 모두 실패', () => {
    expect(actionOutcome({ type: 'error', status: 500, error: { message: '서버 오류' } })).toEqual({ ok: false, error: '서버 오류' })
    expect(actionOutcome({ type: 'error', error: 'boom' })).toEqual({ ok: false, error: null })
    expect(actionOutcome({ type: 'redirect', status: 303, location: '/auth/login' })).toEqual({ ok: false, error: null })
    expect(actionOutcome(null)).toEqual({ ok: false, error: null })
  })
})

describe('내정보 화면 — 폼 액션 4곳이 HTTP 상태가 아니라 응답 내용으로 판정한다(소스 가드)', () => {
  const src = readFileSync('src/lib/components/members/profile/ProfileTabContent.svelte', 'utf8')
  it('res.ok 로 성공을 판정하지 않고 postProfileAction 을 거친다', () => {
    expect(src).not.toMatch(/if \(!?res\.ok\)/)
    for (const action of ['/account/profile?/updateProfile', '/account/profile?/verifyPhone', '/account/profile?/addAddress', '?/updateConsent']) {
      expect(src, action).toContain(`postProfileAction('${action}'`)
    }
    expect(src).toContain('actionOutcome(deserialize(await res.text()))')
  })
})
