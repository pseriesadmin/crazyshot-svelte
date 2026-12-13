# 단독 동작 검증 기록 (측정값)

실제로 실행해 얻은 값만 적는다. 실행하지 않은 것은 맨 아래 "미측정"에 둔다. 시각은 한국 시각.

## 1.2.0 (2026-12-13)

빈 호스트 = `package.json` + vitest 설정(`$lib`·`$env/dynamic/private`·`$env/dynamic/public` alias) + `tsconfig.json`(strict) 만 있는 폴더. `node_modules` 는 원본 저장소 것을 연결(@sveltejs/kit 2.61 · @supabase/supabase-js 2.106 · vitest 4.1 · typescript 6.0).

| 일시 | 방법 | 결과 |
|---|---|---|
| 12-13 04:42 | 빈 호스트에 `install.mjs`(기본) | 20개 복사 · 0개 건너뜀 |
| 12-13 04:42 | 빈 호스트 `vitest run` | 5파일 76건 통과(코어 4파일 + 연결 틀 `hostWiring` 10건) |
| 12-13 04:42 | 빈 호스트 `tsc`(strict, `src/lib`·`src/__tests__` 대상) | 오류 0 |
| 12-13 04:42 | 재설치(멱등) | 0개 복사 · 20개 이미 같음 |
| 12-13 04:42 | `doctor.mjs` — 연결 전(hooks 없음) | 실패 1(hooks 미연결) · 확인 필요 5 |
| 12-13 04:42 | `doctor.mjs` — hooks(`sequence(guardHandle, …)`)·`vercel.json` 크론·`.env.example` 이름 추가 후 | 실패 0 · 확인 필요 5(어댑터 미연결 2·상호 문구 1·라우트 연결 권고 2), `--strict` 는 종료 코드 1 |
| 12-13 04:42 | `alert.ts` 의 상호 4곳을 바꾼 뒤 `vitest run` · `doctor.mjs` | 76건 통과 · 문구 항목 ✅ · "코어를 직접 고침" 경고 없음(의도된 예외) |
| 12-13 04:42 | `--with-cms --with-secrets` 추가 설치 → `doctor.mjs` | 6개 복사 · 고친 `alert.ts` 1개 건너뜀(보존) · 호스트에 없는 모듈 5건을 실패로 보고(종료 코드 1) — cms 그룹은 호스트 부품 없이는 빌드되지 않는다는 것을 점검기가 잡는다 |
| 12-13 04:42 | `--uninstall` | 25개 제거 · 설치 뒤 고친 `alert.ts` 는 보존 · 호스트의 `hooks.server.ts` 는 건드리지 않음 |
| 12-13 04:30 | 설치 뒤 `instance.ts` 를 고치고 재설치 | 그 파일만 건너뜀(보존) |
| 12-13 04:32 | 원본 `node scripts/build-guard-kit.mjs --check` | 원본과 키트 30개 파일 일치(files 22 · sql 3 · templates 5, manifest 포함) |
| 12-13 04:32 | 원본 저장소 `vitest run src/__tests__/server/guard src/__tests__/server/secretHash.test.ts src/__tests__/utils/guardOffWarnings.test.ts packages/guard-kit` | 14파일 통과 · 1파일 건너뜀, 179건 통과 · 10건 건너뜀(건너뛴 것은 연결 틀 시험 — 원본에는 `handle.ts`·`integrations.ts` 가 없어 스스로 건너뛴다) |
| 12-13 | 원본의 테스트 DB(원본 마이그레이션 #807·#808·#809·#901 적용 상태)에서 `sql-tools/verify.sql` | 71개 항목 모두 통과 |
| 12-13 | 같은 DB 에서 `sql-tools/smoke.sql` 본문 | 전 단계 통과 · 실행 뒤 시험 흔적 0건(탐지 기록·차단·횟수 제한·경보 이력), 횟수 제한 스위치 값 원래대로 |
| 12-14 02:40 | (채팅 템플릿 제어 토큰 규칙 수정) 시험을 먼저 추가해 실패 확인 → 수정 → 원본 `vitest run`(관제·해시·꺼진 방어 안내·키트) · `--check` | 수정 전 1건 실패 → 수정 후 14파일 통과·1파일 건너뜀, 181건 통과·10건 건너뜀 · 30개 파일 일치 |

## 이전 기록

| 일시 | 방법 | 결과 |
|---|---|---|
| 2026-11-10 18:26 | (1.0.0) 빈 호스트에 12개 파일 복사 → `vitest run` | 2파일 20건 통과 |
| 2026-11-10 18:26 | (1.0.0) 재설치 · `--uninstall` | 0개 복사·12개 이미 같음 / 제거 12개 |
| 2026-11-10 21:05 | (1.1.0 긴급 경보) 원본 저장소 `vitest run src/__tests__/server/guard` | 115건 통과(원본 5파일 + 키트 사본 4파일) |
| 2026-12-12 | (관제 작동 이상 알림·꺼진 방어 항목 안내, 21개 파일) 원본 시험 · `--check` | 통과 · 일치 |

## 미측정 (1.2.0)

- **빈 DB(호스트의 새 Supabase 프로젝트)에 키트 `sql/001 → 002 → 003` 을 처음부터 적용** — 측정한 DB 는 원본 마이그레이션으로 만들어진 것이다. 키트 SQL 은 그 마이그레이션에서 기계적으로 잘라 만든 것이고 `--check` 로 일치를 확인했지만, 빈 DB 적용 자체는 실행하지 않았다. 받는 쪽의 스테이징이 첫 실측이 된다(INTEGRATION_GUIDE §4).
- `sql-tools/rollback.sql` 실행.
- `sql-tools/recipients.example.sql` 을 원본 외 스키마에 적용.
- 실제 SvelteKit 호스트 앱에서의 `vite build`·`svelte-check`(빈 호스트는 `tsc` 로 `src/lib`·시험만 확인 — 크론 라우트의 `./$types` 는 SvelteKit 이 만든 타입이 있어야 검사된다).
- `--adapter=origin` 설치(원본과 같은 호스트 모듈이 있어야 의미가 있다).
- cms 그룹의 빈 호스트 빌드(호스트 부품 의존).
- 연결 틀(`guardHandle`·`integrations`)을 실제 배포 환경의 요청으로 시험 — 단위 시험만. 원본 서비스는 같은 동작의 인라인 블록으로 운영 중이다.
- Vercel 이외 환경의 `runInBackground`·접속지 판정.
- 운영 트래픽에서의 오탐률, 여러 인스턴스에서의 폭주 감지 정확도, 경보 문자·푸시의 실제 도달(원본에서 인증번호 문자 수신은 확인, 관제 작동 이상 문자는 미시험).
