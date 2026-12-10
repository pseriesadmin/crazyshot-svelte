import { describe, it, expect } from 'vitest'
import { judgeSpecQuestion, buildSpecReply } from '$lib/server/crazychat/spec'
import { buildSpecProducts } from '$lib/server/searchEngine/adapters/specKnowledge'
import type { SpecProduct } from '$lib/server/searchEngine/adapters/specKnowledge'

const products = buildSpecProducts([
  {
    id: 'fx3', name: 'Sony FX3', brand: 'Sony', category: 'camera',
    specifications: [
      { key: '센서', value: '35mm 풀프레임 Exmor R CMOS (약 1,210만 화소)' },
      { key: '영상 레코딩', value: '4K UHD 최대 120p / FHD 240p' },
    ],
    components: [{ key: 'Battery', value: '3EA' }, { key: 'Body Cap', value: '1EA' }],
  },
  { id: 'fx30', name: 'Sony FX30', brand: 'Sony', category: 'camera', specifications: [{ key: '센서', value: 'APS-C' }], components: [] },
  { id: 'a74', name: 'Sony A7 IV', brand: 'Sony', category: 'camera', specifications: [{ key: '무게', value: '658g' }], components: [] },
  { id: 'cage', name: 'FX3 풀케이지', brand: 'SmallRig', category: 'accessorie', specifications: [{ key: '무게', value: '210g' }], components: [] },
  { id: 'l1', name: 'Sony FE 24-70mm F2.8 GM II', brand: 'Sony', category: 'lens', specifications: [{ key: '무게', value: '695g' }], components: [] },
  { id: 'l2', name: 'Sigma 24-70mm F2.8 DG DN', brand: 'Sigma', category: 'lens', specifications: [{ key: '무게', value: '830g' }], components: [] },
])
const judge = (q: string) => judgeSpecQuestion(q, products, [])
const productOf = (q: string): string | null => {
  const r = judge(q)
  return r.kind === 'answer' ? r.product.id : null
}

describe('크레이지챗 사양 질문 판정', () => {
  it('모델명이 정확히 맞는 상품의 등록 사양으로 답한다', () => {
    const r = judge('FX3 센서 크기가 뭐예요?')
    expect(r.kind).toBe('answer')
    if (r.kind !== 'answer') return
    expect(r.product.id).toBe('fx3')
    expect(r.lines).toEqual([{ key: '센서', value: products[0].specs[0].value }])
    expect(buildSpecReply(r.product, r.lines)).toContain('「Sony FX3」 등록 사양')
  })
  it('FX3 와 FX30 을 섞지 않는다', () => {
    expect(productOf('FX30 센서 알려주세요')).toBe('fx30')
    expect(productOf('fx3의 센서 알려주세요')).toBe('fx3')
  })
  it('세대 표기를 같은 모델로 본다', () => {
    for (const q of ['A7M4 무게 얼마나 돼요?', 'a7 iv 무게 알려줘', 'A7 Mark IV 무게 몇 g 이에요?']) expect(productOf(q)).toBe('a74')
    expect(judge('A7 무게 알려줘').kind).toBe('none')
    expect(judge('A7M5 무게 알려줘').kind).toBe('none')
  })
  it('구성품 개수는 구성품에서 답한다', () => {
    const r = judge('FX3 배터리 몇 개 들어있어요?')
    expect(r.kind === 'answer' && r.lines).toEqual([{ key: 'Battery', value: '3EA' }])
  })
  it('사양에 없는 항목은 답하지 않는다', () => {
    expect(judge('FX3 방수 되나요?').kind).toBe('missing')
  })
  it('후보가 여럿이면 고르지 않고 되묻는다', () => {
    const r = judge('24-70 렌즈 무게 알려주세요')
    expect(r.kind).toBe('ambiguous')
    expect(productOf('시그마 말고 Sony 24-70 gm 무게 알려줘')).toBeNull()
    expect(productOf('Sigma 24-70 DG DN 무게 알려줘')).toBe('l2')
  })
  it('사양 질문이 아니면 끼어들지 않는다', () => {
    for (const q of [
      'FX3 대여료 얼마예요?', 'FX3 예약하고 싶어요', 'FX3 배터리가 안 켜져요', 'FX3 있어요?',
      'FX3랑 FX30 센서 차이 알려줘', 'FX3랑 FX30 센서 알려줘', '그 카메라 센서 뭐야', 'FX3 케이지 마운트가 파손됐어요',
    ]) expect(judge(q).kind, q).toBe('none')
  })
})

// 실사양 시험에서 발견: 붙여 쓴 세대 표기(IS III USM)가 이전 세대 상품으로 답해지던 사례
describe('judgeSpecQuestion — 붙여 쓴 세대 표기', () => {
  const lens = (id: string, name: string): SpecProduct => ({
    id, name, brand: 'Canon', category: 'lens', specs: [{ key: '무게', value: id }], components: [],
  })
  const products = [lens('old', 'Canon EF 70-200 F2.8 L IS USM'), lens('v3', 'Canon EF 70-200 F2.8 L IS III USM')]

  it('III 를 붙여 써도 III 상품으로 답한다', () => {
    const r = judgeSpecQuestion('EF70-200F2.8LISIIIUSM 무게 얼마예요', products, [])
    expect(r.kind === 'answer' && r.product.id).toBe('v3')
  })
})

