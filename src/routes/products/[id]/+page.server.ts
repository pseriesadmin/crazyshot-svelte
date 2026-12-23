import { dev } from '$app/environment';
import { loadProductBadgeMap } from '$lib/server/productBadges';
import { readDetailBanner } from '$lib/server/productDetailBanner';
import { pickDetailBanner } from '$lib/utils/productDetailBanner';
import { loadCardKeywordMap } from '$lib/server/productCardKeywords';
import { loadOptionBundleComponents } from '$lib/server/products/optionBundleComponents';
import { error } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { getSupabaseUrl } from '$lib/env/supabasePublic';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getCategoryGroups, joinDisplayCategories, type CatSettingsItem, type DisplayCategory } from '$lib/server/productCategorySettings';
import { getWishedProductIds } from '$lib/server/getWishedProductIds';
import { sanitizeContentBlocks } from '$lib/server/sanitizeContentHtml';
import { pickCrazylogThumbnail } from '$lib/utils/crazylogThumbnail';
import {
	CANON_EOS_R5_FIXTURE,
	isLegacyNumericId,
	isUuid,
	mapLegacyProductIdToUuid,
	type ProductDetailRow,
} from '$lib/fixtures/productDetailFixtures';
import type { Database, ProductOptionLinkRow } from '$lib/types/database';
import type { PageServerLoad } from './$types';

type ProductRow = Database['public']['Tables']['products']['Row'] & Record<string, unknown>;

async function attachPrices(
	supabase: SupabaseClient<Database>,
	product: ProductRow,
): Promise<ProductDetailRow> {
	const { data: rules, error: rulesError } = await supabase
		.from('price_rules')
		.select('duration_type, price, deposit_amount')
		.eq('product_id', product.id)
		.eq('is_active', true)
		.is('deleted_at', null)
		.in('duration_type', ['12h', '24h']);

	if (rulesError) {
		console.error('[products/[id]] price_rules error:', rulesError.message);
	}

	const ruleArr = (rules ?? []) as { duration_type: string; price: number | string; deposit_amount: number | null }[];
	const rule24h = ruleArr.find((r) => r.duration_type === '24h');
	const rule12h = ruleArr.find((r) => r.duration_type === '12h');

	// 2026-09-09: CMS 가격정책(price_rules)이 항상 우선 — price_rules 24h 행이 있으면
	// 그 값을 쓰고, 아예 없는 상품(price_rules 미설정 레거시)만 옛 base_price_daily로
	// 폴백한다. 과거엔 반대(legacy > 0이면 무조건 legacy 우선)였는데, CMS에서 가격을
	// 수정해도 legacy 값이 남아있는 상품(예: Sony FX6-12)은 화면에 영원히 반영되지
	// 않는 결함이었음(Stephen 발견·확정).
	const legacyDaily = product.base_price_daily;
	const legacyNum = legacyDaily != null && legacyDaily !== '' ? Number(legacyDaily) : 0;
	const base_price_daily =
		rule24h?.price != null
			? Number(rule24h.price)
			: legacyNum;

	return {
		...product,
		base_price_daily,
		base_price_12h: rule12h?.price != null ? Number(rule12h.price) : null,
		deposit_amount: rule24h?.deposit_amount != null ? Number(rule24h.deposit_amount) : null,
	};
}

function devFallbackForLegacyNine(rawId: string): { product: ProductDetailRow; productId: string; categoryLabel: string | null; wishedIds: string[]; isLoggedIn: boolean; detailBanner: null } | null {
	if (!dev || rawId !== '9') return null;
	return {
		detailBanner: null,
		product: CANON_EOS_R5_FIXTURE,
		productId: '9',
		categoryLabel: null,
		wishedIds: [],
		isLoggedIn: false,
	};
}

