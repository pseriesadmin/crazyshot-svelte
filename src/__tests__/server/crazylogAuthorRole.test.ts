import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * 크레이지로그 글 작성자 역할 조회(서버 전용) + 상세 로더의 정화 강도 판정 (2026-12-01)
 * 배경: user_profiles 읽기 정책이 본인 행·CMS 직원뿐이라 방문자 세션으로는 작성자의 cms_role 을 읽을 수 없다 → 서버(service_role)로 한 칼럼만 읽는다.
 */

const rows: { data: unknown; error: unknown } = { data: { cms_role: 'manager' }, error: null }
const selectArgs: string[] = []
const eqArgs: unknown[][] = []
let clientCalls = 0
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => {
    clientCalls++
    return {
      from: (table: string) => ({
        select: (cols: string) => {
          selectArgs.push(`${table}:${cols}`)
          return {
            eq: (...a: unknown[]) => {
              eqArgs.push(a)
              return { maybeSingle: async () => rows }
            },
          }
        },
      }),
    }
  },
}))
const envMock: { SUPABASE_SERVICE_ROLE_KEY?: string } = { SUPABASE_SERVICE_ROLE_KEY: 'k' }
vi.mock('$env/dynamic/private', () => ({ env: envMock }))
vi.mock('$lib/env/supabasePublic', () => ({ getSupabaseUrl: () => 'https://x.supabase.co' }))

const { loadAuthorCmsRole } = await import('$lib/server/crazylogAuthorRole')
const ID = '11111111-1111-4111-8111-111111111111'

beforeEach(() => {
  rows.data = { cms_role: 'manager' }
  rows.error = null
  envMock.SUPABASE_SERVICE_ROLE_KEY = 'k'
  selectArgs.length = 0
  eqArgs.length = 0
  clientCalls = 0
})

describe('loadAuthorCmsRole', () => {
  it('작성자 id 하나로 user_profiles 의 cms_role 한 칼럼만 읽는다', async () => {
    expect(await loadAuthorCmsRole(ID)).toBe('manager')
    expect(selectArgs).toEqual(['user_profiles:cms_role'])
    expect(eqArgs).toEqual([['id', ID]])
  })
  it('UUID 형식이 아니면 조회하지 않고 null', async () => {
    expect(await loadAuthorCmsRole('x" or "1"="1')).toBeNull()
    expect(clientCalls).toBe(0)
  })
  it('서비스 키가 없거나 조회 오류·행 없음·역할 없음이면 null(엄격 정화)', async () => {
    envMock.SUPABASE_SERVICE_ROLE_KEY = ''
    expect(await loadAuthorCmsRole(ID)).toBeNull()
    envMock.SUPABASE_SERVICE_ROLE_KEY = 'k'
    rows.error = { message: 'boom' }
    expect(await loadAuthorCmsRole(ID)).toBeNull()
    rows.error = null
    rows.data = null
    expect(await loadAuthorCmsRole(ID)).toBeNull()
    rows.data = { cms_role: null }
    expect(await loadAuthorCmsRole(ID)).toBeNull()
    rows.data = { cms_role: 42 }
    expect(await loadAuthorCmsRole(ID)).toBeNull()
  })
})
