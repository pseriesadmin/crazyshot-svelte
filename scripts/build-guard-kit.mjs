#!/usr/bin/env node
/**
 * build-guard-kit.mjs — 보안 관제 키트(packages/guard-kit) 생성기
 *
 * 원칙: 원본 소스(src/…, supabase/migrations/…807·808·809·901·906·913·926·927)가 단일 정본(SSOT)이다. 키트의 files/·sql/ 은 이 스크립트가 만든 산출물이며 손으로 고치지 않는다.
 *   node scripts/build-guard-kit.mjs           키트 재생성
 *   node scripts/build-guard-kit.mjs --check   원본과 키트가 어긋났는지 점검(어긋나면 종료 코드 1)
 *
 * 키트에서 원본과 달라지는 곳은 sql/(아래 ①~③·⑤·⑦)과 cms 그룹 3개 파일(아래 ⑥)뿐이다. 원본의 앵커가 바뀌면 빌드가 실패한다(조용히 낡은 키트를 만들지 않기 위한 장치).
 *   ① 001: 마지막 블록(크레이지샷 전용 cms_admin_audit_log CHECK 확장)을 잘라 낸다.
 *   ② 002: security_alert_recipients() 본문을 "수신자 0명"을 돌려주는 중립 기본값으로 바꾼다(원본은 크레이지샷의 user_profiles·auth.users 를 읽어
 *          그 표가 없는 호스트에서는 파일 적용 자체가 실패한다). 호스트는 sql-tools/recipients.example.sql 을 고쳐 덮어쓴다.
 *   ③ 003: #809 에서 속도 제한 표·시퀀스 권한 회수·정리 함수(크레이지샷 전용 열람 집계 줄 제외)만, #901 에서 본문 전체(끄기 스위치)를 모아 한 파일로 만든다.
 *   ④ templates/(호스트 중립 어댑터·hooks 핸들·연결 헬퍼)·sql-tools/·doctor.mjs·install.mjs·문서는 키트에서 직접 관리하는 파일이다(생성물 아님).
 *      templates/ 는 manifest 에 해시를 싣고 --check 가 함께 본다.
 *   ⑤ 004: #906(위험 접속지 쪽 단위 조회) 본문 그대로 + #913(접속지 행위 기록)에서 크레이지샷 관리자 표(user_profiles·cms_login_logs·cms_login_failures)를
 *          읽는 줄만 빈 값으로 바꾼다.
 *   ⑥ 자동 점검 보안봇은 키트에 넣지 않는다(2026-12-16 Stephen 지시) — 대시보드 2개 파일과 그 시험에서 보안봇 블록을 잘라 내고, 흔적이 남으면 빌드를 멈춘다.
 *   ⑧ 006: #927(행동 판별 결과·대응 단계·차단 단계 승인) 본문 그대로(1.5.0).
 *   ⑨ 007: #928(콘솔 조치 — 접속지 조치·비상 방어·이전 학습으로 되돌리기) 본문 그대로(1.6.0).
 *   ⑩ 008: #932(방문 요약의 '자동 프로그램' 표시 칸 — 전체 트래픽에서 가려 보기) 본문 그대로(1.7.0).
 *   ⑪ 009: #933(방문 요약의 '직원 접속' 표시 칸 — 전체 트래픽에서 직원을 빼고 실제 고객 수 세기) 본문 그대로(1.8.0).
 *   ⑦ 005: #926(함정 주소·방문 요약 수집·탐지 기록 학습) 본문 그대로 — 크레이지샷 전용 표를 읽지 않아 바꾸는 곳이 없다(1.4.0).
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { execSync } from 'node:child_process'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const KIT = path.join(ROOT, 'packages', 'guard-kit')
const KIT_VERSION = '1.10.2'
const CHECK = process.argv.includes('--check')
const SQL_SRC = 'supabase/migrations/20261110160000_807_security_guard.sql'
const SQL_CUT_ANCHOR = '-- 감사로그 이벤트에 보안 관제 조작'
const SQL_ALERT_SRC = 'supabase/migrations/20261110170000_808_security_alert.sql'
const SQL_LIMITS_SRC = 'supabase/migrations/20261110180000_809_security_privacy_limits.sql'
const SQL_SWITCH_SRC = 'supabase/migrations/20261208110000_901_security_rate_limit_switch.sql'

const SQL_TOP_IPS_SRC = 'supabase/migrations/20261215100000_906_security_top_ips_page.sql'
const SQL_PROFILE_SRC = 'supabase/migrations/20261216100000_913_security_ip_profile.sql'
const SQL_LEARNING_SRC = 'supabase/migrations/20261221130000_926_security_learning.sql'
const SQL_RESPONSE_SRC = 'supabase/migrations/20261221160000_927_security_learned_response.sql'
const SQL_CONTROLS_SRC = 'supabase/migrations/20261222100000_928_security_console_controls.sql'
const SQL_AUTOMATED_SRC = 'supabase/migrations/20261222160000_932_security_visit_automated.sql'
const SQL_STAFF_SRC = 'supabase/migrations/20261223100000_933_security_visit_staff.sql'
const SQL_CHIPS_SRC = 'supabase/migrations/20261223150000_935_security_filter_chips.sql'
const SQL_CHIP_AUTO_SRC = 'supabase/migrations/20261223180000_938_security_chip_auto.sql'

/**
 * [원본 경로, 그룹] — 그룹:
 *   core(필수) · origin-adapter(원본 어댑터 — 참고용, 기본 설치에서는 templates 의 중립 어댑터가 대신 들어간다) · api(크론)
 *   cms(대시보드, 선택) · secrets(인증번호·일회용 링크 해시 보조, 선택) · tests
 */
