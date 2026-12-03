// 고객 화면 상품 카드용 '모바일 전용 대표 이미지' 일괄 조회 — 화면에 내려가는 상품 id 묶음으로 1회만 조회한다(N+1 금지).
// 모바일 전용 이미지(products.mobile_images = [{src, url, enabled?, primary?}], src = PC image_urls 값)는 PC 이미지를 모바일 비율로 다시 만든 것이다.
// 공개 읽기는 products_public_read(노출 중인 부모 상품만) 정책이 막아 준다. 실패해도 화면은 PC 이미지 그대로 정상 표시(fail-soft).

import { isLiveMobileSrc, isSoloMobileSrc } from '$lib/utils/mobileImages'

export const MAX_MOBILE_IMAGE_PRODUCT_IDS = 200

export type MobileImageMap = Record<string, string>

interface MobileImageEntry {
  src?: unknown
  url?: unknown
  enabled?: unknown
  primary?: unknown
}

interface QueryClient {
  from: (table: string) => {
    select: (cols: string) => {
      in: (col: string, ids: string[]) => PromiseLike<{ data: unknown; error: unknown }>
    }
  }
}

function usableEntries(mobileImages: unknown): Array<MobileImageEntry & { url: string }> {
  if (!Array.isArray(mobileImages)) return []
  return (mobileImages as MobileImageEntry[]).filter(
    (m): m is MobileImageEntry & { url: string } =>
      !!m && typeof m === 'object' && typeof m.url === 'string' && m.url !== '' && m.enabled !== false,
  )
}

function firstPcImage(imageUrls: unknown): string | null {
  return Array.isArray(imageUrls) && typeof imageUrls[0] === 'string' ? imageUrls[0] : null
}

/**
 * 카드 대표 이미지로 쓸 모바일 전용 이미지 주소를 고른다(없으면 null → 호출부가 PC 이미지 사용).
 * 1순위: 모바일 대표(primary)로 지정한 이미지 / 2순위: PC 첫 이미지와 짝지어진 모바일 이미지 / PC 이미지가 없으면 첫 모바일 전용 이미지.
 * 사용 안 함(enabled === false)·주소 없음은 제외한다.
 */
export function pickMobileRepresentativeImage(imageUrls: unknown, mobileImages: unknown): string | null {
  const usable = usableEntries(mobileImages)
  if (usable.length === 0) return null
  // PC 이미지와 연결이 끊긴 항목은 대표로 남아 있어도 무시(CMS 표시·상품상세와 같은 기준)
  const primary = usable.find((m) => m.primary === true && typeof m.src === 'string' && isLiveMobileSrc(m.src, imageUrls))
  if (primary) return primary.url
  const first = firstPcImage(imageUrls)
  // PC 이미지가 하나도 없으면 첫 번째로 올린 모바일 전용 이미지가 대표
  if (!first) return usable.find((m) => typeof m.src === 'string' && isSoloMobileSrc(m.src))?.url ?? null
  return usable.find((m) => m.src === first)?.url ?? null
}

/**
 * PC 폭 카드 이미지 — PC 첫 이미지와 짝지어진 모바일 비율 이미지(없으면 null → PC 이미지).
 * 직접 지정한 모바일 대표(primary)와 모바일 전용 이미지는 PC 에 쓰지 않는다.
 */
export function pickPcCardImage(imageUrls: unknown, mobileImages: unknown): string | null {
  const first = firstPcImage(imageUrls)
  if (!first) return null
  return usableEntries(mobileImages).find((m) => m.src === first)?.url ?? null
}

export interface CardImageMaps {
  pc: MobileImageMap
  mobile: MobileImageMap
}

export async function loadCardImageMaps(client: unknown, productIds: Array<string | null | undefined>): Promise<CardImageMaps> {
  const maps: CardImageMaps = { pc: {}, mobile: {} }
  const ids = [...new Set(productIds.filter((v): v is string => typeof v === 'string' && v !== ''))].slice(0, MAX_MOBILE_IMAGE_PRODUCT_IDS)
  if (ids.length === 0) return maps
  try {
    const { data, error } = await (client as QueryClient).from('products').select('id, image_urls, mobile_images').in('id', ids)
    if (error || !Array.isArray(data)) return maps
    for (const r of data as Array<{ id: string; image_urls: unknown; mobile_images: unknown }>) {
      const mobile = pickMobileRepresentativeImage(r.image_urls, r.mobile_images)
      if (mobile) maps.mobile[r.id] = mobile
      const pc = pickPcCardImage(r.image_urls, r.mobile_images)
      if (pc) maps.pc[r.id] = pc
    }
    return maps
  } catch {
    return { pc: {}, mobile: {} }
  }
}

export async function loadMobileImageMap(client: unknown, productIds: Array<string | null | undefined>): Promise<MobileImageMap> {
  return (await loadCardImageMaps(client, productIds)).mobile
}
