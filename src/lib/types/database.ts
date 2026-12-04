/**
 * Crazyshot Database TypeScript Types
 * Schema Version: v5.46
 * Date: 2026-05-29
 *
 * Comprehensive type definitions for all 24+ tables, enums, and RPC functions.
 * Mirrors PostgreSQL schema exactly — used for Supabase client type safety.
 *
 * Modules:
 *   M1 - Products (products, assets, price_rules, product_options, pickup_points, cart_items)
 *   M2 - Reservations (rental_reservations)
 *   M3 - Orders & Payments (orders, order_items, payment_transactions)
 *   M4 - Membership (user_profiles, subscriptions, coupons, user_coupons, deposit_holds, credit_score_audit)
 *   M5 - Shipment & Inspection (shipments, asset_inspections, contracts)
 *   Support (notification_tokens, notification_logs, cs_posts, cs_inquiries, public_holidays, late_fees, foreign_users)
 */

// =============================================================================
// ★ ENUM TYPES
// =============================================================================

export type ProductCategoryEnum =
  | 'camera' | 'lens' | 'camcorder' | 'action_cam' | 'drone'
  | 'lighting' | 'audio' | 'accessory' | 'package';

export type AssetStatusEnum =
  | 'available' | 'rented' | 'hold' | 'maintenance' | 'retired' | 'inspection';

export type DurationTypeEnum = '12h' | '24h' | 'purchase' | 'monthly';

// rental_reservations_status_check CHECK 제약조건 기준 (2026-08-05 stage 실측)
export type ReservationStatusEnum =
  | 'draft' | 'pending' | 'hold' | 'confirmed' | 'active'
  | 'shipped' | 'in_use' | 'return_requested' | 'returned'
  | 'completed' | 'cancelled' | 'damage_claimed';

export type PaymentStatusEnum =
  | 'pending' | 'completed' | 'failed' | 'refunded' | 'partial_refund';

export type ShipmentMethodEnum =
  | 'crazydelivery' | 'quick' | 'locker' | 'visit' | 'epost' | 'cj' | 'airport';

export type ShipmentStatusEnum =
  | 'preparing' | 'shipped' | 'in_transit' | 'delivered' | 'pickup_ready' | 'failed';

export type MembershipGradeEnum = 'none' | 'easy' | 'pop' | 'crazy' | 'admin';

export type CouponTypeEnum = 'all' | 'first_purchase' | 'student' | 'subscription';

export type OptionTypeEnum = 'accessory' | 'service' | 'bundle';

export type ContractStatusEnum = 'active' | 'completed' | 'cancelled';

export type InspectionTypeEnum = 'pre_rental' | 'post_rental';

export type SubscriptionStatusEnum = 'active' | 'cancelled' | 'expired' | 'paused';

// =============================================================================
// ★ JSON helper
// =============================================================================

export type Json =
  | string | number | boolean | null
  | { [key: string]: Json | undefined }
  | Json[];

// =============================================================================
// ★ M1: PRODUCT MODULE
// =============================================================================

