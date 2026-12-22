import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_DECOY_PATHS, cleanDecoyPaths, detectDecoy, looksReferred } from '$lib/server/guard/decoy'
import { detectRequest } from '$lib/server/guard/signatures'

// 프로젝트 루트 — 시험은 루트에서 실행한다(이 파일이 다른 폴더에 복사돼 있어도 실제 화면·robots.txt 를 본다)
const ROOT = process.cwd()
const paths = cleanDecoyPaths(undefined)

describe('함정 주소', () => {
  it('함정 주소와 그 아래 주소만 잡는다', () => {
    for (const p of DEFAULT_DECOY_PATHS) {
      expect(detectDecoy(p, paths)?.signature).toBe('decoy_trap_path')
      expect(detectDecoy(`${p}/`, paths)).not.toBeNull()
      expect(detectDecoy(`${p}/users.csv`, paths)).not.toBeNull()
      expect(detectDecoy(`${p}x`, paths)).toBeNull()
      expect(detectDecoy(`/products${p}`, paths)).toBeNull()
    }
  })
  it('주소를 꾸며도(인코딩·겹친 슬래시·대소문자) 잡는다', () => {
    expect(detectDecoy('/Backup-Admin/', paths)).not.toBeNull()
    expect(detectDecoy('//backup-admin//db', paths)).not.toBeNull()
    expect(detectDecoy('/%62ackup-admin', paths)).not.toBeNull()
    expect(detectDecoy('/%2562ackup-admin', paths)).not.toBeNull()
  })
  it('즉시 차단 표시와 위험 등급 3을 단다', () => {
    expect(detectDecoy('/internal-api/export', paths)).toMatchObject({ category: 'probe', severity: 3, instantBlock: true })
  })
  it('손님이 실제로 가는 주소는 잡지 않는다', () => {
    for (const p of ['/', '/products', '/products/sony-fx3', '/cart', '/cms', '/cms/set/security', '/api/chat/message', '/account/rental', '/hype-pack', '/crazylog/123', '/help', '/robots.txt', '/admin', '/backup', '/internal'])
      expect(detectDecoy(p, paths), p).toBeNull()
  })
  it('목록 정리 — 홈이나 한 글자짜리, 이상한 글자는 함정이 되지 않는다', () => {
    expect(cleanDecoyPaths(['/', '', 'no-slash', '/a', '/Trap-One/', '/trap one', '/trap-one'])).toEqual(['/trap-one'])
    expect(detectDecoy('/', cleanDecoyPaths(['/']))).toBeNull()
    expect(detectDecoy('/anything', [])).toBeNull()
  })
  it('함정 주소로 실제 화면·기능이 만들어져 있지 않다', () => {
    for (const p of DEFAULT_DECOY_PATHS) {
      expect(fs.existsSync(path.join(ROOT, 'src/routes', p.slice(1))), p).toBe(false)
      expect(fs.existsSync(path.join(ROOT, 'static', p.slice(1))), p).toBe(false)
    }
  })
  it('robots.txt 에 모든 함정 주소가 접근 금지로 적혀 있다(규칙을 지키는 검색 로봇이 걸리지 않게)', () => {
    const robots = fs.readFileSync(path.join(ROOT, 'static/robots.txt'), 'utf-8')
    for (const p of DEFAULT_DECOY_PATHS) expect(robots).toContain(`Disallow: ${p}\n`)
    // 금지 줄이 이름을 적은 AI 로봇 묶음과 같은 묶음에 있어야 한다(빈 줄로 끊기면 그 로봇들에게는 적용되지 않는다)
    const group = robots.slice(robots.indexOf('User-agent: *')).split(/\n\s*\n/)[0]
    for (const p of DEFAULT_DECOY_PATHS) expect(`${group}\n`).toContain(`Disallow: ${p}\n`)
  })
  it('브라우저가 끌려온 요청(다른 사이트의 그림·링크)은 기록만 하고 즉시 차단하지 않는다', () => {
    for (const ctx of [{ secFetchSite: 'cross-site' }, { secFetchSite: 'same-origin' }, { secFetchSite: 'none' }, { hasReferer: true }]) {
      const d = detectDecoy('/backup-admin/a.png', paths, { userAgent: 'Mozilla/5.0', ...ctx })
      expect(d, JSON.stringify(ctx)).toMatchObject({ signature: 'decoy_trap_referred', score: 0 })
      expect(d?.instantBlock).toBeUndefined()
    }
  })
  it('알려진 검색·미리보기 로봇은 기록만 한다', () => {
    for (const ua of ['Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'facebookexternalhit/1.1; kakaotalk-scrap/1.0', 'Mozilla/5.0 (compatible; Yeti/1.1; +https://naver.me/spd)', 'Slackbot-LinkExpanding 1.0'])
      expect(detectDecoy('/admin-export', paths, { userAgent: ua })?.signature, ua).toBe('decoy_trap_referred')
  })
  it('브라우저 표식이 없는 자동 도구는 즉시 차단 대상이다', () => {
    for (const ua of ['', 'curl/8.4.0', 'python-requests/2.31', 'Go-http-client/1.1', 'Mozilla/5.0'])
      expect(detectDecoy('/internal-api', paths, { userAgent: ua, secFetchSite: '', hasReferer: false }), ua).toMatchObject({ signature: 'decoy_trap_path', instantBlock: true })
    expect(looksReferred(undefined)).toBe(false)
  })
  it('표식은 없지만 기기 정보가 브라우저 모양이면(구형 브라우저·회사 보안 장비 뒤) 점수만 주고 즉시 차단하지 않는다', () => {
    const d = detectDecoy('/backup-admin', paths, { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 15_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.6 Mobile/15E148 Safari/604.1' })
    expect(d).toMatchObject({ signature: 'decoy_trap_path', score: 30, severity: 2 })
    expect(d?.instantBlock).toBeUndefined()
  })
  it('AI 도우미의 대리 수집기도 기록만 한다(허용해 둔 AI 인용이 끊기지 않게)', () => {
    for (const ua of ['Claude-User/1.0', 'Perplexity-User/1.0', 'meta-externalagent/1.1', 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GoogleOther)'])
      expect(detectDecoy('/internal-api', paths, { userAgent: ua })?.signature, ua).toBe('decoy_trap_referred')
  })
  it('기존 탐지 규칙과 부딪히지 않는다(정상 주소를 새로 잡지 않음)', () => {
    expect(detectRequest({ ip: '1.1.1.1', method: 'GET', path: '/products', search: '', userAgent: 'Mozilla/5.0' })).toEqual([])
  })
})
