# 설치 절차 요약 (guard-kit 1.5.0)

이 문서는 한 장짜리 요약이다. 단계별 완료 기준·멈출 조건·문제 해결은 [`docs/INTEGRATION_GUIDE.md`](docs/INTEGRATION_GUIDE.md).
전제: SvelteKit 2 + Svelte 5 + TypeScript, `@supabase/supabase-js` 2, Supabase(Postgres), `$lib` = `src/lib`, Vercel(크론·응답 뒤 실행).

## 1. 복사

```bash
node packages/guard-kit/install.mjs <호스트 루트> --dry
```

```bash
node packages/guard-kit/install.mjs <호스트 루트>
```

기본 20개(코어 10 · 연결 틀 4 · 크론 1 · 시험 5). 옵션: `--with-secrets`(+1) · `--with-cms`(+7, 호스트 의존) · `--adapter=origin` · `--without=tests,host-tests,api` · `--force` · `--uninstall`.
기존 파일은 덮어쓰지 않는다. 설치 내역은 `<호스트>/.guard-kit.json`.

## 2. DB (스테이징 먼저 → 운영)

1. `sql/001_security_guard.sql` → `sql/002_security_alert.sql` → `sql/003_rate_limit.sql` → `sql/004_console_queries.sql`(대시보드용 — 쓰지 않으면 생략 가능) → `sql/005_learning.sql`(함정 스위치·방문 요약 수집·탐지 기록 학습 — 생략하면 함정만 켜진 채로 돈다)
2. `sql-tools/recipients.example.sql` 을 호스트 관리자 표에 맞게 고쳐 적용(안 하면 경보 수신자 0명)
3. `sql-tools/verify.sql` — 모든 행 `ok = true`(004 를 생략했으면 그 함수 2개의 6행만, 005 를 생략했으면 그 표 4·함수 2·시퀀스 1·스위치 행만 false)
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

필수 `PUBLIC_SUPABASE_URL`(또는 `SUPABASE_URL`) · `SUPABASE_SERVICE_ROLE_KEY` / 크론 `CRON_SECRET` / 선택 `GUARD_ALLOW_IPS` · `GUARD_EMERGENCY_PHONE` · `GUARD_HASH_KEY`(방문자 해시 열쇠, 32자 이상 임의 값 권장 — 없으면 `CRON_SECRET` 에서 파생, 둘 다 없으면 수집·학습을 하지 않는다).
service_role 키가 없으면 관제는 조용히 꺼진다(요청은 모두 통과).

## 7. 크론 — `vercel.json`

```json
{ "crons": [
  { "path": "/api/cron/security-cleanup", "schedule": "40 2 * * *" },
  { "path": "/api/cron/security-learn", "schedule": "20 18 * * *" },
  { "path": "/api/cron/security-chips", "schedule": "*/10 * * * *" }
] }
```

UTC 기준(한국 시각 매일 11:40 / 03:20). 탐지 기록 14일·경보 이력 180일·횟수 제한 행 2일 보관. 학습 크론은 방문 요약 14일·탐지 기록 요약 90일·학습 결과 180일을 넘긴 줄을 지우고, 학습 스위치가 켜져 있으면 그날 요약·학습을 한다.

### 7-2. 함정 주소 — `static/robots.txt`

`User-agent: *` 묶음에 아래 3줄을 넣는다(규칙을 지키는 검색 로봇이 함정에 걸리지 않게). 같은 주소의 실제 화면이 있으면 HOST_TODO §6.

```
Disallow: /backup-admin
Disallow: /admin-export
Disallow: /internal-api
```

## 8. 점검

```bash
node packages/guard-kit/doctor.mjs <호스트 루트>
```

```bash
npx vitest run src/__tests__/server/guard
```

로컬(127.0.0.1)에서는 탐지가 동작하지 않는다(사설 주소는 항상 통과). 동작 확인은 배포 환경에서: `/.env` 를 한 번 요청하고 `security_events` 에 `probe_env_file` 이 기록됐는지 본다.

## 9. 배포 순서

