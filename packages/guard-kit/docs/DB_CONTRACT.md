# 보안 관제 키트 — DB 계약 (guard-kit 1.5.0)

작성 2026-12-13, 갱신 2026-12-16(KST). 정본은 `sql/001_security_guard.sql` → `002_security_alert.sql` → `003_rate_limit.sql` → `004_console_queries.sql`(이 순서로 적용. 004 는 대시보드용). 이 문서는 그 요약이다 — 다르면 SQL 이 맞다.
모든 객체는 `public` 스키마, 이름은 `security_*`(대시보드 조회 함수 3개만 `cms_security_*`). 호스트에 같은 이름이 이미 있으면 적용 전에 멈추고 확인한다.

## 1. 공통 규칙

- **표 6개 모두**: RLS 켬 · 정책 0건 · `PUBLIC`·`anon`·`authenticated` 권한 전부 회수 · `service_role` 에만 `SELECT, INSERT, UPDATE, DELETE`.
- **함수 10개 모두**: `SECURITY DEFINER` · `SET search_path TO 'public', 'pg_temp'` · `PUBLIC`·`anon`·`authenticated` 실행 권한 회수 · `service_role` 에만 `EXECUTE`.
- 시퀀스 4개도 브라우저 역할 권한 없음.
- 네 파일 모두 **다시 실행해도 안전**하다(`IF NOT EXISTS`·`CREATE OR REPLACE`·`ON CONFLICT DO NOTHING`). 단 다시 실행하면 `security_alert_recipients()` 가 키트 기본값(0명)으로, `security_events_cleanup` 이 그 파일의 본문으로 돌아간다 → **002 를 다시 실행했으면 수신자 함수와 003 을 다시 적용**한다. 004 를 다시 실행하면 `[호스트]` 5곳에 채운 내용이 빈 값으로 돌아간다.
- 외래키는 `security_alert_deliveries.alert_id → security_alert_logs(id) ON DELETE CASCADE` 하나뿐이다. `user_id`·`blocked_by` 등은 호스트의 사용자 표를 참조하지 않는다(호스트 스키마와 독립).

확인: `sql-tools/verify.sql`(읽기 전용 — 표 10·함수 12·시퀀스 5·설정 컬럼·수신자 함수 교체 여부).

## 2. 표

### `security_events` — 탐지 기록 (001)

| 컬럼 | 형 | 제약·기본 | 뜻 |
|---|---|---|---|
| `id` | bigserial | PK | |
| `created_at` | timestamptz | `now()` | |
| `ip_address` | text | NOT NULL, ≤64자 | 정규화된 접속지(IPv6 는 `/64` 묶음) |
| `category` | text | NOT NULL, `probe·scanner·ai_agent·injection·login_attack·prompt_injection·abuse·blocked` 중 하나 | |
| `signature` | text | NOT NULL, ≤80자 | 규칙 이름 |
| `severity` | smallint | 0~3, 기본 1 | |
| `score` | integer | 0~1000, 기본 0 | |
| `method` | text | ≤10자 | |
| `path` | text | ≤500자 | 쿼리 제외. 계약서·점검표처럼 주소 자체가 열람 권한인 링크는 값 부분을 `***` 로 |
| `user_agent` | text | ≤300자 | |
| `user_id` | uuid | | 라우트 보고 시에만 |
| `detail` | jsonb | 기본 `{}` | 폭주 횟수, 채팅 일치 규칙 이름, 공격 징후가 있는 요청의 쿼리(`query`, 500자, 인증값·이메일·전화번호로 보이는 부분은 `***`) 등 |
| `action` | text | `observed`·`blocked`, 기본 `observed` | |

인덱스: `(created_at DESC)` · `(ip_address, created_at DESC)` · `(category, created_at DESC)`.
⚠ 새 분류를 추가하려면 CHECK 와 `types.ts` `GuardCategory`·`alert.ts` `CATEGORY_LABEL` 을 함께 바꾼다(새 마이그레이션으로).

### `security_blocked_ips` — 차단 목록 (001)

