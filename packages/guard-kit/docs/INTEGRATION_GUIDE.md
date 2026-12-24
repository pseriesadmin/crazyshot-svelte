# 보안 관제 키트 — 이식 절차서 (AI 에이전트·개발자용, guard-kit 1.10.2 — 1.6.0 이후 판별 추가 작업은 `INSTALL.md` 의 "…에서 더할 일" 절과 이 문서 19절)

작성 2026-12-13(KST). 이 문서 하나를 위에서 아래로 따라가면 이식이 끝난다. 각 단계에는 **할 일 · 실행 명령 · 완료 기준 · 멈출 조건**이 있다.
동작 원리는 `TECHNICAL_REFERENCE.md`, DB 는 `DB_CONTRACT.md`.
표기: `<KIT>` = 이 키트 폴더의 경로, `<HOST>` = 받는 프로젝트의 루트.

---

## 0. AI 에이전트에게 주는 지시문 (그대로 붙여 넣기)

```text
<KIT>/docs/INTEGRATION_GUIDE.md 를 처음부터 끝까지 읽고, §1 부터 §13 까지 순서대로 이 프로젝트(<HOST>)에 보안 관제 키트를 이식해라.

지킬 것:
1. 단계마다 "완료 기준"을 실제 명령으로 확인하고, 확인한 출력(건수·통과 여부)을 보고에 적는다. 확인하지 못한 것은 "미확인"이라고 쓴다.
2. "멈출 조건"에 해당하면 진행하지 말고 사람에게 묻는다.
3. DB 는 스테이징에 먼저 적용하고 verify.sql 이 전부 ok 인 것을 본 뒤에만 운영에 적용한다. 운영 적용과 git 커밋·푸시·배포는 사람의 승인을 받은 뒤에 한다.
4. 코어 파일(src/lib/server/guard/ 의 types·ip·signatures·burst·promptInjection·store·guard·alert·rateLimit·index)은 고치지 않는다. 예외는 alert.ts 의 문자 문구 속 상호 4곳뿐이다. 호스트에 맞출 것은 instance.ts 와 라우트 쪽에서 한다.
5. 환경변수 값·전화번호·키를 코드·문서·로그·보고에 적지 않는다. 이름과 "있음/없음"만 다룬다.
6. 실제 문자·푸시가 나가는 동작(경보 시험 발송, 인증번호 발송)은 사람의 승인 없이 실행하지 않는다.
7. 기존 로그인·결제·세션 로직의 동작을 바꾸지 않는다. 이 키트의 연결은 "한 줄 추가"이며, 실패해도 기존 흐름이 그대로 진행돼야 한다.
8. 끝나면 §13 완료 정의 표를 항목별로 채워 보고한다.
```

---

## 1. 전제 조건 확인 (아무것도 바꾸지 않는다)

| # | 확인 | 명령 | 통과 기준 | 아니면 |
|---|---|---|---|---|
| 1-1 | SvelteKit 2 + Svelte 5 + TypeScript | `node -e "const p=require('<HOST>/package.json');const d={...p.dependencies,...p.devDependencies};console.log(d['@sveltejs/kit'],d.svelte,d.typescript,d['@supabase/supabase-js'],d.vitest)"` | kit `^2`, svelte `^5`, supabase-js `^2` 가 있다 | **멈춤** — 다른 프레임워크는 이 키트의 대상이 아니다. supabase-js 만 없으면 설치를 제안 |
| 1-2 | `$lib` 가 `src/lib` 다 | `svelte.config.js` 의 `kit.alias`·`files.lib` 확인 | 기본값 그대로 | 설치 경로를 손으로 옮겨야 한다 → **멈춤**(사람과 상의) |
| 1-3 | DB 이름 충돌 | 스테이징에서 `SELECT relname FROM pg_class WHERE relnamespace='public'::regnamespace AND relname LIKE 'security\_%';` 와 `SELECT proname FROM pg_proc WHERE pronamespace='public'::regnamespace AND (proname LIKE 'security\_%' OR proname='cms_security_summary');` | 0행 | 이미 있으면 **멈춤** — 같은 키트의 이전 버전인지(→ §16 업그레이드) 다른 것인지 확인 |
| 1-4 | 호스트가 서비스하는 경로 중 탐지 규칙과 겹치는 것 | `src/routes`·`static` 에서 `.php`·`.zip`·`.sql`·`.bak`·`/config.json`·`/wp-`·`/actuator`·`/console/` 검색 | 없음 | 있으면 기록해 두고 §7-6 에서 처리 |
| 1-5 | 기존 `src/hooks.server.ts` 모양 | 파일을 읽는다 | `handle` 이 하나거나 이미 `sequence` | 없으면 §5 에서 새로 만든다 |
| 1-6 | 배포 환경 | Vercel 인가, 다른 어댑터인가 | Vercel | 다른 어댑터면 §7-7(접속지)·§8(크론)을 그 환경에 맞춘다 |
| 1-7 | 기존 요청 제한·차단 장치 | `rateLimit`·`ratelimit`·`blocked` 검색 | — | 있으면 중복되지 않게 역할을 나눈다(§6-3) |
| 1-8 | 푸시·문자 발송 수단 | 호스트에 발송 함수가 있는가 | — | 없으면 경보는 "미연결"로 두고 진행(탐지·차단·횟수 제한은 동작) |

---

## 2. 미리 보기

```bash
node <KIT>/install.mjs <HOST> --dry
```