**운영 DB 먼저 → 코드 배포.** (005 는 코드보다 늦게 적용해도 오류는 없다 — 그동안 수집·학습만 꺼져 있다.) 배포 직후 `security_events` 의 접속지가 여러 값으로 찍히는지 확인한다(모두 같은 값이면 프록시 주소가 찍히는 것 — `auto_block` 을 끄고 INTEGRATION_GUIDE §7-7).
끄기: `UPDATE public.security_guard_settings SET enabled = false WHERE id = 1;`(최대 30초 뒤 반영). 제거: INTEGRATION_GUIDE §15.

## 1.10.1 에서 더할 일 (1.10.0 에서 올리는 경우)

DB 변경 없음 — 코드만 바꾼다.

1. 연결 틀을 고쳐 쓰고 있으면 `templates/src/lib/server/guard/handle.ts` 의 `dataRequest: event.isDataRequest` 한 줄을 요청 정보에 옮긴다 — 화면 데이터 요청이 직원 표시를 만들지 않게 한다(`HOST_TODO.md` 8절). 손대지 않은 `handle.ts` 는 설치기가 바꿔 준다.
2. 스스로 만든 주소 칩은 그 주소에서 정상 화면이 나간 기록이 있으면 적용되지 않고, 적용 뒤에 생기면 꺼진다 — 따로 할 일은 없다. 칩을 읽는 조회에 `source` 칸이 더해졌다(`chipStore.ts` 를 고쳐 쓰는 호스트만 확인).
3. 관리 화면의 각 서버 load 가 데이터를 읽기 전에 상위 권한 확인을 다시 실행하는지 점검한다(`HOST_TODO.md` 8절 — 키트 밖 호스트 화면의 몫).

## 1.10.0 에서 더할 일 (1.9.0 에서 올리는 경우)

1. `sql/011_chip_auto.sql`(스테이징 먼저, 010 뒤). 코드와 순서 무관 — 011 이 없으면 칩 주기(자동 생성·적용·끄기)와 화면의 칩 구역이 조용히 쉬고, 사람이 넣은 칩은 그대로 일한다.
2. `instance.ts` 에 `onProbeFlush`(없는 주소 기록 저장)를 연결한다 — `templates/…/instance.ts` 참고. 연결하지 않으면 주소 칩이 자동으로 만들어지지 않는다.
3. 크론 `/api/cron/security-chips` 를 10분 주기로 등록한다(`CRON_SECRET` 필요 — 다른 관제 크론과 같다).
4. **자동 적용은 기본이 꺼짐이다.** 011 을 올리고 코드를 배포하면 칩이 스스로 만들어져 시험 성적을 쌓기 시작하지만(시험 칩은 아무 대응도 하지 않는다), 스스로 적용되지는 않는다. 성적을 지켜본 뒤 대시보드 '필터 칩' 구역의 '자동 적용 켜기'로 켠다(또는 `UPDATE public.security_learning_settings SET chips_auto = true WHERE id = 1;`). 켜도 스스로 적용되는 것은 자동 생성된 **속도 제한** 칩뿐이다(시험 24시간·7일 10회·3곳 이상·보호 대상 0회·걸린 방문자를 모두 확인했고 손님 0명·절반 이상이 나쁨 또는 자동 프로그램). 가산점 칩의 적용과 차단은 사람이 한다.
5. 형식이 강화됐다 — 기기 정보 낱말은 4자 이상, 주소 구간은 3자 이상. 1.9.0 에서 그보다 짧게 넣은 칩은 서버가 건너뛴다(다시 등록).

## 1.9.0 에서 더할 일 (1.8.0 에서 올리는 경우)

1. `sql/010_filter_chips.sql`(스테이징 먼저, 005 뒤). 코드와 순서 무관 — 010 이 없으면 칩 없이 돈다. 적용 직후 칩은 0개라 동작은 달라지지 않는다.
2. `instance.ts` 에 `onChipFlush`(칩 성적 저장)를 연결한다 — `templates/…/instance.ts` 참고. 연결하지 않으면 칩 판정은 하되 성적(걸린 횟수)이 저장되지 않는다.
3. 칩을 넣는 화면은 아직 없다 — 서버 코드에서 `createChip`·`setChipStatus`(`chipStore.ts`)로 등록한다. 형식·한계는 TECHNICAL_REFERENCE §20.

