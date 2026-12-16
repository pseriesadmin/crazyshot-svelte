// guard/guard.ts — 요청 검사·기록·자동 차단 조립 (호스트는 getAdmin 등 의존만 주입한다 — 모듈 키트 코어)
//
// 흐름(hooks 한 곳에서 호출):  check(요청) →
//   ① 설정이 꺼져 있거나 사설 주소면 통과  ② 예외 IP 면 통과  ③ 차단 목록에 있으면 차단(403)
//   ④ 아니면 징후 탐지(경로·UA·공격 문자열·폭주) → 이벤트 기록 → 점수 합이 임계값 이상이면 자동 차단(다음 요청부터)
//   ⑤ 위험 등급(3) 징후·자동 차단 발동은 호스트의 긴급 경보(onAlert)로 넘긴다 — 중복 억제·수신자·발송은 호스트(alert.ts) 몫
// 안전장치: 모든 DB 오류는 통과(fail-open) · 사설 주소·예외 IP·현재 CMS 직원 접속지는 자동 차단하지 않는다.
import type { SupabaseClient } from '@supabase/supabase-js'
import { createBurstDetector, type BurstRule } from './burst'
import { isPrivateIp, normalizeIp, parseIpList } from './ip'
import { detectRequest, isExemptPath, queryForRecord } from './signatures'
import { blockIp, fetchActiveBlocks, fetchSettings, insertEvents, recentScore, type BlockedEntry } from './store'
import { DEFAULT_GUARD_SETTINGS, type Detection, type GuardAlert, type GuardEvent, type GuardSettings, type RequestInfo } from './types'

export interface GuardDeps {
  /** service_role 클라이언트 — 없으면(환경변수 없음) 검사를 하지 않는다 */
  getAdmin: () => SupabaseClient | null
  /** 자동 차단에서 제외할 접속지(예: 최근 로그인한 관리자 직원) — 선택 */
  getProtectedIps?: (admin: SupabaseClient) => Promise<string[]>
  /** 환경변수 등으로 고정한 예외 IP */
  envAllowIps?: string
  burstRules?: BurstRule[]
  now?: () => number
  /** 상태 캐시 시간(기본 30초) */
  stateTtlMs?: number
  /** 점수 높은 이벤트 기록을 기다리는 최대 시간(기본 1.5초) */
  recordWaitMs?: number
  /** 상태 조회를 기다리는 최대 시간(기본 1.5초) */
  stateWaitMs?: number
  /** 인스턴스당 분당 DB 기록 상한(기본 120) */
  maxPersistPerMin?: number
  /** 긴급 경보 처리(푸시·문자 등) — 위험 등급(3) 징후 기록·자동 차단 발동 시 호출. 실패·지연은 요청에 영향을 주지 않는다 */
  onAlert?: (alert: GuardAlert) => Promise<void>
  /** 경보 처리를 기다리는 최대 시간(기본 2초) */
  alertWaitMs?: number
  /**
   * 관제 작동 이상 알림 — 상태(설정·차단 목록) 조회 실패가 계속 이어져 검사가 통과 처리만 하고 있을 때 호출한다.
   * 인스턴스마다 따로 센다(여러 인스턴스의 중복 억제는 호스트 몫). 실패·지연은 요청에 영향을 주지 않는다.
   */
  onHealthAlert?: (info: GuardHealthInfo) => Promise<void>
  /** 실패가 이만큼 이어지면 알린다(기본 3분) */
  healthAlertAfterMs?: number
  /** 같은 인스턴스가 다시 알리기까지의 간격(기본 1시간) */
  healthAlertRepeatMs?: number
}

export interface GuardHealthInfo {
  /** 연속 실패 횟수 */
  failures: number
  /** 첫 실패부터 지금까지(ms) */
  failingForMs: number
}

export interface GuardVerdict {
  blocked: boolean
  /** 이번 요청에서 새로 탐지된 징후 */
  detections: Detection[]
}

const PASS: GuardVerdict = { blocked: false, detections: [] }

/** 주소 뒤쪽(쿼리)까지 기록할 만큼 뚜렷한 공격 징후인가 */
const showsAttack = (d: Detection): boolean => ['injection', 'probe', 'scanner'].includes(d.category) && d.severity >= 2

