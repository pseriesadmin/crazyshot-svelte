import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { EMPTY_RETURN_REGISTER_TIMER, parseReturnRegisterTime, parseReturnRegisterTimer } from '$lib/utils/returnRegisterTimer'
import { RETURN_NOTICE_BUTTON_LABEL, RETURN_NOTICE_NOTIFY_TYPE, RETURN_NOTICE_STAGES, RETURN_SUBMIT_LINK_TYPES, isReturnNoticeStage, returnSubmitPath } from '$lib/utils/returnNotice'

describe('반납정보 등록요청 타이머 값 해석(반납 일시 기준 NN:NN 전)', () => {
  it('화면 선택값: 빈 값은 해제(null), 01:00~24:00 10분 단위만 허용 → 분으로 변환, 그 밖은 undefined', () => {
    expect(parseReturnRegisterTime('')).toBeNull()
    expect(parseReturnRegisterTime(null)).toBeNull()
    expect(parseReturnRegisterTime('01:00')).toBe(60)
    expect(parseReturnRegisterTime('03:30')).toBe(210)
    expect(parseReturnRegisterTime('24:00')).toBe(1440)
    for (const bad of ['00:00', '00:50', '09:15', '24:10', '5', 3, undefined]) expect(parseReturnRegisterTime(bad)).toBeUndefined()
  })

  it('저장값 해석: 분 숫자만 인정 — 범위 밖·옛 HH:MM 문자열은 null', () => {
    expect(parseReturnRegisterTimer(null)).toEqual(EMPTY_RETURN_REGISTER_TIMER)
    expect(parseReturnRegisterTimer({ visit: 180, quick: 30, locker: '09:30' })).toEqual({ visit: 180, quick: null, locker: null, courier: null })
    expect(parseReturnRegisterTimer({ visit: 60, quick: 1440, locker: 720, courier: 360 })).toEqual({ visit: 60, quick: 1440, locker: 720, courier: 360 })
    expect(parseReturnRegisterTimer({ visit: '09:10', quick: '24:00' })).toEqual(EMPTY_RETURN_REGISTER_TIMER)
  })
})

describe('등록요청 단계·링크 규칙', () => {
  it('reg_* 세 단계는 모두 return_registration 알림 유형이고 버튼 라벨이 있다', () => {
    for (const st of ['reg_visit', 'reg_quick', 'reg_locker', 'reg_courier'] as const) {
      expect(isReturnNoticeStage(st)).toBe(true)
      expect(RETURN_NOTICE_STAGES).toContain(st)
      expect(RETURN_NOTICE_NOTIFY_TYPE[st]).toBe('return_registration')
      expect(RETURN_NOTICE_BUTTON_LABEL[st]).toBe('반납정보 등록')
    }
  })

  it('푸시 링크를 등록 화면으로 보내는 유형에 return_registration·방식별 안내가 들어 있고 return_remind 는 없다', () => {
    expect(RETURN_SUBMIT_LINK_TYPES.has('return_registration')).toBe(true)
    expect(RETURN_SUBMIT_LINK_TYPES.has('return_notice_locker')).toBe(true)
    expect(RETURN_SUBMIT_LINK_TYPES.has('return_notice_courier')).toBe(false) // 택배 안내는 버튼 없는 사전 안내(2026-12-06)
    expect(RETURN_SUBMIT_LINK_TYPES.has('return_remind')).toBe(false)
    expect(returnSubmitPath(77)).toBe('/account/rental/77/return-submit')
  })
})

describe('배송 반납 등록요청 타이머(Migration #885)', () => {
  it('배송 반납 칸도 파싱·검증한다', () => {
    expect(parseReturnRegisterTimer({ courier: 240 }).courier).toBe(240)
    expect(parseReturnRegisterTimer({ courier: '13:25' }).courier).toBeNull()
  })
  it('택배 안내(courier)는 버튼 없는 사전 안내', () => {
    expect(RETURN_NOTICE_BUTTON_LABEL.courier).toBe('')
  })
})

