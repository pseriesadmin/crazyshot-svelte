#!/usr/bin/env node
/**
 * build-guard-kit.mjs — 보안 관제 키트(packages/guard-kit) 생성기
 *
 * 원칙: 원본 소스(src/…, supabase/migrations/…807·808)가 단일 정본(SSOT)이다. 키트의 files/·sql/ 은 이 스크립트가 만든 산출물이며 손으로 고치지 않는다.
 *   node scripts/build-guard-kit.mjs           키트 재생성
 *   node scripts/build-guard-kit.mjs --check   원본과 키트가 어긋났는지 점검(어긋나면 종료 코드 1)
 *
 * 키트에서 달라지는 것은 sql/ 한 곳뿐이다: 원본 마이그레이션의 마지막 블록(크레이지샷 전용 cms_admin_audit_log CHECK 확장)을 잘라 낸다.
 * 원본의 앵커가 바뀌면 빌드가 실패한다(조용히 낡은 키트를 만들지 않기 위한 장치).
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { execSync } from 'node:child_process'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const KIT = path.join(ROOT, 'packages', 'guard-kit')
const KIT_VERSION = '1.1.0'
const CHECK = process.argv.includes('--check')
const SQL_SRC = 'supabase/migrations/20261110160000_807_security_guard.sql'
const SQL_CUT_ANCHOR = '-- 감사로그 이벤트에 보안 관제 조작'
/** 긴급 경보(#808) — 크레이지샷 전용 블록이 없어 그대로 싣는다 */
const SQL_ALERT_SRC = 'supabase/migrations/20261110170000_808_security_alert.sql'

/** [원본 경로, 그룹] — 그룹: core(필수) · adapter(호스트가 고칠 접점) · api(크론) · cms(대시보드, 선택) · tests */
const FILE_LIST = [
  ...['types', 'ip', 'signatures', 'promptInjection', 'burst', 'store', 'guard', 'alert', 'index'].map((n) => [`src/lib/server/guard/${n}.ts`, 'core']),
  ['src/lib/server/guard/instance.ts', 'adapter'],
  ['src/routes/api/cron/security-cleanup/+server.ts', 'api'],
  ['src/routes/cms/set/security/+page.server.ts', 'cms'],
  ['src/routes/cms/set/security/+page.svelte', 'cms'],
  ['src/lib/utils/guardOffWarnings.ts', 'cms'], // 화면 상단 '꺼진 방어 항목' 안내 판정
  ['src/__tests__/server/guard/signatures.test.ts', 'tests'],
  ['src/__tests__/server/guard/guard.test.ts', 'tests'],
  ['src/__tests__/server/guard/alert.test.ts', 'tests'],
  ['src/__tests__/server/guard/securityPageActions.test.ts', 'cms'], // 대시보드 권한 시험 — cms 그룹과 함께 설치
  ['src/__tests__/utils/guardOffWarnings.test.ts', 'cms'],
]

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

/** @type {Map<string, {group:string, content:Buffer, source:string, target:'files'|'sql'}>} */
const out = new Map()
for (const [rel, group] of FILE_LIST) out.set(rel, { group, content: fs.readFileSync(path.join(ROOT, rel)), source: rel, target: 'files' })

{
  const sql = fs.readFileSync(path.join(ROOT, SQL_SRC), 'utf-8')
  const i = sql.indexOf(SQL_CUT_ANCHOR)
  if (i < 0 || sql.indexOf(SQL_CUT_ANCHOR, i + 1) >= 0) throw new Error('SQL 앵커(감사로그 블록)를 1곳에서 찾지 못했습니다 — 원본 마이그레이션이 바뀌었습니다.')
  out.set('001_security_guard.sql', { group: 'sql', content: Buffer.from(sql.slice(0, i).trimEnd() + '\n', 'utf-8'), source: SQL_SRC, target: 'sql' })
}

out.set('002_security_alert.sql', { group: 'sql', content: fs.readFileSync(path.join(ROOT, SQL_ALERT_SRC)), source: SQL_ALERT_SRC, target: 'sql' })

const dest = (rel, e) => (e.target === 'sql' ? path.join(KIT, 'sql', rel) : path.join(KIT, 'files', rel))

function gitHead() {
  try { return execSync('git rev-parse --short HEAD', { cwd: ROOT }).toString().trim() } catch { return 'unknown' }
}

const entries = [...out.entries()].sort(([a], [b]) => a.localeCompare(b))
const manifest = {
  kit: 'guard-kit',
  version: KIT_VERSION,
  baseCommit: gitHead(),
  files: entries.map(([rel, e]) => ({ path: rel, group: e.group, target: e.target, source: e.source, sha256: sha(e.content) })),
}

if (CHECK) {
  let bad = 0
  for (const [rel, e] of entries) {
    const d = dest(rel, e)
    if (!fs.existsSync(d)) { console.log(`누락   ${d.replace(ROOT + '/', '')}`); bad++; continue }
    if (sha(fs.readFileSync(d)) !== sha(e.content)) { console.log(`다름   ${d.replace(ROOT + '/', '')}`); bad++ }
  }
  const filesRoot = path.join(KIT, 'files')
  if (fs.existsSync(filesRoot)) {
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((x) => (x.isDirectory() ? walk(path.join(dir, x.name)) : [path.join(dir, x.name)]))
    for (const f of walk(filesRoot)) {
      const rel = path.relative(filesRoot, f).split(path.sep).join('/')
      if (!out.has(rel)) { console.log(`여분   ${f.replace(ROOT + '/', '')}`); bad++ }
    }
  }
  console.log(bad === 0 ? `일치 — 원본과 키트 ${entries.length}개 파일이 같습니다.` : `불일치 ${bad}건 — node scripts/build-guard-kit.mjs 로 재생성하세요.`)
  process.exit(bad === 0 ? 0 : 1)
}

fs.rmSync(path.join(KIT, 'files'), { recursive: true, force: true })
fs.rmSync(path.join(KIT, 'sql'), { recursive: true, force: true })
for (const [rel, e] of entries) {
  const d = dest(rel, e)
  fs.mkdirSync(path.dirname(d), { recursive: true })
  fs.writeFileSync(d, e.content)
}
fs.writeFileSync(path.join(KIT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
console.log(`생성 완료 — ${entries.length}개 파일 → packages/guard-kit (v${KIT_VERSION}, 기준 커밋 ${manifest.baseCommit})`)