| 컬럼 | 형 | 뜻 |
|---|---|---|
| `id` | bigserial PK | |
| `ip_address` | text NOT NULL ≤64자 | |
| `reason` | text ≤200자 | |
| `source` | text NOT NULL | `auto`·`manual` |
| `score` | integer 기본 0 | 차단 시점 점수 합 |
| `blocked_at` | timestamptz `now()` | |
| `expires_at` | timestamptz | NULL = 해제할 때까지 |
| `blocked_by` | uuid | 수동 차단한 관리자 |
| `released_at` · `released_by` | timestamptz · uuid | 해제 기록(행을 지우지 않는다 — 이력 보존) |

부분 고유 인덱스 `security_blocked_ips_open_uq (ip_address) WHERE released_at IS NULL` — 같은 접속지의 "열린" 행은 1개. 유효한 차단 = `released_at IS NULL AND (expires_at IS NULL OR expires_at > now())`.

### `security_guard_settings` — 단일 행 설정 (001 + 002 + 003)

| 컬럼 | 형·범위 | 기본 | 추가된 파일 |
|---|---|---|---|
| `id` | smallint PK, `= 1` 만 | 1 | 001 |
| `enabled` | boolean | true | 001 |
| `auto_block` | boolean | true | 001 |
| `block_threshold` | integer 20~1000 | 100 | 001 |
| `window_minutes` | integer 1~120 | 10 | 001 |
| `block_minutes` | integer 1~10080 | 60 | 001 |
| `allow_ips` | text[] 최대 100개 | `{}` | 001 |
| `updated_at` · `updated_by` | timestamptz · uuid | `now()` · NULL | 001 |
| `alert_enabled` · `alert_push` · `alert_sms` | boolean | true | 002 |
| `alert_cooldown_minutes` | integer 10~1440 | 60 | 002 |
| `rate_limit_enabled` | boolean | true | 003 |

001 이 `id=1` 행을 넣는다. 코드는 이 행만 읽는다.

### `security_alert_logs` — 경보 1건 (002)

`id` bigserial PK · `created_at` · `kind`(`attack`·`summary`·`test`) · `reason`(≤40자: `severe_event`·`auto_block`·`summary`·`test`·호스트 지정 코드) · `category`(≤40) · `signature`(≤80) · `ip_masked`(≤64) · `dedup_key`(≤100, `ip:<해시 32자>` 등) · `recipient_count` · `triggered_by`(시험 발송한 관리자).
인덱스: `(created_at DESC)` · `(dedup_key, created_at DESC)`.

### `security_alert_deliveries` — 수신자×채널 결과 (002)

`id` bigserial PK · `alert_id`(FK, CASCADE) · `created_at` · `user_id` uuid NOT NULL · `channel`(`push`·`sms`) · `status`(`sent`·`failed`·`skipped`) · `detail`(≤120자). 전화번호 칸은 **없다**.

### `security_rate_limits` — 횟수 제한 계수 (003)

`bucket`(≤40자) · `key_hash`(≤64자) · `window_start` timestamptz · `hits` integer 기본 1. PK `(bucket, key_hash, window_start)`. 인덱스 `(window_start)`.

### `security_learning_settings` — 스위치 단일 행 (005)
`id`=1 고정 · `decoy_enabled`(함정 주소) · `collect_enabled`(방문 요약 수집) · `learn_enabled`(탐지 기록 학습) — 모두 boolean, 기본 true · `updated_at` · `updated_by`.
이 표가 없으면 코드는 함정 켜짐·수집 꺼짐·학습 꺼짐으로 돈다(기존 설정 표와 분리해 둔 이유 — 005 를 늦게 적용해도 관제가 멈추지 않게).

### `security_visit_summaries` — 방문 요약 (005)
PK `(visitor_hash, bucket_start)`. `visitor_hash` = 접속지의 열쇠 있는 해시(소문자 16진 32자, CHECK). `bucket_start` = 5분 묶음 시작.
숫자 칸(모두 0 이상): `requests`·`pages`·`data_reqs`·`api_reqs`·`not_found`·`errors`·`searches`·`search_variety`·`seq_hits`·`ua_changes`·`gap_count`·`gap_sum_ms`(bigint)·`gap_sq_sum`(double). `transitions` jsonb(화면 종류 사이 이동 횟수 — 키는 `page>api` 꼴 9가지뿐) · `flagged` boolean(그 묶음에 탐지가 있었나). 인덱스 `(bucket_start DESC)`. **주소·검색어·기기 정보 원문·접속지는 없다.** 보관 14일.

