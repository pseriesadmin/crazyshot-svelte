# 보안 관제 키트 — DB 계약 (guard-kit 1.2.0)

작성 2026-12-13(KST). 정본은 `sql/001_security_guard.sql` → `002_security_alert.sql` → `003_rate_limit.sql`(이 순서로 적용). 이 문서는 그 요약이다 — 다르면 SQL 이 맞다.
모든 객체는 `public` 스키마, 이름은 `security_*`(집계 함수 1개만 `cms_security_summary`). 호스트에 같은 이름이 이미 있으면 적용 전에 멈추고 확인한다.

## 1. 공통 규칙

- **표 6개 모두**: RLS 켬 · 정책 0건 · `PUBLIC`·`anon`·`authenticated` 권한 전부 회수 · `service_role` 에만 `SELECT, INSERT, UPDATE, DELETE`.
- **함수 8개 모두**: `SECURITY DEFINER` · `SET search_path TO 'public', 'pg_temp'` · `PUBLIC`·`anon`·`authenticated` 실행 권한 회수 · `service_role` 에만 `EXECUTE`.
- 시퀀스 4개도 브라우저 역할 권한 없음.
- 세 파일 모두 **다시 실행해도 안전**하다(`IF NOT EXISTS`·`CREATE OR REPLACE`·`ON CONFLICT DO NOTHING`). 단 다시 실행하면 `security_alert_recipients()` 가 키트 기본값(0명)으로, `security_events_cleanup` 이 그 파일의 본문으로 돌아간다 → **002 를 다시 실행했으면 수신자 함수와 003 을 다시 적용**한다.
- 외래키는 `security_alert_deliveries.alert_id → security_alert_logs(id) ON DELETE CASCADE` 하나뿐이다. `user_id`·`blocked_by` 등은 호스트의 사용자 표를 참조하지 않는다(호스트 스키마와 독립).

확인: `sql-tools/verify.sql`(읽기 전용, 71개 항목 — 수신자 함수 교체 여부 1개 포함).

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
| `path` | text | ≤500자 | 쿼리 제외 |
| `user_agent` | text | ≤300자 | |
| `user_id` | uuid | | 라우트 보고 시에만 |
| `detail` | jsonb | 기본 `{}` | 폭주 횟수, 채팅 일치 규칙 이름 등 |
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

`cms_security_summary` 의 `timeline[].bucket` 은 UTC 시각이다 — 화면에서 한국 시각으로 바꿔 보여 준다.

## 4. 키트 SQL 이 원본 마이그레이션과 다른 점(생성기가 바꾼 것)

| 파일 | 원본 | 다른 점 | 이유 |
|---|---|---|---|
| 001 | #807 | 감사로그 종류 확장 블록 제거 | 크레이지샷 전용 표(`cms_admin_audit_log`) |
| 002 | #808 | `security_alert_recipients()` 본문을 0행으로 교체 | 원본은 `user_profiles(cms_role, deleted_at, phone)` 를 읽는다 — 그 표가 없는 호스트에서 적용 자체가 실패하지 않게 |
| 003 | #809 일부 + #901 | #809 에서 횟수 제한 표·정리 함수·시퀀스 권한 회수만 가져오고(고객정보 열람 집계는 제외), #901 의 스위치 컬럼·계수 함수를 합침. 정리 함수에서 열람 집계 삭제 줄 제거 | 열람 집계는 크레이지샷 CMS 전용 |

## 5. 적용·검증·되돌리기

1. 스테이징에 001 → 002 → 003. 2. `sql-tools/recipients.example.sql` 을 고쳐 적용. 3. `sql-tools/verify.sql` — 모든 행 `ok=true`. 4. (스테이징만) `sql-tools/smoke.sql` — 끝에 ROLLBACK 하므로 흔적 없음. 5. 운영에 같은 순서.
되돌리기: `sql-tools/rollback.sql`(코드를 먼저 내린 뒤 실행).
호스트가 마이그레이션 번호 체계를 쓰면 세 파일(+수신자 함수)을 **새 번호의 마이그레이션 파일로 복사**해 넣는다. 적용한 뒤에는 그 파일을 고치지 않고, 바꿀 것은 새 마이그레이션으로 만든다.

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

예외 IP 는 코드가 쓰는 정규화 형태로 넣는다(IPv4 그대로, IPv6 는 `a:b:c:d::`).
