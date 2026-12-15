import { describe, it, expect } from 'vitest'
import { safeNoticeLink } from '$lib/utils/noticeLink'

describe('safeNoticeLink', () => {
  it.each(['/event', '/products?a=1#x', '/', 'https://example.com/a', '/%2f/evil.com', '/%5cevil.com'])('허용: %s', (v) => {
    expect(safeNoticeLink(v)).toBe(v)
  })

  it.each([
    '/\\evil.com',
    '/\t/evil.com',
    '/\n/evil.com',
    '/\r/evil.com',
    '//evil.com',
    '/ x',
    ' /x',
    '/x ',
    '/​/evil.com',
    '/ /evil.com',
    '/ /evil.com',
    '/‮/evil.com',
    'https://user:p@evil.com',
    'https://user@evil.com',
    'HTTPS://evil.com',
    'http://evil.com',
    'javascript:alert(1)',
    'JaVa\tScript:alert(1)',
    'data:text/html,<script>1</script>',
    'vbscript:x',
    'https:\\\\evil.com',
    'evil.com',
    '',
    'https://',
  ])('거절: %j', (v) => {
    expect(safeNoticeLink(v)).toBeNull()
  })

  it('문자열이 아니면 거절', () => {
    expect(safeNoticeLink(null)).toBeNull()
    expect(safeNoticeLink(undefined)).toBeNull()
    expect(safeNoticeLink(123)).toBeNull()
  })

  it('2000자 초과 거절', () => {
    expect(safeNoticeLink('/' + 'a'.repeat(2000))).toBeNull()
    expect(safeNoticeLink('/' + 'a'.repeat(1990))).not.toBeNull()
  })
})