export interface Product {
  id: string;                          // UUID PK
  category: ProductCategoryEnum;
  name: string;                        // VARCHAR(200)
  slug: string;                        // VARCHAR(200) UNIQUE
  brand: string | null;                // VARCHAR(100)
  description: string | null;
  image_urls: string[];                // text[]
  specifications: Json | null;         // JSONB
  is_active: boolean;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export type ProductInsert = Omit<Product, 'id' | 'created_at' | 'updated_at'> & {
  id?: string;
  created_at?: string;
  updated_at?: string;
};
export type ProductUpdate = Partial<ProductInsert>;

// ───────────────────────────────────────────────────────────
export interface Asset {
  id: string;                          // UUID PK
  product_id: string;                  // FK products.id
  asset_code: string;                  // VARCHAR(50) UNIQUE
  serial_number: string | null;
  status: AssetStatusEnum;
  condition_notes: string | null;
  purchase_date: string | null;        // date
  last_maintenance_date: string | null;
  next_maintenance_date: string | null;
  maintenance_interval_days: number;
  is_insured: boolean;
  insurance_provider: string | null;
  insurance_policy_number: string | null;
  warehouse_location: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export type AssetInsert = Omit<Asset, 'id' | 'created_at' | 'updated_at'> & {
  id?: string;
  created_at?: string;
  updated_at?: string;
};
export type AssetUpdate = Partial<AssetInsert>;

// ───────────────────────────────────────────────────────────
export interface PriceRule {
  id: string;                          // UUID PK
  product_id: string;                  // FK products.id
  duration_type: DurationTypeEnum;
  price: number;                       // NUMERIC(10,2)
  deposit_amount: number;              // NUMERIC(10,2)
  late_fee_per_hour: number;
  damage_fee_percentage: number;
  is_active: boolean;
  effective_from: string;              // timestamptz
  effective_to: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export type PriceRuleInsert = Omit<PriceRule, 'id' | 'created_at' | 'updated_at'> & {
  id?: string; created_at?: string; updated_at?: string;
};
export type PriceRuleUpdate = Partial<PriceRuleInsert>;

// ───────────────────────────────────────────────────────────
export interface ProductOption {
  id: string;                          // UUID PK
  product_id: string;                  // FK products.id
  option_type: OptionTypeEnum;
  name: string;
  description: string | null;
  price: number;
  stock_quantity: number;
  is_required: boolean;
  display_order: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export type ProductOptionInsert = Omit<ProductOption, 'id' | 'created_at' | 'updated_at'> & {
  id?: string; created_at?: string; updated_at?: string;
};
export type ProductOptionUpdate = Partial<ProductOptionInsert>;

// ───────────────────────────────────────────────────────────
// 상품 간 옵션 연결 (product_option_links)
export interface ProductOptionLink {
  id: string;
  product_id: string;
  option_product_id: string;
  is_required: boolean;
  min_select_required: boolean;
  delivery_rental_disabled: boolean;
  is_free: boolean;
  qty_follows_main: boolean;
  display_order: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

// get_product_option_links RPC 반환 행
export interface ProductOptionLinkRow {
  link_id: string;
  option_product_id: string;
  option_product_name: string;
  price_24h: number | null;
  price_12h: number | null;
  stock_quantity: number;
  is_required: boolean;
  min_select_required: boolean;
  delivery_rental_disabled: boolean;
  is_free: boolean;
  qty_follows_main: boolean;
  limit_to_main_qty?: boolean;
  single_select?: boolean;
  display_order: number;
  image_url: string | null;
}

export type ProductOptionLinkInsert = Omit<ProductOptionLink, 'id' | 'created_at' | 'updated_at'>;

// ───────────────────────────────────────────────────────────
// 상품 결합 연결 (product_bundle_links) — Phase 1 (Migration #544)
export interface ProductBundleLink {
  id: string;
  product_id: string;
  bundle_product_id: string;
  display_order: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

// get_product_bundle_links RPC 반환 행
export interface ProductBundleLinkRow {
  link_id: string;
  bundle_product_id: string;
  bundle_name: string;
  components: { key: string; value: string }[] | Record<string, string> | null; // 순서 보존 배열(신) / 레거시 객체
  display_order: number;
  image_url: string | null;
  product_caption?: string | null;
}

export type ProductBundleLinkInsert = Omit<ProductBundleLink, 'id' | 'created_at' | 'updated_at'>;

// ───────────────────────────────────────────────────────────
export interface PickupPoint {
  id: string;                          // UUID PK
  name: string;
  location: string;
  address: string;
  phone: string;
  operating_hours: Json | null;        // JSONB
  is_active: boolean;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

// ───────────────────────────────────────────────────────────
export interface CartItem {
  id: string;                          // UUID PK
  user_id: string;                     // FK auth.users.id
  product_id: string;                  // FK products.id
  asset_id: string | null;             // FK assets.id
  duration_type: DurationTypeEnum;
  quantity: number;
  rental_start_date: string;           // date
  rental_end_date: string;             // date
  selected_options: string[];          // UUID[] FK product_options.id
  zone: 1 | 2 | 3 | 4;               // Zone 1~4
  created_at: string;
  updated_at: string;
}

export type CartItemInsert = Omit<CartItem, 'id' | 'created_at' | 'updated_at'> & {
  id?: string; created_at?: string; updated_at?: string;
};
export type CartItemUpdate = Partial<CartItemInsert>;

// =============================================================================
// ★ M2: RENTAL RESERVATION MODULE
// =============================================================================

// Migration 166(reservation_redesign_child_products) 이후 실제 스키마 기준
// (2026-08-05 stage=ezyvffjvuwmtuhpxdjrw / production=vnbpmvxruyciuuaermyh 컬럼 직접 대조)
// ⚠️ deleted_at 컬럼 없음 — soft delete 미지원 테이블. .is('deleted_at', null) 필터 절대 금지.
export interface RentalReservation {
  id: number;                          // BIGINT PK (identity, nextval)
  user_id: string;                     // UUID — FK auth.users.id / user_profiles.id
  product_id: string;                  // UUID — FK products.id (자식/재고단위 상품)
  asset_id: number | null;             // BIGINT — Migration 166 이전 레거시 컬럼, 현재 미사용
  status: ReservationStatusEnum | null;
  start_date: string | null;           // date — draft(날짜 미정 임시예약)는 null 허용
  end_date: string | null;             // date
  rental_days: number | null;
  duration_type: string | null;        // '12h' | '24h' | '1day' | 'monthly'
  reservation_code: string | null;
  pickup_method: ShipmentMethodEnum | null;
  return_method: ShipmentMethodEnum | null;
  pickup_time: string | null;
  return_time: string | null;
  pickup_point_id: string | null;      // UUID FK → pickup_points.id (Migration 452, 2026-09-07 — CS2654 C2 지점옵션)
  return_point_id: string | null;      // UUID FK → pickup_points.id
  notes: string | null;
  courier_code: string | null;
  tracking_number: string | null;
  submitted_at?: string;             // 신청(체크아웃 제출) 시각 — 신청일 정본(Migration 684). created_at은 예약 행 생성(장바구니 담기) 시각
  locker_password: string | null;
  locker_number?: string | null;     // 무인함 번호(Migration 678) — 비밀번호와 함께 저장·안내
  locker_guide_sent_pickup_at: string | null;
  locker_guide_sent_return_at: string | null;
  locker_assign_notice_sent_at?: string | null; // 무인보관함 이용안내(Migration 820) 발송 시각 — 예약당 1회
  payment_confirmed_at: string | null; // 결제 확인 시각 — confirmed 전환 게이팅(계약서명과 AND)에 사용,
                                        // release_reservation_hold() 30분 만료 크론은 이 값을 확인하지 않음(2026-08-21 발견)
  created_at: string;
  updated_at: string;
}

export type RentalReservationInsert = Omit<RentalReservation, 'id' | 'created_at' | 'updated_at'> & {
  id?: number; created_at?: string; updated_at?: string;
};
export type RentalReservationUpdate = Partial<RentalReservationInsert>;

// =============================================================================
// ★ M3: ORDER & PAYMENT MODULE
// 2026-08-21 실제 배포 스키마 기준 전면 수정 — 기존 정의(Order.id UUID·order_number·
// order_reservations N:N 정션테이블·PaymentTransaction.provider_response 등)는 이 모듈이
// 처음 설계될 때의 구상이었을 뿐 실제로 구현되지 않았다. 실제로는 orders.id가 BIGINT,
// order_key(TEXT)가 식별자, order_items(1:N, 상품/수량/단가 라인아이템)가 주문↔예약을
// 연결한다 — order_reservations 테이블 자체가 DB에 존재하지 않음(생성된 적 없음).
// 이 섹션의 이전 정의는 앱 코드 어디에서도 import된 적이 없어(grep 확인) 교체로 인한
// 하위호환 영향 없음.
// =============================================================================

export interface Order {
  id: number;                          // BIGINT PK
  user_id: string;                     // FK auth.users.id
  order_key: string;                   // 표시용 주문코드 (예: ORD-20260820-00001)
  total_amount: number;
  discount_amount: number | null;
  /** 쿠폰 할인액(2026-09-09 신설) — create_reservation_order RPC가 계산·저장, final_amount 산식에 반영됨 */
  coupon_discount_amount: number | null;
  tax_amount: number | null;
  final_amount: number;
  status: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export type OrderInsert = Omit<Order, 'id' | 'created_at' | 'updated_at'> & {
  id?: number; created_at?: string | null; updated_at?: string | null;
};
export type OrderUpdate = Partial<OrderInsert>;

// ───────────────────────────────────────────────────────────
// order_items — 주문 1건 : 예약(상품 라인아이템) N건 (1:N, order_reservations 아님)
export interface OrderItem {
  id: number;                          // BIGINT PK
  order_id: number;                    // FK orders.id
  product_id: string;                  // FK products.id
  reservation_id: number | null;       // FK rental_reservations.id
  quantity: number | null;
  unit_price: number;
  line_total: number;
  created_at: string | null;
}

export type OrderItemInsert = Omit<OrderItem, 'id' | 'created_at'> & {
  id?: number; created_at?: string | null;
};
export type OrderItemUpdate = Partial<OrderItemInsert>;

// ───────────────────────────────────────────────────────────
export interface PaymentTransaction {
  id: string;                          // UUID PK
  order_id: string;                    // FK — 실컬럼 타입 그대로 유지(orders.id는 BIGINT지만
                                        // 이 컬럼 자체는 TEXT로 배포돼 있음, 임의 정정하지 않음)
  reservation_id: number;              // FK rental_reservations.id
  user_id: string;
  payment_key: string;
  idempotency_key: string;             // UNIQUE — TossPayments v2 중복방지
  payment_method: string | null;
  status: string;
  total_amount: number;
  paid_amount: number;
  point_amount: number;
  coupon_discount: number;
  delivery_fee: number | null;
  toss_response: Json | null;          // JSONB — 구 provider_response 필드명 아님
  confirmed_at: string | null;
  cancelled_at: string | null;
  calc_at: string | null;              // 9단계 금액 계산 완료 시각(payment.md 참고)
  created_at: string | null;
  updated_at: string | null;
}

export type PaymentTransactionInsert = Omit<PaymentTransaction, 'id' | 'created_at' | 'updated_at'> & {
  id?: string; created_at?: string | null; updated_at?: string | null;
};
export type PaymentTransactionUpdate = Partial<PaymentTransactionInsert>;

// =============================================================================
// ★ M4: MEMBERSHIP & SUBSCRIPTION MODULE
// =============================================================================

export interface UserProfile {
  id: string;                          // UUID PK
  user_id: string;                     // FK auth.users.id UNIQUE
  email: string;                       // VARCHAR(255)
  phone: string | null;                // VARCHAR(20)
  name: string | null;                 // VARCHAR(100)
  address: Json | null;                // JSONB
  credit_score: number;               // SMALLINT 0–100
  membership_grade: MembershipGradeEnum;
  is_student: boolean;
  student_verified_at: string | null;
  student_doc_url: string | null;
  is_foreign: boolean;
  auth_level: number;                  // SMALLINT 0–3 (외국인 인증단계)
  rental_count: number;
  late_return_count: number;
  damage_count: number;
  points: number;                      // CHECK >= 0
  blacklisted: boolean;
  blacklist_reason: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  withdrawal_status?: 'none' | 'requested' | 'purged';
  withdrawal_requested_at?: string | null;
  withdrawal_purge_at?: string | null;
  withdrawal_purged_at?: string | null;
  // 레거시 회원(SNS 로그인) 선등록 컬럼 (Migration 483)
  legacy_source?: string | null;           // 'kakao' | 'naver' | 'csv'
  legacy_imported_at?: string | null;      // CMS 일괄 등록 시각
  legacy_signup_at?: string | null;        // 원 서비스 가입일 (CSV 원본)
  legacy_purchase_count?: number | null;   // 원 서비스 구매횟수 (rental_count와 별개)
  legacy_claimed_at?: string | null;       // 인증 클레임 완료 시각 (Migration 485, NULL=미인증)
}

export type UserProfileInsert = Omit<UserProfile, 'id' | 'created_at' | 'updated_at'> & {
  id?: string; created_at?: string; updated_at?: string;
};
export type UserProfileUpdate = Partial<Omit<UserProfileInsert, 'user_id'>>;

// ───────────────────────────────────────────────────────────
export interface Subscription {
  id: string;                          // UUID PK
  user_id: string;                     // FK auth.users.id
  tier: 'easy' | 'pop' | 'crazy';     // EASY 9,900 / POP 19,900 / CRAZY 29,900
  status: SubscriptionStatusEnum;
  price_per_month: number;
  billing_cycle_start: string;         // date
  billing_cycle_end: string;           // date
  auto_renew: boolean;
  cancelled_at: string | null;
  cancellation_reason: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

// ───────────────────────────────────────────────────────────
export interface Coupon {
  id: string;                          // UUID PK
  code: string | null;                 // UNIQUE (sequenced 모드는 NULL — B-1)
  // B-7 회피조치: 신규 3필드만 추가 (기존 스테일 14개는 별도 CRITICAL 백로그 소관)
  code_series: {
    category_code: string;
    prefix: string;
    date_option: string;
    seq_digits: number;
    max_sequence: number | null;
    parent_max_sequence?: number | null; // 2단 계층 발행 순번 상한(coupon_parent_sequences 채번 대상) — Migration #556
    issue_seq?: number;                  // 발행 순번(CMS 표시 전용, cms_create_coupon이 채번) — Migration #556
  } | null;                            // sequenced 모드 패턴 저장 — B-1
  code_mode: 'manual' | 'sequenced';  // 기본값 'manual' — B-1
  type: CouponTypeEnum;
  discount_type: 'fixed' | 'percentage';
  discount_value: number;
  max_discount_amount: number | null;
  min_purchase_amount: number;
  usage_limit: number;
  usage_count: number;
  is_active: boolean;
  auto_distribute_enabled: boolean;    // 자동배포 활성 여부(관리자 토글) — Migration #527(구 distribution_enabled)
  valid_from: string;                  // timestamptz
  valid_until: string;                 // timestamptz
  validity_type: string;               // 'fixed_period' | 'unlimited' | 'relative_days'
  valid_days: number | null;           // relative_days 모드: 첫 확인일로부터 유효일수
  applies_to_rental: boolean;          // 적용 대상: 대여상품 — Migration #615 (기본 true, applies_to_sale과 최소 하나 true)
  applies_to_sale: boolean;            // 적용 대상: 판매상품 — Migration #615
  discount_scope: 'order' | 'first_day'; // 할인 적용 범위 — Migration #620 (first_day = 대여 1일차 요금 기준, 정률 전용)
  description: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

// ───────────────────────────────────────────────────────────
export interface UserCoupon {
  id: string;                          // UUID PK
  user_id: string;                     // FK auth.users.id
  coupon_id: string;                   // FK coupons.id
  used_at: string | null;
  used_count: number;
  redeemed_code: string | null;        // 사용 시점 지연채번 코드 — NULL until use_coupon RPC (B-1)
  order_id: number | null;             // 사용이 속한 주문(orders.id) — CMS 채번내역 랜딩용 (migration 297)
  first_viewed_at: string | null;      // relative_days 모드: 첫 확인(장바구니 노출) 시각 (migration 516)
  created_at: string;
}

// ───────────────────────────────────────────────────────────
export interface DepositHold {
  id: string;                          // UUID PK
  user_id: string;                     // FK auth.users.id
  amount: number;
  reason: string;
  payment_transaction_id: string | null;
  is_released: boolean;
  released_at: string | null;
  created_at: string;
  updated_at: string;
}

// ───────────────────────────────────────────────────────────
export interface CreditScoreAudit {
  id: string;                          // UUID PK
  user_id: string;                     // FK auth.users.id
  old_score: number;
  new_score: number;
  reason: string;
  metadata: Json | null;              // JSONB
  created_at: string;
}

// =============================================================================
// ★ M5: SHIPMENT & INSPECTION MODULE
// =============================================================================

export interface Shipment {
  id: string;                          // UUID PK
  reservation_id: string;             // FK rental_reservations.id
  shipment_type: 'pickup' | 'return';
  method: ShipmentMethodEnum;
  status: ShipmentStatusEnum;
  tracking_number: string | null;
  scheduled_date: string;             // date
  actual_date: string | null;
  carrier: string | null;
  carrier_contact: string | null;
  delivery_address: Json | null;      // JSONB
  special_instructions: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

// ───────────────────────────────────────────────────────────
export interface AssetInspection {
  id: string;                          // UUID PK
  asset_id: string;                    // FK assets.id
  reservation_id: string;              // FK rental_reservations.id
  inspection_type: InspectionTypeEnum;
  inspector_id: string | null;         // FK auth.users.id
  image_urls: string[];                // text[]
  damage_detected: boolean;
  damage_confidence_score: number;     // 0.0–1.0 (Vision Agent threshold: 0.85)
  damage_description: string | null;
  ai_analysis: Json | null;           // JSONB (Claude Vision 분석 결과)
  status: 'pending' | 'completed' | 'disputed';
  created_at: string;
  updated_at: string;
}

// ───────────────────────────────────────────────────────────
export interface Contract {
  id: string;                          // UUID PK
  reservation_id: number;              // FK rental_reservations.id (BIGINT)
  user_id: string;                     // FK auth.users.id
  contract_type: 'rental' | 'subscription';
  status: ContractStatusEnum;
  document_url: string | null;
  signed_at: string | null;
  terms_accepted_at: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

// =============================================================================
// ★ SUPPORT TABLES
// =============================================================================

export interface NotificationToken {
  id: string;                          // UUID PK
  user_id: string;                     // FK auth.users.id
  token: string;
  platform: 'ios' | 'android' | 'web';
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export type NotificationTokenInsert = Omit<NotificationToken, 'id' | 'created_at' | 'updated_at'> & {
  id?: string; created_at?: string; updated_at?: string;
};
export type NotificationTokenUpdate = Partial<NotificationTokenInsert>;

export interface NotificationLog {
  id: string;                          // UUID PK
  user_id: string;                     // FK auth.users.id
  type: string;                        // 'order_confirmed' | 'shipment_update' | ...
  title: string;
  body: string;
  metadata: Json | null;
  sent_at: string;
  created_at: string;
}

export type NotificationLogInsert = Omit<NotificationLog, 'id' | 'created_at'> & {
  id?: string; created_at?: string;
};

export interface CsPost {
  id: string;                          // UUID PK
  user_id: string;                     // FK auth.users.id
  title: string;
  content: string;
  category: string;
  status: 'open' | 'in_progress' | 'resolved' | 'closed';
  attachments: string[] | null;        // text[] (URLs)
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface CsInquiry {
  id: string;                          // UUID PK
  cs_post_id: string;                  // FK cs_posts.id
  responder_id: string;                // FK auth.users.id (admin)
  response: string;
  is_resolution: boolean;
  created_at: string;
  updated_at: string;
}

export interface PublicHoliday {
  id: string;                          // UUID PK
  date: string;                        // date UNIQUE per country
  name: string;
  country: string;                     // 'KR', 'US', etc.
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface LateFee {
  id: string;                          // UUID PK
  reservation_id: string;              // FK rental_reservations.id
  hours_late: number;
  fee_amount: number;
  is_paid: boolean;
  paid_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ForeignUser {
  id: string;                          // UUID PK
  user_id: string;                     // FK auth.users.id UNIQUE
  country: string;
  passport_number: string;
  visa_type: string;
  auth_level: number;                  // 0–3
  verified_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface PushNotificationConfig {
  id: number;                          // BIGSERIAL PK
  category: 'customer_lifecycle' | 'customer_marketing';
  notify_type: string;
  label: string;
  push_enabled: boolean;
  extra_config: Json;
  updated_at: string;
  updated_by: string | null;           // FK auth.users.id
}

export type PushNotificationConfigInsert = Omit<PushNotificationConfig, 'id' | 'updated_at'> & {
  id?: number; updated_at?: string;
};
export type PushNotificationConfigUpdate = Partial<PushNotificationConfigInsert>;

// =============================================================================
// ★ RPC FUNCTION TYPES (14 functions)
// =============================================================================

export interface AtomicReserveAssetArgs {
  p_product_id: string;   // UUID
  p_start_date: string;   // date
  p_end_date: string;     // date
  p_user_id: string;      // UUID
}

export interface AtomicReserveAssetResult {
  success: boolean;
  reservation_id: string | null;
  asset_id: string | null;
  error_message: string | null;
}

export interface BatchAtomicReserveArgs {
  p_product_assets: Json; // [{product_id, start_date, end_date}]
  p_user_id: string;
}

export interface BatchAtomicReserveResult {
  success: boolean;
  reservation_id: string | null;
  asset_id: string | null;
  product_id: string | null;
  error_message: string | null;
}

export interface CalculateCartTotalArgs {
  p_reservation_ids: string[]; // UUID[]
  p_coupon_code?: string;
  p_user_id: string;
}

export interface CalculateCartTotalResult {
  subtotal: number;
  option_fees: number;
  shipping_cost: number;
  discount_amount: number;
  coupon_discount: number;
  tax_amount: number;
  final_total: number;
  deposit_required: number;
  deposit_percentage: number;
}

export interface ProcessPaymentAndCreateOrderArgs {
  p_reservation_ids: string[];
  p_amount: number;
  p_payment_key: string;
  p_payment_method: string;
  p_idempotency_key: string;
  p_coupon_code?: string;
}

export interface ProcessPaymentAndCreateOrderResult {
  success: boolean;
  order_id: string | null;
  payment_transaction_id: string | null;
  error_message: string | null;
}

// ── 푸시알림 RPC (Migration #183~184) ──
export interface PushRpcResult {
  ok: boolean;
  error?: string;
}

export interface RegisterPushTokenArgs {
  p_token: string;
  p_platform: string;
}

export interface UnregisterPushTokenArgs {
  p_token: string;
}

export interface UpdatePushNotificationConfigArgs {
  p_notify_type: string;
  p_push_enabled: boolean;
  p_extra_config?: Json | null;
}

export interface UpdatePushNotificationMessageArgs {
  p_notify_type: string;
  p_message: string;
}

export interface GetAdminPushRecipientsArgs {
  p_event_key: string;
}

export interface UpdateAdminNotifySettingArgs {
  p_target_user_id: string;
  p_event_key: string;
  p_enabled: boolean;
}

export interface LogPushNotificationArgs {
  p_user_id: string;
  p_type: string;
  p_title: string;
  p_body: string;
  p_metadata?: Json;
}

export interface DeactivatePushTokensArgs {
  p_tokens: string[];
}

// ── 계정(Account) RPC (Migration #109, #132~137, #158) ──
export interface AccountRpcResult {
  ok: boolean;
  error?: string;
  error_code?: string;
}

export interface UpdateUserConsentArgs {
  p_allow_privacy_consent: boolean | null;
  p_allow_third_party_consent: boolean | null;
}

export interface AddShippingAddressArgs {
  p_label: string;
  p_recipient: string | null;
  p_phone: string | null;
  p_road_address: string;
  p_detail_address: string | null;
  p_postal_code: string | null;
  p_set_default: boolean;
}

export interface DeleteShippingAddressArgs {
  p_address_id: string;
}

export interface SetDefaultShippingAddressArgs {
  p_address_id: string;
}

export interface UpdateUserProfileArgs {
  p_full_name: string | null;
  p_email: string | null;
  p_birth_date: string | null;
}

export interface VerifyAndUpdatePhoneArgs {
  p_phone: string;
  p_code: string;
}

// 가입 화면 휴대폰 번호 중복 확인 (Migration 748) — true/false만 반환, 하이픈 무시
export interface CheckPhoneRegisteredArgs {
  p_phone: string;
}

// ── 탈회(Withdrawal) RPC (Migration 365~370) ──
export interface RequestAccountWithdrawalArgs {
  p_reasons: string[];
  p_reason_etc: string | null;
}

export interface RequestAccountWithdrawalResult {
  ok: boolean;
  error?: string;
  error_code?: string;
  purge_at?: string;
}

export interface RestoreWithdrawnAccountResult {
  ok: boolean;
  restored?: boolean;
  expired?: boolean;
  error?: string;
}

export interface UpdateUserDocUrlArgs {
  p_type: string;
  p_doc_url: string[];
  p_identity_type: string[] | null;
  p_foreign_type?: string[] | null;
  p_foreign_stay_type?: string | null;
}

export interface DeleteUserDocArgs {
  p_type: string;
}

export interface ToggleProductWishlistArgs {
  p_product_id: string;
}

export interface ToggleProductWishlistResult {
  ok: boolean;
  action?: 'added' | 'removed';
  error?: string;
}

export interface UpdateNotificationSettingsArgs {
  p_rental_alert: boolean;
  p_benefit_alert: boolean;
}

export interface UpdateUserAvatarArgs {
  p_avatar_url: string;
}

export interface SubscriptionPolicyItem {
  id: string;
  content: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

// =============================================================================
// ★ SUPABASE DATABASE TYPE (for createClient<Database>())
// =============================================================================

export type Database = {
  public: {
    Tables: {
      products: { Row: Product; Insert: ProductInsert; Update: ProductUpdate };
      assets: { Row: Asset; Insert: AssetInsert; Update: AssetUpdate };
      price_rules: { Row: PriceRule; Insert: PriceRuleInsert; Update: PriceRuleUpdate };
      product_options: { Row: ProductOption; Insert: ProductOptionInsert; Update: ProductOptionUpdate };
      pickup_points: { Row: PickupPoint; Insert: Omit<PickupPoint, 'id' | 'created_at' | 'updated_at'>; Update: Partial<PickupPoint> };
      cart_items: { Row: CartItem; Insert: CartItemInsert; Update: CartItemUpdate };
      rental_reservations: { Row: RentalReservation; Insert: RentalReservationInsert; Update: RentalReservationUpdate };
      orders: { Row: Order; Insert: OrderInsert; Update: OrderUpdate };
      order_items: { Row: OrderItem; Insert: OrderItemInsert; Update: OrderItemUpdate };
      payment_transactions: { Row: PaymentTransaction; Insert: PaymentTransactionInsert; Update: PaymentTransactionUpdate };
      user_profiles: { Row: UserProfile; Insert: UserProfileInsert; Update: UserProfileUpdate };
      subscriptions: { Row: Subscription; Insert: Omit<Subscription, 'id' | 'created_at' | 'updated_at'>; Update: Partial<Subscription> };
      coupons: { Row: Coupon; Insert: Omit<Coupon, 'id' | 'created_at' | 'updated_at'>; Update: Partial<Coupon> };
      user_coupons: { Row: UserCoupon; Insert: Omit<UserCoupon, 'id' | 'created_at'>; Update: Partial<UserCoupon> };
      deposit_holds: { Row: DepositHold; Insert: Omit<DepositHold, 'id' | 'created_at' | 'updated_at'>; Update: Partial<DepositHold> };
      credit_score_audit: { Row: CreditScoreAudit; Insert: Omit<CreditScoreAudit, 'id' | 'created_at'>; Update: never };
      shipments: { Row: Shipment; Insert: Omit<Shipment, 'id' | 'created_at' | 'updated_at'>; Update: Partial<Shipment> };
      asset_inspections: { Row: AssetInspection; Insert: Omit<AssetInspection, 'id' | 'created_at' | 'updated_at'>; Update: Partial<AssetInspection> };
      contracts: { Row: Contract; Insert: Omit<Contract, 'id' | 'created_at' | 'updated_at'>; Update: Partial<Contract> };
      notification_tokens: { Row: NotificationToken; Insert: NotificationTokenInsert; Update: NotificationTokenUpdate };
      notification_logs: { Row: NotificationLog; Insert: NotificationLogInsert; Update: never };
      cs_posts: { Row: CsPost; Insert: Omit<CsPost, 'id' | 'created_at' | 'updated_at'>; Update: Partial<CsPost> };
      cs_inquiries: { Row: CsInquiry; Insert: Omit<CsInquiry, 'id' | 'created_at' | 'updated_at'>; Update: Partial<CsInquiry> };
      public_holidays: { Row: PublicHoliday; Insert: Omit<PublicHoliday, 'id' | 'created_at' | 'updated_at'>; Update: Partial<PublicHoliday> };
      late_fees: { Row: LateFee; Insert: Omit<LateFee, 'id' | 'created_at' | 'updated_at'>; Update: Partial<LateFee> };
      foreign_users: { Row: ForeignUser; Insert: Omit<ForeignUser, 'id' | 'created_at' | 'updated_at'>; Update: Partial<ForeignUser> };
      push_notification_config: { Row: PushNotificationConfig; Insert: PushNotificationConfigInsert; Update: PushNotificationConfigUpdate };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      atomic_reserve_asset: {
        Args: AtomicReserveAssetArgs;
        Returns: AtomicReserveAssetResult[];
      };
      batch_atomic_reserve: {
        Args: BatchAtomicReserveArgs;
        Returns: BatchAtomicReserveResult[];
      };
      calculate_cart_total: {
        Args: CalculateCartTotalArgs;
        Returns: CalculateCartTotalResult[];
      };
      process_payment_and_create_order: {
        Args: ProcessPaymentAndCreateOrderArgs;
        Returns: ProcessPaymentAndCreateOrderResult[];
      };
      is_admin: { Args: Record<string, never>; Returns: boolean };
      ensure_user_profile: { Args: Record<string, never>; Returns: string };
      register_push_token: { Args: RegisterPushTokenArgs; Returns: PushRpcResult };
      unregister_push_token: { Args: UnregisterPushTokenArgs; Returns: PushRpcResult };
      update_push_notification_config: { Args: UpdatePushNotificationConfigArgs; Returns: PushRpcResult };
      update_push_notification_message: { Args: UpdatePushNotificationMessageArgs; Returns: PushRpcResult };
      get_admin_push_recipients: { Args: GetAdminPushRecipientsArgs; Returns: string[] };
      update_admin_notify_setting: { Args: UpdateAdminNotifySettingArgs; Returns: PushRpcResult };
      log_push_notification: { Args: LogPushNotificationArgs; Returns: string };
      deactivate_push_tokens: { Args: DeactivatePushTokensArgs; Returns: PushRpcResult };
      update_user_consent: { Args: UpdateUserConsentArgs; Returns: AccountRpcResult };
      add_shipping_address: { Args: AddShippingAddressArgs; Returns: AccountRpcResult };
      delete_shipping_address: { Args: DeleteShippingAddressArgs; Returns: AccountRpcResult };
      set_default_shipping_address: { Args: SetDefaultShippingAddressArgs; Returns: AccountRpcResult };
      update_user_profile: { Args: UpdateUserProfileArgs; Returns: AccountRpcResult };
      verify_and_update_phone: { Args: VerifyAndUpdatePhoneArgs; Returns: AccountRpcResult };
      check_phone_registered: { Args: CheckPhoneRegisteredArgs; Returns: boolean };
      update_user_doc_url: { Args: UpdateUserDocUrlArgs; Returns: AccountRpcResult };
      delete_user_doc: { Args: DeleteUserDocArgs; Returns: AccountRpcResult };
      toggle_product_wishlist: { Args: ToggleProductWishlistArgs; Returns: ToggleProductWishlistResult };
      update_notification_settings: { Args: UpdateNotificationSettingsArgs; Returns: AccountRpcResult };
      update_user_avatar: { Args: UpdateUserAvatarArgs; Returns: AccountRpcResult };
      // B-7 회피조치: generate_user_coupon_redeemed_code 신규 RPC 등록 (1건 추가, 기존 무타입 34곳은 별도 백로그)
      generate_user_coupon_redeemed_code: {
        Args: { p_user_coupon_id: string };
        Returns: string | null;
      };
      // 탈회 RPC 4종 등록 (Migration 366~370)
      request_account_withdrawal: {
        Args: { p_reasons: string[]; p_reason_etc: string | null };
        Returns: { ok: boolean; error?: string; error_code?: string; purge_at?: string };
      };
      restore_withdrawn_account: {
        Args: Record<string, never>;
        Returns: { ok: boolean; restored?: boolean; expired?: boolean; error?: string };
      };
      purge_withdrawn_accounts: {
        Args: Record<string, never>;
        Returns: undefined;
      };
      // verify_and_update_phone은 이미 위에 등록됨 — AccountRpcResult에 error_code? 추가로 처리
      // 채번내역 CMS 조회 RPC 등록 (migration 297, 신규 — 기존 무타입 34곳은 별도 백로그)
      get_coupon_redemptions: {
        Args: { p_coupon_id: string };
        Returns: Array<{
          user_coupon_id: string;
          user_id: string;
          redeemed_code: string | null;   // manual 모드 사용은 NULL (migration 299)
          used_at: string;
          user_name: string | null;
          user_email: string | null;
          reservation_id: number | null;      // 랜딩 대상(RentalDetailPanel) — migration 301
          reservation_status: string | null;  // 그 사용자의 최근 예약 상태(경로 분기용)
        }>;
      };
    };
    Enums: {
      product_category_enum: ProductCategoryEnum;
      asset_status_enum: AssetStatusEnum;
      duration_type_enum: DurationTypeEnum;
      reservation_status_enum: ReservationStatusEnum;
      payment_status_enum: PaymentStatusEnum;
      shipment_method_enum: ShipmentMethodEnum;
      shipment_status_enum: ShipmentStatusEnum;
      membership_grade_enum: MembershipGradeEnum;
      coupon_type_enum: CouponTypeEnum;
      option_type_enum: OptionTypeEnum;
      contract_status_enum: ContractStatusEnum;
      inspection_type_enum: InspectionTypeEnum;
      subscription_status_enum: SubscriptionStatusEnum;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};

// ────────────────────────────────────────────────────────────
// 유틸 헬퍼 타입 — Supabase 표준 패턴
// Tables<'products'> → ProductRow 타입과 동일
// ────────────────────────────────────────────────────────────
export type Tables<T extends keyof Database['public']['Tables']> =
  Database['public']['Tables'][T]['Row']

export type TablesInsert<T extends keyof Database['public']['Tables']> =
  Database['public']['Tables'][T]['Insert']

export type TablesUpdate<T extends keyof Database['public']['Tables']> =
  Database['public']['Tables'][T]['Update']
