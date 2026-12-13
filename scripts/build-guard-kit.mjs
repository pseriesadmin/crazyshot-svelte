#!/usr/bin/env node
/**
 * build-guard-kit.mjs — 보안 관제 키트(packages/guard-kit) 생성기
 *
 * 원칙: 원본 소스(src/…, supabase/migrations/…807·808·809·901)가 단일 정본(SSOT)이다. 키트의 files/·sql/ 은 이 스크립트가 만든 산출물이며 손으로 고치지 않는다.
 *   node scripts/build-guard-kit.mjs           키트 재생성
 *   node scripts/build-guard-kit.mjs --check   원본과 키트가 어긋났는지 점검(어긋나면 종료 코드 1)
 *
 * 키트에서 원본과 달라지는 곳은 sql/ 뿐이다(아래 ①~③). 원본의 앵커가 바뀌면 빌드가 실패한다(조용히 낡은 키트를 만들지 않기 위한 장치).
 *   ① 001: 마지막 블록(크레이지샷 전용 cms_admin_audit_log CHECK 확장)을 잘라 낸다.
 *   ② 002: security_alert_recipients() 본문을 "수신자 0명"을 돌려주는 중립 기본값으로 바꾼다(원본은 크레이지샷의 user_profiles·auth.users 를 읽어
 *          그 표가 없는 호스트에서는 파일 적용 자체가 실패한다). 호스트는 sql-tools/recipients.example.sql 을 고쳐 덮어쓴다.
 *   ③ 003: #809 에서 속도 제한 표·시퀀스 권한 회수·정리 함수(크레이지샷 전용 열람 집계 줄 제외)만, #901 에서 본문 전체(끄기 스위치)를 모아 한 파일로 만든다.
 *   ④ templates/(호스트 중립 어댑터·hooks 핸들·연결 헬퍼)·sql-tools/·doctor.mjs·install.mjs·문서는 키트에서 직접 관리하는 파일이다(생성물 아님).
 *      templates/ 는 manifest 에 해시를 싣고 --check 가 함께 본다.
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { execSync } from 'node:child_process'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const KIT = path.join(ROOT, 'packages', 'guard-kit')
const KIT_VERSION = '1.2.0'
const CHECK = process.argv.includes('--check')
const SQL_SRC = 'supabase/migrations/20261110160000_807_security_guard.sql'
const SQL_CUT_ANCHOR = '-- 감사로그 이벤트에 보안 관제 조작'
const SQL_ALERT_SRC = 'supabase/migrations/20261110170000_808_security_alert.sql'
const SQL_LIMITS_SRC = 'supabase/migrations/20261110180000_809_security_privacy_limits.sql'
const SQL_SWITCH_SRC = 'supabase/migrations/20261208110000_901_security_rate_limit_switch.sql'

/**
 * [원본 경로, 그룹] — 그룹:
 *   core(필수) · origin-adapter(원본 어댑터 — 참고용, 기본 설치에서는 templates 의 중립 어댑터가 대신 들어간다) · api(크론)
 *   cms(대시보드, 선택) · secrets(인증번호·일회용 링크 해시 보조, 선택) · tests
 */
const FILE_LIST = [
  ...['types', 'ip', 'signatures', 'promptInjection', 'burst', 'store', 'guard', 'alert', 'rateLimit', 'index'].map((n) => [`src/lib/server/guard/${n}.ts`, 'core']),
  ['src/lib/server/guard/instance.ts', 'origin-adapter'],
  ['src/routes/api/cron/security-cleanup/+server.ts', 'api'],
  ['src/routes/cms/set/security/+page.server.ts', 'cms'],
  ['src/routes/cms/set/security/+page.svelte', 'cms'],
  ['src/lib/utils/guardOffWarnings.ts', 'cms'], // 화면 상단 '꺼진 방어 항목' 안내 판정
  ['src/lib/server/secretHash.ts', 'secrets'],
  ['src/__tests__/server/guard/signatures.test.ts', 'tests'],
  ['src/__tests__/server/guard/guard.test.ts', 'tests'],
  ['src/__tests__/server/guard/alert.test.ts', 'tests'],
  ['src/__tests__/server/guard/rateLimit.test.ts', 'tests'],
  ['src/__tests__/server/guard/securityPageActions.test.ts', 'cms'], // 대시보드 권한 시험 — cms 그룹과 함께 설치
  ['src/__tests__/utils/guardOffWarnings.test.ts', 'cms'],
]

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
for (const [rel, group] of FILE_LIST) out.set(rel, { group, content: fs.readFileSync(path.join(ROOT, rel)), source: rel, target: 'files' })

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