### `security_learn_daily` — 탐지 기록 요약 (005)
PK `(visitor_hash, day)`. `events`·`score_sum`·`max_severity`(0~3)·`blocked_hits`·`ua_kinds`·`mean_gap_sec` · `categories`·`signatures` jsonb(이름→횟수) · `label`(`attack`·`benign`·`unknown`) · `shadow_score`(0~100 또는 NULL — 참고 점수, 차단에 쓰지 않음). 보관 90일.

### `security_learn_models` — 학습 결과 (005)
하루 1줄(`day` UNIQUE). `status`(`trained`·`skipped`) · `reason`(`ok`·`too_few_attacks`·`drift`) · `stats` jsonb(정답 건수·징후 수·제한된 수) · `model` jsonb(`{version:1, weights:{징후:{w,attack,benign}}}`, 건너뛴 날은 NULL). 보관 180일.

## 3. 함수

| 함수 | 반환 | 동작 |
|---|---|---|
| `security_block_ip(p_ip text, p_reason text, p_source text, p_score int, p_minutes int, p_by uuid)` | void | 만료됐지만 열려 있는 행을 먼저 닫고, 열린 행이 없으면 추가·있으면 합친다: 점수는 큰 값, 수동이 자동을 덮어씀, 만료는 더 늦은 값(둘 중 하나라도 무기한이면 무기한). `p_minutes ≤ 0` 또는 NULL = 무기한, 최대 525600분. 잘못된 입력은 `invalid_ip`·`invalid_source` 예외 |
| `security_unblock_ip(p_ip text, p_by uuid)` | int | 열린 행에 `released_at`·`released_by` 기록. 반환 = 해제한 행 수 |
| `security_recent_score(p_ip text, p_minutes int)` | int | 최근 N분(1~1440) `score` 합 |
| `cms_security_summary(p_hours int)` | jsonb | 최근 N시간(1~720) 집계: `total`·`unique_ips`·`high_severity`·`active_blocks`·`auto_blocks`·`by_category[]`·`top_signatures[10]`·`top_ips[15]`·`timeline[]`(시간 단위, UTC 버킷) |
| `security_events_cleanup(p_days int)` | int | 탐지 기록 N일(하한 7) 초과분 삭제 + 경보 이력 180일 + 횟수 제한 행 2일. 반환 = 삭제한 탐지 기록 수. **차단 이력은 지우지 않는다** |
| `security_alert_claim(p_key text, p_ip_masked text, p_reason text, p_category text, p_signature text, p_minutes int, p_hourly_cap int)` | jsonb \| NULL | 전역 자문 잠금(`pg_advisory_xact_lock`) 안에서: 같은 `p_key` 의 `attack` 이 최근 N분(10~1440) 안에 있으면 NULL → 최근 1시간 `attack` 이 상한(1~60) 이상이면 요약이 없을 때만 `{"mode":"summary","alert_id"}` 아니면 NULL → 그 밖에는 `attack` 행을 만들고 `{"mode":"alert","alert_id"}` |
| `security_alert_recipients()` | TABLE(user_id uuid, phone text) | **호스트가 본문을 교체한다.** 키트 기본값은 0행. 예시: `sql-tools/recipients.example.sql` |
| `security_rate_take(p_bucket text, p_key_hash text, p_window_seconds int, p_max int)` | boolean | 스위치가 꺼져 있고 내부 중복 방지 이름이 아니면 true. 아니면 현재 구간 행을 +1 하고 `hits <= max`. 빈 값·길이 초과는 `invalid_rate_key` 예외 |
| `cms_security_top_ips(p_hours int, p_page int, p_size int, p_sort text, p_desc boolean)` | jsonb | (004) 접속지별 합계를 쪽 단위로: `total`·`page`·`rows[]`(`ip`·`events`·`score`·`last_at`·`categories`·`blocked`). 정렬 `score`(기본)·`events`·`last_at`·`ip`, 한 쪽 최대 100 |
| `cms_security_ip_profile(p_ip text)` | jsonb | (004) 접속지 하나의 합계·유형별 점수·최근 200건(집계 구간 누적 점수 `running` 포함)·차단 이력 50건·로그인 흔적(건수만). 잘못된 주소는 `invalid_ip` 예외. `[호스트]` 5곳은 빈 값(HOST_TODO §3) |
| `security_visit_merge(p_rows jsonb)` | int | (005) 증가분 배열(최대 1000줄, 넘으면 `TOO_MANY_ROWS`)을 같은 (방문자, 묶음)에 **더한다**. 해시 모양이 아니거나 하루보다 오래됐거나 10분 넘게 미래인 줄, 이동 횟수가 2000자를 넘는 줄은 버린다. 이동 횟수 키는 30개까지. 반환 = 반영한 줄 수 |
| `security_learning_cleanup(p_visit_days int, p_daily_days int, p_model_days int)` | int | (005) 방문 요약(1~90일, 기본 14)·탐지 기록 요약(14~365, 기본 90)·학습 결과(30~730, 기본 180)를 넘긴 줄 삭제. 반환 = 삭제한 줄 수 합 |

