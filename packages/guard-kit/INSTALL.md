# 설치 절차 (개발자용)

전제: SvelteKit 2 + Svelte 5, `@supabase/supabase-js`, Supabase(Postgres), `$env/dynamic/private` 사용 가능, Vercel(크론 사용 시).

## 1. 복사
```bash
node packages/guard-kit/install.mjs <호스트 루트> --dry        # 먼저 확인
node packages/guard-kit/install.mjs <호스트 루트>              # core·adapter·api·tests
node packages/guard-kit/install.mjs <호스트 루트> --with-cms   # + CMS 대시보드(호스트 의존 확인 후)
```
기존 파일은 덮어쓰지 않습니다(`--force` 로만). 되돌리기: `--uninstall`.

## 2. DB (스테이징 먼저 → 운영)
`sql/001_security_guard.sql` → `sql/002_security_alert.sql` 순서로 적용(002 는 긴급 경보: 표 2개·함수 2개·설정 컬럼 4개, `security_alert_recipients()` 는 호스트 관리자 표에 맞게 먼저 고친다). 만들어지는 것: `security_events`·`security_blocked_ips`·`security_guard_settings`(RLS 켬·정책 0건·서버 전용), 함수 5종(`security_block_ip` 등, service_role 전용).
적용 뒤 확인: anon·authenticated 에 표·함수 권한이 없어야 합니다.
```sql
select has_function_privilege('anon','public.security_block_ip(text,text,text,int,int,uuid)','execute');  -- false
select has_table_privilege('authenticated','public.security_events','select');                            -- false
```

## 3. 환경변수
- `SUPABASE_SERVICE_ROLE_KEY` (필수 — 없으면 모듈이 조용히 꺼집니다)
- `GUARD_ALLOW_IPS` (선택 — 쉼표로 구분한 예외 IP)
- `CRON_SECRET` (크론 사용 시)
- (긴급 경보 문자·관제 작동 이상 알림) 문자 발송 키와 비상 번호 — 원본은 `SOLAPI_API_KEY`·`SOLAPI_API_SECRET`·`SMS_SENDER_PHONE`, 비상 번호는 `SMS_TEST_PHONE`(없으면 `SMS_SENDER_PHONE`). 호스트 이름으로 바꾸는 곳은 `instance.ts`(HOST_TODO ④⑤). 없으면 문자만 조용히 생략된다

## 4. 연결 코드 (호스트 3곳)

**① `src/hooks.server.ts` — `handle` 맨 앞** (차단·탐지)
```ts
import { guard } from '$lib/server/guard/instance'
// handle 안, 세션 처리 전:
try {
  let ip = ''
  try { ip = event.getClientAddress() } catch { /* 프리렌더 */ }
  const verdict = await guard.check({ ip, method: event.request.method, path: event.url.pathname, search: event.url.search, userAgent: event.request.headers.get('user-agent') ?? '' })
  if (verdict.blocked) return new Response('접근이 제한되었습니다.', { status: 403, headers: { 'cache-control': 'no-store' } })
} catch (e) { console.error('[guard]', e) }
```

**② 로그인 액션 — 실패·잠금 시 보고**
```ts
await guard.report({ ip, category: 'login_attack', signature: 'login_failed', severity: 1, score: 8, method: 'POST', path: '/login' })
```

**③ AI 채팅 API — 조작 시도 탐지 (+ AI 건너뛰기 선택)**
```ts
import { scorePromptInjection, PROMPT_INJECTION_RECORD_SCORE, PROMPT_INJECTION_BLOCK_AI_SCORE } from '$lib/server/guard/promptInjection'
const r = scorePromptInjection(userText)
if (r.score >= PROMPT_INJECTION_RECORD_SCORE) await guard.report({ ip, category: 'prompt_injection', signature: r.matched[0] ?? 'prompt_injection', severity: r.score >= PROMPT_INJECTION_BLOCK_AI_SCORE ? 3 : 2, score: r.score >= PROMPT_INJECTION_BLOCK_AI_SCORE ? 25 : 12, detail: { matched: r.matched } })
const skipAi = r.score >= PROMPT_INJECTION_BLOCK_AI_SCORE   // true 면 AI 에이전트를 호출하지 말고 사람 상담으로
```

## 5. 크론 (`vercel.json`)
```json
{ "path": "/api/cron/security-cleanup", "schedule": "40 2 * * *" }
```

## 6. 동작 확인
1. 시험: `npx vitest run src/__tests__/server/guard` (20건)
2. `curl -i https://<스테이징>/.env` 2~4회 → `security_events` 에 `probe_env_file` 기록, 점수 합이 임계값을 넘으면 `security_blocked_ips` 에 자동 차단 행
3. 대시보드(`/cms/set/security`)에서 차단 목록 확인 → [해제]