describe('발송 코드 연결(소스 점검)', () => {
  const read = (p: string): string => readFileSync(p, 'utf-8')

  it('문자 기본 링크: return_registration 도 반납 등록 화면 풀링크', () => {
    const sms = read('src/lib/server/sms.ts')
    expect(sms).toMatch(/case 'return_registration':[\s\S]{0,200}returnSubmitPath\(reservationId\)/)
  })

  it('푸시 링크: 반납 등록 유형이면 반납 등록 화면, 그 밖은 기존 목록', () => {
    const push = read('src/lib/server/push.ts')
    expect(push).toMatch(/RETURN_SUBMIT_LINK_TYPES\.has\(notifyType\) \? returnSubmitPath\(reservationId\) : '\/account\/rental'/)
  })

  it('채팅카드: 수동 [반납 정보 요청]·자동발송 카드도 반납 등록 화면 링크(Migration #823)', () => {
    const mig = read('supabase/migrations/20261113120000_823_return_registration_card_link.sql')
    expect(mig).toContain("WHEN p_notify_type = ''return_registration'' THEN ''/account/rental/'' || p_reservation_id::TEXT || ''/return-submit''")
    expect(mig).toContain('0c547f2b9811dc6ca121cc187be3c7a0')
  })

  it('크론: 시점이 하나라도 설정되면 claim_return_register_before_targets 를 두 번째 원천으로 호출(NN:NN 전 분 값)', () => {
    const cron = read('src/routes/api/cron/return-notice/+server.ts')
    expect(cron).toContain("rpc: 'claim_return_register_before_targets'")
    expect(cron).toContain('p_courier_minutes: registerTimer.courier')
    expect(cron).toContain('getReturnRegisterTimer')
    expect(cron).toContain('hasRegisterTimer')
  })

  it('Migration #825: 반납일 당일 시각(분) 선점 함수는 서버 전용이고 지정 시각 이후 1시간·반납 1시간 뒤까지만 대상이다', () => {
    const mig = read('supabase/migrations/20261113140000_825_return_register_clock_time.sql')
    expect(mig).toContain('REVOKE ALL ON FUNCTION public.claim_return_register_clock_targets(integer, integer, integer, integer) FROM PUBLIC, anon, authenticated;')
    expect(mig).toContain('GRANT EXECUTE ON FUNCTION public.claim_return_register_clock_targets(integer, integer, integer, integer) TO service_role;')
    expect(mig).toContain('now() >= d.due_at')
    expect(mig).toContain("now() <  d.due_at + interval '1 hour'")
    expect(mig).toContain("now() <  d.ret_at + interval '1 hour'")
  })

  it('Migration #887: 반납 일시 NN:NN 전 함수 2종은 서버 전용이고 값은 60~1440분, 발송 시각 이후 1시간 안에서만 대상이다', () => {
    const mig = read('supabase/migrations/20261206190000_887_return_before_minutes_targets.sql')
    expect(mig).toContain('REVOKE ALL ON FUNCTION public.get_return_remind_before_targets(integer, integer) FROM PUBLIC, anon, authenticated;')
    expect(mig).toContain('GRANT EXECUTE ON FUNCTION public.get_return_remind_before_targets(integer, integer) TO service_role;')
    expect(mig).toContain('REVOKE ALL ON FUNCTION public.claim_return_register_before_targets(integer, integer, integer, integer, integer) FROM PUBLIC, anon, authenticated;')
    expect(mig).toContain('GRANT EXECUTE ON FUNCTION public.claim_return_register_before_targets(integer, integer, integer, integer, integer) TO service_role;')
    expect(mig).toContain('p_minutes < 60 OR p_minutes > 1440')
    expect(mig).toContain('b.mins BETWEEN 60 AND 1440')
    const base = read('supabase/migrations/20261206180000_886_return_hours_before_targets.sql')
    expect(base).toContain("now() <  x.ret_at - make_interval(hours => p_hours) + interval '1 hour'")
    expect(base).toContain('(b.ret_at - make_interval(hours => b.mins)) AS due_at')
  })

  it('설정 저장 액션: manager 이상 게이트 + 감사 로그', () => {
    const srv = read('src/routes/cms/set/push/+page.server.ts')
    const start = srv.indexOf('updateReturnRegisterTimer: async')
    expect(start).toBeGreaterThan(0)
    const body = srv.slice(start, start + 2200)
    expect(body).toContain('hasSettingsAccess(cmsRole)')
    expect(body).toContain('insertCmsAdminAuditLog')
  })
})
