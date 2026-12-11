// guard/signatures.ts — 요청 한 건에서 공격·자동화 징후를 찾는 순수 함수 (호스트 의존 없음)
// 원칙: 정상 고객이 거의 하지 않는 행동만 점수를 높게 준다(오탐으로 고객이 막히는 것이 가장 큰 위험).
//  · 점수는 "누적"되고 같은 접속지의 최근 합계가 임계값을 넘을 때만 자동 차단 — 한 건으로 즉시 차단하지 않는다.
//  · 검색어에 흔한 작은따옴표·백틱 같은 문자 하나로는 걸리지 않게 패턴을 구조(여러 토큰)로 요구한다.
import type { Detection, RequestInfo } from './types'

/** 탐지에서 제외하는 경로 — 정적 자원·결제 웹훅·크론(서명·토큰으로 보호되는 서버 간 호출) */
const EXEMPT_PREFIXES = ['/_app/', '/favicon', '/robots.txt', '/sitemap', '/api/webhooks', '/api/cron/']

export function isExemptPath(path: string): boolean {
  const p = path.toLowerCase()
  return EXEMPT_PREFIXES.some((x) => p.startsWith(x)) || /\.(?:png|jpe?g|gif|webp|svg|ico|css|js|map|woff2?|ttf|mp4|webm)$/.test(p)
}

function safeDecode(v: string): string {
  let out = v
  // 이중 인코딩 우회까지 3번 정도만 풀어 본다
  for (let i = 0; i < 3; i++) {
    try {
      const next = decodeURIComponent(out)
      if (next === out) break
      out = next
    } catch {
      break
    }
  }
  return out
}

export function normalizePathForMatch(path: string): string {
  return safeDecode(path).replace(/\\/g, '/').replace(/\/{2,}/g, '/').toLowerCase()
}

interface PathRule { signature: string; re: RegExp }

const PROBE_RULES: PathRule[] = [
  { signature: 'probe_env_file', re: /(?:^|\/)\.env(?:\.|$|\/)/ },
  { signature: 'probe_git_dir', re: /(?:^|\/)\.(?:git|svn|hg)(?:\/|$)/ },
  { signature: 'probe_cloud_creds', re: /(?:^|\/)\.(?:aws|ssh|docker|kube)(?:\/|$)|\/(?:id_rsa|credentials)$/ },
  { signature: 'probe_wordpress', re: /\/(?:wp-admin|wp-login|wp-content|wp-includes|xmlrpc\.php)/ },
  { signature: 'probe_db_admin', re: /\/(?:phpmyadmin|pma|adminer|myadmin)(?:\/|\.|$)/ },
  { signature: 'probe_php_script', re: /\.php\d?(?:$|\/)/ },
  { signature: 'probe_server_internal', re: /\/(?:actuator|server-status|server-info|cgi-bin|\.well-known\/security\.txt\.bak|console\/)(?:\/|$)/ },
  { signature: 'probe_backup_dump', re: /\.(?:sql|bak|old|orig|swp|tar|tar\.gz|zip|7z|rar)$/ },
  { signature: 'probe_config_file', re: /\/(?:config|settings|secrets?|credentials)\.(?:json|ya?ml|ini|xml|php|js)$|\/(?:web\.config|\.htaccess|\.htpasswd|composer\.json|package-lock\.json|\.npmrc|\.ds_store)$/ },
  { signature: 'probe_vendor_exploit', re: /\/(?:vendor\/phpunit|boaform|hnap1|solr\/admin|jenkins|manager\/html|owa\/auth)/ },
]

