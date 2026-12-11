#!/usr/bin/env node
/**
 * install.mjs — 보안 관제 키트 설치기 (외부 SvelteKit 5 프로젝트로 복사)
 *
 *   node install.mjs <대상-프로젝트-루트> [옵션]
 *
 *   --dry            실제로 쓰지 않고 무엇이 어떻게 될지만 보여준다(먼저 실행해 볼 것)
 *   --with-cms       CMS 대시보드(선택 그룹 cms)도 설치 — 호스트에 CmsKpiGrid·csToast·requireTrueSuperadmin 등이 있어야 한다(HOST_TODO 참고)
 *   --without=a,b    설치에서 뺄 그룹 (api·tests 중. core·adapter 는 뺄 수 없음)
 *   --force          내용이 다른 기존 파일도 덮어쓴다(기본은 건너뛰고 목록만 알려준다)
 *   --uninstall      이 키트가 설치한 파일을 제거한다(설치 후 내용을 고친 파일은 남긴다)
 *
 * 안전 장치: 기존 파일을 기본으로 덮어쓰지 않는다 / 설치 내역을 <대상>/.guard-kit.json 에 기록한다 / 의존 패키지·DB 는 설치하지 않는다(sql/ 을 직접 적용).
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const KIT_DIR = path.dirname(fileURLToPath(import.meta.url))
const FILES = path.join(KIT_DIR, 'files')
const manifest = JSON.parse(fs.readFileSync(path.join(KIT_DIR, 'manifest.json'), 'utf-8'))
const RECORD = '.guard-kit.json'
const args = process.argv.slice(2)
const flag = (n) => args.includes(n)
const target = args.find((a) => !a.startsWith('--'))
const dry = flag('--dry')
const force = flag('--force')
const uninstall = flag('--uninstall')
const withCms = flag('--with-cms')
const without = (args.find((a) => a.startsWith('--without=')) ?? '').replace('--without=', '').split(',').filter(Boolean)
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex')
const log = (...m) => console.log(...m)

if (!target) {
  log('사용법: node install.mjs <대상-프로젝트-루트> [--dry] [--with-cms] [--without=tests,api] [--force] [--uninstall]')
  process.exit(1)
}
const root = path.resolve(target)
if (!fs.existsSync(path.join(root, 'package.json'))) { console.error(`[중단] ${root} 에 package.json 이 없습니다.`); process.exit(1) }
if (root === path.resolve(KIT_DIR, '..', '..')) { console.error('[중단] 키트가 들어 있는 원본 프로젝트에는 설치할 수 없습니다.'); process.exit(1) }
for (const g of without) if (g === 'core' || g === 'adapter') { console.error(`[중단] ${g} 그룹은 뺄 수 없습니다.`); process.exit(1) }

const recordPath = path.join(root, RECORD)
const record = fs.existsSync(recordPath) ? JSON.parse(fs.readFileSync(recordPath, 'utf-8')) : { installed: {} }

if (uninstall) {
  let removed = 0
  for (const [rel, h] of Object.entries(record.installed)) {
    const f = path.join(root, rel)
    if (!fs.existsSync(f)) continue
    if (sha(fs.readFileSync(f)) !== h) { log(`보존   ${rel} (설치 후 수정됨)`); continue }
    log(`${dry ? '제거예정' : '제거'}   ${rel}`)
    if (!dry) fs.rmSync(f)
    removed++
  }
  if (!dry) fs.rmSync(recordPath, { force: true })
  log(`${removed}개 파일 ${dry ? '제거 예정' : '제거'}.`)
  process.exit(0)
}

const wanted = manifest.files.filter((f) => f.target === 'files' && (f.group !== 'cms' || withCms) && !without.includes(f.group))
let wrote = 0, same = 0
const skipped = []
for (const f of wanted) {
  const src = fs.readFileSync(path.join(FILES, f.path))
  const dst = path.join(root, f.path)
  if (fs.existsSync(dst)) {
    if (sha(fs.readFileSync(dst)) === f.sha256) { same++; record.installed[f.path] = f.sha256; continue }
    if (!force) { skipped.push(f.path); continue }
  }
  log(`${dry ? '복사예정' : '복사'}   ${f.path}`)
  if (!dry) { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.writeFileSync(dst, src); record.installed[f.path] = f.sha256 }
  wrote++
}
if (!dry) fs.writeFileSync(recordPath, JSON.stringify({ kit: manifest.kit, version: manifest.version, installed: record.installed }, null, 2) + '\n')
log(`\n${wrote}개 ${dry ? '복사 예정' : '복사'} · ${same}개 이미 같음 · ${skipped.length}개 충돌로 건너뜀`)
for (const s of skipped) log(`  건너뜀(다른 내용이 이미 있음): ${s}  → 필요하면 --force`)

const deps = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8'))
const have = { ...deps.dependencies, ...deps.devDependencies }
for (const need of ['@supabase/supabase-js', '@sveltejs/kit']) if (!have[need]) log(`⚠ 의존 패키지 없음: ${need} — 직접 설치하세요.`)
log('\n다음 순서: ① sql/001_security_guard.sql → sql/002_security_alert.sql 을 DB 에 적용(스테이징 먼저) ② files/src/lib/server/guard/instance.ts 의 호스트 접점 수정 ③ INSTALL.md 의 hooks·로그인·채팅 연결 코드 반영 ④ HOST_TODO.md 확인')
