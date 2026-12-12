// 보안관제 화면 상단 안내 — 꺼져 있는 방어 항목을 한 줄씩 돌려준다(읽지 못한 항목 null 은 안내하지 않는다).
export interface GuardSwitchState {
  enabled: boolean | null
  autoBlock: boolean | null
  rateLimitEnabled: boolean | null
  alert: { enabled: boolean; push: boolean; sms: boolean } | null
}

export function guardOffWarnings(s: GuardSwitchState): string[] {
  const out: string[] = []
  if (s.enabled === false) out.push('보안 관제가 꺼져 있습니다.')
  else if (s.autoBlock === false) out.push('위험 접속지 자동 차단이 꺼져 있습니다.') // 관제가 꺼지면 자동 차단도 함께 멈춘다
  if (s.rateLimitEnabled === false) out.push('요청 횟수 제한이 꺼져 있습니다.')
  if (s.alert && (!s.alert.enabled || (!s.alert.push && !s.alert.sms))) out.push('긴급 경보가 꺼져 있습니다.')
  return out
}
