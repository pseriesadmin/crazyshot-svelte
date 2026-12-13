# 설치 절차 요약 (guard-kit 1.2.0)

이 문서는 한 장짜리 요약이다. 단계별 완료 기준·멈출 조건·문제 해결은 [`docs/INTEGRATION_GUIDE.md`](docs/INTEGRATION_GUIDE.md).
전제: SvelteKit 2 + Svelte 5 + TypeScript, `@supabase/supabase-js` 2, Supabase(Postgres), `$lib` = `src/lib`, Vercel(크론·응답 뒤 실행).

## 1. 복사

```bash
node packages/guard-kit/install.mjs <호스트 루트> --dry
```

```bash
node packages/guard-kit/install.mjs <호스트 루트>
```

기본 20개(코어 10 · 연결 틀 4 · 크론 1 · 시험 5). 옵션: `--with-secrets`(+1) · `--with-cms`(+5, 호스트 의존) · `--adapter=origin` · `--without=tests,host-tests,api` · `--force` · `--uninstall`.
기존 파일은 덮어쓰지 않는다. 설치 내역은 `<호스트>/.guard-kit.json`.

## 2. DB (스테이징 먼저 → 운영)

1. `sql/001_security_guard.sql` → `sql/002_security_alert.sql` → `sql/003_rate_limit.sql`
2. `sql-tools/recipients.example.sql` 을 호스트 관리자 표에 맞게 고쳐 적용(안 하면 경보 수신자 0명)
3. `sql-tools/verify.sql` — 모든 행 `ok = true`
4. (스테이징만) `sql-tools/smoke.sql`

## 3. hooks — `src/hooks.server.ts`

```ts
import { sequence } from '@sveltejs/kit/hooks'
import { guardHandle } from '$lib/server/guard/handle'
export const handle = sequence(guardHandle, appHandle) // appHandle = 기존 handle. guardHandle 이 맨 앞
```

## 4. 라우트 (각 한 줄)

```ts
import { reportLoginFailure, inspectChatMessage, allowRequest, ipRateKey } from '$lib/server/guard/integrations'
import { clientIp } from '$lib/server/guard/handle'

await reportLoginFailure(clientIp(event))                                   // 로그인 실패 직후
const { skipAi } = await inspectChatMessage(clientIp(event), userText)      // AI 호출 전
if (!(await allowRequest([{ bucket: 'otp_send_ip_hour', key: ipRateKey(clientIp(event)), windowSeconds: 3600, max: 20 }])))
  return json({ ok: false, error: '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.' }, { status: 429 })
```

## 5. 어댑터 — `src/lib/server/guard/instance.ts`

`GUARD_KIT_TODO(1)~(4)`: 보호할 관리자 접속지 · 푸시 · 문자 · 환경변수 이름. 채우지 않아도 탐지·차단·횟수 제한은 동작한다. 문자를 연결하면 `alert.ts` 의 `[크레이지샷]` 4곳을 호스트 상호로 바꾼다.

## 6. 환경변수 (이름)

필수 `PUBLIC_SUPABASE_URL`(또는 `SUPABASE_URL`) · `SUPABASE_SERVICE_ROLE_KEY` / 크론 `CRON_SECRET` / 선택 `GUARD_ALLOW_IPS` · `GUARD_EMERGENCY_PHONE`.
service_role 키가 없으면 관제는 조용히 꺼진다(요청은 모두 통과).

## 7. 크론 — `vercel.json`

```json
{ "crons": [ { "path": "/api/cron/security-cleanup", "schedule": "40 2 * * *" } ] }
```

UTC 기준(한국 시각 매일 11:40). 탐지 기록 14일·경보 이력 180일·횟수 제한 행 2일 보관.

## 8. 점검

```bash
node packages/guard-kit/doctor.mjs <호스트 루트>
```

```bash
npx vitest run src/__tests__/server/guard
```

로컬(127.0.0.1)에서는 탐지가 동작하지 않는다(사설 주소는 항상 통과). 동작 확인은 배포 환경에서: `/.env` 를 한 번 요청하고 `security_events` 에 `probe_env_file` 이 기록됐는지 본다.

## 9. 배포 순서

**운영 DB 먼저 → 코드 배포.** 배포 직후 `security_events` 의 접속지가 여러 값으로 찍히는지 확인한다(모두 같은 값이면 프록시 주소가 찍히는 것 — `auto_block` 을 끄고 INTEGRATION_GUIDE §7-7).
끄기: `UPDATE public.security_guard_settings SET enabled = false WHERE id = 1;`(최대 30초 뒤 반영). 제거: INTEGRATION_GUIDE §15.
