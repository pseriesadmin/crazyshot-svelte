<script lang="ts">
  import ImageLink from '$lib/components/common/ImageLink.svelte'
  import { resolveWished } from '$lib/stores/wishState.svelte'
  import CardKeywordChips from '$lib/components/products/CardKeywordChips.svelte'
  import { createDeleteSafetyToast } from '$lib/utils/deleteSafetyToast.svelte'
  import DeleteIconButton from '$lib/components/common/DeleteIconButton.svelte'
  import { goto } from '$app/navigation';
  import { buildProductMetaDescription } from '$lib/utils/pageMeta';
  import SeoHead from '$lib/components/common/SeoHead.svelte';
  import JsonLd from '$lib/components/common/JsonLd.svelte';
  import { buildProductJsonLd, buildBreadcrumbJsonLd } from '$lib/utils/jsonLd';
  import { supabase } from '$lib/services/supabase';
  import { trackProductView, trackCartAdd } from '$lib/analytics/behaviorTracker';
  import ProductHero from '$lib/components/products/ProductHero.svelte';
  import { soloMobileHero } from '$lib/utils/mobileImages';
  import CalendarTimePicker from '$lib/components/products/CalendarTimePicker.svelte';
  import ProductDPCard from '$lib/components/products/ProductDPCard.svelte';
  import BadgeChip from '$lib/components/cms/badge/BadgeChip.svelte';
  import BundleComponentToggle from '$lib/components/products/BundleComponentToggle.svelte';
  import type { BundleComponentView } from '$lib/types/bundleComponent';
  import type { Tables, ProductOptionLinkRow, ProductBundleLinkRow } from '$lib/types/database';
  import type { ContentBlock } from '$lib/types/content-editor';
  import { imageBlockBoxStyle } from '$lib/types/content-editor';
  import {
    clampReservationQty,
    createMultiUnitReservation,
    resolveParentProductId,
    clampToAvailableStock,
    type UnitReservationResult,
    type ReservationOptionInput,
  } from '$lib/services/reservationHelper';
  import { isRealMemberSession } from '$lib/utils/authGuard';
  import SignUpModal from '$lib/components/auth/SignUpModal.svelte';
  import { csToast } from '$lib/utils/toast';
  import { parsePriceDisplayMode, priceDisplayBadgeLabel, isBookingBlockedByMode } from '$lib/utils/priceDisplayMode';
  import PriceModeBadge from '$lib/components/products/PriceModeBadge.svelte';
  import { toggleWish } from '$lib/utils/wishlist';
  import { openWishMdSheet } from '$lib/stores/wishMdSheet.svelte';
  import { normalizeKeyValueList } from '$lib/utils/keyValueList';
  import PdfModal from '$lib/components/common/PdfModal.svelte';
  import ProductDetailBannerStrip from '$lib/components/products/ProductDetailBannerStrip.svelte';
  import type { ProductDetailBanner } from '$lib/utils/productDetailBanner';
  import { getSupabaseUrl } from '$lib/env/supabasePublic';
  import { normalizeManualFiles, manualPublicUrl } from '$lib/utils/productManuals';
  import { resolveLeadRule, isPickupDateBlocked, leadTimeMessage, stripServerGuardPrefix } from '$lib/utils/pickupLeadTime';

  /** 실서비스 DB products 행 (가격·status 등 런타임 컬럼 포함) */
  type ProductRow = Tables<'products'> & {
    base_price_daily: number;
    base_price_12h?: number | null;
    base_price_weekly?: number;
    base_price_monthly?: number;
    status?: string;
    image_url?: string;
    content_blocks?: unknown;
    product_caption?: string | null;
    sale_only?: boolean | null;
    sale_price?: number | null;
  };

  interface ReviewItem {
    id: string;
    author_name: string;
    title: string;
    content: string;
    created_at: string;
    isMine?: boolean;
  }

  interface ShotlogItem {
    id: string;
    title: string;
    author: string;
    img: string | null;
    desc: string | null;
    createdAt: string;
  }

  interface PopularItem {
    id: string;
    name: string;
    slug: string | null;
    imageUrl: string | null;
    price24h: number;
    category: string | null;
    isSaleOnly: boolean;
    salePrice: number | null;
    priceMode?: string | null;
  }

  interface DisplayCategory {
    id: string;
    code: string;
    name: string;
    sort_order: number;
    icon_url: string | null;
    icon_active_url?: string | null;
  }

  interface Props {
    data: {
      product: ProductRow;
      productId: string;
      optionLinks: ProductOptionLinkRow[];
      optionBundleComponents?: Record<string, BundleComponentView[]>;
      bundleLinks: ProductBundleLinkRow[];
      availableStock?: Record<string, number>;
      session: { user: { id: string; email?: string } } | null;
      reviews: ReviewItem[];
      depositAmount: number | null;
      rentalPeriods: { id: string; name: string }[];
      rentalMethods: { id: string; name: string; method_key: string | null; is_delivery_type?: boolean | null; deadline_time?: string | null }[];
      shippingPolicy: { items: { label: string; fee: number }[]; guide: string } | null;
      shotlogs: ShotlogItem[];
      popularProducts: PopularItem[];
      wishedIds: string[];
      isLoggedIn: boolean;
      categoryLabel: string | null;
      categories: DisplayCategory[];
      /** 상품 배지(CMS 프로모션 '배지') — 상품 id → 배지 목록 */
      productBadges?: Record<string, import('$lib/types/badge').CustomerBadge[]>;
      productCardKeywords?: Record<string, string[]>;
      detailBanner?: ProductDetailBanner | null;
    };
  }
  let { data }: Props = $props();

  const product = $derived(data.product);

  $effect(() => {
    trackProductView(data.productId, product?.name);
  });

  // ── Product info state
  let qty = $state(1);
  function buildOptionItems(links: ProductOptionLinkRow[]) {
    return links.map((link) => ({
      id: link.option_product_id,
      label: link.option_product_name,
      // OPT-FREE-1: 무료 제공(is_free) 옵션은 화면에 0원으로 표시하고, 실제 제출 시에도
      // unit_price=0으로 보낸다(서버 set_reservation_options가 이를 다시 한번 강제하므로
      // 이중 방어) — CMS ProductDetailPanel.svelte의 동일 토글과 짝을 이루는 고객화면 반영.
      price: link.is_free ? 0 : (link.price_24h ?? 0),
      price12h: link.is_free ? 0 : (link.price_12h ?? null),
      // [C-1] 필수 옵션 기본 수량 1 — 단, 가용재고가 0이면 무조건 1로 세팅하지 않고 0으로 시작
      // (2026-09-03, QA 지적 — 재고 0인 필수옵션도 예약이 그대로 제출되던 결함 수정).
      // handleReserve 제출 검증이 "필수 옵션 qty===0"이면 별도 안내 후 차단하므로, 재고가
      // 없는 필수 옵션은 이 경로로 자연스럽게 제출이 막힌다.
      // OPT-QTYLOCK-1(2026-09-28 수정): 여기서 qty(본상품 수량) 상태를 절대 읽지 않는다 —
      // buildOptionItems는 data.optionLinks 변경 시 재호출되는 아래 $effect 안에서 실행되는데,
      // 여기서 qty를 읽으면 Svelte 5가 그 이펙트를 qty에도 의존하게 만들어 "본상품 수량을
      // 바꿀 때마다 모든 옵션이 data.optionLinks 기준으로 통째로 재생성되며, 일반(필수 아님·
      // 수량연동 아님) 옵션이 사용자가 늘려둔 수량과 무관하게 조용히 0으로 초기화"되는 결함을
      // 낳았다(필수+일반 옵션이 함께 있는 실제 운영 상품으로 재현 확인됨). qty_follows_main
      // 옵션의 실제 수량 동기화는 아래 두 번째 $effect(마운트 시에도 1회 실행되므로 초기값도
      // 거기서 보정됨) 전용으로 맡기고, 여기서는 qty_follows_main을 이 조건에서 제외한다.
      qty: link.is_required ? Math.min(1, stockCapFor(link.option_product_id)) : 0,
      is_required: link.is_required,
      min_select_required: link.min_select_required,
      delivery_rental_disabled: link.delivery_rental_disabled,
      is_free: link.is_free,
      qty_follows_main: link.qty_follows_main,
      limit_to_main_qty: link.limit_to_main_qty ?? false,
      single_select: link.single_select ?? false,
      image_url: link.image_url,
    }));
  }
  let optionItems = $state(buildOptionItems(data.optionLinks));
  // 상품 상세는 같은 컴포넌트가 SPA 네비게이션으로 재사용됨 — data.optionLinks 변경 시 재동기화 필수
  $effect(() => {
    optionItems = buildOptionItems(data.optionLinks);
  });
  // OPT-QTYLOCK-1: 본상품 수량(qty)이 바뀔 때마다 qty_follows_main 옵션의 수량을 그대로
  // 따라가게 동기화 — 스테퍼가 비활성화돼 있어 이 옵션들의 수량을 바꿀 수 있는 유일한 경로.
  //
  // ⛔ 무한루프 결함(2026-09-28 발견·수정, OPT-QTYLOCK-1과 같은 코드에서 함께 발견됨):
  // 이전 코드는 `optionItems.map(...)`으로 무조건 새 배열을 만들어 매번 `optionItems`에
  // 재대입했다. `.map()`은 내용이 하나도 안 바뀌어도 항상 새 배열 참조를 반환하므로, 이
  // 이펙트가 `optionItems`를 읽고(map 호출) 또 그 결과를 `optionItems`에 다시 쓰는 매 실행마다
  // "변경"으로 감지되어 스스로를 끝없이 재실행시켰다(실측: 페이지 진입 직후 초당 수백 회
  // 무한 실행 — qty_follows_main 옵션이 단 하나도 없는 상품에서도 발생). 이 CPU 낭비가 옵션
  // 수량 +/- 버튼 클릭 시 화면이 갱신되지 않는 것처럼 보이는 원인이기도 했다(렌더링이 이
  // 무한루프에 계속 밀려 사용자 클릭으로 인한 정상 업데이트가 화면에 안착하지 못함).
  // 수정: 실제로 qty_follows_main 옵션의 목표 수량이 현재 값과 달라졌을 때만 새 배열을
  // 만들어 대입한다(changed 플래그) — 아무 변화가 없으면 optionItems를 건드리지 않아
  // 이 이펙트가 스스로를 재트리거하지 않는다.
  $effect(() => {
    const mainQty = qty;
    let changed = false;
    const next = optionItems.map((o) => {
      // 본 상품 수량으로 제한: 본상품 수량보다 많이 담겨 있으면 줄인다
      if (o.limit_to_main_qty && o.qty > mainQty) {
        changed = true;
        return { ...o, qty: mainQty };
      }
      if (!o.qty_follows_main) return o;
      // 선택(필수 아님) 연동 옵션은 기본 0으로 시작하고, 고객이 담은 경우(qty>0)에만 본상품 수량을 따라간다(2026-10-11)
      // 필수 연동 옵션은 기존대로 항상 본상품 수량과 같다
      if (!o.is_required && o.qty === 0) return o;
      const target = Math.min(mainQty, stockCapFor(o.id));
      if (o.qty === target) return o;
      changed = true;
      return { ...o, qty: target };
    });
    if (changed) optionItems = next;
  });

  // 결합상품 (Phase 1 — name only, no click navigation)
  let bundleItems = $state(data.bundleLinks ?? []);
  $effect(() => {
    bundleItems = data.bundleLinks ?? [];
  });
  let optionsOpen = $state(true);
  // 결합상품 옵션의 구성 펼침 — PC·모바일 두 렌더가 같은 상태를 쓴다
  let openBundleOptions = $state<Record<string, boolean>>({});
  let hasOptionItems = $derived(optionItems.length > 0);
  let isReserving = $state(false);

  // ── 가용 재고 상한 (2026-09-02, Stephen GATE B 승인 — Migration 421)
  // "등록된 총 수량 - 점유되지 않은 실제 가용 재고"를 수량 스테퍼 상한에 반영(사전차단).
  // 날짜 무관 — 페이지 로드 시점의 현재 점유 상태 스냅샷 1회만 사용(실시간 재조회 없음,
  // Stephen 확정). MAX_RESERVATION_QTY(10) 안전상한은 그대로 병행 적용.
  function stockCapFor(productId: string): number {
    return clampToAvailableStock(data.availableStock?.[productId]);
  }
  const mainStockCap = $derived(stockCapFor(product?.id != null ? String(product.id) : ''));

  // 결합상품(Phase 2 P2-4) — 패키지 가용재고는 min(패키지, 각 결합상품)이라, 결합상품 중 하나라도
  // 가용 0이면 "구성품 재고 부족"으로 안내를 구분한다(메인 재고 부족과 다른 원인 안내).
  const bundleStockShort = $derived(
    (data.bundleLinks ?? []).some((b) => (data.availableStock?.[b.bundle_product_id] ?? 0) <= 0),
  );
  const mainStockShortMessage = $derived(
    bundleStockShort ? '구성품 재고가 부족해 예약할 수 없습니다.' : '예약 가능한 재고가 없습니다.',
  );

  function incrementQty() {
    if (qty >= mainStockCap) {
      csToast.warning(mainStockShortMessage);
      return;
    }
    qty = clampReservationQty(qty + 1);
    void handleOptionEdited();
  }

  /** 옵션 수량 상한 — '본 상품 수량으로 제한' 옵션은 본상품 수량을 넘지 못한다 */
  function optionCapFor(opt: (typeof optionItems)[number]): number {
    return opt.limit_to_main_qty ? Math.min(qty, stockCapFor(opt.id)) : stockCapFor(opt.id);
  }

  function optionCapMessage(opt: (typeof optionItems)[number]): string {
    return opt.limit_to_main_qty && qty <= stockCapFor(opt.id)
      ? '본상품 수량 이상을 추가할 수 없습니다.'
      : '예약 가능한 재고가 없습니다.';
  }

  /** 단일 선택 옵션을 담으면 다른 단일 선택 옵션은 비운다 */
  function keepSingleSelection(picked: (typeof optionItems)[number]) {
    if (!picked.single_select || picked.qty <= 0) return;
    for (const other of optionItems) {
      if (other.single_select && other.id !== picked.id) other.qty = 0;
    }
  }

  function incrementOptionQty(opt: (typeof optionItems)[number]) {
    if (opt.qty >= optionCapFor(opt)) {
      csToast.warning(optionCapMessage(opt));
      return;
    }
    opt.qty += 1;
  }

  // ── 예약 대상 = 가입 완료 계정 게이트 (2026-08-18) ──
  // 비회원(세션 없음) 또는 익명세션(anon sign-in)은 예약 실행 불가.
  // 모달은 페이지 이동 없는 오버레이라 예약 인자(e)를 그대로 보관했다가 로그인/가입
  // 성공 시 동일 인자로 handleReserve()를 재호출해 이어서 진행한다.
  let showAuthModal = $state(false);
  let pendingReserveArgs = $state<Parameters<typeof handleReserve>[0] | null>(null);

  function openAuthGateModal(args: Parameters<typeof handleReserve>[0]) {
    pendingReserveArgs = args;
    showAuthModal = true;
  }

  function handleAuthModalSuccess() {
    showAuthModal = false;
    const args = pendingReserveArgs;
    pendingReserveArgs = null;
    if (args) void handleReserve(args);
  }

  // ── Quick Inquiry
  let qaText = $state('');
  let qaSubmitting = $state(false);
  async function handleQaSubmit() {
    if (!qaText.trim() || qaSubmitting) return;
    if (!session) {
      csToast.warning('로그인 후 이용해주세요.');
      return;
    }
    qaSubmitting = true;
    try {
      // 'submit_product_inquiry'는 실재하지 않는 RPC였음(호출부만 있고 정의 없음) — CMS
      // "빠른문의"(/cms/customers/inquiry)가 실제로 읽는 cs_posts 테이블에 기록되도록
      // 정식 RPC submit_cs_post로 교체(Migration 157). cs_posts는 상품 참조 컬럼이 없어
      // 어떤 상품 문의인지 제목/본문에 명시해 관리자가 식별 가능하게 함.
      type RpcFn = (name: string, args: Record<string, unknown>) => ReturnType<typeof supabase.rpc>;
      const { error } = await (supabase.rpc as unknown as RpcFn)('submit_cs_post', {
        p_title: `[상품문의] ${product.name}`,
        p_content: `[문의 상품: ${product.name}]\n${qaText.trim()}`,
        p_category: 'product',
      });
      if (error) throw error;
      qaText = '';
      csToast.success('문의가 등록되었습니다.');
    } catch {
      csToast.error('문의 등록에 실패했습니다. 다시 시도해주세요.');
    } finally {
      qaSubmitting = false;
    }
  }

  // ── [NOT IN USE] Calendar/time (passed to CalendarTimePicker via bindable)
  // ⛔ AI·검수자 필독: 상품상세에는 날짜·시간 선택 UI가 없다(CalendarTimePicker 안의 달력·시간·요금 계산기는 렌더링되지 않는 미사용 영역).
  //    상품의 수령·반납일 관련 모든 설정은 "장바구니에 상품이 담긴 뒤" 장바구니 화면에서 진행한다(Stephen 확정, 2026-10-11).
  //    그래서 아래 날짜·시간 값은 항상 초기값('' / 12 / 13)이고, handleReserve는 항상 날짜 없는 임시예약(draft) 경로로만 흐른다.
  //    이 값들과 handleReserve의 날짜 분기(e.startDate가 있는 hold 경로·리드타임 검증)는 검수·수정 대상에서 제외하고,
  //    "날짜·시간을 바꾸면…" 식의 동작 설명이나 버그 지적의 근거로 삼지 말 것.
  let startDate = $state('');
  let endDate = $state('');
  let startHour = $state(12);
  let startMin = $state(0);   // [A-3]
  let endHour = $state(13);
  let endMin = $state(0);     // [A-3]
  let selectedMethodId = $state('');
  let selectedPeriodId = $state('');

  // 장바구니 담기 아이콘으로 이미 담은 상태(2026-10-11) — 이후 [예약신청]은 [예약신청확인]으로 바뀌어 상품을 다시 담지 않고 장바구니 화면으로만 이동한다.
  // 담은 뒤 수량·옵션을 바꿔도 담김 상태를 유지한다(중복 추가 방지, Stephen 확정 A안) — 수정은 장바구니 화면에서 한다.
  // 담김 여부의 정본은 서버(data.inCart — 내 장바구니에 이 상품이 있는지)라서, 화면을 이탈했다가 다시 들어와도 그대로 유지된다.
  // 장바구니에서 상품을 지웠거나 예약신청을 제출해 장바구니에서 빠졌다면 재진입 시 data.inCart가 false가 되어 다시 담을 수 있다.
  let cartAdded = $state(false);
  // 이 상품이 담긴 장바구니 예약 id들(서버가 내려준 값에서 시작, 담기·취소 때 이 화면이 직접 갱신 — invalidateAll을 쓰면 옵션 선택값이 기본값으로 초기화되므로 쓰지 않는다)
  let cartIds = $state<number[]>([]);
  $effect(() => {
    cartAdded = 'inCart' in data && !!data.inCart;
    cartIds = 'cartReservationIds' in data ? [...(data.cartReservationIds as number[])] : [];
  });
  // 이미 담긴 상품의 주상품 수량 또는 옵션(추가·삭제·수량변경)을 바꾸는 순간(2026-10-11, Stephen 확정): 장바구니에 담긴 이 상품(+옵션)을 자동 취소하고
  // 담김 상태를 풀어 담기 버튼을 다시 활성화한다 — 사용자가 바뀐 옵션으로 다시 담는다. 취소에 실패하면 담김 상태를 유지한다.
  let cartAutoCancelling = false;
  // 수량 입력창은 포커스 시점의 값을 기억해 두고, 입력을 마쳤을 때 값이 실제로 달라진 경우에만 자동 취소한다(sp3-qa MINOR-2)
  let mainQtyAtFocus = 1;
  const optQtyAtFocus = new Map<string, number>();
  async function handleOptionEdited() {
    if (!cartAdded || cartAutoCancelling) return;
    cartAutoCancelling = true;
    try {
      const ids = [...cartIds];
      const results = await Promise.all(ids.map((rid) => fetch('/api/reservations/cancel-hold', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reservationId: rid }),
      }).then((r) => r.ok || r.status === 409).catch(() => false)));
      if (results.some((ok) => !ok)) {
        // 취소에 성공한 건은 목록에서 빼고 실패한 건만 남긴다(다음 시도에서 이미 취소된 건을 다시 취소하려다 계속 실패하는 것 방지)
        cartIds = ids.filter((_, i) => !results[i]);
        csToast.error('장바구니의 기존 담김을 취소하지 못했습니다. 잠시 후 다시 시도해 주세요.');
        return;
      }
      cartIds = [];
      cartAdded = false;
      csToast.info('변경한 내용으로 새로 담아주세요.');
    } finally {
      cartAutoCancelling = false;
    }
  }

  // ── Tab
  let activeTab = $state<'spec' | 'info' | 'review' | 'qa'>('info');

  // 상품 상세는 같은 컴포넌트가 SPA 네비게이션으로 재사용됨 — 다른 상품으로 이동 시 이전
  // 상품에서 선택한 수량/날짜/시간/수령방식/탭/문의입력 등이 남아있지 않도록 재동기화
  $effect(() => {
    void data.productId;
    qty = 1;
    startDate = '';
    endDate = '';
    startHour = 12;
    startMin = 0;
    endHour = 13;
    endMin = 0;
    selectedMethodId = '';
    selectedPeriodId = '';
    activeTab = 'info';
    qaText = '';
  });

  function scrollToSection(key: 'info' | 'review' | 'qa'): void {
    const selector =
      key === 'info' ? '.shotlog-section'
      : key === 'review' ? '.review-section'
      : '.qa-section';
    document.querySelector(selector)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function handleTabClick(key: 'spec' | 'info' | 'review' | 'qa') {
    activeTab = key;
    if (key === 'info' || key === 'review' || key === 'qa') {
      scrollToSection(key);
    }
  }

  const shotlogs = $derived(data.shotlogs);
  const popularProducts = $derived(data.popularProducts);

  let wishedSet = $state(new Set(data.wishedIds ?? []));
  $effect(() => { wishedSet = new Set(data.wishedIds ?? []); });

  async function handleWishToggle(id: string | undefined) {
    if (!id) return;
    const action = await toggleWish(id);
    if (!action) return;
    const next = new Set(wishedSet);
    if (action === 'added') next.add(id); else next.delete(id);
    wishedSet = next;
  }

  let reviews = $state(data.reviews);
  // SPA 네비게이션으로 다른 상품 상세로 이동 시 이전 상품의 후기가 남아있지 않도록 재동기화
  $effect(() => {
    reviews = data.reviews;
  });
  const session = $derived(data.session);

  // ── Review form (피그마 정본: 단일 입력 + 앞 10자 자동 제목)
  let reviewText = $state('');
  let isSubmittingReview = $state(false);

  function requireLoginForReview() {
    csToast.warning('로그인 후 이용해주세요.');
  }

  // 본인 후기 영구 삭제 — CMS "삭제 안전 토스트"(cms-uiux.md §0-10-B) 표준 재사용:
  // 1차 클릭 경고 토스트 + 무장 / 2차 클릭 삭제(delete_own_product_review RPC, #581) → 성공·실패 토스트
  const reviewDeleteSafety = createDeleteSafetyToast({
    successMessage: '후기가 삭제됐습니다.',
    errorMessage: '후기 삭제에 실패했습니다.',
  })
  function deleteReview(id: string) {
    return reviewDeleteSafety.handleAction(id, async () => {
      type RpcFn = (name: string, args: Record<string, unknown>) => ReturnType<typeof supabase.rpc>
      const { data: ok, error } = await (supabase.rpc as unknown as RpcFn)('delete_own_product_review', { p_review_id: id })
      if (error) throw new Error(error.message)
      if (!ok) throw new Error('본인 후기가 아니거나 이미 삭제된 후기입니다.')
      reviews = reviews.filter((r) => r.id !== id)
      return true
    })
  }

  async function submitReview() {
    if (isSubmittingReview) return;
    if (!session) {
      requireLoginForReview();
      return;
    }
    if (!reviewText.trim()) {
      csToast.warning('내용을 입력해주세요.');
      return;
    }
    isSubmittingReview = true;
    try {
      const content = reviewText.trim();
      const title = content.slice(0, 10);
      type RpcFn = (name: string, args: Record<string, unknown>) => ReturnType<typeof supabase.rpc>;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: newId, error } = await (supabase.rpc as unknown as RpcFn)('create_product_review', {
        p_product_id: data.productId,
        p_title: title,
        p_content: content,
      });
      if (error) throw error;
      reviews = [
        {
          id: newId as string,
          author_name: session.user.email?.split('@')[0] ?? '익명',
          title,
          content,
          created_at: new Date().toISOString(),
          isMine: true,
        },
        ...reviews,
      ];
      reviewText = '';
      csToast.success('후기가 등록되었습니다.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '후기 등록에 실패했습니다.';
      csToast.error(msg);
    } finally {
      isSubmittingReview = false;
    }
  }

  function fmt(n: number): string {
    return n.toLocaleString('ko-KR');
  }

  async function handleReserve(e: { startDate: string; endDate: string; startHour: number; startMin: number; endHour: number; endMin: number; methodId?: string; periodId?: string; addOnly?: boolean }) {
    if (!product || isReserving) return;
    if (bookingBlocked) return;

    // 대여 방식 미선택 (선택 가능한 방식이 있는 상품에 한해 필수) — 날짜가 있는 경우에만
    // (draft 경로는 대여방식 선택 UI 자체가 off라 e.methodId가 항상 비어있음 — 체크아웃에서 선택)
    if (e.startDate && data.rentalMethods.length > 0 && !e.methodId) {
      csToast.warning('대여 방식을 선택해주세요.');
      return;
    }

    // 필수 옵션 미선택 — 재고 부족으로 qty가 0인 경우(2026-09-03 수정)와 단순 미선택을 구분해 안내
    const outOfStockRequired = optionItems.find((o) => o.is_required && o.qty === 0 && stockCapFor(o.id) === 0);
    if (outOfStockRequired) {
      csToast.warning('필수 옵션 상품의 재고가 부족해 예약할 수 없습니다.');
      return;
    }
    if (optionItems.some((o) => o.is_required && o.qty === 0)) {
      csToast.warning('필수 옵션상품을 선택하세요.');
      return;
    }

    // 최소 1개 선택 필수 그룹 — 그룹 내 전부 미선택
    const minSelectGroup = optionItems.filter((o) => o.min_select_required);
    if (minSelectGroup.length > 0 && !minSelectGroup.some((o) => o.qty > 0)) {
      csToast.warning('옵션상품의 조건을 확인하세요.');
      return;
    }

    // 요금 대체 표기 '옵션상품담기' — 본상품 요금이 없으므로 유료 옵션이 1개 이상 있어야 한다
    if (isOptionsOnly && !optionItems.some((o) => o.qty > 0 && !o.is_free && o.price > 0)) {
      csToast.warning('옵션상품을 1개 이상 담아주세요.');
      return;
    }

    // 배송대여 불가 옵션 선택 + 배송(방문 아닌) 방식 선택 시 충돌
    // method_key가 미설정(null)인 방식이 존재할 수 있어 "배송으로 확인된 키"만 양성 판정 (오탐 방지)
    const DELIVERY_METHOD_KEYS = new Set(['crazydelivery', 'delivery', 'quick', 'locker', 'epost']);
    const selectedMethod = data.rentalMethods.find((m) => m.id === e.methodId);
    const isDeliveryMethod = !!selectedMethod?.method_key && DELIVERY_METHOD_KEYS.has(selectedMethod.method_key);
    if (isDeliveryMethod && optionItems.some((o) => o.delivery_rental_disabled && o.qty > 0)) {
      csToast.warning('선택한 옵션상품은 배송이 불가능합니다.');
      return;
    }

    // [NOT IN USE] 날짜가 있는 경우에만 도는 분기 — 상품상세에는 날짜 선택이 없어 e.startDate가 항상 비어 있다(위 '[NOT IN USE] Calendar/time' 안내). 검수·수정 대상 제외.
    // 예약 일시 리드타임 검증 — 날짜가 있는 경우에만 (draft 경로는 날짜 없어 skip, 실제 검증은 FE-4 체크아웃 승격 시점에 재수행)
    if (e.startDate) {
      // 2026-09-30 — 방식별 신청 마감(리드타임)을 장바구니와 같은 공용 함수(pickupLeadTime.ts, KST)로 판정:
      // 방문·퀵·무인보관함 "1일 전 오후 7시까지", 배송형(is_delivery_type) "2일 전 오후 7시까지".
      // (과거엔 레거시 키 'delivery'/'epost'만 2일 규칙이고 나머지는 "당일 3시간 전" 규칙이라 장바구니와 어긋났음)
      if (selectedMethod) {
        const leadRule = resolveLeadRule({
          isDeliveryType: !!selectedMethod.is_delivery_type,
          deadlineText: selectedMethod.deadline_time ?? null,
        });
        if (isPickupDateBlocked(e.startDate, leadRule, Date.now())) {
          csToast.warning(leadTimeMessage(leadRule));
          return;
        }
      }
    }

    // 예약 대상 = 가입 완료 계정만 허용 (2026-08-18) — 비회원·익명세션은 여기서 차단하고
    // 로그인/가입 유도 토스트를 노출한다. '확인' 클릭 시 같은 화면 위 모달을 열고, 로그인/
    // 가입이 끝나면 지금 이 인자(e) 그대로 handleReserve()를 재호출해 예약을 이어서 진행한다.
    const { data: { session: currentSession } } = await supabase.auth.getSession();
    if (!isRealMemberSession(currentSession)) {
      csToast.warning('크레이지샷 로그인 또는 5초 가입만 진행해주세요', {
        actionLabel: '확인',
        onClick: () => openAuthGateModal(e),
      });
      return;
    }
    if (!currentSession) return; // isRealMemberSession 통과 시 항상 존재 — TS 타입 좁히기용

    // 본인증명 등록요청 카드는 이 화면에서 보내지 않는다(2026-10-26, Stephen 확정) — 관리자가 '예약승인'을 실행할 때만 채팅·푸시·SMS로 발송된다.
    // 예약신청·장바구니 담기는 서류 상태와 무관하게 막지 않는다(Migration #716).

    isReserving = true;
    trackCartAdd(data.productId);
    try {
      // 대여수량(qty)만큼 동일 상품을 각각 독립된 예약(1건=재고 1대)으로 생성한다.
      // 신규 RPC 없이 기존 create_hold_reservation/create_draft_reservation을 반복호출하며,
      // 매 호출이 실제 가용재고를 원자적으로 재검증한다 — 도중 실패 시 전량 롤백(all-or-nothing).
      // 여러 건은 장바구니 체크아웃 제출 시점(create_reservation_order)에 자동으로 하나의
      // 주문으로 묶인다(rules/service-operations.md §4 참고) — 여기서 별도 처리 불필요.
      const cancelUnit = async (reservationId: number) => {
        await fetch('/api/reservations/cancel-hold', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reservationId }),
        }).catch(() => {});
      };

      // 동일 부모상품 중복담기 병합(2026-08-28, Stephen GATE B 승인) — 이미 카트(hold/draft)에
      // 이 부모상품이 있는지 조회한다. hold는 날짜까지 완전히 같아야 매치, draft는 부모만 같으면
      // 매치(날짜가 아직 없으므로). 매치되면 새로 담는 옵션은 기존 그룹의 canonical 예약에
      // 합산 반영되고, 새로 생성되는 예약행들은 기존 그룹의 방식/기간과 함께 병합된다.
      type FindGroupRpcFn = (name: string, args: Record<string, unknown>) => Promise<{
        data: Array<{
          canonical_reservation_id: number;
          member_reservation_ids: number[];
          existing_options: ReservationOptionInput[] | null;
        }> | null;
        error: unknown;
      }>;
      const parentProductId = resolveParentProductId(product);
      const { data: groupRows } = await (supabase.rpc as unknown as FindGroupRpcFn)(
        'find_matching_cart_reservation_group',
        {
          p_product_id: parentProductId,
          p_start_date: e.startDate || null,
          p_end_date:   e.startDate ? (e.endDate || e.startDate) : null,
        }
      );
      const existingGroup = groupRows?.[0] ?? null;

      if (!e.startDate) {
        // ── draft 경로 (날짜 없는 임시예약 — 체크아웃에서 날짜 입력 후 promote_draft_reservation로 승격)
        type DraftRpcFn = (name: string, args: Record<string, unknown>) => Promise<{
          data: Array<{ success: boolean; reservation_id: number | null; error_message: string | null }> | null;
          error: unknown;
        }>
        const createDraftUnit = async (): Promise<UnitReservationResult> => {
          const { data: draftRows } = await (supabase.rpc as unknown as DraftRpcFn)('create_draft_reservation', {
            p_product_id: product.id,
          });
          const draftRow = draftRows?.[0];
          return {
            success: !!draftRow?.success,
            reservationId: draftRow?.reservation_id ?? null,
            errorMessage: draftRow?.error_message ?? null,
          };
        };

        const outcome = await createMultiUnitReservation(qty, { createUnit: createDraftUnit, cancelUnit });
        if (!outcome.success) {
          csToast.error(stripServerGuardPrefix(outcome.errorMessage) ?? '예약을 생성할 수 없습니다.');
          return;
        }

        // 옵션상품 + 수량 저장 (draft 상태에서도 가능 — DB-4) — 기존에 카트에 이미 이 부모상품이
        // 있으면(existingGroup) 그 canonical 예약에 옵션을 반영하고, 없으면 이번 제출의 첫
        // 예약에 귀속(중복과금 방지, reservation_options.reservation_id는 1건 FK)
        // set_reservation_duration / set_reservation_shipment_method는 날짜 없어 의미 없음 — 체크아웃 승격(FE-4) 시점에 호출
        //
        // ⛔ 2026-09-06 CRITICAL 수정 — mergeReservationOptions(existingGroup.existing_options,
        // selectedOptions)로 합산 제출하던 기존 로직 제거. existingGroup.existing_options는
        // find_matching_cart_reservation_group이 바로 이 targetCanonicalId "자기 자신"의 행에서
        // 조회해온 값인데, set_reservation_options RPC는 호출될 때마다 그 행의 옵션을
        // DELETE 후 재삽입(완전 교체)한다 — 즉 서버가 이미 통째로 갈아엎는 값을 클라이언트가
        // 미리 두 번 합산해서 보낸 셈이라, 동일 상품을 재방문/재제출할 때마다 옵션 수량이
        // 실제 선택값의 배수로 누적 저장되는 결함이었다(실사례: 실재고 2대인 옵션을 화면에서
        // 매번 qty=2로 선택했는데 기존 저장값 2 + 신규 2 = 4로 합산 제출돼
        // OPTION_STOCK_EXCEEDED 발생 — DB 직접 조회로 재현 확인). 화면에 항상 표시되는
        // optionItems(selectedOptions)가 사용자의 "현재 총 의도 수량"이므로, 그 값 그대로
        // 교체 제출하는 것이 RPC의 교체 시맨틱과 일치하는 올바른 동작이다.
        const targetCanonicalId = existingGroup?.canonical_reservation_id ?? outcome.reservationIds[0];
        const selectedOptions = optionItems
          .filter((o) => o.qty > 0)
          .map((o) => ({ option_product_id: o.id, option_name: o.label, qty: o.qty, unit_price: o.price }));
        if (selectedOptions.length > 0 && targetCanonicalId != null) {
          type OptionsRpcFn = (name: string, args: Record<string, unknown>) => Promise<{ error: unknown }>;
          const { error: optionsError } = await (supabase.rpc as unknown as OptionsRpcFn)('set_reservation_options', {
            p_reservation_id: targetCanonicalId,
            p_options:        selectedOptions,
          });
          if (optionsError) {
            console.error('[products/[id]] set_reservation_options (draft) 저장 실패:', optionsError);
            const msg = (optionsError as { message?: string })?.message ?? '';
            csToast.error(
              msg.includes('OPTION_STOCK_EXCEEDED')
                ? '옵션상품 재고가 부족해 저장하지 못했습니다. 수량을 확인해 주세요.'
                : '선택한 옵션상품 저장에 실패했습니다. 체크아웃에서 다시 확인해 주세요.'
            );
          }
        }
        // 접수안내는 여기서 보내지 않는다 — 장바구니 신청 때 서버(create-order)가 예약 1건당 1회 보낸다
        // 장바구니 담기 아이콘(addOnly): 같은 저장 흐름을 거치되 화면 이동 없이 안내만 한다(2026-10-11)
        if (e.addOnly) { cartAdded = true; cartIds = [...(existingGroup?.member_reservation_ids ?? []), ...outcome.reservationIds]; csToast.success('장바구니에 담았어요.'); }
        else { openWishMdSheet('reserve'); goto('/cart'); }
      } else {
        // ── [NOT IN USE] hold 경로 — e.startDate가 항상 비어 도달하지 않는다(날짜는 장바구니에서 정한다). 검수·수정 대상 제외.
        type ReserveRpcFn = (name: string, args: Record<string, unknown>) => Promise<{
          data: Array<{ success: boolean; reservation_id: number | null; asset_id: number | null; error_message: string | null }> | null;
          error: unknown;
        }>
        // A-2: endDate 미선택(반출일만 선택) 시 startDate로 대체 → 당일 대여
        const endDate = e.endDate || e.startDate;
        const createHoldUnit = async (): Promise<UnitReservationResult> => {
          const { data: rows } = await (supabase.rpc as unknown as ReserveRpcFn)('create_hold_reservation', {
            p_product_id: product.id,
            p_start_date: e.startDate,
            p_end_date:   endDate,
          });
          const row = rows?.[0];
          return {
            success: !!row?.success,
            reservationId: row?.reservation_id ?? null,
            errorMessage: row?.error_message ?? null,
          };
        };

        const outcome = await createMultiUnitReservation(qty, { createUnit: createHoldUnit, cancelUnit });
        if (!outcome.success) {
          csToast.error(stripServerGuardPrefix(outcome.errorMessage) ?? '예약 가능한 장비가 없습니다.');
          return;
        }

        const padTime = (h: number, m: number) =>
          String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
        // 실제 선택한 대여시간 기준 요금구간(12h/24h) 저장 — CalendarTimePicker estimatedFee와 동일 판정 기준
        // (당일 대여 12시간 이하 → 12h, 그 외(당일 12시간 초과·복수일) → 24h)
        const isSameDayRental = e.startDate === endDate;
        const sameDayMinutes = (e.endHour * 60 + e.endMin) - (e.startHour * 60 + e.startMin);
        // 판매전용(sale_only) 상품은 대여기간 계산과 무관하게 "구매" 건으로 구별한다
        // (Migration #416 — 결제금액은 price_rules가 아닌 products.sale_price를 사용).
        const durationType = (product as ProductRow).sale_only
          ? 'purchase'
          : (isSameDayRental && sameDayMinutes > 0 && sameDayMinutes <= 720 ? '12h' : '24h');
        const selectedOptions = optionItems
          .filter((o) => o.qty > 0)
          .map((o) => ({ option_product_id: o.id, option_name: o.label, qty: o.qty, unit_price: o.price }));
        // 기존 카트에 이미 이 부모상품+같은 날짜의 hold 그룹이 있으면(existingGroup) 옵션은
        // 그 canonical 예약에 반영 — 없으면 이번 제출의 첫 예약에 귀속(기존 동작)
        // ⛔ 2026-09-06 CRITICAL 수정 — mergeReservationOptions 합산 제출 제거(draft 경로와
        // 동일 결함·동일 이유, 위 draft 분기 주석 참고). set_reservation_options RPC가 매번
        // DELETE+INSERT로 완전 교체하므로 selectedOptions(화면의 현재 총 의도 수량)를 그대로
        // 제출해야 한다.
        const targetCanonicalId = existingGroup?.canonical_reservation_id ?? outcome.reservationIds[0];

        type ShipRpcFn = (name: string, args: Record<string, unknown>) => Promise<{ error: unknown }>;
        type DurationRpcFn = (name: string, args: Record<string, unknown>) => Promise<{ error: unknown }>;
        type OptionsRpcFn = (name: string, args: Record<string, unknown>) => Promise<{ error: unknown }>;

        if (selectedOptions.length > 0) {
          const { error: optionsError } = await (supabase.rpc as unknown as OptionsRpcFn)('set_reservation_options', {
            p_reservation_id: targetCanonicalId,
            p_options:        selectedOptions,
          });
          if (optionsError) {
            console.error('[products/[id]] set_reservation_options 저장 실패:', optionsError);
            const msg = (optionsError as { message?: string })?.message ?? '';
            csToast.error(
              msg.includes('OPTION_STOCK_EXCEEDED')
                ? '옵션상품 재고가 부족해 저장하지 못했습니다. 수량을 확인해 주세요.'
                : '선택한 옵션상품 저장에 실패했습니다. 체크아웃에서 다시 확인해 주세요.'
            );
          }
        }

        // 방식/기간유형은 그룹 전체(기존 멤버 + 이번에 새로 생성된 예약)에 동일하게 적용 —
        // 최신 제출값이 그룹 전체에 반영된다(orders.selected_coupon_id/points의 "최신값 우선"과
        // 동일 원칙). 옵션은 위에서 이미 canonical 1건에만 병합 반영했으므로 이 루프에서는 제외.
        const allMemberIds = [...(existingGroup?.member_reservation_ids ?? []), ...outcome.reservationIds];
        for (const reservationId of allMemberIds) {
          // A-2: 반출·반납 시각 저장 (Migration 147 set_reservation_shipment_method)
          const { error: shipError } = await (supabase.rpc as unknown as ShipRpcFn)('set_reservation_shipment_method', {
            p_reservation_id: reservationId,
            p_pickup_method:  selectedMethod?.method_key ?? 'visit',
            p_return_method:  selectedMethod?.method_key ?? 'visit',
            p_pickup_time:    padTime(e.startHour, e.startMin),
            p_return_time:    padTime(e.endHour, e.endMin),
          });
          if (shipError) {
            console.error('[products/[id]] set_reservation_shipment_method 저장 실패:', shipError);
            csToast.error('수령/반납 방식 저장에 실패했습니다. 체크아웃에서 다시 확인해 주세요.');
          }

          const { error: durationError } = await (supabase.rpc as unknown as DurationRpcFn)('set_reservation_duration', {
            p_reservation_id: reservationId,
            p_duration_type:  durationType,
          });
          if (durationError) {
            console.error('[products/[id]] set_reservation_duration 저장 실패:', durationError);
            csToast.error('대여기간 정보 저장에 실패했습니다. 체크아웃에서 다시 확인해 주세요.');
          }
        }
        // 장바구니 담기 아이콘(addOnly): 같은 저장 흐름을 거치되 화면 이동 없이 안내만 한다(2026-10-11)
        if (e.addOnly) { cartAdded = true; cartIds = [...(existingGroup?.member_reservation_ids ?? []), ...outcome.reservationIds]; csToast.success('장바구니에 담았어요.'); }
        else { openWishMdSheet('reserve'); goto('/cart'); }
      }
    } catch {
      csToast.error('예약 중 오류가 발생했습니다.');
    } finally {
      isReserving = false;
    }
  }

  function handleCalChange(e: { startDate: string; endDate: string; startHour: number; startMin: number; endHour: number; endMin: number }) {
    startDate = e.startDate;
    endDate = e.endDate;
    startHour = e.startHour;
    startMin = e.startMin;
    endHour = e.endHour;
    endMin = e.endMin;
  }

  let optionsTotal = $derived(
    optionItems.reduce((sum, opt) => sum + opt.price * opt.qty, 0)
  );

  let imageUrls = $derived(product.image_urls ?? []);
  // 모바일 전용 이미지 — PC 이미지와 같은 순서로 짝지어 모바일 헤더에서 대체 노출(없으면 null → PC 이미지 그대로)
  let mobileImageList = $derived((product as { mobile_images?: { src: string; url: string; primary?: boolean }[] | null }).mobile_images ?? []);
  let mobileImageUrls = $derived(imageUrls.map((u) => mobileImageList.find((m) => m.src === u)?.url ?? null));
  // PC 이미지와 짝 없는 모바일 전용 이미지 — 모바일 헤더에만 추가
  let soloMobile = $derived(soloMobileHero(mobileImageList));
  // 모바일 헤더 순서 — 모바일 대표로 지정한 이미지를 첫 장으로(나머지는 PC 순서 유지). PC 화면은 영향 없음
  let mobileOrder = $derived.by((): number[] => {
    const natural = imageUrls.map((_, i) => i);
    const pi = imageUrls.findIndex((u) => mobileImageList.some((m) => m.src === u && m.primary));
    return pi > 0 ? [pi, ...natural.filter((i) => i !== pi)] : natural;
  });

  let contentBlocks = $derived.by((): ContentBlock[] => {
    const raw = (product as ProductRow).content_blocks;
    if (!raw) return [];
    try { return Array.isArray(raw) ? (raw as ContentBlock[]) : []; }
    catch { return []; }
  });

  const isSaleOnly = $derived(!!(product as ProductRow).sale_only);
  // 요금 대체 표기(CMS 가격정책) — 입고예정·가격문의는 예약신청 차단, 옵션상품담기는 본상품 요금 자리를 비운다
  const priceMode = $derived(parsePriceDisplayMode((product as { price_display_mode?: unknown } | null)?.price_display_mode));
  const bookingBlocked = $derived(isBookingBlockedByMode(priceMode));
  const isOptionsOnly = $derived(priceMode === 'options_only');
  // 12h는 CMS price_rules 실값만 사용 — 규칙이 없으면 null(12H 표시 생략). 24h×0.7 추정 계산 금지
  let price12h = $derived((product as ProductRow).base_price_12h ?? null);
  // 요금 계산기에는 12h 실값만 전달(없으면 null → 계산기가 24시간 단위 올림으로 계산). 추정값·대체값 주입 금지

  // 사양: 순서 보존 배열 / 레거시 객체 모두 표시 (keyValueList.ts)
  const productSpecs = $derived(normalizeKeyValueList((product as unknown as { specifications?: unknown }).specifications));

  let productComponents = $derived.by(() => {
    const raw = (product as unknown as { components?: unknown }).components;
    const list = normalizeKeyValueList(raw);
    return list.length > 0 ? list.map((i) => [i.key, i.value] as [string, string]) : null;
  });

  // 상품설명서(PDF) — CMS 에서 등록한 파일을 정보 탭에 목록으로 보여주고, 누르면 공통 PDF 뷰어로 연다
  const manualFiles = $derived(normalizeManualFiles((product as unknown as { manual_files?: unknown }).manual_files));
  let manualViewerOpen = $state(false);
  let manualViewerIndex = $state(0);
  const manualViewerFile = $derived(manualViewerOpen ? (manualFiles[manualViewerIndex] ?? null) : null);
  function openManual(i: number): void {
    manualViewerIndex = i;
    manualViewerOpen = true;
  }

  // 제목 카드에 배지를 개수 제한 없이 우선순위·선택 순서대로 노출한다(CMS 프로모션 '배지') — 대표 이미지에는 배지를 겹치지 않는다
  const titleBadges = $derived(data.productBadges?.[data.productId] ?? []);
  const pageTitle = $derived(product?.name ? `${product.name} — CRAZYSHOT` : '상품상세 — CRAZYSHOT');
  /** 검색·AI용 설명 — 상품마다 이름·분류·캡션·요금으로 만든다(2026-10-27) */
  const pageDescription = $derived(
    buildProductMetaDescription({
      name: product?.name,
      brand: product?.brand,
      categoryLabel: data.categoryLabel,
      caption: product?.product_caption,
      priceDay: priceMode ? undefined : product?.base_price_daily,
      saleOnly: product?.sale_only,
      salePrice: product?.sale_price,
    }),
  );
