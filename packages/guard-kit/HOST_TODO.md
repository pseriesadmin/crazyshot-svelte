# 호스트 접점 목록 — 받는 쪽이 고칠 곳 (guard-kit 1.10.2)

`node doctor.mjs <호스트 루트>` 가 아래 대부분을 자동으로 찾아 준다. 절차는 `docs/INTEGRATION_GUIDE.md`.

## 1. 반드시 (탐지·차단·횟수 제한이 동작하려면)

| # | 위치 | 할 일 | 확인 |
|---|---|---|---|
| 1 | DB | `sql/001 → 002 → 003 → 004` 적용(스테이징 먼저). `security_*`·`cms_security_*` 이름이 호스트에 이미 없는지 먼저 확인 | `sql-tools/verify.sql` 전부 ok |
| 2 | `src/hooks.server.ts` | `sequence(guardHandle, 기존 handle)` — 맨 앞 | doctor [4] |
| 3 | 환경변수 | `PUBLIC_SUPABASE_URL`(또는 `SUPABASE_URL`)·`SUPABASE_SERVICE_ROLE_KEY`. 이름이 다르면 `instance.ts` `readEnv` | doctor [6] |
| 4 | 배포 환경 | `getClientAddress()` 가 실제 클라이언트 주소를 주는지(프록시 뒤라면 어댑터 설정) | 배포 후 `security_events` 의 접속지가 여러 값 |
| 5 | `vercel.json` + `CRON_SECRET` | 정리 크론 등록(안 하면 기록이 계속 쌓인다) | doctor [5] |
| 6 | 폭주 규칙 | 기본 경로 접두사는 원본 것 — 호스트의 검색·인증·결제·채팅 경로로 `burstRules` 지정 | INTEGRATION_GUIDE §7-5 |
| 7 | 탐지 규칙과 겹치는 정상 경로 | 호스트가 `.php`·`.zip`·`/config.json` 등을 실제로 서비스하는지 | INTEGRATION_GUIDE §1-4·§7-6 |

## 2. 기능별 (필요한 것만)

| 기능 | 위치 | 할 일 |
|---|---|---|
| 로그인 공격 탐지 | 로그인 액션·API | 실패 직후 `reportLoginFailure(ip)`, 잠금 중 재시도는 `{ locked: true }` |
| AI 채팅 조작 탐지 | AI 채팅 API | AI 호출 전 `inspectChatMessage(ip, text)` → `skipAi` 면 AI 만 건너뜀 |
| 횟수 제한 | 인증번호 발송·가입 여부 확인·비밀번호 재설정·인증번호 검증·AI 호출 | `allowRequest([...])` → false 면 429. 한도는 호스트가 정한다 |
| 자동 차단 제외(관리자) | `instance.ts` `GUARD_KIT_TODO(1)` | 최근 로그인한 관리자 접속지 조회. 기록 표가 없으면 `GUARD_ALLOW_IPS` |
| 긴급 경보 수신자 | DB `security_alert_recipients()` | `sql-tools/recipients.example.sql` 을 호스트 관리자 표에 맞게 — **누가 받는지는 사람이 정한다**. 삭제·정지 계정 제외 |
| 긴급 경보 푸시 | `instance.ts` `GUARD_KIT_TODO(2)` | 호스트 푸시 함수(동적 import), 전달된 사용자 id `Set` 반환. 개인 알림 수신 설정과 무관하게 보내는 경로 |
| 긴급 경보 문자 | `instance.ts` `GUARD_KIT_TODO(3)` + `alert.ts` | `sendSms`(실패 시 throw)·`isSmsConfigured`. **`alert.ts` 의 `[크레이지샷]` 4곳을 호스트 상호로**(`ALERT_SMS_TEXT` 3 + `GUARD_DOWN_NOTICE.smsText`), 단문 90바이트 이하 |
| 관제 작동 이상 알림 | 환경변수 `GUARD_EMERGENCY_PHONE` | 운영 담당 휴대폰. 긴급 경보를 꺼 두어도 이 번호로는 문자가 간다. 필요 없으면 `instance.ts` 의 `onHealthAlert` 를 지운다. ⚠ 로컬 개발 환경에 문자 키와 이 번호를 함께 두면 로컬 DB 끊김에도 실제 문자가 나간다 |
| 차단 응답 문구 | `handle.ts` `GUARD_BLOCK_MESSAGE` | 호스트 문구로(이유·점수를 알려 주지 않는 짧은 문장) |
| 푸시 링크 | `instance.ts` `DASHBOARD_PATH` | 호스트의 관제 화면 주소 |
| 보관 기간 | 크론 라우트 `p_days: 14` | 호스트 개인정보 방침에 맞게(DB 하한 7일). 처리방침에 보안 목적 접속 기록 수집·보관 기간 기재 |

