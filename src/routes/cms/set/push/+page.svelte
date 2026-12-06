<script lang="ts">
  import { invalidateAll, goto } from '$app/navigation'
  import { deserialize } from '$app/forms'
  import { csToast } from '$lib/utils/toast'
  import CmsPagination from '$lib/components/cms/CmsPagination.svelte'
  import ChevronIcon from '$lib/components/common/ChevronIcon.svelte'
  import CmsDragList from '$lib/components/cms/CmsDragList.svelte'
  import CmsTimePicker from '$lib/components/cms/CmsTimePicker.svelte'
  import { PUSH_KINDS, OTHER_KIND, pushKindOf, mergeTabOrder } from '$lib/utils/pushKinds'
  import {
    NOTIFY_VARIABLES,
    withSmsPrefix,
    applyNotifyTemplate,
    getNotifySpec,
    notifyMaxChars,
    validateNotifyMessage,
    type NotifyVarKey,
    type NotifyVars,
  } from '$lib/utils/notifyTemplate'
  import { isValidLockerPassword, sanitizeLockerInput } from '$lib/utils/lockerFields'
  import { CONSULT_NOTICE_MAX, sanitizeConsultNotice, validateConsultHours } from '$lib/utils/consultHours'
  import { parseTimerValue, type LockerTimerLeg } from '$lib/utils/lockerGuideTimer'
  import { parseReturnRemindTime } from '$lib/utils/returnRemindTimer'
  import { beforeMinutesToTime } from '$lib/utils/returnBeforeMinutes'
  import { parseReturnNoticeBeforeTime, type ReturnNoticeBeforeLeg } from '$lib/utils/returnNoticeBeforeTimer'
  import { parseReturnCourierTime } from '$lib/utils/returnCourierTimer'
  import { RETURN_REGISTER_LEGS, RETURN_REGISTER_LEG_LABEL, parseReturnRegisterTime, type ReturnRegisterLeg } from '$lib/utils/returnRegisterTimer'
  import type { PageData } from './$types'
  import type { PushConfigRow, AdminNotifyRow, PushLogRow } from './+page.server'

  interface Props {
    data: PageData
  }

  let { data }: Props = $props()

  // 화면 표시 이름 보정 — DB 라벨(#736 '반납 안내(무인함 3시간 전)')은 두 무인함 알림이 헷갈려 화면에서만 구분해 보여 준다(저장·발송 키는 notify_type 그대로)
  // 2026-11-06 교통정리(Stephen 확정): 번호+비밀번호를 보내는 알림(locker_return_guide) = '반납정보 제공안내', 방문·퀵서비스 모든 고객에게 가는 리마인드(return_notice_locker) = '반납 안내'
  const LABEL_OVERRIDE: Record<string, string> = {
    locker_guide: '무인보관함 수령정보 안내',
    return_registration: '반납정보 등록요청',
    locker_return_guide: '무인보관함 반납정보 제공안내',
    return_notice_locker: '무인보관함 반납 안내',
    // 2026-12-06 명칭 정리(Stephen): 둘 다 반납 전 사전 인지용 안내 — 일반(방문·무인·퀵·기타) / 배송
    return_remind: '반납예정안내(일반)',
    return_notice_courier: '반납예정안내(배송)',
  }
  function withDisplayLabels(rows: PushConfigRow[]): PushConfigRow[] {
    return rows.map((r) => (LABEL_OVERRIDE[r.notify_type] ? { ...r, label: LABEL_OVERRIDE[r.notify_type] } : r))
  }

  let pushConfig = $state<PushConfigRow[]>(withDisplayLabels(data.pushConfig))
  let adminList = $state<AdminNotifyRow[]>(data.adminList)

  $effect(() => { pushConfig = withDisplayLabels(data.pushConfig) })
  $effect(() => { adminList = data.adminList })

  const lifecycleRows = $derived(pushConfig.filter((r) => r.category === 'customer_lifecycle'))
  // 고객 알림 목록의 표시 순서(관리자가 손잡이를 끌어 변경, Migration #797) — 드래그 중에는 이 목록을 직접 바꾸고, 저장이 끝나면 pushConfig 도 같은 순서로 맞춘다
  let lifecycleList = $state<PushConfigRow[]>([])
  $effect(() => { lifecycleList = pushConfig.filter((r) => r.category === 'customer_lifecycle') })

  // 종류별 서류철 탭(2026-11-06) — '전체' + 종류. 선택한 서류철의 알림만 보이고, 순서 변경은 그 서류철 안에서 하며 전체 순서에 합쳐 저장한다.
  let activeKind = $state<string>('all')
  const kindTabs = $derived.by(() => {
    const tabs: { id: string; label: string; count: number }[] = [{ id: 'all', label: '전체', count: lifecycleList.length }, ...PUSH_KINDS.map((k) => ({ id: k.id, label: k.label, count: lifecycleList.filter((r) => pushKindOf(r.notify_type) === k.id).length }))]
    const otherCount = lifecycleList.filter((r) => pushKindOf(r.notify_type) === OTHER_KIND.id).length
    if (otherCount > 0) tabs.push({ id: OTHER_KIND.id, label: OTHER_KIND.label, count: otherCount })
    return tabs
  })
  // 상담 응대시간 행(2026-11-10) — '전체'·'상담 응답' 서류철의 알림 목록 안에 한 줄로 끼어 있고, 다른 알림과 같이 끌어서 위치를 바꾼다.
  // 위치는 '어느 알림 바로 아래인지'로 저장한다(''=맨 위, 저장값 없음=맨 아래).
  const CONSULT_ROW_KEY = '__consult_hours__'
  const CONSULT_ROW: PushConfigRow = { id: -1, category: 'customer_lifecycle', notify_type: CONSULT_ROW_KEY, label: '', push_enabled: false, message: null }
  let consultAfter = $state<string | null>(null)
  $effect(() => { consultAfter = data.consultRowAfter })
  function withConsultRow(rows: PushConfigRow[]): PushConfigRow[] {
    if (activeKind !== 'all' && activeKind !== 'chat') return rows
    if (consultAfter === '') return [CONSULT_ROW, ...rows]
    const at = consultAfter === null ? -1 : rows.findIndex((r) => r.notify_type === consultAfter)
    return at < 0 ? [...rows, CONSULT_ROW] : [...rows.slice(0, at + 1), CONSULT_ROW, ...rows.slice(at + 1)]
  }

  let tabList = $state<PushConfigRow[]>([])
  $effect(() => {
    tabList = withConsultRow(activeKind === 'all' ? lifecycleList : lifecycleList.filter((r) => pushKindOf(r.notify_type) === activeKind))
  })
  function onTabReorder(): void {
    const ci = tabList.findIndex((r) => r.notify_type === CONSULT_ROW_KEY)
    const real = tabList.filter((r) => r.notify_type !== CONSULT_ROW_KEY).map((r) => r.notify_type)
    const prevOrder = lifecycleList.map((r) => r.notify_type).join(',')
    if (ci >= 0) void saveConsultAfter(ci === 0 ? '' : tabList[ci - 1].notify_type)
    lifecycleList = mergeTabOrder(lifecycleList, real)
    if (lifecycleList.map((r) => r.notify_type).join(',') !== prevOrder) void saveLifecycleOrder()
  }

  async function saveConsultAfter(after: string): Promise<void> {
    const previous = consultAfter
    consultAfter = after
    const fd = new FormData()
    fd.set('after', after)
    try {
      const err = await postAction('?/updateConsultRowAfter', fd)
      if (err) {
        csToast.error(err)
        consultAfter = previous
        return
      }
      csToast.success('상담 응대시간 위치를 저장했습니다.')
    } catch {
      csToast.error('위치 저장 중 오류가 발생했습니다.')
      consultAfter = previous
    }
  }

  async function saveLifecycleOrder(): Promise<void> {
    const fd = new FormData()
    fd.set('category', 'customer_lifecycle')
    fd.set('order', JSON.stringify(lifecycleList.map((r) => r.notify_type)))
    try {
      const err = await postAction('?/reorderPushConfig', fd)
      if (err) {
        csToast.error(err)
        lifecycleList = pushConfig.filter((r) => r.category === 'customer_lifecycle') // 저장 실패 — 화면을 저장돼 있던 순서로 되돌린다
        return
      }
      pushConfig = [...lifecycleList, ...pushConfig.filter((r) => r.category !== 'customer_lifecycle')]
      csToast.success('알림 순서를 저장했습니다.')
    } catch {
      csToast.error('순서 저장 중 오류가 발생했습니다.')
      lifecycleList = pushConfig.filter((r) => r.category === 'customer_lifecycle')
    }
  }
  const marketingRows = $derived(pushConfig.filter((r) => r.category === 'customer_marketing'))

  // ─── 섹션 a·b: 고객 알림 마스터 스위치 ───
  let togglingConfigId = $state<number | null>(null)

  // 서버 액션 응답을 확인해 실패(401/403/400/500)를 성공으로 오인하지 않도록 한다.
  // 성공 시 null, 실패 시 사용자에게 보일 문구를 반환.
  // 실패 사유 — 이 화면의 액션은 message, CMS 중앙 차단(로그인 만료·권한 없음)은 error 칸으로 사유를 준다
  function failureReason(data: unknown): string | null {
    const d = (data ?? {}) as { message?: unknown; error?: unknown }
    if (typeof d.message === 'string' && d.message) return d.message
    if (typeof d.error === 'string' && d.error) return d.error
    return null
  }

  async function postAction(action: string, fd: FormData): Promise<string | null> {
    const res = await fetch(action, { method: 'POST', body: fd, headers: { 'x-sveltekit-action': 'true' } })
    const result = deserialize(await res.text())
    if (result.type === 'success') return null
    if (result.type === 'failure') return failureReason(result.data) ?? '저장에 실패했습니다.'
    return '저장에 실패했습니다.'
  }

  async function togglePushConfig(row: PushConfigRow): Promise<void> {
    togglingConfigId = row.id
    const nextEnabled = !row.push_enabled
    const fd = new FormData()
    fd.set('notify_type', row.notify_type)
    fd.set('push_enabled', String(nextEnabled))
    try {
      const err = await postAction('?/updatePushConfig', fd)
      if (err) {
        csToast.error(err)
        return
      }
      csToast.success(`'${row.label}' 알림을 ${nextEnabled ? '켰습니다.' : '껐습니다.'}`)
      await invalidateAll()
    } catch {
      csToast.error('저장에 실패했습니다.')
    } finally {
      togglingConfigId = null
    }
  }

  // ─── 알림별 안내문장 편집(아코디언) ───
  // 푸시·문자·채팅카드가 같은 문장을 쓴다(무인보관함 안내 제외 — 조립 문장). 비어 있으면 코드의 기본 문구를 그대로 쓴다.
  const ANSWER_TYPES = new Set(['admin_chat_reply', 'ai_auto_reply', 'canned_auto_reply'])
  // 알림별 "실행 조건 / 실행 요소" 한 줄 안내 — 실제 발송 코드 기준(2026-11-02 재대조). 푸시는 기본 포함(push:false 제외), 문자는 안내문장 규격(spec.sms) 또는 sms:true.
  // chat: 'card' = 채팅 대화카드, 'reply' = 채팅 답변 메시지, null = 채팅 발송 없음
  const FLOW: Record<string, { cond: string; chat: 'card' | 'reply' | null; push?: false; sms?: true; manual?: string }> = {
    reservation_hold: { cond: '대여예약 신청접수 시', chat: 'card' },
    reservation_approval: { cond: '고객 서명·결제 완료 감지 시 (자동)', chat: 'card' },
    shipment_notify: { cond: '[택배 출고 처리]로 배송중 전환 시', chat: 'card', manual: '[배송알림 발송] · 계약완료 단계' },
    rental_confirm: { cond: '[방문 출고 처리]·[수령 확인]으로 대여중 전환 시', chat: 'card' },
    return_registration: { cond: '[반납 접수]로 반납접수 전환 시 (고객 직접 제출은 제외) · 방문·퀵·무인보관함·배송 반납은 아래에서 지정한 반납 일시 기준 시간만큼 전 (반납정보 미등록 건)', chat: 'card', manual: '[반납 정보 요청] · 반납접수 단계' },
    return_remind: { cond: '반납 일시 기준 아래에서 지정한 시간만큼 전(기본 03:00 전) · 방문·방식 미지정', chat: 'card', manual: '[반납 요청] · 대여중·반납접수 단계' },
    rental_complete: { cond: '현재 발송 안 함 (검수 통과 알림으로 대체)', chat: 'card' },
    reservation_cancelled: { cond: '예약 취소 실행 시', chat: 'card' },
    damage_claimed: { cond: '고객 채팅에서 파손 신고가 감지될 때 (자동)', chat: 'card' },
    tracking_notify: { cond: '운송장 번호 등록 시 (수동 입력·두발히어로 접수 직후)', chat: 'card' },
    locker_guide: { cond: '수령 예정 시각 1시간 전 (자동)', chat: 'card' },
    locker_assign_notice: { cond: '무인함 정보 [배정 확정] 저장 즉시 (예약당 1회 · 등록한 문장이 있을 때)', chat: null },
    locker_return_guide: { cond: '반납 시각 1시간 전, 1회 (무인보관함 반납 예약 · 관리자가 반납용 무인함 번호·비밀번호를 저장한 건)', chat: 'card' },
    return_notice_courier: { cond: '반납일 당일 아래에서 지정한 시각(기본 09:00) · 택배 · 사전 안내(버튼 없음, 반납정보 등록은 반납정보 등록요청이 맡음)', chat: 'card' },
    return_notice_quick_5h: { cond: '반납 일시 기준 아래에서 지정한 시간만큼 전(기본 03:00 전) · 퀵', chat: 'card' },
    return_notice_quick_2h: { cond: '현재 발송 안 함 (퀵은 3시간 전 1회)', chat: 'card' },
    return_notice_quick_1h: { cond: '현재 발송 안 함 (퀵은 3시간 전 1회)', chat: 'card' },
    return_notice_locker: { cond: '반납 일시 기준 아래에서 지정한 시간만큼 전(기본 01:00 전), 1회 (방문·퀵서비스 모든 예약 · 반납정보 미제출 건 · 무인함 반납은 선택)', chat: 'card' },
    issue_report_request: { cond: '[CS 접수 등록] 실행 시 (계약완료~반납접수, 매니저 이상)', chat: 'card', manual: '[CS 접수 재요청] · 이미 접수된 건' },
    inspection_pass: { cond: '검수 탭 [반납 검수 승인] 시', chat: 'card' },
    inspection_issue: { cond: '검수 이슈 최초 등록 시', chat: 'card' },
    dhero_place_guide: { cond: '두발히어로 배송 접수 후 수령위치 링크가 있을 때', chat: 'card' },
    payment_cancelled_reissue: { cond: '예약변경으로 결제 취소 후 계약서 재발송 시', chat: 'card' },
    event_coupon_issued: { cond: '이벤트·쿠폰 발행 시', chat: 'card' },
    admin_chat_reply: { cond: '관리자가 상담에 답장할 때', chat: 'reply' },
    chat_unanswered: { cond: '고객 문의 후 30분간 답변이 없을 때', chat: 'reply' },
    contract_sent: { cond: '전자계약 발송 시', chat: 'card' },
    contract_signed_customer: { cond: '고객 전자계약 서명 완료 시', chat: 'card' },
    identity_approved: { cond: '본인증명 서류 승인 시', chat: 'card' },
    identity_request: { cond: '본인증명 서류 요청 실행 시', chat: 'card', sms: true },
    late_fee_request: { cond: '연체 자동 감지(매일 00:00) 후 아침 9시 · 요청 카드는 감지 즉시', chat: 'card' },
    late_fee_paid: { cond: '고객 결제 완료 시 또는 관리자 [결제 확인] 시', chat: 'card', manual: '[결제 확인] · 예약 상세 결제정보 탭 · 미납 연체료 (매니저 이상)' },
    ai_auto_reply: { cond: 'AI가 상담에 자동 응답할 때', chat: 'reply' },
    canned_auto_reply: { cond: '빠른답변이 상담에 자동 응답할 때', chat: 'reply' },
  }

  function flowElements(row: PushConfigRow): string[] {
    const flow = FLOW[row.notify_type]
    const out: string[] = []
    if (flow?.chat === 'card') out.push('채팅카드')
    if (flow?.chat === 'reply') out.push('채팅 답변')
    if (flow?.push !== false) out.push('푸시')
    if (flow?.sms || getNotifySpec(row.notify_type)?.sms) out.push('문자')
    return out
  }

  // 예약 상세 하단 버튼별 실행 가이드(RentalDetailPanel 하단 버튼 · 서버 액션 기준, 2026-11-02).
  // notices = 그 버튼이 함께 내보내는 고객 알림(위 목록의 알림 유형). 알림이 없는 버튼은 비워 둔다.
  const BUTTON_GUIDE: ReadonlyArray<{ button: string; stage: string; result: string; notices: readonly string[] }> = [
    { button: '방문 출고 처리', stage: '계약완료 · 수령 방식이 방문', result: '대여중으로 전환', notices: ['rental_confirm'] },
    { button: '택배 출고 처리', stage: '계약완료 · 수령 방식이 방문 외', result: '배송중으로 전환 · 두발히어로 연동 방식은 배송 접수 자동 호출', notices: ['shipment_notify', 'tracking_notify', 'dhero_place_guide'] },
    { button: '방문수령 확인 / 택배수령 확인', stage: '배송중', result: '대여중으로 전환', notices: ['rental_confirm'] },
    { button: '반납 접수', stage: '대여중 · 반납 방식이 방문 외', result: '반납접수로 전환 · 두발히어로 연동 방식은 반품 접수 자동 호출', notices: ['return_registration'] },
    { button: '방문 반납 처리', stage: '대여중 · 반납 방식이 방문', result: '반납완료로 전환 · 정시 반납 포인트 적립', notices: [] },
    { button: '반납 처리 / 집하지 회수 확인 / 무인함 회수 확인', stage: '반납접수', result: '반납완료로 전환 · 정시 반납 포인트 적립', notices: [] },
    { button: '배송알림 발송', stage: '계약완료', result: '알림만 발송 (상태 변경 없음)', notices: ['shipment_notify'] },
    { button: '반납 요청', stage: '대여중 · 반납접수', result: '알림만 발송 (상태 변경 없음)', notices: ['return_remind'] },
    { button: '반납 정보 요청', stage: '반납접수', result: '알림만 발송 (상태 변경 없음)', notices: ['return_registration'] },
    { button: 'CS 접수 등록', stage: '계약완료~반납접수 (매니저 이상)', result: '사전 접수 표시 · 증빙 폼 링크 발급 (반납완료되면 자동으로 검수 칩)', notices: ['issue_report_request'] },
    { button: '연체료 결제 확인', stage: '결제정보 탭 · 미납 연체료 (매니저 이상)', result: '결제 완료로 기록 · 확인한 관리자 저장', notices: ['late_fee_paid'] },
    { button: 'CS 접수 해제', stage: '사전 접수된 건 · 반납 전', result: '사전 접수 해제', notices: [] },
  ]

  const SAMPLE_LINK = 'https://crazyshot.kr/account/rental'
  const SAMPLE_VARS: NotifyVars = Object.fromEntries(Object.values(NOTIFY_VARIABLES).map((v) => [v.key, v.sample]))

  let openType = $state<string | null>(null)
  // 입력 중인 문장 — 행을 펼칠 때 서버값으로 채운다(prop으로 $state를 초기화하지 않고 펼침 시점에 지정)
  let drafts = $state<Record<string, string>>({})
  let savingType = $state<string | null>(null)
  let textareaEl = $state<HTMLTextAreaElement | null>(null)

  function draftOf(row: PushConfigRow): string {
    return drafts[row.notify_type] ?? row.message ?? ''
  }

  function toggleOpen(row: PushConfigRow): void {
    if (openType === row.notify_type) {
      openType = null
      return
    }
    drafts[row.notify_type] = row.message ?? ''
    openType = row.notify_type
  }

  function isMessageDirty(row: PushConfigRow): boolean {
    return draftOf(row).trim() !== (row.message ?? '').trim()
  }

  function insertVariable(row: PushConfigRow, key: NotifyVarKey): void {
    const token = `{{${key}}}`
    const cur = draftOf(row)
    const el = textareaEl
    const start = el?.selectionStart ?? cur.length
    const end = el?.selectionEnd ?? start
    drafts[row.notify_type] = cur.slice(0, start) + token + cur.slice(end)
    requestAnimationFrame(() => {
      if (!el) return
      el.focus()
      const pos = start + token.length
      el.setSelectionRange(pos, pos)
    })
  }

  function fillDefaultMessage(row: PushConfigRow): void {
    const spec = getNotifySpec(row.notify_type)
    if (spec) drafts[row.notify_type] = spec.defaultMessage
  }

  async function saveMessage(row: PushConfigRow, message: string): Promise<void> {
    savingType = row.notify_type
    const fd = new FormData()
    fd.set('notify_type', row.notify_type)
    fd.set('message', message)
    try {
      const err = await postAction('?/updatePushMessage', fd)
      if (err) {
        csToast.error(err)
        return
      }
      drafts[row.notify_type] = message.trim()
      csToast.success(message.trim() === '' ? `'${row.label}' 안내문장을 기본 문구로 복원했습니다.` : `'${row.label}' 안내문장을 저장했습니다.`)
      await invalidateAll()
    } catch {
      csToast.error('저장에 실패했습니다.')
    } finally {
      savingType = null
    }
  }

  // ─── 무인보관함 중앙현관 비밀번호(2026-10-11) — 채팅카드·문자·푸시 변수가 같은 값을 읽는다 ───
  let entranceDraft = $state<string | null>(null)
  let savingEntrance = $state(false)
  const entranceSaved = $derived(data.lockerEntrancePassword ?? '')
  const entranceValue = $derived(entranceDraft ?? entranceSaved)
  const entranceDirty = $derived(entranceValue.trim() !== entranceSaved.trim())
  const entranceValid = $derived(entranceValue.trim() === '' || isValidLockerPassword(entranceValue.trim()))

  async function saveEntrance(): Promise<void> {
    savingEntrance = true
    const fd = new FormData()
    fd.set('password', entranceValue.trim())
    try {
      const err = await postAction('?/updateLockerEntrance', fd)
      if (err) {
        csToast.error(err)
        return
      }
      entranceDraft = null
      csToast.success(entranceValue.trim() === '' ? '중앙현관 비밀번호를 삭제했습니다.' : '중앙현관 비밀번호를 저장했습니다.')
      await invalidateAll()
    } catch {
      csToast.error('저장에 실패했습니다.')
    } finally {
      savingEntrance = false
    }
  }

  // ─── 상담 응대시간(2026-11-10) — 고객 채팅창에 노출할 문구 + 자동 노출 시간대(KST). 문구를 비워 저장하면 설정 삭제 ───
  let consultMsgDraft = $state<string | null>(null)
  let consultStartDraft = $state<string | null>(null)
  let consultEndDraft = $state<string | null>(null)
  let savingConsult = $state(false)
  let consultOpen = $state(false)
  const consultSaved = $derived(data.consultHours)
  const consultMsg = $derived(consultMsgDraft ?? consultSaved?.message ?? '')
  const consultStart = $derived(consultStartDraft ?? consultSaved?.start ?? '')
  const consultEnd = $derived(consultEndDraft ?? consultSaved?.end ?? '')
  const consultDirty = $derived(
    consultMsg.trim() !== (consultSaved?.message ?? '') || (consultMsg.trim() !== '' && (consultStart !== (consultSaved?.start ?? '') || consultEnd !== (consultSaved?.end ?? ''))),
  )
  const consultError = $derived.by(() => {
    if (consultMsg.trim() === '') return '' // 비어 있으면 '삭제' 또는 '미설정' — 오류 아님
    const v = validateConsultHours({ message: consultMsg, start: consultStart, end: consultEnd })
    return v.ok ? '' : v.error
  })

  async function saveConsult(): Promise<void> {
    savingConsult = true
    const fd = new FormData()
    fd.set('message', consultMsg.trim())
    fd.set('start', consultStart)
    fd.set('end', consultEnd)
    try {
      const err = await postAction('?/updateConsultHours', fd)
      if (err) {
        csToast.error(err)
        return
      }
      consultMsgDraft = null
      consultStartDraft = null
      consultEndDraft = null
      csToast.success(consultMsg.trim() === '' ? '상담 응대시간 안내를 삭제했습니다.' : '상담 응대시간 안내를 저장했습니다.')
      await invalidateAll()
    } catch {
      csToast.error('저장에 실패했습니다.')
    } finally {
      savingConsult = false
    }
  }

  // ─── 무인보관함 안내 추가 자동 발송 시간(2026-11-13) — 수령일/반납일 당일 지정 시각(KST 01:00~24:00)에 같은 안내문장을 한 번 더 발송 ───
  let timerDraft = $state<Record<LockerTimerLeg, string | null>>({ pickupPrev: null, pickup: null, return: null })
  let savingTimerLeg = $state<LockerTimerLeg | null>(null)
  const timerSaved = $derived(data.lockerTimer)
  function timerSavedValue(leg: LockerTimerLeg): string {
    return timerSaved?.[leg] ?? ''
  }
  function timerValue(leg: LockerTimerLeg): string {
    return timerDraft[leg] ?? timerSavedValue(leg)
  }
  function timerLegOf(notifyType: string): LockerTimerLeg | null {
    return notifyType === 'locker_guide' ? 'pickup' : notifyType === 'locker_return_guide' ? 'return' : null
  }
  /** 행에 표시할 추가 발송 시각 칸 — 수령정보 안내 행은 '수령 전날'과 '수령일 당일', 반납 행은 '반납일 당일' */
  function timerLegsOf(leg: LockerTimerLeg): LockerTimerLeg[] {
    return leg === 'pickup' ? ['pickupPrev', 'pickup'] : [leg]
  }
  /** 행의 '실행 조건' 문구 — 추가 발송 시간이 저장돼 있으면 덧붙인다 */
  function condText(row: PushConfigRow, cond: string): string {
    const leg = timerLegOf(row.notify_type)
    if (!leg) return cond
    const parts: string[] = []
    if (leg === 'pickup' && timerSavedValue('pickupPrev')) parts.push(`수령 전날 ${timerSavedValue('pickupPrev')}`)
    if (timerSavedValue(leg)) parts.push(`${leg === 'pickup' ? '수령일' : '반납일'} 당일 ${timerSavedValue(leg)}`)
    return parts.length === 0 ? cond : `${cond} · ${parts.join(' · ')} (추가)`
  }

  async function saveTimer(leg: LockerTimerLeg): Promise<void> {
    const value = timerValue(leg)
    if (value === timerSavedValue(leg)) { timerDraft[leg] = null; return }
    if (parseTimerValue(value) === undefined) {
      timerDraft[leg] = null
      csToast.error('시각을 01:00 ~ 24:00 사이(10분 단위)에서 선택해 주세요.')
      return
    }
    savingTimerLeg = leg
    const fd = new FormData()
    fd.set('leg', leg)
    fd.set('time', value)
    try {
      const err = await postAction('?/updateLockerTimer', fd)
      if (err) {
        timerDraft[leg] = null // 저장 실패 — 선택값을 되돌려 저장된 값을 다시 보여준다
        csToast.error(err)
        return
      }
      csToast.success(value === '' ? '추가 자동 발송을 해제했습니다.' : '추가 자동 발송 시간을 저장했습니다.')
      await invalidateAll()
      timerDraft[leg] = null
    } catch {
      timerDraft[leg] = null
      csToast.error('저장에 실패했습니다.')
    } finally {
      savingTimerLeg = null
    }
  }

  // 시간 설정 UI 는 표준 시계형 선택기(CmsTimePicker) — 등록요청·반납예정안내(일반)는 선택값 'NN:NN' 을 '반납 일시보다 NN:NN 앞'으로 해석한다(returnBeforeMinutes.ts). 빈 값 = 없음(발송 안 함)
  // ─── 반납정보 등록요청 발송 시간(Migration #887) — 방문·퀵·무인보관함·배송 반납 고객에게 반납 일시 기준 N시간 전 등록요청 발송. 없음이면 그 방식은 발송 안 함 ───
  let regDraft = $state<Record<ReturnRegisterLeg, string | null>>({ visit: null, quick: null, locker: null, courier: null })
  let savingRegLeg = $state<ReturnRegisterLeg | null>(null)
  const regSaved = $derived(data.returnRegisterTimer)
  function regSavedValue(leg: ReturnRegisterLeg): string {
    return beforeMinutesToTime(regSaved?.[leg])
  }
  function regValue(leg: ReturnRegisterLeg): string {
    return regDraft[leg] ?? regSavedValue(leg)
  }
  async function saveRegTimer(leg: ReturnRegisterLeg): Promise<void> {
    const value = regValue(leg)
    if (value === regSavedValue(leg)) { regDraft[leg] = null; return }
    if (parseReturnRegisterTime(value) === undefined) {
      regDraft[leg] = null
      csToast.error('시각을 01:00 ~ 24:00 사이(10분 단위)에서 선택해 주세요.')
      return
    }
    savingRegLeg = leg
    const fd = new FormData()
    fd.set('leg', leg)
    fd.set('time', value)
    try {
      const err = await postAction('?/updateReturnRegisterTimer', fd)
      if (err) {
        regDraft[leg] = null // 저장 실패 — 선택값을 되돌려 저장된 값을 다시 보여준다
        csToast.error(err)
        return
      }
      csToast.success(value === '' ? '등록요청 발송을 해제했습니다.' : '등록요청 발송 시간을 저장했습니다.')
      await invalidateAll()
      regDraft[leg] = null
    } catch {
      regDraft[leg] = null
      csToast.error('저장에 실패했습니다.')
    } finally {
      savingRegLeg = null
    }
  }

  // ─── 반납예정안내(일반) 발송 시간(Migration #887) — 방문·방식 미지정 반납 고객에게 반납 일시 기준 N시간 전. 없음이면 발송 안 함(저장값이 아예 없으면 3시간 전) ───
  let remindDraft = $state<string | null>(null)
  let savingRemind = $state(false)
  const remindSavedValue = $derived(beforeMinutesToTime(data.returnRemindTimer?.minutes))
  const remindValue = $derived(remindDraft ?? remindSavedValue)
  async function saveRemindTimer(): Promise<void> {
    const value = remindValue
    if (value === remindSavedValue) { remindDraft = null; return }
    if (parseReturnRemindTime(value) === undefined) {
      remindDraft = null
      csToast.error('시각을 01:00 ~ 24:00 사이(10분 단위)에서 선택해 주세요.')
      return
    }
    savingRemind = true
    const fd = new FormData()
    fd.set('time', value)
    try {
      const err = await postAction('?/updateReturnRemindTimer', fd)
      if (err) {
        remindDraft = null
        csToast.error(err)
        return
      }
      csToast.success(value === '' ? '반납예정안내(일반) 발송을 해제했습니다.' : '반납예정안내(일반) 발송 시간을 저장했습니다.')
      await invalidateAll()
      remindDraft = null
    } catch {
      remindDraft = null
      csToast.error('저장에 실패했습니다.')
    } finally {
      savingRemind = false
    }
  }

  // ─── 퀵·무인보관함 반납 안내 발송 시간(2026-12-06, Migration #888) — 반납 일시 기준 NN:NN 전(01:00~24:00, 10분 단위). 없음이면 그 안내는 발송 안 함(저장값이 없으면 기존 퀵 3시간·무인보관함 1시간 전) ───
  let nbDraft = $state<Record<ReturnNoticeBeforeLeg, string | null>>({ quick: null, locker: null })
  let savingNbLeg = $state<ReturnNoticeBeforeLeg | null>(null)
  function nbSavedValue(leg: ReturnNoticeBeforeLeg): string {
    return beforeMinutesToTime(data.returnNoticeBeforeTimer?.[leg])
  }
  function nbValue(leg: ReturnNoticeBeforeLeg): string {
    return nbDraft[leg] ?? nbSavedValue(leg)
  }
  async function saveNbTimer(leg: ReturnNoticeBeforeLeg): Promise<void> {
    const value = nbValue(leg)
    if (value === nbSavedValue(leg)) { nbDraft[leg] = null; return }
    if (parseReturnNoticeBeforeTime(value) === undefined) {
      nbDraft[leg] = null
      csToast.error('시각을 01:00 ~ 24:00 사이(10분 단위)에서 선택해 주세요.')
      return
    }
    savingNbLeg = leg
    const fd = new FormData()
    fd.set('leg', leg)
    fd.set('time', value)
    try {
      const err = await postAction('?/updateReturnNoticeBeforeTimer', fd)
      if (err) {
        nbDraft[leg] = null
        csToast.error(err)
        return
      }
      csToast.success(value === '' ? '반납 안내 발송을 해제했습니다.' : '반납 안내 발송 시간을 저장했습니다.')
      await invalidateAll()
      nbDraft[leg] = null
    } catch {
      nbDraft[leg] = null
      csToast.error('저장에 실패했습니다.')
    } finally {
      savingNbLeg = null
    }
  }

  // ─── 반납 안내(택배) 발송 시간(2026-12-06, Migration #884) — 택배류 반납 고객에게 반납일 당일 지정 시각(KST 01:00~24:00, 10분 단위). 없음이면 발송 안 함(저장값이 아예 없으면 기존 09:00) ───
  let courierDraft = $state<string | null>(null)
  let savingCourier = $state(false)
  const courierSavedValue = $derived(data.returnCourierTimer?.time ?? '')
  const courierValue = $derived(courierDraft ?? courierSavedValue)
  async function saveCourierTimer(): Promise<void> {
    const value = courierValue
    if (value === courierSavedValue) { courierDraft = null; return }
    if (parseReturnCourierTime(value) === undefined) {
      courierDraft = null
      csToast.error('시각을 01:00 ~ 24:00 사이(10분 단위)에서 선택해 주세요.')
      return
    }
    savingCourier = true
    const fd = new FormData()
    fd.set('time', value)
    try {
      const err = await postAction('?/updateReturnCourierTimer', fd)
      if (err) {
        courierDraft = null
        csToast.error(err)
        return
      }
      csToast.success(value === '' ? '반납예정안내(배송) 발송을 해제했습니다.' : '반납예정안내(배송) 발송 시간을 저장했습니다.')
      await invalidateAll()
      courierDraft = null
    } catch {
      courierDraft = null
      csToast.error('저장에 실패했습니다.')
    } finally {
      savingCourier = false
    }
  }

  // ─── 섹션 c: 관리자 알림 수신 중앙관리 ───
  const ADMIN_EVENTS = [
    { key: 'new_reservation', label: '예약신청', field: 'admin_notify_new_reservation' as const },
    { key: 'contract_signed', label: '전자서명', field: 'admin_notify_contract_signed' as const },
    { key: 'payment_completed', label: '결제완료', field: 'admin_notify_payment_completed' as const },
    { key: 'new_session', label: '신규상담', field: 'admin_notify_new_session' as const },
    { key: 'urgent_chat_message', label: '긴급상담', field: 'admin_notify_urgent_chat_message' as const },
    { key: 'identity_review', label: '본인증명승인', field: 'admin_notify_identity_review' as const },
    { key: 'crazychat_request', label: '크레이지챗접수', field: 'admin_notify_crazychat_request' as const },
    { key: 'sms_undelivered', label: '문자미도착', field: 'admin_notify_sms_undelivered' as const },
  ] as const

  let togglingAdminCell = $state<string | null>(null)

  // 마스터(superadmin) 계정의 수신 설정은 실제 superadmin만 변경 가능(서버 게이트와 동일 기준) —
  // manager에게는 해당 행 토글을 비활성화해 눌러서 오류를 보는 경로를 없앤다.
  function isAdminRowLocked(row: AdminNotifyRow): boolean {
    return row.cms_role === 'superadmin' && data.cmsRole !== 'superadmin'
  }

  async function toggleAdminNotify(
    row: AdminNotifyRow,
    eventKey: (typeof ADMIN_EVENTS)[number]['key'],
    field: (typeof ADMIN_EVENTS)[number]['field'],
  ): Promise<void> {
    const cellKey = `${row.id}:${eventKey}`
    togglingAdminCell = cellKey
    const nextEnabled = !row[field]
    const fd = new FormData()
    fd.set('target_user_id', row.id)
    fd.set('event_key', eventKey)
    fd.set('enabled', String(nextEnabled))
    try {
      const err = await postAction('?/updateAdminNotify', fd)
      if (err) {
        csToast.error(err)
        return
      }
      await invalidateAll()
    } catch {
      csToast.error('저장에 실패했습니다.')
    } finally {
      togglingAdminCell = null
    }
  }

  // ─── 섹션 d: 발송 로그 ───
  const STATUS_OPTIONS = [
    { value: 'all', label: '전체 상태' },
    { value: 'sent', label: '성공' },
    { value: 'skipped', label: '스킵' },
    { value: 'error', label: '실패' },
  ]

  const logTypeOptions = $derived([
    { value: 'all', label: '전체 이벤트' },
    ...pushConfig.map((r) => ({ value: r.notify_type, label: r.label })),
    { value: 'new_reservation', label: '예약신청(관리자)' },
    { value: 'contract_signed', label: '전자서명(관리자)' },
    { value: 'payment_completed', label: '결제완료(관리자)' },
    { value: 'new_session', label: '신규상담(관리자)' },
    { value: 'urgent_chat_message', label: '긴급상담(관리자)' },
    { value: 'identity_review', label: '본인증명승인(관리자)' },
    { value: 'crazychat_request', label: '크레이지챗접수(관리자)' },
    { value: 'sms_undelivered', label: '문자미도착(관리자)' },
  ])

  // 로그 "이벤트" 열 한글 표기 — 설정 라벨 + 관리자 이벤트 라벨, 매핑 없으면 원문 코드 그대로
  const typeLabelMap = $derived(new Map(logTypeOptions.filter((o) => o.value !== 'all').map((o) => [o.value, o.label])))

  function applyLogFilter(status: string, type: string, page: number): void {
    const params = new URLSearchParams()
    if (status !== 'all') params.set('log_status', status)
    if (type !== 'all') params.set('log_type', type)
    if (page > 1) params.set('log_page', String(page))
    const qs = params.toString()
    goto(qs ? `?${qs}` : '?', { keepFocus: true, noScroll: true })
  }

  function statusMeta(metadata: PushLogRow['metadata']): { text: string; cls: string } {
    const status = metadata?.status ?? 'unknown'
    if (status === 'sent') return { text: '성공', cls: 'log-badge--sent' }
    if (status === 'skipped') return { text: '스킵', cls: 'log-badge--skipped' }
    if (status === 'error') return { text: '실패', cls: 'log-badge--error' }
    return { text: status, cls: 'log-badge--skipped' }
  }

  // 시각은 KST 고정 표기(브라우저 로컬 시간대와 무관, SSR/하이드레이션 일치)
  function formatDateTime(iso: string): string {
    const kst = new Date(new Date(iso).getTime() + 9 * 60 * 60 * 1000)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${kst.getUTCFullYear()}.${pad(kst.getUTCMonth() + 1)}.${pad(kst.getUTCDate())} ${pad(kst.getUTCHours())}:${pad(kst.getUTCMinutes())}`
  }
  // ─── 테스트 발송(2026-11-16) — 알림별 실제 발송 경로(푸시·문자·채팅카드)로 CMS 직원 계정 1개에 보낸다 ───
  let testTargetId = $state('')
  let testSending = $state(false)
  let testResults = $state<{ notifyType: string; push: string; sms: string; card: string }[]>([])
  const testLabel = (type: string): string => pushConfig.find((r) => r.notify_type === type)?.label ?? type

  async function runTestSend(): Promise<void> {
    if (!testTargetId || testSending) return
    testSending = true
    testResults = []
    const fd = new FormData()
    fd.set('target_user_id', testTargetId)
    fd.set('notify_type', 'all')
    try {
      const res = await fetch('?/sendTestNotice', { method: 'POST', body: fd, headers: { 'x-sveltekit-action': 'true' } })
      const result = deserialize(await res.text())
      if (result.type === 'success') {
        testResults = (result.data as { results?: typeof testResults } | undefined)?.results ?? []
        csToast.success(`테스트 발송 ${testResults.length}종을 처리했습니다.`)
      } else if (result.type === 'failure') {
        csToast.error(failureReason(result.data) ?? '테스트 발송에 실패했습니다.')
      } else {
        csToast.error('테스트 발송에 실패했습니다.')
      }
    } catch {
      csToast.error('테스트 발송에 실패했습니다.')
    } finally {
      testSending = false
    }
  }

</script>

{#snippet consultForm()}
  <div class="push-row" class:push-row--open={consultOpen}>
    <div class="push-row-head">
      <button type="button" class="push-row-main" aria-expanded={consultOpen} aria-controls="consult-hours-panel" onclick={() => (consultOpen = !consultOpen)}>
        <ChevronIcon direction={consultOpen ? 'down' : 'right'} size={7} color="var(--cs-text-mid)" />
        <span class="push-row-label">상담 응대시간</span>
      </button>
    </div>

    <div class="flow-line">
      <span class="flow-item"><span class="flow-key">실행 조건</span>설정한 시간대에 고객이 상담 메시지를 보낼 때</span>
      <span class="flow-item"><span class="flow-key">실행 요소</span><span class="msg-badge">채팅 답변</span></span>
    </div>

    {#if consultOpen}
    <div class="entrance-box" id="consult-hours-panel">
      <span class="msg-field-title">채팅창 노출 문구</span>
      <div class="entrance-row">
        <input
          type="text"
          class="msg-input"
          maxlength={CONSULT_NOTICE_MAX}
          value={consultMsg}
          oninput={(e) => { consultMsgDraft = sanitizeConsultNotice(e.currentTarget.value); e.currentTarget.value = consultMsgDraft }}
          placeholder="예) 지금은 상담 시간이 아니에요. 남겨주시면 영업시간에 답변드릴게요."
          aria-label="채팅창 노출 문구"
          disabled={savingConsult}
        />
      </div>
      <span class="msg-meta">{consultMsg.length} / {CONSULT_NOTICE_MAX}자</span>

      <span class="msg-field-title consult-gap">자동 노출 시간 (한국 시간)</span>
      <div class="entrance-row">
        <label class="consult-time">
          <span class="consult-time-label">시작</span>
          <span class="consult-time-input">
            <CmsTimePicker value={consultStart} title="시작 시각 설정" ariaLabel="노출 시작 시각" disabled={savingConsult} onchange={(v) => { consultStartDraft = v }} />
          </span>
        </label>
        <span class="consult-tilde" aria-hidden="true">~</span>
        <label class="consult-time">
          <span class="consult-time-label">종료</span>
          <span class="consult-time-input">
            <CmsTimePicker value={consultEnd} title="종료 시각 설정" ariaLabel="노출 종료 시각" disabled={savingConsult} onchange={(v) => { consultEndDraft = v }} />
          </span>
        </label>
        <button
          type="button"
          class="btn-save-inline"
          class:dirty={consultDirty && !consultError}
          disabled={savingConsult || !consultDirty || !!consultError}
          onclick={saveConsult}
        >저장</button>
      </div>
      {#if consultError}
        <p class="msg-error" role="alert">{consultError}</p>
      {/if}
    </div>
    {/if}
  </div>
{/snippet}

{#snippet pushRow(row: PushConfigRow)}
  {@const spec = getNotifySpec(row.notify_type)}
  {@const isOpen = openType === row.notify_type}
  {@const flow = FLOW[row.notify_type]}
  <div class="push-row" class:push-row--open={isOpen}>
    <div class="push-row-head">
      <button
        type="button"
        class="push-row-main"
        aria-expanded={isOpen}
        aria-controls="msg-{row.notify_type}"
        disabled={!spec}
        onclick={() => toggleOpen(row)}
      >
        <ChevronIcon direction={isOpen ? 'down' : 'right'} size={7} color="var(--cs-text-mid)" />
        <span class="push-row-label">{row.label}</span>
        {#if row.message}
          <span class="msg-badge msg-badge--custom">문구 설정됨</span>
        {/if}
      </button>
      <button
        type="button"
        class="s-chip"
        class:s-chip--on={row.push_enabled}
        disabled={togglingConfigId === row.id}
        onclick={() => togglePushConfig(row)}
      >{row.push_enabled ? '발송 ON' : '발송 OFF'}</button>
    </div>

    {#if flow}
      <div class="flow-line">
        <span class="flow-item"><span class="flow-key">실행 조건</span>{condText(row, flow.cond)}</span>
        <span class="flow-item">
          <span class="flow-key">실행 요소</span>
          {#each flowElements(row) as el (el)}
            <span class="msg-badge" class:msg-badge--sms={el === '문자'}>{el}</span>
          {/each}
        </span>
        {#if flow.manual}
          <span class="flow-item"><span class="flow-key">수동 실행</span>{flow.manual}</span>
        {/if}
      </div>
    {/if}

    {#if isOpen && spec}
      {@const draft = draftOf(row)}
      {@const check = validateNotifyMessage(row.notify_type, draft)}
      {@const hasDraft = draft.trim() !== ''}
      {@const previewBody = applyNotifyTemplate(hasDraft ? draft : spec.defaultMessage, SAMPLE_VARS)}
      {@const smsDefault = data.smsDefaults[row.notify_type]}
      {@const smsPreview = hasDraft || !smsDefault ? `${withSmsPrefix(previewBody)}${previewBody.includes('http') || row.notify_type === 'locker_guide' || row.notify_type === 'locker_return_guide' ? '' : `\n${SAMPLE_LINK}`}` : smsDefault}
      <div class="msg-panel" id="msg-{row.notify_type}">
        <div class="msg-editor">
          <div class="msg-editor-head">
            <span class="msg-field-title">안내문장</span>
            <button type="button" class="btn-text-inline" onclick={() => fillDefaultMessage(row)}>기본 문구 불러오기</button>
          </div>
          <textarea
            class="msg-textarea"
            rows="4"
            maxlength={notifyMaxChars(row.notify_type)}
            bind:this={textareaEl}
            value={draft}
            oninput={(e) => { drafts[row.notify_type] = e.currentTarget.value }}
            placeholder={spec.defaultMessage}
            aria-label="{row.label} 안내문장"
          ></textarea>
          <div class="msg-meta">
            <span>{draft.length}/{notifyMaxChars(row.notify_type)}자</span>
            {#if spec.sms && draft.trim() !== ''}
              <span class:msg-meta--warn={check.smsKind !== 'SMS'}>문자 최대 {check.smsBytes}바이트 · {check.smsKind === 'SMS' ? '단문(SMS)' : check.smsKind === 'LMS' ? '장문(LMS)' : '2000바이트 초과'}</span>
            {/if}
            {#if draft.trim() === ''}<span>{row.notify_type === 'locker_assign_notice' ? '비워 두면 발송하지 않습니다.' : '비워 두면 기본 문구가 발송됩니다.'}</span>{/if}
          </div>
          {#if !check.ok}
            <p class="msg-error" role="alert">{check.error}</p>
          {/if}
          {#each check.warnings as w (w)}
            <p class="msg-warn">{w}</p>
          {/each}
          {#if ANSWER_TYPES.has(row.notify_type)}
            <p class="msg-warn">기본값은 실제 답변 내용({'{{답변내용}}'})입니다. 다른 문장으로 바꾸면 고객에게 답변 내용 대신 이 문장이 표시됩니다.</p>
          {/if}

          <div class="msg-preview">
            <span class="msg-field-title">{hasDraft || row.notify_type === 'locker_assign_notice' ? '미리보기(예시값)' : '현재 발송 중인 문구(예시값)'}</span>
            <div class="msg-preview-box"><span class="msg-preview-tag">푸시</span>{previewBody}</div>
            {#if spec.sms}
              <div class="msg-preview-box"><span class="msg-preview-tag">문자</span>{smsPreview}</div>
            {/if}
          </div>

          {#if row.notify_type === 'locker_guide'}
            <div class="entrance-box">
              <span class="msg-field-title">중앙현관 비밀번호</span>
              <div class="entrance-row">
                <input
                  type="text"
                  class="msg-input"
                  maxlength="10"
                  value={entranceValue}
                  oninput={(e) => { entranceDraft = sanitizeLockerInput(e.currentTarget.value); e.currentTarget.value = entranceDraft }}
                  placeholder="중앙현관 비밀번호 입력"
                  aria-label="무인보관함 중앙현관 비밀번호"
                  disabled={savingEntrance}
                />
                <button
                  type="button"
                  class="btn-save-inline"
                  class:dirty={entranceDirty && entranceValid}
                  disabled={savingEntrance || !entranceDirty || !entranceValid}
                  onclick={saveEntrance}
                >저장</button>
              </div>
              {#if !entranceValid}
                <p class="msg-error" role="alert">4~10자의 숫자·특수문자만 입력할 수 있습니다.</p>
              {/if}
            </div>
          {/if}

          {#if timerLegOf(row.notify_type)}
            {@const tleg = timerLegOf(row.notify_type) as LockerTimerLeg}
            <div class="entrance-box">
              <span class="msg-field-title">추가 자동 발송 시간 (한국 시간)</span>
              <div class="entrance-row entrance-row--timer">
              {#each timerLegsOf(tleg) as leg (leg)}
                <label class="consult-time consult-time--timer">
                  <span class="consult-time-label">{leg === 'pickupPrev' ? '수령 전날' : leg === 'pickup' ? '수령일 당일' : '반납일 당일'}</span>
                  <span class="consult-time-input">
                    <CmsTimePicker
                      instant
                      value={timerValue(leg)}
                      placeholder="없음"
                      title="추가 자동 발송 시간 설정"
                      ariaLabel={leg === 'pickupPrev' ? '수령 전날 추가 자동 발송 시간' : '추가 자동 발송 시간'}
                      disabled={savingTimerLeg === leg}
                      onchange={(v) => { timerDraft[leg] = v; void saveTimer(leg) }}
                    />
                  </span>
                </label>
              {/each}
              </div>
            </div>
          {/if}

          {#if row.notify_type === 'return_registration'}
            <div class="entrance-box">
              <span class="msg-field-title">반납정보 등록요청 발송 시간 (반납 일시 기준 · 몇 시간 몇 분 전)</span>
              <div class="entrance-row entrance-row--timer">
              {#each RETURN_REGISTER_LEGS as rleg (rleg)}
                <label class="consult-time">
                  <span class="consult-time-label">{RETURN_REGISTER_LEG_LABEL[rleg]}</span>
                  <span class="consult-time-input">
                    <CmsTimePicker
                      instant
                      value={regValue(rleg)}
                      placeholder="없음"
                      title="반납정보 등록요청 발송 시간 설정"
                      ariaLabel="{RETURN_REGISTER_LEG_LABEL[rleg]} 등록요청 발송 시간"
                      disabled={savingRegLeg === rleg}
                      onchange={(v) => { regDraft[rleg] = v; void saveRegTimer(rleg) }}
                    />
                  </span>
                </label>
              {/each}
              </div>
            </div>
          {/if}

          {#if row.notify_type === 'return_notice_quick_5h' || row.notify_type === 'return_notice_locker'}
            {@const nbLeg: ReturnNoticeBeforeLeg = row.notify_type === 'return_notice_quick_5h' ? 'quick' : 'locker'}
            <div class="entrance-box">
              <span class="msg-field-title">{nbLeg === 'quick' ? '퀵 반납 안내' : '무인보관함 반납 안내'} 발송 시간 (반납 일시 기준 · 몇 시간 몇 분 전)</span>
              <div class="entrance-row entrance-row--timer">
                <label class="consult-time">
                  <span class="consult-time-label">{nbLeg === 'quick' ? '퀵서비스 반납' : '방문·퀵 반납'}</span>
                  <span class="consult-time-input">
                    <CmsTimePicker
                      instant
                      value={nbValue(nbLeg)}
                      placeholder="없음"
                      title="{nbLeg === 'quick' ? '퀵 반납 안내' : '무인보관함 반납 안내'} 발송 시간 설정"
                      ariaLabel="{nbLeg === 'quick' ? '퀵 반납 안내' : '무인보관함 반납 안내'} 발송 시간"
                      disabled={savingNbLeg === nbLeg}
                      onchange={(v) => { nbDraft[nbLeg] = v; void saveNbTimer(nbLeg) }}
                    />
                  </span>
                </label>
              </div>
            </div>
          {/if}

          {#if row.notify_type === 'return_notice_courier'}
            <div class="entrance-box">
              <span class="msg-field-title">반납예정안내(배송) 발송 시간 (반납일 당일 · 한국 시간)</span>
              <div class="entrance-row entrance-row--timer">
                <label class="consult-time">
                  <span class="consult-time-label">택배 반납</span>
                  <span class="consult-time-input">
                    <CmsTimePicker
                      instant
                      value={courierValue}
                      placeholder="없음"
                      title="반납예정안내(배송) 발송 시간 설정"
                      ariaLabel="반납예정안내(배송) 발송 시간"
                      disabled={savingCourier}
                      onchange={(v) => { courierDraft = v; void saveCourierTimer() }}
                    />
                  </span>
                </label>
              </div>
            </div>
          {/if}

          {#if row.notify_type === 'return_remind'}
            <div class="entrance-box">
              <span class="msg-field-title">반납예정안내(일반) 발송 시간 (반납 일시 기준 · 몇 시간 몇 분 전)</span>
              <div class="entrance-row entrance-row--timer">
                <label class="consult-time">
                  <span class="consult-time-label">방문·방식 미지정 반납</span>
                  <span class="consult-time-input">
                    <CmsTimePicker
                      instant
                      value={remindValue}
                      placeholder="없음"
                      title="반납예정안내(일반) 발송 시간 설정"
                      ariaLabel="반납예정안내(일반) 발송 시간"
                      disabled={savingRemind}
                      onchange={(v) => { remindDraft = v; void saveRemindTimer() }}
                    />
                  </span>
                </label>
              </div>
            </div>
          {/if}

          <div class="msg-actions">
            <button
              type="button"
              class="btn-reset-inline"
              disabled={savingType === row.notify_type || !row.message}
              onclick={() => saveMessage(row, '')}
            >기본 문구로 복원</button>
            <button
              type="button"
              class="btn-save-inline"
              class:dirty={isMessageDirty(row) && check.ok}
              disabled={savingType === row.notify_type || !isMessageDirty(row) || !check.ok}
              onclick={() => saveMessage(row, draft)}
            >저장</button>
          </div>
        </div>

        <div class="msg-vars">
          <span class="msg-field-title">변수</span>
          <div class="msg-chips">
            {#each spec.vars as key (key)}
              <button
                type="button"
                class="var-chip"
                onmousedown={(e) => e.preventDefault()}
                onclick={() => insertVariable(row, key)}
                title={`{{${key}}} 삽입`}
              >
                <span class="var-chip-label">{NOTIFY_VARIABLES[key].label}</span>
                <span class="var-chip-var">{`{{${key}}}`}</span>
              </button>
            {/each}
          </div>
        </div>
      </div>
    {/if}
  </div>
{/snippet}

<div class="page-wrap">
  <div class="sections">

    <!-- ══════════════════════════════════════════
         섹션 a: 고객 라이프사이클 알림
    ══════════════════════════════════════════ -->
    <section class="setting-section">
      <div class="section-head">
        <h2 class="section-title">고객 알림 — 예약~대여~반납</h2>
        <span class="section-badge">{lifecycleRows.length}종</span>
      </div>

      <!-- 종류별 서류철 탭 — 선택한 탭만 목록에 보인다(분류는 화면 표시용, 발송과 무관) -->
      <div class="kind-tabs" role="tablist" aria-label="알림 종류">
        {#each kindTabs as tab (tab.id)}
          <button
            type="button"
            class="kind-tab"
            class:kind-tab--active={activeKind === tab.id}
            role="tab"
            id={`kind-tab-${tab.id}`}
            aria-selected={activeKind === tab.id}
            aria-controls="kind-panel"
            onclick={() => { activeKind = tab.id }}
          >{tab.label}<span class="kind-count">{tab.count}</span></button>
        {/each}
      </div>
      <div id="kind-panel" role="tabpanel" aria-labelledby={`kind-tab-${activeKind}`}>
        <div class="push-row-list push-row-list--sortable">
          <CmsDragList bind:items={tabList} itemKey={(r: PushConfigRow) => r.id} onreorder={onTabReorder}>
            {#snippet renderItem(row: PushConfigRow)}
              <div class="push-row-slot">
                {#if row.notify_type === CONSULT_ROW_KEY}{@render consultForm()}{:else}{@render pushRow(row)}{/if}
              </div>
            {/snippet}
          </CmsDragList>
        </div>
      </div>
    </section>

    <!-- ══════════════════════════════════════════
         섹션 b: 이벤트·쿠폰 발행 알림
    ══════════════════════════════════════════ -->
    <section class="setting-section">
      <div class="section-head">
        <h2 class="section-title">이벤트·쿠폰 발행 알림</h2>
      </div>

      <div class="push-row-list">
        {#each marketingRows as row (row.id)}
          {@render pushRow(row)}
        {/each}
      </div>
    </section>

    <!-- ══════════════════════════════════════════
         섹션 b-2: 예약 상세 하단 버튼 실행 가이드 (읽기 전용)
    ══════════════════════════════════════════ -->
    <section class="setting-section">
      <div class="section-head">
        <h2 class="section-title">관리자 버튼 실행 가이드</h2>
        <span class="section-badge">{BUTTON_GUIDE.length}종</span>
      </div>

      <div class="push-row-list">
        {#each BUTTON_GUIDE as g (g.button)}
          <div class="push-row">
            <div class="guide-name">{g.button}</div>
            <div class="flow-line">
              <span class="flow-item"><span class="flow-key">실행 조건</span>{g.stage}</span>
              <span class="flow-item">
                <span class="flow-key">실행 요소</span>{g.result}
                {#each g.notices as type (type)}
                  <span class="msg-badge" class:msg-badge--sms={getNotifySpec(type)?.sms}>{pushConfig.find((r) => r.notify_type === type)?.label ?? type}</span>
                {/each}
              </span>
            </div>
          </div>
        {/each}
      </div>
    </section>

    <section class="setting-section">
      <div class="section-head">
        <h2 class="section-title">테스트 발송</h2>
      </div>
      <div class="entrance-box">
        <div class="entrance-row">
          <select class="msg-input" bind:value={testTargetId} disabled={testSending} aria-label="테스트 발송 대상 계정">
            <option value="">대상 계정 선택</option>
            {#each adminList as a (a.id)}
              <option value={a.id}>{a.full_name || a.email}</option>
            {/each}
          </select>
          <button type="button" class="btn-save-inline" class:dirty={!!testTargetId && !testSending} disabled={!testTargetId || testSending} onclick={runTestSend}>
            {testSending ? '발송 중…' : '전체 테스트 발송'}
          </button>
        </div>
        {#if testResults.length > 0}
          <div class="admin-table-wrap">
            <table class="admin-table">
              <thead><tr><th>알림</th><th>푸시</th><th>문자</th><th>채팅카드</th></tr></thead>
              <tbody>
                {#each testResults as r (r.notifyType)}
                  <tr><td>{testLabel(r.notifyType)}</td><td>{r.push}</td><td>{r.sms}</td><td>{r.card}</td></tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}
      </div>
    </section>

    <!-- ══════════════════════════════════════════
         섹션 c: 관리자 알림 수신 (중앙관리)
    ══════════════════════════════════════════ -->
    <section class="setting-section">
      <div class="section-head">
        <h2 class="section-title">관리자 알림 수신 설정</h2>
        <span class="section-badge">{adminList.length}명</span>
      </div>

      {#if adminList.length > 0}
        <div class="admin-table-wrap">
          <table class="admin-table">
            <thead>
              <tr>
                <th class="at-name-col">관리자</th>
                {#each ADMIN_EVENTS as evt (evt.key)}
                  <th>{evt.label}</th>
                {/each}
              </tr>
            </thead>
            <tbody>
              {#each adminList as row (row.id)}
                <tr>
                  <td class="at-name-col">
                    <span class="at-name">{row.full_name || row.email}</span>
                    <span class="at-role-badge">{row.cms_role}</span>
                  </td>
                  {#each ADMIN_EVENTS as evt (evt.key)}
                    <td>
                      <button
                        type="button"
                        class="s-chip s-chip--sm"
                        class:s-chip--on={row[evt.field]}
                        disabled={togglingAdminCell === `${row.id}:${evt.key}` || isAdminRowLocked(row)}
                        title={isAdminRowLocked(row) ? '마스터 계정의 설정은 마스터만 변경할 수 있습니다.' : undefined}
                        onclick={() => toggleAdminNotify(row, evt.key, evt.field)}
                        aria-label="{row.full_name || row.email} {evt.label} 알림 {row[evt.field] ? '끄기' : '켜기'}"
                      >{row[evt.field] ? 'ON' : 'OFF'}</button>
                    </td>
                  {/each}
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {:else}
        <p class="empty-hint">등록된 관리자 계정이 없습니다.</p>
      {/if}
    </section>

    <!-- ══════════════════════════════════════════
         섹션 d: 발송 로그
    ══════════════════════════════════════════ -->
    <section class="setting-section">
      <div class="section-head">
        <h2 class="section-title">푸시알림 발송 로그</h2>
      </div>

      <div class="log-filter-row">
        <select
          class="log-filter-select"
          value={data.logStatus}
          onchange={(e) => applyLogFilter(e.currentTarget.value, data.logType, 1)}
          aria-label="상태 필터"
        >
          {#each STATUS_OPTIONS as opt (opt.value)}
            <option value={opt.value}>{opt.label}</option>
          {/each}
        </select>
        <select
          class="log-filter-select"
          value={data.logType}
          onchange={(e) => applyLogFilter(data.logStatus, e.currentTarget.value, 1)}
          aria-label="이벤트 필터"
        >
          {#each logTypeOptions as opt (opt.value)}
            <option value={opt.value}>{opt.label}</option>
          {/each}
        </select>
      </div>

      {#if data.logs.length > 0}
        <div class="log-table-wrap">
          <table class="log-table">
            <thead>
              <tr>
                <th>발송시각</th>
                <th>수신자</th>
                <th>이벤트</th>
                <th>상태</th>
                <th>내용</th>
              </tr>
            </thead>
            <tbody>
              {#each data.logs as log (log.id)}
                {@const meta = statusMeta(log.metadata)}
                <tr>
                  <td class="log-time">{formatDateTime(log.sent_at)}</td>
                  <td>{log.recipient_name}</td>
                  <td>{typeLabelMap.get(log.type) ?? log.type}</td>
                  <td><span class="log-badge {meta.cls}">{meta.text}</span></td>
                  <td class="log-body-cell">
                    <span class="log-title">{log.title}</span>
                    {#if log.metadata?.reason}
                      <span class="log-reason">{log.metadata.reason}</span>
                    {/if}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>

        <CmsPagination
          page={data.logPage}
          totalPages={data.totalLogPages}
          onpage={(p) => applyLogFilter(data.logStatus, data.logType, p)}
          variant="bottom"
          ariaLabel="발송 로그 페이지 탐색"
        />
      {:else}
        <p class="empty-hint">발송 로그가 없습니다.</p>
      {/if}
    </section>

  </div>
</div>

<style>
  .page-wrap {
    flex: 1;
    overflow-y: auto;
    padding: 32px 16px;
    min-width: 0;
  }

  .sections {
    display: flex;
    flex-direction: column;
    gap: 32px;
  }

  .setting-section {
    background: var(--cs-white);
    border-radius: var(--cms-radius-lg);
    padding: 34px 32px;
  }

  .section-head {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-bottom: 24px; /* 설명 문단을 없앤 자리 — 제목과 본문 사이 여백 */
  }

  .section-title {
    font: var(--text-pc-menu-kr-20);
    color: var(--cs-dark);
    margin: 0;
  }

  .section-badge {
    background: var(--cs-lilac);
    color: var(--cs-purple);
    font: var(--text-pc-body-14);
    font-weight: 700;
    padding: 2px 10px;
    border-radius: var(--radius-full);
    white-space: nowrap;
  }

  /* ─── 섹션 a·b: 알림 마스터 스위치 목록 ─── */
  .push-row-list {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  /* 순서 변경 가능한 목록(CmsDragList) — 행 사이 간격은 일반 목록과 같게, 알림 행은 손잡이 옆 남은 폭을 채운다 */
  .push-row-list--sortable :global(.drag-list) {
    gap: 12px;
  }
  .push-row-slot {
    flex: 1;
    min-width: 0;
  }
  /* 서류철 탭 — 면(fill) 색만 쓰고 보더·그림자 없음. 목록은 탭 바로 아래에 배경 묶음 없이 그대로 이어진다. 호버는 배경색 변경만. */
  .kind-tabs {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 4px;
    margin-bottom: 16px;
  }
  .kind-tab {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 10px 18px;
    border: none;
    border-radius: var(--cms-radius-sm) var(--cms-radius-sm) 0 0;
    background: var(--cs-lilac);
    color: var(--cs-text-mid);
    font: var(--text-pc-body-14);
    font-weight: 700;
    cursor: pointer;
    transition: background 0.15s, color 0.15s;
  }
  .kind-tab:hover:not(.kind-tab--active) {
    background: var(--cs-purple-op10);
  }
  .kind-tab--active {
    background: var(--cs-purple);
    color: var(--cs-white);
  }
  .kind-count {
    font: var(--text-pc-script-12);
    font-weight: 700;
    color: var(--cs-text-mid);
  }
  .kind-tab--active .kind-count {
    color: var(--cs-white);
  }

  .push-row {
    display: flex;
    flex-direction: column;
    padding: 14px 18px;
    background: var(--cs-surface-gray);
    border-radius: var(--cms-radius-sm);
  }

  .push-row-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }

  .push-row-main {
    display: flex;
    align-items: center;
    gap: 10px;
    flex: 1;
    min-width: 0;
    min-height: 44px;
    padding: 0;
    background: transparent;
    border: none;
    text-align: left;
    cursor: pointer;
  }

  .push-row-main:disabled {
    cursor: default;
  }

  .push-row-label {
    font: var(--text-pc-body-14);
    font-weight: 700;
    color: var(--cs-text);
  }

  .msg-badge {
    background: var(--cs-lilac);
    color: var(--cs-text-mid);
    font: var(--text-pc-script-12);
    font-weight: 700;
    padding: 2px 8px;
    border-radius: var(--radius-full);
    white-space: nowrap;
  }

  /* 알림별 실행 조건 / 실행 요소 한 줄 */
  .flow-line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 20px;
    padding: 0 0 4px 17px;
    font: var(--text-pc-script-12);
    color: var(--cs-text-mid);
  }

  .guide-name {
    display: flex;
    align-items: center;
    min-height: 44px;
    padding-left: 17px;
    font: var(--text-pc-body-14);
    font-weight: 700;
    color: var(--cs-text);
  }

  .flow-item {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
  }

  .flow-key {
    font-weight: 700;
    color: var(--cs-text);
  }

  .msg-badge--sms {
    color: var(--cs-purple);
  }

  .msg-badge--custom {
    background: var(--cs-purple);
    color: var(--cs-white);
  }

  /* ─── 안내문장 편집 패널 ─── */
  .msg-panel {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 240px;
    gap: 20px;
    margin-top: 14px;
    padding-top: 16px;
    border-top: 1px solid var(--cs-lilac);
  }

  .msg-editor {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }

  .msg-editor-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .msg-field-title {
    font: var(--text-pc-body-14);
    font-weight: 700;
    color: var(--cs-text);
  }

  .msg-textarea {
    width: 100%;
    box-sizing: border-box;
    padding: 10px 16px;
    background: var(--cs-white);
    border: none;
    border-radius: var(--radius-sm);
    font: var(--text-pc-body-14);
    color: var(--cs-text);
    resize: vertical;
  }

  .msg-textarea::placeholder {
    color: var(--cs-text-light);
  }

  .msg-textarea:focus {
    outline: 2px solid var(--cs-focus-ring);
    outline-offset: -2px;
  }

  .entrance-box {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: 6px;
  }

  .entrance-row {
    display: flex;
    gap: 8px;
    align-items: center;
  }

  .consult-gap {
    margin-top: 10px;
  }
  .consult-time {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .consult-time-label {
    font: var(--text-pc-body-14);
    font-weight: 700;
    color: var(--cs-text-mid);
  }
  /* 추가 자동 발송 시간 — 수령 전날·수령일 당일 칸을 한 행에 나란히(좁으면 줄바꿈) */
  .entrance-row--timer {
    flex-wrap: wrap;
    gap: 8px 28px;
  }
  .consult-time-input {
    display: block;
    flex: none;
    width: 140px;
  }
  .consult-tilde {
    color: var(--cs-text-mid);
  }

  .msg-input {
    flex: 1;
    min-width: 0;
    box-sizing: border-box;
    height: 40px;
    padding: 0 16px;
    background: var(--cs-white);
    border: none;
    border-radius: var(--radius-sm);
    font: var(--text-pc-body-14);
    color: var(--cs-text);
  }

  .msg-input::placeholder {
    color: var(--cs-text-light);
  }

  .msg-input:focus {
    outline: 2px solid var(--cs-focus-ring);
    outline-offset: -2px;
  }

  .msg-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 14px;
    font: var(--text-pc-script-12);
    color: var(--cs-text-mid);
  }

  .msg-meta--warn {
    color: var(--cs-purple);
    font-weight: 700;
  }

  .msg-error {
    margin: 0;
    font: var(--text-pc-script-12);
    font-weight: 700;
    color: var(--cs-red-badge);
  }

  .msg-warn {
    margin: 0;
    font: var(--text-pc-script-12);
    color: var(--cs-text-mid);
  }

  .msg-preview {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: 4px;
  }

  .msg-preview-box {
    padding: 10px 14px;
    background: var(--cs-white);
    border-radius: var(--radius-sm);
    font: var(--text-pc-body-14);
    color: var(--cs-text);
    white-space: pre-wrap;
    word-break: keep-all;
  }

  .msg-preview-tag {
    display: inline-block;
    margin-right: 8px;
    padding: 1px 8px;
    background: var(--cs-lilac);
    color: var(--cs-purple);
    border-radius: var(--radius-full);
    font: var(--text-pc-script-12);
    font-weight: 700;
  }

  .msg-actions {
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: 10px;
    margin-top: 4px;
  }

  /* cms-uiux.md §0-10-D 섹션 인라인 저장 버튼 — 변경사항이 있을 때만 활성 */
  .btn-save-inline {
    padding: 5px 14px;
    border: 1.5px solid var(--cs-border);
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--cs-text-light);
    font: var(--text-pc-script-12);
    cursor: not-allowed;
    min-height: 32px;
    transition: background 0.12s, border-color 0.12s, color 0.12s;
  }

  .btn-save-inline.dirty {
    border-color: var(--cs-purple);
    background: var(--cs-purple);
    color: var(--cs-white);
    cursor: pointer;
  }

  .btn-save-inline.dirty:hover {
    opacity: 0.85;
  }

  /* 보조 텍스트 버튼 — 면(fill)·테두리 없이 글자만, 호버는 배경색 변경만 */
  .btn-reset-inline,
  .btn-text-inline {
    padding: 5px 10px;
    min-height: 32px;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--cs-text-mid);
    font: var(--text-pc-script-12);
    cursor: pointer;
    transition: background 0.12s;
  }

  .btn-reset-inline:hover:not(:disabled),
  .btn-text-inline:hover {
    background: var(--cs-lilac);
  }

  .btn-reset-inline:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  /* ─── 변수 선택 패널 ─── */
  .msg-vars {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }

  .msg-hint {
    margin: 0;
    font: var(--text-pc-script-12);
    color: var(--cs-text-mid);
  }

  .msg-chips {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .var-chip {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-height: 36px;
    padding: 6px 12px;
    border: none;
    border-radius: var(--cms-radius-sm);
    background: var(--cs-white);
    text-align: left;
    cursor: pointer;
    transition: background 0.1s;
  }

  .var-chip:hover {
    background: var(--cs-lilac);
  }

  .var-chip-label {
    font: var(--text-pc-script-12);
    font-weight: 700;
    color: var(--cs-text);
    white-space: nowrap;
  }

  .var-chip-var {
    font: var(--text-pc-script-12);
    font-family: monospace;
    color: var(--cs-purple);
    white-space: nowrap;
  }

  /* ─── on/off 칩 버튼 (rental 설정 페이지와 동일 컨벤션) ─── */
  /* cms-uiux.md §0-10-G DetailPanel 전용 버튼 — 대형(44px·padding 0 20px·15px·body-14). OFF 상태는 토글 구분을 위해 기존 흰 배경 유지 */
  .s-chip {
    height: 44px;
    padding: 0 20px;
    border: 1px solid var(--cs-lilac);
    border-radius: var(--cms-radius-md);
    background: var(--cs-white);
    color: var(--cs-text-mid);
    font: var(--text-pc-body-14);
    cursor: pointer;
    transition: background 0.15s, color 0.15s, border-color 0.15s;
  }

  .s-chip--on {
    background: var(--cs-purple);
    color: var(--cs-white);
    border-color: var(--cs-purple);
  }

  .s-chip--on:hover:not(:disabled) {
    background: var(--cs-purple-hover);
    border-color: var(--cs-purple-hover);
  }

  .s-chip:not(.s-chip--on):hover {
    border-color: rgba(59, 47, 138, 0.4);
    background: rgba(59, 47, 138, 0.04);
  }

  .s-chip:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .s-chip--sm {
    height: 28px;
    padding: 0 12px;
    font: var(--text-pc-script-12);
  }

  /* ─── 섹션 c: 관리자 알림 테이블 ─── */
  .admin-table-wrap {
    overflow-x: auto;
  }

  .admin-table {
    width: 100%;
    border-collapse: collapse;
  }

  .admin-table th {
    text-align: left;
    padding: 10px 14px;
    font: var(--text-pc-body-14);
    font-weight: 700;
    color: var(--cs-text-mid);
    border-bottom: 1px solid var(--cs-lilac);
    white-space: nowrap;
  }

  .admin-table td {
    padding: 12px 14px;
    border-bottom: 1px solid var(--cs-lilac);
    vertical-align: middle;
  }

  .at-name-col {
    display: flex;
    align-items: center;
    gap: 8px;
    white-space: nowrap;
  }

  .at-name {
    font: var(--text-pc-body-14);
    font-weight: 700;
    color: var(--cs-text);
  }

  .at-role-badge {
    background: var(--cs-lilac);
    color: var(--cs-purple);
    font: var(--text-pc-script-12);
    font-weight: 700;
    padding: 2px 8px;
    border-radius: var(--radius-full);
    white-space: nowrap;
  }

  /* ─── 섹션 d: 발송 로그 ─── */
  .log-filter-row {
    display: flex;
    gap: 10px;
    margin-bottom: 20px;
  }

  .log-filter-select {
    height: 36px;
    padding: 0 12px;
    border: 1px solid var(--cs-lilac);
    border-radius: var(--cms-radius-sm);
    background: var(--cs-white);
    color: var(--cs-text);
    font: var(--text-pc-body-14);
    cursor: pointer;
  }

  .log-table-wrap {
    overflow-x: auto;
  }

  .log-table {
    width: 100%;
    border-collapse: collapse;
  }

  .log-table th {
    text-align: left;
    padding: 10px 14px;
    font: var(--text-pc-body-14);
    font-weight: 700;
    color: var(--cs-text-mid);
    border-bottom: 1px solid var(--cs-lilac);
    white-space: nowrap;
  }

  .log-table td {
    padding: 12px 14px;
    border-bottom: 1px solid var(--cs-lilac);
    font: var(--text-pc-body-14);
    color: var(--cs-text);
  }

  .log-time {
    color: var(--cs-text-mid);
    white-space: nowrap;
  }

  .log-badge {
    display: inline-flex;
    padding: 3px 10px;
    border-radius: var(--radius-full);
    font: var(--text-pc-script-12);
    font-weight: 700;
    white-space: nowrap;
  }

  .log-badge--sent {
    background: rgba(59, 47, 138, 0.08);
    color: var(--cs-purple);
  }

  .log-badge--error {
    background: rgba(255, 53, 53, 0.08);
    color: var(--cs-red-badge);
  }

  .log-badge--skipped {
    background: var(--cs-lilac);
    color: var(--cs-text-mid);
  }

  .log-body-cell {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .log-title {
    color: var(--cs-text);
  }

  .log-reason {
    font: var(--text-pc-script-12);
    color: var(--cs-text-light);
  }

  /* ─── 빈 상태 ─── */
  .empty-hint {
    font: var(--text-pc-body-14);
    color: var(--cs-text-mid);
    text-align: center;
    padding: 20px 0;
    margin: 0;
  }
</style>