const FILE_LIST = [
  ...['types', 'ip', 'signatures', 'promptInjection', 'burst', 'store', 'guard', 'alert', 'rateLimit', 'index', 'decoy', 'controls', 'origin', 'chips', 'chipStore', 'probes'].map((n) => [`src/lib/server/guard/${n}.ts`, 'core']), // chips·chipStore = 필터 칩 판독기·저장소(1.9.0) · probes = 없는 주소 기록 수집(1.10.0)
  ...['features', 'eventLearning', 'behavior', 'response', 'store', 'run', 'chipCycle'].map((n) => [`src/lib/server/guard/learner/${n}.ts`, 'core']), // chipCycle = 칩 자동 생성·적용·끄기 주기(1.10.0)
  // // 방문 요약 수집·탐지 기록 학습·행동 판별·대응 단계 판단
  ['src/lib/server/guard/instance.ts', 'origin-adapter'],
  ['src/routes/api/cron/security-cleanup/+server.ts', 'api'],
  ['src/routes/api/cron/security-chips/+server.ts', 'api'], // 10분마다 — 필터 칩 자가 고도화 주기
  ['src/routes/api/cron/security-learn/+server.ts', 'api'], // 매일 1회 — 탐지 기록 요약·학습·보관 기간 정리
  ['src/routes/cms/set/security/+page.server.ts', 'cms'],
  ['src/routes/cms/set/security/+page.svelte', 'cms'],
  ['src/routes/cms/set/security/live/+server.ts', 'cms'], // 화면의 블록별 자동 갱신(읽기 전용)
  ['src/lib/utils/guardUpdates.ts', 'cms'], // 화면 '업데이트' 카드의 버전별 내역 — 맨 위 버전이 KIT_VERSION 과 같아야 한다(아래 점검)
  ['src/lib/utils/guardOffWarnings.ts', 'cms'], // 화면 상단 '꺼진 방어 항목' 안내 판정
  ['src/lib/utils/securityIpProfile.ts', 'cms'], // 접속지 행위 기록·탐지 상세를 쉬운 말로 푸는 순수 함수
  ['src/lib/utils/securityConsole.ts', 'cms'], // 콘솔 — 사건 묶기·상황 판정·평소와 비교·학습 현황(순수 함수)
  ['src/lib/components/cms/SecurityConsole.svelte', 'cms'], // 콘솔 구역(사건 카드·평소와 비교·학습 현황)
  ['src/lib/server/secretHash.ts', 'secrets'],
  ['src/__tests__/server/guard/signatures.test.ts', 'tests'],
  ['src/__tests__/server/guard/guard.test.ts', 'tests'],
  ['src/__tests__/server/guard/alert.test.ts', 'tests'],
  ['src/__tests__/server/guard/rateLimit.test.ts', 'tests'],
  ['src/__tests__/server/guard/origin.test.ts', 'tests'], // 접속지 출처 읽기
  ['src/__tests__/server/guard/controls.test.ts', 'tests'], // 콘솔 조치 — 속도만 제한·정상으로 표시·비상 방어
  ['src/__tests__/server/guard/chips.test.ts', 'tests'], // 필터 칩 판독기
  ['src/__tests__/server/guard/guardChips.test.ts', 'tests'], // 관제 ↔ 필터 칩 연결
  ['src/__tests__/server/guard/probes.test.ts', 'tests'], // 없는 주소 기록 수집
  ['src/__tests__/server/guard/chipCycle.test.ts', 'tests'], // 칩 자동 생성·적용·끄기 판정
  ['src/__tests__/server/guard/decoy.test.ts', 'tests'], // 함정 주소가 실제 화면·robots.txt 와 어긋나지 않는지도 본다
  ...['features', 'eventLearning', 'behavior', 'response', 'run'].map((n) => [`src/__tests__/server/guard/learner/${n}.test.ts`, 'tests']),
  ['src/__tests__/server/guard/securityPageActions.test.ts', 'cms'], // 대시보드 권한 시험 — cms 그룹과 함께 설치
  ['src/__tests__/utils/guardOffWarnings.test.ts', 'cms'],
  ['src/__tests__/utils/securityIpProfile.test.ts', 'cms'],
  ['src/__tests__/utils/securityConsole.test.ts', 'cms'],
]

// 버전을 올리면 업데이트 내역도 같이 올린다 — 빠뜨리면 생성·점검 모두 멈춘다(관제 화면 '업데이트' 카드가 낡지 않게)
{
  const top = /version:\s*'([^']+)'/.exec(fs.readFileSync(path.join(ROOT, 'src/lib/utils/guardUpdates.ts'), 'utf-8').split('export const GUARD_UPDATES')[1] ?? '')
  if (!top || top[1] !== KIT_VERSION) {
    console.error(`[중단] 업데이트 내역(src/lib/utils/guardUpdates.ts)의 맨 위 버전(${top ? top[1] : '없음'})이 KIT_VERSION(${KIT_VERSION})과 다릅니다. 새 버전 내역을 맨 위에 더하세요.`)
    process.exit(1)
  }
}