완료 기준: 마지막 줄이 `20개 복사 예정 … 0개 건너뜀`. **멈출 조건**: `건너뜀` 이 1개 이상이면 그 경로에 호스트 파일이 이미 있다 — 내용을 비교해 사람에게 보고한다(`--force` 를 임의로 쓰지 않는다).

옵션: `--with-secrets`(인증번호·링크 해시 보조, §6-4) · `--with-cms`(대시보드, §10) · `--without=tests,host-tests,api` · `--adapter=origin`(원본 어댑터 — 크레이지샷과 같은 호스트 모듈이 있을 때만).

## 3. 설치

```bash
node <KIT>/install.mjs <HOST>
```

완료 기준: `20개 복사`, `<HOST>/.guard-kit.json` 생성. 다시 실행하면 `0개 복사 · 20개 이미 같음`.
설치된 것: 코어 10 · 연결 틀 4(`instance`·`background`·`handle`·`integrations`) · 크론 1 · 시험 5.
이 시점에 빌드는 통과해야 한다(연결 틀은 호스트 모듈을 import 하지 않는다):

```bash
cd <HOST> && npx vitest run src/__tests__/server/guard
```

완료 기준: 5파일 통과(107건 — 2026-12-16 빈 호스트 측정값. 호스트 설정에 따라 파일 수는 같고 건수도 같아야 한다).
실패하면 §14-1.

---

## 4. DB

### 4-1. 적용 (스테이징 먼저)

`<KIT>/sql/001_security_guard.sql` → `002_security_alert.sql` → `003_rate_limit.sql` → `004_console_queries.sql` 순서(004 는 대시보드를 쓸 때만 필요). 호스트가 마이그레이션 번호 체계를 쓰면 네 파일을 **새 번호의 마이그레이션으로 복사**해 그 체계로 적용한다(내용은 바꾸지 않는다).
**멈출 조건**: 적용 대상이 운영 DB 인지 스테이징인지 확실하지 않으면 멈춘다. 프로젝트 id 를 매번 다시 확인한다.

### 4-2. 경보 수신자 함수

`<KIT>/sql-tools/recipients.example.sql` 을 호스트의 관리자 표에 맞게 고쳐(표 이름·등급 조건·삭제/정지 제외) 적용한다. 호스트 스키마를 읽고 결정하되, **누가 보안 경보를 받는가는 사람이 정한다** → 조건을 제안하고 확인받는다.
확인(건수만):

```sql
SELECT count(*) AS recipients, count(phone) AS with_phone FROM public.security_alert_recipients();
```

완료 기준: 사람이 기대한 인원과 같다. 0명이면 경보는 발송되지 않는다(탐지·차단은 동작).

### 4-3. 권한·구조 확인

`<KIT>/sql-tools/verify.sql` 실행. 완료 기준: **모든 행 `ok = true`**(77행. 4-2 를 건너뛰었다면 "경보 수신자 함수를 … 교체함" 1행, 004 를 생략했다면 그 함수 2개의 6행만 false).

| false 인 항목 | 고치는 법 |
|---|---|
| 표·함수·컬럼 "존재" | 해당 SQL 파일이 적용되지 않았다 — 순서대로 다시 적용 |
| "RLS 켜짐" | `ALTER TABLE public.<표> ENABLE ROW LEVEL SECURITY;` |
| "정책 0건" | 누가 정책을 추가했다 — 이 표들은 서버 전용이다. `DROP POLICY <이름> ON public.<표>;` (사람 확인 후) |
| "브라우저 역할 … 권한 없음" | `REVOKE ALL ON public.<표> FROM PUBLIC, anon, authenticated;` / 함수는 `REVOKE ALL ON FUNCTION … FROM PUBLIC, anon, authenticated;` / 시퀀스는 `REVOKE ALL ON SEQUENCE … FROM PUBLIC, anon, authenticated;` — 프로젝트의 기본 권한(default privileges)이 새 객체에 자동으로 권한을 주는 환경에서 생긴다 |
| "서버 역할 … 있음" | `GRANT SELECT, INSERT, UPDATE, DELETE ON public.<표> TO service_role;` / `GRANT EXECUTE ON FUNCTION … TO service_role;` |
| "SECURITY DEFINER + search_path" | 함수를 키트 SQL 로 다시 만든다 |

### 4-4. 동작 시험 (스테이징만)

`<KIT>/sql-tools/smoke.sql` 을 한 세션으로 실행. 완료 기준: 예외 없이 끝남(`guard-kit smoke: 통과` 알림). 마지막이 `ROLLBACK` 이라 아무것도 남지 않는다. 운영에서는 실행하지 않는다.

### 4-5. 운영 적용

스테이징 4-1~4-4 가 끝난 뒤, **사람의 승인을 받고** 운영에 4-1 → 4-2 → 4-3. 코드 배포(§12)보다 **먼저** 끝낸다.

---

## 5. hooks 연결

`<HOST>/src/hooks.server.ts`:

```ts
import { sequence } from '@sveltejs/kit/hooks'
import { guardHandle } from '$lib/server/guard/handle'

// 기존 handle 의 이름만 바꾼다(내용은 그대로): export const handle = … → const appHandle: Handle = …
export const handle = sequence(guardHandle, appHandle)
```

- 이미 `sequence(a, b)` 면 `sequence(guardHandle, a, b)` — **맨 앞**(차단된 접속지가 세션 조회·DB 작업을 거치지 않게).
- `hooks.server.ts` 가 없으면 `export const handle = guardHandle` 로 새로 만든다.
- 기존 handle 안에 `try/catch` 로 전체를 감싸 오류 응답을 만드는 코드가 있어도 그대로 둔다. `guardHandle` 은 스스로 예외를 삼킨다.
- `sequence` 를 쓰기 어려운 구조면 `handle.ts` 의 본문(검사 → 403)을 기존 handle 의 첫 줄에 넣는다. `event.isSubRequest` 제외 조건을 반드시 함께 옮긴다.

