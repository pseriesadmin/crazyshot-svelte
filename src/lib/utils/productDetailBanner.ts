/**
 * 상품상세 배너 — 저장값(cms_settings 'product_detail_banner') 정규화·검증·노출 선택.
 * 값 구조: { mode: 'random' | 'fixed', items: ProductDetailBanner[] }
 *   · random — 노출 중인 배너 중 무작위 1개 / fixed — 노출 중인 배너 중 목록 맨 위 1개
 */
import { safeNoticeLink } from '$lib/utils/noticeLink'
import { isHexColor } from '$lib/utils/badgeColor'

export const DETAIL_BANNER_KEY = 'product_detail_banner'
export const DETAIL_BANNER_NAME_MAX = 40
export const DETAIL_BANNER_TEXT_MAX = 60
export const DETAIL_BANNER_LINK_MAX = 300

export type DetailBannerMode = 'random' | 'fixed'
export type DetailBannerType = 'text' | 'image'
export type DetailBannerLinkType = 'internal' | 'external'
export type DetailBannerIconPosition = 'before' | 'after'

export interface ProductDetailBanner {
  id: string
  name: string
  type: DetailBannerType
  image_url: string
  /** 모바일 전용 이미지(선택) — 비어 있으면 image_url 을 그대로 쓴다 */
  image_url_mobile: string
  text: string
  text_color: string
  bg_color: string
  /** 텍스트형 문구 옆에 붙이는 썸네일·아이콘 이미지(선택) */
  icon_url: string
  icon_position: DetailBannerIconPosition
  link_type: DetailBannerLinkType
  link: string
  /** 내부 링크를 새 탭으로 열기 — 외부 링크는 이 값과 무관하게 항상 새 탭 */
  new_tab: boolean
  is_active: boolean
}

export interface DetailBannerSettings {
  mode: DetailBannerMode
  items: ProductDetailBanner[]
}

/** 선택한 방식(내부/외부)에 맞는 안전한 주소면 그대로, 아니면 null */
export function checkDetailBannerLink(type: DetailBannerLinkType, link: string): string | null {
  if (link.length > DETAIL_BANNER_LINK_MAX) return null
  const safe = safeNoticeLink(link)
  if (!safe) return null
  return (type === 'internal') === safe.startsWith('/') ? safe : null
}

export type DetailBannerCheck =
  | { ok: true; banner: ProductDetailBanner }
  | { ok: false; error: string }

/** 입력·저장값 1건 검증 — 화면이 보낸 값과 저장돼 있던 값에 같은 규칙을 적용한다 */
export function checkDetailBanner(raw: unknown): DetailBannerCheck {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

  const id = str(o.id)
  const name = str(o.name)
  const type: DetailBannerType = o.type === 'image' ? 'image' : 'text'
  const linkType: DetailBannerLinkType = o.link_type === 'external' ? 'external' : 'internal'
  const imageUrl = str(o.image_url)
  const mobileUrl = str(o.image_url_mobile)
  const text = str(o.text)
  const textColor = str(o.text_color)
  const bgColor = str(o.bg_color)
  const iconUrl = type === 'text' ? str(o.icon_url) : ''
  const iconPosition: DetailBannerIconPosition = iconUrl && o.icon_position === 'after' ? 'after' : 'before'
  const rawLink = str(o.link)

  if (!id) return { ok: false, error: '배너를 찾을 수 없어요.' }
  if (!name) return { ok: false, error: '배너 이름을 입력해 주세요.' }
  if (Array.from(name).length > DETAIL_BANNER_NAME_MAX) return { ok: false, error: `배너 이름은 ${DETAIL_BANNER_NAME_MAX}자 이하로 입력해 주세요.` }
  if (type === 'image' && !imageUrl.startsWith('https://')) return { ok: false, error: '배너 이미지를 올려 주세요.' }
  if (type === 'image' && mobileUrl && !mobileUrl.startsWith('https://')) return { ok: false, error: '모바일 이미지를 다시 올려 주세요.' }
  if (type === 'text') {
    if (!text) return { ok: false, error: '배너 문구를 입력해 주세요.' }
    if (Array.from(text).length > DETAIL_BANNER_TEXT_MAX) return { ok: false, error: `배너 문구는 ${DETAIL_BANNER_TEXT_MAX}자 이하로 입력해 주세요.` }
    if (!isHexColor(textColor) || !isHexColor(bgColor)) return { ok: false, error: '글자색과 배경색을 선택해 주세요.' }
    if (iconUrl && !iconUrl.startsWith('https://')) return { ok: false, error: '아이콘 이미지를 다시 올려 주세요.' }
  }
  const link = rawLink ? checkDetailBannerLink(linkType, rawLink) : ''
  if (link === null) {
    return { ok: false, error: linkType === 'internal' ? '내부 링크는 / 로 시작하는 주소만 입력할 수 있어요.' : '외부 링크는 https:// 주소만 입력할 수 있어요.' }
  }

  return {
    ok: true,
    banner: {
      id,
      name,
      type,
      image_url: type === 'image' ? imageUrl : '',
      image_url_mobile: type === 'image' ? mobileUrl : '',
      text: type === 'text' ? text : '',
      text_color: type === 'text' ? textColor : '',
      bg_color: type === 'text' ? bgColor : '',
      icon_url: iconUrl,
      icon_position: iconPosition,
      link_type: linkType,
      link,
      new_tab: link !== '' && linkType === 'internal' && (o.new_tab === true || o.new_tab === 'true'),
      is_active: o.is_active !== false,
    },
  }
}

/** 고객 화면에서 새 탭으로 여는 배너인가 */
export function opensInNewTab(banner: ProductDetailBanner): boolean {
  return banner.link !== '' && (banner.link_type === 'external' || banner.new_tab)
}

/** 저장값 → 안전한 설정(깨진 항목은 버린다) */
export function normalizeDetailBanner(raw: unknown): DetailBannerSettings {
  const o = (raw && typeof raw === 'object' ? raw : {}) as { mode?: unknown; items?: unknown }
  const items: ProductDetailBanner[] = []
  for (const it of Array.isArray(o.items) ? o.items : []) {
    const checked = checkDetailBanner(it)
    if (checked.ok) items.push(checked.banner)
  }
  return { mode: o.mode === 'fixed' ? 'fixed' : 'random', items }
}

/** 이번에 보여줄 배너 1개(없으면 null) */
export function pickDetailBanner(settings: DetailBannerSettings, rand: () => number = Math.random): ProductDetailBanner | null {
  const active = settings.items.filter((b) => b.is_active)
  if (active.length === 0) return null
  if (settings.mode === 'fixed') return active[0]
  return active[Math.min(active.length - 1, Math.floor(rand() * active.length))]
}
