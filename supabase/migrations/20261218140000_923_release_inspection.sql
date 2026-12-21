-- Migration #923 — 출고검수 카드 (2026-12-18, Stephen 지시)
-- 대여 수령 전 관리자가 상품 사진을 등록(무제한)하고 '등록확인'을 체크하면 고객 채팅으로 '대여상품 출고검수' 카드가 나간다.
-- 반납검수 쪽도 같은 표의 return_confirmed_* 로 '등록확인'을 짝지어 기록한다(예약 1건당 1행).
-- 사진은 비공개 버킷 return-evidence 의 {예약}/release/ 폴더에 저장하고 경로만 media(jsonb)에 기록한다.
-- 서버 전용 테이블: RLS 켜고 정책 0건, service_role 만 접근(CMS 서버 API 경유).
-- 롤백: DROP TABLE public.reservation_release_inspections;

CREATE TABLE IF NOT EXISTS public.reservation_release_inspections (
  reservation_id      bigint PRIMARY KEY REFERENCES public.rental_reservations(id) ON DELETE CASCADE,
  media               jsonb  NOT NULL DEFAULT '[]'::jsonb,
  registered_by       uuid,
  confirmed_at        timestamptz,
  confirmed_by        uuid,
  chat_message_id     uuid,
  return_confirmed_at timestamptz,
  return_confirmed_by uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.reservation_release_inspections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.reservation_release_inspections FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.reservation_release_inspections TO service_role;
