#!/usr/bin/env node
/**
 * doctor.mjs — 보안 관제 키트 설치 점검기 (읽기 전용 — 호스트의 어떤 파일도 고치지 않는다)
 *
 *   node doctor.mjs <대상-프로젝트-루트> [--strict]
 *
 * 설치 뒤 "연결이 빠진 곳"을 찾아 알려준다. 결과는 세 가지다.
 *   ✅ 통과   ⚠ 확인 필요(동작은 하지만 기능 일부가 꺼져 있거나 사람이 판단할 것)   ❌ 실패(이대로면 빌드·동작이 안 됨)
 * 종료 코드: ❌ 가 하나라도 있으면 1. --strict 는 ⚠ 도 1 로 친다(배포 전 마지막 점검용).
 * 환경변수는 "이름이 있는지"만 본다 — 값은 읽어서 출력하지 않는다.
 * DB 는 보지 않는다(접속 정보가 없다) — DB 는 sql-tools/verify.sql 을 실행해 확인한다.
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const KIT_DIR = path.dirname(fileURLToPath(import.meta.url))
const manifest = JSON.parse(fs.readFileSync(path.join(KIT_DIR, 'manifest.json'), 'utf-8'))
const args = process.argv.slice(2)
const target = args.find((a) => !a.startsWith('--'))
const strict = args.includes('--strict')
if (!target) { console.log('사용법: node doctor.mjs <대상-프로젝트-루트> [--strict]'); process.exit(1) }
const root = path.resolve(target)
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex')
const has = (rel) => fs.existsSync(path.join(root, rel))
const text = (rel) => (has(rel) ? fs.readFileSync(path.join(root, rel), 'utf-8') : '')
/** 주석을 뺀 코드 — 주석 속 예시(import·환경변수 이름)를 실제 사용으로 잘못 읽지 않기 위해 */
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/(^|\s)\/\/.*$/, '$1')).join('\n')

let fails = 0, warns = 0
const ok = (m) => console.log(`✅ ${m}`)
const warn = (m, fix) => { warns++; console.log(`⚠  ${m}${fix ? `\n     → ${fix}` : ''}`) }
const fail = (m, fix) => { fails++; console.log(`❌ ${m}${fix ? `\n     → ${fix}` : ''}`) }
const head = (t) => console.log(`\n[${t}]`)

// 1. 설치 기록 ------------------------------------------------------------------------------------------------------
head('1. 설치 기록')
const recordPath = path.join(root, '.guard-kit.json')
if (!fs.existsSync(recordPath)) {
  fail('.guard-kit.json 이 없습니다 — 설치기를 거치지 않았습니다.', 'node install.mjs <대상> 을 먼저 실행')
  console.log(`\n결과: 실패 ${fails} · 확인 필요 ${warns}`)
  process.exit(1)
}
const record = JSON.parse(fs.readFileSync(recordPath, 'utf-8'))
const installed = Object.keys(record.installed ?? {})
if (record.version === manifest.version) ok(`키트 ${record.version} · 어댑터 ${record.adapter ?? 'host'} · 기록된 파일 ${installed.length}개`)
else warn(`설치된 버전(${record.version})이 이 키트(${manifest.version})와 다릅니다.`, '설치기를 다시 실행하면 손대지 않은 파일만 새 버전으로 올라갑니다')
const missing = installed.filter((rel) => !has(rel))
if (missing.length) fail(`설치했던 파일이 없습니다: ${missing.join(', ')}`, '설치기를 다시 실행')
const modified = installed.filter((rel) => has(rel) && sha(fs.readFileSync(path.join(root, rel))) !== record.installed[rel])
// alert.ts 는 문자 문구의 상호를 호스트가 바꾸는 유일한 코어 파일이라 "직접 고침" 경고에서 뺀다(7번에서 따로 본다)
const coreModified = modified.filter((rel) => rel !== 'src/lib/server/guard/alert.ts' && manifest.files.some((f) => f.path === rel && f.group === 'core'))
if (coreModified.length) warn(`코어 파일을 직접 고쳤습니다: ${coreModified.join(', ')}`, '코어는 고치지 않는 것이 원칙입니다(업그레이드 때 건너뛰게 됩니다). 바꿀 것은 instance.ts 에서 주입')
const core = manifest.files.filter((f) => f.group === 'core').map((f) => f.path)
const coreMissing = core.filter((rel) => !has(rel))
if (coreMissing.length) fail(`코어 파일 누락: ${coreMissing.join(', ')}`, '설치기를 다시 실행')
else ok(`코어 ${core.length}개 파일 있음`)