## 3. cms 그룹(`--with-cms`)을 옮길 때

| 파일 | 호스트 의존 | 할 일 |
|---|---|---|
| `src/routes/cms/set/security/+page.server.ts` | `$lib/server/requireTrueSuperadmin` · `$lib/server/getCmsRoleForAction`(접속지 상세 조회 때 열람 등급 확인) · `$lib/server/cmsAdminAuditLog`(`insertCmsAdminAuditLog`) · `$lib/utils/cmsPermissions`(`ROLE_LEVEL`·`getRoleLevel`·`hasSettingsAccess`) · `./$types` | 호스트의 관리자 권한 확인·감사 기록으로 교체. 원본 정책: 열람 매니저 이상, 차단·해제·설정 변경 최고관리자. 감사 기록 종류 `security_guard_change` |
| `src/routes/cms/set/security/+page.svelte` | `$lib/components/cms/CmsKpiGrid.svelte` · `$lib/components/cms/CmsPagination.svelte`(쪽 번호) · `$lib/components/cms/CmsStatRing3D.svelte`·`CmsStatBars3D.svelte`·`CmsStatBarsH3D.svelte`(입체 그래프) · `$lib/components/common/ChevronIcon.svelte`(펼침 화살표) · `$lib/utils/toast`(`csToast`) · CSS 토큰(`--cs-*`·`--cms-radius-*`) | 호스트 부품으로 교체하거나 인라인 |
| `src/lib/utils/guardOffWarnings.ts` · `securityIpProfile.ts` | 없음 | 그대로 |
| DB `cms_security_ip_profile` (`sql/004`) | `[호스트]` 표시 5곳 | 관리자 이름 2곳·관리자 로그인 기록 3곳이 빈 값이다. 호스트의 관리자 표로 채우면 차단한 사람 이름과 "정상 사용자가 섞여 있을 수 있음" 판단이 관리자에게도 동작한다. 비워 두면 **관리자가 쓰는 접속지도 공격으로만 보일 수 있다** — 차단 전에 확인한다. 회원 로그인은 Supabase 표준 표에서 세므로 그대로 동작 |
| 경로 | `/cms/set/security` | 호스트 관리자 경로로 옮기면 `instance.ts` `DASHBOARD_PATH`·폭주 규칙의 `/cms/login`·`signatures.ts` 의 `/cms` 판정(자동화 접속 기록 범위)도 확인 |
| 메뉴 | — | 호스트 관리자 메뉴에 등록 |

서버 계약(새로 만들 때도 지킬 것): 수동 차단은 요청자 자신의 접속지·예외 IP·사설 주소를 거절 · 조작 뒤 `guard.markBlocked`/`markUnblocked`/`invalidateState`·`guardAlerter.invalidateSettings()` 호출 · 스위치를 저장하는 폼은 숨은 표식 칸(`rate_limit_field`)이 있을 때만 그 스위치를 저장(배포 전에 열어 둔 옛 화면이 스위치를 꺼 버리지 않게).

## 4. secrets 그룹(`--with-secrets`)

`secretHash.ts` 는 함수만 준다. 인증번호·링크 표의 해시 칸·검증 SQL·만료·시도 제한은 호스트 작업이다 — 별도 계획으로(TECHNICAL_REFERENCE §10, CRAZYSHOT_AS_BUILT §6).