완료 기준: 타입 검사 통과 + `node <KIT>/doctor.mjs <HOST>` 의 `[4. hooks 연결]` 이 ✅.
**멈출 조건**: 호스트가 hooks 파일을 "변경 금지"로 관리하면 사람의 승인을 받는다.

---

## 6. 라우트 연결

세 연결 모두 **한 줄 추가**이고, 실패해도 기존 흐름이 그대로 진행된다. 접속지는 `event.getClientAddress()`(또는 `clientIp(event)` — `$lib/server/guard/handle`).

### 6-1. 로그인 실패 보고

대상: 비밀번호 로그인 액션·API, 관리자 로그인. (소셜 로그인 콜백은 대상이 아니다.)

```ts
import { reportLoginFailure } from '$lib/server/guard/integrations'
import { clientIp } from '$lib/server/guard/handle'

// 비밀번호가 틀렸다고 판정한 직후(실패 응답을 돌려주기 전)
await reportLoginFailure(clientIp(event), { path: event.url.pathname, userAgent: event.request.headers.get('user-agent') ?? '' })

// 호스트에 "N회 실패 시 잠금"이 있고, 잠긴 상태에서 또 시도했을 때
await reportLoginFailure(clientIp(event), { locked: true, path: event.url.pathname })
```

- 이메일·비밀번호를 넘기지 않는다. 화면이 여러 개면 `signaturePrefix: 'admin_login'` 처럼 구분한다.
- 로그인 **성공**에는 아무것도 하지 않는다.
- 완료 기준: doctor `[8]` 에 "로그인 실패 보고 연결: N곳".

### 6-2. AI 채팅 입력 검사 (AI 채팅 기능이 있을 때만)

```ts
import { inspectChatMessage } from '$lib/server/guard/integrations'

const inspection = await inspectChatMessage(clientIp(event), userText, { path: event.url.pathname, userId })
if (inspection.skipAi) {
  // 메시지는 정상 접수(저장·상담원 전달)하고 AI 호출만 건너뛴다. 사용자에게는 평소의 "상담원이 확인합니다" 류 안내를 돌려준다.
} else {
  // 평소대로 AI 호출
}
```

- 사용자에게 "조작 시도로 판단했다"고 알리지 않는다. 메시지를 버리지도 않는다.
- `userText` 는 사용자 입력만 넣는다(시스템 프롬프트·이전 대화를 합친 문자열이 아니다).
- 이것은 입력 쪽 1차 방어다. 모델이 쓸 수 있는 도구·데이터 범위를 서버에서 사용자 권한으로 제한하는 일은 호스트의 몫이다.

### 6-3. 횟수 제한

걸 곳(우선순위 순): ① 문자·이메일을 **발송**하는 API(인증번호·초대·알림) ② 계정 존재 여부가 드러날 수 있는 API(가입 여부 확인·아이디 찾기·비밀번호 재설정) ③ 인증번호 **검증** API ④ AI 호출·외부 유료 API 를 부르는 API ⑤ 로그인.

```ts
import { allowRequest, ipRateKey } from '$lib/server/guard/integrations'

const ip = ipRateKey(clientIp(event))
if (!(await allowRequest([
  { bucket: 'otp_send_ip_hour',    key: ip,    windowSeconds: 3600, max: 20 },
  { bucket: 'otp_send_phone_hour', key: phone, windowSeconds: 3600, max: 5 },
  { bucket: 'otp_send_phone_min',  key: phone, windowSeconds: 60,   max: 1 },
]))) {
  return json({ ok: false, error: '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.' }, { status: 429 })
}
```

규칙: bucket 이름 40자 이하·기능별 고유 / 접속지 기준 + 대상 기준을 함께 / 일치·불일치를 응답으로 구분하지 않는 경로는 **일치 여부 확인 전에** 센다 / 초과 응답에 남은 시간·한도를 넣지 않는다 / 한도 숫자는 사람에게 제안하고 확인받는다(원본의 값은 `CRAZYSHOT_AS_BUILT.md §5` 참고).
호스트에 인스턴스 메모리 방식의 기존 제한이 있으면 지우지 말고 사람에게 "이것으로 대체할지" 묻는다.
완료 기준: doctor `[8]` 에 "횟수 제한 연결: N곳" + 스테이징에서 한 경로를 한도+1회 호출해 429 확인(§11-4).

### 6-4. 인증번호·일회용 링크 해시 (선택, `--with-secrets`)

호스트가 인증번호·초대/복구 링크 값을 DB 에 **원문으로** 저장하고 있을 때만. `TECHNICAL_REFERENCE.md §10` 의 2단계 절차를 따른다(해시 칸 추가 → 코드 배포 → 원문 금지). 호스트의 인증 표를 바꾸는 일이므로 **별도 작업으로 계획을 세워 사람의 승인을 받는다** — 이 키트 이식과 한 번에 하지 않는다.

---

## 7. 어댑터 채우기 — `src/lib/server/guard/instance.ts`

채운 뒤 해당 `GUARD_KIT_TODO(n)` 주석을 지운다(doctor 가 남은 것을 알려준다).

