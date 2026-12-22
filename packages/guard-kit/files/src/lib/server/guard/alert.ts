// guard/alert.ts — 긴급 경보(매니저 이상 전원 푸시+문자) 조립 (호스트 의존 없음 — 발송 수단은 주입받는다, 모듈 키트 코어)
//
// 흐름: guard 코어의 onAlert(경보 요청) → ① 경보 설정 확인 → ② DB 선점(같은 접속지 N분 1회, 시간당 상한 초과 시 요약 1회)
//        → ③ 수신자 조회(매니저 이상, 삭제·정지 제외) → ④ 푸시·문자 동시 발송(채널 독립) → ⑤ 수신자×채널 결과 기록
// 원칙: 본문에 고객정보·전체 IP·메시지 원문을 넣지 않는다(접속지는 마스킹, 중복 판정 키는 해시). 전화번호는 기록하지 않는다.
//       모든 오류는 삼킨다 — 경보 실패가 요청 처리·탐지·차단을 막지 않는다.
import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { maskIp } from './ip'
import type { GuardAlert, GuardCategory } from './types'

export interface AlertPushPayload {
  title: string
  body: string
  link: string
}

export interface AlerterDeps {
  /** service_role 클라이언트 — 없으면 경보를 보내지 않는다 */
  getAdmin: () => SupabaseClient | null
  /** 푸시 발송 — 실제 전달된 사용자 id 집합을 돌려준다(수신 설정과 무관하게 보내는 보안 알림 경로여야 한다) */
  sendPush: (userIds: string[], payload: AlertPushPayload) => Promise<Set<string>>
  /** 문자 1통 발송 — 실패하면 throw */
  sendSms: (phone: string, text: string) => Promise<void>
  /** 문자 발송 키가 설정돼 있는가(없으면 문자는 건너뛰고 그 사실을 기록한다) */
  isSmsConfigured: () => boolean
  now?: () => number
  /** 관제 화면 주소(푸시 딥링크) */
  dashboardPath?: string
  /** 시간당 개별 경보 상한 — 넘으면 요약 1회(기본 6) */
  hourlyCap?: number
  /** 문자 수신자 상한 — 넘으면 문자는 보내지 않는다(계정이 비정상적으로 많은 환경의 비용 폭주 방지, 기본 20) */
  maxSmsRecipients?: number
  /** 경보 설정 캐시 시간(기본 30초) */
  settingsTtlMs?: number
}

export interface AlertSettings {
  enabled: boolean
  push: boolean
  sms: boolean
  cooldownMinutes: number
}

export interface AlertOutcome {
  sent: boolean
  /** 보내지 않은 이유(관제 화면·시험용) */
  reason?: 'no_admin' | 'disabled' | 'suppressed' | 'no_recipients' | 'not_recipient' | 'error'
  alertId?: number
  /** 실제로 도착한 건수(푸시·문자 합계) — sent 는 발송을 시도했다는 뜻이라 0일 수 있다. notice 만 채운다 */
  delivered?: number
  /** 시간당 상한을 넘어 원래 문구 대신 공용 요약 문구가 나갔는가. notice 만 채운다 */
  summary?: boolean
}

export interface AlertStatus {
  recipients: number
  withPhone: number
  smsConfigured: boolean
  smsCapExceeded: boolean
}

type AlertKind = 'attack' | 'summary' | 'test'

/** 공격 탐지 외의 보안 알림(예: 관리자 화면의 고객정보 대량 열람) — 호스트가 문구를 정해 넘긴다. 본문에 고객정보·전화번호를 넣지 않는다 */
export interface AlertNotice {
  /** 중복 억제 대상(예: 직원 id) — 해시로만 저장한다 */
  subject: string
  /** 이력에 남는 사유 코드(40자 이하, 예: 'pii_access') */
  reason: string
  pushTitle: string
  pushBody: string
  /** 90바이트 이하 단문 권장 */
  smsText: string
}

