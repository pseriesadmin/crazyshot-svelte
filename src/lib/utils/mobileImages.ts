// products.mobile_images = [{src, url, enabled?, primary?}]
// src 는 보통 짝이 되는 PC 이미지 주소(image_urls 값)다. 'solo:' 로 시작하면 PC 이미지 없이 모바일에만 등록한 이미지다.

const SOLO_PREFIX = 'solo:'

export interface MobileImageItem {
  src: string
  url: string
  primary?: boolean
}

export function isSoloMobileSrc(src: string): boolean {
  return src.startsWith(SOLO_PREFIX)
}

/** 지금도 화면에 칸이 있는 항목인지 — 짝 없는 모바일 전용이거나, 짝인 PC 이미지가 목록에 남아 있어야 한다 */
export function isLiveMobileSrc(src: string, imageUrls: unknown): boolean {
  return isSoloMobileSrc(src) || (Array.isArray(imageUrls) && imageUrls.includes(src))
}

export function newSoloSrc(): string {
  return `${SOLO_PREFIX}${crypto.randomUUID()}`
}

/** CMS 모바일 칸·뷰어의 순서 — PC 순서대로 짝이 있는 것, 그 뒤에 짝 없는 것 */
export function orderedMobileSrcs(imageUrls: string[], list: MobileImageItem[]): string[] {
  const paired = imageUrls.filter((u) => !!u && list.some((m) => m.src === u))
  return [...paired, ...list.filter((m) => isSoloMobileSrc(m.src)).map((m) => m.src)]
}

/** 고객 모바일 헤더에 PC 이미지 외에 더 보여줄 이미지 — 모바일 대표로 지정한 것이 있으면 맨 앞(first) */
export function soloMobileHero(list: MobileImageItem[]): { urls: string[]; first: boolean } {
  const solos = list.filter((m) => isSoloMobileSrc(m.src) && !!m.url)
  const primary = solos.find((m) => m.primary)
  const ordered = primary ? [primary, ...solos.filter((m) => m !== primary)] : solos
  return { urls: ordered.map((m) => m.url), first: !!primary }
}