### 7-1. `GUARD_KIT_TODO(4)` 환경변수 이름
기본: `PUBLIC_SUPABASE_URL`(없으면 `SUPABASE_URL`) · `SUPABASE_SERVICE_ROLE_KEY` · `GUARD_ALLOW_IPS`(선택) · `GUARD_EMERGENCY_PHONE`(선택) · `GUARD_HASH_KEY`(선택, 방문자 해시 열쇠 — 없으면 `CRON_SECRET` 에서 파생). 호스트가 다른 이름을 쓰면 `readEnv` 안만 고친다. service_role 키는 반드시 `$env/dynamic/private`(또는 `static/private`)에서만 읽는다.
호스트에 이미 service_role 클라이언트를 만드는 함수가 있으면 `getGuardAdmin` 이 그것을 돌려주게 해도 된다(반환 형 `SupabaseClient | null` 유지).

### 7-2. `GUARD_KIT_TODO(1)` 보호할 관리자 접속지
호스트에 관리자 로그인 기록 표가 있으면 "최근 7일 접속지 목록"을 돌려준다(주석의 예시 참고). 없으면 빈 배열로 두고, 사무실 고정 IP 를 `GUARD_ALLOW_IPS` 나 설정의 예외 IP 에 넣는다.

### 7-3. `GUARD_KIT_TODO(2)` 푸시
호스트의 푸시 발송 함수를 **동적 import** 로 연결하고, 실제 전달된 사용자 id 의 `Set<string>` 을 돌려준다. 개인의 알림 수신 설정과 무관하게 보내는 경로여야 한다. 발송 함수가 전달 결과를 알려 주지 않으면 "시도한 전원"을 돌려주되 그 사실을 주석에 적는다.

### 7-4. `GUARD_KIT_TODO(3)` 문자
`sendSms(phone, text)` 는 실패 시 throw, `isSmsConfigured()` 는 발송 키 환경변수 존재 여부. 그리고 **`alert.ts` 의 `[크레이지샷]` 4곳을 호스트 상호로 바꾼다**(`ALERT_SMS_TEXT` 3개 + `GUARD_DOWN_NOTICE.smsText`). 단문 한도(90바이트)를 넘지 않게 한다. 키트의 시험은 상호 문자열을 직접 비교하지 않으므로(2026-12-13 확인) 이 수정으로 시험이 깨지지 않는다.

### 7-5. 폭주 규칙을 호스트 경로로
기본 규칙의 경로 접두사는 원본 것이다(`/api/search`·`/api/auth`·`/cms/login`·`/api/checkout`·`/api/reservations`·`/api/cart`·`/api/chat/message`). 호스트 경로가 다르면:

```ts
import { DEFAULT_BURST_RULES, type BurstRule } from './burst'
const burstRules: BurstRule[] = [
  DEFAULT_BURST_RULES[0],                                    // 전체 240/분(관찰)
  { group: 'auth', prefixes: ['/api/login', '/admin/login'], limit: 20, windowMs: 60_000, signature: 'burst_auth' },
  { group: 'search', prefixes: ['/api/products/search'], limit: 90, windowMs: 60_000, signature: 'burst_search' },
]
export const guard = createGuard({ /* … */ burstRules })
```

### 7-6. 탐지 규칙과 겹치는 정상 경로(§1-4 에서 찾은 것)
정상 경로가 `probe_*` 에 걸리면: 그 경로를 바꾸는 것이 1순위다. 바꿀 수 없으면 사람과 상의해 코어 `signatures.ts` 의 해당 규칙을 조정하고(코어 수정 — 업그레이드 때 손으로 합친다), 그 사실을 호스트 문서에 남긴다.

### 7-7. 접속지가 진짜 클라이언트 주소인가
Vercel 어댑터는 `getClientAddress()` 가 실제 주소를 준다. 다른 프록시·어댑터(adapter-node 등)는 그 어댑터의 주소 헤더 설정을 확인한다. **모든 요청의 접속지가 같은 값(프록시 주소)으로 찍히면 한 번의 자동 차단이 전체 사용자를 막는다** → 배포 후 §11-5 에서 반드시 확인한다.

### 7-8. 경보를 쓰지 않을 때
그대로 둔다(푸시 미연결·문자 미설정이면 발송 없이 결과만 기록된다). 수신자 함수도 0명 그대로 두면 경보 단계가 일찍 끝난다.

완료 기준: 타입 검사 통과 · `npx vitest run src/__tests__/server/guard` 통과 · doctor `[2]`·`[3]` 에 ❌ 없음.

---

## 8. 정리 크론

`<HOST>/vercel.json`:

```json
{ "crons": [
  { "path": "/api/cron/security-cleanup", "schedule": "40 2 * * *" },
  { "path": "/api/cron/security-learn", "schedule": "20 18 * * *" }
] }
```

(UTC 기준 — 한국 시각 매일 11:40. 기존 `crons` 배열이 있으면 항목만 추가.) 환경변수 `CRON_SECRET` 이 배포 환경에 있어야 한다(Vercel 이 `Authorization: Bearer` 로 붙여 보낸다).
보관 기간은 라우트의 `p_days: 14`. 호스트 방침에 맞게 바꾼다(DB 하한 7일).
Vercel 이 아니면 같은 주소를 하루 1회 부르는 수단을 쓰거나, DB 의 `pg_cron` 으로 `SELECT public.security_events_cleanup(14);` 를 등록한다.
완료 기준: doctor `[5]` ✅. 배포 후 `curl -s -o /dev/null -w "%{http_code}" https://<배포 주소>/api/cron/security-cleanup` → `401`(비밀값 없이 부르면 거절).

## 9. 환경변수