export function createGuard(deps: GuardDeps) {
  const now = deps.now ?? Date.now
  const ttl = deps.stateTtlMs ?? 30_000
  const recordWait = deps.recordWaitMs ?? 1500
  const stateWait = deps.stateWaitMs ?? 1500
  /** 인스턴스당 분당 DB 기록 상한 — 주소를 계속 바꾸는 폭주가 DB 쓰기를 키우지 못하게 한다(초과분은 기록 생략) */
  const maxPersistPerMin = deps.maxPersistPerMin ?? 120
  const alertWait = deps.alertWaitMs ?? 2000
  /** 같은 접속지의 경보 처리는 인스턴스에서 1분에 한 번만 부른다(최종 중복 억제는 호스트가 DB 로 한다) */
  const alertedAt = new Map<string, number>()
  const ALERT_LOCAL_MS = 60_000
  const MAP_CAP = 5000
  /** 기록 예산은 등급별로 따로 센다 — [0] 가벼운 징후(등급 1 이하) · [1] 주의 이상(등급 2~3). 가벼운 신호를 쏟아부어 위험 징후의 기록·차단·경보를 막는 것을 방지 */
  const budgets = [{ start: 0, used: 0 }, { start: 0, used: 0 }]
  const scoreCheckedAt = new Map<string, number>()
  const burst = createBurstDetector(deps.burstRules, now)
  const envAllow = parseIpList(deps.envAllowIps)

  let settings: GuardSettings = { ...DEFAULT_GUARD_SETTINGS }
  let blocked = new Map<string, number | null>() // ip → 만료 ms(null=해제 전까지)
  let loadedAt = 0
  let loading: Promise<void> | null = null
  let protectedIps = new Set<string>()
  let protectedAt = 0
  const dedupe = new Map<string, number>()
  const DEDUPE_MS = 60_000
  const healthAfter = deps.healthAlertAfterMs ?? 3 * 60_000
  const healthRepeat = deps.healthAlertRepeatMs ?? 60 * 60_000
  const HEALTH_MIN_FAILURES = 3
  /** 상태 조회 연속 실패 — failSince 0 = 정상 */
  let failSince = 0
  let failCount = 0
  let healthAlertedAt = 0

  /** 상태 조회 결과를 센다 — 한 번이라도 성공하면 처음부터. 실패가 이어지면 호스트에 알린다(기다리지 않는다) */
  function noteState(ok: boolean): void {
    if (ok) {
      failSince = 0
      failCount = 0
      return
    }
    const t = now()
    if (failSince === 0) failSince = t
    failCount++
    const onHealthAlert = deps.onHealthAlert
    if (!onHealthAlert || failCount < HEALTH_MIN_FAILURES || t - failSince < healthAfter) return
    if (healthAlertedAt !== 0 && t - healthAlertedAt < healthRepeat) return
    healthAlertedAt = t
    const info: GuardHealthInfo = { failures: failCount, failingForMs: t - failSince }
    void Promise.resolve()
      .then(() => onHealthAlert(info))
      .catch((err: unknown) => console.error('[guard] 작동 이상 알림 실패(무시):', err instanceof Error ? err.message : 'unknown'))
  }

  async function refresh(): Promise<void> {
    const admin = deps.getAdmin()
    if (!admin) return
    try {
      const [s, list] = await Promise.all([fetchSettings(admin), fetchActiveBlocks(admin)])
      settings = s
      blocked = new Map(list.map((b: BlockedEntry) => [b.ip, b.expiresAt ? new Date(b.expiresAt).getTime() : null]))
      noteState(true)
    } catch (err) {
      console.error('[guard] 상태 조회 실패(통과 처리):', err instanceof Error ? err.message : 'unknown')
      noteState(false)
    } finally {
      // 실패해도 같은 시간 동안은 다시 조회하지 않는다 — 장애 중 요청마다 DB 를 두드리지 않게
      loadedAt = now()
    }
  }

  /** 상태 조회가 느려도 요청을 오래 붙잡지 않는다 — 지연되면 마지막 캐시(없으면 기본값)로 계속 진행하고 조회는 뒤에서 마무리(stale-while-revalidate) */
  async function ensureState(): Promise<void> {
    if (now() - loadedAt < ttl) return
    if (!loading) loading = refresh().finally(() => { loading = null })
    await withTimeout(loading, stateWait)
  }

  function isAllowed(ip: string): boolean {
    return isPrivateIp(ip) || envAllow.includes(ip) || settings.allowIps.includes(ip)
  }

  function isCurrentlyBlocked(ip: string): boolean {
    if (!blocked.has(ip)) return false
    const exp = blocked.get(ip) ?? null
    if (exp !== null && exp <= now()) {
      blocked.delete(ip)
      return false
    }
    return true
  }

  function sweepDedupe(t: number): void {
    if (dedupe.size > 3000) for (const [k, v] of dedupe) if (t - v >= DEDUPE_MS) dedupe.delete(k)
    if (dedupe.size > MAP_CAP) dedupe.clear() // 하드 상한 — 신선한 키만 쌓이는 공격에도 메모리가 커지지 않게
    if (scoreCheckedAt.size > MAP_CAP) scoreCheckedAt.clear()
    if (alertedAt.size > MAP_CAP) alertedAt.clear()
  }

  /** 분당 기록 예산(등급별) — 초과하면 이번 이벤트는 DB 에 쓰지 않는다 */
  function takeBudget(severe: boolean): boolean {
    const b = budgets[severe ? 1 : 0]
    const t = now()
    if (t - b.start >= 60_000) {
      b.start = t
      b.used = 0
    }
    if (b.used >= maxPersistPerMin) return false
    b.used++
    return true
  }

  async function loadProtected(admin: SupabaseClient): Promise<void> {
    if (!deps.getProtectedIps || now() - protectedAt < 5 * 60_000) return
    protectedAt = now()
    try {
      protectedIps = new Set((await deps.getProtectedIps(admin)).map(normalizeIp).filter(Boolean))
    } catch {
      /* 조회 실패 — 이전 값 유지 */
    }
  }

  /** 자동 차단했으면 그때의 점수 합, 아니면 null */
  async function maybeAutoBlock(admin: SupabaseClient, ip: string): Promise<number | null> {
    if (!settings.autoBlock || isCurrentlyBlocked(ip) || isAllowed(ip)) return null
    await loadProtected(admin)
    if (protectedIps.has(ip)) return null
    const lastCheck = scoreCheckedAt.get(ip)
    if (lastCheck !== undefined && now() - lastCheck < 10_000) return null // IP당 10초에 한 번만 점수 합계 조회
    scoreCheckedAt.set(ip, now())
    const total = await recentScore(admin, ip, settings.windowMinutes)
    if (total < settings.blockThreshold) return null
    await blockIp(admin, {
      ip,
      reason: `자동 차단 — 최근 ${settings.windowMinutes}분 위험 점수 ${total}`,
      source: 'auto',
      score: total,
      minutes: settings.blockMinutes,
    })
    blocked.set(ip, now() + settings.blockMinutes * 60_000)
    console.warn('[guard] 접속지 자동 차단', { ip, score: total, minutes: settings.blockMinutes })
    return total
  }

  /** 경보 넘기기 — 접속지당 1건(자동 차단이 위험 징후보다 우선), 인스턴스 1분 중복 제거, 실패·지연은 삼킨다 */
  async function raiseAlerts(alerts: GuardAlert[]): Promise<void> {
    const onAlert = deps.onAlert
    if (!onAlert || alerts.length === 0) return
    const t = now()
    const fresh = alerts.filter((a) => {
      const last = alertedAt.get(a.ip)
      if (last !== undefined && t - last < ALERT_LOCAL_MS) return false
      alertedAt.set(a.ip, t)
      return true
    })
    if (fresh.length === 0) return
    const work = Promise.all(
      fresh.map((a) =>
        Promise.resolve()
          .then(() => onAlert(a))
          .catch((err: unknown) => console.error('[guard] 경보 처리 실패(무시):', err instanceof Error ? err.message : 'unknown')),
      ),
    ).then(() => undefined)
    await withTimeout(work, alertWait)
  }

  /** 이벤트 기록 + (심각도 2 이상이면) 자동 차단 판단. 모든 오류는 삼킨다 */
  async function persist(events: GuardEvent[]): Promise<void> {
    const admin = deps.getAdmin()
    if (!admin || events.length === 0) return
    if (!takeBudget(events.some((e) => e.severity >= 2))) return
    try {
      await insertEvents(admin, events)
      const alerts = new Map<string, GuardAlert>()
      for (const e of events) {
        if (e.severity >= 3 && !alerts.has(e.ip)) alerts.set(e.ip, { ip: e.ip, reason: 'severe_event', category: e.category, signature: e.signature })
      }
      const ips = new Set(events.filter((e) => e.severity >= 2 && e.score > 0).map((e) => e.ip))
      for (const ip of ips) {
        try {
          const total = await maybeAutoBlock(admin, ip)
          if (total !== null) {
            const top = events.filter((e) => e.ip === ip).sort((a, b) => b.severity - a.severity)[0]
            alerts.set(ip, { ip, reason: 'auto_block', category: top.category, signature: top.signature, score: total })
          }
        } catch (err) {
          console.error('[guard] 자동 차단 판단 실패(무시):', err instanceof Error ? err.message : 'unknown')
        }
      }
      await raiseAlerts([...alerts.values()])
    } catch (err) {
      console.error('[guard] 이벤트 기록 실패(무시):', err instanceof Error ? err.message : 'unknown')
    }
  }

  /** 기록(+경보)을 기다리는 상한 — 경보가 연결돼 있고 위험 등급이 섞여 있으면 경보 대기 시간만큼 더 기다린다 */
  function waitCap(events: GuardEvent[]): number {
    return recordWait + (deps.onAlert && events.some((e) => e.severity >= 2) ? alertWait : 0)
  }

  function withTimeout(p: Promise<void>, ms: number): Promise<void> {
    return Promise.race([p, new Promise<void>((resolve) => setTimeout(resolve, ms))])
  }

  /** 같은 (IP, 시그니처)를 1분에 한 번만 기록(DB 폭주 방지) */
  function dedupeEvents(events: GuardEvent[]): GuardEvent[] {
    const t = now()
    const kept: GuardEvent[] = []
    for (const e of events) {
      const key = `${e.ip}|${e.signature}`
      const last = dedupe.get(key) ?? 0
      if (t - last < DEDUPE_MS) continue
      dedupe.set(key, t)
      kept.push(e)
    }
    sweepDedupe(t)
    return kept
  }

  async function dispatch(events: GuardEvent[]): Promise<void> {
    const kept = dedupeEvents(events)
    if (kept.length === 0) return
    const work = persist(kept)
    // 심각한 징후는 서버리스 응답 후 작업이 끊기지 않게 짧게 기다리고, 가벼운 관찰은 기다리지 않는다
    if (kept.some((e) => e.severity >= 2)) await withTimeout(work, waitCap(kept))
    else void work
  }

  return {
    /** hooks 에서 요청마다 호출 — 차단 여부를 돌려준다 */
    async check(info: RequestInfo): Promise<GuardVerdict> {
      try {
        const ip = normalizeIp(info.ip)
        if (!ip || !deps.getAdmin()) return PASS
        // 결제 웹훅·크론은 서버 간 호출이라 차단·탐지 모두 건너뛴다(PG 재시도 폭주·정산 누락 방지)
        const lowerPath = info.path.toLowerCase()
        if (lowerPath.startsWith('/api/webhooks') || lowerPath.startsWith('/api/cron/')) return PASS
        await ensureState()
        if (!settings.enabled || isAllowed(ip)) return PASS

        if (isCurrentlyBlocked(ip)) {
          // 같은 접속지를 쓰는 일반 손님의 평범한 요청 내용은 남기지 않는다
          const suspicious = info.search !== '' && detectRequest({ ...info, ip, path: info.path.slice(0, 2000), userAgent: info.userAgent?.slice(0, 500) }).some(showsAttack)
          await dispatch([{ ip, category: 'blocked', signature: 'blocked_ip_retry', severity: 0, score: 0, method: info.method, path: info.path, userAgent: info.userAgent, action: 'blocked', ...(suspicious ? { detail: { query: queryForRecord(info.search) } } : {}) }])
          return { blocked: true, detections: [] }
        }

        const basePath = info.path.split('?')[0]
        const detections = [...detectRequest({ ...info, ip }), ...(isExemptPath(basePath) ? [] : burst.check(ip, basePath))]
        if (detections.length === 0) return PASS
        const events: GuardEvent[] = detections.map((d) => ({
          ...d, ip, method: info.method, path: info.path.split('?')[0], userAgent: info.userAgent,
          // 공격 문자열은 주소 뒤쪽에 실려 오는 일이 많아 경로만으로는 무엇을 했는지 알 수 없다
          ...(info.search && showsAttack(d) ? { detail: { ...d.detail, query: queryForRecord(info.search) } } : {}),
        }))
        await dispatch(events)
        return { blocked: isCurrentlyBlocked(ip), detections }
      } catch (err) {
        console.error('[guard] 검사 오류(통과 처리):', err instanceof Error ? err.message : 'unknown')
        return PASS
      }
    },

    /** 라우트(로그인·채팅 등)가 직접 보고하는 이벤트 */
    async report(event: GuardEvent): Promise<void> {
      try {
        const ip = normalizeIp(event.ip)
        if (!ip || !deps.getAdmin()) return
        await ensureState()
        if (!settings.enabled || isAllowed(ip)) return
        const kept = dedupeEvents([{ ...event, ip }])
        if (kept.length > 0) await withTimeout(persist(kept), waitCap(kept)) // 라우트 보고는 응답 후 작업이 끊기지 않게 항상 짧게 기다린다
      } catch (err) {
        console.error('[guard] 이벤트 보고 오류(무시):', err instanceof Error ? err.message : 'unknown')
      }
    },

    /** 대시보드 조작 직후 캐시를 즉시 맞춘다 */
    markBlocked(ip: string, expiresAtMs: number | null): void {
      blocked.set(ip, expiresAtMs)
    },
    markUnblocked(ip: string): void {
      blocked.delete(ip)
    },
    invalidateState(): void {
      loadedAt = 0
    },
    getSettingsSnapshot(): GuardSettings {
      return settings
    },
    /** 테스트·진단용 */
    _isBlocked: isCurrentlyBlocked,
  }
}

export type Guard = ReturnType<typeof createGuard>
