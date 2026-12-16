-- 916: 찜 목록은 로그인한 본인과 관리자만 본다 (2026-12-16, Stephen 승인)
--  로그인하지 않으면 auth.uid() 가 NULL 이라 "!=" 비교가 참도 거짓도 아니게 되어 본인 확인을 지나쳤다 → IS DISTINCT FROM 으로 바꾸고 비로그인 호출 권한도 거둔다.
--  반환 내용·호출 방법은 그대로다(호출하는 곳: 마이페이지, 로그인한 본인). 코드 배포와 순서 무관.

CREATE OR REPLACE FUNCTION public.get_user_wishlists(p_user_id uuid)
 RETURNS TABLE(wishlist_id uuid, product_id uuid, product_name character varying, category text, image_url text, slug character varying, price24h numeric, price12h numeric, wished_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF auth.uid() IS DISTINCT FROM p_user_id AND NOT is_admin() THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    pw.id                         AS wishlist_id,
    p.id                          AS product_id,
    p.name::VARCHAR                AS product_name,
    p.category::TEXT              AS category,
    COALESCE(p.image_urls->>0, '') AS image_url,
    p.slug::VARCHAR                AS slug,
    MAX(pr24.price)               AS price24h,
    MAX(pr12.price)               AS price12h,
    pw.created_at                 AS wished_at
  FROM product_wishlists pw
  JOIN products p ON p.id = pw.product_id
    AND p.deleted_at IS NULL AND p.is_active = true
  LEFT JOIN price_rules pr24 ON pr24.product_id = p.id
    AND pr24.duration_type = '24h' AND pr24.deleted_at IS NULL AND pr24.is_active = true
  LEFT JOIN price_rules pr12 ON pr12.product_id = p.id
    AND pr12.duration_type = '12h' AND pr12.deleted_at IS NULL AND pr12.is_active = true
  WHERE pw.user_id = p_user_id
  GROUP BY pw.id, p.id, p.name, p.category, p.image_urls, p.slug, pw.created_at
  ORDER BY pw.created_at DESC;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_user_wishlists(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_user_wishlists(uuid) TO authenticated, service_role;
