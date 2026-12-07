<script lang="ts">
  import { untrack, tick } from 'svelte';
  import { goto, invalidateAll } from '$app/navigation';
  import { slide, fly } from 'svelte/transition';
  import type { PageData } from './$types';
  import SubGnb from '$lib/components/common/SubGnb.svelte';
  import CheckIcon from '$lib/components/common/CheckIcon.svelte';
  import BundleComponentToggle from '$lib/components/products/BundleComponentToggle.svelte';
  import { cartDraftKey, isDraftEmpty, parseDraft, serializeDraft, type CartRentalDraftInput } from '$lib/utils/cartRentalDraft';
  import CalendarGrid from '$lib/components/common/CalendarGrid.svelte';
  import { firstCartSubmitBlocker, firstCartSubmitBlockerTarget, type CartBlockerTarget, type CartSubmitBlockerInput } from '$lib/utils/cartSubmitBlocker';
  import TimePickerGrid from '$lib/components/common/TimePickerGrid.svelte';
  import { resolveLeadRule, isPickupDateBlocked, minPickupDate, maxReturnDate as calcMaxReturnDate, leadTimeMessage, stripServerGuardPrefix } from '$lib/utils/pickupLeadTime';
  import { pickupTimeLimits, returnTimeLimits, isTimeWithinLimits, isReturnNotAfterPickup } from '$lib/utils/pickupTimeRules';
  import { rememberSubmitted, splitResubmit } from '$lib/utils/cartResubmit';
  import { calcEarnPoints, calcEarnBase } from '$lib/utils/cartEarnPoints';
  import { calcVatForCart, couponDaysLeft } from '$lib/utils/cartCouponPoints';
  import { DEFAULT_POINT_USE_RULES, normalizePointUse, maxUsablePoints, describePointUseRules, type PointUseRules } from '$lib/utils/pointUseRules';
  import { isCartFormComplete, isCartFormEmpty, isCustomerAndAddressComplete, missingCartFormFields } from '$lib/utils/cartFormCompleteness';
  import { calcStackedCouponDiscount, canAddCoupon, type StackableCoupon } from '$lib/utils/couponStacking';
  import { checkCouponOrderConditions, couponConditionMessage, hasOrderCondition, type CouponOrderContext, type CouponOrderReason } from '$lib/utils/couponOrderConditions';
  import PostcodeSearchButton from '$lib/components/common/PostcodeSearchButton.svelte';
  import { supabase } from '$lib/services/supabase';
  import { isAddressInDeliveryArea, type DeliveryAreaLike } from '$lib/utils/deliveryArea';
  import { csToast } from '$lib/utils/toast';
  import { browser } from '$app/environment';
  import { env as publicEnv } from '$env/dynamic/public';
  import { isLockerHour } from '$lib/utils/lockerTimeRange';
  import { calcShippingFee, calcShippingDiscountRate, applyShippingDiscount, isRoundTripShippingFee, isFreeDeliveryCouponBlocked, computeReturnVisibleTabs, type ShippingFeeItem, type DeliveryFeeDiscountTier, type DiscountConditionItem } from '$lib/utils/cartShippingFee';
  import { calcRentalDays, calcRentalFee, calcFirstDayFee, hasFullRentalDay, calcRentalPeriodParts, computeCartTotalMinutes, calcHolidayExtension, calcHolidayExtraFee, calcOptionsHolidayExtraFee } from '$lib/utils/cartRentalFee';
  import { toDeliveryMethod, isMethodSelectionValid } from '$lib/utils/cartMethodSelection';
  import { syncItemsWithGroups } from '$lib/utils/cartLineGrouping'
  import { fireAndLog } from '$lib/utils/fireAndLog';
  import { buildEditOrderLines, buildEditOrderBody, formatAmountChangedToast, type EditLineInput, type EditLineValues } from '$lib/utils/cartEditMode';
  import { planFollowOptionSync, withFollowOptionQty } from '$lib/utils/followOptionSync';
  import { cartPolicyBlockMessage } from '$lib/utils/cartPolicyBlocker';
  import { parsePriceDisplayMode, priceDisplayLabel } from '$lib/utils/priceDisplayMode';
  import { deriveCartMode, getPurchaseReservationDates, isRentalLine } from '$lib/utils/cartPurchaseMode';
  import {
    resolveParentProductId,
    clampToAvailableStock,
  } from '$lib/services/reservationHelper';

  function readInputValue(event: { currentTarget: { value: string } }): string {
    return event.currentTarget.value;
  }

  interface Props { data: PageData }
  let { data }: Props = $props();

  // 결합상품 옵션의 구성상품 펼침 상태 — 카드형·목록형이 함께 쓴다
  let openBundleOptions = $state<Record<string, boolean>>({});

  // ── Types
  // 5탭 배송 방식 (PRD.1.2.2 Zone2 기준) — ShipmentMethodEnum 정합
  // 'delivery'(택배)는 CMS 대여방식 옵션(METHOD_KEYS)엔 있었으나 이 유니언에 누락돼 있던
  // 기존 enum 드리프트 — 2026-08-24 "배송 옵션 시스템" 기능의 전제조건으로 함께 수정
  type DeliveryMethod = 'crazydelivery' | 'quick' | 'locker' | 'visit' | 'epost' | 'delivery';
  // 대여 기간 유형 (price_rules.duration_type 정합)
  type DurationType = '12h' | '24h' | '1day' | 'purchase';
  // 상품 상세에서 저장된 실제 선택값 (서버 cartLineItems에서 넘어오는 시드값)
  type CartLineItemSeed = { pickupMethod: string | null; returnMethod: string | null; pickupTime: string | null; returnTime: string | null; durationType: string | null };

  interface CardOptions {
    // 2026-09-04: 최초진입 시 콤보바가 완전 미선택 상태로 보여야 하므로 null 허용
    // (TASK.md "장바구니 수령/반납 방식 콤보바 최초진입 시 '방문' 오선택 표시 제거" 참고)
    rentalMethod: DeliveryMethod | null;
    returnMethod: DeliveryMethod | null;
    copyToReturn: boolean;
    couponWelcome: boolean;
    couponMembership: boolean;
  }

  // 단일 오픈(상호배타) 아코디언 키 — 일괄설정 패널 공용
  type AccKey = 'rental' | 'return_'

  interface FormState {
    name: string;
    email: string;
    phone: string;
    addr: string;
    addrDetail: string;
    postalCode: string;
    notes: string;
    // 2026-10-27(Stephen 확정 C안, Migration #774): 수령(배송) 주소 공동현관 출입번호 전용 칸 — 두발히어로 frontdoorPassword(운송장 미인쇄·라이더앱 전용)로 전달. 수령 폼(배송형)에서만 사용
    frontdoor: string;
    memberCheck: boolean;
    memberCheck2: boolean;
    // 2026-09-07(Stephen 요청) — 방문대여/방문반납 선택 시 여러 방문 지점 중 하나를 고를 수
    // 있도록(콤보버튼) 선택된 지점 id를 leg별로 독립 추적. 배송지(addr)와 마찬가지로
    // rental/return 각자의 FormState에 별도 보관 — leg 간 자동 동기화 없음(요청 범위 밖).
    pickupPointId: string;
  }

  function defaultOptions(): CardOptions {
    // 2026-08-30(감사 RSC-B2, 폐기됨): 원래 이 기본값을 'visit'(방문)으로 세팅했던 이유는
    // "restrict_return_delivery ON 상태에서 사용자가 탭을 한 번도 클릭하지 않아도 이미
    // 차단 대상인 값('crazydelivery')으로 시작해 체크아웃 마지막에야 결제 실패가 드러난다"는
    // 전제였다. 2026-09-04 Stephen 재조사로 이 전제 자체가 틀렸음이 확인됨 — 실제 결제(mock/
    // 실결제)는 장바구니 제출 시점이 아니라 훨씬 나중인 전자계약 서명 페이지에서만 발생하고,
    // methodSelectionValid(아래)가 이미 수령/반납 방식 미선택 시 "예약신청완료" 버튼을
    // 차단하는 독립적 안전장치로 존재한다(타입만 null 허용하면 그대로 미선택도 차단됨).
    // → 'visit' 사전선택은 불필요한 방어코드였고, 최초진입 시 콤보바가 어느 탭도 선택되지
    // 않은 완전 미선택 상태로 보여야 한다는 요구사항에 따라 null로 되돌린다.
    return {
      rentalMethod: null, returnMethod: null,
      copyToReturn: false, couponWelcome: false, couponMembership: false
    };
  }

  // "배송" 그룹(요청 A/B 공통 판정 기준) — CMS "/cms/set/rental > 배송 설정 > 배송대여
  // 수령/반납 일괄 지정" 콤보에서 관리자가 직접 토글한 방식만 해당(2026-08-24부터 하드코딩
  // 대신 데이터 기반 판정 — sdDeliveryOpts는 이 파일 하단에서 선언되지만 이 함수는 렌더
  // 시점에만 호출되므로 참조 가능).
  // m이 null(미선택)이면 sdDeliveryOpts 어느 행과도 일치하지 않아 항상 false를 반환한다 —
  // "아직 아무것도 선택하지 않았으면 잠금도 없다"는 의도된 동작(2026-09-04, null 허용 확장).
  function isDeliveryLocked(m: DeliveryMethod | null): boolean {
    return sdDeliveryOpts.some(o => o.method_key === m && o.is_bulk_delivery);
  }

  // 대여요금 "1day 강제청구" 판정 — is_bulk_delivery("요청 A" 반납강제고정 전용)와 완전히
  // 분리된 is_delivery_type 기준(2026-09-04, Stephen 확정 — 4가지 수령→반납 조합별 금액
  // 검증 중 발견·수정). 수령(pickup) 한쪽 방식만으로 판정하며 반납 방식과는 무관하다:
  //   ① 배송+배송, ② 배송+배송아님 → 둘 다 "수령이 배송"이므로 동일하게 1day 블록 청구
  //   ③ 배송아님+배송 → computeReturnVisibleTabs/서버가 이미 선택 자체를 차단(별도 검증됨)
  //   ④ 배송아님+배송아님 → 12h/24h 블록 산식 그대로(잠금 없음)
  // is_bulk_delivery를 그대로 쓰면 "요청 A"(반납강제고정)가 켜져 있을 때만 결제조건도 함께
  // 바뀌어버려 ②(배송+배송아님) 조합 자체가 UI에서 선택 불가능해지는 구조적 충돌이 있었다 —
  // 결제조건 판정을 이 독립 함수로 분리해 반납강제고정 여부와 무관하게 항상 정확히 동작하게 함.
  function isDeliveryTypeMethod(m: DeliveryMethod | null): boolean {
    return sdDeliveryOpts.some(o => o.method_key === m && o.is_delivery_type);
  }

  // 퀵서비스는 실시간 맞춤 요금(대여/반납 별도 결제)이라 장바구니 배송료 계산·배송료 우대설정 할인
  // 대상에서 항상 제외한다(method_key 기준 — CMS의 is_delivery_type 토글과 무관하게 고정).
  // ⚠️ 1day 강제청구·휴무일 연장 등 기존 isDeliveryTypeMethod 사용처는 그대로 두고, 배송료 계산
  //    입력(checkedShippingItems)에만 이 판정을 적용한다.
  function isQuickMethod(m: DeliveryMethod | null): boolean {
    return m === 'quick';
  }
  function isShippingFeeMethod(m: DeliveryMethod | null): boolean {
    return isDeliveryTypeMethod(m) && !isQuickMethod(m);
  }

  // 휴무일 캘린더 제한(공휴일·일요일 날짜 선택 차단) 대상 판정 — is_bulk_delivery("요청 A"
  // 반납방식 강제고정 전용)와는 별개 목적의 독립 플래그(감사 RSC-B3, 2026-08-30 신설,
  // Migration #386). CMS "휴무일 제한 방식"에서 관리자가 방식별로 직접 토글한다.
  function isCourierDependent(m: DeliveryMethod | null): boolean {
    return sdDeliveryOpts.some(o => o.method_key === m && o.is_courier_dependent);
  }


  function addDays(iso: string, n: number): string {
    const d = new Date(iso);
    d.setDate(d.getDate() + n);
    return d.toISOString().slice(0, 10);
  }
  // toDeliveryMethod는 $lib/utils/cartMethodSelection에서 import(2026-09-04 — 순수함수 추출,
  // null-fallback 허용). 이 페이지 로컬 정의는 제거됨(TDD GREEN 단계).
  function toDurationType(v: string | null): DurationType {
    return v === '12h' ? '12h' : '24h';
  }

  function defaultForm(): FormState {
    return { name: '', email: '', phone: '', addr: '', addrDetail: '', postalCode: '', notes: '', frontdoor: '', memberCheck: false, memberCheck2: false, pickupPointId: '' };
  }

  // ── 카트 라인아이템 UI 상태 (무제한 — 카드1/카드2 고정 구조 폐기 2026-07-27)
  // 2026-08-28: 동일 부모상품 중복담기 병합 — id는 항상 그룹의 canonical(최초 생성) 예약id,
  // qty는 실제 예약행 개수(reservationIds.length)에서 파생되는 값으로 전환(로컬 장식용 숫자 폐기).
  interface CartItemUiState {
    id: string;   // canonical reservationId (rental_reservations.id) — 옵션·방식 저장 기준
    reservationIds: string[]; // 이 그룹에 속한 모든 실제 예약id(오름차순, [0]===id)
    checked: boolean;
    deleted: boolean;
    durType: DurationType;
    opts: CardOptions;
    rentalForm: FormState;
    returnForm: FormState;
    rentalDate: string;
    rentalTime: string;
    returnDate: string;
    returnTime: string;
  }

  function newItemState(id: string, rentalDate: string, returnDate: string, seed?: CartLineItemSeed, reservationIds?: string[]): CartItemUiState {
    const defaults = defaultOptions();
    return {
      id, reservationIds: reservationIds ?? [id], checked: true, deleted: false,
      durType: toDurationType(seed?.durationType ?? null),
      opts: {
        ...defaults,
        rentalMethod: toDeliveryMethod(seed?.pickupMethod ?? null, defaults.rentalMethod),
        returnMethod: toDeliveryMethod(seed?.returnMethod ?? null, defaults.returnMethod),
      },
      rentalForm: defaultForm(),
      returnForm: defaultForm(),
      rentalDate, rentalTime: seed?.pickupTime ?? '',
      returnDate, returnTime: seed?.returnTime ?? '',
    };
  }

  let itemsState = $state<CartItemUiState[]>([]);

  function updateItem(id: string, patch: Partial<CartItemUiState>) {
    itemsState = itemsState.map(it => it.id === id ? { ...it, ...patch } : it);
  }

  // 접수한 신청이라 뺄 수 없는 경우는 서버 안내를 그대로 보여준다
  function removeFailMessage(result: { code?: string; error?: string }): string {
    return result.code === 'ALREADY_SUBMITTED' && result.error ? result.error : '삭제 처리 중 오류가 발생했습니다.'
  }

  // 카트에서 상품 삭제 — 서버에 취소(cancelled) 반영 후 재로드
  async function removeItem(item: CartItemUiState) {
    updateItem(item.id, { deleted: true })
    // 예약정보 수정 모드: 서버에서 바로 취소하지 않고 화면에서만 숨긴다 — 실제 취소는 저장(edit-order) 때 목록에서 빠진 예약으로 처리된다
    if (data.isEditMode) return
    try {
      const res = await fetch('/api/checkout/remove-item', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reservationId: item.id }),
      })
      const result = await res.json()
      if (!res.ok || !result.ok) {
        updateItem(item.id, { deleted: false })
        csToast.error(removeFailMessage(result))
        return
      }
      await invalidateAll()
    } catch {
      updateItem(item.id, { deleted: false })
      csToast.error('네트워크 오류가 발생했습니다.')
    }
  }

  // ── 그룹 수량(−/+) 실동작화 (2026-08-28, Stephen GATE B 승인) — 화면 표시용 숫자가 아니라
  // 실제 예약 생성/취소로 서버에 반영한다. 날짜는 그룹에 이미 설정된 값을 그대로 재사용하고
  // 새로 묻지 않는다(핵심 확정사항). 이후 로딩 최소화(2026-09-02, "1번" 승인) + RPC 왕복
  // 절감·연타 디바운스(2026-09-02, "2번·3번" 승인)로 3단계 확장:
  //   ① 클릭 즉시 네트워크 호출 없이 pendingDelta만 누적 + 화면(qty)만 즉시 갱신
  //   ② DEBOUNCE_MS 동안 추가 클릭이 없으면 그때 실제로 서버에 반영(+/−가 상쇄되면 왕복 자체가
  //      발생하지 않음)
  //   ③ hold 그룹은 create_hold_reservation_with_shipment(Migration 424)로 예약생성+수령/
  //      반납방식+대여기간유형을 한 번의 서버 왕복에 묶음(기존 3회 순차 호출 → 1회)
  const DEBOUNCE_MS = 350
  // pendingDelta는 groupsById(아래쪽 526행 부근)가 참조하므로 그 옆에서 선언된다(TDZ 방지).
  const debounceTimers: Record<string, ReturnType<typeof setTimeout>> = {}
  let pendingQtyKey = $state<string | null>(null)
  // 옵션상품 수량 변경 디바운스 타이머(2026-09-21, Stephen 지시) — 본상품 qty와 동일한
  // "클릭 즉시 화면만 갱신 + DEBOUNCE_MS 뒤 한 번만 서버 반영" 패턴을 옵션상품에도 적용.
  const optionDebounceTimers: Record<string, ReturnType<typeof setTimeout>> = {}

  // qtyOverrides와 itemsState.reservationIds를 함께 갱신 — itemsState.reservationIds는
  // 체크아웃·draft승격이 실제로 참조하는 필드라 qtyOverrides만 갱신하면 체크아웃이 구값을
  // 그대로 제출하는 버그가 생긴다(2026-09-02 발견·수정).
  //
  // ⚠️ consumeDelta(선택) — flushQtyChange 경유 호출은 반드시 이 값을 함께 넘겨야 한다.
  // qtyOverrides 갱신과 pendingDelta 차감을 별도의 두 번의 $state 대입(서로 다른 await 이후
  // 마이크로태스크)으로 나누면, Svelte가 그 사이(override는 반영, delta는 아직 안 줄어든)
  // 순간의 화면을 실제로 한 프레임 그려버려 수량이 잠깐 한 칸 더 튀었다가(예: 2→3 클릭인데
  // 잠깐 4로 보였다가 3으로 정정) +/− 버튼의 disabled(재고상한 비교)도 함께 깜빡인다
  // (2026-09-02, Stephen이 버튼 비활성/활성 반복으로 직접 발견·재보고). 반드시 override와
  // delta 차감을 같은 동기 구간(하나의 함수 호출) 안에서 함께 반영해 중간 프레임 자체가
  // 생기지 않게 한다.
  function applyQtyOverride(canonicalId: string, qty: number, reservationIds: string[], consumeDelta: 1 | -1 | 0 = 0) {
    qtyOverrides = { ...qtyOverrides, [canonicalId]: { qty, reservationIds } }
    itemsState = itemsState.map(it => it.id === canonicalId ? { ...it, reservationIds } : it)
    if (consumeDelta !== 0) {
      const nextDelta = { ...pendingDelta }
      const remaining = (nextDelta[canonicalId] ?? 0) - consumeDelta
      if (remaining === 0) delete nextDelta[canonicalId]; else nextDelta[canonicalId] = remaining
      pendingDelta = nextDelta
    }
  }

  type UnitRpcFn = (name: string, args: Record<string, unknown>) => Promise<{
    data: Array<{ success: boolean; reservation_id: number | null; error_message: string | null }> | null
    error: { message?: string } | null
  }>

  // 예약 1개 생성 — hold는 combo RPC로 예약+수령반납방식+대여기간유형을 한 번에, draft는
  // 기존 그대로(원래도 1회 호출). 실패 시 false(호출측이 델타 처리를 중단).
  // consumeDelta — flushQtyChange가 호출할 때만 1을 넘겨 override 반영과 같은 동기 구간에서
  // pendingDelta도 함께 차감한다(중간 프레임 방지, 위 applyQtyOverride 주석 참고).
  async function incrementGroupQtyImmediate(line: CartLineGroup, consumeDelta: 1 | 0 = 0): Promise<boolean> {
    const parentProductId = resolveParentProductId(line.product)
    if (line.status === 'draft') {
      const { data, error } = await (supabase.rpc as unknown as UnitRpcFn)('create_draft_reservation', {
        p_product_id: parentProductId,
      })
      const row = data?.[0]
      if (!row?.success || row.reservation_id == null) {
        csToast.error(stripServerGuardPrefix(row?.error_message) ?? error?.message ?? '재고가 부족합니다.')
        return false
      }
      applyQtyOverride(line.canonicalReservationId, line.qty + 1, [...line.reservationIds, String(row.reservation_id)], consumeDelta)
      return true
    }

    const { data, error } = await (supabase.rpc as unknown as UnitRpcFn)('create_hold_reservation_with_shipment', {
      p_product_id:    parentProductId,
      p_start_date:    line.startDate,
      p_end_date:      line.endDate,
      p_pickup_method: toDeliveryMethod(line.pickupMethod, 'visit'),
      p_return_method: toDeliveryMethod(line.returnMethod, 'visit'),
      p_pickup_time:   line.pickupTime ?? null,
      p_return_time:   line.returnTime ?? null,
      p_duration_type: line.durationType ?? '24h',
    })
    const row = data?.[0]
    if (!row?.success || row.reservation_id == null) {
      csToast.error(stripServerGuardPrefix(row?.error_message) ?? error?.message ?? '재고가 부족합니다.')
      return false
    }
    if (row.error_message?.startsWith('DURATION_SAVE_FAILED:')) {
      // 대여기간유형 저장 실패는 결제·재고 확정을 막을 정도로 치명적이지 않으므로 비차단 경고만
      csToast.error('대여기간유형 저장에 실패했습니다. CMS에 문의해주세요.')
    }
    applyQtyOverride(line.canonicalReservationId, line.qty + 1, [...line.reservationIds, String(row.reservation_id)], consumeDelta)
    return true
  }

  // 그룹의 가장 최근(가장 큰 id) 예약 1건 취소 — reservationIds는 항상 오름차순 정렬돼
  // 있으므로 canonical(0번, 옵션 보유)은 다른 멤버가 남아있는 한 절대 선택되지 않는다.
  // consumeDelta — incrementGroupQtyImmediate와 동일 이유(위 주석 참고).
  async function decrementGroupQtyImmediate(line: CartLineGroup, consumeDelta: -1 | 0 = 0): Promise<boolean> {
    const targetId = line.reservationIds[line.reservationIds.length - 1]
    const res = await fetch('/api/checkout/remove-item', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reservationId: targetId }),
    })
    const result = await res.json().catch(() => ({ ok: false }))
    if (!res.ok || !result.ok) {
      csToast.error(removeFailMessage(result))
      return false
    }
    applyQtyOverride(line.canonicalReservationId, line.qty - 1, line.reservationIds.slice(0, -1), consumeDelta)
    return true
  }

  // pendingDelta를 실제 서버 반영으로 확정 — delta 크기만큼 순차로 생성/취소(부분 실패 시 중단).
  // 이미 같은 그룹을 처리 중이면(레이스) 델타를 보존한 채 이번 트리거만 건너뛴다 — 다음 클릭이나
  // flushAllPendingQtyChanges(체크아웃 직전)가 다시 시도한다.
  //
  // ⚠️ RPC에는 groupsBaseById(확정값만)를 넘기고, pendingDelta는 스텝마다 "1개씩만" 줄인다
  // (전부 한번에 비우지 않음) — 그래야 override 반영 전후로 화면(groupsById=확정값+남은
  // 델타)에 순간적인 값 되돌림(깜빡임)이 생기지 않는다(2026-09-02 발견·수정).
  // 본상품 수량 확정 후 "수량 본상품 연동"(qty_follows_main) 옵션 수량을 본상품 수량에 맞춰 서버에 저장한다(2026-10-26, Stephen 지시).
  // 장바구니에서 본상품 수량을 바꾸면 새 예약행이 옵션 없이 추가될 뿐이라 연동 옵션 수량이 그대로 남던 결함 수정.
  // set_reservation_options 는 옵션 목록 전체를 교체하므로 연동이 아닌 옵션도 현재 값 그대로 함께 보낸다(서버도 같은 규칙으로 보정).
  // 연동 옵션 동기화 재시도 타이머 — 화면을 벗어나면 모두 정리한다(언마운트 뒤 실행 방지)
  const followSyncTimers = new Set<ReturnType<typeof setTimeout>>()
  $effect(() => () => { followSyncTimers.forEach(clearTimeout); followSyncTimers.clear() })

  async function syncFollowOptionsToMainQty(canonicalId: string, attempt = 0): Promise<void> {
    const fresh = groupsBaseById.get(canonicalId)
    if (!fresh || fresh.options.length === 0) return
    const plan = planFollowOptionSync(fresh.options, fresh.qty, stockCapFor, { includeOwnQty: fresh.status === 'hold' })
    if (!plan.changed) return
    if (pendingOptionKey) {
      // 다른 옵션 변경이 처리 중 — 조용히 포기하지 않고 잠시 뒤 다시 시도한다(최대 5회). 끝내 못 맞춰도 주문 생성 때 서버가 같은 규칙으로 보정한다.
      if (attempt < 5) {
        const t = setTimeout(() => { followSyncTimers.delete(t); void syncFollowOptionsToMainQty(canonicalId, attempt + 1) }, 500)
        followSyncTimers.add(t)
      }
      return
    }
    pendingOptionKey = `${canonicalId}:follow-sync`
    try {
      const { error } = await (supabase.rpc as unknown as SetOptionsRpcFn)('set_reservation_options', {
        p_reservation_id: Number(canonicalId),
        p_options:        plan.payload,
      })
      if (error) {
        const msg = (error as { message?: string })?.message ?? ''
        csToast.error(
          msg.includes('OPTION_STOCK_EXCEEDED')
            ? '옵션상품 재고가 부족해 연동 수량을 맞추지 못했습니다.'
            : '연동 옵션 수량 변경에 실패했습니다.'
        )
        return
      }
      await invalidateAll()
    } catch {
      csToast.error('네트워크 오류가 발생했습니다.')
    } finally {
      pendingOptionKey = null
    }
  }

  async function flushQtyChange(canonicalId: string): Promise<void> {
    if (pendingQtyKey === canonicalId) return
    clearTimeout(debounceTimers[canonicalId])
    delete debounceTimers[canonicalId]
    const totalDelta = pendingDelta[canonicalId] ?? 0
    if (totalDelta === 0) return
    pendingQtyKey = canonicalId
    try {
      const steps = Math.abs(totalDelta)
      const dir = totalDelta > 0 ? 1 : -1
      for (let i = 0; i < steps; i++) {
        const fresh = groupsBaseById.get(canonicalId)
        if (!fresh) break
        // consumeDelta를 함께 넘겨 override 반영과 delta 차감이 같은 동기 구간(applyQtyOverride
        // 내부)에서 한 번에 일어나게 한다 — 별도 두 단계로 나누면 그 사이 프레임에 화면이
        // 순간적으로 한 칸 더 튀는 깜빡임이 생긴다(2026-09-02 발견·수정, 위 주석 참고).
        const ok = dir === 1 ? await incrementGroupQtyImmediate(fresh, 1) : await decrementGroupQtyImmediate(fresh, -1)
        if (!ok) {
          // 빼기가 거절되면(접수한 신청 등) 화면 수량·금액을 서버 값으로 되돌린다. 남겨 두면 줄어든 값이 계속 보인다.
          if (dir === -1) {
            const rest = { ...pendingDelta }
            delete rest[canonicalId]
            pendingDelta = rest
          }
          break
        }
      }
      // 본상품 수량이 확정된 뒤 "수량 본상품 연동" 옵션 수량을 서버에도 같은 값으로 맞춘다(2026-10-26)
      await syncFollowOptionsToMainQty(canonicalId)
    } catch {
      csToast.error('네트워크 오류가 발생했습니다.')
    } finally {
      pendingQtyKey = null
    }
  }

  // 모든 그룹의 미확정 수량변경을 즉시 확정 — 체크아웃 제출 직전 반드시 호출해야 디바운스
  // 창이 남아있는 상태로 제출해 최신 수량이 누락되는 사고를 막는다(2026-09-02).
  async function flushAllPendingQtyChanges(): Promise<void> {
    const ids = Object.keys(pendingDelta).filter(id => (pendingDelta[id] ?? 0) !== 0)
    for (const id of ids) await flushQtyChange(id)
  }

  function scheduleQtyChange(line: CartLineGroup | undefined, direction: 1 | -1) {
    if (!line) return
    const id = line.canonicalReservationId
    const nextQty = line.qty + direction

    if (direction === 1) {
      // 가용 재고 사전차단(2026-09-02, Stephen GATE B 승인) — 로드 시점 재고 스냅샷으로 먼저
      // 막는다(실제 서버 재검증은 create_hold_reservation_with_shipment가 여전히 담당).
      if (nextQty > stockCapFor(resolveParentProductId(line.product))) {
        csToast.error('예약 가능한 재고가 없습니다.')
        return
      }
    } else if (nextQty < 1 && data.isEditMode) {
      // 예약정보 수정 모드: 마지막 1개를 빼면 카드를 화면에서만 숨긴다(저장 전까지 서버 무변경)
      const target = itemsState.find(it => it.id === id)
      if (target) void removeItem(target)
      return
    } else if (nextQty < 1) {
      // 마지막 1개 취소(=카드 전체 삭제)는 디바운스 대상 밖 — 쌓인 변경을 먼저 확정한 뒤
      // 기존 삭제 흐름(removeItem)을 그대로 사용한다(이번 스코프는 카드삭제 자체는 다루지 않음).
      void (async () => {
        await flushQtyChange(id)
        if (pendingQtyKey === id) return // 레이스 방어 — 이미 다른 처리 중이면 건드리지 않음
        const fresh = groupsById.get(id)
        if (!fresh) return
        if (fresh.reservationIds.length <= 1) {
          const target = itemsState.find(it => it.id === id)
          if (target) await removeItem(target)
        } else {
          pendingQtyKey = id
          try {
            await decrementGroupQtyImmediate(fresh)
          } catch {
            csToast.error('네트워크 오류가 발생했습니다.')
          } finally {
            pendingQtyKey = null
          }
        }
      })()
      return
    }

    const nextDelta = { ...pendingDelta, [id]: (pendingDelta[id] ?? 0) + direction }
    if (nextDelta[id] === 0) delete nextDelta[id]
    pendingDelta = nextDelta
    // 예약정보 수정 모드: 수량은 화면 상태(pendingDelta)로만 들고 있다가 저장 때 줄 수량으로 보낸다 — 서버 반영 예약 생성·취소 호출 없음
    if (data.isEditMode) return
    clearTimeout(debounceTimers[id])
    debounceTimers[id] = setTimeout(() => { void flushQtyChange(id) }, DEBOUNCE_MS)
  }

  function incrementGroupQty(line: CartLineGroup | undefined) { scheduleQtyChange(line, 1) }
  function decrementGroupQty(line: CartLineGroup | undefined) { scheduleQtyChange(line, -1) }

  // ── 통합 대여예약옵션 상태 (통합 단일 정책 — 2026-08-05)
  let bulkOpen    = $state(false)
  let bulkDate    = $state('')  // 수령일
  let bulkTime    = $state('')  // 수령시간
  // 반납일자는 수령일자와 별도로 선택 가능해야 함(2026-08-17 확정) — 이전엔 bulkDate/bulkTime을
  // 수령·반납 양쪽이 공유해 반납일을 수령일과 다르게 지정하는 것 자체가 불가능했던 결함 수정
  let bulkReturnDate = $state('')
  let bulkReturnTime = $state('')
  // 대여방법/반납방법 아코디언 — RentalForm 재사용
  // 단일 오픈(상호배타)
  let bulkOpenAcc     = $state<AccKey>('rental')
  let bulkOpts        = $state<CardOptions>(defaultOptions())
  let bulkRentalForm  = $state<FormState>(defaultForm())
  let bulkReturnForm  = $state<FormState>(defaultForm())

  // 2026-09-03(Stephen 확정) — 모바일 전용: 스크롤로 "Order Total" 섹션에 진입하면 "대여예약옵션"
  // 아코디언을 자동으로 접는다(bulk-panel 자체가 이미 PC에서는 display:none이라 별도 PC 분기
  // 불필요 — 이 인터랙션도 모바일 뷰포트에서만 관찰자를 붙인다). 접힌 상태에서는 이미 설정된
  // 수령/반납 값을 압축 요약 바(.bulk-collapsed-bar)로 계속 보여준다(수동 접기와 동일 조건).
  let orderTotalSectionEl = $state<HTMLElement | null>(null)
  $effect(() => {
    const el = orderTotalSectionEl
    if (!el) return
    const mql = window.matchMedia('(max-width: 640px)')
    if (!mql.matches) return
    const observer = new IntersectionObserver(
      (entries) => {
        // 2026-10-05: 달력·시간 팝업이 열려 있는 동안에는 접지 않는다 — 날짜를 고르는 중에 이 관찰자가 발동하면 패널 전체(달력 포함)가
        // 사라져 "수령일을 누르자마자 달력이 닫히는" 증상이 된다(모바일 폭 한정 로직이라 PC 넓은 화면에서는 나타나지 않았음). 주소창 접힘/펼침으로
        // 뷰포트 높이가 바뀌거나 선택 직후 높이가 변해 Order Total이 위쪽 20% 영역에 걸리면 교차 상태가 바뀌어 발동한다.
        if (entries[0]?.isIntersecting && openCalId === null && openTimeId === null) bulkOpen = false
      },
      { rootMargin: '0px 0px -80% 0px' }
    )
    observer.observe(el)
    return () => observer.disconnect()
  })

  // 패널을 열 때 첫 번째(가장 위) 상품 카드의 현재 대여/반납 방식으로 시딩 — 항상 기본값
  // (크레이지배송)으로 빈 상태로 열리던 문제 수정. 이 대입 자체는 다른 카드에 되쓰지 않음
  // (실 반영은 아래 applyBulkToItems() 호출부에서만 발생 — 시딩과 반영을 분리)
  // ⚠️ hasSeededBulk는 일반 변수(비-$state)로 유지할 것 — 이 이펙트는 itemsState를 읽으므로
  // itemsState가 바뀔 때마다(=사용자가 통합설정을 편집해 applyBulkToItems()가 실행될 때마다)
  // 다시 실행된다. 가드 없이 매번 bulkOpts를 재대입하면 사용자가 값을 바꾸는 순간 바로 그
  // 변경으로 인한 itemsState 갱신이 이 이펙트를 재실행시켜 방금 입력한 값을 계속 덮어써서
  // "수정이 안 되는" 것처럼 보이는 버그가 생김 — "itemsState 최초 1회만" 시딩되게 가드
  let hasSeededBulk = false
  $effect(() => {
    if (hasSeededBulk) return
    const first = itemsState.find(it => !it.deleted)
    if (!first) return
    hasSeededBulk = true
    // 2026-09-07(Stephen 재신고 — "완전 입력해도 경고 토스트가 여전히 뜬다") 수정:
    // itemsState[0](=first, 서버가 최신순으로 내려주는 배열의 맨 앞)을 무조건 시딩 소스로
    // 삼으면, 이미 날짜를 다 채운 상품보다 방금 추가한(아직 미설정) 상품이 배열 앞쪽에 오는
    // 경우(신규로 담긴 상품이 최신순 정렬로 먼저 나열됨) 시딩 자체가 빈 값으로 이루어져
    // 통합설정 패널이 텅 빈 채로 열리고, datesSet 판정에서도 그 신규 상품 하나 때문에
    // 계속 미충족으로 남았다. 이미 rentalDate가 채워진 상품이 있으면 그쪽을 우선 시딩
    // 소스로 사용.
    const seedSource = itemsState.find(it => !it.deleted && it.rentalDate) ?? first
    bulkOpts = { ...bulkOpts, rentalMethod: seedSource.opts.rentalMethod, returnMethod: seedSource.opts.returnMethod }
    // 날짜도 방식·시간과 동일하게 시딩 소스 상품의 기존 저장값으로 시딩(2026-09-06 — 날짜만
    // 시딩 로직이 없어 이미 저장된 예약을 다시 열어도 pricingReady(otTotalMinutes 기준)가
    // 항상 false로 남아 합계금액이 0원으로 표시되던 결함 수정).
    bulkDate = seedSource.rentalDate
    bulkReturnDate = seedSource.returnDate
    // 시딩 소스 상품의 기존 저장값으로 시간도 함께 시딩(2026-09-01 — 방식만 시딩하고 시간은
    // 항상 빈 값으로 열리던 결함. 특히 저장된 방식이 이미 배송(is_delivery_type)이면
    // 시간선택 버튼 자체가 안 보여 사용자가 채울 방법이 없어 datesSet이 영구 미충족
    // 상태로 고정됐었다 — bulkHandleMethod의 자동채움과 동일한 기본값으로 방어).
    // 2026-09-09(Stephen 확정) — 판정기준을 is_bulk_delivery(isDeliveryLocked)에서
    // is_delivery_type(isDeliveryTypeMethod)로 교체 + 기본값을 의미없는 더미(12:00/13:00)
    // 에서 실제 청구기준과 일치하는 00:00/24:00으로 교체(bulkHandleMethod와 동일 원칙).
    bulkTime = seedSource.rentalTime
    bulkReturnTime = seedSource.returnTime
    if (isDeliveryTypeMethod(seedSource.opts.rentalMethod)) {
      if (!bulkTime) bulkTime = '00:00'
      // 2026-09-21~11-10 에 반납 시간을 자유 선택해 담아 둔 옛 장바구니 값(예: 10:00)도 24:00 으로 맞춘다 — 화면은 24:00 고정 표시이므로 저장값과 어긋나지 않게(rental-policy.md §1-1)
      bulkReturnTime = '24:00'
      // ⛔ 2026-09-02 QA 발견·Stephen 확정: 여기서 applyBulkToItems()를 호출하면 사용자가
      // 통합설정 패널을 건드리기도 전에, 마운트하는 것만으로 다른 상품(itemsState의 2번째
      // 이후 항목)이 개별적으로 갖고 있던 자기 자신의 수령방식·시간까지 첫 상품 값으로
      // 조용히 덮어써버린다 — "통합 대여 설정"(2026-08-03 확정) 적용 이전부터 남아있는
      // "상품 건별 대여옵션 설정" 데이터(각 CartItemUiState 고유 rentalTime/returnTime/
      // opts)가 사용자 모르게 사라지는 실질적 오류였다. 이 자동채움은 오직 "배송방식이라
      // 시간을 채울 방법이 아예 없는" seedSource 상품 자신의 datesSet 충족에만 필요하므로,
      // 브로드캐스트 없이 seedSource 하나에만 patch한다 — 다른 상품의 기존 개별값은 그대로 보존.
      // ⚠️ "상품 건별 대여옵션 설정" 기능 자체(각 아이템이 자기 고유 opts/시간을 갖는 데이터
      // 구조)는 향후 복원 가능성을 위해 의도적으로 유지 — applyBulkToItems() 호출(=통합
      // 브로드캐스트)만 여기서 차단하는 것이지, CartItemUiState의 개별 필드나 updateItem()
      // 같은 하부 로직은 절대 삭제하지 않는다.
      updateItem(seedSource.id, { rentalTime: bulkTime, returnTime: bulkReturnTime })
    }
    // 건별 설정(상품마다 고유 수령방식·시간)이 남은 옛 항목도: 수령이 배송이면 반납 시간을 24:00 으로 정정(날짜·시간이 이미 있는 항목만 — 다른 개별값은 보존, 브로드캐스트 아님)
    for (const it of itemsState) {
      if (it.id !== seedSource.id && !it.deleted && isDeliveryTypeMethod(it.opts.rentalMethod) && (it.returnDate || it.returnTime) && it.returnTime !== '24:00') {
        updateItem(it.id, { returnTime: '24:00' })
      }
    }
    // ⛔ 2026-09-07(같은 날 3차 후속, Stephen 명시적 확정) — 한때 여기서 "seedSource에
    // 날짜가 있으면 날짜·시간·방식이 없는 나머지 상품에도 자동으로 채워준다"는 백필
    // 로직을 추가했었으나, 그 결과 "일부 상품만 미입력 상태여도 경고 토스트가 아예 뜨지
    // 않는" 회귀를 유발해 완전히 제거했다. Stephen 확정: "완벽하게 입력된 것을 확인하는
    // 절차가 필요하다" — 통합설정 패널이 이미 결정된 값을 표시해 주는 것(위 seedSource
    // 선택 로직)까지는 유지하되, 그 값을 사용자 동의 없이 다른(특히 신규 추가된) 상품에
    // 조용히 전파해 완료 상태로 둔갑시키는 것은 검증 안전장치를 무력화하는 행위라 금지.
    // 신규로 담긴 상품은 datesSet/methodSelectionValid가 실제로 비어있음을 정확히
    // 반영해 경고·제출버튼 비활성화가 정상 발동해야 하며, 사용자가 통합설정 패널을 통해
    // 그 상품까지 포함해 직접 다시 확정해야 한다(브로드캐스트는 오직 applyBulkToItems()—
    // 사용자가 실제로 패널을 조작할 때만—를 통해서만 일어난다).
  })

  // ── 대여예약옵션 임시 보관·복원(2026-11-13, Stephen 지시) — 장바구니를 나갔다 다시 들어와도 수령·반납 방법·일시·방문지점·'회원정보 반영' 체크가 남도록 한다.
  // 개인 정보(이름·주소 등)는 저장하지 않고 '회원정보 반영' 체크만 기억해 회원 정보로 다시 채운다. 규칙·안전 원칙은 $lib/utils/cartRentalDraft 머리 주석 참고.
  // 복원은 사용자가 패널을 직접 조작하는 것과 같은 핸들러(bulkHandle*)를 같은 순서로 다시 호출해 모든 검증을 그대로 거친다.
  let draftRestoreDone = false
  // 복원한 날짜가 있고 사용자가 아직 날짜를 직접 바꾸지 않은 동안 true — 재고 불가 날짜 목록(비동기 조회)이 도착하면 한 번 더 걸러낸다
  let draftDatesRestored = false
  let draftSaveReady = $state(false)
  function draftUserId(): string | null {
    const id = (data as { userId?: string | null }).userId
    return typeof id === 'string' && id ? id : null
  }
  function clearRentalDraft(): void {
    const uid = draftUserId()
    if (!uid) return
    try { localStorage.removeItem(cartDraftKey(uid)) } catch { /* 저장소 사용 불가 시 무시 */ }
  }
  function restoreRentalDraft(): void {
    const uid = draftUserId()
    if (!uid) return
    let raw: string | null
    try { raw = localStorage.getItem(cartDraftKey(uid)) } catch { return }
    const d = parseDraft(raw, Date.now())
    if (!d) { if (raw) clearRentalDraft(); return }
    // 서버나 화면에 이미 값이 있으면(저장된 예약을 다시 연 경우 등) 덮어쓰지 않는다
    const hasOwn = !!(bulkOpts.rentalMethod || bulkOpts.returnMethod || bulkDate || bulkTime || bulkReturnDate || bulkReturnTime ||
      itemsState.some(it => !it.deleted && (it.rentalDate || it.rentalTime || it.returnDate || it.returnTime || it.opts.rentalMethod || it.opts.returnMethod)))
    if (hasOwn) return
    const purchaseOnly = readIsPurchaseOnly()
    // ① 수령 방법 → ② 반납 방법 (지금 화면에서 고를 수 있는 방식일 때만)
    const rentalKey = d.rentalMethod && pickupVisibleTabs.some(t => t.v === d.rentalMethod) ? (d.rentalMethod as DeliveryMethod) : null
    if (rentalKey) bulkHandleMethod(rentalKey)
    if (!purchaseOnly && rentalKey && d.returnMethod && d.returnMethod !== bulkOpts.returnMethod && !isDeliveryLocked(rentalKey) &&
        returnVisibleTabsFor(rentalKey).some(t => t.v === d.returnMethod)) {
      bulkHandleReturnMethod(d.returnMethod as DeliveryMethod)
    }
    // ③ 수령일·반납일 — 지금 기준 마감·최대 대여기간을 만족할 때만(핸들러가 경고를 띄우지 않도록 먼저 확인)
    if (!purchaseOnly && rentalKey && d.rentalDate && !isDeliveryLeadtimeInvalid(d.rentalDate)) {
      bulkHandleDate(d.rentalDate)
      if (d.returnDate && d.returnDate >= d.rentalDate && !(maxReturnDate && d.returnDate > maxReturnDate)) bulkHandleDate(d.returnDate)
      // ④ 시간 — 배송형은 방식 선택이 정한 00:00/24:00 을 그대로 둔다
      // 시간 선택 목록과 같은 규칙(당일 여유시간·방식별 영업 시간대·반납이 수령보다 이르지 않을 것)으로 한 번 더 확인하고, 어긋나면 시간만 비운다
      if (bulkDate && d.rentalTime && !isDeliveryTypeMethod(bulkOpts.rentalMethod) && !isCourierDependent(bulkOpts.rentalMethod) &&
          isTimeWithinLimits(timeLimitsFor({ type: 'rental', method: bulkOpts.rentalMethod, selectedDate: bulkDate }), d.rentalTime)) bulkHandleTime(d.rentalTime)
      if (bulkReturnDate && d.returnTime && !isDeliveryTypeMethod(bulkOpts.rentalMethod) && !isDeliveryLocked(bulkOpts.returnMethod) && !isCourierDependent(bulkOpts.returnMethod) &&
          isTimeWithinLimits(timeLimitsFor({ type: 'return', method: bulkOpts.returnMethod, selectedDate: bulkReturnDate, pickupDate: bulkDate, pickupTime: bulkTime }), d.returnTime)) bulkHandleReturnTime(d.returnTime)
      draftDatesRestored = !!bulkDate
      filterRestoredDatesByStock()   // 불가 날짜 목록이 이미 도착해 있는 경우도 한 번 걸러낸다
    }
    // ⑤ 방문지점·'회원정보 반영' 체크(개인 정보는 회원 정보에서 다시 채운다)
    const pointOk = (id: string) => !!id && visitPickupPoints.some(pt => pt.id === id)
    if (rentalKey && pointOk(d.rentalPointId) && (rentalKey === 'visit' || rentalKey === 'locker')) bulkHandleRentalForm({ ...bulkRentalForm, pickupPointId: d.rentalPointId })
    if (!bulkOpts.copyToReturn && !purchaseOnly && pointOk(d.returnPointId) && (bulkOpts.returnMethod === 'visit' || bulkOpts.returnMethod === 'locker')) bulkHandleReturnForm({ ...bulkReturnForm, pickupPointId: d.returnPointId })
    const profile = sdUserProfileInfo
    const addr = sdUserAddressInfo
    const fillProfile = (f: FormState): FormState => ({ ...f, memberCheck: true, name: profile?.name ?? f.name, email: profile?.email ?? f.email, phone: profile?.phone ?? f.phone })
    const fillAddress = (f: FormState, method: DeliveryMethod | null): FormState =>
      isOutOfDeliveryArea(method, addr?.road_address ?? '', addr?.postal_code ?? null)
        ? f
        : { ...f, memberCheck2: true, addr: addr?.road_address ?? f.addr, addrDetail: addr?.detail_address ?? f.addrDetail, postalCode: addr?.postal_code ?? f.postalCode }
    if (rentalKey && d.rentalMemberCheck && sdHasUserProfileInfo && profile) bulkHandleRentalForm(fillProfile(bulkRentalForm))
    if (rentalKey && d.rentalMemberCheck2 && sdHasUserAddress && addr) bulkHandleRentalForm(fillAddress(bulkRentalForm, bulkOpts.rentalMethod))
    if (!bulkOpts.copyToReturn && !purchaseOnly && d.returnMemberCheck && sdHasUserProfileInfo && profile) bulkHandleReturnForm(fillProfile(bulkReturnForm))
    if (!bulkOpts.copyToReturn && !purchaseOnly && d.returnMemberCheck2 && sdHasUserAddress && addr) bulkHandleReturnForm(fillAddress(bulkReturnForm, bulkOpts.returnMethod))
  }
  // 최초 시딩(위 hasSeededBulk) 직후 한 번만 복원 — 수정 모드(/cart?edit=)는 서버 값으로 채우므로 복원·저장 모두 하지 않는다
  $effect(() => {
    if (draftRestoreDone || typeof window === 'undefined') return
    if (data.isEditMode) { draftRestoreDone = true; return }
    if (!itemsState.some(it => !it.deleted) || !hasSeededBulk) return
    draftRestoreDone = true
    untrack(() => restoreRentalDraft())
    draftSaveReady = true
  })
  // 복원한 날짜가 그 사이 다른 예약으로 재고가 모두 찬 날이면(달력에서는 선택이 막히는 날) 비운다 — 목록은 복원 뒤 비동기로 도착하므로 도착할 때마다 확인하고, 복원 직후 이미 도착해 있어도 한 번 확인한다.
  // 최종 방어는 서버(제출 시 promote_draft_reservation 의 재고 확인, '해당 기간에 예약 가능한 재고가 없습니다.')이고, 이 확인은 고객이 막힌 날짜를 안고 제출 직전까지 가지 않게 하는 보조다.
  // 비울 때는 화면 패널(bulk*)뿐 아니라 각 상품 카드가 가진 같은 값(itemsState)도 함께 비운다 — applyBulkToItems 는 bulk 값이 비면 카드의 옛 값을 그대로 두기 때문.
  // (복원은 카드에 자기 값이 없을 때만 실행되므로, 카드 값은 복원으로 채워진 것과 같다.)
  function filterRestoredDatesByStock(): void {
    if (!draftDatesRestored) return
    const delivery = isDeliveryTypeMethod(bulkOpts.rentalMethod)   // 배송형은 방식이 정한 시간(00:00/24:00)을 유지
    const clearCards = (both: boolean): void => {
      itemsState = itemsState.map(it => {
        if (it.deleted || !isRentalLine(groupsById.get(it.id)?.durationType ?? null)) return it
        return both
          ? { ...it, rentalDate: '', returnDate: '', rentalTime: delivery ? it.rentalTime : '', returnTime: delivery ? it.returnTime : '' }
          : { ...it, returnDate: '', returnTime: delivery ? it.returnTime : '' }
      })
    }
    if (bulkDate && unavailablePickupDates.has(bulkDate)) {
      bulkDate = ''; bulkReturnDate = ''
      if (!delivery) { bulkTime = ''; bulkReturnTime = '' }
      clearCards(true)
      draftDatesRestored = false
    } else if (bulkReturnDate && unavailableReturnDates.has(bulkReturnDate)) {
      bulkReturnDate = ''
      if (!delivery) bulkReturnTime = ''
      clearCards(false)
      draftDatesRestored = false
    }
  }
  $effect(() => {
    // 두 집합이 새로 도착·갱신될 때 다시 돌도록 읽어 둔다
    void unavailablePickupDates
    void unavailableReturnDates
    untrack(() => filterRestoredDatesByStock())
  })
  // 값이 바뀔 때마다 보관(모두 비면 삭제, 담긴 상품이 없어도 삭제)
  $effect(() => {
    if (!draftSaveReady || data.isEditMode) return
    const input: CartRentalDraftInput = {
      rentalMethod: bulkOpts.rentalMethod, returnMethod: bulkOpts.returnMethod,
      rentalDate: bulkDate, rentalTime: bulkTime, returnDate: bulkReturnDate, returnTime: bulkReturnTime,
      rentalPointId: bulkRentalForm.pickupPointId, returnPointId: bulkReturnForm.pickupPointId,
      rentalMemberCheck: bulkRentalForm.memberCheck, rentalMemberCheck2: bulkRentalForm.memberCheck2,
      returnMemberCheck: bulkReturnForm.memberCheck, returnMemberCheck2: bulkReturnForm.memberCheck2,
    }
    const hasItems = itemsState.some(it => !it.deleted)
    const uid = draftUserId()
    if (!uid) return
    try {
      if (!hasItems || isDraftEmpty(input)) localStorage.removeItem(cartDraftKey(uid))
      else localStorage.setItem(cartDraftKey(uid), serializeDraft(input, Date.now()))
    } catch { /* 저장소 사용 불가 시 무시 */ }
  })

  // ── Order Total
  let otSelectedCouponIds = $state(new Set<string>())
  let otPointsUsed = $state(0)

  // ── Calendar & Time
  let openCalId = $state<string | null>(null);
  let openTimeId = $state<string | null>(null);

  // 휴무일 안내문 겹침 결함 수정(2026-09-17) — .cal-layer는 position:absolute라 문서
  // 흐름상 공간을 차지하지 않는다. 안내문(.cal-holiday-guide-note)을 그 뒤에 평범한
  // 형제 요소로 두면 .cal-layer(z-index:100, 흰 배경)와 정확히 같은 위치에 겹쳐 화면에
  // 전혀 보이지 않는다(실측 확인된 결함). 달력 팝업의 실제 렌더링 높이(날짜 그리드/연도
  // 선택/월 선택 화면마다 다름, CalendarGrid.svelte 292px 주석 참고)를 calId별로 직접
  // 측정해, 안내문을 그 높이만큼 정확히 아래로 절대배치한다.
  let calLayerHeights = $state<Record<string, number>>({})

  // 2026-09-21(Stephen 지시) — 수령일 달력에서 수령~반납 2클릭 범위선택이 끝나도 더 이상
  // 자동으로 닫지 않게 되면서(위 bulkHandleDate 참고), 이 팝업을 닫는 유일한 방법이
  // 필요해졌다 — "달력 레이아웃 밖을 클릭하면 닫힘" 패턴을 이 액션에 추가한다(이미
  // calId별로 스코프돼 있어 새 상태 없이 여기 추가하는 게 가장 단순함). 달력을 연 바로
  // 그 클릭 이벤트가 document까지 버블링되며 즉시 재닫힘을 유발하지 않도록, 리스너
  // 등록을 다음 tick(setTimeout 0)으로 미룬다(흔한 click-outside 구현 패턴).
  function measureCalLayer(node: HTMLElement, calId: string) {
    // 2026-10-05(모바일 폭에서 달력 클릭 즉시 닫힘의 실제 원인): 이 화면은 같은 RentalForm(calId='bulk-rental')을 PC용 .detail-pane과
    // 모바일용 .bulk-panel 양쪽에 렌더링하고, 한쪽은 CSS(display:none)로만 숨긴다. 폭 ≤640px에서 모바일 패널을 열면 숨겨진 PC 쪽 인스턴스도
    // openCalId가 같아 달력이 함께 렌더링되고, 그 숨은 인스턴스의 바깥 클릭 리스너가 "보이는 달력 안쪽 클릭"을 자기 영역 밖 클릭으로 보고
    // 공유 상태(openCalId)를 null로 닫았다. 화면에 보이지 않는(레이아웃 박스가 없는) 인스턴스는 닫기·높이 측정 어느 쪽에도 관여하지 않는다.
    const isRendered = () => node.getClientRects().length > 0
    const ro = new ResizeObserver(() => {
      if (!isRendered()) return
      calLayerHeights[calId] = node.offsetHeight
    })
    ro.observe(node)
    if (isRendered()) calLayerHeights[calId] = node.offsetHeight

    const handleOutsideClick = (e: MouseEvent) => {
      if (openCalId !== calId) return
      if (!isRendered()) return // 숨겨진(display:none) 중복 인스턴스는 닫지 않는다 — 위 주석 참고
      // 2026-10-05(터치 기기에서 달력이 바로 닫히던 문제): 클릭 대상(e.target)이 이미 DOM에서 제거돼 있으면(월·연 선택 목록 항목,
      // 날짜 선택 직후 다시 그려지는 칸 등) node.contains(target)이 거짓이 되어 "달력 바깥 클릭"으로 오판했다. 이벤트 경로(composedPath)는
      // 클릭이 시작될 때 확정되므로 중간에 요소가 사라져도 달력 안쪽 클릭으로 정확히 판정된다. 경로를 못 얻거나 대상이 이미 분리된
      // 경우(target.isConnected=false)는 바깥 클릭이 아니라고 본다 — 달력을 닫는 건 실제로 바깥 요소를 눌렀을 때만.
      const path = typeof e.composedPath === 'function' ? e.composedPath() : []
      if (path.includes(node)) return
      const target = e.target as Node | null
      if (target && !target.isConnected) return
      if (node.contains(target)) return
      openCalId = null
    }
    const registerTimer = setTimeout(() => {
      document.addEventListener('click', handleOutsideClick)
    }, 0)

    return {
      update(newCalId: string) { calId = newCalId },
      destroy() {
        ro.disconnect()
        clearTimeout(registerTimer)
        document.removeEventListener('click', handleOutsideClick)
      },
    }
  }

  function openCal(id: string, _currentDate: string) {
    openCalId = openCalId === id ? null : id;
    openTimeId = null;
  }

  function openTime(id: string) {
    openTimeId = openTimeId === id ? null : id;
    openCalId = null;
  }

  // 무인보관함 안내문 — CMS 값(rental_shipping_settings.locker_guide_text, Migration #659)이 비어 있을 때만 쓰는 기본문구
  const DEFAULT_LOCKER_GUIDE = "선택한 {방식} 시간은 고객센터 '무인보관함' 이용만 가능하며 1시간 전 비밀번호를 채팅서비스로 발송해 드립니다."

  // 시간선택 노출 범위 — 24시간 전체로 확대(2026-08-20, Stephen 확정).
  // 09:00~22:00=방문배송 정상영업시간 / 23:00~08:00=영업외시간(방문대여 선택 시 무인보관함
  // 인계로 부분 반영 — isLockerHour()는 $lib/utils/lockerTimeRange 공유 유틸(CMS와 동일 로직
  // 재사용, 드리프트 방지). pickup_method/return_method DB 값은 그대로 'visit' 유지.
  // 2026-09-21 — fmtTime/TIME_AM_HOURS/TIME_PM_HOURS는 시간선택 UI 자체가
  // TimePickerGrid.svelte(공통 컴포넌트)로 이관되며 그쪽으로 함께 이동함. isLockerHour는
  // 아래 무인보관함 안내문(form-note-locker) 조건부에서도 여전히 쓰여 이 파일에 남음.

  // ── 통합설정용 핸들러 (bulkOpts/bulkRentalForm/bulkReturnForm 대상 — 개별 아이템 편집 UI는
  // 통합 단일 정책 전환(2026-08-05)으로 제거되어 item 단위 핸들러는 더 이상 필요 없음)
  // 2026-07-28: 버튼("전체 적용") 클릭 없이 입력 즉시 전체 상품 카드에 반영 — 각 핸들러 끝에
  // applyBulkToItems() 호출

  // 2026-09-04(Stephen 신고): 수령 '방문'에서 날짜·시간을 고른 뒤 '배송'으로 바꾸면, 배송은
  // deliveryLocked라 시각을 무시하고 날짜만으로 청구해야 하는데 applyBulkToItems()의 "bulk값이
  // 비어있으면 기존 itemsState 값을 유지"하는 병합 로직(아래 함수 587-590행 부근) 때문에
  // '방문' 시절 시각이 itemsState에 그대로 남아 "총 금액 합산" 오류로 이어졌다. bulk*만
  // 비워서는 이 병합 로직이 itemsState의 기존 값을 그대로 살려두므로, itemsState도 함께
  // 직접 비워야 실제로 지워진다 — 방식이 실제로 바뀌고 기존에 입력된 날짜·시간이 하나라도
  // 있을 때만 초기화 + 안내 토스트(최초 선택 시에는 지울 게 없으므로 토스트 없음).
  function hasDateTimeSet(): boolean {
    if (bulkDate || bulkTime || bulkReturnDate || bulkReturnTime) return true
    return itemsState.some(it => it.rentalDate || it.rentalTime || it.returnDate || it.returnTime)
  }
  function resetDateTimeForMethodChange() {
    bulkDate = ''
    bulkTime = ''
    bulkReturnDate = ''
    bulkReturnTime = ''
    itemsState = itemsState.map(it => ({ ...it, rentalDate: '', rentalTime: '', returnDate: '', returnTime: '' }))
    csToast.warning('수령(반납) 일시 정보가 초기화되었습니다.')
  }
  // 2026-09-07(Stephen 신고): bulkHandleReturnMethod가 위 resetDateTimeForMethodChange()를
  // 그대로 재사용해, 반납방식만 바꿨는데도 수령일·수령시간(다른 leg)까지 통째로 리셋되고
  // 반납일(달력에 이미 선택된 날짜)까지 지워지는 결함 — 반납방식 변경은 반납 leg의
  // 시간만 재설정이 필요할 뿐(방식별로 시간선택 UI·유효범위가 달라질 수 있음), 날짜는
  // 방식과 무관하게 계속 유효하므로 리셋 대상이 아니다. 반납 leg만, 그것도 시간만 초기화.
  function resetReturnTimeForMethodChange() {
    bulkReturnTime = ''
    itemsState = itemsState.map(it => ({ ...it, returnTime: '' }))
    csToast.warning('반납 시간 정보가 초기화되었습니다.')
  }
  // 수령·반납 방식을 바꿨는데 이미 입력된 주소가 새 방식 기준 배송 허용지역 밖이면 그 주소를 비운다(2026-10-13, Stephen 지시).
  // 주소 선택 시점의 리셋(PostcodeSearchButton onselect)과 같은 처리 — touched 처리는 기존 폼 핸들러를 그대로 탄다.
  function clearOutOfAreaAddressAfterMethodChange() {
    const blank = (f: FormState): FormState => ({ ...f, addr: '', addrDetail: '', postalCode: '', memberCheck2: false })
    let cleared = false
    if (isOutOfDeliveryArea(bulkOpts.rentalMethod, bulkRentalForm.addr, bulkRentalForm.postalCode)) {
      bulkHandleRentalForm(blank(bulkRentalForm))
      cleared = true
    }
    if (isOutOfDeliveryArea(bulkOpts.returnMethod, bulkReturnForm.addr, bulkReturnForm.postalCode)) {
      bulkHandleReturnForm(blank(bulkReturnForm))
      cleared = true
    }
    if (cleared) csToast.error(DELIVERY_AREA_MESSAGE)
  }
  function bulkHandleMethod(v: DeliveryMethod) {
    if (v !== bulkOpts.rentalMethod && hasDateTimeSet()) {
      resetDateTimeForMethodChange()
    }
    // 배송(delivery/crazydelivery) 선택 시 반납방식 강제 고정(요청 A, Stephen 확정) —
    // copyToReturn 사용자 선택과 무관하게 항상 동일 방식으로 동기화
    const wasLocked = isDeliveryLocked(bulkOpts.rentalMethod)
    const forceCopy = isDeliveryLocked(v)
    // 반납 방법을 수령과 다르게 고른 상태(방문→퀵 등)에서 체크가 켜져 있어도 수령 방법 변경이 반납 방법을 덮어쓰지 않는다 —
    // 수령·반납 방법이 같은 상태(lockstep)일 때만 함께 따라간다(2026-10-02)
    const lockstep = bulkOpts.returnMethod === bulkOpts.rentalMethod
    bulkOpts = {
      ...bulkOpts,
      rentalMethod: v,
      ...(forceCopy || (bulkOpts.copyToReturn && lockstep) ? { returnMethod: v } : {}),
      ...(forceCopy ? { copyToReturn: true } : wasLocked ? { copyToReturn: false } : {}),
    }
    // 배송 잠금으로 "반납에 동일 적용"이 강제 체크되면 반납 폼도 수령 폼 값으로 맞춘다(2026-10-02, QA MEDIUM-1) —
    // 맞추지 않으면 체크박스는 "동일 적용"인데 반납 폼이 비어 입력 완전성 게이트(formsComplete)가 영문 모를 반납 항목으로 막는다.
    if (forceCopy) copyRentalFormToReturn()
    // 수령 방법을 방문·퀵·무인보관함이 아닌 방법으로 바꿨는데 반납 방법이 따라가지 않는 상태(lockstep 아님)면 동일 적용을 해제한다(QA MEDIUM-B)
    else if (bulkOpts.copyToReturn && !lockstep && !isContractInfoMethod(v)) bulkOpts = { ...bulkOpts, copyToReturn: false }
    // 2026-09-09(Stephen 확정, §case①·② 통합) — 수령이 배송(is_delivery_type)이면 반납이
    // 요청 A로 강제고정(forceCopy)됐는지와 무관하게, 반납방식이 무엇이든(배송 재선택 포함)
    // "대여일 00:00 ~ 반납일 24:00"(rental-fee-policy.md §1 ①·②·§3) 표준값을 예약정보에
    // 그대로 기록한다. 화면(장바구니)에서 수령 시간선택 UI를 가리는 것(RentalForm snippet의
    // courierRestricted 게이팅, §3 요구사항 — 절대 건드리지 않음)과는 별개로, 저장값 자체가
    // 비어있으면(NULL) CMS RentalDetailPanel "수령/반납 일시"에 시간이 아예 표시되지 않는
    // 결함으로 이어졌다(2026-09-09 발견) — 과거의 12:00/13:00 더미값(2026-09-01 도입, 의미
    // 없는 임시값이었음)을 폐기하고 실제 청구 기준과 일치하는 00:00/24:00으로 대체한다.
    if (isDeliveryTypeMethod(v)) {
      bulkTime = '00:00'
      bulkReturnTime = '24:00'
    }
    clearOutOfAreaAddressAfterMethodChange()
    applyBulkToItems()
  }
  function bulkHandleReturnMethod(v: DeliveryMethod) {
    // 수령방식이 배송으로 잠긴 상태에서는 반납방식 독립 변경 차단(요청 A)
    if (isDeliveryLocked(bulkOpts.rentalMethod)) return
    // 2026-09-08/09(Stephen 확정) — 수령이 배송(is_delivery_type)이면 반납방식이 무엇으로
    // 바뀌든(방문↔퀵 등) 반납시간은 항상 24:00 고정 — "초기화" 대상이 아니라 확정값이므로
    // resetReturnTimeForMethodChange()(토스트 안내 포함)를 타지 않고 바로 재확정한다.
    if (isDeliveryTypeMethod(bulkOpts.rentalMethod)) {
      bulkReturnTime = '24:00'
    } else if (v !== bulkOpts.returnMethod && bulkReturnTime) {
      resetReturnTimeForMethodChange()
    }
    bulkOpts = { ...bulkOpts, returnMethod: v }
    // 반납 방법을 (다시) 고른 것은 명시적 선택이므로 이전의 "자동 적용 안 함"(사용자가 체크를 직접 끈 것)을 해제한다.
    copyAutoDismissed = false
    // 동일 적용이 켜진 채 반납 방법을 방문·퀵·무인보관함이 아닌 방법(배송 계열)으로 바꾸면 해제한다 — 켜진 채 남으면 이후
    // 수령 폼 수정이 반납 폼을 계속 덮어쓴다(QA MEDIUM-B).
    if (bulkOpts.copyToReturn && !isContractInfoMethod(v)) {
      bulkOpts = { ...bulkOpts, copyToReturn: false }
    } else {
      tryAutoCopyToReturn()
    }
    clearOutOfAreaAddressAfterMethodChange()
    applyBulkToItems()
  }
  // 수령·반납 방법이 모두 방문·퀵·무인보관함이고 수령 폼의 고객정보·주소가 입력 완료됐으며 반납 폼이 비어 있으면
  // "설정옵션을 반납방법에 적용합니다"(반납에 동일 적용)를 자동으로 켜고 수령 폼을 반납 폼에 복사한다(2026-10-02, Stephen 확정).
  // 방문·퀵·무인보관함은 전자계약에 고객정보·주소가 필수라 수령과 반납 방법이 달라도 적용한다(배송 계열은 무조건 반영하지 않음).
  // 방문지점은 두 방법이 모두 지점 방식(방문·무인보관함)일 때만 복사한다. 반납 폼에 사용자가 입력한 값이 있으면 덮어쓰지 않는다.
  // 사용자가 체크를 직접 끈 뒤에는(copyAutoDismissed) 수령 폼을 고쳐도 다시 켜지 않는다 — 반납 방법을 다시 고르면 해제된다.
  let copyAutoDismissed = false
  function tryAutoCopyToReturn(): boolean {
    if (bulkOpts.copyToReturn) return false
    if (!isContractInfoMethod(bulkOpts.rentalMethod) || !isContractInfoMethod(bulkOpts.returnMethod)) return false
    // 반납 폼에 사용자가 입력했거나 반납 지점을 먼저 골라 둔 상태면 덮어쓰지 않는다(QA MEDIUM-1)
    if (!isCustomerAndAddressComplete(bulkRentalForm) || !isCartFormEmpty(bulkReturnForm) || bulkReturnForm.pickupPointId !== '') return false
    bulkOpts = { ...bulkOpts, copyToReturn: true }
    copyRentalFormToReturn(isPointMethod(bulkOpts.rentalMethod) && isPointMethod(bulkOpts.returnMethod))
    return true
  }
  function bulkHandleRentalForm(f: FormState) {
    markFormTouched(bulkRentalTouched, bulkRentalForm, f)
    bulkRentalForm = f
    if (bulkOpts.copyToReturn) {
      markFormTouched(bulkReturnTouched, bulkReturnForm, f)
      bulkReturnForm = { ...f }
    } else if (!copyAutoDismissed) {
      // 반납 방법을 먼저 고르고 수령 정보를 나중에 입력 완료한 경우에도 자동 적용한다(2026-10-02, Stephen 확정)
      tryAutoCopyToReturn()
    }
    applyBulkToItems()
  }
  function bulkHandleReturnForm(f: FormState) {
    markFormTouched(bulkReturnTouched, bulkReturnForm, f)
    bulkReturnForm = f
    applyBulkToItems()
  }
  // 수령 폼 값을 반납 폼으로 통째로 복사(반납에 동일 적용) — 복사한 모든 필드는 사용자가 정한 값이므로 touched 처리
  // 전자계약에 고객정보·주소가 필수인 방법(방문·퀵·무인보관함) / 방문지점을 고르는 방법(방문·무인보관함)
  function isContractInfoMethod(m: DeliveryMethod | null): boolean { return m === 'visit' || m === 'quick' || m === 'locker' }
  function isPointMethod(m: DeliveryMethod | null): boolean { return m === 'visit' || m === 'locker' }
  function copyRentalFormToReturn(keepPoint = true) {
    const next = { ...bulkRentalForm, ...(keepPoint ? {} : { pickupPointId: '' }) }
    markFormTouched(bulkReturnTouched, bulkReturnForm, next)
    bulkReturnForm = next
  }
  function bulkHandleCopy(v: boolean) {
    // 배송 잠금 상태에서는 강제 체크 고정 — 해제 시도 무시(요청 A)
    if (!v && isDeliveryLocked(bulkOpts.rentalMethod)) return
    copyAutoDismissed = !v
    if (v) {
      // 반납 방법을 이미 방문·퀵·무인보관함 중에서 골랐다면 그 선택을 유지한다(수령과 달라도 정보만 복사)
      const keepReturnMethod = isContractInfoMethod(bulkOpts.rentalMethod) && isContractInfoMethod(bulkOpts.returnMethod)
      bulkOpts = { ...bulkOpts, copyToReturn: true, ...(keepReturnMethod ? {} : { returnMethod: bulkOpts.rentalMethod }) }
      copyRentalFormToReturn(!keepReturnMethod || (isPointMethod(bulkOpts.rentalMethod) && isPointMethod(bulkOpts.returnMethod)))
    } else {
      bulkOpts = { ...bulkOpts, copyToReturn: false }
    }
    applyBulkToItems()
  }
  // 수령일 달력 하나에서 대여일+반납일을 이어서 선택하는 2클릭 범위선택(2026-08-17,
  // Stephen 확정) — 아코디언을 옮겨다닐 필요 없이 이 달력 안에서 전 과정이 끝남
  //   1클릭(시작 없음, 또는 이미 완성된 범위를 다시 고르는 경우) → 시작일 지정, 달력 유지(열림)
  //   2클릭(시작만 있고 종료 대기 중) → 시작일 이후 날짜면 종료일로 확정, 달력 닫힘
  //                                     시작일 이전 날짜면 시작일을 그 날짜로 교체(다시 대기)
  // 2026-09-21(Stephen 지시) — 배송(is_delivery_type, 현재는 크레이지샷배송) 방식 선택
  // 중 배송 리드타임(대여일 2일 전) 미달 날짜를 "수령일"로 선택하면, 기존에는 최종
  // "예약하기" 제출 시점에야 실패가 드러났다 — 선택 즉시 경고 토스트로 안내한다.
  // 2026-09-21(같은 날 후속, Stephen 지적) — 최초 구현은 경고만 띄우고 그 무효 날짜를
  // 그대로 bulkDate로 커밋해버려서 ① 달력에 무효 날짜가 계속 선택된(원형 BG) 상태로
  // 남고 ② 그 상태에서 새 날짜를 고르면 "새 수령일 재선택"이 아니라 "반납일 확정"으로
  // 잘못 해석돼(아래 bulkHandleDate의 `bulkDate && !bulkReturnDate` 분기 참고) 무효
  // 날짜와 새 날짜가 동시에 선택된 것처럼 보이는 결함으로 이어졌다 — 경고와 동시에
  // 선택 자체를 취소(bulkDate 초기화)해 두 문제를 함께 해소한다.
  // 기존 draft 그룹 제출 시점 재검증(위쪽 체크아웃 로직)도 같은 공용 함수를 쓴다(2026-09-30).
  // 과거엔 'delivery'/'epost'(레거시 키) 기준이라 현재
  // 실사용 방식인 'crazydelivery'를 못 잡는다 — 여기서는 데이터 기반 판정
  // (isDeliveryTypeMethod)을 써서 CMS에서 "배송 반납 허용 지정"이 켜진 방식이면 무엇이든
  // 자동으로 대응한다.
  // 2026-09-30 — 방식별 신청 마감(리드타임) 판정을 공용 유틸(pickupLeadTime.ts)로 일원화.
  // 방문·퀵·무인보관함 "1일 전 오후 7시까지", 배송형(is_delivery_type) "2일 전 오후 7시까지"
  // (KST 고정, CMS 안내문구가 정형이면 그 값 우선). 달력 사전 차단·클릭·제출 재검증이 모두
  // 같은 함수를 쓴다 — 과거엔 세 곳이 각자 다른 기준(문구 parseInt / 로컬시각 / 레거시 키)이었다.
  function leadRuleForMethod(m: DeliveryMethod | null) {
    const opt = sdDeliveryOpts.find(o => o.method_key === m)
    const text = ((data.deliveryOptions as DeliveryOptionRow[] | undefined) ?? []).find(o => o.method_key === m)?.deadline_time ?? null
    return resolveLeadRule({ isDeliveryType: !!opt?.is_delivery_type, deadlineText: text })
  }
  function isDeliveryLeadtimeInvalid(pickupDate: string): boolean {
    if (!bulkOpts.rentalMethod) return false
    return isPickupDateBlocked(pickupDate, leadRuleForMethod(bulkOpts.rentalMethod), Date.now())
  }
  // 시간 선택 목록에서 막을 시각 범위 — 규칙 정본 $lib/utils/pickupTimeRules.ts (수령: 방식별 시간대·당일 여유시간 / 반납: 방식별 시간대·수령 이전 차단)
  function timeLimitsFor(props: { type: 'rental' | 'return'; method: DeliveryMethod | null; selectedDate: string; pickupDate?: string; pickupTime?: string }) {
    return props.type === 'rental'
      ? pickupTimeLimits(props.method, props.selectedDate, Date.now())
      : returnTimeLimits(props.method, props.selectedDate, props.pickupDate, props.pickupTime)
  }

  function bulkHandleDate(d: string) {
    draftDatesRestored = false   // 사용자가 직접 날짜를 고르기 시작하면 복원값 자동 걸러내기를 끝낸다
    if (bulkDate && !bulkReturnDate) {
      if (d >= bulkDate) {
        // 최대 대여일 초과 반납일은 확정하지 않는다(범위선택 경로에는 달력 상한이 없어 검증 필요)
        if (maxReturnDate && d > maxReturnDate) {
          csToast.warning(`최대 대여기간(${sdShippingSettings?.max_rental_days}일)을 초과했습니다. 반납일을 다시 선택해주세요.`)
          return
        }
        bulkReturnDate = d
        applyBulkToItems()
        // 2026-09-21(Stephen 지시) — 수령일 달력 하나에서 수령~반납 2클릭 범위선택이
        // 끝나도 더 이상 자동으로 닫지 않는다. 반납일을 다시 확인·변경하고 싶을 수
        // 있으므로 열어둔 채 유지 — 닫힘은 이제 달력 레이아웃 바깥을 클릭했을 때만
        // 일어난다(measureCalLayer 액션의 문서 클릭 리스너 참고).
      } else {
        if (isDeliveryLeadtimeInvalid(d)) {
          csToast.error(leadTimeMessage(leadRuleForMethod(bulkOpts.rentalMethod)))
          bulkDate = ''
          bulkReturnDate = ''
          applyBulkToItems()
          return
        }
        bulkDate = d
        applyBulkToItems()
      }
    } else {
      if (isDeliveryLeadtimeInvalid(d)) {
        csToast.error(leadTimeMessage(leadRuleForMethod(bulkOpts.rentalMethod)))
        bulkDate = ''
        bulkReturnDate = ''
        applyBulkToItems()
        return
      }
      bulkDate = d
      bulkReturnDate = ''
      applyBulkToItems()
    }
  }
  function bulkHandleTime(t: string) {
    bulkTime = t
    applyBulkToItems()
  }
  function bulkHandleReturnDate(d: string) {
    draftDatesRestored = false
    // [13] 반납일이 수령일보다 앞서면 차단 (수령일이 아직 미설정이면 통과)
    if (bulkDate && d < bulkDate) {
      csToast.warning('반납일은 수령일 이후로 설정해주세요')
      return
    }
    if (maxReturnDate && d > maxReturnDate) {
      csToast.warning(`최대 대여기간(${sdShippingSettings?.max_rental_days}일)을 초과했습니다.`)
      return
    }
    bulkReturnDate = d
    applyBulkToItems()
    openCalId = null
  }
  function bulkHandleReturnTime(t: string) {
    bulkReturnTime = t
    applyBulkToItems()
  }

  // 통합 입력값이 비어있으면(사용자가 손대지 않은 필드) 기존 개별 값 유지 — 덮어써서 날리지 않도록 방어.
  // 단 사용자가 통합 폼에서 직접 지운 필드(touched)는 비어 있는 값 그대로 반영한다(2026-10-02, QA MEDIUM-2 —
  // 지웠는데도 개별 상품에 옛 값이 남아 입력 완전성 게이트가 통과되던 부작용 해소).
  const bulkRentalTouched = new Set<keyof FormState>()
  const bulkReturnTouched = new Set<keyof FormState>()
  const FORM_KEYS: Array<keyof FormState> = ['name', 'email', 'phone', 'addr', 'addrDetail', 'postalCode', 'notes', 'frontdoor', 'memberCheck', 'memberCheck2', 'pickupPointId']
  function markFormTouched(touched: Set<keyof FormState>, prev: FormState, next: FormState) {
    for (const k of FORM_KEYS) if (prev[k] !== next[k]) touched.add(k)
  }
  function mergeFormForBulk(bulkForm: FormState, itemForm: FormState, touched: Set<keyof FormState>): FormState {
    const pick = <K extends keyof FormState>(k: K): FormState[K] => (touched.has(k) ? bulkForm[k] : (bulkForm[k] || itemForm[k]))
    return {
      name: pick('name'),
      email: pick('email'),
      phone: pick('phone'),
      addr: pick('addr'),
      addrDetail: pick('addrDetail'),
      postalCode: pick('postalCode'),
      notes: pick('notes'),
      frontdoor: pick('frontdoor'),
      memberCheck: pick('memberCheck'),
      memberCheck2: pick('memberCheck2'),
      pickupPointId: pick('pickupPointId'),
    }
  }

  // 상품 카드가 실제로 갖게 될(=통합 폼 값이 병합된) 수령·반납 폼 — 고객정보·주소·지점 입력은 한 사람 기준이라 통합 폼 하나로만 받는다.
  // 통합 폼을 마지막으로 고친 뒤 새로 생긴 상품 카드(예: 서버 갱신으로 대표 예약 id가 바뀐 카드)의 개별 폼은 비어 있을 수 있는데,
  // 입력 게이트·지점 확인·서버 저장이 이 값을 쓰면 화면의 통합 폼이 가득 차 있어도 신청이 영구히 막히거나 빈 주소가 저장된다(2026-10-02).
  // 날짜·시간·방법은 이 병합 대상이 아니다(신규 상품에 조용히 전파하지 않는 기존 정책 유지).
  function effectiveForms(it: CartItemUiState): { rental: FormState; ret: FormState } {
    const rentalLine = isRentalLine(groupsById.get(it.id)?.durationType ?? null)
    return {
      rental: mergeFormForBulk(bulkRentalForm, it.rentalForm, bulkRentalTouched),
      ret: rentalLine
        ? mergeFormForBulk(bulkReturnForm, it.returnForm, bulkReturnTouched)
        : mergeFormForBulk(bulkRentalForm, it.returnForm, bulkRentalTouched),
    }
  }

  // 통합설정 필드 변경 즉시(버튼 없이) 전체 상품 카드에 반영 — 카드별 기존 설정값은 무시되고
  // bulkOpts/bulkDate·bulkTime(수령)/bulkReturnDate·bulkReturnTime(반납)/bulkRentalForm/
  // bulkReturnForm 값으로 전부 덮어씀
  function applyBulkToItems() {
    itemsState = itemsState.map(it => {
      // T4: 구매(sale_only) 라인은 bulk 패널(날짜/방식/폼) 일괄 적용 대상에서 제외
      // 구매 예약은 날짜·방식을 고객이 선택하지 않으므로 브로드캐스트가 필요 없다
      const line = groupsById.get(it.id)
      if (!isRentalLine(line?.durationType ?? null)) {
        // 판매전용 단독 카트(2026-10-01, Stephen 확정): 날짜·시간은 없지만 수령 방법과 고객정보·배송지·요청사항은
        // 대여와 같은 주문설정으로 입력받는다 — 구매 건은 반납이 없어 반납 방식은 수령 방식과 동일하게 맞춘다.
        if (!readIsPurchaseOnly()) return it
        return {
          ...it,
          opts: { ...it.opts, rentalMethod: bulkOpts.rentalMethod, returnMethod: bulkOpts.rentalMethod },
          rentalForm: mergeFormForBulk(bulkRentalForm, it.rentalForm, bulkRentalTouched),
          returnForm: mergeFormForBulk(bulkRentalForm, it.returnForm, bulkRentalTouched),
        }
      }
      return {
        ...it,
        rentalDate: bulkDate || it.rentalDate,
        // bulkDate를 한 번이라도 만졌다면 returnDate는 bulkReturnDate를 그대로 반영(범위선택
        // 재시작으로 일시적으로 비어도 옛 반납일이 남아있지 않도록) — 아직 bulkDate 자체를
        // 안 만진 경우에만 기존 개별 값 유지
        returnDate: bulkDate ? bulkReturnDate : (bulkReturnDate || it.returnDate),
        rentalTime: bulkTime || it.rentalTime,
        returnTime: bulkReturnTime || it.returnTime,
        opts: { ...it.opts, rentalMethod: bulkOpts.rentalMethod, returnMethod: bulkOpts.returnMethod },
        rentalForm: mergeFormForBulk(bulkRentalForm, it.rentalForm, bulkRentalTouched),
        returnForm: mergeFormForBulk(bulkReturnForm, it.returnForm, bulkReturnTouched),
      }
    })
    // sync_cart_dates() RPC — TASK-D 연동 시 호출 예정
  }

  function displayDate(iso: string): string {
    if (!iso) return '';
    const [y, m, d] = iso.split('-');
    return `${y}.${m}.${d}`;
  }

  // ── 서버 데이터 추출 (PageData는 +page.ts 기준이므로 server 필드는 캐스트 필요)
  // datesSet 등 canProceed 조건이 라인아이템 목록을 참조하므로 Footer 섹션보다 앞에 선언
  type ProductRow = { id: string; name: string; category: string; brand: string | null; slug: string; image_urls: string[]; is_active: boolean; shipping_round_trip?: boolean | null; shipping_delivery?: boolean | null; shipping_return?: boolean | null; sale_only?: boolean | null; sale_price?: number | null; price_display_mode?: string | null }
  type UserCouponExt = { id: string; coupon_id: string; first_viewed_at: string | null; badgeLinked?: boolean; coupons: { id: string; code: string; type: string; discount_type: string; discount_value: number; display_name: string | null; allow_stacking: boolean; allow_coupon_stacking: boolean; discount_scope?: string; valid_until: string | null; validity_type: string; valid_days: number | null; max_discount_amount: number | null; allow_with_points: boolean; min_purchase_amount: number; min_rental_amount: number; min_rental_days: number; is_walk_in_only: boolean; applies_to_rental?: boolean; applies_to_sale?: boolean } | null }
  type PriceRuleExt = { price12h: number | null; price24h: number | null; deposit: number | null }
  type CartLineItemOption = { optionProductId: string | null; name: string; qty: number; unitPrice: number; unitPrice12h: number | null; imageUrl: string | null; deliveryRentalDisabled: boolean; isRequired: boolean; minSelectRequired: boolean; qtyFollowsMain: boolean; isFree?: boolean; limitToMainQty?: boolean; singleSelect?: boolean }
  type CartLineItem = { reservationId: string; productId: string | null; product: ProductRow | null; price12h: number | null; price24h: number | null; deposit: number | null; startDate: string; endDate: string; pickupMethod: string | null; returnMethod: string | null; pickupTime: string | null; returnTime: string | null; durationType: string | null; options: CartLineItemOption[]; status: string }
  // 2026-08-28: 동일 부모상품 중복담기 병합 — 서버(cartLineGrouping.ts groupCartLineItems)가
  // 예약행(재고단위) 여러 건을 하나의 그룹으로 묶어 내려준다. qty=reservationIds.length,
  // canonicalReservationId가 옵션·방식 저장 기준(=CartItemUiState.id와 동일).
  type CartLineGroup = { groupKey: string; canonicalReservationId: string; reservationIds: string[]; qty: number; productId: string | null; product: ProductRow | null; price12h: number | null; price24h: number | null; deposit: number | null; startDate: string; endDate: string; pickupMethod: string | null; returnMethod: string | null; pickupTime: string | null; returnTime: string | null; durationType: string | null; options: CartLineItemOption[]; status: string }
  type RentalConsentItemRow = { id: string; content: string; display_order: number }
  type ServerExt = { calcTotal: number; calcDiscount: number; calcFinal: number; depositTotal: number; membershipGrade: string | null; userPoints: number; pointUseRules?: PointUseRules; userCoupons: UserCouponExt[]; cartLineItems: CartLineItem[]; cartLineGroups: CartLineGroup[]; availableStock: Record<string, number>; productPriceRules: Record<string, PriceRuleExt>; hasUserAddress: boolean; rentalGuideText: string; holidayGuideText: string; consentItems: RentalConsentItemRow[] }
  const sd = $derived(data as unknown as ServerExt)

  // 카트 라인아이템 — 항상 실 DB 기준 (게스트도 예약 시 익명 로그인으로 실 세션을 가지므로
  // 별도 데모/미리보기 데이터가 필요 없음 — 2026-07-27 fixture 폴백 설계 제거)
  const effectiveLineItems = $derived<CartLineItem[]>((sd as { cartLineItems?: CartLineItem[] }).cartLineItems ?? [])
  // 동일 부모상품 중복담기 병합 그룹 — 카드 렌더링·수량·옵션합산은 전부 이 그룹 기준으로 동작
  const effectiveLineGroups = $derived<CartLineGroup[]>((sd as { cartLineGroups?: CartLineGroup[] }).cartLineGroups ?? [])
  // 수량(±) 낙관적 로컬 오버라이드 (2026-09-02, Stephen 승인 — "전체 재로딩 제거, 필요한
  // 값만 다시 계산") — incrementGroupQty/decrementGroupQty가 성공하면 invalidateAll()로
  // 카트 load() 전체(쿠폰·배송설정·재고조회 등 수십 개 쿼리)를 다시 실행하는 대신, 이 그룹의
  // qty/reservationIds만 로컬로 즉시 반영한다. 화면에 실제로 렌더링되는 모든 금액(otSubtotal/
  // otDeposit 등)은 groupsById → line.qty 파생값이라(dead prop인 sd.calcTotal 등과 무관),
  // 이 오버레이만으로 합계까지 함께 즉시 갱신된다. 다른 흐름(옵션수량 변경·카드삭제·체크아웃
  // 등)이 실제로 invalidateAll()을 부르면 아래 동기화 이펙트가 오버라이드를 전부 비워
  // 서버값으로 정합화한다.
  let qtyOverrides = $state<Record<string, { qty: number; reservationIds: string[] }>>({})
  // 예약정보 수정 모드 전용 — 옵션 수량·삭제는 저장 전까지 서버에 반영하지 않고 화면 상태로만 들고 있는다(일반 모드에서는 항상 비어 있음)
  let editOptionOverrides = $state<Record<string, CartLineItemOption[]>>({})
  // 연타 디바운스(2026-09-02, Stephen "3번" 승인) — 아직 서버에 반영 전인 클릭 누적분(±).
  // groupsById가 이걸 읽으므로 반드시 groupsById보다 먼저 선언돼야 한다(TDZ 방지).
  let pendingDelta = $state<Record<string, number>>({})
  // itemsState[i]↔effectiveLineItems[i] 배열 인덱스 결합(과거 1예약행=1카드 시절의 landmine)을
  // 전부 제거하기 위한 canonical id → 그룹 조회 Map — 5곳 전부 이걸로 교체(2026-08-28)
  //
  // ⚠️ groupsBaseById(오버라이드까지만) vs groupsById(오버라이드+미확정 델타까지, 표시용)를
  // 분리한다(2026-09-02, "수량 값 변동 시 두 번 반복 적용되는 것처럼 보이는" 버그 수정) —
  // flushQtyChange가 실제 RPC 호출 시 base로 groupsById(델타 포함)를 넘기면, 이미 화면에
  // 반영된 pendingDelta를 새 override 계산에 다시 더해 이중 반영되고, 그 사이 pendingDelta를
  // 먼저 비우면 화면이 순간적으로 이전 값으로 되돌아갔다가 override 완료 시 다시 올라가는
  // 깜빡임(사용자가 "두 번 반복 적용"으로 인지)이 발생했다. RPC에는 항상 "진짜 확정된 값"
  // (groupsBaseById)만 넘기고, 표시는 항상 groupsById(확정값+미확정 델타)로 일관되게 유지한다.
  const groupsBaseById = $derived(new Map(effectiveLineGroups.map(g => {
    const ov = qtyOverrides[g.canonicalReservationId]
    const oo = editOptionOverrides[g.canonicalReservationId]
    const base = oo ? { ...g, options: oo } : g
    return [g.canonicalReservationId, ov ? { ...base, qty: ov.qty, reservationIds: ov.reservationIds } : base]
  })))
  // 서버에서 불러온 그룹 본상품 수량(수량 변경·미확정 델타 반영 전) — 연동 옵션 표시 보정의 기준
  const serverMainQtyById = $derived(new Map(effectiveLineGroups.map(g => [g.canonicalReservationId, g.qty] as [string, number])))
  const groupsById = $derived(new Map(Array.from(groupsBaseById.entries()).map(([id, base]) => {
    const delta = pendingDelta[id] ?? 0
    const withQty = delta === 0 ? base : { ...base, qty: base.qty + delta }
    // "수량 본상품 연동" 옵션은 본상품 수량이 바뀌는 즉시 화면(옵션 수량·합계)에 같은 수량으로 보인다 — 서버 반영은 flushQtyChange 가 이어서 한다.
    // RPC·동기화 판단에는 이 표시용 값이 아니라 groupsBaseById(확정값)를 쓴다.
    // 서버에서 불러온 수량과 같으면(수량 변경 없음) 저장된 옵션 수량을 그대로 보여주고, 바뀌었을 때만 규칙대로 보정한다.
    // hold 는 이 그룹이 이미 점유한 옵션 수량이 "남은 재고"에서 빠져 있어 재고 상한에 자기 몫을 더한다(서버 계산과 일치, sp3 MAJOR-2).
    const options = withFollowOptionQty(withQty.options, withQty.qty, stockCapFor, {
      serverMainQty: serverMainQtyById.get(id),
      includeOwnQty: base.status === 'hold',
    })
    return [id, options === withQty.options ? withQty : { ...withQty, options }]
  })))
  // 가용 재고 상한 (2026-09-02, Stephen GATE B 승인 — Migration 421) — products/[id]/+page.svelte와
  // 동일 규칙. 로드 시점 스냅샷 1회만 사용(실시간 재조회 없음).
  const availableStockMap = $derived<Record<string, number>>((sd as { availableStock?: Record<string, number> }).availableStock ?? {})
  function stockCapFor(productId: string | null | undefined): number {
    if (!productId) return clampToAvailableStock(null);
    return clampToAvailableStock(availableStockMap[productId]);
  }
  const sdPriceRules = $derived<Record<string, PriceRuleExt>>((sd as { productPriceRules?: Record<string, PriceRuleExt> }).productPriceRules ?? {})

  // effectiveLineGroups ↔ itemsState 동기화 — 기존 로컬 UI 상태(아코디언 열림 등)는 보존
  $effect(() => {
    const groups = effectiveLineGroups
    const prev = untrack(() => itemsState)
    itemsState = syncItemsWithGroups(groups, prev, (group) => newItemState(group.canonicalReservationId, group.startDate ?? '', group.endDate ?? '', {
      pickupMethod: group.pickupMethod, returnMethod: group.returnMethod,
      pickupTime: group.pickupTime, returnTime: group.returnTime,
      durationType: group.durationType,
    }, group.reservationIds))
    // 서버값(effectiveLineGroups)이 실제로 갱신된 시점(=다른 흐름의 invalidateAll 등)에는
    // 낙관적 오버라이드·미확정 디바운스 델타가 더 이상 필요 없다 — 전부 비워 서버값으로
    // 정합화(2026-09-02).
    qtyOverrides = {}
    editOptionOverrides = {}
    for (const id of Object.keys(debounceTimers)) {
      clearTimeout(debounceTimers[id])
      delete debounceTimers[id]
    }
    pendingDelta = {}
  })

  // ═══ 예약정보 수정 모드(/cart?edit=<예약 id>) — 일반 모드에서는 아래 어느 것도 동작하지 않는다 ═══
  // ① 쿠폰·포인트 초기값: $state(prop) 초기화 금지 규칙에 따라 $effect 로 주문 id 가 바뀔 때 1회만 채운다.
  let editInitAppliedFor: number | null = null
  $effect(() => {
    if (!data.isEditMode) return
    const orderId = data.editOrderId
    const couponIds = data.initialCouponIds
    const points = data.initialPoints
    untrack(() => {
      if (editInitAppliedFor === orderId) return
      editInitAppliedFor = orderId
      otSelectedCouponIds = new Set(couponIds)
      otPointsUsed = points ?? 0
    })
  })

  // 저장된 수령·반납 주소·요청사항·방문지점으로 통합 폼을 미리 채운다 — 고객이 아무것도 안 바꾸면 모든 줄이 '변경 없음'으로 판정되게 하는 기준값이다.
  // 이름·전자메일·휴대번호는 예약에 저장돼 있지 않아 회원 정보로 채운다(제출 게이트용, 줄 변경 판정에는 쓰이지 않음).
  // 공동현관 출입번호는 고객 화면 어디에도 노출하지 않는 값이라 채우지 않고, 변경 판정에서도 기준이 비어 있어 영향이 없다.
  // $state(prop) 초기화 금지 규칙에 따라 $effect + 주문 id 키로 1회만 실행.
  let editFormsPrefilledFor: number | null = null
  $effect(() => {
    if (!data.isEditMode) return
    const orderId = data.editOrderId
    const details = data.editReservationDetails
    const profile = sdUserProfileInfo
    untrack(() => {
      if (editFormsPrefilledFor === orderId) return
      const ids = Object.keys(details).sort((a, b) => Number(a) - Number(b))
      if (ids.length === 0) return
      editFormsPrefilledFor = orderId
      const d = details[ids[0]]
      const person = { name: profile?.name ?? '', email: profile?.email ?? '', phone: profile?.phone ?? '' }
      bulkRentalForm = { ...bulkRentalForm, ...person, addr: d.pickupAddressRoad ?? '', addrDetail: d.pickupAddressDetail ?? '', postalCode: d.pickupPostalCode ?? '', notes: d.pickupRequestNote ?? '', pickupPointId: d.pickupPointId ?? '' }
      bulkReturnForm = { ...bulkReturnForm, ...person, addr: d.returnAddressRoad ?? '', addrDetail: d.returnAddressDetail ?? '', postalCode: d.returnPostalCode ?? '', notes: d.returnRequestNote ?? '', pickupPointId: d.returnPointId ?? '' }
    })
  })

  // 대여 기간 유형 — 재발행(reissue) 경로와 같은 720분(12시간) 기준. 구매 상품은 'purchase'
  function editDurationType(isSale: boolean, startDate: string, endDate: string, pickupTime: string | null, returnTime: string | null): string {
    if (isSale) return 'purchase'
    const [ph, pm] = (pickupTime || '00:00').split(':')
    const [rh, rm] = (returnTime || '00:00').split(':')
    const sameDayMins = (parseInt(rh ?? '0', 10) * 60 + parseInt(rm ?? '0', 10)) - (parseInt(ph ?? '0', 10) * 60 + parseInt(pm ?? '0', 10))
    return startDate === endDate && sameDayMins > 0 && sameDayMins <= 720 ? '12h' : '24h'
  }
  const editOrderIdSet = $derived(new Set<string>(data.editOrderReservationIds ?? []))
  // ② 수정 모드 진입 시점의 값(서버값) 스냅샷 — 예약 id 별로 1회만 기록한다(주소·요청사항 등 폼 값은 예약에서 불러오지 않으므로 빈 값이 기준)
  const editOriginals = new Map<string, EditLineValues>()
  $effect(() => {
    if (!data.isEditMode) return
    const groups = effectiveLineGroups
    untrack(() => {
      for (const g of groups) {
        const orderIds = g.reservationIds.filter((id) => editOrderIdSet.has(id))
        if (orderIds.length === 0 || orderIds.every((id) => editOriginals.has(id))) continue
        const d = data.editReservationDetails?.[orderIds[0]]
        // 화면이 처음 열릴 때 거는 값 보정과 같은 규칙으로 기준값을 만든다 — 방식은 화면 변환 함수, 배송형 수령은 시간 00:00~24:00 고정
        const pm = toDeliveryMethod(g.pickupMethod, null)
        const rm = toDeliveryMethod(g.returnMethod, null)
        const deliveryPickup = isDeliveryTypeMethod(pm)
        const pt = deliveryPickup ? (g.pickupTime || '00:00') : g.pickupTime
        const rt = deliveryPickup ? '24:00' : g.returnTime
        const original: EditLineValues = {
          startDate: g.startDate, endDate: g.endDate,
          pickupMethod: pm, returnMethod: rm,
          pickupTime: pt, returnTime: rt,
          durationType: editDurationType(g.product?.sale_only === true, g.startDate, g.endDate, pt, rt),
          pickupAddressRoad: d?.pickupAddressRoad ?? null, pickupAddressDetail: d?.pickupAddressDetail ?? null, pickupPostalCode: d?.pickupPostalCode ?? null,
          returnAddressRoad: d?.returnAddressRoad ?? null, returnAddressDetail: d?.returnAddressDetail ?? null, returnPostalCode: d?.returnPostalCode ?? null,
          pickupRequestNote: d?.pickupRequestNote ?? null, returnRequestNote: d?.returnRequestNote ?? null,
          pickupPointId: d?.pickupPointId ?? null, returnPointId: d?.returnPointId ?? null, frontdoorPassword: null,
          qty: orderIds.length,
          options: g.options.map((o) => ({ optionProductId: o.optionProductId, name: o.name, qty: o.qty })),
        }
        for (const id of orderIds) editOriginals.set(id, original)
      }
    })
  })

  // ③ 저장 — 기존 reissue-reservation·create-order 흐름을 대체해 edit-order 를 1회 호출한다. 성공하면 true
  async function submitEditOrder(): Promise<boolean> {
    const reservationId = data.editReservationId
    if (reservationId === null) return false
    // 삭제 보류(화면에서만 숨김) 줄의 예약 id — 저장 목록에서 빠지면 서버가 취소 처리한다
    const deletedIds = new Set<string>(itemsState.filter((it) => it.deleted).flatMap((it) => [it.id, ...it.reservationIds]))
    const inputs: EditLineInput[] = []
    const strayIds: string[] = []
    for (const it of itemsState) {
      if (it.deleted) continue
      const g = groupsById.get(it.id)
      if (!g) continue
      const orderIds = it.reservationIds.filter((id) => editOrderIdSet.has(id))
      const isOrderLine = orderIds.length > 0
      // 수정 대상 주문이 아닌 줄(일반 장바구니의 hold/draft)은 체크한 것만 새 줄로 포함
      if (!isOrderLine && !it.checked) continue
      const ef = effectiveForms(it)
      const isSale = g.product?.sale_only === true
      // 배송형 수령은 시간이 요금·예약에 쓰이지 않아 00:00~24:00 으로 고정 취급(기준값과 같은 규칙)
      const deliveryPickup = isDeliveryTypeMethod(it.opts.rentalMethod)
      const curPickupTime = deliveryPickup ? (it.rentalTime || '00:00') : (it.rentalTime || null)
      const curReturnTime = deliveryPickup ? '24:00' : (it.returnTime || null)
      const current: EditLineValues = {
        startDate: it.rentalDate, endDate: it.returnDate,
        pickupMethod: it.opts.rentalMethod, returnMethod: it.opts.returnMethod,
        pickupTime: curPickupTime, returnTime: curReturnTime,
        durationType: editDurationType(isSale, it.rentalDate, it.returnDate, curPickupTime, curReturnTime),
        pickupAddressRoad: ef.rental.addr || null, pickupAddressDetail: ef.rental.addrDetail || null, pickupPostalCode: ef.rental.postalCode || null,
        returnAddressRoad: ef.ret.addr || null, returnAddressDetail: ef.ret.addrDetail || null, returnPostalCode: ef.ret.postalCode || null,
        pickupRequestNote: ef.rental.notes || null, returnRequestNote: ef.ret.notes || null,
        pickupPointId: ef.rental.pickupPointId || null, returnPointId: ef.ret.pickupPointId || null,
        frontdoorPassword: ef.rental.frontdoor || null,
        // 화면 수량(서버값 + 저장 전 ± 누적분) — 수정 모드의 ±는 서버에 반영하지 않으므로 저장 때 이 값으로 새 줄을 만든다
        qty: g.qty,
        options: g.options.map((o) => ({ optionProductId: o.optionProductId, name: o.name, qty: o.qty })),
      }
      // 수정 대상 주문 소속이 아닌 일반 장바구니 예약은 이 줄이 새로 만들어지면 중복이 되므로 저장 성공 뒤 정리한다
      strayIds.push(...it.reservationIds.filter((id) => !editOrderIdSet.has(id)))
      inputs.push({
        key: it.id,
        // create_hold_reservation 은 '부모 상품 id' 를 받아 그 아래 재고(자식)를 배정한다 → 부모 id 로 보낸다
        productId: resolveParentProductId(g.product) ?? g.productId,
        reservationIds: orderIds,
        current,
        original: isOrderLine ? (editOriginals.get(orderIds[0]) ?? null) : null,
      })
    }
    const body = buildEditOrderBody({
      reservationId,
      expectedReservationIds: data.editOrderReservationIds,
      lines: buildEditOrderLines(inputs, deletedIds),
      selectedCouponIds: otSelectedCouponIds,
      selectedPoints: otPointsUsed,
    })
    const res = await fetch('/api/reservations/edit-order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => null)
    if (!res) {
      csToast.error('네트워크 오류가 발생했습니다.')
      return false
    }
    const json = await res.json().catch(() => null) as { success?: boolean; error?: string; previous_final_amount?: number | null; final_amount?: number | null; dropped_coupons?: unknown[] } | null
    if (!res.ok || json?.success !== true) {
      csToast.error(json?.error ?? '예약 수정을 저장하지 못했어요. 잠시 후 다시 시도해 주세요.')
      if (res.status === 409) {
        // 낡은 화면(STALE 등) — 서버 최신값으로 다시 불러온다(화면 값·기준값 초기화)
        editOriginals.clear()
        itemsState = []
        await invalidateAll()
      }
      return false
    }
    const amountMessage = formatAmountChangedToast(json.previous_final_amount ?? null, json.final_amount ?? null)
    if (amountMessage) csToast.success(amountMessage)
    const dropped = json.dropped_coupons ?? []
    if (dropped.length > 0) csToast.warning(`사용 조건에 맞지 않는 쿠폰 ${dropped.length}장이 제외됐어요.`)
    // 일반 장바구니에서 새 줄로 옮겨 담은 예약은 주문 안에 새로 만들어졌으므로 원래 장바구니 예약은 정리한다(중복 방지, 실패해도 흐름 유지)
    for (const id of strayIds) fireAndLog('edit-order-stray-cleanup', '/api/checkout/remove-item', { reservationId: Number(id) })
    return true
  }

  // ── Footer + canProceed 5조건 가드
  // 필수 동의문 항목(rental_consent_items)이 등록돼 있으면 각 항목을 개별 체크해야 하고,
  // 등록된 항목이 없으면(레거시/미설정 상태) 기존처럼 단일 체크박스로 동작(하위호환).
  // 2026-08-30: CMS에 등록 UI만 있고 체크아웃에 전혀 연결되지 않던 공백을 감사로 발견해 연결.
  let manualAgreed = $state(false);
  let consentChecked = $state<Record<string, boolean>>({});
  const consentItems = $derived<RentalConsentItemRow[]>(sd.consentItems ?? [])
  const agreed = $derived(
    consentItems.length === 0
      ? manualAgreed
      : consentItems.every((c) => consentChecked[c.id] === true)
  )
  let showGuideModal = $state(false);
  // 이용안내 모달 본문 하단 페이드(2026-11-13, Stephen 지시) — 아래로 더 스크롤할 내용이 남아 있을 때만 하단을 흐리게(mask-image), 끝까지 내리면 해제해 마지막 줄이 흐려지지 않게 한다.
  let guideBodyEl = $state<HTMLElement | null>(null);
  let guideFadeBottom = $state(false);
  function updateGuideFade(): void {
    const el = guideBodyEl
    if (!el) return
    guideFadeBottom = el.scrollHeight - el.scrollTop - el.clientHeight > 4
  }
  $effect(() => {
    if (showGuideModal && guideBodyEl) void tick().then(updateGuideFade)
  })
  let isConfirming = $state(false);
  // 2026-09-07(Stephen 요청) — 이용안내 모달의 필수 동의 항목을 전부 체크하면 모달을
  // 자동으로 닫는다. 토글 직후 값으로 판정해야 하므로(consentChecked는 $state라 이 함수
  // 호출 시점엔 이미 갱신됨) 매 클릭마다 전체 목록을 재확인.
  function toggleConsentItem(id: string): void {
    consentChecked[id] = !consentChecked[id]
    if (consentItems.length > 0 && consentItems.every((c) => consentChecked[c.id] === true)) {
      showGuideModal = false
    }
  }

  // 필수 동의 사항 전체 선택(2026-11-13, Stephen 지시) — 하나라도 비어 있으면 전부 체크, 전부 체크된 상태면 전부 해제. 전부 체크되면 개별 체크와 같이 모달을 닫는다.
  const allConsentChecked = $derived(consentItems.length > 0 && consentItems.every((c) => consentChecked[c.id] === true))
  function toggleAllConsentItems(): void {
    const next = !allConsentChecked
    for (const c of consentItems) consentChecked[c.id] = next
    if (next) showGuideModal = false
  }

  // hold 재발행 확인 — 확정사양(AdminChatPanel.svelte .confirm-toast 패턴 재사용, 네이티브
  // window.confirm() 금지)을 따르기 위해 /account/rental/+page.svelte의 cancelPendingId
  // 패턴과 동일하게 Promise 기반으로 구현(2026-09-06 QA 지적 수정 — 기존엔 window.confirm()
  // 사용). askReissueConfirm()이 반환하는 Promise가 사용자가 버튼을 누를 때까지 대기하므로
  // 기존 footer-cta onclick 핸들러의 제어흐름(확인 시 계속, 취소 시 return)은 그대로 유지된다.
  let reissueConfirmVisible = $state(false)
  let reissueConfirmResolve: ((v: boolean) => void) | null = null
  function askReissueConfirm(): Promise<boolean> {
    reissueConfirmVisible = true
    return new Promise<boolean>((resolve) => { reissueConfirmResolve = resolve })
  }
  function resolveReissueConfirm(v: boolean): void {
    reissueConfirmVisible = false
    reissueConfirmResolve?.(v)
    reissueConfirmResolve = null
  }
  let footerVisible = $state(false);
  let footerSentinel = $state<HTMLDivElement | null>(null);

  // 조건 1: 결제 확정 대상(체크 해제·삭제되지 않은 상품)이 1개 이상
  const hasItems = $derived(itemsState.some(it => !it.deleted && it.checked))

  // 조건 2: 결제 확정 대상 상품의 날짜·시간(수령일·수령시간·반납일·반납시간) 모두 입력됨
  // (체크 해제한 상품은 제외) — 2026-08-19 재검수: 기존엔 날짜만 검증해 시간을 한 번도
  // 선택하지 않아도(빈 문자열 → 하위 로직에서 '00:00'으로 암묵 대체) 제출이 가능했던 결함 수정
  //
  // ⛔ 2026-09-07 정정(Stephen 확정) — 배송(isDeliveryLocked) 또는 택배의존
  // (isCourierDependent, 예: 크레이지샷배송) 방식은 RentalForm 스니펫이 시간선택 UI 자체를
  // 의도적으로 숨긴다(정책, 되돌리지 않음) — 그 leg는 애초에 사용자가 시간을 입력할 방법이
  // 없으므로, datesSet도 그 leg의 시간은 필수 항목에서 제외해야 한다. 날짜는 방식과 무관하게
  // 항상 필수로 유지 — 시간만 leg별로 조건부 면제.
  const datesSet = $derived(
    itemsState.every(it => {
      if (it.deleted || !it.checked) return true
      // 구매 라인은 날짜 UI가 없으므로 날짜 검증에서 제외 (rentalDate/returnDate가 영구 '' 상태 — C-1)
      if (!isRentalLine(groupsById.get(it.id)?.durationType ?? null)) return true
      const pickupTimeNeeded = !isDeliveryLocked(it.opts.rentalMethod) && !isCourierDependent(it.opts.rentalMethod)
      const returnTimeNeeded = !isDeliveryLocked(it.opts.returnMethod) && !isCourierDependent(it.opts.returnMethod)
      return it.rentalDate !== '' && (!pickupTimeNeeded || it.rentalTime !== '') &&
        it.returnDate !== '' && (!returnTimeNeeded || it.returnTime !== '')
    })
  )

  // [12] 수령 최소 선택 가능일 — 방식별 "N일 전 오후 H시까지" 규칙 (KST, pickupLeadTime.ts)
  // 방문·퀵·무인보관함 D-1 19시 / 배송형 D-2 19시. 시각은 호출 시점 기준(달력 표시는 매 렌더 재계산).
  const minPickupForSelectedMethod = $derived(
    bulkOpts.rentalMethod ? minPickupDate(leadRuleForMethod(bulkOpts.rentalMethod), Date.now()) : ''
  )

  // 조건 3: 수령 마감시각 검사 — 방식 미선택·날짜 미선택이면 통과(제출 단계는 datesSet이 막음).
  // 선택한 수령일이 최소일보다 이르면 차단(달력 사전 차단과 이중 방어).
  const deadlineOk = $derived(
    !bulkOpts.rentalMethod || !bulkDate || bulkDate >= minPickupForSelectedMethod
  )

  // 조건 4: 신원 확인 완료 — 2026-08-18 정책 변경: 장바구니는 가입 완료 계정만 접근
  // 가능(+page.server.ts에서 비회원·익명세션은 이미 /auth/login으로 리다이렉트됨) —
  // 게스트 OTP 인증 경로는 삭제, data.userId는 항상 존재하나 방어적으로 그대로 체크
  // data.userId는 +page.server.ts 반환값 (PageData 병합 — dev server 기동 시 $types 자동 재생성)
  const identityOk = $derived(data.userId != null)

  // 조건 2-1: 방문(visit) 방식 선택 + 등록된 방문지점이 1개 이상인 경우 지점 선택 필수
  // (2026-09-07 방문지점 콤보버튼 신규 기능 후속 — Stephen 확인 요청으로 발견된 공백 수정)
  // 지점이 정확히 1개면 자동선택 $effect(위 visitPickupPoints 선언부 참고)가 즉시
  // pickupPointId를 채우므로 실질적으로는 지점이 2개 이상일 때만 사용자가 직접 골라야
  // 통과한다. 지점이 0개(등록된 지점 없음)면 애초에 선택할 방법이 없으므로 필수에서 제외
  // — visitPickupPoints는 아래(§) 선언되지만 $derived 콜백은 컴포넌트 초기화가 끝난
  // 뒤에야 실제로 평가되므로 선언 순서와 무관하게 참조 가능(다른 $derived들도 동일 패턴).
  // 2026-09-10(Stephen 확정): '무인보관함'(locker)도 방문(visit)과 동일하게 실물 지점을
  // 골라야 하므로(RentalForm 스니펫의 isPointPickupMethod와 동일 기준) 지점 필수 판정도
  // 함께 확장한다 — visit만 검사하면 locker 선택 시 지점을 안 골라도 제출이 통과해버린다.
  const pickupPointsSet = $derived(
    itemsState.every(it => {
      if (it.deleted || !it.checked) return true
      const pickupPointNeeded = (it.opts.rentalMethod === 'visit' || it.opts.rentalMethod === 'locker') && visitPickupPoints.length > 0
      const returnPointNeeded = (it.opts.returnMethod === 'visit' || it.opts.returnMethod === 'locker') && visitPickupPoints.length > 0
      const ef = effectiveForms(it)
      return (!pickupPointNeeded || ef.rental.pickupPointId !== '') &&
        (!returnPointNeeded || ef.ret.pickupPointId !== '')
    })
  )

  // 조건 5: 약관 동의
  // canProceed: 6가지 조건 모두 충족
  const canProceed = $derived(hasItems && datesSet && pickupPointsSet && deadlineOk && identityOk && agreed)

  // ⚠️ 2026-10-02: 이름/이메일/휴대번호/주소 미입력은 이제 경고 토스트가 아니라 제출 게이트(formsComplete, 아래)로 막는다.
  // 수령·반납 입력 정보 완전성(2026-10-02, Stephen 확정): 이름·전자메일·휴대번호·기본주소·상세주소를(요청 사항은 선택)
  // 수령·반납 양쪽 모두 빠짐없이 입력해야 예약신청이 가능하다(방문·무인보관함·퀵·택배 등 방식 무관).
  // 대여 라인이 대상이고, 판매전용 구매 라인은 단독 카트(주문설정)일 때만 대상이다(혼합 카트의 구매 라인은 폼을 받지 않는다).
  const formsComplete = $derived(
    itemsState.every(it => {
      if (it.deleted || !it.checked) return true
      const isRental = isRentalLine(groupsById.get(it.id)?.durationType ?? null)
      if (!isRental && !readIsPurchaseOnly()) return true
      const ef = effectiveForms(it)
      return isCartFormComplete(ef.rental) && isCartFormComplete(ef.ret)
    })
  )

  // 완료 버튼 문구 — 2026-08-18: 장바구니 접근이 회원 전용으로 고정되어 비회원 분기 제거
  // 판매전용 단독 카트는 곧바로 PG 결제로 이어지므로 '결제하기'(2026-10-01) — 대여 포함 카트는 기존 문구 유지
  const confirmLabel = $derived(readIsPurchaseOnly() ? '결제하기' : '예약신청완료')

  // 페이지 최하단(결제 영역) 근접 시에만 CTA 푸터 노출 — 절대 위치 기반(IntersectionObserver)이라
  // 스크롤 방향 델타 비교 방식과 달리 관성·러버밴드 반동에 의한 반복 토글(떨림)이 구조적으로 발생하지 않음
  $effect(() => {
    const sentinel = footerSentinel
    if (!sentinel) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        footerVisible = entry.isIntersecting
        liftToastAboveFooter(entry.isIntersecting)
      },
      { threshold: 0 }
    )
    observer.observe(sentinel)
    return () => { observer.disconnect(); liftToastAboveFooter(false) }
  })

  // 토스트 하단 위치(2026-10-05): 고정 CTA 푸터(.cart-footer)는 페이지 최하단 근처에서만 올라온다(footerVisible). 토스트 위치를 항상 푸터 높이만큼
  // 띄워 두면(이전: 140/170px 상시) 푸터가 없는 구간에서 토스트가 화면 중간에 떠서 달력·입력 UI를 가렸다. 기본은 다른 화면과 같은 하단 가장자리,
  // 푸터가 실제로 보이는 동안에만 푸터 높이만큼 올린다 — 값은 layout의 <Toaster> offset이 읽는 CSS 변수(--cs-toast-bottom[-m])로 전달.
  function liftToastAboveFooter(on: boolean) {
    const style = document.documentElement.style
    if (on) {
      // 푸터 실측 높이 + 여백(601~640px는 푸터가 세로 스택인데 토스트 라이브러리는 PC 변수를 쓰므로 두 변수에 같은 값을 넣는다).
      // 측정 실패 시 고정 폴백(PC 140 / 모바일 170).
      const h = document.querySelector<HTMLElement>('.cart-footer')?.offsetHeight ?? 0
      const lift = h > 0 ? `${h + 16}px` : null
      style.setProperty('--cs-toast-bottom', lift ?? '140px')
      style.setProperty('--cs-toast-bottom-m', lift ?? '170px')
    } else {
      style.removeProperty('--cs-toast-bottom')
      style.removeProperty('--cs-toast-bottom-m')
    }
  }

  // 금액(약정 요금) 레이아웃 진입 감지 — 대여설정(수령·반납 날짜·시간)이 미완성인 채로
  // 금액 영역까지 스크롤하면 경고 토스트로 안내(footerSentinel과 동일 IntersectionObserver 패턴)
  //
  // ⛔ 2026-09-09(Stephen 신고 — PC·모바일 반응형 공통 "작동이 오락가락함") 원인·수정:
  // 센티널(.price-section-sentinel)이 1px에 rootMargin 미지정 상태라, 브라우저의 교차판정
  // 샘플링(보통 rAF 주기)이 빠른 스크롤(특히 모바일 플릭 관성 스크롤) 중 이 1px 구간을
  // 프레임 사이로 완전히 건너뛰어 isIntersecting=true가 단 한 번도 샘플링되지 않는 경우가
  // 실사용에서 발생 — "가끔 뜨고 가끔 안 뜨는" 증상의 원인. rootMargin으로 판정 영역 자체를
  // 넓혀(실제 DOM 높이·레이아웃은 무변경 — 순수 IntersectionObserver 계산 마진) 빠른
  // 스크롤에도 반드시 한 번 이상 샘플링되도록 방어.
  let priceSectionSentinel = $state<HTMLDivElement | null>(null)
  $effect(() => {
    const sentinel = priceSectionSentinel
    if (!sentinel) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        // 2026-09-10(Stephen 신고 "반납 방법 아코디언을 펼치지 않으면 경고가 안 뜬다" 재조사)
        // 원인·수정: 아코디언 펼침 여부와는 무관 — 수령/반납 "방식"(rentalMethod/
        // returnMethod) 자체가 미선택인 경우를 이 조건이 전혀 검사하지 않고 있었다.
        // datesSet은 방식에 따라 "시간 입력이 필요한지"만 판정할 뿐 방식 자체의 null
        // 여부는 보지 않고, pickupPointsSet도 마찬가지(방문 방식일 때만 지점 필요) —
        // 그래서 날짜·시간이 이미 채워져 있는데 방식만 미선택인 경우(제출 버튼은
        // methodSelectionValid로 정상 차단되지만) 경고 토스트만 조용히 누락됐다.
        // readyToSubmit(canProceed && methodSelectionValid)에는 이미 포함돼 있으므로
        // 여기도 동일하게 추가 — 제출 게이팅과 경고 토스트 판정 기준을 일치시킴.
        if (entry.isIntersecting && hasItems && (!datesSet || !pickupPointsSet || !formsComplete || !methodSelectionValid)) {
          showSubmitBlockerWarning()
        }
      },
      { threshold: 0, rootMargin: '150px 0px 150px 0px' }
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  })

  // 2026-11-13(Stephen 지적) — 위 관찰자는 쿠폰·포인트 목록 맨 아래 센티널이라, 필수 입력을 비운 채 옵션 영역을 지나 아래로 스크롤해도
  // 한참 내려가기 전에는 경고·이동이 일어나지 않았다. 옵션 영역(Order items) 바로 다음인 'Order Total' 섹션 상단에 닿는 순간에도 같은 경고와 이동을 건다.
  // 첫 관찰(페이지 진입 시 이미 보이는 경우)은 건너뛰어 열자마자 화면이 튀지 않게 한다.
  $effect(() => {
    const el = orderTotalSectionEl
    if (!el) return
    let first = true
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (first) { first = false; return }
        if (entry.isIntersecting && hasItems && (!datesSet || !pickupPointsSet || !formsComplete || !methodSelectionValid)) {
          showSubmitBlockerWarning()
        }
      },
      { threshold: 0, rootMargin: '0px 0px -40% 0px' }
    )
    observer.observe(el)
    return () => observer.disconnect()
  })

  // ── Helpers
  const DUR_LABELS: Record<DurationType, string> = {
    '12h': '12H', '24h': '24H', '1day': '1일', 'purchase': '구매',
  }
  const DUR_TYPES: DurationType[] = ['12h', '24h', '1day', 'purchase']

  // CMS 대여관리(/cms/set/rental)에서 설정한 실제 이름을 우선 사용 — 아래 맵은 CMS 데이터가
  // 아직 로드되지 않았거나 해당 method_key가 CMS 목록에 없을 때만 쓰는 최후 폴백
  const DELIVERY_LABELS: Record<DeliveryMethod, string> = {
    crazydelivery: '크레이지배송', quick: '퀵서비스',
    locker:        '무인보관함',   visit: '직접방문', epost: '택배',
    delivery:      '택배',
  };
  // 2026-09-04: 최초진입 시 방식이 완전 미선택(null)일 수 있음 — "날짜 미선택"(period-unset)과
  // 동일한 문구 관례로 "미선택" 표시.
  function methodLabel(m: DeliveryMethod | null): string {
    if (!m) return '미선택'
    const cmsOpt = sdDeliveryOpts.find(o => o.method_key === m)
    return cmsOpt?.name ?? DELIVERY_LABELS[m] ?? m;
  }
  // activeItems(예약신청 완료 화면 파라미터) 전용 — DELIVERY_LABELS 폴백 그대로 유지하되
  // null(미선택)만 방어. readyToSubmit 게이트를 통과한 뒤에만 도달하는 경로라 실제로는
  // 항상 non-null이지만, TypeScript 인덱스 시그니처 요구를 non-null assertion 없이 충족한다.
  function deliveryLabelOrRaw(m: DeliveryMethod | null): string {
    return m ? (DELIVERY_LABELS[m] ?? m) : '';
  }

  // 단가: 실제 요금정책(price_rules) 기준. 없는 요금은 null — 추정값·대체값을 절대 만들지 않는다
  // (2026-09-30, Stephen 정책: 요금 미입력은 관리자 영역. 종전의 150000 / 24h×0.6 폴백 제거).
  //   · 24h가 null → "요금 미정" 표시 + 예약 신청 차단(itemPriceUnset/priceUnsetBlocked)
  //   · 12h만 null → 24시간 단위 올림 계산(calcRentalFee halfDayPrice=null, 서버 Migration 584와 동일)
  // 2026-08-28: 그룹 병합 이후 카드 렌더링은 전부 CartLineGroup 기준으로 동작
  function itemRate24h(line: CartLineGroup | undefined): number | null {
    if (!line || isOptionsOnlyLine(line)) return null
    return sdPriceRules[line.productId ?? '']?.price24h ?? line.price24h ?? null
  }
  function itemRate12h(line: CartLineGroup | undefined): number | null {
    if (!line || isOptionsOnlyLine(line)) return null
    return sdPriceRules[line.productId ?? '']?.price12h ?? line.price12h ?? null
  }
  // 대여 라인인데 24h 요금이 없는 경우 — 대여요금 산정 불가("요금 미정"). 구매(판매전용) 라인은 대상 아님.
  function itemPriceMode(line: CartLineGroup | undefined) {
    return parsePriceDisplayMode(line?.product?.price_display_mode)
  }
  // '옵션상품담기' — 본상품 요금 없이 옵션 요금만 청구한다(옵션의 12시간 계산은 유지)
  function isOptionsOnlyLine(line: CartLineGroup | undefined): boolean {
    return itemPriceMode(line) === 'options_only'
  }
  function itemPriceUnset(line: CartLineGroup | undefined): boolean {
    if (!line || !isRentalLine(line.durationType ?? null) || itemPriceMode(line)) return false
    return itemRate24h(line) === null
  }
  // 카드 요금 표시용 — 구매 라인은 실제 판매금액, 대여 라인은 등록된 24h/12h 실값(없으면 null)
  function itemPriceDisplay(line: CartLineGroup | undefined):
    | { kind: 'purchase'; price: number }
    | { kind: 'rental'; day: number | null; half: number | null }
    | { kind: 'mode'; label: string }
    | { kind: 'blank' } {
    if (priceDisplayLabel(itemPriceMode(line))) return { kind: 'mode', label: priceDisplayLabel(itemPriceMode(line)) }
    if (isOptionsOnlyLine(line)) return { kind: 'blank' }
    if (line?.durationType === 'purchase') return { kind: 'purchase', price: line.product?.sale_price ?? 0 }
    return { kind: 'rental', day: itemRate24h(line), half: itemRate12h(line) }
  }
  // 대여료(실제 결제금액 계산 RPC와 정합) — calcRentalFee(cartRentalFee.ts)가
  // calculate_cart_total RPC와 동일 산식으로 일수×24h요율 + 잔여시간 12h요율 가산을 계산한다.
  // 2026-09-01: 위 itemCardRate()의 단일요율 근사값(다일 대여 시 일수 미반영, 당일대여 12h/24h
  // 조합 미반영)을 대체 — "총 대여기간" 표시·실제 결제금액과 일치하는 미리보기 제공.
  // 판매전용(sale_only) 상품은 대여일수와 무관하게 판매금액을 그대로 반환한다(Migration #416).
  // 2026-09-03(Stephen 확정) — 수령방식이 배송으로 잠기면(요청 A 발동 시) 시간선택 UI 자체가
  // 사라져 pickup_time/return_time이 실제 선택값이 아니라 화면 임시 기본값(12:00/13:00)일
  // 뿐이다 — 12시간 블록 산식(calcRentalFee)에 그 임의의 1시간 차이를 넣으면 "N일"이어야 할
  // 요금이 "N일+12시간"으로 잘못 가산된다. calcRentalMinutes의 deliveryLocked 옵션으로
  // 시각을 무시하고 순수 N일만 청구하도록 우회한다.
  // 2026-09-04(Stephen 확정, 4가지 수령→반납 조합별 금액 검증 중 수정) — 이 deliveryLocked
  // 판정은 CMS is_bulk_delivery가 아니라 is_delivery_type 기준(isDeliveryTypeMethod)으로
  // 바뀌었다 — "요청 A"(반납강제고정)가 켜져있는지와 무관하게, 수령이 배송이면 항상 1day
  // 청구가 성립해야 하기 때문(배송+배송아님 조합도 동일하게 1day 청구).
  // ⚠️ 2026-09-03(같은 날 정정, Stephen 지적 — CRITICAL) — 최초 구현은 line.pickupMethod(서버가
  // 페이지 로드 시점에 내려준 DB 저장값, CartLineGroup)로 판정했으나, 사용자가 "대여예약옵션"
  // 패널에서 수령방식을 바꾸는 즉시(체크아웃 제출 전) 반영돼야 할 값은 그 방식이 아니라
  // it.opts.rentalMethod(itemsState의 실시간 클라이언트 상태)다 — checkedShippingItems(배송비
  // 계산)가 이미 이 필드를 쓰고 있던 것과 동일 원칙. line.pickupMethod 기준으로는 아직
  // 서버에 저장되지 않은 방금 전환한 배송 선택이 반영되지 않아 "왕복 배송" 화면에서도 여전히
  // 12h 블록 산식이 잘못 적용되는 실사용 버그로 이어졌다.
  // 휴무일 포함 배송 연장(2026-09-12) — 서버(compute_reservation_line_amount)와 동일하게
  // "이미 확장된" 날짜 구간(effectiveStart/effectiveEnd)을 기준으로 정상 요금을 먼저 계산한
  // 뒤, 연장일수만큼 정상요율분을 빼낸다(rental-fee-policy.md 신설 절 참고). 방식이
  // is_courier_dependent가 아니면 calcHolidayExtension이 자연히 0 연장을 반환해 기존 동작과
  // 완전히 동일(날짜 미확정 시에도 빈 값 그대로 통과 — calcRentalFee가 0 처리).
  type HolidayExtCartItem = { rentalDate: string; returnDate: string; opts: { rentalMethod: DeliveryMethod | null; returnMethod: DeliveryMethod | null } }
  function itemHolidayExtension(it: HolidayExtCartItem) {
    if (!it.rentalDate || !it.returnDate) {
      return { effectiveStart: it.rentalDate, effectiveEnd: it.returnDate, pickupExtraDays: 0, returnExtraDays: 0 }
    }
    return calcHolidayExtension(
      it.rentalDate,
      it.returnDate,
      isCourierDependent(it.opts.rentalMethod),
      isCourierDependent(it.opts.returnMethod),
      courierClosedSet,
    )
  }
  // "+휴무일 포함" 배지 판정(2026-09-16) — RentalForm 스니펫(열린 아코디언) 내부의
  // holidayExtraDays 계산과 완전히 동일한 단일 날짜 미리보기 로직을 공용 함수로 분리.
  // 아코디언이 닫혀 collapsed-summary(datetime-wrap acc-collapsed-summary)로 표시될 때도
  // 열려있을 때와 동일하게 배지가 보이도록, "대여예약옵션" 상단 요약 바 + "대여 방법"·
  // "반납 방법" 개별 아코디언 요약 바 총 4곳에서 재사용한다(전부 bulkDate/bulkReturnDate
  // 기준 — RentalForm 내부에서는 props.selectedDate로 계산되는 것과 값 자체는 동일).
  function collapsedHolidayExtraDays(method: DeliveryMethod | null, date: string, isPickupLeg: boolean): number {
    if (!isCourierDependent(method) || !date) return 0
    const preview = isPickupLeg
      ? calcHolidayExtension(date, date, true, false, courierClosedSet)
      : calcHolidayExtension(date, date, false, true, courierClosedSet)
    return isPickupLeg ? preview.pickupExtraDays : preview.returnExtraDays
  }
  function itemRentalFee(
    line: CartLineGroup | undefined,
    it: { rentalDate: string; returnDate: string; rentalTime: string; returnTime: string; opts: { rentalMethod: DeliveryMethod | null; returnMethod: DeliveryMethod | null } },
  ): number {
    if (line?.durationType === 'purchase') return line.product?.sale_price ?? 0
    const r24 = itemRate24h(line)
    if (r24 === null) return 0   // 24h 요금 미등록 — 산정 불가(추정 금지), 예약 신청은 priceUnsetBlocked로 차단
    const r12 = itemRate12h(line)
    const ext = itemHolidayExtension(it)
    const fullFee = calcRentalFee({
      startDate: ext.effectiveStart,
      endDate: ext.effectiveEnd,
      pickupTime: it.rentalTime,
      returnTime: it.returnTime,
      dailyPrice: r24,
      halfDayPrice: r12,
      deliveryLocked: isDeliveryTypeMethod(it.opts.rentalMethod),
    })
    const extensionDays = ext.pickupExtraDays + ext.returnExtraDays
    return Math.max(fullFee - extensionDays * r24, 0)
  }
  function itemDeposit(line: CartLineGroup | undefined): number {
    if (!line || isOptionsOnlyLine(line)) return 0
    return sdPriceRules[line.productId ?? '']?.deposit ?? line.deposit ?? 0
  }
  // 옵션상품 금액 합계 — 2026-09-03(Stephen 확정, 2026-08-18 결정 번복): 옵션도 본상품과
  // 동일한 12시간 블록 산식(calcRentalFee)을 적용한다. 옵션은 본상품과 같은 예약 건에 귀속돼
  // 동일 대여기간(it)을 공유하므로 그대로 재사용.
  // ⚠️ 2026-09-03(같은 날 정정, Stephen 지적 — CRITICAL) — 최초 구현은 "12시간 요금 =
  // unit_price÷2"로 파생시켰으나, 이는 "1일 요금 = 12시간×2"라는 잘못된 가정이다. 본상품처럼
  // 옵션상품도 실제로는 12h/24h가 서로 독립적으로 설정된 별개 요금이다(예: 실데이터에서
  // 24h=30000인 옵션의 실제 12h가는 25000 — 15000이 아님). unit_price÷2로 계산하면 절대 안 됨.
  // → 옵션 상품 자체의 price_rules에서 조회한 독립 12h가(unitPrice12h, +page.server.ts에서
  // 옵션상품별로 조회)를 사용한다. 그 옵션 상품에 12h price_rule이 아예 없으면(unitPrice12h
  // null) 블록 가산을 적용할 근거가 없으므로 기존(#436 이전)처럼 flat(unit_price × qty)로
  // 폴백한다 — 없는 값을 추정해서 채우지 않는다.
  // 판매전용(구매) 상품은 "대여기간" 개념이 없으므로 기존처럼 flat 유지(Migration #436과 정합).
  // 옵션 1건의 최종 청구금액(수량 반영) — itemOptionsAmount의 reduce 본문을 단건용으로 추출
  // (2026-09-09: 예약신청완료 화면에 옵션별 요금을 표시하기 위해 신설 — 계산 로직은 완전히 동일).
  function itemOptionFee(
    line: CartLineGroup | undefined,
    it: { rentalDate: string; returnDate: string; rentalTime: string; returnTime: string; opts: { rentalMethod: DeliveryMethod | null; returnMethod: DeliveryMethod | null } },
    o: { unitPrice: number; unitPrice12h: number | null; qty: number },
  ): number {
    if (!line) return 0
    if (line.durationType === 'purchase' || o.unitPrice12h == null) {
      return o.unitPrice * o.qty
    }
    // 2026-09-19 Stephen 확정 — 옵션상품도 본상품(itemRentalFee)과 동일하게 연장된 날짜
    // 구간(effectiveStart/effectiveEnd)으로 정상 요금을 먼저 계산한 뒤, 연장일수만큼
    // 정상요율분을 빼낸다(연장일 자체의 50% 할인요금은 별도로 otHolidayExtraFee에서
    // calcOptionsHolidayExtraFee로 가산 — 이중할인 방지 원칙상 discount 대상 기준액에서는
    // 완전히 제외). 과거(migration 501)에는 옵션에 이 특례 자체가 미적용이라 연장일도
    // 정상가 그대로 청구됐는데, 이게 "심각한 변경정책 미적용 오류"로 지적됨 — 본상품과
    // 동일한 netting을 적용하도록 교체.
    const ext = itemHolidayExtension(it)
    const fullFee = calcRentalFee({
      startDate: ext.effectiveStart,
      endDate: ext.effectiveEnd,
      pickupTime: it.rentalTime,
      returnTime: it.returnTime,
      dailyPrice: o.unitPrice,
      // 본상품이 12h 요금 없음이면 옵션도 본상품과 동일하게 24시간 단위 올림 일수를 따른다
      // (서버 compute_reservation_line_amount는 옵션에 본상품의 v_days·v_has_half를 그대로 쓴다)
      halfDayPrice: itemRate12h(line) === null && !isOptionsOnlyLine(line) ? null : o.unitPrice12h,
      deliveryLocked: isDeliveryTypeMethod(it.opts.rentalMethod),
    })
    const extensionDays = ext.pickupExtraDays + ext.returnExtraDays
    return Math.max(fullFee - extensionDays * o.unitPrice, 0) * o.qty
  }
  function itemOptionsAmount(
    line: CartLineGroup | undefined,
    it: { rentalDate: string; returnDate: string; rentalTime: string; returnTime: string; opts: { rentalMethod: DeliveryMethod | null; returnMethod: DeliveryMethod | null } },
  ): number {
    if (!line) return 0
    return line.options.reduce((s, o) => s + itemOptionFee(line, it, o), 0)
  }

  // 수량 N대 그룹의 휴무일 연장요금 — 서버와 동일: 본상품 부분은 N배, 옵션 부분은 대표 예약 1건에만 저장돼 1회만(2026-10-11 정정, sp3-qa 대조).
  function groupHolidayExtra(
    line: CartLineGroup | undefined,
    it: { rentalDate: string; returnDate: string; rentalTime: string; returnTime: string; opts: { rentalMethod: DeliveryMethod | null; returnMethod: DeliveryMethod | null } },
  ): number {
    if (!line || line.durationType === 'purchase') return 0
    const r24 = itemRate24h(line) ?? (isOptionsOnlyLine(line) ? 0 : null)
    if (r24 === null) return 0
    const ext = itemHolidayExtension(it)
    const units = Math.max(line.qty ?? 1, 1)
    return calcHolidayExtraFee(ext.pickupExtraDays, ext.returnExtraDays, r24) * units
      + calcOptionsHolidayExtraFee(ext.pickupExtraDays, ext.returnExtraDays, line.options ?? [])
  }

  // 수량 N대 그룹의 대여료+옵션 금액 — 서버와 동일: 대여료는 N배, 옵션은 1회(옵션은 대표 예약 1건에만 저장됨).
  function groupRentalAndOptions(
    line: CartLineGroup | undefined,
    it: { rentalDate: string; returnDate: string; rentalTime: string; returnTime: string; opts: { rentalMethod: DeliveryMethod | null; returnMethod: DeliveryMethod | null } },
  ): number {
    return itemRentalFee(line, it) * Math.max(line?.qty ?? 1, 1) + itemOptionsAmount(line, it)
  }

  // 1일차 요금(본상품 + 옵션) — 서버 compute_reservation_line_amount.first_day_amount(Migration 621)와 동일.
  // "1일차 한정" 쿠폰(discount_scope='first_day')의 기준 금액. 수량 1 기준(호출부에서 qty 배수 적용).
  function itemFirstDayAmount(
    line: CartLineGroup | undefined,
    it: { rentalDate: string; returnDate: string; rentalTime: string; returnTime: string; opts: { rentalMethod: DeliveryMethod | null; returnMethod: DeliveryMethod | null } },
    units = 1,
  ): number {
    if (!line) return 0
    const rent = itemRentalFee(line, it)
    const total = rent + itemOptionsAmount(line, it)
    // units(수량 N대): 서버와 동일 — 옵션은 대표 예약 1건에만 있어 나머지 N-1대는 본상품만 계산(2026-10-11 정정)
    if (line.durationType === 'purchase') return rent * (units - 1) + total
    const r24 = itemRate24h(line) ?? (isOptionsOnlyLine(line) ? 0 : null)
    if (r24 === null) return 0
    const r12 = itemRate12h(line) ?? (isOptionsOnlyLine(line) ? 0 : null)
    const ext = itemHolidayExtension(it)
    const feeInput = {
      startDate: ext.effectiveStart,
      endDate: ext.effectiveEnd,
      pickupTime: it.rentalTime,
      returnTime: it.returnTime,
      dailyPrice: r24,
      halfDayPrice: r12,
      deliveryLocked: isDeliveryTypeMethod(it.opts.rentalMethod),
    }
    const mainFirst = calcFirstDayFee(feeInput, itemRentalFee(line, it))
    const fullDay = hasFullRentalDay(feeInput)
    const optsFirst = line.options.reduce((sum, o) => {
      const optFee = itemOptionFee(line, it, o)
      if (o.unitPrice12h == null) return sum + optFee
      return sum + Math.min(optFee, o.qty * (fullDay ? o.unitPrice : o.unitPrice12h))
    }, 0)
    return Math.min(mainFirst, rent) * (units - 1) + Math.min(mainFirst + optsFirst, total)
  }

  // ── 등급별 할인율
  const GRADE_RATE: Record<string, number> = { NONE: 0, EASY: 0, POP: 10, CRAZY: 20 }

  const otGrade = $derived<string>(sd.membershipGrade ?? 'NONE')
  const otDiscountRate = $derived(GRADE_RATE[otGrade] ?? 0)

  // 대여료 소계 — 체크된(선택된) 상품만 합산 (체크 해제 시 약정요금에서 제외)
  // 옵션상품 금액(itemOptionsAmount)은 대여료와 달리 qty 배수를 적용하지 않고 1회만 합산 — 서버는 옵션을 대표 예약 1건에만 저장·계산한다(2026-10-11 정정, groupRentalAndOptions)
  // 2026-10-02(Stephen 확정): 휴무일 연장요금도 이 총 기본 대여요금(T)에 합산한다 — 멤버십·쿠폰 할인 대상 포함(Migration 626).
  const otSubtotal = $derived(
    itemsState.reduce((sum, it) => {
      if (it.deleted || !it.checked) return sum
      const line = groupsById.get(it.id)
      return sum + groupRentalAndOptions(line, it) + groupHolidayExtra(line, it)
    }, 0)
  )

  // 주문의 1일차 기준 금액(합계) — 서버 order_first_day_base와 동일(상품별 min(라인 합계, 1일차 요금) × 수량)
  const otFirstDayBase = $derived(
    itemsState.reduce((sum, it) => {
      if (it.deleted || !it.checked) return sum
      const line = groupsById.get(it.id)
      return sum + itemFirstDayAmount(line, it, Math.max(line?.qty ?? 1, 1))
    }, 0)
  )

  // 멤버십 할인 — otMembershipDiscount 선언은 otCouponDiscount 이후로 이동됨(쿠폰 중복
  // 허용 여부를 함께 판정해야 해서 sdCoupons/otSelectedCouponIds 선언 뒤로 옮김, 2026-09-21)

  const sdDeliveryOpts = $derived((data.deliveryOptions as Array<{ method_key: string; name: string; is_bulk_delivery: boolean; is_courier_dependent: boolean; is_delivery_type: boolean }> | undefined) ?? [])

  // 배송 허용지역(/cms/set/rental "배송지역 관리정보") — 1건 이상이면 배송형(is_delivery_type) 수령·반납 주소 제한, 0건이면 제한 없음
  const sdDeliveryAreas = $derived((data.deliveryAreas as DeliveryAreaLike[] | undefined) ?? [])
  const DELIVERY_AREA_MESSAGE = '배송가능지역이 아닙니다. 죄송합니다.'
  // 이 방식·주소 조합이 허용지역 밖인지 (주소가 비었거나 배송형이 아니면 false)
  // 우편번호를 알면 허용지역 안의 배송 가능 우편번호 구간까지 확인한다(같은 시군구라도 배송 불가 동네 차단)
  function isOutOfDeliveryArea(method: DeliveryMethod | null, addr: string, postal?: string | null): boolean {
    if (sdDeliveryAreas.length === 0 || !addr.trim()) return false
    if (!isDeliveryTypeMethod(method)) return false
    return !isAddressInDeliveryArea(addr, sdDeliveryAreas, postal)
  }

  // 왕복요금/반납요금: CMS "/cms/set/rental > 배송 설정"(rental_shipping_settings) —
  // 배송비(왕복/배송/반납요금) — 3-way 배타 규칙(2026-08-30 확정, cartShippingFee.ts 헤더
  // 참고): 수령+반납 둘 다 배송이면 왕복요금만, 수령만 배송이면 배송요금만, 반납만 배송이면
  // 반납요금만 부과(스태킹 없음). 상품(예약)마다 반복 부과하지 않고 체크된 카트 전체
  // 기준으로 최대 1회만 부과 — 순수 함수(calcShippingFee, $lib/utils/cartShippingFee)에 위임.
  const sdShippingSettings = $derived((data.shippingSettings as {
    enable_round_trip: boolean; round_trip_fee: number | null
    enable_delivery: boolean;   delivery_fee: number | null
    enable_return: boolean;     return_fee: number | null
    shipping_guide: string | null
    locker_guide_text: string | null  // 무인보관함 안내문({방식} 토큰)
    max_rental_days: number | null  // [11] 최대 대여일수
  } | null | undefined) ?? null)

  // [11] 최대 반납일 = 수령일 + max_rental_days (DB 설정값, 기본 15일)
  // bulkDate가 없거나 max_rental_days 미설정이면 제한 없음(undefined)
  // 2026-09-30: 배송형은 요금이 "날짜차+1일"(포함 일수)이라 수령일 포함 max일 → 수령일+(max-1),
  // 일반 방식은 "차이×24h"라 수령일+max (10/2 수령·최대 15일: 배송형 10/16, 그 외 10/17까지).
  const maxReturnDate = $derived(
    calcMaxReturnDate(bulkDate, sdShippingSettings?.max_rental_days, isDeliveryTypeMethod(bulkOpts.rentalMethod))
  )

  // 2026-09-05(Stephen 지시 — 배송요금 미부과 CRITICAL 결함 수정): "이 방식이 배송인가"
  // 판정을 isDeliveryLocked(is_bulk_delivery, "요청 A" 강제묶음 전용)에서
  // isDeliveryTypeMethod(is_delivery_type)로 교체. is_bulk_delivery는 크레이지샷배송의
  // 반납강제고정 여부와 무관하게 false로 유지될 수 있는 별개 운영 토글이라, 그 값에 배송비
  // 부과 여부를 의존시키면 is_bulk_delivery=false인 상태에서 실제로 배송 방식을 선택해도
  // 왕복/배송/반납요금이 전부 0원으로 계산되는 결함이 있었다(실측 확인 — calcShippingFee 자체는
  // 정상, 입력값만 잘못됐었음). is_delivery_type은 이미 대여요금 1day 강제청구·반납콤보
  // 제외·서버 최종방어선(set_reservation_shipment_method) 전부가 공유하는 "이 방식은
  // 배송이다"라는 유일한 판정 기준(Migration #445)이므로 배송비도 동일 기준으로 통일한다.
  const checkedShippingItems = $derived<ShippingFeeItem[]>(
    itemsState
      .map((it) => ({ it, product: groupsById.get(it.id)?.product }))
      .filter(({ it }) => !it.deleted && it.checked)
      .map(({ it, product }) => {
        // 구매 라인: rentalMethod가 영구 null이므로 'crazydelivery'(편도 택배 고정)로 판정 (C-3)
        const isPurchase = groupsById.get(it.id)?.durationType === 'purchase'
        // 판매전용 단독 카트(2026-10-01): 고객이 고른 수령 방법으로 배송비 판정(미선택이면 편도 택배 가정). 혼합은 기존 고정.
        const purchasePickup = readIsPurchaseOnly() ? (it.opts.rentalMethod ?? ('crazydelivery' as const)) : ('crazydelivery' as const)
        const effectivePickupMethod = isPurchase ? purchasePickup : it.opts.rentalMethod
        const effectiveReturnMethod = isPurchase ? ('crazydelivery' as const) : it.opts.returnMethod
        return {
          pickupIsDelivery: isShippingFeeMethod(effectivePickupMethod),
          returnIsDelivery: isShippingFeeMethod(effectiveReturnMethod),
          shipping_round_trip: (product as ProductRow & { shipping_round_trip?: boolean | null } | undefined)?.shipping_round_trip ?? true,
          shipping_delivery: (product as ProductRow & { shipping_delivery?: boolean | null } | undefined)?.shipping_delivery ?? true,
          shipping_return: (product as ProductRow & { shipping_return?: boolean | null } | undefined)?.shipping_return ?? true,
          isPurchase,
        }
      })
  )
  const otShippingFee = $derived(calcShippingFee(sdShippingSettings, checkedShippingItems))
  // 퀵서비스 수령/반납 표기용 — 배송료 계산에서 제외된 퀵은 금액 대신 "실시간 맞춤 요금" 문구로 안내한다.
  const otPickupQuick = $derived(
    itemsState.some((it) => !it.deleted && it.checked && (groupsById.get(it.id)?.durationType !== 'purchase' || readIsPurchaseOnly()) && isQuickMethod(it.opts.rentalMethod))
  )
  const otReturnQuick = $derived(
    itemsState.some((it) => !it.deleted && it.checked && groupsById.get(it.id)?.durationType !== 'purchase' && isQuickMethod(it.opts.returnMethod))
  )
  const otPickupCourier = $derived(checkedShippingItems.some((i) => i.pickupIsDelivery))
  const otReturnCourier = $derived(checkedShippingItems.some((i) => i.returnIsDelivery))
  const QUICK_FEE_TEXT = '실시간 맞춤 요금 (대여/반납 별도 결제)'

  // 배송료 우대설정(/cms/set/rental) — 대여금액(otRentalOnlySubtotal) + 조건 만족 시 배송비
  // 할인율 적용(Stephen 확정, 2026-08-29/2026-09-01).
  //
  // otRentalOnlySubtotal: 배송료 우대설정 금액 임계값 비교 전용 파생값.
  //   otSubtotal(카트 전체 대여료 소계)과 동일한 소스 필터(!deleted && checked)를 쓰되
  //   판매전용상품(sale_only=true)을 합산에서 제외한다 — "대여상품만 20만원 이상이면 무료배송"
  //   의도에 맞게 분리(Q2=a 전면 교체, 2026-09-01 Stephen 확정).
  //   ⚠️ otSubtotal 자체(멤버십할인·쿠폰할인·부가세계산·화면표시·체크아웃 payload 5곳 재사용)는
  //      이 변경으로 값이 달라지지 않는다 — 신규 파생값 추가로만 해결.
  const otRentalOnlySubtotal = $derived(
    itemsState.reduce((sum, it) => {
      if (it.deleted || !it.checked) return sum
      const line = groupsById.get(it.id)
      const product = line?.product as ProductRow & { sale_only?: boolean | null } | undefined
      if (product?.sale_only) return sum
      return sum + groupRentalAndOptions(line, it)
    }, 0)
  )

  // otSaleOnlySubtotal: otRentalOnlySubtotal의 반대(판매전용상품만 합산) — 2026-09-15
  // Stephen 확정. "판매상품 구매"가 유일한 조건인 배송료 우대설정 티어는 대여상품 소계가
  // 아니라 이 값(판매상품 구매액 자체)으로 금액 문턱을 판정해야, "판매상품 5만원 이상 구매 시
  // 무료배송" 같은 CMS 문구와 실제 동작이 일치한다(calcShippingDiscountRate 참고).
  const otSaleOnlySubtotal = $derived(
    itemsState.reduce((sum, it) => {
      if (it.deleted || !it.checked) return sum
      const line = groupsById.get(it.id)
      const product = line?.product as ProductRow & { sale_only?: boolean | null } | undefined
      if (!product?.sale_only) return sum
      return sum + groupRentalAndOptions(line, it)
    }, 0)
  )

  // 배송비 할인조건(calcShippingDiscountRate)은 "총 대여기간" 표시(§2026-09-03 12시간 블록
  // 재설계)와 무관한 별도 소비처 — 기존 달력일수 기준(calcRentalDays) 그대로 유지.
  const checkedDiscountItems = $derived<DiscountConditionItem[]>(
    itemsState
      .map((it) => ({ it, product: groupsById.get(it.id)?.product }))
      .filter(({ it }) => !it.deleted && it.checked)
      .map(({ it, product }) => ({
        rentalDays: calcRentalDays(it.rentalDate, it.returnDate),
        saleOnlyPurchase: (product as ProductRow & { sale_only?: boolean | null } | undefined)?.sale_only ?? false,
      }))
  )
  const otShippingDiscountRate = $derived(
    calcShippingDiscountRate(
      (data.discountTiers as DeliveryFeeDiscountTier[] | undefined) ?? [],
      otRentalOnlySubtotal,
      checkedDiscountItems,
      otSaleOnlySubtotal,
    )
  )

  // 수령·반납 방식 DB 저장 (hold 예약에만) — RPC 에러(예: restrict_return_delivery 서버
  // 가드 거부, Migration 373)를 호출부가 확인할 수 있도록 반드시 반환한다. 과거엔 결과를
  // 버렸는데, 그 경우 서버가 저장을 거부해도 클라이언트는 성공한 것처럼 계속 진행해
  // 방식이 저장 안 된 예약이 "성공" 화면까지 도달하는 silent 실패가 있었다(QA 발견, 2026-08-28).
  type RpcFn = (name: string, args: Record<string, unknown>) => Promise<{ error: { message?: string } | null }>
  // 예약별로 마지막에 저장한 값 — 쿠폰이 제외돼 다시 누르면 이미 신청된 예약이라 저장이 거절되는데, 값이 같으면 이미 저장된 것이다(#868)
  const lastSavedShipment = new Map<string, string>()
  // 신청이 접수된 예약(예약 id → 접수 당시 일정·방식·입력값) — 쿠폰 제외 뒤 다시 누르면 재발행·승격·저장을 건너뛴다
  const submittedLines = new Map<string, string>()
  const resubmitSignature = (it: CartItemUiState): string => JSON.stringify([
    it.rentalDate, it.rentalTime, it.returnDate, it.returnTime, it.opts.rentalMethod, it.opts.returnMethod, effectiveForms(it),
  ])
  async function saveShipmentMethod(
    resId: string | undefined,
    pickup: DeliveryMethod,
    return_: DeliveryMethod,
    pickupTime?: string,
    returnTime?: string,
    // 2026-09-03: 예약신청완료 시점의 수령 주소 스냅샷(Migration 434) — 계약서 {{주소}}
    // 변수 정본 소스. 기본주소 자동채움이든 직접입력이든 그 순간 폼에 있는 값 그대로 전달.
    pickupAddressRoad?: string,
    pickupAddressDetail?: string,
    // 2026-09-09(Stephen 확정, 실제 결함 수정): 수령·반납 "요청 사항"이 UI에는 있으나
    // 어떤 RPC에도 전달되지 않아 저장이 안 되던 것을 수정 — Migration 476.
    pickupRequestNote?: string,
    returnRequestNote?: string,
    // 2026-09-10(Stephen 확정, 실제 결함 수정): "방문" 선택 시 지점 콤보버튼(pickupPointId,
    // 2026-09-07 신규 UI)으로 고른 값이 이 RPC에 전달되지 않아 rental_reservations.
    // pickup_point_id/return_point_id(Migration #452)가 항상 NULL로 남고, 그 결과
    // 전자계약 {{수령방법지점}}/{{반납방법지점}}·CMS RentalDetailPanel "수령방식"/
    // "반납방식"에 지점명이 붙지 않던 결함을 수정 — Migration 479.
    pickupPointId?: string,
    returnPointId?: string,
    // 2026-10-13(Migration #704): 수령 주소의 우편번호 — 서버가 배송 허용지역(우편번호 구간)을 최종 판정하고 예약에 남긴다
    pickupPostalCode?: string,
  ): Promise<{ success: boolean; errorMessage: string | null }> {
    if (!resId) return { success: true, errorMessage: null }
    const args = {
      p_reservation_id:        Number(resId),
      p_pickup_method:         pickup,
      p_return_method:         return_,
      p_pickup_time:           pickupTime || null,
      p_return_time:           returnTime || null,
      p_pickup_address_road:   pickupAddressRoad || null,
      p_pickup_address_detail: pickupAddressDetail || null,
      p_pickup_request_note:   pickupRequestNote || null,
      p_return_request_note:   returnRequestNote || null,
      p_pickup_point_id:       pickupPointId || null,
      p_return_point_id:       returnPointId || null,
      p_pickup_postal_code:    pickupPostalCode || null,
    }
    const savedKey = JSON.stringify(args)
    const { error } = await (supabase.rpc as unknown as RpcFn)('set_reservation_shipment_method', args)
    if (!error) lastSavedShipment.set(resId, savedKey)
    else if (error.message?.includes('ORDER_ALREADY_SUBMITTED') && lastSavedShipment.get(resId) === savedKey) {
      return { success: true, errorMessage: null }
    }
    return { success: !error, errorMessage: error?.message ?? null }
  }

  // 수령 공동현관 출입번호 저장(Migration #774) — 배송형(퀵 제외) 수령에서만. 선택 입력이라 실패해도 예약신청은 막지 않고 안내만 한다.
  // 빈 값이면 호출하지 않는다 — 새 예약은 지울 이전 값이 없고, 불필요한 왕복·(DB 적용 전 배포 시) 허위 경고를 피한다.
  async function saveFrontdoorPassword(resId: string | undefined, pickup: DeliveryMethod | null, password: string): Promise<void> {
    if (!resId || !isShippingFeeMethod(pickup) || !password.trim()) return
    const { error } = await (supabase.rpc as unknown as RpcFn)('set_reservation_frontdoor_password', {
      p_reservation_id: Number(resId),
      p_password:       password.trim(),
    })
    if (error) csToast.warning('공동현관 출입번호를 저장하지 못했습니다. 예약 후 채팅으로 알려주세요.')
  }

  // 반납 주소 저장(Migration #806, 2026-11-10) — 배송형(is_delivery_type) 반납에서만. 관리자 화면 '반납 주소' 표시용 스냅샷이라 실패해도 예약신청은 막지 않는다(출입번호와 같은 fail-soft).
  // 주소가 비어 있으면 호출하지 않는다(DB 적용 전 배포·주소 없는 방식에서 불필요한 왕복·허위 경고 방지).
  async function saveReturnAddress(resId: string | undefined, return_: DeliveryMethod | null, road: string, detail: string, postal: string): Promise<void> {
    if (!resId || !isDeliveryTypeMethod(return_) || !(road.trim() || detail.trim())) return
    const { error } = await (supabase.rpc as unknown as RpcFn)('set_reservation_return_address', {
      p_reservation_id: Number(resId),
      p_road:           road || null,
      p_detail:         detail || null,
      p_postal_code:    postal || null,
    })
    if (error) csToast.warning('반납 주소를 저장하지 못했습니다. 예약 후 채팅으로 알려주세요.')
  }

  // 옵션상품 수량 변경 — set_reservation_options는 전체 옵션 목록을 통째로 교체(delete+insert)하는
  // RPC라, 바뀐 항목 하나만이 아니라 이 예약의 옵션 전체를 다시 보내야 함(상품상세 handleReserve와
  // 동일한 페이로드 형태 재사용). 성공 시 invalidateAll()로 서버 실값(금액 포함) 재조회 — 로컬
  // 낙관적 갱신 없음(effectiveLineItems가 서버 파생값이라 직접 변형 불가)
  let pendingOptionKey = $state<string | null>(null)
  type SetOptionsRpcFn = (name: string, args: Record<string, unknown>) => Promise<{ error: unknown }>
  async function updateOptionQty(reservationId: string, line: CartLineGroup | undefined, optionProductId: string | null, newQty: number) {
    // 옵션 삭제·다른 옵션 수량 변경이 처리 중이면 중단 — 오래된 옵션 목록으로 만든 전체 교체 요청이 나중에 도착해 삭제된 옵션이 되살아나는 것을 막는다(sp3-qa)
    if (!line || newQty < 1 || pendingOptionKey) return
    // 가용 재고 사전차단(2026-09-02, Stephen GATE B 승인) — 옵션상품도 동일하게 실제 가용
    // 재고를 상한으로 반영한다.
    if (newQty > stockCapFor(optionProductId)) {
      csToast.error('예약 가능한 재고가 없습니다.')
      return
    }
    if (line.options.some(o => o.optionProductId === optionProductId && o.limitToMainQty && newQty > o.qty) && newQty > line.qty) {
      csToast.error('옵션 수량은 상품 수량을 넘을 수 없습니다.')
      return
    }
    if (data.isEditMode) {
      // 예약정보 수정 모드: 서버에 바로 저장하지 않고 화면 상태에만 반영(저장 때 줄의 옵션으로 전송)
      editOptionOverrides = { ...editOptionOverrides, [line.canonicalReservationId]: line.options.map(o => o.optionProductId === optionProductId ? { ...o, qty: newQty } : o) }
      return
    }
    const key = `${reservationId}:${optionProductId}`
    pendingOptionKey = key
    try {
      const payload = line.options.map(o => ({
        option_product_id: o.optionProductId,
        option_name:       o.name,
        qty:                o.optionProductId === optionProductId ? newQty : o.qty,
        unit_price:        o.unitPrice,
      }))
      const { error } = await (supabase.rpc as unknown as SetOptionsRpcFn)('set_reservation_options', {
        p_reservation_id: Number(reservationId),
        p_options:        payload,
      })
      if (error) {
        const msg = (error as { message?: string })?.message ?? ''
        csToast.error(
          msg.includes('OPTION_STOCK_EXCEEDED')
            ? '옵션상품 재고가 부족해 변경하지 못했습니다.'
            : '옵션 수량 변경에 실패했습니다.'
        )
        return
      }
      await invalidateAll()
    } catch {
      csToast.error('네트워크 오류가 발생했습니다.')
    } finally {
      pendingOptionKey = null
    }
  }

  // 옵션상품 삭제(2026-10-11, Stephen 지시) — set_reservation_options가 옵션 전체를 교체하는 RPC라, 지울 옵션을 뺀 나머지 목록을 다시 보낸다.
  // 필수 옵션은 삭제 버튼을 노출하지 않는다. 담긴 뒤 CMS에서 필수/최소선택 설정이 바뀌어 장바구니와 달라져도 그대로 두고, 최종 값은 제출·결제 단계에서 서버가 적용한다.
  async function removeOption(reservationId: string, line: CartLineGroup | undefined, optionProductId: string | null) {
    if (!line) return
    if (data.isEditMode) {
      editOptionOverrides = { ...editOptionOverrides, [line.canonicalReservationId]: line.options.filter(o => o.optionProductId !== optionProductId) }
      return
    }
    const key = `${reservationId}:${optionProductId}`
    if (pendingOptionKey) return
    pendingOptionKey = key
    try {
      const payload = line.options
        .filter(o => o.optionProductId !== optionProductId)
        .map(o => ({
          option_product_id: o.optionProductId,
          option_name:       o.name,
          qty:               o.qty,
          unit_price:        o.unitPrice,
        }))
      const { error } = await (supabase.rpc as unknown as SetOptionsRpcFn)('set_reservation_options', {
        p_reservation_id: Number(reservationId),
        p_options:        payload,
      })
      if (error) {
        csToast.error('옵션 삭제에 실패했습니다.')
        return
      }
      await invalidateAll()
    } catch {
      csToast.error('네트워크 오류가 발생했습니다.')
    } finally {
      pendingOptionKey = null
    }
  }

  // 배송 탭 — 카트 상품의 allowed_method_ids 기준으로 rental_method_options 필터링
  interface DeliveryTabMeta { v: DeliveryMethod; label: string; deadline: string }
  interface DeliveryOptionRow { id: string; method_key: string; name: string; deadline_time: string | null; return_deadline_time: string | null }

  function computeAllowedMethodIds(prods: ProductRow[]): Set<string> | 'all' | 'none' {
    type P = ProductRow & { allowed_method_ids?: string[] | null }
    // ⛔ 2026-09-07 발견·수정: CMS "대여정책" 탭 저장 로직(cms/products/+page.server.ts
    // sectionType==='rental')은 관리자가 수령/반납 방식을 하나도 선택하지 않고 저장하면
    // null이 아니라 빈 배열([])을 그대로 DB에 저장한다 — "미설정=전체 허용"이라는 이
    // 파일 자체의 의도(바로 아래 주석)와 달리, Array.isArray([])는 true이므로 그 상품이
    // "허용 방식 0개로 명시 제한"된 것으로 오인되어 교집합이 항상 빈 배열이 됐다. 결과적으로
    // 그런 상품이 다른 상품과 함께 장바구니에 담기는 순간 "선택 가능한 수령·반납 방식이
    // 없습니다"가 떠 다중 상품 예약 자체가 불가능해지는 실사용 결함(라이브 재현 확인:
    // allowed_method_ids=[]인 상품 + 정상 상품 조합). null과 빈 배열을 동일하게(=미설정)
    // 취급하도록 길이 조건을 추가 — length>0인 배열만 "실제로 제한을 건" 것으로 인정한다.
    const configured = prods.filter(p => Array.isArray((p as P).allowed_method_ids) && (p as P).allowed_method_ids!.length > 0)
    // 카트가 비어있거나 allowed_method_ids 미설정 상품만 있으면 → 전체 표시
    if (configured.length === 0) return 'all'
    const sets = configured.map(p => (p as P).allowed_method_ids as string[])
    // 모든 카트 상품의 교집합
    const intersection = sets.reduce((acc, ids) => {
      const s = new Set(ids)
      return acc.filter(id => s.has(id))
    }, [...sets[0]])
    return intersection.length > 0 ? new Set<string>(intersection) : 'none'
  }

  // 카트 상품에 설정된 허용 방식 ID 교집합 ('all'=전체, 'none'=없음, Set=필터)
  // ⛔ 2026-09-02 Stephen 매트릭스 테스트 중 발견·수정: effectiveLineGroups(카트에 존재하는
  // 전체 상품군)를 그대로 썼던 탓에, 체크 해제(비선택)한 상품도 계속 교집합에 남아 실제로는
  // 제출 대상이 아닌 상품의 allowed_method_ids가 수령/반납 방식 탭을 계속 제한했다 —
  // hasItems/datesSet/methodSelectionValid 등 다른 파생값과 동일하게 "체크됨+미삭제"만
  // 반영하도록 itemsState 기준으로 교체(groupsById로 그룹 조회).
  const cartProductRows = $derived<ProductRow[]>(
    itemsState
      .filter(it => {
        if (it.deleted || !it.checked) return false
        // T4: 구매(sale_only) 라인은 교집합 계산에서 제외 — allowed_method_ids가
        // 대여 방식 선택지를 좁히거나 없애는 문제(F8-①) 방지
        const line = groupsById.get(it.id)
        // 판매전용 단독 카트(2026-10-01): 수령 방법을 고객이 고르므로 구매 상품의 허용 방식을 그대로 반영
        return isRentalLine(line?.durationType ?? null) || readIsPurchaseOnly()
      })
      .map(it => groupsById.get(it.id)?.product ?? null)
      .filter((p): p is ProductRow => p !== null)
  )
  const allowedMethodIds = $derived(computeAllowedMethodIds(cartProductRows))
  // 배송대여 불가 옵션상품(qty>0) 포함 여부 — 체크됨+미삭제 항목만 대상(cartProductRows와
  // 동일 스코프 원칙, 2026-09-02 수정 사례 준수). 하나라도 있으면 배송(is_delivery_type) 방식
  // 자체를 탭 목록에서 제외해, 상품상세 handleReserve의 사후 차단(에러 토스트)과 달리 카트
  // 단계에서는 애초에 선택 자체가 불가능하도록 UI에서 원천 차단한다.
  const hasDeliveryDisabledOption = $derived(
    itemsState
      .filter(it => !it.deleted && it.checked)
      .some(it => (groupsById.get(it.id)?.options ?? []).some(o => o.deliveryRentalDisabled && o.qty > 0))
  )
  const deliveryTabs = $derived<DeliveryTabMeta[]>(
    allowedMethodIds === 'none' ? [] :
    ((data.deliveryOptions as DeliveryOptionRow[] | undefined) ?? [])
      .filter((o: DeliveryOptionRow) => o.method_key && (allowedMethodIds === 'all' || allowedMethodIds.has(o.id)))
      .filter((o: DeliveryOptionRow) => !hasDeliveryDisabledOption || !isDeliveryTypeMethod(o.method_key as DeliveryMethod))
      .map((o: DeliveryOptionRow) => ({ v: o.method_key as DeliveryMethod, label: o.name, deadline: o.deadline_time ?? '' }))
  );
  // 반납(return) leg 전용 탭 소스(2026-09-23, Migration #524) — deliveryTabs와 필터 조건은
  // 완전히 동일하되, deadline 필드만 return_deadline_time(반납방식 노출용 안내문구)에서
  // 가져온다. 과거엔 pickup/return 두 leg가 deliveryTabs 하나를 그대로 공유해 같은 방식이
  // 수령이든 반납이든 항상 동일한 안내문구(deadline_time)를 노출했음 — Stephen이 기존
  // 필드를 명시적으로 "수령방식 노출용"으로 지칭하며 반납방식용 별도 필드를 요청, 이후
  // computeReturnVisibleTabs(아래 returnVisibleTabsFor)는 이 배열을 필터링만 하므로
  // deadline 값 자체는 그대로 통과된다.
  const returnDeliveryTabs = $derived<DeliveryTabMeta[]>(
    allowedMethodIds === 'none' ? [] :
    ((data.deliveryOptions as DeliveryOptionRow[] | undefined) ?? [])
      .filter((o: DeliveryOptionRow) => o.method_key && (allowedMethodIds === 'all' || allowedMethodIds.has(o.id)))
      .filter((o: DeliveryOptionRow) => !hasDeliveryDisabledOption || !isDeliveryTypeMethod(o.method_key as DeliveryMethod))
      .map((o: DeliveryOptionRow) => ({ v: o.method_key as DeliveryMethod, label: o.name, deadline: o.return_deadline_time ?? '' }))
  );
  // "배송 반납 허용 지정"(CMS, rental_method_options.is_delivery_type) — ON으로 지정된 방식을
  // 반납 탭 목록에서 제외한다. "요청 A"(수령=배송 선택 시 반납방식을 자동으로 같은 배송값으로
  // 강제복사, is_bulk_delivery 판정)와는 별개 개념 — 이 목록은 "수령이 배송이 아닐 때"의
  // 반납 leg 전용으로만 쓴다(아래 returnVisibleTabsFor 참고).
  //
  // ⛔ 2026-09-04(같은 세션 후속) Stephen UX 지적: 별도 마스터 on/off 토글(rental_shipping_
  // settings.restrict_return_delivery, "대여옵션 제한")이 "배송 반납 허용 지정" 칩과 별개로
  // 존재해 혼란스럽다 — "ON 체크된 콤보만 반납 시 배송 감춤 동작하게 하면 간단하다",
  // "기존 대여옵션 제한 영역도 그냥 제거해". Migration #443로 그 전역 토글(컬럼+RPC) 자체를
  // 완전히 삭제 — 이제 is_delivery_type=true로 지정된 방식이 있다는 사실 자체가 곧 활성화
  // 조건이다(computeReturnVisibleTabs 정의부 참고). 서버 최종방어선(set_reservation_
  // shipment_method)도 동일 마이그레이션으로 같은 기준으로 통일됨.
  //
  // leg-aware 구조(2026-09-01 Stephen 확정, 2026-09-05 주석 정정 — 실제 동작과 어긋나
  // 있던 서술 수정) —
  //   - 수령(pickup) leg: deliveryTabs를 그대로 사용. deliveryTabs 자체가 이미
  //     hasDeliveryDisabledOption 필터(위 1132행)를 포함하므로, 배송대여 불가 옵션이
  //     담겨 있으면 수령 leg에서도 배송(is_delivery_type) 방식이 제외된다 — "이 판정과
  //     무관하게 항상 전체 목록 노출"이 아니다(배송불가 옵션을 배송 방식으로 수령하는
  //     모순을 막기 위한 의도된 동작).
  //   - 반납(return) leg: 위 hasDeliveryDisabledOption 필터에 더해, 수령이 배송
  //     (is_delivery_type)이 **아닐 때만** 배송을 추가로 제외한다(returnVisibleTabsFor) —
  //     수령 자체가 배송 방식이면 "요청 A"(is_bulk_delivery, 완전히 별개 플래그) 강제복사
  //     로직이 있다면 그쪽이 반납을 이미 잠그므로 전체 목록을 그대로 노출해야 그 값이
  //     탭에 렌더링됨
  const pickupVisibleTabs = $derived<DeliveryTabMeta[]>(deliveryTabs)
  // pickupMethod가 null(미선택)이면 computeReturnVisibleTabs에는 어떤 method_key와도
  // 일치하지 않는 빈 문자열로 넘긴다 — "미선택 상태는 배송(is_delivery_type)이 아니다"와
  // 동일하게 안전히 처리되는 값(2026-09-04, null 허용 확장).
  function returnVisibleTabsFor(pickupMethod: DeliveryMethod | null): DeliveryTabMeta[] {
    return computeReturnVisibleTabs(returnDeliveryTabs, sdDeliveryOpts, pickupMethod ?? '')
  }
  // 2026-09-04: 신규/드래프트 카트 항목의 로컬 기본 수령·반납 방식은 null(완전 미선택)이다
  // (defaultOptions() 참고 — 과거 'visit' 강제 기본값은 불필요한 전제로 확인돼 폐기됨).
  // rentalMethod/returnMethod가 null이면 pickupVisibleTabs/returnVisibleTabsFor의 어떤
  // tab.v와도 일치하지 않으므로(모든 tab.v는 항상 구체적인 DeliveryMethod) 아래 판정은
  // 자동으로 invalid를 반환한다 — "최초진입 시 미선택 상태에서는 제출 버튼이 막힌다"는
  // 안전장치가 그대로 유지된다. 순수함수(isMethodSelectionValid, $lib/utils/
  // cartMethodSelection)로 위임 — 단위테스트 가능하게 분리.
  const methodSelectionValid = $derived(
    itemsState.every(it => isMethodSelectionValid({
      deleted: it.deleted,
      checked: it.checked,
      rentalMethod: it.opts.rentalMethod,
      returnMethod: it.opts.returnMethod,
      pickupVisibleTabs,
      returnVisibleTabs: returnVisibleTabsFor(it.opts.rentalMethod),
      // 구매 라인: T2 우회 조건 전달 — durationType='purchase'이면 방식 검증 스킵 (C-2)
      // 판매전용 단독 카트는 수령 방법을 고객이 직접 선택하므로 우회하지 않고 검증한다(혼합 카트의 구매 라인은 기존대로 우회)
      durationType: readIsPurchaseOnly() ? null : (groupsById.get(it.id)?.durationType ?? null),
    }))
  )
  // 24h 요금이 등록되지 않은 대여 상품이 체크돼 있으면 예약 신청 불가(2026-09-30, Stephen 확정).
  // 화면은 "요금 미정"으로 표시하고, 체크 해제·삭제하면 다시 진행할 수 있다.
  const priceUnsetBlocked = $derived(
    itemsState.some(it => !it.deleted && it.checked && itemPriceUnset(groupsById.get(it.id)))
  )
  // 입고예정·가격문의 / 옵션상품담기 유료 옵션 필수 / 단일 선택 / 수량 제한 — 서버 규칙과 동일(cartPolicyBlocker)
  const policyBlockMessage = $derived(cartPolicyBlockMessage(
    itemsState.filter(it => !it.deleted && it.checked).flatMap(it => {
      const line = groupsById.get(it.id)
      if (!line) return []
      return [{
        mainId: resolveParentProductId(line.product) ?? line.canonicalReservationId,
        priceDisplayMode: line.product?.price_display_mode,
        qty: line.qty,
        options: line.options,
      }]
    })
  ))
  const deliveryAreaBlocked = $derived(
    itemsState.some(it => {
      if (it.deleted || !it.checked) return false
      const ef = effectiveForms(it)
      return isOutOfDeliveryArea(it.opts.rentalMethod, ef.rental.addr, ef.rental.postalCode) || isOutOfDeliveryArea(it.opts.returnMethod, ef.ret.addr, ef.ret.postalCode)
    })
  )
  // 같은 날 반납 시각이 수령 시각 이하이면 대여요금이 0원이 된다 — 서버도 거절한다(배송형 수령은 날짜로 계산하므로 제외)
  const returnTimeNotAfterPickup = $derived(
    itemsState.some(it => !it.deleted && it.checked && isRentalLine(groupsById.get(it.id)?.durationType ?? null)
      && !isDeliveryTypeMethod(it.opts.rentalMethod)
      && isReturnNotAfterPickup(it.rentalDate, it.rentalTime, it.returnDate, it.returnTime))
  )
  const readyToSubmit = $derived(canProceed && formsComplete && methodSelectionValid && !priceUnsetBlocked && !policyBlockMessage && !deliveryAreaBlocked && !returnTimeNotAfterPickup)

  // 제출이 막힌 이유를 구체적으로 안내(2026-10-05) — "미입력 항목을 확인하세요" 한 문구 대신 화면 위→아래 순서로 첫 번째 빠진 항목을 알린다.
  // 판정은 readyToSubmit 구성요소(datesSet·pickupPointsSet·formsComplete·methodSelectionValid·deadlineOk·priceUnsetBlocked·agreed)와 같은 기준.
  function buildSubmitBlockerInput(): CartSubmitBlockerInput {
    const active = itemsState.filter(it => !it.deleted && it.checked)
    let rentalDateMissing = false, rentalTimeMissing = false, returnDateMissing = false, returnTimeMissing = false
    let rentalPointMissing = false, returnPointMissing = false
    let rentalFormMissing: string[] = [], returnFormMissing: string[] = []
    for (const it of active) {
      const isRental = isRentalLine(groupsById.get(it.id)?.durationType ?? null)
      if (isRental) {
        const pickupTimeNeeded = !isDeliveryLocked(it.opts.rentalMethod) && !isCourierDependent(it.opts.rentalMethod)
        const returnTimeNeeded = !isDeliveryLocked(it.opts.returnMethod) && !isCourierDependent(it.opts.returnMethod)
        if (it.rentalDate === '') rentalDateMissing = true
        if (pickupTimeNeeded && it.rentalTime === '') rentalTimeMissing = true
        if (it.returnDate === '') returnDateMissing = true
        if (returnTimeNeeded && it.returnTime === '') returnTimeMissing = true
      }
      const ef = effectiveForms(it)
      const pickupPointNeeded = (it.opts.rentalMethod === 'visit' || it.opts.rentalMethod === 'locker') && visitPickupPoints.length > 0
      const returnPointNeeded = (it.opts.returnMethod === 'visit' || it.opts.returnMethod === 'locker') && visitPickupPoints.length > 0
      if (pickupPointNeeded && ef.rental.pickupPointId === '') rentalPointMissing = true
      if (returnPointNeeded && ef.ret.pickupPointId === '') returnPointMissing = true
      if (isRental || readIsPurchaseOnly()) {
        if (rentalFormMissing.length === 0) rentalFormMissing = missingCartFormFields(ef.rental)
        if (returnFormMissing.length === 0) returnFormMissing = missingCartFormFields(ef.ret)
      }
    }
    return {
      hasItems, methodInvalid: !methodSelectionValid,
      rentalDateMissing, rentalTimeMissing, returnDateMissing, returnTimeMissing,
      rentalPointMissing, returnPointMissing, rentalFormMissing, returnFormMissing, returnTimeNotAfterPickup,
      deadlineOk, priceUnset: priceUnsetBlocked, policyMessage: policyBlockMessage, agreed,
      methodLeg: bulkOpts.rentalMethod ? 'return_' : 'rental',
    }
  }
  function describeSubmitBlocker(): string {
    return firstCartSubmitBlocker(buildSubmitBlockerInput()) ?? (deliveryAreaBlocked ? DELIVERY_AREA_MESSAGE : '미입력 항목을 확인하세요')
  }

  // 제출 막힘 경고 — 모바일(≤640px)은 토스트 직후 누락 항목으로 바로 이동하고, PC(≥641px)는 상품이 여러 개일 때 강제 이동이 불편해(Stephen 지적, 2026-11-13)
  // 토스트를 눌렀을 때만 이동한다(아래 $effect). 토스트에 별도 버튼은 두지 않는다.
  let pcBlockerMessage = ''
  function showSubmitBlockerWarning(): void {
    const message = describeSubmitBlocker()
    csToast.warning(message, { id: 'cart-submit-blocker' })
    const isPc = typeof window !== 'undefined' && window.matchMedia('(min-width: 641px)').matches
    if (isPc) pcBlockerMessage = message
    else void guideToSubmitBlocker()
  }
  $effect(() => {
    if (typeof window === 'undefined') return
    const onClick = (e: MouseEvent) => {
      if (!pcBlockerMessage) return
      const el = e.target instanceof Element ? e.target : null
      const toastEl = el?.closest('[data-sonner-toast]')
      if (!toastEl || el?.closest('button')) return
      if (!(toastEl.textContent ?? '').includes(pcBlockerMessage)) return
      void guideToSubmitBlocker()
    }
    document.addEventListener('click', onClick)
    return () => document.removeEventListener('click', onClick)
  })

  // 경고 토스트 직후 누락 항목 위치로 이동(2026-11-13, Stephen 지시) — 접힌 대여예약옵션(모바일)·해당 아코디언을 먼저 펼친 뒤 스크롤한다.
  // 예약신청 버튼 경고와 스크롤 중 자동 경고(가격 영역 진입) 양쪽에서 호출한다.
  async function guideToSubmitBlocker(): Promise<void> {
    const target: CartBlockerTarget | null = firstCartSubmitBlockerTarget(buildSubmitBlockerInput())
    if (!target || typeof window === 'undefined') return
    const isMobile = window.matchMedia('(max-width: 640px)').matches
    if (isMobile) bulkOpen = true
    bulkOpenAcc = target.leg
    await tick()
    // 아코디언 펼침 애니메이션(300ms)이 끝난 뒤 위치를 잡는다
    await new Promise<void>((resolve) => setTimeout(resolve, 330))
    locateBlockerElement(target)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }
  // 누락 항목의 화면 요소 — 화면에 보이는(PC/모바일 중 렌더된) 아코디언 안에서 찾고, 항목 요소가 없으면(접힘) 아코디언 자체를 돌려준다.
  function locateBlockerElement(target: CartBlockerTarget): HTMLElement | null {
    if (typeof document === 'undefined') return null
    const acc = Array.from(document.querySelectorAll<HTMLElement>(`[data-guide-acc="${target.leg}"]`)).find((el) => el.offsetParent !== null)
    if (!acc) return null
    const pick = (sel: string): HTMLElement | null => acc.querySelector<HTMLElement>(sel)
    const inputs = Array.from(acc.querySelectorAll<HTMLInputElement>('input.f-input:not([disabled])'))
    let el: HTMLElement | null = null
    switch (target.part) {
      case 'method': el = pick('.delivery-combo'); break
      case 'date': el = pick('.datetime-wrap'); break
      case 'time': el = pick('.datetime-btn-mid') ?? pick('.datetime-wrap'); break
      case 'point': el = pick('.pickup-point-list'); break
      case 'name': el = inputs[0] ?? null; break
      case 'email': el = inputs[1] ?? null; break
      case 'phone': el = inputs[2] ?? null; break
      case 'addr': el = pick('.postcode-btn'); break
      case 'addrDetail': el = inputs[3] ?? null; break
    }
    return el ?? acc
  }

  // 누락 항목을 지나쳐 아래로 스크롤하면(2026-11-13, Stephen 지적) — 해당 항목이 화면 위로 벗어나는 순간 경고하고 그 항목으로 되돌린다.
  // 'Order Total' 이 같은 화면에 함께 보이는 PC 레이아웃처럼 섹션 진입 기준 관찰자가 발동하지 않는 경우를 포함한다.
  // 항목이 다시 화면에 보이면 재무장하므로 같은 지나침마다 한 번만 동작한다.
  $effect(() => {
    if (typeof window === 'undefined' || !hasItems) return
    let armed = true
    let lastY = window.scrollY
    let raf = 0
    const check = () => {
      raf = 0
      const y = window.scrollY
      const down = y > lastY
      lastY = y
      const target = firstCartSubmitBlockerTarget(buildSubmitBlockerInput())
      const el = target ? locateBlockerElement(target) : null
      if (!el) { armed = true; return }
      const bottom = el.getBoundingClientRect().bottom
      if (bottom >= 0) { armed = true; return }
      if (armed && down) {
        armed = false
        showSubmitBlockerWarning()
      }
    }
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(check) }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => { window.removeEventListener('scroll', onScroll); if (raf) cancelAnimationFrame(raf) }
  })
  // 2026-08-30: rental_method_options.fee_amount(방식별 기본배송비) 경로는 CMS에 입력 UI
  // 자체가 없어 항상 0으로 방치돼 있던 죽은 코드였음(감사 RSC-C3) — 배송비는 전부
  // rental_shipping_settings(왕복/배송/반납요금) + 배송료 우대설정으로만 계산하도록 정리.
  //
  // otIsRoundTripShipping: 지금 청구될 배송비가 왕복(수령·반납 둘 다 배송)인지 — "50% 할인"은
  // 왕복요금에만 적용되고 편도(배송만/반납만)요금에는 적용되지 않는다(Stephen 확정,
  // 2026-09-15). "무료"(discount_rate=1)는 요금 종류 무관하게 항상 적용된다.
  // applyShippingDiscount()가 이 구분을 판정한다(cartShippingFee.ts 참고).
  const otIsRoundTripShipping = $derived(isRoundTripShippingFee(checkedShippingItems))
  const otDeliveryFee = $derived(
    applyShippingDiscount(otShippingFee, otShippingDiscountRate, otIsRoundTripShipping)
  )

  // 택배 휴무일 캘린더 제어(2026-08-24) — 마스터 토글 OFF면 서버가 이미 빈 배열을 내려줌
  // date → reason(사유) 매핑(2026-08-25) — 경고 토스트에 CMS 등록 사유를 그대로 노출하기 위함
  const courierClosedMap = $derived(new Map<string, string>(
    ((data.courierClosedDates as { date: string; reason: string }[] | undefined) ?? []).map((h) => [h.date, h.reason])
  ))
  // 휴무일 포함 배송 연장(2026-09-12) — itemHolidayExtension/calcHolidayExtension이 요구하는
  // Set<string> 형태. courierClosedMap과 동일한 원본(data.courierClosedDates)에서 파생.
  const courierClosedSet = $derived(new Set<string>(courierClosedMap.keys()))

  // 휴무일 연장요금 — 체크된 상품(qty 배수 포함) 합산. 2026-10-02(Stephen 확정)부터 otSubtotal(총 기본 대여요금 T)에
  // 이미 포함돼 할인 대상이 된다 — 이 값은 "T에 포함된 연장요금" 표시용이며 합계에 다시 더하지 않는다(Migration 626).
  // 판매전용(sale_only) 상품은 대여기간 개념이 없어 서버와 동일하게 0 처리.
  // 2026-09-19 Stephen 확정 — 옵션상품도 무조건 포함해 50% 할인요금을 부과(calcOptionsHolidayExtraFee).
  // 과거엔 본상품(r24)만 계산했으나, 옵션도 그 옵션 자체의 요율로 동일 연장일수에 대해 계산해 합산한다.
  const otHolidayExtraFee = $derived(
    itemsState.reduce((sum, it) => {
      if (it.deleted || !it.checked) return sum
      const line = groupsById.get(it.id)
      return sum + groupHolidayExtra(line, it)
    }, 0)
  )

  // 대여예약옵션 캘린더 ↔ 실제 날짜별 재고 동기화(2026-09-02, Stephen 승인 — "요구사항 1") —
  // 장바구니에 체크된 상품(복수 가능) 중 하나라도 해당 일자에 필요 수량만큼 가용 재고가 없으면
  // 그 날짜를 캘린더에서 선택 불가로 반영한다(get_unavailable_dates_for_cart, Migration 426).
  // 수령일 캘린더는 [d,d] 1일 기준 사전필터, 반납일 캘린더는 이미 정해진 수령일 기준 실제
  // [수령일,d] 구간으로 검증(p_fixed_start) — RPC 자체 설명 참고.
  const checkedAvailabilityItems = $derived(
    itemsState
      .filter(it => {
        if (it.deleted || !it.checked) return false
        // T4: 구매(sale_only) 라인은 재고 달력 입력에서 제외 — sale_only 상품은 활성 자식이
        // 0개일 수 있어 get_unavailable_dates_for_cart 입력에 포함되면 모든 날짜가 차단됨(F6)
        const line = groupsById.get(it.id)
        return isRentalLine(line?.durationType ?? null)
      })
      .map(it => {
        const line = groupsById.get(it.id)
        if (!line) return null
        const productId = resolveParentProductId(line.product)
        if (!productId) return null
        return { productId, qty: Math.max(line.qty ?? 1, 1) }
      })
      .filter((x): x is { productId: string; qty: number } => x !== null)
  )
  type UnavailRpcFn = (name: string, args: Record<string, unknown>) => Promise<{
    data: Array<{ unavailable_date: string }> | null
    error: unknown
  }>
  function todayIso(): string {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }
  const AVAILABILITY_WINDOW_DAYS = 180
  let unavailablePickupDates = $state<Set<string>>(new Set())
  let unavailableReturnDates = $state<Set<string>>(new Set())

  $effect(() => {
    const items = checkedAvailabilityItems
    if (items.length === 0) { unavailablePickupDates = new Set(); return }
    const start = todayIso()
    const end = addDays(start, AVAILABILITY_WINDOW_DAYS)
    void (async () => {
      const { data, error } = await (supabase.rpc as unknown as UnavailRpcFn)('get_unavailable_dates_for_cart', {
        p_product_ids: items.map(i => i.productId),
        p_qty_needed:  items.map(i => i.qty),
        p_range_start: start,
        p_range_end:   end,
        p_fixed_start: null,
      })
      if (!error) unavailablePickupDates = new Set((data ?? []).map(r => r.unavailable_date))
    })()
  })

  $effect(() => {
    const items = checkedAvailabilityItems
    const fixedStart = bulkDate
    if (items.length === 0 || !fixedStart) { unavailableReturnDates = new Set(); return }
    const end = addDays(fixedStart, AVAILABILITY_WINDOW_DAYS)
    void (async () => {
      const { data, error } = await (supabase.rpc as unknown as UnavailRpcFn)('get_unavailable_dates_for_cart', {
        p_product_ids: items.map(i => i.productId),
        p_qty_needed:  items.map(i => i.qty),
        p_range_start: fixedStart,
        p_range_end:   end,
        p_fixed_start: fixedStart,
      })
      if (!error) unavailableReturnDates = new Set((data ?? []).map(r => r.unavailable_date))
    })()
  })

  // 방문대여 지점 — 카트 상품의 allowed_pickup_ids 기준으로 pickup_points 필터링(deliveryTabs와 동일 원칙)
  interface PickupPointRow { id: string; name: string; address: string; phone: string | null }

  function computeAllowedPickupIds(prods: ProductRow[]): Set<string> | 'all' | 'none' {
    type P = ProductRow & { allowed_pickup_ids?: string[] | null }
    // ⛔ 2026-09-07 — computeAllowedMethodIds와 동일한 결함(빈 배열([])이 "허용 0개로
    // 명시 제한"으로 오인돼 다른 상품과 함께 담기면 교집합이 항상 빈 값이 되는 문제) 재발
    // 확인 후 동일하게 수정 — length>0인 배열만 "실제로 제한을 건" 것으로 인정.
    const configured = prods.filter(p => Array.isArray((p as P).allowed_pickup_ids) && (p as P).allowed_pickup_ids!.length > 0)
    if (configured.length === 0) return 'all'
    const sets = configured.map(p => (p as P).allowed_pickup_ids as string[])
    const intersection = sets.reduce((acc, ids) => {
      const s = new Set(ids)
      return acc.filter(id => s.has(id))
    }, [...sets[0]])
    return intersection.length > 0 ? new Set<string>(intersection) : 'none'
  }

  const allowedPickupIds = $derived(computeAllowedPickupIds(cartProductRows))
  const visitPickupPoints = $derived<PickupPointRow[]>(
    allowedPickupIds === 'none' ? [] :
    ((data.pickupPoints as PickupPointRow[] | undefined) ?? [])
      .filter((p: PickupPointRow) => allowedPickupIds === 'all' || allowedPickupIds.has(p.id))
  )
  // 2026-09-07(Stephen 요청) — 방문 지점이 정확히 1개뿐이면 사용자가 굳이 콤보버튼을
  // 클릭하지 않아도 자동 선택. 수령·반납 leg 각각 독립 판단(그 leg의 방식이 'visit'이고
  // 아직 미선택 상태일 때만) — 2개 이상이면 자동 선택하지 않고 사용자가 직접 고르게 둔다.
  // 2026-09-10(Stephen 확정) — '무인보관함'(locker)도 동일한 지점 목록·인터랙션을 공유하므로
  // (RentalForm 스니펫 isPointPickupMethod와 동일 기준) 자동선택 대상에 함께 포함한다.
  $effect(() => {
    if (visitPickupPoints.length !== 1) return
    const onlyPoint = visitPickupPoints[0]
    if ((bulkOpts.rentalMethod === 'visit' || bulkOpts.rentalMethod === 'locker') && !bulkRentalForm.pickupPointId) {
      bulkRentalForm = { ...bulkRentalForm, pickupPointId: onlyPoint.id }
    }
    if ((bulkOpts.returnMethod === 'visit' || bulkOpts.returnMethod === 'locker') && !bulkReturnForm.pickupPointId) {
      bulkReturnForm = { ...bulkReturnForm, pickupPointId: onlyPoint.id }
    }
  })

  // 서버 데이터 안전 추출
  const sdCoupons = $derived<UserCouponExt[]>((sd as { userCoupons?: UserCouponExt[] }).userCoupons ?? [])
  // 2026-09-21(Stephen 지시) — 쿠폰 목록 렌더링/빈 상태 판정 공용. coupons가 null인
  // 행(조인 실패 등 방어)을 제외한 실제 노출 대상만 남긴다.
  const eligibleCoupons = $derived(sdCoupons.filter(uc => uc.coupons !== null))

  // 배송료 우대설정 적용 중(otShippingDiscountRate>0)이면 free_delivery(무료배송) 쿠폰은
  // 중복 혜택 방지를 위해 선택 불가 — 상호배타 안전장치(Stephen 확정, 2026-09-01).
  const otBlockedCouponIds = $derived<Set<string>>(
    new Set(
      sdCoupons
        .filter((uc) => isFreeDeliveryCouponBlocked(uc.coupons?.discount_type, otShippingDiscountRate))
        .map((uc) => uc.id)
    )
  )
  // 카트 구성 변경으로 우대설정이 뒤늦게 적용되며 이미 선택된 free_delivery 쿠폰이 차단
  // 대상이 되면 자동 해제(다음 렌더에 잘못 반영된 값으로 계산되는 것을 방지).
  $effect(() => {
    // 다중 선택: 차단 대상 쿠폰만 해제하고 나머지 선택은 유지한다
    const bad = [...otSelectedCouponIds].filter((id) => otBlockedCouponIds.has(id) || otNoDeliveryCouponIds.has(id) || otConditionFailIds.has(id))
    if (bad.length > 0) {
      if (bad.some((id) => otConditionFailIds.has(id))) csToast.warning('사용 조건을 만족하지 못한 쿠폰은 선택이 해제됐어요')
      otSelectedCouponIds = new Set([...otSelectedCouponIds].filter((id) => !bad.includes(id)))
    }
  })
  // B-6: 배송 항목(택배 수령·반납, 구매 상품 배송)이 하나도 없는 카트(방문·무인보관함·퀵만)에서는
  // 무료배송 쿠폰이 차감할 배송비가 없으므로 선택 불가 — "크레이지배송(택배) 선택 시 사용 가능" 안내.
  // (우대설정 적용 중 안내와 구분: 배송 항목이 있고 우대가 적용되면 기존 otBlockedCouponIds 문구)
  const otHasDeliveryItem = $derived(checkedShippingItems.some((i) => i.pickupIsDelivery || i.returnIsDelivery))
  const otNoDeliveryCouponIds = $derived<Set<string>>(
    new Set(
      sdCoupons
        .filter((uc) => uc.coupons?.discount_type === 'free_shipping' && !otHasDeliveryItem)
        .map((uc) => uc.id)
    )
  )

  // B-1: 주문 의존 사용 조건(최소 대여금액·최소 대여기간·방문 전용)은 서버가 로드 시점에 판정할 수 없어
  // (날짜 미선택 draft 예약·수령 방식은 체크아웃 전까지 DB에 없음) 화면이 현재 선택 상태로 판정한다.
  // 서버 로더는 사용자 의존 조건만 걸러 쿠폰을 내려주고, 미충족 쿠폰은 숨기지 않고 사유와 함께 비활성 표시한다.
  // 대여일수는 DB rental_days(박 수, 당일=0)와 같은 기준으로 센다 — 결제 소진 규칙과 어긋나지 않게.
  // pricingReady는 이 위치보다 아래에서 선언되므로(TDZ) 함수 경유로 읽는다
  function readPricingReady(): boolean { return pricingReady }
  // cartMode도 아래(2043행 부근)에서 선언되므로 같은 이유(TDZ)로 함수 경유로 읽는다 — 판매전용 단독 카트 판정용
  function readIsPurchaseOnly(): boolean { return cartMode === 'purchase' }
  function isSaleLine(itemId: string): boolean {
    const g = groupsById.get(itemId)
    return g?.durationType === 'purchase' || (g?.product as { sale_only?: boolean | null } | undefined)?.sale_only === true
  }
  const otConditionCtx = $derived<CouponOrderContext>((() => {
    const rentalItems = itemsState.filter(
      (it) => !it.deleted && it.checked && groupsById.get(it.id)?.durationType !== 'purchase',
    )
    const dated = rentalItems.filter((it) => it.rentalDate && it.returnDate)
    return {
      orderAmount: readPricingReady() ? otSubtotal : null,
      minRentalDays: dated.length > 0
        ? Math.min(...dated.map((it) => (it.rentalDate === it.returnDate ? 0 : calcRentalDays(it.rentalDate, it.returnDate))))
        : null,
      allWalkIn: rentalItems.length > 0 ? rentalItems.every((it) => it.opts.rentalMethod === 'visit') : null,
      // 쿠폰 "적용 대상"(대여/판매) 판정용 — 체크된 미삭제 상품의 구성
      // 서버(Migration 616)와 같은 판매 판별 — 예약 duration_type='purchase' 또는 상품이 판매전용(레거시 draft 대비)
      hasRentalLine: itemsState.some((it) => !it.deleted && it.checked && !isSaleLine(it.id)),
      hasSaleLine: itemsState.some((it) => !it.deleted && it.checked && isSaleLine(it.id)),
    }
  })())
  const otConditionResults = $derived<Map<string, { ok: true } | { ok: false; reason: CouponOrderReason }>>(
    new Map(
      sdCoupons
        .filter((uc) => uc.coupons !== null)
        .map((uc) => {
          const c = uc.coupons!
          return [uc.id, checkCouponOrderConditions({
            min_purchase_amount: Number(c.min_purchase_amount ?? 0),
            min_rental_amount: Number(c.min_rental_amount ?? 0),
            min_rental_days: Number(c.min_rental_days ?? 0),
            is_walk_in_only: !!c.is_walk_in_only,
            applies_to_rental: c.applies_to_rental !== false,
            applies_to_sale: c.applies_to_sale !== false,
          }, otConditionCtx)] as const
        }),
    ),
  )
  // 자동 해제 대상은 "주문 정보가 채워진 뒤에도 조건 미충족"인 경우만(정보 입력 전 ORDER_CONTEXT_REQUIRED는 해제하지 않음)
  const otConditionFailIds = $derived<Set<string>>(
    new Set(
      [...otConditionResults.entries()]
        .filter(([, r]) => !r.ok && r.reason !== 'ORDER_CONTEXT_REQUIRED')
        .map(([id]) => id),
    ),
  )

  // 쿠폰끼리 중복 허용 — 중복 불가 쿠폰이 섞이려 하면 안내창으로 확인받는다
  let stackNotice = $state<{ couponId: string; conflictLabel: string } | null>(null)
  const sdUserPoints = $derived<number>((sd as { userPoints?: number }).userPoints ?? 0)
  // 포인트 사용 규칙(CMS 설정) — 서버(주문 저장)가 같은 규칙으로 다시 보정한다(normalize_point_use)
  const sdPointUseRules = $derived<PointUseRules>((sd as { pointUseRules?: PointUseRules }).pointUseRules ?? DEFAULT_POINT_USE_RULES)
  // "회원정보 반영"(배송지) 체크박스 활성화 조건 — 저장된 배송지 주소가 있을 때만 사용 가능
  const sdHasUserAddress = $derived<boolean>((sd as { hasUserAddress?: boolean }).hasUserAddress ?? false)
  // "회원정보 반영" 체크박스 자동채움 원본 데이터(+page.server.ts 제공)
  type UserProfileInfo = { name: string | null; phone: string | null; email: string | null } | null
  type UserAddressInfo = { road_address: string | null; detail_address: string | null; postal_code?: string | null } | null
  const sdUserProfileInfo = $derived<UserProfileInfo>((sd as { userProfileInfo?: UserProfileInfo }).userProfileInfo ?? null)
  const sdUserAddressInfo = $derived<UserAddressInfo>((sd as { userAddressInfo?: UserAddressInfo }).userAddressInfo ?? null)
  // "회원정보 반영"(고객정보) 체크박스 활성화 조건 — 배송지 체크박스(sdHasUserAddress)와 동일
  // 원칙: 반영할 실 정보값(이름 또는 휴대폰)이 있을 때만 사용 가능. email은 user_profiles에
  // NOT NULL이라 항상 값이 있어 판단 기준에서 제외(있으나마나 늘 true라 무의미)
  const sdHasUserProfileInfo = $derived<boolean>(!!(sdUserProfileInfo?.name || sdUserProfileInfo?.phone))

  // 배송가능 주소 사전검증 (비차단 — fail-soft, 경고 toast만)
  async function validateDeliveryAddress(address: string, postalCode: string, methodKey: string): Promise<void> {
    if (!address || !postalCode) return
    try {
      const res = await fetch('/api/cart/validate-delivery-address', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address, postalCode, methodKey }),
      })
      if (!res.ok) return
      const data: { valid?: boolean } = await res.json()
      if (data.valid === false) {
        csToast.warning('현재 배송이 어려운 지역입니다. 배송 가능 여부를 미리 확인해 주세요.')
      }
    } catch {
      // 네트워크 실패 → 무시 (비차단)
    }
  }

  // 쿠폰 할인 합산 — discount_type 3-way(fixed/percentage/free_shipping)로 정확히 분기.
  // ⚠️ 2026-09-08 수정 이력: 'fixed'가 아니면 전부 "정률(%)"로 취급하던 결함(free_shipping이
  // 실수로 정률로 계산돼 전액 무료가 되던 CRITICAL 버그)을 해소하며 free_shipping을 항상
  // 0으로 고정했었다.
  // ⚠️ 2026-09-21 재수정(Stephen 확정): 그 "0 고정"이 바로 "배송비 할인 쿠폰을 선택해도
  // 할인이 전혀 반영 안 된다"는 재보고의 근본 원인이었다. free_shipping 쿠폰의
  // discount_value는 배송비에서 실제로 깎일 원 단위 금액이므로, 서버(sync_order_after_
  // composition_change, Migration 510)와 동일하게 LEAST(할인값, 배송비)로 배송비를
  // 넘지 않게 캡핑해 반영한다 — 상품금액이 아니라 배송비 한도 내에서만 할인.
  // 2026-09-21 추가: percentage 할인은 "최대 할인 한도"(max_discount_amount)를 초과할 수
  // 없다 — 서버(sync_order_after_composition_change, Migration 511)와 동일하게 캡핑.
  // 0 또는 미설정은 무제한을 의미(products.md류 "0=무제한" 표기 관례와 동일).
  // ⚠️ 2026-10-02 정률 합산 정책(Migration 621) — 서버 apply_order_coupon_discounts와 같은 산식:
  //   정액 합산 → 정률 쿠폰은 같은 기준 금액에 율을 합산(1일차 한정 쿠폰은 1일차 몫 기준, 쿠폰별 한도) → 무료배송은 배송비 한도.
  // 계산은 단위 테스트 대상 순수 함수(couponStacking.ts)로 분리했다.
  const otSelectedStackables = $derived<StackableCoupon[]>(
    sdCoupons
      .filter((uc) => otSelectedCouponIds.has(uc.id) && uc.coupons !== null)
      .map((uc) => ({
        id: uc.id,
        coupon_id: uc.coupon_id,
        discount_type: uc.coupons!.discount_type,
        // [4B] Supabase NUMERIC(10,2)은 JS string으로 직렬화됨 — 산술 전 Number() 변환 필수
        discount_value: Number(uc.coupons!.discount_value),
        max_discount_amount: uc.coupons!.max_discount_amount == null ? null : Number(uc.coupons!.max_discount_amount),
        allow_coupon_stacking: uc.coupons!.allow_coupon_stacking !== false,
        discount_scope: uc.coupons!.discount_scope === 'first_day' ? 'first_day' as const : 'order' as const,
      })),
  )
  const otStackedDiscount = $derived(calcStackedCouponDiscount(otSelectedStackables, otSubtotal, otDeliveryFee, otFirstDayBase))
  const otCouponDiscount = $derived(otStackedDiscount.total)

  // 회원등급 할인 — 서버(Migration 510)와 동일 정책: 선택된 쿠폰 중 "중복 사용 허용"이
  // 꺼진 쿠폰이 하나라도 있으면 회원등급 할인은 배제(고객이 직접 선택한 쿠폰 할인 우선).
  // otMembershipDiscount는 원래 1145행 부근에 있었으나 sdCoupons/otSelectedCouponIds보다
  // 먼저 선언돼 있어(TDZ) 참조가 불가능했음 — 이 지점(otCouponDiscount 이후)으로 이동.
  const otSelectedCouponsAllowStacking = $derived(
    sdCoupons
      .filter((uc) => otSelectedCouponIds.has(uc.id) && uc.coupons !== null)
      .every((uc) => uc.coupons!.allow_stacking === true)
  )
  const otMembershipDiscount = $derived(
    otSelectedCouponsAllowStacking ? Math.round(otSubtotal * otDiscountRate / 100) : 0
  )

  // 2026-09-21 추가: 선택된 쿠폰 중 "포인트 결합 사용 허용"이 꺼진 쿠폰이 하나라도 있으면
  // 포인트는 사용할 수 없다(서버 sync_order_after_composition_change, Migration 511과 동일
  // 정책 — allow_stacking과 동일한 "고객이 선택한 쿠폰 우선" 원칙을 포인트에도 적용).
  const otSelectedCouponsAllowPoints = $derived(
    sdCoupons
      .filter((uc) => otSelectedCouponIds.has(uc.id) && uc.coupons !== null)
      .every((uc) => uc.coupons!.allow_with_points !== false)
  )

  // 할인 후 금액 (부가세 포함가 — 상품 단가 자체에 이미 VAT가 포함돼 있음)
  const otNetBeforeVat = $derived(otSubtotal - otMembershipDiscount)

  // [14] 쿠폰 적용 후 실제 과세 기준 금액 — otVat은 이 값을 기반으로 역산해야 함
  // (쿠폰 할인 전 otNetBeforeVat을 기준으로 하면 고객이 실제로 내는 금액보다
  //  많은 VAT를 안내하는 표시 오류가 발생함)
  const otNetAfterCoupon = $derived(Math.max(0, otNetBeforeVat - otCouponDiscount))

  // 2026-08-25: 상품 가격이 부가세 포함가라 별도로 10%를 더해서는 안 됨(이중과세) —
  // 포함가에서 역산해 "얼마가 부가세였는지"만 안내용으로 표시(합계 계산에는 더하지 않음)
  // [14] otNetAfterCoupon 기준으로 수정 (쿠폰 적용 후 실제 과세액 반영)
  // B-4: 포인트 사용분도 과세 기준에서 차감(쿠폰과 동일) — 예: 246,000 − 쿠폰 5,000 − 포인트 1,000 = 240,000 → 부가세 21,818.
  // 포인트가 배송비·휴무일 요금을 상쇄할 수 있어 상품분 기준액(0 이상)으로 제한한다.
  const otVat = $derived(calcVatForCart(otNetAfterCoupon, otPointsUsed))

  // 포인트 사용 최대값 (보유 포인트 & 결제 금액 중 작은 값) — otVat은 포함가 내역 표시용일
  // 뿐 별도 가산 항목이 아니므로 더하지 않음
  // 2026-10-04: CMS 포인트 사용 규칙(ON/OFF·최소·단위·최대 비율) 반영 — pointUseRules.ts(서버 normalize_point_use와 동일 순서)
  const otPointPayable = $derived(Math.max(0, otNetBeforeVat + otDeliveryFee - otCouponDiscount))
  const otMaxPoints = $derived(
    otSelectedCouponsAllowPoints
      ? maxUsablePoints(sdPointUseRules, sdUserPoints, otPointPayable)
      : 0
  )

  // 2026-08-19(정합성 재검수): 포인트 입력 후 쿠폰을 추가/변경하거나 상품·기간을 바꿔
  // otMaxPoints가 줄어들면(예: 쿠폰 적용으로 결제 잔액이 포인트 입력값보다 작아짐) 기존엔
  // otPointsUsed가 갱신되지 않고 그대로 남아, 화면엔 0원으로 정상 표시되면서도 제출 시점엔
  // 실제 필요한 것보다 많은 포인트가 서버로 전송돼(confirm-mock → use_points) 초과 차감될
  // 수 있었음 — otMaxPoints가 줄어들 때마다 자동으로 재클램프
  $effect(() => {
    if (otPointsUsed > otMaxPoints) otPointsUsed = otMaxPoints
  })

  // 합계 (배송비 + 쿠폰 할인 - 포인트 사용) — otNetBeforeVat 자체가 이미 부가세 포함가라 otVat을 더하지 않음
  const otTotal = $derived(Math.max(0, otNetBeforeVat + otDeliveryFee - otCouponDiscount - otPointsUsed))

  // 보증금 (PRD.1.2.2.1.11) — 체크된(선택된) 상품만 합산
  // 2026-08-28: 그룹 qty만큼 곱하지 않던 기존 결함을 그룹 도입과 함께 수정 — 예약행(재고단위)이
  // N대 병합된 카드는 보증금도 N배로 정확히 청구돼야 한다.
  const otDeposit = $derived(
    itemsState.reduce((sum, it) => {
      if (it.deleted || !it.checked) return sum
      const line = groupsById.get(it.id)
      return sum + itemDeposit(line) * Math.max(line?.qty ?? 1, 1)
    }, 0)
  )

  // 체크된 대여(비구매) 라인 존재 여부 — 보증금 "면제" 표기는 대여 라인이 있을 때만 의미가 있다
  // (판매전용 구매 라인은 원래 보증금 개념이 없어 "면제"로 보이면 오해를 준다)
  const hasCheckedRentalLine = $derived(
    itemsState.some(it => !it.deleted && it.checked && groupsById.get(it.id)?.durationType !== 'purchase')
  )

  // 적립 예정 포인트 — CMS 적립 규칙(point_earn_rules, rental_complete)의 적립률 × 서버 지급 기준 금액.
  // data.earnRate는 서버(+page.server.ts)에서 이미 "공통 적립률 + 구독회원 더블 적립 보너스율"을
  // 합산해 내려준 값이다(Migration #603과 동일 조건) — 구독회원은 자동으로 더 높은 값이 온다.
  // 규칙이 없거나 비활성이면(earnRate=null) 0p — 임의 비율로 추정하지 않는다.
  // 2026-10-01 A-1(Stephen 확정): 적립 기준 = 대여료(상품+옵션) + 휴무일 연장요금 − (멤버십 할인 + 상품분 쿠폰 할인 + 사용 포인트).
  // 배송비·무료배송 쿠폰이 깎은 배송비분·구매(판매전용)·보증금은 제외, 등급 배율 없음. 서버 award_rental_complete_points
  // (Migration 606)와 같은 식이며 계산은 $lib/utils/cartEarnPoints.calcEarnBase(단위·라이브 패리티 테스트 대상)다.
  // 서버는 예약별로 반올림해 지급하므로 여러 예약 주문은 표시값과 1~2p 차이가 날 수 있다.
  const otEarnBase = $derived(calcEarnBase({
    rentalAmount: otRentalOnlySubtotal,
    holidayFee: otHolidayExtraFee,
    allAmount: otSubtotal - otHolidayExtraFee,   // calcEarnBase는 연장요금을 따로 받는다(T에서 분리)
    allHolidayFee: otHolidayExtraFee,
    membershipDiscount: otMembershipDiscount,
    couponDiscount: otCouponDiscount,
    freeShippingDiscount: otStackedDiscount.freeShipping,
    pointsUsed: otPointsUsed,
  }))
  const otEarnPoints = $derived(calcEarnPoints(otEarnBase, data.earnRate))

  // 쿠폰 만료까지 남은 일수 (CouponRow "N일 뒤 소멸" 표기용)
  // relative_days 모드: first_viewed_at + valid_days 기준 계산 (first_viewed_at=null이면 전체 valid_days 반환, 기한 없음은 null)
  function daysUntilExpiry(
    validUntil: string | null,
    validityType?: string,
    firstViewedAt?: string | null,
    validDays?: number | null,
  ): number | null {
    // null = "기한 없음" — 계산은 $lib/utils/cartCouponPoints.couponDaysLeft(단위 테스트 대상)
    return couponDaysLeft(validUntil, validityType, firstViewedAt, validDays)
  }

  // 대여 기간(분) — calculate_cart_total RPC와 정합되는 계산은 $lib/utils/cartRentalFee 참고
  // (2026-09-01: 당일대여 시 0을 반환해 "날짜 미선택"으로 오인되던 CRITICAL 버그 수정)
  // 판매전용(구매) 항목은 "대여기간" 개념이 없으므로 합산에서 제외한다(Migration #416).
  // 2026-09-03(Stephen 확정): "총 대여기간" 표시를 달력일수(N일)만이 아니라 12시간/N일/N일 12시간
  // 구간으로 세분화 — otTotalDays(달력일 diff, 시각 무시) 대신 실제 분(minute) 합산으로 교체.
  // 수령이 배송(is_delivery_type)인 항목은 시각을 무시하고 순수 N일만 반영(itemRentalFee와
  // 동일 원리 — "총 대여기간" 라벨이 실제 청구액과 항상 일치하도록). 2026-09-04부터
  // is_bulk_delivery("요청 A" 반납강제고정) 대신 is_delivery_type으로 판정 — isDeliveryTypeMethod
  // 정의부 주석 참고(반납강제고정 여부와 무관하게 항상 정확히 1day 청구되도록 분리).
  // 2026-09-04(Stephen 신고, CRITICAL 수정): 기존 itemsState.reduce() 합산 방식은 "대여예약옵션"
  // 통합설정 패널이 체크된 모든 상품에 동일한 날짜·시간을 강제 적용한다는 전제를 놓쳐, 체크된
  // 상품이 N개면 "N개 × 선택한 1개 기간"으로 배수 합산되는 버그가 있었다. computeCartTotalMinutes는
  // 상품 "개수"를 파라미터로 받지 않는 시그니처로 배수 합산을 구조적으로 차단한다 — 체크된
  // 비삭제·비구매 상품이 1개 이상 존재하면 그 공통 기간(bulk*)을 딱 1회만 계산한다.
  const otHasQualifyingItem = $derived(
    itemsState.some(it => !it.deleted && it.checked && groupsById.get(it.id)?.durationType !== 'purchase')
  )
  const otTotalMinutes = $derived(
    computeCartTotalMinutes(otHasQualifyingItem, bulkDate, bulkReturnDate, bulkTime, bulkReturnTime, isDeliveryTypeMethod(bulkOpts.rentalMethod))
  )
  // 체크된 대여 라인이 전부 12h 요금 없음이면 라벨도 24시간 단위 일수로 표기(하나라도 12h가 있으면 기존 라벨)
  const otAllLinesHalfless = $derived.by(() => {
    const lines = itemsState
      .filter(it => !it.deleted && it.checked)
      .map(it => groupsById.get(it.id))
      .filter(line => !!line && isRentalLine(line.durationType ?? null))
    return lines.length > 0 && lines.every(line => itemRate12h(line) === null && !isOptionsOnlyLine(line))
  })
  const otRentalPeriodParts = $derived(calcRentalPeriodParts(otTotalMinutes, !otAllLinesHalfless))
  const otHasPurchaseItem = $derived(
    itemsState.some(it => !it.deleted && it.checked && groupsById.get(it.id)?.durationType === 'purchase')
  )
  // 대여기간(수령/반납일)이 아직 확정되지 않은 상태에서 확정 금액인 것처럼 노출되던 결함 수정
  // — "총 대여기간" 행의 미선택 판정 기준(otTotalMinutes)과 동일 조건으로 금액 표시도 함께 게이팅.
  // 구매(판매) 항목은 대여기간이 0이어도 결제금액이 확정돼 있으므로 별도로 ready 처리한다.
  const pricingReady = $derived(otTotalMinutes > 0 || otHasPurchaseItem)

  // T7: 체크된 미삭제 라인의 durationType 조합으로 현재 카트 모드를 판별
  // 'purchase' 전용이면 PurchaseOptionsEditor, 그 외이면 RentalOptionsEditor를 표시
  const cartMode = $derived(
    deriveCartMode(
      itemsState.map(it => ({
        deleted: it.deleted,
        checked: it.checked,
        durationType: groupsById.get(it.id)?.durationType ?? null
      }))
    )
  )

  // ── 판매전용 단독 카트 직접결제(2026-10-01, Stephen 확정) — 결제 방법 선택 UI를 장바구니 하단에 내장 ──
  // 대여 포함 카트에는 전혀 렌더되지 않는다(showPayWidget=false) — 그 카트는 기존 "예약신청 → 전자계약 서명 → 결제" 흐름 그대로.
  // Toss 결제위젯은 결제수단 UI를 먼저 그려야 requestPayment()를 부를 수 있어 여기서 미리 마운트하고, 금액이 바뀌면 setAmount로 따라간다.
  interface TossPaymentWidgets {
    setAmount(amount: { currency: string; value: number }): Promise<void>
    renderPaymentMethods(params: { selector: string; variantKey?: string }): Promise<void>
    renderAgreement(params: { selector: string; variantKey?: string }): Promise<void>
    requestPayment(params: { orderId: string; orderName: string; successUrl: string; failUrl: string; customerName?: string; customerEmail?: string }): Promise<void>
  }
  type TossPaymentsSDK = (clientKey: string) => { widgets(opts: { customerKey: string }): TossPaymentWidgets }
  let tossWidgets = $state<TossPaymentWidgets | null>(null)
  let payWidgetError = $state('')
  const showPayWidget = $derived(browser && cartMode === 'purchase' && pricingReady && otTotal > 0)

  async function loadTossSDK(): Promise<void> {
    if ((window as Window & { TossPayments?: unknown }).TossPayments) return
    return new Promise<void>((resolve, reject) => {
      const script = document.createElement('script')
      script.src = 'https://js.tosspayments.com/v2/standard'
      script.onload = () => resolve()
      script.onerror = () => reject(new Error('결제 모듈을 불러오지 못했습니다. 새로고침 후 다시 시도해 주세요.'))
      document.head.appendChild(script)
    })
  }

  $effect(() => {
    if (!showPayWidget) {
      // 컨테이너가 사라지면 기존 인스턴스는 무효 — 다시 필요해질 때 새로 만든다
      untrack(() => { tossWidgets = null; payWidgetError = '' })
      return
    }
    if (untrack(() => tossWidgets)) return
    let cancelled = false
    const initialAmount = untrack(() => otTotal)
    ;(async () => {
      try {
        await tick()
        await loadTossSDK()
        const toss = (window as Window & { TossPayments?: TossPaymentsSDK }).TossPayments
        if (!toss) throw new Error('결제 모듈을 불러올 수 없습니다.')
        const widgets = toss(publicEnv.PUBLIC_TOSS_CLIENT_KEY ?? '').widgets({ customerKey: 'ANONYMOUS' })
        await widgets.setAmount({ currency: 'KRW', value: initialAmount })
        await widgets.renderPaymentMethods({ selector: '#toss-payment-method', variantKey: 'DEFAULT' })
        await widgets.renderAgreement({ selector: '#toss-agreement', variantKey: 'AGREEMENT' })
        if (!cancelled) tossWidgets = widgets
      } catch (e) {
        if (!cancelled) payWidgetError = e instanceof Error ? e.message : '결제 위젯을 불러오지 못했습니다.'
      }
    })()
    return () => { cancelled = true }
  })

  // 쿠폰·포인트·방법 변경으로 결제금액이 바뀌면 이미 마운트된 위젯에도 즉시 반영
  $effect(() => {
    const total = otTotal
    const w = tossWidgets
    if (w && showPayWidget && total > 0) w.setAmount({ currency: 'KRW', value: total }).catch(() => {})
  })

  // Toss 결제창에서 실패·취소로 돌아온 경우(failUrl=/cart?payStatus=fail&code=..&message=..) 안내 후 주소 정리
  $effect(() => {
    if (!browser) return
    const params = new URLSearchParams(window.location.search)
    if (params.get('payStatus') !== 'fail') return
    const code = params.get('code') ?? ''
    const message = params.get('message')
    const known: Record<string, string> = {
      PAY_PROCESS_CANCELED: '결제를 취소하셨어요. 다시 결제하려면 [결제하기]를 눌러주세요.',
      USER_CANCEL: '결제를 취소하셨어요. 다시 결제하려면 [결제하기]를 눌러주세요.',
      AMOUNT_MISMATCH: '결제 금액이 주문 금액과 달라 승인되지 않았어요. 다시 시도해 주세요.',
      NOT_ACTIVE: '결제 가능 시간이 지났거나 취소된 주문이에요. 다시 신청해 주세요.',
      FEE_CHANGED: '배송비가 달라져 결제되지 않았어요. 신청이 자동 취소된 뒤 다시 담아 주세요.',
    }
    csToast.error(known[code] ?? message ?? (code ? `결제에 실패했어요. (${code})` : '결제에 실패했어요. 다시 시도해 주세요.'))
    window.history.replaceState(window.history.state, '', window.location.pathname)
  })

  // 혼합 → 구매 단독으로 바뀌는 순간(대여 상품 체크 해제 등) 이미 고른 수령 방법·입력값을 구매 라인에 한 번 동기화 —
  // 안 하면 화면에는 선택값이 보이는데 라인 값은 비어 제출 검증이 막힌다(sp3 2차 검수 M-1)
  $effect(() => {
    if (cartMode === 'purchase') untrack(() => applyBulkToItems())
  })

  function fmtKrw(n: number): string {
    return n === 0 ? '0' : n.toLocaleString('ko-KR')
  }
</script>

<svelte:head>
  <title>장바구니 — CRAZYSHOT</title>
</svelte:head>

<!-- ══ 공통 Sub GNB (PC + 모바일) ══ -->
<SubGnb title="Cart" mobileOnly addProduct />

<!-- ═══════════════════════ MAIN ═══════════════════════ -->
<div class="cart-root">
  <!-- 기존 PC 헤더 제거 — SubGnb로 통합 -->
  <header class="sub-gnb-b">
    <div class="sub-gnb-b-inner">
      <!-- Back + Cart pill -->
      <button type="button" class="sub-gnb-b-pill" onclick={() => goto('/products')} aria-label="상품 더담기">
        <div class="sub-gnb-b-pill-left">
          <span class="sub-gnb-b-plus" aria-hidden="true">+</span>
          <span class="sub-gnb-b-back">상품 더담기</span>
        </div>
        <span class="sub-gnb-b-title">Order items</span>
      </button>
    </div>
  </header>

  <!-- ═══════════════════════ MAIN SCROLL ═══════════════════════ -->
  <main class="cart-main">
    <div class="cart-content">

      <!-- ── ORDER ITEMS ── -->
      <section class="cs-section">
        <!-- 모바일 전용(<641px): 상품별 개별 카드 (기존 레이아웃 그대로 유지 — 2026-07-27 마스터-디테일 변경은 PC 전용) -->
        <div class="mobile-cart-list">
          {#each itemsState as item (item.id)}
            {@render OrderCard(item, groupsById.get(item.id))}
          {/each}

          {#if itemsState.length === 0 || itemsState.every(it => it.deleted)}
            <div class="order-card empty-card">
              <svg class="empty-icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 63" fill="none" aria-hidden="true">
                <path d="M31.9999 2.12268e-08C36.6347 0.000318948 41.0043 2.39233 43.8793 6.63349C46.7351 10.8467 48.0382 16.7111 47.2634 23.8553C47.0225 26.0726 45.0136 27.6762 42.7762 27.4379C40.5389 27.1992 38.9208 25.2082 39.1613 22.9908C39.7878 17.2129 38.638 13.3853 37.1142 11.1373C35.6094 8.91733 33.672 8.07717 31.9999 8.07692C30.3276 8.07681 28.3902 8.91652 26.8855 11.1357C25.3619 13.3829 24.2118 17.2098 24.8385 22.9861C25.0788 25.2034 23.4608 27.1945 21.2236 27.4331C18.9859 27.6716 16.977 26.0666 16.7363 23.849C15.9614 16.7063 17.2643 10.8428 20.1205 6.63033C22.9955 2.39021 27.3653 -0.000260086 31.9999 2.12268e-08Z" fill="#FF3535"/>
                <path d="M52.5411 15.9488C54.0056 14.2558 56.5771 14.0593 58.2858 15.5102C62.3101 18.9288 63.5192 23.8203 63.8665 27.2612C64.0469 29.0482 64.0153 30.6403 63.9413 31.784C63.9041 32.3596 63.8555 32.8332 63.814 33.1737C63.7933 33.344 63.7748 33.482 63.7599 33.5839C63.7524 33.6349 63.7459 33.6774 63.7408 33.7101C63.7383 33.726 63.7363 33.7397 63.7344 33.7511C63.7335 33.7568 63.732 33.7624 63.7312 33.7669L63.7296 33.7732V33.7764L59.7104 33.1154L63.7296 33.7795C63.7264 33.799 63.7221 33.8185 63.7185 33.8379C62.0785 42.7773 59.9106 50.144 55.7453 55.2433C51.2968 60.689 45.0742 62.9998 36.8907 63H27.1109C18.927 63 12.7033 60.6892 8.25471 55.2433C4.08938 50.144 1.9216 42.7773 0.281508 33.8379C0.277942 33.8185 0.273643 33.799 0.270366 33.7795L4.2896 33.1154C0.270772 33.7793 0.270366 33.7764 0.270366 33.7764V33.7732L0.268774 33.7669C0.268037 33.7624 0.266498 33.7567 0.26559 33.7511C0.263736 33.7397 0.261728 33.726 0.259223 33.7101C0.254081 33.6774 0.247581 33.6349 0.240122 33.5839C0.225229 33.482 0.20674 33.344 0.186002 33.1737C0.144521 32.8332 0.0959151 32.3597 0.0586597 31.784C-0.0153287 30.6403 -0.0468354 29.0482 0.133473 27.2612C0.480711 23.8203 1.68832 18.9288 5.71264 15.5102C7.42135 14.0588 9.99433 14.2555 11.4589 15.9488C12.9235 17.6422 12.7252 20.1921 11.0164 21.6436C9.33638 23.0711 8.50756 25.4493 8.24356 28.0657C8.11833 29.3072 8.13768 30.4416 8.19104 31.2665C8.21745 31.6748 8.25162 31.9968 8.27699 32.2052C8.28959 32.3086 8.29945 32.3836 8.30564 32.426C9.92424 41.2362 11.8299 46.7833 14.5884 50.1605C17.0672 53.1951 20.6252 54.9231 27.1109 54.9231H36.8907C43.3759 54.9229 46.933 53.195 49.4116 50.1605C52.17 46.7833 54.0742 41.2361 55.6928 32.426C55.699 32.3836 55.7104 32.3086 55.723 32.2052C55.7484 31.9968 55.7826 31.6746 55.809 31.2665C55.8623 30.4415 55.8817 29.3072 55.7564 28.0657C55.4923 25.4489 54.6624 23.0711 52.982 21.6436C51.2733 20.1921 51.0765 17.6422 52.5411 15.9488Z" fill="#201857"/>
              </svg>
              <p class="empty-text">대여예약 중인 상품이 없습니다.</p>
            </div>
          {:else}
            <button type="button" class="add-product-btn" onclick={() => goto('/products')}>+ 상품 더담기</button>
          {/if}
        </div>

        <!-- PC 전용(≥641px) 마스터-디테일 레이아웃: 상품목록(좌) / 대여옵션 DetailPanel(우) — CMS /cms/products 구조 동일 적용 -->
        <div class="master-detail">
          <!-- 카드 목록 패널 -->
          <div class="list-pane" class:narrow={hasItems}>
            {#if itemsState.length === 0 || itemsState.every(it => it.deleted)}
              <div class="order-card empty-card">
                <svg class="empty-icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 63" fill="none" aria-hidden="true">
                  <path d="M31.9999 2.12268e-08C36.6347 0.000318948 41.0043 2.39233 43.8793 6.63349C46.7351 10.8467 48.0382 16.7111 47.2634 23.8553C47.0225 26.0726 45.0136 27.6762 42.7762 27.4379C40.5389 27.1992 38.9208 25.2082 39.1613 22.9908C39.7878 17.2129 38.638 13.3853 37.1142 11.1373C35.6094 8.91733 33.672 8.07717 31.9999 8.07692C30.3276 8.07681 28.3902 8.91652 26.8855 11.1357C25.3619 13.3829 24.2118 17.2098 24.8385 22.9861C25.0788 25.2034 23.4608 27.1945 21.2236 27.4331C18.9859 27.6716 16.977 26.0666 16.7363 23.849C15.9614 16.7063 17.2643 10.8428 20.1205 6.63033C22.9955 2.39021 27.3653 -0.000260086 31.9999 2.12268e-08Z" fill="#FF3535"/>
                  <path d="M52.5411 15.9488C54.0056 14.2558 56.5771 14.0593 58.2858 15.5102C62.3101 18.9288 63.5192 23.8203 63.8665 27.2612C64.0469 29.0482 64.0153 30.6403 63.9413 31.784C63.9041 32.3596 63.8555 32.8332 63.814 33.1737C63.7933 33.344 63.7748 33.482 63.7599 33.5839C63.7524 33.6349 63.7459 33.6774 63.7408 33.7101C63.7383 33.726 63.7363 33.7397 63.7344 33.7511C63.7335 33.7568 63.732 33.7624 63.7312 33.7669L63.7296 33.7732V33.7764L59.7104 33.1154L63.7296 33.7795C63.7264 33.799 63.7221 33.8185 63.7185 33.8379C62.0785 42.7773 59.9106 50.144 55.7453 55.2433C51.2968 60.689 45.0742 62.9998 36.8907 63H27.1109C18.927 63 12.7033 60.6892 8.25471 55.2433C4.08938 50.144 1.9216 42.7773 0.281508 33.8379C0.277942 33.8185 0.273643 33.799 0.270366 33.7795L4.2896 33.1154C0.270772 33.7793 0.270366 33.7764 0.270366 33.7764V33.7732L0.268774 33.7669C0.268037 33.7624 0.266498 33.7567 0.26559 33.7511C0.263736 33.7397 0.261728 33.726 0.259223 33.7101C0.254081 33.6774 0.247581 33.6349 0.240122 33.5839C0.225229 33.482 0.20674 33.344 0.186002 33.1737C0.144521 32.8332 0.0959151 32.3597 0.0586597 31.784C-0.0153287 30.6403 -0.0468354 29.0482 0.133473 27.2612C0.480711 23.8203 1.68832 18.9288 5.71264 15.5102C7.42135 14.0588 9.99433 14.2555 11.4589 15.9488C12.9235 17.6422 12.7252 20.1921 11.0164 21.6436C9.33638 23.0711 8.50756 25.4493 8.24356 28.0657C8.11833 29.3072 8.13768 30.4416 8.19104 31.2665C8.21745 31.6748 8.25162 31.9968 8.27699 32.2052C8.28959 32.3086 8.29945 32.3836 8.30564 32.426C9.92424 41.2362 11.8299 46.7833 14.5884 50.1605C17.0672 53.1951 20.6252 54.9231 27.1109 54.9231H36.8907C43.3759 54.9229 46.933 53.195 49.4116 50.1605C52.17 46.7833 54.0742 41.2361 55.6928 32.426C55.699 32.3836 55.7104 32.3086 55.723 32.2052C55.7484 31.9968 55.7826 31.6746 55.809 31.2665C55.8623 30.4415 55.8817 29.3072 55.7564 28.0657C55.4923 25.4489 54.6624 23.0711 52.982 21.6436C51.2733 20.1921 51.0765 17.6422 52.5411 15.9488Z" fill="#201857"/>
                </svg>
                <p class="empty-text">대여예약 중인 상품이 없습니다.</p>
              </div>
            {:else}
              <div class="card-list" role="list">
                {#each itemsState as item (item.id)}
                  {#if !item.deleted}
                    {@render ItemListCard(item, groupsById.get(item.id))}
                  {/if}
                {/each}
              </div>
              <button type="button" class="add-product-btn" onclick={() => goto('/products')}>+ 상품 더담기</button>
            {/if}
          </div>

          <!-- 통합 대여예약옵션 / 구매예약옵션 패널 (체크된 상품 1개 이상 시 활성화) -->
          {#if hasItems}
            <div class="detail-pane" transition:fly={{ x: 24, duration: 200 }}>
              <div class="order-card">
                <div class="order-card-inner">
                  {#if cartMode === 'purchase'}
                    {@render PurchaseOptionsEditor()}
                  {:else}
                    {@render RentalOptionsEditor()}
                  {/if}
                </div>
              </div>
            </div>
          {/if}
        </div>

        <!-- ── 통합 대여예약옵션 패널 (체크된 상품 1개 이상일 때만 렌더 — 모바일 전용, PC는 detail-pane) -->
        {#snippet bulkHeadButton()}
          <!-- 2026-09-21 — bulk-head-closed(닫힘 상태 하단 패딩 보정)는 원래 "헤더만 단독
               노출"(아래에 아무 내용도 없음)일 때만 대칭 패딩을 주기 위한 것이었다. 이제
               접힘 상태에는 항상 대여/반납 방법 요약 bar(.bulk-collapsed-methods)가 뒤따라
               "헤더 단독" 케이스 자체가 더 이상 존재하지 않으므로 false로 고정 —
               true로 남기면 헤더와 바로 아래 방법 bar 사이에 불필요한 간격이 생긴다. -->
          <button class="bulk-head" class:bulk-head-closed={false} onclick={() => bulkOpen = !bulkOpen}>
            <span class="bulk-head-title">{cartMode === 'purchase' ? '주문설정' : '대여예약옵션'}</span>
            <svg width="11" height="7" viewBox="0 0 12 8" fill="none" aria-hidden="true" class="bulk-chevron"
                 style="transform:{bulkOpen ? 'rotate(180deg)' : 'rotate(0deg)'}">
              <path d="M1 1L6 7L11 1" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </button>
        {/snippet}
        {#if hasItems}
          <div class="bulk-panel">
            {#if bulkOpen}
              {@render bulkHeadButton()}
              <div transition:slide={{ duration: 250 }} class="bulk-body">
                {#if cartMode === 'purchase'}
                  {@render PurchaseOptionsEditor()}
                {:else}
                  {@render RentalOptionsEditor()}
                {/if}
              </div>
            {:else}
              <!-- 2026-09-03(Stephen 확정) — 아코디언이 접혀도(스크롤 자동접힘·수동접힘 모두)
                   설정된 수령/반납 값을, "대여 방법"/"반납 방법" 아코디언에 이미 쓰는 것과
                   동일한 datetime-wrap 레이아웃 그대로(임의 신규 UI 없이) 노출한다. 헤더+요약
                   바를 하나의 배경 레이아웃으로 묶고(Stephen 확정), 좌우 여백을 명시적으로
                   확보한다(요약 바가 배경 폭에 100% 붙어보이던 결함 수정).
                   2026-09-21(Stephen 지시) — 위 조건(bulkDate && bulkTime)이 거짓이면(아직
                   아무 값도 선택 안 함) "대여예약옵션" 헤더만 덩그러니 보여 무엇을 설정해야
                   하는지 직관적이지 않다는 피드백 — "대여 방법"/"반납 방법" bar UI(acc-head와
                   동일한 컴포넌트, 값 미선택 시 acc-value-unset 톤으로 "미선택" 표시)를 추가.
                   2026-09-21(같은 날 후속) — 처음엔 방법 bar를 무조건 상시 노출했더니, 해당
                   leg의 날짜(시간) bar가 이미 표시되는 상태에서도 방법 bar가 함께 남아
                   "대여 방법: 크레이지샷배송 대여"와 "2026.09.28" 날짜 bar가 동시에 노출되는
                   중복 문제가 실사용 중 발견됨(Stephen 지적) — 요구사항 재해석: 방법 bar는
                   "아직 그 leg의 날짜 bar가 뜨지 않는 동안"의 임시 안내용이지, 날짜 bar와
                   나란히 상시 공존하는 게 아니다. 각 leg별로 그 leg의 날짜 bar 노출조건이
                   참이 되는 순간 방법 bar는 사라지고 날짜 bar로 "대체"되도록 수정 — 날짜 bar
                   자체의 노출조건(아래 {#if bulkDate && bulkTime}, 그 안의 {#if
                   bulkReturnDate && bulkReturnTime})은 기존 그대로 전혀 손대지 않음. -->
              {@const pickupDateBarShown = cartMode !== 'purchase' && !!(bulkDate && bulkTime)}
              {@const returnDateBarShown = pickupDateBarShown && !!(bulkReturnDate && bulkReturnTime)}
              <div class="bulk-collapsed-group">
                {@render bulkHeadButton()}
                <div class="bulk-collapsed-bar">
                <!-- 2026-09-21(같은 날 3차 후속, Stephen 지적) — 이전 구조는 "방법 bar
                     그룹"과 "날짜 bar 그룹"을 통째로 나눠 순서대로 배치해, 대여leg는 날짜
                     bar로 대체되고 반납leg는 아직 방법 bar인 경우 "반납 방법" 미선택 bar가
                     대여 날짜 bar보다 위에 오는 순서 역전이 생겼다(대여=선行, 반납=後行
                     원칙 위반) — leg 단위로 [그 leg의 방법 bar 또는 날짜 bar] 하나씩을
                     대여leg 먼저, 반납leg 나중에 순서대로 배치하도록 재구성. 각 조건
                     (pickupDateBarShown/returnDateBarShown)과 날짜 bar 내부 마크업 자체는
                     전혀 변경 없음 — 배치 순서만 leg 단위로 재정렬. -->
                {#if !pickupDateBarShown}
                <div class="bulk-collapsed-methods">
                  <button class="acc-head" onclick={() => { bulkOpen = true; bulkOpenAcc = 'rental' }}>
                    <span class="acc-label">{cartMode === 'purchase' ? '수령 방법' : '대여 방법'}</span>
                    <div class="acc-head-right">
                      <span class="acc-value" class:acc-value-unset={!bulkOpts.rentalMethod}>{methodLabel(bulkOpts.rentalMethod)}</span>
                    </div>
                  </button>
                </div>
                {/if}
                {#if pickupDateBarShown}
                <div class="datetime-wrap acc-collapsed-summary">
                  <div class="datetime-btns">
                    <button class="datetime-btn datetime-btn-dark datetime-btn-date-selected" onclick={() => { bulkOpen = true; bulkOpenAcc = 'rental' }}>
                      <div class="datetime-btn-left">
                        <svg width="22" height="22" viewBox="0 0 32 32" fill="none">
                          <path d="M9.95555 2.16871C18.4889 2.16871 15.4583 2.08796 21.3333 2.16868C29.8667 2.16871 31.2889 7.85107 31.2889 12.1128C31.2889 15.9495 31.2889 17.7936 31.2889 22.0553C31.2889 26.3171 28.4444 31.9995 21.3333 31.9995C15.6444 31.9995 12.8 31.9994 9.95555 31.9995C2.84444 31.9995 -9.85013e-10 26.3172 0 22.0553C9.85013e-10 17.7935 0 12.1128 0 12.1128C0 7.85107 1.42222 2.16871 9.95555 2.16871Z" fill="white"/>
                          <path d="M7.11133 2.84444C7.11133 1.2735 8.32946 0 9.8321 0H10.0794C11.5821 0 12.8002 1.2735 12.8002 2.84444C12.8002 4.41539 11.5821 5.68889 10.0794 5.68889H9.8321C8.32946 5.68889 7.11133 4.41539 7.11133 2.84444Z" fill="white"/>
                          <path d="M18.4885 2.84444C18.4885 1.2735 19.7067 0 21.2093 0H21.4566C22.9593 0 24.1774 1.2735 24.1774 2.84444C24.1774 4.41539 22.9593 5.68889 21.4566 5.68889H21.2093C19.7067 5.68889 18.4885 4.41539 18.4885 2.84444Z" fill="white"/>
                          <path d="M22.7556 9.59961C23.7375 9.59961 24.5334 10.3955 24.5334 11.3774C24.5334 12.3592 23.7375 13.1552 22.7556 13.1552L8.53339 13.1552C7.55155 13.1552 6.75561 12.3592 6.75562 11.3774C6.75562 10.3955 7.55155 9.59961 8.53339 9.59961L22.7556 9.59961Z" fill="#3B2F8A"/>
                          <path d="M7.11133 18.7162C7.1113 17.4124 7.99206 16.3555 9.07854 16.3555L14.3886 16.3555C15.475 16.3555 16.3558 17.4124 16.3558 18.7162V21.1059C16.3558 22.4097 15.475 23.4666 14.3886 23.4666H9.07862C7.99217 23.4666 7.11143 22.4097 7.11141 21.1059L7.11133 18.7162Z" fill="#3B2F8A"/>
                        </svg>
                        <span class="datetime-btn-label">{displayDate(bulkDate)}{#if collapsedHolidayExtraDays(bulkOpts.rentalMethod, bulkDate, true) > 0}<span class="datetime-btn-holiday-badge">+휴무일 {collapsedHolidayExtraDays(bulkOpts.rentalMethod, bulkDate, true)}일 포함</span>{/if}</span>
                      </div>
                    </button>
                    {#if !isDeliveryLocked(bulkOpts.rentalMethod) && !isCourierDependent(bulkOpts.rentalMethod)}
                      <!-- 2026-09-16(Stephen 지시) — 열린 상태(RentalForm)와 동일하게, 배송
                           (isDeliveryLocked)·택배의존(isCourierDependent) 방식은 시간선택
                           UI 자체를 숨긴다(2026-09-07 확정 정책, 위 RentalForm 주석 참고를
                           접힌 요약 바에도 동일 적용). -->
                      <button class="datetime-btn datetime-btn-mid datetime-btn-time-selected" onclick={() => { bulkOpen = true; bulkOpenAcc = 'rental' }}>
                        <div class="datetime-btn-left">
                          <svg width="23" height="23" viewBox="0 0 22.5 22.5" fill="none">
                            <path d="M11.25 0C13.69 0 15.95 0.78 17.8 2.1L19 0.5C19.41 -0.05 20.2 -0.16 20.75 0.25C21.3 0.66 21.41 1.45 21 2L19.66 3.78C21.43 5.77 22.5 8.38 22.5 11.25C22.5 17.46 17.46 22.5 11.25 22.5C5.04 22.5 0 17.46 0 11.25C0 8.33 1.11 5.68 2.93 3.68L1.55 2.06C1.1 1.54 1.16 0.75 1.69 0.3C2.21 -0.15 3 -0.09 3.45 0.44L4.81 2.03C6.63 0.75 8.85 0 11.25 0ZM11 5C10.31 5 9.75 5.56 9.75 6.25V12.17C9.75 12.64 10.01 13.07 10.42 13.28L14.42 15.36C15.04 15.68 15.79 15.44 16.11 14.83C16.43 14.21 16.19 13.46 15.58 13.14L12.25 11.41V6.25C12.25 5.56 11.69 5 11 5Z" fill="var(--cs-white)"/>
                          </svg>
                          <span class="datetime-btn-label">{isDeliveryLocked(bulkOpts.rentalMethod) ? '00:00' : bulkTime}</span>
                        </div>
                      </button>
                    {/if}
                  </div>
                </div>
                {/if}
                {#if !returnDateBarShown && cartMode !== 'purchase'}
                <div class="bulk-collapsed-methods">
                  <button class="acc-head" onclick={() => { bulkOpen = true; bulkOpenAcc = 'return_' }}>
                    <span class="acc-label">반납 방법</span>
                    <div class="acc-head-right">
                      <span class="acc-value" class:acc-value-unset={!bulkOpts.returnMethod}>{methodLabel(bulkOpts.returnMethod)}</span>
                    </div>
                  </button>
                </div>
                {/if}
                {#if returnDateBarShown}
                  <div class="datetime-wrap acc-collapsed-summary">
                    <div class="datetime-btns">
                      <button class="datetime-btn datetime-btn-dark datetime-btn-date-selected" onclick={() => { bulkOpen = true; bulkOpenAcc = 'return_' }}>
                        <div class="datetime-btn-left">
                          <svg width="22" height="22" viewBox="0 0 32 32" fill="none">
                            <path d="M9.95555 2.16871C18.4889 2.16871 15.4583 2.08796 21.3333 2.16868C29.8667 2.16871 31.2889 7.85107 31.2889 12.1128C31.2889 15.9495 31.2889 17.7936 31.2889 22.0553C31.2889 26.3171 28.4444 31.9995 21.3333 31.9995C15.6444 31.9995 12.8 31.9994 9.95555 31.9995C2.84444 31.9995 -9.85013e-10 26.3172 0 22.0553C9.85013e-10 17.7935 0 12.1128 0 12.1128C0 7.85107 1.42222 2.16871 9.95555 2.16871Z" fill="white"/>
                            <path d="M7.11133 2.84444C7.11133 1.2735 8.32946 0 9.8321 0H10.0794C11.5821 0 12.8002 1.2735 12.8002 2.84444C12.8002 4.41539 11.5821 5.68889 10.0794 5.68889H9.8321C8.32946 5.68889 7.11133 4.41539 7.11133 2.84444Z" fill="white"/>
                            <path d="M18.4885 2.84444C18.4885 1.2735 19.7067 0 21.2093 0H21.4566C22.9593 0 24.1774 1.2735 24.1774 2.84444C24.1774 4.41539 22.9593 5.68889 21.4566 5.68889H21.2093C19.7067 5.68889 18.4885 4.41539 18.4885 2.84444Z" fill="white"/>
                            <path d="M22.7556 9.59961C23.7375 9.59961 24.5334 10.3955 24.5334 11.3774C24.5334 12.3592 23.7375 13.1552 22.7556 13.1552L8.53339 13.1552C7.55155 13.1552 6.75561 12.3592 6.75562 11.3774C6.75562 10.3955 7.55155 9.59961 8.53339 9.59961L22.7556 9.59961Z" fill="#3B2F8A"/>
                            <path d="M7.11133 18.7162C7.1113 17.4124 7.99206 16.3555 9.07854 16.3555L14.3886 16.3555C15.475 16.3555 16.3558 17.4124 16.3558 18.7162V21.1059C16.3558 22.4097 15.475 23.4666 14.3886 23.4666H9.07862C7.99217 23.4666 7.11143 22.4097 7.11141 21.1059L7.11133 18.7162Z" fill="#3B2F8A"/>
                          </svg>
                          <span class="datetime-btn-label">{displayDate(bulkReturnDate)}{#if collapsedHolidayExtraDays(bulkOpts.returnMethod, bulkReturnDate, false) > 0}<span class="datetime-btn-holiday-badge">+휴무일 {collapsedHolidayExtraDays(bulkOpts.returnMethod, bulkReturnDate, false)}일 포함</span>{/if}</span>
                        </div>
                      </button>
                      <!-- 2026-09-16(Stephen 지시) — 열린 상태(RentalForm)와 동일한 정책을
                           접힌 요약 바에도 적용: 반납 자체가 배송·택배의존이 아니면 정상
                           인터랙티브 버튼, 그 외(반납이 배송 또는 택배의존)는 시간 UI 자체를
                           숨김.
                           2026-11-10 복원(Stephen 재지시, rental-policy.md §1-1) — 수령이 배송이면 반납 시간은 24:00 고정이다. 이 접힌 요약 바는 저장값
                           (bulkReturnTime=24:00)을 그대로 보여 주고 누르면 입력 폼을 여는 버튼이라 별도 잠금 분기는 없다(고정·토스트는 열린 폼 RentalForm 에서 처리). -->
                      {#if !isDeliveryLocked(bulkOpts.returnMethod) && !isCourierDependent(bulkOpts.returnMethod)}
                        <button class="datetime-btn datetime-btn-mid datetime-btn-time-selected" onclick={() => { bulkOpen = true; bulkOpenAcc = 'return_' }}>
                          <div class="datetime-btn-left">
                            <svg width="23" height="23" viewBox="0 0 22.5 22.5" fill="none">
                              <path d="M11.25 0C13.69 0 15.95 0.78 17.8 2.1L19 0.5C19.41 -0.05 20.2 -0.16 20.75 0.25C21.3 0.66 21.41 1.45 21 2L19.66 3.78C21.43 5.77 22.5 8.38 22.5 11.25C22.5 17.46 17.46 22.5 11.25 22.5C5.04 22.5 0 17.46 0 11.25C0 8.33 1.11 5.68 2.93 3.68L1.55 2.06C1.1 1.54 1.16 0.75 1.69 0.3C2.21 -0.15 3 -0.09 3.45 0.44L4.81 2.03C6.63 0.75 8.85 0 11.25 0ZM11 5C10.31 5 9.75 5.56 9.75 6.25V12.17C9.75 12.64 10.01 13.07 10.42 13.28L14.42 15.36C15.04 15.68 15.79 15.44 16.11 14.83C16.43 14.21 16.19 13.46 15.58 13.14L12.25 11.41V6.25C12.25 5.56 11.69 5 11 5Z" fill="var(--cs-white)"/>
                            </svg>
                            <span class="datetime-btn-label">{bulkReturnTime}</span>
                          </div>
                        </button>
                      {/if}
                    </div>
                  </div>
                {/if}
                </div>
              </div>
            {/if}
          </div>
        {/if}
      </section>

      <!-- ── ORDER TOTAL ── -->
      <section class="cs-section" bind:this={orderTotalSectionEl}>
        <div class="sec-header">
          <span class="sec-title">Order Total</span>
        </div>

        <!-- Coupon + Fee detail box -->
        <div class="total-details-box">
          <!-- 2026-08-24(Stephen 재확정): "장바구니에서 모든 설정과 대여 금액 정보까지 먼저
               보여주는 UX가 정합" — 쿠폰/포인트 선택 UI를 장바구니에 복원. 실제 소진(use_coupon/
               use_points)은 여전히 3단계(/contract/[token], pay-mock)에서만 일어나고, 여기서
               고른 값은 체크아웃 제출 시 orders.selected_coupon_id/selected_points(Migration
               340)로 저장돼 계약서명 페이지 진입 시 자동으로 미리 선택된다. -->
          <!-- 2026-09-21(Stephen 지시) — 사용 가능한 쿠폰이 0개일 때 섹션 전체를 숨기던
               기존 동작을 폐기. "쿠폰 자체가 없는 건지, 화면에 문제가 있어 안 보이는 건지"를
               고객이 구분할 수 없다는 지적 — 이제 항상 "사용 가능한 쿠폰" 헤더는 노출하고,
               목록이 비어있을 때만 안내 문구(.coupon-empty, .delivery-combo-empty와 동일
               스타일 패턴 재사용)로 대체한다. -->
          <div class="coupon-section">
            <span class="section-sub-label">사용 가능한 쿠폰</span>
            {#if eligibleCoupons.length > 0}
              {#each eligibleCoupons as uc (uc.id)}
                {@const c = uc.coupons!}
                {@const couponLabel = c.display_name ?? (
                  c.discount_type === 'fixed' ? `${c.discount_value.toLocaleString('ko-KR')}원 할인` :
                  c.discount_type === 'percentage' ? `${c.discount_value}% 할인` :
                  '무료배송'
                )}
                {@const isNoDelivery = otNoDeliveryCouponIds.has(uc.id)}
                {@const isBlocked = !isNoDelivery && otBlockedCouponIds.has(uc.id)}
                {@const cond = otConditionResults.get(uc.id)}
                {@const condFail = cond && !cond.ok ? cond.reason : null}
                {@render CouponRow({
                  label: couponLabel,
                  badgeLinked: uc.badgeLinked === true,
                  days: daysUntilExpiry(c.valid_until, c.validity_type, uc.first_viewed_at, c.valid_days),
                  note: isNoDelivery
                    ? '크레이지배송(택배) 선택 시 사용 가능'
                    : isBlocked ? '배송 우대설정 적용 중 — 중복 적용 불가'
                    : (condFail === 'WALK_IN_ONLY' || condFail === 'MIN_DAYS_NOT_MET') && !otConditionCtx.hasRentalLine ? '대여 상품에만 사용 가능'
                    : condFail ? couponConditionMessage(condFail, {
                        min_purchase_amount: Number(c.min_purchase_amount ?? 0),
                        min_rental_amount: Number(c.min_rental_amount ?? 0),
                        min_rental_days: Number(c.min_rental_days ?? 0),
                        is_walk_in_only: !!c.is_walk_in_only,
                      })
                    : undefined,
                  checked: otSelectedCouponIds.has(uc.id),
                  disabled: !pricingReady || isBlocked || isNoDelivery || !!condFail,
                  onToggle: () => {
                    if (!pricingReady || isBlocked || isNoDelivery || condFail) return
                    let next: Set<string>
                    if (otSelectedCouponIds.has(uc.id)) {
                      next = new Set([...otSelectedCouponIds].filter((id) => id !== uc.id))
                    } else {
                      // 다중 선택 — "쿠폰끼리 중복 허용"이 꺼진 쿠폰이 섞이면 안내창으로 확인받는다
                      const current = sdCoupons.filter((x) => otSelectedCouponIds.has(x.id) && x.coupons !== null)
                      const candidate = { allow_coupon_stacking: c.allow_coupon_stacking !== false }
                      if (!canAddCoupon(current.map((x) => ({ allow_coupon_stacking: x.coupons!.allow_coupon_stacking !== false })), candidate)) {
                        const culprit = candidate.allow_coupon_stacking
                          ? current.find((x) => x.coupons!.allow_coupon_stacking === false)
                          : uc
                        stackNotice = { couponId: uc.id, conflictLabel: culprit?.coupons?.display_name ?? '이 쿠폰' }
                        return
                      }
                      next = new Set([...otSelectedCouponIds, uc.id])
                    }
                    otSelectedCouponIds = next
                    // B-3: 포인트 결합 불가 쿠폰을 고르면 입력된 포인트를 즉시 0으로 되돌린다
                    // (otMaxPoints가 0이 되어도 입력칸 DOM 값이 남는 문제 방지)
                    if (c.allow_with_points === false && next.has(uc.id)) otPointsUsed = 0
                  },
                })}
              {/each}
            {:else}
              <p class="coupon-empty">할인 가능한 쿠폰이 없어요</p>
            {/if}
          </div>

          <div class="points-select-section">
            <span class="section-sub-label">포인트 사용 (보유 <span class="points-balance-num">{fmtKrw(sdUserPoints)}</span>p)</span>
            <div class="points-input-row">
              <!-- 2026-11-13(Stephen 지시 '1000 단위'): 천단위 콤마 실시간 표시(금액 입력폼 표준) — type=number 는 콤마를 못 보여 줘 text+numeric 키패드로 바꾸고, 값은 숫자만 추출해 적용한다 -->
              <input
                type="text"
                inputmode="numeric"
                autocomplete="off"
                class="f-input points-input"
                value={otPointsUsed.toLocaleString('ko-KR')}
                disabled={!pricingReady || !otSelectedCouponsAllowPoints || !sdPointUseRules.useEnabled}
                oninput={(e) => {
                  // 한글 등 IME 조합 중에는 보류(조합이 끝나는 oncompositionend 에서 처리)
                  if ('isComposing' in e && (e as { isComposing?: boolean }).isComposing) return
                  const el = e.currentTarget as HTMLInputElement
                  const v = Math.min(otMaxPoints, Math.max(0, parseInt(el.value.replace(/[^0-9]/g, ''), 10) || 0))
                  otPointsUsed = v
                  // 값이 같아 상태가 안 바뀌어도 입력칸에 보이는 숫자는 항상 실제 적용값(천단위 콤마)과 일치시킨다
                  el.value = v.toLocaleString('ko-KR')
                }}
                oncompositionend={(e) => {
                  const el = e.currentTarget as HTMLInputElement
                  const v = Math.min(otMaxPoints, Math.max(0, parseInt(el.value.replace(/[^0-9]/g, ''), 10) || 0))
                  otPointsUsed = v
                  el.value = v.toLocaleString('ko-KR')
                }}
                onchange={(e) => {
                  // 입력을 마치면 최소 사용 포인트·사용 단위 규칙까지 적용(타이핑 중에는 최대값만 제한)
                  const el = e.currentTarget as HTMLInputElement
                  const v = normalizePointUse(sdPointUseRules, { requested: otPointsUsed, balance: sdUserPoints, payable: otPointPayable })
                  otPointsUsed = v
                  el.value = v.toLocaleString('ko-KR')
                }}
              />
              <button
                type="button"
                class="points-all-btn"
                disabled={!pricingReady || !otSelectedCouponsAllowPoints || otMaxPoints === 0}
                onclick={() => { otPointsUsed = otMaxPoints }}
              >모두 사용</button>
            </div>
            {#if !otSelectedCouponsAllowPoints}
              <p class="points-block-note">이 쿠폰은 포인트와 함께 사용할 수 없습니다</p>
            {/if}
            {#each describePointUseRules(sdPointUseRules) as note (note)}
              <p class="points-block-note">{note}</p>
            {/each}
          </div>

          <!-- 대여설정 미완성 상태에서 금액 영역 진입 감지용 센티널 -->
          <div bind:this={priceSectionSentinel} class="price-section-sentinel" aria-hidden="true"></div>

          <!-- 약정요금 섹션 (gray bg) -->
          <div class="total-gray-section">
            <span class="section-sub-label">약정 요금</span>
            <div class="price-detail-list">
              <!-- 판매전용 단독 카트(2026-10-01, Stephen 지시)는 대여기간 개념이 없어 행 자체를 숨긴다 -->
              {#if cartMode !== 'purchase'}
              <div class="price-period-row">
                <span class="price-period-label">총 대여기간</span>
                <div class="price-period-values">
                  {#if otRentalPeriodParts.length > 0}
                    {#each otRentalPeriodParts as part}
                      <div class="period-val"><span class="period-num">{part.num}</span><span class="period-unit">{part.unit}</span></div>
                    {/each}
                  {:else}
                    <span class="period-unset">날짜 미선택</span>
                  {/if}
                </div>
              </div>
              {/if}
              {@render PriceRow({ label: '대여(판매)요금', value: fmtKrw(pricingReady ? otSubtotal : 0) })}
              {#if pricingReady && otMembershipDiscount > 0}
                {@render PriceRow({ label: `멤버십 할인 (${otDiscountRate}%)`, value: `-${fmtKrw(otMembershipDiscount)}` })}
              {/if}
              {#if pricingReady && otCouponDiscount > 0}
                {@render PriceRow({ label: '쿠폰 할인', value: `-${fmtKrw(otCouponDiscount)}` })}
              {/if}
              {#if otPickupQuick || otReturnQuick}
                <!-- 퀵서비스: 배송료 할인 대상 아님 — 실시간 맞춤 요금(대여/반납 별도 결제)으로 표기.
                     수령·반납이 택배/퀵으로 갈릴 때는 두 줄로 나눠 표기한다 -->
                {#if (otPickupQuick && otReturnCourier) || (otReturnQuick && otPickupCourier)}
                  {@render PriceRow({
                    label: '수령 배송료',
                    value: otPickupQuick ? QUICK_FEE_TEXT : (pricingReady && otDeliveryFee > 0 ? `${fmtKrw(otDeliveryFee)}원` : (pricingReady ? '무료' : '0원')),
                    raw: true,
                    text: true,
                  })}
                  {@render PriceRow({
                    label: '반납 배송료',
                    value: otReturnQuick ? QUICK_FEE_TEXT : (pricingReady && otDeliveryFee > 0 ? `${fmtKrw(otDeliveryFee)}원` : (pricingReady ? '무료' : '0원')),
                    raw: true,
                    text: true,
                  })}
                {:else}
                  {@render PriceRow({ label: '배송료', value: QUICK_FEE_TEXT, raw: true, text: true })}
                {/if}
              {:else}
                {@render PriceRow({ label: '배송요금', value: pricingReady && otDeliveryFee > 0 ? fmtKrw(otDeliveryFee) : (pricingReady ? '무료' : fmtKrw(0)) })}
              {/if}
              {#if pricingReady && otHolidayExtraFee > 0}
                {@render PriceRow({ label: '휴무일 연장요금 (대여요금에 포함)', value: `(${fmtKrw(otHolidayExtraFee)}원)`, raw: true })}
              {/if}
              {@render PriceRow({ label: '부가세 (10%, 포함)', value: `(${fmtKrw(pricingReady ? otVat : 0)}원)`, raw: true })}
              {#if pricingReady && otPointsUsed > 0}
                {@render PriceRow({ label: '포인트 사용', value: `-${fmtKrw(otPointsUsed)}` })}
              {/if}
              <div class="price-divider"></div>
              {@render PriceRow({ label: '합계요금', value: fmtKrw(pricingReady ? otTotal : 0), large: true })}
              <div class="points-row">
                <span class="points-label">적립 예정 포인트</span>
                <div class="points-value">
                  <span class="points-num">{fmtKrw(pricingReady ? otEarnPoints : 0)}</span><span class="points-unit">p</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- 보증금 별도 고지 (PRD.1.2.2.1.11) -->
        <div class="deposit-notice">
          <div class="deposit-notice-row">
            <span class="deposit-label">보증금 (별도)</span>
            <div class="deposit-amount">
              {#if pricingReady && hasCheckedRentalLine && otDeposit === 0}
                <span class="deposit-num">면제</span>
              {:else}
                <span class="deposit-num">{fmtKrw(otDeposit)}</span>
                <span class="deposit-unit">원</span>
              {/if}
            </div>
          </div>
          {#if !(pricingReady && hasCheckedRentalLine && otDeposit === 0)}
            <p class="deposit-note">보증금은 대여 합계금액과 별도로 청구되며 반납 완료 후 전액 환불됩니다.</p>
          {/if}
        </div>

        <!-- Total dark box -->
        <div class="total-dark-box">
          <div class="total-dark-row">
            <span class="total-label">총 약정요금</span>
            <div class="total-amount">
              <span class="total-num">{fmtKrw(pricingReady ? otTotal : 0)}</span>
              <span class="total-unit">원</span>
            </div>
          </div>
          <div class="total-dark-row total-points-row">
            <span class="total-points-label">적립 예정 포인트</span>
            <div class="total-points-val">
              <span class="total-points-num">{fmtKrw(pricingReady ? otEarnPoints : 0)}</span>
              <span>p</span>
            </div>
          </div>
        </div>

        <!-- 결제 방법 — 판매전용 단독 카트에서만(직접결제). Toss 결제위젯이 이 컨테이너에 그려진다 -->
        {#if showPayWidget}
          <div class="pay-widget-box">
            <div id="toss-payment-method"></div>
            <div id="toss-agreement"></div>
            {#if payWidgetError}
              <p class="pay-widget-error" role="alert">{payWidgetError}</p>
            {/if}
          </div>
        {/if}
      </section>

      <!-- CTA 푸터 노출 트리거 — 결제 영역(합계·보증금) 근접 시 IntersectionObserver 감지 -->
      <div bind:this={footerSentinel} class="footer-sentinel" aria-hidden="true"></div>
      <div style="height: 100px;"></div>
    </div>
  </main>

  <!-- ═══════════════════════ FOOTER ═══════════════════════ -->
  <footer class="cart-footer" class:footer-visible={footerVisible}>
    <div class="footer-inner">
      <label class="footer-terms">
        <button
          class="checkbox-btn checkbox-btn-terms"
          class:checked={agreed}
          onclick={() => { if (consentItems.length > 0) { showGuideModal = true } else { manualAgreed = !manualAgreed } }}
          aria-label="동의"
        >
          <CheckIcon checked={agreed} />
        </button>
        <span class="footer-terms-text" style:color="var(--cs-purple)">등록한 대여조건 및 <button type="button" class="terms-guide-link" onclick={() => (showGuideModal = true)}>이용안내</button>에 모두 동의합니다.</span>
      </label>
      {#if canProceed && formsComplete && !methodSelectionValid}
        <p class="footer-method-warning">수령·반납 방식을 다시 선택해주세요.</p>
      {/if}
      {#if priceUnsetBlocked}
        <p class="footer-method-warning">요금이 등록되지 않은 상품이 있어 예약 신청할 수 없습니다. 해당 상품을 선택 해제하거나 삭제해 주세요.</p>
      {/if}
      {#if policyBlockMessage}
        <p class="footer-method-warning">{policyBlockMessage}</p>
      {/if}
      <button
        class="footer-cta"
        class:footer-cta-active={readyToSubmit && !isConfirming}
        class:footer-cta-disabled={!readyToSubmit || isConfirming}
        aria-disabled={!readyToSubmit || isConfirming}
        onclick={async () => {
          if (isConfirming) return
          // 비활성(조건 미충족) 상태에서 눌러도 이유를 알린다(2026-10-02, Stephen 지시) — disabled 속성은 클릭 이벤트 자체를
          // 막아 안내가 불가능하므로 aria-disabled로 접근성 상태만 유지하고 여기서 차단한다.
          if (!readyToSubmit) {
            showSubmitBlockerWarning()
            return
          }
          // 본인증명 등록요청 카드는 이 화면에서 보내지 않는다(2026-10-26, Stephen 확정) — 관리자가 '예약승인'을 실행할 때만 발송된다.
          // 서류가 미등록·승인 대기여도 예약신청을 막지 않는다(Migration #716).
          isConfirming = true
          // 서버의 예약 상태를 바꾸기 시작한 뒤 접수 전에 중단되면 true — finally 에서 화면을 다시 읽는다
          let reloadOnAbort = false
          try {
            // 수량(±) 디바운스 창이 남아있는 상태로 제출하면 방금 누른 클릭이 실제 예약행으로
            // 반영되기 전에 checkedIds가 먼저 계산돼 최신 수량이 누락될 수 있다 — 반드시 먼저
            // 확정한다(2026-09-02).
            if (!data.isEditMode) await flushAllPendingQtyChanges()
            // 체크 해제한 상품은 이번 결제 확정 대상에서 제외 — 2026-08-28: 그룹 병합 이후
            // 카드 1개가 여러 실제 예약id를 가질 수 있어, 그룹의 canonical id가 아니라
            // 그룹 내 모든 reservationIds를 펼쳐서 전송해야 한다.
            // 예약정보 수정 모드: 기존 재발행·주문 생성 흐름 대신 edit-order 1회 호출로 저장하고 마이페이지로 돌아간다
            if (data.isEditMode) {
              if (await submitEditOrder()) await goto('/account/rental')
              return
            }
            const checkedItemsState = itemsState.filter(it => !it.deleted && it.checked)
            let checkedIds = checkedItemsState.flatMap(it => it.reservationIds)
            // 판매전용 "단독" 카트(2026-10-01, Stephen 확정): 주문 생성 직후 곧바로 PG 결제 페이지로 이동한다.
            // 대여 상품이 하나라도 섞인 카트(mixed/rental)는 false — 기존 "예약신청 → 전자계약 서명 → 결제" 흐름 그대로.
            const directPay = cartMode === 'purchase'
            // 직접결제는 결제수단 UI(위젯)가 준비돼 있어야 한다 — 예약(hold)을 만들기 전에 먼저 확인(준비 전이면 주문을 만들지 않는다)
            if (directPay && otTotal > 0 && !tossWidgets) {
              csToast.error(payWidgetError || '결제 모듈을 준비 중이에요. 잠시 후 다시 눌러주세요.')
              return
            }

            // ── hold 그룹 — 로컬에서 방식·날짜가 변경됐으면 재발행(reissue)으로 처리
            // promote_draft_reservation이 status='draft'만 지원하므로, hold 상태에서의
            // 방식·날짜 변경은 구 hold 취소 + 신규 hold 생성으로 우회한다(Migration 448).
            const resubmit = splitResubmit(submittedLines, checkedItemsState, resubmitSignature, directPay)
            if (resubmit.blocked) {
              csToast.error(resubmit.blocked === 'composition'
                ? '이미 접수된 신청의 상품 선택·수량은 장바구니에서 바꿀 수 없어요. 처음 신청한 그대로 두거나 상담채팅으로 문의해 주세요.'
                : '이미 접수된 신청의 일정·수령 정보는 장바구니에서 바꿀 수 없어요. 마이페이지의 예약 수정에서 변경해 주세요.')
              return
            }
            // 접수한 판매 직접결제 줄(resave)은 화면 상태가 draft 로 남아 있어도 이미 hold — 승격 없이 저장만 한다
            const checkedHoldItems = [...resubmit.resave, ...resubmit.fresh.filter(it => groupsById.get(it.id)?.status === 'hold')]
            // 재발행 대상이 1개라도 있으면 사전 확인 — 새 예약코드로 바뀜을 안내
            // 직접결제(판매전용 단독)는 이미 hold인 구매 건도 재발행(구 예약 폐기)하지 않고 선택한 수령 방법만 저장한다 — 재발행은 날짜 기반 대여용 경로
            const hasChangedHolds = !directPay && checkedHoldItems.some(it => {
              const sg = groupsById.get(it.id)
              const lp = it.opts.rentalMethod
              return sg && lp && (
                lp !== sg.pickupMethod || it.opts.returnMethod !== sg.returnMethod ||
                it.rentalDate !== sg.startDate || it.returnDate !== sg.endDate
              )
            })
            if (hasChangedHolds) {
              const confirmed = await askReissueConfirm()
              if (!confirmed) return
            }
            for (const it of checkedHoldItems) {
              if (directPay) {
                const pm: DeliveryMethod = it.opts.rentalMethod ?? 'crazydelivery'
                for (const reservationId of it.reservationIds) {
                  const saved = await saveShipmentMethod(reservationId, pm, pm, it.rentalTime, it.returnTime, effectiveForms(it).rental.addr, effectiveForms(it).rental.addrDetail, effectiveForms(it).rental.notes, effectiveForms(it).ret.notes, effectiveForms(it).rental.pickupPointId, effectiveForms(it).rental.pickupPointId, effectiveForms(it).rental.postalCode)
                  if (!saved.success) {
                    csToast.error(saved.errorMessage ?? '수령 방식 저장에 실패했습니다. 방식을 다시 선택해주세요.')
                    return
                  }
                  await saveFrontdoorPassword(reservationId, pm, effectiveForms(it).rental.frontdoor)
                }
                continue
              }
              const serverGroup = groupsById.get(it.id)
              const localPickup = it.opts.rentalMethod
              const localReturn = it.opts.returnMethod
              const changed = serverGroup && localPickup && (
                localPickup !== serverGroup.pickupMethod ||
                localReturn !== serverGroup.returnMethod ||
                it.rentalDate !== serverGroup.startDate ||
                it.returnDate !== serverGroup.endDate
              )
              if (!changed) {
                // 시각만 바꾼 경우는 재발행 없이 저장한다 — 저장하지 않으면 서버가 옛 시각으로 계산·거절한다
                if (serverGroup && localPickup && (it.rentalTime !== (serverGroup.pickupTime ?? '') || it.returnTime !== (serverGroup.returnTime ?? ''))) {
                  for (const reservationId of it.reservationIds) {
                    const saved = await saveShipmentMethod(reservationId, localPickup, localReturn ?? localPickup, it.rentalTime, it.returnTime, effectiveForms(it).rental.addr, effectiveForms(it).rental.addrDetail, effectiveForms(it).rental.notes, effectiveForms(it).ret.notes, effectiveForms(it).rental.pickupPointId, effectiveForms(it).ret.pickupPointId, effectiveForms(it).rental.postalCode)
                    if (!saved.success) {
                      csToast.error(saved.errorMessage ?? '수령·반납 시간 저장에 실패했습니다. 다시 선택해주세요.')
                      return
                    }
                  }
                }
                continue
              }
              csToast.info('예약신청 재발행 중...')
              reloadOnAbort = true
              const newReservationIds: string[] = []
              // 대여 기간 유형 계산 — draft 승격 경로(durationTypeCo, 아래 참고)와 동일한
              // 720분(12시간) 임계값 기준(2026-09-06 QA 지적 수정 — 기존엔 "당일이면 무조건
              // 12h"로 단순화돼 있어 당일이지만 12시간을 초과하는 시간대(예: 09~22시)로
              // 재발행하면 duration_type이 실제와 다르게 저장됐다. 실제 청구액은
              // compute_reservation_line_amount가 duration_type과 무관하게 날짜/시간으로
              // 매번 재계산하므로 영향 없었지만, CMS 계약서 "요금유형" 표기가 어긋날 수
              // 있었다).
              const [reissuePickH, reissuePickM] = (it.rentalTime || '00:00').split(':')
              const [reissueRetH, reissueRetM]   = (it.returnTime || '00:00').split(':')
              const reissueStartMins = parseInt(reissuePickH ?? '0', 10) * 60 + parseInt(reissuePickM ?? '0', 10)
              const reissueEndMins   = parseInt(reissueRetH ?? '0', 10) * 60 + parseInt(reissueRetM ?? '0', 10)
              const reissueSameDayMins = reissueEndMins - reissueStartMins
              const durType = serverGroup?.product?.sale_only
                ? 'purchase'
                : (it.rentalDate === it.returnDate && reissueSameDayMins > 0 && reissueSameDayMins <= 720 ? '12h' : '24h')
              for (const reservationId of it.reservationIds) {
                const reissueRes = await fetch('/api/checkout/reissue-reservation', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    reservationId: Number(reservationId),
                    startDate:     it.rentalDate,
                    endDate:       it.returnDate,
                    pickupMethod:  localPickup,
                    returnMethod:  localReturn ?? null,
                    pickupTime:    it.rentalTime || null,
                    returnTime:    it.returnTime || null,
                    durationType:  durType,
                  }),
                })
                const reissueJson = await reissueRes.json().catch(() => ({ ok: false }))
                const reissueTyped = reissueJson as { ok: boolean; newReservationId?: number; error?: string }
                if (!reissueTyped.ok) {
                  csToast.error(stripServerGuardPrefix(reissueTyped.error) ?? '재발행에 실패했습니다. 다시 시도해주세요.')
                  return
                }
                newReservationIds.push(String(reissueTyped.newReservationId))
              }
              // itemsState의 해당 그룹 reservationIds를 신규 값으로 교체
              itemsState = itemsState.map(s =>
                s.id === it.id ? { ...s, reservationIds: newReservationIds } : s
              )
            }
            // reissue 후 checkedIds 갱신 — 신규 reservationId가 create-order로 전달되어야 함
            checkedIds = itemsState.filter(s => !s.deleted && s.checked).flatMap(s => s.reservationIds)

            // draft 그룹(날짜 없는 임시예약)을 먼저 승격(promote_draft_reservation) — 모두 성공한
            // 뒤 주문연결 진행. 그룹당 1건이 아니라 그룹 내 모든 개별 예약id를 순회하며 그룹의
            // 공유 날짜/방식/기간유형을 각각 적용한다(병합된 그룹이라도 실제 재고배정은 여전히
            // 1예약행=1대 단위로 이뤄져야 하므로).
            const checkedDraftItems = resubmit.fresh.filter(it => groupsById.get(it.id)?.status === 'draft')
            if (checkedDraftItems.length > 0) {
              const nowTimeCo = new Date()
              for (const it of checkedDraftItems) {
                // 2026-09-04: readyToSubmit(methodSelectionValid)이 이미 rentalMethod/
                // returnMethod가 null(최초진입 미선택)이면 CTA 자체를 막으므로 정상 흐름에서는
                // 이 지점에 null이 도달하지 않는다 — 그러나 saveShipmentMethod가 non-null
                // DeliveryMethod를 요구하므로, non-null assertion 대신 실제 런타임 null 체크로
                // 타입을 좁혀 방어한다(요청사항: non-null assertion 사용 금지).
                // T3 (2026-09-27): 판매전용 구매 라인 판별 — 방식/날짜를 자동으로 채운다.
                // 구매 라인은 고객이 수령/반납 방식·날짜를 선택하지 않으므로
                // 'crazydelivery'(편도 택배 고정)와 오늘 날짜를 강제 주입한다.
                const isPurchaseCo = groupsById.get(it.id)?.product?.sale_only === true
                const purchaseDatesCo = isPurchaseCo ? getPurchaseReservationDates(nowTimeCo) : null

                // 수령·반납 방식: 구매는 편도 crazydelivery 고정, 대여는 고객 선택값 사용
                // 판매전용 단독 카트(2026-10-01)는 고객이 고른 수령 방법을 반영(반납은 수령과 동일하게 맞춤), 혼합은 기존 고정
                const purchaseOnlyCo = isPurchaseCo && cartMode === 'purchase'
                const purchasePickupCo = purchaseOnlyCo ? (it.opts.rentalMethod ?? ('crazydelivery' as const)) : ('crazydelivery' as const)
                const pickupMethodCo = isPurchaseCo ? purchasePickupCo : it.opts.rentalMethod
                const returnMethodCo = isPurchaseCo ? purchasePickupCo : it.opts.returnMethod

                // 대여 라인만 null 체크(구매는 위에서 이미 고정)
                if (!isPurchaseCo && (!pickupMethodCo || !returnMethodCo)) {
                  csToast.error('수령·반납 방식을 다시 선택해주세요.')
                  return
                }
                // 리드타임 재검증 — 구매 라인은 오늘 날짜 고정이므로 리드타임 검증을 건너뜀
                if (!isPurchaseCo) {
                  if (!pickupMethodCo) { csToast.error('수령 방식을 다시 선택해주세요.'); return }
                  // 신청 마감(리드타임) 재검증 — 달력·클릭 검증과 같은 공용 함수(KST 기준)
                  if (isPickupDateBlocked(it.rentalDate, leadRuleForMethod(pickupMethodCo), nowTimeCo.getTime())) {
                    csToast.error(leadTimeMessage(leadRuleForMethod(pickupMethodCo)))
                    return
                  }
                  // 시각 규칙 재검증 — 시간 선택 화면에서도 막지만, 시각을 먼저 고른 뒤 시간이 흐르거나 날짜·방식을 바꾼 경우를 신청 직전에 한 번 더 확인
                  if (!isTimeWithinLimits(pickupTimeLimits(pickupMethodCo, it.rentalDate, nowTimeCo.getTime()), it.rentalTime)) {
                    csToast.error('선택할 수 없는 수령 시각입니다. 수령 시각을 다시 선택해주세요.')
                    return
                  }
                  // 수령이 배송(is_delivery_type)이면 반납 시각은 표준값(24:00)으로 저장되므로 방식별 반납 시각 범위(퀵 09:00~09:30 등)를 적용하지 않는다
                  if (returnMethodCo && !isDeliveryTypeMethod(pickupMethodCo) && !isTimeWithinLimits(returnTimeLimits(returnMethodCo, it.returnDate, it.rentalDate, it.rentalTime), it.returnTime)) {
                    csToast.error('선택할 수 없는 반납 시각입니다. 반납 시각을 다시 선택해주세요.')
                    return
                  }
                }
                // 대여 기간 유형 계산(그룹 공유값, products/[id]/+page.svelte L320-322와 동일 판정 기준)
                // 판매전용(sale_only) 상품은 "구매" 건으로 구별한다(Migration #416).
                const isSameDayRentalCo = it.rentalDate === it.returnDate
                const [rhStr, rmStr] = (it.rentalTime || '00:00').split(':')
                const [etStr, emStr] = (it.returnTime || '00:00').split(':')
                const startMinsCo = parseInt(rhStr ?? '0', 10) * 60 + parseInt(rmStr ?? '0', 10)
                const endMinsCo   = parseInt(etStr ?? '0', 10) * 60 + parseInt(emStr ?? '0', 10)
                const sameDayMinsCo   = endMinsCo - startMinsCo
                const durationTypeCo  = isPurchaseCo
                  ? 'purchase'
                  : (isSameDayRentalCo && sameDayMinsCo > 0 && sameDayMinsCo <= 720 ? '12h' : '24h')

                // RPC 자체가 실패(함수 없음·네트워크 등)하면 data가 null이 되어 promoteRow도
                // undefined가 되므로, error를 확인하지 않으면 실제 재고와 무관하게 "재고가 없습니다"
                // 기본 문구로 진짜 원인(RPC 실패)이 가려진다 — promote_draft_reservation이 production
                // 에서 통째로 누락돼 있던 결함이 이 패턴 때문에 재고 문제로 오인됐었다(QA 발견, 2026-09-01).
                type PromoteRpcFn = (name: string, args: Record<string, unknown>) => Promise<{
                  data: Array<{ success: boolean; reservation_id: number | null; error_message: string | null }> | null;
                  error: { message?: string } | null;
                }>
                type DurationRpcFnCo = (name: string, args: Record<string, unknown>) => Promise<{ error: { message?: string } | null }>

                // 그룹 내 모든 개별 예약id에 각각 승격/방식/기간을 적용
                for (const reservationId of it.reservationIds) {
                  // p_pickup_method/p_return_method(2026-09-12, 휴무일 포함 배송 연장 요금
                  // 로직) — 서버가 재고 가용성 체크 이전에 휴무일 자동연장을 계산할 수
                  // 있도록 방식을 함께 전달한다. is_courier_dependent가 아닌 방식이면
                  // 서버 쪽에서 자연히 0 연장으로 처리되어 기존 동작과 동일.
                  // T3 (2026-09-27): 구매 라인은 purchaseDatesCo(오늘 날짜) 사용,
                  // 대여 라인은 고객이 선택한 it.rentalDate/it.returnDate 유지(F2 회귀 방지).
                  const startDateCo = purchaseDatesCo ? purchaseDatesCo.startDate : it.rentalDate
                  const endDateCo   = purchaseDatesCo ? purchaseDatesCo.endDate   : it.returnDate
                  reloadOnAbort = true
                  const { data: promoteRows, error: promoteError } = await (supabase.rpc as unknown as PromoteRpcFn)('promote_draft_reservation', {
                    p_reservation_id: Number(reservationId),
                    p_start_date:     startDateCo,
                    p_end_date:       endDateCo,
                    p_pickup_method:  pickupMethodCo,
                    p_return_method:  returnMethodCo,
                  })
                  const promoteRow = promoteRows?.[0]
                  if (!promoteRow?.success) {
                    csToast.error(stripServerGuardPrefix(promoteRow?.error_message) ?? promoteError?.message ?? '해당 기간에 예약 가능한 재고가 없습니다.')
                    return
                  }
                  // 수령·반납 방식 저장 (기존 saveShipmentMethod 재사용) + 수령 주소 스냅샷(Migration 434)
                  // + 방문지점(Migration 479) — rentalForm/returnForm 각 leg의 pickupPointId 그대로 전달
                  // T4 타입 narrowing: L2402 null 가드(대여 null → early return) + L2408 단일방어를 통과했으므로
                  // 이 지점에서 두 값은 반드시 non-null. ?? 폴백은 런타임에서 절대 발동하지 않으나
                  // TypeScript 제어흐름 분석이 ternary 이후의 narrowing을 추적하지 못해 필요하다.
                  const pickupMethodSafe: DeliveryMethod = pickupMethodCo ?? 'crazydelivery'
                  const returnMethodSafe: DeliveryMethod = returnMethodCo ?? 'crazydelivery'
                  const shipmentResultCo = await saveShipmentMethod(reservationId, pickupMethodSafe, returnMethodSafe, it.rentalTime, it.returnTime, effectiveForms(it).rental.addr, effectiveForms(it).rental.addrDetail, effectiveForms(it).rental.notes, effectiveForms(it).ret.notes, effectiveForms(it).rental.pickupPointId, effectiveForms(it).ret.pickupPointId, effectiveForms(it).rental.postalCode)
                  if (!shipmentResultCo.success) {
                    csToast.error(shipmentResultCo.errorMessage ?? '수령/반납 방식 저장에 실패했습니다. 방식을 다시 선택해주세요.')
                    return
                  }
                  await saveFrontdoorPassword(reservationId, pickupMethodSafe, effectiveForms(it).rental.frontdoor)
                  await saveReturnAddress(reservationId, returnMethodSafe, effectiveForms(it).ret.addr, effectiveForms(it).ret.addrDetail, effectiveForms(it).ret.postalCode)
                  const { error: durationErrorCo } = await (supabase.rpc as unknown as DurationRpcFnCo)('set_reservation_duration', {
                    p_reservation_id: Number(reservationId),
                    p_duration_type:  durationTypeCo,
                  })
                  if (durationErrorCo) {
                    // 대여기간유형 저장 실패는 결제·재고 확정을 막을 정도로 치명적이지 않으므로
                    // 체크아웃은 계속 진행하되, 완전 무음 처리 대신 비차단 경고로 알린다(QA 발견, 2026-09-01).
                    csToast.error('대여기간유형 저장에 실패했습니다. CMS에 문의해주세요.')
                  }
                }
              }
            }
            // 신청(hold) 시점 주문(orders/order_items) 연결 — 한 번에 신청한 장비 전체(방금 승격된 것 + 이미
            // hold였던 체크 항목)를 하나의 예약(예약번호 1개)으로 묶는다. 접수안내도 서버가 이 연결 뒤에 1회 보낸다.
            // 연결에 실패하면 번호가 장비별로 남으므로 신청완료로 넘어가지 않는다.
            // 2026-08-24: 장바구니에서 고른 쿠폰/포인트도 함께 저장(Migration 340,
            // orders.selected_coupon_id/selected_points) — 계약서명 페이지(/contract/[token])
            // 진입 시 이 값을 다시 읽어 자동으로 미리 선택된 상태로 보여준다.
            // 2026-10-01(쿠폰 다중 선택): 단일값 대신 선택한 쿠폰 전체를 배열로 전송
            const selectedCouponIds = [...otSelectedCouponIds]
            reloadOnAbort = true
            const createOrderRes = await fetch('/api/reservations/create-order', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                reservationIds: checkedIds,
                couponIds:      selectedCouponIds,
                points:         otPointsUsed,
                // 배송비는 보내지 않는다 — 서버가 저장된 방식·설정으로 계산한다
              }),
            }).catch((e) => { console.error('[cart] create-order 실패:', e); return null })

            // 2026-08-21(TASK.md "예약 결제·계약서명 순서 재설계" Phase B): 결제(mock) 트리거를
            // 이 시점(1단계 체크아웃)에서 완전히 제거했다 — GATE B 승인(Q1~Q6)에 따라 결제(mock)
            // 는 계약서명 완료 시점(3단계, /api/contracts/[token]/pay-mock)으로 이동했다(Phase C).
            // 1단계 완료 시점에는 payment_confirmed_at이 항상 NULL로 남고 status는 hold 그대로
            // 유지된다 — 여기서는 "예약신청 완료"만 안내하고 confirm-mock을 호출하지 않는다.
            if (!createOrderRes) {
              csToast.error('예약 처리 중 오류가 발생했습니다.')
              return
            }
            // 서버가 24h 요금 미등록 상품을 거부한 경우(PRICE_UNSET) — 신청완료로 넘어가지 않는다
            if (createOrderRes.status === 400) {
              const rejected = await createOrderRes.clone().json().catch(() => null) as { code?: string; error?: string } | null
              if (rejected?.code === 'PRICE_UNSET') {
                csToast.error(rejected.error ?? '요금이 등록되지 않은 상품이 있어 예약을 신청할 수 없습니다.')
                return
              }
              if (rejected?.code === 'COUPON_STACKING_NOT_ALLOWED') {
                csToast.error(rejected.error ?? '함께 사용할 수 없는 쿠폰이 포함되어 있습니다.')
                return
              }
              if (rejected?.code === 'COUPON_REVOKED') {
                // 회수된 쿠폰은 목록에서 사라져 직접 해제할 수 없다 — 선택을 비우고 다시 확인하게 한다
                otSelectedCouponIds = new Set()
                csToast.error(rejected.error ?? '회수된 쿠폰이 포함되어 있습니다.')
                return
              }
              if (rejected?.code === 'OPTION_DELIVERY_DISABLED') {
                csToast.error(rejected.error ?? '배송 대여가 불가능한 옵션상품이 포함되어 있어 배송 방식으로 신청할 수 없습니다.')
                return
              }
              if (rejected?.code === 'INVALID_TIME' || rejected?.code === 'ZERO_RENTAL_FEE'
                || rejected?.code === 'ORDER_ALREADY_SUBMITTED' || rejected?.code === 'DELIVERY_FEE_FAILED'
                || rejected?.code === 'PRICE_BLOCKED' || rejected?.code === 'OPTION_REQUIRED'
                || rejected?.code === 'OPTION_SINGLE_SELECT' || rejected?.code === 'OPTION_QTY_LIMIT') {
                csToast.error(rejected.error ?? '예약을 신청할 수 없습니다.')
                return
              }
            }
            if (!createOrderRes.ok) {
              const failed = await createOrderRes.clone().json().catch(() => null) as { code?: string; error?: string } | null
              csToast.error(failed?.code && failed.error ? failed.error : '예약 신청을 마치지 못했어요. 다시 신청해 주세요.')
              return
            }
            // 접수가 끝났다 — 이후 중단(쿠폰 재확인·결제)은 화면의 줄을 그대로 두고 다시 누르게 한다
            reloadOnAbort = false
            rememberSubmitted(submittedLines, itemsState.filter(s => !s.deleted && s.checked), resubmitSignature)
            // 서버가 사전검증에서 조건 미충족 쿠폰을 제외하고 주문을 다시 계산한 경우 — 화면에 보여준 금액과
            // 주문 금액이 달라지므로 신청완료로 넘어가지 않고 선택을 갱신해 다시 확인하게 한다.
            if (createOrderRes.ok) {
              const created = await createOrderRes.clone().json().catch(() => null) as { droppedCoupons?: Array<{ userCouponId: string }> } | null
              const dropped = created?.droppedCoupons ?? []
              if (dropped.length > 0) {
                otSelectedCouponIds = new Set([...otSelectedCouponIds].filter((id) => !dropped.some((d) => d.userCouponId === id)))
                csToast.warning(`사용 조건에 맞지 않는 쿠폰 ${dropped.length}장이 제외됐어요. 금액을 확인하고 다시 신청해 주세요.`)
                return
              }
            }
            // 주문(예약신청)이 접수됐으므로 임시 보관한 대여예약옵션은 지운다
            if (createOrderRes.ok) clearRentalDraft()
            // 판매전용 단독 → 곧바로 PG 결제(주문 생성이 실패했으면 진행하지 않고 안내)
            if (directPay) {
              const created = createOrderRes.ok
                ? await createOrderRes.clone().json().catch(() => null) as { orderId?: number | null } | null
                : null
              if (!created?.orderId) {
                csToast.error('주문 생성 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.')
                return
              }
              // 서버가 저장한 최종 결제금액·주문명을 받아 화면 합계와 대조(이탈 30분 마감도 이때 시작)
              const startRes = await fetch('/api/checkout/pay-start', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ orderId: created.orderId }),
              }).catch(() => null)
              const start = startRes?.ok
                ? await startRes.json().catch(() => null) as { ok?: boolean; finalAmount?: number; orderName?: string; customerName?: string | null; customerEmail?: string | null } | null
                : null
              if (!start?.ok || typeof start.finalAmount !== 'number') {
                const failBody = startRes && !startRes.ok ? await startRes.clone().json().catch(() => null) as { error?: string; code?: string } | null : null
                csToast.error(failBody?.code === 'PAY_WINDOW_CLOSING' ? (failBody.error ?? '결제 가능 시간이 거의 끝났어요.') : '결제 정보를 확인하지 못했어요. 잠시 후 다시 시도해 주세요.')
                return
              }
              if (start.finalAmount === 0) {
                // 쿠폰·포인트로 전액 무료 — 결제창 없이 바로 확정 후 기존 완료 화면으로
                const freeRes = await fetch('/api/checkout/pay-free', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ orderId: created.orderId }),
                }).catch(() => null)
                const free = await freeRes?.json().catch(() => null) as { ok?: boolean; successQuery?: string; couponError?: string | null; code?: string; error?: string } | null | undefined
                if (!freeRes?.ok || !free?.ok || !free.successQuery) {
                  const consumeRejected = free?.code === 'COUPON_REJECTED' || free?.code === 'POINTS_REJECTED'
                  csToast.error((consumeRejected && free?.error) || '주문 확정 중 오류가 발생했어요. 잠시 후 다시 시도해 주세요.')
                  return
                }
                if (free.couponError) csToast.warning('쿠폰이 적용되지 않았어요. 고객센터로 문의해 주세요.')
                await goto(`/payment/success/dev?${free.successQuery}`)
                return
              }
              if (start.finalAmount !== otTotal) {
                // 화면 합계와 서버 저장 금액이 다르면 결제창을 열지 않는다 — 위젯 금액을 서버값으로 맞추고 다시 확인하게 한다
                await tossWidgets?.setAmount({ currency: 'KRW', value: start.finalAmount }).catch(() => {})
                csToast.warning(`결제 금액이 ${fmtKrw(start.finalAmount)}원으로 확정됐어요. 금액을 확인하고 다시 눌러주세요.`)
                return
              }
              if (!tossWidgets) {
                csToast.error('결제 모듈을 준비 중이에요. 잠시 후 다시 눌러주세요.')
                return
              }
              const origin = window.location.origin
              try {
                await tossWidgets.requestPayment({
                  orderId: `CSHOT-${Date.now()}`,
                  orderName: start.orderName ?? '크레이지샷 상품 구매',
                  successUrl: `${origin}/checkout/pay/${created.orderId}/result`,
                  failUrl: `${origin}/cart?payStatus=fail`,
                  customerName: start.customerName ?? undefined,
                  customerEmail: start.customerEmail ?? undefined,
                })
              } catch (payErr) {
                // 약관 미동의·결제창 닫기 등 Toss가 결제창을 열기 전/직후 거부한 경우 — 네트워크 오류로 오인되지 않게 사유를 그대로 안내
                const code = (payErr as { code?: string } | null)?.code
                const msg = (payErr as { message?: string } | null)?.message
                csToast.error(code === 'USER_CANCEL' || code === 'PAY_PROCESS_CANCELED'
                  ? '결제를 취소하셨어요. 다시 결제하려면 [결제하기]를 눌러주세요.'
                  : (msg ?? '결제창을 열지 못했어요. 결제 방법과 약관 동의를 확인해 주세요.'))
              }
              // 정상이면 requestPayment()는 Toss 결제창으로 이동하므로 이후 코드는 실행되지 않는다
              return
            }
            const nowDt = new Date()
            const padN = (n: number) => String(n).padStart(2, '0')
            const confirmedAt = `${nowDt.getFullYear()}.${padN(nowDt.getMonth()+1)}.${padN(nowDt.getDate())}·${padN(nowDt.getHours())}:${padN(nowDt.getMinutes())}`
            const activeItems = checkedItemsState
              .map((it) => {
                const line = groupsById.get(it.id)
                return {
                  name: line?.product?.name ?? '촬영 장비',
                  code: '',
                  startDate: it.rentalDate,
                  endDate: it.returnDate,
                  pickupMethod: deliveryLabelOrRaw(it.opts.rentalMethod),
                  returnMethod: deliveryLabelOrRaw(it.opts.returnMethod),
                  price: itemRentalFee(line, it) * Math.max(line?.qty ?? 1, 1),
                  options: (line?.options ?? []).map(o => ({
                    name: o.name,
                    qty: o.qty,
                    price: itemOptionFee(line, it, o),
                  })),
                }
              })
            // 신청완료 화면(/payment/success/dev)은 이제 "결제완료"가 아니라 "예약신청 완료"
            // 안내로 통일 사용 — 실제 소진(use_coupon/use_points)은 여전히 3단계(계약서명)에서만
            // 일어나지만, 쿠폰/포인트 "선택" UI는 2026-08-24(Stephen 재확정)에 장바구니로
            // 복원되어 otTotal(=amount) 계산에 이미 반영되고 있다(위 otCouponDiscount·
            // otPointsUsed 참고) — "이 시점엔 항상 미적용(0)"이라는 과거 서술은 그 복원 이후
            // 갱신되지 않은 stale 코멘트였다(2026-09-09 발견·수정). amount는 이미 이 두 값을
            // 차감한 결과인데 정작 couponDiscount/pointsUsed 파라미터를 보내지 않아, 신청완료
            // 화면에 "대여요금+배송료 ≠ 결제예정금액"인 이유가 전혀 표시되지 않는 표시 결함으로
            // 이어졌다 — paymentMethod는 여전히 3단계 이후에나 확정되는 값이라 미포함 유지.
            const params = new URLSearchParams({
              items:              JSON.stringify(activeItems),
              amount:             String(otTotal),
              subtotal:           String(otSubtotal),
              membershipDiscount: String(otMembershipDiscount),
              couponDiscount:     String(otCouponDiscount),
              deliveryFee:        String(otDeliveryFee),
              holidayExtraFee:    String(otHolidayExtraFee),
              vat:                String(otVat),
              pointsUsed:         String(otPointsUsed),
              confirmedAt,
            })
            await goto(`/payment/success/dev?${params.toString()}`)
          } catch {
            csToast.error('네트워크 오류가 발생했습니다.')
          } finally {
            // 접수 전에 중단됐으면 임시예약이 이미 신청대기로 바뀌었을 수 있다 — 서버 상태로 다시 읽어야 다시 신청할 수 있다
            if (reloadOnAbort) await invalidateAll()
            isConfirming = false
          }
        }}
      >
        {isConfirming ? '처리 중...' : confirmLabel}
      </button>
    </div>
  </footer>

  <!-- 이용안내 모달 — footer(transform 적용 조상) 밖에 형제로 배치(ui-mobile.md
       "CSS transform + position:fixed 충돌" 원칙 — transform 조상 안에 두면 뷰포트
       기준 배치가 깨짐) -->
  {#if showGuideModal}
    <div class="guide-modal-overlay" role="dialog" aria-modal="true" aria-label="대여·예약 이용안내" onclick={() => (showGuideModal = false)}>
      <div class="guide-modal" onclick={(e) => e.stopPropagation()}>
        <div class="guide-modal-header">
          <span class="guide-modal-title">대여·예약 이용안내</span>
          <button type="button" class="guide-modal-close" onclick={() => (showGuideModal = false)} aria-label="닫기">✕</button>
        </div>
        <div class="guide-modal-body" class:fade-bottom={guideFadeBottom} bind:this={guideBodyEl} onscroll={updateGuideFade}>
          {#if sd.rentalGuideText}
            <p class="guide-modal-text">{sd.rentalGuideText}</p>
          {:else}
            <p class="guide-modal-empty">등록된 이용안내가 없습니다.</p>
          {/if}

          {#if consentItems.length > 0}
            <div class="consent-list">
              <label class="consent-item-row consent-all-row">
                <button
                  type="button"
                  class="checkbox-btn checkbox-btn-terms consent-item-checkbox"
                  class:checked={allConsentChecked}
                  onclick={toggleAllConsentItems}
                  aria-label="필수 동의 사항 전체 선택"
                >
                  <CheckIcon checked={allConsentChecked} />
                </button>
                <span class="consent-list-title">필수 동의 사항 — 전부 체크해야 예약신청이 가능합니다.</span>
              </label>
              {#each consentItems as item (item.id)}
                <label class="consent-item-row">
                  <button
                    type="button"
                    class="checkbox-btn checkbox-btn-terms consent-item-checkbox"
                    class:checked={consentChecked[item.id]}
                    onclick={() => toggleConsentItem(item.id)}
                    aria-label={item.content}
                  >
                    <CheckIcon checked={consentChecked[item.id]} />
                  </button>
                  <span class="consent-item-text" class:consent-item-text--checked={consentChecked[item.id]}>{item.content}</span>
                </label>
              {/each}
            </div>
          {/if}
        </div>
      </div>
    </div>
  {/if}

  <!-- 쿠폰끼리 중복 불가 안내 — 재발행 확인과 같은 .confirm-toast 패턴(footer transform 조상 밖 형제 배치) -->
  {#if stackNotice}
    <button type="button" class="toast-backdrop" onclick={() => (stackNotice = null)} aria-label="닫기"></button>
    <div class="confirm-toast" role="alertdialog" aria-modal="true" aria-label="쿠폰 중복 사용 불가 안내">
      <p class="confirm-toast-msg">'{stackNotice.conflictLabel}' 쿠폰은 다른 쿠폰과 함께 사용할 수 없어요.<br>기존에 선택한 쿠폰을 해제하고 이 쿠폰만 적용할까요?</p>
      <div class="confirm-toast-actions">
        <button type="button" class="toast-btn toast-btn-cancel" onclick={() => (stackNotice = null)}>취소</button>
        <button type="button" class="toast-btn toast-btn-confirm" onclick={() => {
          if (stackNotice) {
            const target = sdCoupons.find((x) => x.id === stackNotice!.couponId)
            otSelectedCouponIds = new Set([stackNotice.couponId])
            if (target?.coupons?.allow_with_points === false) otPointsUsed = 0
          }
          stackNotice = null
        }}>이 쿠폰만 적용</button>
      </div>
    </div>
  {/if}

  <!-- hold 재발행 확인 — 이용안내 모달과 동일하게 footer(transform 조상) 밖 형제로 배치
       (ui-mobile.md "CSS transform + position:fixed 충돌" 원칙), account/rental/+page.svelte
       예약취소 확인 오버레이와 동일한 .confirm-toast/.toast-backdrop 패턴 재사용 -->
  {#if reissueConfirmVisible}
    <button type="button" class="toast-backdrop" onclick={() => resolveReissueConfirm(false)} aria-label="닫기"></button>
    <div class="confirm-toast" role="alertdialog" aria-modal="true" aria-label="예약신청 재발행 확인">
      <p class="confirm-toast-msg">대여예약신청이 재발행됩니다.<br>변경된 날짜·방식으로 새 예약코드가 발행되고 기존 예약코드는 폐기됩니다.<br>계속 진행하시겠습니까?</p>
      <div class="confirm-toast-actions">
        <button type="button" class="toast-btn toast-btn-cancel" onclick={() => resolveReissueConfirm(false)}>아니요</button>
        <button type="button" class="toast-btn toast-btn-confirm" onclick={() => resolveReissueConfirm(true)}>계속할게요</button>
      </div>
    </div>
  {/if}

</div>

<!-- ═══════════════════════ SNIPPET COMPONENTS ═══════════════════════ -->

{#snippet OrderCard(item: CartItemUiState, line: CartLineGroup | undefined)}
  {#if !item.deleted}
    {@const pd = itemPriceDisplay(line)}
    <div class="order-card" class:selected={item.checked}>
      <div class="order-card-inner">
        <!-- Check & Delete -->
        <div class="card-top-row">
          <!-- 2026-09-16(Stephen 지시) — 사각형 체크박스(checkbox-svg)를 PC .item-card-check와
               동일한 곡선(스우시) 체크 아이콘·색상 로직(checkbox-btn-terms — 미선택
               --cs-purple-op10 / 선택 --cs-purple, CSS color 전환)으로 통일. 마크업이
               상태별 분기(if/else) 없이 단일 path + currentColor로 단순해짐. 크기는 PC
               (18×12px)의 110%(19.8×13.2px)로 아래 .card-top-row .checkbox-btn-terms svg에서
               지정 — 모바일 전용 카드(OrderCard, PC에는 노출 안 됨)라 별도 미디어쿼리 불필요. -->
          <button class="checkbox-btn checkbox-btn-terms" class:checked={item.checked} onclick={() => updateItem(item.id, { checked: !item.checked })} aria-label="선택">
            <CheckIcon checked={item.checked} />
          </button>
          <button class="delete-btn" onclick={() => removeItem(item)} aria-label="삭제">
            <svg width="14" height="14" viewBox="0 0 17 17" fill="none">
              <path d="M15.5 1.5L8.5 8.5M8.5 8.5L1.5 15.5M8.5 8.5L15.5 15.5M8.5 8.5L1.5 1.5" stroke="var(--cs-text-light)" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5"/>
            </svg>
          </button>
        </div>

        <!-- Product Row -->
        <div class="product-row">
          <div class="product-img">
            <img src={line?.product?.image_urls?.[0] ?? 'https://picsum.photos/seed/cam/150/150'} alt={line?.product?.name ?? '상품'} width="150" height="150"/>
          </div>
          <div class="product-info-group">
          <div class="product-meta">
            <p class="product-name">{line?.product?.name ?? '상품'}</p>
            <!-- 2026-08-18: 비활성 상태로 숨김(삭제 아님) — 개별 상품카드에서 대여기간
                 변경 시 장바구니 합계·체크아웃 금액(itemCardRate)에 영향을 주는 기능이나,
                 현재 "대여예약옵션" 통합 편집기가 이 설정을 아직 포괄하지 않아 개별 변경
                 경로를 임시로 막아둠. 추후 대여예약옵션 쪽에 편입되면 재활성 고려 -->
            <div class="dur-tabs dur-tabs-disabled" role="group" aria-label="대여 기간 유형" aria-hidden="true">
              {#each DUR_TYPES as d}
                <button
                  class="dur-tab"
                  class:dur-tab-active={item.durType === d}
                  disabled
                  aria-pressed={item.durType === d}
                >{DUR_LABELS[d]}</button>
              {/each}
            </div>
            <div class="dual-price-row">
              {#if pd.kind === 'purchase'}
                <div class="price-unit">
                  <span class="price-unit-label">Price</span>
                  <span class="price-amount">{fmtKrw(pd.price * (line?.qty ?? 1))}</span>
                  <span class="price-currency">원</span>
                </div>
              {:else if pd.kind === 'mode'}
                <div class="price-unit">
                  <span class="price-amount">{pd.label}</span>
                </div>
              {:else if pd.kind === 'blank'}
              {:else if pd.day === null}
                <div class="price-unit">
                  <span class="price-amount">요금 미정</span>
                </div>
              {:else}
                <div class="price-unit">
                  <span class="price-unit-label">Day</span>
                  <span class="price-amount">{fmtKrw(pd.day * (line?.qty ?? 1))}</span>
                  <span class="price-currency">원</span>
                </div>
                {#if pd.half !== null}
                  <span class="price-sep">/</span>
                  <div class="price-unit">
                    <span class="price-unit-label">12H</span>
                    <span class="price-amount">{fmtKrw(pd.half * (line?.qty ?? 1))}</span>
                    <span class="price-currency">원</span>
                  </div>
                {/if}
              {/if}
            </div>
          </div>
          <div class="qty-wrap">
            <div class="qty-ctrl qty-ctrl--optstyle" role="group" aria-label="수량">
              <button class="qty-arrow qty-arrow--optstyle" onclick={() => decrementGroupQty(line)} disabled={pendingQtyKey === item.id} aria-label="수량 감소">−</button>
              <span class="qty-num qty-num--optstyle">{line?.qty ?? 1}</span>
              <button class="qty-arrow qty-arrow--optstyle" onclick={() => incrementGroupQty(line)} disabled={pendingQtyKey === item.id || (line?.qty ?? 0) >= stockCapFor(resolveParentProductId(line?.product))} aria-label="수량 증가">+</button>
            </div>
          </div>
          </div>
        </div>

        <!-- 옵션상품 — 본상품 카드와 동일한 형태의 하위 카드로 표시 -->
        {#if line?.options?.length}
          <div class="option-subcard-list">
            {#each line.options as opt}
              <div class="option-subcard">
                {#if !opt.isRequired}
                  <button class="delete-btn opt-delete-btn" onclick={() => removeOption(item.id, line, opt.optionProductId)} disabled={pendingOptionKey !== null} aria-label="옵션 삭제">
                  <svg width="11" height="11" viewBox="0 0 17 17" fill="none" aria-hidden="true">
                    <path d="M15.5 1.5L8.5 8.5M8.5 8.5L1.5 15.5M8.5 8.5L15.5 15.5M8.5 8.5L1.5 1.5" stroke="var(--cs-text-light)" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5"/>
                  </svg>
                </button>
                {/if}
                <svg class="option-subcard-connector" aria-hidden="true" width="17.5" height="17.5" viewBox="0 0 25 25" fill="none" xmlns="http://www.w3.org/2000/svg">
                  <path d="M1.50404 1.5C1.50404 1.5 1.49303 5.60062 1.50738 12.8098C1.52173 20.0189 7 23.5 11.5 23.5C16 23.5 23.5 23.5 23.5 23.5" stroke="var(--cs-text-light)" stroke-width="3" stroke-linecap="round"/>
                </svg>
                <div class="option-subcard-img">
                  {#if opt.imageUrl}
                    <img src={opt.imageUrl} alt={opt.name} loading="lazy" />
                  {/if}
                </div>
                <div class="option-subcard-info">
                  <div class="option-label-row">
                    <p class="option-subcard-name">{opt.name}</p>
                    {#if opt.isRequired || opt.minSelectRequired || opt.deliveryRentalDisabled}
                      <div class="option-badges">
                        {#if opt.isRequired}<span class="opt-badge opt-badge--required">필수</span>{/if}
                        {#if opt.minSelectRequired}<span class="opt-badge opt-badge--min-select">최소 1개 선택</span>{/if}
                        {#if opt.deliveryRentalDisabled}<span class="opt-badge opt-badge--no-delivery">배송대여 불가</span>{/if}
                      </div>
                    {/if}
                  </div>
                  <div class="option-subcard-bottom">
                    {#if opt.isFree}
                      <div class="dual-price-row dual-price-row--opt">
                        <div class="price-unit">
                          <span class="price-amount">무료제공</span>
                        </div>
                      </div>
                    {:else}
                    <div class="dual-price-row dual-price-row--opt">
                      <div class="price-unit">
                        <span class="price-unit-label">Day</span>
                        <span class="price-amount">{fmtKrw(opt.unitPrice * opt.qty)}</span>
                        <span class="price-currency">원</span>
                      </div>
                      <div class="price-unit-group">
                        <span class="price-sep">/</span>
                        <div class="price-unit">
                          <span class="price-unit-label">12H</span>
                          <span class="price-amount">{fmtKrw((opt.unitPrice12h ?? opt.unitPrice) * opt.qty)}</span>
                          <span class="price-currency">원</span>
                        </div>
                      </div>
                    </div>
                    {/if}
                    <div class="opt-qty-ctrl">
                      <button class="opt-qty-arrow" onclick={() => updateOptionQty(item.id, line, opt.optionProductId, opt.qty - 1)} disabled={opt.qty <= 1 || opt.qtyFollowsMain || pendingOptionKey === `${item.id}:${opt.optionProductId}`} aria-label="옵션 수량 감소">−</button>
                      <span class="opt-qty-num">{opt.qty}</span>
                      <button class="opt-qty-arrow" onclick={() => updateOptionQty(item.id, line, opt.optionProductId, opt.qty + 1)} disabled={opt.qtyFollowsMain || pendingOptionKey === `${item.id}:${opt.optionProductId}` || opt.qty >= stockCapFor(opt.optionProductId) || (opt.limitToMainQty && opt.qty >= (line?.qty ?? 1))} aria-label="옵션 수량 증가">+</button>
                    </div>
                  </div>
                  <BundleComponentToggle
                    iconOnly
                    components={data.optionBundleComponents?.[opt.optionProductId ?? ''] ?? []}
                    open={openBundleOptions[`${item.id}:${opt.optionProductId}`] ?? false}
                    ontoggle={() => { const k = `${item.id}:${opt.optionProductId}`; openBundleOptions[k] = !openBundleOptions[k]; }}
                  />
                </div>
              </div>
            {/each}
          </div>
        {/if}

      </div>
    </div>
  {/if}
{/snippet}

{#snippet ItemListCard(item: CartItemUiState, line: CartLineGroup | undefined)}
  {@const pd = itemPriceDisplay(line)}
  <div class="item-card" class:selected={item.checked} role="listitem">
    <div class="item-card-topbar">
      <button class="item-card-check checkbox-btn-terms" class:checked={item.checked} onclick={() => updateItem(item.id, { checked: !item.checked })} aria-label="선택">
        <CheckIcon checked={item.checked} />
      </button>
      <button class="delete-btn item-card-delete" onclick={() => removeItem(item)} aria-label="삭제">
        <svg width="14" height="14" viewBox="0 0 17 17" fill="none">
          <path d="M15.5 1.5L8.5 8.5M8.5 8.5L1.5 15.5M8.5 8.5L15.5 15.5M8.5 8.5L1.5 1.5" stroke="var(--cs-text-light)" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5"/>
        </svg>
      </button>
    </div>
    <div class="item-card-body">
      <div class="item-card-top-row">
        <button
          class="item-thumb-wrap"
          onclick={() => updateItem(item.id, { checked: !item.checked })}
          aria-pressed={item.checked}
          aria-label={`${line?.product?.name ?? '상품'} 결제 포함 선택`}
          style="background:none;border:none;padding:0;cursor:pointer;"
        >
          <img src={line?.product?.image_urls?.[0] ?? 'https://picsum.photos/seed/cam/150/150'} alt={line?.product?.name ?? '상품'} class="item-thumb" width="108" height="108" loading="lazy"/>
        </button>
        <div class="item-info">
          <p class="item-name">{line?.product?.name ?? '상품'}</p>
          <div class="item-info-top">
            <div class="dual-price-row">
              {#if pd.kind === 'purchase'}
                <div class="price-unit">
                  <span class="price-unit-label">Price</span>
                  <span class="price-amount">{fmtKrw(pd.price * (line?.qty ?? 1))}</span>
                  <span class="price-currency">원</span>
                </div>
              {:else if pd.kind === 'mode'}
                <div class="price-unit">
                  <span class="price-amount">{pd.label}</span>
                </div>
              {:else if pd.kind === 'blank'}
              {:else if pd.day === null}
                <div class="price-unit">
                  <span class="price-amount">요금 미정</span>
                </div>
              {:else}
                <div class="price-unit">
                  <span class="price-unit-label">Day</span>
                  <span class="price-amount">{fmtKrw(pd.day * (line?.qty ?? 1))}</span>
                  <span class="price-currency">원</span>
                </div>
                {#if pd.half !== null}
                  <span class="price-sep">/</span>
                  <div class="price-unit">
                    <span class="price-unit-label">12H</span>
                    <span class="price-amount">{fmtKrw(pd.half * (line?.qty ?? 1))}</span>
                    <span class="price-currency">원</span>
                  </div>
                {/if}
              {/if}
            </div>
          </div>
          <div class="qty-wrap qty-wrap--sm">
            <div class="qty-ctrl qty-ctrl--optstyle" role="group" aria-label="수량">
              <button class="qty-arrow qty-arrow--optstyle" onclick={(e) => { e.stopPropagation(); decrementGroupQty(line) }} disabled={pendingQtyKey === item.id} aria-label="수량 감소">−</button>
              <span class="qty-num qty-num--optstyle">{line?.qty ?? 1}</span>
              <button class="qty-arrow qty-arrow--optstyle" onclick={(e) => { e.stopPropagation(); incrementGroupQty(line) }} disabled={pendingQtyKey === item.id || (line?.qty ?? 0) >= stockCapFor(resolveParentProductId(line?.product))} aria-label="수량 증가">+</button>
            </div>
          </div>
        </div>
      </div>
      {#if line?.options?.length}
        <div class="option-subcard-list option-subcard-list--compact">
          {#each line.options as opt}
            <div class="option-subcard option-subcard--compact">
              {#if !opt.isRequired}
                <button class="delete-btn opt-delete-btn" onclick={(e) => { e.stopPropagation(); removeOption(item.id, line, opt.optionProductId) }} disabled={pendingOptionKey !== null} aria-label="옵션 삭제">
                  <svg width="11" height="11" viewBox="0 0 17 17" fill="none" aria-hidden="true">
                    <path d="M15.5 1.5L8.5 8.5M8.5 8.5L1.5 15.5M8.5 8.5L15.5 15.5M8.5 8.5L1.5 1.5" stroke="var(--cs-text-light)" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5"/>
                  </svg>
                </button>
              {/if}
              <svg class="option-subcard-connector" aria-hidden="true" width="18" height="18" viewBox="0 0 25 25" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M1.50404 1.5C1.50404 1.5 1.49303 5.60062 1.50738 12.8098C1.52173 20.0189 7 23.5 11.5 23.5C16 23.5 23.5 23.5 23.5 23.5" stroke="var(--cs-text-light)" stroke-width="3" stroke-linecap="round"/>
              </svg>
              <div class="option-subcard-img">
                {#if opt.imageUrl}
                  <img src={opt.imageUrl} alt={opt.name} loading="lazy" />
                {/if}
              </div>
              <div class="option-subcard-info">
                <div class="option-label-row">
                  <p class="option-subcard-name">{opt.name}</p>
                  {#if opt.isRequired || opt.minSelectRequired || opt.deliveryRentalDisabled}
                    <div class="option-badges">
                      {#if opt.isRequired}<span class="opt-badge opt-badge--required">필수</span>{/if}
                      {#if opt.minSelectRequired}<span class="opt-badge opt-badge--min-select">최소 1개 선택</span>{/if}
                      {#if opt.deliveryRentalDisabled}<span class="opt-badge opt-badge--no-delivery">배송대여 불가</span>{/if}
                    </div>
                  {/if}
                </div>
                <div class="option-subcard-bottom">
                  {#if opt.isFree}
                    <div class="dual-price-row dual-price-row--opt">
                      <div class="price-unit">
                        <span class="price-amount">무료제공</span>
                      </div>
                    </div>
                  {:else}
                  <div class="dual-price-row dual-price-row--opt">
                    <div class="price-unit">
                      <span class="price-unit-label">Day</span>
                      <span class="price-amount">{fmtKrw(opt.unitPrice * opt.qty)}</span>
                      <span class="price-currency">원</span>
                    </div>
                    <div class="price-unit-group">
                      <span class="price-sep">/</span>
                      <div class="price-unit">
                        <span class="price-unit-label">12H</span>
                        <span class="price-amount">{fmtKrw((opt.unitPrice12h ?? opt.unitPrice) * opt.qty)}</span>
                        <span class="price-currency">원</span>
                      </div>
                    </div>
                  </div>
                  {/if}
                  <div class="opt-qty-ctrl">
                    <button class="opt-qty-arrow" onclick={(e) => { e.stopPropagation(); updateOptionQty(item.id, line, opt.optionProductId, opt.qty - 1) }} disabled={opt.qty <= 1 || opt.qtyFollowsMain || pendingOptionKey === `${item.id}:${opt.optionProductId}`} aria-label="옵션 수량 감소">−</button>
                    <span class="opt-qty-num">{opt.qty}</span>
                    <button class="opt-qty-arrow" onclick={(e) => { e.stopPropagation(); updateOptionQty(item.id, line, opt.optionProductId, opt.qty + 1) }} disabled={opt.qtyFollowsMain || pendingOptionKey === `${item.id}:${opt.optionProductId}` || opt.qty >= stockCapFor(opt.optionProductId) || (opt.limitToMainQty && opt.qty >= (line?.qty ?? 1))} aria-label="옵션 수량 증가">+</button>
                  </div>
                </div>
                <BundleComponentToggle
                  iconOnly
                  components={data.optionBundleComponents?.[opt.optionProductId ?? ''] ?? []}
                  open={openBundleOptions[`${item.id}:${opt.optionProductId}`] ?? false}
                  ontoggle={() => { const k = `${item.id}:${opt.optionProductId}`; openBundleOptions[k] = !openBundleOptions[k]; }}
                />
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  </div>
{/snippet}

{#snippet PurchaseOptionsEditor()}
  <!-- 판매전용 단독 카트 '주문설정'(2026-10-01, Stephen 확정) — 대여 설정과 같은 구성에서 달력·시간만 감춘다.
       수령 방법(+방문지점/배송지)·고객정보·요청사항은 그대로, 구매는 반납이 없어 반납 방법은 숨긴다.
       선택한 수령 방법은 배송비 판정과 예약 저장에 그대로 반영된다. -->
  <div class="accordions">
    <div class="acc-item" data-guide-acc="rental">
      <div class="acc-head acc-head-static">
        <span class="acc-label">수령 방법</span>
        <div class="acc-head-right">
          <span class="acc-value" class:acc-value-unset={!bulkOpts.rentalMethod}>{methodLabel(bulkOpts.rentalMethod)}</span>
        </div>
      </div>
      <div class="acc-body">
        {@render RentalForm({ type: 'rental', calId: 'bulk-rental', selectedDate: '', onDateChange: bulkHandleDate, timeId: 'bulk-rental-t', selectedTime: '', onTimeChange: bulkHandleTime, method: bulkOpts.rentalMethod, form: bulkRentalForm, onMethodChange: bulkHandleMethod, onFormChange: bulkHandleRentalForm, hasUserAddress: sdHasUserAddress, hasUserProfileInfo: sdHasUserProfileInfo, userProfileInfo: sdUserProfileInfo, userAddressInfo: sdUserAddressInfo, pickupPoints: visitPickupPoints, hideDateTime: true })}
      </div>
    </div>
  </div>
{/snippet}

{#snippet RentalOptionsEditor()}
  <!-- 통합 단일 대여예약옵션 편집기 — bulkOpts/bulkDate/bulkTime/bulkRentalForm/bulkReturnForm 클로저 참조 -->
  <div class="accordions">
    <!-- 대여 방법 -->
    <div class="acc-item" data-guide-acc="rental">
      <button class="acc-head" onclick={() => bulkOpenAcc = 'rental'}>
        <span class="acc-label">대여 방법</span>
        <div class="acc-head-right">
          <span class="acc-value" class:acc-value-unset={!bulkOpts.rentalMethod}>{methodLabel(bulkOpts.rentalMethod)}</span>
          <svg width="12" height="8" viewBox="0 0 12 8" fill="none" style="transition:transform 0.3s;transform:{bulkOpenAcc === 'rental' ? 'rotate(180deg)' : 'none'}">
            <path d="M1 1L6 7L11 1" stroke="#444" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </div>
      </button>
      {#if bulkOpenAcc === 'rental'}
        <div transition:slide={{ duration: 300 }} class="acc-body">
          {@render RentalForm({ type: 'rental', calId: 'bulk-rental', selectedDate: bulkDate, onDateChange: bulkHandleDate, timeId: 'bulk-rental-t', selectedTime: bulkTime, onTimeChange: bulkHandleTime, method: bulkOpts.rentalMethod, form: bulkRentalForm, copyToReturn: bulkOpts.copyToReturn, onMethodChange: bulkHandleMethod, onFormChange: bulkHandleRentalForm, onCopyChange: bulkHandleCopy, hasUserAddress: sdHasUserAddress, hasUserProfileInfo: sdHasUserProfileInfo, userProfileInfo: sdUserProfileInfo, userAddressInfo: sdUserAddressInfo, pickupPoints: visitPickupPoints, rangeStart: bulkDate, rangeEnd: bulkReturnDate })}
        </div>
      {:else if bulkDate && bulkTime}
        <!-- 2026-09-03(Stephen 확정) — "대여 방법" 아코디언이 닫혀도 이미 선택된 수령일·시간을
             동일 레이아웃(달력+시간 버튼)으로 헤더 아래에 계속 노출한다(선택값 확인용,
             클릭 시 아코디언 재오픈). -->
        <div class="datetime-wrap acc-collapsed-summary">
          <div class="datetime-btns">
            <button class="datetime-btn datetime-btn-dark datetime-btn-date-selected" onclick={() => bulkOpenAcc = 'rental'}>
              <div class="datetime-btn-left">
                <svg width="22" height="22" viewBox="0 0 32 32" fill="none">
                  <path d="M9.95555 2.16871C18.4889 2.16871 15.4583 2.08796 21.3333 2.16868C29.8667 2.16871 31.2889 7.85107 31.2889 12.1128C31.2889 15.9495 31.2889 17.7936 31.2889 22.0553C31.2889 26.3171 28.4444 31.9995 21.3333 31.9995C15.6444 31.9995 12.8 31.9994 9.95555 31.9995C2.84444 31.9995 -9.85013e-10 26.3172 0 22.0553C9.85013e-10 17.7935 0 12.1128 0 12.1128C0 7.85107 1.42222 2.16871 9.95555 2.16871Z" fill="white"/>
                  <path d="M7.11133 2.84444C7.11133 1.2735 8.32946 0 9.8321 0H10.0794C11.5821 0 12.8002 1.2735 12.8002 2.84444C12.8002 4.41539 11.5821 5.68889 10.0794 5.68889H9.8321C8.32946 5.68889 7.11133 4.41539 7.11133 2.84444Z" fill="white"/>
                  <path d="M18.4885 2.84444C18.4885 1.2735 19.7067 0 21.2093 0H21.4566C22.9593 0 24.1774 1.2735 24.1774 2.84444C24.1774 4.41539 22.9593 5.68889 21.4566 5.68889H21.2093C19.7067 5.68889 18.4885 4.41539 18.4885 2.84444Z" fill="white"/>
                  <path d="M22.7556 9.59961C23.7375 9.59961 24.5334 10.3955 24.5334 11.3774C24.5334 12.3592 23.7375 13.1552 22.7556 13.1552L8.53339 13.1552C7.55155 13.1552 6.75561 12.3592 6.75562 11.3774C6.75562 10.3955 7.55155 9.59961 8.53339 9.59961L22.7556 9.59961Z" fill="#3B2F8A"/>
                  <path d="M7.11133 18.7162C7.1113 17.4124 7.99206 16.3555 9.07854 16.3555L14.3886 16.3555C15.475 16.3555 16.3558 17.4124 16.3558 18.7162V21.1059C16.3558 22.4097 15.475 23.4666 14.3886 23.4666H9.07862C7.99217 23.4666 7.11143 22.4097 7.11141 21.1059L7.11133 18.7162Z" fill="#3B2F8A"/>
                </svg>
                <span class="datetime-btn-label">{displayDate(bulkDate)}{#if collapsedHolidayExtraDays(bulkOpts.rentalMethod, bulkDate, true) > 0}<span class="datetime-btn-holiday-badge">+휴무일 {collapsedHolidayExtraDays(bulkOpts.rentalMethod, bulkDate, true)}일 포함</span>{/if}</span>
              </div>
            </button>
            {#if !isDeliveryLocked(bulkOpts.rentalMethod) && !isCourierDependent(bulkOpts.rentalMethod)}
              <!-- 2026-09-16(Stephen 지시) — 열린 상태(RentalForm)와 동일하게 배송·택배의존
                   방식은 시간선택 UI를 숨김(위 bulk-collapsed-group과 동일 정책 적용). -->
              <button class="datetime-btn datetime-btn-mid datetime-btn-time-selected" onclick={() => bulkOpenAcc = 'rental'}>
                <div class="datetime-btn-left">
                  <svg width="23" height="23" viewBox="0 0 22.5 22.5" fill="none">
                    <path d="M11.25 0C13.69 0 15.95 0.78 17.8 2.1L19 0.5C19.41 -0.05 20.2 -0.16 20.75 0.25C21.3 0.66 21.41 1.45 21 2L19.66 3.78C21.43 5.77 22.5 8.38 22.5 11.25C22.5 17.46 17.46 22.5 11.25 22.5C5.04 22.5 0 17.46 0 11.25C0 8.33 1.11 5.68 2.93 3.68L1.55 2.06C1.1 1.54 1.16 0.75 1.69 0.3C2.21 -0.15 3 -0.09 3.45 0.44L4.81 2.03C6.63 0.75 8.85 0 11.25 0ZM11 5C10.31 5 9.75 5.56 9.75 6.25V12.17C9.75 12.64 10.01 13.07 10.42 13.28L14.42 15.36C15.04 15.68 15.79 15.44 16.11 14.83C16.43 14.21 16.19 13.46 15.58 13.14L12.25 11.41V6.25C12.25 5.56 11.69 5 11 5Z" fill="var(--cs-white)"/>
                  </svg>
                  <span class="datetime-btn-label">{isDeliveryLocked(bulkOpts.rentalMethod) ? '00:00' : bulkTime}</span>
                </div>
              </button>
            {/if}
          </div>
        </div>
      {/if}
    </div>
    <!-- 반납 방법 -->
    <div class="acc-item" data-guide-acc="return_">
      <button class="acc-head" onclick={() => bulkOpenAcc = 'return_'}>
        <span class="acc-label">반납 방법</span>
        <div class="acc-head-right">
          <span class="acc-value" class:acc-value-unset={!bulkOpts.returnMethod}>{methodLabel(bulkOpts.returnMethod)}</span>
          <svg width="12" height="8" viewBox="0 0 12 8" fill="none" style="transition:transform 0.3s;transform:{bulkOpenAcc === 'return_' ? 'rotate(180deg)' : 'none'}">
            <path d="M1 1L6 7L11 1" stroke="#444" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </div>
      </button>
      {#if bulkOpenAcc === 'return_'}
        <div transition:slide={{ duration: 300 }} class="acc-body">
          {@render RentalForm({ type: 'return', calId: 'bulk-return', selectedDate: bulkReturnDate, onDateChange: bulkHandleReturnDate, timeId: 'bulk-return-t', selectedTime: bulkReturnTime, pickupDate: bulkDate, pickupTime: bulkTime, onTimeChange: bulkHandleReturnTime, method: bulkOpts.returnMethod, form: bulkReturnForm, onMethodChange: bulkHandleReturnMethod, onFormChange: bulkHandleReturnForm, hasUserAddress: sdHasUserAddress, hasUserProfileInfo: sdHasUserProfileInfo, userProfileInfo: sdUserProfileInfo, userAddressInfo: sdUserAddressInfo, pickupPoints: visitPickupPoints, minDate: bulkDate, maxDate: maxReturnDate, rangeStart: bulkDate, rangeEnd: bulkReturnDate })}
        </div>
      {:else if bulkReturnDate && bulkReturnTime}
        <!-- "대여 방법"과 동일하게 "반납 방법"도 접혔을 때 이미 선택된 반납일·시간을
             같은 datetime-wrap 레이아웃으로 노출(2026-09-03, 위 "대여 방법" 분기와 대칭). -->
        <div class="datetime-wrap acc-collapsed-summary">
          <div class="datetime-btns">
            <button class="datetime-btn datetime-btn-dark datetime-btn-date-selected" onclick={() => bulkOpenAcc = 'return_'}>
              <div class="datetime-btn-left">
                <svg width="22" height="22" viewBox="0 0 32 32" fill="none">
                  <path d="M9.95555 2.16871C18.4889 2.16871 15.4583 2.08796 21.3333 2.16868C29.8667 2.16871 31.2889 7.85107 31.2889 12.1128C31.2889 15.9495 31.2889 17.7936 31.2889 22.0553C31.2889 26.3171 28.4444 31.9995 21.3333 31.9995C15.6444 31.9995 12.8 31.9994 9.95555 31.9995C2.84444 31.9995 -9.85013e-10 26.3172 0 22.0553C9.85013e-10 17.7935 0 12.1128 0 12.1128C0 7.85107 1.42222 2.16871 9.95555 2.16871Z" fill="white"/>
                  <path d="M7.11133 2.84444C7.11133 1.2735 8.32946 0 9.8321 0H10.0794C11.5821 0 12.8002 1.2735 12.8002 2.84444C12.8002 4.41539 11.5821 5.68889 10.0794 5.68889H9.8321C8.32946 5.68889 7.11133 4.41539 7.11133 2.84444Z" fill="white"/>
                  <path d="M18.4885 2.84444C18.4885 1.2735 19.7067 0 21.2093 0H21.4566C22.9593 0 24.1774 1.2735 24.1774 2.84444C24.1774 4.41539 22.9593 5.68889 21.4566 5.68889H21.2093C19.7067 5.68889 18.4885 4.41539 18.4885 2.84444Z" fill="white"/>
                  <path d="M22.7556 9.59961C23.7375 9.59961 24.5334 10.3955 24.5334 11.3774C24.5334 12.3592 23.7375 13.1552 22.7556 13.1552L8.53339 13.1552C7.55155 13.1552 6.75561 12.3592 6.75562 11.3774C6.75562 10.3955 7.55155 9.59961 8.53339 9.59961L22.7556 9.59961Z" fill="#3B2F8A"/>
                  <path d="M7.11133 18.7162C7.1113 17.4124 7.99206 16.3555 9.07854 16.3555L14.3886 16.3555C15.475 16.3555 16.3558 17.4124 16.3558 18.7162V21.1059C16.3558 22.4097 15.475 23.4666 14.3886 23.4666H9.07862C7.99217 23.4666 7.11143 22.4097 7.11141 21.1059L7.11133 18.7162Z" fill="#3B2F8A"/>
                </svg>
                <span class="datetime-btn-label">{displayDate(bulkReturnDate)}{#if collapsedHolidayExtraDays(bulkOpts.returnMethod, bulkReturnDate, false) > 0}<span class="datetime-btn-holiday-badge">+휴무일 {collapsedHolidayExtraDays(bulkOpts.returnMethod, bulkReturnDate, false)}일 포함</span>{/if}</span>
              </div>
            </button>
            <!-- 2026-09-16(Stephen 지시) — 열린 상태(RentalForm)와 동일한 정책을 접힌 요약
                 바에도 적용(위 bulk-collapsed-group 반납 시간 블록과 동일 로직).
                 2026-11-10 복원(Stephen 재지시, rental-policy.md §1-1) — 수령이 배송이면 반납 시간은 24:00 고정이다. 이 접힌 요약 바는 저장값(bulkReturnTime=24:00)을
                 그대로 보여 주고 누르면 입력 폼을 여는 버튼이라 별도 잠금 분기는 없다(고정·토스트는 열린 폼 RentalForm 의 반납 시간 버튼에서 처리). -->
            {#if !isDeliveryLocked(bulkOpts.returnMethod) && !isCourierDependent(bulkOpts.returnMethod)}
              <button class="datetime-btn datetime-btn-mid datetime-btn-time-selected" onclick={() => bulkOpenAcc = 'return_'}>
                <div class="datetime-btn-left">
                  <svg width="23" height="23" viewBox="0 0 22.5 22.5" fill="none">
                    <path d="M11.25 0C13.69 0 15.95 0.78 17.8 2.1L19 0.5C19.41 -0.05 20.2 -0.16 20.75 0.25C21.3 0.66 21.41 1.45 21 2L19.66 3.78C21.43 5.77 22.5 8.38 22.5 11.25C22.5 17.46 17.46 22.5 11.25 22.5C5.04 22.5 0 17.46 0 11.25C0 8.33 1.11 5.68 2.93 3.68L1.55 2.06C1.1 1.54 1.16 0.75 1.69 0.3C2.21 -0.15 3 -0.09 3.45 0.44L4.81 2.03C6.63 0.75 8.85 0 11.25 0ZM11 5C10.31 5 9.75 5.56 9.75 6.25V12.17C9.75 12.64 10.01 13.07 10.42 13.28L14.42 15.36C15.04 15.68 15.79 15.44 16.11 14.83C16.43 14.21 16.19 13.46 15.58 13.14L12.25 11.41V6.25C12.25 5.56 11.69 5 11 5Z" fill="var(--cs-white)"/>
                  </svg>
                  <span class="datetime-btn-label">{bulkReturnTime}</span>
                </div>
              </button>
            {/if}
          </div>
        </div>
      {/if}
    </div>
  </div>
{/snippet}

{#snippet CustomerInfoSection(p: { form: FormState; onFormChange: (f: FormState) => void; hasUserProfileInfo?: boolean; userProfileInfo?: UserProfileInfo })}
  <div class="form-section">
    <div class="form-section-header">
      <span class="form-section-label">고객 정보</span>
      <label class="form-check-label" class:form-check-label-disabled={!p.hasUserProfileInfo}>
        <button
          class="checkbox-btn checkbox-btn-terms"
          class:checked={p.form.memberCheck}
          disabled={!p.hasUserProfileInfo}
          onclick={() => {
            const next = !p.form.memberCheck
            p.onFormChange(next
              ? {
                  ...p.form,
                  memberCheck: true,
                  name:  p.userProfileInfo?.name  ?? p.form.name,
                  email: p.userProfileInfo?.email ?? p.form.email,
                  phone: p.userProfileInfo?.phone ?? p.form.phone,
                }
              : { ...p.form, memberCheck: false })
          }}
          aria-label="회원정보 반영"
        >
          <CheckIcon checked={p.form.memberCheck} />
        </button>
        <span>회원정보 반영</span>
      </label>
    </div>
    <div class="form-fields">
      <input class="f-input" placeholder="이름 입력" value={p.form.name} oninput={(e) => p.onFormChange({ ...p.form, name: readInputValue(e) })}/>
      <input class="f-input" placeholder="전자메일주소 입력" value={p.form.email} oninput={(e) => p.onFormChange({ ...p.form, email: readInputValue(e) })}/>
      <input class="f-input" placeholder="휴대번호를 '-' 없이 입력" value={p.form.phone} oninput={(e) => p.onFormChange({ ...p.form, phone: readInputValue(e) })}/>
    </div>
  </div>
{/snippet}

{#snippet DeliveryAddressSection(p: { form: FormState; onFormChange: (f: FormState) => void; method: DeliveryMethod | null; type: 'rental' | 'return'; hasUserAddress?: boolean; userAddressInfo?: UserAddressInfo; pickupPoints?: PickupPointRow[] })}
  {@const isPointPickupMethod = p.method === 'visit' || p.method === 'locker'}
  {@const addrLabel = isPointPickupMethod ? '고객 주소 정보' : (p.type === 'rental' ? '배송지 정보' : '반납위치 지정정보')}
  <!-- 방문·무인보관함: 지점 선택 영역 + (2026-10-02, Stephen 확정) 고객 주소 입력 영역을 함께 노출한다 — 계약서 {{주소}}의 정본 -->
  {#if isPointPickupMethod}
    <div class="form-section">
      <div class="form-section-header">
        <span class="form-section-label">방문지점 정보</span>
      </div>
      <div class="visit-info">
        {#if p.pickupPoints && p.pickupPoints.length > 0}
          <div class="pickup-point-list">
            {#each p.pickupPoints as point (point.id)}
              <button
                type="button"
                class="pickup-point-btn"
                class:pickup-point-btn-active={p.form.pickupPointId === point.id}
                onclick={() => p.onFormChange({ ...p.form, pickupPointId: point.id })}
              >
                <span class="pickup-point-name">{point.name}</span>
                {#if point.address}<span class="pickup-point-addr">{point.address}</span>{/if}
              </button>
            {/each}
          </div>
        {:else}
          <p class="visit-info-empty">등록된 방문 지점이 없습니다. 고객센터로 문의해 주세요.</p>
        {/if}
      </div>
    </div>
  {/if}
  <div class="form-section">
    <div class="form-section-header">
      <span class="form-section-label">{addrLabel}</span>
      <label class="form-check-label" class:form-check-label-disabled={!p.hasUserAddress}>
        <button
          class="checkbox-btn checkbox-btn-terms"
          class:checked={p.form.memberCheck2}
          disabled={!p.hasUserAddress}
          onclick={() => {
            const next = !p.form.memberCheck2
            // 저장된 회원 주소가 배송 허용지역 밖이면 반영하지 않고 안내(리셋 상태 유지)
            if (next && isOutOfDeliveryArea(p.method ?? null, p.userAddressInfo?.road_address ?? '', p.userAddressInfo?.postal_code ?? null)) {
              csToast.error(DELIVERY_AREA_MESSAGE)
              p.onFormChange({ ...p.form, addr: '', addrDetail: '', postalCode: '', memberCheck2: false })
              return
            }
            p.onFormChange(next
              ? {
                  ...p.form,
                  memberCheck2: true,
                  addr:       p.userAddressInfo?.road_address  ?? p.form.addr,
                  addrDetail: p.userAddressInfo?.detail_address ?? p.form.addrDetail,
                  postalCode: p.userAddressInfo?.postal_code ?? p.form.postalCode,
                }
              : { ...p.form, memberCheck2: false })
          }}
          aria-label="회원정보 반영"
        >
          <CheckIcon checked={p.form.memberCheck2} />
        </button>
        <span>회원정보 반영</span>
      </label>
    </div>
    <div class="form-fields">
      <PostcodeSearchButton
        value={p.form.addr}
        placeholder="기본주소 입력 (클릭하여 검색)"
        onselect={(road, postal) => {
          // 배송 허용지역 밖이면 안내 토스트만 띄우고 주소·우편번호를 비운다(리셋) — 허용 밖 주소가 폼에 남지 않게
          if (isOutOfDeliveryArea(p.method ?? null, road, postal)) {
            csToast.error(DELIVERY_AREA_MESSAGE)
            p.onFormChange({ ...p.form, addr: '', addrDetail: '', postalCode: '', memberCheck2: false })
            return
          }
          p.onFormChange({ ...p.form, addr: road, postalCode: postal })
          // 배송가능 지역 사전검증은 배송 방식에만 의미가 있다(방문·무인보관함은 배송이 아님)
          if (p.method && !isPointPickupMethod) validateDeliveryAddress(road, postal, p.method)
        }}
      />
      <!-- 우편번호: 주소 검색 결과가 자동 입력되는 읽기 전용(비활성) 입력폼 — "우편번호" 라벨 + 번호 -->
      <div class="f-affix" aria-disabled="true">
        <span class="f-affix-label">우편번호</span>
        <input
          class="f-input f-affix-input"
          type="text"
          placeholder="주소 검색 시 자동 입력"
          value={p.form.postalCode}
          disabled
          readonly
          aria-label="우편번호"
        />
      </div>
      <input class="f-input" placeholder="상세주소 입력" value={p.form.addrDetail} oninput={(e) => p.onFormChange({ ...p.form, addrDetail: readInputValue(e) })}/>
    </div>
  </div>
{/snippet}

{#snippet NotesSection(p: { form: FormState; onFormChange: (f: FormState) => void; method?: DeliveryMethod | null; showFrontdoor?: boolean })}
  {#if p.showFrontdoor}
    <!-- 수령(배송) 공동현관 출입번호 전용 칸 — 두발히어로 라이더앱에만 전달되고 운송장에는 인쇄되지 않는다(Migration #774, 2026-10-27) -->
    <div class="form-section">
      <span class="form-section-label">공동현관 출입번호</span>
      <input class="f-input" placeholder="공동현관 출입번호 입력 (선택)" maxlength={50} value={p.form.frontdoor} oninput={(e) => p.onFormChange({ ...p.form, frontdoor: readInputValue(e) })}/>
      <p class="form-note-sm">배송기사에게만 전달되며 운송장에는 인쇄되지 않아요.</p>
    </div>
  {/if}
  <div class="form-section">
    <span class="form-section-label">요청 사항</span>
    <input class="f-input" placeholder="알아보기 쉽게 입력 (선택)" value={p.form.notes} oninput={(e) => p.onFormChange({ ...p.form, notes: readInputValue(e) })}/>
    {#if p.showFrontdoor}
      <p class="form-note-sm">경비실 호출 / 세대호출 / 자유 출입가능 등 (운송장에 인쇄될 수 있어요)</p>
    {:else if p.method !== 'visit'}
      <p class="form-note-sm">공동현관 출입번호 / 경비실 호출 / 세대호출 / 자유 출입가능 등</p>
    {/if}
  </div>
{/snippet}

{#snippet RentalForm(props: {
  type: 'rental' | 'return';
  // 2026-09-04: 최초진입 시 완전 미선택 상태를 표현하기 위해 null 허용 — method===tab.v
  // 비교는 null이면 어떤 tab과도 일치하지 않아 자연스럽게 "빈 선택"으로 렌더링된다.
  method: DeliveryMethod | null;
  form: FormState;
  calId: string;
  selectedDate: string;
  onDateChange: (d: string) => void;
  timeId: string;
  selectedTime: string;
  onTimeChange: (t: string) => void;
  copyToReturn?: boolean;
  onMethodChange: (v: DeliveryMethod) => void;
  onFormChange: (f: FormState) => void;
  onCopyChange?: (v: boolean) => void;
  hasUserAddress?: boolean;
  hasUserProfileInfo?: boolean;
  userProfileInfo?: UserProfileInfo;
  userAddressInfo?: UserAddressInfo;
  pickupPoints?: PickupPointRow[];
  // 반납일 캘린더 전용 — 수령일 이전 선택 방지(수령일자 값 그대로 전달)
  minDate?: string;
  // [11] 반납일 캘린더 전용 — 수령일 + max_rental_days 초과 선택 방지
  maxDate?: string;
  // 대여 기간 범위 시각화 — 수령·반납 달력 양쪽 모두에 전달해 어느 쪽을 열어도 전체
  // 기간이 하나의 밴드로 보이도록 함(2026-08-17)
  rangeStart?: string;
  rangeEnd?: string;
  // 판매전용 단독 카트(2026-10-01): 달력·시간 UI만 감추고 방법·고객정보·배송지·요청사항은 그대로 노출
  hideDateTime?: boolean;
  // 반납 시간 전용 — 반납일이 수령일과 같을 때 수령 시각 이전을 막기 위한 수령일·수령 시각(2026-10-30)
  pickupDate?: string;
  pickupTime?: string;
})}
  {@const sectionLabel = props.type === 'rental' ? '수령 방식' : '반납 방식'}
  {@const dateLabel = props.type === 'rental' ? '수령일' : '반납일'}
  {@const timeLabel = '시간'}
  {@const isVisit = props.method === 'visit'}
  <!-- 2026-09-10(Stephen 확정, 실제 결함 수정): '무인보관함'(locker)도 방문(visit)과 마찬가지로
       실물 지점을 직접 방문해야 하는 방식이라 배송지 입력이 아니라 방문지점 선택 UI를 그대로
       재사용해야 한다 — 별도 지점 데이터가 없으므로 기존 visitPickupPoints/pickupPointId
       인터랙션을 그대로 공유한다. isVisit(엄격히 'visit'만)은 방문+영업외시간 무인보관함
       인계 안내문(아래 form-note-locker)에서만 계속 그대로 쓰이므로 별도 변수로 분리한다. -->
  {@const isCalOpen = openCalId === props.calId}
  {@const isTimeOpen = openTimeId === props.timeId}
  <!-- 배송(delivery/crazydelivery) 잠금 상태(요청 A) — 시간선택 숨김 + 반납leg 콤보 잠금 기준 -->
  {@const locked = isDeliveryLocked(props.method)}
  <!-- 휴무일 캘린더 제한 전용 판정(RSC-B3) — 위 locked(요청 A)와 별개 플래그이므로 독립 계산 -->
  {@const courierRestricted = isCourierDependent(props.method)}
  {@const returnComboLocked = props.type === 'return' && locked}
  <!-- 2026-09-08(Stephen 확정) — 수령이 배송(is_delivery_type)이면 반납이 요청 A로
       강제고정(locked)되지 않는 조합(방문·퀵 등, §case②)이어도 반납일 전체가 하루로
       청구되어 반납 시간 선택은 무의미하다 — 반납 leg 한정으로 시간선택을 잠그고 24:00
       고정 표시(저장값 강제는 bulkHandleMethod/bulkHandleReturnMethod에서 처리).
       2026-09-16(Stephen 재확정) — 원래 조건(!locked)만으로는 "반납 자체가 크레이지샷배송
       (courierRestricted)"인 경우까지 이 분기가 가로채 24:00 고정 표시를 보여줬는데,
       이 경우엔 반납도 이미 배송(택배의존)이라 courierRestricted 자체의 "시간선택 UI
       완전히 숨김" 정책이 우선해야 한다(수령·반납 모두 배송이면 시간 UI 자체가 없어야
       함). !courierRestricted를 추가해 "반납은 배송이 아닌데 수령만 배송이라 강제되는"
       원래 의도한 좁은 경우로 범위를 좁힘 — 반납 자체가 courierRestricted면 아래
       {:else if !locked && !courierRestricted} 분기도 거짓이 되어 자연히 완전히
       숨겨진다(별도 else 없음). -->
  <!-- 대여 제한옵션 "반납 배송선택 제한"(CMS) leg-aware 반영(2026-09-01 최초, 2026-09-04
       판정기준을 is_delivery_type으로 분리·교체) — 수령(rental) leg은 이 토글과 무관하게
       항상 전체 목록, 반납(return) leg만 수령이 배송(is_delivery_type)이 아닐 때
       (방문·무인함·퀵서비스 전부) 배송 제외(returnVisibleTabsFor 정의부 주석 참고) -->
  {@const visibleTabs = props.type === 'rental' ? pickupVisibleTabs : returnVisibleTabsFor(bulkOpts.rentalMethod)}
  <!-- 휴무일 포함 배송 자동연장 미리보기(2026-09-12 신설, 2026-09-16 색상 재설계) — 현재
       선택된 날짜(props.selectedDate) 기준으로 자동연장 발생 여부·연장일수를 계산.
       courierRestricted가 아니거나 아직 날짜 미선택이면 null(캘린더 시각 변화 없음 —
       하위호환). -->
  {@const holidayExtPreview = (courierRestricted && props.selectedDate)
    ? (props.type === 'rental'
        ? calcHolidayExtension(props.selectedDate, props.selectedDate, true, false, courierClosedSet)
        : calcHolidayExtension(props.selectedDate, props.selectedDate, false, true, courierClosedSet))
    : null}
  {@const holidayExtraDays = holidayExtPreview ? (props.type === 'rental' ? holidayExtPreview.pickupExtraDays : holidayExtPreview.returnExtraDays) : 0}
  <!-- 2026-09-19 재설계(Stephen 피드백) — 과거(2026-09-16)엔 "구간 밖 첫 정상 영업일(경계일)
       딱 하루"만 퍼플로 하이라이트했는데, 이 방식은 (a) 실제로 흡수되는 날짜 자체는 전혀
       표시되지 않고 (b) 선택한 날짜가 무엇이냐에 따라 하이라이트가 나타났다 안 나타났다 해서
       "사용한 날로 지정된 것처럼" 오인되는 문제가 있었다. warnSelected를 "선택된 날짜 자체가
       휴무일인가"로 재정의(연장 유발 여부와 무관 — 전후가 모두 영업일인 고립된 휴무일을
       선택해도 강조해야 함). 흡수 날짜 전체 표시(구 holidayAbsorbedSet)는 2026-09-20
       아래 pickupAbsorbedSetAll/returnAbsorbedSetAll로 대체됨(다음 주석 참고). -->
  {@const warnSelected = !!props.selectedDate && courierClosedSet.has(props.selectedDate)}
  <!-- 2026-09-20(Stephen 피드백) — "반납 방식 설정 내 달력에 '수령 배송 날짜' bg 원형
       컬러가 미반영" 결함 수정: 종전에는 흡수구간(holidayAbsorbedSet)·배송시작일
       (deliveryStartDate)이 props.type으로 게이팅돼 있어 각 캘린더 인스턴스가 자기 leg
       것만 계산했다 — 그 결과 반납 캘린더에는 수령측 배송시작일·흡수구간이, 수령 캘린더에는
       반납측이 전혀 전달되지 않았다. 두 캘린더 모두 이미 rangeStart/rangeEnd로 "수령일 →
       반납일" 전체 기간을 함께 보여주므로, 흡수구간·배송시작일(courier가 실제로 배송을
       시작하는 영업일 — N=0이면 선택일의 하루 전/후, N>0이면 흡수구간 밖 첫 영업일)도
       현재 열려있는 캘린더가 어느 leg이든 무관하게 양쪽 leg를 항상 계산해 두 캘린더
       모두에 동일하게 전달한다(outer-scope bulkDate/bulkReturnDate/bulkOpts 직접 참조
       — props 게이팅 없음). 이 4개 *All 파생값이 구 holidayAbsorbedSet/deliveryStartDate를
       완전히 대체하므로 그 둘은 제거됨. -->
  {@const pickupCourierRestrictedAll = isCourierDependent(bulkOpts.rentalMethod)}
  {@const returnCourierRestrictedAll = isCourierDependent(bulkOpts.returnMethod)}
  {@const pickupHolidayPreviewAll = (pickupCourierRestrictedAll && bulkDate)
    ? calcHolidayExtension(bulkDate, bulkDate, true, false, courierClosedSet)
    : null}
  {@const returnHolidayPreviewAll = (returnCourierRestrictedAll && bulkReturnDate)
    ? calcHolidayExtension(bulkReturnDate, bulkReturnDate, false, true, courierClosedSet)
    : null}
  {@const pickupAbsorbedSetAll = (() => {
    const set = new Set<string>()
    if (!pickupHolidayPreviewAll || pickupHolidayPreviewAll.pickupExtraDays <= 0 || !bulkDate) return set
    let d = pickupHolidayPreviewAll.effectiveStart
    while (d < bulkDate) { set.add(d); d = addDays(d, 1) }
    return set
  })()}
  {@const returnAbsorbedSetAll = (() => {
    const set = new Set<string>()
    if (!returnHolidayPreviewAll || returnHolidayPreviewAll.returnExtraDays <= 0 || !bulkReturnDate) return set
    let d = addDays(bulkReturnDate, 1)
    while (d <= returnHolidayPreviewAll.effectiveEnd) { set.add(d); d = addDays(d, 1) }
    return set
  })()}
  {@const pickupDeliveryStartDateAll = pickupHolidayPreviewAll ? addDays(pickupHolidayPreviewAll.effectiveStart, -1) : undefined}
  {@const returnDeliveryStartDateAll = returnHolidayPreviewAll ? addDays(returnHolidayPreviewAll.effectiveEnd, 1) : undefined}


  <div class="rental-form">
    <!-- 수령/반납 방식 -->
    <div class="form-section">
      <span class="form-section-label">{sectionLabel}</span>
      <div class="form-section-body">
        <!-- DB rental_method_options → 콤보 버튼 -->
        <div class="delivery-combo">
          {#each visibleTabs as tab}
            <button
              class="combo-btn"
              class:combo-btn-active={props.method === tab.v}
              class:combo-btn-locked={returnComboLocked && tab.v !== props.method}
              disabled={returnComboLocked && tab.v !== props.method}
              title={returnComboLocked && tab.v !== props.method ? '배송 선택 시 반납방식이 자동으로 고정됩니다.' : undefined}
              onclick={() => props.onMethodChange(tab.v)}
            >
              <span class="combo-label">{tab.label}</span>
            </button>
          {/each}
          {#if visibleTabs.length === 0}
            <!-- 2026-08-30: 카트에 담긴 상품들의 허용 방식(allowed_method_ids)이 서로 겹치지
                 않으면 교집합이 비어 콤보 자체가 통째로 사라지는 극단 케이스(감사 RSC-B4) —
                 안내 없이 빈 화면만 보이던 것을 명시적 안내 문구로 대체 -->
            <p class="delivery-combo-empty">선택 가능한 수령·반납 방식이 없습니다. 담긴 상품 구성을 확인해주세요.</p>
          {/if}
        </div>
        <!-- 선택된 방식 마감 정보 -->
        {#each visibleTabs.filter(t => t.v === props.method) as tab}
          {#if tab.deadline}<p class="delivery-deadline">{tab.deadline}</p>{/if}
        {/each}
        <!-- Date/Time buttons + Calendar -->
        <!-- 2026-09-04(Stephen 요청): 수령/반납 방식 미선택(props.method=null) 상태에서 날짜·시간
             버튼을 누르면 달력을 열지 않고 경고 토스트로 먼저 안내한다 — 미선택 상태로 달력을
             열어도 실제로는 methodSelectionValid가 제출을 막을 뿐이라, 원인을 이 시점에
             바로 알려주기 위함. -->
        {#if !props.hideDateTime}
        <div class="datetime-wrap">
          <div class="datetime-btns">
            <button class="datetime-btn datetime-btn-dark" class:datetime-btn-date-selected={!!props.selectedDate} onclick={() => {
              if (!props.method) { csToast.error('수령(반납) 형태를 선택해주세요.'); return }
              openCal(props.calId, props.selectedDate)
            }}>
              <div class="datetime-btn-left">
                <svg width="22" height="22" viewBox="0 0 32 32" fill="none">
                  <path d="M9.95555 2.16871C18.4889 2.16871 15.4583 2.08796 21.3333 2.16868C29.8667 2.16871 31.2889 7.85107 31.2889 12.1128C31.2889 15.9495 31.2889 17.7936 31.2889 22.0553C31.2889 26.3171 28.4444 31.9995 21.3333 31.9995C15.6444 31.9995 12.8 31.9994 9.95555 31.9995C2.84444 31.9995 -9.85013e-10 26.3172 0 22.0553C9.85013e-10 17.7935 0 12.1128 0 12.1128C0 7.85107 1.42222 2.16871 9.95555 2.16871Z" fill="white"/>
                  <path d="M7.11133 2.84444C7.11133 1.2735 8.32946 0 9.8321 0H10.0794C11.5821 0 12.8002 1.2735 12.8002 2.84444C12.8002 4.41539 11.5821 5.68889 10.0794 5.68889H9.8321C8.32946 5.68889 7.11133 4.41539 7.11133 2.84444Z" fill="white"/>
                  <path d="M18.4885 2.84444C18.4885 1.2735 19.7067 0 21.2093 0H21.4566C22.9593 0 24.1774 1.2735 24.1774 2.84444C24.1774 4.41539 22.9593 5.68889 21.4566 5.68889H21.2093C19.7067 5.68889 18.4885 4.41539 18.4885 2.84444Z" fill="white"/>
                  <path d="M22.7556 9.59961C23.7375 9.59961 24.5334 10.3955 24.5334 11.3774C24.5334 12.3592 23.7375 13.1552 22.7556 13.1552L8.53339 13.1552C7.55155 13.1552 6.75561 12.3592 6.75562 11.3774C6.75562 10.3955 7.55155 9.59961 8.53339 9.59961L22.7556 9.59961Z" fill="#3B2F8A"/>
                  <path d="M7.11133 18.7162C7.1113 17.4124 7.99206 16.3555 9.07854 16.3555L14.3886 16.3555C15.475 16.3555 16.3558 17.4124 16.3558 18.7162V21.1059C16.3558 22.4097 15.475 23.4666 14.3886 23.4666H9.07862C7.99217 23.4666 7.11143 22.4097 7.11141 21.1059L7.11133 18.7162Z" fill="#3B2F8A"/>
                </svg>
                <span class="datetime-btn-label">
                  {props.selectedDate ? displayDate(props.selectedDate) : dateLabel}
                  {#if holidayExtraDays > 0}<span class="datetime-btn-holiday-badge">+휴무일 {holidayExtraDays}일 포함</span>{/if}
                </span>
              </div>
            </button>
            {#if !locked && !courierRestricted}
              <!-- 2026-09-07 재확정(Stephen): 배송(locked)·택배의존(courierRestricted,
                   예: 크레이지샷배송) 방식은 시간선택 UI 자체를 숨기는 것이 의도된 정책이다
                   — 한때 이 courierRestricted 조건을 제거했으나(datesSet이 시간을 필수로
                   요구해 제출이 영구 불가능해지는 것으로 오인) Stephen이 명시적으로 정정:
                   UI는 원래대로 복원하고, 대신 datesSet 쪽에서 이 방식일 때 시간을 필수
                   항목에서 제외하도록 수정했다(datesSet 정의부 주석 참고) — 여기는 절대
                   다시 건드리지 말 것.
                   2026-09-08 도입 → 2026-09-21 폐기 → 2026-11-10(Stephen 재지시) 복원: 수령이 배송(is_delivery_type)이고 반납 방식이 배송이 아니면 반납 시간은
                   24:00 고정(선택 불가, 아래 returnTimeFixed). 요금(1day 강제청구, rental-policy.md §1 ②)은 시각을 무시하며 그대로이고, 고정은 표시·저장값을 요금 기준에 맞추는
                   것이다. 반납 자체가 배송·택배의존(locked/courierRestricted)이면 시간 UI 자체가 없다(이 분기 위 조건). -->
              <!-- 2026-11-10(Stephen 재지시) — 수령이 배송(is_delivery_type)이고 반납이 방문 등 배송이 아닌 경우: 배송 시간을 고려해 수령일·반납일 모두 온전한
                   대여일로 청구되고(1day 강제청구) 방문 반납은 그 다음 날 이루어지므로, 반납 시간은 24:00 고정(선택 불가). 저장값은 bulkHandleMethod/
                   bulkHandleReturnMethod 가 24:00 으로 확정한다. -->
              {@const returnTimeFixed = props.type === 'return' && isDeliveryTypeMethod(bulkOpts.rentalMethod)}
              <button class="datetime-btn datetime-btn-mid" class:datetime-btn-time-selected={!!props.selectedTime || returnTimeFixed} class:datetime-btn-fixed={returnTimeFixed} aria-disabled={returnTimeFixed} onclick={() => {
                if (returnTimeFixed) { csToast.warning('배송수령은 반납 시간이 24시간 요금으로 적용됩니다.'); return }
                if (!props.method) { csToast.error('수령(반납) 형태를 선택해주세요.'); return }
                openTime(props.timeId)
              }}>
                <div class="datetime-btn-left">
                  <svg width="23" height="23" viewBox="0 0 22.5 22.5" fill="none">
                    <path d="M11.25 0C13.69 0 15.95 0.78 17.8 2.1L19 0.5C19.41 -0.05 20.2 -0.16 20.75 0.25C21.3 0.66 21.41 1.45 21 2L19.66 3.78C21.43 5.77 22.5 8.38 22.5 11.25C22.5 17.46 17.46 22.5 11.25 22.5C5.04 22.5 0 17.46 0 11.25C0 8.33 1.11 5.68 2.93 3.68L1.55 2.06C1.1 1.54 1.16 0.75 1.69 0.3C2.21 -0.15 3 -0.09 3.45 0.44L4.81 2.03C6.63 0.75 8.85 0 11.25 0ZM11 5C10.31 5 9.75 5.56 9.75 6.25V12.17C9.75 12.64 10.01 13.07 10.42 13.28L14.42 15.36C15.04 15.68 15.79 15.44 16.11 14.83C16.43 14.21 16.19 13.46 15.58 13.14L12.25 11.41V6.25C12.25 5.56 11.69 5 11 5Z" fill="var(--cs-white)"/>
                  </svg>
                  <span class="datetime-btn-label">{returnTimeFixed ? '24:00' : (props.selectedTime || timeLabel)}</span>
                </div>
              </button>
            {/if}
          </div>

          <!-- 달력 레이어 -->
          {#if isCalOpen}
            <div class="cal-layer" transition:slide={{ duration: 200 }} use:measureCalLayer={props.calId}>
              <CalendarGrid
                value={props.selectedDate}
                minDate={props.minDate}
                maxDate={props.maxDate}
                rangeStart={props.rangeStart}
                rangeEnd={props.rangeEnd}
                rangeStartLabel="수령일"
                rangeEndLabel="반납일"
                warnSelected={warnSelected}
                deliveryClosedDates={courierClosedSet}
                pickupAbsorbedDates={pickupAbsorbedSetAll}
                returnAbsorbedDates={returnAbsorbedSetAll}
                pickupDeliveryStartDate={pickupDeliveryStartDateAll}
                returnDeliveryStartDate={returnDeliveryStartDateAll}
                onselect={(iso) => {
                  props.onDateChange(iso)
                  // 휴무일 포함 배송 연장(2026-09-12) — 과거에는 courierRestricted일 때
                  // 수령일 전날/반납일 당일이 휴무일이면 날짜 선택 자체를 막았으나, 이번
                  // 기능의 핵심은 "막기"를 "자동 연장 허용"으로 바꾸는 것이라 차단을 제거.
                  // 2026-09-16: 날짜 선택 시 매번 뜨던 안내 토스트(csToast.info)는 제거함 —
                  // 같은 정보를 아래 상시 안내문(.cal-holiday-guide-note, CMS "휴무일 제어
                  // 옵션" 문구)이 이미 캘린더가 열려있는 동안 계속 보여주고 있어 중복이었다
                  // (Stephen 지적으로 확인). 토스트 제거 원안 자체는 2026-09-12 계획서
                  // (cheerful-nibbling-emerson.md)에 명시돼 승인된 기능이라 임의 추가는
                  // 아니었으나, 이후 추가된 상시 안내문과 정보가 겹치는 게 확인돼 안내
                  // 방식을 상시 안내문 하나로 통일한다.
                }}
                isDateDisabled={(iso: string) => {
                  // 요구사항 1(2026-09-02) — 장바구니 체크된 상품 중 하나라도 해당 일자에
                  // 필요 수량만큼 가용 재고가 없으면 선택 불가로 반영. 휴무일 자체는
                  // 더 이상 차단 사유가 아님(자동 연장으로 대체, 아래 .cal-holiday-guide-note
                  // 상시 안내 참고).
                  // 2026-09-30 — 수령 달력은 방식별 신청 마감(리드타임)이 지난 날짜도 사전 차단
                  // (연한 빨간 원으로 표시, 클릭 시 안내). 반납 달력에는 적용하지 않음.
                  if (props.type === 'rental' && props.method && isPickupDateBlocked(iso, leadRuleForMethod(props.method), Date.now())) return true
                  return props.type === 'rental' ? unavailablePickupDates.has(iso) : unavailableReturnDates.has(iso)
                }}
                onDisabledClick={(iso) => {
                  if (props.type === 'rental' && props.method && isPickupDateBlocked(iso, leadRuleForMethod(props.method), Date.now())) {
                    csToast.error(leadTimeMessage(leadRuleForMethod(props.method)))
                    return
                  }
                  const stockUnavailable = props.type === 'rental' ? unavailablePickupDates.has(iso) : unavailableReturnDates.has(iso)
                  if (stockUnavailable) {
                    csToast.error('해당 일자는 장바구니 상품의 재고가 모두 점유되어 예약할 수 없습니다.')
                  }
                }}
              />
            </div>
          {/if}

          <!-- 배송 휴무일 안내 스크립트(/cms/set/rental "휴무일 제어 옵션" 하위, 2026-09-16
               신설) — 자동연장이 발동된(holidayExtraDays>0 — 2026-09-19부터 warnSelected와는
               별개 조건, 선택된 날짜가 실제로 연장을 유발할 때만) 상태로 달력이 열려있는
               동안에만 노출되는 상시 안내. onselect의 csToast.info(...) 이벤트성
               토스트(무변경, 그대로 유지)와 역할이 달라 대체가 아니라 공존한다.
               2026-09-17: .cal-layer(달력 팝업)와 정확히 같은 위치에 겹쳐 화면에 전혀
               보이지 않던 결함 수정 — measureCalLayer로 실측한 팝업 높이만큼 아래로
               절대배치해 완전히 분리된 영역으로 렌더링(.cal-holiday-guide-note). -->
          {#if isCalOpen && holidayExtraDays > 0 && sd.holidayGuideText}
            <p
              class="cal-holiday-guide-note"
              style="top: calc(100% + 8px + {calLayerHeights[props.calId] ?? 0}px + 12px)"
            >{sd.holidayGuideText}</p>
          {/if}

          <!-- 시간 선택 레이어(2026-09-21 — 내부 리스트를 TimePickerGrid.svelte 공통
               컴포넌트로 이관, CalendarGrid/.cal-layer와 동일하게 포지셔닝 래퍼만 호출측에
               유지) -->
          {#if isTimeOpen && !locked}
            <div class="time-layer" transition:slide={{ duration: 200 }}>
              <TimePickerGrid
                value={props.selectedTime}
                disabledBefore={timeLimitsFor(props).disabledBefore}
                disabledAfter={timeLimitsFor(props).disabledAfter}
                onselect={(t) => { props.onTimeChange(t); openTimeId = null; }}
              />
            </div>
          {/if}
        </div>
        {/if}
        {#if isVisit && props.selectedTime && isLockerHour(props.selectedTime)}
          <p class="form-note form-note-locker">{(sdShippingSettings?.locker_guide_text?.trim() || DEFAULT_LOCKER_GUIDE).replaceAll('{방식}', props.type === 'rental' ? '방문대여' : '방문반납')}</p>
        {:else if locked && sdShippingSettings?.shipping_guide}
          <p class="form-note">{sdShippingSettings.shipping_guide}</p>
        {/if}
      </div>
    </div>

    {@render CustomerInfoSection({ form: props.form, onFormChange: props.onFormChange, hasUserProfileInfo: props.hasUserProfileInfo, userProfileInfo: props.userProfileInfo })}

    {@render DeliveryAddressSection({ form: props.form, onFormChange: props.onFormChange, method: props.method, type: props.type, hasUserAddress: props.hasUserAddress, userAddressInfo: props.userAddressInfo, pickupPoints: props.pickupPoints })}

    {@render NotesSection({ form: props.form, onFormChange: props.onFormChange, method: props.method, showFrontdoor: props.type === 'rental' && isShippingFeeMethod(props.method) })}

    <!-- Copy to return checkbox -->
    {#if props.type === 'rental' && props.onCopyChange}
      <label class="copy-label" class:copy-label-locked={locked}>
        <button
          class="checkbox-btn checkbox-btn-terms"
          class:checked={props.copyToReturn || locked}
          disabled={locked}
          onclick={() => props.onCopyChange?.(!props.copyToReturn)}
          aria-label="반납에 동일 적용"
        >
          <CheckIcon checked={props.copyToReturn || locked} />
        </button>
        <span>{locked ? '배송 선택 시 반납방식이 자동으로 동일하게 고정됩니다.' : '설정옵션을 반납방법에 적용합니다.'}</span>
      </label>
    {/if}
  </div>
{/snippet}

{#snippet CouponRow(props: { label: string; days: number | null; checked: boolean; onToggle: () => void; disabled?: boolean; note?: string; badgeLinked?: boolean })}
  <div class="coupon-row" class:coupon-row-disabled={props.disabled}>
    <label class="coupon-row-left">
      <button class="checkbox-btn checkbox-btn-terms" class:checked={props.checked} onclick={props.onToggle} disabled={props.disabled} aria-label={props.label}>
        <CheckIcon checked={props.checked} />
      </button>
      <span class="coupon-label">{props.label}</span>
      {#if props.badgeLinked}
        <span class="coupon-linked">배지</span>
      {/if}
      {#if props.note}
        <span class="coupon-note">{props.note}</span>
      {/if}
    </label>
    {#if !props.note}
      <div class="coupon-expiry">
        {#if props.days === null}
          <span>기한 없음</span>
        {:else}
          <span class="coupon-days">{props.days}</span>
          <span>일</span>
        {/if}
      </div>
    {/if}
  </div>
{/snippet}

{#snippet PriceRow(props: { label: string; value: string; large?: boolean; raw?: boolean; text?: boolean })}
  <div class="price-row">
    <span class="price-row-label" class:price-row-large={props.large}>{props.label}</span>
    <div class="price-row-right">
      <span class="price-row-val" class:price-row-val-large={props.large} class:price-row-val-text={props.text}>{props.value}</span>
      {#if !props.raw}<span class="price-row-unit">원</span>{/if}
    </div>
  </div>
{/snippet}

<style>
  /* ══ Reset & Root ══ */
  :global(body) {
    margin: 0;
    font-family: var(--font-kr);
    background: var(--cs-lilac);
  }

  .cart-root {
    /* 2026-08-26 확정 패턴 재적용(회귀 수정) — PC 반응형 모바일 시뮬레이션에서 스크롤
       최하단 도달 시 브라우저 툴바 숨김/재출현으로 100vh 값이 매번 재계산돼 화면이 미세하게
       잔떨림하는 잘 알려진 모바일 100vh 버그. account/profile(.page-root)·contract/complete·
       contract/expired(.page)와 동일하게 100dvh로 고정 — 임의로 100vh로 되돌리지 말 것.
       .cart-footer의 env(safe-area-inset-bottom)는 별개의 "고정 하단바 전용" 패턴이라
       이 규칙과 무관, 그대로 유지. */
    min-height: 100dvh;
    background: var(--cs-lilac);
    display: flex;
    flex-direction: column;
    font-family: var(--font-kr);
  }

  /* ══ Header ══ */
  .sub-gnb-b {
    position: sticky;
    top: 0; /* GNB-less 페이지 표준 — +layout.svelte가 /cart에서 GNB 미렌더, SubGnb noGnbOffset·§13-2와 동일 */
    z-index: 50;
    background: transparent;
    border-bottom: none;
    /* 모바일: SubGnb가 대체 — 헤더 숨김 */
    display: none;
  }
  @media (min-width: 768px) {
    .sub-gnb-b { display: block; }
  }
  .sub-gnb-b-inner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 30px;
    width: 100%;
    max-width: var(--layout-pc-max);
    margin: 0 auto;
    padding: 20px var(--layout-pc-pad);
    flex-wrap: nowrap;
    box-sizing: border-box;
  }
  /* 2026-09-21(Stephen 지시) — PC 전용 서브 GNB(sub-gnb_navi_b) 표준 규격 축소 3종.
     이 컴포넌트는 PC 전용(모바일 display:none)이라 §23의 "모바일 대비 한 단계" 비교
     대상이 없어, 기존 PC 유일값 자체를 한 단계씩 낮췄다.
     ① 배경 박스(.sub-gnb-b-pill) 상하 패딩 30% 축소(20px→14px) + min-height도 비례
        축소(62px→43px, 패딩만 줄이고 min-height를 그대로 두면 높이가 실제로 안 줄어듦)
     ② 화살표 아이콘(.sub-gnb-b-arrow) 50% 축소(22×18 → 11×9)
     ③ "Back" 라벨(.sub-gnb-b-back) 한 단계 축소(16px→14px, --text-pc-title-16 →
        --text-pc-body-14) / "Order items" 타이틀(.sub-gnb-b-title) 한 단계 축소
        (20px→18px) — 20px짜리 영문메뉴 서체(--font-en-display) 전용 하위 토큰이 없어
        font-size만 개별 override, family는 기존 shorthand가 이미 지정한 값 그대로 유지.
     이 페이지(cart)와 payment/success/dev 페이지 둘 다 동일 인라인 패턴을 공유하므로
     ("페이지 인라인" 컴포넌트, 공유 .svelte 파일 아님) 양쪽에 동일하게 반영. */
  .sub-gnb-b-pill {
    background: rgba(225, 222, 243, 0.4);
    border: none;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 14px 40px;
    border-radius: var(--radius-lg);
    width: 100%;
    max-width: none;
    min-width: 0;
    min-height: 43px;
    flex: 1 1 auto;
    box-sizing: border-box;
    color: var(--cs-text);
    transition: background 0.2s;
  }
  .sub-gnb-b-pill:hover { background: rgba(225, 222, 243, 0.85); }
  .sub-gnb-b-pill-left {
    display: flex;
    align-items: center;
    gap: 9px;
    min-width: 0;
  }
  .sub-gnb-b-arrow {
    width: 11px;
    height: 9px;
    flex-shrink: 0;
  }
  .sub-gnb-b-plus {
    font: var(--text-pc-body-14);
    color: var(--cs-text);
    flex-shrink: 0;
    line-height: 1;
  }
  /* 상품 목록 바로 아래 '+ 상품추가하기' — front-uiux §5 보조 버튼(.cs-btn-secondary) 값 복사 */
  .add-product-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    height: 50px;
    margin-top: 30px;
    padding: 0 30px;
    /* 2026-11-12(Stephen 지시 '좀 더 옅게'): purple-60(--cs-purple-light) → purple-20(--cs-purple-pale). 옅은 배경에 흰 글자는 대비가 부족해 글자색을 --cs-purple-dark 로 함께 지정 */
    background: var(--cs-purple-pale);
    color: var(--cs-purple-dark);
    border: none;
    border-radius: var(--radius-xl);
    font: var(--text-pc-title-16);
    cursor: pointer;
    transition: background 0.15s;
    white-space: nowrap;
  }
  .add-product-btn:hover { background: var(--cs-purple-op10); }
  @media (max-width: 640px) {
    /* 2026-11-12(Stephen 지시): 모바일 마지막 상품 카드↔'+ 상품추가하기' 사이 여백 축소 — 리스트 gap 30px + 버튼 margin-top 30px = 60px → (30% 축소) 42px(margin-top 12px) → (20% 추가 축소) 33.6px(margin-top 3.6px) */
    .add-product-btn { height: 44px; padding: 0 20px; font: var(--text-m-body-16B); margin-top: 3.6px; }
  }
  .sub-gnb-b-back {
    font: var(--text-pc-body-14);
    color: var(--cs-text);
    white-space: nowrap;
  }
  .sub-gnb-b-title {
    font: var(--text-pc-menu-en-20);
    font-size: 18px;
    color: var(--cs-text);
    flex-shrink: 0;
    white-space: nowrap;
  }

  /* ══ Main ══ */
  .cart-main {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 50px 0;
  }
  .cart-content {
    width: 100%;
    max-width: 1240px;
    padding: 0 20px;
    display: flex;
    flex-direction: column;
    gap: 50px;
    box-sizing: border-box;
  }

  /* ══ Section ══ */
  .cs-section {
    display: flex;
    flex-direction: column;
    gap: 30px;
  }
  .sec-header {
    display: flex;
    align-items: center;
    padding: 20px 40px;
  }
  .sec-title {
    font-family: var(--font-en-display);
    font-size: 20px;
    color: var(--cs-text);
    line-height: 1.6;
  }
  /* ══ 모바일 전용(<641px) 카트 목록 — 상품별 개별 카드 (기존 레이아웃) ══ */
  .mobile-cart-list {
    display: flex;
    flex-direction: column;
    gap: 30px;
  }
  @media (min-width: 641px) {
    .mobile-cart-list { display: none; }
  }

  /* ══ PC 전용(≥641px) 마스터-디테일 레이아웃: 상품목록(좌) / 대여옵션 DetailPanel(우) — CMS /cms/products 구조 동일 ══ */
  .master-detail {
    display: none;
  }
  @media (min-width: 641px) {
    .master-detail {
      display: flex;
      flex-direction: row;
      gap: 16px;
      align-items: flex-start;
    }
  }

  /* 카드 목록 패널 */
  .list-pane {
    width: 100%;
    min-width: 0;
    display: flex;
    flex-direction: column;
    transition: width 0.22s ease;
  }
  @media (min-width: 641px) {
    /* 목록(좌) : 상세(우) = 5:5 비율 */
    .list-pane.narrow { width: auto; flex: 1 1 0; }
  }

  /* 카드 목록 */
  .card-list {
    display: flex;
    flex-direction: column;
    gap: 40px;
  }

  /* 상품 리스트 카드 */
  .item-card {
    position: relative;
    display: flex;
    align-items: stretch;
    background: white;
    /* app.css --radius-lg는 "배지·날짜 행"용 토큰(20px)이지 카드용이 아님 — 이 카드는
       같은 화면의 .order-card(흰 카드, --radius-2xl 50px)와 동일한 흰 카드 계열이라
       --radius-2xl로 통일(2026-08-17, front-uiux.md §4 문서표 대신 app.css 실제
       토큰 주석 기준 — 지난 .order-card 정정과 동일 원칙) */
    border-radius: var(--radius-2xl, 50px);
    box-shadow: 0px 1px 2px rgba(0,0,0,0.06);
    border: 1.5px solid transparent;
    transition: background 0.15s, border-color 0.15s;
    flex-shrink: 0;
    overflow: hidden;
    /* front-uiux.md §카드형 레이아웃 상하 패딩 — PC 30px(2026-08-17 확정). 이 카드는
       PC 전용(master-detail display:none 이하 641px)이라 모바일 20px 값은 해당 없음.
       좌우는 기존 spacing 토큰(20px) 그대로 유지 */
    /* 2026-08-18: 상단 83px로 재확대 — .item-card-topbar(체크박스+삭제)와 .item-card-body
       콘텐츠 시작선 사이 여백을 실측 기준 30px로 확보. PC 전용 컴포넌트(master-detail
       display:none 이하 641px)라 이 값은 PC 반응형에만 적용됨 — 별도 모바일 오버라이드
       불필요. 좌우/하단은 기존 표준값(20px/30px) 그대로 유지 */
    padding: 83px var(--spacing-5, 20px) 30px;
  }
  /* 결제 포함 체크박스 + 삭제 버튼 묶음(2026-08-18) — 기존엔 각자 독립적으로 카드 좌/우
     상단에 absolute 배치돼 있던 것을 하나의 상단바(.item-card-topbar)로 그룹화. 카드
     (BG 영역) 최상단에 고정 — 옵션상품이 늘어나 카드가 길어져도 항상 카드 첫 줄 높이에
     맞춰 고정된다. 12px = 카드 패딩(20px) - 버튼 자체 여백(8px), 콘텐츠 여백과 시각적으로
     정렬 */
  .item-card-topbar {
    position: absolute;
    /* 2026-08-18: 카드 BG 최상단과의 여백을 12px → 20px로 확대(체크박스 버튼 높이
       28px 기준 하단 끝이 정확히 콘텐츠 시작선(padding-top 48px)에 닿아 여전히
       겹치지 않음) */
    top: 20px;
    /* 2026-09-21(Stephen 지시) — PC 전용 카드 상단바(모바일 OrderCard의 .card-top-row와
       완전히 별개 컴포넌트라 이 규칙 자체가 이미 PC 전용) 좌우 여백 10px 추가 확대
       (12px → 22px). */
    left: 22px;
    right: 22px;
    z-index: 1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    /* 2026-08-18: 좌우 8px 추가 — 기존 left/right:12px(카드 기준 절대 인셋)에 더해
       버튼 자체를 안쪽으로 8px 밀어 총 20px 여백(top:20px와 동일 수준)으로 정렬 */
    padding: 0 8px;
  }
  /* 결제 포함 체크박스(PC) — 모바일 .card-top-row .checkbox-btn과 동일 위치(카드 좌상단)·
     동일 아이콘(checkbox-svg 20px, PC 폼 체크박스와 이미 같은 크기 재사용)로 노출
     (2026-08-18 — 기존엔 PC 카드에 체크박스가 없어 전체 배경색 변화로만 선택을 표현했음,
     모바일과 시각적으로 통일) */
  .item-card-check {
    background: none;
    border: none;
    cursor: pointer;
    padding: 4px;
  }
  .item-card:hover { background: var(--cs-lilac); }
  /* 결제 포함 여부(item.checked) — 이전 세대 체크박스 아이콘 UI 대체, 카드 자체 배경색으로 표현 */
  .item-card.selected { background: var(--cs-purple-op10); }
  .item-card-body {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    /* 2026-08-25: 본상품↔옵션카드 사이 여백 30% 축소(14px → 9.8px, 모바일 30px→21px과
       동일 비율) — 이 컨테이너는 자식이 top-row+옵션리스트 둘뿐이라 gap 자체가 곧
       그 사이 여백이라 직접 축소해도 다른 간격에 영향 없음 */
    gap: 9.8px;
    flex: 1;
    min-width: 0;
    padding: 0 34px 0 12px;
    background: transparent;
    border: none;
    cursor: pointer;
    text-align: left;
  }
  .item-card-top-row {
    display: flex;
    align-items: center;
    /* 2026-08-18: 이미지~정보 여백 2배 확대(15px → 30px). 이 카드는 PC 전용 컴포넌트
       (master-detail display:none 이하 641px)라 모바일 대응 인스턴스가 별도로 없음 —
       이 값 자체가 PC 반응형 적용값 */
    gap: 30px;
    width: 100%;
    /* 2026-08-18: 641px 근처의 좁은 PC창(list-pane+detail-pane 분할로 카드 자체 폭이
       매우 좁아지는 구간)에서 .item-info(min-width:0)가 계속 짜부라지다가 배지 행
       (.item-info-top)만 2줄로 줄바꿈돼 정보 열 높이가 108px 썸네일보다 커지고, 그
       결과 하단 수량 스테퍼가 썸네일 바닥선 아래로 삐져나와 보이던 결함 — flex-wrap
       추가 + 아래 .item-info min-width 플로어로, 공간이 부족하면 배지만 어색하게
       줄바꿈되는 대신 정보 블록 전체가 깔끔하게 썸네일 아래 새 줄로 내려가도록 변경 */
    flex-wrap: wrap;
  }
  .item-thumb-wrap {
    flex-shrink: 0;
    width: 108px;
    height: 108px;
    border-radius: var(--radius-md, 15px);
    overflow: hidden;
    background: #F2F2F8;
  }
  .item-thumb { width: 108px; height: 108px; object-fit: cover; display: block; }
  .item-info { flex: 1; min-width: 180px; display: flex; flex-direction: column; gap: 6px; }
  .item-info-top { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  /* 2026-08-18: /products/[id] 상세페이지 .price-row("Day 72,000원 / 12H 52,000원")
     레이아웃을 그대로 가져와 기존 dur-badge/fee-badge(단일 배지 2개) 표시를 대체 —
     반응형별(모바일 기본값/PC ≥641px) 폰트·컬러 토큰도 원본 그대로 반영. 이 카드는
     PC 전용(master-detail, ≥641px)이라 실제로는 PC 분기값만 보이지만, 원본과 동일하게
     양쪽 다 정의해둠 */
  /* 2026-08-18(수정): 클래스명이 기존 무관한 .price-row(대여요금/배송요금 라인아이템
     행, justify-content:space-between 포함)와 충돌해 "/" 구분자가 우측으로 밀려나는
     등 스타일이 오염되고 있었음 — dual-price-row로 개명해 충돌 해소(같은 이유로
     .price-period-label도 price-unit-label로 개명 완료) */
  .dual-price-row {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--cs-red-badge);
    flex-wrap: wrap;
  }
  .price-unit { display: flex; align-items: baseline; gap: 4px; }
  .price-unit-label { font: var(--text-m-script-12); }
  @media (min-width: 641px) { .price-unit-label { font: var(--text-pc-ad-kr-22); } }
  /* 2026-08-18: 카드 폭에 맞춰 축소(모바일 24px→14px, PC 35px→18px) — 참조 페이지의
     히어로급 가격 크기는 이 컴팩트 카드 행에는 과했음 */
  .price-amount {
    font-family: var(--font-kr-heading);
    font-weight: 700;
    font-size: 14px;
  }
  @media (min-width: 641px) { .price-amount { font-size: 18px; } }
  .price-currency { font: var(--text-m-script-12); }
  @media (min-width: 641px) { .price-currency { font: var(--text-pc-ad-kr-22); } }
  /* 2026-08-18: 옵션카드(.dual-price-row--opt)와 동일 수준으로 본상품 dual-price-row도
     한 단계 더 축소 — 위 font: 토큰(라벨/통화) 위에 font-size만 덮어써서 폭 좁힘.
     PC(≥641px)만 이 축소값 유지 */
  /* 2026-11-13(Stephen 지시): PC 'Day'·'12H' 라벨을 기본 폰트(--font-kr)로 — 광고용 헤딩 폰트 토큰(--text-pc-ad-kr-22)의 글꼴만 걷어내고 크기(11px)·굵기(500)는 기존 유지 */
  @media (min-width: 641px) { .price-unit-label { font-family: var(--font-kr); font-size: 11px; } }
  @media (min-width: 641px) { .price-amount { font-size: 13px; } }
  /* 2026-11-13(Stephen 지시): PC 본상품 금액 숫자도 모바일과 같은 숫자 전용 폰트(D-DIN, 한글 대체 포함)·900(0.5px 외곽선) — 크기(13px)·색 기존 유지. 옵션 카드(--opt)는 모바일과 같이 제외 */
  @media (min-width: 641px) {
    /* 2026-11-13(Stephen 지시): 한 사이즈 크게 두 번 — 13px → 14px → 16px(PC 토큰 사다리 12→14→16) */
    .dual-price-row:not(.dual-price-row--opt) .price-amount { font-family: 'D-DIN Exp', var(--font-kr-heading); font-weight: 900; font-size: 16px; -webkit-text-stroke: 0.5px currentColor; }
  }
  /* 2026-11-13(Stephen 지시): PC '원'도 'Day'·'12H' 라벨과 같이 기본 폰트(--font-kr) — 크기(11px)·굵기(500) 기존 유지 */
  @media (min-width: 641px) { .price-currency { font-family: var(--font-kr); font-size: 11px; } }
  /* 2026-08-18: 모바일 반응형만 한 단계 큰 폰트 토큰값으로 재확대 — price-unit-label/
     price-currency는 위 10px 오버라이드를 제거해 원래 선언된 토큰(--text-m-script-12,
     12px)으로 복귀(폰트 타입은 그대로 유지, 크기만 한 단계 큰 기존 토큰값 적용).
     price-amount는 토큰화된 속성이 아니라 family+weight를 그대로 유지한 채
     font-size만 12px→14px로 확대
     2026-08-19(QA 발견·수정): 이 규칙에 미디어쿼리 스코프가 빠져 있어 "모바일만"이라는
     주석 의도와 달리 PC(≥641px)에서도 항상 이 14px이 위 1922행의 13px을 덮어쓰고
     있었음 — 원래 의도대로 모바일 전용으로 스코프 추가 */
  @media (max-width: 640px) { .price-amount { font-size: 14px; } }
  .price-sep { font: var(--text-m-script-14); color: var(--cs-red-badge); }
  .item-name {
    /* 2026-08-18: --text-m-htitle-24B 스타일(900 Black)을 반영하되, 이 카드 규모에 맞춰
       18px(중간 크기) 버전인 신설 토큰 --text-m-htitle-18B 적용(app.css 참고) */
    font: var(--text-m-htitle-18B);
    color: var(--cs-text);
    margin: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* 대여옵션 DetailPanel — 목록(좌) : 상세(우) = 5:5 비율 */
  .detail-pane {
    flex: 1 1 0;
    min-width: 0;
    width: 100%;
  }

  /* ══ Order Card (DetailPanel 내부 카드) ══ */
  .order-card {
    background: white;
    /* front-uiux.md §4 "카드(대)" PC값 — 50px(--radius-2xl). Mobile은 30px로 의도적으로
       다름(@media max-width:640px 오버라이드 참고, 2026-08-17 Stephen 확정) */
    border-radius: var(--radius-2xl, 50px);
    width: 100%;
    box-sizing: border-box;
  }
  /* 결제 포함 여부(item.checked) — PC .item-card.selected와 동일 배경색 토큰 적용(2026-08-18,
     기존엔 모바일만 흰색 고정이라 선택 상태가 카드 배경에 반영되지 않았음) */
  .order-card.selected { background: var(--cs-purple-op10); }
  .order-card-inner {
    display: flex;
    flex-direction: column;
    gap: 50px;
    padding: 40px;
  }
  /* 2026-08-19: front 표준 디자인 시스템(카드(중) 티어) 기준으로 라운드값 축소
     (--radius-2xl 50px → --radius-xl 30px, PC·모바일 공용) + 아이콘 추가로 세로폭
     2배 확대(패딩 40px→60px + 아이콘+간격+텍스트 레이아웃) */
  .empty-card {
    border-radius: var(--radius-xl, 30px);
    padding: 60px 40px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 16px;
    text-align: center;
  }
  .empty-icon { width: 56px; height: auto; flex-shrink: 0; }
  .empty-text { color: var(--cs-text-light); font-size: 16px; font-weight: 500; }

  /* Card top row (모바일 개별 카드 전용) */
  .card-top-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .checkbox-btn {
    background: none;
    border: none;
    cursor: pointer;
    padding: 0;
    flex-shrink: 0;
  }
  .checkbox-btn-terms { color: var(--cs-purple-op10); display: flex; align-items: center; justify-content: center; }
  .checkbox-btn-terms.checked { color: var(--cs-purple); }
  /* 크기는 CheckIcon 기본값(모바일 22×15 / PC 18×12) — 화면별로 다르면 아래처럼 --check-w/--check-h 로 지정 */
  /* 2026-09-16(Stephen 지시) — 모바일 상품카드(OrderCard, card-top-row)의 체크박스를
     PC .item-card-check와 동일한 곡선 아이콘으로 통일하면서, 크기는 PC 값(18×12px)의
     110%(19.8×13.2px)로 지정 — 위 22×15px(다른 checkbox-btn-terms 사용처의 모바일 기본값)
     보다 이 컨텍스트 전용값이 더 구체적인 선택자라 우선 적용됨. 이 카드는 모바일에서만
     렌더링되므로(PC는 .item-card가 대신 노출) 별도 미디어쿼리 불필요. */
  .card-top-row .checkbox-btn-terms { --check-w: 19.8px; --check-h: 13.2px; }
  .delete-btn {
    background: none;
    border: none;
    cursor: pointer;
    padding: 8px;
    opacity: 1;
    transition: opacity 0.2s;
  }
  .delete-btn:hover { opacity: 0.6; }

  /* ══ Product Row ══ */
  .product-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 20px;
  }
  .product-img {
    width: 150px;
    height: 150px;
    border-radius: 30px;
    overflow: hidden;
    background: #F2F2F8;
    flex-shrink: 0;
  }
  .product-img img { width: 100%; height: 100%; object-fit: cover; }
  /* 2026-08-18: 기존엔 .product-img/.product-meta/.qty-wrap이 .product-row의 flex 자식
     3개로 나란히 있어, 좁은 화면에서 수량 스테퍼가 나머지와 무관하게 자기 혼자 다음 줄로
     떨어져 나가 시각적으로 붕 떠 보이던 결함 — .product-meta+.qty-wrap을 이 래퍼 하나로
     묶어 "이미지 | 정보그룹(이름·기간탭·가격·배지·수량)" 2열 구조로 재구성 */
  .product-info-group {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 0 20px;
  }
  .product-name {
    /* 2026-08-18: 한 단계 큰 토큰으로 교체(--text-m-title-18B 18px Bold →
       --text-m-htitle-24B 24px Black) — font 축약형이 weight/line-height도 함께 지정 */
    font: var(--text-m-htitle-24B);
    color: var(--cs-text);
    letter-spacing: -0.3px;
    margin: 0 0 5px;
    word-break: break-word;
  }
  /* ══ 옵션상품 하위 카드 — Figma(node 2447:12056) 기준: 본상품과 동일한 크기/폰트를 쓰고
     연결선(ㄴ)만으로 하위 관계를 표시. 12H/24H 이중가격·수량 스테퍼는 옵션상품에 해당
     데이터·기능이 없어 제외(이름·수량·합계금액·썸네일만 정직하게 표시) */
  .option-subcard-list {
    display: flex;
    flex-direction: column;
    gap: 20px;
    width: 100%;
  }
  .option-subcard {
    position: relative;
    display: flex;
    align-items: center;
    gap: 20px;
    width: 100%;
    margin-left: 40px;
    padding: 16px 20px;
    background: color-mix(in srgb, var(--cs-purple-pale) 25%, var(--cs-purple-op10));
    border-radius: 30px;
    box-sizing: border-box;
  }
  /* 옵션 삭제 X — 본상품 카드 X(.delete-btn)와 같은 모양, 카드 우상단에 한 단계 작게 */
  .opt-delete-btn {
    position: absolute;
    top: 12.6px;
    right: 12px;
    padding: 6px;
    line-height: 0;
    z-index: 1;
  }
  .opt-delete-btn:disabled { opacity: 0.4; cursor: default; }
  .option-subcard--compact .opt-delete-btn { top: 7.8px; right: 8px; padding: 4px; }
  .option-subcard .option-label-row { padding-right: 22px; }
  /* 구성상품 펼침 화살표 — 삭제 X 아래, 카드 우측. 누름 영역(위로 6.5px)이 삭제 X와 겹치지 않는 높이를 유지한다. 화살표가 있는 카드만 이름·가격·수량 영역 우측을 비운다 */
  .option-subcard { --bct-icon-top: 44px; --bct-icon-right: 8px; --bct-icon-shift: 0; --bct-list-gap: 8px; }
  .option-subcard--compact { --bct-icon-top: 34px; --bct-icon-right: 4px; }
  .option-subcard:has(:global(.bct-btn--icon)) .option-subcard-info { padding-right: 28px; }
  .option-subcard:has(:global(.bct-btn--icon)) .option-label-row { padding-right: 0; }
  /* 카드 면이 옅은 퍼플이라 사진 없는 구성상품의 빈 칸이 묻히지 않게 흰 면 */
  .option-subcard :global(.bct-thumb) { width: 46.8px; height: 46.8px; background: var(--cs-white); }
  .option-subcard-connector {
    position: absolute;
    left: -40px;
    top: 50%;
    transform: translateY(-50%);
    pointer-events: none;
  }
  /* 본상품 .product-img와 동일 크기(150×150, radius 30px) */
  .option-subcard-img {
    width: 150px;
    height: 150px;
    border-radius: 30px;
    overflow: hidden;
    background: #EDEDF2;
    flex-shrink: 0;
  }
  .option-subcard-img img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .option-subcard-info {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  /* 본상품 .product-name과 동일 스타일 */
  .option-subcard-name {
    font-size: 18px;
    font-weight: 700;
    color: var(--cs-text);
    line-height: 1.6;
    letter-spacing: -0.3px;
    margin: 0;
    word-break: break-word;
  }
  /* 옵션상품 "필수"/"최소 1개 선택"/"배송대여 불가" 배지 — products/[id] 옵션선택 UI
     (.option-badges/.opt-badge*)와 동일 스타일 재사용(2026-09-05, 카트 화면 미노출 결함 수정) */
  .option-label-row {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .option-badges {
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
  }
  .opt-badge {
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: var(--radius-full);
    font-size: 11px;
    font-weight: 600;
    line-height: 1.6;
    white-space: nowrap;
  }
  .opt-badge--required,
  .opt-badge--min-select {
    background: rgba(59,47,138,0.10);
    color: var(--cs-purple);
  }
  .opt-badge--no-delivery {
    background: var(--cs-surface-gray);
    color: var(--cs-text-mid);
  }
  /* 2026-08-18: 옵션상품도 본상품과 동일한 Day/12H price-row로 통일.
     옵션 카드 규모(본상품보다 작음)에 맞춰 price-amount 등 폭 축소.
     2026-09-03(Stephen 확정, 위 8/18 "기간별 요금 없음" 결정 번복): 옵션도 unit_price를
     "1일" 기준가, unit_price/2(반올림)를 "12시간" 기준가로 보고 본상품과 동일한 12시간
     블록 산식(calcRentalFee, itemOptionsAmount)을 적용 — 이제 Day/12H 두 값이 서로 다르게
     표시된다(과거엔 옵션에 기간 개념이 없어 양쪽에 동일 unitPrice*qty를 표시했었음). */
  /* 2026-08-18: 본상품 price-amount/label/currency도 이 옵션 규격과 동일하게
     맞춰져(위 본상품 규칙 참고) 폰트 크기 오버라이드는 더 이상 필요 없음 — gap만
     옵션 카드 쪽이 좁게 유지 */
  /* 2026-08-24: 좁은 화면에서 option-subcard-bottom(가격+수량 한 행)이 빠듯할 때, 이 내부
     dual-price-row 자체가 먼저 wrap되어 "Day 23,000원 /"가 어색하게 줄바꿈되던 결함 —
     당시엔 nowrap으로 막고 폰트만 축소했으나, 2026-08-26 재발(카드 우측 밖으로 실제 overflow,
     컬럼 폭이 그 사이 144.6px까지 더 좁아져 폰트를 8px대까지 낮춰야 겨우 맞는 수준이라
     가독성 훼손 없이는 더 축소 불가) — "/"를 두 번째 price-unit과 하나의 그룹
     (.price-unit-group)으로 묶어 wrap을 다시 허용, wrap 시 "/"가 줄 끝에 혼자 남지 않고
     두 번째 값과 함께 다음 줄로 내려가도록 구조 변경 */
  .dual-price-row--opt { gap: 6px; flex-wrap: wrap; }
  .price-unit-group { display: flex; align-items: center; gap: 6px; }
  /* 2026-08-25: 위 전역 .price-amount(모바일 14px)/.price-unit-label·.price-currency(12px)가
     옵션카드의 좁은 컬럼 폭(~190px)엔 너무 커서, nowrap인 이 가격 행이 카드 우측 밖으로
     밀려나가던 결함(실측: 컬럼 191px인데 행 자체 폭 212.6px) — 옵션카드 전용으로만 한 단계
     축소해 컬럼 폭 안에 들어오도록 수정. 본상품 dual-price-row(옵션 없는 클래스)는 영향 없음 */
  @media (max-width: 640px) {
    .dual-price-row--opt .price-amount { font-size: 12px; }
    .dual-price-row--opt .price-unit-label,
    .dual-price-row--opt .price-currency { font-size: 10px; }
    .dual-price-row--opt .price-unit { gap: 2px; }
  }
  /* 옵션상품 수량 조절 — 본상품 .qty-wrap과 동일 인터랙션 패턴(± 버튼) 축소 적용 */
  .option-subcard-bottom {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }
  .opt-qty-ctrl {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-shrink: 0;
  }
  .opt-qty-arrow {
    background: none;
    border: none;
    cursor: pointer;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 14px;
    font-weight: 700;
    line-height: 1;
    color: var(--cs-text-dark, #444444);
    transition: background 0.2s;
    flex-shrink: 0;
  }
  .opt-qty-arrow:hover:not(:disabled) { background: rgba(0,0,0,0.06); }
  .opt-qty-arrow:disabled { opacity: 0.35; cursor: not-allowed; }
  /* 2026-09-21(Stephen 지시) — 수량 숫자 전용 서체(D-DIN Exp, 500) 적용 + 폰트 크기를
     본상품 수량 숫자(.qty-num--optstyle, 13px)와 동일하게 통일(기존 10px에서 확대).
     패딩·최소폭 등 레이아웃 값은 요청 범위 밖이라 변경하지 않음. */
  .opt-qty-num {
    background: var(--cs-white, #fff);
    border-radius: 10px;
    padding: 7px 5px;
    font-size: 13px;
    font-weight: 500;
    font-family: var(--font-en-d-din);
    color: var(--cs-text, #100B32);
    letter-spacing: -0.5px;
    line-height: 2;
    min-width: 62px;
    text-align: center;
  }

  /* 컴팩트 버전 — ItemListCard(PC 목록행) 전용. 이 카드 자체가 이미 축소형(.item-thumb 90px)
     이므로 "본상품과 동일 크기" 기준을 이 카드의 실제 크기(90px)에 맞춰 적용 */
  .option-subcard-list--compact { gap: 10px; margin-top: 4px; }
  .option-subcard--compact {
    margin-left: 30px;
    padding: 10px 14px;
    gap: 14px;
    border-radius: 20px;
  }
  .option-subcard--compact .option-subcard-connector {
    left: -30px;
  }
  /* 본상품 .item-thumb-wrap과 동일 크기(90×90, radius var(--radius-md)) */
  .option-subcard--compact .option-subcard-img {
    width: 90px;
    height: 90px;
    border-radius: var(--radius-md, 15px);
  }
  /* 본상품 .item-name과 동일 스타일 */
  .option-subcard--compact .option-subcard-name {
    font: var(--text-pc-body-14);
    color: var(--cs-text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .option-subcard--compact .opt-qty-arrow { width: 22px; height: 22px; font-size: 14px; }
  .option-subcard--compact .opt-qty-num {
    border-radius: 10px;
    padding: 7px 5px;
    font-size: 10px;
    letter-spacing: -0.5px;
    line-height: 2;
    min-width: 62px;
  }

  /* ══ Duration Type Tabs ══ */
  /* 2026-08-18: 비활성 상태로 숨김(삭제 아님, Stephen 확인) — 마크업·로직은 보존해
     추후 "대여예약옵션" 통합 편집기에 편입 시 이 규칙만 제거하면 즉시 재활성 가능 */
  .dur-tabs.dur-tabs-disabled { display: none; }
  .dur-tabs {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    margin: 4px 0 2px;
  }
  .dur-tab {
    padding: 5px 11px;
    border-radius: var(--radius-full);
    border: 1.5px solid var(--cs-lilac);
    background: transparent;
    font-size: 12px;
    font-weight: 700;
    color: var(--cs-text-mid);
    cursor: pointer;
    min-height: 30px;
    line-height: 1;
    transition: background 0.15s, border-color 0.15s, color 0.15s;
  }
  .dur-tab:hover:not(.dur-tab-active) {
    background: var(--cs-lilac);
    border-color: var(--cs-purple-pale, #d0c8f0);
  }
  .dur-tab-active {
    background: var(--cs-purple);
    border-color: var(--cs-purple);
    color: white;
  }

  /* ══ Quantity Control ══ */
  .qty-wrap {
    display: flex;
    align-items: center;
    gap: 15px;
    flex-shrink: 0;
  }
  .qty-ctrl {
    display: flex;
    align-items: center;
    gap: 30px;
    padding: 0 10px;
  }
  .qty-arrow {
    background: none;
    border: none;
    cursor: pointer;
    width: 32px;
    height: 32px;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: background 0.2s;
  }
  .qty-arrow:hover { background: #F0F0F0; }
  .qty-num {
    background: var(--cs-lilac);
    border-radius: 10px;
    padding: 10px 20px;
    font-size: 14px;
    font-weight: 700;
    color: var(--cs-text);
    letter-spacing: -0.5px;
    line-height: 2;
    min-width: 44px;
    text-align: center;
  }
  /* 2026-08-18: 모바일 본상품 수량조절 UI를 옵션상품(.opt-qty-ctrl) 스타일로 교체
     (SVG 화살표 → 텍스트 −/+ 문자, 최소수량 시 비활성 상태 추가) + 30% 확대 배치.
     신규 모디파이어 클래스로 분리해 PC ItemListCard(.qty-wrap--sm, 여전히 SVG 사용)에는
     영향 없음 — opt-qty-arrow(22px/14px)·opt-qty-num(패딩 2px 10px/12px/최소폭22px)
     기준값에 ×1.3 적용 */
  /* 2026-08-24: 모바일(OrderCard, 화살표 29px)도 PC ItemListCard(화살표 22px, 아래
     .qty-wrap--sm 스코프)와 동일한 숫자칸:화살표 비율(min-width 62/22 ≈ 2.82배)로 확대 —
     화살표가 22→29px(×1.318)이므로 나머지 값도 동일 배율로 스케일 */
  .qty-ctrl--optstyle { gap: 13px; }
  .qty-arrow--optstyle {
    width: 29px;
    height: 29px;
    font-size: 18px;
    font-weight: 700;
    line-height: 1;
    color: var(--cs-text-dark, #444444);
  }
  .qty-arrow--optstyle:hover:not(:disabled) { background: rgba(0,0,0,0.06); }
  .qty-arrow--optstyle:disabled { opacity: 0.35; cursor: not-allowed; }
  /* 2026-09-21(Stephen 지시) — 수량 숫자 전용 서체(D-DIN Exp, 500) 적용. 기존
     font-weight:700 → 500로 함께 조정(요청값 그대로). 이 클래스는 PC ItemListCard
     축소판(.qty-wrap--sm .qty-num--optstyle, font-size만 10px로 별도 오버라이드)과도
     공유되므로 서체·굵기 변경이 그쪽에도 동일하게 반영됨(동일한 "수량 숫자" UI이므로 의도된
     적용). */
  .qty-num--optstyle {
    background: var(--cs-white, #fff);
    border-radius: 13px;
    padding: 9px 7px;
    font-size: 13px;
    font-weight: 500;
    font-family: var(--font-en-d-din);
    color: var(--cs-text, #100B32);
    letter-spacing: -0.5px;
    line-height: 2;
    min-width: 82px;
    text-align: center;
  }
  /* PC ItemListCard 전용 축소 스케일(30% 작게) — 모바일 OrderCard의 기본 .qty-wrap 크기는 그대로 유지
     2026-08-24: 옵션상품(.opt-qty-ctrl) 수량 UI(텍스트 −/+)와 동일 스타일로 통일(기존 SVG 화살표 폐기) */
  .qty-wrap--sm { gap: 10px; justify-content: flex-start; }
  .qty-wrap--sm .qty-ctrl--optstyle { gap: 10px; padding: 0; }
  .qty-wrap--sm .qty-arrow--optstyle { width: 22px; height: 22px; font-size: 14px; }
  /* 수량표시 폼(qty-num) 좌우 패딩 5px(2026-08-24 Stephen 확정 — 이전 28px→0→5px) */
  .qty-wrap--sm .qty-num--optstyle { padding: 7px 5px; font-size: 10px; min-width: 62px; border-radius: 10px; }

  /* ══ Accordions ══ */
  .accordions {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .acc-item { display: flex; flex-direction: column; }
  .acc-head {
    background: var(--cs-lilac);
    border: none;
    cursor: pointer;
    border-radius: var(--radius-lg, 20px);
    padding: 30px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    text-align: left;
    transition: background 0.2s;
  }
  .acc-head:hover { background: #D9D6F0; }
  /* 판매전용 단독 카트 '주문설정' — 접히지 않는 단일 항목이라 클릭·호버 반응 없음 */
  .acc-head-static { cursor: default; box-sizing: border-box; }
  .acc-head-static:hover { background: var(--cs-lilac); }
  .acc-label {
    font-size: 18px;
    font-weight: 400;
    color: var(--cs-purple-dark);
    letter-spacing: -0.3px;
    line-height: 1.6;
  }
  .acc-head-right {
    display: flex;
    align-items: center;
    gap: 20px;
  }
  .acc-value {
    font: var(--text-pc-title-18);
    color: var(--cs-purple-dark);
  }
  /* 미선택 상태(수령/반납 방식 아직 안 고름) — 선택완료 상태(--cs-purple-dark)와 구분되는
     그레이 톤(2026-09-04, Stephen 요청). 날짜 미선택(.period-unset)은 경고 성격의 red 톤을
     쓰지만, 이건 "아직 안 골랐을 뿐"인 중립 상태라 placeholder에 쓰는 --cs-text-light 재사용. */
  .acc-value-unset {
    color: var(--cs-text-light);
  }
  .acc-body {
    padding-top: 30px;
    /* overflow는 지정하지 않음 — transition:slide가 애니메이션 중에만 자체적으로 clip 처리.
       여기서 overflow:hidden을 고정하면 달력/시간 팝업(.cal-layer/.time-layer, position:absolute)이
       아코디언 높이를 넘어서는 부분에서 배경까지 잘려 보이는 문제가 있었음. */
  }
  .rotate-180 { transform: rotate(180deg); }
  /* 대여 방법 아코디언이 닫혔을 때의 수령일·시간 요약(2026-09-03) — 열림 상태의
     acc-body(padding-top:30px)와 유사한 간격을 준다.
     ⚠️ 반드시 .datetime-wrap과 결합한 선택자로 유지할 것 — 단일 클래스(.acc-collapsed-summary)만
     쓰면 뒤에 정의된 기존 .datetime-wrap{padding:30px 0} 규칙과 동일 우선순위(0,1,0)라
     소스 순서상 그 규칙에 좌우 패딩이 덮여 사라지는 결함이 있었다(2026-09-03 발견·수정).
     2026-09-21(Stephen 지적, 후속 수정) — 좌우 패딩을 원래 30px(.acc-head 자체 내장
     패딩과 맞추려던 값)에서 20px로 축소. 이 규칙이 실제로 적용되는 두 지점(.bulk-
     collapsed-bar 직계 자식인 수령/반납 날짜 요약 — line ~1864/1895)이 형제 요소인
     .bulk-collapsed-methods(대여/반납 방법 bar, 좌우 20px)와 나란히 배치되는데, 서로
     다른 좌우 패딩(30px vs 20px) 때문에 같은 카드 안에서 두 bar UI의 가로폭이 20px씩
     차이 나 보이는 결함이 실사용 중 발견됨 — 형제와 동일한 20px로 통일. ⚠️ 이 규칙은
     `.acc-item > .datetime-wrap.acc-collapsed-summary`(더 높은 특이도, 아래 별도
     규칙 — 열림 상태에서 개별 "대여 방법" 아코디언 자체가 접혔을 때의 요약, 좌우 0px)에는
     영향 없음 — 그 경우는 별도 규칙이 항상 우선 적용됨. */
  .datetime-wrap.acc-collapsed-summary { padding: 0 20px 20px; }
  /* Stephen 확인(2026-09-03) — "대여 방법" 아코디언이 열린 상태의 .datetime-wrap(패딩 없음,
     .form-section-body 폭 그대로 꽉 채움)과 "대여 방법" 아코디언이 닫혔을 때 같은 위치에
     나오는 위 .acc-collapsed-summary(좌우 30px)의 가로폭이 서로 달라 보이는 결함 — .acc-item의
     직계 자식(=이 아코디언 자체의 접힘 요약)만 좌우 패딩을 0으로 되돌려 열림 상태와 폭을
     맞춘다. .bulk-collapsed-bar(패널 전체 접힘 요약, 별도 래퍼 안에 위치)는 이 선택자에
     매칭되지 않으므로 기존 좌우 30px 여백 그대로 유지됨(자식결합자 특이도가 더 높아 우선 적용).
     ⚠️ 좌우 패딩만 0으로 되돌리고 위쪽(top) 패딩까지 0으로 남겨둔 채였던 결함(2026-09-03) —
     .acc-head(button) 바로 아래 이 요약 pill이 여백 없이 맞붙어 보였다. 열림 상태의
     .acc-body{padding-top:30px}만큼은 아니어도(요약용 pill은 더 컴팩트해야 하므로) 시각적
     구분이 되도록 16px을 부여한다. */
  .acc-item > .datetime-wrap.acc-collapsed-summary { padding: 16px 0 20px; }

  /* ══ Rental Form ══ */
  .rental-form {
    display: flex;
    flex-direction: column;
    gap: 40px;
    padding-bottom: 30px;
  }
  .form-section {
    display: flex;
    flex-direction: column;
    gap: 20px;
  }
  .form-section-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .form-section-label {
    font-size: 16px;
    font-weight: 500;
    color: var(--cs-text-dark);
    letter-spacing: -0.5px;
    line-height: 1.6;
  }
  .form-section-body {
    display: flex;
    flex-direction: column;
    gap: 30px;
  }
  .form-check-label {
    display: flex;
    align-items: center;
    gap: 10px;
    cursor: pointer;
    font-size: 14px;
    font-weight: 700;
    color: #444;
    white-space: nowrap;
  }
  .form-check-label-disabled {
    cursor: not-allowed;
    opacity: 0.35;
    filter: grayscale(1);
  }
  .form-check-label-disabled .checkbox-btn { cursor: not-allowed; }
  .form-check-label-disabled span { color: var(--cs-text-light, #AAAAAA); }
  .form-fields { display: flex; flex-direction: column; gap: 15px; }
  .form-note {
    font-size: 14px;
    font-weight: 700;
    color: var(--cs-text-light);
    letter-spacing: -0.5px;
    line-height: 2;
    margin: 0;
  }
  .form-note-locker {
    color: var(--cs-red);
    margin-top: 4px;
  }
  .form-note-sm {
    font-size: 12px;
    font-weight: 500;
    color: var(--cs-text-light);
    letter-spacing: -0.5px;
    line-height: 1.6;
    margin: 0;
  }
  /* 2026-09-07(같은 날 후속, Stephen 요청) — wrapper(.visit-info) 자체의 회색 배경
     박스 레이아웃 제거. 콤보버튼(.pickup-point-btn)이 각자 자기 배경을 가지므로
     바깥 박스는 순수 레이아웃(세로 정렬용)만 담당. */
  .visit-info {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .visit-info p { margin: 0; }
  /* 2026-09-07(Stephen 요청) — 지점이 1개도 없는 예외 상황에서만 기존의 강조(빨강·굵게)
     스타일을 유지. */
  .visit-info-empty {
    font-size: 14px;
    font-weight: 700;
    color: var(--cs-red);
    line-height: 2;
  }
  /* 2026-09-07(같은 날 후속, Stephen 재요청) — 방문 지점 콤보: 짧은 라벨 다건용
     .combo-btn(가로 배열)이 아니라, 지점명+주소를 한 행에 함께 보여줘야 해서 세로로
     쌓는 "직렬 목록"(1버튼=1행, 폭 100%) 전용 스타일로 분리. 상하 패딩은 표준
     .combo-btn 기준(9px)의 70%(=6.3px→6px 반올림)로 축소 — "지침보다 상하폭 30%
     축소" 요구사항 그대로 반영. PC 값도 동일 비율로 축소(11.7px→8.2px). */
  .pickup-point-list {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .pickup-point-btn {
    /* 2026-09-07(같은 날 후속, Stephen 요청) — 표준 콤보버튼(.combo-btn) 기본 BG 토큰
       (--cs-lilac)을 그대로 적용 — 임의로 흰색을 쓰지 않는다. */
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    box-sizing: border-box;
    /* 2026-10-05(Stephen 지시): 상하 패딩이 너무 좁아 6px → 10px(모바일)로 확대한 뒤 20% 추가 확대 → 12px. PC는 표준 콤보 모바일/PC 상하 비율
       (8:9 ≈ 89%)을 역으로 적용한 11.2px에 같은 20%를 더해 13.4px(아래 @media). 좌우 패딩은 변경 없음. */
    padding: 12px 16px;
    border-radius: var(--radius-xl, 30px);
    border: none;
    background: var(--cs-lilac, #ECEBF4);
    cursor: pointer;
    transition: all 0.18s;
    text-align: left;
  }
  .pickup-point-btn:hover { background: #F5F4FA; }
  .pickup-point-btn-active {
    background: var(--cs-purple, #3B2F8A);
  }
  .pickup-point-btn-active:hover { background: var(--cs-purple-light, #553FE0); }
  .pickup-point-name {
    font-size: 13px;
    font-weight: 700;
    color: var(--cs-text, #100B32);
    flex-shrink: 0;
  }
  .pickup-point-addr {
    font-size: 12px;
    color: var(--cs-text-mid);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pickup-point-btn-active .pickup-point-name { color: #fff; }
  .pickup-point-btn-active .pickup-point-addr { color: rgba(255, 255, 255, 0.8); }
  @media (min-width: 641px) {
    .pickup-point-btn { padding: 13.4px 20.8px; }
    .pickup-point-name { font: var(--text-pc-body-14); }
  }
  .copy-label {
    display: flex;
    align-items: center;
    gap: 10px;
    cursor: pointer;
    font-size: 14px;
    font-weight: 700;
    color: var(--cs-text-dark);
    justify-content: center;
  }
  /* 배송(delivery/crazydelivery) 선택 시 반납방식 강제 고정(요청 A) — 체크박스 비활성 표시 */
  .copy-label-locked {
    cursor: not-allowed;
    opacity: 0.7;
  }

  /* 5탭 배송 방식 선택기 — 2026-09-10(Stephen 확정): 가로 스크롤(overflow-x:auto)은
     스크롤바를 숨긴 채로 넘치는 항목을 감춰, 화면에 안 보이는 방식이 있다는 걸 사용자가
     인지하지 못하는 오해 소지가 있었다 — flex-wrap으로 교체해 전체 방식을 한 화면에
     병렬 배열(필요 시 다음 줄로 자동 줄바꿈)해 항상 전부 노출한다. */
  .delivery-combo {
    display: flex;
    flex-wrap: wrap;
    /* 2026-09-21(Stephen 지시, PC·모바일 공통 재확정) — 2026-09-16에는
       .delivery-deadline("15:00 마감", width:100%+text-align:center)과 정렬 기준을
       맞추기 위해 center로 바꿨었으나, 이번에 다시 좌측 정렬(flex-start, 기본값)로
       명시 확정 — .delivery-deadline은 이번 지시 범위 밖이라 그대로 두었고(계속 가운데
       정렬), 두 요소의 정렬 기준이 다시 달라 보일 수 있음을 참고로 남겨둠. 이 파일에
       PC/모바일 분기 미디어쿼리가 없어 이 규칙 하나로 양쪽 다 적용됨. */
    justify-content: flex-start;
    gap: 6px;
  }
  .combo-btn {
    display: flex;
    align-items: center;
    gap: 6px;
    /* 2026-09-21(Stephen 지시) — 상하 패딩 20% 축소(9px → 7.2px), 같은 날 재지시로
       두 차례 더 20%씩 누적 축소(7.2px → 5.76px → 4.608px, 총 3회 누적). 좌우 패딩은
       변경 없음. 수령방식/반납방식 두 콤보 모두 이 단일 클래스를 공유하므로(DeliveryCombo
       스니펫, props.method만 다르게 2회 렌더) 이 한 곳만 고치면 양쪽 다 반영됨. */
    padding: 4.608px 16px;
    border-radius: var(--radius-xl, 30px);
    border: none;
    background: var(--cs-lilac, #ECEBF4);
    cursor: pointer;
    transition: all 0.18s;
    flex-shrink: 0;
    white-space: nowrap;
  }
  .combo-btn:hover {
    background: #F5F4FA;
  }
  .combo-btn-active {
    border: none;
    background: var(--cs-purple, #3B2F8A);
  }
  .combo-btn-active:hover {
    border: none;
    background: var(--cs-purple-light, #553FE0);
  }
  /* 배송 선택 시 반납방식 콤보 잠금(요청 A) — 선택되지 않은 나머지 방식 비활성 */
  .combo-btn-locked {
    opacity: 0.4;
    cursor: not-allowed;
  }
  .combo-btn-locked:hover {
    background: #fff;
  }
  .combo-label {
    font-size: 13px;
    font-weight: 700;
    color: var(--cs-text, #100B32);
  }
  .combo-btn-active .combo-label { color: #fff; }
  /* 2026-08-25: PC반응형 전용 — 대여방법 콤보가 중요 선택영역인데 작아 보인다는 피드백으로
     폰트 한 단계 확대(13px → --text-pc-body-14) + 패딩 30% 확대(9px 16px → 11.7px 20.8px)
     2026-09-21(같은 날 후속, Stephen 지시) — PC 폰트를 한 단계(14px→12px) 축소했다가,
     같은 날 재지시로 다시 한 단계 확대(12px→14px)해 --text-pc-body-14 토큰으로 재적용
     — 결과적으로 8-25 확정값으로 복귀(weight 700은 토큰 자체 값과 일치, 별도 고정 불필요). */
  @media (min-width: 641px) {
    /* 2026-09-21(Stephen 지시) — 상하 패딩 20% 축소(11.7px → 9.36px), 같은 날 재지시로
       두 차례 더 20%씩 누적 축소(9.36px → 7.488px → 5.9904px, 총 3회 누적). 좌우 패딩은
       변경 없음. */
    .combo-btn { padding: 5.9904px 20.8px; }
    .combo-label { font: var(--text-pc-body-14); }
  }
  .delivery-deadline {
    display: block;
    width: 100%;
    box-sizing: border-box;
    text-align: center;
    font: var(--text-m-script-14B);
    color: var(--cs-text-mid);
    background: var(--cs-red-xlight);
    border-radius: var(--radius-full, 9999px);
    padding: 10px 16px;
    margin: 4px 0 0;
  }

  /* 수령/반납 방식 콤보 완전 소실 시 안내(RSC-B4, 2026-08-30) */
  .delivery-combo-empty {
    width: 100%;
    box-sizing: border-box;
    text-align: center;
    font: var(--text-m-script-14B);
    color: var(--cs-text-mid);
    padding: 12px 16px;
  }

  /* Datetime buttons */
  .datetime-btns {
    display: flex;
    width: 100%;
    border-radius: 20px;
    overflow: hidden;
  }
  .datetime-btn {
    flex: 1;
    /* 2026-09-03(원인 분석 후 수정) — min-width:auto(기본값)에서는 flex-shrink가 있어도
       버튼이 내용물(줄바꿈 없는 라벨 텍스트) 폭 밑으로 줄어들 수 없어, 날짜·시간 두 라벨의
       길이 차이만큼 컨테이너가 좁아지면 합계가 컨테이너 폭을 넘어서고 .datetime-btns의
       overflow:hidden이 뒤쪽(시간) 버튼 끝을 그대로 잘라버리는 결함이 있었다(대여 방법/반납
       방법 접힘요약처럼 폭이 좁은 위치에서 재현). min-width:0으로 풀어 실제로 줄어들 수 있게
       하고, 줄어든 만큼은 라벨에서 말줄임(…) 처리한다(아래 datetime-btn-label 참고) —
       버튼이 잘려나가는 대신 텍스트만 우아하게 축약된다. */
    min-width: 0;
    border: none;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 15px 20px;
    transition: filter 0.2s;
  }
  .datetime-btn:hover { filter: brightness(1.1); }
  /* 수령=배송 + 반납=방문 등: 반납 시간 24:00 고정(선택 불가) */
  .datetime-btn-fixed { cursor: default; }
  .datetime-btn-fixed:hover { filter: none; }
  /* 수령=배송 + 반납=방문 등일 때 반납 시간 24:00 고정(비인터랙티브) 버튼 변형 — 2026-09-08 도입, 2026-09-21 폐기, 2026-11-10 복원(rental-policy.md §1-1). 위 두 규칙 참고. */
  /* 2026-09-21(Stephen 지시) — 날짜/시간 버튼 가로폭 점유 비율 조정: 기존 .datetime-btn의
     flex:1(50:50 균등분할)을 이 두 클래스에서 각각 재정의. 최초 65:35(날짜 +30%, 시간
     -30%)로 적용했으나, 이번엔 반대로 시간 라벨이 말줄임(…) 처리되는 것으로 확인돼
     60:40으로 재조정(같은 날 후속 지시) — 날짜·시간 둘 다 최대한 온전히 노출되는 지점으로
     보정. flex-basis는 기존과 동일하게 0%로 유지(내용물 길이와 무관하게 비율만으로 분할).
     이 클래스 쌍은 대여/반납 콤보 열린 상태(RentalForm 자체 datetime-wrap)와 접힘 요약
     bar(.acc-collapsed-summary·.bulk-collapsed-bar) 전부가 공유하므로 이 한 곳만 고치면
     모든 위치에 동일하게 반영된다. PC·모바일 모두 이 값 하나를 공통으로 쓰고 있어(치수
     차이는 .datetime-btn의 padding @media 오버라이드에서만 처리) 별도 반응형 분기 없이
     양쪽에 동일하게 적용됨. */
  .datetime-btn-dark { background: var(--cs-text-dark); flex: 1.2 1 0%; }
  .datetime-btn-mid { background: var(--cs-text-mid); flex: 0.8 1 0%; }
  /* 날짜/시간 선택 즉시 배경 전환(2026-09-03, Stephen 확정) — purple-80/60 토큰 */
  .datetime-btn-date-selected { background: var(--cs-purple); }
  .datetime-btn-time-selected { background: var(--cs-purple-light); }
  .datetime-btn-left {
    display: flex;
    align-items: center;
    gap: 20px;
    min-width: 0; /* 위 .datetime-btn과 동일 이유 — 부모가 줄어들 때 함께 줄어들 수 있어야 함 */
  }
  .datetime-btn-left svg { flex-shrink: 0; } /* 아이콘은 항상 원래 크기 유지, 줄어드는 건 텍스트만 */
  /* 2026-09-21(Stephen 지시) — 날짜/시간 숫자(년월일·시분)에 CalendarGrid와 동일한
     --font-en-display 서체 적용. PC·모바일 둘 다 이미 --text-m-title-18B(18px)로 같은
     크기를 쓰고 있어(모바일 전용 오버라이드는 아래 @media(max-width:640px) 참고 — 값
     동일) 반응형 비율이 원래 1:1이었다 — "비율 최대한 유사하게 유지" 지시에 따라 크기·
     줄높이(160%)는 그대로 두고 font-family만 shorthand 뒤에 재선언해 override(shorthand가
     이미 지정한 --font-kr을 이 한 줄이 다시 덮어씀). 한글 글리프가 없는 서체라 "날짜를
     선택해주세요"류 안내 텍스트·요일 등 한글 라벨은 자동으로 폴백되고 숫자·마침표
     (2026.09.28)만 이 서체로 렌더링됨.
     2026-09-21(같은 날 후속, Stephen 지시) — Tilt Warp 적용 후 굵기(700, Bold)가 과하다는
     피드백 — 같은 계열(text-m-title-18*)에 이미 존재하는 한 단계 낮은 굵기 토큰
     --text-m-title-18L(500, 18px/160%는 18B와 완전히 동일하고 weight만 다름)로 교체.
     신규 토큰 생성 불필요(app.css에 이미 존재). */
  .datetime-btn-label {
    color: white;
    font: var(--text-m-title-18L);
    font-family: var(--font-en-display);
    letter-spacing: -0.5px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }
  /* 2026-09-21(같은 날 4차 후속, Stephen 지시) — "대여설정정보 bar"·"반납설정정보 bar"
     (RentalForm snippet 자신의 날짜/시간 버튼 — .rental-form 안의 .datetime-btn-label,
     수령·반납 두 leg 모두 동일 구조로 공용) 한정으로 신규 자체호스팅 서체 D-DIN
     Expanded(--font-en-d-din)를 적용. .datetime-btn-label은 이 파일 전역에서
     공유되는 클래스라(접힘요약 bar .acc-collapsed-summary 쪽도 동일 클래스 사용, 위 기본
     규칙의 Tilt Warp를 그대로 유지 중) 여기서는 상위 .rental-form로 더 높은 특이도의
     선택자를 만들어 이 두 bar에만 한정 적용 — 기본 규칙(Tilt Warp)·접힘요약 bar는 전혀
     영향받지 않음. 사이즈·줄높이는 기존 --text-m-title-18L(18px/160%) 값을 그대로
     "동일 사이즈"로 유지(Stephen 지시) — PC·모바일 모두 이미 1:1 비율이라 별도 반응형
     분기 불필요.
     2026-09-21(같은 날 7차 후속, Stephen 지시) — 처음엔 굵기를 --text-m-title-18L의
     기존 500 그대로 뒀으나, "이 bar(날짜 정보)와 접힘요약 bar(.acc-collapsed-summary,
     700 Bold 적용됨)가 같은 종류의 UI인데 왜 굵기가 다르냐"는 지적으로 통일 확정 —
     명시적으로 font-weight: 700 추가. 이제 .rental-form 쪽과 .acc-collapsed-summary
     쪽 둘 다 D-DIN Exp Bold(700)로 완전히 동일한 굵기. */
  .rental-form .datetime-btn-label {
    font-family: var(--font-en-d-din);
    font-weight: 700;
  }
  /* 2026-09-21(같은 날 8차 후속, Stephen 지시) — PC 반응형 전용 토큰으로 분리해 한 단계
     작은 크기(--text-pc-title-16, 16px/200%)로 축소. 기존엔 이 요소만을 위한 PC 전용
     값이 아예 없어 모바일 토큰(--text-m-title-18L, 18px)을 PC에도 그대로 재사용하고
     있었는데(바로 위 7차 후속 주석 참고), 이 라벨은 "섹션 타이틀"이 아니라 버튼 안의
     정보 표시 텍스트라 --text-pc-title-16(소형 타이틀/버튼·본문 등급)이 더 적합하다고
     판단 — 모바일은 기존 18px 그대로 유지(변경 없음). font-family(D-DIN Exp)·
     font-weight(700)는 위 기본 규칙 값을 그대로 유지하기 위해 font shorthand 대신
     font-size/line-height만 개별 지정(shorthand를 쓰면 font-family가 var(--font-kr)로
     되돌아가 버림). */
  @media (min-width: 641px) {
    .rental-form .datetime-btn-label {
      font-size: 16px;
      line-height: 200%;
    }
  }
  /* 2026-09-21(같은 날 5차 후속, Stephen 지시) — 접힘요약 bar("2026.09.28 +휴무일 포함"·
     "2026.09.29 | 24:00" 등)도 동일하게 D-DIN Exp 적용 대상으로 확정 — 단 이번엔 Bold
     (700, D-DINExp-Bold.woff2) 지정. 기본 규칙(--text-m-title-18L, weight 500)의
     font-weight를 명시적으로 700으로 재정의.
     2026-09-21(같은 날 6차 후속, Stephen 재지적 — "PC 반응형에서는 여전히 두텁지 않다") —
     처음엔 `.bulk-collapsed-bar`(모바일 전용 패널 전체 접힘 요약)만 스코프했는데, PC는
     이 패널 자체가 없고(.bulk-panel display:none) 대신 .detail-pane 안에서 "대여 방법"/
     "반납 방법" 아코디언을 개별로 접었을 때 나오는 별도의 .acc-item > .datetime-wrap.
     acc-collapsed-summary가 PC의 실질적 대응 위치였다 — 이 위치는 스코프에서 빠져
     기본 규칙(Tilt Warp/500)에 머물러 있었음(실사용 중 발견). 두 위치(모바일 패널 전체
     접힘 요약 + PC 개별 아코디언 접힘 요약) 모두 공통으로 `acc-collapsed-summary`
     클래스를 쓰므로, 조상 선택자를 `.bulk-collapsed-bar`에서 `.acc-collapsed-summary`
     클래스 자체로 교체해 두 위치 모두 한 규칙으로 커버 — RentalForm 자신의 열린 상태
     bar(.rental-form 쪽, 위 규칙, weight 500)는 이 클래스를 갖지 않아 전혀 영향받지
     않음(특이도 충돌 없이 완전히 다른 요소 집합). */
  .acc-collapsed-summary .datetime-btn-label {
    font-family: var(--font-en-d-din);
    font-weight: 700;
  }
  /* 휴무일 포함 배송 자동연장 안내 배지(2026-09-12) — 연장일이 없으면 렌더링 자체가
     안 되므로(조건부) 기존 datetime-btn-label 레이아웃에는 영향 없음. */
  .datetime-btn-holiday-badge {
    display: inline-block;
    margin-left: 6px;
    padding: 2px 8px;
    border-radius: var(--radius-full);
    background: var(--cs-purple-light);
    font: var(--text-pc-script-12);
    font-weight: 700;
    letter-spacing: normal;
    vertical-align: middle;
  }
  /* ══ Calendar + Time Layer ══ */
  .datetime-wrap { position: relative; display: flex; flex-direction: column; gap: 0; padding: 30px 0; }
  .cal-layer {
    position: absolute;
    top: calc(100% + 8px);
    left: 0;
    z-index: 100;
    background: var(--cs-white);
    border-radius: 20px;
    padding: 20px;
    box-shadow: 0 8px 30px rgba(16,11,50,0.15);
    /* 2026-08-18: 기존 50%는 상단 .datetime-btns(수령일+수령시간 2버튼) 중 절반(수령일
       버튼)폭에만 맞춰져 있어 날짜 그리드 우측 열이 좁게 잘려 보이던 결함 — .datetime-wrap
       (부모, position:relative) 전체 폭인 100%로 확장해 두 버튼을 합친 가로폭과 정렬.
       PC·모바일 공용 규칙(미디어쿼리 분기 없음)이라 양쪽 반응형에 동시 적용됨 */
    width: 100%;
    box-sizing: border-box;
  }

  /* 배송 휴무일 안내문(2026-09-17) — .cal-layer와 동일한 부모(.datetime-wrap,
     position:relative)를 기준으로 절대배치. .cal-layer를 평범한 형제 요소로 뒀을 때
     .cal-layer가 position:absolute라 문서 흐름상 공간을 전혀 차지하지 않아, 이 안내문이
     .cal-layer(z-index:100, 흰 배경)와 정확히 같은 자리에 겹쳐 화면에 보이지 않던 결함이
     있었다 — top 인라인 스타일(measureCalLayer로 실측한 팝업 높이 기반)로 항상 팝업
     바로 아래에 오도록 고정한다.
     2026-09-17 후속 — 이 안내문 역시 position:absolute라 문서 흐름 공간을 차지하지
     않아, 배경 없이 두면 뒤이어 오는 "요청 사항" 섹션과 글자가 겹쳐 보이는 결함이
     실측으로 확인됐다(.cal-layer가 이미 흰 배경으로 같은 구조적 문제를 opaque 배경으로
     해결해온 것과 동일한 원리) — 불투명 배경(--cs-lilac, 이 파일에서 이미 쓰이는 노트
     박스 톤과 동일)과 카드형 여백을 추가해 뒤쪽 텍스트가 비치지 않게 한다. */
  /* 2026-09-16(Stephen 지적) — 휴무일 포함 배송은 일반 안내와 달리 "독특한 배송 유형"이라
     강조 노출이 필요하다는 판단으로, 무채색 톤(--cs-lilac 배경 + 하드코딩 #AAAAAA 글자)을
     레드 계열 강조 톤으로 교체. background=red-5(--cs-red-xlight, #FFEAEA) /
     font-color=red-100(--cs-red, #CF0000) — 둘 다 front-uiux.md 컬러 표 등재 정본 토큰. */
  .cal-holiday-guide-note {
    position: absolute;
    left: 0;
    right: 0;
    z-index: 90;
    margin: 0;
    background: var(--cs-red-xlight, #FFEAEA);
    border-radius: var(--radius-md, 15px);
    padding: 12px 16px;
    box-sizing: border-box;
    font-size: 14px;
    font-weight: 700;
    color: var(--cs-red, #CF0000);
    letter-spacing: -0.5px;
    line-height: 1.6;
  }
  /* 2026-09-16(Stephen 지적) — 모바일 반응형에서 폰트 토큰을 한 단계 낮춤. 기존 14px/Bold는
     모바일 스크립트 스케일의 --text-m-script-14B(레이블 등급)에 해당하고, 한 단계 아래는
     --text-m-script-12(캡션 등급, 12px/Medium) — 다른 속성(배경·글자색·여백 등)은 그대로
     유지되고 font(굵기·크기·행간)만 이 토큰으로 교체됨. */
  @media (max-width: 640px) {
    .cal-holiday-guide-note {
      font: var(--text-m-script-12);
    }
  }

  /* ══ Time Layer ══ */
  .time-layer {
    position: absolute;
    top: calc(100% + 8px);
    right: 0;
    z-index: 100;
    background: var(--cs-white);
    border-radius: 20px;
    padding: 16px;
    box-shadow: 0 8px 30px rgba(16,11,50,0.15);
    /* 2026-09-10(Stephen 확정) — 30분 단위 버튼을 정시 버튼과 한 행에 나란히 배치하기
       위해, 기존 50%(.cal-layer의 절반 폭)에서 .cal-layer와 동일한 100%로 확장한다.
       세로폭(각 .time-list의 max-height)은 변경하지 않음 — 아래 .time-row-pair가 이
       넓어진 폭을 2분할해 쓰므로 시간 행 개수(=세로 길이)는 그대로 유지된다.
       PC·모바일 공용 규칙이라 기존에 모바일 전용이었던 width:100% 오버라이드는
       불필요해져 제거함(아래 @media (max-width:640px) 블록 참고). */
    width: 100%;
    box-sizing: border-box;
  }
  /* 2026-09-21 — 시간 리스트 내부 스타일(.time-list/.time-section/.time-row 등)은
     TimePickerGrid.svelte(공통 컴포넌트, CalendarGrid와 동일 패턴)로 이관됨. 위치 지정
     (.time-layer, 바로 위)만 CalendarGrid의 .cal-layer와 동일한 이유로 호출측에 유지. */

  /* Form inputs */
  .f-input {
    background: var(--cs-surface-gray);
    border: none;
    border-radius: 15px;
    padding: 10px 20px;
    width: 100%;
    font-size: 14px;
    font-weight: 500;
    color: #444;
    font-family: var(--font-kr);
    outline: none;
    box-sizing: border-box;
    min-height: 44px;
  }
  /* 우편번호 읽기 전용 입력폼 — 앞쪽 "우편번호" 라벨 + 자동 입력된 번호(비활성) */
  .f-affix {
    display: flex;
    align-items: center;
    gap: 14px;
    background: var(--cs-surface-gray);
    border-radius: 15px;
    padding: 0 20px;
    min-height: 44px;
    box-sizing: border-box;
    width: 100%;
    opacity: 0.5;
    cursor: not-allowed;
  }
  .f-affix-label {
    font-family: var(--font-kr);
    font-size: 14px;
    font-weight: 700;
    color: var(--cs-text-mid);
    white-space: nowrap;
    flex-shrink: 0;
  }
  .f-affix .f-affix-input,
  .f-affix .f-affix-input:disabled {
    flex: 1;
    min-width: 0;
    padding: 0;
    min-height: 0;
    height: 44px;
    background: transparent;
    opacity: 1;
    cursor: not-allowed;
  }
  .f-input::placeholder { color: var(--cs-text-placeholder); }
  .f-input:focus { outline: 2px solid var(--cs-purple); outline-offset: -2px; }
  .f-input:disabled { opacity: 0.5; cursor: not-allowed; }

  /* ══ Coupon Row ══ (CouponRow 스니펫 — 2026-08-24 장바구니 체크아웃에 다시 노출) */
  .coupon-row {
    background: var(--cs-surface-gray);
    border-radius: 20px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 15px 20px;
    min-height: 52px;
  }
  /* 대여기간(수령/반납일) 미확정 상태 — 쿠폰/포인트 선택 비활성화(2026-08-25) */
  .coupon-row-disabled { opacity: 0.5; }
  .coupon-row-disabled .checkbox-btn { cursor: not-allowed; }
  /* 2026-08-24: min-width:0 필수 — 이게 없으면 flex 자식(.coupon-label)이 콘텐츠 크기만큼
     넓어져 ellipsis가 절대 발동하지 않음(flex item 기본 min-width:auto 함정) */
  .coupon-row-left { display: flex; align-items: center; gap: 20px; cursor: pointer; min-width: 0; flex: 1; }
  .coupon-label {
    flex: 1;
    font-size: 14px;
    font-weight: 700;
    color: #444;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  .coupon-expiry { font-size: 14px; font-weight: 700; color: #444; display: flex; align-items: center; gap: 10px; flex-shrink: 0; }
  .coupon-days { color: var(--cs-red-badge); }
  /* free_delivery 쿠폰 상호배타 안내(2026-09-01) — 배송 우대설정과 중복 적용 불가 사유 표시 */
  .coupon-linked { flex-shrink: 0; padding: 3px 8px; border-radius: var(--radius-full); background: var(--cs-lilac); color: var(--cs-purple); font-size: 11px; font-weight: 700; }
  .coupon-note { font-size: 12px; font-weight: 500; color: var(--cs-red-badge); flex-shrink: 0; }
  .coupon-section { display: flex; flex-direction: column; gap: 15px; padding: 20px; }
  .coupon-section .section-sub-label { padding: 0 0 5px; }
  /* 2026-09-21(Stephen 지시, 같은 날 후속) — 사용 가능한 쿠폰 0개 안내를 텍스트 단독에서
     그레이 배경 박스로 격상. 목록(.coupon-section, 좌우 패딩 20px) 가로폭에 맞춰
     box-sizing:border-box + width:100%로 꽉 채움. 배경은 --cs-surface-gray(폼 입력·
     결제금액 블록에 쓰이는 정본 그레이 토큰), 문구는 --cs-text-light(가장 옅은 힌트
     톤)로 낮춰 "쿠폰 없음"이 결제 흐름을 방해하지 않는 조용한 안내로 보이게 한다. */
  .coupon-empty {
    width: 100%;
    box-sizing: border-box;
    text-align: center;
    font: var(--text-m-script-14B);
    color: var(--cs-text-light);
    background: var(--cs-surface-gray);
    border-radius: var(--radius-md, 15px);
    padding: 20px 16px;
    margin: 0;
  }

  /* ══ 포인트 사용 입력(장바구니) ══ */
  .points-select-section { display: flex; flex-direction: column; gap: 15px; padding: 20px; }
  .points-input-row { display: flex; align-items: center; gap: 10px; }
  /* B-3: 포인트 결합 불가 쿠폰 선택 시 안내 — 쿠폰 사유 안내(.coupon-note)와 동일한 레드 계열 12px */
  .points-block-note { margin: 0; font-size: 12px; font-weight: 500; color: var(--cs-red-badge); }
  .points-input { flex: 1; font-family: var(--font-en-d-din); }
  .points-all-btn {
    flex-shrink: 0;
    background: var(--cs-purple-op10);
    border: none;
    border-radius: 15px;
    padding: 0 20px;
    height: 44px;
    font-size: 14px;
    font-weight: 700;
    color: var(--cs-purple);
    cursor: pointer;
  }
  .points-all-btn:disabled { opacity: 0.4; cursor: not-allowed; }

  /* ══ Price Detail ══ */
  .price-detail-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 0 20px;
  }
  .price-period-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .price-period-label {
    font-size: 16px;
    font-weight: 700;
    color: var(--cs-text-light);
    letter-spacing: -0.5px;
    line-height: 1.6;
  }
  .price-period-values {
    display: flex;
    align-items: center;
    gap: 20px;
  }
  .period-val { display: flex; align-items: center; gap: 10px; }
  /* 2026-09-21(Stephen 지시) — Order Total 영역 숫자 전용 서체(D-DIN Exp, 500)를
     선택된 영역(총 대여기간·대여요금 등 요약금액 표기)의 숫자 span에 적용. 기존
     font-weight:700 → 500로 함께 조정(요청값 그대로). PC/모바일 동일 값(이 클래스들은
     기존에도 breakpoint별 font-size 분기가 없어 그대로 양쪽에 적용됨). 총 약정요금
     다크박스(.total-num/.total-points-num)는 별도로 700 유지 — 아래 해당 규칙 참고. */
  .period-num { font-size: 18px; font-weight: 500; font-family: var(--font-en-d-din); color: #444; letter-spacing: -0.3px; }
  .period-unit { font-size: 16px; font-weight: 700; color: var(--cs-text-light); letter-spacing: -0.5px; }
  .price-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .price-row-label {
    font-size: 14px;
    font-weight: 700;
    color: var(--cs-text-light);
    letter-spacing: -0.5px;
    line-height: 2;
  }
  .price-row-large { font-size: 16px; }
  .price-row-right { display: flex; align-items: center; gap: 15px; }
  .price-row-val { font-size: 16px; font-weight: 500; font-family: var(--font-en-d-din); color: #444; line-height: 1.6; }
  .price-row-val-large { }
  /* 문구형 값(퀵서비스 "실시간 맞춤 요금 …") — 숫자용 DIN 대신 본문 한글 폰트, 우측 정렬·줄바꿈 허용 */
  .price-row-val-text { font-family: var(--font-kr); font-weight: 700; text-align: right; word-break: keep-all; }
  .price-row-unit { font-size: 14px; font-weight: 700; color: var(--cs-text-light); line-height: 2; }
  .price-divider { background: var(--cs-text-light); height: 1px; width: 100%; margin: 5px 0; }
  .points-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    color: var(--cs-purple-light);
  }
  .points-label { font-size: 14px; font-weight: 700; line-height: 2; }
  .points-value { display: flex; align-items: center; gap: 15px; padding: 0 20px; }
  .points-num { font-size: 16px; font-weight: 500; font-family: var(--font-en-d-din); line-height: 1.6; }
  .points-unit { font-size: 14px; font-weight: 700; line-height: 2; }

  /* ══ Order Total ══ */
  .total-details-box {
    /* app.css --radius-xl(30px, "총금액 박스·CTA 버튼" 주석)와 정확히 일치하는 값 —
       하드코딩만 정리(2026-08-17, 카드 라운드값 정렬 작업 연장) */
    border-radius: var(--radius-xl, 30px);
    overflow: hidden;
    width: 100%;
    /* 2026-09-03(Stephen 확정) — 이 박스 자체엔 배경이 없어 coupon-section/
       points-select-section이 페이지 배경(라일락) 위에 떠 있는 것처럼 보이고,
       그 아래 total-gray-section(자체 회색 배경)만 별도 카드처럼 분리돼 보이던 문제.
       쿠폰·포인트·약정요금 3영역을 하나의 흰 배경 카드로 묶는다(총정요금 영역의
       회색 톤은 기존 .total-gray-section 배경으로 그대로 유지 — 카드 내 2단 톤 유지). */
    background: var(--cs-white, #fff);
  }
  .total-gray-section {
    background: var(--cs-surface-gray);
    padding: 40px;
    display: flex;
    flex-direction: column;
    gap: 20px;
  }
  .section-sub-label {
    font-size: 16px;
    font-weight: 500;
    color: #444;
    letter-spacing: -0.5px;
  }
  /* 2026-09-21(Stephen 지시) — "포인트 사용 (보유 N,NNNp)" 안내문 중 보유 포인트 숫자만
     D-DIN Exp 서체(700)로 적용. 문장 전체가 하나의 span이라 숫자만 별도 span으로 감싸
     이 클래스로 지정 — 나머지 한글·"p" 단위 글자는 부모(.section-sub-label)의 폰트를
     그대로 유지. PC/모바일 동일 값(이 요소는 breakpoint별 크기 분기가 없음). */
  .points-balance-num {
    font-family: var(--font-en-d-din);
    font-weight: 700;
  }

  .pay-widget-box {
    margin-top: 20px;
    background: var(--cs-white);
    border-radius: 20px;
    padding: 8px 0;
    overflow: hidden;
  }
  .pay-widget-error { margin: 8px 20px 12px; color: var(--cs-red-badge); font: var(--text-m-script-14B); }
  .total-dark-box {
    background: var(--cs-dark);
    /* app.css --radius-xl(30px, "총금액 박스·CTA 버튼")와 일치 — PC 30px인데 모바일만
       20px로 갈라져 있던 파편화도 함께 정리(모바일 오버라이드 제거, 2026-08-17) */
    border-radius: var(--radius-xl, 30px);
    /* 좌우 패딩을 프론트 표준 레이아웃 토큰(--layout-pc-pad, 40px)으로 명시 — 기존엔
       같은 40px를 하드코딩해 값 자체는 표준과 일치했지만 토큰 참조가 아니었음. 모바일
       오버라이드는 이미 --layout-mob-pad를 쓰고 있어 PC만 정정 */
    padding: 20px var(--layout-pc-pad, 40px);
    display: flex;
    flex-direction: column;
    gap: 15px;
    margin-top: 0;
  }
  .total-dark-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .total-label {
    font-size: 16px;
    font-weight: 500;
    color: white;
    letter-spacing: -0.5px;
    line-height: 1.6;
    font-family: var(--font-kr);
  }
  .total-amount {
    display: flex;
    align-items: center;
    gap: 10px;
    font-weight: 700;
  }
  /* 2026-09-21(Stephen 지시) — 총 약정요금(다크박스) 숫자 전용 서체(D-DIN Exp, 700)
     적용 대상: .total-num(총 약정요금 값)·.total-points-num(적립 예정 포인트 값,
     "p" 단위 span은 제외 — 아래 마크업에서 숫자 span에만 클래스 부여). 기존 font-weight
     700은 변경 없음(요청값과 이미 동일). PC/모바일 동일 값(이 영역은 기존에도 breakpoint별
     font-size 분기가 없음). */
  .total-num { font-size: 18px; color: white; letter-spacing: -0.3px; font-family: var(--font-en-d-din); }
  .total-unit { font-size: 14px; color: white; line-height: 2; }
  .total-points-row { }
  .total-points-label { font-size: 14px; font-weight: 700; color: var(--cs-purple-pale); line-height: 2; }
  .total-points-val {
    display: flex;
    align-items: center;
    gap: 15px;
    padding: 0 20px;
    font-size: 16px;
    font-weight: 700;
    color: var(--cs-purple-pale);
    line-height: 1.6;
  }
  .total-points-num { font-family: var(--font-en-d-din); }

  /* 날짜 미선택 */
  .period-unset {
    font-size: 12px;
    font-weight: 700;
    color: var(--cs-error, #D32F2F);
  }

  /* 보증금 별도 고지 (PRD.1.2.2.1.11) */
  .deposit-notice {
    background: var(--cs-white);
    border: 1.5px solid var(--cs-border, #e0e0e0);
    /* 형제 박스(.total-details-box/.total-dark-box)와 동일 계열인데 --radius-lg(20px,
       "배지·날짜 행"용 토큰)를 잘못 쓰고 있었음 — --radius-xl(30px, "총금액 박스")로
       통일, PC·모바일 동일값이라 별도 모바일 오버라이드 불필요(2026-08-17) */
    border-radius: var(--radius-xl, 30px);
    padding: 16px 24px;
    margin-top: 10px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .deposit-notice-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .deposit-label {
    font: var(--text-pc-body-14);
    font-weight: 700;
    color: var(--cs-text-dark);
  }
  .deposit-amount {
    display: flex;
    align-items: baseline;
    gap: 4px;
  }
  .deposit-num {
    font-size: 16px;
    font-weight: 500;
    font-family: var(--font-en-d-din);
    color: var(--cs-text);
  }
  .deposit-unit {
    font-size: 13px;
    font-weight: 700;
    color: var(--cs-text-dark);
  }
  .deposit-note {
    font-size: 11px;
    color: var(--cs-text-light, #888888);
    margin: 0;
    line-height: 1.5;
  }

  /* ══ Footer ══ */
  .footer-sentinel {
    height: 1px;
  }
  .price-section-sentinel {
    height: 1px;
  }
  .cart-footer {
    position: fixed;
    bottom: 0;
    left: 0;
    right: 0;
    z-index: 50;
    background: white;
    border-top: 1px solid rgba(0,0,0,0.06);
    box-shadow: 0 -4px 20px rgba(16,11,50,0.1);
    padding-bottom: env(safe-area-inset-bottom);
    transform: translateY(100%);
    transition: transform 0.3s cubic-bezier(0.4, 0, 0.2, 1);
  }
  .cart-footer.footer-visible {
    transform: translateY(0);
  }
  .footer-inner {
    max-width: 1240px;
    margin: 0 auto;
    display: flex;
    align-items: center;
    gap: 50px;
    padding: 20px 40px;
  }
  .footer-terms {
    display: flex;
    align-items: center;
    gap: 15px;
    cursor: pointer;
    flex-shrink: 0;
  }
  .footer-terms-text {
    font-size: 16px;
    font-weight: 700;
    line-height: 2;
    white-space: nowrap;
  }
  /* 수령/반납 방식 선택 무효 경고(RSC-B2, 2026-08-30) — footer CTA 바로 위 */
  .footer-method-warning {
    font-size: 13px;
    font-weight: 700;
    color: var(--cs-error, #E53E3E);
    text-align: center;
    margin: 0 0 8px;
  }
  .terms-guide-link {
    background: none;
    border: none;
    padding: 0;
    font: inherit;
    font-weight: inherit;
    /* 2026-08-24: 고정 색상(--cs-text)이 부모 .footer-terms-text의 agreed 상태별 색상을
       가리던 버그 — 체크박스·본문 텍스트·이 링크가 하나의 그룹으로 함께 활성/비활성
       전환되도록 부모 색상을 그대로 상속(밑줄만 이 요소 고유 스타일로 유지) */
    color: inherit;
    text-decoration: underline;
    cursor: pointer;
  }

  /* ══ hold 재발행 확인 오버레이 (account/rental/+page.svelte 예약취소 확인과 동일 패턴) ══ */
  .toast-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0,0,0,0.40);
    z-index: 1000;
    border: none;
    padding: 0;
    cursor: default;
  }
  .confirm-toast {
    position: fixed;
    bottom: 90px;
    left: 50%;
    transform: translateX(-50%);
    width: calc(100% - 40px);
    max-width: 480px;
    background: #fff;
    border-radius: var(--radius-xl);
    padding: 20px;
    z-index: 1001;
    box-shadow: 0 8px 32px rgba(0,0,0,0.18);
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .confirm-toast-msg {
    font-family: 'Noto Sans KR', sans-serif;
    font-size: 15px;
    font-weight: 700;
    color: var(--cs-text);
    margin: 0;
    text-align: center;
    line-height: 1.6;
  }
  .confirm-toast-actions {
    display: flex;
    gap: 8px;
  }
  .toast-btn {
    flex: 1;
    height: 44px;
    border-radius: var(--radius-xl);
    font-family: 'Noto Sans KR', sans-serif;
    font-size: 14px;
    font-weight: 700;
    cursor: pointer;
    border: none;
    transition: background 0.15s;
  }
  .toast-btn:disabled { opacity: 0.6; cursor: not-allowed; }
  .toast-btn-cancel {
    background: var(--cs-surface-gray, #f6f6f6);
    color: var(--cs-text-mid);
  }
  .toast-btn-cancel:hover:not(:disabled) { background: #e8e8e8; }
  .toast-btn-confirm {
    background: var(--cs-red-badge, #FF3535);
    color: #fff;
  }
  .toast-btn-confirm:hover:not(:disabled) { background: var(--cs-red, #CF0000); }

  /* ══ 이용안내 모달 ══ */
  .guide-modal-overlay {
    position: fixed;
    inset: 0;
    z-index: 1000;
    background: rgba(16, 11, 50, 0.5);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
  }
  .guide-modal {
    background: var(--cs-white);
    /* 2026-11-13(Stephen 지시): 이 모달은 최상위 컨테이너가 아니라 장바구니 안에 종속된 중간 레벨 팝업(아래 모바일 규칙 주석과 동일 판단)이라
       front-uiux.md §4 'card 중 PC' 30px(--radius-xl)을 네 모서리에 적용 — 기존 대(50px)에서 ×0.60 */
    border-radius: var(--radius-xl);
    width: 100%;
    max-width: 560px;
    max-height: 80vh;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .guide-modal-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 24px 30px;
    border-bottom: 1px solid var(--cs-lilac);
    flex-shrink: 0;
  }
  /* 2026-11-13(Stephen 지시): 한 사이즈 작게 — 18px → 16px 토큰(모바일 --text-m-body-16B / PC --text-pc-title-16). 헤더 높이가 변하지 않도록 행간은 기존(160%) 유지 */
  .guide-modal-title { font: var(--text-m-body-16B); line-height: 1.6; color: var(--cs-text); }
  @media (min-width: 641px) { .guide-modal-title { font: var(--text-pc-title-16); line-height: 1.6; } }
  .guide-modal-close {
    background: none;
    border: none;
    font-size: 18px;
    color: var(--cs-text-dark);
    cursor: pointer;
    width: 28px;
    height: 28px;
  }
  .guide-modal-body {
    padding: 24px 30px 30px;
    overflow-y: auto;
  }
  /* 하단 페이드 아웃 — 프로젝트의 기존 스크롤 페이드(CalendarGrid·RentalJourneyStepper)와 같은 mask-image 방식 */
  .guide-modal-body.fade-bottom {
    -webkit-mask-image: linear-gradient(to bottom, black calc(100% - 56px), transparent);
    mask-image: linear-gradient(to bottom, black calc(100% - 56px), transparent);
  }
  .guide-modal-text {
    font-size: 14px;
    line-height: 1.7;
    color: var(--cs-text-dark);
    white-space: pre-wrap;
    word-break: break-word;
  }
  .guide-modal-empty { font-size: 14px; color: var(--cs-text-light, #AAAAAA); }

  /* 필수 동의 사항 체크리스트 — 2026-08-30, 등록 UI만 있고 체크아웃에 미연결이던
     rental_consent_items를 이 모달에 연결(감사 RSC-C1 해소) */
  .consent-list {
    /* 2026-09-07(Stephen 요청) — 필수 동의 항목이 시각적으로 눈에 띄도록 이 파일의 기존
       "가장 옅은 레드" 관례(.delivery-deadline, --cs-red-xlight)를 그대로 재사용 — 상단
       구분선(border-top)은 배경 박스 자체가 구분 역할을 대신하므로 제거. */
    margin-top: 20px;
    padding: 16px 18px;
    background: var(--cs-red-xlight);
    border-radius: var(--radius-lg);
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .consent-list-title {
    font-size: 13px;
    font-weight: 700;
    color: var(--cs-text-dark);
    margin: 0;
  }
  /* 2026-11-13(Stephen 지시): PC 한 사이즈 크게 — 13px → 14px(--text-pc-body-14, Bold). 모바일은 기존 13px 유지 */
  @media (min-width: 641px) {
    .consent-list-title { font: var(--text-pc-body-14); }
  }
  .consent-item-row {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    cursor: pointer;
  }
  .consent-item-checkbox {
    margin-top: 2px;
  }
  /* 2026-11-13(Stephen 지시): 전체 선택 줄은 한 줄 문구이므로 아이콘과 문구를 수직 중앙 정렬(개별 항목은 여러 줄일 수 있어 기존 위 정렬 유지) */
  .consent-all-row { align-items: center; }
  .consent-all-row .consent-item-checkbox { margin-top: 0; }
  /* 2026-11-13(Stephen 지시): 개별 동의 항목 들여쓰기 — 전체 선택 줄의 문구 시작 위치(아이콘 폭 + 간격 10px)에 개별 아이콘을 맞춘다. 아이콘 폭은 CheckIcon 기본값(모바일 22px / 768px 이상 18px)을 따른다 */
  .consent-item-row:not(.consent-all-row) { padding-left: 32px; }
  @media (min-width: 768px) { .consent-item-row:not(.consent-all-row) { padding-left: 28px; } }
  .consent-item-text {
    font-size: 14px;
    line-height: 1.6;
    color: var(--cs-text-mid, var(--cs-text-dark));
    word-break: break-word;
  }
  .consent-item-text--checked {
    color: var(--cs-text-dark);
  }

  @media (max-width: 640px) {
    .guide-modal-overlay { align-items: flex-end; padding: 0; }
    .guide-modal {
      max-width: 100%;
      max-height: 75vh;
      /* front-uiux.md §4 "card 중 Mobile"(20px, 하드코딩) — 이 모달은 최상위 컨테이너가
         아니라 카트 페이지 안에 종속된 중간 레벨 팝업이라 대(30px 모바일)가 아닌 중 적용 */
      border-radius: 20px 20px 0 0;
    }
    .guide-modal-header { padding: 20px; }
    .guide-modal-body { padding: 20px 20px 30px; }
  }
  .footer-cta {
    flex: 1;
    height: 60px;
    border: none;
    border-radius: 30px;
    /* 2026-08-24: PC 반응형 폰트 한 단계 확대(--text-pc-title-16 16px → --text-pc-title-18 18px) */
    font: var(--text-pc-title-18);
    cursor: pointer;
    transition: all 0.3s;
    color: white;
  }
  .footer-cta-active {
    background: var(--cs-purple);
    box-shadow: 0 4px 15px rgba(59,47,138,0.3);
  }
  .footer-cta-active:hover { background: #4A3BA8; }
  .footer-cta-active:active { transform: scale(0.98); }
  .footer-cta-disabled {
    background: #CCCCCC;
    cursor: not-allowed;
  }
  /* ══ Responsive ══ */
  @media (max-width: 1024px) {
    .cart-content { padding: 0 var(--layout-tab-pad); }
    .sub-gnb-b-inner {
      padding: 16px var(--layout-tab-pad);
      gap: 20px;
      justify-content: space-between;
    }
    .sub-gnb-b-pill {
      flex: 1 1 auto;
      max-width: none;
      padding: 14px 28px;
      min-height: 56px;
    }
    .footer-inner { padding: 20px 32px; gap: 30px; }
  }

  @media (max-width: 640px) {
    .sub-gnb-b-inner {
      padding: 12px var(--layout-mob-pad);
      gap: 12px;
      flex-direction: column;
      align-items: stretch;
    }
    .sub-gnb-b-pill {
      flex: 1 1 auto;
      max-width: none;
      width: 100%;
      padding: 12px var(--layout-mob-pad);
      min-height: 48px;
      border-radius: var(--radius-lg);
    }
    .sub-gnb-b-pill-left { gap: 6px; }
    .sub-gnb-b-arrow { width: 18px; height: 15px; }
    .sub-gnb-b-plus { font: var(--text-m-body-16B); }
    .sub-gnb-b-back { font: var(--text-m-body-16B); }
    .sub-gnb-b-title { font: var(--text-m-title-18B); font-family: var(--font-en-display); font-weight: 400; }
    .cart-main { padding: 30px 0; }
    .cart-content { padding: 0 12px; gap: 30px; }
    .sec-header { padding: 16px 20px; }
    .sec-title { font-size: 18px; }
    /* 2026-08-17(재정정) — front-uiux.md §4 대/중 2단 체계 확정: 카드(대) 반경은
       PC 50px(--radius-2xl) / Mobile 30px로 의도적으로 다르다(동일값 통일이 아님) —
       Stephen 확정 지침에 따라 모바일 전용 30px 오버라이드를 다시 명시 */
    .order-card { border-radius: 30px; }
    .order-card-inner { padding: 20px; gap: 30px; }
    /* 2026-08-25: 본상품(.product-row)↔옵션카드(.option-subcard-list) 사이 여백만 30%
       축소(30px → 21px) — order-card-inner의 gap은 체크박스행 등 다른 형제 간격에도
       공유되므로 건드리지 않고, 이 한 지점만 margin-top으로 상쇄(-9px) */
    .option-subcard-list { margin-top: -9px; }
    /* 2026-11-12(Stephen 지시): 모바일 카드 상단 행(체크·삭제)↔본상품 행(.product-row) 사이 여백 30% 축소(30px → 21px) —
       gap 은 다른 형제 간격과 공유되므로 위와 같은 방식으로 이 지점만 margin-top 으로 상쇄(-9px) */
    .product-row { margin-top: -9px; }
    /* 2026-11-12(Stephen 지시): 모바일 본상품 카드의 Day/12H 가격 사이 구분 '/' 제거(숨김) — 옵션 카드(.dual-price-row--opt)는 제외, 모바일만, PC 는 유지 */
    .dual-price-row:not(.dual-price-row--opt) .price-sep { display: none; }
    /* 2026-11-12(Stephen 지시): 모바일 상품 카드 가격(Day/12H) 자간 -0.5px 해제(기본 자간으로 복원) — 한 행 유지용 줄바꿈 금지만 남김 */
    .dual-price-row:not(.dual-price-row--opt) .price-unit { white-space: nowrap; }
    /* 2026-11-12(Stephen 지시): 모바일 본상품 금액 숫자를 숫자 전용 폰트 토큰(--font-en-d-din, D-DIN Exp)으로 교체 + 볼드 최대(등록된 최대 웨이트 700 — Bold 가 가장 높음).
       D-DIN 은 한글 글리프가 없으므로 '요금 미정' 같은 한글이 .price-amount 에 들어가도 깨지지 않게 기존 한글 헤딩 폰트를 뒤에 대체로 둔다 */
    .dual-price-row:not(.dual-price-row--opt) .price-amount { font: var(--text-m-num-18B); /* 2026-11-12: 등록한 모바일 숫자 전용 토큰(app.css) — 900·18px·D-DIN, 한글 대체 폰트 포함 */ -webkit-text-stroke: 0.5px currentColor; /* 2026-11-12(Stephen 지시 '더 굵게'): D-DIN 은 700 이 최대 웨이트라 900 지정만으로는 변화가 없어 같은 색 0.5px 외곽선으로 굵기를 더함 */ }
    /* 2026-11-12(Stephen 지시): 모바일 Day·12H 두 금액을 항상 한 행으로(줄바꿈 금지) — 한 행 폭 확보를 위해 두 금액 사이 간격만 8px → 6px */
    .dual-price-row:not(.dual-price-row--opt) { flex-wrap: nowrap; gap: 6px; }
    /* 2026-08-19(재정정): 가로 1열 재배치는 Stephen이 요청한 적 없는 임의 변경이었음 —
       PC와 동일한 세로중앙정렬 구조(column/center)로 되돌리고, 패딩만 카드 크기에 맞춰
       축소 유지. 2026-09-28: 빈 상태 아이콘 84px→42px(50% 축소), 안내텍스트
       --text-m-title-21→--text-m-title-18B→--text-m-body-16B(한 단계 추가 하향) */
    .empty-card { padding: 40px 24px; gap: 20px; }
    .empty-icon { width: 42px; }
    .empty-text { font: var(--text-m-body-16B); }

    /* 2026-08-24(재변경): 세로 2줄 구조 대신, 쿠폰명 말줄임(ellipsis)으로 항상 한 줄 유지 —
       아래 .coupon-label 말줄임 처리와 세트(PC·모바일 공통 로직으로 이동, 이 오버라이드 제거) */
    /* 2026-08-18: 20% 축소(120px → 96px) + 상단 정렬 반영 */
    .product-img { width: 96px; height: 96px; border-radius: 24px; }
    /* 2026-08-18: 이미지~정보그룹 여백 축소(20px → 12px) + 이미지 상단 정렬(기존
       align-items:center는 .product-row 기본 규칙 — 이미지 축소 후 정보그룹과 세로
       중앙정렬되면 어색해 보여 상단 기준으로 변경) */
    /* 2026-11-12(Stephen 지시): 모바일 상품 이미지↔상품명·가격 영역 좌우 여백 20% 추가(12px → 14.4px) */
    .product-row { gap: 14.4px; align-items: flex-start; }
    /* 2026-08-17: min-width:0(PC 기본값)이라 좁은 화면에서 이미지 옆에서 한없이 짜부라져
       대여기간 배지("12H"/"24H"/"1일"/"구매")·가격 텍스트가 세로로 쪼개져 보이던 결함
       수정 — 폭이 부족하면 이미지 아래 새 줄로 완전히 내려가도록 최소폭 확보(.product-row는
       이미 flex-wrap:wrap이라 이 min-width만 주면 자동으로 줄바꿈됨). 2026-08-18:
       .product-meta+.qty-wrap을 .product-info-group으로 묶으면서 이 오버라이드도
       래퍼 기준으로 이동, 좌측 패딩(16px)은 불필요 요소로 판단돼 제거 */
    .product-info-group { min-width: 180px; padding: 0; }
    /* 2026-08-18: PC .item-name과 동일 계열(htitle, 900 Black)로 통일 — 모바일 카드
       규모에 맞춰 신설된 --text-m-htitle-20B(20px Black) 적용(기존 --text-m-body-16B
       16px Bold보다 한 단계 더 굵고 큼) */
    .product-name { font: var(--text-m-htitle-20B); margin-bottom: 6.5px; /* 2026-11-12(Stephen 지시): 상품명↔가격 행 세로 여백 30% 추가(5px → 6.5px), 모바일만 */ }
    /* 2026-08-17: 옵션상품 하위카드도 본상품과 동일한 원인(min-width:0 무한축소)으로 상품명이
       "SONY PXW-" / "Z90"처럼 쪼개져 보이던 결함 — 동일하게 최소폭 확보 + 줄바꿈 허용 */
    /* 2026-08-18: 기존 width:100%(기본 규칙)가 margin-left:28px에 더해져 카드 우측이
       order-card-inner 우측 패딩을 무시하고 그만큼 밀려나가던 결함 — width:auto로 교체해
       flex 스트레치가 margin을 반영해 폭을 계산하도록 수정(폭을 더 줄이는 방향) */
    .option-subcard { flex-wrap: wrap; margin-left: 28px; width: auto; padding: 16px 16px; }
    .option-subcard-connector { left: -28px; }
    .option-subcard-info { min-width: 140px; }
    /* 2026-08-18: 20% 축소(120px → 96px)
       2026-08-25: 썸네일 이미지 10% 추가 축소(96px → 86.4px, radius 24px → 21.6px) */
    .option-subcard-img { width: 86.4px; height: 86.4px; border-radius: 21.6px; }
    /* 2026-08-18: 한 단계 큰 토큰으로 교체(--text-m-script-14B 14px Bold →
       --text-m-body-16B 16px Bold) */
    .option-subcard-name { font: var(--text-m-body-16B); }
    /* 2026-08-18: card-top-row(모바일 OrderCard 체크박스+삭제)가 PC .item-card-topbar와
       동일한 delete-btn(14px+padding8px) 공유 클래스를 그대로 써서 모바일 반응형 비율이
       전혀 반영되지 않던 결함 — ui-mobile.md 최소 터치타겟(44×44px) 기준으로 이 컨텍스트만
       확대(다른 delete-btn 사용처는 영향 없음).
       2026-09-16(Stephen 지시): 체크박스 아이콘을 사각형(checkbox-svg, 24px 확대값 사용)
       에서 PC와 동일한 곡선 아이콘(checkbox-btn-terms, 19.8×13.2px — 위 .card-top-row
       .checkbox-btn-terms svg 참고)으로 교체하면서 checkbox-svg 규칙은 삭제(더 이상 이
       클래스를 쓰는 마크업이 없음). 아이콘 자체가 작아진 만큼 패딩을 10px → 16px로
       늘려, 버튼 전체 터치 영역이 여전히 44×44px 이상을 유지하도록 보정
       (19.8+16×2=51.8px, 13.2+16×2=45.2px — 가로·세로 모두 44px 이상 확보). */
    /* 2026-11-12(Stephen 지시): 모바일 카드 상단 행(체크·삭제)의 상하 여백(버튼 패딩 16px) 30% 축소 → 위·아래 각 4.8px.
       버튼 패딩 자체를 줄이면 터치 영역이 44px 아래로 내려가므로(ui-mobile.md 44×44 기준) 패딩은 유지하고 행에 음수 상하 margin 으로 상쇄 */
    .card-top-row { margin-block: -4.8px; }
    .card-top-row .checkbox-btn { padding: 16px; }
    /* 2026-11-12(Stephen 지시): 터치 영역(버튼)과 아이콘의 중앙 정렬 — 삭제 X 는 인라인 svg 라 줄 높이(글자 기준선)만큼 위로 치우쳐 있어 flex 중앙 정렬로 고정(체크는 이미 flex 중앙). line-height:0 으로 글자 높이 영향 제거 */
    .card-top-row .delete-btn { padding: 14px; display: flex; align-items: center; justify-content: center; line-height: 0; }
    .card-top-row .checkbox-btn { line-height: 0; }
    .card-top-row .delete-btn svg { display: block; }
    .card-top-row .delete-btn svg { width: 16px; height: 16px; }
    .qty-ctrl { gap: 16px; }
    .qty-num { padding: 6px 14px; font-size: 13px; }
    .acc-head { padding: 16px 20px; border-radius: 20px; }
    .acc-label { font-size: 15px; }
    /* 2026-08-19(재조정): 21px가 과했다는 피드백 — 한 단계 작은 토큰(--text-m-title-18B,
       18px Bold)으로 축소. PC(--text-pc-title-18, 18px Bold)와 완전히 동일한 크기·굵기.
       2026-09-16(Stephen 재지시) — 모바일에서 한 단계 더 낮춤(--text-m-body-16B, 16px
       Bold). "대여 방법"·"반납 방법" 아코디언 값 라벨(선택완료 값 + 미선택 안내 텍스트
       전부)이 이 클래스를 공유해 양쪽에 함께 적용됨. PC(--text-pc-title-18, 18px)는
       변경 없음 — 모바일 전용. */
    .acc-value { font: var(--text-m-body-16B); }
    /* 2026-09-16(Stephen 재지시, 분리) — "미선택" 안내 텍스트만 한 단계 더 낮춰
       --text-m-script-14B(14px Bold)로 별도 분리. .acc-value-unset이 .acc-value보다
       뒤에 선언돼 있고 특이성도 더 높아(클래스 2개) 이 font 규칙이 우선 적용됨 — 실제
       선택완료 값(위 .acc-value, 16px)은 영향받지 않음. */
    .acc-value-unset { font: var(--text-m-script-14B); }
    .acc-body { padding-top: 20px; }
    .datetime-btn { padding: 12px 16px; }
    /* 2026-09-03(Stephen 확정) — 모바일에서 한 단계 큰 토큰으로 상향(16px Bold→18px,
       PC 기본값과 동일한 크기가 됨). 수령/반납 양쪽 버튼이 이 클래스를 공유해 함께 적용됨.
       2026-09-21(같은 날 후속) — 굵기를 18B(700)→18L(500)로 한 단계 낮춤(위 base 규칙과
       동일 이유). */
    .datetime-btn-label { font: var(--text-m-title-18L); font-family: var(--font-en-display); letter-spacing: -0.5px; }
    /* .time-list/.time-row 모바일 오버라이드는 2026-09-21 TimePickerGrid.svelte
       이관 시 그쪽 컴포넌트 내부 @media 블록으로 함께 이동함. */
    .total-gray-section { padding: 20px; }
    .total-dark-box { padding: 16px var(--layout-mob-pad); }
    .total-label { font-size: 14px; }
    .total-num { font-size: 18px; }
    .cart-footer { padding-bottom: max(14px, env(safe-area-inset-bottom)); }
    .footer-inner { padding: 16px 16px 14px; gap: 16px; flex-direction: column; align-items: stretch; }
    .footer-terms { flex-shrink: 1; justify-content: center; }
    /* 2026-08-17: 기존 13px는 모바일 타이포 스케일 어디에도 정확히 대응하지 않는
       하드코딩값이었음(script-12/14B 사이) — 한 단계 큰 토큰(--text-m-body-16B,
       16px Bold)으로 교체, PC 기본값(16px)과도 동일해짐.
       2026-09-16(Stephen 재지시) — 모바일에서 한 단계 더 낮춤(--text-m-script-14B,
       14px Bold). 안의 "이용안내" 링크(.terms-guide-link)는 font: inherit라 별도
       수정 없이 함께 축소됨. PC 기본값(16px)은 변경 없음. */
    .footer-terms-text { font: var(--text-m-script-14B); white-space: normal; }
    /* 2026-09-16(Stephen 지시) — 위 텍스트 축소에 비례해 체크아이콘도 10% 축소
       (22×15px → 19.8×13.5px). .checkbox-btn-terms svg는 아이템 카드 선택·동의항목
       체크박스 등 이 페이지 곳곳에서 공유되므로, 전역 규칙을 바꾸지 않고 footer 영역
       (.footer-terms)에만 한정된 선택자로 별도 적용 — 다른 체크박스 크기는 영향 없음. */
    .footer-terms .checkbox-btn-terms { --check-w: 19.8px; --check-h: 13.5px; }
    /* 2026-08-18: 기존 15px 하드코딩값을 한 단계 큰 토큰(--text-m-title-18B, 18px Bold)으로 교체 */
    .footer-cta { flex: none; width: 100%; height: 56px; font: var(--text-m-title-18B); }
    .price-detail-list { padding: 0 10px; }
    /* 모바일 letter-spacing (m-body_com_16b: -0.5px, m-titie_com_18b: -0.3px) */
    .product-name { letter-spacing: -0.3px; }
    .form-section-label { letter-spacing: -0.5px; }
    .form-check-label { letter-spacing: -0.5px; }
    .coupon-label { letter-spacing: -0.5px; }
    .coupon-expiry { letter-spacing: -0.5px; }
    .price-row-label { letter-spacing: -0.5px; }
    .price-row-val { letter-spacing: -0.5px; }
    /* 2026-08-18: 모바일 반응형 — 폰트 한 단계 큰 토큰(하드코딩 12px → --text-m-script-14B
       14px Bold, 기존 font-weight:700과 동일 weight 유지) + BG 패딩 확대(8px 12px → 12px 20px) */
    /* 2026-08-18(후속): 상하 패딩만 20% 축소(12px → 9.6px), 좌우 20px는 유지 */
    /* 2026-09-21(Stephen 지시) — 상하 패딩 20% 축소(9.6px → 7.68px), 같은 날 재지시로
       두 차례 더 20%씩 누적 축소(7.68px → 6.144px → 4.9152px, 총 3회 누적). 좌우 패딩은
       변경 없음. */
    .combo-btn { padding: 4.9152px 20px; }
    .combo-label { font: var(--text-m-script-14B); }
    .f-input { letter-spacing: -0.5px; }
    .copy-label { letter-spacing: -0.5px; }
    .acc-label { letter-spacing: -0.3px; }
    .sub-gnb-b-pill { padding: 12px 20px; border-radius: var(--radius-lg); min-height: 44px; }
  }

  /* 2026-09-21(Stephen 지시, PC 반응형 폰트 축소 파일럿) — 장바구니 화면 3개 영역
     (대여예약옵션 카드·Order Total·하단 약관/CTA)의 PC(≥641px) 전용 폰트 크기 신설.
     기준: 현재 모바일 반응형 값보다 타이포 등급 한 단계(25→18→16→14→12) 작게 — 이
     요소들 대부분은 별도 PC 전용 값이 없어(위 max-width:640px 블록만 존재) 모바일과
     동일한 크기를 PC에도 그대로 쓰고 있었다(대표 사례: .acc-value가 이름은 PC 토큰
     (--text-pc-title-18)이지만 실제로는 모바일에도 동일 18px가 적용되던 구조). 이건
     3개 영역 한정 파일럿 적용분 — 문제 없으면 추후 전역 확대 예정(Stephen 지시, 아직
     결정 전).
     ⚠️ 제외 대상(이미 "모바일 값 재사용" 문제에 해당하지 않음): .combo-label(이미
     --text-pc-body-14 전용값 보유) · .rental-form .datetime-btn-label(같은 날 앞선
     작업으로 이미 16px PC 전용값 적용) · .datetime-btn-holiday-badge/.period-unset
     (이미 12px 최저 등급이라 더 축소 불가) · .acc-value-unset(부모 상속, 별도 처리
     보류) · 각 "-unit"류 보조 단위 스팬(원/p/일 등, 숫자·레이블과의 시각적 짝을
     유지하기 위해 이번 파일럿에서는 제외).
     각 규칙은 font shorthand 대신 font-size(필요 시 line-height)만 개별 지정해
     기존 font-family·font-weight·letter-spacing은 그대로 유지한다 — 단, 이미 shorthand
     토큰(font:)을 쓰던 요소(.acc-value·.delivery-deadline·.footer-terms-text·
     .footer-cta)는 "한 단계 작은 토큰"으로 shorthand째 교체(그 토큰 자체의 weight를
     그대로 따름 — 원래 굵기와 다를 수 있음, 특히 .footer-cta는 모바일 900(Black)에서
     PC는 --text-pc-title-16의 700으로 낮아짐 — 전역 확대 검토 시 재확인 필요). */
  @media (min-width: 641px) {
    /* 2026-09-21(Stephen 지시, 같은 블록 후속) — "대여 방법"/"반납 방법" 아코디언 헤더
       (.acc-head)와 대여/반납 날짜·시간 버튼(.datetime-btn — 열린 상태·접힘요약 bar 공용)
       배경 박스의 상하 여백을 PC 한정 30% 축소. 좌우 여백은 변경 없음.
       .acc-head: 30px(전체) → 상하만 21px(30*0.7)로 분리, 좌우 30px 유지.
       .datetime-btn: 15px(상하) → 10.5px(15*0.7), 좌우 20px 유지. */
    .acc-head { padding: 21px 30px; }
    .datetime-btn { padding: 10.5px 20px; }

    /* — 대여예약옵션 카드(.order-card-inner) — */
    .acc-label { font-size: 14px; }
    .acc-value { font: var(--text-pc-body-14); }
    .acc-collapsed-summary .datetime-btn-label { font-size: 16px; line-height: 200%; }
    .delivery-deadline { font: var(--text-pc-script-12); }
    .form-section-label { font-size: 14px; }
    .form-check-label { font-size: 12px; }
    .f-input { font-size: 12px; }
    /* 우편번호 읽기 전용 칸(2026-10-13, Stephen 지시) — 번호/안내 입력칸만 PC 전용 값을 한 단계 위(12px → 14px)로 상향, "우편번호" 라벨은 12px 유지. 다른 .f-input은 그대로 */
    .f-affix-label { font-size: 12px; }
    .f-affix .f-affix-input { font-size: 14px; }
    .copy-label { font-size: 12px; }

    /* — Order Total(.cs-section) — */
    .section-sub-label { font-size: 14px; }
    .price-period-label { font-size: 14px; }
    .period-num { font-size: 16px; }
    .price-row-label { font-size: 12px; }
    .price-row-large { font-size: 14px; }
    .price-row-val { font-size: 14px; }
    .points-label { font-size: 12px; }
    .points-num { font-size: 14px; }
    .total-label { font-size: 12px; }
    .total-num { font-size: 16px; }
    .total-points-label { font-size: 12px; }
    .deposit-label { font-size: 12px; }
    .deposit-num { font-size: 14px; }

    /* — 하단 약관·CTA(.footer-inner) — */
    .footer-terms-text { font: var(--text-pc-script-12); }
    .footer-cta { font: var(--text-pc-title-16); }

    /* — 배송 휴무일 안내문(.cal-holiday-guide-note) — 2026-09-21 같은 날 후속 추가.
       모바일이 이미 12px(--text-m-script-12, 사다리 최저 등급)까지 내려가 있는데 PC는
       별도 값이 없어 14px(raw) 그대로였음 — §23-3 B 패턴(raw 속성 요소)에 따라 font-size만
       12px로 낮추고 weight(700)·color·letter-spacing은 기존 그대로 유지. */
    .cal-holiday-guide-note { font-size: 12px; }
  }

  /* ── Pending reservation banner */
  /* ── 전체 일괄 설정 배너 ── */
  /* ── bulk-panel: 화이트 카드 (front-uiux §16 준수) ── */
  .bulk-panel {
    background: #fff;
    /* front-uiux.md §4 "카드(대)" Mobile값 — 30px. 이 컴포넌트는 @media(min-width:641px)
       에서 display:none이라 PC에는 노출되지 않으므로 항상 Mobile값(30px)을 쓴다(2026-08-17
       Stephen 확정 — .order-card/.item-card와 같은 "카드(대)" 계열, PC값 50px는 여기 해당 없음) */
    border-radius: 30px;
    margin-bottom: 12px;
    /* 2026-11-12(Stephen 지시): '+ 상품추가하기' 버튼↔이 카드 사이 여백 40% 추가(섹션 gap 30px + 12px = 42px). PC 에서는 이 패널이 숨겨져 모바일 전용 */
    margin-top: 12px;
    overflow: hidden;
    box-shadow: 0 2px 8px rgba(0,0,0,0.06);
  }
  /* PC에서는 detail-pane이 동일 역할 — bulk-panel 중복 노출 방지 */
  @media (min-width: 641px) {
    .bulk-panel { display: none; }
  }
  .bulk-head {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 30px 20px 16px;
    background: none;
    border: none;
    cursor: pointer;
    min-height: 54px;
  }
  /* 닫힘 상태에선 .bulk-body(border-top로 이어지는 하단 여백 16px)가 없어 pill 전체의
     하단 여백만 상단(30px)보다 좁아 보이던 문제 — 닫힘 상태에 한해 상하 패딩 대칭(2026-08-17) */
  .bulk-head-closed { padding-bottom: 30px; }
  .bulk-head-title {
    /* 2026-08-17: 카드 자체는 큰 pill(min-height:54px+상하 넉넉한 패딩)인데 라벨만
       가장 작은 타이포 토큰(14px)이라 속이 빈 것처럼 어정쩡해 보이던 문제 — 다른
       섹션 헤더(.sec-title 등)와 동일한 소제목 톤인 18px Bold로 확대 */
    font: var(--text-m-title-18B);
    color: var(--cs-purple, #3B2F8A);
    flex: 1;
    text-align: left;
  }
  .bulk-chevron {
    color: var(--cs-text-dark, #444);
    flex-shrink: 0;
    transition: transform 0.3s;
  }
  .bulk-body {
    padding: 16px 20px 30px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    border-top: 1px solid var(--cs-lilac, #ECEBF4);
  }
  /* "대여예약옵션" 헤더 + 접힌 상태 수령/반납 요약을 하나의 배경 레이아웃으로 묶음(2026-09-03,
     Stephen 확정) — bulk-panel의 기존 흰 배경을 그대로 물려받아 새 색상은 만들지 않고,
     구조적으로 bulk-head+bulk-collapsed-bar를 한 div 안에 묶기만 한다. */
  .bulk-collapsed-group {
    display: flex;
    flex-direction: column;
  }
  /* 내부는 "대여 방법"/"반납 방법"의 acc-collapsed-summary와 완전히 동일한 datetime-wrap
     레이아웃을 그대로 재사용(임의 신규 UI 금지, Stephen 확정). 좌우 패딩은 각 자식
     acc-collapsed-summary(padding:0 30px 20px, .datetime-wrap과 결합한 선택자로 적용)가
     이미 갖고 있어 여기서는 세로 배치만 담당. */
  .bulk-collapsed-bar {
    display: flex;
    flex-direction: column;
  }
  /* 2026-09-21(Stephen 지시, 같은 날 후속 수정) — "대여 방법"/"반납 방법" bar UI(acc-head
     재사용, 값 미선택 시에도 상시 노출)를 위한 좌우 여백 래퍼. .acc-head는 이 패널이
     열렸을 때(.bulk-body { padding:16px 20px 30px }, 좌우 20px) 안에서 렌더링되는 것과
     "동일 컴포넌트"이므로, 열림/닫힘 상태 전환 시 가로폭이 달라 보이지 않으려면 이
     컨테이너도 .bulk-body와 동일한 좌우 20px을 써야 한다 — 처음에는 옆의 날짜/시간 요약
     (.datetime-wrap.acc-collapsed-summary, 좌우 30px — 이건 acc-head가 아니라 별개
     컴포넌트라 30px가 정상)의 값을 잘못 참고해 30px로 넣었던 결함을 Stephen 지적으로
     발견·수정(30px→20px). gap은 .accordions(아코디언 열림 상태)와 동일한 10px 유지. */
  .bulk-collapsed-methods {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 0 20px 20px;
  }

</style>