## 1.8.0 에서 더할 일 (1.7.0 에서 올리는 경우)

1. `sql/009_visit_staff.sql`(스테이징 먼저, 008 뒤). 코드와 순서 무관 — 009 가 없으면 직원 구분 없이 집계한다.
2. 관리 화면 주소가 `/cms`·`/api/cms`, 로그인 화면이 `/cms/login` 이 아니면 `instance.ts` 에 `staffPathPrefixes`·`staffPublicPrefixes` 를 실제 주소로 준다(HOST_TODO).
3. 코드 교체 후 관제 화면 '전체 트래픽' 카드 확인 — 가운데 숫자는 실제 고객 수(명), 구역은 요청 건수('자동 프로그램' 구역 포함). '자동 프로그램 제외' 버튼은 없어졌다.

## 1.7.0 에서 더할 일 (1.6.0 에서 올리는 경우)

1. `sql/008_visit_automated.sql`(스테이징 먼저, 006 뒤). 코드와 순서 무관 — 008 이 없으면 관제 화면의 '자동 프로그램 제외' 버튼만 숨는다.
2. 코드 교체 후 관제 화면 '전체 트래픽' 카드와 '자동 프로그램 제외' 버튼 확인. 008 적용 전에 쌓인 방문 기록은 구분되지 않는다(보관 14일이 지나면 사라진다).

## 1.6.0 에서 더할 일 (1.5.0 에서 올리는 경우)

1. `sql/007_console_controls.sql`(스테이징 먼저, 006 뒤) → `sql-tools/verify.sql` 의 모든 행이 true.
2. 코드가 007 보다 먼저 나가도 된다 — 조치 표·비상 방어 칸을 못 읽으면 조치 없음·비상 방어 꺼짐으로 돌고, 콘솔의 새 버튼(1시간 제한·정상으로 표시·비상 방어·이전 학습으로 되돌리기)은 숨는다.
3. 연결 틀을 고쳐 쓰고 있으면 `templates/src/lib/server/guard/handle.ts` 의 `origin: readOrigin(...)` 한 줄(과 import)을 옮긴다 — 접속지 출처(나라·도시·통신망 번호)를 탐지 기록에 참고용으로 남기고, 관제 화면 행위 기록 맨 위에 '출처·우회로'로 보여 준다. 옮기지 않아도 동작에는 영향이 없다('수집된 출처 정보가 없습니다'로 표시). Vercel 이 아닌 환경(로컬 포함, `VERCEL=1` 없음)에서는 방문자가 값을 꾸며 보낼 수 있어 출처를 읽지 않는다 — 다른 호스팅이면 `origin.ts` 의 머리말 이름과 호스팅 환경 확인(`onHost`)을 그 호스팅사 것으로 바꾼다. 출처는 추정값으로만 표시하며 판단 근거로 쓰지 않는다. DB 변경 없음. 속도 제한 응답은 1.5.0 의 429 분기를 그대로 쓴다.

## 1.5.0 에서 더할 일 (1.4.0 에서 올리는 경우)

1. `sql/006_learned_response.sql`(스테이징 먼저, 005 뒤) → `sql-tools/verify.sql` 의 모든 행이 true.
2. 연결 틀을 고쳐 쓰고 있으면 `templates/src/lib/server/guard/handle.ts` 의 429 분기(`verdict.throttled`)와 `instance.ts` 의 `learnedExemptPrefixes` 를 옮긴다 — `HOST_TODO.md` 7절.
3. 코드가 006 보다 먼저 나가도 된다(대응 단계 칸을 못 읽으면 관찰만으로 돈다). 006 을 적용하면 기준이 찼을 때 속도 제한까지 스스로 켜진다 — 원치 않으면 적용 직후 `respond_enabled = false`.
