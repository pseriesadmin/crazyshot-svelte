// spec-runner.ts — 크레이지챗 사양 답변 실행기 (서버 전용)
//
// 접수형 뒤, 추천형 앞에서 호출한다. 상품 하나와 사양 항목이 분명하면 등록 사양 그대로 + 상품 카드를 보낸다.
//   · 후보가 여럿이면 카드로 되묻고, 등록되지 않은 항목이면 아무것도 보내지 않는다(기존 담당자 안내).
//   · observe 모드는 판정만 기록한다. 기록에는 고객 원문·질문 단어를 저장하지 않는다(분류·상품 id만).
//   · 어떤 실패도 던지지 않는다(handled:false → 기존 흐름).

import type { SynonymGroup } from '$lib/server/searchEngine/core/synonymExpander'
import type { SpecProduct } from '$lib/server/searchEngine/adapters/specKnowledge'
import { sendPushToUser } from '$lib/server/push'
import { loadCrazychatSettings, resolveFeatureMode } from './settings'
import { pickRecommendCards, type RecommendCard } from './recommend'
import { fetchCardData } from './recommend-search'
import { SPEC_REPLY, buildSpecReply, isSpecQuestionCandidate, judgeSpecQuestion } from './spec'
import {
  afterAgentReply, insertAgentMessage, recordObservation,
  type AdminClient, type ObservationOutcome, type QueryRunContext, type QueryRunResult, type RunDeps,
} from './shared'

const NOT_HANDLED: QueryRunResult = { handled: false }

// 환경변수($env)를 쓰는 모듈은 실제 호출 시점에만 불러온다
export async function defaultLoadSpecContext(): Promise<{ products: readonly SpecProduct[]; groups: readonly SynonymGroup[] }> {
  const { getProductSearchIndex } = await import('$lib/server/searchEngine/adapters/productSearchIndex')
  const index = await getProductSearchIndex()
  // 동의어를 못 읽어도 이름 그대로의 판정은 한다
  const groups: readonly SynonymGroup[] = await import('$lib/server/synonymLearning')
    .then((m) => m.loadSynonymGroups())
    .catch(() => [])
  return { products: index.specProducts, groups }
}

/** 대여 카드를 만들 수 있는 상품만(판매전용·비노출·가격 없음은 빠진다). 실패하면 카드 없이 진행 */
async function specCards(admin: AdminClient, ids: readonly string[]): Promise<RecommendCard[]> {
  try {
    const { rows, prices } = await fetchCardData(admin, ids)
    return pickRecommendCards(ids.map((id) => ({ id, score: 1 })), rows, prices, { minScore: 0, minRatio: 0 })
  } catch (e) {
    console.error('[crazychat] 사양 답변 카드 조회 실패(문장만 보냄):', e instanceof Error ? e.message : String(e))
    return []
  }
}

export async function runCrazychatSpec(admin: AdminClient, ctx: QueryRunContext, deps: RunDeps = {}): Promise<QueryRunResult> {
  let mode: 'observe' | 'on' | null = null
  try {
    if (ctx.adminEngaged) return NOT_HANDLED
    const settings = deps.settings ?? (await loadCrazychatSettings(admin))
    const resolved = resolveFeatureMode(settings, 'spec')
    if (resolved === 'off') return NOT_HANDLED
    mode = resolved
    // 색인을 읽기 전에 질문 모양부터 거른다
    if (!isSpecQuestionCandidate(ctx.content)) return NOT_HANDLED

    const { products, groups } = await (deps.loadSpecContext ?? defaultLoadSpecContext)()
    const judged = judgeSpecQuestion(ctx.content, products, groups)
    if (judged.kind === 'none') return NOT_HANDLED

    const productIds = judged.kind === 'answer' ? [judged.product.id] : judged.kind === 'missing' ? [judged.productId] : judged.productIds
    const record = (outcome: ObservationOutcome, count: number): Promise<void> =>
      recordObservation(
        admin,
        { message_id: ctx.messageId, mode: resolved, intent: 'spec', outcome, group_count: count },
        { top_score: null, card_scores: null, product_ids: productIds, min_score_used: null, expanded: false },
      )

    if (judged.kind === 'missing') {
      await record('no_data', 0)
      return NOT_HANDLED
    }
    if (resolved !== 'on') {
      await record('answered', productIds.length)
      return NOT_HANDLED
    }

    const text = judged.kind === 'answer' ? buildSpecReply(judged.product, judged.lines) : SPEC_REPLY.ambiguous
    const cards = await specCards(admin, productIds)
    // 되묻기는 고를 카드가 있어야 의미가 있다
    if (judged.kind === 'ambiguous' && cards.length === 0) {
      await record('no_data', 0)
      return NOT_HANDLED
    }
    const message = await insertAgentMessage(admin, ctx.sessionId, text, undefined, 'spec')
    if (!message) {
      await record('error', 0)
      return NOT_HANDLED
    }
    for (const card of cards) await insertAgentMessage(admin, ctx.sessionId, '', { ...card })
    await record('answered', productIds.length)
    await afterAgentReply(admin, ctx, deps.sendPush ?? sendPushToUser)
    return { handled: true, aiMessage: message }
  } catch (e) {
    console.error('[crazychat] 사양 답변 실행 실패(기존 흐름으로 이어감):', e instanceof Error ? e.message : String(e))
    if (mode) await recordObservation(admin, { message_id: ctx.messageId, mode, intent: 'spec', outcome: 'error', group_count: 0 })
    return NOT_HANDLED
  }
}