/** 보안봇 제외 — [시작(포함), 끝(제외), 대신 넣을 글]. 끝이 null 이면 시작 글만 바꾼다. 시작은 파일에 정확히 1곳이어야 한다 */
const BOT_CUTS = {
  'src/routes/cms/set/security/+page.server.ts': [
    ["import { approveFinding, dismissFinding }", "import { ROLE_LEVEL", ''],
    ['export interface BotFindingRow {', '/** 한 쪽에 보여줄 줄 수', ''],
    [', bot: null as BotPanel | null', null, ''],
    ['    const botPromise = loadBotPanel(admin)\n', null, ''],
    ['      bot: await botPromise,\n', null, ''],
    [", 'bot', 'alert'] as const", null, ", 'alert'] as const"],
    ["  | { block: 'bot'; bot: BotPanel }\n", null, ''],
    ["      case 'bot': {", "      case 'alert': {", ''],
    ['function parseFindingId(', 'export const actions: Actions', ''],
    ['  /** 보안봇 지금 점검', '  /** 수동 차단 — 사설 주소', ''],
  ],
  'src/routes/cms/set/security/+page.svelte': [
    ['import type { BotFindingRow, EventSortKey', null, 'import type { EventSortKey'],
    ['보안봇·경보 기록은 120초마다', null, '경보 기록은 120초마다'],
    ['(보안봇·경보 설정)', null, '(경보 설정)'],
    ["    bot?: LivePayload & { block: 'bot' }\n", null, ''],
    [' bot: 120_000,', null, ''],
    ['    bot: data.bot && live.bot ?', '    alert: data.alert && live.alert', ''],
    [' bot: Date.now(),', null, ''],
    ['  let botDirty = $state(false)\n', null, ''],
    ['  const botKey = $derived(', '  const alertKey', ''],
    ['  const BOT_AREA_LABEL', '  const submit: SubmitFunction', ''],
    ['  /** 지금 점검 — 끝날 때까지', "  let blockIpInput = $state('')", ''],
    ['    {#if view.bot}\n', '    {/if}\n\n', '', '    {/if}\n\n'],
    ['  .bot-row {', '  .alert-head, .list-head', ''],
  ],
  'src/__tests__/server/guard/alert.test.ts': [["reason: 'security_bot'", null, "reason: 'host_notice'"]],
  'src/__tests__/server/guard/securityPageActions.test.ts': [
    ['  botCalls: [] as string[],\n', null, ''],
    ["vi.mock('$lib/server/securityBot/run'", '\ntype ActionResult', ''],
    [" | 'botRun' | 'botApprove' | 'botDismiss' | 'saveBotSettings'", null, ''],
    [' state.botCalls = [];', null, ''],
    ["  it('보안봇 점검·승인·무시·설정도", "  it('차단 기간 변경", ''],
    ["  it('매니저도 보안봇 결과 전부를", null, '', '\n  })\n'],
  ],
}
/** 보안봇 흔적 — 탐지 대상인 AI 로봇 이름(GPTBot 등)·CSS bottom 은 아니다 */
const BOT_TRACE = /보안봇|[sS]ecurity_?[bB]ot|\b(?:bot|Bot|BOT)(?:[A-Z_-]|\b)|[a-z]Bot(?:[A-Z]|\b)/

function cutBot(rel, text) {
  let out = text
  for (const [start, end, put, inclusiveEnd] of BOT_CUTS[rel]) {
    const i = out.indexOf(start)
    if (i < 0 || out.indexOf(start, i + 1) >= 0) throw new Error(`보안봇 제외 앵커를 1곳에서 찾지 못했습니다(${rel}): ${start.slice(0, 60)} — 원본이 바뀌었습니다.`)
    const stop = inclusiveEnd ?? end
    let j = i + start.length
    if (stop !== null) {
      j = out.indexOf(stop, j)
      if (j < 0) throw new Error(`보안봇 제외 끝 앵커를 찾지 못했습니다(${rel}): ${stop.slice(0, 60)} — 원본이 바뀌었습니다.`)
      if (inclusiveEnd) j += inclusiveEnd.length
    }
    out = out.slice(0, i) + put + out.slice(j)
  }
  const left = out.split('\n').findIndex((l) => BOT_TRACE.test(l))
  if (left >= 0) throw new Error(`보안봇 흔적이 남았습니다(${rel}:${left + 1}): ${out.split('\n')[left].trim().slice(0, 120)}`)
  return out
}

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf-8')

/** 원본에서 start 앵커(포함)부터 end 앵커(제외)까지 — 시작 앵커는 정확히 1곳에 있어야 한다 */
function slice(text, start, end, label) {
  const i = text.indexOf(start)
  if (i < 0 || text.indexOf(start, i + 1) >= 0) throw new Error(`SQL 앵커(${label} 시작)를 1곳에서 찾지 못했습니다 — 원본 마이그레이션이 바뀌었습니다.`)
  if (end === null) return text.slice(i)
  const j = text.indexOf(end, i + start.length)
  if (j < 0) throw new Error(`SQL 앵커(${label} 끝)를 찾지 못했습니다 — 원본 마이그레이션이 바뀌었습니다.`)
  return text.slice(i, j)
}

/** @type {Map<string, {group:string, content:Buffer, source:string, target:'files'|'sql'|'templates', rel?:string}>} */
const out = new Map()
for (const [rel, group] of FILE_LIST) out.set(rel, { group, content: rel in BOT_CUTS ? Buffer.from(cutBot(rel, read(rel)), 'utf-8') : fs.readFileSync(path.join(ROOT, rel)), source: rel, target: 'files' })

// ① 001 — 감사로그 블록 제외
{
  const sql = read(SQL_SRC)
  const i = sql.indexOf(SQL_CUT_ANCHOR)
  if (i < 0 || sql.indexOf(SQL_CUT_ANCHOR, i + 1) >= 0) throw new Error('SQL 앵커(감사로그 블록)를 1곳에서 찾지 못했습니다 — 원본 마이그레이션이 바뀌었습니다.')
  out.set('001_security_guard.sql', { group: 'sql', content: Buffer.from(sql.slice(0, i).trimEnd() + '\n', 'utf-8'), source: SQL_SRC, target: 'sql' })
}

// ② 002 — 수신자 함수 본문을 중립 기본값으로
{
  const sql = read(SQL_ALERT_SRC)
  const original = slice(sql, '-- 경보 수신 대상:', '-- 오래된 기록 정리', '808 수신자 함수')
  if (!original.includes('public.user_profiles') || !original.includes('security_alert_recipients()')) throw new Error('808 수신자 함수 본문이 예상과 다릅니다 — 원본 마이그레이션이 바뀌었습니다.')
  const neutral = [
    '-- 경보 수신 대상 — [키트 기본값] 수신자 0명(경보는 발송되지 않는다).',
    '--   원본(크레이지샷)은 관리자 표를 읽지만, 그 표가 없는 호스트에서도 이 파일이 그대로 적용되도록 키트 생성기가 본문을 바꿨다.',
    '--   호스트는 sql-tools/recipients.example.sql 을 자기 관리자 표에 맞게 고쳐 이 함수 본문을 덮어쓴다(시그니처·권한은 그대로).',
    '--   번호는 발송에만 쓰고 어디에도 기록하지 않는다.',
    'CREATE OR REPLACE FUNCTION public.security_alert_recipients() RETURNS TABLE (user_id uuid, phone text)',
    "LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'",
    'AS $function$',
    '  SELECT NULL::uuid, NULL::text WHERE false;',
    '$function$;',
    '',
    '',
  ].join('\n')
  out.set('002_security_alert.sql', { group: 'sql', content: Buffer.from(sql.replace(original, neutral), 'utf-8'), source: SQL_ALERT_SRC, target: 'sql' })
}

