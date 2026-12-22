# 원본(크레이지샷) 구축 기록 — AI·자동화 공격 방어 (2026-11-10 ~ 12-13)

작성 2026-12-13(KST). 이 키트가 뽑혀 나온 원본 프로젝트(crazyshot.kr — 촬영장비 렌탈, SvelteKit 5 + Supabase + Vercel + 토스페이먼츠)에 **실제로 무엇이 어떻게 들어갔는지**의 기록이다.
키트에 담긴 것과 담기지 않은 것을 구분해 적었다 — 받는 쪽이 "원본은 여기까지 했다"를 보고 자기 프로젝트의 범위를 정하는 용도다.
약점·우회 지점의 상세는 적지 않았다(한계는 `TECHNICAL_REFERENCE.md §17` 수준). 시각은 모두 한국 시각.

---

## 1. 무엇을 만들었나 (기능 13가지)

| # | 기능 | 키트에 있나 |
|---|---|---|
| 1 | 모든 요청을 먼저 보는 보안 검사 — 경로 탐색·공격 문자열·공격 도구·AI 크롤러·폭주를 점수로 쌓고 위험 접속지는 임시 차단(403). 고장 나면 통과 | ✅ core |
| 2 | 관리자 보안관제 화면 `/cms/set/security` — 시간대별 탐지, 차단 목록(수동 차단·해제), 방어 설정, 경보 설정·이력·시험 발송 | ◐ cms 그룹(호스트 화면 부품 의존) |
| 3 | 긴급 경보 — 확실한 공격 신호일 때 매니저 이상 관리자 전원에게 푸시+문자(같은 접속지 1시간 1회, 시간당 상한, 문자 최대 20명) | ✅ core(발송 수단은 호스트 주입) |
| 4 | 요청 횟수 제한 — 인증번호 발송·가입 여부 확인·아이디 찾기·비밀번호 재설정·기존 회원 인증·채팅 전송에 접속지·사용자·번호별 상한 + 끄기 스위치 | ✅ core + sql/003 (어느 라우트에 거는지는 호스트) |
| 5 | 가입·계정 여부 추측 방지 — 가입 여부 확인을 서버 API 로 옮기고, 비밀번호 재설정은 일치·불일치·관리자 계정을 응답으로 구분하지 않음(응답 모양·최소 지연 통일) | ✕ 호스트 라우트 설계(패턴은 §6) |
| 6 | 비밀값 보호 — 문자 인증번호·관리자 초대/복구 링크를 변환값으로만 저장, 틀린 입력 5회면 즉시 만료, 공동현관 출입번호는 서버 전용 표로 분리, 대여가 끝나면 출입번호·무인보관함 값 삭제 | ◐ `secretHash.ts` 만(secrets 그룹). 표·SQL 은 호스트 |
| 7 | 고객정보 대량 열람 경보 — 한 직원이 1시간에 연 고객 수가 기준을 넘으면 경보+감사 기록(열람은 막지 않음) | ✕ (경보 경로 `guardAlerter.notice` 는 키트에 있음) |
| 8 | 보안 헤더 + 관찰용 CSP(위반 보고 수집, 차단 아님) | ✕ |
| 9 | AI 채팅 조작 탐지 — 조작 시도로 보이는 메시지는 정상 접수·관리자 전달은 하되 AI 단계만 건너뜀. 원문은 보안 기록에 남기지 않음 | ✅ core + `inspectChatMessage` |
| 10 | 저장 실패를 성공으로 표시하던 화면 수정(내정보·상품 이미지·검색 설정) | ✕ (보안 무관 — 같은 기간 작업) |
| 11 | 관제 고장 알림 — 검사가 설정·차단 목록을 3분 넘게 연속 3회 이상 읽지 못하면 알림. 긴급 경보를 꺼도 비상 번호로 문자 | ✅ core |
| 12 | 꺼진 방어 항목 안내 — 보안관제 화면 맨 위에 꺼진 스위치를 한 줄씩 | ◐ cms 그룹(`guardOffWarnings.ts`) |
| 13 | 이식 키트 `packages/guard-kit` | 이 폴더 |
| 14 | (2026-12-15~16) 즉시 차단·깨진 주소 검사·오탐 축소, 공격 요청 쿼리 기록, 접속지 행위 기록·탐지 상세 펼쳐 보기, 차단 기간 변경 | ✅ core + cms 그룹 + sql/004 (1.3.0) |
| 15 | (2026-12-16) 자동 점검 보안봇 | ✕ 제외 결정 |

## 2. 커밋·배포

