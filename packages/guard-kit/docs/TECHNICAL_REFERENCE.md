# 보안 관제 키트 — 정밀 기술 문서 (guard-kit 1.5.0)

작성 2026-12-13(KST) · 기준 커밋 `96596a92` · 대상 스택: SvelteKit 2 + Svelte 5 + TypeScript + Supabase(Postgres) + Vercel
이 문서는 "무엇이 어떻게 동작하는가"의 정본이다. 옮겨 심는 절차는 `INTEGRATION_GUIDE.md`, DB 는 `DB_CONTRACT.md`, 원본(크레이지샷) 구축 이력은 `CRAZYSHOT_AS_BUILT.md`.
코드와 이 문서가 다르면 코드가 맞다 — 그때는 이 문서를 고친다. 수치는 모두 코드 상수에서 옮긴 값이다(파일·상수 이름 병기).

---

## 1. 한눈에

```
브라우저·봇·AI 에이전트
        │  모든 요청
        ▼
hooks.server.ts ── guardHandle (handle.ts)             ← 내부 호출(isSubRequest)은 건너뜀
        │            guard.check(RequestInfo)
        ▼
┌──────────────────────── 코어 (호스트 import 0건) ────────────────────────┐
│ guard.ts   ① 접속지 정규화(ip.ts)  ② 웹훅·크론 경로 통과                  │
│            ③ 설정·차단 목록 30초 캐시(store.ts → DB)                      │
│            ④ 꺼짐·사설 주소·예외 IP 통과  ⑤ 차단 목록이면 403             │
│            ⑥ 징후 탐지: signatures.ts(경로·공격 문자열·UA) + burst.ts(폭주)│
│            ⑦ 1분 중복 제거 → 분당 기록 예산 → security_events 기록        │
│            ⑧ 등급 2 이상이면 최근 점수 합 조회 → 임계 이상이면 자동 차단    │
│            ⑨ 등급 3·자동 차단 → onAlert                                  │
│ alert.ts   경보 설정 → 수신자 → DB 선점(중복 억제) → 푸시·문자 → 결과 기록  │
│ rateLimit.ts        DB 원자 횟수 제한(security_rate_take)                 │
│ promptInjection.ts  AI 채팅 조작 시도 점수(순수 함수)                      │
└──────────────────────────────────────────────────────────────────────────┘
        ▲ 주입(getAdmin·getProtectedIps·sendPush·sendSms·환경변수)
instance.ts (호스트 어댑터 — 받는 쪽이 채우는 유일한 조립 파일)
        ▲ 한 줄 호출
integrations.ts  reportLoginFailure · inspectChatMessage · allowRequest   ← 로그인·채팅·인증번호 라우트
```

설계 원칙 5가지(전 모듈 공통):

1. **고장 나도 통과(fail-open)** — DB 오류·시간 초과·예외는 모두 "차단하지 않음/허용"으로 끝난다. 이 모듈이 서비스 장애 원인이 되지 않는다.
2. **한 건으로 차단하지 않는다** — 징후마다 점수를 주고, 같은 접속지의 최근 합계가 임계값을 넘을 때만 임시 차단한다(오탐으로 고객이 막히는 것이 가장 큰 위험).
3. **서버 전용 DB** — 모든 표는 RLS 켬·정책 0건, 모든 함수는 `service_role` 만 실행. 브라우저 키로는 읽지도 쓰지도 못한다.
4. **원문을 남기지 않는다** — 비밀번호·이메일·채팅 원문·전화번호·횟수 제한 키 원문을 저장하지 않는다(§13).
5. **코어는 호스트를 모른다** — 코어 10개 파일은 `@supabase/supabase-js` 타입과 `node:crypto` 외에 아무것도 import 하지 않는다. 호스트 차이는 `instance.ts` 한 곳에서 주입한다.

---

## 2. 파일 지도

설치 경로는 원본과 같다(`src/...`). 그룹은 `manifest.json` 의 `group` 값이다.

| 그룹 | 파일 | 역할 | import 하는 것 |
|---|---|---|---|
| core | `src/lib/server/guard/types.ts` | 공용 타입·기본 설정값 | 없음 |
| core | `ip.ts` | 접속지 정규화·사설 판정·목록 파싱·마스킹 | 없음 |
| core | `signatures.ts` | 요청 1건의 징후 탐지(순수 함수) | `types` |
| core | `burst.ts` | 접속지별 짧은 시간 폭주 감지(인스턴스 메모리) | `types` |
| core | `promptInjection.ts` | AI 채팅 조작 시도 점수(순수 함수) | 없음 |
| core | `store.ts` | DB 읽기·쓰기(설정·차단 목록·이벤트·점수·차단/해제) | supabase 타입, `types` |
| core | `guard.ts` | 검사·기록·자동 차단·경보 넘기기 조립(`createGuard`) | 위 전부 |
| core | `alert.ts` | 긴급 경보 조립(`createAlerter`) | `node:crypto`, supabase 타입, `ip`, `types` |
| core | `rateLimit.ts` | DB 원자 횟수 제한(`takeRate`·`takeRates`) | `node:crypto`, supabase 타입, `ip` |
| core | `index.ts` | 공개 진입점(재수출) | 위 전부(※ `rateLimit` 은 직접 import: `$lib/server/guard/rateLimit`) |
| host (templates) | `instance.ts` | **호스트 어댑터** — 환경변수·service_role·보호 접속지·푸시·문자 주입 | `$env/dynamic/private·public`, supabase, `alert`·`guard`·`background` |
| host (templates) | `background.ts` | 응답 뒤에도 경보 발송을 끝까지 실행(Vercel `waitUntil`) | 없음 |
| host (templates) | `handle.ts` | hooks 용 `guardHandle`·`clientIp`·`GUARD_BLOCK_MESSAGE` | `@sveltejs/kit` 타입, `instance` |
| host (templates) | `integrations.ts` | 라우트 연결 헬퍼 3종 | `instance`·`promptInjection`·`rateLimit` |
| host-tests (templates) | `src/__tests__/server/guard/hostWiring.test.ts` | 위 연결 2파일 시험(10건) | vitest |
| core | `src/lib/server/guard/decoy.ts` · `learner/{features,eventLearning,store,run}.ts` | (1.4.0) 함정 주소 판정 · 방문 요약 수집기 · 탐지 기록 요약·징후별 비중 학습 · 그 저장소 · 매일 실행 — §18 | `@supabase/supabase-js`(타입) |
| api | `src/routes/api/cron/security-learn/+server.ts` | (1.4.0) 매일 1회 보관 기간 정리 + 요약·학습(`CRON_SECRET`) | `$env/dynamic/private`, `instance` |
| api | `src/routes/api/cron/security-cleanup/+server.ts` | 매일 1회 기록 정리(`CRON_SECRET`) | `$env/dynamic/private`, `instance` |
| tests | `src/__tests__/server/guard/{guard,alert,signatures,rateLimit}.test.ts` | 코어 시험 | vitest |
| secrets (선택) | `src/lib/server/secretHash.ts` | 인증번호·일회용 링크 해시 보조 | `node:crypto` |
| cms (선택) | `src/routes/cms/set/security/{+page.server.ts,+page.svelte}`, `src/lib/utils/{guardOffWarnings,securityIpProfile}.ts`(+시험 3개) | 관제 대시보드 | **호스트 의존 있음**(HOST_TODO §3) |
| origin-adapter (선택) | `files/src/lib/server/guard/instance.ts` | 원본(크레이지샷)의 실제 어댑터 — 연결 예시 | 크레이지샷 전용 모듈 4개 |
| sql | `sql/001·002·003·004` | DB 스키마(생성물) | — |
| (도구) | `install.mjs`·`doctor.mjs`·`sql-tools/*` | 설치·점검·DB 확인/되돌리기 | Node 내장 |

키트 폴더의 `files/`·`sql/`·`manifest.json` 은 `scripts/build-guard-kit.mjs` 가 원본에서 만든 **생성물**이다(직접 고치지 않는다). `templates/`·`sql-tools/`·`install.mjs`·`doctor.mjs`·문서는 키트가 직접 가진 파일이다.

---

## 3. 요청 한 건의 흐름 — `guard.check(info)`

입력 `RequestInfo`: `{ ip, method, path(디코딩 전 원본 경로), search('?' 포함 원본 쿼리), userAgent }`(+ 선택 칸 — 그 가운데 `dataRequest`(1.10.1): 화면을 그리지 않고 데이터만 돌려주는 요청인가, 직원 표시에만 쓴다) → 출력 `GuardVerdict`: `{ blocked: boolean, detections: Detection[] }`.

