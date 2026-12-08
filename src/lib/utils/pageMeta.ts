/**
 * pageMeta.ts — 페이지별 title·description 만들기 (2026-10-27)
 *
 * 검색엔진·AI 검색이 읽는 <head> 정보. app.html에 고정돼 있던 title·description은 모든 페이지에 같은 값이 나가고
 * 페이지 자신의 <title>과 겹쳐 title이 2개가 되므로 제거하고, 페이지마다 아래 값을 <svelte:head>에 넣는다.
 */

export const SITE_NAME = 'CRAZYSHOT'

/** 홈·상품 전체보기 제목 — <title>과 공유 카드(og:title)가 같은 값을 쓴다 */
export const HOME_PAGE_TITLE = '크레이지샷(CRAZYSHOT) — 카메라·촬영장비 비대면 렌탈'
export const PRODUCTS_PAGE_TITLE = '상품 전체보기 — CRAZYSHOT'

/** 홈 — 서비스 소개 */
export const HOME_META_DESCRIPTION =
  '카메라·렌즈·조명·드론·액션캠 대여는 크레이지샷. 온라인으로 예약하고 택배·퀵·무인보관함·방문 중 원하는 방법으로 받고 반납하세요. 구독 멤버십도 제공합니다.'

/** 상품 전체보기 */
export const PRODUCTS_META_DESCRIPTION =
  '크레이지샷에서 대여할 수 있는 카메라·렌즈·조명·드론·액션캠 등 촬영장비 전체 목록. 원하는 장비를 골라 비대면으로 예약하세요.'

/** 상품 전체·분류 목록의 제목과 설명 — 분류 이름이 없으면 전체 목록 값 */
export function buildProductListMeta(categoryName: string | null | undefined): { title: string; description: string } {
  const name = (categoryName ?? '').trim()
  if (!name) return { title: PRODUCTS_PAGE_TITLE, description: PRODUCTS_META_DESCRIPTION }
  return {
    title: `${name} 상품 목록 — ${SITE_NAME}`,
    description: `크레이지샷 ${name} 상품 목록. 원하는 장비를 골라 온라인으로 예약하세요.`,
  }
}

/** 상품 정보를 아직 못 읽었을 때(이름 없음) */
export const PRODUCT_FALLBACK_DESCRIPTION =
  '크레이지샷에서 촬영장비를 비대면으로 대여하세요. 상품 상세 정보와 대여 요금을 확인할 수 있습니다.'

const META_MAX = 155

/** 공백·줄바꿈·꺾쇠(<>)를 정리하고 max 글자 안으로 줄인다(넘으면 끝을 …로). 글자 수는 문자(코드포인트) 기준 — 이모지 같은 서로게이트 쌍을 중간에서 자르지 않는다 */
export function truncateMeta(text: string, max: number = META_MAX): string {
  const clean = text.replace(/[<>]/g, ' ').replace(/\s+/g, ' ').trim()
  const chars = Array.from(clean)
  if (chars.length <= max) return clean
  return `${chars.slice(0, max - 1).join('').trimEnd()}…`
}

/** "이름 — CRAZYSHOT" (구역 이름이 있으면 "이름 — 구역 — CRAZYSHOT") */
export function buildPageTitle(name: string | null | undefined, section?: string): string {
  const n = (name ?? '').replace(/\s+/g, ' ').trim()
  if (!n) return SITE_NAME
  return section ? `${n} — ${section} — ${SITE_NAME}` : `${n} — ${SITE_NAME}`
}

export interface ProductMetaInput {
  name?: string | null
  brand?: string | null
  categoryLabel?: string | null
  caption?: string | null
  /** 1일 대여 요금(원) */
  priceDay?: number | null
  saleOnly?: boolean | null
  salePrice?: number | null
}

function won(n: number): string {
  return `${Math.round(n).toLocaleString('ko-KR')}원`
}

function positive(n: number | null | undefined): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0
}