export const load: PageServerLoad = async ({ params, locals }) => {
	const rawId = params.id;
	const { session } = await locals.safeGetSession();

	// 삭제(soft delete)된 상품은 접근 규칙(RLS)에만 맡기지 않고 직접 거른다 — CMS 관리자 세션은 RLS가 삭제된 행까지
	// 허용해, 삭제된 옛 상품이 같은 주소(slug)를 남겨 두면 "한 줄만 기대"하는 아래 조회가 두 줄을 만나 503이 났다(2026-10-08).
	let query = locals.supabase.from('products').select('*').is('parent_product_id', null).is('deleted_at', null);

	if (isLegacyNumericId(rawId)) {
		// crazyshot-stage / 실서비스형 — 숫자 id (예: 9)
		query = query.eq('id', Number(rawId));
	} else if (isUuid(rawId)) {
		query = query.eq('id', rawId);
	} else {
		const mappedUuid = mapLegacyProductIdToUuid(rawId);
		if (mappedUuid) {
			query = query.eq('id', mappedUuid);
		} else {
			query = query.eq('slug', rawId);
		}
	}

	const { data: product, error: fetchError } = await query.maybeSingle();

	if (fetchError) {
		console.error('[products/[id]] Supabase error:', fetchError.message);
		const fallback = devFallbackForLegacyNine(rawId);
		if (fallback) return fallback;
		// 타입 불일치(숫자 ID → UUID 컬럼) 또는 존재하지 않는 레거시 ID → 404
		if (fetchError.code === '22P02' || isLegacyNumericId(rawId)) {
			error(404, '상품을 찾을 수 없습니다.');
		}
		error(503, '일시적으로 상품 정보를 불러올 수 없습니다. Supabase 연결을 확인해 주세요.');
	}

	if (!product) {
		const fallback = devFallbackForLegacyNine(rawId);
		if (fallback) return fallback;
		error(404, '상품을 찾을 수 없습니다.');
	}

	const row = product as ProductRow;
	// 상품설명(content_blocks)은 {@html}로 출력되므로 고객 화면으로 내려보내기 전에 정화(저장값은 그대로) — sanitizeContentHtml.ts
	const enrichedRaw = await attachPrices(locals.supabase, row);
	const enriched = { ...enrichedRaw, content_blocks: sanitizeContentBlocks(row.content_blocks) } as typeof enrichedRaw;

	// 대여정책 — allowed_period_ids / allowed_method_ids (products 행에 저장된 ID 배열)
	const periodIds = ((row as unknown as Record<string, unknown>).allowed_period_ids as string[] | null) ?? [];
	const methodIds = ((row as unknown as Record<string, unknown>).allowed_method_ids as string[] | null) ?? [];

	type RentalOption = { id: string; name: string };
	type RentalMethodOption = { id: string; name: string; method_key: string | null; is_delivery_type?: boolean | null; deadline_time?: string | null };
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const anyClient = locals.supabase as any;
	const [periodsRes, methodsRes, shippingSettingsRes] = await Promise.all([
		periodIds.length > 0
			? anyClient.from('rental_period_options').select('id, name').in('id', periodIds).eq('is_active', true)
			: Promise.resolve({ data: [] }),
		methodIds.length > 0
			? anyClient.from('rental_method_options').select('id, name, method_key, is_delivery_type, deadline_time').in('id', methodIds).eq('is_active', true)
			: Promise.resolve({ data: [] }),
		anyClient
			.from('rental_shipping_settings')
			.select('enable_round_trip, round_trip_fee, enable_delivery, delivery_fee, enable_return, return_fee, shipping_guide')
			.limit(1)
			.single(),
	]);
	const rentalPeriods: RentalOption[] = (periodsRes.data ?? []) as RentalOption[];
	const rentalMethods: RentalMethodOption[] = (methodsRes.data ?? []) as RentalMethodOption[];

	// 배송정책 — 상품별 ON 여부 × 전역 설정 교차
	type ShippingPolicyItem = { label: string; fee: number };
	type ShippingPolicy = { items: ShippingPolicyItem[]; guide: string } | null;
	let shippingPolicy: ShippingPolicy = null;
	const ss = shippingSettingsRes.data as {
		enable_round_trip: boolean; round_trip_fee: number | null;
		enable_delivery: boolean; delivery_fee: number | null;
		enable_return: boolean; return_fee: number | null;
		shipping_guide: string;
	} | null;
	if (shippingSettingsRes.error) {
		console.error('[products/[id]] rental_shipping_settings error:', shippingSettingsRes.error.message);
	}
	if (ss) {
		const pr = row as unknown as Record<string, unknown>;
		const items: ShippingPolicyItem[] = [];
		// [E-1] Boolean() 캐스트 — DB 컬럼 타입(bool/int/string) 무관하게 truthy 판단
		if (ss.enable_round_trip && Boolean(pr['shipping_round_trip']))
			items.push({ label: '왕복 요금', fee: ss.round_trip_fee ?? 0 });
		if (ss.enable_delivery && Boolean(pr['shipping_delivery']))
			items.push({ label: '배송요금', fee: ss.delivery_fee ?? 0 });
		if (ss.enable_return && Boolean(pr['shipping_return']))
			items.push({ label: '반송요금', fee: ss.return_fee ?? 0 });
		if (items.length > 0 || ss.shipping_guide) {
			shippingPolicy = { items, guide: ss.shipping_guide ?? '' };
		}
	}

	// 옵션상품 링크 조회 (RPC 없으면 빈 배열 fallback)
	let optionLinks: ProductOptionLinkRow[] = [];
	type RpcFn = (name: string, args: Record<string, unknown>) => ReturnType<typeof locals.supabase.rpc>;
	if (isUuid(String(row.id))) {
		// get_product_option_links is not yet registered in Database type; cast through unknown
		const { data: links, error: linksError } = await (locals.supabase.rpc as unknown as RpcFn)(
			'get_product_option_links',
			{ p_product_id: String(row.id) },
		);
		if (!linksError) {
			optionLinks = (links ?? []) as ProductOptionLinkRow[];
		}
	}

	// 결합상품 링크 조회 (Phase 1 — Migration #544)
	let bundleLinks: import('$lib/types/database').ProductBundleLinkRow[] = [];
	if (isUuid(String(row.id))) {
		const { data: bLinks, error: bLinksError } = await (locals.supabase.rpc as unknown as RpcFn)(
			'get_product_bundle_links',
			{ p_product_id: String(row.id) },
		);
		if (!bLinksError) {
			bundleLinks = (bLinks ?? []) as import('$lib/types/database').ProductBundleLinkRow[];
		}
		// 결합상품 카드의 '상품 카피' — RPC(#544)는 product_caption을 반환하지 않아 별도 조회(마이그레이션 없이)
		if (bundleLinks.length > 0) {
			const { data: capRows } = await locals.supabase
				.from('products')
				.select('id, product_caption')
				.in('id', bundleLinks.map((b) => b.bundle_product_id));
			const capMap = new Map<string, string | null>(
				((capRows ?? []) as Array<{ id: string; product_caption: string | null }>).map((r) => [r.id, r.product_caption]),
			);
			bundleLinks = bundleLinks.map((b) => ({ ...b, product_caption: capMap.get(b.bundle_product_id) ?? null }));
		}
	}

	// 옵션상품 12H 요금(2026-09-05) — get_product_option_links RPC가 price_24h만 반환해
	// 옵션 카드에 12H 가격이 통째로 누락돼 있던 결함 수정. 장바구니(cart/+page.server.ts
	// optionPrice12hMap)와 동일하게 price_rules를 별도 조회해 병합 — RPC/스키마 변경 없음.
	if (optionLinks.length > 0) {
		const optionProductIds = optionLinks.map((l) => l.option_product_id);
		const { data: opt12hRules } = await locals.supabase
			.from('price_rules')
			.select('product_id, price')
			.in('product_id', optionProductIds)
			.eq('duration_type', '12h')
			.eq('is_active', true)
			.is('deleted_at', null);
		const price12hMap = new Map<string, number>();
		for (const r of (opt12hRules ?? []) as Array<{ product_id: string; price: number }>) {
			price12hMap.set(r.product_id, r.price);
		}
		// 판매전용 옵션(2026-10-01, Migration 611): 대여요금 대신 자체 판매금액(수량만큼, 정액)을 옵션 단가로 노출 —
		// set_reservation_options가 같은 값(sale_price)으로 서버에서 강제하므로 화면·결제 금액이 일치한다.
		const { data: optSaleRows } = await locals.supabase
			.from('products')
			.select('id, sale_only, sale_price')
			.in('id', optionProductIds);
		const optSaleMap = new Map<string, number>();
		for (const r of (optSaleRows ?? []) as Array<{ id: string; sale_only: boolean | null; sale_price: number | null }>) {
			if (r.sale_only) optSaleMap.set(r.id, Number(r.sale_price ?? 0));
		}
		optionLinks = optionLinks.map((l) => {
			const sale = optSaleMap.get(l.option_product_id);
			return sale != null
				? { ...l, price_24h: sale, price_12h: null }
				: { ...l, price_12h: price12hMap.get(l.option_product_id) ?? null };
		});
	}

	// 가용 재고 수 — 메인 상품 + 옵션 상품 전부 배치 조회(N+1 방지, Migration 421)
	// "등록된 총 수량 - 점유되지 않은 실제 가용 재고" 반영(2026-09-02 Stephen GATE B 승인).
	// 날짜 무관 — 현재 시점에 비종결 상태(hold/confirmed/shipped/in_use/return_requested)
	// 예약이 걸려있지 않은 자식 수만 계산한다(Stephen 확정 — 정밀한 기간별 재계산은 하지 않음).
	const availableStock: Record<string, number> = {};
	{
		// 결합상품 id도 함께 조회 — 메인(패키지) 가용은 RPC가 이미 min(패키지, 각 결합상품)으로 계산하고,
		// 화면은 결합상품 쪽 재고 부족 여부만 별도로 알아 안내 문구를 구분한다(Phase 2 P2-4).
		const stockProductIds = [
			String(row.id),
			...optionLinks.map((l) => l.option_product_id),
			...bundleLinks.map((b) => b.bundle_product_id),
		];
		const { data: stockRows, error: stockError } = await (locals.supabase.rpc as unknown as RpcFn)(
			'get_available_stock_counts',
			{ p_product_ids: stockProductIds },
		);
		if (stockError) {
			console.error('[products/[id]] get_available_stock_counts 실패:', (stockError as { message?: string }).message);
		} else {
			for (const r of (stockRows ?? []) as Array<{ product_id: string; available_count: number }>) {
				availableStock[r.product_id] = r.available_count;
			}
		}
	}

	// 상품 후기 목록 로드
	type ReviewItem = { id: string; author_name: string; title: string; content: string; created_at: string; isMine?: boolean };
	let reviews: ReviewItem[] = [];
	if (isUuid(String(row.id))) {
		const { data: reviewData, error: reviewError } = await (locals.supabase.rpc as unknown as RpcFn)(
			'get_product_reviews',
			{ p_product_id: String(row.id) },
		);
		if (reviewError) {
			console.error('[products/[id]] get_product_reviews 실패:', (reviewError as { message?: string }).message);
		}
		reviews = (reviewData ?? []) as ReviewItem[];
		// 본인 후기 표시(삭제 버튼 노출용) — user_id 자체는 클라이언트로 내려보내지 않는다.
		// get_product_reviews RPC는 user_id를 돌려주지 않으므로, 본인 소유 id만 별도 조회해 대조한다.
		if (session?.user.id && reviews.length > 0) {
			const { data: mine } = await locals.supabase
				.from('product_reviews')
				.select('id')
				.eq('user_id', session.user.id)
				.in('id', reviews.map((r) => r.id));
			const mineIds = new Set(((mine ?? []) as { id: string }[]).map((r) => r.id));
			reviews = reviews.map((r) => ({ ...r, isMine: mineIds.has(r.id) }));
		}
	}

	// Shotlog: 최신 공개 게시글 5개
	type ShotlogItem = { id: string; title: string; author: string; img: string | null; desc: string | null; createdAt: string };
	const { data: rawPosts } = await locals.supabase
		.from('user_posts')
		.select('id, title, log_type, content_blocks, thumbnail_url, created_at, user_id')
		.eq('status', 'published')
		.eq('is_public', true)
		.order('created_at', { ascending: false })
		.limit(5);

	const postRows = (rawPosts ?? []) as Array<{ id: string; title: string; log_type: string | null; content_blocks: unknown; thumbnail_url: string | null; created_at: string; user_id: string }>;
	const postUserIds = [...new Set(postRows.map((p) => p.user_id).filter(Boolean))];
	const authorMap: Record<string, string> = {};
	if (postUserIds.length > 0) {
		const { data: profiles } = await locals.supabase
			.from('user_profiles')
			.select('id, full_name')
			.in('id', postUserIds);
		for (const profile of (profiles ?? []) as Array<{ id: string; full_name: string | null }>) {
			if (profile.id) authorMap[profile.id] = profile.full_name ?? '익명';
		}
	}

	// 크레이지로그 목록 카드의 설명 줄과 동일 규칙: 첫 텍스트 블록의 HTML 태그 제거 후 120자
	function extractFirstText(blocks: unknown): string {
		if (!Array.isArray(blocks)) return '';
		for (const b of blocks as Array<Record<string, unknown>>) {
			if (b.type === 'text' && typeof b.html === 'string') {
				return b.html.replace(/<[^>]*>/g, '').trim().slice(0, 120);
			}
		}
		return '';
	}

	const shotlogs: ShotlogItem[] = postRows.map((p) => ({
		id:        p.id,
		title:     p.title,
		author:    authorMap[p.user_id] ?? '익명',
		img:       pickCrazylogThumbnail(p.thumbnail_url, p.content_blocks),
		desc:      extractFirstText(p.content_blocks) || null,
		createdAt: p.created_at,
	}));

	// 많이 본 상품: 같은 카테고리 최신 5개 (현재 상품 제외)
	type PopularItem = { id: string; name: string; slug: string | null; imageUrl: string | null; price24h: number; category: string | null; isSaleOnly: boolean; salePrice: number | null; priceMode: string | null };
	let popularProducts: PopularItem[] = [];
	if (row.category) {
		const { data: popRaw } = await locals.supabase
			.from('products')
			.select('id, name, slug, image_urls, base_price_daily, sale_only, sale_price, price_display_mode')
			.eq('category', row.category as string)
			.eq('is_active', true)
			.is('deleted_at', null)
			.is('parent_product_id', null)
			.neq('id', String(row.id))
			.order('created_at', { ascending: false })
			.limit(5);

		const popRows = (popRaw ?? []) as Array<{ id: string; name: string; slug: string | null; image_urls: string[]; base_price_daily: number; sale_only: boolean | null; sale_price: number | null; price_display_mode?: string | null }>;

		// 2026-09-09: price_rules 24h가 있으면 항상 우선(CMS 값), 없는 상품만 legacy 폴백
		// (attachPrices()와 동일한 우선순위 수정 — 동일 버그 패턴)
		const popIds = popRows.map((p) => p.id);
		const pop24hMap: Record<string, number> = {};
		if (popIds.length > 0) {
			const { data: popRules } = await locals.supabase
				.from('price_rules')
				.select('product_id, price')
				.in('product_id', popIds)
				.eq('duration_type', '24h')
				.eq('is_active', true)
				.is('deleted_at', null);
			for (const r of (popRules ?? []) as Array<{ product_id: string; price: number }>) {
				pop24hMap[r.product_id] = Number(r.price);
			}
		}

		popularProducts = popRows.map((p) => {
			const legacy = p.base_price_daily ?? 0;
			const rule24h = pop24hMap[p.id];
			return {
				id:       p.id,
				name:     p.name,
				slug:     p.slug,
				imageUrl: p.image_urls?.[0] ?? null,
				price24h: rule24h != null ? rule24h : legacy,
				category: row.category as string,
				isSaleOnly: Boolean(p.sale_only),
				salePrice: p.sale_price != null ? Number(p.sale_price) : null,
				priceMode: p.price_display_mode ?? null,
			};
		});
	}

	// 이 상품이 이미 내 장바구니에 담겨 있는지(2026-10-11) — 담김 상태가 화면 이탈·재진입 후에도 유지되게 한다.
	// 장바구니 정의는 /cart와 같다: 내 hold·draft 예약 중 주문(order_items)에 아직 연결되지 않은 건. 예약의 product_id는 재고 유닛(자식)일 수 있어 부모 기준으로 비교한다.
	let inCart = false;
	let cartReservationIds: number[] = [];
	if (session?.user.id) {
		try {
			// 조회 중 하나라도 오류면 "담김 아님"으로 안전 처리한다 — 잘못된 판정으로 제출된 예약이 자동 취소 대상에 들어가는 것을 막는다(sp3-qa M1)
			const { data: cartRows, error: cartErr } = await locals.supabase
				.from('rental_reservations')
				.select('id, product_id')
				.eq('user_id', session.user.id)
				.in('status', ['hold', 'draft']);
			if (cartErr) throw cartErr;
			const rsvs = (cartRows ?? []) as Array<{ id: number | string; product_id: string | null }>;
			if (rsvs.length > 0) {
				const { data: linked, error: linkedErr } = await locals.supabase
					.from('order_items')
					.select('reservation_id')
					.in('reservation_id', rsvs.map((r) => r.id));
				if (linkedErr) throw linkedErr;
				const submitted = new Set(((linked ?? []) as Array<{ reservation_id: number | string }>).map((l) => String(l.reservation_id)));
				const pending = rsvs.filter((r) => !submitted.has(String(r.id)));
				const productIds = [...new Set(pending.map((r) => r.product_id).filter((id): id is string => id != null))];
				if (productIds.length > 0) {
					const { data: prodRows, error: prodErr } = await locals.supabase
						.from('products')
						.select('id, parent_product_id')
						.in('id', productIds);
					if (prodErr) throw prodErr;
					const thisParentId = String((row as { parent_product_id?: string | null }).parent_product_id ?? row.id);
					const parentOf = new Map(((prodRows ?? []) as Array<{ id: string; parent_product_id: string | null }>)
						.map((p) => [String(p.id), String(p.parent_product_id ?? p.id)]));
					// 이 상품이 담긴 예약 id들 — 상품상세에서 옵션·수량을 바꿔 "다시 담기(리셋)"할 때 기존 건을 지우는 데 쓴다
					cartReservationIds = pending
						.filter((r) => r.product_id != null && parentOf.get(String(r.product_id)) === thisParentId)
						.map((r) => Number(r.id));
					inCart = cartReservationIds.length > 0;
				}
			}
		} catch (err) {
			inCart = false;
			cartReservationIds = [];
			console.error('[products/[id]] 장바구니 담김 여부 조회 실패:', err);
		}
	}

	const wishedIds = await getWishedProductIds(locals.supabase, session?.user.id, [String(row.id), ...popularProducts.map((p) => p.id)]);

	// BUG-FIX(2026-08-10): 상품상세 상단(ProductHero)의 카테고리 라벨이 하드코딩 영문 맵
	// (CATEGORY_MAP)에 의존하고 있었음 — 백오피스(code_mapping_groups) 값으로 통일. RLS가
	// is_cms_user()라 일반 고객은 anon key로 못 읽으므로 이 조회에 한해 service_role 사용
	// (RLS 정책 자체는 무변경, /cms/products·`/products` 목록 페이지와 동일 패턴).
	// Stephen 확정: code_mapping_groups가 유일한 정본 — "그룹명"(name)이 곧 노출 라벨,
	// product_category_codes는 무관한 별개 코드체계라 관여시키지 않는다.
	let categoryLabel: string | null = null;
	if (row.category) {
		const admin = createClient(getSupabaseUrl(), env.SUPABASE_SERVICE_ROLE_KEY ?? '');
		const { data: groupRow } = await admin
			.from('code_mapping_groups')
			.select('name')
			.eq('default_category', row.category as string)
			.eq('is_active', true)
			.maybeSingle();
		categoryLabel = (groupRow as { name?: string } | null)?.name ?? null;
	}

	// ProductHero 카테고리 메뉴 — /products "카테고리 설정"과 동일 정본 재사용(공유 헬퍼).
	// 상품상세 화면 자체는 이 상품의 category와 무관하게 항상 전체 메뉴를 보여준다(전체목록
	// 이동용 내비게이션이므로 /products의 카테고리 탭과 동일한 목록이어야 함).
	let categories: DisplayCategory[] = [];
	{
		const { data: pageSettingsRaw, error: pageSettingsErr } = await locals.supabase.rpc('get_product_page_settings');
		if (pageSettingsErr) {
			console.error('[products/[id]] get_product_page_settings 실패:', pageSettingsErr.message);
		}
		const pageSettings = (pageSettingsRaw as unknown as Record<string, unknown>) ?? {};
		const catSettings = (pageSettings['product_page_categories'] as { items: CatSettingsItem[] }) ?? { items: [] };
		if (catSettings.items.length > 0) {
			const groups = await getCategoryGroups();
			categories = joinDisplayCategories(catSettings.items, groups);
		}
	}

	// 대표 이미지·최신 등록 카드 배지(CMS 프로모션 '배지') — 화면의 상품 id 묶음으로 1회 조회
	const productBadges = await loadProductBadgeMap(locals.supabase, [String(row.id), ...popularProducts.map((p) => p.id)]);
	const productCardKeywords = await loadCardKeywordMap(locals.supabase, [String(row.id), ...popularProducts.map((p) => p.id)]);

	// 상품상세 배너(CMS 프로모션 '홍보/슬롯 현황') — 조회 실패는 배너 없이 화면을 보여준다
	const detailBannerSettings = await readDetailBanner().catch(() => null);

	return {
		detailBanner: detailBannerSettings ? pickDetailBanner(detailBannerSettings) : null,
		product: enriched,
		productId: String(row.id),
		productBadges,
		productCardKeywords,
		optionLinks,
		optionBundleComponents: await loadOptionBundleComponents(optionLinks.map((l) => l.option_product_id)),
		bundleLinks,
		availableStock,
		session,
		reviews,
		depositAmount: enriched.deposit_amount,
		rentalPeriods,
		rentalMethods,
		shippingPolicy,
		shotlogs,
		popularProducts,
		wishedIds,
		isLoggedIn: !!session?.user.id,
		inCart,
		cartReservationIds,
		categoryLabel,
		categories,
	};
};
