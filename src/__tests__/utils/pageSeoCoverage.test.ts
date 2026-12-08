import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { buildPostMetaDescription, buildThemeMetaDescription, CRAZYLOG_META_DESCRIPTION, HYPE_PACK_META_DESCRIPTION } from '$lib/utils/pageMeta'

// 공개 페이지 head 보강 (2026-12-02) — canonical·og(SeoHead)와 description

const read = (p: string): string => readFileSync(p, 'utf-8')

describe('공개 페이지는 SeoHead 와 description 을 갖는다', () => {
  for (const p of [
    'src/routes/crazylog/+page.svelte',
    'src/routes/crazylog/list/+page.svelte',
    'src/routes/crazylog/view/[slug]/+page.svelte',
    'src/routes/hype-pack/+page.svelte',
    'src/routes/hype-pack/theme/[id]/+page.svelte',
    'src/routes/members/+page.svelte',
    'src/routes/help/+page.svelte',
  ]) {
    it(p, () => {
      const s = read(p)
      expect(s).toContain('<SeoHead')
      expect(s.match(/<meta name="description"/g)).toHaveLength(1)
    })
  }
  it('크레이지로그 글의 head 정보는 공개 발행 글에만', () => {
    const s = read('src/routes/crazylog/view/[slug]/+page.svelte')
    const guard = "{#if post && data.postStatus === 'published' && post.isPublic}"
    expect(s.indexOf(guard)).toBeGreaterThan(-1)
    expect(s.indexOf(guard)).toBeLessThan(s.indexOf('<SeoHead'))
  })
})

describe('buildPostMetaDescription', () => {
  it('글자 블록에서 태그·스타일을 걷고 155자 안으로', () => {
    const d = buildPostMetaDescription('제목', [
      { type: 'image', images: [] },
      { type: 'html', content: '<style>.a{color:red}</style><p>첫 문장&nbsp;입니다.</p>' },
      { type: 'text', html: '<p>' + '가'.repeat(300) + '</p>' },
    ])
    expect(d.startsWith('첫 문장 입니다.')).toBe(true)
    expect(d).not.toContain('color')
    expect(Array.from(d).length).toBeLessThanOrEqual(155)
  })
  it('글자가 없으면 제목으로, 제목도 없으면 기본 설명', () => {
    expect(buildPostMetaDescription('사진만', [{ type: 'image', images: [] }])).toBe('사진만 — 크레이지샷 크레이지로그')
    expect(buildPostMetaDescription('', null)).toBe(CRAZYLOG_META_DESCRIPTION)
  })
})

describe('buildThemeMetaDescription', () => {
  it('소개 문구 우선, 없으면 테마 이름, 둘 다 없으면 기본 설명', () => {
    expect(buildThemeMetaDescription('캠핑', '캠핑 촬영 모음')).toBe('캠핑 촬영 모음')
    expect(buildThemeMetaDescription('캠핑', '')).toContain('캠핑 테마의 촬영장비')
    expect(buildThemeMetaDescription('', null)).toBe(HYPE_PACK_META_DESCRIPTION)
  })
})