/** 상품 상세 description — 이름·분류·캡션·요금으로 상품마다 다른 한두 문장을 만든다 */
export function buildProductMetaDescription(p: ProductMetaInput): string {
  const name = (p.name ?? '').replace(/\s+/g, ' ').trim()
  if (!name) return PRODUCT_FALLBACK_DESCRIPTION

  const brand = (p.brand ?? '').trim()
  const label = (p.categoryLabel ?? '').trim()
  const sale = p.saleOnly === true
  const verb = sale ? '구매' : '대여'
  const brandPart = brand && !name.toLowerCase().includes(brand.toLowerCase()) ? ` (${brand})` : ''
  const head = label ? `${name}${brandPart} — ${label} ${verb}.` : `${name}${brandPart} ${verb}.`

  const sentences = [head]
  const caption = truncateMeta(p.caption ?? '', 200).replace(/[.。]+$/, '')
  if (caption) sentences.push(`${caption}.`)
  if (sale) {
    if (positive(p.salePrice)) sentences.push(`판매가 ${won(p.salePrice)}.`)
    sentences.push('크레이지샷에서 구매하세요.')
  } else {
    if (positive(p.priceDay)) sentences.push(`1일 ${won(p.priceDay)}부터.`)
    sentences.push('크레이지샷에서 비대면으로 예약하세요.')
  }
  return truncateMeta(sentences.join(' '), META_MAX)
}

/** 크레이지로그·하입팩·멤버십·도움말 — 제목은 화면에 이미 쓰던 값 그대로(2026-12-02) */
export const CRAZYLOG_PAGE_TITLE = '크레이지로그 — CRAZYSHOT'
export const CRAZYLOG_LIST_PAGE_TITLE = '크레이지로그 목록 — CRAZYSHOT'
export const HYPE_PACK_PAGE_TITLE = '하입팩 — CRAZYSHOT'
export const MEMBERS_PAGE_TITLE = 'Members — CrazyShot'
export const HELP_PAGE_TITLE = 'Help Center | CRAZYSHOT'

export const CRAZYLOG_META_DESCRIPTION =
  '촬영장비 리뷰와 유튜브 채널 소식, 최신 촬영 트렌드를 만나는 크레이지샷 크레이지로그. 대여 예약 전에 참고하면 좋은 콘텐츠를 살펴보세요.'
export const CRAZYLOG_LIST_META_DESCRIPTION =
  '크레이지샷 크레이지로그 전체 글 목록. 촬영장비 리뷰와 촬영 이야기를 검색하고 최신 글을 확인하세요.'
export const HYPE_PACK_META_DESCRIPTION =
  '테마별로 묶은 촬영장비 구성, 크레이지샷 하입팩. 원하는 촬영 테마를 골라 필요한 장비를 비대면으로 대여하세요.'
export const MEMBERS_META_DESCRIPTION =
  'CrazyShot 멤버십 — 촬영장비 구독 서비스. Easy, Pop, Crazy 플랜으로 나에게 맞는 혜택을 누리세요.'
export const HELP_META_DESCRIPTION = '크레이지샷 렌탈 FAQ — 예약, 배송, 장비 관리, 멤버십 자주 묻는 질문'

/** 하입팩 테마 상세 — 테마에 등록된 소개 문구가 있으면 그것, 없으면 테마 이름으로 만든다 */
export function buildThemeMetaDescription(title: string | null | undefined, subCopy: string | null | undefined): string {
  const sub = truncateMeta(subCopy ?? '')
  if (sub) return sub
  const name = truncateMeta(title ?? '', 60)
  return name ? `${name} 테마의 촬영장비를 모은 크레이지샷 하입팩. 필요한 장비를 비대면으로 대여하세요.` : HYPE_PACK_META_DESCRIPTION
}

/** 크레이지로그 글 — 본문의 글자 블록에서 앞부분을 뽑는다. 글자가 없으면(사진·영상만) 제목으로 만든다 */
export function buildPostMetaDescription(title: string | null | undefined, blocks: readonly unknown[] | null | undefined): string {
  const parts: string[] = []
  for (const block of blocks ?? []) {
    if (!block || typeof block !== 'object') continue
    const b = block as { type?: unknown; html?: unknown; content?: unknown }
    const raw = b.type === 'text' ? b.html : b.type === 'html' ? b.content : null
    if (typeof raw !== 'string') continue
    parts.push(
      raw
        .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/<[^>]*>/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"'),
    )
    if (parts.join(' ').length > 600) break
  }
  const text = truncateMeta(parts.join(' '))
  if (text) return text
  const name = truncateMeta(title ?? '', 100)
  return name ? `${name} — 크레이지샷 크레이지로그` : CRAZYLOG_META_DESCRIPTION
}