| 커밋 | 내용 | 규모 |
|---|---|---|
| `24511de2` | 보안 관제·자동 차단·경보, 요청 횟수 제한과 끄기 스위치, 인증번호·링크 보호 | 104개 파일 +8764 −180 |
| `2648df5f` | 저장 실패를 성공으로 표시하던 화면 수정 | 8개 파일 +257 −29 |
| `a543d4cb` | 직원 접속이 공격 징후로 잘못 기록되던 문제 + 관제 화면 시간 표기 | 7개 파일 +41 −11 |
| `96596a92` | 관제 고장 알림 + 꺼진 방어 항목 안내 | 24개 파일 +543 −13 |

앞의 세 커밋은 한 번에, 네 번째는 따로 운영 브랜치에 병합·배포됐다(2026-12-11·12-12). 키트 1.2.0 의 기준 커밋은 `96596a92`, 1.3.0 은 `a8ea68d7`.

## 3. DB 마이그레이션 (8건 + 이후 추가 2건, 전부 신규 파일)

| 번호 | 파일 | 내용 | 키트 |
|---|---|---|---|
| #752 | `…_752_recovery_otp_send_limit.sql` | (선행 작업) 복구 인증번호 발송 제한 | ✕ |
| #807 | `…_807_security_guard.sql` | 탐지 기록·차단 목록·설정 표 + 함수 5개 + 감사로그 종류 | `sql/001`(감사로그 블록 제외) |
| #808 | `…_808_security_alert.sql` | 경보 설정 컬럼 4·이력 표 2·선점/수신자 함수·정리 함수 교체 | `sql/002`(수신자 함수는 0명 기본값) |
| #809 | `…_809_security_privacy_limits.sql` | 횟수 제한 표·함수, 고객정보 열람 집계, 정리 함수 교체 | `sql/003`(횟수 제한 부분만) |
| #833 | `…_833_secret_hash_phase1.sql` | 변환값 칸 추가(옛·새 코드 모두 동작), 출입번호 서버 전용 표, 대여 종료 시 비밀값 삭제 | ✕ |
| #834 | `…_834_secret_hash_phase2.sql` | 원문 저장 금지 제약 | ✕ |
| #861 | `…_861_otp_attempt_limit_locker_closed.sql` | 틀린 입력 5회 즉시 만료, 완료 예약에 무인보관함 저장 거절 | ✕ |
| #901 | `…_901_security_rate_limit_switch.sql` | 횟수 제한 끄기 스위치 + 계수 함수 교체 | `sql/003` |
| #906 | `…_906_security_top_ips_page.sql` | (2026-12-15 추가) 위험 접속지 쪽 단위 조회 | `sql/004` |
| #913 | `…_913_security_ip_profile.sql` | (2026-12-16 추가) 접속지 행위 기록 | `sql/004`(관리자 표 조회 5곳은 빈 값) |
| #926 | `…_926_security_learning.sql` | (2026-12-21 추가) 함정 스위치·방문 요약·탐지 기록 요약·학습 결과 표 4 + 함수 2 — **작성 시점에 테스트 DB 에만 적용, 운영 DB 미적용** | `sql/005`(본문 그대로) |
| #927 | `…_927_security_learned_response.sql` | (2026-12-21 추가) 대응 단계 칸·승인 함수 `security_learning_set_mode`·`security_visit_merge` 보정 — **테스트 DB 만 적용, 실서비스 미적용**. 승인은 보안봇 제안 `learned_block_on` 을 마스터가 승인(최근 판단 재확인 뒤 실행). 빼 둔 주소: 관리자·결제·계약 서명·인증·QR·이슈 접수 |

운영 DB 적용 순서(2026-12-11 20:06~20:12): `#752 → #807 → #808 → #833 → #809 → #901 → #834 → #861`.
**다시 실행하면 안 되는 순서**(뒤의 것이 앞의 함수를 교체했기 때문): #834 뒤에 #833 · #901 뒤에 #809 · #809 뒤에 #807. 키트의 001·002·003 도 같은 성질이다(`DB_CONTRACT.md §1`).

## 4. 코드가 연결된 지점 (원본)