// ③ 003 — 속도 제한(#809 일부) + 끄기 스위치(#901 본문)
{
  const limits = read(SQL_LIMITS_SRC)
  const table = slice(limits, 'CREATE TABLE IF NOT EXISTS public.security_rate_limits', '-- 한 번 세고', '809 속도 제한 표').trimEnd()
  const cleanupRaw = slice(limits, 'CREATE OR REPLACE FUNCTION public.security_events_cleanup(p_days int)', 'REVOKE ALL ON FUNCTION public.security_rate_take', '809 정리 함수').trimEnd()
  const PII_LINE = "  DELETE FROM public.cms_pii_view_hits WHERE hour_start < now() - interval '90 days';\n"
  if (!cleanupRaw.includes(PII_LINE) || !cleanupRaw.includes('security_rate_limits')) throw new Error('809 정리 함수 본문이 예상과 다릅니다 — 원본 마이그레이션이 바뀌었습니다.')
  const cleanup = cleanupRaw.replace(PII_LINE, '')
  const SEQ = 'REVOKE ALL ON SEQUENCE public.security_events_id_seq, public.security_blocked_ips_id_seq FROM PUBLIC, anon, authenticated;'
  if (!limits.includes(SEQ)) throw new Error('809 시퀀스 권한 회수 줄을 찾지 못했습니다 — 원본 마이그레이션이 바뀌었습니다.')
  const sw = slice(read(SQL_SWITCH_SRC), 'ALTER TABLE public.security_guard_settings ADD COLUMN IF NOT EXISTS rate_limit_enabled', null, '901 본문').trimEnd()
  if (!sw.includes('CREATE OR REPLACE FUNCTION public.security_rate_take') || !sw.includes('GRANT EXECUTE ON FUNCTION public.security_rate_take')) throw new Error('901 본문이 예상과 다릅니다 — 원본 마이그레이션이 바뀌었습니다.')
  const body = [
    '-- 003: 요청 횟수 제한(여러 서버 인스턴스 공통, DB 원자 계수) + 끄기 스위치 — 키트 생성기가 원본 #809(일부)·#901 에서 모은 파일.',
    '--',
    '--   1) security_rate_limits            — (종류, 키 해시, 구간 시작)별 횟수. 키(IP·전화·이메일·사용자 id)는 해시로만 저장한다.',
    '--   2) security_guard_settings.rate_limit_enabled — 기본 켜짐. 끄면 고객 대상 제한을 세지 않고 모두 통과시킨다(사고 대응용).',
    '--   3) security_rate_take              — 한 번 세고 이번 구간 횟수가 한도 이하면 true. 고정 구간(10초~1일).',
    "--        종류 이름이 'pii_view_audit'·'chat_urgent_push'·'csp_report_ip_min' 인 것은 고객을 막는 제한이 아니라 내부 중복 방지라 스위치와 무관하게 항상 센다.",
    '--        호스트가 같은 성격의 내부 중복 방지를 추가하려면 이 세 이름 중 하나를 쓰거나, 새 마이그레이션으로 목록을 넓힌다.',
    '--   4) security_events_cleanup         — 탐지 기록·경보 이력(180일)에 더해 속도 제한 행(2일)도 정리하도록 교체.',
    '--   5) 001 의 시퀀스 2개에서 anon·authenticated 권한 회수.',
    '--   서버(service_role) 전용 — RLS 켜고 정책 0건, anon·authenticated·PUBLIC 권한 없음.',
    '--',
    '-- 적용 순서: 001 → 002 → 003 (스테이징 먼저). 대시보드(cms 그룹)는 rate_limit_enabled 컬럼을 읽고 저장하므로 003 이 반드시 필요하다.',
    '-- 롤백: sql-tools/rollback.sql',
    '',
    '-- 1) 속도 제한 표 ----------------------------------------------------------------------------------------------------',
    table,
    '',
    '-- 2)·3) 끄기 스위치 + 계수 함수 -------------------------------------------------------------------------------------',
    sw,
    '',
    '-- 4) 정리 함수 ------------------------------------------------------------------------------------------------------',
    cleanup,
    '',
    'REVOKE ALL ON FUNCTION public.security_events_cleanup(int) FROM PUBLIC, anon, authenticated;',
    'GRANT EXECUTE ON FUNCTION public.security_events_cleanup(int) TO service_role;',
    '',
    '-- 5) 시퀀스 권한 회수 -----------------------------------------------------------------------------------------------',
    SEQ,
    '',
  ].join('\n')
  out.set('003_rate_limit.sql', { group: 'sql', content: Buffer.from(body, 'utf-8'), source: `${SQL_LIMITS_SRC} + ${SQL_SWITCH_SRC}`, target: 'sql' })
}

