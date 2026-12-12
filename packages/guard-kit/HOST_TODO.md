# 호스트 접점 목록 (받는 쪽이 고칠 곳)

| 위치 | 해야 할 일 |
|---|---|
| `files/src/lib/server/guard/instance.ts` | ① `getSupabaseUrl` 를 호스트 방식으로 교체(`$lib/env/supabasePublic` 는 크레이지샷 전용) ② `getRecentStaffIps` 를 호스트의 관리자 접속 로그 표에 맞게 교체(없으면 빈 배열 반환) ③ 환경변수 이름 확인 ④ 긴급 경보: `guardAlerter` 의 `sendPush`(전달된 사용자 id 집합 반환, 수신 설정과 무관하게 보내는 경로)·`sendSms`(실패 시 throw)·`isSmsConfigured` 를 호스트의 푸시·문자 발송 함수로 교체. `onAlert` 의 `runInBackground`(크레이지샷 `contractArchive/archiveNow` — Vercel `waitUntil` 로 응답 뒤에도 발송을 끝까지 실행)는 호스트의 같은 수단으로 교체하거나 `await guardAlerter.handle(alert)` 로 단순화. 경보가 필요 없으면 `guardAlerter`·`onAlert` 를 지운다 ⑤ 관제 작동 이상 알림: `onHealthAlert`(관제가 설정·차단 목록을 3분 넘게 연속 3회 이상 읽지 못하면 인스턴스당 1시간 1회 호출) — `guardAlerter.guardDown(비상 번호)` 의 비상 번호(크레이지샷은 `SMS_TEST_PHONE`, 없으면 `SMS_SENDER_PHONE`)를 호스트의 운영 담당 휴대폰 환경변수로 교체. 일반 경보 경로로 못 보내면(DB 불가·긴급 경보 꺼짐 포함) 이 번호로 문자 1통이 간다. 인스턴스마다 따로 세므로 DB 전체 장애 때는 여러 통이 갈 수 있다. 필요 없으면 `onHealthAlert` 를 지운다. 문구는 `alert.ts` `GUARD_DOWN_NOTICE` |
| `hooks.server.ts` | INSTALL.md §4-① 블록 추가. 호스트가 프록시 뒤라면 `getClientAddress` 가 실제 클라이언트 IP 를 주는지 확인 |
| 로그인·채팅 API | INSTALL.md §4-②③ (선택이지만 로그인 공격·AI 조작 탐지는 이 연결이 있어야 동작) |
| `sql/001_security_guard.sql` | 호스트의 기존 표 이름과 충돌 없는지 확인(`security_*`). 감사로그 확장 블록은 크레이지샷 전용이라 키트에서 제외됨 |
| `sql/002_security_alert.sql` | `security_alert_recipients()` 가 크레이지샷의 `user_profiles(cms_role, deleted_at, phone)`·`auth.users.banned_until` 을 읽는다 → 호스트의 관리자 표·역할 조건에 맞게 함수 본문 교체. 문자 고정 문구의 상호(`alert.ts` `ALERT_SMS_TEXT`)도 호스트 이름으로 변경 |
| (cms 그룹) `+page.server.ts` | `requireTrueSuperadmin`·`insertCmsAdminAuditLog`·`cmsPermissions`(ROLE_LEVEL)·`$types` 를 호스트의 관리자 권한·감사 체계로 교체. 감사로그 종류에 `security_guard_change` 추가 |
| (cms 그룹) `+page.svelte` | `CmsKpiGrid`·`csToast` 컴포넌트와 CSS 토큰(`--cs-*`, `--cms-radius-*`) 의존 → 호스트 컴포넌트로 교체하거나 인라인 |
| 메뉴 | 대시보드 경로 `/cms/set/security` 를 호스트 CMS 메뉴에 등록(열람 manager 이상·조작 superadmin 이라는 원본 정책을 유지하거나 호스트 정책에 맞게 조정) |
| 크론 | `vercel.json` 에 security-cleanup 등록 |

자동 탐지: 설치기는 호스트의 의존 패키지(`@supabase/supabase-js`, `@sveltejs/kit`) 유무만 확인합니다. 상호·도메인 하드코딩은 없습니다(차단 응답 문구 제외 — hooks 블록에서 자유 변경).
