// guard/signatures.ts — 요청 한 건에서 공격·자동화 징후를 찾는 순수 함수 (호스트 의존 없음)
// 원칙: 정상 고객이 거의 하지 않는 행동만 점수를 높게 준다(오탐으로 고객이 막히는 것이 가장 큰 위험).
//  · 점수는 "누적"되고 같은 접속지의 최근 합계가 임계값을 넘을 때만 자동 차단 — 한 건으로 즉시 차단하지 않는다.
//  · 검색어에 흔한 작은따옴표·백틱 같은 문자 하나로는 걸리지 않게 패턴을 구조(여러 토큰)로 요구한다.
import type { Detection, RequestInfo } from './types'

/** 탐지에서 제외하는 경로 — 정적 자원·결제 웹훅·크론(서명·토큰으로 보호되는 서버 간 호출) */
const EXEMPT_PREFIXES = ['/_app/', '/favicon', '/robots.txt', '/sitemap', '/api/webhooks', '/api/cron/']

export const isExemptPrefix = (path: string): boolean => EXEMPT_PREFIXES.some((x) => path.toLowerCase().startsWith(x))

export function isExemptPath(path: string): boolean {
  const p = path.toLowerCase()
  return isExemptPrefix(p) || /\.(?:png|jpe?g|gif|webp|svg|ico|css|js|map|woff2?|ttf|mp4|webm)$/.test(p)
}

/** 검사할 최대 길이 — 실제 주소 상한(약 14KB)보다 넉넉하게 잡아, 앞을 채워 넣는 요청도 끝까지 본다 */
const MAX_SCAN = 16000
const MAX_UA = 1000

const utf8 = new TextDecoder('utf-8', { ignoreBOM: true })

/** 풀 수 있는 부분만 푼다(깨진 글자는 �) — 잘못된 % 하나 때문에 나머지까지 풀지 않은 채 검사하면 공격이 통째로 빠진다 */
function decodeOnce(v: string): string {
  return v.replace(/(?:%[0-9a-f]{2})+/gi, (run) =>
    utf8.decode(Uint8Array.from({ length: run.length / 3 }, (_, i) => parseInt(run.slice(i * 3 + 1, i * 3 + 3), 16))),
  )
}

function safeDecode(v: string): string {
  let out = v
  // 이중 인코딩 우회까지 3번 정도만 풀어 본다
  for (let i = 0; i < 3; i++) {
    const next = decodeOnce(out)
    if (next === out) break
    out = next
  }
  return out
}

export function normalizePathForMatch(path: string): string {
  return safeDecode(path).replace(/\\/g, '/').replace(/\/{2,}/g, '/').toLowerCase()
}

/** DB 가 거절하는 글자(제어문자·반쪽 이모지)와 화면에서 글자 순서를 뒤바꾸는 보이지 않는 글자를 뺀다 — 앞의 것이 섞이면 기록·점수·차단이 통째로 빠진다 */
export function storableText(v: string): string {
  return v.replace(/[\p{Cc}\p{Cs}\p{Cf}]/gu, '')
}

const decodeForRecord = (v: string): string => storableText(safeDecode(v.replace(/\+/g, ' ')))

const SECRET_NAME = /token|code|secret|passw|pwd|key|auth|session|email|phone|mobile|username|full_?name|address|birth|signature|otp|jwt|invite|recover/i
const SECRET_NAME_EXACT = new Set(['name', 'nm', 'tel', 'hp', 'pass', 'pin', 'sig', 'addr', 'user'])
const isSecretName = (name: string): boolean => SECRET_NAME.test(name) || name.toLowerCase().split(/[^a-z0-9]+/).some((w) => SECRET_NAME_EXACT.has(w))

function maskPair(pair: string): string {
  const eq = pair.indexOf('=')
  return eq >= 0 && isSecretName(pair.slice(0, eq)) ? `${pair.slice(0, eq)}=***` : pair
}

/**
 * 기록용 쿼리 — 개인정보·인증값으로 보이는 부분은 가리고 500자까지만. 공격 징후가 있는 요청에만 남긴다.
 * 모든 요청이 지나는 길이라 먼저 2000자로 자르고, 항목별로 나눠 길이에 비례하는 시간만 쓴다.
 */