| 이름 | 필수 | 어디에 | 뜻 |
|---|---|---|---|
| `PUBLIC_SUPABASE_URL` 또는 `SUPABASE_URL` | 필수 | 모든 환경 | 프로젝트 주소 |
| `SUPABASE_SERVICE_ROLE_KEY` | 필수 | 서버 전용 | 없으면 관제가 조용히 꺼진다 |
| `CRON_SECRET` | 크론 사용 시 | 배포 환경 | 정리 크론 인증 |
| `GUARD_ALLOW_IPS` | 선택 | 서버 | 쉼표 구분 예외 IP |
| `GUARD_EMERGENCY_PHONE` | 선택 | 서버 | 관제 작동 이상 때 문자 받을 번호 |
| `GUARD_HASH_KEY` | 선택(권장) | 서버 | 방문자 해시 열쇠(32자 이상 임의 값). 없으면 `CRON_SECRET` 에서 파생, 둘 다 없으면 방문 요약 수집·학습을 하지 않는다. 바꾸면 그 전 요약과 이어지지 않는다 |
| (호스트의 문자·푸시 키) | 경보 사용 시 | 서버 | 7-3·7-4 |

확인은 **이름만**: doctor `[6]`. 배포 환경(Vercel)의 값은 사람이 직접 넣는다.

---

## 10. CMS 대시보드 (선택 — `--with-cms`)

원본 대시보드(`/cms/set/security`)는 크레이지샷 관리자 화면 부품에 의존한다. 그대로는 빌드되지 않는다. 두 길 중 하나:

- **쓰지 않는다(권장 시작점)**: `DB_CONTRACT.md §6` 의 SQL 로 운영한다. 나중에 호스트의 관리자 화면에 맞춰 새로 만든다.
- **옮긴다**: `node <KIT>/install.mjs <HOST> --with-cms` 후 `HOST_TODO.md §3` 의 교체 목록을 전부 처리한다(권한 확인 함수 2·감사 기록·KPI 카드·쪽 번호·펼침 화살표·토스트·CSS 토큰·`$types`). doctor `[2]` 가 남은 호스트 모듈을 알려준다.

대시보드의 서버 계약(옮기거나 새로 만들 때 지킬 것): 열람과 조작의 권한을 나눈다(원본: 열람 매니저 이상, 조작 최고관리자) · 수동 차단은 **요청자 자신의 접속지·예외 IP·사설 주소를 거절**한다 · 차단/해제/설정 저장 뒤 `guard.markBlocked`/`markUnblocked`/`invalidateState` 와 `guardAlerter.invalidateSettings()` 를 부른다 · 조작을 호스트의 감사 기록에 남긴다 · 시험 발송은 `guardAlerter.sendTest(본인 id)`.

---

## 11. 검증

### 11-1. 점검 도구

```bash
node <KIT>/doctor.mjs <HOST>
```

완료 기준: `실패 0`. `확인 필요` 는 하나씩 읽고 "의도한 것"(예: 경보 미연결)인지 판단해 보고에 적는다. 배포 직전에는 `--strict` 로 0·0 을 목표로 한다.

### 11-2. 시험·타입

```bash
cd <HOST> && npx vitest run src/__tests__/server/guard && npx svelte-check   # 또는 호스트의 타입 검사 명령
```

### 11-3. 로컬에서 볼 수 있는 것 / 없는 것

**로컬(127.0.0.1)에서는 탐지·차단이 동작하지 않는다** — 사설·루프백 주소는 항상 통과이기 때문이다. 로컬에서는 "서버가 뜨고 페이지가 평소처럼 열린다 + 콘솔에 `[guard]` 오류가 없다"까지만 본다. 탐지 확인은 배포 환경(프리뷰·스테이징)에서 한다.

### 11-4. 배포 환경에서의 동작 확인 (스테이징·프리뷰, 사람 승인 후)

```bash
curl -s -o /dev/null -w "%{http_code}\n" "https://<스테이징 주소>/.env"          # 호스트의 평소 404 가 나오면 정상(차단이 아니다)
```

```sql
-- 방금 요청이 기록됐는가(건수와 분류만 본다)
SELECT category, signature, severity, score, count(*) FROM public.security_events
 WHERE created_at > now() - interval '5 minutes' GROUP BY 1,2,3,4 ORDER BY 5 DESC;
```

완료 기준: `probe / probe_env_file / 2 / 30` 행이 보인다.
횟수 제한: 6-3 을 건 경로를 한도+1회 호출 → 마지막이 429.
⚠ 시험하는 사람의 접속지에 점수가 쌓인다. 같은 징후는 1분에 한 번만 기록되므로 한두 번의 시험으로 차단되지는 않지만, 여러 종류를 연달아 시험하면 차단될 수 있다. 차단되면: `SELECT public.security_unblock_ip('<접속지>', NULL);` 후 최대 30초 대기. 시험 전에 자기 접속지를 예외 IP 에 넣어 두면 **탐지도 되지 않으므로** 넣지 않는다.

### 11-5. 접속지 확인 (배포 직후 1회, 필수)

```sql
SELECT count(DISTINCT ip_address) AS distinct_ips, count(*) AS events FROM public.security_events WHERE created_at > now() - interval '1 hour';
```

이벤트가 여럿인데 `distinct_ips` 가 1 이고 그 값이 사설 주소·프록시 주소처럼 보이면 §7-7 문제다 → **즉시 `auto_block` 을 끄고**(`UPDATE public.security_guard_settings SET auto_block=false WHERE id=1;`) 주소 설정을 고친다.

