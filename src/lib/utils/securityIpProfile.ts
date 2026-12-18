// 차단 접속지 행위 기록(#913) — 화면에 쉬운 말로 풀어 쓰는 순수 함수
export interface IpEvent {
  id: number
  at: string
  category: string
  signature: string
  severity: number
  score: number
  /** 자동 차단이 보는 시간 안에서 이 순간까지 쌓인 점수 */
  running: number
  method: string | null
  path: string | null
  user_agent: string | null
  detail: Record<string, unknown>
  action: string
}
export interface IpBlock {
  blocked_at: string
  expires_at: string | null
  released_at: string | null
  source: 'auto' | 'manual'
  reason: string | null
  score: number
  blocked_by: string | null
  released_by: string | null
}
export interface IpProfile {
  total: number
  score_sum: number
  first_at: string | null
  last_at: string | null
  agent_count: number
  path_count: number
  /** 공격 문자열·숨은 경로 탐색·공격 도구로 잡힌 건수 */
  attack_count: number
  blocked_retries: number
  by_category: Array<{ category: string; events: number; score: number }>
  /** 최근 200건, 오래된 순 */
  events: IpEvent[]
  blocks: IpBlock[]
  staff_logins: number
  staff_login_last: string | null
  staff_failures: number
  member_count: number
  window_minutes: number
  block_threshold: number
}

const ACT: Record<string, string> = {
  probe_env_file: '비밀 설정 파일을 찾아봄',
  probe_git_dir: '개발 소스 저장 폴더를 찾아봄',
  probe_cloud_creds: '서버 접속 열쇠 파일을 찾아봄',
  probe_ai_tool_config: 'AI 개발 도구의 설정·로그인 정보 파일을 찾아봄',
  probe_ai_endpoint: 'AI 서버·연결 창구가 열려 있는지 찾아봄',
  probe_dev_server: '개발용 서버의 약점 주소를 찾아봄',
  probe_recon_marker: '공격 도구의 사전 정찰 주소로 접속',
  probe_wordpress: '워드프레스 관리자 주소를 찾아봄',
  probe_db_admin: 'DB 관리 화면을 찾아봄',
  probe_php_script: '다른 종류의 서버 프로그램 파일을 찾아봄',
  probe_server_internal: '서버 내부 상태 화면을 찾아봄',
  probe_backup_dump: '백업·압축 파일을 찾아봄',
  probe_config_file: '서버 설정 파일을 찾아봄',
  probe_vendor_exploit: '알려진 약점이 있는 프로그램 주소를 찾아봄',
  inj_sql_union: 'DB 자료를 빼내는 명령을 주소에 넣음',
  inj_sql_schema: 'DB 구조를 알아내는 명령을 주소에 넣음',
  inj_sql_tautology: '조건을 무력화하는 DB 명령을 주소에 넣음',
  inj_sql_stacked: 'DB 자료를 지우거나 바꾸는 명령을 주소에 넣음',
  inj_sql_time: 'DB 응답을 지연시켜 약점을 떠보는 명령을 주소에 넣음',
  inj_xss_script: '다른 사용자 화면에서 실행될 코드를 주소에 넣음',
  inj_path_traversal: '주소를 조작해 서버 내부 파일을 읽으려 함',
  inj_ssrf_internal: '서버가 내부망에 대신 접속하게 하려 함',
  inj_cmd_exec: '서버에서 명령을 실행시키려 함',
  inj_log4shell: '로그 기록 약점을 노린 코드를 주소에 넣음',
  inj_oob_callback: '서버가 외부 확인용 주소로 접속하게 하려 함',
  inj_jwt_unsigned: '서명 없는 로그인 토큰을 주소에 넣음',
  inj_recon_marker: '공격 도구의 시험 표식을 주소에 넣음',
  inj_template: '화면 틀에 코드를 끼워 넣으려 함',
  scanner_tool_ua: '약점 검사·공격 도구로 접속',
  fake_ai_bot_probe: 'AI 수집 로봇 이름을 달고 비밀 파일을 찾아봄',
  empty_user_agent: '브라우저 정보를 비운 채 접속',
  auto_headless: '화면 없는 자동 브라우저로 접속',
  auto_python: '자동 프로그램으로 접속',
  auto_http_lib: '자동 프로그램으로 접속',
  burst_all_requests: '짧은 시간에 요청을 쏟아 냄',
  burst_auth: '짧은 시간에 로그인·인증 요청을 반복',
  burst_chat: '짧은 시간에 상담 요청을 반복',
  burst_checkout: '짧은 시간에 결제 요청을 반복',
  burst_search: '짧은 시간에 검색을 반복',
  cms_login_failed: '직원 로그인 실패를 반복',
  cms_login_blocked: '직원 로그인 실패가 많아 로그인이 막힘',
  find_email_check_rate: '아이디 찾기 확인을 반복',
  signup_check_rate: '가입 여부 확인을 반복',
  blocked_ip_retry: '다시 접속했지만 막힘',
}

