// 공동현관 출입번호 조회 — 서버 전용 표(reservation_frontdoor_passwords, Migration #833)에서만 읽는다.
// 예약 표(rental_reservations)는 CMS 직원 계정이 브라우저에서 직접 읽을 수 있어, 출입번호를 그 표에 두지 않는다.
// 호출하는 쪽이 권한(매니저 이상·두발히어로 전달 등)을 먼저 확인한다 — 이 함수는 권한을 보지 않는다.

/** 서버(service_role) 클라이언트 — getReservationForDhero 의 AnySupabaseClient 와 같은 모양(조회 결과는 아래에서 직접 좁힌다) */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type FrontdoorDb = { from: (table: string) => any }

function clean(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v : null
}

/** 값이 없거나 조회에 실패하면 null(fail-soft — 출입번호만 비어 보인다) */
export async function readFrontdoorPassword(admin: FrontdoorDb, reservationId: number): Promise<string | null> {
  try {
    const { data, error } = await admin
      .from('reservation_frontdoor_passwords')
      .select('password')
      .eq('reservation_id', reservationId)
      .maybeSingle()
    const v = error ? null : clean((data as { password?: unknown } | null)?.password)
    if (v) return v
  } catch { /* 아래 옛 칸 조회로 */ }

  // 전환 기간(#833 적용 전 배포·#834 적용 전) — 옛 칸에 남은 값. #834 적용 뒤에는 항상 비어 있다.
  try {
    const { data } = await admin
      .from('rental_reservations')
      .select('pickup_frontdoor_password')
      .eq('id', reservationId)
      .maybeSingle()
    return clean((data as { pickup_frontdoor_password?: unknown } | null)?.pickup_frontdoor_password)
  } catch {
    return null
  }
}
