<script lang="ts">
  // 보안 관제 — 외부 AI·자동화 공격 탐지 현황 · 차단 관리 · 설정. 열람 manager 이상, 차단·해제·설정은 마스터(superadmin)만.
  import { enhance } from '$app/forms'
  import { goto, invalidateAll } from '$app/navigation'
  import { onMount, tick } from 'svelte'
  import CmsStatRing3D from '$lib/components/cms/CmsStatRing3D.svelte'
  import CmsStatBars3D from '$lib/components/cms/CmsStatBars3D.svelte'
  import CmsStatBarsH3D from '$lib/components/cms/CmsStatBarsH3D.svelte'
  import CmsHomeTabBar from '$lib/components/cms/dashboard/CmsHomeTabBar.svelte'
  import CmsPagination from '$lib/components/cms/CmsPagination.svelte'
  import SecurityConsole from '$lib/components/cms/SecurityConsole.svelte'
  import ChevronIcon from '$lib/components/common/ChevronIcon.svelte'
  import { guardOffWarnings } from '$lib/utils/guardOffWarnings'
  import { GUARD_UPDATES } from '$lib/utils/guardUpdates'
  import { agentLabel, describeAct, describeOrigin, eventDetail, gapLabel, judge, type IpEvent, type IpProfile } from '$lib/utils/securityIpProfile'
  import { csToast } from '$lib/utils/toast'
  import type { SubmitFunction } from '@sveltejs/kit'
  import type { PageData } from './$types'
  import type { BotFindingRow, EventSortKey, IpSortKey, ListSort, LiveBlock, LivePayload } from './+page.server'

  interface Props { data: PageData }
  let { data }: Props = $props()

  // 블록별 자동 갱신 — 집계·접속지·차단 목록·탐지 기록은 60초, 보안봇·경보 기록은 120초마다 그 블록만 다시 읽는다.
  // 설정 입력 폼의 값(보안봇·경보 설정)은 덮어쓰지 않고, 탭이 숨겨져 있으면 멈추며, 정렬·쪽·펼친 줄은 그대로 둔다.
  type Live = {
    summary?: LivePayload & { block: 'summary' }
    ips?: LivePayload & { block: 'ips' }
    blocks?: LivePayload & { block: 'blocks' }
    events?: LivePayload & { block: 'events' }
    bot?: LivePayload & { block: 'bot' }
    alert?: LivePayload & { block: 'alert' }
  }
  const LIVE_EVERY_MS: Record<LiveBlock, number> = { summary: 60_000, ips: 60_000, blocks: 60_000, events: 60_000, bot: 120_000, alert: 120_000 }
  let live = $state<Live>({})
  // 화면 데이터가 새로 들어오면(기간·쪽·정렬 이동, 저장 뒤 다시 읽기) 갱신분을 비우고, 그 전에 떠난 요청의 응답은 버린다
  let liveGen = 0
  $effect(() => {
    void data
    liveGen += 1
    live = {}
  })
  /** 서버가 읽은 값 위에 자동 갱신분을 덮는다. 설정 폼에 쓰이는 값(enabled·alertEnabled·settings)은 항상 서버 렌더 값을 쓴다 */
  const view = $derived({
    ...data,
    summary: live.summary?.summary ?? data.summary,
    topIps: live.ips?.topIps ?? data.topIps,
    blocks: live.blocks?.blocks ?? data.blocks,
    events: live.events?.events ?? data.events,
    bot: data.bot && live.bot ? { ...live.bot.bot, enabled: data.bot.enabled, alertEnabled: data.bot.alertEnabled } : data.bot,
    alert: data.alert && live.alert ? { ...live.alert.alert, settings: data.alert.settings } : data.alert,
  })

  // 필터 칩 — 상태 이름과, 지금 상태에서 누를 수 있는 다음 상태
  type ChipStatus = 'shadow' | 'active' | 'off'
  const CHIP_STATUS_LABEL: Record<ChipStatus, string> = { shadow: '시험', active: '적용', off: '꺼짐' }
  const CHIP_NEXT: Record<ChipStatus, Array<{ status: ChipStatus; label: string }>> = {
    shadow: [{ status: 'active', label: '적용' }, { status: 'off', label: '끄기' }],
    active: [{ status: 'off', label: '끄기' }],
    off: [{ status: 'shadow', label: '다시 시험' }],
  }
  const chipActive = $derived(view.chips ? view.chips.rows.filter((c) => c.status === 'active').length : 0)

  // 집계 그래프 보기 방식 — 원형 / 막대(선택은 이 브라우저에 기억)
  type ChartView = 'ring' | 'bars'
  const CHART_VIEW_KEY = 'cms.security.chartView'
  let chartView = $state<ChartView>('ring')
  function selectChartView(v: ChartView): void {
    chartView = v
    try {
      localStorage.setItem(CHART_VIEW_KEY, v)
    } catch {
      // 저장소를 못 쓰는 환경 — 이번 방문에서만 적용
    }
  }
  onMount(() => {
    try {
      const saved = localStorage.getItem(CHART_VIEW_KEY)
      if (saved === 'ring' || saved === 'bars') chartView = saved
    } catch {
      // 저장소를 못 쓰는 환경 — 기본값(원형) 유지
    }
  })

  onMount(() => {
    const inFlight = new Set<LiveBlock>()
    const lastAt: Record<LiveBlock, number> = { summary: Date.now(), ips: Date.now(), blocks: Date.now(), events: Date.now(), bot: Date.now(), alert: Date.now() }
    async function refresh(block: LiveBlock): Promise<void> {
      if (inFlight.has(block)) return
      inFlight.add(block)
      lastAt[block] = Date.now()
      const gen = liveGen
      const search = window.location.search
      try {
        const params = new URLSearchParams(search)
        params.set('block', block)
        const res = await fetch(`/cms/set/security/live?${params.toString()}`, { headers: { accept: 'application/json' } })
        if (res.status !== 200) return
        const payload = (await res.json()) as LivePayload
        // 기다리는 사이 화면이 바뀌었으면(다른 기간·쪽·정렬, 저장 뒤 새 데이터) 오래된 응답은 쓰지 않는다
        if (gen !== liveGen || search !== window.location.search || payload.block !== block) return
        live = { ...live, [block]: payload }
      } catch {
        /* 네트워크 오류는 다음 주기에 다시 시도 — 보던 값은 그대로 둔다 */
      } finally {
        inFlight.delete(block)
      }
    }
    const tick = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return
      const now = Date.now()
      for (const block of Object.keys(LIVE_EVERY_MS) as LiveBlock[]) {
        // 화면 판 안의 오차(타이머 지터)를 감안해 주기의 90% 이상 지났으면 갱신
        if (now - lastAt[block] >= LIVE_EVERY_MS[block] * 0.9) void refresh(block)
      }
    }, 15_000)
    // 숨겨진 탭이 다시 보이면 주기가 지난 블록을 바로 갱신
    const onVisible = (): void => {
      if (document.visibilityState !== 'visible') return
      const now = Date.now()
      for (const block of Object.keys(LIVE_EVERY_MS) as LiveBlock[]) {
        if (now - lastAt[block] >= LIVE_EVERY_MS[block]) void refresh(block)
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(tick)
      document.removeEventListener('visibilitychange', onVisible)
    }
  })

  const CATEGORY_LABEL: Record<string, string> = {
    probe: '숨은 경로 탐색',
    scanner: '공격 도구·빈 접속정보',
    ai_agent: 'AI·자동화 접속',
    injection: '공격 문자열',
    login_attack: '로그인 공격',
    prompt_injection: 'AI 채팅 조작',
    abuse: '기능 남용·폭주',
    blocked: '차단 후 재시도',
  }
  const PERIODS: Array<{ hours: number; label: string }> = [
    { hours: 24, label: '24시간' },
    { hours: 168, label: '7일' },
    { hours: 336, label: '14일' }, // 탐지 기록 보관 기간(14일)과 같다
  ]
  const ALERT_KIND_LABEL: Record<string, string> = { attack: '경보', summary: '요약', test: '시험' }
  const ALERT_KIND_BADGE: Record<string, string> = { attack: 'badge-error', summary: 'badge-warn', test: 'badge-info' }
  /** 경보가 일부 관리자에게 닿지 못할 수 있는 상태 안내 */
  const alertWarnings = $derived.by(() => {
    const s = view.alert?.status
    if (!s) return [] as string[]
    const out: string[] = []
    if (s.recipients === 0) out.push('경보를 받을 매니저 이상 계정이 없습니다.')
    if (!s.smsConfigured) out.push('문자 발송 설정이 없어 문자 경보는 나가지 않습니다.')
    else if (s.smsCapExceeded) out.push(`문자 수신 대상이 너무 많아(${s.withPhone}명) 문자 경보는 나가지 않습니다.`)
    else if (s.recipients > 0 && s.withPhone < s.recipients) out.push(`휴대폰 번호가 없는 계정 ${s.recipients - s.withPhone}명은 문자 경보를 받지 못합니다.`)
    return out
  })
  /** 꺼져 있는 방어 항목 — 화면 맨 위에 알린다 */
  const offWarnings = $derived(guardOffWarnings({
    enabled: data.settings?.enabled ?? null,
    autoBlock: data.settings?.autoBlock ?? null,
    rateLimitEnabled: data.settings ? data.rateLimitEnabled : null,
    alert: view.alert?.settings ?? null,
  }))
  const SEVERITY_LABEL = ['정보', '낮음', '주의', '위험']
  const SEVERITY_BADGE = ['badge-info', 'badge-info', 'badge-warn', 'badge-error']

  // 보안 관제 상단 입체 원형 그래프 — 이미 읽은 집계값에서만 만든다(새 조회 없음)
  const RING_COLORS = ['var(--cs-purple-light)', 'var(--cs-info)', 'var(--cs-warning)', 'var(--cs-red-badge)', 'var(--cs-success)', 'var(--cs-purple-dark)', 'var(--cs-text-light)', 'var(--cs-purple)']
  // 유형별 — 가로 입체 막대(CmsStatBarsH3D)
  const categoryBars = $derived(view.summary.by_category.map((c) => ({ label: CATEGORY_LABEL[c.category] ?? c.category, value: c.events, note: `${c.ips.toLocaleString()}곳` })))
  // 시간대별 — 세로 입체 막대(작은 형태). 시간 단위 기록을 기간에 맞춰 묶는다(24시간: 3시간씩 · 7일: 하루씩 · 14일: 이틀씩, 한국 시각 기준). 위험 탐지가 든 묶음은 빨강
  const KST_MS = 9 * 3_600_000
  const timeSegments = $derived.by(() => {
    const binHours = data.hours <= 24 ? 3 : data.hours <= 168 ? 24 : 48
    const binMs = binHours * 3_600_000
    const bins = new Map<number, { events: number; high: number }>()
    for (const t of view.summary.timeline) {
      const ms = Date.parse(t.bucket)
      if (!Number.isFinite(ms)) continue
      const key = Math.floor((ms + KST_MS) / binMs)
      const b = bins.get(key) ?? { events: 0, high: 0 }
      b.events += t.events
      b.high += t.high
      bins.set(key, b)
    }
    return [...bins.entries()].sort((a, b) => a[0] - b[0]).map(([key, b]) => {
      const d = new Date(key * binMs) // 한국 시각을 UTC 칸에 맞춰 둔 값
      const day = `${d.getUTCMonth() + 1}. ${d.getUTCDate()}.`
      const label = binHours === 3 ? `${day} ${String(d.getUTCHours()).padStart(2, '0')}시~` : binHours === 24 ? day : `${day}~`
      return { label, value: b.events, color: b.high > 0 ? 'var(--cs-red-badge)' : 'var(--cs-purple-light)' }
    })
  })
  const blockingNow = $derived(view.blocks.filter((b) => b.endedAt === null).length)
  const detectSegments = $derived(view.summary.by_category.map((c, i) => ({ label: CATEGORY_LABEL[c.category] ?? c.category, value: c.events, color: RING_COLORS[i % RING_COLORS.length] })))
  // 위험 등급 카드 — 위험 접속지·탐지 기록과 같은 기준: 차단된 접속지 수 + 차단 안 된 접속지의 위험도 3 탐지 = '위험', 차단 안 된 접속지의 주의 탐지 = '주의'. (차단된 접속지의 탐지 횟수는 접속지 1곳으로 묶어 중복 가산하지 않는다)
  const blockedWarn = $derived(Math.min(view.summary.blocked_warn, view.summary.warn_severity))
  const warnOpen = $derived(view.summary.warn_severity - blockedWarn)
  const highOpen = $derived(Math.max(0, view.summary.high_severity - view.summary.blocked_high))
  const riskHigh = $derived(highOpen + view.summary.auto_blocks)
  const riskSegments = $derived([
    { label: '주의', value: warnOpen, color: 'var(--cs-warning)' },
    { label: '위험', value: riskHigh, color: 'var(--cs-red-badge)' },
  ])
  const riskCount = $derived(warnOpen + riskHigh)
  // 전체 트래픽 카드 — 가운데 숫자는 실제 고객 수(자동 프로그램·직원이 아니고 화면을 열어 그 화면이 동작한 접속지), 구역은 요청 건수.
  // 직원 접속지의 요청은 구역에서 뺀다. 고객 수를 셀 수 없는 DB(표시 칸 없음)에서는 예전처럼 요청 건수를 보여 준다.
  const traffic = $derived(view.summary.traffic)
  const trafficGuest = $derived(traffic?.human ?? traffic)
  const trafficByCustomer = $derived(traffic !== null && traffic.customers !== null)
  const trafficCenter = $derived(traffic?.customers ?? traffic?.requests ?? 0)
  const trafficSegments = $derived.by(() => {
    const t = trafficGuest
    if (!t) return []
    return [
      { label: '화면 열람', value: t.pages, color: 'var(--cs-purple)' },
      { label: '화면 데이터', value: t.data, color: 'var(--cs-purple-light)' },
      { label: '기능 호출', value: t.api, color: 'var(--cs-info)' },
      { label: '기타', value: Math.max(0, t.requests - t.pages - t.data - t.api), color: 'var(--cs-text-light)' },
      { label: '자동 프로그램', value: traffic?.automatedPart?.requests ?? 0, color: 'var(--cs-purple-dark)' },
    ].filter((s) => s.value > 0)
  })
  const trafficSub = $derived(traffic ? (traffic.capped ? `최근 기록 일부만 집계 · 방문자 ${traffic.visitors.toLocaleString()}곳 이상` : `방문자 ${traffic.visitors.toLocaleString()}곳`) : '집계 정보 없음')
  const ratioPct = (part: number, whole: number): number => (whole > 0 ? Math.min(100, Math.round((part / whole) * 100)) : 0)

  const kst = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
  const kstSec = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
  function fmt(dt: string | null, f: Intl.DateTimeFormat = kst): string {
    if (!dt) return '-'
    const d = new Date(dt)
    return Number.isNaN(d.getTime()) ? '-' : f.format(d)
  }
  function expiresLabel(exp: string | null): string {
    return exp ? `${fmt(exp)}까지` : '해제 전까지'
  }

  function selectPeriod(hours: number): void {
    const params = new URLSearchParams(window.location.search)
    params.set('hours', String(hours))
    params.delete('ipPage')
    params.delete('evPage')
    void goto(`?${params.toString()}`, { keepFocus: true, noScroll: true })
  }

  /** 목록 쪽 이동 — 기간·다른 목록의 쪽은 그대로 두고 화면 위치도 유지한다 */
  function goToPage(key: 'ipPage' | 'evPage', p: number): void {
    const params = new URLSearchParams(window.location.search)
    params.set(key, String(p))
    void goto(`?${params.toString()}`, { keepFocus: true, noScroll: true })
  }

  /** 처음 눌렀을 때 작은 값부터 보는 것이 자연스러운 글자 항목 */
  const TEXT_KEYS = new Set(['ip', 'ip_address', 'category', 'signature', 'path', 'source', 'reason'])
  /** 같은 머리글을 다시 누르면 방향이 바뀌고, 다른 머리글은 그 항목의 기본 방향으로 시작한다 */
  function nextSort<K extends string>(cur: ListSort<K>, key: K): ListSort<K> {
    return cur.key === key ? { key, desc: !cur.desc } : { key, desc: !TEXT_KEYS.has(key) }
  }
  /** 쪽으로 나뉜 목록의 정렬은 서버가 전체 자료를 기준으로 한다 — 정렬이 바뀌면 첫 쪽부터 */
  function sortList(name: 'ip' | 'ev', next: ListSort<string>): void {
    const params = new URLSearchParams(window.location.search)
    params.set(`${name}Sort`, `${next.key}-${next.desc ? 'desc' : 'asc'}`)
    params.delete(`${name}Page`)
    void goto(`?${params.toString()}`, { keepFocus: true, noScroll: true })
  }
  const sortIp = (key: IpSortKey): void => sortList('ip', nextSort(data.ipSort, key))
  const sortEv = (key: EventSortKey): void => sortList('ev', nextSort(data.evSort, key))

  // 차단 목록은 전체를 한 번에 받으므로 화면에서 정렬하고 나눈다
  type BlockSortKey = 'blockedAt' | 'ip' | 'source' | 'reason' | 'expiresAt'
  const BLOCK_PAGE_SIZE = 10
  let blkSort = $state<ListSort<BlockSortKey>>({ key: 'blockedAt', desc: true })
  let blkPageWanted = $state(1)
  function sortBlk(key: BlockSortKey): void {
    blkSort = nextSort(blkSort, key)
    blkPageWanted = 1
  }
  const blkSorted = $derived.by(() => {
    const { key, desc } = blkSort
    // 해제할 때까지 차단(만료 없음)은 가장 늦은 기한으로 본다
    const val = (b: (typeof view.blocks)[number]): string => (key === 'expiresAt' ? (b.endedAt ?? b.expiresAt ?? '9999') : (b[key] ?? ''))
    // 차단 중인 접속지가 항상 먼저, 끝난 차단은 그 아래
    return [...view.blocks].sort((a, b) => Number(a.endedAt !== null) - Number(b.endedAt !== null) || val(a).localeCompare(val(b)) * (desc ? -1 : 1))
  })
  const blkTotalPages = $derived(Math.max(1, Math.ceil(blkSorted.length / BLOCK_PAGE_SIZE)))
  const blkPage = $derived(Math.min(blkPageWanted, blkTotalPages))
  const blkRows = $derived(blkSorted.slice((blkPage - 1) * BLOCK_PAGE_SIZE, blkPage * BLOCK_PAGE_SIZE))

  // 접속지 행위 기록 — 펼칠 때 불러온다(차단 목록·최근 탐지 기록을 통틀어 한 번에 하나). 줄 이름은 'blk:접속지' / 'ev:기록번호'
  let openRow = $state<string | null>(null)
  let openProfile = $state<IpProfile | null>(null)
  const submitDetail: SubmitFunction = ({ formElement, cancel }) => {
    const row = formElement.dataset.detail ?? null
    openProfile = null
    if (openRow === row) {
      openRow = null
      return cancel()
    }
    openRow = row
    return async ({ result }) => {
      if (openRow !== row) return
      if (result.type === 'success') {
        openProfile = (result.data as { profile: IpProfile }).profile
      } else {
        openRow = null
        csToast.error((result.type === 'failure' && (result.data as { error?: string } | undefined)?.error) || '행위 기록을 불러오지 못했습니다.')
      }
    }
  }
  /** 우측 상세 패널(사건 카드) 닫기 */
  const closeDetail = (): void => { openRow = null; openProfile = null }
  const staffName = (name: string | null): string => (name ? ` (${name})` : '')

  // 늘려보기 — 한 번에 한 목록만. 늘린 목록이 첫 줄 전체를 쓰고 나머지 둘은 아래 줄로 내려간다
  type ListKey = 'ip' | 'blk' | 'ev'
  let expanded = $state<ListKey | null>(null)
  async function toggleExpand(key: ListKey): Promise<void> {
    expanded = expanded === key ? null : key
    await tick()
    document.getElementById(`sec-list-${key}`)?.scrollIntoView({ block: 'nearest' })
  }

  // 박스 가장자리를 바깥쪽으로 끌면 늘어나고 안쪽으로 끌면 줄어든다. 끌지 않고 누르기만 해도 전환된다
  const DRAG_THRESHOLD = 30
  let drag = $state<{ key: ListKey; side: 'left' | 'right'; x: number } | null>(null)
  let dragHandled = false
  function startDrag(e: PointerEvent, key: ListKey, side: 'left' | 'right'): void {
    if (e.button !== 0) return
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    drag = { key, side, x: e.clientX }
    dragHandled = false
  }
  function moveDrag(e: PointerEvent): void {
    if (!drag || dragHandled) return
    const outward = (e.clientX - drag.x) * (drag.side === 'right' ? 1 : -1)
    if (Math.abs(outward) < DRAG_THRESHOLD) return
    dragHandled = true // 한 번 끌 때 한 번만 바뀐다
    if (outward > 0 !== (expanded === drag.key)) void toggleExpand(drag.key)
  }
  function endDrag(): void {
    drag = null
  }
  function clickEdge(key: ListKey): void {
    if (!dragHandled) void toggleExpand(key)
    dragHandled = false
  }

  const BOT_AREA_LABEL: Record<BotFindingRow['area'], string> = { db: 'DB 권한·노출', traffic: '트래픽', service: '서비스 흐름', guard: '방어 장치', probe: '문 두드리기' }
  const BOT_STATUS_LABEL: Record<BotFindingRow['status'], string> = { open: '확인 필요', executing: '실행 중', executed: '실행함', dismissed: '무시함', resolved: '해결됨' }
  function botActionLabel(a: NonNullable<BotFindingRow['action']>): string {
    switch (a.type) {
      case 'block_ip': return a.minutes === 10080 ? '7일 차단' : '24시간 차단'
      case 'unblock_ip': return '차단 해제'
      case 'setting_on': return '켜기'
      case 'block_threshold': return `차단 기준 ${a.value}점으로`
      case 'accept_baseline': return '정상으로 확인'
      case 'learned_block_on': return '자동 차단 단계 승인'
    }
  }
  /** 정상으로 확인할 항목은 줄이지 않고 모두 보여준다(보지 못한 것을 승인하지 않게) — 목록은 한 줄 요약이라, 전체 내용과 '정상으로 확인' 버튼은 우측 패널에 둔다 */
  const botDetail = (f: BotFindingRow): string => (f.action?.type === 'accept_baseline' ? f.action.values.join(', ') : f.detail)
  const botStatus = (f: BotFindingRow): string => (f.status === 'open' && f.cleared_at ? '지나감' : BOT_STATUS_LABEL[f.status])
  const botWhen = (f: BotFindingRow): string => (f.decided_at && f.status !== 'open' ? f.decided_at : f.last_seen_at)
  const BOT_PAGE_SIZE = 10
  let botPageWanted = $state(1)
  let botRunning = $state(false)
  const botTotalPages = $derived(Math.max(1, Math.ceil((view.bot?.findings.length ?? 0) / BOT_PAGE_SIZE)))
  const botPage = $derived(Math.min(botPageWanted, botTotalPages))
  const botRows = $derived((view.bot?.findings ?? []).slice((botPage - 1) * BOT_PAGE_SIZE, botPage * BOT_PAGE_SIZE))
  // 우측 상세 패널 — 고른 항목이 목록에서 사라지면(해결·새 점검) 저절로 닫힌다
  let botOpenId = $state<BotFindingRow['id'] | null>(null)
  const botOpen = $derived(botOpenId === null ? null : ((view.bot?.findings ?? []).find((f) => f.id === botOpenId) ?? null))

  const submit: SubmitFunction = () => {
    return async ({ result, update }) => {
      if (result.type === 'success') {
        const msg = (result.data as { message?: string } | undefined)?.message
        csToast.success(msg ?? '처리했습니다.')
        await invalidateAll()
      } else if (result.type === 'failure') {
        csToast.error((result.data as { error?: string } | undefined)?.error ?? '처리하지 못했습니다.')
      } else {
        await update()
      }
    }
  }

  // 설정 저장 버튼 — 저장된 값에서 바뀐 것이 있을 때만 켠다(폼 입력값을 처음 상태와 비교, 저장 뒤 서버 값이 바뀌면 처음 상태를 다시 잡는다)
  function formSnapshot(form: HTMLFormElement): string {
    return JSON.stringify([...new FormData(form).entries()].map(([k, v]) => [k, typeof v === 'string' ? v : '']))
  }
  function trackDirty(form: HTMLFormElement, param: { key: string; set: (dirty: boolean) => void }) {
    let current = param
    let base = formSnapshot(form)
    const check = (): void => current.set(formSnapshot(form) !== base)
    form.addEventListener('input', check)
    form.addEventListener('change', check)
    return {
      update(next: { key: string; set: (dirty: boolean) => void }): void {
        const changed = next.key !== current.key
        current = next
        if (!changed) return
        void tick().then(() => {
          base = formSnapshot(form)
          current.set(false)
        })
      },
      destroy(): void {
        form.removeEventListener('input', check)
        form.removeEventListener('change', check)
      },
    }
  }
  let botDirty = $state(false)
  let alertDirty = $state(false)
  let defenseDirty = $state(false)
  const botKey = $derived(JSON.stringify(view.bot ? [view.bot.enabled, view.bot.alertEnabled, view.bot.probeEnabled] : null))
  const alertKey = $derived(JSON.stringify(view.alert?.settings ?? null))
  const defenseKey = $derived(JSON.stringify([data.settings ?? null, data.rateLimitEnabled, data.respondEnabled]))

  // 차단 목록 [해제] 드롭다운 — 목록이 가로로 잘리는 상자 안이라 화면 맨 위 층(popover)에 띄우고 버튼 아래에 맞춘다
  const BLOCK_MENU = [{ minutes: 60, label: '1시간' }, { minutes: 1440, label: '24시간' }, { minutes: 0, label: '지속' }]
  const BLOCK_MENU_HEIGHT = 210
  function placeBlockMenu(e: ToggleEvent): void {
    if (e.newState !== 'open') return
    const menu = e.currentTarget as HTMLElement
    const btn = menu.previousElementSibling?.getBoundingClientRect()
    if (!btn) return
    const below = btn.bottom + 4 + BLOCK_MENU_HEIGHT <= window.innerHeight
    menu.style.top = below ? `${btn.bottom + 4}px` : 'auto'
    menu.style.bottom = below ? 'auto' : `${window.innerHeight - btn.top + 4}px`
    menu.style.right = `${document.documentElement.clientWidth - btn.right}px`
    window.addEventListener('scroll', () => menu.hidePopover(), { capture: true, once: true })
  }
  const submitBlockMenu: SubmitFunction = (input) => {
    input.formElement.hidePopover()
    const row = `blk:${String(input.formData.get('ip'))}`
    const done = submit(input) as (opts: Parameters<Exclude<Awaited<ReturnType<SubmitFunction>>, void>>[0]) => Promise<void>
    return async (opts) => {
      await done(opts)
      // 펼쳐 둔 행위 기록의 차단 이력도 바뀐 내용으로 다시 불러온다
      if (opts.result.type !== 'success' || openRow !== row) return
      openRow = null
      document.querySelector<HTMLFormElement>(`form[data-detail="${CSS.escape(row)}"]`)?.requestSubmit()
    }
  }

  /** 지금 점검 — 끝날 때까지 다시 누르지 못하게 한다. 일부 실패여도 저장된 결과는 새로 읽는다 */
  const submitBotRun: SubmitFunction = (input) => {
    botRunning = true
    const done = submit(input)
    return async (opts) => {
      try {
        await (await done)?.(opts)
        if (opts.result.type === 'failure') await invalidateAll()
      } finally {
        botRunning = false
      }
    }
  }

  let blockIpInput = $state('')

  /** 수동 차단 폼 — 성공했을 때만 입력칸을 비운다(실패하면 입력값 유지) */
  const submitManualBlock: SubmitFunction = () => {
    return async ({ result, update }) => {
      if (result.type === 'success') {
        csToast.success((result.data as { message?: string } | undefined)?.message ?? '처리했습니다.')
        blockIpInput = ''
        await invalidateAll()
      } else if (result.type === 'failure') {
        csToast.error((result.data as { error?: string } | undefined)?.error ?? '처리하지 못했습니다.')
      } else {
        await update()
      }
    }
  }