### 11-6. 경보 (사람 승인 후, 실제 발송)

대시보드의 시험 발송 또는 서버에서 `guardAlerter.sendTest(<본인 user id>)`. 수신 확인은 사람이 한다. 결과는 `security_alert_deliveries` 의 `status`·`detail` 로 본다.

---

## 12. 배포 순서 (반드시 이 순서)

1. **운영 DB**: 001 → 002 → 003 → 004 → 005 → (006 ~ 011 번호 순서대로 — `INSTALL.md` 판별 절) → 수신자 함수 → `verify.sql` 전부 ok (005 는 코드보다 늦어도 오류 없음 — 그동안 함정만 켜진 채 수집·학습은 꺼져 있다)
2. 배포 환경 환경변수 확인(이름)
3. **코드 배포**(커밋·병합·배포는 사람이 실행하거나 승인)
4. 배포 직후: 주요 페이지 200 · §8 크론 401 · §11-5 접속지 확인 · 런타임 로그에 `[guard]` 오류 없음
5. 하루 뒤: 정리 크론 실행 기록, `cms_security_summary(24)` 로 오탐 점검(정상 고객 경로가 상위 시그니처에 없는지)

코드가 DB 보다 먼저 나가면: 요청은 통과하지만(fail-open) 관제는 동작하지 않고 3분 뒤 작동 이상 알림이 나간다. 원본 프로젝트는 이 순서가 뒤집혀 다른 기능(인증번호 저장)이 실패한 적이 있다(`CRAZYSHOT_AS_BUILT.md §7`) — **DB 먼저**.

처음 며칠은 `auto_block=false` 로 "기록만" 운영하며 오탐을 보고 켜는 방법도 있다 → 사람에게 선택지를 제시한다.

---

## 13. 완료 정의 (보고 양식)

| # | 항목 | 확인 방법 | 결과 |
|---|---|---|---|
| 1 | 설치 20개(+선택 그룹) | `.guard-kit.json`, 재실행 시 "이미 같음" | |
| 2 | 스테이징 DB 4개 파일 + 수신자 함수 | `verify.sql` ok 행 수 / 전체 | |
| 3 | 스테이징 `smoke.sql` | 통과 여부 | |
| 4 | hooks 맨 앞 연결 | doctor [4] | |
| 5 | 로그인 실패 보고 | 연결한 파일 목록 | |
| 6 | AI 채팅 검사 | 연결한 파일 또는 "해당 없음" | |
| 7 | 횟수 제한 | 연결한 경로 × bucket × 한도 표 | |
| 8 | 어댑터 TODO 4곳 | 채움 / 의도적 미연결(사유) | |
| 9 | 문자 문구 상호 교체 | doctor [7] | |
| 10 | 크론 등록 | doctor [5] | |
| 11 | 시험·타입 검사 | 통과 건수 | |
| 12 | doctor | 실패 0 · 확인 필요 N(각 사유) | |
| 13 | 운영 DB 적용 | 사람 승인 여부·`verify.sql` 결과 | |
| 14 | 배포 후 확인(§12-4) | 각 항목 결과 | |
| 15 | 하지 않은 것·미확인 | 목록 | |

---

## 14. 문제 해결

| # | 증상 | 원인 | 해결 |
|---|---|---|---|
| 14-1 | `Cannot find module '$lib/…'` (시험) | vitest 가 `$lib` 를 모른다 | 호스트의 vite 설정이 `sveltekit()` 플러그인을 쓰는지 확인. 별도 vitest 설정이면 `resolve.alias` 에 `$lib` 추가 |
| 14-2 | `Cannot find module '$env/dynamic/private'` (시험) | `instance.ts` 를 직접 불러오는 시험이 SvelteKit 플러그인 없이 돈다 | 14-1 과 같다. 키트의 시험은 `instance` 를 가짜로 바꿔 끼우므로 SvelteKit 플러그인이 있으면 발생하지 않는다 |
| 14-3 | 배포 후 아무것도 기록되지 않는다 | ① service_role 환경변수 없음 ② hooks 미연결 ③ `enabled=false` ④ DB 미적용 ⑤ 시험한 접속지가 예외·사설 | doctor [4]·[6] → `SELECT enabled FROM security_guard_settings` → 런타임 로그 `[guard] 상태 조회 실패` 검색 |
| 14-4 | 모든 접속지가 같은 값 | 프록시 주소가 찍힘 | §7-7·§11-5 |
| 14-5 | 정상 고객이 차단됐다 | 공유 주소 또는 정상 경로가 탐지 규칙과 겹침 | 해제 → `SELECT signature, count(*) FROM security_events WHERE ip_address='<접속지>' GROUP BY 1` 로 원인 시그니처 확인 → 예외 IP 또는 §7-5·§7-6 |
| 14-6 | 직원이 관리자 화면을 열면 `empty_user_agent` 가 쌓인다 | 서버 내부 호출을 검사하고 있다 | `event.isSubRequest` 제외 조건이 빠졌다(§5) |
| 14-7 | 경보가 오지 않는다 | 수신자 0명 / 경보 꺼짐 / 푸시·문자 미연결 / 재경보 간격 안 | `security_alert_recipients()` 건수 → 설정의 `alert_*` → `security_alert_logs`·`deliveries` 의 `detail` |
| 14-8 | 경보 문자만 오지 않는다 | `no_config`·`no_phone`·`recipient_cap`·`channel_off` | `deliveries.detail` 값대로 |
| 14-9 | 횟수 제한이 걸리지 않는다 | 스위치 꺼짐 / DB 오류(허용 처리) / bucket 이름 40자 초과 | `rate_limit_enabled` → 로그 `[rate-limit]` → 이름 길이 |
| 14-10 | 정리 크론이 401 | `CRON_SECRET` 없음·불일치 | 배포 환경 변수 |
| 14-11 | 정리 크론이 500 | 표가 없다(일부만 적용·되돌림) | `verify.sql` |
| 14-12 | `permission denied for function security_…` | 브라우저 키(anon)로 호출했다 | 이 함수들은 서버 전용이다 — `getGuardAdmin()` 클라이언트로만 부른다 |
| 14-13 | 관제 작동 이상 알림이 왔다 | 인스턴스가 3분 넘게 설정을 읽지 못함 | DB 상태·환경변수·`verify.sql`. 로컬 개발 서버에서 DB 가 끊겨도 실제 문자가 나갈 수 있다 — 로컬에는 비상 번호·문자 키를 두지 않는다 |
| 14-14 | 설치기가 "건너뜀"을 낸다 | 설치 뒤 고친 파일 | 정상(보호). 키트 쪽 변경을 손으로 합치거나, 버려도 되면 `--force` |

