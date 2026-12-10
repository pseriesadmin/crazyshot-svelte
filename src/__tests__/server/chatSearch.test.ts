import { describe, it, expect } from 'vitest'
import { parseSearchTerms, buildAlternatives, textHas, matchesChosung, kstDate, matchesFirstDate, rankChatSessions, type ChatSearchDoc } from '$lib/server/chatSearch'

// UTC 2026-12-09 16:00 = KST 2026-12-10 01:00
const CREATED = '2026-12-09T16:00:00Z'
const GROUPS = [
  { canonicalTerm: '소니', confirmedTerms: ['소니', 'Sony'] },
  { canonicalTerm: '가이드넘버', confirmedTerms: ['가이드넘버', 'GN'] },
]

describe('상담 목록 검색어 해석', () => {
  it('띄어쓰기로 나누고 붙임말을 분리하며 중복 제거 후 최대 5개만 쓴다', () => {
    expect(parseSearchTerms('  FX3   fx3 홍길동 ')).toEqual(['fx3', '홍길동'])
    expect(parseSearchTerms('니콘카메라')).toEqual(['니콘', '카메라'])
    expect(parseSearchTerms('a b c d e f g')).toHaveLength(5)
    expect(parseSearchTerms('   ')).toEqual([])
  })

  it('확정 동의어와 조사를 뗀 말로도 찾는다', () => {
    expect(textHas('sony fx3 대여', buildAlternatives('소니', GROUPS))).toBe(true)
    expect(textHas('카메라 대여', buildAlternatives('카메라를', GROUPS))).toBe(true)
    expect(textHas('캐논 r5', buildAlternatives('소니', GROUPS))).toBe(false)
  })

  it('짧은 영문 동의어는 단어 단위로만 맞춘다', () => {
    const alts = buildAlternatives('가이드넘버', GROUPS)
    expect(textHas('플래시 gn 60', alts)).toBe(true)
    expect(textHas('design 문의', alts)).toBe(false)
  })

  it('고객 이름은 초성으로도 찾는다', () => {
    expect(matchesChosung('ㅎㄱㄷ', '홍길동')).toBe(true)
    expect(matchesChosung('홍길', '홍길동')).toBe(false)
  })

  it('최초 일시는 KST 날짜로 비교한다', () => {
    expect(kstDate(CREATED)).toBe('2026.12.10')
    for (const t of ['2026', '2026.12', '2026-12-10', '12.10', '12/10', '20261210']) {
      expect(matchesFirstDate(t, CREATED), t).toBe(true)
    }
    for (const t of ['2025', '2026.11', '12.09', 'fx3', '3', '12.10.1.1']) {
      expect(matchesFirstDate(t, CREATED), t).toBe(false)
    }
  })
})

describe('상담 검색 순위', () => {
  const doc = (id: string, over: Partial<ChatSearchDoc> = {}): ChatSearchDoc => ({
    id, name: '', account: '', card: '', talk: '', productIds: new Set(), createdAt: CREATED, updatedAt: CREATED, ...over,
  })
  const none = () => ({ ids: new Set<string>(), names: [] })
  const rank = (docs: ChatSearchDoc[], q: string) => rankChatSessions(docs, q, GROUPS, none)

  it('이름 > 안내 카드 > 대화 순으로 앞에 세운다', () => {
    const docs = [doc('talk', { talk: '하늘 사진' }), doc('card', { card: '하늘 필터' }), doc('name', { name: '하늘' })]
    expect(rank(docs, '하늘')).toEqual(['name', 'card', 'talk'])
  })

  it('입력 그대로 맞은 상담이 동의어로 맞은 상담보다 앞선다', () => {
    expect(rank([doc('syn', { talk: 'sony fx3' }), doc('exact', { talk: '소니 fx3' })], '소니')).toEqual(['exact', 'syn'])
  })

  it('여러 단어가 붙어 나오는 상담이 앞선다', () => {
    const docs = [doc('apart', { talk: '대여 문의\n배터리 있나요' }), doc('together', { talk: '배터리 대여 문의' })]
    expect(rank(docs, '배터리 대여')[0]).toBe('together')
  })

  it('모든 검색어가 맞아야 하고 띄어쓰기 차이는 허용한다', () => {
    const docs = [doc('a', { talk: '카메라 대여 가능한가요' }), doc('b', { talk: '삼각대 문의' })]
    expect(rank(docs, '카메라대여')).toEqual(['a'])
    expect(rank(docs, '삼각대 대여')).toEqual([])
    // 3글자 이하는 띄어쓰기를 지워 비교하지 않는다 — 정확히 맞는 상담이 있으면 그것만 나온다
    expect(rank([doc('sign', { talk: '계약 서명을 해주세요' }), doc('paper', { talk: '계약서 보내드려요' })], '계약서')).toEqual(['paper'])
  })

  it('오타 보정은 정확히 맞는 상담이 하나도 없을 때만 쓴다', () => {
    const docs = [doc('ok', { talk: 'gimbal 문의' }), doc('other', { talk: 'tripod 문의' })]
    expect(rank(docs, 'gimbel')).toEqual(['ok'])
    expect(rank([...docs, doc('literal', { talk: 'gimbel' })], 'gimbel')).toEqual(['literal'])
    expect(rank(docs, 'cs261112667')).toEqual([])
  })

  it('분류 상품이 연결된 상담을 포함한다', () => {
    const docs = [doc('linked', { productIds: new Set(['p1']) }), doc('x', { talk: '안녕' })]
    expect(rankChatSessions(docs, '렌즈', GROUPS, () => ({ ids: new Set(['p1']), names: [] }))).toEqual(['linked'])
  })
})