| 지점 | 원본 파일 | 방식 | 키트의 대응 |
|---|---|---|---|
| 요청 검사 | `src/hooks.server.ts` — `handle` 맨 앞의 인라인 블록(`!event.isSubRequest` → `guard.check` → 403) | 직접 호출 | `handle.ts` `guardHandle` (같은 동작) |
| 관리자 로그인 | `src/routes/cms/login/+page.server.ts` | 실패 시 `cms_login_failed`(등급 1·8점), 잠금 중 재시도 `cms_login_blocked`(등급 2·40점) | `reportLoginFailure(ip, { signaturePrefix:'cms_login' })` |
| AI 채팅 | `src/routes/api/chat/message/+server.ts` | `scorePromptInjection` → 40 이상 기록, 60 이상 AI 단계 생략 | `inspectChatMessage` |
| 횟수 제한 | §5 의 라우트 11곳 + `piiViewAudit.ts`·`editOrderRateLimit.ts` | `takeRates(admin, rules)` | `allowRequest(rules)` |
| 가입 여부 확인 남용 | `api/auth/check-registered`, `api/auth/find-email/check` | 한도 초과 시 `guard.report({ category:'abuse', … })` | `guard.report` 직접 |
| 정리 크론 | `src/routes/api/cron/security-cleanup/+server.ts` + `vercel.json` `40 2 * * *`(매일 11:40) | `security_events_cleanup(14)` | api 그룹(그대로) |
| 어댑터 | `src/lib/server/guard/instance.ts` | service_role · 최근 7일 관리자 접속지(`cms_login_logs`) · 푸시(`sendSecurityPushToUsers` — 수신 설정과 무관한 보안 알림 경로) · 문자(`sendSms`) · 비상 번호(`SMS_TEST_PHONE`, 없으면 발신번호) | `files/…/instance.ts`(원본 예시) / `templates/…/instance.ts`(중립) |
| 경보 뒤처리 | `runInBackground`(Vercel `waitUntil`) — 다른 모듈의 함수를 빌려 씀 | — | `background.ts` 로 분리 |

원본에만 있는 방어선(키트 밖): 보안 헤더·관찰용 CSP(`securityHeaders.ts`·`api/security/csp-report`), 고객정보 열람 집계(`piiViewAudit.ts`), 출입번호 서버 전용 읽기(`frontdoorPassword.ts`), 함수 권한 누락 자동 검사 시험(`migrationSecurityDefinerGrant.test.ts`).

## 5. 횟수 제한 — 원본이 건 곳과 한도

| 라우트 | bucket | 기준 | 한도 |
|---|---|---|---|
| 가입 여부 확인 `api/auth/check-registered` | `signup_check_ip_min` / `signup_check_ip_hour` / `signup_check_target` | 접속지 / 접속지 / 대상 | 20회/60초 · 100회/시간 · (대상별) |
| 아이디 찾기 확인 `find-email/check` | `find_email_check_ip_min` / `_hour` | 접속지 | 10회/60초 · 60회/시간 |
| 아이디 찾기 인증번호 `find-email/send-otp` | `find_email_otp_ip_hour` / `find_email_otp_user_hour` | 접속지 / 사용자 | 20회/시간 · 10회/시간 |
| 기존 회원 인증 발송 `legacy-claim/send-otp` | `legacy_claim_ip_hour` / `legacy_claim_phone_hour` / `legacy_claim_phone_min` | 접속지 / 번호 / 번호 | 20회/시간 · 5회/시간 · 1회/60초 |
| 기존 회원 인증 검증 `legacy-claim/verify-otp` | `legacy_claim_verify_ip_hour` | 접속지 | 30회/시간 |
| 내정보 휴대폰 인증 `profile/send-otp` | `profile_otp_{ip,phone,user}_{hour,day}` 6종 | 접속지·번호·사용자 | 시간·하루 상한 |
| 비밀번호 재설정 발송 `password-reset/send-otp` | `pw_reset_ip_hour` / `pw_reset_ip_phone_{hour,min}` | 접속지 / 접속지+번호 | 10회/시간 · (조합별) — **일치 여부 확인 전에 계수** |
| 비밀번호 재설정 검증 `password-reset/verify-otp` | `pw_reset_verify_ip_hour` | 접속지 | 30회/시간 |
| 채팅 전송 `api/chat/message` | `chat_msg_user_min` / `chat_msg_user_hour` | 사용자 | 20회/분 · 200회/시간 |
| 채팅 긴급 푸시 | `chat_urgent_push` | 세션 | 1회/600초 (스위치와 무관) |
| 주문 수정 `reservations/edit-order` | `edit_order_user` | 사용자 | 10회/60초 |
| CSP 보고 수집 | `csp_report_ip_min` | 접속지 | 20회/60초 (스위치와 무관) |
| 고객정보 열람 감사 | `pii_view_audit` | 직원 | 1회/시간 (스위치와 무관) |

한도는 원본 서비스(소규모 렌탈, 국내 휴대폰 인증)의 값이다. 그대로 베끼지 말고 호스트의 정상 사용량을 보고 정한다.

## 6. 함께 적용한 설계 패턴 (키트 밖 — 받는 쪽이 참고)