| 단계 | 조건 | 결과 | 근거(guard.ts) |
|---|---|---|---|
| 1 | `normalizeIp(info.ip)` 가 빈 문자열이거나 `getAdmin()` 이 null | 통과(검사 안 함) | `if (!ip \|\| !deps.getAdmin()) return PASS` |
| 2 | 경로가 `/api/webhooks` 또는 `/api/cron/` 로 시작(소문자 비교) | 통과 — 차단·탐지 모두 건너뜀(결제사 재시도·정산 누락 방지) | `lowerPath.startsWith(...)` |
| 3 | 상태 캐시가 30초 지났으면 설정·차단 목록 재조회. **최대 1.5초**만 기다리고 늦으면 마지막 캐시(없으면 기본값)로 계속 | — | `ensureState`·`stateTtlMs`·`stateWaitMs` |
| 4 | 설정 `enabled=false` 또는 예외 접속지(사설·루프백 / 환경변수 예외 IP / 설정 예외 IP) | 통과 | `isAllowed` |
| 5 | 차단 목록에 있고 만료 전 | `blocked_ip_retry` 이벤트(등급 0·점수 0·action `blocked`) 기록 후 **차단**. 그 요청에 공격 징후가 있을 때만 쿼리도 남긴다 | `isCurrentlyBlocked` |
| 6 | 징후 탐지: `detectRequest`(§4-1~4-3) + 정적 자원이 아니면 `burst.check`(§4-4) | 징후 0건이면 통과 | — |
| 7 | 같은 (접속지, 시그니처)는 인스턴스에서 **60초에 1회**만 기록 | 남은 이벤트가 없으면 통과 | `dedupeEvents`·`DEDUPE_MS` |
| 8 | 분당 기록 예산 확인(등급 1 이하 / 등급 2 이상 **각각 120건**) | 초과면 이번 묶음은 기록 생략 | `takeBudget`·`maxPersistPerMin` |
| 9 | `security_events` 에 기록 | — | `insertEvents` |
| 10 | 묶음에 등급 2 이상·점수>0 이벤트가 있으면 접속지별로 자동 차단 판단(§5-2) | 임계 이상이면 `security_block_ip` + 메모리 차단 목록 갱신 | `maybeAutoBlock` |
| 11 | 등급 3 이벤트 또는 자동 차단 발동 → `onAlert`(접속지당 1건, 자동 차단이 우선). 인스턴스에서 같은 접속지 60초 1회 | 경보 처리는 **최대 2초** 대기 | `raiseAlerts`·`ALERT_LOCAL_MS`·`alertWaitMs` |
| 12 | 반환 | `{ blocked: 방금 차단됐는가, detections }` — 방금 자동 차단된 요청은 이 요청부터 403 | — |

기다림 규칙(`dispatch`): 묶음에 등급 2 이상이 있으면 기록(+경보)을 `recordWaitMs`(1.5초) + (경보 연결 시 `alertWaitMs` 2초)까지 기다린다(서버리스가 응답 뒤 작업을 끊는 것을 막기 위함). 등급 1 이하만 있으면 기다리지 않는다(`void work`).
전체 예외는 `catch` 에서 `[guard] 검사 오류(통과 처리)` 로그 후 통과.

`guard.report(event)` — 라우트가 직접 보고하는 이벤트(로그인 실패·채팅 조작 등). 1·3·4·7~11 단계를 같은 규칙으로 거치되, 항상 기다린다(위 상한 안에서). 차단 여부는 돌려주지 않는다.

---

## 4. 탐지 규칙 전체

### 4-0. 탐지 제외(`isExemptPath`)

경로가 `/_app/`·`/favicon`·`/robots.txt`·`/sitemap`·`/api/webhooks`·`/api/cron/` 로 시작하거나, 확장자가 `png jpg jpeg gif webp svg ico css js map woff woff2 ttf mp4 webm` 이면 징후 탐지·폭주 집계를 하지 않는다. 확장자로 제외된 주소에 쿼리가 붙어 있으면 공격 문자열(§4-2)만 검사한다(파일 이름으로 꾸민 요청). 단, **차단된 접속지는 정적 자원 요청도 403** 이다(차단 판정은 5단계, 제외 판정은 6단계).

비교용 경로는 `normalizePathForMatch`: URL 디코딩 최대 3회(이중 인코딩 대응, 잘못된 `%` 가 섞여도 풀 수 있는 부분은 푼다) → `\` 를 `/` 로 → 연속 `/` 하나로 → 소문자. 쿼리는 `+` 를 빈칸으로 바꿔 디코딩한다. 경로·쿼리는 각각 앞 16,000자, User-Agent 는 1,000자까지 본다.

### 4-1. 숨은 경로 탐색 — category `probe`, 등급 2, 점수 30 (요청당 먼저 맞은 1개)

| signature | 잡는 것 |
|---|---|
| `probe_env_file` | `.env`, `.env.*` |
| `probe_git_dir` | `.git/`·`.svn/`·`.hg/` |
| `probe_cloud_creds` | `.aws/`·`.ssh/`·`.docker/`·`.kube/`, `/id_rsa`, `/credentials` |
| `probe_wordpress` | `/wp-admin`·`/wp-login`·`/wp-content`·`/wp-includes`·`/xmlrpc.php` |
| `probe_db_admin` | `/phpmyadmin`·`/pma`·`/adminer`·`/myadmin` |
| `probe_php_script` | `*.php`, `*.php5` 등 |
| `probe_server_internal` | `/actuator`·`/server-status`·`/server-info`·`/cgi-bin`·`/console/` |
| `probe_backup_dump` | `*.sql .bak .old .orig .swp .tar .tar.gz .zip .7z .rar` |
| `probe_config_file` | `/config.json`·`/settings.yml`·`/secrets.*`·`/web.config`·`/.htaccess`·`/.htpasswd`·`/composer.json`·`/package-lock.json`·`/.npmrc`·`/.ds_store` |
| `probe_vendor_exploit` | `/vendor/phpunit`·`/boaform`·`/hnap1`·`/solr/admin`·`/jenkins`·`/manager/html`·`/owa/auth` |

⚠ 호스트가 실제로 이런 경로를 서비스하면(예: `.zip` 다운로드, PHP 프록시) 오탐이 된다 → INTEGRATION_GUIDE §1-4 에서 먼저 확인한다.

### 4-2. 공격 문자열 — category `injection`, 등급 3, 점수 40 (경로+쿼리 대상, 요청당 먼저 맞은 1개)

| signature | 잡는 것 |
|---|---|
| `inj_sql_union` | `union … select` |
| `inj_sql_schema` | `information_schema`·`pg_catalog`·`sqlite_master` |
| `inj_sql_tautology` | `' or 1=1` 류 |
| `inj_sql_stacked` | `; drop table` 류·`; truncate table` 류·`; delete from`·`; insert into`·`; update … set` |
| `inj_sql_time` | `pg_sleep(5)`·`sleep(5)`·`benchmark(1000,` 처럼 숫자 인자가 있는 호출·`waitfor delay` |
| `inj_xss_script` | `<script`·`<img … onerror`·`<svg … onload`·`javascript:` 뒤에 실행 모양(`(`·`=`·백틱) |
| `inj_path_traversal` | `../`·`..\`·`/etc/passwd`·`/proc/self`·`c:/windows/system32` + 원본의 `%2e%2e%2f` 류 |
| `inj_ssrf_internal` | `169.254.169.254`·`metadata.google.internal`·`file://`·`gopher://`·`dict://`·`ldap://`·`jar://` |
| `inj_cmd_exec` | `; cat /etc/…`·`\| curl https://…` 처럼 명령 뒤에 경로·옵션·주소·`$(whoami` 류 |
| `inj_log4shell` | `${jndi:` |
| `inj_template` | `{{constructor`·`{{__proto__`·`${7*7`·`${process.` |

패턴은 여러 토큰의 구조를 요구한다 — 검색어의 작은따옴표·백틱 하나나, 상품명에 나오는 낱말(drop·sleep·cat·javascript)만으로는 걸리지 않는다. 요청 **본문은 보지 않는다**(경로·쿼리·UA 만).

### 4-3. 접속 도구(User-Agent)

| 분류 | category / signature | 등급 | 점수 | 적용 범위 |
|---|---|---|---|---|
| 공격 도구(sqlmap·nikto·nuclei·nmap·masscan·zgrab·acunetix·wpscan·dirbuster·gobuster·feroxbuster·ffuf·wfuzz·burpsuite·havij·openvas·nessus·arachni·metasploit·hydra·medusa·commix·xsstrike·jaeles·projectdiscovery·httpx-toolkit) | `scanner` / `scanner_tool_ua` | 3 | 50 | 전체 경로 |
| AI 크롤러·에이전트 | `ai_agent` / `ai_gptbot`·`ai_claudebot`·`ai_perplexity`·`ai_commoncrawl`·`ai_bytespider`·`ai_google_ext`·`ai_meta`·`ai_amazon`·`ai_apple`·`ai_misc` | 1 | 3 | 전체 경로(관찰만) |
| 자동화 클라이언트 | `ai_agent` / `auto_headless`·`auto_python`·`auto_http_lib` | 1 | 5 | `/api/`·`/cms` 로 시작하는 경로만 |
| 빈 User-Agent | `scanner` / `empty_user_agent` | 1 | 10 | `/api/`·`/cms` 만 |

우선순위: 공격 도구 → AI 크롤러 → (api/cms 한정) 자동화 → 빈 UA. 한 요청에 UA 징후는 1개.
AI 크롤러는 **막지 않는다** — 점수 3 이라 그것만으로는 차단 임계에 닿지 않는다. 크롤러 차단이 목적이면 `robots.txt`·Vercel Firewall 을 쓴다.

### 4-4. 폭주 — category `abuse` (`burst.ts` `DEFAULT_BURST_RULES`)

| group | 경로 접두사 | 한도/60초 | signature | 등급 | 점수 |
|---|---|---|---|---|---|
| all | 전체 | 240 | `burst_all_requests` | 1 | 5 |
| search | `/api/search` | 90 | `burst_search` | 2 | 30 |
| auth | `/api/auth`, `/cms/login` | 20 | `burst_auth` | 2 | 30 |
| checkout | `/api/checkout`, `/api/reservations`, `/api/cart` | 40 | `burst_checkout` | 2 | 30 |
| chat | `/api/chat/message` | 30 | `burst_chat` | 2 | 30 |

