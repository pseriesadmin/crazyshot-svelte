// POST /api/cms/chat/search — 상담채팅 목록 검색(전체 상담 대상).
// 목록 API(/api/chat/sessions)는 최근 100건만 내려주므로 검색은 서버에서 전체 상담을 훑는다.
// 검색어에 고객 이름이 들어갈 수 있어 주소(쿼리스트링)에 남지 않도록 POST 본문으로 받는다.
import { json } from '@sveltejs/kit'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_URL } from '$env/static/public'
import { requireMenuAccessApi } from '$lib/server/requireMenuAccess'
import { getCmsRoleForAction } from '$lib/server/getCmsRoleForAction'
import { parseSearchTerms, rankChatSessions, type ChatSearchDoc } from '$lib/server/chatSearch'
import { stripTrailingParticle } from '$lib/server/searchEngine/core/koreanTokenizer'
import type { SynonymGroup } from '$lib/server/searchEngine/core/synonymExpander'
import { buildCategoryLabelMap, detectCategoryIntent } from '$lib/server/searchEngine/adapters/productSearchDocs'
import type { RequestHandler } from './$types'

const PAGE = 1000 // DB가 한 번에 돌려주는 최대 행 수
const MAX_PAGES = 30
const MAX_RESULTS = 100
const ID_CHUNK = 150
const MIN_PRODUCT_NAME = 4
// 대화 본문과 카드(action_card)에 적힌 상품명·제목·예약번호·품목
const MESSAGE_SELECT =
  'session_id, content, product_id:action_payload->>product_id, product_name:action_payload->>product_name, title:action_payload->>title, reservation_no:action_payload->>reservation_no, items:action_payload->items'

type MessageRow = {
  session_id: string
  content: string | null
  product_id: string | null
  product_name: string | null
  title: string | null
  reservation_no: string | null
  items: unknown
}
type Corpus = { talk: string; card: string; productIds: Set<string> }
type SessionRow = Record<string, unknown> & { id: string; user_id: string; created_at: string; updated_at: string }
type Profile = { id: string; full_name: string | null; email: string | null; blacklisted: boolean | null }
type PageResult<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>

async function fetchAll<T>(page: (from: number, to: number) => PageResult<T>): Promise<T[]> {
  const rows: T[] = []
  for (let i = 0; i < MAX_PAGES; i++) {
    const { data, error } = await page(i * PAGE, i * PAGE + PAGE - 1)
    if (error) throw new Error(error.message)
    rows.push(...(data ?? []))
    if (!data || data.length < PAGE) break
  }
  return rows
}

async function loadProfiles(admin: SupabaseClient, userIds: string[]): Promise<Map<string, Profile>> {
  const map = new Map<string, Profile>()
  for (let i = 0; i < userIds.length; i += ID_CHUNK) {
    const { data, error } = await admin
      .from('user_profiles')
      .select('id, full_name, email, blacklisted')
      .in('id', userIds.slice(i, i + ID_CHUNK))
    if (error) throw new Error(error.message)
    for (const p of (data ?? []) as Profile[]) map.set(p.id, p)
  }
  return map
}

/** 상담별로 대화 글(소문자)과 카드에 연결된 상품 id 를 모은다 */
async function loadCorpus(admin: SupabaseClient): Promise<Map<string, Corpus>> {
  const rows = await fetchAll<MessageRow>((from, to) =>
    admin
      .from('chat_messages')
      .select(MESSAGE_SELECT)
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .order('id')
      .range(from, to)
      .returns<MessageRow[]>()
  )
  const parts = new Map<string, { talk: string[]; card: string[]; productIds: Set<string> }>()
  for (const m of rows) {
    let entry = parts.get(m.session_id)
    if (!entry) parts.set(m.session_id, (entry = { talk: [], card: [], productIds: new Set() }))
    entry.talk.push(m.content ?? '')
    entry.card.push(m.product_name ?? '', m.title ?? '', m.reservation_no ?? '')
    if (m.product_id) entry.productIds.add(m.product_id)
    if (Array.isArray(m.items)) {
      for (const item of m.items as Array<{ product_name?: unknown; reservation_no?: unknown }>) {
        entry.card.push(String(item?.product_name ?? ''), String(item?.reservation_no ?? ''))
      }
    }
  }
  const joined = (lines: string[]) => lines.filter(Boolean).join('\n')
  return new Map([...parts].map(([id, e]) => [id, { talk: joined(e.talk), card: joined(e.card), productIds: e.productIds }]))
}

/**
 * 확정 동의어 중 채팅에서 자동 학습한 것(source='learned')은 뺀다 — 인사말·일반어가 한 묶음이 된 사례가 있어
 * ('확인'을 찾으면 '카메라'·'안녕하세요'까지 걸림) 상담 검색에는 시드·병기·재검색 출처만 쓴다.
 */
async function loadSearchSynonyms(admin: SupabaseClient): Promise<SynonymGroup[]> {
  type Row = { term: string; synonym_groups: { canonical_term: string } }
  const rows = await fetchAll<Row>((from, to) =>
    admin
      .from('synonym_group_members')
      .select('term, synonym_groups!inner(canonical_term)')
      .eq('status', 'confirmed')
      .neq('source', 'learned')
      .order('id')
      .range(from, to)
      .returns<Row[]>()
  )
  const groups = new Map<string, string[]>()
  for (const row of rows) {
    const key = row.synonym_groups.canonical_term
    groups.set(key, [...(groups.get(key) ?? []), row.term])
  }
  return [...groups].map(([canonicalTerm, confirmedTerms]) => ({ canonicalTerm, confirmedTerms }))
}

