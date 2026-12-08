import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildLlmsTxt, LLMS_PRODUCT_LIMIT } from '$lib/utils/llmsTxt'

// GET /llms.txt (2026-12-01) — 서비스 소개 + 주요 페이지 + 노출 중인 부모 상품. 조회가 실패해도 고정 안내는 내려준다(fail-soft).

type Row = { id: string; name: string | null; slug: string | null; updated_at: string | null }
const result: { data: Row[] | null; error: { message: string } | null } = { data: [], error: null }
const calls: string[] = []
let rpcData: unknown = { company_name: '(주)크레이지샷', cs_phone: '1588-0033', business_hours: '평일 09:00~22:00' }

function chain() {
  const q = {
    select: (c: string) => { calls.push(`select:${c}`); return q },
    is: (c: string, v: unknown) => { calls.push(`is:${c}=${String(v)}`); return q },
    eq: (c: string, v: unknown) => { calls.push(`eq:${c}=${String(v)}`); return q },
    order: () => q,
    limit: () => Promise.resolve(result),
  }
  return q
}

vi.mock('$lib/services/supabase', () => ({
  supabase: {
    from: (t: string) => { calls.push(`from:${t}`); return chain() },
    rpc: () => Promise.resolve({ data: rpcData, error: null }),
  },
}))

import { GET } from '../../routes/llms.txt/+server'

async function call(): Promise<Response> {
  return (await GET({} as unknown as Parameters<typeof GET>[0])) as Response
}

beforeEach(() => {
  calls.length = 0
  result.data = []
  result.error = null
  rpcData = { company_name: '(주)크레이지샷', cs_phone: '1588-0033', business_hours: '평일 09:00~22:00' }
})

describe('/llms.txt', () => {
  it('텍스트로 응답하고 한 시간 캐시를 건다', async () => {
    const res = await call()
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/plain')
    expect(res.headers.get('cache-control')).toContain('s-maxage=3600')
  })

  it('제목·요약·주요 페이지 링크가 들어간다', async () => {
    const body = await (await call()).text()
    expect(body.startsWith('# CRAZYSHOT (크레이지샷)\n')).toBe(true)
    expect(body).toContain('\n> ')
    expect(body).toContain('(https://crazyshot.kr/products)')
    expect(body).toContain('(https://crazyshot.kr/help)')
  })

  it('노출 중인 부모 상품만 조회한다(sitemap 과 같은 조건)', async () => {
    await call()
    expect(calls).toContain('from:products')
    expect(calls).toContain('is:parent_product_id=null')
    expect(calls).toContain('eq:is_active=true')
    expect(calls).toContain('eq:option_only=false')
    expect(calls).toContain('is:deleted_at=null')
  })

  it('상품은 이름과 slug 주소로, slug 가 없으면 id 로', async () => {
    result.data = [
      { id: 'a1', name: '소니 NP-F770', slug: 'sony-np-f770', updated_at: null },
      { id: 'b2', name: '배터리', slug: null, updated_at: null },
    ]
    const body = await (await call()).text()
    expect(body).toContain('- [소니 NP-F770](https://crazyshot.kr/products/sony-np-f770)')
    expect(body).toContain('- [배터리](https://crazyshot.kr/products/b2)')
  })

  it('상품 조회가 실패해도 고정 안내는 내려준다', async () => {
    result.data = null
    result.error = { message: 'boom' }
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await call()
    spy.mockRestore()
    expect(res.status).toBe(200)
    const body = await res.text()
    expect(body).toContain('## 주요 페이지')
    expect(body).not.toContain('## 상품')
  })

  it('문의 정보는 회사명·고객센터·운영시간만 싣고, 사업자번호 등은 싣지 않는다', async () => {
    rpcData = { company_name: '(주)크레이지샷', cs_phone: '1588-0033', business_hours: '평일 09:00~22:00', biz_reg_no: '000-00-00000', ceo_email: 'x@y.z' }
    const body = await (await call()).text()
    expect(body).toContain('고객센터: 1588-0033')
    expect(body).not.toContain('000-00-00000')
    expect(body).not.toContain('x@y.z')
  })

  it('서비스 정보가 비면 문의 절 자체를 만들지 않는다', async () => {
    rpcData = null
    const body = await (await call()).text()
    expect(body).not.toContain('## 문의')
  })
})

describe('buildLlmsTxt', () => {
  it('상품명에 대괄호·줄바꿈이 있어도 링크 문법이 깨지지 않는다', () => {
    const body = buildLlmsTxt({ products: [{ name: '[TDD] 렌즈\n<b>x</b>', slug: 'lens' }] })
    expect(body).toContain('- [TDD 렌즈 b x /b](https://crazyshot.kr/products/lens)')
  })
  it('상품은 상한까지만 싣는다', () => {
    const products = Array.from({ length: LLMS_PRODUCT_LIMIT + 20 }, (_, i) => ({ name: `상품${i}`, slug: `p${i}` }))
    const body = buildLlmsTxt({ products })
    expect(body.match(/\/products\/p\d+\)/g)).toHaveLength(LLMS_PRODUCT_LIMIT)
  })
})