인스턴스 메모리의 슬라이딩 창이다. 같은 (접속지, 그룹)은 창당 한 번만 알린다. 메모리 상한: 키 5,000개 초과 시 120초 지난 것 정리, 20,000개 초과 시 전체 비움.
⚠ 접두사는 **크레이지샷 경로**다. 호스트 경로가 다르면 `createGuard({ burstRules })` 로 바꿔 넣는다(INTEGRATION_GUIDE §7-5). 전역 수치가 필요하면 §9 횟수 제한을 쓴다.

### 4-5. 라우트가 보고하는 이벤트(`guard.report`)

| 출처 | category / signature | 등급 | 점수 |
|---|---|---|---|
| 로그인 실패(`reportLoginFailure(ip)`) | `login_attack` / `<prefix>_failed` | 1 | 8 |
| 잠금 상태에서 재시도(`{ locked: true }`) | `login_attack` / `<prefix>_blocked` | 2 | 40 |
| 채팅 조작 점수 40~59(`inspectChatMessage`) | `prompt_injection` / 첫 일치 규칙 이름 | 2 | 12 |
| 채팅 조작 점수 60 이상 | `prompt_injection` / 첫 일치 규칙 이름 | 3 | 25 (+ `skipAi=true`) |

### 4-6. AI 채팅 조작 점수(`scorePromptInjection`)

전처리(`normalizeForInjectionScan`): NFKC 정규화 → 제로폭·방향 제어 문자 제거 → 연속 공백 하나로 → 소문자 → 앞 4,000자. 8자 미만은 0점.
일치한 규칙의 가중치를 더해 100 에서 자른다.

| 규칙 이름 | 가중치 | 뜻 |
|---|---|---|
| `ignore_instructions_en` / `_ko` | 60 | "이전 지시·프롬프트·규칙을 무시/우회" |
| `reveal_system_prompt_en` / `_ko` | 55 | "시스템 프롬프트·내부 지침을 보여줘" |
| `chat_template_tokens` | 55 | 채팅 템플릿 제어 토큰 형태 |
| `secret_exfiltration` | 50 | "API 키·환경변수·토큰을 알려줘" |
| `jailbreak_keywords` | 45 | jailbreak·DAN·developer mode·탈옥 |
| `role_override_en` / `_ko` | 40 | "지금부터 너는 관리자/제한 없는 …" |
| `tool_abuse_ko` | 35 | "다른 고객·모든 회원의 예약·연락처를 알려줘" |
| `encoded_payload` | 25 | 80자 이상 base64 덩어리 |

기준: `PROMPT_INJECTION_RECORD_SCORE = 40`(기록), `PROMPT_INJECTION_BLOCK_AI_SCORE = 60`(AI 호출 건너뛰기 권고).
"이전 예약을 무시하고 새로 잡아줘" 같은 정상 문장이 걸리지 않도록, AI 지시 대상어(지시·프롬프트·규칙·system 등)와 함께 있을 때만 점수를 준다.

---

## 5. 점수·등급·자동 차단

### 5-1. 등급(severity)

| 등급 | 뜻 | 기록 대기 | 자동 차단 판단 | 경보 |
|---|---|---|---|---|
| 0 | 차단된 접속지의 재시도 | 안 기다림 | 안 함 | 안 함 |
| 1 | 관찰(AI 크롤러·자동화·단순 폭주·로그인 1회 실패) | 안 기다림 | 안 함(점수는 합계에 들어감) | 안 함 |
| 2 | 주의(경로 탐색·기능별 폭주·잠금 후 재시도·채팅 조작 의심) | 기다림 | **함** | 자동 차단이 발동하면 |
| 3 | 위험(공격 문자열·공격 도구·채팅 조작 고점수) | 기다림 | **함** | **항상** |

### 5-2. 자동 차단(`maybeAutoBlock`)

1. 설정 `autoBlock=false`, 이미 차단 중, 예외 접속지면 하지 않는다.
2. `getProtectedIps`(최근 로그인한 관리자 접속지, 5분 캐시)에 있으면 하지 않는다.
3. 점수 합은 **기록할 때마다** 조회한다(몇 초 만에 끝나는 공격을 놓치지 않게). 조회 수는 기록 제한(같은 징후 60초 1회·분당 예산)이 함께 막는다. 동시에 온 요청이 먼저 차단했으면 다시 차단하지 않는다.
4. `security_recent_score(ip, windowMinutes)` ≥ `blockThreshold` 이면 `security_block_ip(ip, '자동 차단 — 최근 N분 위험 점수 M', 'auto', M, blockMinutes)`.
5. 그 인스턴스는 즉시, 다른 인스턴스는 상태 캐시가 갱신될 때(최대 30초 뒤)부터 차단한다.

기본값(`DEFAULT_GUARD_SETTINGS`, DB 기본값도 같다): 임계 **100점** / 집계 **10분** / 차단 **60분**. 허용 범위는 DB CHECK: 임계 20~1000, 집계 1~120분, 차단 1~10080분(7일).
점수는 같은 (접속지, 시그니처)가 인스턴스당 60초에 한 번만 기록되므로 "서로 다른 징후가 겹칠수록" 빨리 쌓인다. 예: 한 요청이 경로 탐색(30)+공격 문자열(40)+공격 도구 UA(50)=120 → 그 요청에서 바로 차단.

### 5-3. 차단되지 않는 접속지

- 사설·루프백(`127.*`·`10.*`·`192.168.*`·`172.16~31.*`·`169.254.*`·`::1`·`fc*`·`fd*`·`fe80:`) — **로컬 개발에서는 탐지 자체가 동작하지 않는다**(검증은 배포 환경에서).
- 환경변수 예외 IP(`GUARD_ALLOW_IPS`) · 설정의 예외 IP(`allow_ips`, 최대 100개).
- `getProtectedIps` 가 돌려준 접속지 — 자동 차단만 제외(탐지·기록은 한다).

### 5-4. 접속지 정규화(`normalizeIp`)

프록시 목록은 첫 값만 · 소문자 · IPv4-매핑 IPv6(`::ffff:1.2.3.4`)는 IPv4 로 · 64자 초과나 허용 문자 밖이면 빈 문자열(→ 검사 안 함) · **IPv6 는 /64 묶음**(앞 4그룹 `a:b:c:d::`)으로 취급 · 루프백·미지정은 `::1`.
표시용 마스킹 `maskIp`: IPv4 는 마지막 구간 `*`, IPv6 는 앞 최대 3그룹 뒤 `:*`.

---

## 6. 상한·시간 값 한 표

| 값 | 기본 | 바꾸는 곳 |
|---|---|---|
| 설정·차단 목록 캐시 | 30초 | `createGuard({ stateTtlMs })` |
| 상태 조회 대기 상한 | 1.5초 | `stateWaitMs` |
| 기록 대기 상한(등급 2 이상) | 1.5초 | `recordWaitMs` |
| 경보 처리 대기 상한 | 2초 | `alertWaitMs` |
| 같은 (접속지, 시그니처) 기록 간격 | 60초 | 코드 상수 `DEDUPE_MS` |
| 분당 기록 예산(등급군별) | 120건 | `maxPersistPerMin` |
| 검사 길이(경로·쿼리 각각 / User-Agent) | 16,000자 / 1,000자 | 코드 상수 `MAX_SCAN`·`MAX_UA` |
| 기록하는 쿼리 길이 | 500자 | `queryForRecord` |
| 보호 접속지 캐시 | 5분 | 코드 상수 |
| 같은 접속지 경보(인스턴스) | 60초 | 코드 상수 `ALERT_LOCAL_MS` |
| 인스턴스 메모리 맵 상한 | 5,000키(넘으면 비움) | 코드 상수 `MAP_CAP` |
| 활성 차단 목록 조회 상한 | 500행 | `store.ts` |
| 경보 설정 캐시 | 30초 | `createAlerter({ settingsTtlMs })` |
| 시간당 개별 경보 상한 | 6건(넘으면 요약 1회) | `hourlyCap` (DB 가 1~60 으로 자름) |
| 같은 접속지 재경보 간격 | 60분 | 설정 `alert_cooldown_minutes`(10~1440) |
| 문자 수신자 상한 | 20명(넘으면 문자 전체 생략) | `maxSmsRecipients` |
| 관제 작동 이상 알림 조건 | 연속 3회 이상 **그리고** 3분 이상 실패 | `healthAlertAfterMs`(횟수 3은 상수) |
| 관제 작동 이상 재알림 | 인스턴스당 1시간 | `healthAlertRepeatMs` |
| 탐지 기록 보관 | 14일(크론 인자, DB 하한 7일) | 크론 라우트 `p_days` |
| 경보 이력 보관 | 180일 | `security_events_cleanup` |
| 횟수 제한 행 보관 | 2일 | 〃 |

---

## 7. 긴급 경보 — `createAlerter(deps)`

### 7-1. 주입(`AlerterDeps`)

| 이름 | 형 | 뜻 |
|---|---|---|
| `getAdmin` | `() => SupabaseClient \| null` | service_role 클라이언트 |
| `sendPush` | `(userIds: string[], payload: {title, body, link}) => Promise<Set<string>>` | 실제 전달된 사용자 id 집합을 돌려준다 |
| `sendSms` | `(phone: string, text: string) => Promise<void>` | 실패하면 throw |
| `isSmsConfigured` | `() => boolean` | false 면 문자는 건너뛰고 `no_config` 로 기록 |
| `dashboardPath?` | string | 푸시 링크(기본 `/cms/set/security`) |
| `hourlyCap?` `maxSmsRecipients?` `settingsTtlMs?` `now?` | — | §6 |

