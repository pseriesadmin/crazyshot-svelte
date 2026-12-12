# 단독 동작 검증 기록 (측정값)

| 일시(KST) | 방법 | 결과 |
|---|---|---|
| 2026-11-10 18:26 | 빈 호스트(package.json + vitest alias 만) 에 `install.mjs` 로 12개 파일 복사(core·adapter·api·tests) → `vitest run` | 2파일 20건 통과 (core 는 호스트 import 0건) |
| 2026-11-10 18:26 | 재설치(멱등) · `--uninstall` | 재설치 시 0개 복사·12개 이미 같음 / 제거 12개 |
| 2026-11-10 | 원본 `node scripts/build-guard-kit.mjs --check` | 15개 파일 일치 |
| 2026-11-10 | 원본 저장소 `vitest run src/__tests__/server/guard` | 20건 통과 |
| 2026-11-10 21:05 | (1.1.0 긴급 경보) 원본 저장소 `vitest run src/__tests__/server/guard` | 115건 통과(원본 5파일 + 키트 사본 4파일을 함께 집계) — 경보 12건(수신자·중복 억제·요약·채널 독립·문자 미설정·마스킹·시험 발송) + 코어 연결 5건 포함. 빈 호스트 재설치 검증은 1.1.0 에서 미실시 |
| 2026-12-12 | (관제 작동 이상 알림 · 꺼진 방어 항목 안내 추가, 21개 파일) 원본 저장소 `vitest run src/__tests__/server/guard src/__tests__/utils/guardOffWarnings.test.ts` · `build-guard-kit.mjs --check` | 통과 · 일치. 빈 호스트 재설치 검증은 미실시 |

미측정: cms 그룹(대시보드)의 빈 호스트 빌드(호스트 컴포넌트 의존), 실제 운영 트래픽에서의 오탐률, 다중 인스턴스 폭주 감지 정확도.
