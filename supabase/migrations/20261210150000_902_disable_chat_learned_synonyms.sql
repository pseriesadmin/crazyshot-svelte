-- 902: 채팅 자동 학습 동의어 중지·정리 (2026-12-10)
-- 배경: 고객 메시지의 모든 단어가 빠른답변 키워드의 동의어로 확정돼(인사말·일상어·이름) 자동답변 오발송 위험.
-- 계획: .claude/plan/자동 학습 동의어 점검·정리 계획(2026-12-10).md
--
-- 되돌리기:
--   UPDATE public.synonym_learning_settings SET promote_threshold = 3 WHERE id = 1;
--   UPDATE public.synonym_group_members
--     SET status = CASE WHEN occurrence_count >= 3 THEN 'confirmed' ELSE 'candidate' END
--     WHERE source = 'learned' AND status = 'rejected';

-- 1) 새 확정 중지 — 이 기준값은 채팅 학습(recordSynonymLearning)에서만 쓴다
UPDATE public.synonym_learning_settings
SET promote_threshold = 1000000, updated_at = now()
WHERE id = 1;

-- 2) 기존 학습분 거부 표시(삭제하지 않음). 거부된 (묶음, 단어)는 다시 관찰돼도 되살아나지 않는다(433)
UPDATE public.synonym_group_members
SET status = 'rejected'
WHERE source = 'learned' AND status IN ('confirmed', 'candidate');
