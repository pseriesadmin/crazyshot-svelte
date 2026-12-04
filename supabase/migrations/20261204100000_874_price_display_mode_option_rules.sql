-- Migration #874: 요금 대체 표기(products.price_display_mode) + 옵션 설정 2종(product_option_links) 저장·조회
-- coming_soon(입고예정)·inquiry(가격문의) = 예약신청 차단 / options_only(옵션상품담기) = 본상품 요금 없이 유료 옵션으로만 예약
-- limit_to_main_qty(본 상품 수량으로 제한) · single_select(단일 선택) — 서버 집행은 #875
-- 적용 순서: crazyshot-stage(ezyvffjvuwmtuhpxdjrw) → crazyshot(vnbpmvxruyciuuaermyh). 추가만 하므로 옛 코드와 함께 동작한다.
-- ROLLBACK: 두 함수를 직전 정의로 되돌린 뒤 추가한 칸 3개를 DROP.

ALTER TABLE public.products ADD COLUMN IF NOT EXISTS price_display_mode text;
ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_price_display_mode_check;
ALTER TABLE public.products ADD CONSTRAINT products_price_display_mode_check
  CHECK (price_display_mode IS NULL OR price_display_mode IN ('coming_soon', 'inquiry', 'options_only'));

ALTER TABLE public.product_option_links ADD COLUMN IF NOT EXISTS limit_to_main_qty boolean NOT NULL DEFAULT false;
ALTER TABLE public.product_option_links ADD COLUMN IF NOT EXISTS single_select boolean NOT NULL DEFAULT false;

-- 저장 함수: 새 두 칸을 INSERT·UPDATE 에 추가(나머지는 현행 정의 그대로)
DO $do$
DECLARE v_def text; v_new text;
BEGIN
  v_def := pg_get_functiondef('public.upsert_product_option_links(uuid,jsonb)'::regprocedure);
  IF position('single_select' IN v_def) > 0 THEN RETURN; END IF;
  v_new := replace(v_def, 'is_free, qty_follows_main, display_order)', 'is_free, qty_follows_main, limit_to_main_qty, single_select, display_order)');
  v_new := replace(v_new,
    $q$COALESCE((el->>'qty_follows_main')::BOOLEAN, false),$q$,
    $q$COALESCE((el->>'qty_follows_main')::BOOLEAN, false),
      -- 연동(=본상품 수량)과 제한(≤본상품 수량)은 함께 켜지 않는다 — 연동이 우선
      COALESCE((el->>'limit_to_main_qty')::BOOLEAN, false) AND NOT COALESCE((el->>'qty_follows_main')::BOOLEAN, false),
      -- '필수 선택'(고정 담김)과 단일 선택은 함께 켜지 않는다 — 필수가 우선
      COALESCE((el->>'single_select')::BOOLEAN, false) AND NOT COALESCE((el->>'is_required')::BOOLEAN, false),$q$);
  v_new := replace(v_new,
    'qty_follows_main         = EXCLUDED.qty_follows_main,',
    'qty_follows_main         = EXCLUDED.qty_follows_main,
      limit_to_main_qty        = EXCLUDED.limit_to_main_qty,
      single_select            = EXCLUDED.single_select,');
  IF position('EXCLUDED.single_select' IN v_new) = 0 OR position('limit_to_main_qty, single_select, display_order' IN v_new) = 0
     OR position($q$AND NOT COALESCE((el->>'is_required')$q$ IN v_new) = 0 THEN
    RAISE EXCEPTION '874: upsert_product_option_links 형태가 예상과 다릅니다';
  END IF;
  EXECUTE v_new;
END
$do$;

-- 조회 함수: 반환 칸이 늘어 DROP 후 재생성(권한은 현행과 동일: PUBLIC·anon·authenticated·service_role 실행)
-- public-callable: get_product_option_links — 비로그인 상품상세가 옵션 목록을 직접 조회(읽기 전용, 기존 권한 유지)
DROP FUNCTION IF EXISTS public.get_product_option_links(uuid);
CREATE FUNCTION public.get_product_option_links(p_product_id uuid)
 RETURNS TABLE(link_id uuid, option_product_id uuid, option_product_name text, price_24h numeric, stock_quantity integer, is_required boolean, min_select_required boolean, delivery_rental_disabled boolean, is_free boolean, qty_follows_main boolean, display_order smallint, image_url text, limit_to_main_qty boolean, single_select boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT
    pol.id                   AS link_id,
    pol.option_product_id,
    p.name                   AS option_product_name,
    pr.price                 AS price_24h,
    p.stock_quantity,
    pol.is_required,
    pol.min_select_required,
    pol.delivery_rental_disabled,
    pol.is_free,
    pol.qty_follows_main,
    pol.display_order,
    p.image_urls->>0         AS image_url,
    pol.limit_to_main_qty,
    pol.single_select
  FROM product_option_links pol
  JOIN products p ON p.id = pol.option_product_id AND p.deleted_at IS NULL
  LEFT JOIN price_rules pr
    ON pr.product_id = pol.option_product_id
    AND pr.duration_type = '24h'
    AND pr.is_active = true
    AND pr.deleted_at IS NULL
  WHERE pol.product_id = p_product_id
    AND pol.deleted_at IS NULL
  ORDER BY pol.display_order ASC;
$function$;
GRANT EXECUTE ON FUNCTION public.get_product_option_links(uuid) TO anon, authenticated, service_role;
