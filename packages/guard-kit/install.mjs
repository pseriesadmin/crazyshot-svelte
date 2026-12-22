#!/usr/bin/env node
/**
 * install.mjs — 보안 관제 키트 설치기 (외부 SvelteKit 2 + Svelte 5 프로젝트로 복사)
 *
 *   node install.mjs <대상-프로젝트-루트> [옵션]
 *
 *   --dry               실제로 쓰지 않고 무엇이 어떻게 될지만 보여준다(먼저 실행해 볼 것)
 *   --with-cms          CMS 대시보드(선택 그룹 cms)도 설치 — 호스트의 관리자 권한·감사 기록·UI 컴포넌트에 맞게 고쳐야 한다(HOST_TODO 참고)
 *   --with-secrets      인증번호·일회용 링크 해시 보조(src/lib/server/secretHash.ts)도 설치
 *   --adapter=origin    호스트 중립 어댑터 대신 원본(크레이지샷) 어댑터를 instance.ts 로 설치(원본과 같은 호스트 모듈이 있을 때만)
 *   --without=a,b       설치에서 뺄 그룹 (api·tests·host-tests 중. core·host 는 뺄 수 없음)
 *   --force             설치 후 손댄 파일·내용이 다른 기존 파일도 덮어쓴다(기본은 건너뛰고 목록만 알려준다)
 *   --uninstall         이 키트가 설치한 파일을 제거한다(설치 후 내용을 고친 파일은 남긴다)
 *
 * 설치되는 것(기본): core(코어 10개) · host(중립 어댑터 instance.ts + hooks 핸들 + 연결 헬퍼 + 백그라운드 실행) · api(정리 크론) · tests · host-tests
 * 안전 장치:
 *   · 기존 파일을 기본으로 덮어쓰지 않는다. 단, 이 키트가 예전에 설치했고 그 뒤 손대지 않은 파일은 새 버전으로 올린다(업그레이드).
 *   · 설치 내역을 <대상>/.guard-kit.json 에 기록한다(경로 → 설치 당시 sha256).
 *   · 의존 패키지·DB 는 설치하지 않는다(sql/ 을 직접 적용).
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const KIT_DIR = path.dirname(fileURLToPath(import.meta.url))
const manifest = JSON.parse(fs.readFileSync(path.join(KIT_DIR, 'manifest.json'), 'utf-8'))
const RECORD = '.guard-kit.json'
const ADAPTER_PATH = 'src/lib/server/guard/instance.ts'
const args = process.argv.slice(2)
const flag = (n) => args.includes(n)
const opt = (n) => (args.find((a) => a.startsWith(`${n}=`)) ?? '').slice(n.length + 1)
const target = args.find((a) => !a.startsWith('--'))
const dry = flag('--dry')
const force = flag('--force')
const uninstall = flag('--uninstall')
const withCms = flag('--with-cms')
const withSecrets = flag('--with-secrets')
const adapter = opt('--adapter') || 'host'
const without = opt('--without').split(',').filter(Boolean)
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex')
const log = (...m) => console.log(...m)

if (!target) {
  log('사용법: node install.mjs <대상-프로젝트-루트> [--dry] [--with-cms] [--with-secrets] [--adapter=origin] [--without=tests,api,host-tests] [--force] [--uninstall]')
  process.exit(1)
}
const root = path.resolve(target)
if (!fs.existsSync(path.join(root, 'package.json'))) { console.error(`[중단] ${root} 에 package.json 이 없습니다.`); process.exit(1) }
if (root === path.resolve(KIT_DIR, '..', '..')) { console.error('[중단] 키트가 들어 있는 원본 프로젝트에는 설치할 수 없습니다.'); process.exit(1) }
if (adapter !== 'host' && adapter !== 'origin') { console.error('[중단] --adapter 는 host(기본) 또는 origin 입니다.'); process.exit(1) }
for (const g of without) if (g === 'core' || g === 'host') { console.error(`[중단] ${g} 그룹은 뺄 수 없습니다.`); process.exit(1) }

const recordPath = path.join(root, RECORD)
const record = fs.existsSync(recordPath) ? JSON.parse(fs.readFileSync(recordPath, 'utf-8')) : { installed: {} }
record.installed ??= {}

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

/** 설치 대상 고르기 — instance.ts 는 어댑터 선택에 따라 templates(중립) 또는 files(원본) 한쪽만 */
const wanted = manifest.files.filter((f) => {
  if (f.target === 'sql') return false
  if (without.includes(f.group)) return false
  if (f.group === 'cms') return withCms
  if (f.group === 'secrets') return withSecrets
  if (f.group === 'origin-adapter') return adapter === 'origin'
  if (f.target === 'templates' && f.path === ADAPTER_PATH) return adapter === 'host'
  return true
})