// ⑤ 004 — 대시보드 조회(#906 본문 + #913 본문의 크레이지샷 표 조회를 빈 값으로)
{
  const top = slice(read(SQL_TOP_IPS_SRC), 'CREATE OR REPLACE FUNCTION public.cms_security_top_ips', null, '906 본문').trimEnd()
  let profile = slice(read(SQL_PROFILE_SRC), 'CREATE OR REPLACE FUNCTION public.cms_security_ip_profile', null, '913 본문').trimEnd()
  const swap = (re, put, label) => {
    if ((profile.match(new RegExp(re, 'g')) ?? []).length !== 1) throw new Error(`913 본문에서 ${label} 조회를 1곳에서 찾지 못했습니다 — 원본 마이그레이션이 바뀌었습니다.`)
    profile = profile.replace(re, put)
  }
  for (const by of ['blocked_by', 'released_by']) swap(new RegExp(`'${by}', \\(SELECT u\\.full_name FROM public\\.user_profiles u WHERE u\\.user_id = b\\.${by} LIMIT 1\\)`), `'${by}', NULL::text /* [호스트] 관리자 이름 */`, by)
  for (const [key, table, empty] of [['staff_logins', 'cms_login_logs l', '0'], ['staff_login_last', 'cms_login_logs l', 'NULL::timestamptz'], ['staff_failures', 'cms_login_failures f', '0']]) {
    swap(new RegExp(`'${key}', \\(SELECT [^\\n]*FROM public\\.${table} WHERE [^\\n]*\\),\\n`), `'${key}', ${empty}, -- [호스트] 관리자 로그인 기록\n`, key)
  }
  if (/user_profiles|cms_login/.test(profile)) throw new Error('913 본문에 크레이지샷 표 조회가 남았습니다 — 원본 마이그레이션이 바뀌었습니다.')
  const body = [
    '-- 004: 관제 대시보드 조회 2종 — 키트 생성기가 원본 #906·#913 에서 모은 파일. 새 표·새 컬럼 없음, 읽기 전용 함수만.',
    '--',
    '--   1) cms_security_top_ips     — 위험 접속지를 쪽 단위로(정렬 기준 선택). 없으면 대시보드는 집계 함수의 상위 15곳만 보여준다.',
    '--   2) cms_security_ip_profile  — 접속지 하나의 행위 기록(최근 200건, 누적 점수 포함)·차단 이력·로그인 흔적(건수만).',
    '--        회원 로그인 흔적은 Supabase 표준 표(auth.sessions·auth.users)에서 세므로 그대로 동작한다.',
    "--        [호스트] 표시 5곳(관리자 이름 2·관리자 로그인 기록 3)은 빈 값이다 — 원본은 크레이지샷 관리자 표를 읽는다.",
    "--        채우지 않으면 관리자가 쓰는 접속지도 화면에 '정상 사용자가 섞여 있을 수 있음' 으로 표시되지 않는다(HOST_TODO §3).",
    '--   서버(service_role) 전용.',
    '--',
    '-- 적용 순서: 001 → 002 → 003 → 004 (스테이징 먼저). 대시보드(cms 그룹)를 쓰지 않으면 생략해도 된다.',
    '-- 롤백: sql-tools/rollback.sql',
    '',
    '-- 1) 위험 접속지 쪽 단위 조회 -----------------------------------------------------------------------------------------',
    top,
    '',
    '-- 2) 접속지 행위 기록 -------------------------------------------------------------------------------------------------',
    profile,
    '',
  ].join('\n')
  out.set('004_console_queries.sql', { group: 'sql', content: Buffer.from(body, 'utf-8'), source: `${SQL_TOP_IPS_SRC} + ${SQL_PROFILE_SRC}`, target: 'sql' })
}

// ⑦ 005 — 함정 주소·방문 요약 수집·탐지 기록 학습(#926 본문 그대로)
{
  const learning = slice(read(SQL_LEARNING_SRC), 'CREATE TABLE IF NOT EXISTS public.security_learning_settings', null, '926 본문').trimEnd()
  for (const must of ['security_visit_summaries', 'security_learn_daily', 'security_learn_models', 'FUNCTION public.security_visit_merge', 'FUNCTION public.security_learning_cleanup', 'GRANT EXECUTE ON FUNCTION public.security_visit_merge']) {
    if (!learning.includes(must)) throw new Error(`926 본문에 ${must} 가 없습니다 — 원본 마이그레이션이 바뀌었습니다.`)
  }
  if (/user_profiles|cms_/.test(learning)) throw new Error('926 본문에 크레이지샷 표 조회가 있습니다 — 원본 마이그레이션이 바뀌었습니다.')
  const body = [
    '-- 005: 함정 주소 스위치 + 방문 요약 수집 + 탐지 기록 학습 — 키트 생성기가 원본 #926 에서 옮긴 파일(본문 그대로).',
    '--',
    '--   1) security_learning_settings — 스위치 3개(함정 주소 / 방문 요약 수집 / 탐지 기록 학습). 이 파일을 적용하면 셋 다 켜진다.',
    '--        이 표가 없어도 관제는 그대로 돈다(코드 기본값: 함정 켜짐 · 수집 꺼짐 · 학습 꺼짐).',
    '--   2) security_visit_summaries   — 방문자(접속지의 키 있는 해시)·5분 묶음별 숫자 요약. 주소·검색어·기기 정보 원문은 없다. 14일 보관.',
    '--   3) security_learn_daily       — 탐지 기록을 방문자·날짜별로 줄인 요약 + 정답(차단 유지=공격 / 관리자가 푼 차단=정상 후보 / 그 밖=미확정). 90일 보관.',
    '--   4) security_learn_models      — 매일 배운 징후별 비중(하루 1줄). 차단 판단에는 쓰지 않는 참고 점수용. 180일 보관.',
    '--   5) security_visit_merge       — 서버 여러 대가 보낸 증가분을 같은 (방문자, 묶음)에 더한다.',
    '--   6) security_learning_cleanup  — 보관 기간이 지난 줄을 지운다(매일 정기 작업이 부른다).',
    '--   서버(service_role) 전용 — RLS 켜고 정책 0건, anon·authenticated·PUBLIC 권한 없음.',
    '--',
    '-- 적용 순서: 001 → 002 → 003 → (004) → 005 (스테이징 먼저). 005 없이 코드만 올려도 오류는 나지 않는다(수집·학습이 꺼진 채로 돈다).',
    '-- 롤백: sql-tools/rollback.sql',
    '',
    learning,
    '',
  ].join('\n')
  out.set('005_learning.sql', { group: 'sql', content: Buffer.from(body, 'utf-8'), source: SQL_LEARNING_SRC, target: 'sql' })
}