/** 문자 고정 문구 — 유형·시각을 넣지 않아 항상 단문(90바이트 이하)이다. 상세는 푸시·관제 화면에서 본다 */
export const ALERT_SMS_TEXT: Record<AlertKind, string> = {
  attack: '[크레이지샷] 보안경보: 공격 의심 탐지. CMS 보안관제 확인',
  summary: '[크레이지샷] 보안경보: 다수 접속지 공격 진행 중. CMS 보안관제 확인',
  test: '[크레이지샷] 보안경보 시험 발송입니다.',
}

/** 관제 작동 이상 알림 문구 — 단문(90바이트 이하) */
const GUARD_DOWN_NOTICE: AlertNotice = {
  subject: 'guard_state',
  reason: 'guard_down',
  pushTitle: '[보안 경보] 보안 관제 작동 이상',
  pushBody: '보안 검사가 설정을 읽지 못해 모든 접속을 통과시키고 있습니다',
  smsText: '[크레이지샷] 보안경보: 보안 관제 작동 이상. CMS 보안관제 확인',
}

const CATEGORY_LABEL: Record<GuardCategory, string> = {
  probe: '숨은 경로 탐색',
  scanner: '공격 도구 접속',
  ai_agent: 'AI·자동화 접속',
  injection: '공격 문자열',
  login_attack: '로그인 공격',
  prompt_injection: 'AI 채팅 조작',
  abuse: '기능 남용·폭주',
  blocked: '차단 후 재시도',
}

interface Recipient { userId: string; phone: string | null }
interface DeliveryRow { alert_id: number; user_id: string; channel: 'push' | 'sms'; status: 'sent' | 'failed' | 'skipped'; detail: string | null }

const kstFormat = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })

/** 국내 휴대폰(010 + 8자리)만 문자 대상 — 숫자만 남겨 돌려준다 */
function mobileOrNull(raw: string | null | undefined): string | null {
  const digits = (raw ?? '').replace(/[^0-9]/g, '')
  return /^010\d{8}$/.test(digits) ? digits : null
}

/** 오류 요약 — 번호·키처럼 긴 숫자·영숫자 덩어리는 가린다 */
function safeError(err: unknown): string {
  const msg = err instanceof Error ? err.message : 'unknown'
  return msg.replace(/[0-9]{4,}/g, '****').replace(/[A-Za-z0-9_-]{24,}/g, '****').slice(0, 120)
}