export function queryForRecord(search: string): string {
  return storableText(
    search.slice(0, 2000).replace(/^\?/, '').split('&').map((raw) => {
      const eq = raw.indexOf('=')
      const name = decodeForRecord(eq >= 0 ? raw.slice(0, eq) : raw)
      if (eq >= 0 && isSecretName(name)) return `${name}=***`
      // 값 안에 다른 주소가 들어 있으면 그 안의 항목도 같은 규칙으로 가린다
      return decodeForRecord(raw).split(/([?&])/).map(maskPair).join('')
    }).join('&')
      .replace(/^/, '?')
      .replace(/eyJ[\w.-]+/g, '***')
      .replace(/(\/(?:contracts?|issue-report)\/+)[^/?&\s]{16,}/gi, '$1***')
      .replace(/[^\s@=&?/]{1,64}@[^\s@=&?/]{1,100}\.[a-z]{2,20}/gi, '***')
      .replace(/(?:\+?82[-\s.]?|0)\d{1,2}[-\s.]?\d{3,4}[-\s.]?\d{4}/g, '***')
      .slice(0, 500),
  )
}

/** 주소 자체가 열람 권한인 링크(계약서·점검표) — 값 부분은 가리고 기록한다 */
const LINK_PATH = /^(\/+(?:api\/+)?(?:contracts?|issue-report)\/+)[^/]{16,}/i
export function pathForRecord(path: string): string {
  const decoded = safeDecode(path.slice(0, 2000))
  return LINK_PATH.test(decoded) ? decoded.replace(LINK_PATH, '$1***') : path
}

interface PathRule { signature: string; re: RegExp }

const PROBE_RULES: PathRule[] = [
  { signature: 'probe_env_file', re: /(?:^|\/)\.env(?:[._~-]|rc$|$|\/)/ },
  { signature: 'probe_git_dir', re: /(?:^|\/)\.(?:git|svn|hg)(?:\/|$)/ },
  { signature: 'probe_cloud_creds', re: /(?:^|\/)\.(?:aws|ssh|docker|kube|claude|vercel|supabase)(?:\/|$)|\/(?:id_rsa|credentials|\.git-credentials|\.netrc|service[-_]?account(?:key|[-_]key)?\.json)$|\.tfstate(?:\.backup)?$/ },
  // AI 개발 도구(편집기·명령줄 도우미·연결 설정)의 설정·로그인 정보 — 폴더 이름을 하나씩 적는다(/.well-known/ 은 정상 주소)
  { signature: 'probe_ai_tool_config', re: /(?:^|\/)\.(?:cursor|codex|gemini|continue|windsurf|openclaw|mcp|aider[\w.-]*)(?:\/|$)|(?:^|\/)\.config\/claude(?:\/|$)|\/(?:\.?mcp\.json|mcp_config\.json|claude\.json|\.credentials\.json)$|^\/(?:claude|agents)\.md$/ },
  // AI 서버·연결 창구가 열려 있는지 떠보는 주소 — 우리 주소(/api/chat/… 등)와 겹치지 않게 정확히 일치할 때만.
  // ⚠ 이 목록의 주소를 실제로 만들게 되면 여기서 먼저 뺀다(signatures.test.ts 가 /api/chat 을 지킨다)
  { signature: 'probe_ai_endpoint', re: /^\/(?:mcp|sse|v1\/(?:models|chat\/completions|messages)|api\/(?:tags|version|generate|chat))\/?$/ },
  { signature: 'probe_dev_server', re: /^\/(?:@id\/__vite-|@fs\/|_sw_rpc(?:\/|$))/ },
  { signature: 'probe_recon_marker', re: /zzz[-_]nonexistent|^\/swagger(?:[-./]|$)/ },
  { signature: 'probe_wordpress', re: /\/(?:wp-admin|wp-login|wp-content|wp-includes|xmlrpc\.php)/ },
  { signature: 'probe_db_admin', re: /\/(?:phpmyadmin|pma|adminer|myadmin)(?:\/|\.|$)/ },
  { signature: 'probe_php_script', re: /\.php\d?(?:$|\/)/ },
  { signature: 'probe_server_internal', re: /\/(?:actuator|server-status|server-info|cgi-bin|\.well-known\/security\.txt\.bak|console\/)(?:\/|$)/ },
  { signature: 'probe_backup_dump', re: /\.(?:sql|bak|old|orig|swp|tar|tar\.gz|zip|7z|rar)$/ },
  { signature: 'probe_config_file', re: /\/(?:config|settings|secrets?|credentials)\.(?:json|ya?ml|ini|xml|php|js)$|\/(?:web\.config|\.htaccess|\.htpasswd|composer\.json|package-lock\.json|\.npmrc|\.ds_store)$/ },
  { signature: 'probe_vendor_exploit', re: /\/(?:vendor\/phpunit|boaform|hnap1|solr\/admin|jenkins|manager\/html|owa\/auth)/ },
]

