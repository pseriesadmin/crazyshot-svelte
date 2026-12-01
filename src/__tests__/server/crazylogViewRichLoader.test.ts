import { describe, it, expect, vi } from 'vitest'

/**
 * 크레이지로그 상세 로더 — 정화 강도는 글 작성자의 역할로 정해진다(방문자 세션과 무관) (2026-12-01)
 * 방문자 세션(RLS)으로는 작성자 프로필이 읽히지 않으므로(maybeSingle → null) 작성자 역할은 서버 전용 조회(loadAuthorCmsRole)로 얻는다.
 */
const ID = '11111111-1111-4111-8111-111111111111'

// ── 상세 로더: 방문자(익명)가 열어도 작성자 역할로 정화 강도가 정해진다 ──
const sanitizeCalls: unknown[] = []
vi.mock('$lib/server/sanitizeCrazylogHtml', () => ({
  sanitizeCrazylogBlocks: (b: unknown, opts?: unknown) => {
    sanitizeCalls.push(opts)
    return b
  },
}))
vi.mock('$lib/server/crazylogViews', () => ({ countPostView: async () => undefined, loadTopViewedPosts: async () => [] }))

const authorRole = vi.fn(async (_id: string): Promise<string | null> => null)
vi.mock('$lib/server/crazylogAuthorRole', () => ({ loadAuthorCmsRole: (id: string) => authorRole(id) }))

function loaderEvent() {
  // 방문자 세션(RLS): 작성자 프로필(user_profiles)은 읽히지 않는다 → maybeSingle 이 null
  const post = { id: ID, title: 't', log_type: 'a', content_blocks: [{ type: 'text', html: '<p>x</p>' }], keywords: [], created_at: '2026-12-01', user_id: ID, thumbnail_url: null, status: 'published', is_public: true, allow_comments: true, allow_scrap: true, auto_source: false, ccl: null }
  const chain = (result: unknown) => {
    const c: Record<string, unknown> = {}
    const self = () => c
    Object.assign(c, { select: self, eq: self, order: self, maybeSingle: async () => result, then: (res: (v: unknown) => unknown) => res(result) })
    return c
  }
  return {
    locals: {
      safeGetSession: async () => ({ session: null }),
      supabase: { from: (table: string) => chain(table === 'user_posts' ? { data: post } : table === 'post_comments' ? { data: [] } : { data: null }) },
    },
    params: { slug: ID },
  } as never
}

describe('상세 로더 — 정화 강도는 작성자의 역할로(방문자 세션과 무관)', () => {
  const importLoader = async () => (await import('../../routes/crazylog/view/[slug]/+page.server')).load

  it('작성자가 manager 이상이면 방문자(익명)가 열어도 확장 정화(rich)', async () => {
    sanitizeCalls.length = 0
    authorRole.mockResolvedValueOnce('manager')
    await (await importLoader())(loaderEvent())
    expect(sanitizeCalls).toEqual([{ rich: true }])
    expect(authorRole).toHaveBeenCalledWith(ID)
  })
  it('작성자가 partner·역할 없음·조회 실패(null)이면 엄격 정화', async () => {
    for (const role of ['partner', null]) {
      sanitizeCalls.length = 0
      authorRole.mockResolvedValueOnce(role)
      await (await importLoader())(loaderEvent())
      expect(sanitizeCalls).toEqual([{ rich: false }])
    }
  })
})