1. **계정 존재 여부를 응답으로 드러내지 않는다** — 비밀번호 재설정 요청은 일치·불일치·관리자 계정 모두 같은 모양·같은 최소 지연(700ms)으로 응답하고, 문자는 응답 뒤에 보낸다. 검증 실패 문구는 1종.
2. **가입 여부 확인을 브라우저에서 DB 로 직접 하지 않는다** — 서버 API 를 거치게 해 횟수 제한과 남용 기록을 붙인다.
3. **인증번호·일회용 링크는 변환값으로만 저장** — 2단계 전환(칸 추가 → 코드 배포 → 원문 금지), 3분 만료, 틀린 입력 5회 즉시 만료. 시도 횟수는 "읽은 값이 그대로일 때만 +1"(동시 요청으로 한도를 넘기지 못하게).
4. **재발송 간격은 "보낸 시각" 기준** — "만료 전인가"로 판정하면 만료 직후 연속 발송이 된다.
5. **서버 내부 호출은 검사하지 않는다** — SvelteKit 이 화면을 만들며 스스로 부르는 요청(`event.isSubRequest`)에는 브라우저 정보가 없어 "빈 접속정보"로 잘못 기록된다(실제로 직원 접속이 공격 징후로 쌓였다 → `a543d4cb` 에서 수정).
6. **스위치를 저장하는 화면은 "옛 화면" 을 고려한다** — 배포 전에 열어 둔 탭이 새 스위치 칸 없이 저장하면 스위치가 꺼진 것으로 저장된다 → 숨은 표식 칸이 있을 때만 그 스위치를 저장.
7. **검수** — 변경마다 독립 검수(기능·보안·DB 권한)를 거쳤고, 시험이 실제로 결함을 잡는지 일부러 코드를 망가뜨려 확인했다(마지막 차수: 9종 모두 시험이 잡음).

## 7. 운영 중 겪은 일 (교훈)

| 날짜 | 일 | 교훈 |
|---|---|---|
| 2026-12-11 | 코드가 DB 마이그레이션보다 먼저 운영에 병합돼, 가입 인증번호 저장이 실패했다(문자 미발송). 같은 날 저녁 마이그레이션 8건을 운영 DB 에 적용해 복구. 12-12 실제 발송·수신 확인 | **DB 먼저, 코드 나중.** 관제 자체는 fail-open 이라 서비스를 막지 않았지만, 같은 커밋의 인증번호 저장(새 칸 필요)은 그렇지 않았다. 새 칸·새 표가 필요한 코드는 DB 가 준비된 뒤에만 배포한다 |
| 2026-12-11 | 직원이 관리자 홈을 열 때마다 `empty_user_agent` 가 기록됨 | 내부 호출 제외(§6-5) |
| 2026-12-12 | 검수에서 "긴급 경보를 꺼 두면 관제 고장도 알 수 없다"가 지적됨 | 관제 고장 알림은 경보 스위치와 무관하게 비상 번호로 보낸다 |
| 2026-12-12 | 운영 설정: 관제·자동 차단·긴급 경보(푸시·문자) 켜짐, 경보 수신자 4명(전원 휴대폰 등록) | — |

## 8. 시험 (원본 저장소, 2026-12-13 측정)

| 명령 | 결과 |
|---|---|
| `npx vitest run src/__tests__/server/guard src/__tests__/server/secretHash.test.ts src/__tests__/utils/guardOffWarnings.test.ts packages/guard-kit` | 14파일 통과·1파일 건너뜀, 179건 통과·10건 건너뜀(건너뛴 1파일은 연결 틀 시험 — 원본에는 `handle.ts`·`integrations.ts` 가 없어 스스로 건너뛴다) |
| `node scripts/build-guard-kit.mjs --check` | 원본과 키트 30개 파일 일치 |
| 테스트 DB 에서 `sql-tools/verify.sql` | 71개 항목 모두 통과 |
| 테스트 DB 에서 `sql-tools/smoke.sql` | 통과, 실행 뒤 흔적 0건 |

원본 시험 파일(관제): `guard`·`alert`·`signatures`·`rateLimit`·`securityPageActions`·`hooksGuardFailOpen`. 키트에는 앞의 4개와(tests) `securityPageActions`(cms)가 들어 있다. `hooksGuardFailOpen` 은 원본 hooks 전체를 불러오는 시험이라 제외했고, 같은 내용을 연결 틀 시험 `hostWiring.test.ts` 가 다룬다.

## 9. 원본에서 아직 하지 않은 것 (2026-12-13 기준)

- 미끼 주소(카나리 경로) 탐지 — 2026-12-21 구현(함정 주소 3개 즉시 차단, 키트 1.4.0). 가짜 열쇠(허니토큰)·매일 취약점 점검·행동 기반 판별·관제 화면의 수집/학습 표시는 미착수.
- 로그인 후 보안관제 실화면에서 스위치를 껐다 켜는 확인, 고장 알림 문자의 실제 발송 시험 — 미실시.
- 운영 트래픽에서의 오탐률, 여러 인스턴스에서의 폭주 감지 정확도 — 미측정.
- 원본 hooks 는 인라인 블록 그대로다(키트의 `guardHandle` 로 바꾸지 않았다 — 동작은 같다).