// ⑧ 006 — 행동 판별 결과·대응 단계·차단 단계 승인(#927 본문 그대로)
{
  const response = slice(read(SQL_RESPONSE_SRC), 'ALTER TABLE public.security_learning_settings\n  ADD COLUMN IF NOT EXISTS respond_enabled', null, '927 본문').trimEnd()
  for (const must of ['response_mode', 'block_approved_check', 'FUNCTION public.security_learning_set_mode', 'APPROVAL_REQUIRED', 'GRANT EXECUTE ON FUNCTION public.security_learning_set_mode', 'FUNCTION public.security_visit_merge']) {
    if (!response.includes(must)) throw new Error(`927 본문에 ${must} 가 없습니다 — 원본 마이그레이션이 바뀌었습니다.`)
  }
  if (/user_profiles|cms_/.test(response)) throw new Error('927 본문에 크레이지샷 표 조회가 있습니다 — 원본 마이그레이션이 바뀌었습니다.')
  const body = [
    '-- 006: 행동 판별 결과 + 대응 단계(관찰만 → 속도 제한 → 자동 차단) + 차단 단계 승인 — 키트 생성기가 원본 #927 에서 옮긴 파일(본문 그대로).',
    '--',
    '--   1) security_learning_settings 에 대응 단계 칸 추가 — respond_enabled(자동 조정 스위치) · response_mode(observe 기본 / soft / block) · 승인 요청·승인 기록.',
    '--   2) security_learn_models 에 행동 판별 결과 칸 추가 — behavior · behavior_status · readiness.',
    '--   3) security_learning_set_mode — 대응 단계 변경의 유일한 길. 승인자 없이는 observe ↔ soft 와 승인 요청 표시만 된다.',
    '--        block 은 승인자(p_by) + 승인 요청 표시가 있을 때만. 승인 기록 없는 block 은 표 제약이 막는다.',
    '--   4) security_visit_merge 보정 — 처음 저장하는 줄에도 숫자 상한, 이동 횟수 칸 정리.',
    '--   서버(service_role) 전용.',
    '--',
    '-- 적용 순서: 005 다음(스테이징 먼저). 006 없이 코드만 올려도 오류는 나지 않는다(대응 단계는 관찰만으로 돈다).',
    '-- 롤백: sql-tools/rollback.sql',
    '',
    response,
    '',
  ].join('\n')
  out.set('006_learned_response.sql', { group: 'sql', content: Buffer.from(body, 'utf-8'), source: SQL_RESPONSE_SRC, target: 'sql' })
}

// ⑨ 007 — 콘솔 조치: 접속지 조치(속도만 제한·정상으로 표시)·비상 방어·이전 학습으로 되돌리기(#928 본문 그대로)
{
  const controls = slice(read(SQL_CONTROLS_SRC), 'CREATE TABLE IF NOT EXISTS public.security_ip_controls', null, '928 본문').trimEnd()
  for (const must of ['security_ip_controls_active_idx', 'emergency_until', 'retired_at', 'FUNCTION public.security_ip_control_set', 'FUNCTION public.security_ip_control_release', 'FUNCTION public.security_emergency_set', 'FUNCTION public.security_learning_rollback', 'GRANT EXECUTE ON FUNCTION public.security_learning_rollback']) {
    if (!controls.includes(must)) throw new Error(`928 본문에 ${must} 가 없습니다 — 원본 마이그레이션이 바뀌었습니다.`)
  }
  if (/user_profiles|cms_/.test(controls)) throw new Error('928 본문에 크레이지샷 표 조회가 있습니다 — 원본 마이그레이션이 바뀌었습니다.')
  const body = [
    '-- 007: 콘솔 조치 — 키트 생성기가 원본 #928 에서 옮긴 파일(본문 그대로).',
    '--',
    '--   1) security_ip_controls — 접속지 조치(throttle: 속도만 제한 / normal: 정상으로 표시). 접속지당 유효 1건, 기간이 지나면 저절로 끝난다.',
    '--   2) security_learning_settings.emergency_until — 비상 방어가 꺼지는 시각(최대 120분).',
    '--   3) security_learn_models.retired_at — 되돌린(내려놓은) 학습 결과 표시.',
    '--   4) 함수 4개 — security_ip_control_set · security_ip_control_release · security_emergency_set · security_learning_rollback.',
    '--   서버(service_role) 전용.',
    '--',
    '-- 적용 순서: 006 다음(스테이징 먼저). 007 없이 코드만 올려도 오류는 나지 않는다(조치 없음·비상 방어 꺼짐으로 돌고, 콘솔의 새 버튼은 숨는다).',
    '-- 롤백: sql-tools/rollback.sql',
    '',
    controls,
    '',
  ].join('\n')
  out.set('007_console_controls.sql', { group: 'sql', content: Buffer.from(body, 'utf-8'), source: SQL_CONTROLS_SRC, target: 'sql' })
}

// ⑩ 008 — 방문 요약의 '자동 프로그램' 표시 칸(#932 본문 그대로)
{
  const automated = slice(read(SQL_AUTOMATED_SRC), 'ALTER TABLE public.security_visit_summaries\n  ADD COLUMN IF NOT EXISTS automated', null, '932 본문').trimEnd()
  for (const must of ['EXCLUDED.automated', 'bool_or(COALESCE(r.automated, false))', 'GRANT EXECUTE ON FUNCTION public.security_visit_merge(jsonb) TO service_role']) {
    if (!automated.includes(must)) throw new Error(`932 본문에 ${must} 가 없습니다 — 원본 마이그레이션이 바뀌었습니다.`)
  }
  if (/user_profiles|cms_/.test(automated)) throw new Error('932 본문에 크레이지샷 표 조회가 있습니다 — 원본 마이그레이션이 바뀌었습니다.')
  const body = [
    '-- 008: 방문 요약의 자동 프로그램 표시 — 키트 생성기가 원본 #932 에서 옮긴 파일(본문 그대로).',
    '--',
    '--   1) security_visit_summaries.automated — 그 묶음에 자동 프로그램(검색 로봇·수집 프로그램·자동화 도구)의 요청이 섞였는가. 관제 화면 집계 전용(학습·차단에 쓰지 않는다).',
    '--   2) security_visit_merge 가 automated 를 받아 저장한다(006 의 정의에 네 곳만 덧붙인다 — 정의가 다르면 멈춘다).',
    '--   서버(service_role) 전용.',
    '--',
    '-- 적용 순서: 006 다음(스테이징 먼저). 008 없이 코드만 올려도 오류는 나지 않는다(화면의 자동 프로그램 제외 버튼만 숨는다).',
    '-- 롤백: security_visit_merge 를 006 본문으로 되돌린 뒤 ALTER TABLE public.security_visit_summaries DROP COLUMN automated;',
    '',
    automated,
    '',
  ].join('\n')
  out.set('008_visit_automated.sql', { group: 'sql', content: Buffer.from(body, 'utf-8'), source: SQL_AUTOMATED_SRC, target: 'sql' })
}

