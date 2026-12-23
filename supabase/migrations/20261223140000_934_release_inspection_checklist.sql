-- Migration #934 — 출고검수 체크리스트 저장 칸 (2026-12-23, Stephen 지시)
-- 출고검수 '등록확인' 때 관리자가 체크한 항목의 키 목록. 항목 원본은 return_inspection_items(#738, /cms/set/rental 검수 체크리스트)로 반납검수와 같다.
-- 형식은 고객 반납 제출(reservation_return_submissions.checklist)과 같은 jsonb 배열. 기존 행은 빈 목록.
-- 표 권한은 그대로(#923: RLS 켬·정책 0건·service_role 전용) — 칸 추가만 한다.
-- 적용 순서: crazyshot-stage(ezyvffjvuwmtuhpxdjrw) 검증 → crazyshot(vnbpmvxruyciuuaermyh) → 코드 배포.
-- 롤백: ALTER TABLE public.reservation_release_inspections DROP COLUMN checklist;

ALTER TABLE public.reservation_release_inspections
  ADD COLUMN IF NOT EXISTS checklist jsonb NOT NULL DEFAULT '[]'::jsonb;