## 5. 관리자 경로가 `/cms` 가 아닌 호스트

코어 `signatures.ts` 는 `/api/`·`/cms` 로 시작하는 경로에서만 "자동화 클라이언트·빈 접속 정보"를 기록한다. 관리자 경로가 다르면(`/admin` 등) 그 경로에서는 이 두 가지 관찰 기록(점수 5·10)이 남지 않는다 — 차단·다른 탐지에는 영향이 없다. 필요하면 코어의 `isApiOrCms` 한 줄을 조정한다(코어 수정으로 기록해 둔다).

## 6. 함정 주소·수집·학습 (1.4.0)

| 할 일 | 안 하면 |
|---|---|
| `static/robots.txt` 의 `User-agent: *` 묶음에 `Disallow: /backup-admin`·`/admin-export`·`/internal-api`(끝에 `/` 없이 — 주소 자체도 금지되게) | 규칙을 지키는 검색 로봇이 우연히 들어오면 60분 차단될 수 있다(링크가 없어 가능성은 낮다) |
| 위 3개 주소로 실제 화면·파일이 있는지 확인. 있으면 `instance.ts` 의 `createGuard({ …, decoyPaths: ['/다른-주소', …] })` 로 바꾸고 robots.txt·`decoy.test.ts` 도 맞춘다 | **그 화면에 온 정상 방문자가 즉시 차단된다** — doctor 가 실패로 알려 준다 |
| `vercel.json` 에 `/api/cron/security-chips`(10분마다) 등록 | 필터 칩이 스스로 만들어지거나 적용·꺼지지 않는다(사람이 등록·적용한 칩은 그대로 일한다) |
| `vercel.json` 에 `/api/cron/security-learn`(매일 1회) 등록 | 보관 기간이 지난 요약이 지워지지 않고 탐지 기록 학습이 돌지 않는다 |
| (권장) `GUARD_HASH_KEY` 환경변수 — 32자 이상 임의 값 | `CRON_SECRET` 에서 파생한 열쇠를 쓴다(동작은 같다. `CRON_SECRET` 을 바꾸면 그 전 요약과 이어지지 않는다) |
| 연결 틀을 고쳐 쓴 호스트: `handle.ts` 에 응답 뒤 `guard.observe(info, response.status, flagged)`, `instance.ts` 에 `visitHash`·`onVisitFlush` | 함정·기존 관제는 그대로 돌고 방문 요약만 쌓이지 않는다 |
| 관리자 경로가 `/cms` 가 아니면 | 관리자 화면 요청도 방문 요약에 섞인다(코어는 `/cms` 만 뺀다) — 직원 접속지를 `getProtectedIps` 로 돌려주면 빠진다 |

끄기: `UPDATE public.security_learning_settings SET decoy_enabled = false, collect_enabled = false, learn_enabled = false WHERE id = 1;`(칸별로, 최대 30초 뒤 반영). 스위치를 바꾸는 화면은 아직 없다.

## 7. 행동 판별·단계별 대응 (1.5.0)