`cms_security_summary` 의 `timeline[].bucket` 은 UTC 시각이다 — 화면에서 한국 시각으로 바꿔 보여 준다.

## 4. 키트 SQL 이 원본 마이그레이션과 다른 점(생성기가 바꾼 것)

| 파일 | 원본 | 다른 점 | 이유 |
|---|---|---|---|
| 001 | #807 | 감사로그 종류 확장 블록 제거 | 크레이지샷 전용 표(`cms_admin_audit_log`) |
| 002 | #808 | `security_alert_recipients()` 본문을 0행으로 교체 | 원본은 `user_profiles(cms_role, deleted_at, phone)` 를 읽는다 — 그 표가 없는 호스트에서 적용 자체가 실패하지 않게 |
| 003 | #809 일부 + #901 | #809 에서 횟수 제한 표·정리 함수·시퀀스 권한 회수만 가져오고(고객정보 열람 집계는 제외), #901 의 스위치 컬럼·계수 함수를 합침. 정리 함수에서 열람 집계 삭제 줄 제거 | 열람 집계는 크레이지샷 CMS 전용 |
| 004 | #906 + #913 | #906 은 본문 그대로. #913 에서 관리자 이름·관리자 로그인 기록을 읽는 5곳을 빈 값으로 | 원본은 크레이지샷 관리자 표(`user_profiles`·`cms_login_logs`·`cms_login_failures`)를 읽는다 |
| 005 | #926 | 본문 그대로 | 크레이지샷 전용 표를 읽지 않는다 |
| 006 | #927 | 본문 그대로 | 〃 |
| 007 | #928 | 본문 그대로 | 〃 |
| 008 | #932 | 본문 그대로 | 〃 |

## 5. 적용·검증·되돌리기

1. 스테이징에 001 → 002 → 003 → 004 → 005. 2. `sql-tools/recipients.example.sql` 을 고쳐 적용. 3. `sql-tools/verify.sql` — 모든 행 `ok=true`. 4. (스테이징만) `sql-tools/smoke.sql` — 끝에 ROLLBACK 하므로 흔적 없음. 5. 운영에 같은 순서.
되돌리기: `sql-tools/rollback.sql`(코드를 먼저 내린 뒤 실행).
호스트가 마이그레이션 번호 체계를 쓰면 네 파일(+수신자 함수)을 **새 번호의 마이그레이션 파일로 복사**해 넣는다. 적용한 뒤에는 그 파일을 고치지 않고, 바꿀 것은 새 마이그레이션으로 만든다.

## 6. 대시보드 없이 운영하는 SQL

```sql
-- 최근 24시간 요약
SELECT public.cms_security_summary(24);
-- 지금 유효한 차단
SELECT ip_address, source, score, reason, blocked_at, expires_at FROM public.security_blocked_ips
 WHERE released_at IS NULL AND (expires_at IS NULL OR expires_at > now()) ORDER BY blocked_at DESC;
-- 수동 차단(120분) / 무기한(0) / 해제
SELECT public.security_block_ip('203.0.113.7', '수동 차단 사유', 'manual', 0, 120, NULL);
SELECT public.security_unblock_ip('203.0.113.7', NULL);
-- 스위치(반영까지 최대 30초)
UPDATE public.security_guard_settings SET auto_block = false, updated_at = now() WHERE id = 1;
UPDATE public.security_guard_settings SET allow_ips = array_append(allow_ips, '198.51.100.20') WHERE id = 1;
-- 경보 이력과 전달 결과(건수)
SELECT l.id, l.created_at, l.kind, l.reason, l.category, l.ip_masked, l.recipient_count,
       count(*) FILTER (WHERE d.status = 'sent') AS sent, count(*) FILTER (WHERE d.status = 'failed') AS failed
  FROM public.security_alert_logs l LEFT JOIN public.security_alert_deliveries d ON d.alert_id = l.id
 GROUP BY l.id ORDER BY l.created_at DESC LIMIT 20;
```