// ⑪ 009 — 방문 요약의 '직원 접속' 표시 칸(#933 본문 그대로)
{
  const staff = slice(read(SQL_STAFF_SRC), 'ALTER TABLE public.security_visit_summaries\n  ADD COLUMN IF NOT EXISTS staff', null, '933 본문').trimEnd()
  for (const must of ['EXCLUDED.staff', 'bool_or(COALESCE(r.staff, false))', 'GRANT EXECUTE ON FUNCTION public.security_visit_merge(jsonb) TO service_role']) {
    if (!staff.includes(must)) throw new Error(`933 본문에 ${must} 가 없습니다 — 원본 마이그레이션이 바뀌었습니다.`)
  }
  if (/user_profiles|cms_/.test(staff)) throw new Error('933 본문에 크레이지샷 표 조회가 있습니다 — 원본 마이그레이션이 바뀌었습니다.')
  const body = [
    '-- 009: 방문 요약의 직원 접속 표시 — 키트 생성기가 원본 #933 에서 옮긴 파일(본문 그대로).',
    '--',
    '--   1) security_visit_summaries.staff — 그 묶음 동안 관리 화면·관리 기능을 실제로 연(로그인한) 접속지인가. 관제 화면 집계 전용(표시돼도 세기·행동 채점·대응은 그대로).',
    '--   2) security_visit_merge 가 staff 를 받아 저장한다(008 의 정의에 네 곳만 덧붙인다 — 정의가 다르면 멈춘다).',
    '--   서버(service_role) 전용.',
    '--',
    '-- 적용 순서: 008 다음(스테이징 먼저). 009 없이 코드만 올려도 오류는 나지 않는다(직원 구분 없이 집계한다).',
    '-- 롤백: security_visit_merge 를 008 본문으로 되돌린 뒤 ALTER TABLE public.security_visit_summaries DROP COLUMN staff;',
    '',
    staff,
    '',
  ].join('\n')
  out.set('009_visit_staff.sql', { group: 'sql', content: Buffer.from(body, 'utf-8'), source: SQL_STAFF_SRC, target: 'sql' })
}

// ⑫ 010 — 필터 칩 저장소(#935 본문 그대로)
{
  const chips = slice(read(SQL_CHIPS_SRC), 'CREATE TABLE IF NOT EXISTS public.security_filter_chips', null, '935 본문').trimEnd()
  for (const must of ['ADD COLUMN IF NOT EXISTS chips_enabled', 'FUNCTION public.security_chip_create', 'FUNCTION public.security_chip_set_status', 'FUNCTION public.security_chip_stats_merge', 'FUNCTION public.security_chip_cleanup', 'GRANT EXECUTE ON FUNCTION public.security_chip_cleanup(integer) TO service_role']) {
    if (!chips.includes(must)) throw new Error(`935 본문에 ${must} 가 없습니다 — 원본 마이그레이션이 바뀌었습니다.`)
  }
  if (/user_profiles|cms_/.test(chips)) throw new Error('935 본문에 크레이지샷 표 조회가 있습니다 — 원본 마이그레이션이 바뀌었습니다.')
  const body = [
    '-- 010: 필터 칩 저장소 — 키트 생성기가 원본 #935 에서 옮긴 파일(본문 그대로).',
    '--',
    '--   1) security_filter_chips — DB 에 저장되는 작은 규칙(칩). 정해진 재료의 조합만 담는다(정규식·임의 코드 없음). 시험(shadow)·적용(active)·꺼짐(off).',
    '--      적용 칩은 가산점(0~30)을 주거나 속도 제한을 건다 — 칩만으로는 차단되지 않는다.',
    '--   2) security_chip_stats · security_chip_visitors — 칩·날짜별 성적(걸린 횟수·보호 대상이 걸린 횟수·걸린 방문자 해시).',
    '--   3) security_learning_settings.chips_enabled — 칩 전체 스위치.',
    '--   4) 함수 security_chip_create · security_chip_set_status · security_chip_stats_merge · security_chip_cleanup.',
    '--   서버(service_role) 전용 — RLS 켜고 정책 0건.',
    '--',
    '-- 적용 순서: 005 다음이면 된다(스테이징 먼저). 010 없이 코드만 올려도 오류는 나지 않는다(칩 없이 돈다). 적용 직후 칩은 0개 — 동작은 달라지지 않는다.',
    '-- 롤백: sql-tools/rollback.sql 의 010 블록.',
    '',
    chips,
    '',
  ].join('\n')
  out.set('010_filter_chips.sql', { group: 'sql', content: Buffer.from(body, 'utf-8'), source: SQL_CHIPS_SRC, target: 'sql' })
}