let wrote = 0, same = 0, upgraded = 0
const skipped = []
for (const f of wanted) {
  const src = fs.readFileSync(path.join(KIT_DIR, f.target, f.path))
  const dst = path.join(root, f.path)
  if (fs.existsSync(dst)) {
    const cur = sha(fs.readFileSync(dst))
    if (cur === f.sha256) { same++; record.installed[f.path] = f.sha256; continue }
    const untouched = record.installed[f.path] === cur // 이 키트가 설치했고 그 뒤 손대지 않음 → 새 버전으로 올려도 안전
    if (!untouched && !force) { skipped.push(f.path); continue }
    if (untouched) upgraded++
  }
  log(`${dry ? '복사예정' : '복사'}   ${f.path}${f.target === 'templates' ? '   (호스트 연결 틀)' : ''}`)
  if (!dry) { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.writeFileSync(dst, src); record.installed[f.path] = f.sha256 }
  wrote++
}
if (!dry) fs.writeFileSync(recordPath, JSON.stringify({ kit: manifest.kit, version: manifest.version, adapter, installed: record.installed }, null, 2) + '\n')
log(`\n${wrote}개 ${dry ? '복사 예정' : '복사'}(그중 업그레이드 ${upgraded}개) · ${same}개 이미 같음 · ${skipped.length}개 건너뜀`)
for (const s of skipped) log(`  건너뜀(직접 고친 파일이거나 다른 내용이 이미 있음): ${s}  → 키트 쪽 변경을 손으로 합치거나 --force`)

const deps = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8'))
const have = { ...deps.dependencies, ...deps.devDependencies }
for (const need of ['@supabase/supabase-js', '@sveltejs/kit']) if (!have[need]) log(`⚠ 의존 패키지 없음: ${need} — 직접 설치하세요.`)

const relKit = path.relative(process.cwd(), KIT_DIR) || '.'
const doctorPath = path.join(relKit.startsWith('..' + path.sep + '..' + path.sep + '..') ? KIT_DIR : relKit, 'doctor.mjs')
log(`
다음 순서 (자세한 절차: docs/INTEGRATION_GUIDE.md)
  ① DB: sql/001 → 002 → 003 → 004 → 005 → 006 을 스테이징에 먼저 적용 → sql-tools/verify.sql 로 권한 확인 → 운영
  ② 수신자: sql-tools/recipients.example.sql 을 호스트 관리자 표에 맞게 고쳐 적용(안 하면 경보 수신자 0명)
  ③ 어댑터: ${ADAPTER_PATH} 의 GUARD_KIT_TODO 4곳
  ④ hooks: src/hooks.server.ts 에 guardHandle 을 맨 앞에 연결(sequence)
  ⑤ 라우트: 로그인 실패·AI 채팅·인증번호 발송에 integrations.ts 헬퍼 연결
  ⑥ 크론: vercel.json 에 /api/cron/security-cleanup · /api/cron/security-learn 등록 + CRON_SECRET
  ⑥-2 함정 주소: static/robots.txt 에 함정 주소 3개를 Disallow 로 추가(HOST_TODO §5)
  ⑦ 점검: node ${doctorPath} ${path.relative(process.cwd(), root) || '.'}`)
