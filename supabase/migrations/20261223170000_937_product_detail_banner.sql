-- Migration #937: 상품상세 배너 설정 저장 함수 (2026-12-23, Stephen 지시)
--
-- 저장 위치: cms_settings key 'product_detail_banner' — { mode: 'random'|'fixed', items: [...] } (구조·검증: src/lib/utils/productDetailBanner.ts)
-- 권한: 서버 전용(service_role). 매니저 이상 확인은 CMS 서버 액션이 하고, 고객 화면도 서버가 읽어 내려보낸다
--   → 공개 읽기 정책·upsert_product_page_setting 허용 키는 건드리지 않는다.
-- 적용 순서: crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh) → 코드 배포.
--   (코드가 먼저 나가면 배너 저장만 실패하고 고객 화면은 배너 없이 그대로 보인다.)
-- ROLLBACK: DROP FUNCTION public.cms_set_product_detail_banner(jsonb); DELETE FROM public.cms_settings WHERE key = 'product_detail_banner';

CREATE OR REPLACE FUNCTION public.cms_set_product_detail_banner(p_value jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_value IS NULL OR jsonb_typeof(p_value->'items') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'invalid value';
  END IF;

  INSERT INTO public.cms_settings (key, value, updated_at)
  VALUES ('product_detail_banner', p_value, now())
  ON CONFLICT (key) DO UPDATE
    SET value = EXCLUDED.value, updated_at = now();
END;
$$;

REVOKE ALL ON FUNCTION public.cms_set_product_detail_banner(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_set_product_detail_banner(jsonb) TO service_role;