</script>

<svelte:head><title>보안 관제 — CMS</title></svelte:head>

{#snippet edges(key: ListKey, name: string)}
  {#each ['left', 'right'] as const as side (side)}
    <button type="button" class="edge edge-{side}" class:edge-active={drag?.key === key} tabindex={side === 'left' ? -1 : undefined} aria-hidden={side === 'left'}
      aria-expanded={expanded === key} aria-label="{name} {expanded === key ? '줄이기' : '늘려보기'}"
      onpointerdown={(e) => startDrag(e, key, side)} onpointermove={moveDrag} onpointerup={endDrag} onpointercancel={endDrag} onclick={() => clickEdge(key)}></button>
  {/each}
{/snippet}

{#snippet actItem(e: Omit<IpEvent, 'running'>, running: number | null, gap: string | null)}
  <li>
    <div class="ipd-when"><b>{fmt(e.at, kstSec)}</b>{#if gap}<span>{gap}</span>{/if}</div>
    <div class="ipd-what">
      <b>{describeAct(e.signature, e.category)}</b>
      <span class="mono small">{e.method ?? ''} {e.path ?? '-'}</span>
      {#if typeof e.detail.query === 'string' && e.detail.query}<span class="mono small">{e.detail.query}</span>{/if}
      {#if typeof e.detail.count === 'number'}<span>{e.detail.windowSec}초 동안 {e.detail.count}회</span>{/if}
      <span title={e.user_agent ?? ''}>{agentLabel(e.user_agent)}</span>
      {#if e.user_agent}<span class="mono small ipd-raw">{e.user_agent}</span>{/if}
      <span class="mono small ipd-raw">{CATEGORY_LABEL[e.category] ?? e.category} · {e.signature} · 기록번호 {e.id}</span>
    </div>
    <div class="ipd-score">
      <span class="badge {SEVERITY_BADGE[e.severity] ?? 'badge-info'}">{SEVERITY_LABEL[e.severity] ?? '-'}</span>
      <span><b>+{e.score}점</b>{running === null ? '' : ` · 누적 ${running}점`}</span>
      <span>{e.action === 'blocked' ? '접속을 막음' : '기록만 함'}</span>
    </div>
  </li>
{/snippet}

{#snippet detailToggle(row: string, ip: string)}
  <form method="POST" action="?/ipDetail" data-detail={row} use:enhance={submitDetail}>
    <input type="hidden" name="ip" value={ip} />
    <button type="submit" class="blk-toggle" aria-expanded={openRow === row} aria-label="{ip} 행위 기록">
      <ChevronIcon direction={openRow === row ? 'up' : 'down'} size={5} color="#3B2F8A" />
    </button>
  </form>
{/snippet}

{#snippet ipDetail(p: IpProfile)}
  {@const origin = describeOrigin(p.events)}
  <div class="ipd">
    <dl class="ipd-origin">
      <div><dt>출처</dt><dd>{origin.source}</dd></div>
      {#if origin.route}<div><dt>우회로</dt><dd>{origin.route}</dd></div>{/if}
    </dl>
    <p class="ipd-judge">{judge(p)}</p>
    <dl class="ipd-facts">
      <div><dt>첫 탐지</dt><dd>{fmt(p.first_at, kstSec)}</dd></div>
      <div><dt>마지막 탐지</dt><dd>{fmt(p.last_at, kstSec)}</dd></div>
      <div><dt>탐지 건수</dt><dd>{p.total.toLocaleString()}건 · 합계 {p.score_sum.toLocaleString()}점</dd></div>
      <div><dt>공격 시도</dt><dd>{p.attack_count.toLocaleString()}건</dd></div>
      <div><dt>차단 후 재시도</dt><dd>{p.blocked_retries.toLocaleString()}건</dd></div>
      <div><dt>접속한 경로</dt><dd>{p.path_count.toLocaleString()}곳</dd></div>
      <div><dt>기기·브라우저 정보</dt><dd>{p.agent_count.toLocaleString()}가지</dd></div>
      <div><dt>로그인한 회원</dt><dd>{p.member_count.toLocaleString()}명</dd></div>
      <div><dt>직원 로그인</dt><dd>{p.staff_logins.toLocaleString()}회{p.staff_login_last ? ` · 마지막 ${fmt(p.staff_login_last, kstSec)}` : ''}</dd></div>
      <div><dt>직원 로그인 실패</dt><dd>{p.staff_failures.toLocaleString()}회</dd></div>
      <div><dt>자동 차단 기준</dt><dd>{p.window_minutes}분 안에 {p.block_threshold}점</dd></div>
    </dl>
    {#if p.by_category.length > 0}
      <div class="chips">{#each p.by_category as c (c.category)}<span class="chip ipd-chip">{CATEGORY_LABEL[c.category] ?? c.category} {c.events}건 · {c.score}점</span>{/each}</div>
    {/if}

    {#if p.events.length > 0}
      <h4 class="ipd-title">한 일{p.total > p.events.length ? ` (최근 ${p.events.length}건)` : ''}</h4>
      <ol class="ipd-list">
        {#each p.events as e, i (e.id)}
          {@render actItem(e, e.running, gapLabel(p.events[i - 1]?.at, e.at))}
        {/each}
      </ol>
    {/if}

    {#if p.blocks.length > 0}
      <h4 class="ipd-title">차단 이력</h4>
      <ol class="ipd-list ipd-blocks">
        {#each p.blocks as b (b.blocked_at)}
          <li>
            <div class="ipd-when"><b>{fmt(b.blocked_at, kstSec)}</b><span>{b.source === 'auto' ? '자동 차단' : `수동 차단${staffName(b.blocked_by)}`}</span></div>
            <div class="ipd-what">
              <span>{b.reason ?? '-'}</span>
              <span>{b.expires_at ? `${fmt(b.expires_at, kstSec)}까지` : '해제 전까지'}</span>
              {#if b.released_at}<span>{fmt(b.released_at, kstSec)} 해제{staffName(b.released_by)}</span>{/if}
            </div>
          </li>
        {/each}
      </ol>
    {/if}
  </div>
{/snippet}

{#snippet cardDetail()}
  {#if openProfile}{@render ipDetail(openProfile)}{:else}<p class="no-data">불러오는 중입니다.</p>{/if}
{/snippet}

{#snippet sortHead(label: string, active: boolean, desc: boolean, onsort: () => void, extra: string = '')}
  <span class={extra}>
    <button type="button" class="th-sort" class:th-sort-active={active} aria-label="{label} 정렬{active ? (desc ? ' (내림차순)' : ' (오름차순)') : ''}" onclick={onsort}>
      {label}
      <span class="th-sort-arrow" class:th-sort-arrow-off={!active}><ChevronIcon direction={active && !desc ? 'up' : 'down'} size={5} color={active ? '#3B2F8A' : '#aaaaaa'} /></span>
    </button>
  </span>
{/snippet}

<div class="page-wrap">
  <CmsHomeTabBar active="security" cmsRole={data.cmsRole ?? null} />
  <div class="sections">
    <section class="setting-section">
      <div class="section-head">
        <h2 class="section-title">보안 관제</h2>
        <span class="section-badge num" title="차단 중 {blockingNow}곳" aria-label="차단 중 {blockingNow}곳">{blockingNow}</span>
      </div>
      {#each offWarnings as w (w)}
        <p class="error-bar" role="alert">{w}</p>
      {/each}
      <div class="filter-row">
        <div class="period-tabs" role="tablist" aria-label="집계 기간">
          {#each PERIODS as p (p.hours)}
            <button type="button" role="tab" aria-selected={data.hours === p.hours} class="filter-tab" class:active={data.hours === p.hours} onclick={() => selectPeriod(p.hours)}>{p.label}</button>
          {/each}
        </div>
        <div class="view-tabs" role="tablist" aria-label="그래프 보기">
          <button type="button" role="tab" aria-selected={chartView === 'ring'} class="filter-tab" class:active={chartView === 'ring'} onclick={() => selectChartView('ring')}>원형</button>
          <button type="button" role="tab" aria-selected={chartView === 'bars'} class="filter-tab" class:active={chartView === 'bars'} onclick={() => selectChartView('bars')}>막대</button>
        </div>
      </div>

      {#if data.loadError}
        <p class="error-bar" role="alert">{data.loadError}</p>
      {/if}

      <div class="ring-grid">
        {#if chartView === 'bars'}
          <CmsStatBars3D label="전체 트래픽" unit={trafficByCustomer ? '명' : '건'} segmentUnit="건" centerValue={trafficCenter} segments={trafficSegments} sub={trafficSub} />
          <CmsStatBars3D label="탐지된 징후" unit="건" centerValue={view.summary.total} segments={detectSegments} sub={`접속지 ${view.summary.unique_ips.toLocaleString()}곳`} />
          <CmsStatBars3D label="위험 등급" unit="건" centerValue={riskCount} segments={riskSegments} max={view.summary.total} alert={riskHigh > 0} sub={`주의 ${warnOpen.toLocaleString()}건 · 위험 ${riskHigh.toLocaleString()}건`} note={`전체 탐지의 ${ratioPct(riskCount, view.summary.total)}%`} />
          <CmsStatBars3D label="자동 차단" unit="건" centerValue={view.summary.auto_blocks} segments={[{ label: '자동 차단', value: view.summary.auto_blocks, color: 'var(--cs-red-badge)' }]} max={view.summary.unique_ips} sub={`현재 차단 중 ${view.summary.active_blocks.toLocaleString()}곳`} note={`접속지 중 ${ratioPct(view.summary.auto_blocks, view.summary.unique_ips)}%`} />
        {:else}
          <CmsStatRing3D label="전체 트래픽" unit={trafficByCustomer ? '명' : '건'} segmentUnit="건" centerValue={trafficCenter} segments={trafficSegments} sub={trafficSub} />
          <CmsStatRing3D label="탐지된 징후" unit="건" centerValue={view.summary.total} segments={detectSegments} sub={`접속지 ${view.summary.unique_ips.toLocaleString()}곳`} />
          <CmsStatRing3D label="위험 등급" unit="건" centerValue={riskCount} segments={riskSegments} max={view.summary.total} alert={riskHigh > 0} sub={`주의 ${warnOpen.toLocaleString()}건 · 위험 ${riskHigh.toLocaleString()}건`} note={`전체 탐지의 ${ratioPct(riskCount, view.summary.total)}%`} />
          <CmsStatRing3D label="자동 차단" unit="건" centerValue={view.summary.auto_blocks} segments={[{ label: '자동 차단', value: view.summary.auto_blocks, color: 'var(--cs-red-badge)' }]} max={view.summary.unique_ips} sub={`현재 차단 중 ${view.summary.active_blocks.toLocaleString()}곳`} note={`접속지 중 ${ratioPct(view.summary.auto_blocks, view.summary.unique_ips)}%`} />
        {/if}
      </div>
    </section>

    <SecurityConsole topIps={view.summary.top_ips} blockThreshold={data.settings?.blockThreshold ?? null} canManage={data.canManage} panel={data.console}
      detailIp={openRow?.startsWith('card:') ? openRow.slice(5) : null} detailSubmit={submitDetail} detailClose={closeDetail} detail={cardDetail} />

    {#if view.bot}
      {#snippet botActions(f: BotFindingRow, full: boolean)}
        {#if f.status === 'open' && !f.action}<span class="bot-dev">개발 조치 필요</span>{/if}
        {#if f.status === 'open' && data.canManage}
          <!-- '정상으로 확인'은 전체 내용이 보이는 우측 패널에서만 누른다(목록은 한 줄 요약) -->
          {#if f.action && !f.cleared_at && (full || f.action.type !== 'accept_baseline')}
            <form method="POST" action="?/botApprove" use:enhance={submit}>
              <input type="hidden" name="id" value={f.id} />
              <button type="submit" class="btn-mini btn-mini-main">{botActionLabel(f.action)}</button>
            </form>
          {/if}
          <form method="POST" action="?/botDismiss" use:enhance={submit}>
            <input type="hidden" name="id" value={f.id} />
            <button type="submit" class="btn-mini">무시</button>
          </form>
        {:else if f.status === 'open' && f.action && !f.cleared_at}
          <span class="bot-dev">제안: {botActionLabel(f.action)}</span>
        {/if}
      {/snippet}
      <section class="setting-section">
        <div class="section-head alert-head">
          <h3 class="sub-title flat">보안봇</h3>
          <span class="section-badge num" title="확인 필요 {view.bot.openCount.toLocaleString()}건" aria-label="확인 필요 {view.bot.openCount.toLocaleString()}건">{view.bot.openCount.toLocaleString()}</span>
          {#if view.bot.lastRun}<span class="bot-last">마지막 점검 {fmt(view.bot.lastRun.at)}{view.bot.lastRun.status === 'failed' ? ' · 실패' : view.bot.lastRun.status === 'partial' ? ' · 일부 실패' : ''}</span>{/if}
          {#if data.canManage}
            <form class="head-act" method="POST" action="?/botRun" use:enhance={submitBotRun}>
              <button type="submit" class="btn-mini on-white" disabled={botRunning}>{botRunning ? '점검 중…' : '지금 점검'}</button>
            </form>
          {/if}
        </div>
        {#if !view.bot.enabled}
          <p class="error-bar" role="alert">정기 점검이 꺼져 있습니다.</p>
        {:else if view.bot.stale}
          <p class="error-bar" role="alert">정기 점검이 3시간 넘게 돌지 않았습니다.</p>
        {/if}
        {#if view.bot.findings.length === 0}
          <p class="no-data">확인할 항목이 없습니다.</p>
        {:else}
          <div class="content-area">
          <div class="rt-list bot-list" class:bot-narrow={botOpen}>
            <div class="rt-row rt-head bot-row"><span>등급</span><span class="bot-wide">구분</span><span>내용</span><span>상태</span><span class="bot-wide">확인 시각</span><span class="bot-wide"></span></div>
            {#each botRows as f (f.id)}
              <div class="rt-row bot-row" class:bot-closed={f.status !== 'open' && f.status !== 'executing'} class:bot-on={botOpen?.id === f.id}>
                <span><span class="badge {SEVERITY_BADGE[f.severity] ?? 'badge-info'}">{SEVERITY_LABEL[f.severity] ?? '-'}</span></span>
                <span class="bot-wide">{BOT_AREA_LABEL[f.area]}</span>
                <span class="bot-text">
                  <button type="button" class="bot-pick strong" aria-expanded={botOpen?.id === f.id} onclick={() => (botOpenId = botOpen?.id === f.id ? null : f.id)}>{f.title}</button>
                  {#if botDetail(f)}<span class="bot-detail">{botDetail(f)}</span>{/if}{#if f.status === 'open' && f.error}<span class="bot-error">{f.error}</span>{/if}
                </span>
                <span>{botStatus(f)}</span>
                <span class="bot-wide">{fmt(botWhen(f))}</span>
                <span class="row-act bot-act bot-wide">{@render botActions(f, false)}</span>
              </div>
            {/each}
          </div>
          {#if botOpen}
            {@const f = botOpen}
            <div class="detail-panel-wrap">
              <div class="panel">
                <div class="panel-header">
                  <b class="panel-title">{f.title}</b>
                  <button class="close-btn" type="button" aria-label="패널 닫기" onclick={() => (botOpenId = null)}>✕</button>
                </div>
                <div class="panel-body">
                  <div class="ipd">
                    <dl class="ipd-facts">
                      <div><dt>등급</dt><dd>{SEVERITY_LABEL[f.severity] ?? '-'}</dd></div>
                      <div><dt>구분</dt><dd>{BOT_AREA_LABEL[f.area]}</dd></div>
                      <div><dt>상태</dt><dd>{botStatus(f)}</dd></div>
                      <div><dt>확인 시각</dt><dd>{fmt(botWhen(f))}</dd></div>
                    </dl>
                    {#if botDetail(f)}<p class="bot-full">{botDetail(f)}</p>{/if}
                    {#if f.status === 'open' && f.error}<p class="bot-error">{f.error}</p>{/if}
                    <div class="row-act bot-act bot-panel-act">{@render botActions(f, true)}</div>
                  </div>
                </div>
              </div>
            </div>
          {/if}
          </div>
          {#if botTotalPages > 1}
            <CmsPagination page={botPage} totalPages={botTotalPages} onpage={(p) => (botPageWanted = p)} variant="bottom" ariaLabel="보안봇 결과 페이지 탐색" />
          {/if}
        {/if}
        <form class="settings-form alert-form" method="POST" action="?/saveBotSettings" use:enhance={submit} use:trackDirty={{ key: botKey, set: (d) => (botDirty = d) }}>
          <label class="check"><input type="checkbox" name="bot_enabled" checked={view.bot.enabled} disabled={!data.canManage} /> 1시간마다 정기 점검</label>
          <label class="check"><input type="checkbox" name="bot_alert" checked={view.bot.alertEnabled} disabled={!data.canManage} /> 위험 등급이 새로 나오면 긴급 경보(푸시·문자) 발송</label>
          {#if view.bot.probeEnabled !== null}
            <input type="hidden" name="bot_probe_field" value="1" />
            <label class="check"><input type="checkbox" name="bot_probe" checked={view.bot.probeEnabled} disabled={!data.canManage} /> 하루 한 번 로그인 없이 관리 화면·관리 기능 두드려 보기</label>
          {/if}
          {#if data.canManage}
            <div class="form-actions"><button type="submit" class="btn-primary" disabled={!botDirty}>보안봇 설정 저장</button></div>
          {/if}
        </form>
      </section>
    {/if}

    <section class="setting-section">
      <h3 class="sub-title">유형별 · 시간대별</h3>
      <div class="two-col">
        <div>
          {#if view.summary.by_category.length === 0}
            <p class="no-data">탐지된 징후가 없습니다.</p>
          {:else}
            <CmsStatBarsH3D items={categoryBars} unit="건" />
          {/if}
        </div>
        <div>
          {#if timeSegments.length === 0}
            <p class="no-data">기록이 없습니다.</p>
          {:else}
            <CmsStatBars3D compact label="시간대별 탐지 건수" unit="건" centerValue={view.summary.total} segments={timeSegments} />
          {/if}
        </div>
      </div>
    </section>

    <div class="list-grid" class:has-expanded={expanded !== null}>
    <section id="sec-list-ip" class="setting-section list-card" class:expanded={expanded === 'ip'}>
      {@render edges('ip', '위험 접속지 상위')}
      <div class="section-head list-head">
        <h3 class="sub-title flat">위험 접속지 상위</h3>
        <span class="section-badge num" title="{view.topIps.total.toLocaleString()}곳" aria-label="{view.topIps.total.toLocaleString()}곳">{view.topIps.total.toLocaleString()}</span>
      </div>
      {#if view.topIps.rows.length === 0}
        <p class="no-data">기간 내 탐지된 접속지가 없습니다.</p>
      {:else}
        <div class="rt-list">
          <div class="rt-row rt-head ip-row">
            {@render sortHead('접속지', data.ipSort.key === 'ip', data.ipSort.desc, () => sortIp('ip'))}
            {@render sortHead('점수', data.ipSort.key === 'score', data.ipSort.desc, () => sortIp('score'))}
            {@render sortHead('건수', data.ipSort.key === 'events', data.ipSort.desc, () => sortIp('events'))}
            <span class="wide-only">유형</span>
            {@render sortHead('마지막 탐지', data.ipSort.key === 'last_at', data.ipSort.desc, () => sortIp('last_at'), 'wide-only')}
            <span></span>
          </div>
          {#each view.topIps.rows as r (r.ip)}
            <div class="rt-row ip-row">
              <span class="mono reason" title={r.ip}>{r.ip}</span>
              <span class="strong">{r.score}</span>
              <span>{r.events}건</span>
              <span class="chips wide-only">{#each r.categories as c (c)}<span class="chip">{CATEGORY_LABEL[c] ?? c}</span>{/each}</span>
              <span class="wide-only">{fmt(r.last_at)}</span>
              <span class="row-act">
                {#if r.blocked}
                  <span class="badge badge-error">차단 중</span>
                {:else if data.canManage}
                  <form method="POST" action="?/block" use:enhance={submit}>
                    <input type="hidden" name="ip" value={r.ip} />
                    <input type="hidden" name="minutes" value="1440" />
                    <input type="hidden" name="reason" value="대시보드에서 수동 차단(점수 {r.score})" />
                    <button type="submit" class="btn-mini">24시간 차단</button>
                  </form>
                {/if}
              </span>
            </div>
          {/each}
        </div>
        {#if view.topIps.totalPages > 1}
          <CmsPagination page={view.topIps.page} totalPages={view.topIps.totalPages} onpage={(p) => goToPage('ipPage', p)} variant="bottom" ariaLabel="위험 접속지 페이지 탐색" />
        {/if}
      {/if}
    </section>

    <section id="sec-list-blk" class="setting-section list-card" class:expanded={expanded === 'blk'}>
      {@render edges('blk', '차단 목록')}
      <div class="section-head list-head">
        <h3 class="sub-title flat">차단 목록</h3>
        <span class="section-badge num" title="{view.blocks.length.toLocaleString()}곳" aria-label="{view.blocks.length.toLocaleString()}곳">{view.blocks.length.toLocaleString()}</span>
      </div>
      {#if view.blocks.length === 0}
        <p class="no-data">차단한 접속지가 없습니다.</p>
      {:else}
        <div class="rt-list">
          <div class="rt-row rt-head blk-row">
            {@render sortHead('접속지', blkSort.key === 'ip', blkSort.desc, () => sortBlk('ip'))}
            {@render sortHead('구분', blkSort.key === 'source', blkSort.desc, () => sortBlk('source'), 'wide-only')}
            {@render sortHead('사유', blkSort.key === 'reason', blkSort.desc, () => sortBlk('reason'), 'wide-only')}
            {@render sortHead('기간', blkSort.key === 'expiresAt', blkSort.desc, () => sortBlk('expiresAt'))}
            <span></span>
          </div>
          {#each blkRows as b (b.ip)}
            <div class="rt-row blk-row">
              <span class="mono reason" title={b.ip}>{b.ip}</span>
              <span class="wide-only"><span class="badge {b.source === 'auto' ? 'badge-warn' : 'badge-info'}">{b.source === 'auto' ? '자동' : '수동'}</span></span>
              <span class="reason wide-only">{b.reason ?? '-'}</span>
              <span class:blk-ended={b.endedAt !== null}>{b.endedAt ? `${fmt(b.endedAt)} ${b.released ? '해제' : '종료'}` : expiresLabel(b.expiresAt)}</span>
              <span class="row-act">
                {#if data.canManage && b.endedAt === null}
                  <button type="button" class="btn-mini" popovertarget="blk-menu-{b.ip}">해제</button>
                  <form id="blk-menu-{b.ip}" class="blk-menu" popover="auto" method="POST" action="?/changeBlock" use:enhance={submitBlockMenu} onbeforetoggle={placeBlockMenu}>
                    <input type="hidden" name="ip" value={b.ip} />
                    <button type="submit" class="blk-menu-item" formaction="?/unblock">해제</button>
                    <span class="blk-menu-label">차단</span>
                    {#each BLOCK_MENU as m (m.minutes)}
                      <button type="submit" class="blk-menu-item" name="minutes" value={m.minutes}>{m.label}</button>
                    {/each}
                  </form>
                {/if}
                {@render detailToggle(`blk:${b.ip}`, b.ip)}
              </span>
            </div>
            {#if openRow === `blk:${b.ip}`}
              {#if openProfile}{@render ipDetail(openProfile)}{:else}<p class="no-data">불러오는 중입니다.</p>{/if}
            {/if}
          {/each}
        </div>
        {#if blkTotalPages > 1}
          <CmsPagination page={blkPage} totalPages={blkTotalPages} onpage={(p) => (blkPageWanted = p)} variant="bottom" ariaLabel="차단 목록 페이지 탐색" />
        {/if}
      {/if}

      {#if data.canManage}
        <form class="inline-form" method="POST" action="?/block" use:enhance={submitManualBlock}>
          <input class="field" name="ip" placeholder="차단할 IP 주소" bind:value={blockIpInput} maxlength="64" autocomplete="off" required />
          <select class="field" name="minutes" aria-label="차단 기간">
            <option value="60">1시간</option>
            <option value="1440" selected>24시간</option>
            <option value="10080">7일</option>
            <option value="0">해제 전까지</option>
          </select>
          <input class="field grow" name="reason" placeholder="사유(선택)" maxlength="200" autocomplete="off" />
          <button type="submit" class="btn-primary">수동 차단</button>
        </form>
      {/if}
    </section>

    <section id="sec-list-ev" class="setting-section list-card" class:expanded={expanded === 'ev'}>
      {@render edges('ev', '최근 탐지 기록')}
      <div class="section-head list-head">
        <h3 class="sub-title flat">최근 탐지 기록</h3>
        <span class="section-badge num" title="{view.events.total.toLocaleString()}건" aria-label="{view.events.total.toLocaleString()}건">{view.events.total.toLocaleString()}</span>
      </div>
      {#if view.events.rows.length === 0}
        <p class="no-data">탐지 기록이 없습니다.</p>
      {:else}
        <div class="rt-list">
          <div class="rt-row rt-head ev-row">
            {@render sortHead('시각', data.evSort.key === 'created_at', data.evSort.desc, () => sortEv('created_at'))}
            {@render sortHead('접속지', data.evSort.key === 'ip_address', data.evSort.desc, () => sortEv('ip_address'))}
            {@render sortHead('유형', data.evSort.key === 'category', data.evSort.desc, () => sortEv('category'), 'wide-only')}
            {@render sortHead('징후', data.evSort.key === 'signature', data.evSort.desc, () => sortEv('signature'), 'wide-only')}
            {@render sortHead('등급', data.evSort.key === 'severity', data.evSort.desc, () => sortEv('severity'))}
            {@render sortHead('경로', data.evSort.key === 'path', data.evSort.desc, () => sortEv('path'), 'wide-only')}
            <span></span>
          </div>
          {#each view.events.rows as e (e.id)}
            <div class="rt-row ev-row">
              <span>{fmt(e.created_at, kstSec)}</span>
              <span class="mono reason" title={e.ip_address}>{e.ip_address}</span>
              <span class="wide-only">{CATEGORY_LABEL[e.category] ?? e.category}</span>
              <span class="mono small wide-only">{e.signature}</span>
              <span><span class="badge {SEVERITY_BADGE[e.severity] ?? 'badge-info'}">{SEVERITY_LABEL[e.severity] ?? '-'}</span></span>
              <span class="reason mono small wide-only">{e.path ?? '-'}</span>
              <span class="row-act">{@render detailToggle(`ev:${e.id}`, e.ip_address)}</span>
            </div>
            {#if openRow === `ev:${e.id}`}
              {@const d = eventDetail(e, openProfile)}
              <div class="ipd"><ol class="ipd-list">{@render actItem(d.event, d.running, d.gap)}</ol></div>
              {#if openProfile}{@render ipDetail(openProfile)}{:else}<p class="no-data">불러오는 중입니다.</p>{/if}
            {/if}
          {/each}
        </div>
        {#if view.events.totalPages > 1}
          <CmsPagination page={view.events.page} totalPages={view.events.totalPages} onpage={(p) => goToPage('evPage', p)} variant="bottom" ariaLabel="탐지 기록 페이지 탐색" />
        {/if}
      {/if}
    </section>
    </div>

    {#if view.chips}
      <section class="setting-section">
        <div class="section-head alert-head">
          <h3 class="sub-title flat">필터 칩</h3>
          <span class="section-badge num" title="적용 중 {chipActive.toLocaleString()}개" aria-label="적용 중 {chipActive.toLocaleString()}개">{chipActive.toLocaleString()}</span>
          <span class="chip-note">자동 적용 {view.chips.auto ? '켜짐' : '꺼짐'}</span>
          {#if data.canManage}
            <form class="head-act" method="POST" action="?/chipAuto" use:enhance={submit}>
              <input type="hidden" name="on" value={view.chips.auto ? '0' : '1'} />
              <button type="submit" class="btn-mini on-white">{view.chips.auto ? '자동 적용 끄기' : '자동 적용 켜기'}</button>
            </form>
          {/if}
        </div>
        {#if view.chips.rows.length === 0}
          <p class="no-data">아직 만들어진 칩이 없습니다.</p>
        {:else}
          <div class="rt-list">
            <div class="rt-row rt-head chip-row"><span>상태</span><span>조건</span><span>대응</span><span>걸린 횟수</span><span>보호 대상</span><span>구분</span><span></span></div>
            {#each view.chips.rows as c (c.id)}
              <div class="rt-row chip-row" class:chip-off={c.status === 'off'}>
                <span><span class="badge {c.status === 'active' ? 'badge-error' : c.status === 'shadow' ? 'badge-info' : ''}">{CHIP_STATUS_LABEL[c.status]}</span></span>
                <span class="reason" title={c.note ?? c.label}>{c.label}</span>
                <span>{c.action === 'throttle' ? '속도 제한' : `가산점 ${c.score}`}</span>
                <span>{c.hits.toLocaleString()}회 · {c.visitors.toLocaleString()}곳</span>
                <span>{c.guarded.toLocaleString()}회</span>
                <span><span class="badge {c.source === 'auto' ? 'badge-warn' : 'badge-info'}">{c.source === 'auto' ? '자동' : '수동'}</span></span>
                <span class="row-act chip-act">
                  {#if data.canManage}
                    {#each CHIP_NEXT[c.status] as n (n.status)}
                      <form method="POST" action="?/chipStatus" use:enhance={submit}>
                        <input type="hidden" name="id" value={c.id} />
                        <button type="submit" class="btn-mini" class:btn-mini-main={n.status === 'active'} name="status" value={n.status}>{n.label}</button>
                      </form>
                    {/each}
                  {/if}
                </span>
              </div>
            {/each}
          </div>
        {/if}
      </section>
    {/if}

    {#if view.alert}
      <section class="setting-section">
        <div class="section-head alert-head">
          <h3 class="sub-title flat">긴급 경보</h3>
          {#if view.alert.status}<span class="section-badge num" title="수신 {view.alert.status.recipients}명" aria-label="수신 {view.alert.status.recipients}명">{view.alert.status.recipients}</span>{/if}
          {#if data.canManage}
            <form class="head-act" method="POST" action="?/testAlert" use:enhance={submit}>
              <button type="submit" class="btn-mini on-white">내게 시험 발송</button>
            </form>
          {/if}
        </div>
        {#each alertWarnings as w (w)}
          <p class="error-bar" role="alert">{w}</p>
        {/each}
        {#if view.alert.logs.length === 0}
          <p class="no-data">발송된 경보가 없습니다.</p>
        {:else}
          <div class="rt-list">
            <div class="rt-row rt-head al-row"><span>시각</span><span>구분</span><span>유형</span><span>접속지</span><span>전달</span></div>
            {#each view.alert.logs as a (a.id)}
              <div class="rt-row al-row">
                <span>{fmt(a.created_at)}</span>
                <span><span class="badge {ALERT_KIND_BADGE[a.kind] ?? 'badge-info'}">{ALERT_KIND_LABEL[a.kind] ?? a.kind}</span></span>
                <span>{a.reason === 'auto_block' ? '자동 차단 · ' : ''}{a.category ? (CATEGORY_LABEL[a.category] ?? a.category) : '-'}</span>
                <span class="mono">{a.ip_masked ?? '-'}</span>
                <span>푸시 {a.push_sent} · 문자 {a.sms_sent} / 수신 {a.recipient_count}명{a.failed > 0 ? ` · 실패 ${a.failed}` : ''}</span>
              </div>
            {/each}
          </div>
        {/if}
        <form class="settings-form alert-form" method="POST" action="?/saveAlertSettings" use:enhance={submit} use:trackDirty={{ key: alertKey, set: (d) => (alertDirty = d) }}>
          <label class="check"><input type="checkbox" name="alert_enabled" checked={view.alert.settings.enabled} disabled={!data.canManage} /> 공격 의심 시 매니저 이상 전원에게 경보</label>
          <label class="check"><input type="checkbox" name="alert_push" checked={view.alert.settings.push} disabled={!data.canManage} /> 푸시</label>
          <label class="check"><input type="checkbox" name="alert_sms" checked={view.alert.settings.sms} disabled={!data.canManage} /> 문자</label>
          <div class="num-grid">
            <label>같은 접속지 재경보 간격(분)<input class="field" type="number" name="alert_cooldown_minutes" min="10" max="1440" value={view.alert.settings.cooldownMinutes} disabled={!data.canManage} /></label>
          </div>
          {#if data.canManage}
            <div class="form-actions"><button type="submit" class="btn-primary" disabled={!alertDirty}>경보 설정 저장</button></div>
          {/if}
        </form>
      </section>
    {/if}

    {#if data.settings}
      <section class="setting-section">
        <h3 class="sub-title">방어 설정</h3>
        <form class="settings-form" method="POST" action="?/saveSettings" use:enhance={submit} use:trackDirty={{ key: defenseKey, set: (d) => (defenseDirty = d) }}>
          <label class="check"><input type="checkbox" name="enabled" checked={data.settings.enabled} disabled={!data.canManage} /> 보안 관제 사용</label>
          <label class="check"><input type="checkbox" name="auto_block" checked={data.settings.autoBlock} disabled={!data.canManage} /> 위험 접속지 자동 차단</label>
          <input type="hidden" name="rate_limit_field" value="1" />
          <label class="check"><input type="checkbox" name="rate_limit_enabled" checked={data.rateLimitEnabled} disabled={!data.canManage} /> 요청 횟수 제한 사용</label>
          {#if data.respondEnabled !== null}
            <input type="hidden" name="respond_field" value="1" />
            <label class="check"><input type="checkbox" name="respond_enabled" checked={data.respondEnabled} disabled={!data.canManage} /> 학습 자동 대응 사용</label>
          {/if}
          <div class="num-grid">
            <label>차단 기준 점수<input class="field" type="number" name="block_threshold" min="20" max="1000" value={data.settings.blockThreshold} disabled={!data.canManage} /></label>
            <label>점수 합산 구간(분)<input class="field" type="number" name="window_minutes" min="1" max="120" value={data.settings.windowMinutes} disabled={!data.canManage} /></label>
            <label>자동 차단 시간(분)<input class="field" type="number" name="block_minutes" min="1" max="10080" value={data.settings.blockMinutes} disabled={!data.canManage} /></label>
          </div>
          <label class="block-label">예외 IP (쉼표·줄바꿈으로 구분, 차단하지 않음)
            <textarea class="field" name="allow_ips" rows="2" disabled={!data.canManage}>{data.settings.allowIps.join(', ')}</textarea>
          </label>
          {#if data.canManage}
            <div class="form-actions"><button type="submit" class="btn-primary" disabled={!defenseDirty}>설정 저장</button></div>
          {/if}
        </form>
      </section>
    {/if}

    <section class="setting-section">
      <div class="section-head alert-head">
        <h3 class="sub-title flat">업데이트</h3>
        <span class="section-badge">{GUARD_UPDATES[0].version}</span>
      </div>
      <div class="rt-row rt-head upd-row upd-head"><span>버전</span><span>배포일</span><span>내용</span></div>
      <div class="rt-list upd-list">
        {#each GUARD_UPDATES as u (u.version)}
          <div class="rt-row upd-row"><span>{u.version}</span><span>{u.date}</span><span class="upd-text">{u.items.join(' · ')}</span></div>
        {/each}
      </div>
    </section>
  </div>
</div>

<style>
  .page-wrap { flex: 1; overflow-y: auto; padding: 32px 16px; min-width: 0; }
  .sections { display: flex; flex-direction: column; gap: 32px; }
  .setting-section { background: var(--cs-white); border-radius: var(--cms-radius-lg); padding: 34px 32px; }
  .section-head { display: flex; align-items: center; gap: 10px; margin-bottom: 6px; }
  .ring-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 14px; }
  /* 한 그래프에 마우스를 올리면 옆 카드는 살짝 물러나 올린 쪽이 부각된다(스타일만 바뀜 — 스크립트·추가 계산 없음) */
  .ring-grid:has(> :global(.raised)) > :global(:not(.raised)) {
    transform: scale(0.95);
    opacity: 0.7;
  }
  .section-title { font: var(--text-pc-menu-kr-20); color: var(--cs-dark); margin: 0; }
  .sub-title { font: var(--text-pc-menu-kr-20); color: var(--cs-dark); margin: 0 0 18px; }
  /* 숫자만 담는 원형 배지 — 뜻은 aria-label·title 로 남긴다 */
  .section-badge.num { display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box; min-width: 32px; height: 32px; padding: 0 4px; line-height: 1; font-variant-numeric: tabular-nums; }
  .section-badge {
    background: var(--cs-lilac); color: var(--cs-purple); font: var(--text-pc-body-14); font-weight: 700;
    padding: 2px 10px; border-radius: var(--radius-full); white-space: nowrap;
  }
  .error-bar {
    background: var(--cs-bg-error); border-left: 3px solid var(--cs-red-badge); border-radius: var(--radius-sm);
    padding: 8px 12px; font: var(--text-m-script-12); color: var(--cs-error); margin: 12px 0;
  }
  .no-data { text-align: center; padding: 32px 20px; font: var(--text-m-script-14); color: var(--cs-text-light); margin: 0; }
  .view-tabs { display: flex; margin-left: auto; }
  .period-tabs { display: flex; }
  .filter-row { display: flex; gap: 0; margin: 0 0 20px; border-bottom: 1px solid #ECEBF4; }
  .filter-tab {
    width: 96px; height: 40px; background: transparent; border: none; border-bottom: 2px solid transparent;
    font: var(--text-pc-body-14); color: var(--cs-text-mid); cursor: pointer; transition: color 0.12s, border-color 0.12s;
  }
  .filter-tab:hover { color: var(--cs-text); }
  .filter-tab.active { color: var(--cs-purple); border-bottom-color: var(--cs-purple); font-weight: 700; }

  .two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 32px; }
  @media (max-width: 900px) { .two-col { grid-template-columns: 1fr; } }

  .rt-list { display: flex; flex-direction: column; gap: 6px; overflow-x: auto; }
  .list-card .rt-list { gap: 12px; }
  .rt-row {
    display: grid; align-items: center; gap: 12px; min-width: 760px;
    padding: 10px 18px; background: var(--cs-surface-gray); border-radius: var(--cms-radius-sm);
    font: var(--text-pc-body-14); color: var(--cs-text);
  }
  .rt-head { background: transparent; color: var(--cs-text-mid); padding-top: 0; padding-bottom: 0; }

  /* 목록 3개 병렬 — 늘린 목록은 첫 줄 전체, 나머지 둘은 아래 줄에 나란히 */
  .list-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 32px 20px; }
  .list-grid.has-expanded { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .list-card { position: relative; container-type: inline-size; min-width: 0; padding: 34px 24px; scroll-margin: 20px; }
  .list-card.expanded { grid-column: 1 / -1; order: -1; padding: 34px 32px; }
  /* 박스 좌우 가장자리 = 늘리기 손잡이(모서리 둥근 부분 제외) */
  .edge {
    position: absolute; top: 30px; bottom: 30px; width: 16px; padding: 0; border: none; background: transparent; cursor: ew-resize; touch-action: pan-y;
    display: flex; align-items: center; justify-content: center;
  }
  .edge-left { left: 0; }
  .edge-right { right: 0; }
  .edge::after { content: ''; width: 5px; height: 56px; border-radius: var(--radius-full); background: var(--cs-lilac); transition: background 0.15s; }
  .edge:hover::after, .edge-active::after, .edge:focus-visible::after { background: var(--cs-purple); }
  /* 좁을 때는 핵심 칸만, 넓을 때(늘려보기) 전체 칸 */
  .list-card .rt-row { min-width: 0; gap: 10px; padding-left: 12px; padding-right: 12px; }
  .list-card .wide-only { display: none; }
  .ip-row { grid-template-columns: minmax(0, 1fr) 44px 44px 76px; }
  .blk-row { grid-template-columns: minmax(0, 1fr) 116px 62px; white-space: nowrap; }
  .ev-row { grid-template-columns: 114px minmax(0, 1fr) 50px 26px; }
  @container (min-width: 900px) {
    .list-card .rt-row { gap: 12px; padding-left: 18px; padding-right: 18px; }
    .list-card .wide-only { display: inline; }
    .list-card .chips.wide-only { display: flex; }
    .list-card .reason.wide-only { display: block; }
    .ip-row { grid-template-columns: 150px 60px 70px 1.6fr 110px 110px; }
    .blk-row { grid-template-columns: 150px 70px 1.6fr 160px 80px; }
    .ev-row { grid-template-columns: 130px 140px 130px 190px 70px minmax(0, 1fr) 26px; }
  }
  /* 표 머리글 정렬 버튼 (cms-uiux.md §7-13 표 헤더 정렬) */
  .th-sort {
    display: inline-flex; align-items: center; gap: 4px; margin: 0 -6px; padding: 4px 6px; border: none; border-radius: var(--radius-sm);
    background: transparent; font: inherit; color: inherit; white-space: nowrap; cursor: pointer; transition: background 0.12s;
  }
  .th-sort:hover { background: rgba(59,47,138,0.08); }
  .th-sort-active { color: var(--cs-purple); }
  .th-sort-arrow { display: inline-flex; align-items: center; }
  .th-sort-arrow-off { opacity: 0.5; }
  .al-row { grid-template-columns: 110px 70px 1.2fr 150px 1.6fr; }
  .bot-row { position: relative; grid-template-columns: 56px 100px minmax(0, 1fr) 76px 96px minmax(150px, auto); }
  .bot-last { font: var(--text-pc-script-12); color: var(--cs-text-light); }
  .bot-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  /* 목록은 한 줄 요약(말줄임) — 전체 내용은 우측 패널 */
  .bot-detail { font: var(--text-pc-script-12); color: var(--cs-text-mid); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bot-pick { padding: 0; border: none; background: transparent; font: inherit; font-weight: 700; color: inherit; text-align: left; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bot-pick::after { content: ''; position: absolute; inset: 0; }
  .bot-row .bot-act { position: relative; z-index: 1; }
  .bot-on { background: var(--cs-lilac); }
  .bot-full { font: var(--text-pc-script-12); line-height: 1.8; color: var(--cs-text); overflow-wrap: anywhere; }
  .bot-panel-act { justify-content: flex-start; }
  /* 패널이 열리면 목록은 등급·내용·상태만 */
  .bot-narrow .rt-row { min-width: 0; }
  .bot-narrow .bot-row { grid-template-columns: 56px minmax(0, 1fr) 76px; }
  .bot-narrow .bot-wide { display: none; }

  /* 목록 + 우측 상세 패널 (cms-uiux.md §1 목록카드+DetailPanel 4:6, 닫기 §0-10-A close-red) */
  .content-area { display: flex; gap: 16px; min-height: 0; }
  .content-area > .bot-list { flex: 4; min-width: 0; }
  .bot-list { gap: 12px; }
  .detail-panel-wrap { flex: 6; min-width: 0; position: sticky; top: 16px; align-self: flex-start; }
  .panel {
    max-height: calc(100vh - 126px); overflow: hidden; display: flex; flex-direction: column;
    background: var(--cs-white); border-radius: var(--cms-radius-md); box-shadow: 0px 1px 4px rgba(0,0,0,0.06);
  }
  .panel-header { flex-shrink: 0; display: flex; align-items: center; gap: 8px; padding: 16px 20px 0; }
  .panel-title { font: var(--text-pc-body-14); color: var(--cs-text); overflow-wrap: anywhere; }
  .panel-body { flex: 1; min-height: 0; overflow-y: auto; display: block; padding: 16px 20px 20px; }
  .close-btn {
    margin-left: auto; flex-shrink: 0;
    width: 28px; height: 28px; min-height: 28px;
    display: flex; align-items: center; justify-content: center;
    background: transparent; border: none; border-radius: var(--radius-sm);
    color: var(--cs-text-light); font-size: 14px; cursor: pointer;
    transition: background 0.12s, color 0.12s;
  }
  .close-btn:hover { background: rgba(255,53,53,0.08); color: var(--cs-red-badge); }
  .bot-error { font: var(--text-pc-script-12); color: var(--cs-error); }
  .bot-dev { font: var(--text-pc-script-12); color: var(--cs-text-mid); white-space: nowrap; }
  .bot-act { gap: 6px; align-items: center; }
  .bot-closed { opacity: 0.6; }
  .upd-row { grid-template-columns: 70px 100px minmax(0, 1fr); }
  .upd-text { font-weight: 400; }
  /* 내역은 4줄 높이까지만 보이고 그 아래는 카드 안에서 스크롤한다 */
  .upd-head { margin-bottom: 6px; }
  .upd-list { max-height: 210px; overflow-y: auto; }
  .chip-row { grid-template-columns: 60px minmax(0, 1fr) 90px 130px 80px 60px 130px; white-space: nowrap; }
  .chip-act { gap: 6px; }
  .chip-note { font: var(--text-pc-script-12); color: var(--cs-text-light); }
  .chip-off { opacity: 0.6; }
  .btn-mini.btn-mini-main { background: var(--cs-purple); color: var(--cs-white); }
  .btn-mini.btn-mini-main:hover { background: var(--crazy-shot-purple-80); }
  .btn-mini:disabled { cursor: default; opacity: 0.6; }
  .alert-head, .list-head { margin-bottom: 18px; }
  .sub-title.flat { margin: 0; }
  .head-act { margin: 0 0 0 auto; }
  .alert-form { margin-top: 24px; }
  .mono { font-family: monospace; }
  .small { font-size: 12px; }
  .strong { font-weight: 700; }
  .reason { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .chips { display: flex; flex-wrap: wrap; gap: 4px; }
  .chip { background: var(--cs-white); border-radius: var(--radius-sm); padding: 1px 8px; font: var(--text-pc-script-12); color: var(--cs-text-mid); white-space: nowrap; }
  .row-act { display: flex; justify-content: flex-end; }
  .row-act form { margin: 0; }
  /* 차단 접속지 행위 기록(아코디언) — 좁으면 세로로 쌓고, 늘려보면 한 줄에 시각·한 일·점수 */
  .blk-menu {
    position: fixed; inset: auto; margin: 0; min-width: 96px; padding: 4px; border: none; border-radius: var(--cms-radius-sm);
    background: var(--cs-white); box-shadow: 0 8px 24px rgba(16, 11, 50, 0.12);
  }
  .blk-menu:popover-open { display: flex; flex-direction: column; }
  .blk-menu-item {
    padding: 8px 10px; border: none; border-radius: var(--cms-radius-sm); background: transparent; font: var(--text-pc-script-12); color: var(--cs-text);
    text-align: left; white-space: nowrap; cursor: pointer; transition: background 0.1s;
  }
  .blk-menu-item:hover { background: var(--cs-lilac); }
  .blk-menu-label { padding: 8px 10px 2px; font: var(--text-pc-script-12); color: var(--cs-text-mid); }
  .blk-ended { color: var(--cs-text-mid); }
  .blk-toggle {
    display: flex; align-items: center; justify-content: center; width: 26px; height: 26px; margin-right: -6px; padding: 0; border: none; border-radius: var(--radius-sm);
    background: transparent; cursor: pointer; transition: background 0.12s;
  }
  .blk-toggle:hover { background: rgba(59,47,138,0.08); }
  .ipd { display: flex; flex-direction: column; gap: 14px; padding: 16px; border-radius: var(--cms-radius-sm); background: var(--cs-surface-gray); font: var(--text-pc-script-12); line-height: 1.6; color: var(--cs-text); }
  .ipd p, .ipd dl, .ipd dd, .ipd ol, .ipd h4 { margin: 0; padding: 0; }
  .ipd-judge, .ipd-title { font-size: 13px; font-weight: 700; }
  .ipd-facts { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 10px 12px; }
  .ipd-facts dt { color: var(--cs-text-mid); }
  .ipd-origin { display: flex; flex-direction: column; gap: 6px; }
  .ipd-origin div { display: grid; grid-template-columns: 48px minmax(0, 1fr); gap: 8px; }
  .ipd-origin dt { color: var(--cs-text-mid); }
  .ipd-origin dd { overflow-wrap: anywhere; }
  .ipd-facts dd { font-weight: 700; }
  .ipd-chip { line-height: 1.8; }
  .ipd-list { display: flex; flex-direction: column; gap: 6px; list-style: none; }
  .ipd-list li { display: grid; gap: 6px 14px; padding: 12px; border-radius: var(--cms-radius-sm); background: var(--cs-white); }
  .ipd-when, .ipd-score { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 8px; }
  .ipd-what { display: flex; flex-direction: column; gap: 2px; min-width: 0; overflow-wrap: anywhere; }
  .ipd-raw { color: var(--cs-text-mid); }
  @container (min-width: 900px) {
    .ipd-list li { grid-template-columns: 130px minmax(0, 1fr) 130px; }
    .ipd-when, .ipd-score { flex-direction: column; align-items: flex-start; }
  }
  .badge {
    display: inline-flex; align-items: center; padding: 2px 8px; border-radius: var(--radius-sm);
    font: var(--text-pc-script-12); white-space: nowrap; line-height: 1.6;
  }
  .badge-error { background: rgba(255,53,53,0.10); color: var(--cs-red-badge); }
  .badge-warn  { background: rgba(255,69,0,0.08);  color: var(--cs-orange); }
  .badge-info  { background: rgba(59,47,138,0.08); color: var(--cs-purple); }

  /* 초소형 라운드 버튼형 (cms-uiux.md §0-10-C) */
  .btn-mini {
    flex-shrink: 0; font-size: 11px; font-weight: 600; padding: 5px 10px; border: none; border-radius: var(--radius-full);
    background: var(--cs-white); color: var(--cs-text-mid); cursor: pointer; white-space: nowrap; transition: background 0.15s, color 0.15s;
  }
  .btn-mini.on-white { background: var(--cs-surface-gray); }
  .btn-mini:hover, .btn-mini.on-white:hover { background: var(--cs-text-mid); color: var(--cs-white); }
  /* CTA 기본 (cms-uiux.md §0-10 ctaPrimary 44px) */
  .btn-primary {
    height: 44px; padding: 0 30px; border: none; border-radius: var(--radius-md); background: var(--crazy-shot-purple-100);
    color: var(--cs-white); font: var(--text-pc-body-14); font-weight: 700; cursor: pointer; white-space: nowrap; transition: background 0.15s;
  }
  .btn-primary:hover { background: var(--crazy-shot-purple-80); }

  .inline-form { display: flex; gap: 10px; margin-top: 20px; flex-wrap: wrap; align-items: center; }
  .field {
    height: 44px; padding: 0 14px; border: none; border-radius: var(--radius-md); background: var(--cs-surface-gray);
    font: var(--text-pc-body-14); color: var(--cs-text); box-sizing: border-box;
  }
  textarea.field { height: auto; padding: 10px 14px; width: 100%; resize: vertical; }
  .field.grow { flex: 1; min-width: 180px; }
  .settings-form { display: flex; flex-direction: column; gap: 16px; }
  .settings-form > :not(.form-actions) { max-width: 720px; }
  .form-actions { display: flex; justify-content: flex-end; }
  .check { display: flex; align-items: center; gap: 8px; font: var(--text-pc-body-14); color: var(--cs-text); }
  .num-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
  @media (max-width: 700px) { .num-grid { grid-template-columns: 1fr; } }
  .num-grid label, .block-label { display: flex; flex-direction: column; gap: 6px; font: var(--text-pc-script-12); color: var(--cs-text-mid); }
  .num-grid .field { width: 100%; }
</style>
