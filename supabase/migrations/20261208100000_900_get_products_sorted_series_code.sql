-- migration #900: get_products_sorted 에 하위 분류(코드 조합) 조건 p_series_code 추가 — /products 상위 분류의 하위 분류 목록용.
-- 인자 4개 함수를 남기면 p_series_code 없는 호출이 두 함수 모두에 맞아 모호해지므로 지우고 5개 인자로 다시 만든다(한 트랜잭션).
-- p_series_code 는 기본값이 있어 기존 코드(4개 인자 호출)는 그대로 동작한다. 그 밖의 본문은 #579 와 같다.

DROP FUNCTION IF EXISTS public.get_products_sorted(TEXT, TEXT, INT, TEXT);

CREATE FUNCTION public.get_products_sorted(
  p_category TEXT DEFAULT NULL,
  p_sort     TEXT DEFAULT 'views',
  p_limit    INT  DEFAULT 16,
  p_seed     TEXT DEFAULT '',
  p_series_code TEXT DEFAULT NULL
)
RETURNS TABLE (
  product_id       UUID,
  name             TEXT,
  slug             TEXT,
  category         TEXT,
  image_urls       JSONB,
  base_price_daily NUMERIC,
  product_caption  TEXT,
  is_active        BOOLEAN
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH views AS (
    SELECT e.event_data->>'product_id' AS pid, count(*) AS cnt
    FROM user_behavior_events e
    WHERE p_sort NOT IN ('latest', 'random', 'rentals')
      AND e.event_type = 'click'
      AND e.event_data->>'action' = 'product_view'
      AND e.event_data->>'product_id' IS NOT NULL
    GROUP BY e.event_data->>'product_id'
  ),
  rentals AS (
    SELECT coalesce(pc.parent_product_id, pc.id) AS pid, count(*) AS cnt
    FROM rental_reservations r
    JOIN products pc ON pc.id = r.product_id
    WHERE p_sort = 'rentals'
      AND r.status::text IN ('confirmed', 'shipped', 'in_use', 'return_requested', 'returned', 'completed')
    GROUP BY coalesce(pc.parent_product_id, pc.id)
  )
  SELECT
    p.id,
    p.name,
    p.slug,
    p.category::text,
    to_jsonb(p.image_urls),
    p.base_price_daily,
    p.product_caption,
    p.is_active
  FROM products p
  LEFT JOIN views   v ON v.pid = p.id::text
  LEFT JOIN rentals rn ON rn.pid = p.id
  WHERE p.deleted_at IS NULL
    AND p.parent_product_id IS NULL
    AND p.option_only = false
    AND p.is_active = true
    AND (p_category IS NULL OR p.category::text = p_category)
    -- 하위 분류 = 코드 조합의 분류코드(comboCategoryCode.ts · private.combo_category_code 와 같은 값)
    AND (p_series_code IS NULL OR upper(p.code_series->>'category_code') = upper(p_series_code))
  ORDER BY
    (CASE WHEN p_sort = 'rentals' THEN coalesce(rn.cnt, 0)
          WHEN p_sort IN ('latest', 'random') THEN 0
          ELSE coalesce(v.cnt, 0) END) DESC,
    (CASE WHEN p_sort = 'random' THEN md5(p.id::text || coalesce(p_seed, '')) END) ASC,
    p.created_at DESC
  LIMIT least(greatest(p_limit, 1), 200);
$$;

GRANT EXECUTE ON FUNCTION public.get_products_sorted(TEXT, TEXT, INT, TEXT, TEXT) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';

-- ROLLBACK (코드를 먼저 되돌린 뒤, 아래를 한 트랜잭션으로 실행하고 NOTIFY pgrst, 'reload schema' 를 덧붙인다):
--   DROP FUNCTION IF EXISTS public.get_products_sorted(TEXT, TEXT, INT, TEXT, TEXT);
--   그 뒤 Migration #579 파일 전체를 다시 실행