## 15. 제거·되돌리기

1. hooks 에서 `guardHandle` 을 빼고, 라우트의 헬퍼 호출을 지운다 → 배포.
2. `vercel.json` 의 크론 항목 삭제.
3. `node <KIT>/install.mjs <HOST> --uninstall` — 설치 뒤 고친 파일(`instance.ts` 등)은 남으니 손으로 지운다.
4. DB: `<KIT>/sql-tools/rollback.sql`(기록·이력이 모두 지워진다 — 사람 승인).

급할 때 코드를 건드리지 않고 끄는 법: `UPDATE public.security_guard_settings SET enabled=false WHERE id=1;`(최대 30초 뒤 전 인스턴스 통과).

## 16. 업그레이드 (키트 새 버전)

1. `<KIT>/README.md` "최근 변경" 표에서 DB 변경 여부·호스트 영향을 읽는다.
2. DB 변경이 있으면 스테이징 → 운영 순으로 **먼저** 적용. 이미 적용한 파일을 다시 실행했다면 수신자 함수와 뒤 번호 파일을 다시 적용한다(`DB_CONTRACT.md §1`).
3. `node <KIT>/install.mjs <HOST>` — 손대지 않은 파일만 새 버전으로 올라간다("업그레이드 N개"). "건너뜀"(고친 파일: 보통 `instance.ts`·`alert.ts`)은 키트의 새 파일과 비교해 손으로 합친다.
4. §11 검증.

1.2.0 에서 올라오는 호스트: 대시보드를 쓰면 `sql/004` 를 **코드보다 먼저** 적용한다(001~003 은 다시 실행하지 않는다). 손대지 않은 코어·대시보드는 자동으로 올라가고, 상호를 바꾼 `alert.ts` 는 건너뛰어진다(합치지 않아도 동작한다). 대시보드를 호스트에 맞게 고쳤다면 손으로 합친다.

1.1.0 에서 올라오는 호스트: `instance.ts` 는 이미 고친 파일이라 건너뛰어진다(그대로 써도 된다). 새로 생기는 것은 `rateLimit.ts`·`background.ts`·`handle.ts`·`integrations.ts`·시험 2개와 `sql/003`. hooks 를 `guardHandle` 로 바꿀지는 선택이다(기존 인라인 블록도 그대로 동작한다).

---

## 17. 함정 주소·방문 요약 수집·탐지 기록 학습 (1.4.0)

차단 규칙을 바꾸지 않는 추가 기능이다. 함정 주소만 "즉시 차단"이고, 수집·학습은 **기록만** 한다.

### 17-1. 할 일 (순서대로)

1. **함정 주소가 호스트의 실제 화면과 겹치지 않는지 확인**: `ls src/routes | grep -E '^(backup-admin|admin-export|internal-api)$'` → 결과가 없어야 한다. 있으면 `instance.ts` 의 `createGuard({ …, decoyPaths: [...] })` 로 다른 주소를 준다(소문자·숫자·`.`·`-`·`_`·`/` 만, `/` 뒤 3자 이상).
2. **`static/robots.txt`** 의 `User-agent: *` 묶음에 함정 주소마다 `Disallow: <주소>` 한 줄(끝에 `/` 없이)(INSTALL §7-2). 화면·사이트맵·링크 어디에도 이 주소를 적지 않는다.
3. **DB**: `sql/005_learning.sql`(스테이징 먼저) → `verify.sql`.
4. **연결 틀**: 새로 설치했으면 할 일이 없다. 1.3.0 이하에서 `handle.ts`·`instance.ts` 를 고쳐 쓴 호스트는 설치기가 그 파일을 건너뛰므로 키트의 `templates/` 와 비교해 `guard.observe(...)`(응답 뒤, try/catch 안)와 `visitHash`·`onVisitFlush` 를 합친다.
5. **크론**: `/api/cron/security-learn` 매일 1회(§8). `Authorization: Bearer <CRON_SECRET>`.
6. **환경변수**: `GUARD_HASH_KEY`(권장).

### 17-2. 완료 기준