// 검수에서 발견: 등록되지 않은 상품·품목을 물었는데 비슷한 상품의 사양으로 답하던 사례
describe('judgeSpecQuestion — 등록되지 않은 상품은 답하지 않는다', () => {
  const specs = ['센서', '무게', '크기', '배터리', '마운트', '조리개', '화면'].map((key) => ({ key, value: key }))
  const p = (name: string, brand: string, category = 'camera'): SpecProduct => ({ id: name, name, brand, category, specs, components: [] })
  const products = [
    p('FE 24-70mm F2.8 GM II', 'Sony', 'lens'), p('RF 50mm F1.8 STM', 'Canon', 'lens'), p('FX3', 'Sony'), p('A7S', 'Sony'),
    p('X100', 'Fujifilm'), p('GR3', 'Ricoh'), p('Pocket 3', 'DJI', 'actcam'), p('RS 4', 'DJI', 'dronegim'), p('PXW-Z90', 'Sony'),
  ]
  const groups = [
    { canonicalTerm: '카메라', confirmedTerms: ['카메라', 'sony pxw-z90'] },
    { canonicalTerm: '캐논', confirmedTerms: ['Canon', '캐논'] },
    { canonicalTerm: '소니', confirmedTerms: ['Sony', '소니'] },
  ]

  it.each([
    '캐논 24-70 무게 얼마예요?', '시그마 24-70 f2.8 무게 알려줘', 'RF 24-70 무게 알려줘', 'Sony 50mm f1.8 무게', 'RF 85mm 무게 얼마예요',
    'DJI RS4 프로 무게 알려줘', 'dji pocket 3 크리에이터 콤보 무게?', 'a7s mark3 센서 뭐야', 'X100 VI 센서 뭐예요', 'GR3 x 화면 뭐예요',
    'FX3 케이지 크기 알려줘', 'FX3 배터리 크기 알려줘', 'FX3 짐벌 적재 무게 몇키로야', 'FX3에 쓸 렌즈 무게 알려줘', 'FX3랑 A7M4 무게 알려줘',
    '이 카메라 무게 얼마예요', '제가 빌린 카메라 배터리 몇 개 들어있어요',
  ])('%s', (q) => {
    expect(judgeSpecQuestion(q, products, groups).kind).toBe('none')
  })

  it.each([
    ['소니 FX3 무게 얼마예요?', 'FX3'], ['캐논 RF 50mm 무게 알려줄래', 'RF 50mm F1.8 STM'], ['FX3 센서는 뭔가요', 'FX3'],
  ])('%s → 답한다', (q, name) => {
    const r = judgeSpecQuestion(q, products, groups)
    expect(r.kind === 'answer' && r.product.name).toBe(name)
  })
})

// 재검수: 정상 말투가 침묵하던 것과, 딸린 품목의 수치를 본체로 답하던 것
describe('judgeSpecQuestion — 말투와 딸린 품목', () => {
  const product: SpecProduct = {
    id: 'fx3', name: 'FX3', brand: 'Sony', category: 'camera',
    specs: [['무게', '715g'], ['크기', '129mm'], ['손떨림 보정', '5축'], ['저장 매체', 'CFexpress'], ['최단 촬영 거리', '20cm'], ['동영상', '4K 120p'], ['마운트', 'E'], ['오디오', '핸들'], ['화면', '3.0인치']].map(([key, value]) => ({ key, value })),
    components: [{ key: '배터리', value: '1개' }, { key: 'SD카드', value: '1개' }],
  }
  const kind = (q: string): string => judgeSpecQuestion(q, [product], []).kind

  it.each([
    '안녕하세요 FX3 무게 궁금해요', 'FX3 무게 좀 알 수 있을까요?', 'FX3 무게 알려주실 수 있나요?', 'FX3 무게 알고 싶습니다 알려주세요', 'FX3 무게 좀 여쭤볼게요 뭐예요?',
    'FX3 손떨림 보정 있나요?', 'FX3 저장 매체 뭐예요', 'FX3 최단 촬영 거리 알려주세요', 'FX3 SD카드도 같이 주나요?', 'FX3 4K 120프레임 되나요?', 'FX3 구성품 알려주세요', 'FX3 무게랑 마운트 알려줘',
  ])('답한다: %s', (q) => {
    expect(kind(q)).toBe('answer')
  })

  it.each([
    'FX3 마이크 무게 알려줘', 'FX3 메모리 무게 알려줘', 'FX3 마운트 크기 알려줘', 'FX3 단자 크기 알려줘', 'FX3 화면 무게 알려줘',
    'FX3 에어 무게 알려줘', 'FX3 이어 무게 알려줘', 'FX3 해드 무게 알려줘', 'FX3 주니어 무게 알려줘', 'FX3 수중 무게 알려줘',
  ])('답하지 않는다: %s', (q) => {
    expect(kind(q)).toBe('none')
  })
})