/** CMS 코드설정의 분류 이름 ↔ 상품 분류 코드(상품검색과 같은 기준) */
async function loadCategoryLabels(admin: SupabaseClient): Promise<Map<string, string[]>> {
  const { data, error } = await admin
    .from('code_mapping_groups')
    .select('name, default_category')
    .not('default_category', 'is', null)
    .eq('is_active', true)
  if (error) {
    console.error('[cms/chat/search] 분류 이름 조회 실패(fail-soft):', error.message)
    return new Map()
  }
  return buildCategoryLabelMap(data)
}

/** 검색어가 분류 이름이면 그 분류 상품의 id·이름을 돌려준다 */
async function categoryProducts(
  admin: SupabaseClient,
  terms: readonly string[],
  labels: ReadonlyMap<string, string[]>
): Promise<{ ids: Set<string>; names: string[] }> {
  const codes = [...new Set(terms.flatMap((t) => detectCategoryIntent(t, labels) ?? []))]
  if (codes.length === 0) return { ids: new Set(), names: [] }
  const rows = await fetchAll<{ id: string; name: string | null }>((from, to) =>
    admin.from('products').select('id, name').in('category', codes).is('deleted_at', null).order('id').range(from, to)
  )
  const names = rows.map((r) => (r.name ?? '').trim().toLowerCase()).filter((n) => n.length >= MIN_PRODUCT_NAME)
  return { ids: new Set(rows.map((r) => r.id)), names: [...new Set(names)] }
}

function handleOf(profile: Profile | undefined, userId: string): string {
  return profile?.email ? `@${profile.email.split('@')[0]}` : `@${userId.slice(0, 8)}`
}

export const POST: RequestHandler = async ({ request, locals }) => {
  const denied = await requireMenuAccessApi(locals, 'consulting.chat')
  if (denied) return denied
  if (!(await getCmsRoleForAction(locals))) return json({ error: '권한 없음' }, { status: 401 })

  const body = (await request.json().catch(() => null)) as { q?: unknown } | null
  const query = typeof body?.q === 'string' ? body.q.slice(0, 100) : ''
  if (parseSearchTerms(query).length === 0) return json({ sessions: [] })

  const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

  try {
    const sessions = await fetchAll<SessionRow>((from, to) =>
      admin.from('chat_sessions').select('*').order('id').range(from, to)
    )
    const profiles = await loadProfiles(admin, [...new Set(sessions.map((s) => s.user_id))])

    const [corpus, groups, labels] = await Promise.all([loadCorpus(admin), loadSearchSynonyms(admin), loadCategoryLabels(admin)])

    // 검색어별 분류 상품은 한 번만 읽는다
    const categoryByTerm = new Map<string, Awaited<ReturnType<typeof categoryProducts>>>()
    for (const term of parseSearchTerms(query)) {
      categoryByTerm.set(term, await categoryProducts(admin, [...new Set([term, stripTrailingParticle(term)])], labels))
    }

    const docs: ChatSearchDoc[] = sessions.map((s) => {
      const p = profiles.get(s.user_id)
      const talk = corpus.get(s.id)
      const productIds = new Set(talk?.productIds)
      if (s.context_type === 'product' && s.context_id) productIds.add(String(s.context_id))
      return {
        id: s.id,
        name: p?.full_name ?? '',
        account: `${handleOf(p, s.user_id)} ${p?.email ?? ''}`,
        card: talk?.card ?? '',
        talk: talk?.talk ?? '',
        productIds,
        createdAt: s.created_at,
        updatedAt: s.updated_at,
      }
    })

    const byId = new Map(sessions.map((s) => [s.id, s]))
    const matched = rankChatSessions(docs, query, groups, (term) => categoryByTerm.get(term) ?? { ids: new Set(), names: [] })
      .slice(0, MAX_RESULTS)
      .map((id) => byId.get(id))
      .filter((s): s is SessionRow => s !== undefined)

    const lastMessages = new Map<string, { content: string | null; sender_type: string }>()
    if (matched.length > 0) {
      const { data, error } = await admin.rpc('get_chat_session_last_messages', { p_session_ids: matched.map((s) => s.id) })
      if (error) console.error('[cms/chat/search] 마지막 메시지 조회 실패(fail-soft):', error.message)
      for (const m of (data ?? []) as Array<{ session_id: string; content: string | null; sender_type: string }>) {
        lastMessages.set(m.session_id, m)
      }
    }

    return json({
      sessions: matched.map((s) => {
        const p = profiles.get(s.user_id)
        return {
          ...s,
          user_name: p?.full_name ?? '',
          user_handle: handleOf(p, s.user_id),
          user_blacklisted: p?.blacklisted === true,
          last_message_content: lastMessages.get(s.id)?.content ?? '',
          last_message_sender: lastMessages.get(s.id)?.sender_type ?? '',
        }
      }),
    })
  } catch (e) {
    console.error('[cms/chat/search] 검색 실패:', e instanceof Error ? e.message : e)
    return json({ error: '검색에 실패했습니다.' }, { status: 500 })
  }
}