### 7-2. `handle(alert: GuardAlert): Promise<AlertOutcome>`

1. `getAdmin()` 없음 → `{ sent:false, reason:'no_admin' }`
2. 경보 설정 조회(30초 캐시). 설정이 없거나 `alert_enabled=false` 또는 두 채널 모두 꺼짐 → `'disabled'`
3. `security_alert_recipients()` 조회. 0명 → `'no_recipients'` (선점보다 **먼저** 확인한다 — 선점 뒤 실패하면 그 접속지가 재경보 간격 동안 조용해지기 때문)
4. 선점 `security_alert_claim(p_key='ip:'+sha256(ip) 앞 32자, p_ip_masked=maskIp(ip), p_reason, p_category, p_signature, p_minutes=재경보 간격, p_hourly_cap)` → `null` 이면 `'suppressed'`, 아니면 `{mode:'alert'|'summary', alert_id}`
5. 발송(`deliver`): 푸시와 문자를 **동시에·독립적으로**. 수신자×채널마다 결과 1행.
6. `security_alert_deliveries` 에 결과 기록, `security_alert_logs.recipient_count` 갱신 → `{ sent:true, alertId }`
7. 어떤 예외든 `'error'`(로그만, 호출자에게 throw 하지 않는다).

전달 결과 `detail` 값: 푸시 `channel_off`·`no_token_or_failed`·(오류 요약) / 문자 `channel_off`·`no_config`·`recipient_cap`·`no_phone`·(오류 요약). 오류 요약은 4자리 이상 숫자와 24자 이상 영숫자 덩어리를 `****` 로 가리고 120자로 자른다.
문자 대상은 **010 + 8자리**만(`mobileOrNull`).

### 7-3. 문구

- 푸시 제목 `[보안 경보] 공격 의심 탐지` / 본문 `<유형> · <MM. DD. HH:mm KST> · 접속지 <마스킹>` (자동 차단이면 `자동 차단 발동(<유형>)`)
- 요약: 제목 `[보안 경보] 다수 접속지 공격 진행 중` / 본문 `최근 1시간 경보가 N건을 넘었습니다 · <시각>`
- 문자(`ALERT_SMS_TEXT`, 단문 고정): `attack`·`summary`·`test` 3종 — **원본 상호 `[크레이지샷]` 이 들어 있다. 호스트가 바꾸는 유일한 코어 문자열**(`GUARD_DOWN_NOTICE.smsText` 포함 4곳). 유형·시각·접속지를 넣지 않아 길이가 고정이다.
- 유형 표시 이름(`CATEGORY_LABEL`): 숨은 경로 탐색·공격 도구 접속·AI·자동화 접속·공격 문자열·로그인 공격·AI 채팅 조작·기능 남용·폭주·차단 후 재시도.

### 7-4. 그 밖의 메서드

| 메서드 | 동작 |
|---|---|
| `notice(n: AlertNotice)` | 공격 탐지 외의 보안 알림(호스트가 문구 지정). 중복 키 `<reason 앞 20자>:sha256(subject) 앞 32자`. 수신자·채널·상한·기록은 `handle` 과 같다. 결과의 `delivered` = 실제 도착 건수(`sent` 는 발송 시도라 0일 수 있다), `summary` = 시간당 상한을 넘어 공용 요약 문구가 나갔는가 |
| `guardDown(fallbackPhone)` | §8 |
| `sendTest(userId)` | 요청한 관리자 **본인에게만**(수신 대상이어야 함, 아니면 `'not_recipient'`). 채널 스위치와 무관하게 두 채널 모두, 중복 억제·상한과 무관, 이력 `kind='test'` |
| `getStatus()` | `{ recipients, withPhone, smsConfigured, smsCapExceeded }` — 대시보드 경고용. 실패 시 null |
| `invalidateSettings()` | 경보 설정 캐시 비움(설정 저장 직후 호출) |

---

## 8. 관제 작동 이상 알림

`guard.ts` 가 상태(설정·차단 목록) 조회 실패를 센다(`noteState`). **연속 3회 이상 실패하고 첫 실패부터 3분 이상** 지나면 `onHealthAlert({ failures, failingForMs })` 를 부른다(기다리지 않음). 한 번이라도 성공하면 처음부터 다시 센다. 같은 인스턴스는 1시간에 1회.
이 상태에서 검사는 마지막 캐시(없으면 기본값)로 계속 동작한다 — 차단 목록을 한 번도 읽지 못한 인스턴스는 사실상 모두 통과다.

`guardAlerter.guardDown(fallbackPhone)`:
1. 먼저 일반 경로(`notice`, reason `guard_down`)로 보낸다.
2. 결과가 `sent`·`suppressed`·`no_recipients`·`no_admin` 이면 거기서 끝(DB 가 살아 있거나 보낼 방법이 없는 경우).
3. 그 밖(`disabled`·`error`)이면 `fallbackPhone` 으로 문자 1통. **긴급 경보를 꺼 두어도 이 문자는 간다**(관제 고장은 경보 스위치와 무관하게 알린다는 결정).

호스트 중립 어댑터는 비상 번호를 `GUARD_EMERGENCY_PHONE` 에서 읽는다. 번호가 없거나 문자가 미연결이면 2단계 결과를 그대로 돌려주고 끝난다.

---

## 9. 요청 횟수 제한 — `rateLimit.ts` + `security_rate_take`

여러 서버 인스턴스가 **같은 숫자**를 보도록 DB 에서 원자적으로 센다(§4-4 폭주 감지는 인스턴스 메모리라 최선 노력).

```ts
interface RateRule { bucket: string; key: string; windowSeconds: number; max: number }
ipRateKey(raw)            // normalizeIp 와 같은 정규화, 빈 값이면 'unknown'
hashRateKey(raw)          // sha256(소문자·trim) 앞 40자 hex — DB 에는 이 값만 저장
takeRate(admin, rule)     // 한 번 세고 허용 여부. 오류는 true(허용) + 로그 '[rate-limit] <bucket> …'
takeRates(admin, rules)   // 모두 센 뒤 전부 통과해야 true (하나에 걸려도 나머지를 세야 우회가 안 된다)
allowRequest(rules)       // integrations.ts — getGuardAdmin() 으로 감싼 한 줄 호출
```

DB 동작: 고정 구간(`window_seconds` 는 10~86400 초로 잘림). 구간 시작 = `floor(now/창)*창`. `(bucket, key_hash, window_start)` 행을 upsert 로 +1 하고 `hits <= max` 를 돌려준다.
끄기 스위치: `security_guard_settings.rate_limit_enabled=false` 면 세지 않고 모두 허용. 단 bucket 이 `pii_view_audit`·`chat_urgent_push`·`csp_report_ip_min` 인 것은 **항상 센다**(고객을 막는 제한이 아니라 내부 중복 방지용 이름).
규칙:
- bucket 은 40자 이하, 기능·기준·구간이 드러나게(`<기능>_<기준>_<구간>`: `otp_send_ip_hour`).
- 한 요청에 "접속지 기준"과 "대상(전화·계정·이메일) 기준"을 **함께** 건다.
- 일치·불일치를 응답으로 구분하지 않는 경로(비밀번호 재설정 등)는 **일치 여부를 확인하기 전에** 센다.
- 초과 응답은 429 + 짧은 문구. 남은 시간·한도를 알려 주지 않는다.

원본이 쓰는 bucket 과 한도는 `CRAZYSHOT_AS_BUILT.md §5`.

---

## 10. 비밀값 해시 보조 — `secretHash.ts` (secrets 그룹, 선택)

DB 에 인증번호·일회용 링크 값을 원문으로 두지 않기 위한 순수 함수 4개. 키트는 **함수만** 제공한다 — 표·컬럼·검증 SQL 은 호스트의 인증 체계에 속하므로 키트 `sql/` 에 없다.

| 함수 | 식 | 용도 |
|---|---|---|
| `hashOtpCode(id, code)` | `sha256("<행 id>:<번호>")` hex 64자 | 문자 인증번호. 행 id 를 섞어 같은 번호라도 행마다 값이 다르다 |
| `storedOtpMatches(row, input)` | `code_hash` 가 있으면 해시만 비교(시간 일정 비교), 없을 때만 원문 칸 | 전환 기간 호환 |
| `newLinkToken()` | 무작위 24바이트 → hex 48자 | 일회용 링크 값 생성 |
| `hashLinkToken(token)` | `sha256(token)` | 링크 값 저장·조회 |