// ⑬ 011 — 필터 칩 자가 고도화(#938 본문 그대로)
{
  const auto = slice(read(SQL_CHIP_AUTO_SRC), 'ALTER TABLE public.security_learning_settings\n  ADD COLUMN IF NOT EXISTS chips_auto', null, '938 본문').trimEnd()
  for (const must of ['ADD COLUMN IF NOT EXISTS chips_auto', 'CREATE TABLE IF NOT EXISTS public.security_chip_log', 'CREATE TABLE IF NOT EXISTS public.security_probe_paths', 'FUNCTION public.security_probe_merge', 'FUNCTION public.security_chip_too_broad', 'FUNCTION public.security_chip_auto_apply', 'FUNCTION public.security_chip_auto_off', 'GRANT EXECUTE ON FUNCTION public.security_chip_cleanup(integer) TO service_role', 'FUNCTION public.security_visitor_facts', 'FUNCTION public.security_chip_scores', 'FUNCTION public.security_probe_candidates', 'REVOKE ALL ON SEQUENCE public.security_chip_log_id_seq']) {
    if (!auto.includes(must)) throw new Error(`938 본문에 ${must} 가 없습니다 — 원본 마이그레이션이 바뀌었습니다.`)
  }
  if (/user_profiles|cms_/.test(auto)) throw new Error('938 본문에 크레이지샷 표 조회가 있습니다 — 원본 마이그레이션이 바뀌었습니다.')
  const body = [
    '-- 011: 필터 칩 자가 고도화 — 키트 생성기가 원본 #938 에서 옮긴 파일(본문 그대로).',
    '--',
    '--   1) security_learning_settings.chips_auto — 자동 적용 스위치(기본 꺼짐. 칩 자동 생성(시험 상태)과 나쁜 칩 끄기는 꺼도 계속된다).',
    '--   2) security_chip_log — 칩의 등록·상태 변경·자동 적용·자동 끄기 기록(서버도 읽기만, 쓰기는 함수만).',
    '--   3) security_probe_paths · security_probe_visitors — 없는 주소(404)를 두드린 기록의 요약(주소 앞 두 구간·횟수·방문자 해시). 칩 자동 생성의 재료.',
    '--   4) 새 함수 security_probe_merge · security_chip_too_broad · security_chip_auto_apply · security_chip_auto_off,',
    '--      읽기 전용 요약 함수 security_visitor_facts · security_chip_scores · security_probe_candidates.',
    '--   5) 010 의 함수 4개를 같은 인자로 다시 정의 — 중복·짧은 낱말 거절, 적용 전 성적 확인, 기록 남기기, 방문자 줄 상한, 새 표 정리.',
    '--   서버(service_role) 전용 — RLS 켜고 정책 0건.',
    '--',
    '-- 적용 순서: 010 다음(스테이징 먼저). 코드와 순서 무관 — 011 없이 코드만 올리면 칩 주기(자동 생성·적용·끄기)와 화면의 칩 구역이 조용히 쉰다. 011 만 먼저 올려도 옛 코드는 그대로 돈다.',
    '-- 롤백: sql-tools/rollback.sql 의 011 블록(그 뒤 010 을 다시 실행해 함수 4개를 옛 정의로 되돌린다).',
    '',
    auto,
    '',
  ].join('\n')
  out.set('011_chip_auto.sql', { group: 'sql', content: Buffer.from(body, 'utf-8'), source: SQL_CHIP_AUTO_SRC, target: 'sql' })
}

// ④ templates/ — 키트에서 직접 관리(생성하지 않고 해시만 싣는다)
{
  const tplRoot = path.join(KIT, 'templates')
  const walk = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((x) => (x.isDirectory() ? walk(path.join(dir, x.name)) : [path.join(dir, x.name)])) : [])
  for (const f of walk(tplRoot)) {
    const rel = path.relative(tplRoot, f).split(path.sep).join('/')
    const group = rel.includes('/__tests__/') ? 'host-tests' : 'host'
    out.set(`templates:${rel}`, { group, content: fs.readFileSync(f), source: `packages/guard-kit/templates/${rel}`, target: 'templates', rel })
  }
  if (![...out.values()].some((e) => e.target === 'templates' && e.rel === 'src/lib/server/guard/instance.ts')) throw new Error('templates/src/lib/server/guard/instance.ts(중립 어댑터)가 없습니다.')
}

const relOf = (key, e) => (e.target === 'templates' ? e.rel : key)
const dest = (key, e) => path.join(KIT, e.target, relOf(key, e))

function gitHead() {
  try { return execSync('git rev-parse --short HEAD', { cwd: ROOT }).toString().trim() } catch { return 'unknown' }
}

const entries = [...out.entries()].sort(([a], [b]) => a.localeCompare(b))
const manifestFiles = entries.map(([key, e]) => ({ path: relOf(key, e), group: e.group, target: e.target, source: e.source, sha256: sha(e.content) }))
const manifest = { kit: 'guard-kit', version: KIT_VERSION, baseCommit: gitHead(), files: manifestFiles }

if (CHECK) {
  let bad = 0
  for (const [key, e] of entries) {
    const d = dest(key, e)
    if (!fs.existsSync(d)) { console.log(`누락   ${d.replace(ROOT + '/', '')}`); bad++; continue }
    if (sha(fs.readFileSync(d)) !== sha(e.content)) { console.log(`다름   ${d.replace(ROOT + '/', '')}`); bad++ }
  }
  for (const sub of ['files', 'sql']) {
    const root = path.join(KIT, sub)
    if (!fs.existsSync(root)) continue
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((x) => (x.isDirectory() ? walk(path.join(dir, x.name)) : [path.join(dir, x.name)]))
    for (const f of walk(root)) {
      const rel = path.relative(root, f).split(path.sep).join('/')
      const e = out.get(rel)
      if (!e || e.target !== sub) { console.log(`여분   ${f.replace(ROOT + '/', '')}`); bad++ }
    }
  }
  // manifest.json 이 지금 내용(템플릿 해시 포함)과 같은지 — 템플릿만 고치고 재생성하지 않은 경우를 잡는다
  const onDisk = fs.existsSync(path.join(KIT, 'manifest.json')) ? JSON.parse(fs.readFileSync(path.join(KIT, 'manifest.json'), 'utf-8')) : null
  if (!onDisk || onDisk.version !== KIT_VERSION || JSON.stringify(onDisk.files) !== JSON.stringify(manifestFiles)) { console.log('다름   packages/guard-kit/manifest.json (재생성 필요)'); bad++ }
  console.log(bad === 0 ? `일치 — 원본과 키트 ${entries.length}개 파일이 같습니다.` : `불일치 ${bad}건 — node scripts/build-guard-kit.mjs 로 재생성하세요.`)
  process.exit(bad === 0 ? 0 : 1)
}

fs.rmSync(path.join(KIT, 'files'), { recursive: true, force: true })
fs.rmSync(path.join(KIT, 'sql'), { recursive: true, force: true })
for (const [key, e] of entries) {
  if (e.target === 'templates') continue // 템플릿은 그 자리에 있는 파일이 정본
  const d = dest(key, e)
  fs.mkdirSync(path.dirname(d), { recursive: true })
  fs.writeFileSync(d, e.content)
}
fs.writeFileSync(path.join(KIT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
console.log(`생성 완료 — ${entries.length}개 파일 → packages/guard-kit (v${KIT_VERSION}, 기준 커밋 ${manifest.baseCommit})`)
