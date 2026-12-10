import { describe, it, expect, vi } from 'vitest'
import { runCrazychatSpec } from '$lib/server/crazychat/spec-runner'
import { ALL_OFF, type CrazychatSettings } from '$lib/server/crazychat/settings'
import { runCrazychatRecommend } from '$lib/server/crazychat/recommend-runner'
import { buildSpecProducts } from '$lib/server/searchEngine/adapters/specKnowledge'

vi.mock('$lib/server/push', () => ({ sendPushToUser: vi.fn() }))

const products = buildSpecProducts([
  { id: 'fx3', name: 'Sony FX3', brand: 'Sony', category: 'camera', specifications: [{ key: '센서', value: '풀프레임' }], components: [] },
])

function fakeAdmin() {
  const messages: Record<string, unknown>[] = []
  const observations: Record<string, unknown>[] = []
  const admin = {
    from(table: string) {
      const list = (data: unknown[]) => {
        const q: Record<string, unknown> = {}
        for (const m of ['select', 'in', 'is', 'eq']) q[m] = () => q
        q.then = (ok: (v: unknown) => unknown) => ok({ data, error: null })
        return q
      }
      if (table === 'products') return list([{ id: 'fx3', name: 'Sony FX3', slug: 'fx3', image_urls: null, sale_only: false }])
      if (table === 'price_rules') return list([{ product_id: 'fx3', duration_type: '24h', price: 100000 }])
      if (table === 'chat_sessions') return { update: () => ({ eq: async () => ({ error: null }) }) }
      return {
        insert(row: Record<string, unknown>) {
          if (table === 'chat_messages') {
            messages.push(row)
            return { select: () => ({ single: async () => ({ data: { id: String(messages.length), ...row }, error: null }) }) }
          }
          observations.push(row)
          return Promise.resolve({ error: null })
        },
      }
    },
  }
  return { admin, messages, observations }
}

const settings = (spec: { enabled: boolean; observe: boolean }): CrazychatSettings => ({ ...ALL_OFF, agentEnabled: true, spec })
const ctx = (content: string) => ({ userId: 'u', sessionId: 's', messageId: 'm', content, adminEngaged: false })
const deps = (enabled = true) => ({
  settings: settings({ enabled, observe: !enabled }),
  sendPush: vi.fn(),
  loadSpecContext: async () => ({ products, groups: [] }),
})

describe('크레이지챗 사양 답변 발송', () => {
  it('켜짐: 등록 사양 문장과 상품 카드를 보내고 원문 없이 기록한다', async () => {
    const { admin, messages, observations } = fakeAdmin()
    const r = await runCrazychatSpec(admin, ctx('FX3 센서 뭐예요?'), deps())
    expect(r.handled).toBe(true)
    expect(messages.map((m) => m.message_type)).toEqual(['text', 'action_card'])
    expect(messages[0].content).toBe('「Sony FX3」 등록 사양\n- 센서: 풀프레임')
    expect(observations).toEqual([expect.objectContaining({ intent: 'spec', outcome: 'answered', product_ids: ['fx3'] })])
    expect(JSON.stringify(observations)).not.toContain('센서')
  })
  it('관찰 모드는 보내지 않는다', async () => {
    const { admin, messages, observations } = fakeAdmin()
    expect((await runCrazychatSpec(admin, ctx('FX3 센서 뭐예요?'), deps(false))).handled).toBe(false)
    expect(messages).toHaveLength(0)
    expect(observations).toHaveLength(1)
  })
  it('등록되지 않은 항목은 보내지 않고 기존 흐름으로 넘긴다', async () => {
    const { admin, messages, observations } = fakeAdmin()
    expect((await runCrazychatSpec(admin, ctx('FX3 무게 알려줘'), deps())).handled).toBe(false)
    expect(messages).toHaveLength(0)
    expect(observations[0]).toMatchObject({ outcome: 'no_data' })
  })
})

describe('성능 조건 추천은 사양으로 확인되는 상품만', () => {
  const searchProducts = async () => ({
    hits: [{ id: 'fx3', score: 20 }],
    rows: [{ id: 'fx3', name: 'Sony FX3', slug: 'fx3', image_urls: null, sale_only: false }],
    prices: { fx3: 100000 },
  })
  const run = async (content: string) => {
    const { admin, messages } = fakeAdmin()
    const all = { ...ALL_OFF, agentEnabled: true, recommend: { enabled: true, observe: false } }
    await runCrazychatRecommend(admin, ctx(content), { settings: all, sendPush: vi.fn(), searchProducts, loadSpecContext: async () => ({ products, groups: [] }) })
    return messages.length
  }
  it('확인되면 카드를 보내고, 확인되지 않으면 아무것도 보내지 않는다', async () => {
    expect(await run('풀프레임 카메라 추천해 주세요')).toBeGreaterThan(0)
    expect(await run('4K 120프레임 카메라 추천해 주세요')).toBe(0)
  })
})
