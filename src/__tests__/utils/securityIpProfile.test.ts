import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { queryForRecord } from '$lib/server/guard/signatures'
import { agentLabel, describeAct, describeOrigin, gapLabel, judge, type IpEvent, type IpProfile, eventDetail } from '$lib/utils/securityIpProfile'

const base = { total: 4, attack_count: 3, staff_logins: 0, member_count: 0 } as IpProfile

describe('차단 접속지 행위 기록 문구', () => {
  it('판단 — 로그인 흔적이 있으면 공격 기록이 있어도 정상 사용자 가능성을 먼저 알린다', () => {
    expect(judge(base)).toContain('실수로 보기 어렵습니다')
    expect(judge({ ...base, member_count: 1 })).toContain('정상 사용자')
    expect(judge({ ...base, staff_logins: 1 })).toContain('정상 사용자')
    expect(judge({ ...base, attack_count: 0 })).toContain('판단하기 어렵습니다')
    expect(judge({ ...base, total: 0, attack_count: 0 })).toContain('기록이 없어')
  })
  it('탐지 규칙마다 쉬운 설명이 있다', () => {
    const src = ['signatures', 'burst'].map((f) => readFileSync(`src/lib/server/guard/${f}.ts`, 'utf8')).join('\n')
    const names = [...src.matchAll(/signature: '([a-z0-9_]+)'/g)].map((m) => m[1])
    expect(names.length).toBeGreaterThan(20)
    expect(names.filter((n) => describeAct(n, '') === '의심 행동이 기록됨')).toEqual([])
    expect(describeAct('ai_gptbot', 'ai_agent')).toContain('AI')
  })
  it('기기 정보와 간격을 읽기 쉽게 바꾼다', () => {
    expect(agentLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36')).toBe('Chrome 131 · 맥')
    expect(agentLabel('')).toBe('정보 없음')
    expect(gapLabel(undefined, '2026-12-16T03:50:16Z')).toBe('첫 행동')
    expect(gapLabel('2026-12-16T03:50:16Z', '2026-12-16T03:50:21Z')).toBe('5초 뒤')
    expect(gapLabel('2026-12-16T03:50:16Z', '2026-12-16T05:52:16Z')).toBe('2시간 2분 뒤')
  })
})

describe('공격 요청의 쿼리 기록', () => {
  it('공격 문자열은 남기고 개인정보·인증값은 가린다', () => {
    expect(queryForRecord('?filename=..%2f..%2fetc%2fpasswd')).toBe('?filename=../../etc/passwd')
    const out = queryForRecord('?access_token=abc123&q=a%40b.com&t=010-1234-5678&email=x&f=../')
    for (const leak of ['abc123', 'a@b.com', '1234-5678', 'email=x']) expect(out).not.toContain(leak)
    expect(out).toContain('f=../')
    expect(queryForRecord(`?q=${'a'.repeat(900)}`).length).toBe(500)
  })
  it('어떤 주소가 와도 처리 시간이 길어지지 않는다', () => {
    for (const unit of ['?key', '?', '&key', 'a', '@', 'a@', '0', '01', '%', '%25', '%00', '.a', '010-']) {
      const q = `?q=<script>${unit.repeat(Math.floor(16000 / unit.length))}`
      const t = performance.now()
      queryForRecord(q)
      expect(performance.now() - t, unit).toBeLessThan(50)
    }
  })
  it('DB 가 거절하는 글자(제어문자·반쪽 이모지)를 남기지 않는다', () => {
    const bad = /[\p{Cc}\p{Cs}]/u
    expect(queryForRecord('?q=a%E2%80%AEb')).toBe('?q=ab')
    expect(queryForRecord('?q=<script>&z=%00%1f')).toBe('?q=<script>&z=')
    for (let pad = 480; pad < 510; pad++) {
      const out = queryForRecord(`?q=${'a'.repeat(pad)}${encodeURIComponent('😀😀😀')}`)
      expect(bad.test(out)).toBe(false)
      expect(out.length).toBeLessThanOrEqual(500)
    }
    expect(bad.test(queryForRecord(`?q=${'a'.repeat(1990)}${'😀'.repeat(20)}`))).toBe(false)
  })
  it('이름·전화·인증값은 깨진 주소나 다른 주소 안에 들어 있어도 가린다', () => {
    const cases: [string, string][] = [
      ['?name=홍길동', '홍길동'], ['?tel=0212345678', '0212345678'], ['?otp=123456', '123456'], ['?pass=hello', 'hello'], ['?jwt=abcdef', 'abcdef'], ['?pin=9876', '9876'],
      ['?x=%&q=010%2D1234%2D5678', '5678'], ['?x=%&e=a%40b.com', 'b.com'], ['?q=010+1234+5678', '5678'],
      ['?%74oken=abcdef', 'abcdef'], ['?next=%2Fa%3Ftoken%3Dabcdef', 'abcdef'], ['?email=aa%26secretpart', 'secretpart'], ['?user[name]=홍길동', '홍길동'],
      ['?invite=INVITEVALUE', 'INVITEVALUE'], ['?recover=RECOVERVALUE', 'RECOVERVALUE'], ['?returnTo=%2Fcms%2Flogin%3Frecover%3DRECOVERVALUE', 'RECOVERVALUE'],
      ['?to\u200bken=abcdef', 'abcdef'], ['?x=Bearer eyJhbGciOi.eyJzdWIi.c2ln', 'eyJzdWIi'],
    ]
    for (const [q, leak] of cases) expect(queryForRecord(q), q).not.toContain(leak)
    expect(queryForRecord('?filename=../x&productName=소니&q=카메라')).toBe('?filename=../x&productName=소니&q=카메라')
  })
})

describe('탐지 기록 한 건의 상세', () => {
  const row = { id: 7, created_at: '2026-12-16T08:14:16Z', category: 'probe', signature: 'probe_php_script', severity: 2, score: 30, method: 'GET', path: '/a.php', user_agent: 'x', detail: { query: 'a=1' }, action: 'observed' }
  const past = (id: number, at: string, running: number) => ({ id, at, category: 'probe', signature: 'probe_php_script', severity: 2, score: 30, running, method: 'GET', path: '/a.php', user_agent: 'x', detail: {}, action: 'observed' })
  it('접속지 기록을 불러오기 전에도 그 건의 내용을 보여주고, 누적 점수·간격은 비워 둔다', () => {
    expect(eventDetail(row, null)).toMatchObject({ event: { id: 7, at: row.created_at, method: 'GET', detail: { query: 'a=1' } }, running: null, gap: null })
  })
  it('접속지 기록이 있으면 누적 점수와 앞 행동과의 간격을 붙인다', () => {
    const p = { total: 2, events: [past(6, '2026-12-16T08:14:06Z', 30), past(7, row.created_at, 60)] }
    expect(eventDetail(row, p)).toMatchObject({ running: 60, gap: '10초 뒤' })
    expect(eventDetail({ ...row, id: 6, created_at: '2026-12-16T08:14:06Z' }, p)).toMatchObject({ running: 30, gap: '첫 행동' })
  })
  it('최근 200건만 불러온 접속지의 맨 앞 기록·목록에 없는 기록은 첫 행동이라고 하지 않는다', () => {
    const p = { total: 300, events: [past(7, row.created_at, 30)] }
    expect(eventDetail(row, p).gap).toBeNull()
    expect(eventDetail({ ...row, id: 1 }, p)).toMatchObject({ running: null, gap: null })
  })
})

describe('접속지 출처·우회로 설명', () => {
  const ev = (detail: Record<string, unknown>, id = 1): IpEvent => ({ id, at: '2026-12-22T00:00:00Z', category: 'probe', signature: 'x', severity: 1, score: 1, running: 1, method: 'GET', path: '/', user_agent: null, detail, action: 'observed' })

  it('수집된 정보가 없으면 그렇다고 알린다', () => {
    const d = describeOrigin([ev({}), ev({ query: 'a' })])
    expect(d.source).toContain('수집된 출처 정보가 없습니다')
    expect(d.route).toBe('')
  })

  it('국내 통신사는 일반 통신망으로 설명한다', () => {
    const d = describeOrigin([ev({ origin: { country: 'KR', city: 'Seoul', asn: 4766 } })])
    expect(d.source).toBe('대한민국 · Seoul · KT (통신망 번호 4766)')
    expect(d.route).toContain('국내 통신사')
    expect(d.route).toContain('확인할 수 없습니다')
    // 단정하지 않는다 — 호스팅사가 알려 준 값이라 추정으로만 말한다
    expect(d.route).toContain('추정')
    expect(d.route).not.toContain('회선(가정·휴대폰·사무실)입니다')
    expect(d.route).toContain('정상으로 표시')
  })

  it('클라우드·호스팅 대역은 서버를 거친 접속으로 설명한다', () => {
    const d = describeOrigin([ev({ origin: { country: 'US', asn: 14061 } })])
    expect(d.source).toBe('미국 · DigitalOcean (통신망 번호 14061)')
    expect(d.route).toContain('서버 대역')
    expect(d.route).toContain('우회')
    expect(d.route).toContain('추정')
  })

  it('모르는 통신망은 단정하지 않는다', () => {
    const d = describeOrigin([ev({ origin: { country: 'DE', asn: 64999 } })])
    expect(d.source).toBe('독일 · 통신망 번호 64999')
    expect(d.route).toContain('판단할 수 없습니다')
  })

  it('통신망 번호가 없으면 우회 여부를 판단하지 않는다', () => {
    const d = describeOrigin([ev({ origin: { country: 'ZZ' } })])
    expect(d.source).toBe('ZZ')
    expect(d.route).toContain('통신망 정보가 없어')
  })

  it('가장 최근 기록의 출처를 쓰고, 나라가 여러 곳이면 알린다', () => {
    const d = describeOrigin([ev({ origin: { country: 'US', asn: 14061 } }, 1), ev({}, 2), ev({ origin: { country: 'NL', asn: 14061 } }, 3)])
    expect(d.source).toContain('네덜란드')
    expect(d.route).toContain('기록마다 나라가 다릅니다')
  })

  it('형식이 깨진 값은 화면에 내지 않는다', () => {
    const d = describeOrigin([ev({ origin: { country: '<b>', city: 5, asn: 'x' } })])
    expect(d.source).toContain('수집된 출처 정보가 없습니다')
  })
})