export function createAlerter(deps: AlerterDeps) {
  const now = deps.now ?? Date.now
  const link = deps.dashboardPath ?? '/cms/set/security'
  const hourlyCap = deps.hourlyCap ?? 6
  const maxSms = deps.maxSmsRecipients ?? 20
  const ttl = deps.settingsTtlMs ?? 30_000
  let cached: AlertSettings | null = null
  let cachedAt = 0
  let loadingSettings: Promise<AlertSettings | null> | null = null

  /** 경보 설정 — 핵심 설정 조회와 분리된 조회(컬럼이 아직 없는 환경에서는 null → 경보만 꺼지고 탐지·차단은 그대로) */
  async function loadSettings(admin: SupabaseClient, fresh = false): Promise<AlertSettings | null> {
    if (!fresh && cachedAt > 0 && now() - cachedAt < ttl) return cached
    // 조회 중에 들어온 다른 경보는 같은 조회를 함께 기다린다(빈 캐시를 "꺼짐"으로 오인하지 않게)
    loadingSettings ??= (async () => {
      try {
        const { data, error } = await admin
          .from('security_guard_settings')
          .select('alert_enabled,alert_push,alert_sms,alert_cooldown_minutes')
          .eq('id', 1)
          .maybeSingle()
        const row = data as { alert_enabled: boolean; alert_push: boolean; alert_sms: boolean; alert_cooldown_minutes: number } | null
        cached = error || !row ? null : { enabled: row.alert_enabled, push: row.alert_push, sms: row.alert_sms, cooldownMinutes: row.alert_cooldown_minutes }
        cachedAt = now()
        return cached
      } finally {
        loadingSettings = null
      }
    })()
    return loadingSettings
  }

  async function loadRecipients(admin: SupabaseClient): Promise<Recipient[]> {
    const { data, error } = await admin.rpc('security_alert_recipients')
    if (error) throw new Error(error.message)
    return ((data ?? []) as Array<{ user_id: string; phone: string | null }>).map((r) => ({ userId: r.user_id, phone: mobileOrNull(r.phone) }))
  }

  function pushPayload(kind: AlertKind, alert?: GuardAlert): AlertPushPayload {
    const at = kstFormat.format(new Date(now()))
    if (kind === 'summary') return { title: '[보안 경보] 다수 접속지 공격 진행 중', body: `최근 1시간 경보가 ${hourlyCap}건을 넘었습니다 · ${at}`, link }
    if (kind === 'test' || !alert) return { title: '[보안 경보] 시험 발송', body: `경보 시험 발송입니다 · ${at}`, link }
    const what = alert.reason === 'auto_block' ? `자동 차단 발동(${CATEGORY_LABEL[alert.category]})` : CATEGORY_LABEL[alert.category]
    return { title: '[보안 경보] 공격 의심 탐지', body: `${what} · ${at} · 접속지 ${maskIp(alert.ip)}`, link }
  }

  /** 푸시·문자 동시 발송 + 수신자×채널 결과 기록. 한 채널의 실패가 다른 채널을 막지 않는다. 실제로 도착한 건수를 돌려준다 */
  async function deliver(admin: SupabaseClient, alertId: number, recipients: Recipient[], settings: AlertSettings, message: { push: AlertPushPayload; sms: string }): Promise<number> {
    const rows: DeliveryRow[] = []
    const add = (r: Recipient, channel: 'push' | 'sms', status: DeliveryRow['status'], detail: string | null = null): void => {
      rows.push({ alert_id: alertId, user_id: r.userId, channel, status, detail })
    }

    const pushWork = async (): Promise<void> => {
      if (!settings.push) { for (const r of recipients) add(r, 'push', 'skipped', 'channel_off'); return }
      try {
        const delivered = await deps.sendPush(recipients.map((r) => r.userId), message.push)
        for (const r of recipients) {
          if (delivered.has(r.userId)) add(r, 'push', 'sent')
          else add(r, 'push', 'failed', 'no_token_or_failed')
        }
      } catch (err) {
        for (const r of recipients) add(r, 'push', 'failed', safeError(err))
      }
    }

    const smsWork = async (): Promise<void> => {
      const skipAll = !settings.sms ? 'channel_off' : !deps.isSmsConfigured() ? 'no_config' : recipients.filter((r) => r.phone).length > maxSms ? 'recipient_cap' : null
      if (skipAll) { for (const r of recipients) add(r, 'sms', 'skipped', skipAll); return }
      const text = message.sms
      await Promise.allSettled(
        recipients.map(async (r) => {
          if (!r.phone) { add(r, 'sms', 'skipped', 'no_phone'); return }
          try {
            await deps.sendSms(r.phone, text)
            add(r, 'sms', 'sent')
          } catch (err) {
            add(r, 'sms', 'failed', safeError(err))
          }
        }),
      )
    }

    await Promise.allSettled([pushWork(), smsWork()])

    try {
      if (rows.length > 0) {
        const { error } = await admin.from('security_alert_deliveries').insert(rows)
        if (error) console.error('[guard-alert] 전달 결과 기록 실패:', error.message)
      }
      const { error: upErr } = await admin.from('security_alert_logs').update({ recipient_count: recipients.length }).eq('id', alertId)
      if (upErr) console.error('[guard-alert] 수신자 수 기록 실패:', upErr.message)
    } catch (err) {
      console.error('[guard-alert] 결과 기록 오류(무시):', err instanceof Error ? err.message : 'unknown')
    }
    return rows.filter((r) => r.status === 'sent').length
  }

  return {
    /** guard 코어의 onAlert 에 연결 — 경보 1건 처리 */
    async handle(alert: GuardAlert): Promise<AlertOutcome> {
      try {
        const admin = deps.getAdmin()
        if (!admin) return { sent: false, reason: 'no_admin' }
        const settings = await loadSettings(admin)
        if (!settings || !settings.enabled || (!settings.push && !settings.sms)) return { sent: false, reason: 'disabled' }

        // 수신자를 먼저 확인한다 — 선점(자리 차지) 뒤에 조회가 실패하면 그 접속지가 재경보 간격 동안 조용해지기 때문
        const recipients = await loadRecipients(admin)
        if (recipients.length === 0) {
          console.warn('[guard-alert] 경보 수신자가 없습니다(매니저 이상 계정 0명)')
          return { sent: false, reason: 'no_recipients' }
        }

        const key = `ip:${createHash('sha256').update(alert.ip).digest('hex').slice(0, 32)}`
        const { data, error } = await admin.rpc('security_alert_claim', {
          p_key: key,
          p_ip_masked: maskIp(alert.ip),
          p_reason: alert.reason,
          p_category: alert.category,
          p_signature: alert.signature,
          p_minutes: settings.cooldownMinutes,
          p_hourly_cap: hourlyCap,
        })
        if (error) throw new Error(error.message)
        const claim = data as { mode: 'alert' | 'summary'; alert_id: number } | null
        if (!claim) return { sent: false, reason: 'suppressed' }

        const kind: AlertKind = claim.mode === 'summary' ? 'summary' : 'attack'
        await deliver(admin, claim.alert_id, recipients, settings, { push: pushPayload(kind, alert), sms: ALERT_SMS_TEXT[kind] })
        return { sent: true, alertId: claim.alert_id }
      } catch (err) {
        console.error('[guard-alert] 경보 처리 오류(무시):', err instanceof Error ? err.message : 'unknown')
        return { sent: false, reason: 'error' }
      }
    },

    /**
     * 공격 탐지 외의 보안 알림(고객정보 대량 열람 등) — 같은 대상은 재경보 간격에 1회, 시간당 상한·요약은 공격 경보와 함께 센다.
     * 수신자·채널·기록은 공격 경보와 같다.
     */
    async notice(n: AlertNotice): Promise<AlertOutcome> {
      try {
        const admin = deps.getAdmin()
        if (!admin) return { sent: false, reason: 'no_admin' }
        const settings = await loadSettings(admin)
        if (!settings || !settings.enabled || (!settings.push && !settings.sms)) return { sent: false, reason: 'disabled' }
        const recipients = await loadRecipients(admin)
        if (recipients.length === 0) return { sent: false, reason: 'no_recipients' }
        const key = `${n.reason.slice(0, 20)}:${createHash('sha256').update(n.subject).digest('hex').slice(0, 32)}`
        const { data, error } = await admin.rpc('security_alert_claim', {
          p_key: key, p_ip_masked: null, p_reason: n.reason, p_category: null, p_signature: null,
          p_minutes: settings.cooldownMinutes, p_hourly_cap: hourlyCap,
        })
        if (error) throw new Error(error.message)
        const claim = data as { mode: 'alert' | 'summary'; alert_id: number } | null
        if (!claim) return { sent: false, reason: 'suppressed' }
        const message = claim.mode === 'summary'
          ? { push: pushPayload('summary'), sms: ALERT_SMS_TEXT.summary }
          : { push: { title: n.pushTitle, body: `${n.pushBody} · ${kstFormat.format(new Date(now()))}`, link }, sms: n.smsText }
        const delivered = await deliver(admin, claim.alert_id, recipients, settings, message)
        return { sent: true, alertId: claim.alert_id, delivered, summary: claim.mode === 'summary' }
      } catch (err) {
        console.error('[guard-alert] 알림 처리 오류(무시):', err instanceof Error ? err.message : 'unknown')
        return { sent: false, reason: 'error' }
      }
    },

    /**
     * 관제 작동 이상 알림 — 먼저 일반 경보 경로(매니저 이상 전원, DB 로 중복 억제)로 보낸다.
     * 그 경로로 보내지 못하면 호스트가 준 비상 번호로 문자 1통만 보낸다 — 설정·수신자를 읽지 못한 경우뿐 아니라
     * 관리자가 긴급 경보를 꺼 둔 경우에도 보낸다(Stephen 확정 2026-12-12: 관제 고장은 경보 스위치와 무관하게 알린다).
     * 이미 같은 알림이 나갔거나(재경보 간격) 수신자가 없는 경우는 DB 가 살아 있다는 뜻이라 비상 번호를 쓰지 않는다.
     */
    async guardDown(fallbackPhone: string | null | undefined): Promise<AlertOutcome> {
      const first = await this.notice(GUARD_DOWN_NOTICE)
      if (first.sent || first.reason === 'suppressed' || first.reason === 'no_recipients' || first.reason === 'no_admin') return first
      const phone = (fallbackPhone ?? '').trim()
      if (!phone || !deps.isSmsConfigured()) return first
      try {
        await deps.sendSms(phone, GUARD_DOWN_NOTICE.smsText)
        return { sent: true }
      } catch (err) {
        console.error('[guard-alert] 비상 번호 문자 실패(무시):', safeError(err))
        return { sent: false, reason: 'error' }
      }
    },

    /** 시험 발송 — 요청한 관리자 본인에게만(수신 대상이어야 한다). 중복 억제·상한과 무관, 이력에는 '시험'으로 남는다 */
    async sendTest(userId: string): Promise<AlertOutcome> {
      try {
        const admin = deps.getAdmin()
        if (!admin) return { sent: false, reason: 'no_admin' }
        const settings = await loadSettings(admin, true)
        if (!settings) return { sent: false, reason: 'disabled' }
        const me = (await loadRecipients(admin)).filter((r) => r.userId === userId)
        if (me.length === 0) return { sent: false, reason: 'not_recipient' }
        const { data, error } = await admin.from('security_alert_logs').insert({ kind: 'test', reason: 'test', triggered_by: userId }).select('id').single()
        if (error || !data) throw new Error(error?.message ?? 'insert failed')
        const alertId = (data as { id: number }).id
        // 시험은 채널 스위치와 무관하게 두 채널 모두 보낸다 — 실제 도달 여부 확인이 목적
        await deliver(admin, alertId, me, { ...settings, push: true, sms: true }, { push: pushPayload('test'), sms: ALERT_SMS_TEXT.test })
        return { sent: true, alertId }
      } catch (err) {
        console.error('[guard-alert] 시험 발송 오류:', err instanceof Error ? err.message : 'unknown')
        return { sent: false, reason: 'error' }
      }
    },

    /** 관제 화면 경고용 — 수신 인원·휴대폰 보유 수·문자 설정 여부 */
    async getStatus(): Promise<AlertStatus | null> {
      try {
        const admin = deps.getAdmin()
        if (!admin) return null
        const list = await loadRecipients(admin)
        const withPhone = list.filter((r) => r.phone).length
        return { recipients: list.length, withPhone, smsConfigured: deps.isSmsConfigured(), smsCapExceeded: withPhone > maxSms }
      } catch {
        return null
      }
    },

    /** 설정 저장 직후 캐시를 비운다 */
    invalidateSettings(): void {
      cachedAt = 0
    },
  }
}

export type Alerter = ReturnType<typeof createAlerter>
