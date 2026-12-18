// HEIC(아이폰 사진 형식) 변환 — 브라우저가 그리지 못하는 HEIC 이미지를 뷰어에서 볼 수 있게 JPEG 로 바꾼다.
// 변환 프로그램(heic-to, 약 3MB)은 HEIC 를 실제로 열 때만 내려받는다(동적 import) — 평소 화면 속도에는 영향이 없다.
// 저장된 원본은 바꾸지 않는다(보기 전용 임시 변환).

/** 변환 결과 JPEG 화질(0~1) */
export const HEIC_JPEG_QUALITY = 0.9

/**
 * url 의 파일이 HEIC 이면 JPEG 로 변환해 임시 주소(objectURL)를 돌려준다.
 * HEIC 가 아니거나 내려받기·변환이 실패하면 null — 호출부가 "불러올 수 없어요"를 보여 준다.
 * 돌려받은 주소는 쓴 뒤 URL.revokeObjectURL 로 해제해야 한다.
 */
export async function convertHeicUrlToJpeg(url: string): Promise<string | null> {
  try {
    const res = await fetch(url)
    if (!res.ok) return null
    const blob = await res.blob()
    const { isHeic, heicTo } = await import('heic-to')
    if (!(await isHeic(new File([blob], 'image.heic', { type: blob.type })))) return null
    const jpeg = await heicTo({ blob, type: 'image/jpeg', quality: HEIC_JPEG_QUALITY })
    return URL.createObjectURL(jpeg)
  } catch {
    return null
  }
}