</script>

<SeoHead title={pageTitle} description={pageDescription} path={`/products/${product.slug ?? product.id}`} image={imageUrls[0] ?? null} />
<JsonLd
  data={[
    buildProductJsonLd({
      name: product.name,
      path: `/products/${product.slug ?? product.id}`,
      brand: product.brand,
      description: pageDescription,
      images: imageUrls,
      priceDay: priceMode ? undefined : product.base_price_daily,
      saleOnly: product.sale_only,
      salePrice: product.sale_price,
      categoryLabel: data.categoryLabel,
    }),
    buildBreadcrumbJsonLd([
      { name: '홈', path: '/' },
      { name: '상품 전체보기', path: '/products' },
      { name: product.name ?? '', path: `/products/${product.slug ?? product.id}` },
    ]),
  ]}
/>

<svelte:head>
  <title>{pageTitle}</title>
  <meta name="description" content={pageDescription} />
</svelte:head>

<!-- ① Hero (PC sub-GNB는 ProductHero 내부에서 hero overlay 배치) -->
<ProductHero imageUrls={imageUrls} mobileImageUrls={mobileImageUrls} mobileOrder={mobileOrder} mobileExtraUrls={soloMobile.urls} mobileExtraFirst={soloMobile.first} category={product.category ?? 'camera'} categoryLabel={data.categoryLabel} productName={product.name} categories={data.categories} />