const INJECTION_RULES: PathRule[] = [
  { signature: 'inj_sql_union', re: /\bunion\b[\s\S]{0,20}\bselect\b/i },
  { signature: 'inj_sql_schema', re: /\binformation_schema\b|\bpg_catalog\b|\bsqlite_master\b/i },
  { signature: 'inj_sql_tautology', re: /['"]\s*(?:or|and)\s+['"]?\d+['"]?\s*=\s*['"]?\d|\bor\s+1\s*=\s*1\b/i },
  { signature: 'inj_sql_stacked', re: /;\s*(?:drop|truncate|delete\s+from|insert\s+into|update\s+\w+\s+set)\b/i },
  { signature: 'inj_sql_time', re: /\b(?:pg_sleep|sleep|benchmark)\s*\(\s*\d|waitfor\s+delay/i },
  { signature: 'inj_xss_script', re: /<\s*script\b|<\s*img[^>]+onerror|<\s*svg[^>]+onload|javascript\s*:/i },
  { signature: 'inj_path_traversal', re: /\.\.\/|\.\.\\|\/etc\/(?:passwd|shadow)|\/proc\/self|c:\/windows\/system32/i },
  { signature: 'inj_ssrf_internal', re: /169\.254\.169\.254|metadata\.google\.internal|\b(?:file|gopher|dict|ldap|jar):\/\//i },
  { signature: 'inj_cmd_exec', re: /[;|&]\s*(?:cat|wget|curl|bash|sh|nc|powershell)\b\s+\S|\$\(\s*(?:cat|curl|wget|id|whoami)\b/i },
  { signature: 'inj_log4shell', re: /\$\{\s*jndi\s*:/i },
  { signature: 'inj_template', re: /\{\{\s*(?:constructor|__proto__|config|self)\b|\$\{\s*(?:7\s*\*\s*7|process\.)/i },
]

/** 공격 도구 — 이 UA 는 정상 고객이 쓰지 않는다 */
const SCANNER_UA = /\b(?:sqlmap|nikto|nuclei|nmap|masscan|zgrab|acunetix|wpscan|dirbuster|gobuster|feroxbuster|ffuf|wfuzz|burpsuite|havij|openvas|nessus|arachni|metasploit|hydra|medusa|commix|xsstrike|jaeles|projectdiscovery|httpx-toolkit)\b/i

/** AI 크롤러·AI 에이전트 — 관찰 기록만(점수 낮음) */
const AI_AGENT_UA: Array<[string, RegExp]> = [
  ['ai_gptbot', /GPTBot|ChatGPT-User|OAI-SearchBot/i],
  ['ai_claudebot', /ClaudeBot|Claude-Web|anthropic-ai|Claude-User/i],
  ['ai_perplexity', /PerplexityBot|Perplexity-User/i],
  ['ai_commoncrawl', /CCBot/i],
  ['ai_bytespider', /Bytespider/i],
  ['ai_google_ext', /Google-Extended|GoogleOther/i],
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
  if (isExemptPath(info.path)) return out

  const decodedPath = normalizePathForMatch(info.path)
  const decodedSearch = safeDecode(info.search).slice(0, 2000)
  const isApiOrCms = decodedPath.startsWith('/api/') || decodedPath.startsWith('/cms')

  for (const r of PROBE_RULES) {
    if (r.re.test(decodedPath)) {
      out.push({ category: 'probe', signature: r.signature, severity: 2, score: 30 })
      break // 같은 요청에서 탐색 규칙은 가장 먼저 맞은 하나만
    }
  }

  const haystack = `${decodedPath}${decodedSearch.toLowerCase()}`
  const rawLower = `${info.path}${info.search}`.toLowerCase()
  for (const r of INJECTION_RULES) {
    if (r.re.test(haystack) || (r.signature === 'inj_path_traversal' && /%2e%2e(?:%2f|%5c|\/)/.test(rawLower))) {
      out.push({ category: 'injection', signature: r.signature, severity: 3, score: 40 })
      break
    }
  }

  const ua = info.userAgent ?? ''
  if (SCANNER_UA.test(ua)) {
    out.push({ category: 'scanner', signature: 'scanner_tool_ua', severity: 3, score: 50 })
  } else {
    const ai = AI_AGENT_UA.find(([, re]) => re.test(ua))
    if (ai) {
      out.push({ category: 'ai_agent', signature: ai[0], severity: 1, score: 3 })
    } else if (isApiOrCms) {
      const auto = AUTOMATION_UA.find(([, re]) => re.test(ua))
      if (auto) out.push({ category: 'ai_agent', signature: auto[0], severity: 1, score: 5 })
      else if (ua.trim() === '') out.push({ category: 'scanner', signature: 'empty_user_agent', severity: 1, score: 10 })
    }
  }
  return out
}
