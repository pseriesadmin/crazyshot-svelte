// 대여 라이프사이클 상태 전환 규칙 (rental-lifecycle.md nextStatus()/nextLabel() 정본)
// RentalDetailPanel.svelte(/cms/rentals, /cms/reservation)와
// cms/mobile/qr/[product_id](모바일 QR 반출납)이 동일 로직을 공유한다.

// 수령은 방식과 무관하게 출고중(shipped)을 거친다 — 방문 수령도 출고검수로 미리 준비해 두고 고객이 받으면 대여중(2026-12-23, Migration #936)
export function nextStatus(s: string, _pickupMethod?: string | null, returnMethod?: string | null): string | null {
  // 방문 반납: 어드민이 현장 반납 확인 → return_requested 단계 스킵, in_use → returned 직접 전환
  if (s === 'in_use' && returnMethod === 'visit') return 'returned'
  const map: Record<string, string> = {
    confirmed:        'shipped',
    shipped:          'in_use',
    in_use:           'return_requested',
    return_requested: 'returned',
    // returned → completed 는 없다(2026-10-17, Migration #724): 완료는 검수 탭의 [반납 검수 승인]으로만 진행한다
  }
  return map[s] ?? null
}

export function nextLabel(s: string, pickupMethod?: string | null, returnMethod?: string | null): string {
  if (s === 'confirmed') {
    return pickupMethod === 'visit' ? '방문 출고 처리' : '배송 출고 등록'
  }
  if (s === 'shipped') {
    return pickupMethod === 'visit' ? '수령완료' : '배송완료 확인'
  }
  if (s === 'in_use') {
    // 방문 반납: 현장 즉시 반납완료 처리 / 택배·퀵: 고객 채팅 반납접수 후 처리
    return returnMethod === 'visit' ? '방문 반납 처리' : '반납 접수'
  }
  if (s === 'return_requested') {
    // 방식별 운영자 확인 문구(2026-10-17): 택배류는 집하지에서 직접 회수, 무인함은 현장 회수 확인 — 전환 결과(returned)는 그대로
    if (returnMethod === 'locker') return '무인함 회수 확인'
    if (returnMethod === 'epost' || returnMethod === 'delivery' || returnMethod === 'crazydelivery' || returnMethod === 'airport') return '집하지 회수 확인'
    return '반납 처리'
  }
  return '다음 단계'
}

/** 아직 나가지 않은 상품 — 출고검수 사진이 있어야 출고할 수 있다(2026-12-23, Stephen 지시). 취소·만료됐거나 QR 등으로 먼저 나간 상품은 제외 */
export function needsReleasePhoto(status: string): boolean {
  return status === 'pending' || status === 'hold' || status === 'confirmed'
}

// 출고(계약완료 → 출고중) 버튼을 누르기 전에 띄우는 확인창 문구. 출고가 아니면 null(확인창 없음).
// 확인창 없이 한 번 눌러 대여일 이틀 전에 출고되고 고객 알림까지 나간 일(2026-12-22)의 재발 방지.
export function releaseConfirmMessage(
  target: {
    status: string
    pickupMethod?: string | null
    startDate?: string | null
    reservationCode?: string | null
    itemCount?: number | null
    /** 고객 안내 없이 출고되는 경로(방문 수령 QR 스캔)면 false */
    notifiesCustomer?: boolean
  },
  now: Date = new Date(),
): string | null {
  if (target.status !== 'confirmed') return null

  const lines = [`${nextLabel(target.status, target.pickupMethod)}를 진행할까요?`]
  if (target.reservationCode) lines.push(`예약번호: ${target.reservationCode}`)
  if ((target.itemCount ?? 1) > 1) lines.push(`같은 주문의 ${target.itemCount}개 상품이 함께 처리됩니다.`)

  // 날짜 비교는 한국 시각 기준 (en-CA 형식 = YYYY-MM-DD)
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(now)
  const start = target.startDate?.slice(0, 10)
  if (start && start > today) {
    const days = Math.round((Date.parse(start) - Date.parse(today)) / 86_400_000)
    lines.push('', `⚠️ 대여 시작일(${start}) ${days}일 전입니다.`)
  }

  if (target.notifiesCustomer !== false) lines.push('', '진행하면 고객에게 알림이 발송됩니다.')
  return lines.join('\n')
}