<!-- ② ProductInfo Section -->
<section class="info-section">
  <div class="info-inner">

    {#snippet bundleSection()}
    {#if bundleItems.length > 0}
    <div class="options-section bundle-section">
      <div class="options-header">
        <span class="options-title">결합 상품</span>
        <div class="options-more-btn" role="presentation">
          <span class="options-count-badge">{bundleItems.length}</span>
        </div>
      </div>
      <div class="options-list">
        {#each bundleItems as bundle (bundle.bundle_product_id)}
          <div class="option-item bundle-item">
            <div class="option-thumb">
              {#if bundle.image_url}
                <img src={bundle.image_url} alt={bundle.bundle_name} loading="lazy" />
              {/if}
            </div>
            <div class="option-info">
              <div class="option-label-row">
                <p class="option-label">{bundle.bundle_name}</p>
                {#if bundle.product_caption}
                  <p class="bundle-caption">{bundle.product_caption}</p>
                {/if}
              </div>
            </div>
          </div>
        {/each}
      </div>
    </div>
    {/if}
    {/snippet}

    {#snippet optionsSection()}
    <div class="options-section">
      <div class="options-header" class:options-header--disabled={!hasOptionItems}>
        <span class="options-title">옵션 상품</span>
        <div
          class="options-more-btn"
          onclick={() => { if (hasOptionItems) optionsOpen = !optionsOpen; }}
          role="button"
          tabindex={hasOptionItems ? 0 : -1}
          aria-disabled={!hasOptionItems}
          onkeydown={(e) => { if (hasOptionItems && (e.key === 'Enter' || e.key === ' ')) optionsOpen = !optionsOpen; }}
          aria-expanded={hasOptionItems ? optionsOpen : undefined}
        >
          <span class="options-count-badge">{optionItems.length}</span>
        </div>
      </div>
      {#if hasOptionItems && optionsOpen}
      <div class="options-list">
        {#each optionItems as opt}
          <div class="option-item">
            <div class="option-thumb">
              {#if opt.image_url}
                <img src={opt.image_url} alt={opt.label} loading="lazy" />
              {/if}
            </div>
            <div class="option-info">
              <div class="option-label-row">
                <p class="option-label">{opt.label}</p>
                <!-- 배지가 없으면 줄 자체를 만들지 않는다(빈 줄의 행간이 이름 아래 여백으로 남음) -->
                {#if opt.is_required || opt.min_select_required || opt.delivery_rental_disabled}
                  <div class="option-badges">
                    {#if opt.is_required}
                      <span class="opt-badge opt-badge--required">필수</span>
                    {/if}
                    {#if opt.min_select_required}
                      <span class="opt-badge opt-badge--min-select">최소 1개 선택</span>
                    {/if}
                    {#if opt.delivery_rental_disabled}
                      <span class="opt-badge opt-badge--no-delivery">배송대여 불가</span>
                    {/if}
                  </div>
                {/if}
              </div>
              <div class="option-bottom-row">
                {#if opt.is_free}
                  <div class="option-dual-price">
                    <div class="option-price-wrap">
                      <span class="opt-badge opt-badge--free">무료제공</span>
                    </div>
                  </div>
                {:else}
                <div class="option-dual-price">
                  <div class="option-price-wrap">
                    <span class="option-price-label">Day</span>
                    <span class="option-price-num">{fmt(opt.price)}</span>
                    <span class="option-price-unit">원</span>
                  </div>
                  <div class="option-price-group">
                    <span class="option-price-sep">/</span>
                    <div class="option-price-wrap">
                      <span class="option-price-label">12H</span>
                      <span class="option-price-num">{fmt(opt.price12h ?? opt.price)}</span>
                      <span class="option-price-unit">원</span>
                    </div>
                  </div>
                </div>
                {/if}
                <div class="qty-control small" class:qty-control--locked={opt.qty_follows_main && opt.is_required}>
                  <button
                    onclick={() => { const before = opt.qty; opt.qty = opt.qty_follows_main ? 0 : Math.max(0, opt.qty - 1); if (opt.qty !== before) void handleOptionEdited(); }}
                    disabled={isReserving || (opt.qty_follows_main && (opt.is_required || opt.qty === 0))}
                    class="qty-btn" aria-label="옵션 수량 감소"
                  >
                    <svg width="12" height="2" viewBox="0 0 14 2" fill="none">
                      <path d="M1 1H13" stroke="var(--cs-text-dark)" stroke-width="2" stroke-linecap="round"/>
                    </svg>
                  </button>
                  <div class="qty-val-wrap">
                    <input
                      type="number"
                      bind:value={opt.qty}
                      disabled={opt.qty_follows_main}
                      onfocus={() => { optQtyAtFocus.set(opt.id, opt.qty); }}
                      onchange={() => {
                        const cap = optionCapFor(opt);
                        // 입력창을 비우면 값이 null이 되므로 먼저 0으로 정리한다(sp3-qa MINOR-B)
                        if (typeof opt.qty !== 'number' || Number.isNaN(opt.qty)) opt.qty = 0;
                        if (opt.qty > cap) {
                          csToast.warning(optionCapMessage(opt));
                          opt.qty = cap;
                        } else if (opt.qty < 0) {
                          opt.qty = 0;
                        }
                        keepSingleSelection(opt);
                        if (opt.qty !== (optQtyAtFocus.get(opt.id) ?? opt.qty)) void handleOptionEdited();
                        optQtyAtFocus.set(opt.id, opt.qty);
                      }}
                      min="0"
                      max={optionCapFor(opt)}
                      class="qty-input"
                      aria-label={opt.qty_follows_main ? (opt.is_required ? '옵션 수량 (본상품 수량과 동일, 조절 불가)' : '옵션 수량 (담으면 본상품 수량과 동일)') : '옵션 수량'}
                    />
                  </div>
                  <button
                    onclick={() => { const before = opt.qty; if (opt.qty_follows_main) opt.qty = Math.min(qty, stockCapFor(opt.id)); else incrementOptionQty(opt); keepSingleSelection(opt); if (opt.qty !== before) void handleOptionEdited(); }}
                    disabled={isReserving || (opt.qty_follows_main && (opt.is_required || opt.qty > 0 || stockCapFor(opt.id) <= 0))}
                    aria-disabled={!opt.qty_follows_main && opt.qty >= optionCapFor(opt)}
                    class="qty-btn" aria-label="옵션 수량 증가"
                  >
                    <svg width="12" height="12" viewBox="0 0 14 14" fill="none">
                      <path d="M1 7H13M7 1V13" stroke="var(--cs-text-dark)" stroke-width="2" stroke-linecap="round"/>
                    </svg>
                  </button>
                </div>
              </div>
              <BundleComponentToggle
                iconOnly
                components={data.optionBundleComponents?.[opt.id] ?? []}
                open={openBundleOptions[opt.id] ?? false}
                ontoggle={() => { openBundleOptions[opt.id] = !openBundleOptions[opt.id]; }}
              />
            </div>
          </div>
        {/each}
      </div>
      {/if}
    </div>
    {/snippet}

    <!-- Left column -->
    <div class="info-left">

      <!-- TitleInfo card -->
      <div class="title-card">
        <div class="title-block">
          <CardKeywordChips keywords={data.productCardKeywords?.[data.productId] ?? []} />
          {#if titleBadges.length > 0}
            <div class="title-badges">
              {#each titleBadges as b (`${b.badge_id}:${b.template_id}`)}
                <BadgeChip kind={b.kind} svg_url={b.svg_url} text={b.text} bg_color={b.bg_color} text_color={b.text_color} size={26} />
              {/each}
            </div>
          {/if}
          {#if product.brand}
            <p class="product-brand">{product.brand}</p>
          {/if}
          <h1 class="product-name">{product.name}</h1>
          {#if (product as ProductRow).product_caption}
            <p class="product-sub">{(product as ProductRow).product_caption}</p>
          {:else if product.description}
            <p class="product-sub">{product.description.split('\n')[0]}</p>
          {/if}
        </div>

        <!-- Price -->
        <div class="price-row">
          {#if isSaleOnly}
            <div class="price-unit">
              <span class="price-period-label">Price</span>
              <span class="price-amount">{fmt((product as ProductRow).sale_price ?? 0)}</span>
              <span class="price-currency">원</span>
            </div>
          {:else if priceDisplayBadgeLabel(priceMode)}
            <div class="price-unit">
              <PriceModeBadge label={priceDisplayBadgeLabel(priceMode)} large />
            </div>
          {:else if !isOptionsOnly}
            <div class="price-unit">
              <span class="price-period-label">Day</span>
              <span class="price-amount">{fmt(product.base_price_daily)}</span>
              <span class="price-currency">원</span>
            </div>
            {#if price12h !== null}
              <span class="price-sep">/</span>
              <div class="price-unit">
                <span class="price-period-label">12H</span>
                <span class="price-amount">{fmt(price12h)}</span>
                <span class="price-currency">원</span>
              </div>
            {/if}
          {/if}
        </div>

        {#if data.depositAmount}
          <p class="deposit-info">보증금 <strong>{fmt(data.depositAmount)}</strong>원</p>
        {/if}

        {#if !isSaleOnly && data.rentalPeriods.length > 0}
          <div class="policy-block">
            <div class="policy-row">
              <span class="policy-label">대여 기간</span>
              <div class="policy-chips">
                {#each data.rentalPeriods as period}
                  <span class="policy-chip">{period.name}</span>
                {/each}
              </div>
            </div>
          </div>
        {/if}

        <!-- Quantity control -->
        <div class="qty-row">
          <span class="qty-label">수량</span>
          <div class="qty-control">
            <button onclick={() => { const before = qty; qty = clampReservationQty(qty - 1); if (qty !== before) void handleOptionEdited(); }} disabled={isReserving} class="qty-btn" aria-label="수량 감소">
              <svg width="14" height="2" viewBox="0 0 14 2" fill="none">
                <path d="M1 1H13" stroke="var(--cs-text-dark)" stroke-width="2" stroke-linecap="round"/>
              </svg>
            </button>
            <div class="qty-val-wrap">
              <input
                type="number"
                bind:value={qty}
                onfocus={() => { mainQtyAtFocus = qty; }}
                onchange={() => {
                  const clamped = clampReservationQty(qty);
                  if (clamped > mainStockCap) {
                    csToast.warning(mainStockShortMessage);
                    qty = mainStockCap;
                  } else {
                    qty = clamped;
                  }
                  if (qty !== mainQtyAtFocus) void handleOptionEdited();
                  mainQtyAtFocus = qty;
                }}
                min="1"
                max={mainStockCap}
                class="qty-input"
                aria-label="수량"
              />
            </div>
            <button onclick={incrementQty} disabled={qty >= mainStockCap || isReserving} class="qty-btn" aria-label="수량 증가">
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                <path d="M1 7H13M7 1V13" stroke="var(--cs-text-dark)" stroke-width="2" stroke-linecap="round"/>
              </svg>
            </button>
          </div>
        </div>
      </div>

      <!-- 결합상품: PC 전용 — 타이틀 카드 바로 아래 (모바일은 아래 options-mobile-slot 내 기존 위치 유지) -->
      {#if bundleItems.length > 0}
        <div class="bundle-pc-slot">
          {@render bundleSection()}
        </div>
      {/if}

      <!-- Options: mobile stacking position (PC에서는 우측 컬럼으로 이동 — options-mobile-slot 참고) -->
      <div class="options-mobile-slot">
        {@render bundleSection()}
        {@render optionsSection()}
      </div>

      <!-- Mobile: CalendarTimePicker (stacked below options on mobile) -->
      <div class="cal-mobile">
        <CalendarTimePicker
          bind:startDate
          bind:endDate
          bind:startHour
          bind:endHour
          bind:selectedMethodId
          bind:selectedPeriodId
          dailyPrice={product.base_price_daily * qty}
          halfDayPrice={price12h === null ? null : price12h * qty}
          {optionsTotal}
          rentalMethods={data.rentalMethods}
          shippingPolicy={data.shippingPolicy}
        saleOnly={isSaleOnly}
          {bookingBlocked}
          mode="product"
          onreserve={handleReserve}
          {cartAdded}
          oncartconfirm={() => goto('/cart')}
          onchange={handleCalChange}
          chatCallback={() => csToast.info('준비중입니다.')}
          wished={resolveWished(product.id, wishedSet.has(product.id))}
          onwishtoggle={data.isLoggedIn ? () => handleWishToggle(product.id) : undefined}
        />
      </div>
    </div>

    <!-- Right column: PC only -->
    <div class="info-right">
      <!-- 옵션상품: PC에서는 대여방식·배송정책·예약신청 그룹 상단에 배치 (결합상품은 좌측 title-card 아래) -->
      {@render optionsSection()}

      <CalendarTimePicker
        bind:startDate
        bind:endDate
        bind:startHour
        bind:endHour
        bind:selectedMethodId
        bind:selectedPeriodId
        dailyPrice={product.base_price_daily * qty}
        halfDayPrice={price12h === null ? null : price12h * qty}
        {optionsTotal}
        rentalMethods={data.rentalMethods}
        shippingPolicy={data.shippingPolicy}
          saleOnly={isSaleOnly}
        {bookingBlocked}
        mode="product"
        onreserve={handleReserve}
        {cartAdded}
        oncartconfirm={() => goto('/cart')}
        onchange={handleCalChange}
        chatCallback={() => csToast.info('준비중입니다.')}
        wished={resolveWished(product.id, wishedSet.has(product.id))}
        onwishtoggle={data.isLoggedIn ? () => handleWishToggle(product.id) : undefined}
      />

    </div>

  </div>
</section>

<!-- ③ Product Detail Tabs -->
<section class="tabs-section">
  <div class="tabs-inner">
    <div class="tab-nav" role="tablist">
      {#each [['spec','사양'],['info','정보'],['review','후기'],['qa','문의']] as [key, label]}
        <button
          role="tab"
          aria-selected={activeTab === key}
          class="tab-btn"
          class:active={activeTab === key}
          onclick={() => handleTabClick(key as typeof activeTab)}
        >
          {label}
        </button>
      {/each}
    </div>

    <div class="tab-content" role="tabpanel">
      {#if activeTab === 'info'}
        <div class="tab-pane">
          {#if productComponents}
            <section class="comp-section">
              <h3 class="comp-heading">구성품</h3>
              <ul class="comp-list">
                {#each productComponents as [key, val]}
                  <li class="comp-item">
                    <span class="comp-item-key">{key}</span>
                    {#if val}<span class="comp-item-val">{val}</span>{/if}
                  </li>
                {/each}
              </ul>
            </section>
          {/if}
          {#if contentBlocks.length > 0}
            <div class="cb-body">
              {#each contentBlocks as block}
                {#if block.type === 'text'}
                  <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                  <div class="cb-text">{@html block.html}</div>
                {:else if block.type === 'image'}
                  <div class="cb-images cb-images--{block.layout}" style={imageBlockBoxStyle(block.width, block.align)}>
                    {#each block.images.filter(img => !img.isHead) as img}
                      <ImageLink href={img.href} label={img.alt}><img src={img.url} alt={img.alt} loading="lazy" class="cb-img" /></ImageLink>
                    {/each}
                  </div>
                {:else if block.type === 'youtube'}
                  <div class="cb-youtube" style={imageBlockBoxStyle(block.width, block.align)}>
                    <iframe
                      src="https://www.youtube.com/embed/{block.videoId}"
                      title="YouTube 영상"
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                      allowfullscreen
                      loading="lazy"
                    ></iframe>
                  </div>
                {:else if block.type === 'html'}
                  <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                  <div class="cb-html">{@html block.content}</div>
                {:else if block.type === 'divider'}
                  <hr class="cb-divider" />
                {:else if block.type === 'link-entry'}
                  <a href={block.url} class="cb-link" target="_blank" rel="noopener noreferrer">{block.text}</a>
                {/if}
              {/each}
            </div>
          {:else if product.description}
            <div class="product-desc">{product.description}</div>
          {:else if !productComponents && manualFiles.length === 0}
            <p class="tab-empty">상품 설명이 없습니다.</p>
          {/if}
          {#if manualFiles.length > 0}
            <section class="manual-section">
              <ul class="manual-list">
                {#each manualFiles as f, i (f.path)}
                  <li>
                    <button type="button" class="manual-item" onclick={() => openManual(i)} aria-label={`${f.name} 상품설명서 보기`}>
                      <span class="manual-badge" aria-hidden="true">설명서</span>
                      <span class="manual-name">{f.name}</span>
                    </button>
                  </li>
                {/each}
              </ul>
            </section>
          {/if}
        </div>
      {:else if activeTab === 'spec'}
        <div class="tab-pane">
          {#if productSpecs.length > 0}
            <dl class="spec-table">
              {#each productSpecs as spec}
                <div class="spec-row">
                  <dt class="spec-key">{spec.key}</dt>
                  <dd class="spec-val">{spec.value}</dd>
                </div>
              {/each}
            </dl>
          {:else}
            <p class="tab-empty">사양 정보가 준비 중입니다.</p>
          {/if}
        </div>
      {:else if activeTab === 'review'}
        <div class="tab-pane">
          {#if reviews.length === 0}
            <p class="review-empty">아직 등록된 후기가 없습니다.</p>
          {:else}
            <div class="review-list">
              {#each reviews as r (r.id)}
                <article class="review-card">
                  <div class="review-meta-row">
                    <span class="review-author">{r.author_name}</span>
                    <span class="review-date">{new Date(r.created_at).toLocaleDateString('ko-KR')}</span>
                    {#if r.isMine}
                      <DeleteIconButton
                        ariaLabel="내 후기 삭제"
                        confirming={reviewDeleteSafety.pendingKey === r.id}
                        disabled={reviewDeleteSafety.busyKey === r.id}
                        onclick={() => deleteReview(r.id)}
                      />
                    {/if}
                  </div>
                  <p class="review-card-title">{r.title}</p>
                  <p class="review-body">{r.content}</p>
                </article>
              {/each}
            </div>
          {/if}
        </div>
      {:else}
        <div class="tab-pane">
          <h2 class="tab-heading">문의</h2>
          <p class="tab-empty">1:1 문의는 채팅으로 남겨주세요.</p>
        </div>
      {/if}
    </div>
    {#if data.detailBanner}
      <ProductDetailBannerStrip banner={data.detailBanner} />
    {/if}
    <!-- PC 그라디언트 구분선 -->
    <div class="gradient-bar" aria-hidden="true"></div>
  </div>
</section>

{#if manualViewerFile}
  <PdfModal
    src={manualPublicUrl(manualViewerFile.path, getSupabaseUrl())}
    title={manualViewerFile.name}
    downloadUrl={manualPublicUrl(manualViewerFile.path, getSupabaseUrl())}
    downloadFilename={manualViewerFile.name}
    onclose={() => (manualViewerOpen = false)}
    simple
  />
{/if}

<!-- ④ Shotlog -->
<section class="shotlog-section">
  <div class="shotlog-inner">
    <div class="shotlog-header">
      <span class="shotlog-title">Shotlog</span>
      <div class="shotlog-icon-wrap" aria-hidden="true">
        <svg width="22" height="22" viewBox="0 0 22 22" fill="none">
          <rect width="22" height="22" rx="7" fill="var(--cs-lilac)"/>
          <path d="M5.5 9.5C6.32843 9.5 7 10.1716 7 11C7 11.8284 6.32843 12.5 5.5 12.5C4.67157 12.5 4 11.8284 4 11C4 10.1716 4.67157 9.5 5.5 9.5ZM11 9.5C11.8284 9.5 12.5 10.1716 12.5 11C12.5 11.8284 11.8284 12.5 11 12.5C10.1716 12.5 9.5 11.8284 9.5 11C9.5 10.1716 10.1716 9.5 11 9.5ZM16.5 9.5C17.3284 9.5 18 10.1716 18 11C18 11.8284 17.3284 12.5 16.5 12.5C15.6716 12.5 15 11.8284 15 11C15 10.1716 15.6716 9.5 16.5 9.5Z" fill="var(--cs-purple-light)"/>
        </svg>
      </div>
    </div>
    <div class="shotlog-list">
      {#if shotlogs.length === 0}
        <p class="shotlog-empty">등록된 Shotlog가 없습니다.</p>
      {:else}
        {#each shotlogs as post (post.id)}
          <a href="/crazylog/view/{post.id}" class="shotlog-card" aria-label={post.title}>
            <!-- 모바일: 최신 카드 타입(크레이지로그 목록과 동일) — 이미지 배경 + 오버레이 + 날짜·제목 -->
            <div class="shotlog-m-bg" aria-hidden="true">
              {#if post.img}
                <img src={post.img} alt="" loading="lazy" class="shotlog-img-tag" />
              {/if}
            </div>
            <div class="shotlog-m-overlay" aria-hidden="true"></div>
            <div class="shotlog-m-content">
              <span class="shotlog-m-date">{new Date(post.createdAt).toLocaleDateString('ko-KR')}·by {post.author}</span>
              <p class="shotlog-m-title">{post.title}</p>
              {#if post.desc}
                <p class="shotlog-m-desc">{post.desc}</p>
              {/if}
            </div>
            <!-- PC: 좌측 보라 바 -->
            <div class="shotlog-purple-bar" aria-hidden="true"></div>
            <!-- 텍스트 (공통) -->
            <div class="shotlog-writing">
              <p class="shotlog-post-title">{post.title}</p>
              <p class="shotlog-post-meta">{new Date(post.createdAt).toLocaleDateString('ko-KR')}·by {post.author}</p>
            </div>
            <!-- PC: 우측 이미지 -->
            <div class="shotlog-img-pc" aria-hidden="true">
              {#if post.img}
                <img src={post.img} alt="" loading="lazy" class="shotlog-img-tag" />
              {/if}
            </div>
          </a>
        {/each}
      {/if}
    </div>
  </div>
</section>

<!-- ⑤ Reviews -->
<section class="review-section">
  <div class="review-inner">
    <div class="review-header">
      <span class="review-title">Review</span>
      <span class="review-count">{String(reviews.length).padStart(2, '0')}</span>
    </div>
    <div class="review-list">
      {#each reviews as review (review.id)}
        <article class="review-card">
          <div class="review-meta-row">
            <span class="review-author">{review.author_name}</span>
            <span class="review-date">{new Date(review.created_at).toLocaleDateString('ko-KR')}</span>
                    {#if review.isMine}
                      <DeleteIconButton
                        ariaLabel="내 후기 삭제"
                        confirming={reviewDeleteSafety.pendingKey === review.id}
                        disabled={reviewDeleteSafety.busyKey === review.id}
                        onclick={() => deleteReview(review.id)}
                      />
                    {/if}
          </div>
          <p class="review-card-title">{review.title}</p>
          <p class="review-body">{review.content}</p>
        </article>
      {/each}
      {#if reviews.length === 0}
        <p class="review-empty">아직 등록된 후기가 없습니다.</p>
      {/if}
    </div>
    <div class="review-form">
      <input
        type="text"
        class="review-input"
        maxlength="500"
        placeholder={session ? '후기 입력...' : '로그인 후 작성해주세요.'}
        bind:value={reviewText}
        onclick={() => { if (!session) requireLoginForReview(); }}
        onkeydown={(e) => { if (e.key === 'Enter') submitReview(); }}
        readonly={!session}
      />
      <button class="review-send-btn" aria-label="후기 등록" onclick={submitReview} disabled={isSubmittingReview}>
        <svg width="15" height="10" viewBox="0 0 17 12" fill="none" style="transform: rotate(-90deg)">
          <path d="M1 6H16M16 6L11 1M16 6L11 11" stroke="var(--cs-text)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </button>
    </div>
  </div>
</section>

<!-- ⑥ Popular items -->
<section class="popular-section">
  <div class="popular-inner">
    <div class="popular-head">
      <!-- Newly added items in this category -->
      <p class="popular-title">최신 등록 상품</p>
      <p class="popular-sub">Newly Added Products</p>
    </div>
    <div class="popular-scroll">
      {#if popularProducts.length === 0}
        <p class="popular-empty">관련 상품이 없습니다.</p>
      {:else}
        {#each popularProducts as item (item.id)}
          <ProductDPCard
            variant="scroll-m"
            id={item.id}
            name={item.name}
            category={item.category ?? ''}
            imageUrl={item.imageUrl ?? '/sample/product-main.png'}
            price24h={item.price24h}
            isSaleOnly={item.isSaleOnly}
            salePrice={item.salePrice}
            priceMode={item.priceMode}
            href="/products/{item.slug ?? item.id}"
            wished={resolveWished(item.id, wishedSet.has(item.id))}
            onWishToggle={data.isLoggedIn ? handleWishToggle : undefined}
            badges={data.productBadges?.[item.id] ?? []}
            cardKeywords={data.productCardKeywords?.[item.id] ?? []}
          />
        {/each}
      {/if}
    </div>
  </div>
</section>

<!-- ⑦ Q&A -->
<section class="qa-section">
  <div class="qa-inner">
    <div class="qa-head">
      <div class="qa-title-wrap">
        <h2 class="qa-title">빠른 문의</h2>
        <p class="qa-sub">예약·결제·배송질문에 신속 답변 약속!</p>
      </div>
      <div class="qa-icon" aria-hidden="true">
        <svg xmlns="http://www.w3.org/2000/svg" width="26" height="27" viewBox="0 0 26 27" fill="none">
          <path d="M23.0288 22.998C24.1333 22.9982 25.0288 23.8936 25.0288 24.998C25.0288 26.1025 24.1332 26.9979 23.0288 26.998C21.9243 26.998 21.0288 26.1026 21.0288 24.998C21.0288 23.8935 21.9242 22.998 23.0288 22.998ZM11.0288 22.9863C12.1333 22.9865 13.0288 23.8818 13.0288 24.9863C13.0288 26.0908 12.1332 26.9862 11.0288 26.9863C9.92426 26.9863 9.02885 26.0909 9.02881 24.9863C9.02881 23.8818 9.92424 22.9863 11.0288 22.9863ZM17.0288 22.9863C18.1333 22.9865 19.0288 23.8818 19.0288 24.9863C19.0288 26.0908 18.1332 26.9862 17.0288 26.9863C15.9243 26.9863 15.0288 26.0909 15.0288 24.9863C15.0288 23.8818 15.9242 22.9863 17.0288 22.9863ZM16.2222 0.0644531C16.6408 -0.0359252 17.0802 -0.0186705 17.4917 0.115234C17.8327 0.226224 18.092 0.412493 18.2915 0.582031C18.4808 0.742957 18.6885 0.952295 18.897 1.16113L20.8481 3.11621C21.0567 3.32513 21.2648 3.53236 21.4253 3.72168C21.5737 3.89682 21.7329 4.11474 21.8433 4.39062L21.8882 4.5127L21.937 4.6875C22.0352 5.09793 22.0191 5.52891 21.8882 5.93262C21.7795 6.26738 21.595 6.5234 21.4253 6.72363C21.2648 6.91296 21.0567 7.12017 20.8481 7.3291L9.05225 19.1445C8.50965 19.688 8.13941 20.0647 7.70654 20.3672C7.33973 20.6234 6.94299 20.8361 6.52588 21C6.03289 21.1936 5.51253 21.2936 4.76025 21.4443L2.59912 21.877C2.4012 21.9166 2.17145 21.9641 1.97314 21.9854C1.77187 22.0069 1.43263 22.0251 1.07275 21.876C0.636931 21.6953 0.295751 21.3502 0.119629 20.9238C-0.0245625 20.5743 -0.00697505 20.2458 0.0141602 20.0479C0.0350912 19.8521 0.0817965 19.6241 0.121582 19.4248L0.553223 17.2607C0.703981 16.5057 0.803954 15.9885 0.995605 15.499C1.15806 15.0842 1.36763 14.6884 1.62256 14.3223C1.92377 13.8897 2.29999 13.5197 2.84326 12.9756L14.6392 1.16113C14.8477 0.952295 15.0544 0.742958 15.2437 0.582031C15.4431 0.412488 15.7025 0.226307 16.0435 0.115234L16.2222 0.0644531ZM4.55811 14.6426C3.95749 15.2442 3.76131 15.4477 3.60791 15.668C3.45932 15.8814 3.33489 16.1125 3.23975 16.3555C3.1414 16.6069 3.08097 16.8853 2.91455 17.7188L2.56689 19.46L4.28174 19.1162C5.1158 18.9491 5.38945 18.8909 5.63623 18.7939C5.87574 18.6998 6.10419 18.5776 6.31592 18.4297C6.53468 18.2768 6.73706 18.0798 7.33838 17.4775L16.2017 8.59766L13.397 5.78809L4.55811 14.6426ZM16.354 2.82715L15.0864 4.09668L17.8911 6.90625L19.1333 5.66211C19.3521 5.44292 19.4761 5.31666 19.5591 5.22168C19.4761 5.1268 19.3515 5.00175 19.1333 4.7832L17.1812 2.82715C16.9818 2.62752 16.8596 2.50739 16.7681 2.4248C16.6764 2.50743 16.5535 2.62729 16.354 2.82715Z" fill="white"/>
        </svg>
      </div>
    </div>
    <div class="qa-form">
      <input type="text" class="qa-input" placeholder="문의입력..." bind:value={qaText} onkeydown={(e) => { if (e.key === 'Enter') handleQaSubmit(); }} />
      <button class="qa-send-btn" aria-label="전송" onclick={handleQaSubmit} disabled={qaSubmitting}>
        <svg width="15" height="10" viewBox="0 0 17 12" fill="none">
          <path d="M1 6H16M16 6L11 1M16 6L11 11" stroke="var(--cs-text)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </button>
    </div>
  </div>
</section>

<SignUpModal
  open={showAuthModal}
  initialMode="login"
  onclose={() => { showAuthModal = false; pendingReserveArgs = null; }}
  onsuccess={handleAuthModalSuccess}
/>

<!-- 상품 상세에서는 하단 탭바를 노출하지 않는다(2026-10-09, Stephen 지시) -->

<style>
  /* ── Loading / Error */
  .loading-wrap {
    min-height: 100vh;
    display: flex;
    flex-direction: column;
    gap: 20px;
  }
  .skeleton-hero {
    height: 800px;
    background: var(--cs-lilac);
    animation: pulse 1.5s ease-in-out infinite;
  }
  .skeleton-content {
    height: 400px;
    background: var(--cs-surface-gray);
    margin: 20px;
    border-radius: var(--radius-2xl);
    animation: pulse 1.5s ease-in-out infinite;
  }
  @keyframes pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.5; }
  }

  .error-wrap {
    min-height: 60vh;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 16px;
    font: var(--text-m-body-16L);
    color: var(--cs-text-dark);
  }
  .error-wrap a {
    color: var(--cs-purple);
    text-decoration: none;
    font: var(--text-m-script-14B);
  }

  /* ── ProductInfo Section */
  .info-section {
    background: var(--cs-lilac);
    padding: var(--layout-section-gap) var(--layout-mob-pad);
  }
  @media (min-width: 641px) {
    .info-section { padding: var(--layout-section-gap) var(--layout-pc-pad); }
  }

  .info-inner {
    max-width: var(--layout-pc-max);
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 20px;
  }
  @media (min-width: 641px) {
    .info-inner {
      flex-direction: row;
      align-items: flex-start;
      gap: 30px;
    }
  }

  .info-left {
    display: flex;
    flex-direction: column;
    gap: 50px;
    width: 100%;
  }
  @media (min-width: 641px) {
    .info-left { flex: 1; min-width: 0; }
  }

  .info-right {
    display: none;
  }
  @media (min-width: 641px) {
    .info-right {
      display: flex;
      flex-direction: column;
      gap: 30px;
      flex: 1;
      min-width: 0;
      position: sticky;
      top: 80px; /* 실제 레이아웃 헤더 64px + 16px gap */
      align-self: flex-start;
    }
  }

  /* Mobile cal: show only on mobile */
  .cal-mobile {
    display: block;
  }
  @media (min-width: 641px) {
    .cal-mobile { display: none; }
  }

  /* 결합상품: PC는 title-card 아래 전용 슬롯, 모바일은 options-mobile-slot 내 기존 위치 */
  .bundle-pc-slot { display: none; }
  @media (min-width: 641px) {
    .bundle-pc-slot { display: block; }
  }

  /* 옵션상품: 모바일 전용 위치 — PC(≥641px)에서는 우측 컬럼(info-right)으로 이동 */
  .options-mobile-slot {
    display: block;
  }
  @media (min-width: 641px) {
    .options-mobile-slot { display: none; }
  }

  /* TitleInfo card */
  .title-card {
    background: var(--cs-white);
    border-radius: var(--radius-xl);
    padding: 25px 20px;
    display: flex;
    flex-direction: column;
    gap: 40px;
  }
  @media (min-width: 641px) {
    .title-card {
      padding: 40px;
    }
  }

  .title-block { display: flex; flex-direction: column; gap: 7px; }   /* 10→7px(−30%, 모바일·PC 공통) */
  .title-block :global(.pc-kw-row) { margin-bottom: 10.5px; }   /* 키워드 바↔브랜드 간격 7→17.5px(×2.5, 모바일·PC 공통) */
  /* 상세 제목 영역 키워드 바 모바일 글자만 12→14px 한 사이즈 크게(--text-m-script-14 + 굵기 700, 카드는 12px 유지·PC 는 컴포넌트의 PC 규칙 그대로) — 2026-11-17 Stephen 지시 */
  @media (max-width: 767px) {
    .title-block :global(.pc-kw) { font: var(--text-m-script-14); font-weight: 700; line-height: 1.2; }
  }
  /* PC 상세 제목 영역 키워드 바 글자만 14→16px 한 사이즈 크게(--text-pc-title-16, 굵기 700). 카드의 PC 14px 는 그대로 — 2026-11-17 Stephen 지시 */
  @media (min-width: 768px) {
    .title-block :global(.pc-kw) { font: var(--text-pc-title-16); line-height: 1.2; }
  }
  .title-badges { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .product-name {
    font: var(--text-m-htitle-24B);
    line-height: 112%;   /* 행 높이 −30%(160→112%) */
    color: var(--cs-text);
    margin: 0;
  }
  @media (min-width: 641px) {
    .product-name { font: var(--text-pc-ad-kr-35); line-height: 112%; }   /* 행 높이 56→39.2px(−30%) */
    .title-block { gap: 7px; }                                            /* 10→7px(−30%) */
    .title-block :global(.pc-kw-row) { margin-bottom: 10.5px; }            /* 키워드 바↔브랜드 간격 7→17.5px(+150%) */
  }

  .product-sub {
    font: var(--text-m-body-16L);   /* 서브카피 한 단계 낮춤(2026-11-16): 모바일 18→16px */
    color: var(--cs-text-mid);
    margin: 0;
  }
  @media (min-width: 641px) {
    .product-sub { font: var(--text-pc-title-18); }   /* PC 22→18px 한 단계 낮춤 */
  }

  /* Price */
  .price-row {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--cs-red-badge);
    flex-wrap: wrap;
  }
  .price-unit { display: flex; align-items: baseline; gap: 4px; }
  .price-period-label { font: var(--text-m-script-14); }
  @media (min-width: 641px) {
    /* 2026-11-13(Stephen 지시): PC 'Day'·'12H' 라벨도 '원'과 같이 기본 폰트(--font-kr) — 크기(22px)·굵기(500) 기존 유지 */
    .price-period-label { font: var(--text-pc-ad-kr-22); font-family: var(--font-kr); }
  }
  .price-amount {
    font: var(--text-m-ad-kr-24);
    /* 2026-11-12(Stephen 지시): 모바일 금액 숫자에 숫자 전용 폰트(D-DIN, 한글 대체 포함)·900 적용 — 크기(24px)·색 기존 유지. D-DIN 최대 웨이트가 700 이라 같은 색 0.5px 외곽선으로 900 굵기 보정 */
    font-family: 'D-DIN Exp', var(--font-kr-heading);
    font-weight: 900;
    -webkit-text-stroke: 0.5px currentColor;
    line-height: 1;
  }
  @media (min-width: 641px) {
    /* 2026-11-13(Stephen 지시): PC 도 숫자 전용 폰트(D-DIN, 한글 대체 포함)·900(0.5px 외곽선) — 크기(35px)·색 기존 유지 */
    .price-amount { font: var(--text-pc-ad-kr-35); font-family: 'D-DIN Exp', var(--font-kr-heading); font-weight: 900; -webkit-text-stroke: 0.5px currentColor; line-height: 1; }
  }
  .price-currency { font: var(--text-m-script-14); }
  /* 2026-11-13(Stephen 지시): PC '원'을 기본 폰트(--font-kr)로 — 광고용 헤딩 폰트 토큰(--text-pc-ad-kr-22)의 글꼴만 걷어내고 크기(22px)·굵기(500)는 기존 유지 */
  @media (min-width: 641px) { .price-currency { font: var(--text-pc-ad-kr-22); font-family: var(--font-kr); } }
  .price-sep { font: var(--text-m-script-14); color: var(--cs-red-badge); }

  /* Delivery */
  .delivery-block { display: flex; flex-direction: column; gap: 10px; }

  /* Qty control */
  .qty-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .qty-label {
    font: var(--text-m-script-14B);
    color: var(--cs-text-dark);
  }
  .qty-control {
    display: flex;
    align-items: center;
    gap: 20px;
  }
  .qty-btn {
    min-width: 44px;
    min-height: 44px;
    background: none;
    border: none;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .qty-val-wrap {
    background: var(--cs-lilac);
    border-radius: var(--radius-md);
    padding: 5px 20px;
  }
  .qty-input {
    background: transparent;
    border: none;
    outline: none;
    font: var(--text-m-body-16B);
    color: var(--cs-text);
    width: 40px;
    text-align: center;
    -moz-appearance: textfield;
  }
  .qty-input::-webkit-inner-spin-button,
  .qty-input::-webkit-outer-spin-button { -webkit-appearance: none; }

  /* Options */
  .options-section {
    display: flex;
    flex-direction: column;
    gap: 30px;
  }
  .options-title {
    font: var(--text-m-body-16B);
    color: var(--cs-text-dark);
    margin: 0;
  }
  .options-list {
    display: flex;
    flex-direction: column;
    gap: 30px;
  }
  /* 썸네일(.option-thumb)을 위시한 하나의 상품설명 레이아웃 그룹으로 통합(2026-09-06,
     Stephen 지적) — 라벨/배지 행(.option-label-row)과 가격+수량 행(.option-bottom-row)을
     .option-info 컬럼 하나로 다시 묶어 썸네일 옆에 배치. 단, 이전에 이 통합 구조에서 실측
     확인된 오버플로(수량 UI 자연폭 ~192px이 좁은 폭에서 정보열 밖으로 밀려남)를 재발시키지
     않기 위해 카트(/cart) .option-subcard/.option-subcard-info와 동일한 반응형 처리 방식
     (flex-wrap + 정보열 min-width)을 그대로 적용 — 폭이 부족한 화면에서는 썸네일이 먼저
     줄바꿈되고 정보열이 카드 전체 폭을 차지하도록 해 수량 UI가 항상 자기 폭(192px) 이상의
     공간을 확보하게 함(min-width 200px = 192px 필요폭 + 여유 8px). */
  .option-item {
    position: relative; /* 구성 펼침 화살표(우측 세로 가운데)의 기준 */
    background: var(--cs-surface-gray);
    border-radius: var(--radius-xl);
    padding: 15px 30px;
    display: flex;
    /* 2026-09-06: Stephen 지적 — 썸네일이 정보열(이름+배지+가격+수량) 높이 중앙에 떠
       보이던 문제 → 상단 정렬로 변경(썸네일을 명칭 텍스트와 상단 나란히 고정) */
    align-items: flex-start;
    gap: 20px;
    flex-wrap: wrap;
  }
  /* 카트(/cart) 옵션카드 .option-subcard-img와 동일 크기·반경·배경 그대로 이식
     (2026-09-06) — 임의 치수 대신 프로젝트 전역에서 이미 확정된 옵션 썸네일 규격 재사용 */
  /* 2026-09-06: Stephen 지적 — 20% 축소(모바일 86.4px→69.12px, radius 21.6px→17.28px /
     PC 150px→120px, radius 30px→24px) — cart(/cart) .option-subcard-img의 과거 단계적
     축소 이력(2026-08-18/25, "20% 축소" 표기 관례)과 동일한 방식으로 비율 유지 축소.
     후속(같은 날): 모바일만 다시 10% 확대 지적 — 69.12px→76.032px, radius 17.28px→
     19.008px(×1.1). PC(120px)는 변경 없음 — 모바일 스코프만. */
  .option-thumb {
    width: 76.032px;
    height: 76.032px;
    border-radius: 19.008px;
    overflow: hidden;
    background: #EDEDF2;
    flex-shrink: 0;
  }
  .option-thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  @media (min-width: 641px) {
    .option-thumb { width: 120px; height: 120px; border-radius: 24px; }
  }
  /* 카트(/cart) .option-subcard-info와 동일한 "폭 부족 시 정보열 전체 줄바꿈" 방식
     (2026-09-06) — 수량 UI(.qty-control.small) 자연폭 192px + 여유 8px = 200px를
     min-width로 보장해, 폭이 부족한 화면에서는 flex-wrap으로 썸네일이 먼저 줄바꿈되고
     정보열(라벨+배지+가격+수량)이 카드 전체 폭을 차지하도록 함 — 수량 UI가 항상 자기
     폭 이상의 공간에서 렌더링되어 오버플로 재발 없음. */
  .option-info {
    flex: 1;
    min-width: 200px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .option-label-row {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
    /* 2026-09-06: 명칭(.option-label)과 배지 그룹(.option-badges) 사이 행간 여백 부족
       지적(Stephen) — 4px→10px로 확대해 분리성 확보 */
    gap: 10px;
    margin-bottom: 0;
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
  .opt-badge--required {
    background: rgba(59,47,138,0.10);
    color: var(--cs-purple);
  }
  .opt-badge--no-delivery {
    background: var(--cs-surface-gray);
    color: var(--cs-text-mid);
  }
  .opt-badge--min-select {
    background: rgba(59,47,138,0.10);
    color: var(--cs-purple);
  }
  /* 요금 자리의 '무료제공' — 표준 본문 폰트의 둥근 바 배지(색은 옵션 금액의 빨강) */
  .opt-badge--free {
    padding: 0 12px;
    background: rgba(255,53,53,0.10);
    color: var(--cs-red-badge);
    font: var(--text-pc-body-14);
  }
  /* 2026-09-06: 모바일 한 단계 큰 폰트 토큰 적용(Stephen 지적) — cart(/cart)
     .option-subcard-name가 2026-08-18에 이미 거친 동일한 단계업(--text-m-script-14B
     14px Bold → --text-m-body-16B 16px Bold)을 그대로 이식. PC는 기존값 유지. */
  .option-label {
    font: var(--text-m-body-16B);
    color: var(--cs-text);
    margin: 0;
    line-height: 1;
  }
  @media (min-width: 641px) {
    .option-label { font: var(--text-pc-title-16); }
  }
  /* 결합상품 카드 전용(2026-09-25, Stephen 지시): PC 기준 상품명 title-18 + 카피(--cs-text-mid).
     모바일은 옵션상품 카드 수준(썸네일 76.032px·패딩은 .option-item/.option-thumb 공용값,
     상품명 --text-m-body-16B는 .option-label 기본값)에 맞추고 카피만 --text-m-script-12로
     한 단계 낮춤(front-uiux.md §14-4 "Mobile = PC 대비 축소" 관례). 옵션상품 카드는 무변경. */
  .bundle-caption {
    font: var(--text-m-script-12);
    color: var(--cs-text-mid);
    margin: 0;
  }
  @media (min-width: 641px) {
    .bundle-item .option-label { font: var(--text-pc-title-18); line-height: 1.3; }
    .bundle-caption { font: var(--text-m-script-14); }
  }

  /* 가격(대여요금)행 위 / 수량 UI 아래로 항상 세로 배치(2026-09-06, Stephen 지적 —
     PC 전용 가로배치(space-between)가 옵션 썸네일 추가로 정보열(.option-info) 폭이
     줄어들면서 수량 UI가 카드 배경 우측 바깥으로 밀려나는 오버플로 결함을 유발함.
     PC(≥641px) 전용 가로배치 오버라이드를 제거하고 전 breakpoint에서 세로 스택으로 통일). */
  .option-bottom-row {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 12px;
  }
  /* 카트(/cart) 옵션카드 .dual-price-row--opt와 동일 스타일(색상·크기·구조) 그대로 이식
     — 임의 팔레트(회색) 대신 프로젝트 전역에서 이미 확정된 옵션가격 표시 규격을 재사용 */
  .option-dual-price {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    color: var(--cs-red-badge);
  }
  .option-price-wrap {
    display: flex;
    align-items: baseline;
    gap: 2px;
  }
  @media (min-width: 641px) {
    .option-price-wrap { gap: 4px; }
  }
  .option-price-group {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  /* 2026-09-06: 모바일 반응형 한 단계 큰 폰트 토큰 적용(Stephen 지적 — 너무 작아 가독성
     저하) — cart(/cart) .dual-price-row--opt가 동일 문제로 2026-08-18에 이미 거친
     10px→--text-m-script-12(12px) 복귀와 동일한 조치를 그대로 이식. PC(≥641px)는 기존값 유지. */
  .option-price-label {
    font: var(--text-m-script-12);
  }
  @media (min-width: 641px) {
    .option-price-label { font-size: 11px; }
  }
  .option-price-sep {
    font: var(--text-m-script-14);
    color: var(--cs-red-badge);
  }
  .option-price-num {
    font-family: var(--font-kr-heading);
    font-weight: 700;
    font-size: 16px;   /* 모바일 14→16px 한 단계 크게(--text-m-body-16B 크기) */
  }
  /* 2026-11-13(Stephen 지시): 옵션 금액 숫자도 본상품 금액과 같이 숫자 전용 폰트(D-DIN, 한글 '무료제공' 대체 폰트 포함)·900 — 크기(모바일 14px·PC 13px)·색 기존 유지.
     D-DIN 최대 웨이트가 700 이라 같은 색 0.5px 외곽선으로 900 만큼 굵게(.price-amount 와 동일 방식). PC·모바일 공통 */
  .option-price-num {
    font-family: 'D-DIN Exp', var(--font-kr-heading);
    font-weight: 900;
    -webkit-text-stroke: 0.5px currentColor;
  }
  @media (min-width: 641px) {
    .option-price-num { font-size: 18px; }   /* PC 13→14→16→18px 세 단계 크게(--text-pc-title-18 크기, D-DIN·900 유지) */
  }
  .option-price-unit {
    font: var(--text-m-script-12);
  }
  @media (min-width: 641px) {
    .option-price-unit { font-size: 11px; }
  }
  .qty-control.small { gap: 12px; }
  /* 우측 화살표 버튼이 카드 안쪽 여백(30px)보다 안으로 들어오는 만큼 이름·가격 줄을 비운다 */
  .option-item:has(:global(.bct-btn--icon)) .option-dual-price { padding-right: 12px; }
  /* 모바일은 이름 줄이 버튼 높이에 온다. PC 는 위쪽이라 비우지 않는다(한 글자 줄바꿈 방지) */
  @media (max-width: 640px) {
    .option-item:has(:global(.bct-btn--icon)) .option-label-row { padding-right: 12px; }
  }
  /* OPT-QTYLOCK-1: 수량이 본상품 수량에 잠긴 옵션 — 조절 불가 상태를 시각적으로 표시 */
  .qty-control--locked { opacity: 0.5; }
  .qty-control--locked .qty-btn { cursor: not-allowed; }
  .qty-control--locked .qty-input { cursor: not-allowed; }

  /* ── Tabs */
  .tabs-section {
    background: var(--cs-lilac);
    padding: var(--layout-section-gap) var(--layout-mob-pad) 0;
  }
  @media (min-width: 641px) {
    .tabs-section { padding: var(--layout-section-gap) var(--layout-pc-pad) 0; }
  }
  .tabs-inner {
    max-width: var(--layout-pc-max);
    margin: 0 auto;
  }
  .tab-nav {
    display: flex;
    gap: 4px;
    background: var(--cs-purple-op10);
    border-radius: 20px;
    padding: 5px 10px;
  }
  .tab-btn {
    font: var(--text-m-script-14B);
    color: var(--cs-text-mid);
    background: none;
    border: none;
    padding: 0 16px;
    cursor: pointer;
    min-height: 46px;
    border-radius: 15px;
    transition: background 0.15s, color 0.15s;
    flex: 1;
  }
  .tab-btn.active {
    background: var(--cs-lilac);
    color: var(--cs-purple);
  }
  .tab-content {
    padding: 30px 0 var(--layout-section-gap);
    background: var(--cs-lilac);
  }
  /* 모바일: 정보 탭 하단과 다음 섹션(Shotlog) 사이 분리감 확보 — 기존 50px 에 50% 추가(75px). PC 는 그대로 */
  @media (max-width: 640px) {
    .tab-content { padding-bottom: calc(var(--layout-section-gap) * 1.5); }
  }
  /* ── Brand label */
  .product-brand {
    font: var(--text-m-script-12);
    font-weight: 700;
    color: var(--cs-text-light);
    letter-spacing: 0.5px;
    text-transform: uppercase;
    line-height: 112%;   /* 행 높이 −30%(160→112%) */
    margin: 0 0 2.8px;
  }

  /* ── Deposit + Policy */
  .deposit-info {
    font: var(--text-m-script-14B);
    color: var(--cs-text-dark);
    margin: 0;
  }
  .deposit-info strong { font-weight: 900; color: var(--cs-text); }

  .policy-block {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px 0;
    border-top: 1px solid var(--cs-lilac);
  }
  .policy-row {
    display: flex;
    align-items: flex-start;
    gap: 8px;
  }
  .policy-label {
    font: var(--text-m-script-14B);
    color: var(--cs-text-dark);
    min-width: 62px;
    flex-shrink: 0;
    padding-top: 3px;
  }
  .policy-chips {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .policy-chip {
    font: var(--text-m-script-12);
    font-weight: 700;
    color: var(--cs-purple);
    background: var(--cs-lilac);
    border-radius: var(--radius-full);
    padding: 4px 10px;
    line-height: 1.4;
  }

  /* ── Spec table */
  .spec-table {
    display: flex;
    flex-direction: column;
    gap: 0;
    border-top: 1px solid var(--cs-lilac);
    margin: 0;
  }
  .spec-row {
    display: grid;
    grid-template-columns: 130px 1fr;
    gap: 0 16px;
    padding: 12px 0;
    border-bottom: 1px solid var(--cs-lilac);
    align-items: start;
  }
  .spec-key {
    font: var(--text-m-script-14B);
    color: var(--cs-text-dark);
    margin: 0;
    word-break: keep-all;
  }
  .spec-val {
    font: var(--text-m-body-16L);
    color: var(--cs-text);
    margin: 0;
    word-break: break-word;
  }
  @media (min-width: 768px) {
    .spec-row { grid-template-columns: 160px 1fr; padding: 14px 0; }
    .spec-key  { font: var(--text-pc-body-14); color: var(--cs-text-dark); }
    .spec-val  { font: var(--text-pc-body-14); color: var(--cs-text); font-weight: 400; }
    .product-brand { font: var(--text-pc-script-12); font-weight: 700; color: var(--cs-text-light); line-height: 140%; margin-bottom: 7.7px; }   /* 행 높이 24→16.8px(−30%) · 브랜드↔상품명 간격 9.8→14.7px(+50%) */
  }

  /* ── 구성품 섹션 (정보 탭 최상단) */
  .comp-section {
    margin-bottom: 28px;
  }
  .comp-heading {
    font: var(--text-m-title-18B);
    color: var(--cs-text);
    margin: 0 0 10px;
  }
  .comp-list {
    list-style: none;
    margin: 0;
    padding: 0;
    /* 정보 탭 구성품 줄(선) 제거 — 설명과 하나의 섹션처럼 표시(2026-09-27) */
  }
  .comp-item {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 12px;
    padding: 6px 0;
  }
  .comp-item-key {
    font: var(--text-m-body-16L);
    color: var(--cs-text-dark);
  }
  .comp-item-val {
    font: var(--text-m-script-14B);
    color: var(--cs-text-mid);
    white-space: nowrap;
    flex-shrink: 0;
  }
  @media (min-width: 768px) {
    .comp-heading { font: var(--text-pc-title-18); }
    .comp-item { padding: 12px 0; }
    .comp-item-key { font: var(--text-pc-body-14); }
    .comp-item-val { font: var(--text-pc-body-14); font-weight: 400; color: var(--cs-text-mid); }
  }

  /* ── 상품설명서(PDF) 섹션 (정보 탭) — 눌러서 PDF 뷰어로 연다 */
  .manual-section { margin-top: 57px; } /* 설명 본문과의 간격 — 모바일 = PC(95px) × 0.60 (front-uiux §24 비율 기준) */
  .manual-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
  .manual-item {
    display: flex; align-items: center; gap: 10px; width: 100%; min-height: 48px;
    padding: 8px 16px; border: none; border-radius: var(--radius-md);
    background: var(--cs-purple-op10); color: var(--cs-text); text-align: left; cursor: pointer;
    transition: background 0.15s;
  }
  /* 호버: 기본(--cs-purple-op10)과 --cs-purple-pale 의 중간 단계 — 한 칸만 살짝 짙어지게 */
  .manual-item:hover { background: color-mix(in srgb, var(--cs-purple-op10) 50%, var(--cs-purple-pale)); }
  .manual-badge {
    flex-shrink: 0; padding: 3px 8px; border-radius: var(--radius-sm);
    background: var(--cs-white); color: var(--cs-purple); font: var(--text-m-script-14B);
  }
  .manual-name {
    flex: 1; min-width: 0; font: var(--text-m-body-16B); color: var(--cs-text-dark);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  @media (min-width: 768px) {
    .manual-section { margin-top: 95px; } /* PC 기준값 (63px 에서 +50%) */
    .manual-name { font: var(--text-pc-title-16); line-height: 1.6; } /* PC: 한 단계 큰 16px Bold (줄 높이 200% 는 줄이 커져 1.6 으로) */
    .manual-badge { font: var(--text-pc-script-12); font-weight: 700; }
  }

  .tab-heading {
    font: var(--text-m-title-21);
    color: var(--cs-text);
    margin: 0 0 16px;
  }
  .product-desc {
    font: var(--text-m-body-16L);
    color: var(--cs-text-dark);
    white-space: pre-line;
    line-height: 1.8;
  }
  .tab-empty {
    font: var(--text-m-script-14);
    color: var(--cs-text-light);
    margin: 0;
  }

  /* ── content_blocks 렌더러 */
  .cb-body {
    display: flex;
    flex-direction: column;
    gap: 24px;
  }
  .cb-text {
    font: var(--text-m-body-16L);
    color: var(--cs-text-dark);
    line-height: 1.8;
  }
  .cb-text :global(p)  { margin: 0 0 12px; }
  .cb-text :global(ul),
  .cb-text :global(ol) { padding-left: 20px; margin: 0 0 12px; }
  .cb-text :global(h1),
  .cb-text :global(h2),
  .cb-text :global(h3) { margin: 0 0 8px; }
  .cb-text :global(td img),
  .cb-text :global(th img) { max-width: 100%; height: auto; display: block; }
  .cb-text :global(td figure),
  .cb-text :global(th figure) { margin: 0; }
  /* 편집기(rich-content.css 의 .rc-content)와 같은 표·표 칸 안 사진 모양 — 편집 화면과 미리보기가 같게 보이도록(칸 여백·테두리·왼쪽 정렬·사진 둥근 모서리).
     폭·높이·배경색·세로 정렬은 저장된 인라인 style 이 이긴다. 칸 안 사진·동영상의 폭(%)·가로 정렬은 여백(auto)으로 맞춘다(칸은 세로 flex 가 아니라 align-self 가 안 먹음) */
  .cb-text :global(table) { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 14px; }
  .cb-text :global(th),
  .cb-text :global(td) { padding: 8px 10px; border: 1px solid var(--cs-lilac); vertical-align: top; word-break: break-word; }
  .cb-text :global(th) { background: var(--cs-surface-gray); font-weight: 700; text-align: left; }
  .cb-text :global(td p),
  .cb-text :global(th p) { margin: 0; }
  .cb-text :global([data-rc-image-group]) { display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; width: 100%; }
  .cb-text :global([data-rc-image-group] .rc-fig) { position: relative; margin: 0; flex: 1 1 100%; min-width: 0; }
  .cb-text :global([data-rc-image-group] .rc-img) { display: block; width: 100%; height: auto; border-radius: var(--radius-md); }
  .cb-text :global(td [data-rc-image-group]),
  .cb-text :global(th [data-rc-image-group]),
  .cb-text :global(td [data-rc-youtube]),
  .cb-text :global(th [data-rc-youtube]) { margin-left: auto; margin-right: auto; }
  .cb-text :global([data-rc-image-group][data-align='left']),
  .cb-text :global([data-rc-youtube][data-align='left']) { margin-left: 0; margin-right: auto; }
  .cb-text :global([data-rc-image-group][data-align='right']),
  .cb-text :global([data-rc-youtube][data-align='right']) { margin-left: auto; margin-right: 0; }
  .cb-images {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .cb-images--full .cb-img  { width: 100%; }
  .cb-images--half .cb-img  { width: calc(50% - 4px); }
  .cb-images--third .cb-img { width: calc(33.333% - 6px); }
  .cb-images--individual { flex-direction: column; }
  .cb-images--individual .cb-img { width: 100%; }
  .cb-images--collage .cb-img { flex: 1 1 calc(50% - 4px); width: auto; min-width: 0; max-height: 400px; }
  /* 슬라이드: 가로 스크롤 스트립(편집 화면·크레이지로그 상세와 같은 배치) */
  .cb-images--slide { flex-wrap: nowrap; overflow-x: auto; scroll-snap-type: x mandatory; }
  .cb-images--slide .cb-img { flex: 0 0 85%; width: 85%; scroll-snap-align: center; }
  .cb-img {
    border-radius: var(--radius-md);
    object-fit: cover;
    display: block;
    max-width: 100%;
  }
  .cb-youtube {
    position: relative;
    width: 100%;
    aspect-ratio: 16 / 9;
    border-radius: var(--radius-md);
    overflow: hidden;
    background: #000;
  }
  .cb-youtube iframe {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    border: none;
  }
  .cb-html {
    font: var(--text-m-body-16L);
    color: var(--cs-text-dark);
    line-height: 1.8;
  }
  .cb-divider {
    /* 줄(선) 제거 — 정보 탭을 하나의 섹션처럼(2026-09-27). 블록 간 간격(.cb-body gap)만 유지 */
    border: none;
    margin: 0;
  }
  .cb-link {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 10px 16px;
    border: 1px solid var(--cs-purple);
    border-radius: var(--radius-md);
    font: var(--text-m-script-14B);
    color: var(--cs-purple);
    text-decoration: none;
  }
  .cb-link:hover { background: var(--cs-lilac); }

  /* ── Shotlog */
  .shotlog-section {
    padding: var(--layout-section-gap) 0;
    background: var(--cs-purple-op10);
    border-radius: 0 50px 0 0;
  }
  @media (min-width: 641px) {
    .shotlog-section { background: transparent; border-radius: 0; }
  }
  .shotlog-inner {
    max-width: var(--layout-pc-max);
    margin: 0 auto;
    padding: 0 var(--layout-mob-pad);
    display: flex;
    flex-direction: column;
    gap: 20px;
  }
  @media (min-width: 641px) {
    .shotlog-inner { padding: 0 var(--layout-pc-pad); gap: 30px; }
  }
  .shotlog-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 20px 0;
  }
  .shotlog-title {
    font: var(--text-m-menu-en-24);
    color: var(--cs-text);
  }
  @media (min-width: 641px) {
    .shotlog-title { font: var(--text-pc-menu-en-20); }
  }
  .shotlog-icon-wrap {
    display: flex;
    align-items: center;
  }
  .shotlog-list {
    display: flex;
    flex-direction: column;
    gap: 30px;
  }
  .shotlog-card {
    position: relative;
    display: block;
    height: 264px;
    background: var(--cs-dark);
    border-radius: 30px;
    overflow: hidden;
    text-decoration: none;
  }
  @media (min-width: 641px) {
    .shotlog-card {
      display: flex;
      flex-direction: row;
      align-items: stretch;
      height: auto;
      background: var(--cs-white);
    }
  }
  /* 모바일: 최신 카드 타입(이미지 배경 + 하단 그라데이션 오버레이 + 흰 텍스트) — PC에서는 숨김 */
  .shotlog-m-bg { position: absolute; inset: 0; }
  .shotlog-m-overlay {
    position: absolute;
    inset: 0;
    background: linear-gradient(to top, rgba(16, 11, 50, 0.82) 0%, rgba(16, 11, 50, 0.30) 60%, rgba(16, 11, 50, 0.05) 100%);
  }
  .shotlog-m-content {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    padding: 18px 22px 28px;
    gap: 4px;
  }
  .shotlog-m-date {
    font: var(--text-m-script-12);
    color: rgba(255, 255, 255, 0.65);
    letter-spacing: 0.2px;
  }
  .shotlog-m-title {
    font: var(--text-m-ad-kr-18);
    color: #ffffff;
    margin: 0;
    line-height: 1.4;
    letter-spacing: -0.3px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* 설명 줄 — 크레이지로그 목록 카드(.m-article-card-desc)와 동일 */
  .shotlog-m-desc {
    font: var(--text-m-script-14B);
    color: rgba(255, 255, 255, 0.70);
    margin: 0;
    line-height: 1.5;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  @media (min-width: 641px) {
    .shotlog-m-bg, .shotlog-m-overlay, .shotlog-m-content { display: none; }
  }
  /* PC 좌측 보라 바 */
  .shotlog-purple-bar {
    display: none;
    width: 15px;
    background: var(--cs-purple);
    flex-shrink: 0;
    align-self: stretch;
  }
  @media (min-width: 641px) {
    .shotlog-purple-bar { display: block; }
  }
  /* PC 우측 이미지 */
  .shotlog-img-pc {
    display: none;
    height: 150px;
    width: 300px;
    flex-shrink: 0;
    position: relative;
    overflow: hidden;
    border-radius: 0 30px 30px 0;
  }
  @media (min-width: 641px) {
    .shotlog-img-pc { display: block; }
  }
  .shotlog-img-tag {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .shotlog-writing {
    display: none;   /* 모바일은 .shotlog-m-content가 텍스트 담당 — PC에서만 표시 */
    padding: 16px 20px;
    flex-direction: column;
    gap: 6px;
    flex: 1;
    min-width: 0;
    justify-content: center;
  }
  @media (min-width: 641px) {
    .shotlog-writing { display: flex; padding: 20px 30px; }
  }
  .shotlog-post-title {
    font: var(--text-pc-title-18);
    color: var(--cs-text-dark);
    margin: 0;
    line-height: 1.6;
  }
  .shotlog-post-meta {
    font: var(--text-m-script-12);
    color: var(--cs-text-mid);
    margin: 0;
  }

  /* ── Gradient bar (PC only) */
  .gradient-bar {
    display: none;
  }
  @media (min-width: 641px) {
    .gradient-bar {
      display: block;
      height: 10px;
      border-radius: 10px;
      background: linear-gradient(to right, #ff3535, #3b2f8a 41%);
      margin-top: var(--layout-section-gap);
      width: 100%;
    }
  }

  /* ── Popular items */
  .popular-section {
    padding: 50px 0 100px;
    background: var(--cs-lilac);
  }
  .popular-inner {
    max-width: var(--layout-pc-max);
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .popular-head {
    padding: 20px var(--layout-mob-pad);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  @media (min-width: 641px) {
    .popular-head { padding: 20px var(--layout-pc-pad); }
  }
  .popular-title {
    font: var(--text-pc-menu-en-20);
    color: var(--cs-text);
    margin: 0;
  }
  .popular-sub {
    font: var(--text-m-script-14);
    color: var(--cs-text-dark);
    margin: 0;
  }
  .popular-scroll {
    display: flex;
    gap: 20px;
    overflow-x: auto;
    overflow-y: hidden;
    padding: 0 var(--layout-mob-pad) 10px;
    -webkit-overflow-scrolling: touch;
    scrollbar-width: none;
  }
  .popular-scroll::-webkit-scrollbar { display: none; }
  @media (min-width: 641px) {
    .popular-scroll { padding: 0 var(--layout-pc-pad) 10px; }
  }
  /* .popular-card* 인라인 카드 CSS 제거(front-uiux.md §14-4) — ProductDPCard 표준 컴포넌트로 대체 */
  /* 최신 등록 상품 카드 크기(모바일 139px / PC 232px·반경)는 ProductDPCard 의 scroll-m 변형이 담당(기존 부모 :global 오버라이드 이식, 2026-11-05) */

  /* ── Reviews */
  .review-section {
    padding: var(--layout-section-gap) var(--layout-mob-pad);
  }
  @media (min-width: 641px) {
    .review-section { padding: var(--layout-section-gap) var(--layout-pc-pad); }
  }
  .review-inner {
    max-width: var(--layout-pc-max);
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .review-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 20px 0 40px;
  }
  .review-title {
    font: var(--text-m-menu-en-24);
    color: var(--cs-text);
  }
  @media (min-width: 641px) { .review-title { font: var(--text-pc-menu-en-20); } }
  .review-count {
    font: var(--text-m-script-14B);
    color: var(--cs-text-light);
  }
  /* 후기 목록 — 크레이지로그 댓글 카드와 동일 스타일(2026-09-29): purple-10 배경 단일 카드·구분선 없음,
     반경 = 지침 card 중(모바일 20px / PC 30px), 카드 사이 간격 모바일 15px / PC 16px */
  .review-list {
    display: flex;
    flex-direction: column;
    gap: 15px;
  }
  .review-card {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 14px 20px;
    background: color-mix(in srgb, var(--cs-purple-op10) 50%, transparent);   /* purple-10 알파 50% (크레이지로그 댓글 카드와 동일) */
    border-radius: 20px;
  }
  .review-meta-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .review-author {
    font-size: 12px;
    font-weight: 700;
    color: var(--cs-purple);
  }
  .review-date {
    font-size: 11px;
    color: var(--cs-text-light);
  }
  .review-card-title {
    font: var(--text-m-body-16L);
    color: var(--cs-text);
    margin: 0;
  }
  .review-body {
    font: var(--text-m-script-14);
    color: var(--cs-text-dark);
    margin: 0;
    line-height: 1.7;
    white-space: pre-wrap;
    word-break: break-word;
  }
  @media (min-width: 641px) {
    .review-list { gap: 16px; }
    .review-card { padding: 16px 24px; border-radius: var(--radius-xl); }
  }
  .review-form {
    display: flex;
    align-items: center;
    justify-content: space-between;
    background: var(--cs-white);
    height: 70px;
    border-radius: var(--radius-xl);
    padding: 0 16px 0 24px;
    margin-top: 8px;
  }
  .review-send-btn {
    width: 35px;
    height: 35px;
    min-width: 44px;
    min-height: 44px;
    border-radius: 30px;
    background: var(--cs-lilac);
    border: none;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
  }

  /* ── Options accordion */
  .options-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 4px 0;
  }
  .options-header--disabled {
    opacity: 0.45;
  }
  /* 2026-09-06: 아코디언 펼침/접힘 토글 대상을 헤더 전체에서 이 버튼(배지)로 이동
     (Stephen 지시) — 쉐브론 아이콘은 제거, 배지 자체가 유일한 토글 컨트롤 */
  .options-more-btn {
    display: flex;
    align-items: center;
    cursor: pointer;
    user-select: none;
  }
  .options-more-btn:focus-visible { outline: 2px solid var(--cs-purple); outline-offset: 2px; border-radius: 50%; }
  .options-header--disabled .options-more-btn { cursor: default; }
  /* 2026-09-06: Stephen 지적 — "더보기" 텍스트 대신 원형 배경 안에 옵션 개수를 숫자로
     표현. 그레이 중간~짙은 배경(--cs-text-dark) + 화이트 폰트(--cs-white), 폰트
     --text-m-script-14B/--text-pc-body-14(14px Bold). 크기(가로세로): 1.5배 확대
     (모바일 20px→30px, PC 30px→45px, 2026-09-06 최종) */
  /* 2026-09-06: 배경을 한 단계 더 옅은 그레이로 조정(Stephen 지적) — --cs-text-dark
     (#444444) → --cs-text-mid(#666666, 프로젝트 3단계 그레이 중 중간값). 화이트 폰트
     대비 약 5.7:1로 WCAG AA(4.5:1) 유지 — 후속12에서 반려된 --cs-surface-gray(#f6f6f6,
     거의 흰색이라 흰 폰트와 대비가 사라짐) 재시도가 아니라 그보다 한 단계만 옅게 조정. */
  .options-count-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 30px;
    height: 30px;
    border-radius: 50%;
    background: var(--cs-text-mid);
    color: var(--cs-white);
    font: var(--text-m-script-14B);
  }
  @media (min-width: 641px) {
    .options-count-badge {
      width: 45px;
      height: 45px;
      font: var(--text-pc-body-14);
    }
  }

  /* ── Q&A */
  .qa-section {
    background: var(--cs-lilac);
    border-radius: 30px 30px 0 0;
    padding: 50px var(--layout-mob-pad) 100px;
  }
  @media (min-width: 641px) {
    .qa-section {
      border-radius: 0;
      padding: 80px var(--layout-pc-pad);
    }
  }
  .qa-inner {
    max-width: var(--layout-pc-max);
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 20px;
  }
  .qa-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .qa-title-wrap { display: flex; flex-direction: column; gap: 4px; }
  .qa-title {
    font: var(--text-m-title-21);
    color: var(--cs-text);
    margin: 0;
  }
  .qa-sub {
    font: var(--text-m-script-12);
    color: var(--cs-text-mid);
    margin: 0;
  }
  .qa-icon {
    width: 70px;
    height: 70px;
    border-radius: var(--radius-xl);
    background: var(--cs-red-badge);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .qa-form {
    display: flex;
    align-items: center;
    justify-content: space-between;
    background: var(--cs-white);
    height: 70px;
    border-radius: var(--radius-xl);
    padding: 0 16px 0 24px;
  }
  .review-input {
    flex: 1;
    min-width: 0;
    background: none;
    border: none;
    outline: none;
    font: var(--text-m-script-14);
    color: var(--cs-text);
    cursor: text;
  }
  .review-input::placeholder {
    color: var(--cs-text-placeholder);
    opacity: 0.6;
  }
  .review-empty {
    font: var(--text-m-script-14);
    color: var(--cs-text-light);
    text-align: center;
    padding: 20px 0;
    margin: 0;
  }

  .qa-input {
    flex: 1;
    min-width: 0;
    background: none;
    border: none;
    outline: none;
    font: var(--text-m-script-14);
    color: var(--cs-text);
    cursor: text;
  }
  .qa-input::placeholder {
    color: var(--cs-text-placeholder);
    opacity: 0.6;
  }
  .qa-send-btn {
    width: 35px;
    height: 35px;
    min-width: 44px;
    min-height: 44px;
    border-radius: 30px;
    background: var(--cs-lilac);
    border: none;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
  }

</style>