| 할 일 | 안 하면 |
|---|---|
| `instance.ts` 의 `learnedExemptPrefixes` 를 서비스의 실제 주소로 — 관리자 화면·기능, 결제(복귀 화면 포함)·서명·인증처럼 "잠시 후 다시"가 뜨면 안 되는 흐름 | 기본값(`/cms`, `/api/cms`)만 빠진다. 관리자 기능 호출이 손님 행동으로 섞여 배워지고, 의심 접속지의 결제 복귀 화면이 속도 제한에 걸릴 수 있다 |
| 관리 화면 주소가 기본값과 다르면 `instance.ts` 에 `staffPathPrefixes`(직원만 여는 주소)·`staffPublicPrefixes`(그 가운데 로그인 없이 열리는 곳)를 준다(1.8.0) | 기본값(`/cms`·`/api/cms`, 로그인 화면 `/cms/login`)으로 판별한다. 주소가 다르면 직원이 손님으로 세어지고, 로그인 없이 열리는 관리 주소가 더 있으면 그곳을 연 손님이 직원으로 빠진다 |
| 연결 틀을 고쳐 쓴 호스트: `handle.ts` 에 `verdict.throttled` → 429 + `retry-after` 분기(차단 분기 뒤, `guardSeen` 앞) | 속도 제한 단계가 되어도 아무 일도 일어나지 않는다(기록만 남는다) |
| 차단 단계 승인 화면(또는 운영 절차) — 승인자 확인 뒤 `setResponseMode(admin, { mode: 'block', reason: 'approved', by: <관리자 id> })`. 승인 전에 `fetchLatestReadiness` 로 최근 판단을 다시 확인 | 차단 단계로 올라가지 않는다(속도 제한까지만). 승인 요청은 `security_learning_settings.block_requested_at` 에 서 있다 |
| 속도 제한이 손님에게 문제를 일으킬 때 끄는 방법을 운영 문서에 — `respond_enabled = false` | 보안 관제 화면 '방어 설정'의 "학습 자동 대응 사용" 체크를 끄고 저장한다(마스터만). 화면을 설치하지 않았다면 SQL 을 직접 실행 |
| 안전 차단기 기록(`learned_breaker`, 위험 등급)을 경보로 받기 — 기존 경보 설정이 켜져 있으면 함께 간다 | 대응이 꺼진 것을 탐지 기록에서만 알 수 있다 |

## 8. 직원 표시·관리 화면 권한 (1.10.1)

| 할 일 | 안 하면 |
|---|---|
| 연결 틀을 고쳐 쓴 호스트: `handle.ts` 의 `guard.check`·`guard.observe` 에 넘기는 요청 정보에 `dataRequest: event.isDataRequest` 한 줄을 더한다(새로 설치했거나 손대지 않은 `handle.ts` 는 설치기가 바꿔 준다) | 화면 데이터 요청(`…/__data.json`)이 관리 화면을 '실제로 연' 것으로 세어져, 직원이 아닌 접속지에 직원 표시가 붙을 수 있다 — 그 접속지는 '실제 고객 수'에서 빠지고 칩 자가 고도화에서 손님으로 분류된다. SvelteKit 은 이 접미사를 떼어 낸 주소를 hooks 에 넘기므로 주소만으로는 가릴 수 없다 |
| (SvelteKit 이 아닌 호스트) 화면을 그리지 않고 데이터만 돌려주는 요청이면 `dataRequest: true` 를 직접 준다 | 위와 같다 |
| **관리 화면의 권한 확인을 레이아웃 load 한 곳에만 두지 않는다.** 데이터를 읽는 각 화면의 서버 load 는 읽기 전에 `await parent()` 로 상위 확인을 다시 실행한다(또는 hooks 에서 관리 주소의 읽기 요청을 직원만 통과시킨다) | 화면 데이터 요청은 상위 load 를 실행하지 않고 그 화면의 load 만 실행하게 할 수 있다 — 관제 키트가 막아 주는 영역이 아니라 호스트 화면의 몫이다. 키트의 `cms/set/security/+page.server.ts` 는 이미 이 방식이다 |
| (권장) 위 규칙을 지키는지 관리 화면 폴더 전체를 읽어 확인하는 소스 점검 시험을 호스트에 둔다 | 새 화면을 만들 때 빠뜨려도 알 수 없다 |

직원 표시는 화면·기능을 여는 요청 방식(GET·HEAD·POST·PUT·PATCH·DELETE)의 정상 응답(2xx)만 본다 — 그 밖의 방식(OPTIONS 등)과 화면 데이터 요청은 세지 않는다.

자동 탐지: 설치기는 의존 패키지 유무만, 점검기(doctor)는 설치 기록·호스트 모듈 연결·어댑터 표시·hooks·크론·환경변수 이름·상호 문구·라우트 연결을 본다. DB 는 `verify.sql`.
