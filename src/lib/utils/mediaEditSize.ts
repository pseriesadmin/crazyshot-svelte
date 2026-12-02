/** 이미지 편집(MediaViewer) 작업 캔버스의 면적 상한 — 1200×8000. iOS canvas 한도(약 1,670만 px)보다 작게 둔다 */
export const MAX_EDIT_AREA = 1200 * 8000

/** 원본을 편집 작업 크기로 줄이는 비율 — 긴 변 상한과 면적 상한을 함께 지킨다(확대하지 않음) */
export function editBaseRatio(w: number, h: number, maxSide: number): number {
  return Math.min(1, maxSide / Math.max(w, h), Math.sqrt(MAX_EDIT_AREA / (w * h)))
}