// 2. 불러오는 모듈이 호스트에 있는가 ---------------------------------------------------------------------------------
head('2. 호스트 모듈 연결')
const IMPORT_RE = /(?:from\s+|import\s*\(\s*)['"](\$lib\/[^'"]+)['"]/g
const resolvesLib = (spec) => {
  const base = path.join(root, 'src/lib', spec.slice('$lib/'.length))
  return ['', '.ts', '.js', '.svelte', '.svelte.ts', '/index.ts', '/index.js'].some((ext) => fs.existsSync(base + ext) && fs.statSync(base + ext).isFile())
}
let unresolved = 0
for (const rel of installed.filter((r) => /\.(ts|svelte)$/.test(r) && has(r))) {
  const src = code(text(rel))
  for (const m of src.matchAll(IMPORT_RE)) {
    if (!resolvesLib(m[1])) {
      unresolved++
      const isTest = rel.includes('__tests__')
      ;(isTest ? warn : fail)(`${rel} 가 호스트에 없는 모듈을 불러옵니다: ${m[1]}`, 'HOST_TODO.md 의 해당 항목대로 호스트 모듈로 교체(또는 그 그룹을 설치에서 제외)')
    }
  }
}
if (unresolved === 0) ok('설치한 파일의 $lib 불러오기가 모두 호스트에 있습니다')

// 3. 어댑터 --------------------------------------------------------------------------------------------------------
head('3. 어댑터(instance.ts)')
const ADAPTER = 'src/lib/server/guard/instance.ts'
const adapterSrc = text(ADAPTER)
if (!adapterSrc) fail(`${ADAPTER} 가 없습니다.`, '설치기를 다시 실행')
else {
  for (const name of ['guard', 'guardAlerter', 'getGuardAdmin']) {
    if (new RegExp(`export\\s+(?:const|function|async function)\\s+${name}\\b`).test(adapterSrc)) continue
    fail(`${ADAPTER} 가 ${name} 를 내보내지 않습니다.`, '코어·크론·대시보드가 이 이름으로 불러옵니다')
  }
  const todos = [...adapterSrc.matchAll(/GUARD_KIT_TODO\((\d)\)/g)].map((m) => m[1])
  const left = [...new Set(todos)].sort()
  const label = { 1: '보호할 관리자 접속지', 2: '푸시 발송', 3: '문자 발송', 4: '환경변수 이름' }
  if (left.length === 0) ok('GUARD_KIT_TODO 표시가 남아 있지 않습니다')
  else warn(`채우지 않은 접점: ${left.map((n) => `(${n}) ${label[n] ?? ''}`).join(' · ')}`, '탐지·차단·횟수 제한은 이대로도 동작합니다. 긴급 경보를 받으려면 (2)(3)을 채우고, 끝나면 표시를 지웁니다')
  if (/return new Set<string>\(\)\s*\/\/ 미연결/.test(adapterSrc) && /return false\s*\/\/ GUARD_KIT_TODO\(3\)/.test(adapterSrc)) warn('푸시·문자가 모두 미연결입니다 — 공격이 탐지돼도 아무에게도 알림이 가지 않습니다(기록·차단은 됩니다).')
}

// 4. hooks ---------------------------------------------------------------------------------------------------------
head('4. hooks 연결')
const hooksFile = ['src/hooks.server.ts', 'src/hooks.server.js', 'src/hooks.server/index.ts'].find(has)
if (!hooksFile) fail('src/hooks.server.ts 가 없습니다 — 요청 검사가 연결되지 않았습니다.', "INTEGRATION_GUIDE §5: export const handle = sequence(guardHandle, …)")
else {
  const src = text(hooksFile)
  if (/guardHandle/.test(src) || /guard\.check\s*\(/.test(src)) {
    ok(`${hooksFile} 에 요청 검사가 연결돼 있습니다`)
    const seq = /sequence\s*\(\s*([A-Za-z0-9_]+)/.exec(src)
    if (/guardHandle/.test(src) && seq && seq[1] !== 'guardHandle') warn(`sequence 의 첫 번째가 guardHandle 이 아닙니다(${seq[1]}).`, '차단된 접속지가 세션·DB 작업을 거치지 않도록 맨 앞에 둡니다')
  } else fail(`${hooksFile} 에 guardHandle(또는 guard.check)이 없습니다 — 탐지·차단이 전혀 동작하지 않습니다.`, 'INTEGRATION_GUIDE §5')
}

// 5. 크론 ----------------------------------------------------------------------------------------------------------
head('5. 정리 크론')
const CRON_PATH = '/api/cron/security-cleanup'
if (!has('src/routes/api/cron/security-cleanup/+server.ts')) warn('정리 크론 라우트가 없습니다(api 그룹 제외 설치).', '탐지 기록이 계속 쌓입니다 — security_events_cleanup 을 다른 방법(pg_cron 등)으로 매일 호출')
else {
  const cfg = ['vercel.json', 'vercel.ts'].map(text).join('\n')
  if (cfg.includes(CRON_PATH)) ok(`${CRON_PATH} 가 배포 설정에 등록돼 있습니다`)
  else warn(`${CRON_PATH} 가 vercel.json(또는 vercel.ts)에 없습니다.`, 'crons 에 { "path": "/api/cron/security-cleanup", "schedule": "40 2 * * *" } 추가(UTC 기준 — 한국 시각 11:40)')
}

{
  const LEARN_PATH = '/api/cron/security-learn'
  if (!has('src/routes/api/cron/security-learn/+server.ts')) warn('학습 크론 라우트가 없습니다(api 그룹 제외 설치).', '방문 요약·학습 요약이 보관 기간 뒤에도 남고 탐지 기록 학습이 돌지 않습니다 — 쓰지 않으려면 security_learning_settings 의 수집·학습 스위치를 끄세요')
  else if (['vercel.json', 'vercel.ts'].map(text).join('\n').includes(LEARN_PATH)) ok(`${LEARN_PATH} 가 배포 설정에 등록돼 있습니다`)
  else warn(`${LEARN_PATH} 가 vercel.json(또는 vercel.ts)에 없습니다.`, 'crons 에 { "path": "/api/cron/security-learn", "schedule": "20 18 * * *" } 추가(UTC 기준 — 한국 시각 03:20)')
  // 함정 주소 — 정상 방문자·규칙을 지키는 검색 로봇이 걸리지 않게 robots.txt 에 접근 금지로 적는다
  const robots = text('static/robots.txt')
  // 끝에 '/' 없이 적은 줄만 인정한다 — '/' 를 붙이면 주소 자체는 금지되지 않는다
  const robotsHas = (p) => robots.split(/\r?\n/).some((l) => l.trim() === `Disallow: ${p}`)
  const decoySrc = text('src/lib/server/guard/decoy.ts')
  const decoys = [...(decoySrc.match(/DEFAULT_DECOY_PATHS[^\n]*=\s*\[([^\]]*)\]/)?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1])
  for (const p of decoys) {
    if (has(`src/routes${p}`) || has(`static${p}`)) fail(`함정 주소 ${p} 로 실제 화면·파일이 있습니다 — 그 주소에 온 방문자가 즉시 차단됩니다.`, 'instance.ts 의 createGuard 에 decoyPaths 로 다른 주소를 주거나 화면 주소를 바꾸세요(HOST_TODO §6)')
    else if (!robotsHas(p)) warn(`static/robots.txt 에 "Disallow: ${p}" 가 없습니다.`, '규칙을 지키는 검색 로봇이 함정에 걸리지 않게 User-agent: * 묶음에 추가(HOST_TODO §6)')
  }
  if (decoys.length > 0 && decoys.every((p) => !has(`src/routes${p}`) && robotsHas(p))) ok(`함정 주소 ${decoys.length}개가 실제 화면과 겹치지 않고 robots.txt 에 적혀 있습니다`)
}

// 6. 환경변수 이름 ---------------------------------------------------------------------------------------------------
head('6. 환경변수(이름만 확인)')
const envFiles = ['.env', '.env.local', '.env.example', '.env.development', '.env.production'].filter(has)
const envNames = new Set(envFiles.flatMap((f) => text(f).split('\n').map((l) => /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=/.exec(l)?.[1]).filter(Boolean)))
const usedInAdapter = [...new Set([...code(adapterSrc).matchAll(/\b(?:env|publicEnv)\.([A-Z0-9_]+)/g)].map((m) => m[1]))]
if (envFiles.length === 0) warn('.env 파일을 찾지 못했습니다 — 환경변수는 배포 환경(Vercel 등)에서 직접 확인하세요.', `필요한 이름: ${[...usedInAdapter, 'CRON_SECRET'].join(', ')}`)
else {
  const required = usedInAdapter.filter((n) => /SERVICE_ROLE|SUPABASE_URL/.test(n))
  const urlNames = required.filter((n) => /SUPABASE_URL/.test(n))
  const keyNames = required.filter((n) => /SERVICE_ROLE/.test(n))
  if (urlNames.length && !urlNames.some((n) => envNames.has(n))) fail(`Supabase 주소 환경변수가 없습니다(${urlNames.join(' 또는 ')}).`, '없으면 보안 관제가 조용히 꺼집니다')
  if (keyNames.length && !keyNames.some((n) => envNames.has(n))) fail(`service_role 키 환경변수가 없습니다(${keyNames.join(' 또는 ')}).`, '없으면 보안 관제가 조용히 꺼집니다(요청은 모두 통과)')
  if (!(urlNames.length && !urlNames.some((n) => envNames.has(n))) && !(keyNames.length && !keyNames.some((n) => envNames.has(n)))) ok(`필수 환경변수 이름 확인(${envFiles.join(', ')})`)
  if (has('src/routes/api/cron/security-cleanup/+server.ts') && !envNames.has('CRON_SECRET')) warn('CRON_SECRET 이 로컬 .env 에 없습니다.', '배포 환경에 있으면 됩니다 — 없으면 정리 크론이 401 을 돌려줍니다')
  const optional = usedInAdapter.filter((n) => !/SERVICE_ROLE|SUPABASE_URL/.test(n) && !envNames.has(n))
  if (optional.length) console.log(`   (선택) 설정되지 않은 이름: ${optional.join(', ')}`)
}
if (/\$env\/static\/public/.test(code(adapterSrc)) && /SERVICE_ROLE/.test(code(adapterSrc))) fail('instance.ts 가 $env/static/public 을 쓰면서 service_role 을 다룹니다.', 'service_role 키는 반드시 $env/dynamic/private(또는 static/private)에서만 읽습니다')

// 7. 문구·상호 -------------------------------------------------------------------------------------------------------
head('7. 문구')
const alertSrc = text('src/lib/server/guard/alert.ts')
if (alertSrc.includes('[크레이지샷]')) warn('문자 고정 문구에 원본 상호 "[크레이지샷]"이 그대로 있습니다(alert.ts ALERT_SMS_TEXT·GUARD_DOWN_NOTICE).', '수신자를 연결하기 전에 호스트 상호로 바꿉니다 — 코어 중 호스트가 고치는 곳은 이 문구뿐입니다(90바이트 이하 유지). 고친 뒤에는 업그레이드 때 이 파일이 건너뛰어지므로 키트 쪽 변경을 손으로 합칩니다')
else ok('문자 문구의 상호가 바뀌어 있습니다')

// 8. 라우트 연결(권고) ------------------------------------------------------------------------------------------------
head('8. 라우트 연결(권고)')
const walk = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((x) => (x.isDirectory() ? (x.name === 'node_modules' || x.name.startsWith('.') ? [] : walk(path.join(dir, x.name))) : [path.join(dir, x.name)])) : [])
const routeFiles = walk(path.join(root, 'src/routes')).filter((f) => /\.(ts|js)$/.test(f))
const uses = (re) => routeFiles.filter((f) => re.test(fs.readFileSync(f, 'utf-8'))).map((f) => path.relative(root, f))
const login = uses(/reportLoginFailure|category:\s*'login_attack'/)
const chat = uses(/inspectChatMessage|scorePromptInjection/)
const rate = uses(/allowRequest|takeRates?\s*\(/).filter((f) => !f.includes('cron/security-cleanup'))
login.length ? ok(`로그인 실패 보고 연결: ${login.length}곳`) : warn('로그인 실패 보고가 연결된 라우트가 없습니다.', '로그인 대입 공격을 탐지하려면 INTEGRATION_GUIDE §6-1')
chat.length ? ok(`AI 채팅 검사 연결: ${chat.length}곳`) : console.log('   (해당 시) AI 채팅 기능이 있으면 INTEGRATION_GUIDE §6-2 — 없으면 무시')
rate.length ? ok(`횟수 제한 연결: ${rate.length}곳`) : warn('횟수 제한이 연결된 라우트가 없습니다.', '인증번호 발송·가입 여부 확인·비밀번호 재설정 같은 비용·정보 노출 지점에 INTEGRATION_GUIDE §6-3')

console.log(`\n결과: 실패 ${fails} · 확인 필요 ${warns}${fails === 0 && warns === 0 ? ' — 모두 통과' : ''}`)
console.log('DB 는 sql-tools/verify.sql 을 실행해 따로 확인하세요(모든 행이 ok=true 여야 합니다).')
process.exit(fails > 0 || (strict && warns > 0) ? 1 : 0)