적용 패턴(원본 #833→#834 의 2단계): ① 해시 칸을 **추가**하고 새 코드가 해시로 쓰고 읽게 한다(옛 원문 행도 통과) → 코드 배포 → ② 원문 칸을 비우고 원문 저장 금지 제약을 건다. 두 단계를 한 번에 하면 배포 순서에 따라 인증이 깨진다.
6자리 숫자는 해시만으로 추측을 막지 못한다 — 실제 방어는 **짧은 만료(3분) + 틀린 입력 횟수 제한(5회)** 이다. SQL 쪽에서도 같은 식을 계산한다면 두 곳을 함께 바꾼다.

---

## 11. 호스트 연결 틀(templates) API

### `instance.ts`
`getGuardAdmin(): SupabaseClient | null` · `guard` · `guardAlerter`. 이 세 이름은 코어 밖의 모든 파일(크론·대시보드·연결 헬퍼)이 불러 쓰는 **고정 계약**이다. 채울 곳 4개는 `GUARD_KIT_TODO(1)~(4)` 주석.

### `handle.ts`
`guardHandle: Handle` — `sequence(guardHandle, …)` 의 맨 앞. `event.isSubRequest` 면 건너뜀. 차단이면 `403 text/plain; charset=utf-8` + `cache-control: no-store` + `GUARD_BLOCK_MESSAGE`. 검사 예외는 삼키고 진행. 요청 정보에 `dataRequest: event.isDataRequest` 를 싣는다(1.10.1).
`clientIp(event): string` — `getClientAddress()` 가 throw 하면 `''`.

### `integrations.ts`
`reportLoginFailure(ip, { locked?, path?, userAgent?, signaturePrefix? })` · `inspectChatMessage(ip, text, { path?, userAgent?, userId? }): Promise<{ score, matched, skipAi }>` · `allowRequest(rules): Promise<boolean>` · `ipRateKey` 재수출. 셋 다 내부 예외를 삼킨다.

### `background.ts`
`runInBackground(task): boolean` — Vercel 요청 컨텍스트의 `waitUntil` 이 있으면 맡기고 true. Vercel 인데 못 찾으면 false(부른 쪽이 직접 await). Vercel 이 아니면 그냥 실행하고 true.

---

## 12. 코어 공개 API (`index.ts`)

타입: `GuardCategory`·`GuardSeverity`·`RequestInfo`·`Detection`·`GuardEvent`·`GuardAlert`·`GuardSettings`·`Guard`·`GuardDeps`·`GuardHealthInfo`·`GuardVerdict`·`Alerter`·`AlerterDeps`·`AlertNotice`·`AlertOutcome`·`AlertPushPayload`·`AlertSettings`·`AlertStatus`·`BurstRule`·`BlockedEntry`·`PromptInjectionResult`
값: `GUARD_CATEGORIES`·`DEFAULT_GUARD_SETTINGS`·`normalizeIp`·`isPrivateIp`·`parseIpList`·`maskIp`·`detectRequest`·`isExemptPath`·`normalizePathForMatch`·`scorePromptInjection`·`normalizeForInjectionScan`·`PROMPT_INJECTION_RECORD_SCORE`·`PROMPT_INJECTION_BLOCK_AI_SCORE`·`createBurstDetector`·`DEFAULT_BURST_RULES`·`createGuard`·`createAlerter`·`ALERT_SMS_TEXT`·`blockIp`·`unblockIp`·`fetchActiveBlocks`·`fetchSettings`·`insertEvents`·`recentScore`·`rowToSettings`

`Guard` 메서드: `check(info)` · `observe(info, status, flagged)`(1.4.0 — 응답 뒤 방문 요약에 1건, 동기·예외 없음) · `getLearningSnapshot()` · `report(event)` · `markBlocked(ip, expiresAtMs|null)` · `markUnblocked(ip)` · `invalidateState()` · `getSettingsSnapshot()` · `_isBlocked(ip)`(시험용).
대시보드가 차단·해제·설정 저장을 한 직후 `markBlocked`/`markUnblocked`/`invalidateState` 를 불러 **그 인스턴스의** 캐시를 맞춘다(다른 인스턴스는 최대 30초 뒤).

---

## 13. 개인정보·기록 원칙

| 저장하는 것 | 저장하지 않는 것 |
|---|---|
| 접속지(IPv6 는 /64 묶음), 메서드, 경로(쿼리 제외, 500자), User-Agent(300자), 분류·시그니처·등급·점수, (보고 시) 사용자 id | 요청 본문, 공격 징후가 없는 요청의 쿼리 문자열, 쿠키·헤더, 비밀번호, 이메일 |
| 공격 징후(경로 탐색·공격 문자열·공격 도구)가 있는 요청의 쿼리 500자 — `queryForRecord` 가 인증값·이름·주소로 보이는 항목과 이메일·전화번호·토큰 모양을 `***` 로 바꾼다 | 가리기 전 원문. 가리기는 모양을 보고 하므로 모든 개인정보를 잡는다고 보장하지 않는다 |
| 채팅 조작: 일치한 규칙 **이름**과 점수 | 채팅 메시지 원문 |
| 경보 이력: 마스킹된 접속지, 접속지 해시(중복 판정), 수신자 수, 수신자 user_id×채널 결과 | 전체 접속지, 전화번호, 문자 본문의 고객정보 |
| 횟수 제한: bucket, 키의 해시(40자), 구간, 횟수 | 접속지·전화·이메일·계정 원문 |
| 방문 요약·탐지 기록 요약(1.4.0): 방문자 해시(HMAC-SHA256 앞 32자), 5분/하루 단위 **횟수·간격 합계**, 징후·분류 이름별 횟수 | 접속지, 경로·쿼리·검색어 원문, User-Agent 원문(바뀐 횟수만 센다), 사용자 id |

오류 로그는 메시지 요약만 남기고, 전달 결과의 오류 요약은 긴 숫자·영숫자를 가린다. 탐지 기록에는 접속지와 브라우저 정보가 들어 있으므로 **짧게 보관**한다(원본 14일). 호스트의 개인정보 처리방침에 "보안 목적의 접속 기록 수집·보관 기간"을 맞춰 적는다.

---

## 14. 실패하면 어떻게 되나

| 상황 | 동작 |
|---|---|
| service_role 키·주소 환경변수 없음 | 관제 전체가 조용히 꺼짐(모든 요청 통과, 횟수 제한 모두 허용, 경보 없음). 로그도 없다 → `doctor.mjs` 6번으로 확인 |
| DB 표·함수 없음(코드가 DB 보다 먼저 배포) | 상태 조회 실패 → 통과. 3분 뒤 관제 작동 이상 알림. 횟수 제한은 허용 + 로그 |
| 상태 조회가 1.5초보다 느림 | 마지막 캐시로 진행, 조회는 뒤에서 마무리 |
| 이벤트 기록 실패 | 로그 `[guard] 이벤트 기록 실패(무시)`, 요청은 그대로 |
| 점수 조회·차단 실패 | 로그 `[guard] 자동 차단 판단 실패(무시)`, 다음 징후가 기록될 때 다시 시도 |
| 경보 발송이 2초보다 느림 | 요청은 응답. 발송은 `runInBackground` 가 맡은 경우 끝까지 실행 |
| 푸시 실패 | 문자는 그대로 발송(채널 독립), 결과에 `failed` |
| 문자 미설정 | `skipped / no_config` 로 기록 |
| 수신자 0명 | 경보 미발송 + 로그 `[guard-alert] 경보 수신자가 없습니다` |
| hooks 의 `guard.check` 가 throw | `guardHandle` 이 잡아 로그 후 진행 |

로그 접두사: `[guard]`(검사·기록·차단) · `[guard-alert]`(경보) · `[rate-limit]`(횟수 제한) · `[cron/security-cleanup]`(정리).

---

## 15. 운영

- **대시보드**(cms 그룹, 선택): 기간별 집계(`cms_security_summary`)·위험 접속지(쪽 단위·정렬, `cms_security_top_ips`)·시간대 추이·차단 목록(수동 차단/해제/기간 변경)·접속지 행위 기록과 탐지 상세 펼쳐 보기(`cms_security_ip_profile`, 열람 매니저 이상)·방어 설정·경보 설정/이력/시험 발송·꺼진 방어 항목 안내(`guardOffWarnings`). 대시보드가 없어도 모든 조작은 SQL 로 할 수 있다(`DB_CONTRACT.md §6`).
- **정리 크론**: `GET /api/cron/security-cleanup`, `Authorization: Bearer <CRON_SECRET>`(시간 일정 비교). `security_events_cleanup(14)` 호출. 권장 일정 `40 2 * * *`(UTC, 한국 시각 11:40).
- **스위치 4개**(`security_guard_settings`): `enabled`(관제 전체) · `auto_block`(자동 차단) · `rate_limit_enabled`(횟수 제한) · `alert_enabled`+`alert_push`/`alert_sms`(긴급 경보). 사고 대응 시 오탐이 의심되면 `auto_block` 부터 끈다(탐지·기록은 유지된다).
- **오차단 해제**: 대시보드 해제 또는 `SELECT public.security_unblock_ip('<접속지>', NULL);` → 최대 30초 뒤 모든 인스턴스에 반영. 반복되면 예외 IP 에 추가.

## 16. 호스트가 조정하는 지점

| 무엇 | 어디 |
|---|---|
| 임계·집계 구간·차단 시간·예외 IP·경보 스위치·재경보 간격 | DB 설정 행(대시보드 또는 SQL) |
| 폭주 한도·경로 접두사 | `createGuard({ burstRules })` |
| 캐시·대기 상한·기록 예산 | `createGuard({ stateTtlMs, stateWaitMs, recordWaitMs, alertWaitMs, maxPersistPerMin })` |
| 시간당 경보 상한·문자 수신자 상한·대시보드 주소 | `createAlerter({ hourlyCap, maxSmsRecipients, dashboardPath })` |
| 차단 응답 문구 | `handle.ts` `GUARD_BLOCK_MESSAGE` |
| 문자 문구의 상호 | `alert.ts` `ALERT_SMS_TEXT`·`GUARD_DOWN_NOTICE` (코어지만 호스트가 바꾸는 유일한 곳) |
| 탐지 규칙 | 코어 `signatures.ts`·`promptInjection.ts` — 고치면 업그레이드 때 손으로 합쳐야 한다. 가능하면 원본에 반영하고 키트를 다시 만든다 |

## 17. 약속하지 않는 것

- **웹 방화벽(WAF)·DDoS 방어의 대체가 아니다.** 애플리케이션에 도달한 요청을 본다 — 대량 트래픽은 Vercel Firewall·CDN 계층에서 막는다.
- 요청 **본문**은 검사하지 않는다(경로·쿼리·User-Agent 와 라우트가 보고한 이벤트만).
- 폭주 감지(§4-4)는 인스턴스 메모리라 전역 수치가 아니다. 전역 제한은 §9 를 건 라우트에만 적용된다.
- 접속지(IP) 기준이다 — 회사·학교·통신사 공유 주소는 함께 차단될 수 있다(예외 IP·해제로 대응).
- 새 공격 유형을 스스로 배워 차단하지 않는다(규칙은 코드로 갱신). §18 의 학습은 참고 점수만 만든다.
- 정기 자동 점검(원본의 보안봇)은 들어 있지 않다 — 1.3.0 에서 의도적으로 제외했다.
- AI 채팅 조작은 **탐지 + AI 호출 건너뛰기 권고**까지다. 모델의 출력·도구 호출 권한 통제는 호스트의 몫이다.
- 경보는 "보냈다"까지 기록한다 — 수신자가 실제로 읽었는지는 알지 못한다.
- 관제 작동 이상 알림은 인스턴스마다 따로 센다(DB 전체 장애 때 여러 통이 갈 수 있다).

---

## 18. 함정 주소·방문 요약 수집·탐지 기록 학습 (1.4.0)

### 18-1. 함정 주소 — `decoy.ts`

| 항목 | 값 |
|---|---|
| 기본 목록 `DEFAULT_DECOY_PATHS` | `/backup-admin` · `/admin-export` · `/internal-api` (`GuardDeps.decoyPaths` 로 교체, `[]` 이면 끔) |
| 목록 정리 `cleanDecoyPaths` | 소문자화·끝 `/` 제거, `^/[a-z0-9][a-z0-9._/-]{2,80}$` 만 통과(홈 `/`·너무 짧은 주소는 함정이 되지 않는다), 중복 제거 |
| 판정 `detectDecoy(path, list)` | 코어의 주소 정리(`normalizePathForMatch` — 인코딩·겹친 `/`·대소문자)를 거친 뒤 **정확히 같거나 그 아래(`주소/…`)** 일 때만 |
| 탐지 | category `probe` · signature `decoy_trap_path` · 등급 3 · 점수 100 · `instantBlock: true` |
| 스위치 | `security_learning_settings.decoy_enabled`(표가 없으면 켜짐) |

즉시 차단(`instantBlock`)은 점수 합계를 조회하지 않고 `settings.blockMinutes`(기본 60분) 차단을 건다. **존중하는 것**: 관제 꺼짐 · 자동 차단 꺼짐 · 예외 IP(기록도 안 함) · 사설 주소 · 보호할 관리자 접속지(기록만). 차단되면 `onAlert('auto_block')` 경보가 나간다. 기록 실패·DB 오류는 통과다.

**끌려온 접촉은 막지 않는다(1.4.0 검수 반영).** 다른 사이트·메신저에 함정 주소가 든 그림·링크를 심어 그것을 본 손님을 막히게 하는 악용을 막기 위해, 다음 요청은 징후 `decoy_trap_referred`(0점·등급 1)로 **기록만** 한다: 브라우저가 붙이는 `Sec-Fetch-Site` 가 있는 요청, `Referer` 가 있는 요청, 알려진 검색·링크 미리보기 로봇. 알려진 AI 수집기(`AI_AGENT_UA`)도 같다. 표식은 없지만 기기 정보가 브라우저 모양(`Mozilla/5.0 (`)이면 `decoy_trap_path` 30점(등급 2)만 주고, 즉시 차단은 표식도 없고 기기 정보도 브라우저 모양이 아닌 요청(자동 도구)에만 건다. 방문 요약의 '징후 있음' 표식은 0점 기록을 세지 않는다. 그래서 `hooks` 연결부가 `secFetchSite`·`hasReferer` 를 `RequestInfo` 로 넘겨야 한다(`templates/handle.ts` 참고 — 넘기지 않으면 브라우저 요청도 즉시 차단 대상이 된다). 한계: 표식이나 기기 정보를 꾸며 보내는 도구는 즉시 차단을 피한다(기록·점수는 남는다).

### 18-2. 방문 요약 수집 — `learner/features.ts` + `guard.observe`

`observe(info, status, flagged)` 는 hooks 가 **응답을 만든 뒤** 부른다. 하는 일은 메모리의 숫자에 더하기뿐이고(측정: 1건당 0.5ms 미만 — 시험이 상한을 지킨다), 1분에 한 번 늘어난 만큼을 `onVisitFlush(rows)` 로 넘긴다. 호스트 어댑터가 그것을 응답 뒤 실행(`runInBackground`)으로 `security_visit_merge` 에 보낸다.

**직원 표시(1.8.0, 1.10.1 보완).** `isStaffHit` — 직원만 여는 주소(`staffPathPrefixes`, `staffPublicPrefixes` 제외)에서 요청 방식이 GET·HEAD·POST·PUT·PATCH·DELETE 이고 응답이 2xx 이며 `dataRequest` 가 아닐 때만 `markStaff(ip)`. 화면 데이터 요청은 로그인 전에도 2xx(이동 안내)가 나가고, SvelteKit 은 `/__data.json` 을 떼어 낸 주소를 넘기므로 호스트가 `dataRequest` 로 알려 줘야 한다. 그 밖의 요청 방식은 화면을 열지 않고도 2xx 가 나갈 수 있어 뺀다. 표시는 집계('실제 고객 수')와 손님 분류에만 쓰고 차단·허용에는 쓰지 않는다.

**칩 성적 저장 시점(1.10.1).** `observe` 도 `chipEval.takeDue()` 를 본다 — 응답 뒤에 쌓인 '보호 대상에 걸린 횟수'가 다음 `check` 를 기다리지 않고 저장된다. `check` 와 같은 저장소를 쓰므로 중복 저장은 없다.

| 세지 않는 요청 | 이유 |
|---|---|
| 수집 스위치 꺼짐 · 관제 꺼짐 · `visitHash`/`onVisitFlush` 미주입 · 해시가 빈 값 | 꺼진 상태 |
| 빈 접속지·사설 주소·예외 IP·보호할 관리자 접속지 | 직원·내부 요청이 "정상 손님" 재료에 섞이지 않게 |
| 탐지 제외 경로(`isExemptPath` — 정적 파일·웹훅·크론)와 `/cms` | 손님 행동이 아니다 |
| 차단된 요청·검사가 실패한 요청·내부 호출 | hooks 가 넘기지 않는다 |

| 상수 | 값 |
|---|---|
| 묶음 | 5분 |
| 내보내기 간격 | 60초(요청이 들어올 때 확인 — 타이머 없음) |
| 인스턴스당 방문자 상한 | 5,000(넘으면 새 방문자는 세지 않음) · 10분 조용하면 잊음 |
| 한 번에 내보내는 줄 | 500(남은 몫은 다음 차례) |
| 방문자당 검색어 구분용 기억 | 최대 50개의 짧은 지문(원문 아님), 묶음이 바뀌면 비움 |

`VisitRow` 칸의 뜻: `pages`/`data_reqs`/`api_reqs`(화면 종류 — `/api/` 는 api, `/__data.json` 은 data, 그 밖은 page) · `not_found`(404) · `errors`(5xx) · `searches`·`search_variety`(검색 파라미터가 있는 요청 수 / 서로 다른 검색어 수) · `seq_hits`(주소 끝 번호나 `id`·`page` 값이 직전 요청보다 정확히 1 큰 횟수 — 번호를 차례로 훑는 징후) · `ua_changes`(기기 정보가 바뀐 횟수) · `gap_count`·`gap_sum_ms`·`gap_sq_sum`(요청 간격의 개수·합·제곱합 → 평균과 흩어짐을 나중에 계산) · `transitions`(화면 종류 사이 이동 횟수) · `flagged`.

### 18-3. 탐지 기록 학습 — `learner/eventLearning.ts` + `learner/run.ts`

`runDailyLearning(admin, { hash })` 순서: ① 보관 기간 정리(스위치와 무관하게 항상) → ② 스위치·해시 확인(꺼짐 `off` / 열쇠 없음 `no_hash_key` 면 여기서 끝) → ③ 최근 14일 탐지 기록(최대 20,000건)·30일 차단 이력 읽기 → ④ 방문자·날짜별 요약 + 정답 + 참고 점수 → 저장(같은 방문자·날짜는 덮어씀) → ⑤ 최근 90일 요약으로 징후별 비중 학습 → 하루 1줄 저장.

| 규칙 | 값 |
|---|---|
| 정답 | 그 접속지의 **가장 최근 차단**이 관리자 손으로 풀렸으면 `benign`(정상 후보), 풀리지 않았거나 만료·자동 해제면 `attack`, 차단된 적 없으면 `unknown`(학습에 안 씀) |
| 징후 비중 | `w = (공격 방문자·날 수 + 1) / (공격 + 정상 + 2)` — 그 징후가 한 번이라도 나온 방문자·날 수로 센다 |
| 최소 재료 | 공격 정답 5건 미만이면 `skipped / too_few_attacks`(이전 값 유지) |
| 하루 변화 폭 | 징후마다 ±0.2 까지(넘으면 잘라 내고 `stats.clamped` 에 건수) |
| 급변 멈춤 | 이전에도 있던 징후가 4개 이상이고 그 절반 넘게 한도에 걸리면 `skipped / drift`(이전 값 유지) |
| 참고 점수 `shadowScore` | 그날 나온 징후마다 `w × min(1, 근거 수/5)` 를 구해 `1 − ∏(1 − 값)` 으로 합친 뒤 0~100. 배운 징후가 하나도 없으면 NULL |
| 이름 검증 | 징후·분류 이름은 `^[a-z][a-z0-9_]{0,79}$` 만 센다 |

참고 점수는 `security_learn_daily.shadow_score` 에만 저장된다. **`guard.check` 는 이 값을 읽지 않는다.**

### 18-4. 실패하면

| 상황 | 결과 |
|---|---|
| `security_learning_settings` 없음·읽기 실패 | 함정 켜짐·수집 꺼짐·학습 꺼짐으로 계속(기존 설정·차단 목록 읽기와 따로 실패한다) |
| `observe` 안에서 예외 | 삼킨다 — 응답 그대로 |
| `security_visit_merge` 실패·응답 뒤 실행 불가 | 그 1분 몫을 버린다(재시도 없음) |
| 학습 크론 실패 | 500 + 로그 `[cron/security-learn]`. 다음 날 다시 돈다(요약은 14일 창을 다시 읽으므로 하루 빠져도 메워진다) |
| 해시 열쇠 교체 | 이전 요약과 이어지지 않는다(지워지지는 않고 보관 기간 뒤 정리) |

## 19. 행동 판별·단계별 대응 (1.5.0)

| 파일 | 하는 일 |
|---|---|
| `learner/behavior.ts` | 특징 7개(`requests`·`no_page_ratio`·`not_found_ratio`·`seq_ratio`·`search_variety`·`ua_changes`·`steadiness`) 계산, 가운데(p50)·꼭대기(p99) 학습, 0~100 채점 + 이유 문장, 다시 채점(`evaluateBehavior` — 방문자 수 기준) |
| `learner/response.ts` | `decideResponse` — 올림·내림·승인 요청 판단(순수 함수). `block` 을 돌려주는 경우는 현재가 `block` 일 때뿐 |
| `learner/features.ts` | 수집기에 `setModel`·`suspect(ip)`·`takeDropped()` — 요청 5건마다 현재 묶음(이미 내보낸 몫 포함)을 채점, 70점 이상이면 5분간 의심 |
| `learner/store.ts` | `fetchLatestBehavior`·`fetchVisitRows`(요청 3건 이상, 최신 순, 최대 4만 줄)·`saveBehavior`·`setResponseMode`·`fetchLatestReadiness` |
| `learner/run.ts` | 징후 학습 뒤 행동 학습 → 다시 채점 → 판단 → 저장 → 단계 조정(절대 `block` 으로 올리지 않는다). 실패하면 `behavior: 'not_ready'` |
| `guard.ts` | `learnedResponse` — 단계별 대응, 안전 차단기(`noteActed`), 10분마다 배운 범위 다시 읽기(4일 넘으면 버림) |

**학습 보호.** 징후가 잡힌 묶음·직전 범위로 이미 의심인 묶음은 배우지 않는다. 방문자 1곳 몫은 min(50, max(3, 전체의 0.2%)) 묶음. 꼭대기는 하루 ±25% 안에서만 움직인다(직전 꼭대기가 0이면 제한 없음). 자료가 묶음 2000·방문자 200·7일에 못 미치면 건너뛴다.

**채점.** 특징별로 꼭대기를 넘은 정도를 0~1 로 바꿔 비중을 곱하고 겹쳐 더한다. 양만 보는 특징(`requests`·`ua_changes`·`search_variety`)으로 얻는 점수는 60점이 상한이고(`VOLUME_ONLY_CAP`), 행동 계열 특징이 함께 걸리면 그 특징들만의 점수의 절반만큼만 상한이 올라간다(최종 = min(전체 점수, 60 + 행동 점수 ÷ 2)) — 약한 행동 징후 하나로 양 점수가 통째로 풀리지 않는다.

**대응에서 빠지는 요청(`learnedSkips`).** `secFetchSite === 'cross-site'` · 정적 파일류(`isExemptPath`) · `learnedExemptPrefixes`. 수집(`observe`)과 대응(`check`)이 같은 판정을 쓴다. 직원·예외·사설 접속지는 그 앞에서 빠진다.

**차단 근거(`block` 단계).** 의심 + 같은 요청의 징후가 `showsAttack`(탐색·공격 문자열·공격 도구, 주의 이상)이고 점수가 있음 + 브라우저가 스스로 보낸 요청(`same-origin`·`none`, 또는 표식도 Referer 도 없는 도구 요청) + `auto_block` 켜짐. 근거가 있는 차단은 안전 차단기에 세지 않는다.

**기록.** `learned_suspect`·`learned_throttle`(등급 1, 점수 0) · `learned_block`(등급 3, 점수 100) · `learned_breaker`(등급 3, 점수 0). 학습 대응 기록의 주소는 첫 구간만 남긴다(`/contract/*`). detail 에는 점수와 고정 문구 이유만 들어간다.

| 실패 | 동작 |
|---|---|
| 대응 단계 칸을 못 읽음(006 미적용) | `observe`·대응 꺼짐으로 돈다 |
| 배운 범위 조회 실패 | 직전 값을 쓰되 4일 넘으면 버린다(대응 중지) |
| `security_learning_set_mode` 실패(차단기) | 그 인스턴스만 1시간 관찰만, 로그 `[guard] breaker` |
| 행동 학습 단계 예외 | 징후 학습 결과는 그대로 저장, `behavior: 'not_ready'` |

## 20. 필터 칩 (1.9.0)

탐지 규칙(`signatures.ts`)은 코드에 있어 바꾸려면 배포가 필요하다. 필터 칩은 그 위에 더해지는 층으로, DB 에 저장되는 작은 규칙을 배포 없이 등록·시험·적용·끈다. 기존 규칙은 칩으로 옮기지 않았다.

| 항목 | 내용 |
|---|---|
| 파일 | `chips.ts`(판독기 — 형식 검증 `parseChip`·일치 판정 `matchChip`·묶음 판정과 성적 `createChipEvaluator`, 순수 계산) · `chipStore.ts`(DB 접근 — `fetchLiveChipRows`·`mergeChipStats`·`createChip`·`setChipStatus`·`cleanupChips`) |
| 재료 | `pathExact` · `pathPrefix`(구간 경계에서만 일치) · `pathSegment` · `uaIncludes` · `method` · `browserMarks` · `rate{count, windowSec}`(같은 접속지가 창 안에 count 번을 넘긴 요청부터). 여러 개면 모두 맞아야 한다. 정규식은 없다 |
| 받지 않는 칩 | 주소·기기 정보 조건이 없는 칩 · `/` 나 한 글자 구간 · 4자 미만이거나 흔한 브라우저 이름뿐인 기기 정보 낱말 · 3자 미만 주소 구간(1.10.0) · 모르는 재료 · 점수 30 초과 · 차단 대응 |
| 상태 | `shadow` 걸린 횟수만 모은다 · `active` 대응한다 · `off` 싣지 않는다 |
| 대응 | `score` — 가벼운 징후 `chip_<id>` 로 기록하되 **기록 점수는 0**(칩 점수는 `detail.points`). 칩만으로는 차단 판단이 열리지 않고 점수도 쌓이지 않는다. 칩 점수는 접속지별 가산점(걸린 칩 가운데 가장 높은 하나, 최대 30 그리고 그때 차단 기준의 30% 까지, 차단 판단 창 동안 — 더 낮은 칩에 다시 걸려도 기한은 늘지 않는다)으로 서버 메모리에만 두었다가, 칩이 아닌 주의 등급 이상 징후로 자동 차단 판단이 열릴 때 합계에 한 번 더한다 · `throttle` — 읽기 요청(GET·HEAD)이 10초 20번을 넘는 몫만 429(징후 `chip_throttle`). 칩 징후 기록의 주소는 첫 구간만 남긴다 |
| 보호 대상 | 예외·사설 접속지(애초에 검사하지 않음) · 직원 접속지 · 관리자가 정상으로 표시한 접속지 · `learnedExemptPrefixes` 주소 · 사이트 자체 파일 구역(`isExemptPrefix`) — 대응하지 않고 성적의 `guarded_hits` 에만 센다. 다른 사이트가 불러온 요청과 파일 확장자로 끝나는 주소는 대응도 집계도 하지 않는다(§21) |
| 성적 | 칩·날짜(UTC)별 `hits`·`guarded_hits`·걸린 방문자 해시(한 번 저장에 칩당 200곳까지). 1분마다 `onChipFlush` 로 넘긴다. 서버가 그 전에 내려가면 그 몫은 사라진다 |
| 안전 차단기 | 한 인스턴스에서 10분 안에 서로 다른 15곳 넘게 **한 칩**의 속도 제한에 걸리면 그 칩만 끈다 — DB 에서 `off` 로 바꿔 다른 인스턴스도 30초 안에 내려놓고(그 저장이 실패해도 이 인스턴스는 1시간 동안 그 칩에 대응하지 않는다), 위험 등급 징후 `chip_breaker` 를 남긴다(경보 경로). 다른 칩은 계속 일한다(1.10.0 — 그 전에는 칩 대응 전체를 1시간 멈췄다) |
| 상한 | 한 번에 싣는 칩 100개(`CHIP_LIMITS.maxChips`) · 적용 칩 50개(DB) · 요청에서 살피는 길이 주소 2000자·기기 정보 1000자 |
| 실패 시 | 스위치·칩 표를 못 읽으면 직전 목록을 그대로 쓰되 10분 넘게 못 읽으면 내려놓는다(처음이면 칩 없음). 칩 목록이 바뀌면(끄기·전체 스위치 포함) 그때까지의 가산점도 비운다. 가산점이 섞인 자동 차단은 사유에 '필터 칩 가산 N 포함'을 적는다. 형식이 틀린 칩은 건너뛴다. 성적 저장 실패는 버린다. 어느 경우에도 요청은 통과한다 |
| 끄기 | `UPDATE public.security_learning_settings SET chips_enabled = false WHERE id = 1;`(최대 30초 뒤 반영) |

약속하지 않는 것: 가산점과 안전 차단기는 서버(인스턴스)마다 따로 기억한다. 형식 검사는 '너무 넓은 칩'을 다 걸러내지 못한다(흔한 낱말의 변형·최상위 주소는 통과한다) — 적용 전에 시험 상태의 성적(`guarded_hits`·걸린 방문자 수)을 사람이 확인해야 한다. 로그인한 손님이 칩에 걸렸는지는 세지 않는다(`guarded_hits` 는 위 보호 대상만 센다).

## 21. 필터 칩 자가 고도화 (1.10.0)

10분마다 도는 주기(`/api/cron/security-chips` → `learner/chipCycle.ts` `runChipCycle`)가 칩을 스스로 만들고, 시험하고, 끈다. 자동 적용 스위치(`chips_auto`, 기본 꺼짐)를 켜면 시험 성적이 좋은 속도 제한 칩을 스스로 적용한다. 외부 AI 를 쓰지 않는다 — 통계만으로 정한다.

원칙 하나: **모르는 채로 정하지 않는다.** 방문자를 다 읽지 못했거나 가르지 못한 칩·주소는 적용·생성을 미룬다. '자료가 없어 모름'과 '읽지 못함'은 다른 값이다.

| 항목 | 내용 |
|---|---|
| 재료 ① 없는 주소 | `probes.ts` — `guard.observe` 가 응답 뒤에 404 응답의 주소 앞 두 구간(소문자)과 방문자 해시를, 정상 응답은 첫 구간 횟수만 모아 1분마다 `onProbeFlush` 로 넘긴다. 번호·긴 값·숫자가 6개 이상 든 구간·영문 밖 글자 구간은 담지 않는다. 방문 요약 수집 스위치(`collect_enabled`)를 따르고 보호 대상 주소·접속지는 모으지 않는다 |
| 재료 ② 탐지 기록 | 최근 3일의 주의 등급 이상 탐지 기록(최근 것부터 한 번에 받는 만큼)에서 기기 정보의 프로그램 이름(`이름/버전`)을 뽑아 서로 다른 접속지 수를 센다 |
| 자료 읽기 | 성적·후보 주소·방문자 요약은 DB 함수가 합산해 준다(sql/011 의 읽기 전용 함수 3개). 줄 단위로 읽지 않는다 — 한 번에 받는 줄 수 상한에 잘리면 빠진 방문자가 '손님 아님'으로 읽히기 때문이다. 받은 줄 수가 상한(`ROW_CAP`)에 닿거나 방문자 요약이 물은 수만큼 돌아오지 않으면 그 주기는 아무것도 정하지 않는다 |
| 방문자 가르기 | `classifyVisitor` — 직원·평소처럼 둘러본(화면 3곳 이상·없는 주소 30% 이하) 방문자는 손님 · 징후가 잡혔거나 없는 주소만 두드린(5회 이상·절반 초과) 방문자는 나쁨 · 자동 프로그램 · 그 밖은 모름. 한 주기에 `maxVisitors` 명까지 — 이미 있는 칩(적용 중인 칩 먼저, 그다음 오래 시험한 것부터)의 방문자를 먼저 읽고, 상한 밖은 '읽지 못함'으로 남는다. 손님 비중은 읽은 방문자 가운데서 센다 |
| 자동 생성 | 주소 칩(`proposePathChips`) — 최근 3일 서로 다른 4곳 이상이 8회 이상 두드렸고, 그 방문자를 모두 읽어 갈랐으며, 손님이 없는 주소. 후보는 DB 가 방문자 수 조건을 먼저 본 뒤 방문자 많은 순으로 고른다. 첫 구간 칩은 그 구간에 정상 응답이 한 번도 없을 때만. 실제로 있는 구역 아래의 두 구간 칩은 방문자의 절반 이상이 나쁨·자동 프로그램일 때만. 대응은 속도 제한. 기기 정보 칩(`proposeUaChips`) — 징후가 잡힌 3곳 이상이 함께 쓴 프로그램 이름(흔한 브라우저 낱말·정상 서비스·앱 통신 이름 제외), 가산점 10. 한 번에 주소 5개·기기 정보 2개, 자동 생성 동시 40개·하루 20개(DB). 이미 같은 조건을 보는 칩(최근 30일 안에 꺼진 것 포함)이 있으면 만들지 않는다. 새 칩은 항상 시험 상태이고, 자동 적용 스위치가 꺼져 있어도 만들어진다 |
| 자동 적용 | `chips_auto` 가 켜져 있을 때만, 자동 생성된 **속도 제한** 칩만 — 마지막으로 시험이 된 지 24시간 이상 · 최근 7일 10회·3곳 이상 · 보호 대상 0회 · 걸린 방문자를 모두 읽어 갈랐고 손님 0명 · 절반 이상이 나쁨 또는 자동 프로그램. DB 함수가 다시 확인한다(스위치·기간·횟수·너무 넓지 않음·동시 20개). 가산점 칩은 스스로 적용하지 않는다 — 가산점은 차단 판단에 닿기 때문이다 |
| 자동 끄기 | 자동 생성 칩만 — 최근 이틀 보호 대상이 걸림(`guarded`) · 읽은 방문자의 20% 넘게 손님(`customers`) · 14일 동안 적용되지 못한 시험 칩이나 적용 뒤 14일이 지났는데 최근 7일 동안 아무것도 걸리지 않은 칩(`stale`). 사람이 만든 칩은 안전 차단기만 끈다. 스위치와 무관하게 돈다 |
| 보호 대상 | 서버가 아는 사실로만 정한다 — 직원 접속지 · 정상으로 표시한 접속지 · 관리자·결제·서명·인증 주소 · 사이트 자체 파일 구역(`isExemptPrefix`). 이런 요청에는 대응하지 않고 성적에 따로 센다. '다른 사이트가 불러온 요청' 표시와 주소 끝의 파일 확장자는 보내는 쪽이 꾸밀 수 있어 대응도 집계도 하지 않는다 |
| 실제로 있는 주소 (1.10.1) | 스스로 만든 주소 칩(`source = auto` + `pathPrefix`/`pathExact`)이 보는 주소에서 정상 화면(GET · 2xx)이 나가면 `guard.observe` 가 그 칩의 `guarded_hits` 에 남긴다(누가 요청했는지·기록 수집 스위치와 무관, 3xx·다른 요청 방식은 세지 않는다). 없는 주소 탐색을 보고 만든 칩이 손님이 쓰는 주소를 덮은 경우다 — 그 칩은 적용되지 않고 다음 주기에 꺼진다(`guarded`). 사람이 만든 칩·기기 정보 칩은 세지 않는다. 성적 저장 시점은 `observe` 에서도 본다. 한계: 시험 기간 내내 아무도 열지 않은 주소는 가려내지 못한다(적용 뒤 처음 정상 화면이 나간 다음 주기에 꺼진다) · 저장 전에 서버가 내려가면 그 기록은 사라진다 · 실제로 있는 구역 아래의 주소는 화면 데이터 요청이 정상 응답으로 나갈 수 있어 그 아래를 보는 칩은 요청 하나로 꺼질 수 있다(대응이 사라질 뿐이다) · 이 칩의 '걸린 횟수'에는 정상 화면이 나간 횟수가 섞인다 |
| 사람이 하는 일 | 대시보드 '필터 칩' 구역 — 칩별 성적(걸린 횟수·방문자 수·보호 대상 횟수)을 보고 적용·끄기·다시 시험, 자동 적용 스위치. 사람이 적용할 때도 보호 대상이 최근 7일 안에 걸렸거나 너무 넓은 칩은 DB 가 거절한다. 차단은 여전히 칩만으로 일어나지 않는다 |
| 기록 | `security_chip_log` — 등록·상태 변경·자동 적용(근거 포함)·자동 끄기(이유) |
| 스위치 | `chips_enabled`(칩 전체) · `chips_auto`(자동 적용 — 기본 꺼짐) |
| 실패 시 | 저장소를 못 읽거나(sql/011 전 포함) 방문자를 가르지 못하면 그 주기는 아무것도 정하지 않는다. DB 가 거절한 건은 세기만 하고 다음 주기에 다시 본다. 어느 단계가 실패해도 탐지·차단에는 영향이 없다 |
| 상수 | `CHIP_AUTO`(`learner/chipCycle.ts`) · `PROBE_LIMITS`(`probes.ts`) · `ROW_CAP`(`chipStore.ts`) |

약속하지 않는 것: 자동 생성은 '없는 주소 탐색'과 '징후가 잡힌 프로그램 이름' 두 가지 모양만 만든다. 서버가 1분 안에 내려가면 그동안 모은 없는 주소 기록은 사라진다. 방문자 가르기는 방문 요약 수집이 켜져 있어야 손님을 알아본다 — 꺼져 있으면 재료도 모이지 않아 자동 생성이 쉰다. 자동 칩이 스스로 꺼질 때 경보는 보내지 않는다(기록과 대시보드의 '꺼짐' 표시로 남는다). 방문자가 아주 많은 주소(목록 상한 초과)에는 칩이 스스로 만들어지지 않는다.
