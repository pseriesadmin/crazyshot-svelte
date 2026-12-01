import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { sanitizeCrazylogHtml, sanitizeCrazylogBlocks } from '$lib/server/sanitizeCrazylogHtml'

/**
 * 크레이지로그 본문 정화(2026-10-05) — 저장형 XSS 방지. 에디터가 만드는 서식은 보존하고, 스크립트·이벤트 속성·위험 링크는 제거한다.
 */
describe('sanitizeCrazylogHtml — 위험 요소 제거', () => {
  it('script 태그와 그 내용을 제거', () => {
    const out = sanitizeCrazylogHtml('<p>안녕</p><script>alert(1)</script>')
    expect(out).toBe('<p>안녕</p>')
  })
  it('이벤트 속성(onerror·onclick 등) 제거', () => {
    const out = sanitizeCrazylogHtml('<div onclick="x()" style="text-align:center">a</div><img src=x onerror=alert(1)>')
    expect(out).not.toMatch(/onclick|onerror|<img/i)
    expect(out).toContain('text-align:center')
  })
  it('javascript: / data: 링크 제거', () => {
    expect(sanitizeCrazylogHtml('<a href="javascript:alert(1)">x</a>')).not.toMatch(/javascript/i)
    expect(sanitizeCrazylogHtml('<a href="data:text/html;base64,AAAA">x</a>')).not.toMatch(/data:/i)
    expect(sanitizeCrazylogHtml('<a href="JaVaScRiPt:alert(1)">x</a>')).not.toMatch(/javascript/i)
  })
  it('iframe·object·embed·style 태그·form 제거', () => {
    const out = sanitizeCrazylogHtml('<iframe src="https://evil"></iframe><object data="x"></object><embed src="x"><style>body{display:none}</style><form action="x"><input></form>')
    expect(out).not.toMatch(/<(iframe|object|embed|style|form|input)/i)
    expect(out).not.toContain('display:none')
  })
  it('위험한 style 값(url·expression·허용 밖 속성) 제거', () => {
    const out = sanitizeCrazylogHtml('<div style="background:url(javascript:alert(1));position:fixed;width:expression(alert(1));text-align:center">a</div>')
    expect(out).not.toMatch(/url\(|expression|position|javascript/i)
    expect(out).toContain('text-align:center')
  })
  it('문자열이 아닌 입력은 빈 문자열', () => {
    expect(sanitizeCrazylogHtml(undefined)).toBe('')
    expect(sanitizeCrazylogHtml(null)).toBe('')
    expect(sanitizeCrazylogHtml(123)).toBe('')
    expect(sanitizeCrazylogHtml('')).toBe('')
  })
})

describe('sanitizeCrazylogHtml — 우회 변종 입력(sp3 검수 재현 사례)', () => {
  const bad = /<script|<svg|<math|<iframe|<noscript|<textarea|<style|<form|onerror|onload|javascript:|srcdoc|mglyph/i
  it.each([
    ['svg onload', '<svg onload=alert(1)><circle/></svg>'],
    ['math/mglyph 변종', '<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>'],
    ['공백·탭·개행이 섞인 javascript: 링크', '<a href="  java\nscript:alert(1)">x</a>'],
    ['javascript: 엔티티 인코딩', '<a href="&#106;avascript:alert(1)">x</a>'],
    ['iframe srcdoc', '<iframe srcdoc="<script>alert(1)</script>"></iframe>'],
    ['중첩 우회 scr<script>ipt', '<scr<script>ipt>alert(1)</scr</script>ipt>'],
    ['noscript 속성 탈출', '<noscript><p title="</noscript><img src=x onerror=alert(1)>">'],
    ['프로토콜 상대 링크', '<a href="//evil.example/x">x</a>'],
  ])('%s', (_name, html) => {
    const out = sanitizeCrazylogHtml(html)
    expect(out).not.toMatch(bad)
    expect(out).not.toContain('//evil.example')
  })
})

describe('sanitizeCrazylogHtml — 에디터 서식 보존', () => {
  it('굵게·기울임·밑줄·목록·인용·제목', () => {
    const html = '<h2>제목</h2><p><b>굵게</b> <i>기울임</i> <u>밑줄</u></p><ul><li>하나</li></ul><ol><li>둘</li></ol><blockquote>인용</blockquote>'
    expect(sanitizeCrazylogHtml(html)).toBe(html)
  })
  it('정렬·글자 크기·서체 style 유지(실데이터 형태)', () => {
    const html = '<div style="text-align: center;"><span style="font-size: 17px;">텍스트</span></div>'
    const out = sanitizeCrazylogHtml(html)
    expect(out).toContain('text-align:center')
    expect(out).toContain('font-size:17px')
    expect(sanitizeCrazylogHtml('<span style="font-family:\'Noto Sans KR\', sans-serif">a</span>')).toContain('font-family')
  })
  it('빈 줄(br)·nbsp 유지', () => {
    expect(sanitizeCrazylogHtml('<div>a<br></div>')).toContain('<br />')
    expect(sanitizeCrazylogHtml('<div>a&nbsp;b</div>').replace(/\s/g, ' ')).toContain('a b') // nbsp는 공백류로 유지
  })
  it('표(에디터 삽입 형태) 유지', () => {
    const html = '<table class="cs-contract-table" style="width:100%;border-collapse:collapse;"><tbody><tr><th style="padding:6px 10px;border:1px solid #ddd;background:#f6f6f6;font-weight:700;text-align:left;">항목1</th></tr><tr><td style="padding:6px 10px;border:1px solid #ddd;">값</td></tr></tbody></table>'
    const out = sanitizeCrazylogHtml(html)
    expect(out).toContain('cs-contract-table')
    expect(out).toContain('border-collapse:collapse')
    expect(out).toContain('background:#f6f6f6')
    expect(out).toContain('항목1')
  })
  it('https 링크는 유지하되 새 창·opener 차단 속성을 강제', () => {
    const out = sanitizeCrazylogHtml('<a href="https://example.com/x" target="_self" rel="opener">링크</a>')
    expect(out).toContain('href="https://example.com/x"')
    expect(out).toContain('target="_blank"')
    expect(out).toContain('noopener')
    expect(out).not.toContain('target="_self"')
  })
  it('mailto·tel 링크 허용', () => {
    expect(sanitizeCrazylogHtml('<a href="mailto:a@b.kr">m</a>')).toContain('mailto:a@b.kr')
    expect(sanitizeCrazylogHtml('<a href="tel:0212345678">t</a>')).toContain('tel:0212345678')
  })
})

describe('sanitizeCrazylogHtml — 새 에디터(RichContentEditor) 서식 보존', () => {
  const html =
    '<p style="text-align: center; padding-left: 2em"><span style="font-size: 24px; color: #ff0000; background-color: #ffc107">크게</span><s>취소</s></p>' +
    '<h3 style="text-align: right">제목</h3>' +
    '<table style="min-width: 75px"><colgroup><col style="min-width: 25px"></colgroup><tbody><tr><th colspan="1" rowspan="1"><p>칸</p></th></tr></tbody></table>'
  it('글자색·배경색·크기·정렬·들여쓰기·취소선·제목·표 글자 유지', () => {
    const out = sanitizeCrazylogHtml(html)
    expect(out).toContain('padding-left:2em')
    expect(out).toContain('font-size:24px')
    expect(out).toContain('color:#ff0000')
    expect(out).toContain('background-color:#ffc107')
    expect(out).toContain('text-align:center')
    expect(out).toContain('<s>취소</s>')
    expect(out).toContain('<h3')
    expect(out).toContain('칸')
  })
  it('비정상적인 들여쓰기 값은 제거', () => {
    expect(sanitizeCrazylogHtml('<p style="padding-left: 999em">a</p>')).not.toContain('padding-left')
    expect(sanitizeCrazylogHtml('<p style="padding-left: 2em; position: fixed">a</p>')).not.toContain('position')
  })
})

describe('sanitizeCrazylogBlocks', () => {
  it('text·html 블록만 정화하고 이미지·유튜브·구분선은 그대로', () => {
    const image = { type: 'image', layout: 'individual', images: [{ url: 'https://x/y.webp', alt: 'a' }] }
    const youtube = { type: 'youtube', videoId: 'abcdefghijk', url: 'https://youtu.be/abcdefghijk' }
    const divider = { type: 'divider' }
    const blocks = [
      { type: 'text', html: '<p>ok</p><script>alert(1)</script>' },
      image, youtube, divider,
      { type: 'html', content: '<img src=x onerror=alert(1)>' },
    ]
    const out = sanitizeCrazylogBlocks(blocks) as Array<Record<string, unknown>>
    expect(out[0].html).toBe('<p>ok</p>')
    expect(out[1]).toBe(image)
    expect(out[2]).toBe(youtube)
    expect(out[3]).toBe(divider)
    expect(String(out[4].content)).not.toMatch(/onerror|<img/i)
  })
  it('원본 배열은 바꾸지 않는다', () => {
    const blocks = [{ type: 'text', html: '<script>x</script>a' }]
    sanitizeCrazylogBlocks(blocks)
    expect(blocks[0].html).toBe('<script>x</script>a')
  })
  it('배열이 아니면 그대로 반환, 이상한 요소는 건너뜀', () => {
    expect(sanitizeCrazylogBlocks(null)).toBeNull()
    expect(sanitizeCrazylogBlocks('x')).toBe('x')
    expect(sanitizeCrazylogBlocks([null, 1, { type: 'text' }])).toEqual([null, 1, { type: 'text', html: '' }])
  })
})

describe('배선 — 다른 방문자에게 보이는 상세 로더만 정화를 거친다', () => {
  const read = (p: string): string => readFileSync(p, 'utf-8')
  it('상세 로더', () => {
    const s = read('src/routes/crazylog/view/[slug]/+page.server.ts')
    expect(s).toContain("from '$lib/server/sanitizeCrazylogHtml'")
    // 2026-12-01: 작성자가 CMS 관리자(manager 이상)인 글만 확장 정화(rich) — 그 외는 이전과 같은 엄격 정화
    expect(s).toContain('contentBlocks: sanitizeCrazylogBlocks(postData.content_blocks, { rich: canPublishRichCrazylogHtml(authorCmsRole) })')
  })
  it('작성·수정 로더는 원본을 내려보낸다(2026-10-06) — 정화본을 내려보내면 수정 후 저장 시 원본이 영구 손실된다. 안전성은 에디터가 보장(스키마 변환 + 샌드박스 iframe 미리보기)', () => {
    const s = read('src/routes/crazylog/[slug]/+page.server.ts')
    expect(s).not.toContain('sanitizeCrazylogBlocks(')
    expect(s).toMatch(/existingPost\s*=\s*\{\s*\.\.\.postData\s*\}/)
  })
})

describe('관리자 작성 글 확장 정화(rich) — 이미지·배치·글자 스타일은 보이고 위험 요소는 계속 막는다', () => {
  const rich = (html: string) => sanitizeCrazylogHtml(html, { rich: true })

  it('https 사진은 남기고(지연 로딩·추천인 정보 미전송), 이벤트 속성·srcset·class 는 지운다', () => {
    const out = rich('<img src="https://x.test/a.png" alt="A" class="evil" onerror="alert(1)" srcset="https://x/b.png 2x" width="300">')
    expect(out).toContain('src="https://x.test/a.png"')
    expect(out).toContain('alt="A"')
    expect(out).toContain('loading="lazy"')
    expect(out).toContain('referrerpolicy="no-referrer"')
    expect(out).not.toMatch(/onerror|srcset|class=/)
  })
  it('data:·http:·javascript: 주소의 사진은 주소째 지워진다', () => {
    for (const src of ['data:image/png;base64,AAAA', 'http://x.test/a.png', 'javascript:alert(1)', '//x.test/a.png']) {
      expect(rich(`<img src="${src}">`)).not.toContain('src=')
    }
  })
  it('그리드·flex·여백·테두리·배경색·글자 스타일은 허용한다', () => {
    const out = rich('<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:8px;max-width:860px;margin:0 auto;padding:36px 36px 14px;border:1px solid #ddd;background-color:#b0b8c6;color:#fff;font-size:35px;font-weight:900;text-align:center">x</div>')
    for (const k of ['display:grid', 'grid-template-columns:repeat(auto-fit,minmax(260px,1fr))', 'gap:8px', 'max-width:860px', 'margin:0 auto', 'padding:36px 36px 14px', 'border:1px solid #ddd', 'background-color:#b0b8c6', 'font-size:35px', 'text-align:center']) {
      expect(out).toContain(k)
    }
  })
  it('위치·z-index·transform·url()·expression() 값은 여전히 지운다', () => {
    const out = rich('<div style="position:fixed;z-index:9999;transform:scale(9);background:url(https://e.test/x.png);width:expression(alert(1));color:#fff">x</div>')
    expect(out).not.toMatch(/position|z-index|transform|url\(|expression/)
    expect(out).toContain('color:#fff')
  })
  it('음수 margin·거의 투명한 opacity 는 지운다(투명 덮개로 클릭을 가로채는 오버레이 방지)', () => {
    const out = rich('<div style="margin:-3000px 0 0 -3000px;opacity:0.01;padding:30px;width:300px">x</div><div style="margin-top:-5000px;opacity:0;color:#fff">y</div><div style="margin:0 auto;opacity:0.8">z</div>')
    expect(out).not.toMatch(/-3000|-5000|opacity:0\.01|opacity:0;/)
    expect(out).toContain('padding:30px')
    expect(out).toContain('margin:0 auto')
    expect(out).toContain('opacity:0.8')
  })
  it('사진은 https 주소일 때만 남는다 — 상대경로·스킴 없는 값·주소 없음은 사진째 지운다', () => {
    for (const src of ['/api/cms/logout', 'https:evil.test/x.png', '../x.png', 'x.png']) expect(rich(`<p>가<img src="${src}">나</p>`)).not.toContain('<img')
    expect(rich('<img alt="x">')).not.toContain('<img')
    expect(rich('<img src="https://x.test/a.png">')).toContain('<img')
  })
  it('사진 width·height 속성은 숫자만 남긴다', () => {
    const out = rich('<img src="https://x.test/a.png" width="300" height="javascript:1">')
    expect(out).toContain('width="300"')
    expect(out).not.toContain('height=')
  })
  it('grid-template-columns 에 url·var·image-set 식별자가 들어간 값은 지운다', () => {
    const out = rich('<div style="grid-template-columns:url(a);display:grid">x</div><div style="grid-template-columns:repeat(2,var(--x))">y</div><div style="grid-template-columns:repeat(auto-fit,minmax(260px,1fr))">z</div>')
    expect(out).not.toMatch(/url|var\(|image-set/)
    expect(out).toContain('grid-template-columns:repeat(auto-fit,minmax(260px,1fr))')
  })
  it('스크립트·iframe·svg·form·style·link 태그와 javascript: 링크는 지운다', () => {
    const out = rich('<script>alert(1)</script><iframe src="https://e"></iframe><svg onload="x()"></svg><form action="https://e"><input></form><style>a{}</style><link rel="stylesheet" href="https://e"><a href="javascript:alert(1)">링크</a>')
    expect(out).not.toMatch(/script|iframe|svg|form|input|style|link|javascript/)
    expect(out).toContain('링크')
  })
  it('옵션을 주지 않으면(일반 사용자 글) 이전과 같이 사진·그리드 스타일까지 지운다', () => {
    const out = sanitizeCrazylogHtml('<div style="display:grid;color:#fff"><img src="https://x.test/a.png">글</div>')
    expect(out).not.toMatch(/<img|display:grid/)
    expect(out).toContain('color:#fff')
  })
  it('블록 정화에 rich 를 주면 text·html 블록 모두 확장 정화, 주지 않으면 엄격 정화', () => {
    const blocks = [{ type: 'text', html: '<div style="display:grid"><img src="https://x.test/a.png"></div>' }, { type: 'html', content: '<img src="https://x.test/b.png">' }]
    const r = sanitizeCrazylogBlocks(blocks, { rich: true }) as { html?: string; content?: string }[]
    expect(r[0].html).toContain('<img')
    expect(r[1].content).toContain('<img')
    const strict = sanitizeCrazylogBlocks(blocks) as { html?: string; content?: string }[]
    expect(strict[0].html).not.toContain('<img')
    expect(strict[1].content).not.toContain('<img')
  })
})