수집·학습(005) 확인:

```sql
-- 스위치(반영까지 최대 30초)
SELECT decoy_enabled, collect_enabled, learn_enabled FROM public.security_learning_settings WHERE id = 1;
-- 최근 1시간 방문 요약이 쌓이는가
SELECT count(*) AS rows, count(DISTINCT visitor_hash) AS visitors, sum(requests) AS requests
  FROM public.security_visit_summaries WHERE bucket_start > now() - interval '1 hour';
-- 매일 학습 결과(건너뛴 이유 포함)
SELECT day, status, reason, stats FROM public.security_learn_models ORDER BY day DESC LIMIT 7;
-- 참고 점수가 높은 방문자·날짜(차단에는 쓰이지 않는다)
SELECT day, label, events, score_sum, shadow_score FROM public.security_learn_daily
 WHERE shadow_score IS NOT NULL ORDER BY day DESC, shadow_score DESC LIMIT 20;
```

예외 IP 는 코드가 쓰는 정규화 형태로 넣는다(IPv4 그대로, IPv6 는 `a:b:c:d::`).

## 006 — 대응 단계 (1.5.0)

`security_learning_settings` 에 더하는 칸: `respond_enabled`(boolean, 기본 true) · `response_mode`(`observe` 기본 / `soft` / `block`) · `block_requested_at` · `mode_changed_at` · `mode_reason` · `block_approved_by`(uuid) · `block_approved_at`. 제약: 단계 값 3종만, `block` 은 승인자·승인 시각이 있어야 한다(직접 UPDATE 도 거절).
`security_learn_models` 에 더하는 칸: `behavior`(배운 범위, jsonb) · `behavior_status` · `readiness`(그날의 판단 근거, jsonb).

| 함수 | 권한 | 동작 |
|---|---|---|
| `security_learning_set_mode(p_mode text, p_reason text, p_by uuid, p_request_block boolean)` | service_role 전용 | 승인자 없이 부르면 `observe`↔`soft` 와 승인 요청 표시만. `block` 은 승인자 + 현재 `soft` + 승인 요청 표시가 있어야 한다. 오류: `APPROVAL_REQUIRED` · `NOT_READY` · `INVALID_MODE` · `SETTINGS_MISSING`. `observe`·`soft` 로 바뀌면 승인 요청·승인 기록을 지운다 |
| `security_visit_merge(jsonb)` 재정의 | 〃 | 005 와 같은 동작 + 첫 저장에도 숫자 상한, 이동 횟수 이름·값 정리(최대 30개) |

되돌리기: `sql-tools/rollback.sql` 의 006 블록(함수 삭제 — 칸은 남겨도 코드가 무시한다).

## 009 — 방문 요약의 직원 접속 표시 (1.8.0)

- `security_visit_summaries.staff boolean NOT NULL DEFAULT false` — 그 묶음 동안 관리 화면·관리 기능을 실제로 연(2xx) 접속지인가. 서버(`guard.ts` 의 `isStaffHit` → `learner/features.ts` 의 `markStaff`)가 판별한다.
- 표시는 12시간 이어지며, 그동안에도 요청은 손님과 똑같이 세고 행동 채점·대응도 그대로다. 관리 화면만 열고 다른 요청이 없는 묶음은 요청 수 0 + `staff = true` 인 '표시만 있는 줄'이 된다.
- `security_visit_merge` 가 `staff` 를 받아 저장한다(같은 묶음은 한 번이라도 참이면 참). 권한은 그대로 service_role 전용.
- 쓰임: 관제 화면 '전체 트래픽'뿐이다(`sumVisitTraffic` — 한 묶음이라도 직원 표시가 있는 접속지의 요청을 손님 몫과 실제 고객 수에서 뺀다). 학습·차단·경보에는 쓰지 않는다.
- 한계: 표시는 서버마다 따로 기억한다 — 조회 기간 안에 직원 표시 줄이 하나도 없는 접속지(009 적용 전 기록만 있거나, 짧은 조회 기간에 표시한 서버가 움직이지 않은 경우)는 손님으로 세어진다. 직원과 접속지를 함께 쓰는 손님(사무실·통신사 공용 주소)은 고객 수에서 빠진다. 직원 접속지의 자동 프로그램·징후 묶음은 '자동 프로그램' 구역에 남는다.