- `npx vitest run src/__tests__/server/guard` 통과(`decoy.test.ts` 가 실제 화면과 겹침·robots.txt 누락을 잡는다).
- doctor `[5]` 에 학습 크론·함정 주소 ✅.
- 배포 환경(스테이징, 사람 승인 후)에서 함정 주소를 한 번 요청 → `security_events` 에 `decoy_trap_path`, `security_blocked_ips` 에 60분 차단 1건. **시험한 접속지는 관제 화면 또는 `security_unblock_ip` 로 풀어 준다**(직원 접속지·예외 IP 에서는 기록만 되고 막히지 않는다).
- 수집: 배포 몇 분 뒤 DB_CONTRACT §6 의 방문 요약 조회에 줄이 생긴다. 학습: 다음 날 `security_learn_models` 에 한 줄(`skipped / too_few_attacks` 도 정상 — 차단이 유지된 접속지가 5곳 쌓이기 전에는 배우지 않는다).

### 17-3. 지켜야 할 것

- 학습 점수(`shadow_score`)로 차단·지연·추가 인증을 걸지 않는다. 그렇게 바꾸려면 오탐 측정(최소 1~2주 관찰)과 사람 승인이 먼저다.
- 방문 요약·학습 요약에 주소·검색어·기기 정보 원문이나 접속지를 넣는 칸을 추가하지 않는다.
- 함정 주소에서 가짜 화면·가짜 자료를 돌려주거나 상대를 역으로 조사하지 않는다(그냥 차단 응답).
- 끄기: `security_learning_settings` 의 해당 칸을 false(최대 30초 뒤 반영). 표를 지우면 함정만 켜진 기본값으로 돈다.

## 18. 행동 판별·단계별 대응 (1.5.0)

1. **DB**: `sql/006_learned_response.sql`(스테이징 먼저) → `verify.sql`. 코드가 먼저 나가도 관찰만으로 돈다.
2. **연결 틀**: `handle.ts` — 차단(403) 분기 뒤에 `if (verdict.throttled) return new Response(GUARD_THROTTLE_MESSAGE, { status: 429, headers: { 'retry-after': String(verdict.throttled.retryAfterSec), … } })`. 이 응답은 `observe` 에 넣지 않는다(재시도가 의심을 스스로 늘리지 않게).
3. **빼 둘 주소**: `instance.ts` 의 `learnedExemptPrefixes` — 관리자 화면·기능과 결제·서명·인증 흐름. 앞머리 일치(`/checkout` 은 `/checkout/…` 에만, `/checkout-guide` 는 아님).
4. **승인 절차**: 차단 단계는 호스트가 만든 승인 화면·절차에서만 올린다. 승인자 권한 확인 → `fetchLatestReadiness`(최근 판단이 승인 요청을 유지하는지) → `setResponseMode({ mode: 'block', reason: 'approved', by })`. `NOT_READY` 는 "지금은 올릴 수 없음"으로 안내한다.
5. **확인**: 매일 작업 응답의 `behavior`·`mode`·`modeReason`·`blockRequested`, `security_learn_models.readiness`(판단 근거·`truncated` — 방문 요약이 읽기 상한에 닿았는지).
6. **끄기**: `respond_enabled = false`.

하지 말 것: 학습 점수만으로 차단하는 분기 추가 · 승인자 없이 `block` 을 쓰는 경로 · 속도 제한을 저장·결제 요청(POST 등)까지 넓히기 · 방문 요약에 원문 칸 추가.

## 19. 직원 표시 보완·실제 주소 보호 (1.10.1)

DB 변경 없음.

1. **연결 틀**: `handle.ts` 가 요청 정보에 `dataRequest: event.isDataRequest` 를 싣는다(검사·관찰 양쪽이 같은 요청 정보를 쓴다). 고쳐 쓴 `handle.ts` 는 설치기가 건너뛰므로 직접 옮긴다. SvelteKit 이 아닌 호스트는 "화면을 그리지 않고 데이터만 돌려주는 요청"에 `true` 를 준다.
2. **직원 표시 기준**: 직원만 여는 주소(`staffPathPrefixes`, 로그인 없이 열리는 `staffPublicPrefixes` 제외)에서 요청 방식이 GET·HEAD·POST·PUT·PATCH·DELETE 이고 응답이 2xx 이며 화면 데이터 요청이 아닐 때만 표시한다. 호스트의 관리 주소가 로그인 전에도 2xx 를 내는 다른 길이 있으면 `staffPublicPrefixes` 에 넣는다.
3. **실제 주소 보호**: 스스로 만든 주소 칩(`source = auto`, `pathPrefix`/`pathExact`)이 보는 주소에서 정상 화면(GET · 2xx)이 나가면 그 칩의 '보호 대상에 걸린 횟수'로 센다 — 시험 중이면 적용하지 않고, 적용 중이면 끈다. 사람이 등록한 칩과 접속 프로그램 이름(UA) 칩은 세지 않는다.
4. **호스트 화면 점검(키트 밖)**: 관리 화면의 권한 확인이 레이아웃 load 에만 있으면, 화면 데이터 요청으로 그 확인을 건너뛴 채 각 화면의 load 만 실행될 수 있다. 데이터를 읽는 서버 load 마다 읽기 전에 `await parent()` 를 부르거나, hooks 에서 관리 주소의 읽기 요청을 직원만 통과시킨다. 관리 화면 폴더 전체를 읽어 이를 확인하는 소스 점검 시험을 두기를 권한다.
5. **확인**: 로그인하지 않은 상태로 관리 화면의 데이터 요청을 보내 이동 응답만 오는지(스테이징에서), 그 뒤 방문 요약에 직원 표시가 생기지 않는지.

하지 말 것: 주소 끝의 `/__data.json` 으로 데이터 요청을 가리기(hooks 에는 떼어진 주소가 온다) · 직원 표시를 접속지 차단·허용의 근거로 쓰기(집계와 손님 분류에만 쓴다).