export function describeAct(signature: string, category: string): string {
  if (ACT[signature]) return ACT[signature]
  if (signature.startsWith('ai_')) return 'AI 검색·수집 로봇이 접속'
  if (category === 'prompt_injection') return 'AI 상담을 조작하려는 문장을 보냄'
  return '의심 행동이 기록됨'
}

const BROWSERS: Array<[string, RegExp]> = [['Edge', /Edg\/(\d+)/], ['삼성 인터넷', /SamsungBrowser\/(\d+)/], ['Chrome', /(?:Chrome|CriOS)\/(\d+)/], ['Firefox', /(?:Firefox|FxiOS)\/(\d+)/], ['Safari', /Version\/(\d+)[\d.]* .*Safari/]]
const SYSTEMS: Array<[string, RegExp]> = [['아이폰·아이패드', /iPhone|iPad/], ['안드로이드', /Android/], ['맥', /Macintosh/], ['윈도우', /Windows/], ['리눅스', /Linux/]]

/** 접속 기기가 스스로 밝힌 정보의 요약 — 꾸밀 수 있는 값이다 */
export function agentLabel(ua: string | null): string {
  if (!ua?.trim()) return '정보 없음'
  const browser = BROWSERS.map(([name, re]) => [name, re.exec(ua)?.[1]] as const).find(([, v]) => v)
  const system = SYSTEMS.find(([, re]) => re.test(ua))?.[0]
  return [browser ? `${browser[0]} ${browser[1]}` : null, system].filter(Boolean).join(' · ') || ua.slice(0, 60)
}

/** 앞 행동과의 간격 */
export function gapLabel(prev: string | undefined, at: string): string {
  if (!prev) return '첫 행동'
  const sec = Math.max(0, Math.round((new Date(at).getTime() - new Date(prev).getTime()) / 1000))
  if (sec < 60) return `${sec}초 뒤`
  if (sec < 3600) return `${Math.floor(sec / 60)}분 ${sec % 60}초 뒤`
  if (sec < 86_400) return `${Math.floor(sec / 3600)}시간 ${Math.floor((sec % 3600) / 60)}분 뒤`
  return `${Math.floor(sec / 86_400)}일 ${Math.floor((sec % 86_400) / 3600)}시간 뒤`
}

/** 탐지 기록 목록의 한 줄 */
export type DetectionRow = Omit<IpEvent, 'at' | 'running'> & { created_at: string }
export interface EventDetail { event: Omit<IpEvent, 'running'>; running: number | null; gap: string | null }

/** 탐지 기록 한 건의 상세 — 누적 점수·간격은 접속지 기록을 불러온 뒤에만 붙는다(모르는 값은 비운다) */
export function eventDetail(row: DetectionRow, profile: Pick<IpProfile, 'total' | 'events'> | null): EventDetail {
  const { created_at, ...rest } = row
  const i = profile?.events.findIndex((e) => e.id === row.id) ?? -1
  const found = i >= 0 ? profile?.events[i] : undefined
  // 일부만 불러온 접속지의 맨 앞 기록은 그 앞에 무엇이 있었는지 알 수 없다
  const cut = i === 0 && (profile?.total ?? 0) > (profile?.events.length ?? 0)
  return { event: { ...rest, at: created_at }, running: found?.running ?? null, gap: found && !cut ? gapLabel(profile?.events[i - 1]?.at, created_at) : null }
}

/** 기록에서 확인되는 사실만으로 낸 판단 — 정상 이용 흔적이 있으면 그쪽을 먼저 알린다 */
export function judge(p: IpProfile): string {
  if (p.staff_logins > 0 || p.member_count > 0) return '직원이나 회원이 로그인한 적 있는 접속지입니다. 정상 사용자가 섞여 있을 수 있습니다.'
  if (p.attack_count > 0) return '정상 고객의 실수로 보기 어렵습니다. 화면을 눌러서는 나오지 않는 요청이 있습니다.'
  if (p.total === 0) return '남아 있는 탐지 기록이 없어 판단할 수 없습니다.'
  return '기록만으로는 공격인지 판단하기 어렵습니다.'
}
