/**
 * 출고 버튼 → 출고검수 → 등록확인 → 출고 (2026-12-23, Stephen 지시, Migration #934)
 */
import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { parseReleaseChecklist } from '$lib/server/releaseInspection'
import { nextLabel, nextStatus } from '$lib/utils/rentalTransition'

const ITEMS = [{ key: 'body' }, { key: 'accessories' }, { key: 'i_1234abcd' }]
const read = (p: string): string => readFileSync(p, 'utf8')
const panel = read('src/lib/components/cms/RentalDetailPanel.svelte')

describe('출고검수 체크리스트', () => {
  it('묶음마다 대여관리에 등록된 항목만, 중복 없이 받는다', () => {
    expect(parseReleaseChecklist([{ block: 0, items: ['body', 'body', 'hacked', 3] }, { block: 2, items: ['i_1234abcd'] }, { block: 1, items: [] }], ITEMS))
      .toEqual([{ block: 0, items: ['body'] }, { block: 2, items: ['i_1234abcd'] }])
  })
  it('묶음이 생기기 전에 저장된 목록은 첫 묶음으로 읽는다', () => {
    expect(parseReleaseChecklist(['body', 'accessories'])).toEqual([{ block: 0, items: ['body', 'accessories'] }])
  })
  it('체크하지 않았거나 형식이 다르면 빈 목록(반납검수처럼 선택 사항)', () => {
    for (const raw of [undefined, null, 'body', [], [{ block: -1, items: ['body'] }], [{ block: 0, items: 'body' }]]) expect(parseReleaseChecklist(raw, ITEMS)).toEqual([])
  })
  it('등록확인 서버가 대여관리 항목으로 걸러 저장한다', () => {
    const src = read('src/routes/api/cms/reservations/[id]/release-inspection/confirm/+server.ts')
    expect(src).toContain('loadReturnInspectionItems(admin)')
    expect(src).toMatch(/update\(\{ confirmed_at: now, confirmed_by: session\.user\.id, checklist, updated_at: now \}\)/)
  })
})

describe('출고 버튼 → 출고검수 흐름', () => {
  it('계약완료 단계의 하단 버튼은 출고하지 않고 출고검수 카드로 보낸다', () => {
    expect(panel).toMatch(/type=\{row\.status === 'confirmed' \? 'button' : 'submit'\}/)
    expect(panel).toMatch(/onclick=\{row\.status === 'confirmed' \? openReleaseInspection : undefined\}/)
    expect(panel).toContain('class:is-focus={relFocus}')
  })
  it('확인창 → 고객 채팅 전달 → 출고 순서이고, 전달이 실패하면 출고하지 않는다', () => {
    const ask = panel.indexOf('if (releaseMessage && !approved && !window.confirm(releaseMessage)) { cancel(); return }')
    const deliver = panel.indexOf("if (row.status === 'confirmed' && !(await confirmRelease('release', true))) { cancel(); return }")
    expect(ask).toBeGreaterThan(-1)
    expect(deliver).toBeGreaterThan(ask)
  })
  it('고객에게 전달했지만 아직 계약완료면 등록확인을 다시 누를 수 있다', () => {
    expect(panel).toContain("const relDone = $derived(!!relConfirmed && row.status !== 'confirmed')")
  })
  it('출고 뒤 목록은 예약이 옮겨간 칩으로 이동한다', () => {
    const page = read('src/routes/cms/rentals/+page.svelte')
    expect(page).toContain('onreleased={openAfterRelease}')
    expect(page).toContain('goto(`/cms/rentals?selected=${id}`')
  })
})

