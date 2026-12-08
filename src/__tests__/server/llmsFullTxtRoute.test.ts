import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildLlmsFullTxt } from '$lib/utils/llmsTxt'

// GET /llms-full.txt (2026-12-01) — /llms.txt 본문 + 도움말 FAQ 전문. 미검토 항목 제외, 조회 실패 시 본문만(fail-soft).

type Faq = { title: string | null; content: string | null; help_category: string | null }
const faq: { data: Faq[] | null; error: { message: string } | null } = { data: [], error: null }
const calls: string[] = []

function chain(table: string) {
  const q = {
    select: (c: string) => { calls.push(`${table}.select:${c}`); return q },
    is: (c: string, v: unknown) => { calls.push(`${table}.is:${c}=${String(v)}`); return q },
    eq: (c: string, v: unknown) => { calls.push(`${table}.eq:${c}=${String(v)}`); return q },
    order: () => q,
    limit: () => Promise.resolve(table === 'canned_responses' ? faq : { data: [], error: null }),
  }
  return q
}

vi.mock('$lib/services/supabase', () => ({
  supabase: {
    from: (t: string) => chain(t),
    rpc: () => Promise.resolve({ data: null, error: null }),
  },
}))

import { GET } from '../../routes/llms-full.txt/+server'

async function call(): Promise<Response> {
  return (await GET({} as unknown as Parameters<typeof GET>[0])) as Response
}

beforeEach(() => {
  calls.length = 0
  faq.data = []
  faq.error = null
})

describe('/llms-full.txt', () => {
  it('텍스트로 응답하고 한 시간 캐시를 건다', async () => {
    const res = await call()
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/plain')
    expect(res.headers.get('cache-control')).toContain('s-maxage=3600')
  })

  it('미검토(pending_review) FAQ 는 조회에서 제외한다', async () => {
    await call()
    expect(calls).toContain('canned_responses.eq:pending_review=false')
  })

  it('FAQ 를 분류별로 질문·답변 형태로 싣는다', async () => {
    faq.data = [
      { title: '반납은 어떻게 하나요?', content: '<p>택배로 <b>반납</b>하세요</p><p>둘째 줄</p>', help_category: 'basic' },
      { title: '결제 수단', content: '카드 가능', help_category: 'members' },
      { title: '기타 질문', content: '답', help_category: 'unknown' },
    ]
    const body = await (await call()).text()
    expect(body).toContain('## 자주 묻는 질문')
    expect(body).toContain('### 기본 이용안내')
    expect(body).toContain('#### 반납은 어떻게 하나요?\n\n택배로 반납하세요\n둘째 줄')
    expect(body).toContain('### 회원 및 결제안내')
    expect(body).toContain('### 기타 일반안내')
    expect(body.indexOf('### 기본 이용안내')).toBeLessThan(body.indexOf('### 회원 및 결제안내'))
  })

  it('FAQ 조회가 실패하면 /llms.txt 본문만 내려준다', async () => {
    faq.data = null
    faq.error = { message: 'boom' }
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await call()
    spy.mockRestore()
    expect(res.status).toBe(200)
    const body = await res.text()
    expect(body).toContain('## 주요 페이지')
    expect(body).not.toContain('## 자주 묻는 질문')
  })
})

describe('buildLlmsFullTxt', () => {
  it('답변 안의 태그·스크립트·줄머리 #은 정리하고, 질문·답변이 빈 항목은 뺀다', () => {
    const body = buildLlmsFullTxt({
      products: [],
      faqs: [
        { title: '질문', content: '<script>alert(1)</script># 제목처럼\n&lt;안전&gt;', help_category: 'basic' },
        { title: '', content: '답', help_category: 'basic' },
        { title: '답 없음', content: '  ', help_category: 'basic' },
      ],
    })
    expect(body).not.toContain('<script>')
    expect(body).not.toContain('## 제목처럼')
    expect(body).toContain('<안전>')
    expect(body).not.toContain('답 없음')
  })
  it('FAQ 가 하나도 없으면 /llms.txt 본문과 같다', () => {
    expect(buildLlmsFullTxt({ products: [], faqs: [] })).toContain('## 주요 페이지')
    expect(buildLlmsFullTxt({ products: [], faqs: [] })).not.toContain('## 자주 묻는 질문')
  })
})