## 008 — 방문 요약의 자동 프로그램 표시 (1.7.0)

- `security_visit_summaries.automated boolean NOT NULL DEFAULT false` — 그 묶음(방문자 × 5분)에 자동 프로그램의 요청이 섞였는가. 서버(`learner/features.ts` 의 `isAutomatedUa`)가 기기 정보로 판별한다.
- `security_visit_merge` 가 `automated` 를 받아 저장한다(같은 묶음은 한 번이라도 참이면 참). 권한은 그대로 service_role 전용.
- 쓰임: 관제 화면 '전체 트래픽'뿐이다(`automated` 또는 `flagged` 인 묶음을 '자동 프로그램' 구역으로 떼고, 그런 접속지는 실제 고객 수에서 뺀다 — 1.8.0). 학습·차단·경보에는 쓰지 않는다.
- 한계: 기기 정보는 보내는 쪽이 적는 값이라 사람인 척하는 프로그램은 걸러지지 않는다. 008 적용 전 기록은 구분되지 않는다.

## 007 — 콘솔 조치 (1.6.0)

`security_ip_controls`(서버 전용, RLS 켬·정책 0건): `ip_address` · `kind`(`throttle` 속도만 제한 / `normal` 정상으로 표시) · `reason` · `created_at`·`created_by` · `expires_at` · `released_at`·`released_by`. 접속지당 유효(해제 전) 1건 — 부분 유일 인덱스.
`security_learning_settings` 에 더하는 칸: `emergency_until`(비상 방어가 꺼지는 시각) · `emergency_by`. `security_learn_models` 에 더하는 칸: `retired_at` · `retired_by`(되돌린 학습 결과 표시).

| 함수 | 권한 | 동작 |
|---|---|---|
| `security_ip_control_set(p_ip text, p_kind text, p_minutes integer, p_reason text, p_by uuid)` | service_role 전용 | 같은 접속지의 유효 조치를 해제하고 새 조치를 넣는다(끝나는 시각 반환). 1~43200분. 끝난 지 90일 넘은 줄 정리. 오류: `INVALID_IP` · `INVALID_KIND` · `INVALID_MINUTES` · `ACTOR_REQUIRED` |
| `security_ip_control_release(p_ip text, p_by uuid)` | 〃 | 유효 조치 해제(건수 반환) |
| `security_emergency_set(p_minutes integer, p_by uuid)` | 〃 | 비상 방어 켜기(최대 120분)·끄기(0). 오류: `INVALID_MINUTES` · `SETTINGS_MISSING` |
| `security_learning_rollback(p_by uuid)` | 〃 | 쓰고 있는 가장 최근 학습 결과를 내려놓고 대응 단계를 `observe`(사유 `rollback`)로. 오류: `NO_MODEL` · `NO_PREVIOUS` |

코드 동작: `throttle` = 읽기 요청만 10초에 20번(직원 접속지·예외 주소 제외) · `normal` = 학습 대응(속도 제한·학습 차단)에서 빼고 매일 학습에 '정상' 정답으로 반영(규칙 탐지·점수 자동 차단은 그대로) · 비상 방어 중 = 자동 차단 기준 절반 + 징후가 잡힌 접속지 속도 제한 + 학습 대응 '관찰만'을 속도 제한으로 취급(학습 자동 대응을 꺼 두었으면 그대로 관찰만). 낮춘 기준에만 걸린 자동 차단은 최대 60분(평소 기준을 넘긴 차단은 평소 시간). 표·칸을 못 읽으면 모두 꺼진 것으로 돈다.
되돌리기: `sql-tools/rollback.sql` 의 007 블록.