describe('방문 수령 — 출고검수 → 출고중 → 수령완료 → 대여중 (Migration #936)', () => {
  it('출고검수를 마치면 출고중, 수령완료를 누르면 대여중', () => {
    expect(nextStatus('confirmed', 'visit')).toBe('shipped')
    expect(nextStatus('shipped', 'visit')).toBe('in_use')
    expect(nextLabel('confirmed', 'visit')).toBe('방문 출고 처리')
    expect(nextLabel('shipped', 'visit')).toBe('수령완료')
    expect(nextLabel('shipped', 'crazydelivery')).toBe('배송완료 확인')
  })
  it('수령완료 뒤에도 목록이 옮겨간 칩으로 이동하고, 버튼은 출고 버튼 자리에 그대로 있다', () => {
    expect(panel).toContain("const movingId = row.status === 'confirmed' || (row.status === 'shipped' && actionPickupMethod === 'visit') ? row.reservation_id : null")
    expect(panel).toContain("style:order={row.status === 'shipped' && actionPickupMethod !== 'visit' ? 1 : null}")
  })
  it('단건 처리도 방문 수령에는 발송 안내를 보내지 않는다', () => {
    const src = read('src/routes/cms/reservation/+page.server.ts')
    expect(src).toContain('opts.skipNotify || (await skipsShipmentNotice(admin, reservationId, newStatus))')
  })
  it('저장소: 방문 수령의 출고중을 허용하고(배포 전 화면의 바로 대여중도 유지), 되돌리기는 출고중으로', () => {
    const sql = read('supabase/migrations/20261223160000_936_visit_pickup_via_shipped.sql')
    expect(sql).toMatch(/WHEN 'confirmed'\s+THEN 'shipped'/)
    expect(sql).toContain("v_current_status = 'confirmed' AND v_pickup_method = 'visit' AND p_new_status = 'in_use'")
    expect(sql).toContain("v_current_status = 'in_use' AND v_return_method = 'visit' AND p_new_status = 'return_requested'")
    expect(sql).toMatch(/WHEN 'in_use'\s+THEN 'shipped'/)
    for (const f of ['update_reservation_status(bigint, text)', 'revert_reservation_status(bigint, text, uuid, text)']) {
      expect(sql).toContain(`REVOKE ALL ON FUNCTION public.${f} FROM PUBLIC, anon, authenticated;`)
      expect(sql).toContain(`GRANT EXECUTE ON FUNCTION public.${f} TO service_role;`)
    }
  })
})

describe("단계 이름 '출고중'", () => {
  it('화면에 보이는 단계 이름에 옛 이름이 남아 있지 않다', () => {
    const files = [
      'src/lib/components/common/RentalJourneyStepper.svelte', 'src/routes/cms/rentals/+page.svelte', 'src/routes/cms/mobile/+page.svelte',
      'src/routes/cms/mobile/rentals/+page.svelte', 'src/routes/cms/mobile/qr/[product_id]/+page.svelte', 'src/lib/components/cms/CustomerDetailPanel.svelte',
      'src/lib/components/chat/CustomerDetailPanel.svelte', 'src/lib/components/chat/AdminChatPanel.svelte', 'src/lib/components/cms/ProductDetailPanel.svelte',
      'src/routes/cms/products/+page.svelte', 'src/lib/components/cms/dashboard/CmsDashboardTodayStats.svelte', 'src/lib/utils/rentalRevert.ts',
      'src/lib/components/account/PcRentalPanel.svelte', 'src/routes/account/rental/+page.svelte', 'src/routes/account/rental/[id]/+page.svelte',
      'src/lib/server/crazychat/query.ts',
    ]
    for (const f of files) {
      const src = read(f)
      expect(src, f).not.toMatch(/'[^'\n]*반출 ?중[^'\n]*'|>반출중 \{/)
      expect(src, f).not.toMatch(/(shipped|label): '배송중'/)
      expect(src, f).toMatch(/출고 ?중/)
    }
  })
})

describe('방문 수령은 [수령완료]로만 대여중이 된다', () => {
  it('출고중에 계약서 서명이 들어와도 방문 예약은 대여중으로 바꾸지 않는다', () => {
    const sign = readFileSync('src/routes/api/contracts/[token]/sign/+server.ts', 'utf8')
    expect(sign).toContain("currentReservation?.status === 'shipped' && currentReservation.pickup_method !== 'visit'")
    expect(sign).toContain(".select('status, pickup_method')")
  })
})