// 상품 검색어에도 나오는 낱말(cat·nc·sh·drop·sleep·javascript)은 뒤에 실제 명령 모양이 이어질 때만 잡는다 — 손님이 검색만으로 막히지 않게
const INJECTION_RULES: PathRule[] = [
  { signature: 'inj_sql_union', re: /\bunion\b[\s\S]{0,20}\bselect\b/i },
  { signature: 'inj_sql_schema', re: /\binformation_schema\b|\bpg_catalog\b|\bsqlite_master\b/i },
  { signature: 'inj_sql_tautology', re: /['"]\s*(?:or|and)\s+['"]?\d+['"]?\s*=\s*['"]?\d|\bor\s+1\s*=\s*1\b/i },
  { signature: 'inj_sql_stacked', re: /;\s*(?:(?:drop|truncate)\s+(?:table|database|schema|view|function|trigger|policy|index|user|role)|delete\s+from|insert\s+into|update\s+\w+\s+set)\b/i },
  { signature: 'inj_sql_time', re: /\b(?:pg_sleep|sleep|benchmark)\s*\(\s*\d+(?:\.\d+)?\s*[),]|waitfor\s+delay/i },
  { signature: 'inj_xss_script', re: /<\s*script\b|<\s*img(?:[^<>]+|[^>]{1,200})onerror|<\s*svg(?:[^<>]+|[^>]{1,200})onload|javascript:[^&가-힣]{0,80}[(=`]/i },
  { signature: 'inj_path_traversal', re: /\.\.\/|\.\.\\|\/etc\/(?:passwd|shadow)|\/proc\/self|c:\/windows\/system32/i },
  { signature: 'inj_ssrf_internal', re: /169\.254\.169\.254|metadata\.google\.internal|\b(?:file|gopher|dict|ldap|jar):\/\//i },
  { signature: 'inj_cmd_exec', re: /[;|&]\s*(?:cat|wget|curl|bash|sh|nc|powershell)\s+(?:-[a-z]|[~.]{0,2}\/[\w.]|\.\w|https?:|[\w.-]{1,80}\.[a-z]{2,}|\d{1,3}(?:\.\d{1,3}){3})|\$\(\s*(?:cat|curl|wget|id|whoami)\b/i },
  { signature: 'inj_log4shell', re: /\$\{\s*jndi\s*:/i },
  { signature: 'inj_oob_callback', re: /[\w-]\.oast\.(?:live|me|online|pro|fun|site|today)\b|[\w-]\.interact\.sh\b|\boastify\.com\b/ },
  // 서명 없는 로그인 토큰의 머리글(대소문자를 섞은 16가지 — 검사 문자열이 소문자라 소문자로 적는다, 정상 토큰 머리글과는 겹치지 않는다)
  { signature: 'inj_jwt_unsigned', re: /eyjhbgcioij[uo][bt][20]5[lf]/ },
  { signature: 'inj_recon_marker', re: /hexstrikexsstest|[?&]state=notvalidb64/ },
  { signature: 'inj_template', re: /\{\{\s*(?:constructor|__proto__|config|self)\b|\$\{\s*(?:7\s*\*\s*7|process\.)/i },
]

/** 공격 도구 — 이 UA 는 정상 고객이 쓰지 않는다 */
const SCANNER_UA = /\b(?:sqlmap|nikto|nuclei|nmap|masscan|zgrab|acunetix|wpscan|dirbuster|gobuster|feroxbuster|ffuf|wfuzz|burpsuite|havij|openvas|nessus|arachni|metasploit|hydra|medusa|commix|xsstrike|jaeles|projectdiscovery|httpx-toolkit|antifox|scopeweaver|cyberstrikeai|hexstrike|pentest-recon|norma\/\d)\b|\bartex(?:-[a-z]|\s*$)/i

/** AI 크롤러·AI 에이전트 — 관찰 기록만(점수 낮음) */
export const AI_AGENT_UA: Array<[string, RegExp]> = [
  ['ai_gptbot', /GPTBot|ChatGPT-User|OAI-SearchBot/i],
  ['ai_claudebot', /ClaudeBot|Claude-Web|anthropic-ai|Claude-User|Claude-Agent/i],
  ['ai_perplexity', /PerplexityBot|Perplexity-User/i],
  ['ai_commoncrawl', /CCBot/i],
  ['ai_bytespider', /Bytespider/i],
  ['ai_google_ext', /Google-Extended|GoogleOther|Gemini-Deep-Research/i],
  ['ai_meta', /Meta-ExternalAgent|FacebookBot.*AI/i],
  ['ai_amazon', /Amazonbot/i],
  ['ai_apple', /Applebot-Extended/i],
  ['ai_misc', /cohere-ai|Diffbot|ImagesiftBot|Timpibot|PetalBot|omgili|Kangaroo Bot|AI2Bot|Scrapy/i],
]

/** 자동화 클라이언트·헤드리스 브라우저 — API·관리자 경로에서만 기록 */
const AUTOMATION_UA: Array<[string, RegExp]> = [
  ['auto_headless', /HeadlessChrome|PhantomJS|Playwright|Puppeteer|Selenium|webdriver/i],
  ['auto_python', /python-requests|python-httpx|aiohttp|urllib|python\/\d/i],
  ['auto_http_lib', /Go-http-client|node-fetch|axios\/|okhttp|libwww-perl|Java\/\d|Apache-HttpClient|curl\/|wget\//i],
]

export function detectRequest(info: RequestInfo): Detection[] {
  const out: Detection[] = []
  // 그림·스크립트 파일처럼 보이는 주소는 건너뛰되, 뒤에 붙은 쿼리의 공격 문자열은 본다(파일 이름으로 꾸민 요청)
  const staticFile = isExemptPath(info.path)
  if (isExemptPrefix(info.path) || (staticFile && !info.search)) return out

  const rawPath = info.path.slice(0, MAX_SCAN)
  const rawSearch = info.search.slice(0, MAX_SCAN)
  const decodedPath = normalizePathForMatch(rawPath)
  const decodedSearch = safeDecode(rawSearch.replace(/\+/g, ' '))
  const isApiOrCms = decodedPath.startsWith('/api/') || decodedPath.startsWith('/cms')

  for (const r of staticFile ? [] : PROBE_RULES) {
    // 표준 확인 주소(/.well-known/)는 정상 앱·AI 도우미가 묻는 곳이라 AI 도구 설정 탐색으로 보지 않는다
    if (r.signature === 'probe_ai_tool_config' && decodedPath.startsWith('/.well-known/')) continue
    if (r.re.test(decodedPath)) {
      // 창구 주소는 정상 AI 도우미도 물어보므로 낮은 점수로 관찰한다
      const soft = r.signature === 'probe_ai_endpoint'
      out.push({ category: 'probe', signature: r.signature, severity: soft ? 1 : 2, score: soft ? 15 : 30 })
      break // 같은 요청에서 탐색 규칙은 가장 먼저 맞은 하나만
    }
  }

  const haystack = `${decodedPath}${decodedSearch.toLowerCase()}`
  const rawLower = `${rawPath}${rawSearch}`.toLowerCase()
  for (const r of INJECTION_RULES) {
    if (r.re.test(haystack) || (r.signature === 'inj_path_traversal' && /%2e%2e(?:%2f|%5c|\/)/.test(rawLower))) {
      out.push({ category: 'injection', signature: r.signature, severity: 3, score: 40 })
      break
    }
  }

  if (staticFile) return out

  const ua = (info.userAgent ?? '').slice(0, MAX_UA)
  if (SCANNER_UA.test(ua)) {
    out.push({ category: 'scanner', signature: 'scanner_tool_ua', severity: 3, score: 50 })
  } else {
    const ai = AI_AGENT_UA.find(([, re]) => re.test(ua))
    if (ai && out.some((d) => d.category === 'probe' && d.signature !== 'probe_ai_endpoint')) {
      // 진짜 AI 수집 로봇은 비밀 파일을 찾지 않는다 — 로봇 이름을 빌린 탐색으로 본다
      out.push({ category: 'scanner', signature: 'fake_ai_bot_probe', severity: 3, score: 50 })
    } else if (ai) {
      out.push({ category: 'ai_agent', signature: ai[0], severity: 1, score: 3 })
    } else if (isApiOrCms) {
      const auto = AUTOMATION_UA.find(([, re]) => re.test(ua))
      if (auto) out.push({ category: 'ai_agent', signature: auto[0], severity: 1, score: 5 })
      else if (ua.trim() === '') out.push({ category: 'scanner', signature: 'empty_user_agent', severity: 1, score: 10 })
    }
  }
  return out
}
